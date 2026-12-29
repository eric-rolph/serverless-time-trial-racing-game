import { readFileSync } from "node:fs";

// The shoulder incident on 916938. At 5.948 s the player is fifth, at
// 6.478 s the third and fifth pairs have swapped. Then reverse in one refresh.
export const orders = [
  "BRE SAT MOR YOU FRA BEL",
  "BRE SAT MOR FRA YOU BEL",
  "BRE SAT FRA MOR BEL YOU",
  "BRE SAT MOR FRA YOU BEL",
];

// Run the production renderer with deterministic standings and a clock.
// Both the unit test and Chrome exercise the same refresh, labels and highlights.
export function towerScript(app = readFileSync(new URL("../worker/public/js/app.js", import.meta.url), "utf8")) {
  const body = name => new RegExp("function " + name + "\\([^]*?\\n\\}").exec(app)[0];
  const tower = body("renderRaceTower");
  return `
  const $ = id => document.getElementById(id);
  const raceTowerEl = $("raceTower"), rtListEl = $("rtList"), rtPosBigEl = $("rtPosBig"),
    rtLapEl = $("rtLap"), rtAiTagEl = $("rtAiTag"), towerRowsByKey = new Map();
  const isLiveAiRace = () => true, isQualifyingTower = () => false;
  const sanitizeClientDriverName = String, sanitizeName = String;
  const sim = { wet: false }, lighting = { wetness: 0 }, pitMgr = {}, hud = { scale: 1 };
  const carGivenUp = false, cameraMode = document.body.dataset.cam, tvFocusIdx = 0;
  const grid = "BRE YOU SAT FRA MOR BEL".split(" ");
  const aiRace = { playerGridSlot: 1, playerLap: 1, totalLaps: 3, cars: [{ profile: { id: "MOR" } }] };
  let lastTowerUpdateMs = 0, prevFlHolderKey = null, now = 0, rtGapMode = "int";
  const performance = { now: () => now };
  ${body("setText")}
  ${tower.includes("followsField(") ? body("followsField") : ""}
  ${tower}
  return (order, ms, mode = "int", phase = "racing") => {
    now = ms;
    rtGapMode = mode;
    aiRace.phase = phase;
    aiRace.getStandings = () => order.split(" ").map((code, i) => ({
      code, id: code, isPlayer: code === "YOU", pos: i + 1, gapSec: i * .2,
      gridSlot: grid.indexOf(code), hexCss: "#84bbff", compound: "S",
    }));
    renderRaceTower();
  };
`;
}
