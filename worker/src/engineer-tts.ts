// SOTA Emotional Race Engineer Voice Synthesis (Cloudflare Worker).
//
// Provider priority cascade (highest configured quality first, zero-secret Day-1 live fallback):
//   1. ElevenLabs (`ELEVENLABS_API_KEY`) — `eleven_flash_v2_5` / `eleven_v3` with emotion-steered voice_settings
//   2. Google Gemini 2.5 TTS (`GEMINI_API_KEY`) — `gemini-2.5-flash-preview-tts` with natural-language pit-wall acting
//   3. OpenAI TTS (`OPENAI_API_KEY`) — `gpt-4o-mini-tts` with emotional pit-wall `instructions`
//   4. Cloudflare Workers AI Deepgram Aura-2 (`env.AI`, `@cf/deepgram/aura-2-en`) — `draco` (British male baritone)
//
// Security:
//   - Never logs or echoes API keys.
//   - Strict text sanitization (strips control chars, angle brackets, URLs) & 280-char cap.
//   - Strict enum allowlists for `emotion` and `role`.
//   - Bounded upstream timeout (8 s) with automatic cascade fallback.

import type { WorkersAIBinding } from "./ai-race";

/** Workers AI price of the Aura-2 voice: 2,727 neurons per 1,000 characters. */
export const AURA2_NEURONS_PER_CHAR = 2.73;

export type EngineerEmotion = "calm" | "focused" | "urgent" | "excited" | "reassuring";
export type EngineerRole = "engineer" | "spotter" | "race-control";

export interface EngineerTtsEnv {
  AI?: WorkersAIBinding;
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_VOICE_ID?: string;
  ELEVENLABS_MODEL_ID?: string;
  GEMINI_API_KEY?: string;
  GEMINI_TTS_VOICE?: string;
  OPENAI_API_KEY?: string;
  OPENAI_TTS_VOICE?: string;
}

export interface EngineerSpeakRequest {
  text: string;
  emotion?: string;
  role?: string;
}

export interface EngineerSpeakResult {
  audio: Uint8Array;
  contentType: "audio/mpeg" | "audio/wav";
  provider: "elevenlabs" | "gemini-tts" | "openai-tts" | "cloudflare-aura-2";
  voice: string;
}

export const MAX_ENGINEER_TTS_CHARS = 280;
const UPSTREAM_TIMEOUT_MS = 8_000;

const ALLOWED_EMOTIONS: ReadonlySet<string> = new Set<EngineerEmotion>([
  "calm",
  "focused",
  "urgent",
  "excited",
  "reassuring",
]);

const ALLOWED_ROLES: ReadonlySet<string> = new Set<EngineerRole>([
  "engineer",
  "spotter",
  "race-control",
]);

export function sanitizeEngineerText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let s = raw
    .replace(/[\u0000-\u001f\u007f<>`]/g, " ")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > MAX_ENGINEER_TTS_CHARS) {
    s = s.slice(0, MAX_ENGINEER_TTS_CHARS).trim();
  }
  return s;
}

export function normalizeEmotion(raw: unknown): EngineerEmotion {
  if (typeof raw === "string") {
    const k = raw.trim().toLowerCase();
    if (ALLOWED_EMOTIONS.has(k)) return k as EngineerEmotion;
  }
  return "calm";
}

export function normalizeRole(raw: unknown): EngineerRole {
  if (typeof raw === "string") {
    const k = raw.trim().toLowerCase();
    if (ALLOWED_ROLES.has(k)) return k as EngineerRole;
  }
  return "engineer";
}

export function getEngineerTtsStatus(env: EngineerTtsEnv): {
  activeProvider: string;
  configuredProviders: string[];
  available: boolean;
} {
  const configured: string[] = [];
  if (env.ELEVENLABS_API_KEY?.trim()) configured.push("elevenlabs");
  if (env.GEMINI_API_KEY?.trim()) configured.push("gemini-tts");
  if (env.OPENAI_API_KEY?.trim()) configured.push("openai-tts");
  if (env.AI && typeof env.AI.run === "function") configured.push("cloudflare-aura-2");
  return {
    activeProvider: configured[0] ?? "browser-fallback",
    configuredProviders: configured,
    available: configured.length > 0,
  };
}

/** Wrap raw 16-bit signed little-endian PCM into a standard 44-byte RIFF/WAVE buffer. */
export function wrapPcm16AsWav(pcmBytes: Uint8Array, sampleRate = 24000, channels = 1): Uint8Array {
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const out = new Uint8Array(44 + pcmBytes.byteLength);
  const view = new DataView(out.buffer);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, pcmBytes.byteLength, true);
  out.set(pcmBytes, 44);
  return out;
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function emotionDirection(emotion: EngineerEmotion, role: EngineerRole): string {
  const persona = role === "spotter"
    ? "a sharp motorsport race spotter on team radio"
    : role === "race-control"
      ? "a calm, authoritative motorsport race director on team radio"
      : "a seasoned British motorsport race engineer on the pit wall talking naturally to your driver over cockpit radio";
  switch (emotion) {
    case "urgent":
      return `Speak as ${persona} with crisp, immediate urgency and razor focus, tight natural cadence, no robotic pause`;
    case "excited":
      return `Speak as ${persona} with genuine warmth, pride, and thrilled pit-wall energy celebrating a brilliant moment`;
    case "focused":
      return `Speak as ${persona} in a tight, locked-in, conversational race-pace tone — concise, grounded, and human`;
    case "reassuring":
      return `Speak as ${persona} in a steady, calm, reassuring tone that keeps the driver composed and confident`;
    default:
      return `Speak as ${persona} in a natural, conversational, calm British baritone — helpful and human, never stiff`;
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch,
): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetchFn(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function synthElevenLabs(
  text: string,
  emotion: EngineerEmotion,
  role: EngineerRole,
  env: EngineerTtsEnv,
  fetchFn: typeof fetch,
): Promise<EngineerSpeakResult | null> {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) return null;
  // Default British male baritone "George" for Race Engineer, crisp "Brian" for Spotter
  const voiceId = env.ELEVENLABS_VOICE_ID?.trim()
    || (role === "spotter" ? "nPczCjzI2devNBz1zQrb" : "JBFqnCBsd6RMkjVDRZzb");
  const modelId = env.ELEVENLABS_MODEL_ID?.trim() || "eleven_flash_v2_5";
  const settingsMap: Record<EngineerEmotion, { stability: number; similarity_boost: number; style: number; use_speaker_boost: boolean }> = {
    urgent: { stability: 0.36, similarity_boost: 0.80, style: 0.65, use_speaker_boost: true },
    excited: { stability: 0.32, similarity_boost: 0.78, style: 0.78, use_speaker_boost: true },
    focused: { stability: 0.48, similarity_boost: 0.80, style: 0.38, use_speaker_boost: true },
    reassuring: { stability: 0.58, similarity_boost: 0.78, style: 0.30, use_speaker_boost: true },
    calm: { stability: 0.54, similarity_boost: 0.78, style: 0.28, use_speaker_boost: true },
  };
  const res = await fetchWithTimeout(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "content-type": "application/json",
        accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        voice_settings: settingsMap[emotion],
      }),
    },
    fetchFn,
  );
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength < 64) return null;
  return {
    audio: buf,
    contentType: "audio/mpeg",
    provider: "elevenlabs",
    voice: voiceId,
  };
}

async function synthGeminiTts(
  text: string,
  emotion: EngineerEmotion,
  role: EngineerRole,
  env: EngineerTtsEnv,
  fetchFn: typeof fetch,
): Promise<EngineerSpeakResult | null> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  const voiceName = env.GEMINI_TTS_VOICE?.trim()
    || (role === "spotter" ? "Fenrir" : "Charon");
  const prompt = `${emotionDirection(emotion, role)}. Say only the following radio line verbatim: "${text}"`;
  const res = await fetchWithTimeout(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent",
    {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      }),
    },
    fetchFn,
  );
  if (!res.ok) return null;
  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          inlineData?: { data?: string; mimeType?: string };
        }>;
      };
    }>;
  };
  const inline = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) return null;
  const rawBytes = decodeBase64(inline.data);
  if (rawBytes.byteLength < 64) return null;
  const mime = (inline.mimeType || "").toLowerCase();
  if (mime.includes("wav")) {
    return { audio: rawBytes, contentType: "audio/wav", provider: "gemini-tts", voice: voiceName };
  }
  const rateMatch = /rate=(\d+)/i.exec(mime);
  const sampleRate = rateMatch ? Math.max(8000, Math.min(48000, Number(rateMatch[1]))) : 24000;
  return {
    audio: wrapPcm16AsWav(rawBytes, sampleRate, 1),
    contentType: "audio/wav",
    provider: "gemini-tts",
    voice: voiceName,
  };
}

async function synthOpenAiTts(
  text: string,
  emotion: EngineerEmotion,
  role: EngineerRole,
  env: EngineerTtsEnv,
  fetchFn: typeof fetch,
): Promise<EngineerSpeakResult | null> {
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;
  const voice = env.OPENAI_TTS_VOICE?.trim() || (role === "spotter" ? "onyx" : "ash");
  const res = await fetchWithTimeout(
    "https://api.openai.com/v1/audio/speech",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        voice,
        input: text,
        instructions: emotionDirection(emotion, role),
        response_format: "mp3",
      }),
    },
    fetchFn,
  );
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength < 64) return null;
  return {
    audio: buf,
    contentType: "audio/mpeg",
    provider: "openai-tts",
    voice,
  };
}

async function readAudioLike(raw: unknown): Promise<Uint8Array | null> {
  if (!raw) return null;
  if (raw instanceof Uint8Array) return raw.byteLength >= 64 ? raw : null;
  if (raw instanceof ArrayBuffer) {
    const u8 = new Uint8Array(raw);
    return u8.byteLength >= 64 ? u8 : null;
  }
  if (typeof Response !== "undefined" && raw instanceof Response) {
    if (!raw.ok) return null;
    const u8 = new Uint8Array(await raw.arrayBuffer());
    return u8.byteLength >= 64 ? u8 : null;
  }
  if (typeof (raw as ReadableStream).getReader === "function") {
    const res = new Response(raw as ReadableStream);
    const u8 = new Uint8Array(await res.arrayBuffer());
    return u8.byteLength >= 64 ? u8 : null;
  }
  const obj = raw as { audio?: unknown; data?: unknown };
  if (typeof obj.audio === "string") {
    const u8 = decodeBase64(obj.audio);
    return u8.byteLength >= 64 ? u8 : null;
  }
  if (obj.audio instanceof Uint8Array) return obj.audio.byteLength >= 64 ? obj.audio : null;
  return null;
}

async function synthCloudflareAura2(
  text: string,
  role: EngineerRole,
  env: EngineerTtsEnv,
): Promise<EngineerSpeakResult | null> {
  if (!env.AI || typeof env.AI.run !== "function") return null;
  // Deepgram Aura-2 voices: `draco` = warm British male baritone (ideal race engineer),
  // `orion` = crisp focused spotter, `apollo` = steady authoritative race control
  const speaker = role === "spotter" ? "orion" : role === "race-control" ? "apollo" : "draco";
  // Call as a method: the Workers AI binding relies on `this` (detaching `run` throws
  // "Cannot set properties of undefined (setting '#options')").
  const ai = env.AI as unknown as {
    run: (model: string, input: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>;
  };
  // Bound the binding call like the HTTP providers: a hung Workers AI request must not pin the
  // request (and the client's radio slot) open indefinitely.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`aura-2 timed out after ${UPSTREAM_TIMEOUT_MS} ms`)), UPSTREAM_TIMEOUT_MS);
  });
  let buf: Uint8Array | null;
  let raw: unknown;
  try {
    raw = await Promise.race([
      ai.run(
        "@cf/deepgram/aura-2-en",
        {
          text,
          speaker,
          encoding: "mp3",
        },
        { returnRawResponse: true },
      ),
      timeout,
    ]);
    buf = await Promise.race([readAudioLike(raw), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (!buf) {
    const shape = raw === null || raw === undefined
      ? String(raw)
      : (raw as object).constructor?.name ?? typeof raw;
    const keys = raw && typeof raw === "object" ? Object.keys(raw as object).slice(0, 6).join(",") : "";
    throw new Error(`aura-2 returned unusable output (${shape}${keys ? `: ${keys}` : ""})`);
  }
  return {
    audio: buf,
    contentType: "audio/mpeg",
    provider: "cloudflare-aura-2",
    voice: speaker,
  };
}

/**
 * Synthesize conversational pit-wall voice audio using the highest-quality configured provider,
 * cascading gracefully down to Cloudflare Workers AI Deepgram Aura-2 (`draco`).
 */
export async function synthesizeEngineerVoice(
  req: EngineerSpeakRequest,
  env: EngineerTtsEnv,
  fetchFn: typeof fetch = fetch,
): Promise<EngineerSpeakResult | null> {
  const text = sanitizeEngineerText(req?.text);
  if (!text) return null;
  const emotion = normalizeEmotion(req?.emotion);
  const role = normalizeRole(req?.role);

  const attempts: Array<[string, () => Promise<EngineerSpeakResult | null>]> = [
    ["elevenlabs", () => synthElevenLabs(text, emotion, role, env, fetchFn)],
    ["gemini-tts", () => synthGeminiTts(text, emotion, role, env, fetchFn)],
    ["openai-tts", () => synthOpenAiTts(text, emotion, role, env, fetchFn)],
    ["cloudflare-aura-2", () => synthCloudflareAura2(text, role, env)],
  ];

  for (const [name, run] of attempts) {
    try {
      const out = await run();
      if (out && out.audio.byteLength >= 64) return out;
    } catch (err) {
      // Cascade to the next provider. Log only the provider and a truncated message (never keys or text).
      console.warn(`engineer-tts: ${name} failed: ${String((err as Error)?.message ?? err).slice(0, 200)}`);
    }
  }
  return null;
}
