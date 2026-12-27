// The driver keeps the same eyes, complexion, hair, neck rig and scale at
// the collar. Only the way the bare head is drawn changes on the podium.
import { sceneryImage } from "./loader.js";

const INK = "#251918";
function drawFace(g, stage, skin, hair, iris) {
  // Head-space coordinates. The eyes are 62 mm apart at y = 1.675 m.
  g.setTransform(0.5, 0, 0, 336 / 640, 0, 0);
  const wax = stage === 0, comic = stage === 1;
  let seed = 76;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  const oval = (x, y, w, h, fill, angle = 0) => {
    g.fillStyle = fill;
    g.beginPath(); g.ellipse(x, y, w, h, angle, 0, 2 * Math.PI); g.fill();
  };
  // Build up crayon lines with several broken strokes, each at a
  // different pressure. The paper shows between the marks.
  const stroke = (color, width, points, rough = false) => {
    g.strokeStyle = color;
    for (let pass = 0; pass < (rough ? 6 : 1); pass++) {
      g.globalAlpha = rough ? 0.45 + random() * 0.3 : 1;
      g.lineWidth = rough ? width * (0.12 + 0.27 * random()) : width;
      const drift = rough ? (random() - 0.5) * width : 0;
      g.beginPath();
      for (let i = 0; i < points.length; i += 2) {
        const jitter = () => rough ? drift + 5 * random() - 2.5 : 0;
        g.lineTo(points[i] + jitter(), points[i + 1] + jitter());
      }
      g.stroke();
    }
    g.globalAlpha = 1;
  };
  const arc = (x, y, rx, ry) => {
    const pts = [];
    for (let i = -12; i <= 12; i++) pts.push(x + rx * i / 12, y + ry * i * i / 144);
    return pts;
  };
  g.lineJoin = g.lineCap = "round";
  g.fillStyle = skin;
  g.fillRect(0, 0, 512, 640);
  g.fillStyle = wax ? "#ffefc455" : "#ffce8a1c";
  g.fillRect(0, 0, 512, 640);
  if (wax) {
    for (let i = 0; i < 145; i++) {
      const x = random() * 620 - 120, y = random() * 700;
      stroke(i % 3 ? "#fff4de46" : "#7c29132c", 1 + random() * 8, [x, y, x + 35, y - 25, x + 110, y - 57 - random() * 33]);
    }
    // A crooked fringe and a cowlick.
    for (let i = 0; i < 27; i++) {
      const x = 42 + i * 16;
      stroke(hair, 17, [x + 10, 120, x + 26, 166 + random() * 35, x + 36, 117], true);
    }
    for (const s of [-1, 1]) {
      const x = 256 + s * 100, y = 280 + 6 * s;
      stroke(INK, 12, arc(x, y - 56, 39, 12), true);
      oval(x, y, 25, 32, INK, 0.13 * s);
      for (let i = 0; i < 5; i++) stroke(INK, 9, [x - 19, y + 19 - i * 8, x + 18, y + 10 - i * 8], true);
      oval(x - 7, y - 12, 7, 9, "#fffcec");
      for (let i = 0; i < 5; i++) stroke("#f45347", 11,
        [x + s * 19, y + 59 + i * 6, x + s * 68, y + 40 + i * 6], true);
    }
    stroke("#874128", 10, [253, 306, 241, 344, 272, 347], true);
    stroke("#c62232", 10, arc(256, 452, 123, -76));
    stroke("#c62232", 21, arc(256, 452, 123, -76), true);
    stroke("#9f1826", 9, [126, 379, 145, 371], true);
    return;
  }

  for (const s of [-1, 1]) {
    const x = 256 + s * 100;
    const blush = g.createRadialGradient(x + s * 26, 346, 2, x + s * 26, 346, 67);
    blush.addColorStop(0, comic ? "#f95748bd" : "#ce3e3477");
    blush.addColorStop(1, "#ff4b2e00");
    oval(x + s * 26, 346, 68, 46, blush);
    stroke(hair, comic ? 20 : 16, arc(x, comic ? 211 : 222, 58, 17));
    const h = comic ? 43 : 25, w = comic ? 52 : 47;
    oval(x, 279, w + 6, h + 7, INK, -0.13 * s);
    oval(x, 282, w, h, "#fff5dc", -0.13 * s);
    const pupil = x - s * 7;
    oval(pupil, 280, h * 0.72, h, iris);
    oval(pupil, 279, h * 0.48, h * 0.73, INK);
    oval(pupil - 7, 268, comic ? 10 : 7, comic ? 11 : 7, "#fff");
    if (comic) for (let i = 0; i < 3; i++) stroke("#913525", 5, [x + s * (11 + i * 14), 353, x + s * (20 + i * 14), 337]);
  }
  stroke("#713526", comic ? 8 : 6, comic ? [248, 321, 241, 345, 265, 350] : [233, 351, 246, 356, 266, 356, 279, 351]);
  if (comic) {
    g.fillStyle = "#561b21";
    g.beginPath(); g.moveTo(159, 412); g.quadraticCurveTo(245, 445, 350, 408);
    g.bezierCurveTo(324, 524, 188, 512, 159, 412); g.closePath(); g.fill();
    g.save(); g.clip();
    oval(256, 412, 84, 43, "#fff8e4");
    oval(266, 499, 56, 28, "#ec635a");
    g.restore();
  } else {
    stroke("#81312a", 21, arc(256, 459, 69, -14));
    stroke("#401a19", 10, arc(256, 453, 79, -18));
    stroke("#ffbb83", 5, arc(256, 469, 27, -2));
  }
}

// A painted intermediate between the comic drawing and the detailed
// portrait. Lay clear brow, eyelid and iris shapes over the same features.
function inkPortrait(g, hair, iris) {
  g.save();
  const oval = (x, y, w, h, fill) => {
    g.fillStyle = fill;
    g.beginPath(); g.ellipse(x, y, w, h, 0, 0, 2 * Math.PI); g.fill();
  };
  for (const side of [-1, 1]) {
    g.save();
    g.translate(128 + side * 47, 157);
    g.scale(side, 1);
    g.fillStyle = hair;
    g.beginPath(); g.moveTo(-30, -22); g.quadraticCurveTo(-3, -38, 31, -23);
    g.quadraticCurveTo(28, -32, 15, -35); g.quadraticCurveTo(-4, -40, -30, -28); g.fill();
    g.fillStyle = INK;
    g.beginPath(); g.moveTo(-24, 5); g.quadraticCurveTo(-7, -25, 25, 1);
    g.quadraticCurveTo(2, 21, -24, 5); g.fill();
    g.fillStyle = "#edd5ba";
    g.beginPath(); g.moveTo(-21, 5); g.quadraticCurveTo(-4, -19, 21, 1);
    g.quadraticCurveTo(2, 18, -21, 5); g.fill();
    g.clip();
    oval(0, 1, 10, 11, iris); oval(0, 1, 6, 6, INK);
    oval(-side * 4, -1, 2.6, 2.6, "#fff9ec");
    g.restore();
  }
  g.strokeStyle = "#4a1919"; g.lineCap = "round"; g.lineWidth = 4;
  g.beginPath(); g.moveTo(93, 252); g.quadraticCurveTo(128, 261, 163, 252); g.stroke();
  g.restore();
}

// The portrait uses one canvas the size of one cell in the game's existing
// face atlas. No new image file, scene node, shadow caster or draw call.
export function paintPortrait(figure) {
  const { kit, u, portrait: level } = figure;
  if (level === null || !kit.doc) return;
  const { THREE, doc } = kit;
  const skin = u.uSkin.value, hair = u.uHair.value, iris = u.uIris.value;
  const key = [level, skin.getHex(), hair.getHex(), iris.getHex(), figure.hairB].join("/");
  if (figure.portraitKey === key) return figure.portraitReady;
  if (!figure.portraitMap) {
    const c = doc.createElement("canvas");
    c.width = 256; c.height = 336;
    const t = figure.portraitMap = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;
    t.anisotropy = 4;
    u.uPortraitMap.value = t;
  }
  const t = figure.portraitMap, g = t.image.getContext("2d");
  figure.portraitKey = key;
  figure.portraitReady = null;
  drawFace(g, Math.min(2, level), "#" + skin.getHexString(), "#" + hair.getHexString(), "#" + iris.getHexString());
  u.uPortrait.value.y = 0;
  t.needsUpdate = true;
  if (level < 3 || !doc.defaultView) return;
  // Only adult cells. The style is a property of the rank, the person a
  // property of dress(). Loading can finish after the driver has changed.
  const cell = figure.hairB ? (skin.r < 0.25 ? 17 : 14) : (skin.r < 0.25 ? 9 : skin.r < 0.6 ? 4 : 0);
  kit.faces ??= sceneryImage("/textures/people_faces.webp").catch(() => null);
  return figure.portraitReady = kit.faces.then(image => {
    if (!image || figure.portraitKey !== key || figure.portraitMap !== t) return;
    const w = image.width / 6, h = image.height / 4;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (level === 3) g.filter = "blur(1.4px)";
    g.drawImage(image, (cell % 6) * w, Math.floor(cell / 6) * h, w, h, 0, 0, 256, 336);
    g.filter = "none";
    if (level === 3) inkPortrait(g, "#" + hair.getHexString(), "#" + iris.getHexString());
    u.uPortrait.value.y = 1;
    t.needsUpdate = true;
  });
}

// Pull facial relief toward a rounded craft shape in the early drawings.
// Leave the neck untouched and keep the rest coordinates for the artwork.
export const PORTRAIT_NORMAL = `
  float portraitRank = uPortrait.x;
  bool portraitHead = portraitRank >= 0.0 && uPortrait.y >= 0.0 && abs(aLook.x - 3.5) < 1.0;
  float portraitRound = portraitHead ? smoothstep(1.53, 1.60, position.y) * max(0.0, 1.0 - portraitRank * 0.28) : 0.0;
  if (portraitHead) {
    vec3 n = normalize(vec3(position.x * 0.9, (position.y - 1.668) * 0.54, position.z + 0.009));
    objectNormal = normalize(mix(objectNormal, n, min(0.99, 0.24 + portraitRound)));
  }`;

export const PORTRAIT_VERTEX = `
  if (portraitHead) {
    float front = smoothstep(0.02, 0.075, position.z);
    float collar = smoothstep(1.53, 1.60, position.y);
    float temple = abs(position.x) / 0.075;
    vLook.y = mix(vLook.y, 1.0, min(1.0, 0.25 + 1.13 * portraitRound));
    if (aLook.x > 3.5) {
      transformed += objectNormal * 0.0045;
      transformed.z += front * (0.002 + portraitRound * 0.004);
      float edge = 1.0 - smoothstep(1.719, 1.751, position.y);
      float parting = 0.004 + 0.009 * sin(45.0 * position.x - 1.0) + 0.004 * sin(169.0 * position.x);
      transformed.y += edge * smoothstep(0.03, 0.07, position.z) * parting;
    }
    float cheekSide = smoothstep(1.56, 1.615, position.y) * (1.0 - smoothstep(1.615, 1.68, position.y));
    transformed.x *= 1.0 + 0.35 * portraitRound + 0.069 * collar - (0.046 + 0.045 * portraitRound) * cheekSide;
    transformed.z = mix(transformed.z, transformed.z * 0.71 + front * (0.038 - abs(position.x) * 0.26), portraitRound);
    transformed.y -= collar * (position.y - 1.65) * 0.09;
    transformed.z -= (transformed.z - 0.08) * front * (0.21 + 0.51 * portraitRound);
    // Round over the crown into the forehead. Both scalp and hair follow
    // the same bend so a turn of the head never exposes the scalp.
    float crown = smoothstep(1.70, 1.79, position.y);
    transformed.y -= crown * (0.010 * temple * temple + 0.010 * front);
    transformed.z -= crown * 0.18 * max(0.0, position.z);
    transformed.x *= 1.0 - 0.046 * crown;
    if (aLook.x < 3.5 && front > 0.0) {
      float cheek = exp(-pow(abs(position.y - 1.642) * 24.0, 2.0));
      transformed.x += position.x * cheek * front * 0.07;
      transformed.y += front * 0.007 * (1.0 - smoothstep(1.59, 1.63, position.y));
      transformed.z -= (position.z - 0.08) * front * (0.04 + portraitRound * 0.05);
    }
  }`;

export const PORTRAIT_FRAGMENT = `
  else if ((part == 3 || part == 4) && uPortrait.x >= 0.0 && uPortrait.y >= 0.0) {
    float rank = uPortrait.x;
    vec3 p = vRest;
    float ax = abs(p.x);
    float rim = abs(dot(normalize(vNormal), normalize(vViewPosition)));
    float grain = figNoise(p * vec3(800.0, 900.0, 700.0));
    if (part == 4) {
      // Loose bands in the crayon fringe turn into individual strands.
      float lock = 0.5 + 0.5 * sin(430.0 * p.x + 280.0 * p.y + 40.0 * p.z + 9.0 * figNoise(p * 50.0));
      float strand = figNoise(vec3(p.x * 670.0 + p.y * 175.0, p.y * 49.0, p.z * 225.0));
      c = uHair * (0.55 + 0.90 * strand + 0.42 * lock);
      if (rank < 0.5) c = mix(c, vec3(0.45, 0.27, 0.14), (0.1 + 0.6 * step(0.78, lock)) * grain);
      else if (rank < 2.5) c = mix(c, vec3(0.3, 0.135, 0.06), step(0.89, lock) * smoothstep(1.72, 1.76, p.y) * 0.48);
      else {
        float comb = figNoise(vec3(p.x * 790.0 + p.y * 150.0, p.y * 53.0, p.z * 305.0));
        c = uHair * (0.26 + 1.6 * comb * comb + 1.6 * strand * strand + 0.87 * lock * comb);
      }
      figRough = rank < 2.5 ? 0.88 : 0.62 + 0.18 * strand;
    } else {
      float face = smoothstep(1.535, 1.57, p.y) * smoothstep(0.012, 0.060, p.z);
      float photo = uPortrait.y;
      float eyeX = ax - 0.031, eyeY = p.y - 1.675;
      float eyeH = rank < 1.5 ? 0.019 : (rank < 2.5 ? 0.012 : 0.0072);
      float eye = (1.0 - smoothstep(0.012, 0.022, abs(eyeX))) * (1.0 - smoothstep(eyeH * 0.5, eyeH * 1.6, abs(eyeY)));
      vec2 point = p.xy - uEye.xy * 0.006 * eye;
      vec2 uv = vec2(0.5 + point.x / 0.16, (1.78 - point.y) / 0.24);
      if (photo > 0.5) {
        // The centres of the irises are 94 pixels apart in a 256 by 336
        // cell. Lift the corners of the mouth a little for the podium.
        float smile = smoothstep(0.005, 0.028, ax) * exp(-pow(abs(p.y - 1.608) * 40.0, 2.0));
        uv = vec2(0.5 + point.x * 5.94, 0.467 + (1.675 - point.y + 0.008 * smile) * 4.19);
        face *= 1.0 - smoothstep(0.28, 0.418, abs(uv.x - 0.5));
      }
      vec3 painting = texture2D(uPortraitMap, clamp(uv, vec2(0.005), vec2(0.995))).rgb;
      c = uSkin * (0.95 + 0.1 * grain);
      if (photo > 0.5) {
        vec3 ink = painting;
        painting = uSkin * painting * 4.45;
        if (rank < 3.5) {
          float detail = max(smoothstep(1.685, 1.696, p.y), 1.0 - smoothstep(0.007, 0.017, abs(p.y - 1.608)));
          painting = mix(mix(uSkin, painting, 0.58), painting, detail);
          painting *= vec3(1.10, 1.025, 0.93);
          float paintedEye = (1.0 - smoothstep(0.014, 0.020, abs(eyeX))) * (1.0 - smoothstep(0.005, 0.009, abs(eyeY)));
          float pen = 1.0 - smoothstep(0.04, 0.18, ink.r) + smoothstep(0.27, 0.56, ink.r);
          painting = mix(painting, ink * 0.82, paintedEye * pen);
        } else {
          float pupil = length(vec2(abs(point.x) - 0.031, point.y - 1.675));
          painting = mix(painting, ink * vec3(1.05, 0.91, 0.80), eye * 0.4 * smoothstep(0.20, 0.5, ink.r));
          painting = mix(painting, uIris, (1.0 - smoothstep(0.004, 0.006, pupil)) * 0.29);
          vec2 glint = vec2(point.x - sign(p.x) * 0.031 + 0.0019, point.y - 1.6765);
          painting += vec3(0.55, 0.51, 0.42) * exp(-dot(glint, glint) * 560000.0);
        }
      }
      float shut = smoothstep(0.1, 0.85, uEye.z);
      float lid = 1.0 - smoothstep(0.0005, 0.0017, abs(eyeY + 0.001 - eyeX * eyeX * 12.0));
      painting = mix(painting, mix(uSkin, uHair, lid), eye * shut);
      if (rank < 0.5) painting *= 0.84 + 0.34 * grain;
      c = mix(c, painting, face);
      figRough = mix(rank < 2.5 ? 0.90 : 0.52, 0.22, face * eye * (1.0 - shut));
    }
    if (rank < 1.5) c = mix(rank < 0.5 ? vec3(0.10, 0.043, 0.019) : vec3(0.012, 0.008, 0.01), c, smoothstep(0.16, 0.33, rim));
  }`;
