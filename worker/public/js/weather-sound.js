// What the weather gives to the sound: how hard it rains, the water on the road, the wind as the listener meets it and
// the bolt whose thunder is still on its way. The names are those of docs/SOUND-INPUTS.md.

const SOUND_MPS = 343;

/**
 * light: the lighting (wetness, rain, wind over the ground, storm: the last bolt, stormTime: the second of the weather).
 * right: the listener's right as { x, z }. out is filled again on every picture.
 */
export function weatherSound(light, right, out) {
  out.waterDepth = light.wetness;
  out.rain = light.wetness > 0 ? light.rain : 0;
  const length = Math.hypot(right.x, right.z), x = length > 1e-6 ? right.x / length : 1, z = length > 1e-6 ? right.z / length : 0;
  // The lighting says where the wind blows to, the ear hears where it comes from. Ahead is (z, -x) seen from the right
  const wind = out.wind ??= { right: 0, forward: 0 };
  wind.right = -(light.wind.x * x + light.wind.z * z);
  wind.forward = -(light.wind.x * z - light.wind.z * x);
  // A bolt is announced while its thunder travels, with the way that is left: one that is met half way comes in time
  const left = light.storm && light.storm.thunderAt >= 0 ? light.storm.thunderAt - light.stormTime : -1;
  out.lightningId = left > 0 ? light.storm.thunderAt : null;
  out.lightningDistance = left > 0 ? left * SOUND_MPS : null;
  return out;
}
