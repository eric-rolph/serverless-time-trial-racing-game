// The track and player car exist several seconds before the whole scene does.
// Let the driver compile their programs while JS lays out the paddock. No draw,
// no light or texture added to the game, and no waiting on a program here.
import * as THREE from "../vendor/three.module.js";

export function startPrograms(renderer, camera, scene, target, ...roots) {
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
    for (const root of roots) renderer.compile(root, camera, lights);
    renderer.getContext().flush();
  } finally {
    renderer.setRenderTarget(previous);
    renderer.toneMapping = tone;
  }
}

// Scenery is assembled in order, with a pause between major sections. Use
// those sections as the driver queue, without moving a mesh out of its group.
// The final light, material and shadow passes still verify the complete scene.
export function startupQueue(renderer, camera, scene, post, active) {
  if (!active() || !post._sceneRT || !renderer.extensions.has("KHR_parallel_shader_compile")) return null;
  let stopped = false, sent = 0;
  const submit = (work) => {
    if (stopped) return;
    if (!active() || renderer.getContext().isContextLost?.()) { stopped = true; return; }
    try { work(); }
    catch (error) {
      stopped = true;
      console.warn("Early shader preparation deferred to the grid", error);
    }
  };
  submit(() => { post.queuePrograms(); renderer.getContext().flush(); });
  const roots = (...objects) => submit(() => startPrograms(renderer, camera, scene, post._sceneRT, ...objects));
  const scenery = (group) => {
    const from = sent, end = group.children.length;
    if (stopped || end <= from) return;
    sent = end;
    // compile() checks lights via traverseVisible and materials via traverse.
    // The lighting scene above already supplies all the lights. Double-sided
    // transparencies get forceSinglePass at the end of scenery construction.
    roots({
      traverseVisible() {},
      traverse(visit) {
        const ready = (o) => {
          const m = o.material;
          if (m && !Array.isArray(m) && !(m.transparent && m.side === THREE.DoubleSide)) visit(o);
        };
        // What is hidden now is asked for behind the start screen: the driver has enough to do before it
        const walk = (o, seen) => {
          seen &&= o.visible;
          if (seen || o.material?.userData?.atOnce) ready(o);
          for (const c of o.children) walk(c, seen);
        };
        for (let i = from; i < end; i++) walk(group.children[i], true);
      },
    });
  };
  return { roots, scenery };
}
