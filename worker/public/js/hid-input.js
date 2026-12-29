// Raw-HID input sources (WebHID) — the escape hatch for devices Chrome's
// Gamepad API enumerates but never delivers data for (Fanatec bases are a
// known case: axes frozen at 0), or doesn't enumerate at all (some pedals).
// We read HID input reports directly — the browser equivalent of the RawInput
// path desktop sims use — and expose each device as a virtual gamepad for the
// per-channel binder.
//
// Permissions persist per origin, so previously-added devices auto-reconnect
// on page load (input reading only — FFB stays behind its own button).

const sources = new Map(); // HIDDevice -> {axes: number[], reports, reportsSeen, lastReportTs, fields: Map, pad}
const _virtualPads = [];

/** Virtual-pad id for a device — the identity string bindings persist under
 *  (must stay in lockstep with what hidVirtualPads() reports). */
function padIdFor(device) {
  return `WebHID ${device.productName || `device ${device.vendorId?.toString(16)}`}`;
}

/** Walk the parsed HID report descriptor and locate every axis-like input
 *  field (Generic Desktop page, usages X..Dial, >= 8 bits). Returns
 *  Map<reportId, [{bit, size, min, max}]> with absolute bit offsets. */
export function buildAxisMap(device) {
  const maps = new Map();
  for (const col of device.collections ?? []) {
    for (const rep of col.inputReports ?? []) {
      let bit = 0;
      const fields = [];
      for (const item of rep.items ?? []) {
        const size = item.reportSize ?? 0;
        const count = item.reportCount ?? 0;
        const usages = item.usages ?? [];
        for (let k = 0; k < count; k++) {
          const usage = usages[k] ?? (item.isRange ? (item.usageMinimum ?? 0) + k : undefined);
          if (usage !== undefined && size >= 8 && fields.length < 24) {
            const page = usage >>> 16;
            const id = usage & 0xffff;
            const max = item.logicalMaximum ?? 2 ** size - 1;
            const min = item.logicalMinimum ?? 0;
            // Axis heuristic, deliberately generous — sim hardware scatters its
            // axes across pages: Generic Desktop X..Slider, Simulation Controls
            // (Steering 0xC8, Accel 0xC4, Brake 0xC5, Clutch 0xC6, Throttle
            // 0xBB...), and Fanatec loves vendor-defined pages. Anything >= 8
            // bits with a real analog span qualifies, except Button-page
            // fields. Dead extra axes are harmless — the binder picks whatever
            // MOVES.
            const genericAxis = page === 0x01 && id >= 0x30 && id <= 0x38;
            const simAxis = page === 0x02 && id >= 0xb0 && id <= 0xd0;
            const analogSpan = page !== 0x09 && max - min >= 255;
            if (genericAxis || simAxis || analogSpan) {
              fields.push({ bit, size, min, max, usage });
            }
          }
          bit += size;
        }
      }
      if (fields.length) maps.set(rep.reportId ?? 0, fields);
    }
  }
  return maps;
}

/** Little-endian bit-field extraction from a HID report payload. */
export function readBits(dv, bitOffset, size, signed) {
  const start = bitOffset >> 3;
  const shift = bitOffset & 7;
  const nBytes = Math.min(Math.ceil((size + shift) / 8), Math.max(0, dv.byteLength - start));
  let acc = 0;
  for (let b = 0; b < nBytes; b++) acc += dv.getUint8(start + b) * 2 ** (8 * b);
  let value = Math.floor(acc / 2 ** shift) % 2 ** size;
  if (signed && value >= 2 ** (size - 1)) value -= 2 ** size;
  return value;
}

/** Open (if needed) and start decoding a device. Idempotent per device. */
export async function registerHidDevice(device, { allowMock = false } = {}) {
  if (!allowMock && typeof globalThis.HIDDevice === "function" && !(device instanceof globalThis.HIDDevice)) {
    throw new TypeError("expected HIDDevice");
  }
  if (!device.opened) await device.open();
  if (sources.has(device)) {
    const cached = sources.get(device);
    // Re-registering a base after a disconnect must never resurrect a held
    // throttle or shift paddle before the first fresh input report.
    cached._axesFilled.fill(null);
    cached.axes = cached._axesEmpty;
    cached.axesByReport.clear();
    cached.reports.clear();
    for (const meta of cached._reportMeta.values()) meta.values.fill(null);
    cached.lastReportTs = 0;
    if (device.productName !== cached._productName) {
      cached._productName = device.productName;
      cached.padId = padIdFor(device);
    }
    cached.pad.id = cached.padId;
    cached.pad.axes = cached.axes;
    cached.pad.connected = device.opened;
    cached.pad.timestamp = 0;
    return cached;
  }
  const fields = buildAxisMap(device);
  // Pre-sort report IDs and pre-allocate fixed axis/report tables ONCE at
  // registration so 1000 Hz oninputreport mutates in-place with 0 B/s GC.
  const sortedReportIds = [...fields.keys()].sort((a, b) => a - b);
  const reportMeta = new Map(); // reportId -> { fields, offset, values }
  let totalAxes = 0;
  for (let i = 0; i < sortedReportIds.length; i++) {
    const rid = sortedReportIds[i];
    const fs = fields.get(rid);
    reportMeta.set(rid, {
      fields: fs,
      offset: totalAxes,
      values: new Array(fs.length).fill(null),
    });
    totalAxes += fs.length;
  }
  const axesEmpty = [];
  const axesFilled = new Array(totalAxes).fill(null);
  const padId = padIdFor(device);
  const src = {
    axes: axesEmpty,
    _axesEmpty: axesEmpty,
    _axesFilled: axesFilled,
    _reportMeta: reportMeta,
    _rawBufPool: new Map(), // reportId -> reusable Uint8Array mutated in-place
    _productName: device.productName,
    padId,
    axesByReport: new Map(),
    reports: new Map(), // reportId -> latest raw payload bytes (reusable Uint8Array)
    reportsSeen: 0,
    lastReportTs: 0,
    fields,
    lastRaw: "",
    pad: {
      id: padId,
      index: 100,
      axes: axesEmpty,
      buttons: [],
      mapping: "",
      connected: device.opened,
      timestamp: 0,
    },
  };
  sources.set(device, src);
  device.addEventListener("inputreport", (e) => {
    if (e.isTrusted === false) return;
    src.reportsSeen++;
    const ts = Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : performance.now();
    src.lastReportTs = ts;
    src.pad.timestamp = ts;
    // Latest raw payload is copied into a preallocated per-report Uint8Array
    // (0 allocations per 1000 Hz report) for shifter-button reads and capture.
    const data = e.data;
    const rid = e.reportId;
    const len = data.byteLength;
    let bytes = src._rawBufPool.get(rid);
    if (!bytes || bytes.length !== len) {
      bytes = new Uint8Array(len);
      src._rawBufPool.set(rid, bytes);
    }
    for (let i = 0; i < len; i++) bytes[i] = data.getUint8(i);
    if (src.reports.get(rid) !== bytes) src.reports.set(rid, bytes);
    if (buttonCapture) captureTick(device, rid, bytes);
    const meta = src._reportMeta.get(rid);
    if (!meta) {
      // Unknown report id — keep a hex peek for undiagnosed descriptors without
      // spamming string allocations at 1000 Hz on known wheel bases.
      if (!src.fields.size && (!src.lastRaw || src.reportsSeen <= 4)) {
        const peekLen = Math.min(12, len);
        let hex = `r${rid}:`;
        for (let i = 0; i < peekLen; i++) {
          const b = bytes[i];
          hex += (b < 16 ? "0" : "") + b.toString(16);
        }
        src.lastRaw = hex;
      }
      return;
    }
    // Mutate pre-allocated merged axis array in-place (stable indices across
    // out-of-order / on-change reports, live sub-millisecond reads in 400 Hz sim).
    const fs = meta.fields;
    const offset = meta.offset;
    const vals = meta.values;
    const outAxes = src._axesFilled;
    if (src.axes !== outAxes) {
      src.axes = outAxes;
      src.pad.axes = outAxes;
    }
    for (let i = 0; i < fs.length; i++) {
      const f = fs[i];
      const raw = readBits(data, f.bit, f.size, f.min < 0);
      const span = f.max - f.min;
      const val = span > 0 ? ((raw - f.min) / span) * 2 - 1 : 0;
      outAxes[offset + i] = val;
      vals[i] = val;
    }
    if (src.axesByReport.get(rid) !== vals) src.axesByReport.set(rid, vals);
  });
  return src;
}

// ---------------------------------------------------------------- buttons
// Wheel shifter paddles/levers are HID *buttons* — single bits somewhere in a
// report payload. The capture flow reuses the axis detector's two-phase
// pattern (input.js): a quiet phase blacklists self-toggling bits (axis
// bytes, counters), then the first RISING bit among quiet bits wins. The
// binding is (device id, report id, byte, bit) — persisted by the caller in
// the same calibration blob as the axes.

let buttonCapture = null; // {onBound, t0, baselines: Map<key,bytes>, noisy: Set}

/** Start watching all merged HID report bytes for a rising bit. Returns false
 *  when no raw-HID device is registered. onBound({id, reportId, byte, bit})
 *  fires once, from the winning device's inputreport event. */
export function startButtonCapture(onBound) {
  if (![...sources.keys()].some(device => device.opened)) return false;
  buttonCapture = { onBound, t0: performance.now(), baselines: new Map(), noisy: new Set() };
  // Seed baselines from the latest snapshot of every report already seen —
  // devices that only report on change would otherwise self-baseline on the
  // button press itself and the press would vanish into the baseline.
  for (const [device, src] of sources) {
    if (!device.opened) continue;
    for (const [rid, bytes] of src.reports) {
      buttonCapture.baselines.set(`${src.padId}\x00${rid}`, bytes.slice());
    }
  }
  return true;
}

/** Abort an in-flight capture. Returns true if one was active (lets a timeout
 *  distinguish "expired" from "already bound"). */
export function cancelButtonCapture() {
  const was = buttonCapture !== null;
  buttonCapture = null;
  return was;
}

function captureTick(device, reportId, bytes) {
  const cap = buttonCapture;
  const key = `${padIdFor(device)}\x00${reportId}`;
  const base = cap.baselines.get(key);
  if (!base) {
    cap.baselines.set(key, bytes.slice()); // first sight of this report — snapshot baseline
    return;
  }
  const elapsed = performance.now() - cap.t0;
  const n = Math.min(base.length, bytes.length);
  for (let byte = 0; byte < n; byte++) {
    const diff = base[byte] ^ bytes[byte];
    if (!diff) continue;
    for (let bit = 0; bit < 8; bit++) {
      if (!((diff >> bit) & 1)) continue;
      const bitKey = `${key}:${byte}:${bit}`;
      if (elapsed < 700) {
        cap.noisy.add(bitKey); // moved while "hold still" — axis/counter noise
        continue;
      }
      if (cap.noisy.has(bitKey)) continue;
      if (((bytes[byte] >> bit) & 1) === 0) continue; // falling edge — want rising
      buttonCapture = null;
      cap.onBound({ id: padIdFor(device), reportId, byte, bit });
      return;
    }
  }
}

/** True while held. The direction guard passes null for a missing
 *  report so it can distinguish a disconnect from a button release. */
export function readReportBit(binding, unavailable = false) {
  if (!binding) return false;
  for (const [device, src] of sources) {
    if (!device.opened) continue;
    if (device.productName !== src._productName) {
      src._productName = device.productName;
      src.padId = padIdFor(device);
    }
    if (src.padId !== binding.id) continue;
    const bytes = src.reports.get(binding.reportId);
    return bytes && binding.byte < bytes.length ? ((bytes[binding.byte] >> binding.bit) & 1) === 1 : unavailable;
  }
  return unavailable;
}

/** Show the browser device picker (must be called from a user gesture). */
export async function addHidDevices() {
  const devices = await navigator.hid.requestDevice({ filters: [] });
  for (const d of devices) await registerHidDevice(d);
  return devices.length;
}

/** Reopen every previously-granted device (call once at startup). */
export async function autoReconnectHid() {
  try {
    const devices = await navigator.hid.getDevices();
    for (const d of devices) await registerHidDevice(d).catch(() => {});
    return devices.length;
  } catch {
    return 0;
  }
}

/** Gamepad-shaped views for the input binder (preallocated per device — zero allocations per tick). */
export function hidVirtualPads() {
  let i = 0;
  _virtualPads.length = 0;
  for (const [device, src] of sources) {
    if (device.productName !== src._productName) {
      src._productName = device.productName;
      src.padId = padIdFor(device);
    }
    const pad = src.pad;
    pad.id = src.padId;
    pad.index = 100 + i++;
    pad.axes = src.axes;
    pad.connected = device.opened;
    pad.timestamp = src.lastReportTs ?? 0;
    _virtualPads.push(pad);
  }
  return _virtualPads;
}

/** Full state dump for remote diagnostics (the panel's "send diagnostics"). */
export function hidDump() {
  return [...sources.entries()].map(([d, s]) => ({
    product: d.productName,
    vendorId: d.vendorId,
    productId: d.productId,
    opened: d.opened,
    reportsSeen: s.reportsSeen,
    lastRaw: s.lastRaw,
    fields: [...s.fields.entries()].map(([rid, fs]) => ({
      reportId: rid,
      axes: fs.map((f) => ({
        usage: `0x${(f.usage ?? 0).toString(16)}`,
        bit: f.bit,
        size: f.size,
        min: f.min,
        max: f.max,
      })),
    })),
    axesByReport: [...s.axesByReport.entries()].map(([rid, vals]) => ({
      reportId: rid,
      values: vals.map((v) => +v.toFixed(3)),
    })),
  }));
}

/** Health summary for the setup panel — live axis values make problems
 *  self-evident: 0 reports = no data flow; 0 axes = descriptor not understood
 *  (lastRaw hex shown for diagnosis); values frozen = wrong fields. */
export function hidDiagnostics() {
  if (!sources.size) return null;
  return [...sources.entries()]
    .map(([d, s]) => {
      const vals = s.axes.length
        ? ` [${s.axes.slice(0, 10).map((a) => a?.toFixed(2) ?? "—").join(",")}]`
        : s.lastRaw
          ? ` raw ${s.lastRaw}`
          : "";
      const total = [...s.fields.values()].reduce((n, f) => n + f.length, 0);
      return `${(d.productName || "device").slice(0, 22)}: ${total} axes, ${s.reportsSeen} reports${vals}`;
    })
    .join(" — ");
}
