// Half-float MSAA capture, filtered bloom, contact shading from scene depth,
// AgX display transform and sub-code-value dithering for sky gradients.
//
// Graceful fallback ladder:
//   WebGL2 RGBA16F MSAA (4x) → WebGL2 RGBA16F (0x) → direct renderer.render().
// Zero per-frame allocations inside render().
import * as THREE from "../vendor/three.module.js";
import { WORLD_ATMO } from "./lighting.js";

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
  vec3 excess = c * contrib;
  float exBr = max(excess.r, max(excess.g, excess.b));
  return excess / (1.0 + exBr * 0.30);
}

float karisWeight(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return 1.0 / (1.0 + luma);
}

void main() {
  vec2 o = uTexelSize;
  vec3 s0 = texture2D(uTex, vUv).rgb;
  vec3 s1 = texture2D(uTex, vUv + vec2(-o.x, -o.y)).rgb;
  vec3 s2 = texture2D(uTex, vUv + vec2( o.x, -o.y)).rgb;
  vec3 s3 = texture2D(uTex, vUv + vec2(-o.x,  o.y)).rgb;
  vec3 s4 = texture2D(uTex, vUv + vec2( o.x,  o.y)).rgb;

  vec3 c0 = softPrefilter(s0, uThreshold, uKnee);
  vec3 c1 = softPrefilter(s1, uThreshold, uKnee);
  vec3 c2 = softPrefilter(s2, uThreshold, uKnee);
  vec3 c3 = softPrefilter(s3, uThreshold, uKnee);
  vec3 c4 = softPrefilter(s4, uThreshold, uKnee);

  float w0 = 0.500 * karisWeight(c0);
  float w1 = 0.125 * karisWeight(c1);
  float w2 = 0.125 * karisWeight(c2);
  float w3 = 0.125 * karisWeight(c3);
  float w4 = 0.125 * karisWeight(c4);

  vec3 sum = c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3 + c4 * w4;
  float wSum = max(w0 + w1 + w2 + w3 + w4, 1e-5);

  // Pack pre-filtered log2 scene luminance into HalfFloat alpha for flicker-free mip5 auto-exposure
  const vec3 lw = vec3(0.2126, 0.7152, 0.0722);
  float logLum = 0.500 * log2(clamp(dot(max(s0, vec3(0.0)), lw), 0.015, 8.0))
               + 0.125 * log2(clamp(dot(max(s1, vec3(0.0)), lw), 0.015, 8.0))
               + 0.125 * log2(clamp(dot(max(s2, vec3(0.0)), lw), 0.015, 8.0))
               + 0.125 * log2(clamp(dot(max(s3, vec3(0.0)), lw), 0.015, 8.0))
               + 0.125 * log2(clamp(dot(max(s4, vec3(0.0)), lw), 0.015, 8.0));
  gl_FragColor = vec4(sum / wSum, logLum);
}`;

// Downsample pass: 5-tap Dual Kawase filter (13-pixel effective footprint via
// bilinear filtering across half-pixel boundaries), propagating log2 luminance in .a.
const KAWASE_DOWN_FRAG = /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uTexelSize;
varying vec2 vUv;

void main() {
  vec2 o = uTexelSize;
  vec4 sum = texture2D(uTex, vUv) * 0.5;
  sum += texture2D(uTex, vUv + vec2(-o.x, -o.y)) * 0.125;
  sum += texture2D(uTex, vUv + vec2( o.x, -o.y)) * 0.125;
  sum += texture2D(uTex, vUv + vec2(-o.x,  o.y)) * 0.125;
  sum += texture2D(uTex, vUv + vec2( o.x,  o.y)) * 0.125;
  gl_FragColor = vec4(max(sum.rgb, vec3(0.0)), sum.a);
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

// Pass A (Half-Res 2-Slice Horizon GTAO + Sun Micro-Contact Shadows):
// 2 orthogonal IGN-rotated slices × 2 steps per side (±) = 8 depth taps integrating
// exact horizon angles (h1, h2) with zero flat-slope stipple, plus 4 short view-space
// sun-ray steps (0.08m → 0.55m) for crisp tire/wing/kerb contact shadows.
// Outputs vec4(ao, linearZ, contactShadow, nKey).
const SSAO_FRAG = /* glsl */ `
uniform highp sampler2D uDepth;
uniform mat4 uProjection;
uniform mat4 uProjectionInverse;
uniform vec3 uSunDirView;
uniform float uSunContactStrength;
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
    gl_FragColor = vec4(1.0, clamp(z, 0.0, 1000.0), 1.0, 0.5);
    return;
  }

  vec2 inverseFocal = vec2(uProjectionInverse[0][0], uProjectionInverse[1][1]);
  vec2 perPixel = 2.0 * inverseFocal * texel;
  vec3 ray = vec3((uv * 2.0 - 1.0) * inverseFocal + uProjectionInverse[3].xy, -1.0);
  vec3 viewPos = ray * z;
  vec3 V = normalize(-viewPos);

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
  if (dot(n, V) < 0.0) n = -n;

  float scale = perPixel.y * z;
  float radius = clamp(z * 0.082, 0.085, 0.72);
  float invR2 = 1.0 / (radius * radius);
  float size = clamp(radius / max(scale, 1e-6), 3.0, 34.0);
  float rotAng = ign(gl_FragCoord.xy) * 1.5707963 + uStillPhase;
  float stepJit = ign(gl_FragCoord.xy + vec2(11.3, 47.9));
  float visSum = 0.0;
  for (int s = 0; s < 2; ++s) {
    float sliceAng = rotAng + float(s) * 1.5707963;
    vec2 dir = vec2(cos(sliceAng), sin(sliceAng));
    vec3 dirV = vec3(dir.x, dir.y, 0.0);
    vec3 orthoDir = dirV - dot(dirV, V) * V;
    vec3 sliceAxis = cross(dirV, V);
    float axisLen2 = dot(sliceAxis, sliceAxis);
    sliceAxis = axisLen2 > 1e-8 ? sliceAxis * inversesqrt(axisLen2) : vec3(0.0, 0.0, 1.0);
    vec3 projN = n - sliceAxis * dot(n, sliceAxis);
    float projNLen = length(projN);
    float cosGamma = clamp(dot(projN, V) / max(projNLen, 1e-5), -1.0, 1.0);
    float signGamma = dot(projN, orthoDir) < 0.0 ? -1.0 : 1.0;
    float gamma = signGamma * acos(cosGamma);

    float maxCos1 = -1.0;
    float maxCos2 = -1.0;
    for (int j = 0; j < 2; ++j) {
      float f = (float(j) + 0.30 + 0.55 * stepJit) * 0.5;
      float radPx = max(1.0, size * f * sqrt(f));
      vec2 off1 = round(dir * radPx);
      float z1 = viewDistance(uv + off1 * texel);
      vec3 v1 = ray * (z1 - z) + vec3(off1 * perPixel * z1, 0.0);
      float d2_1 = max(dot(v1, v1), 1e-7);
      float fall1 = clamp(1.0 - d2_1 * invR2, 0.0, 1.0);
      float c1 = dot(v1, V) * inversesqrt(d2_1) - 0.055;
      maxCos1 = max(maxCos1, mix(-1.0, c1, fall1));

      vec2 off2 = -off1;
      float z2 = viewDistance(uv + off2 * texel);
      vec3 v2 = ray * (z2 - z) + vec3(off2 * perPixel * z2, 0.0);
      float d2_2 = max(dot(v2, v2), 1e-7);
      float fall2 = clamp(1.0 - d2_2 * invR2, 0.0, 1.0);
      float c2 = dot(v2, V) * inversesqrt(d2_2) - 0.055;
      maxCos2 = max(maxCos2, mix(-1.0, c2, fall2));
    }
    float h1 = -acos(clamp(maxCos2, -1.0, 1.0));
    float h2 =  acos(clamp(maxCos1, -1.0, 1.0));
    h1 = gamma + max(h1 - gamma, -1.5707963);
    h2 = gamma + min(h2 - gamma,  1.5707963);
    float sinGamma = sin(gamma);
    float vis1 = 0.25 * (-cos(2.0 * h1 - gamma) + cosGamma + 2.0 * h1 * sinGamma);
    float vis2 = 0.25 * (-cos(2.0 * h2 - gamma) + cosGamma + 2.0 * h2 * sinGamma);
    float sliceUnocc = max(cosGamma + gamma * sinGamma, 0.25);
    visSum += clamp((vis1 + vis2) / sliceUnocc, 0.0, 1.0);
  }
  float gtao = clamp(0.5 * visSum, 0.0, 1.0);
  float ao = mix(1.0, max(0.32, pow(gtao, 1.15)), 1.0 - smoothstep(28.0, 58.0, z));

  // Screen-space sun micro-contact shadow: 4 short depth steps (0.08m → 0.55m) toward sun
  float contactShadow = 1.0;
  float ndl = dot(n, uSunDirView);
  if (uSunContactStrength > 0.01 && z < 42.0 && ndl > 0.04) {
    vec3 marchOrigin = viewPos + n * (0.014 + z * 0.0022);
    float cJit = ign(gl_FragCoord.xy + vec2(29.3 + uStillPhase * 11.1, 17.7 + uStillPhase * 19.3));
    float thickness = 0.09 + z * 0.014;
    float maxOcc = 0.0;
    for (int s = 0; s < 4; ++s) {
      float frac = (float(s) + 0.35 + 0.55 * cJit) * 0.25;
      float stepDist = mix(0.08, 0.55, frac);
      vec3 samplePos = marchOrigin + uSunDirView * stepDist;
      vec4 clip = uProjection * vec4(samplePos, 1.0);
      if (clip.w <= 0.05) continue;
      vec2 suv = (clip.xy / clip.w) * 0.5 + 0.5;
      if (suv.x <= 0.002 || suv.x >= 0.998 || suv.y <= 0.002 || suv.y >= 0.998) continue;
      float sampleDepth = -samplePos.z;
      float sceneDepth = viewDistance(suv);
      float delta = sampleDepth - sceneDepth;
      if (delta > 0.012 && delta < thickness) {
        float hit = smoothstep(0.012, 0.045, delta) * (1.0 - smoothstep(thickness * 0.45, thickness, delta));
        float distAtten = 1.0 - 0.35 * frac;
        maxOcc = max(maxOcc, hit * distAtten);
      }
    }
    float rangeFade = 1.0 - smoothstep(22.0, 42.0, z);
    float faceFade = smoothstep(0.04, 0.20, ndl);
    contactShadow = 1.0 - 0.68 * maxOcc * rangeFade * faceFade * uSunContactStrength;
  }

  // Pack view-space normal orientation key into alpha for normal-slope bilateral blur edge-stopping
  float nKey = clamp(0.5 + 0.34 * n.y + 0.16 * n.x, 0.0, 1.0);
  gl_FragColor = vec4(clamp(ao, 0.0, 1.0), min(z, 1000.0), clamp(contactShadow, 0.32, 1.0), nKey);
}`;

// Pass B & C (Separable 5-Tap Depth- & Normal-Slope-Aware Bilateral Blur): removes half-res
// horizon stipple and contact-shadow dither across smooth cockpit cowls & sloped tarmac
// while edge-stopping cleanly across 90-deg kerb lips, wheels, front wings & pillars.
const AO_BLUR_FRAG = /* glsl */ `
uniform highp sampler2D uTex;
uniform vec2 uDir;
varying vec2 vUv;

void main() {
  vec4 center = textureLod(uTex, vUv, 0.0);
  float centerAO = center.r;
  float centerZ = center.g;
  float centerCS = center.b;
  float centerN = center.a;
  if (centerZ >= 58.0 || centerZ <= 0.0) {
    gl_FragColor = vec4(1.0, centerZ, 1.0, centerN);
    return;
  }
  vec4 sM2 = textureLod(uTex, clamp(vUv - uDir * 2.0, vec2(0.001), vec2(0.999)), 0.0);
  vec4 sM1 = textureLod(uTex, clamp(vUv - uDir, vec2(0.001), vec2(0.999)), 0.0);
  vec4 sP1 = textureLod(uTex, clamp(vUv + uDir, vec2(0.001), vec2(0.999)), 0.0);
  vec4 sP2 = textureLod(uTex, clamp(vUv + uDir * 2.0, vec2(0.001), vec2(0.999)), 0.0);

  // Estimate shallower local depth slope along blur axis so sloped tarmac blurs seamlessly while corners stop sharply
  float dLeft = centerZ - sM1.g;
  float dRight = sP1.g - centerZ;
  float zSlope = clamp(abs(dRight) < abs(dLeft) ? dRight : dLeft, -centerZ * 0.25, centerZ * 0.25);
  float invSigmaZ = 1.0 / max(0.06, centerZ * 0.038);
  vec2 sum = vec2(centerAO, centerCS) * 0.30;
  float wSum = 0.30;

  float dz, dn, w;

  // Rational bilateral kernel 1/(1 + dz^2 + dn^2) combines plane-depth & normal-slope edge stopping
  dz = (sM2.g - (centerZ - 2.0 * zSlope)) * invSigmaZ;
  dn = (sM2.a - centerN) * 14.0;
  w = 0.12 / (1.0 + dz * dz + dn * dn);
  sum += sM2.rb * w; wSum += w;

  dz = (sM1.g - (centerZ - zSlope)) * invSigmaZ;
  dn = (sM1.a - centerN) * 14.0;
  w = 0.23 / (1.0 + dz * dz + dn * dn);
  sum += sM1.rb * w; wSum += w;

  dz = (sP1.g - (centerZ + zSlope)) * invSigmaZ;
  dn = (sP1.a - centerN) * 14.0;
  w = 0.23 / (1.0 + dz * dz + dn * dn);
  sum += sP1.rb * w; wSum += w;

  dz = (sP2.g - (centerZ + 2.0 * zSlope)) * invSigmaZ;
  dn = (sP2.a - centerN) * 14.0;
  w = 0.12 / (1.0 + dz * dz + dn * dn);
  sum += sP2.rb * w; wSum += w;

  vec2 outRB = clamp(sum / max(wSum, 1e-5), vec2(0.0), vec2(1.0));
  gl_FragColor = vec4(outRB.x, centerZ, outRB.y, centerN);
}`;

// Half-Res Hybrid Screen-Space Reflections (SSR):
// Reuses _sceneRT, depth, shallower-difference view normal, and existing _mip1/_mip2/_mip3
// bloom mips as free roughness-prefiltered reflections. Strictly gated by Fresnel + view/world
// normal: crisp near clearcoat self-reflections (< 9.5 m) & wet/dusk tarmac sheen (worldN.y > 0.78).
const SSR_FRAG = /* glsl */ `
uniform sampler2D uScene;
uniform highp sampler2D uDepth;
uniform sampler2D uMip1;
uniform sampler2D uMip2;
uniform sampler2D uMip3;
uniform mat4 uProjection;
uniform mat4 uProjectionInverse;
uniform mat4 uCameraMatrixWorld;
uniform int uSsrSteps;
uniform float uWetness;
uniform float uHeadlightInt;
uniform float uLowSun;
uniform float uCockpit;
uniform float uStillPhase;
varying vec2 vUv;
${IGN_GLSL}

float ssrViewDistance(vec2 uv) {
  float z = textureLod(uDepth, clamp(uv, vec2(0.0005), vec2(0.9995)), 0.0).x * 2.0 - 1.0;
  float denom = uProjectionInverse[2][3] * z + uProjectionInverse[3][3];
  return 1.0 / (abs(denom) > 1e-6 ? denom : 1e-6);
}

void main() {
  if (uSsrSteps <= 0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec2 sizePx = vec2(textureSize(uDepth, 0));
  vec2 texel = 1.0 / max(sizePx, vec2(1.0));
  vec2 uv = (floor(vUv * sizePx) + 0.5) * texel;
  float z = ssrViewDistance(uv);
  if (z >= 66.0 || z <= 0.12) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec2 inverseFocal = vec2(uProjectionInverse[0][0], uProjectionInverse[1][1]);
  vec2 perPixel = 2.0 * inverseFocal * texel;
  vec3 ray = vec3((uv * 2.0 - 1.0) * inverseFocal + uProjectionInverse[3].xy, -1.0);
  vec3 viewPos = ray * z;
  vec3 V = normalize(-viewPos);

  // Shallower-difference normal reconstruction avoids leaking background slopes across wings/tires
  vec2 ox = vec2(texel.x, 0.0), oy = vec2(0.0, texel.y);
  float l = ssrViewDistance(uv - ox), r = ssrViewDistance(uv + ox);
  float b = ssrViewDistance(uv - oy), t = ssrViewDistance(uv + oy);
  vec2 side = vec2(abs(z - l) < abs(r - z) ? -1.0 : 1.0, abs(z - b) < abs(t - z) ? -1.0 : 1.0);
  vec2 nbZ = vec2(side.x < 0.0 ? l : r, side.y < 0.0 ? b : t);
  vec2 dz = (nbZ - z) * side;
  vec3 dx = ray * dz.x + vec3(perPixel.x * nbZ.x, 0.0, 0.0);
  vec3 dy = ray * dz.y + vec3(0.0, perPixel.y * nbZ.y, 0.0);
  vec3 n = cross(dx, dy);
  n *= inversesqrt(max(dot(n, n), 1e-21));
  if (dot(n, V) < 0.0) n = -n;

  vec3 worldN = mat3(uCameraMatrixWorld) * n;
  worldN *= inversesqrt(max(dot(worldN, worldN), 1e-12));
  float ndv = clamp(dot(n, V), 0.0, 1.0);
  float fresnel4 = pow(max(1.0 - ndv, 0.0), 4.0);
  float fresnel36 = pow(max(1.0 - ndv, 0.0), 3.6);

  // Gate 1: Near glossy hero/rival bodywork (< 9.5 m, grazing Fresnel, non-matte, skips cockpit wheel)
  float minBodyZ = uCockpit > 0.5 ? 1.20 : 0.35;
  float nearHero = (1.0 - smoothstep(6.2, 9.5, z)) * smoothstep(minBodyZ, minBodyZ + 0.55, z);
  float nonFlatRoad = 1.0 - smoothstep(0.82, 0.94, worldN.y);
  float topCarAllow = (1.0 - smoothstep(2.8, 4.8, z)) * 0.55;
  vec3 srcCol = max(textureLod(uScene, uv, 0.0).rgb, vec3(0.0));
  float srcLum = dot(srcCol, vec3(0.2126, 0.7152, 0.0722));
  float bodyMask = nearHero * max(nonFlatRoad, topCarAllow)
                 * smoothstep(0.06, 0.48, 0.04 + 0.96 * fresnel4)
                 * smoothstep(0.014, 0.09, srcLum);

  // Gate 2: Road & wet/dusk tarmac (worldNormal.y > 0.78)
  float isRoad = smoothstep(0.78, 0.92, worldN.y);
  float roadRange = (1.0 - smoothstep(26.0, 66.0, z)) * smoothstep(0.9, 2.2, z);
  float duskDrive = clamp(uHeadlightInt * 0.95 + uLowSun * 0.52, 0.0, 1.0);
  float wetRoad = clamp(uWetness, 0.0, 1.0) * (0.24 + 0.76 * fresnel36);
  float dryDuskRoad = (1.0 - clamp(uWetness, 0.0, 1.0)) * duskDrive * fresnel36 * 0.46;
  float roadMask = isRoad * roadRange * max(wetRoad, dryDuskRoad);

  float elig = max(bodyMask, roadMask);
  if (elig <= 0.008) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec3 R = reflect(-V, n);
  if (R.z > 0.22) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float isRoadDom = roadMask >= bodyMask ? 1.0 : 0.0;
  float maxMarch = mix(6.2, 24.0, isRoadDom);
  float jitter = ign(gl_FragCoord.xy + vec2(uStillPhase * 13.7, 7.1));
  float invSteps = 1.0 / float(max(uSsrSteps, 1));
  vec3 marchOrigin = viewPos + n * (0.025 + z * 0.003);

  bool hit = false;
  vec2 hitUv = uv;
  float hitFrac = 1.0;
  vec3 prevPos = marchOrigin;

  for (int i = 0; i < 12; ++i) {
    if (i >= uSsrSteps) break;
    float frac = (float(i) + 0.25 + 0.65 * jitter) * invSteps;
    float dist = mix(0.14, maxMarch, frac * frac);
    vec3 sp = marchOrigin + R * dist;
    vec4 clip = uProjection * vec4(sp, 1.0);
    if (clip.w <= 0.05) break;
    vec2 suv = (clip.xy / clip.w) * 0.5 + 0.5;
    if (suv.x <= 0.002 || suv.x >= 0.998 || suv.y <= 0.002 || suv.y >= 0.998) break;
    float sceneZ = ssrViewDistance(suv);
    float rayZ = -sp.z;
    float delta = rayZ - sceneZ;
    float thick = 0.16 + dist * 0.13 + z * 0.025;
    if (delta > 0.015 && delta < thick) {
      // Single midpoint binary refinement for crisp sub-pixel contact alignment
      vec3 midPos = 0.5 * (prevPos + sp);
      vec4 midClip = uProjection * vec4(midPos, 1.0);
      vec2 bestUv = suv;
      if (midClip.w > 0.05) {
        vec2 midUv = (midClip.xy / midClip.w) * 0.5 + 0.5;
        if (midUv.x > 0.002 && midUv.x < 0.998 && midUv.y > 0.002 && midUv.y < 0.998) {
          float midDelta = (-midPos.z) - ssrViewDistance(midUv);
          if (midDelta > 0.008 && midDelta < thick) bestUv = midUv;
        }
      }
      hit = true;
      hitUv = bestUv;
      hitFrac = frac;
      break;
    }
    prevPos = sp;
  }

  if (!hit) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float edgeFade = smoothstep(0.0, 0.08, hitUv.x) * smoothstep(0.0, 0.08, 1.0 - hitUv.x)
                 * smoothstep(0.0, 0.08, hitUv.y) * smoothstep(0.0, 0.08, 1.0 - hitUv.y);
  float travelFade = 1.0 - smoothstep(0.72, 1.0, hitFrac);
  vec3 crispCol = clamp(textureLod(uScene, hitUv, 0.0).rgb, vec3(0.0), vec3(6.0));
  vec3 m1 = max(textureLod(uMip1, hitUv, 0.0).rgb, vec3(0.0));
  vec3 m2 = max(textureLod(uMip2, hitUv, 0.0).rgb, vec3(0.0));
  vec3 m3 = max(textureLod(uMip3, hitUv, 0.0).rgb, vec3(0.0));
  vec3 roughGlow = clamp(m1 * 0.40 + m2 * 0.55 + m3 * 0.50, vec3(0.0), vec3(5.0));
  float hitLuma = dot(crispCol, vec3(0.2126, 0.7152, 0.0722)) + dot(roughGlow, vec3(0.2126, 0.7152, 0.0722));

  vec3 reflCol;
  float conf;
  if (isRoadDom < 0.5) {
    // Glossy bodywork clearcoat self-reflection (wheels, wings, brake glow, side-by-side rivals)
    reflCol = mix(crispCol, roughGlow + crispCol * 0.35, 0.14 + 0.18 * hitFrac);
    conf = bodyMask * 0.25;
  } else if (uWetness > 0.12) {
    // Wet tarmac & hill crests where planar reflections fade: crisp close, softly prefiltered far
    reflCol = mix(crispCol, roughGlow * 0.85 + crispCol * 0.40, clamp(hitFrac * 0.65, 0.0, 0.65));
    conf = isRoad * roadRange * wetRoad * 0.26;
  } else {
    // Dry dusk/night tarmac grazing specular sheen strictly driven by glowing taillights, rotors, sparks & floodlights
    float emissiveGate = smoothstep(0.32, 1.75, hitLuma);
    reflCol = roughGlow * 0.95 + crispCol * (0.28 * smoothstep(0.65, 2.2, hitLuma));
    conf = isRoad * roadRange * dryDuskRoad * emissiveGate * 0.36;
  }

  conf = clamp(conf * edgeFade * travelFade, 0.0, 0.36);
  gl_FragColor = vec4(max(reflCol, vec3(0.0)), conf);
}`;

// Quarter-Res Hybrid World-Space 3D Volumetric Mist, Off-Axis God-Rays & Headlight/Floodlight Rain Scatter:
// Combines 8 IGN-jittered exponential world-space steps (2m -> 145m) with existing sky-screen
// radial crepuscular shafts, reusing _shaftRT and COMPOSITE_FRAG's depth-bilateral denoise.
const SHAFTS_FRAG = /* glsl */ `
uniform highp sampler2D uDepth;
uniform sampler2D uScene;
uniform highp sampler3D uCloudNoise;
uniform float uHasCloudNoise;
uniform mat4 uProjectionInverse;
uniform mat4 uViewProjInv;
uniform vec3 uCamPos;
uniform vec2 uSunUv;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunDisc;
uniform vec3 uFogColor;
uniform float uGroundY;
uniform float uShaftStrength;
uniform float uOffAxisStrength;
uniform float uMistDensity;
uniform float uWetness;
uniform vec3 uHeadlightPos;
uniform vec3 uHeadlightDir;
uniform float uHeadlightInt;
uniform vec3 uNearestPolePos;
uniform vec3 uNearestPoleColor;
uniform float uNearestPoleInt;
uniform float uTime;
uniform float uStillPhase;
varying vec2 vUv;
${IGN_GLSL}

float volHash3(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float volNoise3Fallback(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = volHash3(i);
  float n100 = volHash3(i + vec3(1.0, 0.0, 0.0));
  float n010 = volHash3(i + vec3(0.0, 1.0, 0.0));
  float n110 = volHash3(i + vec3(1.0, 1.0, 0.0));
  float n001 = volHash3(i + vec3(0.0, 0.0, 1.0));
  float n101 = volHash3(i + vec3(1.0, 0.0, 1.0));
  float n011 = volHash3(i + vec3(0.0, 1.0, 1.0));
  float n111 = volHash3(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

float sampleVolNoise(vec3 uvw) {
  float res = 0.0;
  if (uHasCloudNoise > 0.5) {
    res = textureLod(uCloudNoise, uvw, 0.0).r;
  } else {
    res = volNoise3Fallback(uvw * 16.0);
  }
  return res;
}

float volHGPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.06);
  return (1.0 - g2) / (12.5663706 * denom * sqrt(denom));
}

void main() {
  float centerDepth = textureLod(uDepth, vUv, 0.0).x;
  float zDenom = uProjectionInverse[2][3] * (centerDepth * 2.0 - 1.0) + uProjectionInverse[3][3];
  float linCenterZ = clamp(1.0 / (abs(zDenom) > 1e-6 ? zDenom : 1e-6), 0.0, 1000.0);

  bool doRadial = uShaftStrength > 0.001;
  bool doVol = (uMistDensity > 0.015) || (uOffAxisStrength > 0.01) || (uHeadlightInt > 0.01) || (uNearestPoleInt > 0.01);
  if (!doRadial && !doVol) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, linCenterZ);
    return;
  }

  float jitter = ign(gl_FragCoord.xy + vec2(uStillPhase * 17.3, uStillPhase * 31.1));
  vec3 totalScatter = vec3(0.0);

  // A. Sky-screen radial crepuscular sun shafts (on-axis / semi-forward sun)
  if (doRadial) {
    vec2 toSun = uSunUv - vUv;
    float dist = length(toSun);
    float radialFalloff = exp(-dist * 2.10) * (0.45 + 0.55 * (1.0 - smoothstep(0.0, 1.38, dist)));
    if (radialFalloff > 0.004) {
      vec2 delta = toSun * (min(dist, 0.74) / max(dist, 1e-4));
      const int SAMPLES = 14;
      vec2 stepUv = delta * (0.92 / float(SAMPLES));
      vec2 sampleUv = vUv + stepUv * jitter;
      float decay = 1.0;
      float accum = 0.0;
      float weightSum = 0.0;
      for (int i = 0; i < SAMPLES; ++i) {
        vec2 suv = clamp(sampleUv, vec2(0.001), vec2(0.999));
        float d = textureLod(uDepth, suv, 0.0).x;
        float skyOpen = smoothstep(0.9988, 0.9999, d);
        if (skyOpen > 0.01) {
          vec3 skySample = textureLod(uScene, suv, 0.0).rgb;
          float skyLum = clamp(dot(skySample, vec3(0.2126, 0.7152, 0.0722)), 0.0, 2.5);
          accum += decay * skyOpen * (0.35 + 0.65 * clamp(skyLum * 0.55, 0.0, 1.0));
        }
        weightSum += decay;
        decay *= 0.905;
        sampleUv += stepUv;
      }
      float shaft = (accum / max(weightSum, 1e-4)) * radialFalloff * uShaftStrength;
      float fgLift = mix(1.0, 0.62, smoothstep(0.9988, 0.9999, centerDepth));
      float fgHaloGuard = smoothstep(1.2, 4.0, linCenterZ);
      vec3 warmTint = mix(uSunColor, vec3(1.0, 0.92, 0.78), 0.25);
      totalScatter += warmTint * (shaft * fgLift * fgHaloGuard * 0.72);
    }
  }

  // B. 8-Step IGN-Jittered World-Space Volumetric Valley Mist, Off-Axis Sunbeams & Dual LED Headlight/Floodlight Scatter
  if (doVol) {
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 farH = uViewProjInv * vec4(ndc, 1.0, 1.0);
    vec3 farW = farH.xyz / (abs(farH.w) > 1e-6 ? farH.w : 1e-6);
    vec3 rayVec = farW - uCamPos;
    float rayLen = max(length(rayVec), 1e-4);
    vec3 rayDir = rayVec / rayLen;

    float maxDist = 145.0;
    if (centerDepth < 0.9994) {
      vec4 hitH = uViewProjInv * vec4(ndc, centerDepth * 2.0 - 1.0, 1.0);
      vec3 hitW = hitH.xyz / (abs(hitH.w) > 1e-6 ? hitH.w : 1e-6);
      maxDist = min(length(hitW - uCamPos), 145.0);
    }

    if (maxDist > 2.15) {
      float tMin = 2.0;
      float logRatio = log(max(maxDist / tMin, 1.001));
      float sunCos = dot(rayDir, uSunDir);
      float hgFwd = volHGPhase(sunCos, 0.66);
      float hgSide = volHGPhase(sunCos, 0.16);
      float hlView = 0.64 + 0.36 * (1.0 - abs(dot(rayDir, uHeadlightDir)));
      vec3 hlCross = cross(uHeadlightDir, vec3(0.0, 1.0, 0.0));
      vec3 hlRight = dot(hlCross, hlCross) > 1e-5 ? normalize(hlCross) : vec3(1.0, 0.0, 0.0);
      vec3 sunMistCol = mix(uFogColor, mix(uSunColor, vec3(1.0, 0.93, 0.80), 0.22), 0.66);
      vec3 volAccum = vec3(0.0);

      for (int i = 0; i < 8; ++i) {
        float f0 = float(i) * 0.125;
        float f1 = (float(i) + 1.0) * 0.125;
        float t0 = tMin * exp(logRatio * f0);
        float t1 = tMin * exp(logRatio * f1);
        float t = mix(t0, t1, jitter);
        float dt = max(t1 - t0, 0.0);
        vec3 wp = uCamPos + rayDir * t;

        // 1. Height-stratified 3D drifting alpine valley mist + directional sun-aligned crepuscular shafts
        vec3 mUv = wp * vec3(0.0072, 0.018, 0.0072) + vec3(uTime * 0.007, 0.0, -uTime * 0.004);
        float mistN = sampleVolNoise(mUv);
        if (uMistDensity > 0.015 || uOffAxisStrength > 0.01) {
          float relY = max(wp.y - uGroundY, 0.0);
          float valleyH = exp(-relY * 0.056);
          float nearClear = smoothstep(2.4, 12.0, t);
          float mistRho = smoothstep(0.28, 0.78, mistN) * valleyH * nearClear;
          float ambientMist = mistRho * uMistDensity * 0.00052 * (1.0 + 0.35 * uWetness);
          float sunBeams = 0.0;
          if (uOffAxisStrength > 0.01 && uSunDisc > 0.02) {
            // Project onto plane perpendicular to uSunDir for coherent sun-aligned shafts slicing through pines & poles
            vec3 sunPerp = wp - uSunDir * dot(wp, uSunDir);
            float rayMacro = sampleVolNoise(sunPerp * vec3(0.022, 0.016, 0.022) + vec3(uTime * 0.003, 0.0, -uTime * 0.002));
            float rayFine = sampleVolNoise(sunPerp * vec3(0.055, 0.030, 0.055) + vec3(0.37, 0.19, 0.53));
            float beamRaw = smoothstep(0.24, 0.74, rayMacro * 0.68 + rayFine * 0.32);
            float beamBreak = beamRaw * beamRaw * 0.65 + beamRaw * 0.35;
            float beamH = exp(-relY * 0.026) * nearClear * (0.45 + 0.55 * smoothstep(0.22, 0.75, mistN));
            sunBeams = beamH * beamBreak * uOffAxisStrength * (hgFwd * 0.0098 + hgSide * 0.0068) * (0.48 + 0.52 * uMistDensity);
          }
          volAccum += (uFogColor * ambientMist + sunMistCol * sunBeams) * dt;
        }

        // 2. Dual left/right offset LED volumetric headlight cones (±0.52 m) + night air/rain particulate scatter
        if (uHeadlightInt > 0.01) {
          vec3 toP = wp - uHeadlightPos;
          float along = dot(toP, uHeadlightDir);
          if (along > 0.35 && along < 95.0) {
            vec3 perp = toP - uHeadlightDir * along;
            vec3 perpL = perp + hlRight * 0.52;
            vec3 perpR = perp - hlRight * 0.52;
            float perpL2 = dot(perpL, perpL);
            float perpR2 = dot(perpR, perpR);
            float wideR = 0.36 + along * 0.28;
            float coreR = 0.16 + along * 0.125;
            float invWide2 = 1.0 / max(wideR * wideR, 0.03);
            float invCore2 = 1.0 / max(coreR * coreR, 0.015);
            float wideC = 0.55 * (exp(-perpL2 * invWide2) + exp(-perpR2 * invWide2));
            float coreC = 0.62 * (exp(-perpL2 * invCore2) + exp(-perpR2 * invCore2));
            float hlFall = (1.0 / (1.0 + along * along * 0.0024))
                         * smoothstep(0.35, 2.4, along)
                         * (1.0 - smoothstep(52.0, 95.0, along));
            float airDens = (0.38 + 0.62 * mistN) * (0.55 + 0.85 * uWetness + 0.45 * uMistDensity);
            vec3 hlCol = mix(vec3(1.0, 0.95, 0.85), vec3(0.86, 0.95, 1.0), clamp(coreC * 0.55, 0.0, 1.0));
            volAccum += hlCol * ((wideC * 0.42 + coreC * 0.82) * hlFall * airDens * hlView * uHeadlightInt * dt * 0.024);
          }
        }

        // 3. Nearest FIA stadium floodlight downward volumetric cone scatter
        if (uNearestPoleInt > 0.01) {
          vec3 pVec = wp - uNearestPolePos;
          if (pVec.y < -0.4) {
            float pD2 = dot(pVec, pVec);
            float pD = sqrt(max(pD2, 1e-4));
            float pDown = clamp(-pVec.y / pD, 0.0, 1.0);
            float pCone = (pDown > 0.0 ? pow(pDown, 3.6) : 0.0) * (1.0 / (1.0 + pD2 * 0.0046)) * (1.0 - smoothstep(24.0, 44.0, pD));
            float pAir = (0.38 + 0.62 * mistN) * (0.55 + 0.85 * uWetness + 0.45 * uMistDensity);
            volAccum += uNearestPoleColor * (pCone * pAir * uNearestPoleInt * dt * 0.026);
          }
        }
      }

      // Soft-knee cap preserves crisp dusk/night/midday luminance headroom
      float vPeak = max(volAccum.r, max(volAccum.g, volAccum.b));
      totalScatter += volAccum / (1.0 + vPeak * 0.55);
    }
  }

  gl_FragColor = vec4(max(totalScatter, vec3(0.0)), linCenterZ);
}`;

// Zero-Stall 1×1 GPU Log-Luminance Auto-Exposure (16 taps from pre-filtered _mip5.a,
// cockpit/helmet forward-road metering [0.44..0.78], local shade response & asymmetric pupil dynamics)
const AUTO_EXPOSURE_FRAG = /* glsl */ `
uniform sampler2D uScene;
uniform sampler2D uMip5;
uniform sampler2D uPrevExp;
uniform float uAdaptRate;
uniform float uAdaptRateDark;
uniform float uBypass;
uniform float uCockpit;
uniform float uLocalShade;
varying vec2 vUv;

void main() {
  if (uBypass > 0.5) {
    gl_FragColor = vec4(1.0, 0.26, 1.0, 1.0);
    return;
  }
  float ck = clamp(uCockpit, 0.0, 1.0);
  float logSum = 0.0;
  float wSum = 0.0;
  for (int y = 0; y < 4; ++y) {
    float vExt = 0.14 + float(y) * 0.24;
    float vCkp = 0.44 + float(y) * 0.113333;
    float v = mix(vExt, vCkp, ck);
    for (int x = 0; x < 4; ++x) {
      float u = 0.14 + float(x) * 0.24;
      vec2 suv = vec2(u, v);
      vec2 dExt = suv - vec2(0.5, 0.46);
      float wExt = exp(-dot(dExt, dExt) * 4.2);
      vec2 dCkp = vec2((u - 0.5) * 1.15, (v - 0.61) * 1.45);
      float wCkp = exp(-dot(dCkp, dCkp) * 3.8)
                 * smoothstep(0.38, 0.46, v)
                 * (1.0 - smoothstep(0.76, 0.86, v));
      float w = mix(wExt, wCkp, ck);
      float logL = clamp(textureLod(uMip5, suv, 0.0).a, -6.1, 3.1);
      logSum += w * logL;
      wSum += w;
    }
  }
  float avgLum = exp2(logSum / max(wSum, 1e-4));
  float keyRef = 0.26 * (1.0 + clamp(uLocalShade, 0.0, 1.0) * 0.12);
  float targetMul = clamp(pow(keyRef / max(avgLum, 0.02), 0.38), 0.68, 1.46);
  float prevMul = clamp(textureLod(uPrevExp, vec2(0.5), 0.0).r, 0.68, 1.46);
  float rate = targetMul < prevMul ? clamp(uAdaptRate, 0.0, 1.0) : clamp(uAdaptRateDark, 0.0, 1.0);
  float adapted = clamp(mix(prevMul, targetMul, rate), 0.68, 1.46);
  gl_FragColor = vec4(adapted, avgLum, targetMul, 1.0);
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
uniform mat4 uViewProjInv;
uniform mat4 uPrevViewProj;
uniform vec2 uLens; // focus plane in metres, far blur radius at 900p
uniform float uFocusDistance;
uniform sampler2D uBloom;
uniform sampler2D uBloomWide;
uniform sampler2D uBloomGhost;
uniform sampler2D uLensDirt;
uniform sampler2D uAutoExposure;
uniform sampler2D uShafts;
uniform sampler2D uSSR;
uniform float uSsrStrength;
uniform float uShaftStrength;
uniform vec2 uSunUv;
uniform vec3 uSunColor;
uniform float uVisorSun;
uniform float uVisorSpray;
uniform float uVisorGrime;
uniform float uTearOffProgress;
uniform float uHelmetCam;
uniform vec3 uHelmetLag;
uniform vec3 uShiftGlowCol;
uniform float uLocalShade;
uniform float uHeadlightInt;
uniform float uTelephotoChroma;
uniform float uImpactChroma;
uniform float uHeatShimmer;
uniform vec4 uExhaustUvDepth; // xy = screen UV, z = viewDist (m), w = strength (0..1)
uniform vec4 uHeatPlume0;     // xy = screen UV, z = linDepth (m), w = intensity (0..1)
uniform vec4 uHeatPlume1;     // xy = screen UV, z = linDepth (m), w = intensity (0..1)
uniform float uHeatPlume1Shear; // 0..1 slipstream shear for rival plume (<0 falls back to player shear)
uniform vec3 uCarScreenUv;    // xy = live car screen UV, z = car viewDist (m)
uniform float uShutterScale;
uniform float uLatG;
uniform vec3 uGradeLift;
uniform vec3 uGradeGain;
uniform float uGradeSat;
uniform float uExposure;
uniform float uBloomStrength;
uniform float uSpeedNorm;
uniform float uWetness;
uniform float uCockpit;
uniform float uTime;
uniform float uRenderScale;
uniform vec2 uResolution;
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

// Fast 1D scalar AgX perceptual response (~gamma 2.0 space) for zero-bandwidth post-AgX RCAS
float agxPerceptualScalar(float l) {
  const float minEv = -12.47393;
  const float maxEv =  4.026069;
  float v = clamp(log2(max(l, 1e-10)), minEv, maxEv);
  v = (v - minEv) / (maxEv - minEv);
  float v2 = v * v;
  float v4 = v2 * v2;
  float poly = clamp(15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232, 0.0, 1.0);
  return clamp(pow(max(poly * 1.052, 1e-6), 1.175), 0.0, 1.0);
}

${DISPLAY_GLSL}

// Perspective depth maps 1/z to the clip range. Only the W row of the
// inverse changes along a ray, even for a shifted grid or still projection.
float viewDistance(vec2 uv) {
  float z = textureLod(uDepth, uv, 0.).x * 2.0 - 1.0;
  float denom = uProjectionInverse[2][3] * z + uProjectionInverse[3][3];
  return 1.0 / (abs(denom) > 1e-6 ? denom : 1e-6);
}

// Signed split near/far Circle of Confusion: keeps the whole hero chassis sharp (±2.40 m)
// while melting foreground barriers & distant floodlights/trees into creamy elliptical bokeh.
float signedCoc(float z) {
  float farDelta = z - uLens.x - 2.40;
  if (farDelta > 0.0) {
    return smoothstep(0.0, 0.42, farDelta / max(z, 0.1));
  }
  float nearDelta = uLens.x - 2.40 - z;
  if (nearDelta > 0.0) {
    return -smoothstep(0.0, 0.38, nearDelta / max(uLens.x, 1.0));
  }
  return 0.0;
}
float defocus(float z) {
  return abs(signedCoc(z));
}
vec3 lensColor(vec3 color, vec2 uv) {
  vec3 res = color;
  float centerZ = viewDistance(uv);
  float cCoc = signedCoc(centerZ);
  float amount = abs(cCoc);
  vec2 size = max(vec2(textureSize(uScene, 0)), vec2(1.0));
  // Elliptical 1.35x vertical anamorphic cinema telephoto bokeh disc (clamped <=12px so 16 IGN-jittered taps stay silky smooth with zero dot artifacts!)
  vec2 maxRadius = (min(uLens.y, 12.0) / 900.0) * vec2(size.y / size.x, 1.35);

  // Fast 4-tap near-field foreground probe so out-of-focus barriers/kerbs bleed softly across sharp cars
  float nearBleed = 0.0;
  bool doGather = true;
  if (amount < 0.04) {
    vec2 pr = maxRadius * 0.62;
    nearBleed = max(nearBleed, max(0.0, -signedCoc(viewDistance(clamp(uv + vec2( pr.x,  0.0), vec2(0.001), vec2(0.999))))));
    nearBleed = max(nearBleed, max(0.0, -signedCoc(viewDistance(clamp(uv + vec2(-pr.x,  0.0), vec2(0.001), vec2(0.999))))));
    nearBleed = max(nearBleed, max(0.0, -signedCoc(viewDistance(clamp(uv + vec2( 0.0,  pr.y), vec2(0.001), vec2(0.999))))));
    nearBleed = max(nearBleed, max(0.0, -signedCoc(viewDistance(clamp(uv + vec2( 0.0, -pr.y), vec2(0.001), vec2(0.999))))));
    if (nearBleed < 0.10) doGather = false;
  }

  if (doGather) {
    float gatherAmt = max(amount, nearBleed * 0.85);
    vec2 radius = maxRadius * gatherAmt;
    float baseAngle = ign(gl_FragCoord.xy) * 6.2831853;
    #ifdef STILL
      baseAngle += 2.3999632 / max(uWeight, 0.05);
    #endif
    vec2 dir = vec2(cos(baseAngle), sin(baseAngle));
    const vec3 lumaW = vec3(0.2126, 0.7152, 0.0722);
    vec3 safeCol = clamp(max(color, vec3(0.0)), vec3(0.0), vec3(10.0));
    float cLuma = max(0.0, dot(safeCol, lumaW));
    // Strong HDR highlight preservation: floodlights, brake rotors & taillights bloom into creamy elliptical bokeh
    float cHi = 1.0 + 1.35 * smoothstep(0.9, 3.2, cLuma);
    float cWeight = (amount < 0.04 ? 2.2 : 1.0) * cHi;
    vec3 accum = safeCol * cWeight;
    float weights = cWeight;
    for (int i = 0; i < 16; ++i) {
      float t = (float(i) + 0.5) / 16.0;
      vec2 tap = clamp(uv + dir * radius * sqrt(t), vec2(0.001), vec2(0.999));
      float tapZ = viewDistance(tap);
      float tapCoc = signedCoc(tapZ);
      float w = 0.0;
      if (tapCoc < -0.04) {
        // Soft near-field foreground barrier/kerb bleed over sharp midground & far background
        float nearW = smoothstep(0.04, 0.45, -tapCoc);
        float bleedGate = tapZ < centerZ + 0.35 ? 1.0 : smoothstep(0.04, 0.30, amount);
        w = nearW * bleedGate * (1.0 - 0.25 * t) * 0.92;
      } else if (cCoc > 0.03) {
        // Far-field gather rejects crisp in-focus chassis/wing silhouettes cleanly
        w = smoothstep(0.0, 0.7 * max(cCoc, 0.05), tapCoc) * (1.0 - 0.30 * t);
      }
      if (w > 0.001) {
        vec3 tapCol = clamp(max(textureLod(uScene, tap, 0.0).rgb, vec3(0.0)), vec3(0.0), vec3(10.0));
        float tapLuma = max(0.0, dot(tapCol, lumaW));
        float hiBoost = 1.0 + 1.35 * smoothstep(0.9, 3.2, tapLuma);
        float tw = w * hiBoost;
        accum += tw * tapCol;
        weights += tw;
      }
      dir = mat2(-0.73736888, 0.67549029, -0.67549029, -0.73736888) * dir;
    }
    res = accum / max(weights, 1e-5);
  }
  return res;
}

// Jiménez Multi-Bounce Colored AO: preserves saturated warm/crimson/papaya/blue inter-reflections in crevices.
vec3 multiBounceAO(float visibility, vec3 albedo) {
  vec3 a =  2.0404 * albedo - 0.3324;
  vec3 b = -4.7951 * albedo + 0.6417;
  vec3 c =  2.7552 * albedo + 0.6903;
  return clamp(max(vec3(visibility), ((visibility * a + b) * visibility + c) * visibility), vec3(0.0), vec3(1.0));
}

// Compact, physically anchored twin-nozzle convective exhaust heat-shimmer plume with crisp
// 2-octave upward-advecting air turbulence (~1.4-2.4 px idle/low-speed, ~0.6-1.1 px sheared
// at 250 km/h), strictly capped below rear-wing mainplane & depth-gated against foreground chassis.
vec2 applyHeatPlume(vec4 plume, vec2 uv, float rawLinDepth, vec2 invRes, float t, float speedShear) {
  if (plume.w <= 0.005 || plume.z <= 0.25) return vec2(0.0);
  float depthGate = smoothstep(plume.z - 0.04, plume.z + 0.22, rawLinDepth);
  if (depthGate <= 0.002) return vec2(0.0);
  float tanHalfFov = abs(uProjectionInverse[1][1]);
  float fovScale = tanHalfFov > 0.05 ? clamp(0.5317 / tanHalfFov, 0.45, 3.5) : 1.0;
  float pScale = clamp((6.0 / max(plume.z, 1.5)) * fovScale, 0.18, 2.0);
  float shear = clamp(speedShear, 0.0, 1.0);
  vec2 d = uv - plume.xy;
  float hSpan = mix(0.062, 0.032, shear) * pScale;
  float hNorm = (d.y + 0.006 * pScale) / max(hSpan, 1e-4);
  if (hNorm <= 0.0 || hNorm >= 1.0) return vec2(0.0);
  float baseHalfW = mix(0.022, 0.015, shear) * pScale;
  float swellW = mix(0.0045, 0.0022, shear) * pScale;
  float halfW = baseHalfW * (1.0 - 0.42 * hNorm) + swellW * sin(hNorm * 3.14159265);
  float latNorm = abs(d.x) / max(halfW, 1e-4);
  if (latNorm >= 1.0) return vec2(0.0);
  float lobeU = (abs(d.x) - 0.0085 * pScale) / max(0.010 * pScale, 1e-4);
  float twinLobe = exp(-(lobeU * lobeU)) * (1.0 - smoothstep(0.55, 1.0, latNorm * latNorm));
  float latShape = mix(twinLobe, 1.0 - smoothstep(0.25, 1.0, latNorm * latNorm), smoothstep(0.18, 0.58, hNorm));
  float env = smoothstep(0.0, 0.16, hNorm) * (1.0 - smoothstep(0.50, 1.0, hNorm)) * latShape;
  float plumeInten = sqrt(clamp(plume.w, 0.0, 1.0)) * smoothstep(0.005, 0.06, plume.w);
  float mask = env * depthGate * plumeInten;
  if (mask <= 0.002) return vec2(0.0);
  vec2 q = vec2(d.x / max(halfW, 1e-4), hNorm * 3.6);
  float adv = t * (6.5 + 9.0 * shear);
  float phase1 = q.y * 7.5 - adv;
  float phase2 = q.y * 15.2 - adv * 1.75;
  float n1x = cos(phase1 + sin(q.x * 5.2 + t * 4.8) * 1.15);
  float n1y = sin(q.x * 5.6 - cos(phase1 * 0.92 - t * 3.4) * 1.10);
  float n2x = cos(phase2 - q.x * 8.4 - t * 6.2);
  float n2y = sin(q.x * 11.8 + phase2 * 0.85);
  vec2 curl = vec2(n1x * 0.62 + n2x * 0.38, n1y * 0.58 + n2y * 0.42);
  return curl * (invRes * mix(2.65, 1.25, shear) * mask);
}

// Hero car & cockpit foreground protection mask for 3D velocity motion blur:
// centered on live uCarScreenUv so Chase drift & panning TV broadcast cameras
// keep the hero car & cockpit wheel 100% razor-sharp while near peripheral tarmac
// (abs(uv.x-0.5)>0.22 && uv.y<0.58) streaks cleanly from 1.35m → 4.5m!
float motionBgMask(float linDepth, vec2 uv) {
  float carDist = uCarScreenUv.z > 0.5 ? uCarScreenUv.z : (uFocusDistance > 0.5 ? uFocusDistance : 6.0);
  float periphLat = smoothstep(0.22, 0.34, abs(uv.x - 0.5));
  float periphLow = 1.0 - smoothstep(0.46, 0.58, uv.y);
  float periphRoad = periphLat * periphLow * smoothstep(1.35, 4.5, linDepth);
  if (uCockpit > 0.5 || carDist < 2.6) {
    return max(smoothstep(2.95, 9.5, linDepth), periphRoad * 0.92);
  }
  float distScale = clamp(6.0 / max(carDist, 2.5), 0.35, 1.25);
  vec2 fromCar = (uv - uCarScreenUv.xy) / distScale;
  float radRamp = smoothstep(0.15, 0.68, length(fromCar * vec2(1.12, 1.32)));
  float smoothField = radRamp * sqrt(radRamp);
  float tightCar = (1.0 - smoothstep(1.9, 3.8, abs(linDepth - carDist)))
                 * (1.0 - smoothstep(0.12, 0.24, length(fromCar * vec2(1.75, 1.85))));
  // On long-lens TV cameras (carDist > 9m), allow both foreground & background away from car depth to streak
  float depthOutside = smoothstep(2.2, 5.2, abs(linDepth - carDist));
  float fieldMask = mix(smoothField, max(smoothField, depthOutside * 0.88), smoothstep(9.0, 18.0, carDist));
  return max(fieldMask * smoothstep(0.85, 1.60, linDepth), periphRoad * 0.92) * (1.0 - tightCar);
}

void main() {
  vec2 centered = vUv - 0.5;
  float aspect = max(uResolution.x, 1.0) / max(uResolution.y, 1.0);
  // Slightly wider horizontal safe zone for wide monitors / apex focus
  vec2 radVec = vec2(centered.x * 1.05, centered.y * 1.12);
  float r2 = dot(radVec, radVec);

  // Smooth ramp building cleanly from 110 → 200 → 300 km/h + DRS
  float speedFactor = smoothstep(0.32, 1.08, max(uSpeedNorm, 0.0));

  // Preserve full green/red/blue alignment for braking points and cockpit
  // instruments. Apply subtle polycarbonate visor edge curvature strictly outside
  // the central sightline when driving in cockpit or 3D helmet cam view.
  float visorActive = max(uCockpit, uHelmetCam);
  float helmWetBoost = 1.0 + 0.32 * clamp(uHelmetCam, 0.0, 1.0);
  vec2 sampleUv = vUv;
  if (visorActive > 0.5 && uLens.y <= 0.01) {
    float curveMask = smoothstep(0.24, 0.85, r2);
    float curveAmt = (0.008 + 0.006 * uVisorSun + 0.014 * clamp(uHelmetCam, 0.0, 1.0)) * curveMask;
    sampleUv += centered * (r2 * curveAmt);
  }
  // Wet-weather crystal-clear refractive polycarbonate visor beads, lateral-G tilted trails
  // & radial aero streaks (cockpit/helmet camera), plus dynamic rooster-tail visor spray, stint grime
  // & interactive left-to-right refractive tear-off film peel wipe.
  float dropSpec = 0.0;
  float dropEdge = 0.0;
  float dropCaustic = 0.0;
  float dropInside = 0.0;
  float visorWiped = 0.0;
  float tearEdgeSpec = 0.0;
  float visorSprayMist = 0.0;
  float visorGrimeDark = 0.0;
  float visorGrimeHaze = 0.0;
  if (visorActive > 0.5 && uTearOffProgress > 0.001 && uTearOffProgress < 0.999) {
    float tearX = mix(-0.12, 1.12, clamp(uTearOffProgress, 0.0, 1.0));
    float tearBow = -0.065 * centered.y * centered.y + 0.024 * centered.y;
    float peelFront = tearX + tearBow;
    visorWiped = 1.0 - smoothstep(peelFront - 0.04, peelFront + 0.008, vUv.x);
    float dPeel = vUv.x - peelFront;
    float dPeelN = dPeel / 0.022;
    float peelBand = exp(-(dPeelN * dPeelN));
    if (peelBand > 0.004) {
      // Crisp refractive polycarbonate tear-off peel ridge + specular film edge glint
      sampleUv.x += dPeel * 0.42 * peelBand;
      sampleUv.y += centered.y * 0.018 * peelBand;
      tearEdgeSpec = peelBand * (0.55 + 0.45 * smoothstep(-0.35, 0.45, centered.y));
    }
  }
  float effVisorSpray = clamp(uVisorSpray, 0.0, 1.0) * (1.0 - visorWiped);
  float effVisorGrime = clamp(uVisorGrime, 0.0, 1.0) * (1.0 - visorWiped);
  float effVisorWet = max(uWetness, effVisorSpray * 0.85);
  float latShear = clamp(uLatG, -2.5, 2.5) * 0.22;
  float minDropR2 = uHelmetCam > 0.5 ? 0.010 : 0.08;
  if (visorActive > 0.5 && effVisorWet > 0.25 && r2 > minDropR2) {
    float dropZone = uHelmetCam > 0.5 ? smoothstep(0.012, 0.13, r2) : smoothstep(0.08, 0.32, r2);
    float dropRim = dropZone * smoothstep(0.25, 0.75, effVisorWet) * (1.0 - visorWiped * 0.78);
    float helmetVal = clamp(uHelmetCam, 0.0, 1.0);
    float visorWinRaw = smoothstep(0.20, 0.42, vUv.y + abs(centered.x) * 0.38);
    float visorWin = mix(visorWinRaw, 1.0, helmetVal * 0.25);
    float wheelClearRaw = smoothstep(0.14, 0.26, abs(centered.x)) + smoothstep(0.30, 0.44, vUv.y);
    float wheelClear = mix(min(1.0, wheelClearRaw), 1.0, helmetVal * 0.18);
    float haloFade = 1.0 - 0.28 * smoothstep(0.84, 0.97, vUv.y);
    dropRim *= visorWin * min(1.0, wheelClear) * haloFade * helmWetBoost;
    if (dropRim > 0.01) {
      float spd = clamp(uSpeedNorm, 0.0, 1.0);
      float aeroBlend = smoothstep(0.10, 0.68, spd);

      // 3-scale adhered & gravity-driven refractive polycarbonate water beads (14.5 macro, 24.0 mid, 38.0 fine mist)
      float gravWeight = dropRim * (1.0 - 0.52 * aeroBlend);
      if (gravWeight > 0.01) {
        vec2 aspectUv = vec2(vUv.x * aspect - vUv.y * latShear * 0.45, vUv.y);
        float spdBoost = 0.65 + 0.55 * spd;
        float invAspect = 1.0 / max(aspect, 0.5);
        for (int dl = 0; dl < 3; dl++) {
          float scale = dl == 0 ? 14.5 : (dl == 1 ? 24.0 : 38.0);
          float layerGate = dl == 0
            ? (uHelmetCam > 0.5 ? smoothstep(0.032, 0.14, r2) : smoothstep(0.11, 0.34, r2))
            : 1.0;
          float layerW = gravWeight * layerGate;
          if (layerW <= 0.01) continue;
          float colId = floor(aspectUv.x * scale);
          float colHash = fract(sin(colId * 91.7 + float(dl) * 37.3) * 43758.5453);
          float fallSpd = (dl == 2 ? 0.018 : (0.038 + 0.068 * colHash)) * spdBoost;
          vec2 grid = vec2(aspectUv.x * scale, aspectUv.y * scale + uTime * fallSpd + colHash * 13.0 + float(dl) * 4.7);
          vec2 cell = floor(grid);
          vec2 f = fract(grid) - 0.5;
          float h = fract(sin(dot(cell, vec2(127.1, 311.7)) + float(dl) * 53.1) * 43758.5453);
          float thresh = dl == 0 ? 0.54 : (dl == 1 ? 0.48 : 0.46);
          if (h > thresh) {
            float life = fract(uTime * (0.12 + 0.11 * fract(h * 13.7)) + h * 7.3);
            float fade = smoothstep(0.0, 0.14, life) * (1.0 - smoothstep(0.84, 1.0, life));
            vec2 j = vec2((fract(h * 19.3) - 0.5) * 0.28, (fract(h * 47.7) - 0.5) * 0.20 - (life - 0.5) * 0.14);
            vec2 d = f - j;
            d.y *= 0.84;
            float radMin = 0.11;
            float radSpan = 0.07;
            float rad = (radMin + fract(h * 71.1) * radSpan) * (0.72 + 0.28 * fade);
            float dist = length(d);
            if (dist < rad) {
              vec2 dDir = d / max(dist, 1e-4);
              float centerSmooth = smoothstep(0.0, rad * 0.18, dist);
              float dome = (1.0 - smoothstep(rad * 0.12, rad, dist)) * fade;
              // Crisp spherical water-lens UV refraction (authentic 6-18 px glass droplets, zero fisheye rings)
              vec2 refrDir = vec2(dDir.x * invAspect, dDir.y) * centerSmooth;
              sampleUv -= refrDir * (0.017 * dome * (1.0 - dist / max(rad, 1e-4)) * min(layerW, 1.10));
              dropInside = max(dropInside, dome * layerW);
              // Razor-sharp glass pinpoint glint + subtle lower backlit caustic + fine meniscus rim
              float spRaw = smoothstep(0.70, 0.98, dot(dDir, vec2(-0.34, 0.94)));
              float specArc = (spRaw > 0.0 ? pow(max(spRaw, 0.0), 4.2) : 0.0)
                            * smoothstep(rad * 0.26, rad * 0.84, dist)
                            * (1.0 - smoothstep(rad * 0.87, rad, dist)) * fade;
              dropSpec += specArc * layerW * 0.52;
              float causticCore = smoothstep(0.10, 0.84, dot(dDir, vec2(0.36, -0.93)))
                                * smoothstep(rad * 0.08, rad * 0.58, dist)
                                * (1.0 - smoothstep(rad * 0.65, rad * 0.96, dist)) * fade;
              dropCaustic = max(dropCaustic, causticCore * 0.32 * layerW);
              float edgeRing = smoothstep(rad * 0.72, rad * 0.89, dist) * (1.0 - smoothstep(rad * 0.91, rad, dist)) * fade;
              dropEdge = max(dropEdge, edgeRing * 0.18 * layerW);
            } else if (dl < 2 && d.y > 0.0 && d.y < rad * 2.5 && abs(d.x) < rad * 0.42) {
              // Slender wet trailing filament behind sliding bead (tilted with lateral G)
              float trail = (1.0 - smoothstep(0.0, rad * 0.42, abs(d.x)))
                          * (1.0 - smoothstep(0.0, rad * 2.5, d.y)) * fade * 0.58;
              sampleUv -= vec2(d.x * invAspect, d.y * 0.22) * (0.012 * trail * layerW);
              dropInside = max(dropInside, trail * 0.44 * layerW);
              dropSpec += trail * 0.10 * layerW;
              dropEdge = max(dropEdge, smoothstep(rad * 0.24, rad * 0.42, abs(d.x)) * trail * 0.14 * layerW);
            }
          }
        }
      }

      // Airspeed-swept radial polycarbonate visor rivulets/streaks (glistening head bead + trailing tail)
      float aeroWeight = dropRim * smoothstep(0.18, 0.72, aeroBlend);
      if (aeroWeight > 0.01) {
        vec2 pVec = vec2(centered.x * aspect * 0.92 - latShear * 0.16, centered.y + 0.05);
        float pRad = length(pVec);
        vec2 radDir = pVec / max(pRad, 1e-4);
        vec2 tanDir = vec2(-radDir.y, radDir.x);
        float invAspect = 1.0 / max(aspect, 0.5);
        float angNorm = atan(pVec.y, pVec.x) * 0.15915494 + 0.5;
        float streakLen = mix(0.32, 0.14, aeroBlend);
        for (int al = 0; al < 2; al++) {
          float sectors = al == 0 ? 22.0 : 34.0;
          float radScale = al == 0 ? 4.6 : 7.8;
          float secId = floor(angNorm * sectors);
          float secHash = fract(sin(secId * 113.3 + float(al) * 41.7) * 43758.5453);
          float sweepSpd = (0.42 + 0.92 * secHash) * (0.55 + 1.55 * spd);
          vec2 pGrid = vec2(angNorm * sectors, pRad * radScale - uTime * sweepSpd + secHash * 17.0);
          vec2 cell = floor(pGrid);
          vec2 f = fract(pGrid) - 0.5;
          float h = fract(sin(dot(cell, vec2(157.3, 289.1)) + float(al) * 67.3) * 43758.5453);
          if (h > 0.46) {
            float life = fract(uTime * (0.24 + 0.22 * fract(h * 17.3)) + h * 9.1);
            float fade = smoothstep(0.0, 0.12, life) * (1.0 - smoothstep(0.84, 1.0, life));
            float wiggle = sin(pRad * 26.0 + secHash * 19.0 + float(al) * 7.0) * 0.042;
            vec2 j = vec2((fract(h * 23.7) - 0.5) * 0.28 + wiggle, 0.16 + (fract(h * 53.9) - 0.5) * 0.10);
            vec2 d = f - j;
            float cellFade = 1.0 - smoothstep(0.36, 0.50, abs(f.y));
            // 1. Glistening leading wet head bead pushed outward by airflow
            vec2 dHead = vec2(d.x, d.y * 0.65);
            float headRad = (0.09 + fract(h * 83.1) * 0.06) * (0.72 + 0.28 * fade);
            float headDist = length(dHead);
            if (headDist < headRad) {
              vec2 hdDir = dHead / max(headDist, 1e-4);
              float dome = (1.0 - smoothstep(headRad * 0.12, headRad, headDist)) * fade * cellFade;
              vec2 screenDir = tanDir * hdDir.x + radDir * hdDir.y;
              screenDir.x *= invAspect;
              sampleUv -= screenDir * (0.020 * dome * (1.0 - headDist / max(headRad, 1e-4)) * min(aeroWeight, 1.15));
              dropInside = max(dropInside, dome * aeroWeight);
              float spHead = smoothstep(0.70, 0.98, dot(hdDir, vec2(-0.34, 0.94)));
              float specArc = (spHead > 0.0 ? pow(max(spHead, 0.0), 4.2) : 0.0)
                            * smoothstep(headRad * 0.26, headRad * 0.84, headDist)
                            * (1.0 - smoothstep(headRad * 0.87, headRad, headDist)) * fade * cellFade;
              dropSpec += specArc * aeroWeight * 0.48;
              float causticCore = smoothstep(0.10, 0.84, dot(hdDir, vec2(0.36, -0.93)))
                                * smoothstep(headRad * 0.08, headRad * 0.58, headDist)
                                * (1.0 - smoothstep(headRad * 0.65, headRad * 0.96, headDist)) * fade * cellFade;
              dropCaustic = max(dropCaustic, causticCore * 0.28 * aeroWeight);
              float edgeRing = smoothstep(headRad * 0.68, headRad * 0.88, headDist) * (1.0 - smoothstep(headRad * 0.90, headRad, headDist)) * fade * cellFade;
              dropEdge = max(dropEdge, edgeRing * 0.24 * aeroWeight);
            } else if (d.y < 0.0 && d.y > -0.68 && abs(d.x) < headRad * 0.54) {
              // 2. Wind-sheared trailing radial water rivulet streaming behind the head bead
              float tailT = clamp(-d.y / 0.68, 0.0, 1.0);
              float tailHalfW = headRad * mix(0.52, 0.14, tailT) * (0.75 + 0.25 * (1.0 - streakLen));
              float latRatio = abs(d.x) / max(tailHalfW, 1e-4);
              if (latRatio < 1.0) {
                float tailMask = (1.0 - smoothstep(0.18, 1.0, latRatio)) * (1.0 - smoothstep(0.35, 1.0, tailT)) * fade * cellFade;
                vec2 latScreen = tanDir * (d.x / max(tailHalfW, 1e-4));
                latScreen.x *= invAspect;
                sampleUv -= latScreen * (0.009 * tailMask * aeroWeight);
                dropInside = max(dropInside, tailMask * 0.60 * aeroWeight);
                float tailRim = smoothstep(0.55, 0.94, latRatio) * (1.0 - smoothstep(0.92, 1.0, latRatio)) * (1.0 - tailT) * fade * cellFade;
                dropEdge = max(dropEdge, tailRim * 0.20 * aeroWeight);
                float tailGlint = (1.0 - smoothstep(0.0, 0.55, abs(d.x / max(tailHalfW, 1e-4) + 0.25))) * (1.0 - tailT) * fade * cellFade;
                dropSpec += tailGlint * 0.22 * aeroWeight;
                dropCaustic = max(dropCaustic, tailMask * 0.16 * aeroWeight);
              }
            }
          }
        }
      }
    }
  } else if (visorActive <= 0.5 && uWetness > 0.25 && r2 > 0.34) {
    // Subtle peripheral camera-lens rain droplets & mist in chase / broadcast TV cameras
    float lensRim = smoothstep(0.34, 0.82, r2) * smoothstep(0.25, 0.80, uWetness) * 0.58;
    if (lensRim > 0.01) {
      vec2 lUv = vec2(vUv.x * aspect - vUv.y * latShear * 0.30, vUv.y);
      float invAspect = 1.0 / max(aspect, 0.5);
      float scale = 8.5;
      float colId = floor(lUv.x * scale);
      float colHash = fract(sin(colId * 83.1 + 19.7) * 43758.5453);
      vec2 grid = vec2(lUv.x * scale, lUv.y * scale + uTime * (0.04 + 0.06 * colHash) + colHash * 11.0);
      vec2 cell = floor(grid);
      vec2 f = fract(grid) - 0.5;
      float h = fract(sin(dot(cell, vec2(127.1, 311.7)) + 17.3) * 43758.5453);
      if (h > 0.58) {
        float life = fract(uTime * (0.14 + 0.12 * fract(h * 11.3)) + h * 5.7);
        float fade = sin(life * 3.14159265);
        vec2 j = vec2((fract(h * 29.1) - 0.5) * 0.36, (fract(h * 43.3) - 0.5) * 0.24);
        vec2 d = f - j;
        float rad = (0.12 + fract(h * 61.7) * 0.11) * (0.55 + 0.45 * fade);
        float dist = length(d);
        if (dist < rad) {
          vec2 dDir = d / max(dist, 1e-4);
          float dome = (1.0 - smoothstep(rad * 0.14, rad, dist)) * fade;
          sampleUv -= vec2(dDir.x * invAspect, dDir.y) * (0.032 * dome * (1.0 - dist / max(rad, 1e-4)) * lensRim);
          dropInside = max(dropInside, dome * lensRim * 0.90);
          float spLens = smoothstep(0.54, 0.94, dot(dDir, vec2(-0.34, 0.94)));
          float specArc = (spLens > 0.0 ? pow(spLens, 1.8) : 0.0)
                        * smoothstep(rad * 0.36, rad * 0.88, dist) * fade;
          dropSpec += specArc * lensRim * 0.64;
          dropEdge = max(dropEdge, smoothstep(rad * 0.72, rad * 0.90, dist) * (1.0 - smoothstep(rad * 0.90, rad, dist)) * fade * 0.24 * lensRim);
        }
      }
    }
  }
  // Subtle lower-corner wet condensation mist inside Helmet Cam + continuous rooster-tail spray mist
  if (uHelmetCam > 0.5 && effVisorWet > 0.25) {
    float cornerLat = smoothstep(0.18, 0.44, abs(centered.x));
    float cornerLow = 1.0 - smoothstep(-0.36, -0.02, centered.y);
    float mistTex = 0.65 + 0.35 * sin(vUv.x * 29.0 + sin(vUv.y * 23.0 + uTime * 0.4) * 1.3);
    float cornerMist = cornerLat * cornerLow * smoothstep(0.25, 0.85, effVisorWet) * (1.0 - visorWiped * 0.70) * mistTex * 0.48;
    visorSprayMist = max(visorSprayMist, cornerMist);
    dropInside = max(dropInside, cornerMist * 0.35);
  }
  if (visorActive > 0.5 && effVisorSpray > 0.01 && r2 > minDropR2) {
    float sWin = mix(smoothstep(0.18, 0.44, vUv.y + abs(centered.x) * 0.22), 1.0, clamp(uHelmetCam, 0.0, 1.0) * 0.75);
    float sWheel = mix(min(1.0, smoothstep(0.14, 0.26, abs(centered.x)) + smoothstep(0.30, 0.44, vUv.y)), 1.0, clamp(uHelmetCam, 0.0, 1.0) * 0.70);
    float sprayZone = uHelmetCam > 0.5 ? smoothstep(0.014, 0.18, r2) : smoothstep(0.08, 0.42, r2);
    float sprayRim = sprayZone * sWin * sWheel;
    float spN1 = sin(vUv.x * 38.0 + uTime * 3.8 + sin(vUv.y * 24.0 - uTime * 2.6)) * 0.5 + 0.5;
    float spN2 = cos(vUv.y * 54.0 - uTime * 5.2 + vUv.x * 19.0) * 0.5 + 0.5;
    visorSprayMist = max(visorSprayMist, sprayRim * effVisorSpray * (0.45 + 0.55 * spN1 * spN2));
    sampleUv += vec2(spN1 - 0.5, spN2 - 0.5) * (0.0045 * visorSprayMist);
    dropInside = max(dropInside, visorSprayMist * 0.38);
  }
  // Subtle stint rubber-marble micro-specks & polycarbonate sun smudge (cockpit/helmet only, wiped clean by tear-off)
  if (visorActive > 0.5 && effVisorGrime > 0.005) {
    float gWin = smoothstep(0.18, 0.42, vUv.y + abs(centered.x) * 0.20);
    float gWheel = min(1.0, smoothstep(0.14, 0.26, abs(centered.x)) + smoothstep(0.30, 0.44, vUv.y));
    float gZone = gWin * gWheel * (0.30 + 0.70 * smoothstep(0.06, 0.44, r2));
    vec2 gGridA = vec2(vUv.x * 1.77, vUv.y) * 18.0;
    vec2 gCellA = floor(gGridA);
    vec2 gFracA = fract(gGridA) - 0.5;
    float gHashA = fract(sin(dot(gCellA, vec2(127.1, 311.7))) * 43758.5453);
    float speckA = 0.0;
    if (gHashA > 0.72) {
      vec2 gOff = (vec2(fract(gHashA * 17.3), fract(gHashA * 41.9)) - 0.5) * 0.55;
      float gRad = 0.045 + fract(gHashA * 73.1) * 0.065;
      speckA = (1.0 - smoothstep(gRad * 0.35, gRad, length(gFracA - gOff))) * smoothstep(0.72, 0.96, gHashA);
    }
    vec2 gGridB = vec2(vUv.x * 1.77, vUv.y) * 44.0 + vec2(9.2, 4.7);
    vec2 gCellB = floor(gGridB);
    vec2 gFracB = fract(gGridB) - 0.5;
    float gHashB = fract(sin(dot(gCellB, vec2(269.5, 183.3))) * 43758.5453);
    float speckB = 0.0;
    if (gHashB > 0.80) {
      vec2 gOffB = (vec2(fract(gHashB * 29.1), fract(gHashB * 61.7)) - 0.5) * 0.50;
      float gRadB = 0.055 + fract(gHashB * 89.3) * 0.070;
      speckB = (1.0 - smoothstep(gRadB * 0.30, gRadB, length(gFracB - gOffB))) * smoothstep(0.80, 0.98, gHashB);
    }
    visorGrimeDark = clamp((speckA * 0.75 + speckB * 0.52) * gZone * effVisorGrime, 0.0, 0.22);
    visorGrimeHaze = gZone * effVisorGrime;
  }
  // Ultra-subtle sun-baked far-tarmac thermal heat-haze mirage strictly on far horizon (> 68 m)
  // (decoupled from uLens.y so TV broadcast lenses keep heat shimmer; zero wobble on near tarmac or car)
  if (uHeatShimmer > 0.01 && uWetness < 0.20 && vUv.y < 0.55) {
    float hZ = viewDistance(vUv);
    float distMask = smoothstep(68.0, 185.0, hZ) * (1.0 - smoothstep(320.0, 620.0, hZ));
    float bandMask = smoothstep(0.24, 0.38, vUv.y) * (1.0 - smoothstep(0.46, 0.55, vUv.y));
    float shim = distMask * bandMask * uHeatShimmer;
    if (shim > 0.005) {
      float w1 = sin(vUv.x * 86.0 + uTime * 5.8 + sin(vUv.y * 58.0 - uTime * 7.2) * 1.4);
      float w2 = cos(vUv.x * 142.0 - uTime * 4.3 + vUv.y * 96.0);
      sampleUv.x += (w1 * 0.65 + w2 * 0.35) * (0.00034 * shim);
      sampleUv.y += (w2 * 0.55 - w1 * 0.45) * (0.00024 * shim);
    }
  }
  // Fallback legacy exhaust heat-haze plume (strictly gated off when uHeatPlume0 is active to prevent double-stacking)
  if (uExhaustUvDepth.w > 0.01 && uHeatPlume0.w <= 0.005) {
    float exDepth = max(uExhaustUvDepth.z, 1.5);
    float exTanHalfFov = abs(uProjectionInverse[1][1]);
    float exFovScale = exTanHalfFov > 0.05 ? clamp(0.5317 / exTanHalfFov, 0.45, 3.5) : 1.0;
    float exScale = clamp((6.0 / exDepth) * exFovScale, 0.18, 2.0);
    float exShear = smoothstep(0.06, 0.62, max(uSpeedNorm, 0.0));
    vec2 exDelta = vUv - uExhaustUvDepth.xy;
    float exRx = mix(0.032, 0.022, exShear) * exScale;
    float exRy = mix(0.044, 0.024, exShear) * exScale;
    vec2 plumeCoord = vec2(exDelta.x / max(exRx, 1e-4), (exDelta.y - mix(0.024, 0.014, exShear) * exScale) / max(exRy, 1e-4));
    float plumeR2 = dot(plumeCoord, plumeCoord);
    if (plumeR2 < 1.0) {
      float exLinDepth = viewDistance(vUv);
      float exDepthOcc = smoothstep(exDepth - 0.05, exDepth + 0.28, exLinDepth);
      if (exDepthOcc > 0.005) {
        float plumeMask = (1.0 - smoothstep(0.08, 1.0, plumeR2))
          * smoothstep(-0.010 * exScale, 0.008 * exScale, exDelta.y)
          * uExhaustUvDepth.w * exDepthOcc;
        float invSc = 1.0 / max(exScale, 0.2);
        float adv = uTime * (10.5 + 13.5 * exShear);
        float wA = sin(exDelta.y * invSc * 260.0 - adv + sin(exDelta.x * invSc * 185.0 + uTime * 7.5) * 1.2);
        float wB = cos(exDelta.x * invSc * 280.0 + exDelta.y * invSc * 175.0 - adv * 1.25);
        float amp = clamp(0.00075 * exScale, 0.00020, 0.00105) * mix(1.0, 0.42, exShear);
        sampleUv.x += (wA * 0.60 + wB * 0.40) * (amp * plumeMask);
        sampleUv.y += (wB * 0.55 - wA * 0.45) * (amp * 0.72 * plumeMask);
      }
    }
  }
  // Screen-space twin exhaust heat-shimmer plumes (tight convective/slipstream-sheared 2-octave curl, depth-gated)
  if (uHeatPlume0.w > 0.005 || uHeatPlume1.w > 0.005) {
    float plumeLinDepth = viewDistance(vUv);
    vec2 invSceneRes = 1.0 / vec2(textureSize(uScene, 0));
    float playerShear = smoothstep(0.06, 0.62, max(uSpeedNorm, 0.0));
    float rivalShear = uHeatPlume1Shear >= 0.0 ? clamp(uHeatPlume1Shear, 0.0, 1.0) : playerShear;
    sampleUv += applyHeatPlume(uHeatPlume0, vUv, plumeLinDepth, invSceneRes, uTime, playerShear);
    sampleUv += applyHeatPlume(uHeatPlume1, vUv, plumeLinDepth, invSceneRes, uTime, rivalShear);
  }
  vec2 baseUv = clamp(sampleUv, vec2(0.001), vec2(0.999));
  vec3 sceneCol = texture2D(uScene, baseUv).rgb;
  // Save 4 cardinal HDR luminances for zero-bandwidth post-AgX Contrast-Adaptive Sharpening (RCAS)
  float rcasLumaC = 0.0;
  float rcasLumaN = 0.0;
  float rcasLumaS = 0.0;
  float rcasLumaW = 0.0;
  float rcasLumaE = 0.0;
  // Reconstruct detail at output resolution with a contrast-limited cross filter
  // and perceptual Reinhard-weighted HDR directional edge AA BEFORE visor drops
  // and bilateral contact AO so bright wing/fence edges never shimmer/halo.
  #ifndef STILL
  {
    vec2 px = 1./vec2(textureSize(uScene,0));
    vec3 n = textureLod(uScene,baseUv+vec2(0.,px.y),0.).rgb;
    vec3 s = textureLod(uScene,baseUv-vec2(0.,px.y),0.).rgb;
    vec3 w = textureLod(uScene,baseUv-vec2(px.x,0.),0.).rgb;
    vec3 e = textureLod(uScene,baseUv+vec2(px.x,0.),0.).rgb;
    const vec3 Y = vec3(.2126,.7152,.0722);
    rcasLumaC = max(dot(max(sceneCol, vec3(0.0)), Y), 0.0);
    rcasLumaN = max(dot(max(n, vec3(0.0)), Y), 0.0);
    rcasLumaS = max(dot(max(s, vec3(0.0)), Y), 0.0);
    rcasLumaW = max(dot(max(w, vec3(0.0)), Y), 0.0);
    rcasLumaE = max(dot(max(e, vec3(0.0)), Y), 0.0);
    float lC = rcasLumaC / (1.0 + rcasLumaC);
    float lN = rcasLumaN / (1.0 + rcasLumaN);
    float lS = rcasLumaS / (1.0 + rcasLumaS);
    float lW = rcasLumaW / (1.0 + rcasLumaW);
    float lE = rcasLumaE / (1.0 + rcasLumaE);
    float lLo = min(min(lN, lS), min(lW, lE));
    float lHi = max(max(lN, lS), max(lW, lE));
    float contrast = (lHi - lLo) / (.045 + lHi + lLo);
    float edge = smoothstep(.24,.58,contrast);
    if (uRenderScale < .999) {
      vec3 lo = min(min(n,s),min(w,e)), hi = max(max(n,s),max(w,e));
      vec3 detail = sceneCol - .25*(n+s+e+w);
      float gain = min(.34, (1.-uRenderScale)*1.25);
      sceneCol = clamp(sceneCol + (1.-edge)*gain*detail, min(sceneCol,lo), max(sceneCol,hi));
    }
    if (edge > .02) {
      vec2 gradient = vec2(lE - lW, lN - lS);
      vec2 tangent = vec2(-gradient.y,gradient.x);
      tangent *= .58 * inversesqrt(dot(gradient,gradient) + 1e-6);
      vec3 tA = max(textureLod(uScene, clamp(baseUv + tangent*px, vec2(0.001), vec2(0.999)), 0.).rgb, vec3(0.0));
      vec3 tB = max(textureLod(uScene, clamp(baseUv - tangent*px, vec2(0.001), vec2(0.999)), 0.).rgb, vec3(0.0));
      float wC = 1.0 / (1.0 + dot(max(sceneCol, vec3(0.0)), Y));
      float wA = 1.0 / (1.0 + dot(tA, Y));
      float wB = 1.0 / (1.0 + dot(tB, Y));
      vec3 along = (tA * wA + tB * wB) / max(wA + wB, 1e-5);
      float aaWeight = (uRenderScale < .999 ? .52 : .42) * edge;
      float mixW = aaWeight * (0.5 * (wA + wB));
      float keepW = (1.0 - aaWeight) * wC;
      sceneCol = (sceneCol * keepW + along * mixW) / max(keepW + mixW, 1e-5);
    }
  }
  #endif
  // Subtle outer-edge lateral chromatic dispersion strictly on TV telephoto & heavy impact jolts
  // (0 ms during normal driving; central sightline & cockpit instruments stay 100% R/G/B locked)
  {
    float chromaBase = clamp(uTelephotoChroma * 0.0022 + uImpactChroma * 0.0095, 0.0, 0.012);
    float chromaShift = chromaBase * smoothstep(0.24, 0.92, r2);
    if (chromaShift > 0.00015) {
      vec2 chOff = centered * chromaShift;
      sceneCol.r = textureLod(uScene, clamp(baseUv + chOff, vec2(0.001), vec2(0.999)), 0.0).r;
      sceneCol.b = textureLod(uScene, clamp(baseUv - chOff, vec2(0.001), vec2(0.999)), 0.0).b;
    }
  }
  if (dropInside > 0.001 || dropEdge > 0.001 || dropCaustic > 0.001 || dropSpec > 0.001) {
    // Refractive blurred lens interior sampled from HDR bloom mip + soft 4-tap scene blur
    // eliminates flat gray circles and gives beads realistic glossy sky/headlight bokeh
    if (dropInside > 0.001) {
      vec2 bPx = 2.0 / vec2(textureSize(uScene, 0));
      vec3 blurRef = 0.25 * (
        textureLod(uScene, clamp(baseUv + vec2(-bPx.x, -bPx.y), vec2(0.001), vec2(0.999)), 0.0).rgb +
        textureLod(uScene, clamp(baseUv + vec2( bPx.x, -bPx.y), vec2(0.001), vec2(0.999)), 0.0).rgb +
        textureLod(uScene, clamp(baseUv + vec2(-bPx.x,  bPx.y), vec2(0.001), vec2(0.999)), 0.0).rgb +
        textureLod(uScene, clamp(baseUv + vec2( bPx.x,  bPx.y), vec2(0.001), vec2(0.999)), 0.0).rgb
      );
      vec3 dropGlow = textureLod(uBloom, baseUv, 0.0).rgb;
      float lensMix = min(dropInside * 0.20, 0.20);
      sceneCol = mix(sceneCol, blurRef * 1.03 + dropGlow * 0.14, lensMix);
    }
    float localLuma = dot(max(sceneCol, vec3(0.0)), vec3(0.2126, 0.7152, 0.0722));
    float localVis = smoothstep(0.18, 0.52, vUv.y) * (0.16 + 0.84 * smoothstep(0.02, 0.28, localLuma));
    if (dropEdge > 0.001) sceneCol *= 1.0 - min(dropEdge, 0.24);
    if (dropCaustic > 0.001) sceneCol *= 1.0 + min(dropCaustic, 0.30);
    if (dropSpec > 0.001) {
      vec3 rimTint = mix(vec3(0.86, 0.94, 1.0), max(uSunColor, vec3(0.65)), 0.22);
      sceneCol += rimTint * min(dropSpec, 0.55) * localVis;
    }
  }
  if (visorGrimeDark > 0.001) {
    sceneCol *= (1.0 - visorGrimeDark);
  }
  if (visorSprayMist > 0.002) {
    sceneCol = mix(sceneCol, sceneCol * 0.92 + vec3(0.11, 0.13, 0.16), min(visorSprayMist * 0.26, 0.26));
  }
  // Half-res bilateral contact AO + screen-space sun micro-contact shadow with
  // physical luminance protection: shaded crevices & tire patches stay grounded
  // while bright direct-sunlit scarlet paint, white kerbs, OLED digits & glowing rotors stay luminous.
  vec3 aoSample = texture2D(uAO, baseUv).rgb;
  float contactAO = aoSample.r;
  float contactShadow = aoSample.b;
  float luma = dot(sceneCol, vec3(0.2126, 0.7152, 0.0722));
  float aoProtect = 1.0 - smoothstep(0.68, 2.50, luma) * 0.68;
  float csProtect = 1.0 - smoothstep(1.4, 3.4, luma);
  float finalAO = mix(1.0, contactAO, aoProtect) * mix(1.0, contactShadow, 0.70 * csProtect);
  vec3 aoAlb = clamp(max(sceneCol, vec3(0.0)) / (1.0 + max(sceneCol, vec3(0.0))), vec3(0.02), vec3(0.95));
  vec3 aoColor = multiBounceAO(finalAO, aoAlb);
  float dofAmt = 0.0;
  float centerRawDepth = textureLod(uDepth, baseUv, 0.0).x;
  float centerZDenom = uProjectionInverse[2][3] * (centerRawDepth * 2.0 - 1.0) + uProjectionInverse[3][3];
  float centerLinDepth = 1.0 / (abs(centerZDenom) > 1e-6 ? centerZDenom : 1e-6);
  if (uLens.y > 0.01) {
    dofAmt = defocus(centerLinDepth);
    float focusKeep = 1.0 - dofAmt;
    sceneCol *= mix(vec3(1.0), aoColor, focusKeep);
    sceneCol = lensColor(sceneCol, baseUv);
  } else {
    sceneCol *= aoColor;
  }
  // Half-res Hybrid Screen-Space Reflections (clearcoat self-reflections & wet/dusk tarmac sheen)
  if (uSsrStrength > 0.001) {
    vec4 ssrSample = textureLod(uSSR, baseUv, 0.0);
    float ssrW = clamp(ssrSample.a, 0.0, 0.42) * uSsrStrength * (1.0 - dofAmt * 0.65);
    if (ssrW > 0.001) {
      sceneCol += max(ssrSample.rgb, vec3(0.0)) * ssrW;
    }
  }
  // Depth-reconstructed 3D camera-velocity motion blur (180° framerate-invariant shutter scale,
  // decoupled from uLens.y so TV broadcast cameras streak smoothly while hero car stays sharp!)
  #ifndef STILL
  float mbGate = smoothstep(0.22, 0.85, max(uSpeedNorm, 0.0));
  if (mbGate > 0.001) {
    float rawDepth = centerRawDepth;
    float linDepth = centerLinDepth;
    float bgMask = motionBgMask(linDepth, baseUv);
    if (bgMask > 0.01) {
      vec4 worldH = uViewProjInv * vec4(baseUv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
      vec3 worldPos = worldH.xyz / max(abs(worldH.w), 1e-6);
      vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
      vec2 vel = vec2(0.0);
      if (prevClip.w > 0.05) {
        vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
        vel = (baseUv - prevUv) * uShutterScale;
      }
      vec2 blurVel = vel * (1.35 * mbGate * bgMask);
      if (length(vel) < 1e-5 && uSpeedNorm > 0.35 && uLens.y <= 0.0) {
        float radDist = length(centered);
        vec2 radDir = centered / max(radDist, 1e-4);
        blurVel = radDir * (smoothstep(0.06, 0.48, radDist) * mbGate * bgMask * 0.022);
      }
      float velLen = length(blurVel);
      if (velLen > 0.036) blurVel *= 0.036 / velLen;
      if (velLen > 0.00035) {
        float mbJitter = ign(gl_FragCoord.xy) - 0.5;
        // Preserve bokeh smoothness when TV pan velocity is subtle; let panning blur lead on fast whips
        float centerW = 1.0 + 3.0 * dofAmt * (1.0 - smoothstep(0.001, 0.008, velLen));
        vec3 mbAccum = sceneCol * centerW;
        float mbWeight = centerW;
        const int MB_TAPS = 11;
        for (int i = 0; i < MB_TAPS; ++i) {
          float t = ((float(i) + 0.5 + mbJitter * 0.85) / float(MB_TAPS)) - 0.5;
          vec2 tapUv = clamp(baseUv + blurVel * t, vec2(0.001), vec2(0.999));
          float tapDepth = viewDistance(tapUv);
          // Depth-discontinuity gate: prevents background camera velocity from smearing across AI rival silhouettes
          float depthRel = abs(tapDepth - linDepth) / max(min(tapDepth, linDepth), 1.0);
          float depthCompat = 1.0 - smoothstep(0.14, 0.34, depthRel);
          float tapBg = motionBgMask(tapDepth, tapUv) * depthCompat;
          if (tapBg > 0.01) {
            vec3 tapCol = textureLod(uScene, tapUv, 0.0).rgb;
            // Sample tap's OWN local AO (never center pixel's dark finalAO -> zero motion-blur AO ghosting!)
            vec3 tapAoS = textureLod(uAO, tapUv, 0.0).rgb;
            float tapLuma = dot(tapCol, vec3(0.2126, 0.7152, 0.0722));
            float tapAoProt = 1.0 - smoothstep(0.68, 2.50, tapLuma) * 0.68;
            float tapCsProt = 1.0 - smoothstep(1.4, 3.4, tapLuma);
            float tapAO = mix(1.0, tapAoS.r, tapAoProt) * mix(1.0, tapAoS.b, 0.70 * tapCsProt);
            vec3 tapAlb = clamp(max(tapCol, vec3(0.0)) / (1.0 + max(tapCol, vec3(0.0))), vec3(0.02), vec3(0.95));
            mbAccum += tapCol * multiBounceAO(tapAO, tapAlb) * tapBg;
            mbWeight += tapBg;
          }
        }
        sceneCol = mbAccum / mbWeight;
      }
    }
  }
  #endif

  // Multi-scale 5-mip linear HDR bloom merge (tight core + wide 1/8..1/32 cinematic halation)
  vec3 bloom = texture2D(uBloom, vUv).rgb;
  vec3 bloomWide = texture2D(uBloomWide, vUv).rgb;
  float bloomAmt = uBloomStrength * 0.34 * (1.0 + 0.16 * clamp(uWetness, 0.0, 1.0));
  vec3 bloomMerged = bloom + bloomWide * 0.26;

  // Wide sweeping GT7/F1-25 horizontal anamorphic streaks derived from mip3/mip4/mip5 (uBloomWide)
  vec2 wideTexel = 1.0 / vec2(textureSize(uBloomWide, 0));
  vec3 ana1 = textureLod(uBloomWide, clamp(vUv + vec2( 1.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb
            + textureLod(uBloomWide, clamp(vUv + vec2(-1.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb;
  vec3 ana3 = textureLod(uBloomWide, clamp(vUv + vec2( 3.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb
            + textureLod(uBloomWide, clamp(vUv + vec2(-3.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb;
  vec3 ana6 = textureLod(uBloomWide, clamp(vUv + vec2( 6.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb
            + textureLod(uBloomWide, clamp(vUv + vec2(-6.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb;
  vec3 ana10 = textureLod(uBloomWide, clamp(vUv + vec2(10.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb
             + textureLod(uBloomWide, clamp(vUv + vec2(-10.5 * wideTexel.x, 0.0), vec2(0.001), vec2(0.999)), 0.0).rgb;
  vec3 anaRaw = ana1 * 0.24 + ana3 * 0.20 + ana6 * 0.14 + ana10 * 0.08;
  float anaLuma = dot(anaRaw, vec3(0.2126, 0.7152, 0.0722));
  vec3 anaTint = mix(vec3(0.76, 0.88, 1.18), vec3(1.18, 0.92, 0.80), smoothstep(0.15, 0.85, anaRaw.r / max(anaRaw.r + anaRaw.b, 1e-4)));
  vec3 anaComp = anaRaw / (1.0 + anaLuma * 0.55);
  vec3 anamorphic = anaComp * anaTint * (smoothstep(0.16, 0.92, anaLuma) * uBloomStrength * 0.18);

  // Subtle 2-tap mirrored optical lens ghosting (low sun & night stadium floodlights from _mip4)
  vec2 ghostUv1 = vec2(1.0) - vUv;
  vec2 ghostUv2 = mix(vec2(0.5), ghostUv1, 0.56);
  float gMask1 = 1.0 - smoothstep(0.18, 0.72, length(ghostUv1 - 0.5));
  float gMask2 = 1.0 - smoothstep(0.12, 0.56, length(ghostUv2 - 0.5));
  vec3 gTap1 = textureLod(uBloomGhost, clamp(ghostUv1, vec2(0.02), vec2(0.98)), 0.0).rgb;
  vec3 gTap2 = textureLod(uBloomGhost, clamp(ghostUv2, vec2(0.02), vec2(0.98)), 0.0).rgb;
  float gLum1 = dot(gTap1, vec3(0.2126, 0.7152, 0.0722));
  float gLum2 = dot(gTap2, vec3(0.2126, 0.7152, 0.0722));
  vec3 lensGhost = min((gTap1 * vec3(0.72, 0.90, 1.24) * (smoothstep(0.20, 0.96, gLum1) * gMask1 * 0.075)
                      + gTap2 * vec3(1.18, 0.88, 0.68) * (smoothstep(0.20, 0.96, gLum2) * gMask2 * 0.055))
                      * clamp(uBloomStrength * 0.72, 0.0, 0.58), vec3(0.32));

  // Quarter-res volumetric crepuscular sun shafts: 5-tap radial depth-aware bilateral denoise
  // with strict halo-bleed guard (rejects taps where abs(linDepth - tapDepth) > 0.15 * linDepth)
  vec3 shafts = vec3(0.0);
  if (uShaftStrength > 0.001) {
    vec2 st = 1.0 / vec2(textureSize(uShafts, 0));
    vec2 toSunDir = uSunUv - vUv;
    float toSunLen = length(toSunDir);
    vec2 rDir = toSunLen > 1e-4 ? (toSunDir / toSunLen) : vec2(1.0, 0.0);
    vec2 pDir = vec2(-rDir.y, rDir.x);
    vec2 sOffs[5];
    sOffs[0] = vec2(0.0);
    sOffs[1] = rDir * st * 1.15;
    sOffs[2] = -rDir * st * 1.15;
    sOffs[3] = pDir * st * 0.95;
    sOffs[4] = -pDir * st * 0.95;
    float sWeights[5];
    sWeights[0] = 0.34;
    sWeights[1] = 0.19;
    sWeights[2] = 0.19;
    sWeights[3] = 0.14;
    sWeights[4] = 0.14;
    float shRefZ = clamp(centerLinDepth, 0.05, 1000.0);
    float shThresh = 0.15 * shRefZ;
    vec3 shAccum = vec3(0.0);
    float shWSum = 0.0;
    vec4 shNear = vec4(0.0);
    float shBest = 1e9;
    for (int si = 0; si < 5; ++si) {
      vec4 tap = textureLod(uShafts, clamp(vUv + sOffs[si], vec2(0.001), vec2(0.999)), 0.0);
      float dDiff = abs(shRefZ - tap.a);
      if (dDiff < shBest) { shBest = dDiff; shNear = tap; }
      if (dDiff <= shThresh) {
        float bw = sWeights[si] * (1.0 - smoothstep(shThresh * 0.55, shThresh, dDiff));
        shAccum += tap.rgb * bw;
        shWSum += bw;
      }
    }
    // Thin things (fence posts, twigs) have no tap of their own depth: take the nearest one, cut to the air in front of them
    shafts = shWSum > 0.01 ? shAccum / shWSum : shNear.rgb * min(1.0, shRefZ / max(shNear.a, 0.05));
  }

  // Pre-baked procedural 256² optical lens-dirt / bokeh flare modulated by bloomWide + shafts
  vec3 lensDirtTex = texture2D(uLensDirt, vUv).rgb;
  vec3 lensDirtEnergy = bloomWide + shafts * 0.45;
  vec3 lensDirt = min(lensDirtTex * lensDirtEnergy * (0.28 + 0.34 * clamp(uBloomStrength, 0.0, 1.0)), vec3(0.45));

  // Subtle sun-facing peripheral polycarbonate helmet visor micro-glint + grime smudge + tear-off film crease
  vec3 visorGlintCol = vec3(0.0);
  if (visorActive > 0.5 && uVisorSun > 0.001 && uLens.y <= 0.01) {
    float visorRim = smoothstep(0.14, 0.72, r2);
    vec2 toSunV = uSunUv - vUv;
    float sunProx = exp(-dot(toSunV, toSunV) * 1.45);
    float visorR = length(vec2(centered.x * 0.85, centered.y * 1.25));
    float microGroove = sin(visorR * 190.0 + centered.x * 14.0) * 0.5 + 0.5;
    float microGrain = fract(sin(dot(floor(vUv * vec2(260.0, 145.0)), vec2(127.1, 311.7))) * 43758.5453);
    float microSpark = smoothstep(0.91, 0.995, microGrain) * (0.4 + 0.6 * microGroove);
    float visorGlint = visorRim * uVisorSun * (0.042 * (0.35 + 0.65 * sunProx) + 0.095 * microSpark * (0.25 + 0.75 * sunProx));
    vec3 visorTint = mix(uSunColor, vec3(1.0, 0.86, 0.68), 0.35) * (1.0 + 0.14 * vec3(centered.x, -centered.y * 0.5, -centered.x));
    visorGlintCol = max(visorTint, vec3(0.0)) * visorGlint;
    if (visorGrimeHaze > 0.005) {
      visorGlintCol += max(visorTint, vec3(0.0)) * lensDirtTex * (visorGrimeHaze * uVisorSun * (0.12 + 0.24 * sunProx));
    }
  }
  if (tearEdgeSpec > 0.002) {
    visorGlintCol += mix(vec3(0.86, 0.92, 1.0), max(uSunColor, vec3(0.7)), 0.25) * (tearEdgeSpec * 0.36);
  }

  vec3 hdr = max(sceneCol + bloomMerged * bloomAmt + anamorphic + lensGhost + shafts + lensDirt + visorGlintCol, vec3(0.0));

  // Exposure (artist target × zero-stall 1×1 GPU auto-exposure) and AgX tone mapping
  float autoExp = clamp(textureLod(uAutoExposure, vec2(0.5), 0.0).r, 0.68, 1.46);
  float totalExp = uExposure * autoExp;
  hdr *= totalExp;
  vec3 col = agxFilmicPunchy(hdr);

  // Per-mood filmic Color Grading (analytic CDL lift/gain + subtle split-toning + saturation)
  {
    const vec3 gradeLw = vec3(0.2126, 0.7152, 0.0722);
    float gLum = dot(col, gradeLw);
    float shMask = 1.0 - smoothstep(0.05, 0.45, gLum);
    float hiMask = smoothstep(0.35, 0.88, gLum);
    col = max(col + uGradeLift * (shMask * (0.28 + 0.72 * smoothstep(0.0, 0.08, gLum))), vec3(0.0));
    col *= mix(vec3(1.0), uGradeGain, 0.35 + 0.65 * hiMask);
    float postLum = dot(col, gradeLw);
    col = max(mix(vec3(postLum), col, uGradeSat), vec3(0.0));
  }

  // Post-AgX 4-Tap Contrast-Adaptive Sharpening (RCAS): zero-ringing luminance sharpening
  // scaled cleanly by uRenderScale so cockpit OLED & braking distance boards stay tack-sharp at 0.78x!
  #ifndef STILL
  if (dofAmt < 0.85) {
    float pC = agxPerceptualScalar(rcasLumaC * totalExp);
    float pN = agxPerceptualScalar(rcasLumaN * totalExp);
    float pS = agxPerceptualScalar(rcasLumaS * totalExp);
    float pW = agxPerceptualScalar(rcasLumaW * totalExp);
    float pE = agxPerceptualScalar(rcasLumaE * totalExp);
    float mn4 = min(min(pN, pS), min(pW, pE));
    float mx4 = max(max(pN, pS), max(pW, pE));
    float mn5 = min(mn4, pC);
    float mx5 = max(mx4, pC);
    float hitMin = mn5 / max(4.0 * mx4, 1e-4);
    float hitMax = (1.0 - mx5) / max(4.0 * (1.0 - mn4), 1e-4);
    float lobeLimit = clamp(min(hitMin, hitMax), 0.0, 0.21);
    float rcasScale = mix(0.22, 0.60, clamp((1.0 - uRenderScale) / 0.24, 0.0, 1.0));
    float lobe = -lobeLimit * rcasScale * (1.0 - dofAmt);
    float pSharp = clamp((pC + lobe * (pN + pS + pW + pE)) / max(1.0 + 4.0 * lobe, 0.22), mn4, mx4);
    float lDelta = pSharp * pSharp - pC * pC;
    float colL = max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
    float rcasGain = clamp((colL + lDelta * 0.88) / colL, 0.78, 1.24);
    col = clamp(col * rcasGain, vec3(0.0), vec3(1.0));
  }
  #endif

  // Optical cinema-lens cos-4 vignette (gentle, deepens slightly at high speed)
  float vig = 1.0 - smoothstep(0.20, 0.98, r2) * (0.19 + 0.08 * speedFactor);
  col *= vig;

  // Analytic Curved 3D FIA Helmet Visor Aperture with Shallow-DoF Optical Blur & Sleek Perimeter Tear-Off Tab (0 ms when uHelmetCam <= 0.01)
  if (uHelmetCam > 0.01) {
    float hBlend = clamp(uHelmetCam, 0.0, 1.0);
    float hRoll = clamp(uHelmetLag.z, -0.14, 0.14);
    float cR = cos(hRoll);
    float sR = sin(hRoll);
    vec2 hShift = clamp(uHelmetLag.xy, vec2(-0.06), vec2(0.06));
    vec2 hUv = mat2(cR, -sR, sR, cR) * (centered - hShift);

    // Sculpted FIA visor eyeport: wide horizontal sightline, curved brow & raised breath-deflector chinbar arch
    float x2 = hUv.x * hUv.x;
    float topEdge = 0.362 - 0.19 * x2;
    float chinArch = 0.052 * exp(-x2 / 0.026);
    float botEdge = -0.352 + 0.14 * x2 + chinArch;
    float sideEdge = 0.462 - 0.16 * max(hUv.y * hUv.y, 0.0);

    float dTop = hUv.y - topEdge;
    float dBot = botEdge - hUv.y;
    float dSide = abs(hUv.x) - sideEdge;
    // Smooth rounded eyeport corners (polynomial smin/smax)
    float dVert = max(dTop, dBot);
    float kCorner = 0.048;
    float hK = clamp(0.5 + 0.5 * (dSide - dVert) / kCorner, 0.0, 1.0);
    float apertureSdf = mix(dVert, dSide, hK) + kCorner * hK * (1.0 - hK);

    // 1. Shallow-DoF optical bokeh feather blur of scene pixels right inside the narrow helmet rim band [-0.032, +0.016]
    float featherBlur = smoothstep(-0.032, 0.002, apertureSdf) * (1.0 - smoothstep(0.008, 0.030, apertureSdf));
    if (featherBlur > 0.003) {
      vec2 hPx = 1.0 / max(vec2(textureSize(uScene, 0)), vec2(1.0));
      float hAng = ign(gl_FragCoord.xy) * 6.2831853;
      vec2 hR0 = vec2(cos(hAng), sin(hAng)) * hPx * (4.5 + 5.0 * featherBlur);
      vec2 hR1 = vec2(-hR0.y, hR0.x);
      vec3 bScene = 0.25 * (
        max(textureLod(uScene, clamp(baseUv + hR0, vec2(0.001), vec2(0.999)), 0.0).rgb, vec3(0.0)) +
        max(textureLod(uScene, clamp(baseUv - hR0, vec2(0.001), vec2(0.999)), 0.0).rgb, vec3(0.0)) +
        max(textureLod(uScene, clamp(baseUv + hR1, vec2(0.001), vec2(0.999)), 0.0).rgb, vec3(0.0)) +
        max(textureLod(uScene, clamp(baseUv - hR1, vec2(0.001), vec2(0.999)), 0.0).rgb, vec3(0.0))
      );
      vec3 bBloom = max(textureLod(uBloom, baseUv, 0.0).rgb, vec3(0.0));
      vec3 bCol = agxFilmicPunchy((bScene + bBloom * (bloomAmt * 1.15)) * totalExp) * vig;
      col = mix(col, bCol, featherBlur * 0.78 * hBlend);
    }

    // 2. Curved Visor Optics: deepened Zylon smoked top sun-strip + subtle internal visor reflection of shift LEDs & sky horizon glint
    if (apertureSdf < 0.032) {
      float sunStrip = smoothstep(topEdge - 0.095, topEdge - 0.005, hUv.y);
      col *= mix(vec3(1.0), vec3(0.42, 0.50, 0.64), sunStrip * 0.50 * hBlend);

      float rimCurve = smoothstep(-0.24, -0.005, apertureSdf);
      float lowerReflect = smoothstep(-0.04, -0.34, hUv.y) * (0.35 + 0.65 * rimCurve);
      float hGlintD = (hUv.y - 0.06) * 5.2;
      float horizGlint = exp(-(hGlintD * hGlintD)) * rimCurve;
      vec3 shiftGlow = max(uShiftGlowCol, vec3(0.0));
      vec3 internalRefl = shiftGlow * (0.048 * lowerReflect + 0.020 * rimCurve);
      internalRefl += max(uSunColor, vec3(0.4)) * ((0.020 * rimCurve + 0.016 * horizGlint) * (0.30 + 0.70 * uVisorSun));
      internalRefl += vec3(0.82, 0.90, 1.0) * (0.014 * rimCurve * clamp(uHeadlightInt, 0.0, 1.0));
      col = clamp(col + internalRefl * hBlend, vec3(0.0), vec3(1.0));
    }

    // 3. Optically blurred shallow-DoF helmet interior: deep velvety dark Nomex/Alcantara, cheek pads, ribbed chinbar & crisp rubber visor seal
    float shellMask = smoothstep(-0.024, 0.032, apertureSdf);
    if (shellMask > 0.002) {
      float cavityAO = exp(-max(0.0, apertureSdf) * 18.0);
      float topLight = smoothstep(-0.25, 0.45, hUv.y);
      vec3 eyeLight = (mix(vec3(0.0010, 0.0012, 0.0016), max(uSunColor, vec3(0.25)) * 0.0038, 0.25 + 0.55 * topLight)
                     + vec3(0.0020, 0.0023, 0.0028) * clamp(uHeadlightInt, 0.0, 1.0)) * cavityAO;
      vec3 dashBounce = max(uShiftGlowCol, vec3(0.0)) * (0.0095 * smoothstep(0.10, -0.36, hUv.y) * (0.35 + 0.65 * cavityAO));

      // Velvety dark shadowed Nomex/Alcantara interior base (linear 0.0012..0.0045)
      float softNap = 0.94 + 0.06 * sin(hUv.x * 78.0 + hUv.y * 62.0);
      vec3 helmetCol = vec3(0.0012, 0.0013, 0.0016) * softNap + eyeLight * 0.48 + dashBounce * 0.45;

      // Sculpted soft matte cheek pads (abs(hUv.x) > 0.34 && hUv.y < 0.05)
      float cheekMask = smoothstep(0.32, 0.39, abs(hUv.x)) * (1.0 - smoothstep(-0.02, 0.07, hUv.y));
      if (cheekMask > 0.002) {
        float padCurve = smoothstep(0.32, 0.44, abs(hUv.x)) * (1.0 - smoothstep(0.44, 0.54, abs(hUv.x)));
        vec3 cheekCol = (vec3(0.0017, 0.0018, 0.0021) + vec3(0.0017, 0.0018, 0.0021) * padCurve * cavityAO) * softNap
                      + eyeLight * 0.68 + dashBounce * 0.55;
        helmetCol = mix(helmetCol, cheekCol, cheekMask);
      }

      // Ribbed dark breathable chinbar / breath-deflector arch
      float chinZone = (1.0 - smoothstep(0.06, 0.25, abs(hUv.x))) * smoothstep(-0.20, -0.33, hUv.y);
      if (chinZone > 0.002) {
        float chinRibs = 0.5 + 0.5 * cos(hUv.x * 155.0);
        vec3 chinCol = vec3(0.0013, 0.0014, 0.0017) * (0.86 + 0.28 * chinRibs)
                     + vec3(0.0014, 0.0015, 0.0018) * (chinRibs * cavityAO)
                     + eyeLight * 0.42 + dashBounce * 0.92;
        helmetCol = mix(helmetCol, chinCol, chinZone);
      }

      // Subtle defocused carbon weave strictly on the far outer bevel (apertureSdf > 0.08, <=14% contrast)
      float outerBevel = smoothstep(0.08, 0.14, apertureSdf);
      if (outerBevel > 0.002) {
        float carbonWeave = 0.5 + 0.5 * sin((hUv.x + hUv.y) * 90.0) * sin((hUv.x - hUv.y) * 90.0);
        vec3 outerCarbonCol = vec3(0.0015, 0.0016, 0.0020) * (0.93 + 0.14 * carbonWeave) + eyeLight * 0.28 + dashBounce * 0.22;
        helmetCol = mix(helmetCol, outerCarbonCol, outerBevel);
      }

      // Crisp rubber visor seal gasket (apertureSdf ~ 0.008..0.022) catching thin directional rim light
      float gD = (apertureSdf - 0.015) / 0.0062;
      float gasketLip = exp(-(gD * gD));
      float sunRimSide = 0.35 + 0.65 * smoothstep(-0.30, 0.38, hUv.y);
      vec3 gasketRim = max(uSunColor, vec3(0.30)) * (0.010 * sunRimSide * (0.35 + 0.65 * uVisorSun))
                     + vec3(0.008, 0.0095, 0.012) * clamp(uHeadlightInt, 0.0, 1.0)
                     + max(uShiftGlowCol, vec3(0.0)) * (0.014 * smoothstep(0.10, -0.35, hUv.y));
      vec3 gasketCol = vec3(0.0024, 0.0026, 0.0031) + gasketRim;
      helmetCol = mix(helmetCol, gasketCol, gasketLip * 0.82);

      // Subtle optical HDR highlight bleed wrapping around the defocused inner eyeport rim
      vec3 rimVeil = bloom * (bloomAmt * 0.14 * exp(-max(0.0, apertureSdf) * 26.0));
      float eD = apertureSdf / 0.024;
      float edgeAO = 1.0 - 0.24 * exp(-(eD * eD)) * smoothstep(0.0, 0.35, shellMask);
      col = mix(col * edgeAO, clamp(helmetCol + rimVeil, vec3(0.0), vec3(1.0)), shellMask * hBlend);
    }

    // 4. Aspect-corrected sleek perimeter Tear-Off Post & clear-Mylar folded Pull-Tab tucked tight into far-left visor seal edge
    float tabVisGate = 1.0 - smoothstep(0.006, 0.024, apertureSdf);
    if (tabVisGate > 0.005) {
      vec2 postCenter = vec2(-0.456, 0.085);
      vec2 postDelta = hUv - postCenter;
      vec2 postP = vec2(postDelta.x * aspect, postDelta.y);
      float postSdf = length(postP) - 0.0075;

      vec2 tabDelta = hUv - vec2(-0.456 + 0.010 / max(aspect, 0.5), 0.081);
      vec2 tabP = vec2(tabDelta.x * aspect, tabDelta.y);
      vec2 tabQ = abs(tabP) - vec2(0.0050, 0.0145);
      float tabSdf = length(max(tabQ, vec2(0.0))) + min(max(tabQ.x, tabQ.y), 0.0) - 0.0040;

      float pullTabMask = (1.0 - smoothstep(-0.0020, 0.0026, tabSdf)) * tabVisGate;
      float postMask = (1.0 - smoothstep(-0.0018, 0.0022, postSdf)) * tabVisGate;
      if (pullTabMask > 0.005) {
        float tabRim = smoothstep(-0.0036, -0.0002, tabSdf) * pullTabMask;
        vec3 mylarFill = col * 0.88 + vec3(0.022, 0.028, 0.036);
        col = mix(col, mylarFill, pullTabMask * 0.22 * hBlend);
        col = clamp(col + (vec3(0.85, 0.92, 1.0) + max(uSunColor, vec3(0.3)) * (0.35 * uVisorSun)) * (tabRim * 0.18 * hBlend), vec3(0.0), vec3(1.0));
      }
      if (postMask > 0.005) {
        vec2 postN = postP / max(length(postP), 1e-4);
        float postBevel = smoothstep(0.0038, 0.0072, length(postP)) * max(0.0, dot(postN, vec2(-0.55, 0.84)));
        float innerDimple = 1.0 - smoothstep(0.0020, 0.0036, length(postP));
        vec3 postCol = vec3(0.006, 0.007, 0.009) * (1.0 - 0.45 * innerDimple) + vec3(0.036, 0.042, 0.052) * postBevel;
        col = mix(col, postCol, postMask * 0.94 * hBlend);
      }
    }
  }

  #ifdef STILL
  // Normal alpha blending with weight 1/N updates a running linear mean.
  gl_FragColor = vec4(clamp(col,0.,1.),uWeight);
  #else
  // Exact sRGB encoding + luminance-weighted temporal 35mm sensor micro-grain + triangular-PDF dither
  vec3 srgb = linearToSRGB(clamp(col, 0.0, 1.0));
  vec2 ditherSeed = gl_FragCoord.xy;
  float dither = (ign(ditherSeed) - ign(ditherSeed + vec2(17.1, 31.7))) / 255.0;
  vec2 grainSeed = gl_FragCoord.xy + fract(uTime * 23.713) * vec2(137.3, 289.7);
  float grainN = ign(grainSeed) - ign(grainSeed + vec2(37.1, 19.7));
  float srgbLum = dot(srgb, vec3(0.2126, 0.7152, 0.0722));
  float grainAmp = mix(0.006, 0.0012, smoothstep(0.08, 0.82, srgbLum));
  srgb = clamp(srgb + grainN * grainAmp + dither, 0.0, 1.0);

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

/** Pre-bake a deterministic 256×256 procedural optical lens-dirt / bokeh DataTexture once at init (0 runtime allocs). */
function buildLensDirtTexture() {
  const N = 256;
  const buf = new Float32Array(N * N * 3);
  let seed = 0x2026a1b7;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Soft organic optical bokeh discs & delicate coating smudge blooms (biased gently toward periphery)
  const discCount = 52;
  for (let i = 0; i < discCount; i++) {
    let cx = rnd();
    let cy = rnd();
    const dxC = cx - 0.5;
    const dyC = cy - 0.5;
    // Keep dead-center apex sightline cleaner than lens edges
    if (dxC * dxC + dyC * dyC < 0.025 && rnd() < 0.72) {
      cx = dxC >= 0 ? Math.min(0.95, cx + 0.22) : Math.max(0.05, cx - 0.22);
    }
    const rad = (0.022 + rnd() * 0.085) * N;
    const invR = 1 / Math.max(rad, 1);
    const amp = 0.08 + rnd() * 0.26;
    const ringBias = 0.35 + rnd() * 0.45;
    const tintR = 0.94 + rnd() * 0.14;
    const tintG = 0.95 + rnd() * 0.10;
    const tintB = 0.94 + rnd() * 0.14;
    const px = cx * N;
    const py = cy * N;
    const x0 = Math.max(0, Math.floor(px - rad - 1));
    const x1 = Math.min(N - 1, Math.ceil(px + rad + 1));
    const y0 = Math.max(0, Math.floor(py - rad - 1));
    const y1 = Math.min(N - 1, Math.ceil(py + rad + 1));
    for (let y = y0; y <= y1; y++) {
      const dy = (y - py) * invR;
      const row = y * N;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - px) * invR;
        const r = Math.hypot(dx, dy);
        if (r >= 1.0) continue;
        const soft = (1.0 - r * r) * (1.0 - r * r);
        const rim = Math.exp(-Math.pow((r - 0.76) / 0.18, 2.0)) * ringBias;
        const val = amp * (soft * 0.72 + rim * 0.38);
        const o = (row + x) * 3;
        buf[o] += val * tintR;
        buf[o + 1] += val * tintG;
        buf[o + 2] += val * tintB;
      }
    }
  }
  // Fine micro-dust pinpoints across glass surface
  for (let i = 0; i < 160; i++) {
    const px = rnd() * N;
    const py = rnd() * N;
    const rad = 1.2 + rnd() * 2.4;
    const amp = 0.10 + rnd() * 0.22;
    const x0 = Math.max(0, Math.floor(px - rad));
    const x1 = Math.min(N - 1, Math.ceil(px + rad));
    const y0 = Math.max(0, Math.floor(py - rad));
    const y1 = Math.min(N - 1, Math.ceil(py + rad));
    for (let y = y0; y <= y1; y++) {
      const dy = (y - py) / rad;
      const row = y * N;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - px) / rad;
        const r2 = dx * dx + dy * dy;
        if (r2 >= 1.0) continue;
        const val = amp * (1.0 - r2);
        const o = (row + x) * 3;
        buf[o] += val;
        buf[o + 1] += val * 0.99;
        buf[o + 2] += val * 0.97;
      }
    }
  }
  const rgba = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    const ny = (y / (N - 1)) * 2 - 1;
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const nx = (x / (N - 1)) * 2 - 1;
      const edgeW = 0.42 + 0.58 * Math.min(1, Math.hypot(nx, ny));
      const i = row + x;
      const o3 = i * 3;
      const o4 = i * 4;
      rgba[o4] = Math.min(255, Math.round(Math.min(1.0, buf[o3] * edgeW + 0.03) * 255));
      rgba[o4 + 1] = Math.min(255, Math.round(Math.min(1.0, buf[o3 + 1] * edgeW + 0.03) * 255));
      rgba[o4 + 2] = Math.min(255, Math.round(Math.min(1.0, buf[o3 + 2] * edgeW + 0.03) * 255));
      rgba[o4 + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(rgba, N, N, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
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
    this._maxSamples = caps.samples;
    this._samples = caps.samples;
    this._desiredSamples = caps.samples;
    this._validatedFirstFrame = false;
    this._shaftWarmed = false;
    this._ssrWarmed = false;
    this._qualityTier = null; // null = auto-derive from this.scale
    this._ssrEnabled = true;

    this._pw = 0;
    this._ph = 0;
    this._drawSize = new THREE.Vector2(1, 1);

    this._sceneRT = null;
    this._aoRT = null;
    this._aoBlurRT = null;
    this._ssrRT = null;
    this._shaftRT = null;
    this._mip1 = null;
    this._mip2 = null;
    this._mip3 = null;
    this._mip4 = null;
    this._mip5 = null;
    this._up4 = null;
    this._up3 = null;
    this._up2 = null;
    this._up1 = null;
    this._expPrevRT = null;
    this._expCurrRT = null;
    this._expInitialized = false;
    this._stillPhase = 0.0;
    this._visorSpray = 0.0;
    this._visorGrime = 0.0;
    this._tearOffProgress = 0.0;
    this._helmetCam = 0.0;
    this._helmetLag = new THREE.Vector3(0, 0, 0);
    this._shiftGlowCol = new THREE.Vector3(0, 0, 0);
    this._impactChroma = 0.0;
    this._lensDirtTex = null;

    // 3D camera-velocity & sun-projection scratch state (zero per-frame allocations)
    this._prevViewProj = new THREE.Matrix4();
    this._currViewProj = new THREE.Matrix4();
    this._viewProjInv = new THREE.Matrix4();
    this._prevCamPos = new THREE.Vector3();
    this._currCamPos = new THREE.Vector3();
    this._hasPrevVP = false;
    this._prevCockpit = -1;
    this._camForward = new THREE.Vector3();
    this._sunWorldPos = new THREE.Vector3();
    this._sunNdc = new THREE.Vector3();
    this._sunDirView = new THREE.Vector3(0, 0.5, -0.866);
    this._fallbackSunDir = new THREE.Vector3(0.95, 0.25, 0.20).normalize();
    this._fallbackSunColor = new THREE.Color(0xffbe6c);
    this._fallbackFogColor = new THREE.Color(0xdfb28a);
    this._fallbackHeadPos = new THREE.Vector3(0, -999, 0);
    this._fallbackHeadDir = new THREE.Vector3(0, 0, 1);
    this._fallbackPoleColor = new THREE.Color(0xf4eee4);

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
        uProjection: { value: camera.projectionMatrix },
        uProjectionInverse: { value: camera.projectionMatrixInverse },
        uSunDirView: { value: this._sunDirView },
        uSunContactStrength: { value: 0.0 },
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

    this._ssrMat = new THREE.ShaderMaterial({
      uniforms: {
        uScene: { value: null },
        uDepth: { value: null },
        uMip1: { value: null },
        uMip2: { value: null },
        uMip3: { value: null },
        uProjection: { value: camera.projectionMatrix },
        uProjectionInverse: { value: camera.projectionMatrixInverse },
        uCameraMatrixWorld: { value: camera.matrixWorld },
        uSsrSteps: { value: 12 },
        uWetness: { value: 0.0 },
        uHeadlightInt: { value: 0.0 },
        uLowSun: { value: 0.0 },
        uCockpit: { value: 0.0 },
        uStillPhase: { value: 0.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SSR_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._shaftMat = new THREE.ShaderMaterial({
      uniforms: {
        uDepth: { value: null },
        uScene: { value: null },
        uCloudNoise: { value: WORLD_ATMO?.uCloudNoise?.value ?? null },
        uHasCloudNoise: { value: WORLD_ATMO?.uCloudNoise?.value ? 1.0 : 0.0 },
        uProjectionInverse: { value: camera.projectionMatrixInverse },
        uViewProjInv: { value: this._viewProjInv },
        uCamPos: { value: this._currCamPos },
        uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
        uSunDir: { value: new THREE.Vector3(0.95, 0.25, 0.20).normalize() },
        uSunColor: { value: new THREE.Color(0xffbe6c) },
        uSunDisc: { value: 1.0 },
        uFogColor: { value: new THREE.Color(0xdfb28a) },
        uGroundY: { value: 0.0 },
        uShaftStrength: { value: 0.0 },
        uOffAxisStrength: { value: 0.0 },
        uMistDensity: { value: 0.0 },
        uWetness: { value: 0.0 },
        uHeadlightPos: { value: new THREE.Vector3(0, -999, 0) },
        uHeadlightDir: { value: new THREE.Vector3(0, 0, 1) },
        uHeadlightInt: { value: 0.0 },
        uNearestPolePos: { value: new THREE.Vector3(0, -999, 0) },
        uNearestPoleColor: { value: new THREE.Color(0xf4eee4) },
        uNearestPoleInt: { value: 0.0 },
        uTime: { value: 0.0 },
        uStillPhase: { value: 0.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SHAFTS_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._expMat = new THREE.ShaderMaterial({
      uniforms: {
        uScene: { value: null },
        uMip5: { value: null },
        uPrevExp: { value: null },
        uAdaptRate: { value: 0.07 },
        uAdaptRateDark: { value: 0.015 },
        uBypass: { value: 1.0 },
        uCockpit: { value: 0.0 },
        uLocalShade: { value: 0.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: AUTO_EXPOSURE_FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._lensDirtTex = buildLensDirtTexture();

    this._compMat = new THREE.ShaderMaterial({
      uniforms: {
        uScene: { value: null },
        uDepth: { value: null },
        uAO: { value: null },
        uLens: { value: new THREE.Vector2() },
        uFocusDistance: { value: 0.0 },
        uProjectionInverse: { value: camera.projectionMatrixInverse },
        uViewProjInv: { value: this._viewProjInv },
        uPrevViewProj: { value: this._prevViewProj },
        uBloom: { value: null },
        uBloomWide: { value: null },
        uBloomGhost: { value: null },
        uLensDirt: { value: this._lensDirtTex },
        uAutoExposure: { value: null },
        uShafts: { value: null },
        uSSR: { value: null },
        uSsrStrength: { value: 0.0 },
        uShaftStrength: { value: 0.0 },
        uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
        uSunColor: { value: new THREE.Color(0xffbe6c) },
        uVisorSun: { value: 0.0 },
        uVisorSpray: { value: 0.0 },
        uVisorGrime: { value: 0.0 },
        uTearOffProgress: { value: 0.0 },
        uHelmetCam: { value: 0.0 },
        uHelmetLag: { value: new THREE.Vector3(0, 0, 0) },
        uShiftGlowCol: { value: new THREE.Vector3(0, 0, 0) },
        uLocalShade: { value: 0.0 },
        uHeadlightInt: { value: 0.0 },
        uTelephotoChroma: { value: 0.0 },
        uImpactChroma: { value: 0.0 },
        uHeatShimmer: { value: 0.0 },
        uExhaustUvDepth: { value: new THREE.Vector4(0.5, 0.5, 6.0, 0.0) },
        uHeatPlume0: { value: new THREE.Vector4(0, 0, 0, 0) },
        uHeatPlume1: { value: new THREE.Vector4(0, 0, 0, 0) },
        uHeatPlume1Shear: { value: -1.0 },
        uCarScreenUv: { value: new THREE.Vector3(0.5, 0.34, 6.0) },
        uShutterScale: { value: 1.0 },
        uLatG: { value: 0.0 },
        uGradeLift: { value: new THREE.Vector3(0, 0, 0) },
        uGradeGain: { value: new THREE.Vector3(1, 1, 1) },
        uGradeSat: { value: 1.0 },
        uExposure: { value: 1.0 },
        uBloomStrength: { value: 0.42 },
        uSpeedNorm: { value: 0.0 },
        uWetness: { value: 0.0 },
        uCockpit: { value: 0 },
        uTime: { value: 0.0 },
        uRenderScale: { value: 1 },
        uResolution: { value: new THREE.Vector2(1280, 720) },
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
    const w4 = Math.max(1, w3 >> 1);
    const h4 = Math.max(1, h3 >> 1);
    const w5 = Math.max(1, w4 >> 1);
    const h5 = Math.max(1, h4 >> 1);

    this._sceneRT = this._makeRT(pw, ph, { depth: true, samples: this._samples });
    this._aoRT = this._makeRT(w1, h1);
    this._aoBlurRT = this._makeRT(w1, h1);
    this._ssrRT = this._makeRT(w1, h1);
    this._shaftRT = this._makeRT(w2, h2);
    this._mip1 = this._makeRT(w1, h1);
    this._mip2 = this._makeRT(w2, h2);
    this._mip3 = this._makeRT(w3, h3);
    this._mip4 = this._makeRT(w4, h4);
    this._mip5 = this._makeRT(w5, h5);
    this._up4 = this._makeRT(w4, h4);
    this._up3 = this._makeRT(w3, h3);
    this._up2 = this._makeRT(w2, h2);
    this._up1 = this._makeRT(w1, h1);
    this._expPrevRT = this._makeRT(1, 1);
    this._expCurrRT = this._makeRT(1, 1);
    this._expInitialized = false;
    this._ssrWarmed = false;
    this._pw = pw;
    this._ph = ph;
  }

  _disposeTargets() {
    this._sceneRT?.depthTexture?.dispose();
    this._sceneRT?.dispose();
    this._aoRT?.dispose();
    this._aoBlurRT?.dispose();
    this._ssrRT?.dispose();
    this._shaftRT?.dispose();
    this._mip1?.dispose();
    this._mip2?.dispose();
    this._mip3?.dispose();
    this._mip4?.dispose();
    this._mip5?.dispose();
    this._up4?.dispose();
    this._up3?.dispose();
    this._up2?.dispose();
    this._up1?.dispose();
    this._expPrevRT?.dispose();
    this._expCurrRT?.dispose();
    this._sceneRT = this._aoRT = this._aoBlurRT = this._ssrRT = this._shaftRT = this._mip1 = this._mip2 = this._mip3 = this._mip4 = this._mip5 = this._up4 = this._up3 = this._up2 = this._up1 = this._expPrevRT = this._expCurrRT = null;
    this._expInitialized = false;
    this._ssrWarmed = false;
  }

  setSize(width, height, pixelRatio = 1) {
    if (!this._enabled) return;
    const scale = Number.isFinite(this.scale) && this.scale > 0 ? this.scale : 1;
    const rawW = Math.max(1, Math.floor(width * pixelRatio));
    const rawH = Math.max(1, Math.floor(height * pixelRatio));
    if (this._compMat?.uniforms?.uResolution) {
      this._compMat.uniforms.uResolution.value.set(rawW, rawH);
    }
    const pw = Math.max(1, Math.floor(rawW * scale));
    const ph = Math.max(1, Math.floor(rawH * scale));
    const samplesChanged = this._desiredSamples !== this._samples;
    if (pw === this._pw && ph === this._ph && !samplesChanged && this._sceneRT) return;

    if (!this._sceneRT) {
      this._samples = this._desiredSamples;
      this._allocTargets(pw, ph);
      return;
    }

    const w1 = Math.max(1, pw >> 1);
    const h1 = Math.max(1, ph >> 1);
    const w2 = Math.max(1, w1 >> 1);
    const h2 = Math.max(1, h1 >> 1);
    const w3 = Math.max(1, w2 >> 1);
    const h3 = Math.max(1, h2 >> 1);
    const w4 = Math.max(1, w3 >> 1);
    const h4 = Math.max(1, h3 >> 1);
    const w5 = Math.max(1, w4 >> 1);
    const h5 = Math.max(1, h4 >> 1);

    // Only revalidate FBO status on initial allocation, MSAA sample-count change, or after context restore;
    // avoids synchronous gl.checkFramebufferStatus() pipeline flushes during normal adaptive resolution scaling.
    if (samplesChanged) {
      this._samples = this._desiredSamples;
      this._sceneRT.depthTexture?.dispose();
      this._sceneRT.dispose();
      this._sceneRT = this._makeRT(pw, ph, { depth: true, samples: this._samples });
      this._validatedFirstFrame = false;
    } else {
      this._sceneRT.setSize(pw, ph);
    }
    this._aoRT.setSize(w1, h1);
    this._aoBlurRT.setSize(w1, h1);
    this._ssrRT.setSize(w1, h1);
    this._shaftRT.setSize(w2, h2);
    this._mip1.setSize(w1, h1);
    this._mip2.setSize(w2, h2);
    this._mip3.setSize(w3, h3);
    this._mip4.setSize(w4, h4);
    this._mip5.setSize(w5, h5);
    this._up4.setSize(w4, h4);
    this._up3.setSize(w3, h3);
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

  /** Ask the driver for the programs of every pass without running one. */
  queuePrograms() {
    const r = this.renderer, was = r.getRenderTarget(), worn = this._fsMesh.material;
    try {
      for (const material of [this._brightMat, this._downMat, this._upMat, this._aoMat, this._aoBlurMat, this._ssrMat, this._shaftMat, this._expMat, this._compMat]) {
        if (!material) continue;
        r.setRenderTarget(material === this._compMat ? null : this._sceneRT);
        this._fsMesh.material = material;
        r.compile(this._fsScene, this._fsCam);
      }
    } finally {
      this._fsMesh.material = worn;
      r.setRenderTarget(was);
    }
  }

  get enabled() { return this._enabled; }

  /**
   * Precompile scene shaders in parallel targeting the exact HDR HalfFloat `_sceneRT`
   * + `NoToneMapping` pipeline state used by `render()`. Eliminates ~200+ wasted
   * default-framebuffer `TONE_MAPPING=ON` FXC compiles at boot AND prevents a second
   * synchronous recompile pass on the first HDR `postFx.render()`.
   */
  async compileSceneAsync(scene = this.scene, camera = this.camera) {
    const renderer = this.renderer;
    if (!renderer) return;
    if (!this._enabled) {
      if (typeof renderer.compileAsync === "function") {
        await renderer.compileAsync(scene, camera);
      } else {
        renderer.compile?.(scene, camera);
      }
      return;
    }
    renderer.getDrawingBufferSize(this._drawSize);
    const dbW = this._drawSize.x | 0;
    const dbH = this._drawSize.y | 0;
    if (dbW >= 1 && dbH >= 1) {
      const scale = Number.isFinite(this.scale) && this.scale > 0 ? this.scale : 1;
      const width = Math.max(1, Math.floor(dbW * scale));
      const height = Math.max(1, Math.floor(dbH * scale));
      if (width !== this._pw || height !== this._ph || !this._sceneRT) {
        this.setSize(dbW, dbH, 1);
      }
    }
    const prevTone = renderer.toneMapping;
    const prevRT = renderer.getRenderTarget?.() ?? null;
    try {
      renderer.toneMapping = THREE.NoToneMapping;
      if (this._sceneRT) renderer.setRenderTarget(this._sceneRT);
      if (typeof renderer.compileAsync === "function") {
        await renderer.compileAsync(scene, camera);
      } else {
        renderer.compile?.(scene, camera);
      }
    } finally {
      renderer.toneMapping = prevTone;
      renderer.setRenderTarget?.(prevRT);
    }
  }

  /**
   * Backward-compatible setter for exhaust screen UV, view distance (m) & heat strength (0..1).
   * Supports both 4-arg (u, v, viewDist, strength) and legacy 3-arg (u, v, strength).
   */
  setExhaustScreenPos(u, v, viewDistOrStrength = 6.0, strength = undefined) {
    if (!this._compMat) return;
    const cu = this._compMat.uniforms.uExhaustUvDepth.value;
    const hasDepth = strength !== undefined;
    const depth = hasDepth ? viewDistOrStrength : (cu.z > 0.5 ? cu.z : 6.0);
    const str = hasDepth ? strength : viewDistOrStrength;
    if (Number.isFinite(u) && Number.isFinite(v)) {
      cu.x = u;
      cu.y = v;
    }
    if (Number.isFinite(depth) && depth > 0.1) cu.z = depth;
    if (Number.isFinite(str)) cu.w = Math.max(0, Math.min(1, str));
    this._manualExhaustSet = true;
  }

  /** Set live hero car screen-space UV & view distance (m) for dynamic motion-blur protection. */
  setCarScreenPos(u, v, viewDist = 6.0) {
    if (!this._compMat) return;
    const cs = this._compMat.uniforms.uCarScreenUv.value;
    if (Number.isFinite(u) && Number.isFinite(v)) {
      cs.x = u;
      cs.y = v;
    }
    if (Number.isFinite(viewDist) && viewDist > 0.1) cs.z = viewDist;
    this._manualCarScreenSet = true;
  }

  /** Set dynamic cockpit helmet visor spray (0..1), stint grime (0..1) & interactive tear-off peel progress (0..1). */
  setVisorState(spray = 0, grime = 0, tearOff = 0) {
    this._visorSpray = Number.isFinite(spray) ? Math.max(0, Math.min(1, spray)) : 0;
    this._visorGrime = Number.isFinite(grime) ? Math.max(0, Math.min(1, grime)) : 0;
    this._tearOffProgress = Number.isFinite(tearOff) ? Math.max(0, Math.min(1, tearOff)) : 0;
    if (this._compMat) {
      this._compMat.uniforms.uVisorSpray.value = this._visorSpray;
      this._compMat.uniforms.uVisorGrime.value = this._visorGrime;
      this._compMat.uniforms.uTearOffProgress.value = this._tearOffProgress;
    }
  }

  /**
   * Optional FrameBudget quality tier selector (zero allocations, zero shader recompiles):
   *   0 = ultra (12-step half-res SSR)
   *   1 = high (8-step half-res SSR)
   *   2 = performance (0-step SSR bypass, 0 ms SSR cost)
   * Passing null returns to automatic scale-derived tiering.
   */
  setQualityTier(tier = 0) {
    if (tier === null || tier === undefined) {
      this._qualityTier = null;
      this._desiredSamples = this._maxSamples;
      return null;
    }
    const t = tier >= 2 ? 2 : tier >= 1 ? 1 : 0;
    this._qualityTier = t;
    // Adaptive MSAA bandwidth guard for Pascal/GTX-1080-class GPUs: keep full 4x MSAA at Tier 0
    // (native quality), defer stepping to crisp 2x MSAA (+ FXAA) to setSize()/_render() so _sceneRT
    // is recreated at most ONCE at the final scaled dimensions and safely re-validated!
    this._desiredSamples = t >= 1
      ? (this._maxSamples >= 4 ? 2 : this._maxSamples)
      : this._maxSamples;
    return t;
  }

  /** Enable/disable half-res hybrid SSR cleanly (zero shader recompiles). */
  setSsrEnabled(enabled = true) {
    this._ssrEnabled = Boolean(enabled);
  }

  /** Zero-allocation setter for 3D FIA carbon helmet cam aperture, inertial lag & internal OLED/shift-LED glow. */
  setHelmetState(helmetCam = 0, lagX = 0, lagY = 0, lagRoll = 0, shiftR = 0, shiftG = 0, shiftB = 0) {
    this._helmetCam = Number.isFinite(helmetCam) ? Math.max(0, Math.min(1, helmetCam)) : (helmetCam ? 1 : 0);
    this._helmetLag.set(
      Number.isFinite(lagX) ? lagX : 0,
      Number.isFinite(lagY) ? lagY : 0,
      Number.isFinite(lagRoll) ? lagRoll : 0,
    );
    this._shiftGlowCol.set(
      Number.isFinite(shiftR) ? Math.max(0, shiftR) : 0,
      Number.isFinite(shiftG) ? Math.max(0, shiftG) : 0,
      Number.isFinite(shiftB) ? Math.max(0, shiftB) : 0,
    );
    if (this._compMat) {
      this._compMat.uniforms.uHelmetCam.value = this._helmetCam;
      this._compMat.uniforms.uHelmetLag.value.copy(this._helmetLag);
      this._compMat.uniforms.uShiftGlowCol.value.copy(this._shiftGlowCol);
    }
  }

  /** Zero-allocation setter for impact-jolt outer-edge lateral chromatic dispersion (0..1). */
  setImpactChroma(amount = 0) {
    this._impactChroma = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0;
    if (this._compMat) {
      this._compMat.uniforms.uImpactChroma.value = this._impactChroma;
    }
  }

  /** Zero-allocation helper to populate uHeatPlume0/1 uniforms cleanly. */
  _setHeatPlume(dst, src, isStill) {
    if (!isStill && src) {
      const px = src.x ?? src[0];
      const py = src.y ?? src[1];
      const pz = src.z ?? src[2];
      const pw = src.w ?? src[3];
      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz) && Number.isFinite(pw) && pw > 0) {
        dst.set(px, py, pz, Math.min(1, pw));
        return;
      }
    }
    dst.set(0, 0, 0, 0);
  }

  restoreContext() {
    this._disposeTargets();
    this._pw = 0;
    this._ph = 0;
    this._validatedFirstFrame = false;
    this._shaftWarmed = false;
    this._ssrWarmed = false;
    this._hasPrevVP = false;
    this._expInitialized = false;
    if (!this._fsMesh || !this._compMat) {
      this._enabled = false;
      this._samples = 0;
      return;
    }
    const caps = probeHalfFloatSupport(this.renderer);
    this._enabled = caps.hdr;
    this._maxSamples = caps.samples;
    this._samples = caps.samples;
    this._desiredSamples = caps.samples;
    if (!this._enabled) {
      this.dispose();
    }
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
    capture = false,
    dtSec,
    cameraCut = false,
    heatPlume0 = null,
    heatPlume1 = null,
    heatPlume1Shear = -1,
    latG,
    exhaustUv,
    exhaustDepth,
    exhaustHeat,
    carScreenUv,
    gradeLift,
    gradeGain,
    gradeSat,
    visorSpray,
    visorGrime,
    tearOffProgress,
    helmetCam,
    helmetLag,
    shiftGlowCol,
    localShade,
    mistDensity,
    ssrEnabled,
    ssrSteps,
    qualityTier,
    telephotoChroma,
    impactChroma,
  }, composite = this._compMat) {
    const renderer = this.renderer;

    if (!this._enabled || !this._fsMesh || !this._compMat) {
      renderer.render(this.scene, this.camera);
      return;
    }

    // Keep FBO dimensions synced if canvas resized externally without calling setSize()
    renderer.getDrawingBufferSize(this._drawSize);
    const dbW = this._drawSize.x | 0;
    const dbH = this._drawSize.y | 0;
    if (dbW < 1 || dbH < 1) return;
    const scale = Number.isFinite(this.scale) && this.scale > 0 ? this.scale : 1;
    const width = Math.max(1, Math.floor(dbW * scale));
    const height = Math.max(1, Math.floor(dbH * scale));
    if (width !== this._pw || height !== this._ph || this._desiredSamples !== this._samples || !this._sceneRT) {
      this.setSize(dbW, dbH, 1);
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
            this._maxSamples = 0;
            this._samples = 0;
            this._desiredSamples = 0;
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

      // Update camera view-projection history for true 3D motion blur (zero allocations)
      const isStill = Boolean(capture) || composite !== this._compMat;
      const cockpitFlag = (cockpit ?? this.scene?.userData?.apexCockpit) ? 1 : 0;
      this._currViewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this._viewProjInv.copy(this._currViewProj).invert();
      this._currCamPos.setFromMatrixPosition(this.camera.matrixWorld);
      const resetMotion = !this._hasPrevVP || isStill || Boolean(cameraCut) || speedNorm < 0.06 ||
        cockpitFlag !== this._prevCockpit ||
        this._currCamPos.distanceToSquared(this._prevCamPos) > 64.0;
      if (resetMotion) {
        this._prevViewProj.copy(this._currViewProj);
      }
      const shutterScale = (typeof dtSec === "number" && Number.isFinite(dtSec) && dtSec > 0)
        ? THREE.MathUtils.clamp(0.008333 / Math.max(dtSec, 0.002), 0.45, 3.2)
        : 1.0;

      // Read live sun direction/glow safely from scene sky dome or shared WORLD_ATMO
      const skyU = this.scene?.userData?.apexSky?.material?.uniforms;
      const sunDir = skyU?.sunDir?.value || WORLD_ATMO?.uSunDir?.value || this._fallbackSunDir;
      const discVis = skyU?.discVis?.value ?? WORLD_ATMO?.uSunDisc?.value ?? 0.0;
      const sunColor = skyU?.glowColor?.value || WORLD_ATMO?.uSunGlowColor?.value || this._fallbackSunColor;
      const fogColor = WORLD_ATMO?.uFogColor?.value || skyU?.fogColor?.value || this._fallbackFogColor;
      const hazeBoost = WORLD_ATMO?.uHazeBoost?.value ?? 0.0;
      const headPos = WORLD_ATMO?.uHeadlightPos?.value || this._fallbackHeadPos;
      const headDir = WORLD_ATMO?.uHeadlightDir?.value || this._fallbackHeadDir;
      const headInt = WORLD_ATMO?.uHeadlightInt?.value ?? 0.0;
      const polePos = WORLD_ATMO?.uNearestPolePos?.value || this._fallbackHeadPos;
      const poleColor = WORLD_ATMO?.uNearestPoleColor?.value || this._fallbackPoleColor;
      const poleInt = WORLD_ATMO?.uNearestPoleInt?.value ?? 0.0;
      const groundY = WORLD_ATMO?.uAtmoGroundY?.value ?? 0.0;
      const liveLocalShade = Number.isFinite(localShade)
        ? Math.max(0, Math.min(1, localShade))
        : Math.max(0, Math.min(1, WORLD_ATMO?.uLocalShade?.value ?? 0.0));
      const helmetVal = isStill
        ? 0.0
        : (helmetCam !== undefined
            ? (typeof helmetCam === "boolean" ? (helmetCam ? 1.0 : 0.0) : Math.max(0, Math.min(1, Number(helmetCam) || 0)))
            : this._helmetCam);
      const effectiveCockpit = Math.max(cockpitFlag, helmetVal);

      this.camera.getWorldDirection(this._camForward);
      const sunFacing = this._camForward.dot(sunDir);
      this._sunDirView.copy(sunDir).transformDirection(this.camera.matrixWorldInverse);
      const contactStr = THREE.MathUtils.smoothstep(discVis, 0.05, 0.35) *
        THREE.MathUtils.smoothstep(sunDir.y, 0.03, 0.14);
      const lowSunFactor = THREE.MathUtils.smoothstep(discVis, 0.05, 0.35) *
        (1.0 - THREE.MathUtils.smoothstep(sunDir.y, 0.12, 0.65));

      let sunU = 0.5;
      let sunV = 0.5;
      let shaftStrength = 0.0;
      let visorSun = 0.0;
      const discFade = THREE.MathUtils.smoothstep(discVis, 0.05, 0.35);
      const lowSunBoost = 0.55 + 0.70 * (1.0 - THREE.MathUtils.smoothstep(sunDir.y, 0.12, 0.65));
      if (sunFacing > 0.12 && discVis > 0.05) {
        this._sunWorldPos.copy(this._currCamPos).addScaledVector(sunDir, 1000.0);
        this._sunNdc.copy(this._sunWorldPos).applyMatrix4(this._currViewProj);
        const projU = this._sunNdc.x * 0.5 + 0.5;
        const projV = this._sunNdc.y * 0.5 + 0.5;
        if (Number.isFinite(projU) && Number.isFinite(projV)) {
          sunU = projU;
          sunV = projV;
          const faceFade = THREE.MathUtils.smoothstep(sunFacing, 0.12, 0.58);
          const offX = Math.max(0, Math.abs(sunU - 0.5) - 0.5);
          const offY = Math.max(0, Math.abs(sunV - 0.5) - 0.5);
          const edgeFade = 1.0 - THREE.MathUtils.smoothstep(Math.hypot(offX, offY), 0.15, 0.95);
          shaftStrength = faceFade * discFade * edgeFade * lowSunBoost * (1.0 + 0.55 * hazeBoost);
          if (sunFacing > 0.45) {
            const visorFace = THREE.MathUtils.smoothstep(sunFacing, 0.45, 0.92);
            const goldenBias = 0.45 + 0.55 * (1.0 - THREE.MathUtils.smoothstep(sunDir.y, 0.12, 0.65));
            visorSun = visorFace * discFade * goldenBias;
          }
        }
      }
      // Off-axis volumetric sunbeams stay active down to sunFacing = -0.35 for dramatic side-lit beams
      const offAxisStrength = (sunFacing > -0.35 && discVis > 0.05)
        ? THREE.MathUtils.smoothstep(sunFacing, -0.35, 0.38) * discFade * lowSunBoost * (0.42 + 0.65 * hazeBoost)
        : 0.0;
      const effMistDensity = Number.isFinite(mistDensity)
        ? Math.max(0, Math.min(1.5, mistDensity))
        : THREE.MathUtils.clamp(0.05 + hazeBoost * 0.62 + wetness * 0.44 + lowSunFactor * 0.24, 0.0, 1.25);
      const volCompositeGate = Math.max(
        shaftStrength,
        offAxisStrength * 0.75,
        headInt * (0.65 + 0.35 * wetness),
        poleInt * 0.65,
        effMistDensity > 0.015 ? Math.min(1.0, effMistDensity * 0.35) : 0.0,
      );
      const heatShimmer = (!isStill && wetness < 0.15 && discVis > 0.35)
        ? THREE.MathUtils.clamp((0.26 + 0.74 * hazeBoost) * discVis * THREE.MathUtils.smoothstep(sunDir.y, 0.14, 0.48), 0, 1)
        : 0.0;

      // Resolve FrameBudget quality tier → SSR step count (12 -> 8 -> 0 under load)
      const activeQTier = Number.isFinite(qualityTier)
        ? (qualityTier >= 2 ? 2 : qualityTier >= 1 ? 1 : 0)
        : (this._qualityTier !== null
            ? this._qualityTier
            : (this.scale <= 0.72 ? 2 : this.scale <= 0.85 ? 1 : 0));
      const allowSsr = (ssrEnabled !== undefined ? Boolean(ssrEnabled) : this._ssrEnabled) && this._enabled;
      const activeSsrSteps = !allowSsr
        ? 0
        : (Number.isFinite(ssrSteps)
            ? Math.max(0, Math.min(12, Math.round(ssrSteps)))
            : (activeQTier >= 2 ? 0 : activeQTier === 1 ? 8 : 12));

      // 0b. Half-Res Horizon Contact AO + Sun Micro-Contact Shadows + Bilateral Blur
      const aoU = this._aoMat.uniforms;
      aoU.uDepth.value = this._sceneRT.depthTexture;
      aoU.uProjection.value = this.camera.projectionMatrix;
      aoU.uProjectionInverse.value = this.camera.projectionMatrixInverse;
      aoU.uSunContactStrength.value = activeQTier >= 2 ? 0 : contactStr;
      aoU.uStillPhase.value = this._stillPhase;
      this._runFullscreenPass(this._aoMat, this._aoRT);

      const abU = this._aoBlurMat.uniforms;
      abU.uTex.value = this._aoRT.texture;
      abU.uDir.value.set(1 / this._aoRT.width, 0);
      this._runFullscreenPass(this._aoBlurMat, this._aoBlurRT);

      abU.uTex.value = this._aoBlurRT.texture;
      abU.uDir.value.set(0, 1 / this._aoRT.height);
      this._runFullscreenPass(this._aoBlurMat, this._aoRT);

      // 0c. Quarter-Res Hybrid World-Space Volumetric Mist, Off-Axis God-Rays & Headlight/Floodlight Scatter
      if (!this._shaftWarmed || volCompositeGate > 0.001) {
        const sU = this._shaftMat.uniforms;
        const cNoise = WORLD_ATMO?.uCloudNoise?.value ?? null;
        sU.uDepth.value = this._sceneRT.depthTexture;
        sU.uScene.value = this._sceneRT.texture;
        sU.uCloudNoise.value = cNoise;
        sU.uHasCloudNoise.value = cNoise ? 1.0 : 0.0;
        sU.uProjectionInverse.value = this.camera.projectionMatrixInverse;
        sU.uViewProjInv.value = this._viewProjInv;
        sU.uCamPos.value.copy(this._currCamPos);
        sU.uSunUv.value.set(sunU, sunV);
        sU.uSunDir.value.copy(sunDir);
        sU.uSunColor.value.copy(sunColor);
        sU.uSunDisc.value = discVis;
        sU.uFogColor.value.copy(fogColor);
        sU.uGroundY.value = groundY;
        sU.uShaftStrength.value = shaftStrength;
        sU.uOffAxisStrength.value = offAxisStrength;
        sU.uMistDensity.value = effMistDensity;
        sU.uWetness.value = wetness;
        sU.uHeadlightPos.value.copy(headPos);
        sU.uHeadlightDir.value.copy(headDir);
        sU.uHeadlightInt.value = headInt;
        sU.uNearestPolePos.value.copy(polePos);
        sU.uNearestPoleColor.value.copy(poleColor);
        sU.uNearestPoleInt.value = poleInt;
        sU.uTime.value = timeSec || 0;
        sU.uStillPhase.value = this._stillPhase;
        this._runFullscreenPass(this._shaftMat, this._shaftRT);
        this._shaftWarmed = true;
      }

      // 1. Bright-pass extract + Karis anti-firefly downsample → mip1 (1/2 res)
      const bU = this._brightMat.uniforms;
      bU.uTex.value = this._sceneRT.texture;
      bU.uTexelSize.value.set(1 / this._pw, 1 / this._ph);
      bU.uThreshold.value = bloomThreshold;
      bU.uKnee.value = Math.max(0.25, bloomThreshold * 0.52);
      this._runFullscreenPass(this._brightMat, this._mip1);

      // 2. 5-Mip Dual Kawase Downsample: mip1 (1/2) → mip2 (1/4) → mip3 (1/8) → mip4 (1/16) → mip5 (1/32)
      const dU = this._downMat.uniforms;
      dU.uTex.value = this._mip1.texture;
      dU.uTexelSize.value.set(1 / this._mip1.width, 1 / this._mip1.height);
      this._runFullscreenPass(this._downMat, this._mip2);

      dU.uTex.value = this._mip2.texture;
      dU.uTexelSize.value.set(1 / this._mip2.width, 1 / this._mip2.height);
      this._runFullscreenPass(this._downMat, this._mip3);

      dU.uTex.value = this._mip3.texture;
      dU.uTexelSize.value.set(1 / this._mip3.width, 1 / this._mip3.height);
      this._runFullscreenPass(this._downMat, this._mip4);

      dU.uTex.value = this._mip4.texture;
      dU.uTexelSize.value.set(1 / this._mip4.width, 1 / this._mip4.height);
      this._runFullscreenPass(this._downMat, this._mip5);

      // 2b. Half-Res Hybrid Screen-Space Reflections (reuses _sceneRT, depth & fresh _mip1/_mip2/_mip3)
      if (!this._ssrWarmed || activeSsrSteps > 0) {
        const rU = this._ssrMat.uniforms;
        rU.uScene.value = this._sceneRT.texture;
        rU.uDepth.value = this._sceneRT.depthTexture;
        rU.uMip1.value = this._mip1.texture;
        rU.uMip2.value = this._mip2.texture;
        rU.uMip3.value = this._mip3.texture;
        rU.uProjection.value = this.camera.projectionMatrix;
        rU.uProjectionInverse.value = this.camera.projectionMatrixInverse;
        rU.uCameraMatrixWorld.value = this.camera.matrixWorld;
        rU.uSsrSteps.value = activeSsrSteps;
        rU.uWetness.value = wetness;
        rU.uHeadlightInt.value = headInt;
        rU.uLowSun.value = lowSunFactor;
        rU.uCockpit.value = effectiveCockpit;
        rU.uStillPhase.value = this._stillPhase;
        this._runFullscreenPass(this._ssrMat, this._ssrRT);
        this._ssrWarmed = true;
      }

      // 3. 9-tap Tent Filter Upsample additive pyramid: mip5 → up4 → up3 → up2 → up1
      const uU = this._upMat.uniforms;
      uU.uLowTex.value = this._mip5.texture;
      uU.uHighTex.value = this._mip4.texture;
      uU.uTexelSize.value.set(1 / this._mip5.width, 1 / this._mip5.height);
      uU.uRadius.value = 1.45;
      uU.uLowWeight.value = 0.86;
      this._runFullscreenPass(this._upMat, this._up4);

      uU.uLowTex.value = this._up4.texture;
      uU.uHighTex.value = this._mip3.texture;
      uU.uTexelSize.value.set(1 / this._up4.width, 1 / this._up4.height);
      uU.uRadius.value = 1.35;
      uU.uLowWeight.value = 0.88;
      this._runFullscreenPass(this._upMat, this._up3);

      uU.uLowTex.value = this._up3.texture;
      uU.uHighTex.value = this._mip2.texture;
      uU.uTexelSize.value.set(1 / this._up3.width, 1 / this._up3.height);
      uU.uRadius.value = 1.25;
      uU.uLowWeight.value = 0.84;
      this._runFullscreenPass(this._upMat, this._up2);

      uU.uLowTex.value = this._up2.texture;
      uU.uHighTex.value = this._mip1.texture;
      uU.uTexelSize.value.set(1 / this._up2.width, 1 / this._up2.height);
      uU.uRadius.value = 1.05;
      uU.uLowWeight.value = 0.80;
      this._runFullscreenPass(this._upMat, this._up1);

      // 3b. Zero-Stall 1×1 GPU Log-Luminance Auto-Exposure (cockpit-aware [0.44..0.78] metering,
      // uLocalShade response, [0.68..1.46] clamp, asymmetric 4.6/s bright constriction vs 0.90/s dark recovery)
      const expBypass = isStill || !this._expInitialized;
      const eU = this._expMat.uniforms;
      eU.uScene.value = this._sceneRT.texture;
      eU.uMip5.value = this._mip5.texture;
      eU.uPrevExp.value = this._expPrevRT.texture;
      const expDt = (typeof dtSec === "number" && Number.isFinite(dtSec) && dtSec > 0)
        ? Math.min(dtSec, 0.05)
        : 0.01667;
      eU.uAdaptRate.value = 1.0 - Math.exp(-expDt * 4.6);
      eU.uAdaptRateDark.value = 1.0 - Math.exp(-expDt * 0.90);
      eU.uBypass.value = expBypass ? 1.0 : 0.0;
      eU.uCockpit.value = effectiveCockpit;
      eU.uLocalShade.value = liveLocalShade;
      this._runFullscreenPass(this._expMat, this._expCurrRT);
      const swapExp = this._expPrevRT;
      this._expPrevRT = this._expCurrRT;
      this._expCurrRT = swapExp;
      if (!isStill) this._expInitialized = true;

      // 4. Final Composite Pass to Screen (GTAO + Multi-Bounce AO + Hybrid SSR + Anamorphic DoF + Motion Blur + Volumetric Mist/Shafts + Auto-Exposure + AgX + Post-AgX RCAS + 3D Helmet Aperture + 35mm Grain)
      const cU = this._compMat.uniforms;
      cU.uScene.value = this._sceneRT.texture;
      cU.uDepth.value = this._sceneRT.depthTexture;
      cU.uAO.value = this._aoRT.texture;
      cU.uProjectionInverse.value = this.camera.projectionMatrixInverse;
      cU.uBloom.value = this._up1.texture;
      cU.uBloomWide.value = this._up3.texture;
      cU.uBloomGhost.value = this._mip4.texture;
      cU.uAutoExposure.value = this._expPrevRT.texture;
      cU.uShafts.value = this._shaftRT.texture;
      cU.uSSR.value = this._ssrRT.texture;
      cU.uSsrStrength.value = activeSsrSteps > 0 ? 1.0 : 0.0;
      cU.uShaftStrength.value = volCompositeGate;
      cU.uSunUv.value.set(sunU, sunV);
      cU.uSunColor.value.copy(sunColor);
      cU.uVisorSun.value = visorSun;
      cU.uVisorSpray.value = isStill ? 0.0 : (Number.isFinite(visorSpray) ? Math.max(0, Math.min(1, visorSpray)) : this._visorSpray);
      cU.uVisorGrime.value = isStill ? 0.0 : (Number.isFinite(visorGrime) ? Math.max(0, Math.min(1, visorGrime)) : this._visorGrime);
      cU.uTearOffProgress.value = isStill ? 0.0 : (Number.isFinite(tearOffProgress) ? Math.max(0, Math.min(1, tearOffProgress)) : this._tearOffProgress);
      cU.uHelmetCam.value = helmetVal;
      if (helmetLag) {
        if (Array.isArray(helmetLag)) {
          cU.uHelmetLag.value.set(helmetLag[0] || 0, helmetLag[1] || 0, helmetLag[2] || 0);
        } else {
          cU.uHelmetLag.value.set(helmetLag.x || 0, helmetLag.y || 0, helmetLag.z ?? helmetLag.roll ?? 0);
        }
      } else {
        cU.uHelmetLag.value.copy(this._helmetLag);
      }
      if (shiftGlowCol) {
        if (Array.isArray(shiftGlowCol)) {
          cU.uShiftGlowCol.value.set(shiftGlowCol[0] || 0, shiftGlowCol[1] || 0, shiftGlowCol[2] || 0);
        } else if (typeof shiftGlowCol.r === "number") {
          cU.uShiftGlowCol.value.set(shiftGlowCol.r, shiftGlowCol.g, shiftGlowCol.b);
        } else {
          cU.uShiftGlowCol.value.set(shiftGlowCol.x || 0, shiftGlowCol.y || 0, shiftGlowCol.z || 0);
        }
      } else {
        cU.uShiftGlowCol.value.copy(this._shiftGlowCol);
      }
      cU.uLocalShade.value = liveLocalShade;
      cU.uHeadlightInt.value = headInt;
      const autoTeleChroma = (aperture > 0.5 && typeof this.camera.fov === "number" && this.camera.fov < 36)
        ? THREE.MathUtils.smoothstep(36 - this.camera.fov, 0, 18) * 0.65
        : 0.0;
      cU.uTelephotoChroma.value = Number.isFinite(telephotoChroma)
        ? Math.max(0, Math.min(1, telephotoChroma))
        : autoTeleChroma;
      cU.uImpactChroma.value = isStill
        ? 0.0
        : (Number.isFinite(impactChroma) ? Math.max(0, Math.min(1, impactChroma)) : this._impactChroma);
      cU.uHeatShimmer.value = heatShimmer;
      cU.uShutterScale.value = shutterScale;
      this._setHeatPlume(cU.uHeatPlume0.value, heatPlume0, isStill);
      this._setHeatPlume(cU.uHeatPlume1.value, heatPlume1, isStill);
      cU.uHeatPlume1Shear.value = Number.isFinite(heatPlume1Shear) ? Math.max(-1, Math.min(1, heatPlume1Shear)) : -1;
      const exHint = this.scene?.userData?.apexExhaustHint;
      const exU = cU.uExhaustUvDepth.value;
      const defaultDist = focusDistance > 0.5 ? focusDistance : 6.0;
      if (exhaustUv && Number.isFinite(exhaustUv.x ?? exhaustUv[0]) && Number.isFinite(exhaustUv.y ?? exhaustUv[1])) {
        const px = exhaustUv.x ?? exhaustUv[0];
        const py = exhaustUv.y ?? exhaustUv[1];
        const pz = exhaustDepth ?? exhaustUv.z ?? exhaustUv[2];
        const pw = exhaustHeat ?? exhaustUv.w ?? exhaustUv[3];
        exU.x = px;
        exU.y = py;
        exU.z = Number.isFinite(pz) && pz > 0.1 ? pz : defaultDist;
        exU.w = isStill ? 0 : Math.max(0, Math.min(1, Number.isFinite(pw) ? pw : (exHint && exHint.visible ? exHint.heat : 0)));
      } else if (this._manualExhaustSet) {
        if (isStill) exU.w = 0;
        this._manualExhaustSet = false;
      } else if (exHint && exHint.visible) {
        const hDist = exHint.depth ?? exHint.viewDist;
        exU.set(
          exHint.u,
          exHint.v,
          Number.isFinite(hDist) && hDist > 0.1 ? hDist : defaultDist,
          isStill ? 0 : Math.max(0, Math.min(1, Number.isFinite(exhaustHeat) ? exhaustHeat : exHint.heat)),
        );
      } else {
        exU.w = 0;
      }
      const carHint = this.scene?.userData?.apexCarScreenHint;
      const csU = cU.uCarScreenUv.value;
      if (carScreenUv && Number.isFinite(carScreenUv.x ?? carScreenUv[0]) && Number.isFinite(carScreenUv.y ?? carScreenUv[1])) {
        const cz = carScreenUv.z ?? carScreenUv[2];
        csU.set(carScreenUv.x ?? carScreenUv[0], carScreenUv.y ?? carScreenUv[1], Number.isFinite(cz) && cz > 0.1 ? cz : defaultDist);
      } else if (this._manualCarScreenSet) {
        this._manualCarScreenSet = false;
      } else if (carHint && carHint.visible && Number.isFinite(carHint.u) && Number.isFinite(carHint.v)) {
        csU.set(carHint.u, carHint.v, Number.isFinite(carHint.depth) && carHint.depth > 0.1 ? carHint.depth : defaultDist);
      } else {
        csU.set(0.5, 0.34, defaultDist);
      }
      const liveLatG = Number.isFinite(latG) ? latG : (Number(this.scene?.userData?.apexLatG) || 0);
      cU.uLatG.value = liveLatG;
      const srcLift = gradeLift ?? WORLD_ATMO?.uGradeLift?.value;
      if (srcLift) {
        if (Array.isArray(srcLift)) cU.uGradeLift.value.set(srcLift[0], srcLift[1], srcLift[2]);
        else if (typeof srcLift.x === "number") cU.uGradeLift.value.set(srcLift.x, srcLift.y, srcLift.z);
        else if (typeof srcLift.r === "number") cU.uGradeLift.value.set(srcLift.r, srcLift.g, srcLift.b);
      } else {
        cU.uGradeLift.value.set(0, 0, 0);
      }
      const srcGain = gradeGain ?? WORLD_ATMO?.uGradeGain?.value;
      if (srcGain) {
        if (Array.isArray(srcGain)) cU.uGradeGain.value.set(srcGain[0], srcGain[1], srcGain[2]);
        else if (typeof srcGain.x === "number") cU.uGradeGain.value.set(srcGain.x, srcGain.y, srcGain.z);
        else if (typeof srcGain.r === "number") cU.uGradeGain.value.set(srcGain.r, srcGain.g, srcGain.b);
      } else {
        cU.uGradeGain.value.set(1, 1, 1);
      }
      const srcSat = Number.isFinite(gradeSat) ? gradeSat : (WORLD_ATMO?.uGradeSat?.value ?? 1.0);
      cU.uGradeSat.value = srcSat;
      cU.uExposure.value = exposure;
      cU.uBloomStrength.value = bloomStrength;
      cU.uSpeedNorm.value = speedNorm;
      cU.uWetness.value = wetness;
      cU.uCockpit.value = cockpitFlag;
      cU.uTime.value = timeSec || 0;
      cU.uRenderScale.value = this.scale;
      cU.uResolution.value.set(Math.max(1, dbW), Math.max(1, dbH));
      cU.uLens.value.set(focusDistance, aperture);
      cU.uFocusDistance.value = focusDistance;
      this._runFullscreenPass(composite, prevTarget);

      if (isStill) {
        this._hasPrevVP = false;
      } else {
        this._prevViewProj.copy(this._currViewProj);
        this._prevCamPos.copy(this._currCamPos);
        this._prevCockpit = cockpitFlag;
        this._hasPrevVP = true;
      }
    } catch {
      // Graceful downgrade: if MSAA threw at runtime, retry once without MSAA next frame;
      // otherwise fall back permanently to direct rendering.
      if (this._samples > 0) {
        this._maxSamples = 0;
        this._samples = 0;
        this._desiredSamples = 0;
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
    this._lensDirtTex?.dispose();
    this._fsGeo?.dispose();
    this._aoMat?.dispose();
    this._aoBlurMat?.dispose();
    this._ssrMat?.dispose();
    this._shaftMat?.dispose();
    this._expMat?.dispose();
    this._brightMat?.dispose();
    this._downMat?.dispose();
    this._upMat?.dispose();
    this._compMat?.dispose();
    this._stillMat?.dispose();
    this._resolveMat?.dispose();
    this._lensDirtTex = null;
    this._fsGeo = this._aoMat = this._aoBlurMat = this._ssrMat = this._shaftMat = this._expMat = this._brightMat = this._downMat = this._upMat = this._compMat = this._stillMat = this._resolveMat = null;
    this._fsMesh = null;
  }
}
