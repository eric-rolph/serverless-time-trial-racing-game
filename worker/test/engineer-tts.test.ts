import { describe, expect, it, vi } from "vitest";
import {
  getEngineerTtsStatus,
  MAX_ENGINEER_TTS_CHARS,
  normalizeEmotion,
  normalizeRole,
  sanitizeEngineerText,
  synthesizeEngineerVoice,
  wrapPcm16AsWav,
} from "../src/engineer-tts";
// @ts-expect-error public ESM module without .d.ts
import { ENGINEER_PRIORITY, RaceEngineerDirector } from "../public/js/race-engineer.js";

function makeDummyAudio(len = 128, fill = 0x49): Uint8Array {
  const b = new Uint8Array(len);
  b.fill(fill);
  return b;
}

describe("SOTA Emotional Race Engineer TTS (engineer-tts.ts)", () => {
  it("sanitizes text, strips URLs/control chars/tags, enforces max length & strict enums", () => {
    expect(sanitizeEngineerText("  Box\tnow!\n<script> https://evil.test/x  ")).toBe("Box now! script");
    expect(sanitizeEngineerText("a".repeat(500)).length).toBe(MAX_ENGINEER_TTS_CHARS);
    expect(sanitizeEngineerText("   ")).toBe("");
    expect(normalizeEmotion("EXCITED")).toBe("excited");
    expect(normalizeEmotion("invalid_mood")).toBe("calm");
    expect(normalizeRole("spotter")).toBe("spotter");
    expect(normalizeRole("hacker")).toBe("engineer");
  });

  it("wraps 16-bit PCM into a valid RIFF/WAVE buffer for Gemini 2.5 TTS", () => {
    const pcm = new Uint8Array(480);
    const wav = wrapPcm16AsWav(pcm, 24000, 1);
    expect(wav.byteLength).toBe(44 + 480);
    const hdr = String.fromCharCode(...wav.slice(0, 4)) + String.fromCharCode(...wav.slice(8, 12));
    expect(hdr).toBe("RIFFWAVE");
    const view = new DataView(wav.buffer);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(40, true)).toBe(480);
  });

  it("reports provider priority status without leaking secret values", () => {
    expect(getEngineerTtsStatus({}).activeProvider).toBe("browser-fallback");
    expect(getEngineerTtsStatus({ AI: { run: async () => new Uint8Array() } }).activeProvider).toBe("cloudflare-aura-2");
    const st = getEngineerTtsStatus({
      ELEVENLABS_API_KEY: "sk_live_secret_123",
      GEMINI_API_KEY: "AIza_secret",
      OPENAI_API_KEY: "sk-openai-secret",
      AI: { run: async () => new Uint8Array() },
    });
    expect(st.activeProvider).toBe("elevenlabs");
    expect(st.configuredProviders).toEqual(["elevenlabs", "gemini-tts", "openai-tts", "cloudflare-aura-2"]);
    expect(JSON.stringify(st)).not.toContain("secret");
  });

  it("prefers ElevenLabs with emotion-steered voice_settings when configured", async () => {
    const mp3 = makeDummyAudio(256, 0xaa);
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain("api.elevenlabs.io/v1/text-to-speech/");
      const hdrs = init?.headers as Record<string, string>;
      expect(hdrs["xi-api-key"]).toBe("el-key");
      const body = JSON.parse(String(init?.body));
      expect(body.model_id).toBe("eleven_flash_v2_5");
      expect(body.voice_settings.style).toBeGreaterThan(0.7);
      return new Response(mp3, { status: 200, headers: { "content-type": "audio/mpeg" } });
    }) as unknown as typeof fetch;

    const out = await synthesizeEngineerVoice(
      { text: "Get in there! New track record!", emotion: "excited", role: "engineer" },
      { ELEVENLABS_API_KEY: "el-key", OPENAI_API_KEY: "oa-key" },
      mockFetch,
    );
    expect(out?.provider).toBe("elevenlabs");
    expect(out?.contentType).toBe("audio/mpeg");
    expect(out?.audio.byteLength).toBe(256);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("cascades cleanly from failing ElevenLabs -> Gemini 2.5 TTS WAV -> OpenAI -> Cloudflare Aura-2", async () => {
    // 1. ElevenLabs 500 -> Gemini 2.5 TTS succeeds with PCM wrapped in WAV
    const pcmRaw = makeDummyAudio(200, 0x12);
    let bin = "";
    for (let i = 0; i < pcmRaw.length; i++) bin += String.fromCharCode(pcmRaw[i]);
    const b64 = btoa(bin);
    const mockFetch1 = vi.fn(async (url: string) => {
      if (url.includes("elevenlabs")) return new Response("err", { status: 500 });
      expect(url).toContain("gemini-2.5-flash-preview-tts:generateContent");
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { data: b64, mimeType: "audio/L16;rate=24000" } }] } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const gemOut = await synthesizeEngineerVoice(
      { text: "Hold, hold — traffic in the fast lane!", emotion: "urgent", role: "spotter" },
      { ELEVENLABS_API_KEY: "el-key", GEMINI_API_KEY: "gem-key" },
      mockFetch1,
    );
    expect(gemOut?.provider).toBe("gemini-tts");
    expect(gemOut?.contentType).toBe("audio/wav");
    expect(gemOut?.audio.byteLength).toBe(44 + 200);

    // 2. OpenAI gpt-4o-mini-tts when only OPENAI_API_KEY is set
    const oaMp3 = makeDummyAudio(192, 0x33);
    const mockFetch2 = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain("api.openai.com/v1/audio/speech");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("gpt-4o-mini-tts");
      expect(body.instructions).toContain("Formula 1 race engineer");
      return new Response(oaMp3, { status: 200 });
    }) as unknown as typeof fetch;
    const oaOut = await synthesizeEngineerVoice(
      { text: "Nice rhythm out front.", emotion: "reassuring", role: "engineer" },
      { OPENAI_API_KEY: "oa-key" },
      mockFetch2,
    );
    expect(oaOut?.provider).toBe("openai-tts");

    // 3. Cloudflare Workers AI Deepgram Aura-2 (`draco` for engineer, `orion` for spotter).
    // The mock is a class method that depends on `this`, like the real binding, so a detached call fails.
    const auraMp3 = makeDummyAudio(320, 0x55);
    const aiRun = vi.fn(async (model: string, input: Record<string, unknown>, _options?: Record<string, unknown>) => {
      expect(model).toBe("@cf/deepgram/aura-2-en");
      void input;
      return new Response(auraMp3, { status: 200, headers: { "content-type": "audio/mpeg" } });
    });
    class FakeAiBinding {
      #options: Record<string, unknown> = {};
      async run(model: string, input: Record<string, unknown>, options?: Record<string, unknown>) {
        this.#options = options ?? {};
        return aiRun(model, input, this.#options);
      }
    }
    const aiBinding = new FakeAiBinding();
    const cfEng = await synthesizeEngineerVoice(
      { text: "Radio check — loud and clear.", emotion: "calm", role: "engineer" },
      { AI: aiBinding as unknown as { run: typeof aiRun } },
    );
    expect(cfEng?.provider).toBe("cloudflare-aura-2");
    expect(cfEng?.voice).toBe("draco");
    expect(aiRun).toHaveBeenCalledWith("@cf/deepgram/aura-2-en", expect.objectContaining({ speaker: "draco" }), { returnRawResponse: true });

    const cfSpot = await synthesizeEngineerVoice(
      { text: "Car left, hold your line.", emotion: "urgent", role: "spotter" },
      { AI: aiBinding as unknown as { run: typeof aiRun } },
    );
    expect(cfSpot?.voice).toBe("orion");
  });

  it("bounds a hung Cloudflare Aura-2 binding call with the 8 s upstream timeout", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const hung = { run: vi.fn(() => new Promise<unknown>(() => {})) };
      const p = synthesizeEngineerVoice(
        { text: "Box, box.", emotion: "calm", role: "engineer" },
        { AI: hung as unknown as { run: typeof hung.run } },
      );
      await vi.advanceTimersByTimeAsync(8_001);
      await expect(p).resolves.toBeNull();
      expect(hung.run).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls.at(-1)?.[0])).toContain("timed out");
      warn.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RaceEngineerDirector — Default OFF, Conversational Persona & Neural Voice Cache", () => {
  it("stays completely silent (zero radio & zero TTS) by default until player enables it", () => {
    const onRadio = vi.fn();
    const fetchMock = vi.fn();
    const dir = new RaceEngineerDirector({ onRadio, fetchImpl: fetchMock });

    expect(dir.enabled).toBe(false);
    expect(dir.voiceEnabled).toBe(false);
    expect(dir.emit("tires_ready", "Tires warm", ENGINEER_PRIORITY.PACE, 10)).toBeNull();
    expect(dir.emitExternal("VSC out", "race-control", ENGINEER_PRIORITY.VSC_FLAG, 11)).toBeNull();
    expect(dir.notifySector(0, 3, 12)).toBeNull();
    expect(dir.notifyTrackRecord(13)).toBeNull();
    expect(dir.query("gap", { playerPos: 1 }, 14)).toBeNull();
    expect(dir.update(15, { speed: 55, inRace: true, frontWingDamage: 0.8 })).toBeNull();
    expect(onRadio).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("speaks conversationally via neural TTS with LRU caching and instant preemption when enabled", async () => {
    const onRadio = vi.fn();
    const played: Array<{ buf: unknown; pan: number }> = [];
    const stopped = vi.fn();
    const fakeAudioBuffer = { duration: 1.8 };
    const fakeAudio = {
      ctx: {
        currentTime: 1.0,
        decodeAudioData: vi.fn(async () => fakeAudioBuffer),
      },
      playRadioVoiceBuffer: vi.fn((buf: unknown, opts: { pan: number; onEnded?: () => void }) => {
        played.push({ buf, pan: opts.pan });
        setTimeout(() => opts.onEnded?.(), 5);
        return true;
      }),
      stopRadioVoice: stopped,
      playRadioClick: vi.fn(),
      setRadioDuck: vi.fn(),
      playRadioChime: vi.fn(),
    };

    const mp3 = makeDummyAudio(128, 0x77);
    const fetchMock = vi.fn(async () =>
      new Response(mp3, { status: 200, headers: { "x-tts-provider": "cloudflare-aura-2" } }),
    );

    const dir = new RaceEngineerDirector({
      onRadio,
      audio: fakeAudio,
      enabled: true,
      voiceEnabled: true,
      fetchImpl: fetchMock,
    });

    const ev1 = dir.notifyTrackRecord(20);
    expect(ev1?.emotion).toBe("excited");
    expect(ev1?.role).toBe("engineer");
    expect(ev1?.message).toMatch(/track record/i);
    await new Promise((r) => setTimeout(r, 35));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(played.length).toBe(1);
    expect(dir.lastTtsProvider).toBe("cloudflare-aura-2");

    // Re-emitting the exact same phrase hits the in-memory AudioBuffer cache (0 extra fetches!)
    const check1 = dir.notifyEnabled(30);
    expect(check1?.message).toContain("Radio check");
    await new Promise((r) => setTimeout(r, 35));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    dir.notifyEnabled(35);
    await new Promise((r) => setTimeout(r, 35));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(played.length).toBe(3);

    // While paused (still), routine cues stay silent but the explicit radio-check preview still speaks
    dir.setStill(true);
    const fetchesBeforeStill = fetchMock.mock.calls.length;
    dir.emit("tires_ready", "Tyres are in the window now.", ENGINEER_PRIORITY.PACE, 60, { bypassCooldown: true });
    await new Promise((r) => setTimeout(r, 35));
    expect(fetchMock.mock.calls.length).toBe(fetchesBeforeStill);
    const playsBeforePreview = played.length;
    const preview = dir.notifyEnabled(61);
    expect(preview?.preview).toBe(true);
    await new Promise((r) => setTimeout(r, 35));
    expect(played.length).toBe(playsBeforePreview + 1);
    dir.setStill(false);

    // Turning off cancels active audio immediately
    dir.setEnabled(false);
    expect(stopped).toHaveBeenCalled();
    expect(dir.notifySector(1, 3, 50)).toBeNull();
  });

  function makeRadioAudio() {
    const events: string[] = [];
    const audio = {
      ctx: { currentTime: 1.0, decodeAudioData: vi.fn(async () => ({ duration: 1.2 })) },
      playRadioVoiceBuffer: vi.fn(() => true),
      stopRadioVoice: vi.fn(() => events.push("stop")),
      playRadioClick: vi.fn((opening: boolean) => events.push(opening ? "open" : "close")),
      setRadioDuck: vi.fn((active: boolean) => events.push(active ? "duck" : "unduck")),
      playRadioChime: vi.fn(),
    };
    return { audio, events };
  }

  it("does not preempt the current transmission when no voice backend is available (no stuck duck)", async () => {
    const { audio, events } = makeRadioAudio();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    const dir = new RaceEngineerDirector({ onRadio: vi.fn(), audio, enabled: true, voiceEnabled: true, fetchImpl: fetchMock });
    events.length = 0; // ignore constructor reset()
    expect(dir.speakCue("Box this lap, box this lap.", ENGINEER_PRIORITY.COACHING)).toBe(true);
    expect(dir.speaking).toBe(true);
    // Neural TTS goes into backoff and there is no speechSynthesis in this runtime.
    (dir as unknown as { _ttsBackoffUntilMs: number })._ttsBackoffUntilMs = Date.now() + 60_000;
    expect(dir.speakCue("Car left!", ENGINEER_PRIORITY.SPOTTER)).toBe(false);
    expect(events).not.toContain("stop");
    expect(dir.speaking).toBe(true);
    dir.cancelSpeech();
    expect(dir.speaking).toBe(false);
  });

  it("fetch watchdog timeout never plays an orphan closing click or un-ducks an unopened transmission", async () => {
    vi.useFakeTimers();
    try {
      const { audio, events } = makeRadioAudio();
      const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
      const dir = new RaceEngineerDirector({ onRadio: vi.fn(), audio, enabled: true, voiceEnabled: true, fetchImpl: fetchMock });
      events.length = 0; // ignore constructor reset()
      expect(dir.speakCue("Gap to the car ahead is one point two.", ENGINEER_PRIORITY.COACHING)).toBe(true);
      await vi.advanceTimersByTimeAsync(12_500);
      expect(dir.speaking).toBe(false);
      expect(events).not.toContain("close");
      expect(events).not.toContain("open");
      expect(events).not.toContain("unduck");
    } finally {
      vi.useRealTimers();
    }
  });
});
