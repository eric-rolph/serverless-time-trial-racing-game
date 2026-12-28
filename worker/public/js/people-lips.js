const fract = x => x - Math.floor(x);

// Lip centres of the seven detailed heads in BODIES order, measured on
// the fine mesh by tools/cup-contact.mjs. Apply the same head variation
// as nearVertex. The result is the two local coordinates Y and Z.
export const LIP_Y = [0.1148, 0.1016, 0.1025, 0.1065, 0.1208, 0.1122, 0.1145];
export const LIP_Z = [0.1080, 0.1027, 0.1238, 0.0971, 0.1124, 0.1303, 0.1140];
export function lifeLip(body, seed, out) {
  out.lipY = LIP_Y[body] * (1 + 0.05 * (fract(seed * 91.9) - 0.5));
  out.lipZ = LIP_Z[body] * (1 + 0.05 * (fract(seed * 23.7) - 0.5));
}

// Also used in the stand shader, in the same head frame. Keeping one
// table prevents seated and walking sips from aiming at different places.
export const LIP_GLSL = /* glsl */ `
#ifndef APEX_LIFE_LIP
#define APEX_LIFE_LIP
vec3 lifeHeadScale(float seed) {
  return vec3(1.0) + vec3(0.09, 0.05, 0.05) * (fract(seed * vec3(57.3, 91.9, 23.7)) - 0.5);
}
vec2 lifeLip(int body, float seed) {
  vec2 at = vec2(${LIP_Y[0]}, ${LIP_Z[0]});
  ${LIP_Y.slice(1).map((y, i) => `if (body == ${i + 1}) at = vec2(${y}, ${LIP_Z[i + 1]});`).join("\n  ")}
  return at * lifeHeadScale(seed).yz;
}
#endif
`;
