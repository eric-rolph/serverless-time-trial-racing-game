import { describe, expect, it, vi } from "vitest";
import { ShaderLib } from "../public/vendor/three.module.js";
import { buildCar, buildWheel } from "../public/js/car.js";
import {
  DEFAULT_TEAM_ID,
  getNeutralLiveryFallbackTexture,
  getRivalTeamLiveries,
  getTeamLiveryTextures,
  resolveTeamLivery,
  TEAM_LIVERIES,
} from "../public/js/liveries.js";

describe("Bespoke fictional racing teams & Trading Paints livery system", () => {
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

  it("resolves teams from id strings, objects, and legacy numeric hex colors and excludes player team from rivals", () => {
    expect(resolveTeamLivery("nocturne").id).toBe("nocturne");
    expect(resolveTeamLivery({ teamId: "marlin" }).id).toBe("marlin");
    expect(resolveTeamLivery(0xed3b31).id).toBe("valenza");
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
    expect(paintA.customProgramCacheKey()).toBe("apex_auto_paint_2026_v6_livery_atmo_dmg_v2_pnt");
    expect(paintB.customProgramCacheKey()).toBe("apex_auto_paint_2026_v6_livery_atmo");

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
});
