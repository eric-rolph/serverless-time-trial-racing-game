import { EngineAudio, MIX } from "./audio.js";

const $ = id => document.getElementById(id);
const KEY = "sttr-sound-v1";

// Use a separate, short-lived audio graph for the setup preview. The real
// session stays suspended and the demo never samples or commands the car.
export function setupSound(sound, seat, syncOptions) {
  let demo, frame;
  const button = $("testSound"), enabled = $("soundOn");
  const label = $("demoLabel"), bar = $("demoBar").firstElementChild;
  const sliders = Object.keys(MIX).map(key => [key, $("mix" + key[0].toUpperCase() + key.slice(1))]);

  function stop() {
    if (!demo) return;
    cancelAnimationFrame(frame);
    const previous = demo;
    demo = null;
    previous.toggleMute();
    setTimeout(() => previous.ctx.close().catch(() => {}), 40);
    button.setAttribute("aria-pressed", "false");
    button.textContent = "Play preview";
    label.textContent = "Engine sound check";
    bar.style.clipPath = "";
  }

  function reflect() {
    enabled.checked = !sound.muted;
    button.disabled = sound.muted;
    if (sound.muted) stop();
    for (const [key, slider] of sliders) {
      slider.value = Math.round(100 * sound.mix[key]);
      slider.nextElementSibling.value = slider.value + "%";
    }
  }
  function save() {
    reflect();
    try { localStorage.setItem(KEY, JSON.stringify({muted:sound.muted, levels:sound.mix})); } catch {}
  }
  try {
    const settings = JSON.parse(localStorage.getItem(KEY));
    sound.setMix(settings?.levels);
    sound.muted = settings?.muted === true;
  } catch { /* Invalid preferences leave the factory mix in place. */ }
  reflect();

  function change(levels) {
    sound.setMix(levels);
    demo?.setMix(levels);
    save();
  }
  $("resetSound").onclick = () => change(MIX);
  for (const [key, slider] of sliders) {
    slider.oninput = () => change({[key]: Number(slider.value) / 100});
  }
  function toggle() {
    sound.toggleMute();
    save();
    syncOptions();
  }
  enabled.onchange = toggle;

  button.onclick = () => {
    if (demo) return stop();
    demo = new EngineAudio(sound.mix);
    demo.start();
    button.setAttribute("aria-pressed", "true");
    button.textContent = "Stop preview";
    const state = {tick:0, speed:0, wheels:Array.from({length:4}, () => ({
      compression:0.05, slipAngle:0, slipRatio:0,
    }))};
    let revs, gear, last = 0;
    const sim = {rpm: () => revs, gear: () => gear};
    function play() {
      const t = demo.ctx.currentTime;
      if (t > 7.4 || !$("config").open || $("soundPanel").hidden) return stop();
      const ramp = (start, end) => Math.max(0, Math.min(1, (t - start) / (end - start)));
      gear = t < 3.45 || t >= 5.85 ? 1 : 2;
      const throttle = ramp(.65, 1.08) * (1 - ramp(4.72, 4.88));
      // Heavy initial stomp transitioning into trail-braking release so preview showcases
      // sintered carbon bite, silky trail-brake squeal, front slick scrub & low-speed groan.
      const brake = ramp(4.92, 5.12) * (0.94 - 0.50 * ramp(5.55, 6.15)) * (1 - ramp(6.55, 7.05));
      revs = 900 + 6280 * ramp(.7, 3.45) - 1360 * ramp(3.45, 3.51) +
        1150 * ramp(3.51, 4.78) - 2560 * ramp(4.88, 5.85) +
        1020 * ramp(5.85, 5.93) - 4530 * ramp(5.93, 7.2);
      state.tick = Math.floor(t * 400);
      state.speed = 46 * ramp(.8, 4.78) * (1 - ramp(4.88, 7.2));
      const threshSlip = -0.125 * brake * ramp(4.95, 5.22) * (1 - ramp(6.15, 6.60));
      const turnIn = ramp(5.25, 5.75) * (1 - ramp(6.05, 6.62));
      for (let i = 0; i < 4; i++) {
        state.wheels[i].compression = 0.05 + (i < 2 ? 0.016 : -0.012) * brake + (i % 2 === 1 ? 0.008 : -0.006) * turnIn;
        state.wheels[i].slipRatio = i < 2 ? threshSlip : threshSlip * 0.55;
        state.wheels[i].slipAngle = (i === 1 ? 0.165 : i === 0 ? 0.115 : i === 3 ? 0.095 : 0.06) * turnIn;
      }
      demo.update(state, throttle, sim, (t - last) * 1000, false, false, brake, seat());
      last = t;
      label.textContent = "G" + gear + "  ·  " + Math.round(revs) + " RPM";
      bar.style.clipPath = "inset(0 " + (100 - revs / 75) + "% 0 0)";
      frame = requestAnimationFrame(play);
    }
    play();
  };
  $("config").addEventListener("close", stop);
  addEventListener("blur", stop);
  addEventListener("pagehide", stop);
  return toggle;
}
