import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Color, ShaderLib } from "../public/vendor/three.module.js";
import { buildCar, buildWheel } from "../public/js/car.js";
import {
  DEFAULT_TEAM_ID,
  getNeutralLiveryFallbackTexture,
  getRivalTeamLiveries,
  FineSideMap,
  getTeamLiveryTextures,
  LETTERING,
  letteringWidth,
  LIVERY_ZONES,
  NUMERALS,
  resolveTeamLivery,
  TEAM_LIVERIES,
  traceGlyph,
} from "../public/js/liveries.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** A canvas that notes every value and call, so a test can read what was drawn. */
function recordingDocument() {
  const calls = [];
  const make = () => {
    const state = { font: "", fillStyle: "", strokeStyle: "" };
    const canvas = { width: 0, height: 0 };
    const ctx = new Proxy(state, {
      get(target, prop) {
        if (prop in target) return target[prop];
        return (...args) => {
          for (const a of args) if (typeof a === "number" && !Number.isFinite(a)) throw new Error(`${String(prop)} got ${a}`);
          calls.push([prop, ...args]);
        };
      },
    });
    canvas.getContext = () => ctx;
    return canvas;
  };
  return { calls, document: { createElement: make } };
}

describe("The eight invented teams and their liveries", () => {
  it("defines 8 distinct original racing teams with unique IDs, numbers, codes, sponsors, and palettes", () => {
    expect(TEAM_LIVERIES).toHaveLength(8);
    expect(DEFAULT_TEAM_ID).toBe("valenza");

    const ids = new Set(TEAM_LIVERIES.map((t) => t.id));
    const names = new Set(TEAM_LIVERIES.map((t) => t.name));
    const codes = new Set(TEAM_LIVERIES.map((t) => t.code));
    const numbers = new Set(TEAM_LIVERIES.map((t) => t.number));
    const sponsors = new Set(TEAM_LIVERIES.map((t) => t.titleSponsor));

    expect(ids.size).toBe(8);
    expect(names.size).toBe(8);
    expect(codes.size).toBe(8);
    expect(numbers.size).toBe(8);
    expect(sponsors.size).toBe(8);

    for (const t of TEAM_LIVERIES) {
      expect(t.partners.length).toBeGreaterThanOrEqual(4);
      expect(t.flakeTint).toHaveLength(3);
      expect(t.flopTint).toHaveLength(3);
      expect(t.swatch).toContain("linear-gradient");
    }
  });

  it("gives the first team a true red: the picture's grade turns any red with more blue than green pink", () => {
    const { r, g, b } = new Color(TEAM_LIVERIES[0].primaryHex);
    expect(r).toBeGreaterThan(20 * g);
    expect(g).toBeGreaterThan(2 * b);
    expect(TEAM_LIVERIES[0].flopTint[1]).toBeGreaterThan(TEAM_LIVERIES[0].flopTint[2]);
  });

  it("resolves teams from id strings, objects, and legacy numeric hex colors and excludes player team from rivals", () => {
    expect(resolveTeamLivery("nocturne").id).toBe("nocturne");
    expect(resolveTeamLivery({ teamId: "marlin" }).id).toBe("marlin");
    expect(resolveTeamLivery(0xed3b31).id).toBe("valenza");
    expect(resolveTeamLivery(0xb3122f).id).toBe("valenza"); // the crimson of the first drafts
    expect(resolveTeamLivery(0xf26a10).id).toBe("solara");
    expect(resolveTeamLivery(0x09583e).id).toBe("thornhill");

    for (const t of TEAM_LIVERIES) {
      const rivals = getRivalTeamLiveries(t.id);
      expect(rivals).toHaveLength(7);
      expect(rivals.some((r) => r.id === t.id)).toBe(false);
    }
  });

  it("wires one shared automotive paint shader cache key across all 8 teams and supports zero-recompile live setLivery()", () => {
    const neutral = getNeutralLiveryFallbackTexture();
    expect(neutral.isDataTexture).toBe(true);

    const carA = buildCar("valenza", 1, false, true);
    const carB = buildCar("marlin", 1, true, false);
    const paintA = carA.getObjectByName("AR-01 / scarlet").material;
    const paintB = carB.getObjectByName("AR-01 / scarlet").material;

    // Deformable car adds _dmg_v2_pnt suffix; non-deformable AI cars share one exact base cache key across all teams!
    expect(paintA.customProgramCacheKey()).toBe("apex_auto_paint_2026_v8_livery_atmo_dmg_v2_pnt");
    expect(paintB.customProgramCacheKey()).toBe("apex_auto_paint_2026_v8_livery_atmo");

    const carC = buildCar("nocturne", 1, true, false);
    const paintC = carC.getObjectByName("AR-01 / scarlet").material;
    expect(paintC.customProgramCacheKey()).toBe(paintB.customProgramCacheKey());

    const shader = {
      uniforms: {},
      vertexShader: ShaderLib.physical.vertexShader,
      fragmentShader: ShaderLib.physical.fragmentShader,
    };
    paintB.onBeforeCompile(shader);
    expect(shader.fragmentShader).toContain("uLiveryTop");
    expect(shader.fragmentShader).toContain("uLiverySide");
    expect(shader.fragmentShader).toContain("apexDecalMask");
    expect(shader.fragmentShader).toContain("apexObjN.x >= 0.0");

    // Live swap updates uniforms, metadata & paint color without changing shader program key or material version
    const verBefore = paintA.version;
    const next = carA.userData.setLivery("hyperion");
    expect(next.id).toBe("hyperion");
    expect(carA.userData.teamLivery.id).toBe("hyperion");
    expect(paintA.color.getHex()).toBe(next.primaryHex);
    expect(paintA.version).toBe(verBefore);

    // Wheel rim accent supports team-colored pinstripe ring + live setRimAccent()
    const wheel = buildWheel(1, next.rimLipHex);
    const rimAccent = wheel.getObjectByName("AR-01 / rim accent");
    expect(rimAccent?.isMesh).toBe(true);
    expect(rimAccent.material.color.getHex()).toBe(next.rimLipHex);
    wheel.userData.setRimAccent(0xe4ba52);
    expect(rimAccent.material.color.getHex()).toBe(0xe4ba52);
  });

  it("keeps names of real companies, teams and authorities out of the liveries and the car", () => {
    const real = /\bmagneti\b|bremba|brembo|marlin gulf|m-tech|solara papaya|brawnworks|gold special|ferrari|mclaren|sabelt|motec|pirelli|\bfia\b|f1tv|\bfom\b/i;
    for (const t of TEAM_LIVERIES) expect(JSON.stringify(t)).not.toMatch(real);
    for (const file of ["liveries.js", "car.js", "driver-rig.js", "crumple.js", "destruction.js"]) {
      const text = fs.readFileSync(path.resolve(here, "../public/js", file), "utf8");
      expect(text.match(real)?.[0] ?? null, file).toBeNull();
    }
  });

  it("finds the same teams for results stored under their earlier names and colours", () => {
    expect(resolveTeamLivery({ team: "Scuderia Valenza" }).id).toBe("valenza");
    expect(resolveTeamLivery({ team: "Kronos Aeroworks", colorHex: 0xeef2f8 }).id).toBe("kronos");
    expect(resolveTeamLivery("Tidemere Racing").id).toBe("marlin");
    for (const [hex, id] of [[0xb80d14, "valenza"], [0xeef2f8, "kronos"], [0x4eb8e8, "marlin"], [0xf4f5f8, "kurokawa"], [0x0d1016, "nocturne"], [0xcfd6e0, "hyperion"]]) {
      expect(resolveTeamLivery({ colorHex: hex }).id).toBe(id);
    }
  });

  it("gives every team a ground colour the eye can tell from the others", () => {
    const lab = (hex) => {
      const c = new Color(hex);
      const l = Math.cbrt(0.4122 * c.r + 0.5363 * c.g + 0.0515 * c.b), m = Math.cbrt(0.2119 * c.r + 0.6807 * c.g + 0.1074 * c.b), s = Math.cbrt(0.0883 * c.r + 0.2817 * c.g + 0.63 * c.b);
      return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.026 * l + 0.7828 * m - 0.8087 * s];
    };
    const seen = TEAM_LIVERIES.map((t) => lab(t.primaryHex));
    for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) {
      expect(Math.hypot(...seen[i].map((v, k) => v - seen[j][k])), `${TEAM_LIVERIES[i].id} ${TEAM_LIVERIES[j].id}`).toBeGreaterThan(0.1);
    }
  });

  it("can write every name with its own alphabet and keeps printed marks apart", () => {
    const words = TEAM_LIVERIES.flatMap((t) => [t.titleSponsor, t.secondarySponsor, t.wingSponsor, t.driverShort, String(t.number), ...t.partners]);
    for (const word of words) for (const ch of word) {
      if (ch !== " ") expect(letteringWidth(ch + "I"), `${word}: ${ch}`).toBeGreaterThan(letteringWidth("I"));
      expect(word).toMatch(/^[A-Z0-9 .-]+$/);
    }
    const box = (z) => [z.z - z.len / 2, z.z + z.len / 2, z.y - z.cap / 2 - Math.abs(z.tilt * z.len) / 2, z.y + z.cap / 2 + Math.abs(z.tilt * z.len) / 2];
    const zones = Object.entries(LIVERY_ZONES.side).map(([name, z]) => [name, box(z)]);
    for (const [a, p] of zones) for (const [b, q] of zones) {
      if (a >= b) continue;
      const apart = p[1] <= q[0] || q[1] <= p[0] || p[3] <= q[2] || q[3] <= p[2];
      expect(apart, `${a} overlaps ${b}`).toBe(true);
    }
  });

  it("paints every livery without the device's fonts and without broken numbers", () => {
    const { calls, document } = recordingDocument();
    vi.stubGlobal("document", document);
    try {
      for (const t of TEAM_LIVERIES) getTeamLiveryTextures(t.id);
      expect(calls.length).toBeGreaterThan(2000);
      expect(calls.some(([name]) => name === "fillText" || name === "strokeText")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("builds the fine side picture tile by tile and lets go of it again", () => {
    const { document } = recordingDocument();
    vi.stubGlobal("document", document);
    try {
      const tiles = [];
      const renderer = {
        capabilities: { maxTextureSize: 16384 }, initTexture: vi.fn(),
        copyTextureToTexture: (src, dst, region, at) => tiles.push([at.x, at.y, dst.generateMipmaps]),
      };
      const fine = new FineSideMap();
      expect(fine.start("solara", { capabilities: { maxTextureSize: 2048 } })).toBe(false);
      expect(fine.start("solara", renderer)).toBe(true);
      let steps = 0;
      while (!fine.step(renderer)) steps++;
      expect(steps).toBe(15);
      expect(new Set(tiles.map(([x, y]) => `${x},${y}`)).size).toBe(16);
      expect(tiles.map((t) => t[2])).toEqual([...Array(15).fill(false), true]);
      expect(fine.texture.image.width).toBe(3072);
      expect(fine.texture.image.height).toBe(1536);
      const gone = vi.fn();
      fine.texture.addEventListener("dispose", gone);
      fine.dispose();
      expect(gone).toHaveBeenCalledOnce();
      expect(fine.texture).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("generates Top (1024x2048), Dual-Strip Side (2048x1024), Spec, and Helmet canvas textures when DOM canvas is present", () => {
    const noopCtx = new Proxy(
      {
        canvas: { width: 512, height: 256 },
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineJoin: "round",
        font: "",
        textAlign: "left",
        textBaseline: "alphabetic",
        globalCompositeOperation: "source-over",
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          if (prop === "createLinearGradient") return () => ({ addColorStop: () => {} });
          return () => {};
        },
      },
    );
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => noopCtx,
      }),
    });
    try {
      const pack = getTeamLiveryTextures("kronos");
      expect(pack.team.id).toBe("kronos");
      expect(pack.topMap?.image?.width).toBe(1024);
      expect(pack.topMap?.image?.height).toBe(2048);
      expect(pack.sideMap?.image?.width).toBe(2048);
      expect(pack.sideMap?.image?.height).toBe(1024);
      expect(pack.topSpecMap?.image?.width).toBe(512);
      expect(pack.sideSpecMap?.image?.width).toBe(1024);
      expect(pack.helmetMap?.image?.width).toBe(768);
      expect(pack.topMap.colorSpace).toBe("srgb");
      expect(pack.topSpecMap.colorSpace).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps every rounded corner of the lettering on its own strokes", () => {
    let arcs = 0;
    const trace = (text, style, label) => {
      for (const ch of text) {
        if (ch === " ") continue;
        let at = null;
        traceGlyph({
          moveTo: (x, y) => { at = [x, y]; },
          lineTo: (x, y) => { at = [x, y]; },
          arcTo: (px, py, nx, ny, r) => {
            const inLen = Math.hypot(at[0] - px, at[1] - py), outLen = Math.hypot(nx - px, ny - py);
            const cos = ((at[0] - px) * (nx - px) + (at[1] - py) * (ny - py)) / (inLen * outLen);
            const cut = r / Math.tan(Math.acos(Math.max(-1, Math.min(1, cos))) / 2);
            expect(r, `${label} ${ch}`).toBeGreaterThan(0.1);
            // A corner that starts before the pen or ends past the next point bends the letter
            expect(cut, `${label} ${ch}`).toBeLessThanOrEqual(inLen + 1e-6);
            expect(cut, `${label} ${ch}`).toBeLessThanOrEqual(outLen + 1e-6);
            at = [px + ((nx - px) * cut) / outLen, py + ((ny - py) * cut) / outLen];
            arcs++;
          },
        }, ch, 0, style);
      }
    };
    for (const team of TEAM_LIVERIES) {
      trace("ABCDEFGHIJKLMNOPQRSTUVWXYZ-", LETTERING[team.id], team.id);
      trace("0123456789", NUMERALS[team.id], team.id);
    }
    expect(arcs).toBeGreaterThan(200);
  });
});
