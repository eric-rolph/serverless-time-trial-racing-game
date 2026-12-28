import { EngineAudio, MIX } from "./audio.js";
import { uiAudio } from "./ui-audio.js";
import { voiceClips } from "./voice-clips.js";

const $ = id => document.getElementById(id);
const KEY = "sttr-sound-v1";
const LISTENING = [["headphones", "Headphones"], ["speakers", "Speakers"], ["night", "Night, quieter"]];

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function sliderRow(key, text) {
  const id = "mix" + key[0].toUpperCase() + key.slice(1);
  if ($(id)) return null;
  const label = el("label", {textContent: text, htmlFor: id});
  return el("div", {className: "row"}, label, el("input", {type: "range", id, min: 0, max: 100}), el("output", {htmlFor: id}));
}
function switchRow(id, text, note) {
  const label = el("label", {textContent: text, htmlFor: id});
  if (note) label.append(el("small", {textContent: note}));
  return el("div", {className: "row"}, label, el("input", {type: "checkbox", id}));
}
function choiceRow(id, text, options) {
  const select = el("select", {id});
  for (const [value, name] of options) select.append(el("option", {value, textContent: name}));
  return el("div", {className: "row"}, el("label", {textContent: text, htmlFor: id}), select);
}

/**
 * The sound page. `radio(mode, speaks, writes)`, when given, is told how the radio is to be heard, now and with every
 * change; the page then offers the choice in place of the on and off switch. `radioMode` is what an older save means.
 */
export function setupSound(sound, seat, syncOptions, { radio = null, radioMode = "text", silence = null } = {}) {
  let demo, frame, music = null, musicAsked = false, touched = false;
  const prefs = {music: true, ui: true, listening: "headphones", radio: radioMode};
  // The page may have room for the newer rows or not
  const put = (place, ...rows) => { const box = $(place); if (box) for (const row of rows) if (row) box.append(row); return !!box; };
  put("listenRow", choiceRow("listening", "Listening on", LISTENING));
  put("rivalRow", sliderRow("rivals", "Other cars"));
  put("musicRow", switchRow("musicOn", "Music", "In the menus, not while driving"), sliderRow("music", "Music volume"));
  put("uiSoundRow", switchRow("uiSoundOn", "Menu sounds"));
  if (radio && $("engineerRow")) { $("engineerRow").replaceChildren(); put("engineerRow", choiceRow("radioMode", "Radio", voiceClips.choices)); }
  put("engineerRow", sliderRow("engineer", "Radio volume"));

  const button = $("testSound"), enabled = $("soundOn");
  const label = $("demoLabel"), bar = $("demoBar").firstElementChild;
  const words = [button.textContent, label.textContent]; // what the page says while nothing plays
  const sliders = Object.keys(MIX).map(key => [key, $("mix" + key[0].toUpperCase() + key.slice(1))]).filter(([, slider]) => slider);

  function stop() {
    if (!demo) return;
    cancelAnimationFrame(frame);
    const previous = demo;
    demo = null;
    previous.toggleMute();
    setTimeout(() => previous.ctx.close().catch(() => {}), 40);
    button.setAttribute("aria-pressed", "false");
    [button.textContent, label.textContent] = words;
    bar.style.clipPath = "";
    playMusic();
  }

  function reflect() {
    enabled.checked = !sound.muted;
    button.disabled = sound.muted;
    if (sound.muted) stop();
    for (const [key, slider] of sliders) {
      slider.value = Math.round(100 * sound.mix[key]);
      slider.nextElementSibling.value = slider.value + "%";
    }
    if ($("listening")) $("listening").value = prefs.listening;
    if ($("musicOn")) $("musicOn").checked = prefs.music;
    if ($("mixMusic")) $("mixMusic").disabled = !prefs.music;
    if ($("uiSoundOn")) $("uiSoundOn").checked = prefs.ui;
    if ($("radioMode")) $("radioMode").value = voiceClips.mode;
  }
  function save() {
    reflect();
    try { localStorage.setItem(KEY, JSON.stringify({muted:sound.muted, levels:sound.mix, ...prefs})); } catch {}
  }
  try {
    const settings = JSON.parse(localStorage.getItem(KEY)), levels = settings?.levels;
    // Other cars used to hang on the exhaust slider: who turned that down keeps them down
    sound.setMix(levels && !Number.isFinite(levels.rivals) && Number.isFinite(levels.exhaust) ? {...levels, rivals: levels.exhaust} : levels);
    sound.muted = settings?.muted === true;
    if (typeof settings?.music === "boolean") prefs.music = settings.music;
    if (typeof settings?.ui === "boolean") prefs.ui = settings.ui;
    if (LISTENING.some(([v]) => v === settings?.listening)) prefs.listening = settings.listening;
    if (typeof settings?.radio === "string") prefs.radio = settings.radio;
  } catch { /* Invalid preferences leave the factory mix in place. */ }
  uiAudio.connect(sound).setOn(prefs.ui);
  uiAudio.attach(document);
  voiceClips.connect(sound).setMode(prefs.radio);
  voiceClips.onMode(mode => {
    if (!sound.trackside) return;
    sound.trackside.full = mode === "full";
    sound.trackside.sync();
  });
  if (radio) voiceClips.onMode(mode => radio(mode, voiceClips.speaks, voiceClips.writes));
  function updateVoice() {
    silence?.(sound.muted || sound.mix?.engineer === 0 || sound.mix?.master === 0 || (touched && sound.ctx?.state !== "running"));
    voiceClips.sync();
  }
  sound.onScene(() => voiceClips.sync());
  updateVoice();
  reflect();

  // Music is a file of its own: nobody who has it off, or has not touched the page yet, loads it
  async function playMusic() {
    const wanted = prefs.music && !demo;
    if (music) { music.setOn(wanted); sound.musicOn = music.setScene(sound.score) && wanted; return; }
    if (!wanted || !touched || musicAsked || sound.muted) return;
    musicAsked = true;
    try {
      await sound.prepare?.();
      const { Music } = await import("./music.js"), player = new Music(sound.ctx, sound.musicOut);
      if (!(await player.load())) return;
      music = player;
      music.setOn(prefs.music && !demo);
      sound.onScene((_, cue) => { sound.musicOn = music.setScene(cue) && music.on; });
    } catch { musicAsked = false; }
  }
  // Everything is built while the game loads. The first touch only has to let it run.
  sound.setListening(prefs.listening);
  sound.prepare?.();
  const GESTURES = ["pointerdown", "pointerup", "touchend", "click", "keydown"];
  function wake(event) {
    if (event?.isTrusted === false) return;
    touched = true;
    if (!document.hidden) sound.resume();
    playMusic();
    if (sound.ctx?.state === "running") awake();
    else sound.ctx?.addEventListener?.("statechange", () => sound.ctx.state === "running" && awake(), {once: true});
  }
  function awake() {
    for (const g of GESTURES) removeEventListener(g, wake, true);
    sound.ctx?.addEventListener?.("statechange", updateVoice);
    voiceClips.unlock();
    if (sound.trackside) sound.trackside.unlocked = true;
    updateVoice();
  }
  for (const g of GESTURES) addEventListener(g, wake, {capture: true, passive: true});

  function change(levels) {
    sound.setMix(levels);
    if ("master" in levels || "engineer" in levels) updateVoice();
    demo?.setMix(levels);
    save();
  }
  $("resetSound").onclick = () => change(MIX);
  for (const [key, slider] of sliders) {
    slider.oninput = () => change({[key]: Number(slider.value) / 100});
  }
  const listening = $("listening"), musicOn = $("musicOn"), uiOn = $("uiSoundOn"), radioChoice = $("radioMode");
  if (listening) listening.onchange = () => { prefs.listening = listening.value; sound.setListening(prefs.listening); demo?.setListening(prefs.listening); save(); };
  if (musicOn) musicOn.onchange = () => { prefs.music = musicOn.checked; playMusic(); save(); };
  if (uiOn) uiOn.onchange = () => { prefs.ui = uiOn.checked; uiAudio.setOn(prefs.ui); save(); };
  if (radioChoice) radioChoice.onchange = () => { voiceClips.setMode(radioChoice.value); prefs.radio = voiceClips.mode; save(); };
  function toggle() {
    sound.toggleMute();
    updateVoice();
    save();
    playMusic();
    syncOptions();
  }
  enabled.onchange = toggle;

  // Use a separate, short-lived audio graph for the setup preview. The real
  // session stays suspended and the demo never samples or commands the car.
  button.onclick = () => {
    if (demo) return stop();
    const mine = demo = new EngineAudio(sound.mix);
    demo.setListening(prefs.listening);
    demo.prepare().then(() => { if (demo === mine) demo.resume(); });
    playMusic();
    button.setAttribute("aria-pressed", "true");
    button.textContent = "Stop";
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
