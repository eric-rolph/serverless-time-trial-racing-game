// The track and player car exist several seconds before the whole scene does.
// Let the driver compile their programs while JS lays out the paddock. No draw,
// no light or texture added to the game, and no waiting on a program here.
import * as THREE from "../vendor/three.module.js";

export function startPrograms(renderer, camera, scene, target, track, car) {
  if (!target || !renderer.extensions.has("KHR_parallel_shader_compile")) return;
  const previous = renderer.getRenderTarget(), tone = renderer.toneMapping;
  try {
    // Three chooses a program by the fog, reflection layout and light counts.
    // Match Lighting's two sun cascades, work lamp and two nearest floodlights,
    // plus the two point lights from RaceEffects. If these change, the normal
    // scene pass below still asks the driver for every actual variant.
    const lights = new THREE.Scene();
    lights.fog = scene.fog;
    lights.environment = new THREE.Texture({ width: 768, height: 1024 });
    lights.environment.mapping = THREE.CubeUVReflectionMapping;
    lights.add(new THREE.HemisphereLight(), new THREE.SpotLight());
    for (let i = 0; i < 2; i++) lights.add(Object.assign(new THREE.DirectionalLight(), { castShadow: true }));
    for (let i = 0; i < 4; i++) lights.add(new THREE.PointLight());
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setRenderTarget(target);
    renderer.compile(track, camera, lights);
    renderer.compile(car, camera, lights);
    renderer.getContext().flush();
  } finally {
    renderer.setRenderTarget(previous);
    renderer.toneMapping = tone;
  }
}
