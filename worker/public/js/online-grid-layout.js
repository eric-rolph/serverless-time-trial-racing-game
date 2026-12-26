// Shared by the dry race simulation and the paint on its starting grid.
// s indexes a track station. lat is signed metres along up × tangent.
export const BOT_LANE = 1.16;

export function onlineGridSlot(track, seat, count) {
  if ((count !== 2 && count !== 4) || !Number.isInteger(seat) || seat < 0 || seat >= count)
    throw Error("Invalid online grid slot.");
  // Never start behind the timing line. Leave a lane through the middle
  // of the front row for AI if one of the human drivers stays stationary.
  const s = track.spawnIndex + (count === 4 && seat < 2 ? 4 : 0);
  if (s >= track.S || (count === 4 && s >= track.checkpoints[0]))
    throw Error("No clear starting grid on this circuit.");
  const width = track.width[s];
  if (!Number.isFinite(width) || width < 6) throw Error("No safe starting grid on this circuit.");
  const lane = count === 2 ? Math.min(2.3, width * .23)
    : seat < 2 ? Math.min(3.5, width / 2 - 1.3) : BOT_LANE;
  return { s, lat: (seat % 2 ? 1 : -1) * lane };
}
