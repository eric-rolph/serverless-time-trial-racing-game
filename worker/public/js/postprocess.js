// Half-float MSAA capture, filtered bloom, contact shading from scene depth,
// AgX display transform and sub-code-value dithering for sky gradients.
//
// Graceful fallback ladder:
//   WebGL2 RGBA16F MSAA (4x) → WebGL2 RGBA16F (0x) → direct renderer.render().
// Zero per-frame allocations inside render().
import * as THREE from "../vendor/three.module.js";

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// Pass 1: Karis-weighted 5-tap Dual Kawase downsample + quadratic soft-knee
// bright-pass extraction into half-res mip1. Kills single-pixel specular
// fireflies on wet tarmac/carbon while preserving wide HDR energy on brake
// rotors, headlights, FIA gantry LEDs, exhaust flames, and solar corona.
const BRIGHT_EXTRACT_FRAG = /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;

vec3 softPrefilter(vec3 c, float threshold, float knee) {
  c = clamp(c, vec3(0.0), vec3(8.0));
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - threshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 1e-5);
  float contrib = max(soft, br - threshold) / max(br, 1e-5);
  return c * contrib;
}

float karisWeight(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return 1.0 / (1.0 + luma);
}

void main() {
  vec2 o = uTexelSize;
  vec3 c0 = softPrefilter(texture2D(uTex, vUv).rgb, uThreshold, uKnee);
  vec3 c1 = softPrefilter(texture2D(uTex, vUv + vec2(-o.x, -o.y)).rgb, uThreshold, uKnee);
  vec3 c2 = softPrefilter(texture2D(uTex, vUv + vec2( o.x, -o.y)).rgb, uThreshold, uKnee);
  vec3 c3 = softPrefilter(texture2D(uTex, vUv + vec2(-o.x,  o.y)).rgb, uThreshold, uKnee);
  vec3 c4 = softPrefilter(texture2D(uTex, vUv + vec2( o.x,  o.y)).rgb, uThreshold, uKnee);

  float w0 = 0.500 * karisWeight(c0);
  float w1 = 0.125 * karisWeight(c1);
  float w2 = 0.125 * karisWeight(c2);
  float w3 = 0.125 * karisWeight(c3);
  float w4 = 0.125 * karisWeight(c4);

  vec3 sum = c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3 + c4 * w4;
  float wSum = max(w0 + w1 + w2 + w3 + w4, 1e-5);
  gl_FragColor = vec4(sum / wSum, 1.0);
}`;

// Downsample pass: 5-tap Dual Kawase filter (13-pixel effective footprint via
// bilinear filtering across half-pixel boundaries).
const KAWASE_DOWN_FRAG = /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uTexelSize;
varying vec2 vUv;

void main() {
  vec2 o = uTexelSize;
  vec3 sum = texture2D(uTex, vUv).rgb * 0.5;
  sum += texture2D(uTex, vUv + vec2(-o.x, -o.y)).rgb * 0.125;
  sum += texture2D(uTex, vUv + vec2( o.x, -o.y)).rgb * 0.125;
  sum += texture2D(uTex, vUv + vec2(-o.x,  o.y)).rgb * 0.125;
  sum += texture2D(uTex, vUv + vec2( o.x,  o.y)).rgb * 0.125;
  gl_FragColor = vec4(max(sum, vec3(0.0)), 1.0);
}`;

// Upsample pass: 9-tap tent filter (1-2-1 / 2-4-2 / 1-2-1) additively merged
// with the finer mip level for zero boxy artifacts and wide cinematic halation.
const KAWASE_UP_FRAG = /* glsl */ `
uniform sampler2D uLowTex;
uniform sampler2D uHighTex;
uniform vec2 uTexelSize;
uniform float uRadius;
uniform float uLowWeight;
varying vec2 vUv;

void main() {
  vec2 d = uTexelSize * uRadius;
  vec3 s  = texture2D(uLowTex, vUv + vec2(-d.x,  d.y)).rgb;
  s      += texture2D(uLowTex, vUv + vec2( 0.0,  d.y)).rgb * 2.0;
  s      += texture2D(uLowTex, vUv + vec2( d.x,  d.y)).rgb;
  s      += texture2D(uLowTex, vUv + vec2(-d.x,  0.0)).rgb * 2.0;
  s      += texture2D(uLowTex, vUv                   ).rgb * 4.0;
  s      += texture2D(uLowTex, vUv + vec2( d.x,  0.0)).rgb * 2.0;
  s      += texture2D(uLowTex, vUv + vec2(-d.x, -d.y)).rgb;
  s      += texture2D(uLowTex, vUv + vec2( 0.0, -d.y)).rgb * 2.0;
  s      += texture2D(uLowTex, vUv + vec2( d.x, -d.y)).rgb;
  vec3 up = s * (1.0 / 16.0);
  vec3 hi = texture2D(uHighTex, vUv).rgb;
  gl_FragColor = vec4(max(hi + up * uLowWeight, vec3(0.0)), 1.0);
}`;

const IGN_GLSL = /* glsl */ `
// Interleaved Gradient Noise (Jimenez) for triangular-PDF 8-bit de-banding & AO rotation
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
`;

const DISPLAY_GLSL = /* glsl */ `
vec3 linearToSRGB(vec3 c) {
  vec3 safe = max(c, vec3(0.0));
  vec3 lo = safe * 12.92;
  vec3 hi = 1.055 * pow(max(safe, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), safe));
}
${IGN_GLSL}
`;

// Pass A (Half-Res Horizon Contact AO): 8 IGN-rotated horizon taps reconstructing
// edge-preserving view-space normal from uDepth; outputs vec4(ao, linearZ, 0, 1).
const SSAO_FRAG = /* glsl */ `
uniform highp sampler2D uDepth;
uniform mat4 uProjectionInverse;
uniform float uStillPhase;
varying vec2 vUv;
${IGN_GLSL}
float viewDistance(vec2 uv) {
  float z = textureLod(uDepth, clamp(uv, vec2(0.0005), vec2(0.9995)), 0.0).x * 2.0 - 1.0;
  return 1.0 / (uProjectionInverse[2][3] * z + uProjectionInverse[3][3]);
}

void main() {
  vec2 sizePx = vec2(textureSize(uDepth, 0));
  vec2 texel = 1.0 / sizePx;
  vec2 uv = (floor(vUv * sizePx) + 0.5) * texel;
  float z = viewDistance(uv);
  if (z >= 58.0 || z <= 0.0) {
    gl_FragColor = vec4(1.0, clamp(z, 0.0, 1000.0), 0.0, 1.0);
    return;
  }

  vec2 inverseFocal = vec2(uProjectionInverse[0][0], uProjectionInverse[1][1]);
  vec2 perPixel = 2.0 * inverseFocal * texel;
  vec3 ray = vec3((uv * 2.0 - 1.0) * inverseFocal + uProjectionInverse[3].xy, -1.0);

  // Pick the shallower depth step before reconstructing the normal so thin
  // suspension wishbones, wings and pillars never borrow background normals.
  vec2 x = vec2(texel.x, 0.0), y = vec2(0.0, texel.y);
  float l = viewDistance(uv - x), r = viewDistance(uv + x);
  float b = viewDistance(uv - y), t = viewDistance(uv + y);
  vec2 side = vec2(abs(z - l) < abs(r - z) ? -1.0 : 1.0, abs(z - b) < abs(t - z) ? -1.0 : 1.0);
  vec2 depth = vec2(side.x < 0.0 ? l : r, side.y < 0.0 ? b : t);
  vec2 dz = (depth - z) * side;
  vec3 dx = ray * dz.x + vec3(perPixel.x * depth.x, 0.0, 0.0);
  vec3 dy = ray * dz.y + vec3(0.0, perPixel.y * depth.y, 0.0);
  vec3 n = cross(dx, dy);
  n *= inversesqrt(max(dot(n, n), 1e-21));

  float scale = perPixel.y * z;
  float radius = clamp(z * 0.078, 0.082, 0.68);
  float size = clamp(radius / max(scale, 1e-6), 3.0, 34.0);
  float occlusion = 0.0;
  float rotAng = ign(gl_FragCoord.xy) * 6.2831853 + uStillPhase;
  vec2 dir = vec2(cos(rotAng), sin(rotAng));
  const int TAPS = 8;
  for (int i = 0; i < TAPS; ++i) {
    float f = (float(i) + 0.5) / float(TAPS);
    vec2 offset = round(dir * (1.0 + size * f * f));
    float tapZ = viewDistance(uv + offset * texel);
    vec3 v = ray * (tapZ - z) + vec3(offset * perPixel * tapZ, 0.0);
    float d2 = max(dot(v, v), 1e-7);
    float above = max(dot(n, v) * inversesqrt(d2) - 0.10, 0.0);
    float falloff = max(0.0, 1.0 - d2 / (radius * radius));
    occlusion += above * falloff * falloff;
    dir = mat2(-0.737369, 0.67549, -0.67549, -0.737369) * dir;
  }
  float ao = 1.0 - min(0.66, occlusion * (2.45 / float(TAPS))) * (1.0 - smoothstep(28.0, 58.0, z));
  gl_FragColor = vec4(clamp(ao, 0.0, 1.0), min(z, 1000.0), 0.0, 1.0);
}`;

// Pass B & C (Separable 5-Tap Depth-Aware Bilateral Blur): removes half-res
// horizon stipple across smooth cockpit cowls & car flanks while edge-stopping
// cleanly across wheels, front wings and halo/pillars (zero silhouette halos).
const AO_BLUR_FRAG = /* glsl */ `
uniform highp sampler2D uTex;
uniform vec2 uDir;
varying vec2 vUv;

void main() {
  vec2 center = textureLod(uTex, vUv, 0.0).rg;
  float centerAO = center.r;
  float centerZ = center.g;
  if (centerZ >= 58.0 || centerZ <= 0.0) {
    gl_FragColor = vec4(1.0, centerZ, 0.0, 1.0);
    return;
  }
  float invSigmaZ = 1.0 / max(0.08, centerZ * 0.045);
  float sum = centerAO * 0.30;
  float wSum = 0.30;

  vec2 s;
  float w;

  s = textureLod(uTex, clamp(vUv - uDir * 2.0, vec2(0.001), vec2(0.999)), 0.0).rg;
  w = 0.12 * exp(-abs(s.g - centerZ) * invSigmaZ);
  sum += s.r * w; wSum += w;

  s = textureLod(uTex, clamp(vUv - uDir, vec2(0.001), vec2(0.999)), 0.0).rg;
  w = 0.23 * exp(-abs(s.g - centerZ) * invSigmaZ);
  sum += s.r * w; wSum += w;

  s = textureLod(uTex, clamp(vUv + uDir, vec2(0.001), vec2(0.999)), 0.0).rg;
  w = 0.23 * exp(-abs(s.g - centerZ) * invSigmaZ);
  sum += s.r * w; wSum += w;

  s = textureLod(uTex, clamp(vUv + uDir * 2.0, vec2(0.001), vec2(0.999)), 0.0).rg;
  w = 0.12 * exp(-abs(s.g - centerZ) * invSigmaZ);
  sum += s.r * w; wSum += w;

  gl_FragColor = vec4(clamp(sum / max(wSum, 1e-5), 0.0, 1.0), centerZ, 0.0, 1.0);
}`;

// Eight subpixel positions, symmetric about the lens axis.
const STILL_SAMPLES = [[1,-3],[-1,3],[5,1],[-3,-5],[-5,5],[-7,-1],[3,7],[7,-7]];
const RESOLVE_STILL = /* glsl */ `
uniform sampler2D uImage;
varying vec2 vUv;
${DISPLAY_GLSL}
void main(){
  vec3 color = texture2D(uImage,vUv).rgb;
  float noise = ign(gl_FragCoord.xy)-ign(gl_FragCoord.xy+vec2(17.1,31.7));
  gl_FragColor = vec4(clamp(linearToSRGB(color)+noise/255.,0.,1.),1.);
}`;

// Final composite: speed-reactive peripheral radial
// motion rush (center apex sightline kept 100% razor sharp), HDR bloom merge,
// exposure, 2026 AgX Filmic Punchy tone mapping, optical lens vignette,
// exact linear→sRGB transfer, and triangular-PDF dithering.
const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D uScene;
uniform highp sampler2D uDepth;
uniform sampler2D uAO;
uniform mat4 uProjectionInverse;
uniform vec2 uLens; // focus plane in metres, far blur radius at 900p
uniform sampler2D uBloom;
uniform float uExposure;
uniform float uBloomStrength;
uniform float uSpeedNorm;
uniform float uWetness;
uniform float uCockpit;
uniform float uTime;
uniform float uRenderScale;
#ifdef STILL
uniform float uWeight;
#endif
varying vec2 vUv;

// AgX linear sRGB → AgX Inset matrix (GLSL column-major)
const mat3 AGX_INSET = mat3(
  0.842479062253094,  0.0423282422610123, 0.0423756549057051,
  0.0784335999999992, 0.878468636469772,  0.0784336,
  0.0792237451477643, 0.0791661274605434, 0.879142973793104
);

// AgX Outset matrix → Display sRGB primaries (GLSL column-major)
const mat3 AGX_OUTSET = mat3(
   1.19687900512017,   -0.0528968517574562, -0.0529716355144438,
  -0.0980208811401368,  1.15190312990417,   -0.0980434501171241,
  -0.0990297440797205, -0.0989611768448433,  1.15107367264116
);

vec3 agxDefaultContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return + 15.5     * x4 * x2
         - 40.14    * x4 * x
         + 31.96    * x4
         - 6.868    * x2 * x
         + 0.4298   * x2
         + 0.1191   * x
         - 0.00232;
}

vec3 agxFilmicPunchy(vec3 hdr) {
  const float minEv = -12.47393;
  const float maxEv =  4.026069;
  const vec3 lw = vec3(0.2126, 0.7152, 0.0722);

  vec3 val = AGX_INSET * max(hdr, vec3(0.0));
  val = clamp(log2(max(val, vec3(1e-10))), minEv, maxEv);
  val = (val - minEv) / (maxEv - minEv);
  val = clamp(agxDefaultContrastApprox(val), 0.0, 1.0);

  // Filmic Punchy Look: deep grounded shadow floor, crisp dynamic contrast, vivid motorsport hues
  val = pow(max(val * 1.052, vec3(1e-6)), vec3(1.175));
  float luma = dot(val, lw);
  val = mix(vec3(luma), val, 1.14);

  val = AGX_OUTSET * val;
  val = clamp(val, 0.0, 1.0);
  // AgX curve outputs ~2.2-encoded values; return linear for vignette + exact sRGB transfer
  return pow(max(val, vec3(1e-6)), vec3(2.2));
}

${DISPLAY_GLSL}

// Perspective depth maps 1/z to the clip range. Only the W row of the
// inverse changes along a ray, even for a shifted grid or still projection.
float viewDistance(vec2 uv) {
  float z = textureLod(uDepth, uv, 0.).x * 2.0 - 1.0;
  return 1.0 / (uProjectionInverse[2][3] * z + uProjectionInverse[3][3]);
}

// Keep the whole chassis sharp. The circle of confusion tends to a fixed
// size at infinity. Reject in-focus taps so fine suspension and wing edges
// don't tint the landscape. Driving cameras skip this pass entirely.
float defocus(float z) {
  return smoothstep(.0, .83, max(abs(z-uLens.x)-2.55, 0.)/max(z, .1));
}
vec3 lensColor(vec3 color, vec2 uv) {
  float amount = defocus(viewDistance(uv));
  if (amount < .04) return color;
  vec2 size = vec2(textureSize(uScene, 0));
  vec2 radius = (uLens.y / 900.0) * amount * vec2(size.y / size.x, 1.0);
  float baseAngle = ign(gl_FragCoord.xy) * 6.2831853;
  #ifdef STILL
    baseAngle += 2.3999632 / max(uWeight, 0.05);
  #endif
  vec2 dir = vec2(cos(baseAngle), sin(baseAngle));
  const vec3 lumaW = vec3(0.2126, 0.7152, 0.0722);
  float cLuma = max(0.0, dot(color, lumaW));
  #ifdef STILL
    float cWeight = 1.0 + 0.42 * smoothstep(0.85, 3.2, cLuma);
  #else
    float cWeight = 1.0 / (1.0 + 0.35 * cLuma);
  #endif
  vec3 accum = color * cWeight;
  float weights = cWeight;
  for (int i = 0; i < 28; ++i) {
    float t = (float(i) + 0.5) / 28.0;
    vec2 tap = clamp(uv + dir * radius * sqrt(t), vec2(0.001), vec2(0.999));
    float w = smoothstep(0.0, 0.7 * amount, defocus(viewDistance(tap))) * (1.0 - 0.30 * t);
    vec3 tapCol = textureLod(uScene, tap, 0.0).rgb;
    float tapLuma = max(0.0, dot(tapCol, lumaW));
    #ifdef STILL
      float hiBoost = 1.0 + 0.42 * smoothstep(0.85, 3.2, tapLuma);
      float tw = w * hiBoost;
    #else
      float karis = 1.0 / (1.0 + 0.35 * tapLuma);
      float tw = w * karis;
    #endif
    accum += tw * tapCol;
    weights += tw;
    dir = mat2(-0.73736888, 0.67549029, -0.67549029, -0.73736888) * dir;
  }
  return accum / max(weights, 1e-5);
}

void main() {
  vec2 centered = vUv - 0.5;
  // Slightly wider horizontal safe zone for wide monitors / apex focus
  vec2 radVec = vec2(centered.x * 1.05, centered.y * 1.12);
  float r2 = dot(radVec, radVec);

  // Strictly zero below ~110 km/h (speedNorm ~0.40), smooth ramp toward 250+ km/h
  float speedFactor = smoothstep(0.40, 1.0, clamp(uSpeedNorm, 0.0, 1.0));
  // Strict apex-protection mask: center 26% radius stays 100% untouched
  float edgeMask = smoothstep(0.075, 0.44, r2);

  // Preserve full green/red/blue alignment for braking points and cockpit
  // instruments. Limit peripheral softness to two physical pixels.
  vec2 sampleUv = vUv;
  // Subtle peripheral wet-weather visor micro-beads (cockpit camera only, strictly outside central sightline)
  float dropSpec = 0.0;
  float dropEdge = 0.0;
  if (uCockpit > 0.5 && uWetness > 0.30 && uLens.y <= 0.0 && r2 > 0.16) {
    float dropRim = smoothstep(0.16, 0.54, r2) * smoothstep(0.30, 0.85, uWetness);
    if (dropRim > 0.01) {
      vec2 aspectUv = vec2(vUv.x * 1.77, vUv.y);
      float spdBoost = 0.65 + 0.55 * clamp(uSpeedNorm, 0.0, 1.0);
      for (int dl = 0; dl < 2; dl++) {
        float scale = dl == 0 ? 12.5 : 18.5;
        float colId = floor(aspectUv.x * scale);
        float colHash = fract(sin(colId * 91.7 + float(dl) * 37.3) * 43758.5453);
        float fallSpd = (0.045 + 0.075 * colHash) * spdBoost;
        vec2 grid = vec2(aspectUv.x * scale, aspectUv.y * scale + uTime * fallSpd + colHash * 13.0);
        vec2 cell = floor(grid);
        vec2 f = fract(grid) - 0.5;
        float h = fract(sin(dot(cell, vec2(127.1, 311.7)) + float(dl) * 53.1) * 43758.5453);
        if (h > 0.64) {
          float life = fract(uTime * (0.16 + 0.14 * fract(h * 13.7)) + h * 7.3);
          float fade = sin(life * 3.14159265);
          vec2 j = vec2((fract(h * 19.3) - 0.5) * 0.34, (fract(h * 47.7) - 0.5) * 0.22 - (life - 0.5) * 0.16);
          vec2 d = f - j;
          d.y *= 0.82;
          float rad = (0.065 + fract(h * 71.1) * 0.085) * (0.55 + 0.45 * fade);
          float dist = length(d);
          if (dist < rad) {
            float dome = smoothstep(rad, rad * 0.16, dist) * fade;
            sampleUv -= d * (0.042 * dome * dropRim);
            dropSpec += smoothstep(0.52, 0.94, dot(normalize(d + vec2(0.0001)), vec2(-0.45, 0.89))) * dome * dropRim * 0.22;
            dropEdge = max(dropEdge, smoothstep(rad * 0.72, rad, dist) * 0.22 * dome * dropRim);
          }
        }
      }
    }
  }
  vec2 baseUv = clamp(sampleUv, vec2(0.001), vec2(0.999));
  vec3 sceneCol = texture2D(uScene, baseUv).rgb;
  // Reconstruct detail at output resolution with a contrast-limited
  // cross filter BEFORE visor drops and bilateral contact AO so adaptive
  // scaling never mixes raw un-occluded neighbors back over contact shadows.
  if (uRenderScale < .999 && uLens.y <= .0) {
    vec2 px = 1./vec2(textureSize(uScene,0));
    vec3 n = textureLod(uScene,baseUv+vec2(0.,px.y),0.).rgb;
    vec3 s = textureLod(uScene,baseUv-vec2(0.,px.y),0.).rgb;
    vec3 w = textureLod(uScene,baseUv-vec2(px.x,0.),0.).rgb;
    vec3 e = textureLod(uScene,baseUv+vec2(px.x,0.),0.).rgb;
    vec3 lo = min(min(n,s),min(w,e)), hi = max(max(n,s),max(w,e));
    vec3 detail = sceneCol - .25*(n+s+e+w);
    float gain = min(.52, (1.-uRenderScale)*1.8);
    // Do not boost the bright staircase along thin markings, cockpit
    // framing and fences. Average along the local edge, never across it.
    const vec3 Y = vec3(.2126,.7152,.0722);
    float contrast = dot(hi-lo,Y) / (.045 + dot(hi+lo,Y));
    float edge = smoothstep(.32,.67,contrast);
    sceneCol = clamp(sceneCol + (1.-edge)*gain*detail, min(sceneCol,lo), max(sceneCol,hi));
    if (edge > .02) {
      vec2 gradient = vec2(dot(e-w,Y),dot(n-s,Y));
      vec2 tangent = vec2(-gradient.y,gradient.x);
      tangent *= .58 * inversesqrt(dot(gradient,gradient) + 1e-6);
      vec3 along = .5 * (textureLod(uScene,baseUv + tangent*px,0.).rgb
                       + textureLod(uScene,baseUv - tangent*px,0.).rgb);
      sceneCol = mix(sceneCol,along,.52*edge);
    }
  }
  if (dropEdge > 0.001) sceneCol *= 1.0 - dropEdge;
  if (dropSpec > 0.001) sceneCol += vec3(0.28, 0.34, 0.42) * dropSpec;
  // Half-res bilateral contact AO with physical luminance protection: shaded crevices
  // stay rich while direct sun, clearcoat glints, OLED digits & glowing rotors stay crisp.
  float contactAO = texture2D(uAO, vUv).r;
  float luma = dot(sceneCol, vec3(0.2126, 0.7152, 0.0722));
  float aoProtect = 1.0 - smoothstep(0.62, 1.95, luma);
  float finalAO = mix(1.0, contactAO, aoProtect);
  if (uLens.y > 0.0) {
    float focusKeep = 1.0 - defocus(viewDistance(vUv));
    sceneCol *= mix(1.0, finalAO, focusKeep);
    sceneCol = lensColor(sceneCol, vUv);
  } else {
    sceneCol *= finalAO;
  }
  float rushAmt = speedFactor * edgeMask;
  if (rushAmt > 0.01) {
    vec2 shift = centered * (4.0 * rushAmt) / vec2(textureSize(uScene,0));
    sceneCol = mix(sceneCol, textureLod(uScene, vUv - shift, 0.).rgb, .25);
  }

  // Multi-scale linear HDR bloom merge (+ mild wet-air atmospheric halation)
  vec3 bloom = texture2D(uBloom, vUv).rgb;
  float bloomAmt = uBloomStrength * 0.36 * (1.0 + 0.14 * clamp(uWetness, 0.0, 1.0));
  vec3 hdr = max(sceneCol + bloom * bloomAmt, vec3(0.0));

  // Exposure and AgX tone mapping
  hdr *= uExposure;
  vec3 col = agxFilmicPunchy(hdr);

  // Optical cinema-lens cos-4 vignette (gentle, deepens slightly at high speed)
  float vig = 1.0 - smoothstep(0.20, 0.98, r2) * (0.19 + 0.08 * speedFactor);
  col *= vig;

  #ifdef STILL
  // Normal alpha blending with weight 1/N updates a running linear mean.
  gl_FragColor = vec4(clamp(col,0.,1.),uWeight);
  #else
  // Exact sRGB encoding + triangular-PDF dither (zero 8-bit sky gradient banding)
  vec3 srgb = linearToSRGB(clamp(col, 0.0, 1.0));
  vec2 ditherSeed = gl_FragCoord.xy;
  float dither = (ign(ditherSeed) - ign(ditherSeed + vec2(17.1, 31.7))) / 255.0;
  srgb = clamp(srgb + dither, 0.0, 1.0);

  gl_FragColor = vec4(srgb, 1.0);
  #endif
}`;

/** Build a single oversized clip-space triangle covering NDC [-1, 1]^2 seamlessly. */
function buildFullscreenTriangleGeo() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );
  geo.setAttribute(
    "uv",
    new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2),
  );
  return geo;
}

/** Probe WebGL2 RGBA16F renderability (and optional MSAA) cleanly without leaking GL state. */
function probeHalfFloatSupport(renderer) {
  if (!renderer?.capabilities?.isWebGL2) return { hdr: false, samples: 0 };
  const gl = renderer.getContext?.();
  if (!gl || !gl.RGBA16F || !gl.HALF_FLOAT) return { hdr: false, samples: 0 };

  // Enable WebGL2 float/half-float color buffer rendering extensions if exposed.
  try {
    renderer.extensions?.get?.("EXT_color_buffer_float");
    renderer.extensions?.get?.("EXT_color_buffer_half_float");
  } catch { /* ignore */ }

  const prevFBO = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const prevRB = gl.getParameter(gl.RENDERBUFFER_BINDING);
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);

  let hdrOk = false;
  let msaaSamples = 0;

  try {
    // 1. Test non-MSAA RGBA16F color-attachment texture FBO
    const fbo = gl.createFramebuffer();
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    hdrOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);

    // 2. If HDR works, probe 4x MSAA RGBA16F renderbuffer completeness
    if (hdrOk && typeof gl.renderbufferStorageMultisample === "function") {
      const maxS = gl.getParameter(gl.MAX_SAMPLES) || 0;
      const want = Math.min(4, maxS);
      if (want >= 2) {
        const mfbo = gl.createFramebuffer();
        const crb = gl.createRenderbuffer();
        const drb = gl.createRenderbuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, mfbo);
        gl.bindRenderbuffer(gl.RENDERBUFFER, crb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, want, gl.RGBA16F, 4, 4);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, crb);
        gl.bindRenderbuffer(gl.RENDERBUFFER, drb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, want, gl.DEPTH_COMPONENT24, 4, 4);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, drb);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
          msaaSamples = want;
        }
        gl.deleteRenderbuffer(drb);
        gl.deleteRenderbuffer(crb);
        gl.deleteFramebuffer(mfbo);
      }
    }
  } catch {
    hdrOk = false;
    msaaSamples = 0;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFBO);
    gl.bindRenderbuffer(gl.RENDERBUFFER, prevRB);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    // Drain any probe GL errors so caller state stays spotless
    while (gl.getError() !== gl.NO_ERROR) { /* drain */ }
  }

  return { hdr: hdrOk, samples: msaaSamples };
}

export class PostProcessPipeline {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    const caps = probeHalfFloatSupport(renderer);
    this._enabled = caps.hdr;
    this.scale = 1;
    this._samples = caps.samples;
    this._validatedFirstFrame = false;

    this._pw = 0;
    this._ph = 0;
    this._drawSize = new THREE.Vector2(1, 1);

    this._sceneRT = null;
    this._aoRT = null;
    this._aoBlurRT = null;
    this._mip1 = null;
    this._mip2 = null;
    this._mip3 = null;
    this._up2 = null;
    this._up1 = null;
    this._stillPhase = 0.0;

    if (!this._enabled) return;

    // Shared fullscreen triangle pass rig (zero allocations during render)
    this._fsGeo = buildFullscreenTriangleGeo();
    this._fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._fsScene = new THREE.Scene();

    this._brightMat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
        uThreshold: { value: 1.05 },
        uKnee: { value: 0.55 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BRIGHT_EXTRACT_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._downMat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: KAWASE_DOWN_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._upMat = new THREE.ShaderMaterial({
      uniforms: {
        uLowTex: { value: null },
        uHighTex: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / 320, 1 / 180) },
        uRadius: { value: 1.15 },
        uLowWeight: { value: 0.88 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: KAWASE_UP_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._aoMat = new THREE.ShaderMaterial({
      uniforms: {
        uDepth: { value: null },
        uProjectionInverse: { value: camera.projectionMatrixInverse },
        uStillPhase: { value: 0.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SSAO_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._aoBlurMat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: null },
        uDir: { value: new THREE.Vector2(1 / 640, 0) },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: AO_BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._compMat = new THREE.ShaderMaterial({
      uniforms: {
        uScene: { value: null },
        uDepth: { value: null },
        uAO: { value: null },
        uLens: { value: new THREE.Vector2() },
        uProjectionInverse: { value: camera.projectionMatrixInverse },
        uBloom: { value: null },
        uExposure: { value: 1.0 },
        uBloomStrength: { value: 0.42 },
        uSpeedNorm: { value: 0.0 },
        uWetness: { value: 0.0 },
        uCockpit: { value: 0 },
        uTime: { value: 0.0 },
        uRenderScale: { value: 1 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._fsMesh = new THREE.Mesh(this._fsGeo, this._compMat);
    this._fsMesh.frustumCulled = false;
    this._fsScene.add(this._fsMesh);

    // Initialize targets to current drawing buffer dimensions if already sized
    renderer.getDrawingBufferSize(this._drawSize);
    const pr = renderer.getPixelRatio ? renderer.getPixelRatio() : 1;
    const initW = Math.max(1, Math.round(this._drawSize.x / (pr || 1)));
    const initH = Math.max(1, Math.round(this._drawSize.y / (pr || 1)));
    this.setSize(initW, initH, pr || 1);
  }

  _makeRT(w, h, { depth = false, samples = 0 } = {}) {
    return new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      colorSpace: THREE.LinearSRGBColorSpace,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: depth,
      depthTexture: depth ? new THREE.DepthTexture(w, h, THREE.UnsignedIntType) : null,
      stencilBuffer: false,
      generateMipmaps: false,
      samples,
    });
  }

  _allocTargets(pw, ph) {
    this._disposeTargets();
    const w1 = Math.max(1, pw >> 1);
    const h1 = Math.max(1, ph >> 1);
    const w2 = Math.max(1, w1 >> 1);
    const h2 = Math.max(1, h1 >> 1);
    const w3 = Math.max(1, w2 >> 1);
    const h3 = Math.max(1, h2 >> 1);

    this._sceneRT = this._makeRT(pw, ph, { depth: true, samples: this._samples });
    this._aoRT = this._makeRT(w1, h1);
    this._aoBlurRT = this._makeRT(w1, h1);
    this._mip1 = this._makeRT(w1, h1);
    this._mip2 = this._makeRT(w2, h2);
    this._mip3 = this._makeRT(w3, h3);
    this._up2 = this._makeRT(w2, h2);
    this._up1 = this._makeRT(w1, h1);
    this._pw = pw;
    this._ph = ph;
  }

  _disposeTargets() {
    this._sceneRT?.depthTexture?.dispose();
    this._sceneRT?.dispose();
    this._aoRT?.dispose();
    this._aoBlurRT?.dispose();
    this._mip1?.dispose();
    this._mip2?.dispose();
    this._mip3?.dispose();
    this._up2?.dispose();
    this._up1?.dispose();
    this._sceneRT = this._aoRT = this._aoBlurRT = this._mip1 = this._mip2 = this._mip3 = this._up2 = this._up1 = null;
  }

  setSize(width, height, pixelRatio = 1) {
    if (!this._enabled) return;
    const pw = Math.max(1, Math.floor(width * pixelRatio));
    const ph = Math.max(1, Math.floor(height * pixelRatio));
    if (pw === this._pw && ph === this._ph && this._sceneRT) return;

    if (!this._sceneRT) {
      this._allocTargets(pw, ph);
      return;
    }

    const w1 = Math.max(1, pw >> 1);
    const h1 = Math.max(1, ph >> 1);
    const w2 = Math.max(1, w1 >> 1);
    const h2 = Math.max(1, h1 >> 1);
    const w3 = Math.max(1, w2 >> 1);
    const h3 = Math.max(1, h2 >> 1);

    this._validatedFirstFrame = false;
    this._sceneRT.setSize(pw, ph);
    this._aoRT.setSize(w1, h1);
    this._aoBlurRT.setSize(w1, h1);
    this._mip1.setSize(w1, h1);
    this._mip2.setSize(w2, h2);
    this._mip3.setSize(w3, h3);
    this._up2.setSize(w2, h2);
    this._up1.setSize(w1, h1);
    this._pw = pw;
    this._ph = ph;
  }

  _runFullscreenPass(material, target) {
    this._fsMesh.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this._fsScene, this._fsCam);
  }

  get enabled() { return this._enabled; }

  restoreContext() {
    this._disposeTargets();
    this._validatedFirstFrame = false;
    if (!this._fsMesh) return;
    const caps = probeHalfFloatSupport(this.renderer);
    this._enabled = caps.hdr;
    this._samples = caps.samples;
  }

  render(options = {}) {
    // Only a requested still incurs extra renders. All samples use exactly
    // the same car, wheel, weather, mirror and shadow state as the preview.
    if (options.capture && this._enabled && this._still(options)) return;
    this._render(options);
  }

  _still(options) {
    const {renderer,camera} = this;
    const {width,height} = renderer.domElement;
    // Cap temporary storage at 72 MB. Higher resolutions retain normal MSAA.
    if (!width || !height || width*height > 9000000) return false;
    const target = this._makeRT(width,height);
    const previous = renderer.getRenderTarget();
    const projection = camera.projectionMatrix.clone();
    const scale = this.scale;
    try {
      this.scale = 1;
      renderer.setRenderTarget(target);
      const gl = renderer.getContext();
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) return false;
      this._stillMat ??= new THREE.ShaderMaterial({
        uniforms:{...this._compMat.uniforms,uWeight:{value:1}},
        defines:{STILL:1},vertexShader:FULLSCREEN_VERT,fragmentShader:COMPOSITE_FRAG,
        transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
      });
      this._resolveMat ??= new THREE.ShaderMaterial({
        uniforms:{uImage:{value:null}},vertexShader:FULLSCREEN_VERT,fragmentShader:RESOLVE_STILL,
        depthTest:false,depthWrite:false,toneMapped:false,
      });
      for (let i=0; i<STILL_SAMPLES.length; i++) {
        const [x,y] = STILL_SAMPLES[i];
        camera.projectionMatrix.copy(projection);
        camera.projectionMatrix.elements[8] += x/(8*width);
        camera.projectionMatrix.elements[9] += y/(8*height);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        this._stillMat.uniforms.uWeight.value = 1/(i+1);
        this._stillPhase = i * 0.78539816;
        if (!this._render(options,this._stillMat)) return false;
      }
      this._resolveMat.uniforms.uImage.value = target.texture;
      this._runFullscreenPass(this._resolveMat,previous);
      return true;
    } finally {
      this._stillPhase = 0.0;
      this.scale = scale;
      camera.projectionMatrix.copy(projection);
      camera.projectionMatrixInverse.copy(projection).invert();
      renderer.setRenderTarget(previous);
      if (this._resolveMat) this._resolveMat.uniforms.uImage.value = null;
      target.dispose();
    }
  }

  _render({
    exposure = 1.0,
    bloomStrength = 0.42,
    bloomThreshold = 1.05,
    speedNorm = 0,
    wetness = 0,
    cockpit,
    timeSec = 0,
    focusDistance = 0,
    aperture = 0,
  }, composite = this._compMat) {
    const renderer = this.renderer;

    if (!this._enabled) {
      renderer.render(this.scene, this.camera);
      return;
    }

    // Keep FBO dimensions synced if canvas resized externally without calling setSize()
    renderer.getDrawingBufferSize(this._drawSize);
    const dbW = this._drawSize.x | 0;
    const dbH = this._drawSize.y | 0;
    if (dbW < 1 || dbH < 1) return;
    const width = Math.max(1,Math.floor(dbW*this.scale));
    const height = Math.max(1,Math.floor(dbH*this.scale));
    if (width !== this._pw || height !== this._ph || !this._sceneRT) {
      this.setSize(width, height);
    }

    const prevToneMapping = renderer.toneMapping;
    const prevAutoClear = renderer.autoClear;
    const prevTarget = renderer.getRenderTarget();

    try {
      // 0. Capture full HDR linear scene into HalfFloat MSAA FBO
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.autoClear = true;
      renderer.setRenderTarget(this._sceneRT);

      // Runtime first-frame MSAA safety verification (guards quirky drivers / SwiftShader)
      if (!this._validatedFirstFrame) {
        const gl = renderer.getContext();
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          if (this._samples > 0) {
            this._samples = 0;
            this._allocTargets(this._pw, this._ph);
            renderer.setRenderTarget(this._sceneRT);
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
              throw new Error("HDR FBO incomplete");
            }
          } else {
            throw new Error("HDR FBO incomplete");
          }
        }
        this._validatedFirstFrame = true;
      }

      renderer.render(this.scene, this.camera);

      // Post-processing fullscreen passes do not need buffer clears
      renderer.autoClear = false;

      // 0b. Half-Res Horizon Contact AO + Separable 5-Tap Depth-Aware Bilateral Blur
      const aoU = this._aoMat.uniforms;
      aoU.uDepth.value = this._sceneRT.depthTexture;
      aoU.uStillPhase.value = this._stillPhase;
      this._runFullscreenPass(this._aoMat, this._aoRT);

      const abU = this._aoBlurMat.uniforms;
      abU.uTex.value = this._aoRT.texture;
      abU.uDir.value.set(1 / this._aoRT.width, 0);
      this._runFullscreenPass(this._aoBlurMat, this._aoBlurRT);

      abU.uTex.value = this._aoBlurRT.texture;
      abU.uDir.value.set(0, 1 / this._aoRT.height);
      this._runFullscreenPass(this._aoBlurMat, this._aoRT);

      // 1. Bright-pass extract + Karis anti-firefly downsample → mip1 (1/2 res)
      const bU = this._brightMat.uniforms;
      bU.uTex.value = this._sceneRT.texture;
      bU.uTexelSize.value.set(1 / this._pw, 1 / this._ph);
      bU.uThreshold.value = bloomThreshold;
      bU.uKnee.value = Math.max(0.25, bloomThreshold * 0.52);
      this._runFullscreenPass(this._brightMat, this._mip1);

      // 2. Dual Kawase Downsample: mip1 → mip2 (1/4 res) → mip3 (1/8 res)
      const dU = this._downMat.uniforms;
      dU.uTex.value = this._mip1.texture;
      dU.uTexelSize.value.set(1 / this._mip1.width, 1 / this._mip1.height);
      this._runFullscreenPass(this._downMat, this._mip2);

      dU.uTex.value = this._mip2.texture;
      dU.uTexelSize.value.set(1 / this._mip2.width, 1 / this._mip2.height);
      this._runFullscreenPass(this._downMat, this._mip3);

      // 3. 9-tap Tent Filter Upsample additive pyramid: mip3 → up2 → up1
      const uU = this._upMat.uniforms;
      uU.uLowTex.value = this._mip3.texture;
      uU.uHighTex.value = this._mip2.texture;
      uU.uTexelSize.value.set(1 / this._mip3.width, 1 / this._mip3.height);
      uU.uRadius.value = 1.25;
      uU.uLowWeight.value = 0.92;
      this._runFullscreenPass(this._upMat, this._up2);

      uU.uLowTex.value = this._up2.texture;
      uU.uHighTex.value = this._mip1.texture;
      uU.uTexelSize.value.set(1 / this._up2.width, 1 / this._up2.height);
      uU.uRadius.value = 1.05;
      uU.uLowWeight.value = 0.84;
      this._runFullscreenPass(this._upMat, this._up1);

      // 4. Final Composite Pass to Screen (Luminance-protected Bilateral AO + AgX + vignette + dither)
      const cU = this._compMat.uniforms;
      cU.uScene.value = this._sceneRT.texture;
      cU.uDepth.value = this._sceneRT.depthTexture;
      cU.uAO.value = this._aoRT.texture;
      cU.uBloom.value = this._up1.texture;
      cU.uExposure.value = exposure;
      cU.uBloomStrength.value = bloomStrength;
      cU.uSpeedNorm.value = speedNorm;
      cU.uWetness.value = wetness;
      cU.uCockpit.value = (cockpit ?? this.scene?.userData?.apexCockpit) ? 1 : 0;
      cU.uTime.value = timeSec || 0;
      cU.uRenderScale.value = this.scale;
      cU.uLens.value.set(focusDistance, aperture);
      this._runFullscreenPass(composite, prevTarget);
    } catch {
      // Graceful downgrade: if MSAA threw at runtime, retry once without MSAA next frame;
      // otherwise fall back permanently to direct rendering.
      if (this._samples > 0) {
        this._samples = 0;
        this._validatedFirstFrame = false;
        this._disposeTargets();
      } else {
        this._enabled = false;
        this.dispose();
      }
      renderer.toneMapping = prevToneMapping;
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevTarget);
      renderer.render(this.scene, this.camera);
      return;
    }

    renderer.toneMapping = prevToneMapping;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
    return true;
  }

  dispose() {
    this._disposeTargets();
    this._fsGeo?.dispose();
    this._aoMat?.dispose();
    this._aoBlurMat?.dispose();
    this._brightMat?.dispose();
    this._downMat?.dispose();
    this._upMat?.dispose();
    this._compMat?.dispose();
    this._stillMat?.dispose();
    this._resolveMat?.dispose();
    this._fsGeo = this._aoMat = this._aoBlurMat = this._brightMat = this._downMat = this._upMat = this._compMat = this._stillMat = this._resolveMat = null;
  }
}
