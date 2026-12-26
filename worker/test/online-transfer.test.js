import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importReview, lastSavedReview, loadReview, readReviewFile, reviewTarget,
  saveReview, stageReview, takeReview } from "../public/js/online-review.js";

const log = JSON.parse(readFileSync(new URL("./fixtures/club-race-v1.json", import.meta.url)));
const id = log.event.slice(0, 16), currentId = "a0a0a0a0a0a0a0a0";
const here = currentId + log.event.slice(16);
const line = {id, name: "Circuit de Caldanche", drivable: true};
const file = obj => new Blob([JSON.stringify(obj)]);

function memory() {
  const values = new Map();
  return {getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key)};
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memory());
  vi.stubGlobal("sessionStorage", memory());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("offers the installed dry circuit only for the same physics and barriers", () => {
  expect(reviewTarget(log.event, log.event, currentId, [])).toBeNull();
  expect(reviewTarget(log.event, here, currentId, [line])).toEqual({
    name: line.name, query: "?archive=" + id + "&review=1",
  });
  expect(reviewTarget(here, log.event, currentId, [line]).query).toBe("?review=1");
  for (const lines of [[], [{...line, drivable:false}]]) {
    expect(() => reviewTarget(log.event, here, currentId, lines)).toThrow(/unavailable/);
  }
  for (const wrong of [log.event + "-wet", log.event.replace(/w3$/, "w2"),
    id + "-0000000000000000-w3", "https://bad.invalid/?x", "../" + log.event]) {
    expect(() => reviewTarget(wrong, here, currentId, [line])).toThrow();
  }
});

it("discovers the race without weakening the event check at playback", async () => {
  expect(await readReviewFile(file(log))).toEqual(log);
  await expect(readReviewFile(file({...log, checksum:"0"}))).rejects.toThrow();
  await expect(importReview(file(log), here)).rejects.toThrow(/same circuit/);
  await expect(importReview(file(log), log.event)).resolves.toEqual(log);
});

it("keeps the last race across a rotation and never replaces it with the visitor's file", () => {
  expect(saveReview(log)).toBe(true);
  expect(lastSavedReview()).toEqual(log);
  expect(loadReview(here)).toBeNull();
  const visitor = {...log, seat:1 - log.seat, incidents:log.incidents.map(x =>
    x.kind === "Marked" ? {...x, seats:[1 - log.seat]} : x)};
  expect(stageReview(visitor)).toBe(true);
  expect(takeReview(log.event)).toEqual(visitor);
  expect(takeReview(log.event)).toBeNull();
  expect(loadReview(log.event)).toEqual(log);
});

it("discards a mismatched, expired, or unavailable tab transfer", () => {
  expect(stageReview(log)).toBe(true);
  expect(takeReview(here)).toBeNull();
  expect(takeReview(log.event)).toBeNull();
  vi.useFakeTimers();
  expect(stageReview(log)).toBe(true);
  vi.advanceTimersByTime(301000);
  expect(takeReview(log.event)).toBeNull();
  vi.stubGlobal("sessionStorage", null);
  expect(stageReview(log)).toBe(false);
  expect(takeReview(log.event)).toBeNull();
});
