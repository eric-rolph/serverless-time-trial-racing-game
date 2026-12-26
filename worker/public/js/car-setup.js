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
