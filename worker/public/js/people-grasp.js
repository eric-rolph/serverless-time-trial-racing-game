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

void lifeReceive(int body, float side, float scale, float grip, float spread, bool serving, vec3 bind, vec3 bindNormal, inout vec3 hand, inout vec3 n) {
  vec3 p = lifePalm(body, side, bind);
  float thumb = lifeThumb(body, side, bind);
  // Keep rolling the tips around the cup with a gentler curve at the
  // last knuckle. A hard cap flattens several vertices to a single point.
  float arc = max(-0.45, (-p.y - 0.305) * 13.7);
  float turn = (arc - 0.33 * max(0.0, arc - 1.03)) * (1.0 - 0.35 * spread);
  float radius = 0.042 + (0.041 - p.x) * 0.56;
  float web = thumb * smoothstep(0.300, 0.370, -p.y);
  float theta = turn, r = radius;
  if (web > 0.0) {
    // Turn the thumb about its own base, blending across the web in
    // polar coordinates so the skin stays on the outside of the cup.
    vec2 opposing = vec2(-0.0615 - 0.014 * spread, 0.031) + mat2(0.20, 0.692, -0.692, 0.20) * (p.xy - vec2(0.020, -0.299));
    theta = mix(turn, atan(-opposing.y, -opposing.x), web);
    r = mix(radius, length(opposing), web);
  }
  if (serving) {
    // Follow the outer curve from the base of the thumb. Long edges
    // across this web would otherwise cut through a paper rim.
    // Fit the heel of the longer palm earlier. The two shorter hands
    // need more turn where the lower-detail mesh spans the thumb base.
    float palm = body == 3 ? 0.277 : 0.290;
    float curve = body == 1 ? 0.68 : body == 6 ? 0.64 : 0.57;
    float root = smoothstep(0.004, 0.023, p.z) * smoothstep(palm, 0.325, -p.y)
               * (1.0 - smoothstep(0.332, 0.375, -p.y));
    theta -= root * (curve - 0.25 * web);
    r += 0.008 * root;
  }
  float pad = r + 0.66 * max(0.0, 0.039 - r);
  if (serving) {
    // The drinks and folded sleeves passed over the counter flare at
    // the rim. Keep the thumb on the outer edge as the hand turns.
    float rim = 0.042 + 0.004 * smoothstep(0.007, 0.031, p.z);
    pad += 0.62 * max(0.0, rim - pad) * mix(0.70, 1.0, thumb) + 0.0016 * thumb;
  }
  vec2 d = -vec2(cos(theta), sin(theta)) * (pad + 0.014 * spread) / scale;
  float amount = grip * smoothstep(0.247, 0.308, -bind.y);
  vec2 at = lifeGripCenter(side, scale).xy + vec2(-side * d.x, d.y);
  hand.xy = mix(hand.xy, at, amount);
  vec2 sc = mix(vec2(cos(turn), sin(turn)), vec2(0.277, 0.961), web);
  n.xy = mix(n.xy, mat2(sc.x, -side * sc.y, side * sc.y, sc.x) * bindNormal.xy, amount);
}

vec3 lifePoleCentre() {
  return vec3(.049, -.331, 0.0);
}

// Wrap the four fingers round a narrow handle and put the thumb across
// them. Use the web of the thumb to oppose the first knuckle.
void lifePole(int body, vec3 bind, vec3 normal, inout vec3 hand, inout vec3 n) {
  vec3 p = lifePalm(body, -1.0, bind);
  float web = lifeThumb(body, -1.0, bind) * smoothstep(.295, .348, -p.y);
  float pad = .013 + (.042 - p.x) * .70;
  float arc = clamp((-p.y - .305) * 28.0, -.63, 3.98);
  vec2 opp = mat2(.38, .54, -.54, .38) * (p.xy - vec2(.02, -.295)) + vec2(-.038, .021);
  float theta = mix(arc, atan(-opp.y, -opp.x), web);
  float r = mix(pad, length(opp), web);
  r += .77 * max(0.0, .010 - r);
  float amount = smoothstep(.247, .306, -bind.y);
  vec2 sc = vec2(cos(theta), sin(theta));
  hand.xy = mix(hand.xy, lifePoleCentre().xy - sc * r, amount);
  vec2 rot = mix(vec2(cos(arc), sin(arc)), vec2(.58, .815), web);
  n.xy = mix(n.xy, mat2(rot.x, rot.y, -rot.y, rot.x) * normal.xy, amount);
}

void lifeGrasp(int body, float side, float scale, float grip, vec3 bind, vec3 bindNormal, inout vec3 hand, inout vec3 n) {
  lifeReceive(body, side, scale, grip, 0.0, false, bind, bindNormal, hand, n);
}
#endif
`;
