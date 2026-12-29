import * as THREE from "../vendor/three.module.js";

// Spherical crown with a skirt tangent to the dome, open at the burner.
// Use the last ring for the mouth. A single pole fan gives 504 triangles
// at 24 sides, two facets per fabric panel, with no pinched tip.
export function balloonEnvelope() {
  const radius = 6.4, height = 15, centre = height - radius, mouth = 1.15;
  const angle = Math.PI - Math.atan2(mouth, centre) - Math.acos(radius / Math.hypot(mouth, centre));
  const sides = 24, rings = 11;
  const geometry = new THREE.SphereGeometry(radius, sides, rings, 0, Math.PI * 2, 0, angle * rings / (rings - 1));
  geometry.translate(0, centre, 0);
  const { position, normal, uv } = geometry.attributes;
  const scale = mouth / Math.sin(angle);
  for (let i = rings * (sides + 1); i < position.count; i++) {
    const j = i - sides - 1;
    position.setXYZ(i, normal.getX(j) * scale, 0, normal.getZ(j) * scale);
    normal.copyAt(i, normal, j);
  }
  // Keep the belt level with the widest part, not halfway along the arc.
  for (let i = 0; i < position.count; i++) uv.setY(i, position.getY(i) / height);
  return geometry;
}

// A preset can change before the first weather update, or while a night
// scene is paused. Both paths use the sky's interpolated light and weather.
export function balloonFlight(balloons, sky) {
  let detail = "high", time, rain;
  function refresh() {
    const flying = time !== undefined && detail !== "low" && rain === 0
      && sky.uNightDarken.value < 0.1 && sky.uMist.value < 0.8;
    for (let i = 0; i < balloons.length; i++) {
      const b = balloons[i];
      b.group.visible = flying;
      if (!flying) { b.flame.visible = false; continue; }
      const ph = b.phase;
      b.group.position.set(
        b.baseX + Math.sin(time * 0.045 + ph) * 24,
        b.baseY + Math.sin(time * 0.18 + ph * 1.4) * 4.5,
        b.baseZ + Math.cos(time * 0.038 + ph * 0.8) * 18,
      );
      b.group.rotation.y = Math.sin(time * 0.07 + ph) * 0.65;
      // Keep the two pilots on independent burner cycles.
      const cycle = (time + ph * 3.1) % (9.5 + i * 1.3);
      const burn = cycle < 1.1 ? Math.sin((cycle / 1.1) * Math.PI) : 0;
      b.flame.visible = burn > 0;
      if (b.flame.visible) b.flame.material.color.setRGB(burn * 3.6, burn * 2, burn * 0.45);
    }
  }
  refresh();
  return {
    update(t, wetness) { time = t; rain = wetness; refresh(); },
    setDetail(level) { detail = level; refresh(); },
  };
}
