// Forearm-local grip for the seven people.bin bodies. Left is +1, right
// is -1. Use the bind position and normal before girth or finger curl.
// The vessel's "up" is local +Z. Turn hand and item together at the wrist.
export const GRASP_GLSL = /* glsl */ `
#ifndef APEX_LIFE_GRASP
#define APEX_LIFE_GRASP
vec3 lifeGripCenter(float side, float scale) {
  return vec3(-side * 0.0775 * (0.58 / scale + 0.42), -0.331, 0.0);
}

// Mirror the two hands and measure from a common knuckle line. The
// heavy, jacket and dress meshes differ in palm length or thumb reach.
vec3 lifePalm(int body, float side, vec3 bind) {
  float x = -side * bind.x + (body == 6 ? 0.022 : body == 5 ? 0.010 : 0.0);
  float y = bind.y + (body == 3 ? 0.045 : body == 6 ? 0.010 : 0.0);
  return vec3(x, y, bind.z);
}

// The thumb is a distinct branch of the mesh past the web beside the
// index finger. Feather only across the web and never across the tips.
float lifeThumb(int body, float side, vec3 bind) {
  vec3 p = lifePalm(body, side, bind);
  float cut = p.x + 0.62 * p.z - 0.84 * max(0.0, -p.y - 0.366);
  return smoothstep(0.007, 0.014, p.z) * smoothstep(0.042, 0.048, cut);
}

void lifeReceive(int body, float side, float scale, float grip, float spread, vec3 bind, vec3 bindNormal, inout vec3 hand, inout vec3 n) {
  vec3 p = lifePalm(body, side, bind);
  float thumb = lifeThumb(body, side, bind);
  float turn = clamp((-p.y - 0.305) * 13.7, -0.45, 1.53) * (1.0 - 0.35 * spread);
  float c = cos(turn), s = sin(turn);
  // Wrap the finger strip along an arc. Oppose the thumb from the
  // other side of the cup by rotating it about its own base.
  float radius = 0.040 + max(-0.002, 0.041 - p.x) * 0.57;
  vec2 opposing = vec2(-0.0615 - 0.014 * spread, 0.031) + mat2(0.20, 0.692, -0.692, 0.20) * (p.xy - vec2(0.020, -0.299));
  vec2 d = mix(-radius * vec2(c, s), opposing, thumb);
  float dist = max(0.001, length(d));
  d *= (max(dist, 0.038) + 0.014 * spread) / (dist * scale);
  float amount = grip * smoothstep(0.247, 0.308, -bind.y);
  vec2 at = lifeGripCenter(side, scale).xy + vec2(-side * d.x, d.y);
  hand.xy = mix(hand.xy, at, amount);
  vec2 sc = mix(vec2(c, s), vec2(0.277, 0.961), thumb);
  n.xy = mix(n.xy, mat2(sc.x, -side * sc.y, side * sc.y, sc.x) * bindNormal.xy, amount);
}

void lifeGrasp(int body, float side, float scale, float grip, vec3 bind, vec3 bindNormal, inout vec3 hand, inout vec3 n) {
  lifeReceive(body, side, scale, grip, 0.0, bind, bindNormal, hand, n);
}
#endif
`;
