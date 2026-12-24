// The rival field for AI races and the advice after a lap.
//
// Who races is fixed: the drivers come from public/data/rivals.json, the same file the game reads. The language model
// (Cloudflare Workers AI, free tier only) may word the remark about the circuit and nothing else, and what it writes is
// checked before anybody sees it. Every call is paid from a daily budget kept in the ledger, with a hard stop at 80 % of
// the free tier; without budget, model or network a fixed answer is given.

import { sha256Hex } from "./integrity";
import type { LedgerClient } from "./ledger";
import castFile from "../public/data/rivals.json";

export const AI_PRIMARY_MODEL = "@cf/meta/llama-3.2-3b-instruct";
export const AI_FREE_TIER_DAILY_NEURONS = 10_000;
export const AI_DAILY_SOFT_CAP_NEURONS = 8_000; // 80% of free tier -> guaranteed $0.00
export const AI_GRID_RESERVE_NEURONS = 28;
export const AI_ADAPT_RESERVE_NEURONS = 18;

export type RacecraftStyle = "clean" | "opportunistic" | "late_braker" | "defensive" | "charger";
export type SkillTier = "adaptive" | "rookie" | "club" | "pro" | "alien";
export type AggressionPreset = "realistic" | "clean" | "balanced" | "aggressive";

interface CastDriver {
  id: string;
  name: string;
  code: string;
  number: number;
  teamId: string;
  reserve: boolean;
  style: RacecraftStyle;
  strengths: string[];
  bio: string[];
  pace: number;             // percent of a lap against the middle of the field, minus is faster
  wet: number;              // the same, on top, in the rain
  aggression: number;       // 0..1: how readily he goes for a gap
  caution: number;          // 0..1: the room he leaves
  awareness: number;        // 0..1: how early he sees the car ahead brake
  optimism: number;         // 0..1: trust in a late braking point
  smoothness: number;
  consistency: number;
  defensiveBias: number;
  draftingAffinity: number;
}

export interface AIDriverProfile extends Omit<CastDriver, "reserve"> {
  skill: number;            // the author's lap time divided by his: 1 laps in the author's time
  wetSkill: number;
}


export interface AIGridRequest {
  trackHash?: string;
  trackName?: string;
  circuitTurns?: number;
  circuitLengthM?: number;
  wet?: boolean;
  gridSize?: number; // total cars including player (4..8 -> 3..7 AI rivals)
  skillMode?: SkillTier;
  skillRating?: number; // optional manual 0.60..1.08 override
  aggressionPreset?: AggressionPreset;
  playerTeamId?: string; // the player drives one of the eight cars, so its regular driver sits this one out
  out?: string[];        // ids of drivers who cannot start; reserves take their cars
  playerProfile?: {
    bestLapMs?: number | null;
    referenceLapMs?: number | null;
    recentSkill?: number | null;
    avgOffTracks?: number | null;
    preferredTransmission?: "auto" | "manual";
  };
}

export interface AIGridResponse {
  source: "cloudflare-workers-ai" | "cloudflare-kv-cache" | "deterministic-fallback";
  model: string;
  trackBrief: string;
  raceEngineerIntro: string;
  rivals: AIDriverProfile[];
  budget: {
    day: string;
    usedNeurons: number;
    softCapNeurons: number;
    freeTierNeurons: number;
    remainingSafeNeurons: number;
  };
}

export interface AIAdaptRequest {
  trackHash?: string;
  lap: number;
  totalLaps: number;
  skillMode: SkillTier;
  currentSkillBase: number;
  playerPos: number;
  totalCars: number;
  playerLapMs: number;
  referenceLapMs: number;
  leaderGapSec: number;
  offTrackCount: number;
  contactCount: number;
  sectorDeltasMs?: number[];
  wet?: boolean;
  rivals: Array<{
    id: string;
    code: string;
    pos: number;
    gapToPlayerSec: number;
    skill: number;
    aggression: number;
    style: RacecraftStyle;
    damage?: number;
  }>;
}

export interface AIAdaptResponse {
  source: "cloudflare-workers-ai" | "deterministic-fallback";
  model: string;
  targetSkillDelta: number;
  aggressionShift: number;
  radioMessage: string;
  rivalAdjustments: Array<{
    id: string;
    skillDelta: number;
    aggressionDelta: number;
    defensiveDelta: number;
    tactic: "push" | "hold" | "draft" | "defend" | "conserve";
  }>;
  budget: {
    day: string;
    usedNeurons: number;
    softCapNeurons: number;
    freeTierNeurons: number;
    remainingSafeNeurons: number;
  };
}

export interface WorkersAIBinding {
  run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
}

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

const CAST = castFile.drivers as CastDriver[];

/** The rivals of a race: always the same people, whatever the settings are. Fastest first. */
export function pickCast(count: number, playerTeamId = "valenza", out: string[] = []): CastDriver[] {
  const gone = new Set(Array.isArray(out) ? out.map(String) : []);
  const spare = CAST.filter((d) => d.reserve && !gone.has(d.id));
  const field: CastDriver[] = [];
  for (const d of CAST) {
    if (d.reserve || d.teamId === playerTeamId) continue;
    if (!gone.has(d.id)) { field.push(d); continue; }
    const at = spare.findIndex((r) => r.teamId === d.teamId);
    const sub = spare.splice(at < 0 ? 0 : at, 1)[0];
    if (sub) field.push({ ...sub, teamId: d.teamId, number: d.number });
  }
  field.sort((a, b) => a.pace - b.pace);
  const n = Math.min(count, field.length);
  return Array.from({ length: n }, (_, i) => field[n > 1 ? Math.round((i * (field.length - 1)) / (n - 1)) : 0]);
}

export function utcDayString(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** The author's lap time divided by the lap time of the middle of the field. Same figures as LEVELS in rival-pace.js. */
export function baseSkillForMode(req: AIGridRequest): number {
  const mode = req.skillMode ?? "adaptive";
  if (Number.isFinite(req.skillRating)) return clamp(Number(req.skillRating), 0.68, 1.06);
  if (mode === "rookie") return 1 / 1.18;
  if (mode === "club") return 1 / 1.10;
  if (mode === "pro") return 1 / 1.03;
  if (mode === "alien") return 1 / 0.97;
  // Adaptive: as fast as the player has been here, or a rookie field for somebody new
  const p = req.playerProfile;
  if (p?.bestLapMs && p?.referenceLapMs && p.bestLapMs > 15_000 && p.referenceLapMs > 15_000) {
    return clamp(p.referenceLapMs / p.bestLapMs, 0.68, 1.04);
  }
  if (p?.recentSkill && Number.isFinite(p.recentSkill)) return clamp(p.recentSkill, 0.68, 1.04);
  return 1 / 1.18;
}

function aggressionScale(preset: AggressionPreset | undefined, raw: number): number {
  if (preset === "clean") return clamp(raw * 0.62, 0.14, 0.42);
  if (preset === "balanced") return clamp(0.24 + raw * 0.48, 0.25, 0.65);
  if (preset === "aggressive") return clamp(0.55 + raw * 0.36, 0.55, 0.82);
  return clamp(raw, 0.18, 0.68); // "realistic" open-wheel spread (0.25..0.65 default!)
}

function cautionScale(
  preset: AggressionPreset | undefined,
  skillMode: SkillTier | undefined,
  raw: number,
): number {
  const adaptiveBoost = (skillMode ?? "adaptive") === "adaptive" ? 0.04 : 0.0;
  if (preset === "clean") return clamp(raw + 0.08, 0.82, 0.96);
  if (preset === "aggressive") return clamp(raw - 0.14, 0.55, 0.84);
  if (preset === "balanced") return clamp(raw + adaptiveBoost + 0.01, 0.74, 0.95);
  return clamp(raw + adaptiveBoost, 0.76, 0.96); // "realistic" emphasizes clean self-preservation
}

const DRY_REMARKS = [
  "A good tow down the longest straight sets up the best passing place.",
  "Brake in a straight line for the slow corners and the exits come to you.",
  "Traction out of the slow corners decides the race here.",
  "The first corner narrows quickly, so pick a lane early.",
];
const WET_REMARKS = [
  "Stay off the shiny line in the corners, the grip is further out.",
  "Brake early and gently, the rain does not forgive a late move.",
  "Smooth hands win in the rain, the throttle can wait.",
];

const textSeed = (text: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};

function gridAnswer(
  req: AIGridRequest,
  remark: string | null,
  source: AIGridResponse["source"],
  model: string,
  budget: AIGridResponse["budget"],
): AIGridResponse {
  const base = baseSkillForMode(req);
  const preset = req.aggressionPreset ?? "realistic";
  const field = pickCast(Math.round(clamp((req.gridSize ?? 6) - 1, 3, 7)), req.playerTeamId, req.out);
  const mean = field.reduce((a, d) => a + d.pace, 0) / Math.max(1, field.length);
  const rivals = field.map(({ reserve: _reserve, ...d }): AIDriverProfile => {
    const skill = base / (1 + (d.pace - mean) / 100);
    return {
      ...d,
      skill: +clamp(skill, 0.62, 1.10).toFixed(4),
      wetSkill: +clamp(skill / (1 + d.wet / 100), 0.62, 1.10).toFixed(4),
      aggression: +aggressionScale(preset, d.aggression).toFixed(3),
      caution: +cautionScale(preset, req.skillMode, d.caution).toFixed(3),
      defensiveBias: +aggressionScale(preset, d.defensiveBias).toFixed(3),
    };
  });
  const remarks = req.wet ? WET_REMARKS : DRY_REMARKS;
  return {
    source,
    model,
    trackBrief: remark ?? remarks[textSeed(String(req.trackHash ?? "")) % remarks.length],
    raceEngineerIntro: "Radio check. Watch the lights, and get a clean launch.",
    rivals,
    budget,
  };
}

/** The answer without a language model. */
export function buildDeterministicGrid(req: AIGridRequest, budget: AIGridResponse["budget"]): AIGridResponse {
  return gridAnswer(req, null, "deterministic-fallback", "fixed-answers", budget);
}

const CAST_WORDS = new Set(CAST.flatMap((d) => [...d.name.split(" "), d.code]));
const NAME_LIKE = new Set(["Turn", "Turns", "DRS", "P1", "P2", "P3", "I", "T1", "T2"]);
const OPENERS = new Set(
  ("a all an any as at avoid be brake braking build carry clean corner corners cover drive early enter every exit exits expect fast "
    + "find first focus get go good hard heavy high hit hold if in it keep late leave let lift long look low maintain "
    + "make manage many mind nail no on one patience pick plan prepare protect push rain save set several short "
    + "slippery slow smooth some stay steady straight take technical that the there this three tight trail traction tricky try two use "
    + "wait watch wet when wide with work you your").split(" "),
);

/**
 * A sentence of the model is only used if it cannot name a real person, team or place: every word written with a capital
 * must belong to the cast or open a sentence with an everyday word.
 */
export function checkRemark(raw: unknown, maxLen = 150): string | null {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 12 || text.length > maxLen || !/^[A-Za-z0-9 ,.!?'\u2019:;%()/-]+$/.test(text)) return null;
  let opening = true;
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9'\u2019]*|[.!?:]/g)) {
    const w = m[0];
    if (/^[.!?:]$/.test(w)) { opening = true; continue; }
    const bare = w.replace(/['\u2019]s?$/, "");
    if (/[A-Z]/.test(w) && !CAST_WORDS.has(bare) && !NAME_LIKE.has(bare) && !(opening && OPENERS.has(bare.toLowerCase()))) return null;
    opening = false;
  }
  return text;
}

/** Advice after a lap without a language model. */
export function buildDeterministicAdapt(
  req: AIAdaptRequest,
  budget: AIAdaptResponse["budget"],
): AIAdaptResponse {
  const isAdaptive = req.skillMode === "adaptive";
  let targetSkillDelta = 0;
  if (isAdaptive && req.playerLapMs > 12_000 && req.referenceLapMs > 12_000) {
    // Pure pace matching: anchor adaptive shift to player's real lap pace vs currentSkillBase
    // (zero artificial gap rubber-banding, smooth <= 0.025/lap)
    const lapPaceSkill = clamp(req.referenceLapMs / req.playerLapMs, 0.62, 1.12);
    const currentBase = clamp(req.currentSkillBase, 0.60, 1.10);
    const paceErr = lapPaceSkill - currentBase;
    if (Math.abs(paceErr) > 0.012) {
      targetSkillDelta = clamp(paceErr * 0.45, -0.025, 0.025);
    }
  }
  const lateRace = req.totalLaps > 1 && req.lap >= req.totalLaps - 1;
  const aggressionShift = req.contactCount >= 1
    ? -clamp(req.contactCount * 0.035, 0.035, 0.08)
    : (lateRace ? 0.025 : 0.0);

  const rivalAdjustments = (req.rivals ?? []).slice(0, 7).map((r) => {
    const closeAhead = r.gapToPlayerSec > 0 && r.gapToPlayerSec < 1.3;
    const closeBehind = r.gapToPlayerSec < 0 && r.gapToPlayerSec > -1.4;
    let tactic: "push" | "hold" | "draft" | "defend" | "conserve" = "hold";
    let skillDelta = targetSkillDelta;
    let aggressionDelta = aggressionShift;
    let defensiveDelta = 0;
    if ((r.damage ?? 0) > 0.35) {
      tactic = "conserve";
      aggressionDelta -= 0.08;
    } else if (closeAhead) {
      tactic = r.style === "defensive" || lateRace ? "defend" : "push";
      defensiveDelta = 0.06;
    } else if (closeBehind) {
      tactic = r.style === "late_braker" || r.style === "charger" ? "push" : "draft";
      aggressionDelta += req.contactCount >= 1 ? 0.0 : 0.02;
    } else if (lateRace) {
      tactic = "push";
      skillDelta += 0.005;
    }
    return {
      id: String(r.id),
      skillDelta: +clamp(skillDelta, -0.04, 0.04).toFixed(4),
      aggressionDelta: +clamp(aggressionDelta, -0.10, 0.08).toFixed(3),
      defensiveDelta: +clamp(defensiveDelta, -0.10, 0.12).toFixed(3),
      tactic,
    };
  });

  let radioMessage: string;
  if (lateRace && req.playerPos === 1) radioMessage = "Last lap now. Keep it tidy and bring it home.";
  else if (lateRace && req.playerPos <= 3) radioMessage = `P${req.playerPos}, last lap. Get the exit right and use the tow.`;
  else if (req.contactCount > 0) radioMessage = "Easy on the contact. We need that front wing.";
  else radioMessage = `Lap ${req.lap} of ${req.totalLaps} done. Work on the exits of the slow corners.`;

  return {
    source: "deterministic-fallback",
    model: "fixed-answers",
    targetSkillDelta: +clamp(targetSkillDelta, -0.04, 0.04).toFixed(4),
    aggressionShift: +clamp(aggressionShift, -0.08, 0.08).toFixed(3),
    radioMessage,
    rivalAdjustments,
    budget,
  };
}

function parseJsonFromAiOutput(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "object" && raw !== null) {
    const obj = raw as Record<string, unknown>;
    // Workers AI structured outputs may place parsed JSON directly inside `response` or as a JSON string
    const inner = obj.response !== undefined ? obj.response : obj;
    if (typeof inner === "object" && inner !== null && !Array.isArray(inner)) {
      return inner as Record<string, unknown>;
    }
    if (typeof inner === "string") {
      const trimmed = inner.trim();
      const start = trimmed.indexOf("{");
      const end = trimmed.lastIndexOf("}");
      if (start >= 0 && end > start) {
        try {
          const parsed = JSON.parse(trimmed.slice(start, end + 1));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

const GRID_JSON_SCHEMA = {
  type: "object",
  properties: { trackBrief: { type: "string" } },
  required: ["trackBrief"],
};

const ADAPT_JSON_SCHEMA = {
  type: "object",
  properties: {
    targetSkillDelta: { type: "number" },
    aggressionShift: { type: "number" },
    radioMessage: { type: "string" },
    rivalTactics: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          skillDelta: { type: "number" },
          aggressionDelta: { type: "number" },
          defensiveDelta: { type: "number" },
          tactic: { type: "string", enum: ["push", "hold", "draft", "defend", "conserve"] },
        },
        required: ["id", "tactic"],
      },
    },
  },
  required: ["targetSkillDelta", "aggressionShift", "radioMessage"],
};

async function reserveBudget(
  ledger: LedgerClient | null,
  costNeurons: number,
  nowMs = Date.now(),
): Promise<{ allowed: boolean; budget: AIGridResponse["budget"] }> {
  const day = utcDayString(nowMs);
  if (!ledger) {
    return {
      allowed: true,
      budget: {
        day,
        usedNeurons: costNeurons,
        softCapNeurons: AI_DAILY_SOFT_CAP_NEURONS,
        freeTierNeurons: AI_FREE_TIER_DAILY_NEURONS,
        remainingSafeNeurons: Math.max(0, AI_DAILY_SOFT_CAP_NEURONS - costNeurons),
      },
    };
  }
  const r = await ledger.reserveAiBudget(day, costNeurons, AI_DAILY_SOFT_CAP_NEURONS);
  return {
    allowed: r.allowed,
    budget: {
      day,
      usedNeurons: r.usedNeurons,
      softCapNeurons: AI_DAILY_SOFT_CAP_NEURONS,
      freeTierNeurons: AI_FREE_TIER_DAILY_NEURONS,
      remainingSafeNeurons: Math.max(0, AI_DAILY_SOFT_CAP_NEURONS - r.usedNeurons),
    },
  };
}

export async function getAiSystemStatus(
  ai: WorkersAIBinding | undefined,
  ledger: LedgerClient | null,
  nowMs = Date.now(),
): Promise<{
  available: boolean;
  model: string;
  zeroSpendGuard: boolean;
  budget: AIGridResponse["budget"];
}> {
  const day = utcDayString(nowMs);
  const st = ledger ? await ledger.getAiBudget(day) : { usedNeurons: 0, calls: 0 };
  return {
    available: !!ai,
    model: AI_PRIMARY_MODEL,
    zeroSpendGuard: true,
    budget: {
      day,
      usedNeurons: st.usedNeurons,
      softCapNeurons: AI_DAILY_SOFT_CAP_NEURONS,
      freeTierNeurons: AI_FREE_TIER_DAILY_NEURONS,
      remainingSafeNeurons: Math.max(0, AI_DAILY_SOFT_CAP_NEURONS - st.usedNeurons),
    },
  };
}

/** The field for a race, with a remark about the circuit that the model may word (budgeted, cached, checked). */
export async function generateAIGrid(
  req: AIGridRequest,
  deps: { ai?: WorkersAIBinding; kv?: KVNamespace; ledger: LedgerClient | null },
  nowMs = Date.now(),
): Promise<AIGridResponse> {
  const lengthM = Math.round(clamp(Number(req.circuitLengthM ?? 3000) || 3000, 500, 20_000) / 100) * 100;
  const turns = Math.round(clamp(Number(req.circuitTurns ?? 12) || 12, 1, 60));
  // Only the remark is kept, so one circuit needs two calls at most: one for the dry and one for the rain
  const sig = await sha256Hex(`remark-v4|${req.trackHash ?? "default"}|${lengthM}|${turns}|${req.wet ? 1 : 0}`);
  const cacheKey = `ai_grid_v4:${sig.slice(0, 24)}`;

  if (deps.kv) {
    try {
      const cached = (await deps.kv.get(cacheKey, "json")) as { remark?: unknown } | null;
      if (typeof cached?.remark === "string") {
        const status = await getAiSystemStatus(deps.ai, deps.ledger, nowMs);
        return gridAnswer(req, checkRemark(cached.remark), "cloudflare-kv-cache", AI_PRIMARY_MODEL, status.budget);
      }
    } catch {
      /* cache miss */
    }
  }

  if (!deps.ai) {
    return buildDeterministicGrid(req, (await getAiSystemStatus(deps.ai, deps.ledger, nowMs)).budget);
  }
  const reservation = await reserveBudget(deps.ledger, AI_GRID_RESERVE_NEURONS, nowMs);
  if (!reservation.allowed) return buildDeterministicGrid(req, reservation.budget);

  try {
    // The answer is cached and served to everyone, so no free text from the request goes into the prompt
    const raw = await deps.ai.run(AI_PRIMARY_MODEL, {
      messages: [
        {
          role: "system",
          content: "You are a calm race engineer. Write one plain sentence of advice for a driver. Name no people, teams, places, brands or series. Answer in JSON that matches the schema.",
        },
        {
          role: "user",
          content: `The circuit is ${lengthM} m long with ${turns} turns and it is ${req.wet ? "raining" : "dry"}. Write trackBrief: one sentence, at most 16 words, about what matters most when racing other cars here.`,
        },
      ],
      response_format: { type: "json_schema", json_schema: GRID_JSON_SCHEMA },
      max_tokens: 80,
      temperature: 0.6,
    });
    const remark = checkRemark(parseJsonFromAiOutput(raw)?.trackBrief);
    // A useless answer is remembered too, for a day, so that nobody pays for the same question again and again
    deps.kv?.put(cacheKey, JSON.stringify({ remark: remark ?? "" }), { expirationTtl: (remark ? 7 : 1) * 86_400 }).catch(() => {});
    if (!remark) return buildDeterministicGrid(req, reservation.budget);
    return gridAnswer(req, remark, "cloudflare-workers-ai", AI_PRIMARY_MODEL, reservation.budget);
  } catch {
    return buildDeterministicGrid(req, reservation.budget);
  }
}

/** Advice after a lap. The game of today works this out itself; older pages still ask for it. */
export async function adaptAIRace(
  req: AIAdaptRequest,
  deps: { ai?: WorkersAIBinding; ledger: LedgerClient | null },
  nowMs = Date.now(),
): Promise<AIAdaptResponse> {
  const status = await getAiSystemStatus(deps.ai, deps.ledger, nowMs);
  if (!deps.ai) {
    return buildDeterministicAdapt(req, status.budget);
  }

  const reservation = await reserveBudget(deps.ledger, AI_ADAPT_RESERVE_NEURONS, nowMs);
  if (!reservation.allowed) {
    return buildDeterministicAdapt(req, reservation.budget);
  }

  const baseline = buildDeterministicAdapt(req, reservation.budget);
  const compactRivals = (req.rivals ?? [])
    .slice(0, 7)
    .map((r) => `${r.id}(${r.code} P${r.pos} gap=${r.gapToPlayerSec.toFixed(1)}s style=${r.style} dmg=${(r.damage ?? 0).toFixed(2)})`)
    .join(", ");

  const prompt = [
    `Lap ${req.lap}/${req.totalLaps} completed (${req.wet ? "WET" : "DRY"}, mode=${req.skillMode}).`,
    `Player P${req.playerPos}/${req.totalCars}, lap=${(req.playerLapMs / 1000).toFixed(2)}s (ref ${(req.referenceLapMs / 1000).toFixed(2)}s), gapToLeader=${req.leaderGapSec.toFixed(2)}s, offTracks=${req.offTrackCount}, contacts=${req.contactCount}.`,
    `Rivals: ${compactRivals}.`,
    `Recommend smooth rubber-band-free targetSkillDelta in [-0.036, 0.036] (0 if not adaptive), aggressionShift in [-0.08, 0.08], a radioMessage of one short, plain sentence to the driver that names nobody and says nothing about how fast the rivals are set, and per-rival tactics.`,
  ].join(" ");

  try {
    const raw = await deps.ai.run(AI_PRIMARY_MODEL, {
      messages: [
        {
          role: "system",
          content:
            "You are a calm race engineer. Prefer clean racing, and less risk after contact. Name no real people, teams, places, brands or series. Answer in JSON that matches the schema.",
        },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_schema", json_schema: ADAPT_JSON_SCHEMA },
      max_tokens: 340,
      temperature: 0.45,
    });

    const parsed = parseJsonFromAiOutput(raw);
    if (!parsed) return baseline;

    const isAdaptive = req.skillMode === "adaptive";
    const targetSkillDelta = isAdaptive
      ? clamp(Number(parsed.targetSkillDelta ?? baseline.targetSkillDelta), -0.038, 0.038)
      : 0;
    const aggressionShift = clamp(Number(parsed.aggressionShift ?? baseline.aggressionShift), -0.08, 0.08);
    const said = checkRemark(parsed.radioMessage);
    const radioMessage = said && !/pack|field|rival|difficult|adaptive/i.test(said) ? said : baseline.radioMessage;

    const llmTactics = new Map<string, Record<string, unknown>>();
    if (Array.isArray(parsed.rivalTactics)) {
      for (const item of parsed.rivalTactics) {
        if (item && typeof item === "object" && typeof (item as Record<string, unknown>).id === "string") {
          llmTactics.set(String((item as Record<string, unknown>).id), item as Record<string, unknown>);
        }
      }
    }

    const validTactics = new Set(["push", "hold", "draft", "defend", "conserve"]);
    const rivalAdjustments = baseline.rivalAdjustments.map((base) => {
      const cand = llmTactics.get(base.id);
      if (!cand) return { ...base, skillDelta: +clamp(targetSkillDelta, -0.04, 0.04).toFixed(4) };
      const tRaw = String(cand.tactic ?? base.tactic);
      return {
        id: base.id,
        skillDelta: +clamp(Number(cand.skillDelta ?? targetSkillDelta), -0.04, 0.04).toFixed(4),
        aggressionDelta: +clamp(Number(cand.aggressionDelta ?? aggressionShift), -0.10, 0.10).toFixed(3),
        defensiveDelta: +clamp(Number(cand.defensiveDelta ?? base.defensiveDelta), -0.10, 0.12).toFixed(3),
        tactic: (validTactics.has(tRaw) ? tRaw : base.tactic) as typeof base.tactic,
      };
    });

    return {
      source: "cloudflare-workers-ai",
      model: AI_PRIMARY_MODEL,
      targetSkillDelta: +targetSkillDelta.toFixed(4),
      aggressionShift: +aggressionShift.toFixed(3),
      radioMessage,
      rivalAdjustments,
      budget: reservation.budget,
    };
  } catch {
    return baseline;
  }
}
