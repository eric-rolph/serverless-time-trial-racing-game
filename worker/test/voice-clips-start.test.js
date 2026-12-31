import { expect, it, vi } from "vitest";
import { VoiceClips, cueFor, renderCue } from "../public/js/voice-clips.js";

function connected() {
  const createBuffer = vi.fn((channels, n, sampleRate) => {
    const data = new Float32Array(n);
    return { sampleRate, getChannelData: () => data };
  });
  const ctx = { sampleRate: 48000, createBuffer };
  const audio = { ctx, audible: true, mix: { master: 1, engineer: 1 }, playRadioCue: vi.fn() };
  return { radio: new VoiceClips().connect(audio), audio, ctx };
}

it("prepares the spotter before the grid and preserves the first warning", () => {
  const { radio, audio, ctx } = connected();
  radio.session(true);
  const ready = ctx.createBuffer.mock.calls.length;
  expect(ready).toBe(9);
  expect(audio.playRadioCue).not.toHaveBeenCalled();
  radio.play("car_left");
  radio.play("clear_left");
  radio.session(true);
  expect(ctx.createBuffer).toHaveBeenCalledTimes(ready);
  expect(audio.playRadioCue).toHaveBeenCalledTimes(2);
  const [first, pan] = audio.playRadioCue.mock.calls[0];
  expect(pan).toBe(-0.8);
  expect(first.getChannelData(0)).toEqual(renderCue(cueFor("car_left"), 48000));
  ctx.sampleRate = 44100;
  radio.play("car_right");
  expect(audio.playRadioCue.mock.calls.at(-1)[0].sampleRate).toBe(44100);
});

it("leaves unused tones cold and still works when audio becomes available late", () => {
  const { radio, audio, ctx } = connected();
  radio.session(false);
  radio.setMode("off");
  radio.session(true);
  radio.setMode("full");
  audio.audible = false;
  radio.session(true);
  audio.audible = true;
  audio.mix.master = 0;
  radio.session(true);
  audio.mix.master = 1;
  audio.mix.engineer = 0;
  radio.session(true);
  expect(ctx.createBuffer).not.toHaveBeenCalled();
  audio.mix.engineer = 1;
  radio.play("car_right");
  expect(audio.playRadioCue.mock.calls[0][1]).toBe(0.8);
});
