import { afterEach, describe, expect, it, vi } from "vitest";
import { screens } from "../public/js/session.js";
import { firstSteps } from "../public/js/first-steps.js";
import { weatherChoice, weatherLink, weatherPage } from "../public/js/session-weather.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("weather on the starting grid", () => {
  it("does not send Race back to Practice on refresh after switching tabs in rain", () => {
    const url = new URL("https://example.test/?surface=wet&page=practice&way=light");
    const nodes = new Map();
    const button = id => {
      if (!nodes.has(id)) nodes.set(id, Object.assign(new EventTarget(), { setAttribute() {} }));
      return nodes.get(id);
    };
    vi.stubGlobal("document", { getElementById: button, body: { classList: { toggle() {} } } });
    vi.stubGlobal("MutationObserver", class { observe() {} });
    vi.stubGlobal("location", url);
    vi.stubGlobal("history", { replaceState: (_, title, next) => { url.href = next.href; } });
    vi.spyOn(firstSteps, "start").mockImplementation(() => {});
    screens.install({ wet: true, guide() {}, returnPage: weatherPage(url.searchParams) });
    expect(button("practicePage").hidden).toBe(false);
    button("raceTab").dispatchEvent(new Event("click"));
    expect(button("practicePage").hidden).toBe(true);
    expect(weatherPage(url.searchParams)).toBe("race");
    expect(url.searchParams.get("surface")).toBe("wet");
    expect(url.searchParams.get("way")).toBe("light");
    button("trialTab").dispatchEvent(new Event("click"));
    expect(weatherPage(url.searchParams)).toBe("trial");
    button("practiceTab").onclick();
    expect(weatherPage(url.searchParams)).toBe("practice");
  });

  it.each(["race", "trial", "practice"])("round trips a %s through rain and dry without changing the circuit", page => {
    const href = "https://example.test/?layout=gp&page=practice&way=light#view";
    const rain = weatherLink(href, page, true);
    expect(rain.searchParams.get("surface")).toBe("wet");
    expect(weatherPage(rain.searchParams)).toBe(page);
    const dry = weatherLink(rain.href, page, false);
    expect(dry.searchParams.has("surface")).toBe(false);
    for (const url of [rain, dry]) {
      expect(weatherPage(url.searchParams)).toBe(page);
      expect(url.searchParams.get("layout")).toBe("gp");
      expect(url.searchParams.get("way")).toBe("light");
      expect(url.hash).toBe("#view");
    }
  });

  it("defaults to the saved grid, leaving old wet and practice links intact", () => {
    const page = search => weatherPage(new URLSearchParams(search));
    expect(page("")).toBeNull();
    expect(page("archive=abc")).toBeNull();
    expect(page("surface=dry&page=online")).toBeNull();
    expect(page("surface=wet")).toBe("practice");
    expect(page("surface=wet&page=ranked")).toBe("practice");
    expect(page("page=practice")).toBe("practice");
  });

  it("keeps a selected rank fixed dry only in the time trial, never locking an AI race", () => {
    const ranked = weatherChoice({ wet: false, race: false, rankSelected: true });
    expect(ranked.label).toBe("Dry only");
    expect(ranked.reason).toContain("Turn Ranked off");
    for (const race of [false, true]) {
      const dry = weatherChoice({ wet: false, race, rankSelected: race });
      expect(dry.label).toBe("Dry");
      expect(dry.reason).toBe("");
      expect(dry.title).toContain("rain");
      const rain = weatherChoice({ wet: true, race, rankSelected: false });
      expect(rain.label).toBe("Wet");
      expect(rain.reason).toBe("");
      expect(rain.title).toContain("dry");
    }
  });

  it("explains how to change weather from the standings without changing that event", () => {
    for (const wet of [true, false]) {
      const board = weatherChoice({ wet, board: true });
      expect(board.reason).toContain("Time trial or Race");
      expect(board.label).toBe(wet ? "Wet" : "Dry");
    }
  });
});
