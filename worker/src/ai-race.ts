// SOTA Cloudflare Workers AI Race Director & Adaptive Grid Strategist.
//
// Zero-dollar architecture:
//   - Uses Cloudflare's native `[ai] binding = "AI"` (zero external API keys).
//   - Targets `@cf/meta/llama-3.2-3b-instruct` with strict JSON Schema structured
//     outputs (~15-22 Neurons per call vs 10,000 free Neurons/day = ~450-650
//     fresh AI calls/day at $0.00!).
//   - Enforces a hard daily soft-cap (8,000 / 10,000 free Neurons/day) inside
//     the strongly-consistent RefereeLedger SQLite Durable Object, plus KV
//     caching for standard preset requests -> strictly $0.00 overage spend.
//   - Falls back instantaneously to a high-fidelity deterministic motorsport
//     strategist if offline, capped, or if Workers AI times out.

import { sanitizeDriverName, sha256Hex } from "./integrity";
import type { LedgerClient } from "./ledger";

export const AI_PRIMARY_MODEL = "@cf/meta/llama-3.2-3b-instruct";
export const AI_FREE_TIER_DAILY_NEURONS = 10_000;
export const AI_DAILY_SOFT_CAP_NEURONS = 8_000; // 80% of free tier -> guaranteed $0.00
export const AI_GRID_RESERVE_NEURONS = 28;
export const AI_ADAPT_RESERVE_NEURONS = 18;

export type RacecraftStyle = "clean" | "opportunistic" | "late_braker" | "defensive" | "charger";
export type SkillTier = "adaptive" | "rookie" | "club" | "pro" | "alien";
export type AggressionPreset = "realistic" | "clean" | "balanced" | "aggressive";

export interface AIDriverProfile {
  id: string;
  name: string;
  code: string;
  number: number;
  team: string;
  colorHex: number;
  accentHex: number;
  helmetHex: number;
  skill: number;            // 0.58..1.08 relative pace multiplier
  aggression: number;       // 0.14..0.82 wheel-to-wheel lunge appetite (calibrated for open-wheel realism)
  caution: number;          // 0.55..0.96 iRacing Safety Rating / real-world self-preservation
  awareness: number;        // 0.72..0.98 spatial & lead-car braking anticipation
  optimism: number;         // 0.20..0.96 braking marker & apex grip confidence (iRacing-style)
  smoothness: number;       // 0.25..0.96 steering precision vs snappy corrections
  consistency: number;      // 0.45..0.98 lap-to-lap pace variance floor
  defensiveBias: number;    // 0.10..0.95 propensity to hold inside line under attack
  draftingAffinity: number; // 0.25..0.95 slipstream tow exploitation down straights
  wetSkill: number;         // 0.65..1.06 relative wet grip confidence
  style: RacecraftStyle;
  bio: string;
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

// Distinct motorsport team palettes (every hex chosen to contrast sharply with player's #27 Scarlet 0xed3b31)
const LIVERY_PALETTE: ReadonlyArray<{
  team: string;
  colorHex: number;
  accentHex: number;
  helmetHex: number;
  defaultDriver: string;
  code: string;
  number: number;
  style: RacecraftStyle;
  agg: number;
  caution: number;
  awareness: number;
  opt: number;
  sm: number;
  def: number;
  draft: number;
  bio: string;
}> = [
  {
    team: "Kronos Aeroworks",
    colorHex: 0xeef2f8,
    accentHex: 0x0e52c8,
    helmetHex: 0xf4f7fc,
    defaultDriver: "Lukas Brenner",
    code: "BRE",
    number: 11,
    style: "clean",
    agg: 0.28,
    caution: 0.94,
    awareness: 0.96,
    opt: 0.76,
    sm: 0.91,
    def: 0.42,
    draft: 0.74,
    bio: "Clinical apex precision; leaves generous open-wheel room and protects equipment.",
  },
  {
    team: "Solara Papaya GP",
    colorHex: 0xf26a10,
    accentHex: 0x1ce4f2,
    helmetHex: 0xffd230,
    defaultDriver: "Mateo Alvarez",
    code: "ALV",
    number: 4,
    style: "late_braker",
    agg: 0.56,
    caution: 0.78,
    awareness: 0.90,
    opt: 0.85,
    sm: 0.72,
    def: 0.54,
    draft: 0.86,
    bio: "Calculated threshold braker who sets up clean passes before turn-in.",
  },
  {
    team: "Thornhill British Works",
    colorHex: 0x09583e,
    accentHex: 0xc9f227,
    helmetHex: 0x14b878,
    defaultDriver: "Callum Fraser",
    code: "FRA",
    number: 18,
    style: "defensive",
    agg: 0.46,
    caution: 0.86,
    awareness: 0.93,
    opt: 0.72,
    sm: 0.84,
    def: 0.82,
    draft: 0.68,
    bio: "Disciplined single-move inside defender; leaves a full car's width at apex.",
  },
  {
    team: "Kurokawa Racing",
    colorHex: 0xf4f5f8,
    accentHex: 0xdc1c26,
    helmetHex: 0xf4f5f8,
    defaultDriver: "Kenji Sato",
    code: "SAT",
    number: 63,
    style: "opportunistic",
    agg: 0.42,
    caution: 0.88,
    awareness: 0.94,
    opt: 0.78,
    sm: 0.86,
    def: 0.50,
    draft: 0.92,
    bio: "Patient slipstream tactician; builds tow and passes cleanly down long straights.",
  },
  {
    team: "Nocturne Gold Special",
    colorHex: 0x0d1016,
    accentHex: 0xe4ba52,
    helmetHex: 0x161a24,
    defaultDriver: "Soren Lindqvist",
    code: "LIN",
    number: 77,
    style: "charger",
    agg: 0.65,
    caution: 0.72,
    awareness: 0.86,
    opt: 0.88,
    sm: 0.64,
    def: 0.64,
    draft: 0.82,
    bio: "Firm, committed racer who hunts exit switchbacks while respecting braking zones.",
  },
  {
    team: "Marlin Heritage",
    colorHex: 0x4eb8e8,
    accentHex: 0xf46e18,
    helmetHex: 0x4eb8e8,
    defaultDriver: "Claire Moreau",
    code: "MOR",
    number: 14,
    style: "clean",
    agg: 0.25,
    caution: 0.95,
    awareness: 0.97,
    opt: 0.72,
    sm: 0.93,
    def: 0.38,
    draft: 0.78,
    bio: "Silky-smooth trail braker with A-license safety rating and elite wet control.",
  },
  {
    team: "Hyperion Brawnworks",
    colorHex: 0xcfd6e0,
    accentHex: 0xc8ff1a,
    helmetHex: 0xc8ff1a,
    defaultDriver: "Marco Bellini",
    code: "BEL",
    number: 31,
    style: "opportunistic",
    agg: 0.52,
    caution: 0.82,
    awareness: 0.91,
    opt: 0.82,
    sm: 0.78,
    def: 0.58,
    draft: 0.88,
    bio: "Reads ahead cleanly and executes decisive over-under passes on missed apexes.",
  },
];

const VALID_STYLES: ReadonlySet<RacecraftStyle> = new Set([
  "clean",
  "opportunistic",
  "late_braker",
  "defensive",
  "charger",
]);

export function utcDayString(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function baseSkillForMode(req: AIGridRequest): number {
  const mode = req.skillMode ?? "adaptive";
  if (Number.isFinite(req.skillRating)) {
    return clamp(Number(req.skillRating), 0.62, 1.08);
  }
  if (mode === "rookie") return 0.76;
  if (mode === "club") return 0.86;
  if (mode === "pro") return 0.96;
  if (mode === "alien") return 1.04;
  // Adaptive: start calibrated from player's prior pace if available, else approachable competitive club/pro band
  const p = req.playerProfile;
  if (p?.recentSkill && Number.isFinite(p.recentSkill)) {
    return clamp(p.recentSkill, 0.70, 1.07);
  }
  if (p?.bestLapMs && p?.referenceLapMs && p.bestLapMs > 15_000 && p.referenceLapMs > 15_000) {
    const ratio = p.referenceLapMs / p.bestLapMs; // >1 means player beat reference pace
    return clamp(0.86 * ratio, 0.72, 1.06);
  }
  return 0.89;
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

function sanitizeCode(raw: unknown, fallbackName: string, used: Set<string>): string {
  const clean = String(raw ?? "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
  let code = clean.slice(0, 3);
  if (code.length < 3) {
    const parts = fallbackName.toUpperCase().replace(/[^A-Z ]/g, "").trim().split(/\s+/);
    const tail = parts[parts.length - 1] ?? "DRV";
    code = (tail + "XYZ").slice(0, 3);
  }
  let attempt = code;
  let n = 0;
  while (used.has(attempt) && n < 26) {
    attempt = code.slice(0, 2) + String.fromCharCode(65 + n++);
  }
  used.add(attempt);
  return attempt;
}

/** Deterministic zero-cost high-fidelity fallback grid generator. */
export function buildDeterministicGrid(
  req: AIGridRequest,
  budget: AIGridResponse["budget"],
): AIGridResponse {
  const rivalCount = Math.round(clamp((req.gridSize ?? 6) - 1, 3, 7));
  const baseSkill = baseSkillForMode(req);
  const aggPreset = req.aggressionPreset ?? "realistic";
  // Seeded shuffle offset from trackHash so grids feel fresh per circuit
  let hashSeed = 0x811c9dc5;
  const hStr = String(req.trackHash ?? "apex-circuit");
  for (let i = 0; i < hStr.length; i++) {
    hashSeed ^= hStr.charCodeAt(i);
    hashSeed = Math.imul(hashSeed, 0x01000193) >>> 0;
  }
  const rot = hashSeed % LIVERY_PALETTE.length;
  const usedCodes = new Set<string>();
  const rivals: AIDriverProfile[] = [];

  for (let i = 0; i < rivalCount; i++) {
    const p = LIVERY_PALETTE[(rot + i) % LIVERY_PALETTE.length];
    // Spread skill realistically across the grid: frontrunners slightly quicker, midfield tight, tail close behind
    const rankFrac = rivalCount > 1 ? i / (rivalCount - 1) : 0.5; // 0 = fastest rival, 1 = slowest rival
    const spread = (0.5 - rankFrac) * 0.085; // ±4.25% spread around baseSkill
    const skill = clamp(baseSkill + spread, 0.62, 1.08);
    const agg = aggressionScale(aggPreset, p.agg);
    const caution = cautionScale(aggPreset, req.skillMode, p.caution);
    const awareness = clamp(p.awareness + (skill - 0.85) * 0.18, 0.72, 0.98);
    const opt = clamp(p.opt * (0.88 + 0.14 * (skill - 0.7)), 0.25, 0.96);
    const wetSkill = clamp(skill + (p.sm - 0.72) * 0.14, 0.64, 1.06);

    rivals.push({
      id: `ai-${i + 1}`,
      name: p.defaultDriver,
      code: sanitizeCode(p.code, p.defaultDriver, usedCodes),
      number: p.number,
      team: p.team,
      colorHex: p.colorHex,
      accentHex: p.accentHex,
      helmetHex: p.helmetHex,
      skill: +skill.toFixed(3),
      aggression: +agg.toFixed(3),
      caution: +caution.toFixed(3),
      awareness: +awareness.toFixed(3),
      optimism: +opt.toFixed(3),
      smoothness: +p.sm.toFixed(3),
      consistency: +clamp(0.70 + p.sm * 0.24, 0.55, 0.97).toFixed(3),
      defensiveBias: +aggressionScale(aggPreset, p.def).toFixed(3),
      draftingAffinity: +p.draft.toFixed(3),
      wetSkill: +wetSkill.toFixed(3),
      style: p.style,
      bio: p.bio,
    });
  }

  rivals.sort((a, b) => b.skill - a.skill);
  const trackLabel = sanitizeDriverName(req.trackName ?? "this circuit", { fallbackAnon: false }) || "this circuit";
  const wetNote = req.wet ? "Wet asphalt elevates smooth trail-brakers and punishes late lunges." : "Slipstream tow down the main straight sets up prime braking-zone passes.";
  const modeNote = (req.skillMode ?? "adaptive") === "adaptive"
    ? "Adaptive pace telemetry active: the pack will calibrate cleanly to your real cornering speed without artificial rubber-banding."
    : `Fixed ${(req.skillMode ?? "club").toUpperCase()} grid benchmark locked across ${rivalCount + 1} cars.`;

  return {
    source: "deterministic-fallback",
    model: "apex-deterministic-strategist-v1",
    trackBrief: `${trackLabel}: ${wetNote}`,
    raceEngineerIntro: modeNote,
    rivals,
    budget,
  };
}

/** Deterministic zero-cost post-lap adaptive skill & tactical adjustment solver. */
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
  if (lateRace && req.playerPos === 1) {
    radioMessage = "Last lap now — keep it tidy on entry, don't give them a tow down the straight. Bring it home!";
  } else if (lateRace && req.playerPos <= 3) {
    radioMessage = `You're P${req.playerPos} with ${Math.max(1, req.totalLaps - req.lap)} to go — get a mega exit onto the main straight and use the slipstream.`;
  } else if (targetSkillDelta > 0.01) {
    radioMessage = "Cracking pace on that last lap — the guys around you are pushing harder now, so stay sharp.";
  } else if (targetSkillDelta < -0.01) {
    radioMessage = "Nice and smooth on the exits — the pack's settling down, you can reel them back in here.";
  } else if (req.contactCount > 0) {
    radioMessage = "Let's keep it clean wheel-to-wheel — the pack's giving a bit more room, look after the front wing.";
  } else {
    radioMessage = `Good lap ${req.lap} of ${req.totalLaps} — focus on your slow-corner exits and set up the pass down the straight.`;
  }

  return {
    source: "deterministic-fallback",
    model: "apex-deterministic-strategist-v1",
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
  properties: {
    trackBrief: { type: "string" },
    raceEngineerIntro: { type: "string" },
    rivals: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          code: { type: "string" },
          team: { type: "string" },
          skillOffset: { type: "number" },
          aggression: { type: "number" },
          caution: { type: "number" },
          awareness: { type: "number" },
          optimism: { type: "number" },
          smoothness: { type: "number" },
          defensiveBias: { type: "number" },
          draftingAffinity: { type: "number" },
          style: { type: "string", enum: ["clean", "opportunistic", "late_braker", "defensive", "charger"] },
          bio: { type: "string" },
        },
        required: ["name", "code", "skillOffset", "aggression", "optimism", "smoothness", "style", "bio"],
      },
    },
  },
  required: ["trackBrief", "raceEngineerIntro", "rivals"],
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

/** Generate a realistic, personality-diverse AI grid via Cloudflare Workers AI (free-tier guarded + KV cached). */
export async function generateAIGrid(
  req: AIGridRequest,
  deps: { ai?: WorkersAIBinding; kv?: KVNamespace; ledger: LedgerClient | null },
  nowMs = Date.now(),
): Promise<AIGridResponse> {
  const rivalCount = Math.round(clamp((req.gridSize ?? 6) - 1, 3, 7));
  const baseSkill = baseSkillForMode(req);
  const aggPreset: AggressionPreset =
    req.aggressionPreset === "clean" ||
    req.aggressionPreset === "balanced" ||
    req.aggressionPreset === "aggressive"
      ? req.aggressionPreset
      : "realistic";

  // Quantized KV cache key so standard presets reuse Workers AI rosters at 0 Neurons!
  const skillBand = Math.round(baseSkill * 25); // 4% buckets
  const cacheSig = await sha256Hex(
    `grid-v3|${req.trackHash ?? "default"}|${rivalCount}|${req.skillMode ?? "adaptive"}|${skillBand}|${aggPreset}|${req.wet ? 1 : 0}`,
  );
  const cacheKey = `ai_grid_v2:${cacheSig.slice(0, 24)}`;

  if (deps.kv) {
    try {
      const cached = (await deps.kv.get(cacheKey, "json")) as AIGridResponse | null;
      if (cached && Array.isArray(cached.rivals) && cached.rivals.length === rivalCount) {
        const status = await getAiSystemStatus(deps.ai, deps.ledger, nowMs);
        return {
          ...cached,
          source: "cloudflare-kv-cache",
          budget: status.budget,
        };
      }
    } catch {
      /* cache miss */
    }
  }

  const fallbackStatus = await getAiSystemStatus(deps.ai, deps.ledger, nowMs);
  if (!deps.ai) {
    return buildDeterministicGrid(req, fallbackStatus.budget);
  }

  const reservation = await reserveBudget(deps.ledger, AI_GRID_RESERVE_NEURONS, nowMs);
  if (!reservation.allowed) {
    return buildDeterministicGrid(req, reservation.budget);
  }

  const baseline = buildDeterministicGrid(req, reservation.budget);
  // The answer is cached and served to everyone, so no free text from the request goes into the prompt
  const prompt = [
    `Create ${rivalCount} realistic, self-preserving open-wheel Formula AI rival drivers for a motorsport race on a closed circuit (${Math.round(clamp(Number(req.circuitLengthM ?? 3000) || 3000, 500, 20_000))}m, ${Math.round(clamp(Number(req.circuitTurns ?? 12) || 12, 1, 60))} turns, ${req.wet ? "WET" : "DRY"}).`,
    `Mode: ${req.skillMode ?? "adaptive"} (base pace ${baseSkill.toFixed(2)}), aggression setting: ${aggPreset}.`,
    req.playerProfile?.bestLapMs
      ? `Human best lap: ${(req.playerProfile.bestLapMs / 1000).toFixed(2)}s, gearbox: ${req.playerProfile.preferredTransmission === "manual" ? "manual" : "auto"}.`
      : `Human telemetry: first session on this grid.`,
    `Give each driver a realistic international name (no copyrighted F1 names), 3-letter code, motorsport team, skillOffset in [-0.045,0.045], realistic open-wheel aggression in [0.22,0.65], high self-preservation caution in [0.72,0.96], awareness in [0.78,0.98], optimism/smoothness/defensiveBias/draftingAffinity in [0.25,0.94], style, and a short 6-word bio emphasizing clean racecraft. Keep trackBrief and raceEngineerIntro under 14 words each.`,
  ].join(" ");

  try {
    const raw = await deps.ai.run(AI_PRIMARY_MODEL, {
      messages: [
        {
          role: "system",
          content:
            "You are an FIA motorsport race director designing realistic, self-preserving open-wheel AI drivers inspired by iRacing A-license Safety Rating and GT Sophy. Real open-wheel drivers prioritize survival, avoiding rear-end contact, never divebombing the vortex of danger, and leaving clean side-by-side daylight. Output valid JSON strictly matching the schema.",
        },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_schema", json_schema: GRID_JSON_SCHEMA },
      max_tokens: 1150,
      temperature: 0.65,
    });

    const parsed = parseJsonFromAiOutput(raw);
    const llmRivals = Array.isArray(parsed?.rivals) ? parsed.rivals : [];
    if (llmRivals.length === 0) {
      return baseline;
    }

    const usedCodes = new Set<string>();
    const merged: AIDriverProfile[] = baseline.rivals.map((base, idx) => {
      const cand = (llmRivals[idx] && typeof llmRivals[idx] === "object"
        ? llmRivals[idx]
        : {}) as Record<string, unknown>;
      const cleanName = sanitizeDriverName(String(cand.name ?? ""), { fallbackAnon: false }) || base.name;
      const cleanTeam = sanitizeDriverName(String(cand.team ?? ""), { fallbackAnon: false }) || base.team;
      const cleanBio = String(cand.bio ?? base.bio)
        .replace(/[\r\n\t]+/g, " ")
        .trim()
        .slice(0, 140) || base.bio;
      const styleRaw = String(cand.style ?? base.style) as RacecraftStyle;
      const style: RacecraftStyle = VALID_STYLES.has(styleRaw) ? styleRaw : base.style;
      const skillOffset = clamp(Number(cand.skillOffset), -0.048, 0.048);
      const skill = clamp(baseSkill + (Number.isFinite(Number(cand.skillOffset)) ? skillOffset : (base.skill - baseSkill)), 0.62, 1.08);
      const rawAgg = Number.isFinite(Number(cand.aggression)) ? Number(cand.aggression) : base.aggression;
      const rawCaution = Number.isFinite(Number(cand.caution)) ? Number(cand.caution) : base.caution;
      const rawAwareness = Number.isFinite(Number(cand.awareness)) ? Number(cand.awareness) : base.awareness;
      const rawOpt = Number.isFinite(Number(cand.optimism)) ? Number(cand.optimism) : base.optimism;
      const rawSm = Number.isFinite(Number(cand.smoothness)) ? Number(cand.smoothness) : base.smoothness;
      const rawDef = Number.isFinite(Number(cand.defensiveBias)) ? Number(cand.defensiveBias) : base.defensiveBias;
      const rawDraft = Number.isFinite(Number(cand.draftingAffinity)) ? Number(cand.draftingAffinity) : base.draftingAffinity;

      const sm = clamp(rawSm, 0.25, 0.96);
      const boundedAgg = clamp(rawAgg, 0.16, 0.72);
      return {
        ...base,
        name: cleanName,
        code: sanitizeCode(cand.code, cleanName, usedCodes),
        team: cleanTeam,
        skill: +skill.toFixed(3),
        aggression: +aggressionScale(aggPreset, boundedAgg).toFixed(3),
        caution: +cautionScale(aggPreset, req.skillMode, clamp(rawCaution, 0.55, 0.96)).toFixed(3),
        awareness: +clamp(rawAwareness, 0.72, 0.98).toFixed(3),
        optimism: +clamp(rawOpt, 0.22, 0.96).toFixed(3),
        smoothness: +sm.toFixed(3),
        consistency: +clamp(0.68 + sm * 0.26, 0.52, 0.97).toFixed(3),
        defensiveBias: +aggressionScale(aggPreset, clamp(rawDef, 0.12, 0.88)).toFixed(3),
        draftingAffinity: +clamp(rawDraft, 0.25, 0.96).toFixed(3),
        wetSkill: +clamp(skill + (sm - 0.72) * 0.14, 0.64, 1.06).toFixed(3),
        style,
        bio: cleanBio,
      };
    });

    merged.sort((a, b) => b.skill - a.skill);
    const trackBrief = String(parsed?.trackBrief ?? baseline.trackBrief).replace(/[\r\n]+/g, " ").trim().slice(0, 180) || baseline.trackBrief;
    const raceEngineerIntro = String(parsed?.raceEngineerIntro ?? baseline.raceEngineerIntro).replace(/[\r\n]+/g, " ").trim().slice(0, 180) || baseline.raceEngineerIntro;

    const result: AIGridResponse = {
      source: "cloudflare-workers-ai",
      model: AI_PRIMARY_MODEL,
      trackBrief,
      raceEngineerIntro,
      rivals: merged,
      budget: reservation.budget,
    };

    if (deps.kv) {
      deps.kv.put(cacheKey, JSON.stringify(result), { expirationTtl: 6 * 3600 }).catch(() => {});
    }
    return result;
  } catch {
    return baseline;
  }
}

/** Adaptive post-lap race engineer & rival tactical adjustment via Cloudflare Workers AI (free-tier guarded). */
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
    `Recommend smooth rubber-band-free targetSkillDelta in [-0.036, 0.036] (0 if not adaptive), aggressionShift in [-0.08, 0.08], a natural conversational 1-sentence British F1 race engineer radioMessage (warm, helpful, human — never stiff or robotic), and per-rival tactics.`,
  ].join(" ");

  try {
    const raw = await deps.ai.run(AI_PRIMARY_MODEL, {
      messages: [
        {
          role: "system",
          content:
            "You are an expert FIA motorsport race engineer and iRacing/GT-Sophy adaptive AI strategist. Prioritize clean wheel-to-wheel self-preservation, avoiding contact when contacts > 0, and adjusting rival pace realistically without fake rubber-banding. Output strict JSON matching the schema.",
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
    const radioMessage =
      String(parsed.radioMessage ?? baseline.radioMessage)
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(0, 150) || baseline.radioMessage;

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
