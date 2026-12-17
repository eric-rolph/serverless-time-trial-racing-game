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
    cached.axes = [];
    cached.axesByReport.clear();
    cached.reports.clear();
    cached.lastReportTs = 0;
    cached.pad.axes = cached.axes;
    cached.pad.connected = device.opened;
    cached.pad.timestamp = 0;
    return cached;
  }
  const axes = [];
  const src = {
    axes,
    axesByReport: new Map(),
    reports: new Map(), // reportId -> latest raw payload bytes (Uint8Array copy)
    reportsSeen: 0,
    lastReportTs: 0,
    fields: buildAxisMap(device),
    lastRaw: "",
    pad: {
      id: padIdFor(device),
      index: 100,
      axes,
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
    src.lastReportTs = Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : performance.now();
    // Latest raw payload is kept per report id: shifter-button bindings read
    // single bits out of here every tick, and the capture flow watches these
    // same merged bytes for a rising bit.
    const bytes = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength).slice();
    src.reports.set(e.reportId, bytes);
    if (buttonCapture) captureTick(device, e.reportId, bytes);
    const fields = src.fields.get(e.reportId);
    if (!fields) {
      // Unknown report id — keep a hex peek so the layout can be diagnosed.
      src.lastRaw = `r${e.reportId}:` + [...bytes.subarray(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
      return;
    }
    // Devices interleave several report types (buttons in one, axes split
    // across others) — merge per-report values into one stable array instead
    // of letting the latest report overwrite everything.
    src.axesByReport.set(
      e.reportId,
      fields.map((f) => {
        const raw = readBits(e.data, f.bit, f.size, f.min < 0);
        const span = f.max - f.min;
        return span > 0 ? ((raw - f.min) / span) * 2 - 1 : 0;
      }),
    );
    // Reserve stable indices even when reports arrive out of order or
    // a pedal only sends on change. Unknown axes must not act as presses.
    src.axes = [...src.fields.keys()].sort((a, b) => a - b)
      .flatMap(id => src.axesByReport.get(id) ?? Array(src.fields.get(id).length).fill(null));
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
    for (const [rid, bytes] of src.reports) buttonCapture.baselines.set(`${padIdFor(device)}\x00${rid}`, bytes);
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
    cap.baselines.set(key, bytes); // first sight of this report — baseline it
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

/** Current state of a bound shifter button: true while held. Bindings feed
 *  the same input flags path as keyboard/gamepad shift bits. */
export function readReportBit(binding) {
  if (!binding) return false;
  for (const [device, src] of sources) {
    if (!device.opened || padIdFor(device) !== binding.id) continue;
    const bytes = src.reports.get(binding.reportId);
    return bytes && binding.byte < bytes.length ? ((bytes[binding.byte] >> binding.bit) & 1) === 1 : false;
  }
  return false;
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
    const pad = src.pad;
    pad.id = padIdFor(device);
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
