import { blockyHead, caricatureHead, helmetHairHead, paperHead, potatoHead } from "./driver-heads.js";
// Rank changes the bare head only (0 = none/worst paper bag .. 5 = apex/perfect champion).
// Every look uses the same neck and head bones, eye line, gaze controls, collision envelope and helmet.
import { sceneryImage } from "./loader.js";

const INK = "#251918";
function drawFace(g, level, skin, hair, iris) {
  // 256 x 336 canvas texture mapped in 512 x 640 drawing coordinates.
  g.setTransform(0.5, 0, 0, 336 / 640, 0, 0);
  let seed = 76 + level * 31;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  const oval = (x, y, w, h, fill, angle = 0) => {
    g.fillStyle = fill;
    g.beginPath(); g.ellipse(x, y, w, h, angle, 0, 2 * Math.PI); g.fill();
  };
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

  if (level === 0) {
    // Level 0 (none): school-paper wax crayon mask taped onto a crumpled bag.
    g.fillStyle = "#bb8352";
    g.fillRect(0, 0, 512, 640);
    g.fillStyle = "#fff2cc";
    g.beginPath();
    for (const [x, y] of [[19, 76], [471, 38], [494, 549], [463, 584], [38, 605], [16, 283], [22, 259]]) g.lineTo(x, y);
    g.closePath(); g.fill();
    for (let i = 0; i < 12; i++) stroke("#468ada84", 2.6, [27, 106 + i * 43, 473, 72 + i * 43]);
    stroke("#f4525680", 3, [70, 73, 92, 598]);
    for (let i = 0; i < 42; i++) {
      const x = 49 + i * 9, y = 531 - Math.abs(i - 21) * 3;
      stroke(i % 4 ? "#fc884f37" : "#ffd30b47", 7 + 8 * random(), [x, y, x + 17, 172, x + 26, y - 50]);
    }
    stroke(INK, 9, [38, 382, 33, 276, 67, 175, 131, 138, 329, 135, 430, 167, 443, 283, 465, 318, 454, 428, 389, 502, 296, 544, 142, 532, 68, 450, 38, 348], true);
    for (let i = 0; i < 11; i++) {
      const x = i * 33 + 63;
      stroke(INK, 13, [x - 4, 189 + random() * 22, x + 13, 78 + random() * 61, x + 38, 180], true);
    }
    // Wildly mismatched ripped eye holes, backwards nose, crooked buck-tooth grin.
    stroke("#2d2942", 12, [83, 307, 85, 250, 107, 216, 164, 212, 204, 247, 202, 295, 167, 334, 111, 325, 79, 285], true);
    stroke("#1e3eab", 21, [130, 261, 141, 284, 152, 245, 133, 292, 149, 287, 157, 268, 124, 274], true);
    stroke("#2d2942", 11, [335, 258, 352, 225, 396, 243, 382, 279, 348, 285, 338, 252], true);
    stroke("#1e3eab", 18, [354, 240, 367, 276, 366, 246, 351, 268], true);
    stroke("#b54522", 13, [259, 258, 313, 335, 234, 348], true);
    stroke("#c2142e", 19, [91, 390, 145, 411, 227, 414, 319, 404, 412, 361, 343, 444, 268, 490, 159, 465, 96, 395], true);
    // Two goofy buck teeth
    g.fillStyle = "#fffef4";
    g.fillRect(216, 414, 30, 34);
    g.fillRect(252, 414, 28, 31);
    stroke("#972623", 7, [216, 414, 216, 448, 246, 448, 246, 414, 252, 414, 252, 445, 280, 445, 280, 414]);
    for (let i = 0; i < 5; i++) stroke("#e52c448c", 12, [87, 340 + i * 8, 157, 326 + i * 8], true);
    for (const [x, y, angle] of [[19, 126, -0.65], [381, 9, 0.57], [28, 543, 0.29], [371, 591, -0.48]]) {
      g.save(); g.translate(x, y); g.rotate(angle);
      g.fillStyle = "#ecd99acc"; g.fillRect(0, 0, 126, 39);
      stroke("#fff9d6ad", 3, [1, 4, 122, 4]);
      g.restore();
    }
    return;
  }

  if (level === 1) {
    // Level 1 (rookie): Lumpy Play-Doh potato face with rosy blotches, goofy brows & crooked derp grin.
    g.fillStyle = "#ffebc02a";
    g.fillRect(0, 0, 512, 640);
    for (let i = 0; i < 95; i++) {
      const x = random() * 512, y = random() * 640;
      oval(x, y, 4 + random() * 14, 3 + random() * 10, i % 2 ? "#7a442014" : "#fff5db1a", random() * 3);
    }
    // Rosy clay cheeks + freckles
    for (const [cx, cy] of [[126, 360], [388, 348]]) {
      const blush = g.createRadialGradient(cx, cy, 4, cx, cy, 62);
      blush.addColorStop(0, "#f24c48a8"); blush.addColorStop(1, "#f24c4800");
      oval(cx, cy, 62, 44, blush);
      for (let i = 0; i < 5; i++) oval(cx + (random() - 0.5) * 65, cy + (random() - 0.5) * 38, 4, 4, "#8b422888");
    }
    // Lopsided goofy crayon eyebrows (one way higher!)
    stroke(hair, 18, arc(162, 198, 56, -18), true);
    stroke(hair, 18, arc(352, 232, 48, 16), true);
    // Derpy lopsided open smile with tongue peeking out
    g.fillStyle = "#521a20";
    g.beginPath(); g.moveTo(132, 434); g.quadraticCurveTo(256, 392, 386, 444);
    g.bezierCurveTo(364, 528, 178, 540, 132, 434); g.closePath(); g.fill();
    g.save(); g.clip();
    oval(206, 424, 24, 28, "#fff8e6");
    oval(318, 432, 22, 24, "#fff8e6");
    oval(286, 512, 54, 34, "#f06868");
    g.restore();
    stroke(INK, 9, [132, 434, 210, 415, 310, 418, 386, 444]);
    return;
  }

  if (level === 2) {
    // Level 2 (bronze): Wooden crash-test peg-man with bold unibrow, startled mouth & cheek stripes.
    g.fillStyle = "#e8be7422";
    g.fillRect(0, 0, 512, 640);
    // Subtle woodgrain lines
    for (let i = 0; i < 28; i++) stroke("#6c421818", 3 + random() * 5, [0, i * 24, 256, i * 24 + (random() - 0.5) * 18, 512, i * 24 + (random() - 0.5) * 12]);
    // Bold single blocky unibrow across the entire forehead
    g.fillStyle = hair;
    g.fillRect(92, 186, 328, 34);
    stroke(INK, 5, [92, 186, 420, 186, 420, 220, 92, 220, 92, 186]);
    // Wide startled toy eyes
    for (const s of [-1, 1]) {
      const ex = 256 + s * 96, ey = 276;
      oval(ex, ey, 46, 46, INK);
      oval(ex, ey, 40, 40, "#fffdf2");
      oval(ex, ey, 22, 22, iris);
      oval(ex, ey, 11, 11, INK);
      oval(ex - 9, ey - 11, 8, 8, "#fff");
    }
    // Painted wooden rosy peg-doll spots
    for (const s of [-1, 1]) oval(256 + s * 138, 360, 32, 22, "#e0483878");
    // Surprised rectangular O-mouth with crisp black outline & teeth bar
    g.fillStyle = "#481c20";
    g.fillRect(184, 422, 144, 72);
    g.fillStyle = "#fff9e8";
    g.fillRect(190, 426, 132, 18);
    g.fillStyle = "#e8645a";
    g.fillRect(204, 476, 104, 14);
    stroke(INK, 8, [184, 422, 328, 422, 328, 494, 184, 494, 184, 422]);
    // Painted crash-test quartered chin marker
    g.fillStyle = "#f2c41e"; oval(256, 548, 22, 22, "#f2c41e");
    g.fillStyle = "#1a1a1c"; g.beginPath(); g.moveTo(256, 548); g.arc(256, 548, 22, 0, Math.PI / 2); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(256, 548); g.arc(256, 548, 22, Math.PI, Math.PI * 1.5); g.closePath(); g.fill();
    return;
  }

  if (level === 3) {
    // Level 3 (silver): Stylized arcade caricature — raised cocky brow, dimples, heroic smirk!
    g.fillStyle = "#ffd6a01a";
    g.fillRect(0, 0, 512, 640);
    for (const s of [-1, 1]) {
      const x = 256 + s * 98;
      const blush = g.createRadialGradient(x + s * 28, 355, 2, x + s * 28, 355, 62);
      blush.addColorStop(0, "#eb4d4488"); blush.addColorStop(1, "#eb4d4400");
      oval(x + s * 28, 355, 62, 40, blush);
      // Cheeky asymmetric eyebrows: left raised cockily, right lowered
      stroke(hair, 19, arc(x, s < 0 ? 196 : 214, 54, s < 0 ? -18 : 12));
      // Subtle eye rim shadows (3D eyes sit inside the sockets)
      stroke("#4d251a88", 6, arc(x, 260, 48, 12));
    }
    // Strong caricature nose bridge contour
    stroke("#8a4b3270", 8, [238, 270, 232, 336, 256, 352, 280, 336]);
    // Confident asymmetric wide toothy smirk
    g.fillStyle = "#4c1a20";
    g.beginPath(); g.moveTo(156, 444); g.quadraticCurveTo(265, 456, 378, 412);
    g.bezierCurveTo(354, 496, 214, 506, 156, 444); g.closePath(); g.fill();
    g.save(); g.clip();
    g.fillStyle = "#fff9ec";
    g.fillRect(160, 418, 224, 34);
    g.restore();
    stroke("#381518", 8, [156, 444, 265, 450, 378, 412]);
    // Dimple crease + heroic cleft chin!
    stroke("#7b3a2690", 6, [382, 392, 396, 422]);
    stroke("#7b3a2690", 7, [256, 514, 256, 546]);
    return;
  }

  // Level 4 (gold) fallback & Level 5 (apex) offline fallback: clean realistic painted face.
  g.fillStyle = "#ffce8a18";
  g.fillRect(0, 0, 512, 640);
  for (const s of [-1, 1]) {
    const x = 256 + s * 100;
    const blush = g.createRadialGradient(x + s * 26, 346, 2, x + s * 26, 346, 67);
    blush.addColorStop(0, "#ce3e3468"); blush.addColorStop(1, "#ff4b2e00");
    oval(x + s * 26, 346, 68, 46, blush);
    stroke(hair, 15, arc(x, 222, 56, 14));
    oval(x, 279, 52, 31, INK, -0.10 * s);
    oval(x, 281, 46, 25, "#fff8e8", -0.10 * s);
    const pupil = x - s * 5;
    oval(pupil, 280, 18, 23, iris);
    oval(pupil, 279, 11, 15, INK);
    oval(pupil - 6, 270, 6, 6, "#fff");
  }
  stroke("#713526", 6, [233, 351, 246, 356, 266, 356, 279, 351]);
  stroke("#81312a", 20, arc(256, 459, 69, -14));
  stroke("#401a19", 9, arc(256, 453, 79, -18));
  stroke("#ffbb83", 5, arc(256, 469, 27, -2));
}

// Create the additional geometry and its texture only for the unlocked
// close-up. Share them across replays and release them with the figure kit.
function loadChampion(kit) {
  const { THREE } = kit;
  kit.championReady ??= Promise.all([
    sceneryImage("/textures/driver-champion.webp"),
    import("./driver-champion.js"),
  ]).then(([image, { championGeometry }]) => {
    if (!image) return null;
    if (kit.disposed) { image.close?.(); return null; }
    const geometry = championGeometry(kit, kit.bones);
    const map = new THREE.Texture(image);
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false;
    map.anisotropy = 4;
    map.needsUpdate = true;
    return { geometry, map };
  }).catch(() => null);
  return kit.championReady;
}

const HEAD_BUILDERS = [paperHead, potatoHead, blockyHead, caricatureHead, helmetHairHead];

export function showPortrait(figure) {
  const active = figure.portraitBare ? figure.portrait ?? -1 : -1;
  const hero = active === 5 ? figure.champion : null;
  const custom = active >= 0 && active <= 4 ? figure.kit.heads?.[active] : null;
  figure.mesh.geometry = hero?.geometry ?? custom ?? figure.kit.geometry;
  figure.u.uPortraitMap.value = hero?.map ?? figure.portraitMap ?? figure.kit.mask;
  figure.u.uPortrait.value.x = active;
}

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
  if (level >= 0 && level <= 4) {
    kit.heads ??= [];
    kit.heads[level] ??= HEAD_BUILDERS[level](kit);
  }
  drawFace(g, level, "#" + skin.getHexString(), "#" + hair.getHexString(), "#" + iris.getHexString());
  u.uPortrait.value.y = 0;
  t.needsUpdate = true;
  if (level < 4 || !doc.defaultView) return;
  if (level === 5) return figure.portraitReady = loadChampion(kit).then(hero => {
    if (figure.portraitKey !== key || figure.portraitMap !== t || !hero) return;
    figure.champion = hero;
    showPortrait(figure);
  });
  // Level 4 (gold): adult photo face texture paired with wild static helmet hair.
  const cell = figure.hairB ? (skin.r < 0.25 ? 17 : 14) : (skin.r < 0.25 ? 9 : skin.r < 0.6 ? 4 : 0);
  kit.faces ??= sceneryImage("/textures/people_faces.webp").catch(() => null);
  return figure.portraitReady = kit.faces.then(image => {
    if (!image || figure.portraitKey !== key || figure.portraitMap !== t) return;
    const w = image.width / 6, h = image.height / 4;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(image, (cell % 6) * w, Math.floor(cell / 6) * h, w, h, 0, 0, 256, 336);
    u.uPortrait.value.y = 1;
    t.needsUpdate = true;
  });
}

// Keep vertex hooks for fallback geometry when offline on level 5.
export const PORTRAIT_NORMAL = `
  float portraitRank = max(0.0, uPortrait.x - 1.0);
  bool portraitHead = uPortrait.x >= 0.0 && uPortrait.y >= 0.0 && abs(aLook.x - 3.5) < 1.0;
  float portraitRound = portraitHead ? smoothstep(1.53, 1.60, position.y) * max(0.0, 1.0 - portraitRank * 0.49) : 0.0;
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
  else if (part == 15 || part == 16) {
    float grain = figNoise(vRest * 1370.0);
    float band = 0.035 * sin(vFigUv.x * 368.0);
    c = part == 15 ? texture2D(uPortraitMap, clamp(vFigUv, vec2(0.004), vec2(0.996))).rgb : vec3(.48, .26, .106) * (.9 + band);
    c *= .87 + .24 * grain;
    figRough = .98;
  }
  else if (part == 17) { c = uSkin * (.96 + .06 * figNoise(vRest * 320.0)); figRough = .62; }
  else if (part == 18) {
    // Custom sculpted wacky heads (levels 1..4): blend front canvas face smoothly into skin tone on sides/back.
    float rank = uPortrait.x;
    float front = smoothstep(0.005, 0.052, vRest.z) * (1.0 - smoothstep(0.32, 0.48, abs(vFigUv.x - 0.5)));
    vec3 skinCol = uSkin * (.94 + .12 * figNoise(vRest * 240.0));
    vec3 painted = texture2D(uPortraitMap, clamp(vFigUv, vec2(0.005), vec2(0.995))).rgb;
    if (rank > 3.5 && uPortrait.y > 0.5) {
      // Photo face tinting on level 4 (gold) so skin tone matches the rest of the body seamlessly.
      vec3 ink = painted;
      painted = uSkin * painted * 4.45;
      float ax = abs(vRest.x);
      float eye = (1.0 - smoothstep(0.011, 0.020, abs(ax - 0.031))) * (1.0 - smoothstep(0.004, 0.012, abs(vRest.y - 1.675)));
      painted = mix(painted, ink * vec3(1.05, 0.91, 0.80), eye * 0.42 * smoothstep(0.20, 0.50, ink.r));
      vec2 gp = vRest.xy - uEye.xy * 0.005 * eye;
      float pupil = length(vec2(abs(gp.x) - 0.031, gp.y - 1.675));
      painted = mix(painted, uIris, (1.0 - smoothstep(0.0038, 0.0058, pupil)) * 0.34);
      vec2 glint = vec2(gp.x - sign(vRest.x) * 0.031 + 0.0018, gp.y - 1.6765);
      painted += vec3(0.55, 0.51, 0.42) * exp(-dot(glint, glint) * 560000.0) * (1.0 - smoothstep(0.1, 0.8, uEye.z));
      float shut = smoothstep(0.1, 0.85, uEye.z);
      painted = mix(painted, uSkin * 0.86, eye * shut);
      figRough = mix(0.52, 0.22, eye * front * (1.0 - shut));
    } else {
      figRough = rank < 1.5 ? 0.86 : rank < 2.5 ? 0.56 : 0.62;
    }
    if (rank < 1.5) skinCol *= 0.92 + 0.16 * figNoise(vRest * 420.0);
    if (rank > 1.5 && rank < 2.5) skinCol = mix(skinCol, vec3(0.84, 0.66, 0.44) * (.9 + .1 * sin(vRest.y * 280.0)), 0.35);
    c = mix(skinCol, painted, front);
  }
  else if (part == 19) {
    // 3D wacky hair props (sprouts, plastic toupee, pompadour, mustache, static helmet-hair spikes).
    float rank = uPortrait.x;
    float strand = figNoise(vec3(vRest.x * 580.0, vRest.y * 95.0, vRest.z * 260.0));
    float lock = 0.5 + 0.5 * sin(vRest.x * 320.0 + vRest.y * 180.0 + 4.0 * figNoise(vRest * 60.0));
    if (rank < 1.5) { c = uHair * (0.78 + 0.36 * strand); figRough = 0.82; }
    else if (rank < 2.5) { c = uHair * (0.68 + 0.28 * lock); figRough = 0.34; figCoat = 0.35; }
    else if (rank < 3.5) { c = uHair * (0.58 + 0.58 * strand + 0.28 * lock); figRough = 0.32; figCoat = 0.32; }
    else { c = uHair * (0.48 + 0.86 * strand + 0.34 * lock); figRough = 0.48 + 0.16 * strand; }
  }
  else if (part == 20) {
    // Glossy 3D eyeballs / googly eyes with gaze tracking & blink lid.
    vec2 g = vFigUv - 0.5 - vec2(uEye.x * 0.10, -uEye.y * 0.08);
    float d = length(g);
    float shut = smoothstep(0.25, 0.90, uEye.z);
    vec3 eyeC = vec3(0.96, 0.94, 0.90);
    eyeC = mix(eyeC, uIris, 1.0 - smoothstep(0.18, 0.22, d));
    eyeC = mix(eyeC, vec3(0.02, 0.02, 0.03), 1.0 - smoothstep(0.09, 0.12, d));
    float glint = exp(-dot(g - vec2(-0.07, -0.08), g - vec2(-0.07, -0.08)) * 220.0);
    eyeC += vec3(0.85) * glint;
    float lid = smoothstep(0.02, 0.08, (0.5 - shut) - vFigUv.y + 0.5) * step(0.1, shut);
    c = mix(eyeC, uSkin * 0.86, clamp(lid * 0.95, 0.0, 1.0));
    figRough = mix(0.10, 0.65, shut);
    figCoat = 0.72 * (1.0 - shut);
  }
  else if (part == 21) {
    // Accent props: duct tape on level 0, yellow/black crash-test fiducial discs on level 2.
    if (uPortrait.x < 0.5) {
      float mesh = 0.92 + 0.08 * sin(vFigUv.x * 90.0) * sin(vFigUv.y * 90.0);
      c = vec3(0.56, 0.58, 0.60) * mesh;
      figRough = 0.52;
      figMetal = 0.18;
    } else {
      vec2 q = vFigUv - 0.5;
      float quad = step(0.0, q.x * q.y);
      c = mix(vec3(0.95, 0.76, 0.08), vec3(0.05, 0.05, 0.06), quad);
      figRough = 0.36;
      figCoat = 0.25;
    }
  }
  else if (part >= 11 && part <= 14) {
    vec3 p = vRest;
    float x = p.x * 4000.0, y = vFigUv.y, side = 1230.0 - p.z * 4000.0;
    // Clamp lookups cleanly inside the subject's skin/hair in driver-champion.webp
    // so rear, nape and ear views never bleed into the light-grey studio backdrop!
    float fx = clamp(371.0 + x + 5.0 * exp(-pow(abs(y - 509.0) / 165.0, 2.0)), 118.0, 636.0);
    float sx = clamp(side, 910.0, 1438.0);
    float frontY = clamp(y, 28.0, 922.0), profileY = clamp(y, 50.0, 900.0);
    float lateral = vFigUv.x;
    float specEye = 0.0;
    float hairMask = 0.0;
    if (part == 11) {
      vec2 iris = vec2(x - sign(x) * 120.0, y - 462.0);
      float eye = (1.0 - smoothstep(47.0, 62.0, abs(iris.x))) * (1.0 - smoothstep(14.0, 21.0, abs(iris.y)));
      float shut = smoothstep(.0, .93, uEye.z);
      float lens = 1.0 - smoothstep(24.0, 48.0, abs(iris.x));
      fx -= lens * eye * uEye.x * 10.0;
      frontY += lens * eye * uEye.y * 4.0;
      float seam = 473.0 - iris.x * iris.x * .0021;
      float lid = (1.0 - smoothstep(54.0, 66.0, abs(iris.x))) * (1.0 - smoothstep(16.0, 36.0, abs(iris.y)));
      frontY -= lid * shut * (frontY < seam ? 26.0 + .53 * (frontY - 458.0) : -15.0);
      specEye = eye * (1.0 - shut);
      // Sample rich dark textured hair over the crown and behind the ear/temple
      // down to a tapered nape hairline — zero jaw-strap line and zero grey bleed!
      float backEdge = mix(1275.0, 1410.0, smoothstep(260.0, 440.0, y));
      float backHair = smoothstep(backEdge, backEdge + 65.0, side) * (1.0 - smoothstep(690.0, 775.0, y));
      float crownHair = 1.0 - smoothstep(145.0, 240.0, y);
      hairMask = clamp(max(backHair, crownHair), 0.0, 1.0);
      if (hairMask > 0.01) {
        sx = clamp(1140.0 + mod(abs(x) * 0.65 + y * 0.35, 250.0), 1120.0, 1410.0);
        profileY = clamp(95.0 + mod(y * 0.55 + side * 0.25, 195.0), 75.0, 300.0);
        lateral = max(lateral, hairMask);
      }
      if (y < 230.0) {
        fx = mix(fx, 374.0 + .73 * x, 1.0 - smoothstep(115.0, 223.0, y));
      }
    } else if (part == 12) {
      // Neck: stay strictly inside warm neck skin (never grey backdrop or harsh stripe).
      fx = clamp(372.0 + x * .55, 265.0, 480.0);
      frontY = clamp(935.0 + 68.0 * smoothstep(730.0, 1180.0, y), 925.0, 1008.0);
      sx = clamp(1185.0 + (side - 1250.0) * 0.38, 1130.0, 1330.0);
      profileY = clamp(905.0 + 82.0 * smoothstep(740.0, 1180.0, y), 895.0, 995.0);
      lateral = smoothstep(.20, .82, abs(x) / 210.0 + step(1240.0, side));
      lateral = min(1.0, lateral);
    } else if (part == 13) {
      // Ears: stay inside ear/cheek skin area.
      lateral = mix(.35, .95, smoothstep(245.0, 295.0, abs(x)));
      sx = clamp(1415.0 + (side - 1383.0) * 0.45, 1378.0, 1468.0);
      profileY = clamp(y, 465.0, 645.0);
      fx = clamp(fx, 118.0, 628.0);
    } else {
      // 3D sculpted hair locks: sample deep dark textured strands from crown hair mass.
      fx = clamp(1180.0 + 180.0 * vFigUv.x + 35.0 * sin(.015 * side + .009 * y), 1060.0, 1390.0);
      frontY = clamp(150.0 + 85.0 * sin(.013 * side + .008 * y), 70.0, 280.0);
      sx = fx; profileY = frontY;
      lateral = 1.0;
      hairMask = 1.0;
    }
    vec2 size = vec2(1536.0, 1024.0);
    vec3 a = texture2D(uPortraitMap, vec2(fx, frontY) / size).rgb;
    vec3 b = texture2D(uPortraitMap, vec2(sx, profileY) / size).rgb;
    c = mix(a, b, lateral);
    if (part == 11 && hairMask > 0.0) {
      float strand = 0.72 + 0.48 * figNoise(vec3(p.x * 680.0, p.y * 120.0, p.z * 280.0));
      vec3 deepHair = mix(vec3(0.055, 0.036, 0.025), b * vec3(0.95, 0.88, 0.82), 0.78) * strand;
      c = mix(c, deepHair, hairMask);
    }
    if (part == 14) {
      float strand = 0.74 + 0.52 * figNoise(vec3(p.x * 620.0 + p.y * 140.0, p.y * 90.0, p.z * 240.0));
      c = min(c, vec3(0.24, 0.17, 0.12)) * strand * 1.18;
    }
    if (part == 12) {
      // Soft natural hair-edge shadow at top back of nape instead of a hard seam.
      float napeFade = smoothstep(745.0, 610.0, y) * smoothstep(1275.0, 1385.0, side);
      c = mix(c, vec3(0.08, 0.055, 0.04) * (.9 + .2 * figNoise(p * 420.0)), napeFade * 0.72);
    }
    if (part == 11) {
      float irisDist = length(vec2(abs(fx - 376.0) - 120.0, frontY - 462.0));
      c *= 1.0 - .52 * specEye * (1.0 - smoothstep(7.0, 12.0, irisDist));
      float lash = abs(y - 473.0 + pow(abs(abs(x) - 120.0), 2.0) * .0021);
      c *= 1.0 - .84 * step(0.0, p.z) * smoothstep(.5, .9, uEye.z) * (1.0 - smoothstep(1.0, 3.8, lash)) * (1.0 - smoothstep(37.0, 57.0, abs(abs(x) - 120.0)));
    }
    float isHair = max(hairMask, part == 14 ? 1.0 : 1.0 - smoothstep(.023, .11, c.r));
    figRough = mix(.54 - .07 * figNoise(p * 1600.0), .62, isHair);
    figRough = mix(figRough, .15, specEye);
    figCoat = .30 * specEye + .08 * (part == 14 ? 1.0 : 0.0);
    c *= vec3(1.08, 1.05, 1.04);
    totalEmissiveRadiance += c * (.075 + .10 * specEye);
  }
  else if ((part == 3 || part == 4) && uPortrait.x >= 0.0 && uPortrait.y >= 0.0) {
    // Offline fallback on the base figure head when driver-champion.webp fails to load.
    vec3 p = vRest;
    float ax = abs(p.x);
    float grain = figNoise(p * vec3(800.0, 900.0, 700.0));
    if (part == 4) {
      float lock = 0.5 + 0.5 * sin(430.0 * p.x + 280.0 * p.y + 40.0 * p.z + 9.0 * figNoise(p * 50.0));
      float strand = figNoise(vec3(p.x * 670.0 + p.y * 175.0, p.y * 49.0, p.z * 225.0));
      c = uHair * (0.45 + 0.90 * strand + 0.42 * lock);
      figRough = 0.62 + 0.18 * strand;
    } else {
      float face = smoothstep(1.535, 1.57, p.y) * smoothstep(0.012, 0.060, p.z);
      float eyeX = ax - 0.031, eyeY = p.y - 1.675;
      float eye = (1.0 - smoothstep(0.012, 0.022, abs(eyeX))) * (1.0 - smoothstep(0.004, 0.012, abs(eyeY)));
      vec2 point = p.xy - uEye.xy * 0.006 * eye;
      vec2 uv = vec2(0.5 + point.x / 0.16, (1.78 - point.y) / 0.24);
      vec3 painting = texture2D(uPortraitMap, clamp(uv, vec2(0.005), vec2(0.995))).rgb;
      c = uSkin * (0.95 + 0.1 * grain);
      float shut = smoothstep(0.1, 0.85, uEye.z);
      float lid = 1.0 - smoothstep(0.0005, 0.0017, abs(eyeY + 0.001 - eyeX * eyeX * 12.0));
      painting = mix(painting, mix(uSkin, uHair, lid), eye * shut);
      c = mix(c, painting, face);
      figRough = mix(0.52, 0.22, face * eye * (1.0 - shut));
    }
  }`;
