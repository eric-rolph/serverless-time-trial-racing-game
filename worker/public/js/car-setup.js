// One format shared by the grid, ghosts, Worker and offline referee.
// LAPLOG 2 retains the 20-byte header and tick offsets. Four bytes directly
// before the hash are three signed detents and one reserved zero.
export const STOCK = Object.freeze({ wing: 0, bias: 0, gearing: 0 });
export const LIMITS = Object.freeze({ wing: 3, bias: 4, gearing: 3 });

export function validSetup(value) {
  return !!value && Object.entries(LIMITS).every(([k, limit]) =>
    Number.isInteger(value[k]) && Math.abs(value[k]) <= limit);
}

export function writeSetup(view, offset, setup) {
  if (!validSetup(setup)) throw new RangeError("Invalid car setup");
  view.setInt8(offset, setup.wing);
  view.setInt8(offset + 1, setup.bias);
  view.setInt8(offset + 2, setup.gearing);
  view.setUint8(offset + 3, 0);
}

export function readSetup(view, offset) {
  const setup = { wing: view.getInt8(offset), bias: view.getInt8(offset + 1), gearing: view.getInt8(offset + 2) };
  if (!validSetup(setup) || view.getUint8(offset + 3)) throw new RangeError("Invalid car setup");
  return setup;
}

// LAPLOG 3 (CONTRACTS section 3): twelve signed bytes before the hash. The first
// three are the setup above. Then the two tyre pressures, in steps of 0.05 bar
// above the circuit's minimum starting pressure, which is the lowest a car may
// run, as in the sport (the kernel refuses them off stock on a track without its tyre),
// and the six settings the driver can also change
// from the wheel while driving. One reserved zero.
export const FIELDS3 = Object.freeze(["wing", "bias", "gearing", "pressureFront", "pressureRear",
  "migration", "diffEntry", "diffMid", "diffExit", "recovery", "deploy"]);
export const LIMITS3 = Object.freeze({ wing: 3, bias: 4, gearing: 3, pressureFront: 8, pressureRear: 8,
  migration: 3, diffEntry: 3, diffMid: 3, diffExit: 3, recovery: 3, deploy: 2 });
/** Fields that do not go below stock: a pressure below the minimum is against the rules. */
export const LOWEST3 = Object.freeze({ pressureFront: 0, pressureRear: 0 });
export const STOCK3 = Object.freeze(Object.fromEntries(FIELDS3.map(k => [k, 0])));

/** A setup of LAPLOG 3 has the fields of the wheel; one of LAPLOG 2 has not. */
export const isSetup3 = value => !!value && typeof value === "object" && "migration" in value;

export function validSetup3(value) {
  return isSetup3(value) && FIELDS3.every(k => Number.isInteger(value[k]) && value[k] <= LIMITS3[k] && value[k] >= (LOWEST3[k] ?? -LIMITS3[k]));
}

export function writeSetup3(view, offset, setup) {
  if (!validSetup3(setup)) throw new RangeError("Invalid car setup");
  FIELDS3.forEach((k, i) => view.setInt8(offset + i, setup[k]));
  view.setUint8(offset + 11, 0);
}

export function readSetup3(view, offset) {
  const setup = Object.fromEntries(FIELDS3.map((k, i) => [k, view.getInt8(offset + i)]));
  if (!validSetup3(setup) || view.getUint8(offset + 11)) throw new RangeError("Invalid car setup");
  return setup;
}

/** Bytes of setup in a log of this version, -1 for a version nobody reads. */
export const setupBytes = version => (version === 1 ? 0 : version === 2 ? 4 : version === 3 ? 12 : -1);

/** The setup that ends at `tail`, null in a version 1 log. Throws when it is invalid. */
export function readLogSetup(view, version, tail) {
  return version === 3 ? readSetup3(view, tail - 12) : version === 2 ? readSetup(view, tail - 4) : null;
}

// Live controls (CONTRACTS section 2): bits 8 to 11 of a tick's flags name the
// control, bit 12 steps it down instead of up. The kernel acts once when these
// five bits change, so send the command for one tick and zero in the next.
export const CONTROL = Object.freeze({ BRAKE_BALANCE: 1, BRAKE_MIGRATION: 2, DIFF_ENTRY: 3, DIFF_MID: 4,
  DIFF_EXIT: 5, RECOVERY: 6, DEPLOY: 7 });
/** Which setup field each control moves, by control number. */
export const CONTROL_FIELD = Object.freeze([null, "bias", "migration", "diffEntry", "diffMid", "diffExit", "recovery", "deploy"]);
export const CONTROL_MASK = 0x1f00;
export const controlFlag = (which, down = false) => ((which & 15) << 8) | (down ? 0x1000 : 0);

/** May a tick of a log of this version carry these flags? */
export function flagsValid(flags, version) {
  if (version !== 3) return (flags & ~0x001f) === 0;
  const which = (flags >> 8) & 15;
  return (flags & ~0x1f1f) === 0 && which <= 7 && (which !== 0 || (flags & 0x1000) === 0);
}

/** Does this setup, or do these flags, ask for anything a track without live controls cannot give? */
// Pressures are not among them: they need the track's tyre, which the kernel checks itself.
export const setupUsesControls = setup => isSetup3(setup) &&
  ["migration", "diffEntry", "diffMid", "diffExit", "recovery", "deploy"].some(k => setup[k] !== 0);
