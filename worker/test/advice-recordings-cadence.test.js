import { expect, it, vi } from "vitest";
import { AdviceRecordings } from "../public/js/advice-recordings.js";
import { ADVICE } from "../public/js/advice-catalog.js";
import { gapReport, seconds, tyreReport, pitReport } from "../public/js/radio-report.js";

const gap = (gapAheadSec, gapBehindSec) => gapReport({ playerPos: 2, gapAheadSec, gapBehindSec }, {});
const timing = list => list.split(" ").map(id => "v_timing_" + id);

// Real catalog lengths with known stereo samples, a nonzero offset and 25 ms
// of low-level tail. Playback and decoded rates intentionally differ.
function fixture(rate = 16000) {
  const ms = t => Math.round(t * rate / 1000);
  const createBuffer = vi.fn((channels, length, sampleRate) => {
    const out = new Float32Array(length);
    return { length, sampleRate, numberOfChannels: channels, getChannelData: () => out };
  });
  const clips = new Map();
  const clip = id => {
    if (clips.has(id)) return clips.get(id);
    const slice = ADVICE.values.clips[id] ?? ADVICE.readouts.clips[id];
    if (!slice) return null;
    const frames = Math.round(rate * slice[1] / 48000);
    const samples = [0, 1].map(() => {
      const a = new Float32Array(ms(8) + frames).fill(.25);
      a.fill(.001, a.length - ms(25));
      return a;
    });
    const c = { id, duration: slice[1] / 48000, offset: ms(8) / rate,
      buffer: { sampleRate: rate, numberOfChannels: 2, getChannelData: i => samples[i] } };
    clips.set(id, c);
    return c;
  };
  const advice = new AdviceRecordings();
  advice.live = true;
  advice.banks = { clip, ctx: { sampleRate: 96000, createBuffer } };
  const length = id => Math.round(clip(id).duration * rate);
  return { advice, createBuffer, ms, clip, length };
}

it.each([16000, 44100, 48000])("keeps headings, consonant attacks and a 2 ms fade at %i Hz", rate => {
  const { advice, ms, length } = fixture(rate);
  const ids = gap(1.4, 2.3);
  const call = advice.select({ category: "query_gap", words: ids });
  expect(call.words).toEqual(timing("gap_front n1 unit_pt n4 gap_rear n2 unit_pt n3 unit_s"));
  expect(call.buffer.sampleRate).toBe(rate);
  const a = call.buffer.getChannelData(0);
  let at = 0;
  for (const [i, id] of ids.entries()) {
    const tight = [1, 2, 5, 6, 7].includes(i);
    const end = at + length(id) - (tight ? ms(16) : 0);
    expect(a[at]).toBe(0);
    expect(a[at+1]).toBeCloseTo(.25 / ms(2), 7);
    expect(a[at + ms(2)]).toBe(.25);
    expect(a[end - 1 - ms(2)]).toBeCloseTo(.001, 7);
    expect(a[end - 2]).toBeCloseTo(.001 / ms(2), 7);
    expect(a[end - 1]).toBe(0);
    const pause = [0, 3, 4].includes(i) ? ms(26) : 0;
    if (pause) expect(a.subarray(end, end + pause).every(v => v === 0)).toBe(true);
    at = end + pause;
  }
  expect(a.length).toBe(at);
  expect(call.duration).toBe(at / rate);
});

it("protects a late ending in either channel, even if downmixing cancels it", () => {
  const { advice, ms, clip, length } = fixture();
  const words = timing("gap_front n6 unit_s gap_rear n5");
  const src = clip(words[1]).buffer;
  const left = src.getChannelData(0), right = src.getChannelData(1);
  const n = words.reduce((a, w) => a + length(w), 0) + 3 * ms(26);
  const at = length(words[0]) + ms(26);
  const last = left.length - ms(10) - 1;
  right[last] = .031;
  const partial = advice.join(words).buffer;
  expect(partial.length).toBe(n - ms(4)); // retain 6 ms after the last active sample
  expect(partial.getChannelData(0)[at + last - ms(8)]).toBeCloseTo(.016, 6);
  left[last] = -.031;
  expect(advice.join(words).buffer.length).toBe(n - ms(4));
  left[left.length - ms(3)] = .04;
  expect(advice.join(words).buffer.length).toBe(n);
  expect(left.at(-1)).toBeCloseTo(.001, 7); // no mutation of cached samples
});

it("keeps the original pauses outside paired gaps", () => {
  const { advice, length, ms } = fixture();
  const temperatures = { frontTireTemp: 101, rearTireTemp: 82 };
  for (const words of [
    seconds("time_stop", 123.4), tyreReport(temperatures, {}),
    tyreReport({ ...temperatures, tireWear: .63 }, {}),
    seconds("gap_lead", 1), seconds("gap_front", 4.9), seconds("gap_rear", 10.2),
    timing("position n1 gap_empty"),
    pitReport({ totalLaps: 18, pitLossSec: 20.3, rejoinPos: 8 }, { laps: 12 }),
  ]) {
    const count = words.reduce((n, id) => n + length(id), 0);
    expect(advice.join(words).buffer.length).toBe(count + ms(26) * (words.length - 1));
  }
});

it("fits both complete intervals or returns the entire call to fallback before allocating", () => {
  const { advice, clip, createBuffer } = fixture();
  const words = gap(5.6, 6.5);
  expect(advice.join(gap(1.4, 2.3)).duration).toBe(4.9254375);
  expect(advice.join(words)).toMatchObject({ words, duration: 5.03925 });
  // The tighter fallback cuts now fit two long gaps into the same 6.8 s slot.
  expect(advice.join(gap(24.5, 23.7))).toMatchObject({ duration: 5.871875 });
  createBuffer.mockClear();
  expect(advice.join([...gap(24.5, 23.7), ...timing("gap_hold")])).toBeNull();
  expect(advice.join([...words, "unavailable"])).toBeNull();
  expect(advice.join([words[0]])).toBe(clip(words[0]));
  const last = clip(words.at(-1)).buffer;
  last.sampleRate = 48000;
  expect(advice.join(words)).toBeNull();
  last.sampleRate = 16000;
  const channel = last.getChannelData;
  last.getChannelData = i => i ? channel(i).subarray(0, -1) : channel(i);
  expect(advice.join(words)).toBeNull();
  expect(createBuffer).not.toHaveBeenCalled();
});
