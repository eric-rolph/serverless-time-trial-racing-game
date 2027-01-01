// The sets of tyres a driver has for a long race under Grand Prix rules.
//
// A weekend has 2 sets of hard tyres, 3 of medium, 8 of soft, 5 intermediate and 2 wet ones. Practice and qualifying
// take the softs but one, and a medium. What is left goes into the race: the set he starts on is one of these.
// A set that comes off goes back on the shelf as it is, and can go on again, with its wear. So there is always one.
//
// The wear of the player's tyres lives in the simulation, which only knows new sets. readSet and writeSet keep the
// few numbers of the four tyres aside and put them back. They are found by what the simulation reports about them.

export const RACE_SETS = Object.freeze({ S: 1, M: 2, H: 2, W: 5 });
const SPENT = 0.97, LAST_RESORT = 0.9;

/** What stands on the shelf once the set of this kind is on the car. */
export function newShelf(start) {
  const out = [];
  for (const kind of Object.keys(RACE_SETS)) for (let n = RACE_SETS[kind] - (kind === start ? 1 : 0); n > 0; n--) out.push({ kind, wear: 0 });
  return out;
}
const least = (shelf, kind) => {
  let best = -1;
  for (let i = 0; i < shelf.length; i++) if ((!kind || shelf[i].kind === kind) && (best < 0 || shelf[i].wear < shelf[best].wear)) best = i;
  return best;
};
/** New sets of every kind. */
export function newSets(shelf) {
  const out = { S: 0, M: 0, H: 0, W: 0 };
  for (const s of shelf) if (!s.wear) out[s.kind]++;
  return out;
}
export const hasKind = (shelf, kind) => least(shelf, kind) >= 0;
/** The least worn kind that is there: for a driver whose choice has gone. */
export const leftKind = (shelf, wet) => {
  const dry = shelf.filter((s) => (s.kind === "W") === wet), i = least(dry);
  return i < 0 ? "" : dry[i].kind;
};

/**
 * Takes the best set of this kind and puts the old one, { kind, wear, state }, on the shelf. A kind that has gone is
 * replaced by the least worn set there is, and when nothing at all is left the old one has to do once more.
 */
export function swapSets(shelf, kind, old) {
  let i = least(shelf, kind);
  if (i < 0) i = least(shelf, leftKind(shelf, kind === "W") || " ");
  const [got] = i < 0 ? [{ kind: old.kind, wear: Math.min(old.wear, LAST_RESORT), state: null }] : shelf.splice(i, 1);
  if (i >= 0 && old && old.wear < SPENT) shelf.push(old);
  return got;
}

/** "2 new", "64 % left" or "none". */
export function shelfWords(shelf, kind) {
  const fresh = newSets(shelf)[kind], i = least(shelf, kind);
  return fresh ? `${fresh} new` : i < 0 ? "none" : `${Math.round(100 * (1 - shelf[i].wear))} % left`;
}

// ---------------------------------------------------------------- the player's tyres in the simulation
const TREAD_MM = 5, EACH = 12, ALL = [0, 1, 2, 3]; // of physics/src/tyre2_life.c: wear, grain and blister by zone, spot, ruin, power
const places = new WeakMap();               // simulation -> { life, wear: [4] }: where its tyres are, in floats
const worn = (sim) => ALL.map((w) => sim.tireWear(w));
const same = (a, b) => Math.abs(a - b) < 1e-6;
function isTyre(f, at, sim, w) {
  for (let z = 0; z < 3; z++) {
    if (!same(Math.min(1, Math.max(0, f[at + z] / TREAD_MM)), sim.tireLife(w, z)) || !same(f[at + 3 + z], sim.tireLife(w, 3 + z)) || !same(f[at + 6 + z], sim.tireLife(w, 6 + z))) return false;
  }
  return same(f[at + 9], sim.tireLife(w, 11)) && same(f[at + 10], sim.tireLife(w, 12));
}
/** Needs tyres that have been driven on: new ones look like any other zeros. */
function place(sim) {
  if (places.has(sim)) return places.get(sim);
  const f = new Float32Array(sim.e.memory.buffer), now = worn(sim), wear = [-1, -1, -1, -1], first = ALL.map((w) => sim.tireLife(w, 0));
  if (!now.every((x) => x > 0)) return null;
  let life = -1;
  for (let at = 0; at < f.length; at++) {
    const v = f[at];
    if (!(v > 0)) continue;
    for (const w of ALL) if (v === now[w] && wear[w] < 0) { // is this the number the simulation reports?
      f[at] = 0.123;
      if (same(sim.tireWear(w), 0.123)) wear[w] = at;
      f[at] = v;
    }
    // The four tyres lie one after the other, in an order of their own
    if (life < 0 && at + 4 * EACH <= f.length && first.some((x) => x > 0 && same(v / TREAD_MM, x)) && ALL.every((k) => ALL.some((w) => isTyre(f, at + EACH * k, sim, w)))) life = at;
  }
  if (wear.includes(-1)) return null;
  const found = { life, wear };
  places.set(sim, found);
  return found;
}
/** The set on the car: { kind, wear, state }. */
export function readSet(sim, kind) {
  const at = place(sim), wear = worn(sim);
  return { kind, wear: Math.max(...wear), state: at ? { wear, life: at.life < 0 ? null : new Float32Array(sim.e.memory.buffer, at.life * 4, 4 * EACH).slice() } : null };
}
/** Right after new tyres have been fitted: makes them this set. False when the simulation cannot. */
export function writeSet(sim, set) {
  if (!set?.wear) return true;
  const at = places.get(sim);
  if (!at) return false;
  const f = new Float32Array(sim.e.memory.buffer);
  ALL.forEach((w) => { f[at.wear[w]] = set.state?.wear[w] ?? set.wear; });
  if (at.life >= 0) {
    if (set.state?.life) f.set(set.state.life, at.life);
    else for (const w of ALL) f.fill(set.wear * TREAD_MM, at.life + EACH * w, at.life + EACH * w + 3);
  }
  return true;
}
