/**
 * fleet-look.js: whose vehicles they are. A circuit in the Alps and one in the desert do not call the same service: body colours, the bands and
 * letters on them, the dust of the place, and the name of the circuit on the doors. Services are invented. Set it once, before the first vehicle is built.
 */
import { C, tinted } from "./fleet-kit.js";

const green = tinted(C.green, { rough: 0.3 });
/** body, letters on it, band: below the waist. blocks: the two colours of a chequered band. dust: colour of the ground, linear. */
const LOOKS = {
  eifel: { service: "MOTORSPORT RESCUE", dust: [0.158, 0.121, 0.081],
    fire: { body: C.white, letter: C.letterRed, band: C.orange, blocks: [C.reflOrange, C.reflYellow] }, truck: { body: C.orange, letter: C.letterWhite }, crane: { body: C.orange, letter: C.letterWhite, arm: C.red }, ambulance: { body: C.yellow, letter: C.letterGreen, blocks: [green, C.reflYellow] }, medical: C.green },
  alpine: { service: "ALPINE CIRCUIT RESCUE", dust: [0.150, 0.138, 0.116],
    fire: { body: C.red, letter: C.letterWhite, band: C.white, blocks: [C.reflRed, C.reflWhite] }, truck: { body: C.orange, letter: C.letterWhite }, crane: { body: C.plantYellow, letter: C.letterInk, arm: C.ink }, ambulance: { body: C.white, letter: C.letterRed, blocks: [C.reflRed, C.reflYellow] }, medical: tinted(C.green, { r: 0.012, g: 0.075, b: 0.32 }) },
  moab: { service: "DESERT RACEWAY RESCUE", dust: [0.262, 0.146, 0.082],
    fire: { body: C.yellow, letter: C.letterRed, band: C.red, blocks: [C.reflRed, C.reflWhite] }, truck: { body: C.red, letter: C.letterWhite }, crane: { body: C.white, letter: C.letterRed, arm: C.red }, ambulance: { body: C.white, letter: C.letterGreen, blocks: [green, C.reflYellow] }, medical: C.green },
};
export const LOOK = { place: "eifel", circuit: "", ...LOOKS.eifel };
/** place: the biome of the circuit; name: how it is called. Letters the atlas does not hold are left out. */
export function chooseLook(place, name = "") {
  const plain = String(name ?? "").normalize("NFD").toUpperCase().replace(/[^A-Z0-9 .\-/+&]/g, "").replace(/\s+/g, " ").trim().slice(0, 28);
  return Object.assign(LOOK, LOOKS[place] ?? LOOKS.eifel, { place: LOOKS[place] ? place : "eifel", circuit: plain });
}
