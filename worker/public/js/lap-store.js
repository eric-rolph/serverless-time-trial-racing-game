// Laps on this computer. A lap is 400 inputs a second, half a megabyte as text, and browsers keep about ten of those in
// localStorage. Here it is packed to a tenth and kept in IndexedDB; where that is missing, packed in localStorage.
import { setupBytes } from "./car-setup.js";

const DB = "sttr", STORES = ["laps", "packs", "outbox"];
const OPEN_MS = 4000; // some private windows never answer
const BEST = "sttr-best-", SECTORS = "sttr-sectors-";
const HEAD = 20, TICK = 8;
/** Setup, final hash and lap ticks behind the inputs: 12, 16 or 24 bytes by the version of the log. Unknown versions are refused. */
function tailBytes(bytes, why) {
  const setup = bytes.length < HEAD ? -1 : setupBytes(bytes[4] | bytes[5] << 8);
  if (setup < 0) throw new Error(why);
  return 12 + setup;
}
const RAW = 0, GZIP = 1;
export const KEEP_CIRCUITS = 60;
const KEEP_TRACES = 4; // a trace saves a second at the start and can always be made again

const circuitOf = (key) => key.replace(BEST, "").split("-", 1)[0];
const buildOf = (key) => key.slice(key.indexOf("-", BEST.length)).replace(/-wet$/, "");

// ---------------------------------------------------------------- packing
async function through(stream, bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

/** Differences from tick to tick, channel by channel and low bytes apart from high ones: held inputs become zeros. */
export async function packLog(log) {
  const TAIL = tailBytes(log, "Not a complete lap");
  const n = (log.length - HEAD - TAIL) / TICK;
  if (!Number.isInteger(n) || n < 0) throw new Error("Not a complete lap");
  const flat = new Uint8Array(log.length);
  flat.set(log.subarray(0, HEAD));
  flat.set(log.subarray(log.length - TAIL), HEAD);
  for (let c = 0; c < TICK / 2; c++) {
    const low = HEAD + TAIL + 2 * c * n, high = low + n;
    for (let i = 0, was = 0, at = HEAD + 2 * c; i < n; i++, at += TICK) {
      const now = log[at] | log[at + 1] << 8, d = now - was;
      flat[low + i] = d; flat[high + i] = d >> 8;
      was = now;
    }
  }
  const small = typeof CompressionStream === "undefined" ? null : await through(new CompressionStream("gzip"), flat);
  const body = small && small.length < flat.length ? small : flat, out = new Uint8Array(body.length + 1);
  out[0] = body === small ? GZIP : RAW;
  out.set(body, 1);
  return out;
}

export async function unpackLog(pack) {
  const flat = pack[0] === GZIP ? await through(new DecompressionStream("gzip"), pack.subarray(1)) : pack.subarray(1);
  const TAIL = tailBytes(flat, "Stored lap is damaged");
  const n = (flat.length - HEAD - TAIL) / TICK;
  if (!Number.isInteger(n) || n < 0) throw new Error("Stored lap is damaged");
  const log = new Uint8Array(flat.length);
  log.set(flat.subarray(0, HEAD));
  log.set(flat.subarray(HEAD, HEAD + TAIL), log.length - TAIL);
  for (let c = 0; c < TICK / 2; c++) {
    const low = HEAD + TAIL + 2 * c * n, high = low + n;
    for (let i = 0, was = 0, at = HEAD + 2 * c; i < n; i++, at += TICK) {
      was = was + (flat[low + i] | flat[high + i] << 8) & 0xffff;
      log[at] = was; log[at + 1] = was >> 8;
    }
  }
  return log;
}

export function toBase64(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(raw);
}
export const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// ---------------------------------------------------------------- database
let opened = null;
function database() {
  return opened ??= new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") throw new Error("No database in this browser");
    const timer = setTimeout(() => reject(new Error("The database does not answer")), OPEN_MS);
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => { for (const name of STORES) request.result.createObjectStore(name); };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      db.onversionchange = () => { db.close(); opened = null; }; // a newer page wants to change it
      db.onclose = () => { opened = null; };
      resolve(db);
    };
  });
}
/** For tests: the next call opens the database anew. */
export function forgetDatabase() { opened = null; migrating = null; }

/** One transaction. `work(transaction, answer)` may call answer(value); the promise resolves once all of it is on disk. */
export async function transact(stores, mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let value;
    t.oncomplete = () => resolve(value);
    t.onabort = t.onerror = () => reject(t.error ?? new Error("Storage refused"));
    work(t, (v) => { value = v; });
  });
}
const all = (store) => transact([store], "readonly", (t, answer) => {
  const out = [];
  t.objectStore(store).openCursor().onsuccess = (e) => {
    const row = e.target.result;
    if (!row) return answer(out);
    out.push({ key: row.key, ...row.value });
    row.continue();
  };
});

// ---------------------------------------------------------------- localStorage: older laps, and the fallback
function readText(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function oldKeys() {
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith(BEST)) keys.push(localStorage.key(i));
  } catch { /* blocked */ }
  return keys;
}

/** Every way a lap was ever written as text. Null when there is none or it is damaged. */
async function parseText(key, text) {
  try {
    const old = JSON.parse(text);
    if (!old || !Number.isInteger(old.lapTicks) || old.lapTicks < 1) return null;
    if (old.pack) return { lapTicks: old.lapTicks, log: await unpackLog(fromBase64(old.pack)), ...(old.unchecked ? { unchecked: true } : {}) };
    if (old.logB64) return { lapTicks: old.lapTicks, log: fromBase64(old.logB64) };
    // The first version kept only the inputs: no circuit, no final state to check against
    const ticks = fromBase64(old.ticksB64);
    if (ticks.length !== TICK * old.lapTicks) return null;
    const log = new Uint8Array(HEAD + ticks.length + 12), view = new DataView(log.buffer);
    log.set([0x53, 0x54, 0x4c, 0x47, 1, 0, 0x90, 1]);
    const hash = circuitOf(key);
    if (/^[0-9a-f]{16}$/.test(hash)) view.setBigUint64(8, BigInt("0x" + hash), true);
    view.setUint32(16, old.lapTicks, true);
    log.set(ticks, HEAD);
    view.setUint32(log.length - 4, old.lapTicks, true);
    return { lapTicks: old.lapTicks, log, unchecked: true };
  } catch { return null; }
}

/**
 * When localStorage is full, other laps make room: those no build can drive any more, then those of other circuits, and
 * only then this circuit's lap on the other surface. When even that is not enough, they all stay.
 */
function writeText(key, text) {
  const gone = [];
  for (;;) {
    try {
      localStorage.setItem(key, text);
      return;
    } catch (full) {
      const others = oldKeys().filter((k) => k !== key);
      if (!others.length) {
        for (const [k, v] of gone) try { localStorage.setItem(k, v); } catch { /* it was there a moment ago */ }
        throw full;
      }
      const old = others.find((k) => buildOf(k) !== buildOf(key)) ?? others.find((k) => circuitOf(k) !== circuitOf(key)) ?? others[0];
      for (const k of [old, old.replace(BEST, SECTORS)]) {
        const v = localStorage.getItem(k);
        if (v !== null) gone.push([k, v]);
        localStorage.removeItem(k);
      }
    }
  }
}

// ---------------------------------------------------------------- the store
/** What may go so that the newest circuits and every medal stay. `spare` stays whatever happens. */
export function surplus(laps, keep = KEEP_CIRCUITS, spare = null) {
  const newest = [...laps].sort((a, b) => b.savedAt - a.savedAt);
  const kept = new Set([...new Set(newest.map((lap) => circuitOf(lap.key)))].slice(0, keep));
  return newest.filter((lap) => !kept.has(circuitOf(lap.key)) && !lap.medal && lap.key !== spare).map((lap) => lap.key);
}

async function drop(keys) {
  if (!keys.length) return;
  await transact(["laps", "packs"], "readwrite", (t) => {
    for (const key of keys) for (const store of ["laps", "packs"]) t.objectStore(store).delete(key);
  });
  for (const key of keys) try { localStorage.removeItem(key.replace(BEST, SECTORS)); } catch { /* blocked */ }
}

async function tidy(spare) {
  const laps = await all("laps");
  await drop(surplus(laps, KEEP_CIRCUITS, spare));
  const traced = laps.filter((l) => l.traced).sort((a, b) => b.savedAt - a.savedAt).slice(KEEP_TRACES).map((l) => l.key);
  if (traced.length) await transact(["laps", "packs"], "readwrite", (t) => {
    for (const key of traced) {
      change(t.objectStore("packs"), key, (row) => { delete row.trace; });
      change(t.objectStore("laps"), key, (row) => { row.traced = false; });
    }
  });
}
function change(store, key, edit) {
  store.get(key).onsuccess = (e) => {
    const row = e.target.result;
    if (!row) return;
    edit(row);
    store.put(row, key);
  };
}

/** Write unless a faster lap is there already, perhaps from a second tab: read and write are one transaction. */
function write(key, lap, pack, meta) {
  return transact(["laps", "packs"], "readwrite", (t, answer) => {
    const laps = t.objectStore("laps");
    laps.get(key).onsuccess = (e) => {
      const was = e.target.result;
      if (was && was.lapTicks <= lap.lapTicks) return answer("slower");
      laps.put({
        ...was, savedAt: Date.now(), ...meta, lapTicks: lap.lapTicks, unchecked: Boolean(lap.unchecked), traced: Boolean(lap.trace),
      }, key);
      t.objectStore("packs").put({ pack, trace: lap.trace ?? null }, key);
      answer("saved");
    };
  });
}

let migrating = null, asked = false;

export const lapStore = {
  /** {lapTicks, log, trace, unchecked, ...what note() added} or null. */
  async get(key) {
    let found = null;
    try {
      found = await transact(["laps", "packs"], "readonly", (t, answer) => {
        const out = {};
        t.objectStore("laps").get(key).onsuccess = (e) => { out.lap = e.target.result; answer(out); };
        t.objectStore("packs").get(key).onsuccess = (e) => { out.pack = e.target.result; };
      });
    } catch { /* no database: the text is all there is */ }
    const text = readText(key), old = text ? await parseText(key, text) : null;
    if (found?.lap && found.pack && !(old && old.lapTicks < found.lap.lapTicks)) {
      try {
        return { ...found.lap, log: await unpackLog(found.pack.pack), trace: found.pack.trace };
      } catch { /* damaged: the older copy may still be good */ }
    }
    return old && { ...old, trace: null };
  },

  /** "saved", or "slower" when a faster lap is kept already. Throws when there is no room anywhere. */
  async put(key, lap, meta = {}) {
    const pack = lap.pack ?? await packLog(lap.log);
    for (let tries = 0; ; tries++) {
      try {
        const done = await write(key, lap, pack, meta);
        if (done === "saved") {
          void tidy(key).catch(() => {});
          if (!asked) { asked = true; void globalThis.navigator?.storage?.persist?.().catch?.(() => {}); }
        }
        return done;
      } catch (error) {
        // A full disk: the oldest laps without a medal go, a few at a time
        const spare = error?.name === "QuotaExceededError" && tries < 6 ? await this.list().catch(() => []) : [];
        const old = surplus(spare, 1, key).slice(-5);
        if (!old.length) break;
        await drop(old).catch(() => {});
      }
    }
    const text = JSON.stringify({ lapTicks: lap.lapTicks, pack: toBase64(pack), ...(lap.unchecked ? { unchecked: true } : {}) });
    const was = await parseText(key, readText(key));
    if (was && was.lapTicks <= lap.lapTicks) return "slower";
    writeText(key, text);
    return "saved";
  },

  /** Remember something about a lap that is stored: medal, name of the circuit, outline, rank. */
  async note(key, facts) {
    try { await transact(["laps"], "readwrite", (t) => change(t.objectStore("laps"), key, (row) => Object.assign(row, facts))); }
    catch { /* only a note */ }
  },

  /** Keep what was worked out about a lap, unless another lap has taken its place. */
  async addTrace(key, lapTicks, trace) {
    await transact(["laps", "packs"], "readwrite", (t) => {
      t.objectStore("laps").get(key).onsuccess = (e) => {
        const lap = e.target.result;
        if (lap?.lapTicks !== lapTicks) return;
        t.objectStore("laps").put({ ...lap, traced: true }, key);
        change(t.objectStore("packs"), key, (row) => { row.trace = trace; });
      };
    });
    await tidy(key);
  },

  /** Every circuit driven, newest first, without the laps themselves. */
  async list() {
    const laps = await all("laps").catch(() => []), known = new Set(laps.map((l) => l.key));
    for (const key of oldKeys()) {
      if (known.has(key)) continue;
      try { laps.push({ key, lapTicks: JSON.parse(readText(key)).lapTicks, savedAt: 0 }); } catch { /* damaged */ }
    }
    return laps.map((l) => ({ ...l, circuit: circuitOf(l.key), wet: l.key.endsWith("-wet"), ms: Math.round(l.lapTicks * 2.5) }))
      .sort((a, b) => b.savedAt - a.savedAt);
  },

  /** Move laps from localStorage. A lap is only deleted there once it has been read back here, bit for bit. */
  migrate() {
    return migrating ??= (async () => {
      let moved = 0;
      for (const key of oldKeys()) {
        const text = readText(key), old = await parseText(key, text);
        if (!old) continue; // damaged: leave it alone
        try {
          const pack = await packLog(old.log);
          await write(key, old, pack, { savedAt: 0 });
          const back = await transact(["laps", "packs"], "readonly", (t, answer) => {
            const out = {};
            t.objectStore("laps").get(key).onsuccess = (e) => { out.lap = e.target.result; answer(out); };
            t.objectStore("packs").get(key).onsuccess = (e) => { out.pack = e.target.result; };
          });
          const log = await unpackLog(back.pack.pack);
          const same = back.lap.lapTicks < old.lapTicks || log.length === old.log.length && log.every((b, i) => b === old.log[i]);
          if (!same || readText(key) !== text) continue;
          localStorage.removeItem(key);
          moved++;
        } catch { return moved; } // no database, or no room: everything stays where it is
      }
      return moved;
    })();
  },
};
