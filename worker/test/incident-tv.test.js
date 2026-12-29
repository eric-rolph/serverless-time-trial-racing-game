import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { tvVisible } from "../public/js/presentation.js";

// The medical rig tests real obstruction and lens math. Exercise the two
// application paths here, including holes in the recorded seat order.
const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
const broadcast = app.match(/function (?:incidentView|filmDriver)\([^]*?\n\}/g).join("\n");
const follow = app.match(/\/\/ Chase \/ Bumper follow on focused car[^]*?camera\.lookAt\(_camB\);/)[0];

function setup({ seconds = 17 } = {}) {
  const camera = new THREE.PerspectiveCamera(), car = new THREE.Object3D(), rival = new THREE.Object3D();
  car.position.z = 2;
  const road = { name: "normal" }, alternate = { name: "alternate" };
  const driver = { mesh: rival, station: 1, v: 29, pitPhase: "track" };
  const player = { station: 0, speed: 27, pitState: "track" }, rivals = [null, driver];
  const trackside = vi.fn((shot, focus, dt, active) => active ? alternate : shot);
  const chase = vi.fn(), view = { trackside, chase }, rescue = { medical: { incident: view } };
  const filmPass = vi.fn(() => 34), insert = { mode: "trackside", didSwitch: false };
  const bindings = {
    track: { center: [[0, 0, 0], [0, 0, 0]], tangent: [[1, 0, 0], [1, 0, 0]], width: [10, 10] },
    car, camera, rescue, coverage: { shots: [road], stations: [0, 0] },
    _tvInsertOpts: {}, _tvOnboardOpts: {}, _tvFocusPlayerSnap: player,
    _camFwd: new THREE.Vector3(), _camB: new THREE.Vector3(), _worldUp: new THREE.Vector3(0, 1, 0),
    rv: { timeSec: seconds }, netField: { world: { pits: [{ state: "servicing" }] } },
    tvDirectorMode: true, tvVisible, filmPass, resetBroadcastDirector: vi.fn(),
    selectBroadcastInsert: () => insert, applyBroadcastOnboardCamera: () => 58,
  };
  const shoot = new Function(...Object.keys(bindings), "tvFocusIdx", "focusObj", "_tvTel", "_rrRivalFocusView", "cameraMode",
    'const snapCamera = true, dtSec = 1 / 30, focusSlot = _tvTel; let snapLens = false;\n' + broadcast +
    '\nif (cameraMode === "tv") return filmDriver(focusObj, "TV", tvFocusIdx < 0 ? 0 : 1, dtSec, _rrRivalFocusView, true, rv.timeSec);\n' + follow);
  const frame = (mode = "tv", speed = 29, seat = 1, field = rivals) =>
    shoot(...Object.values(bindings), seat, seat < 0 ? car : rival, { speed }, field, mode);
  return { car, rival, frame, filmPass, driver, player, rivals, trackside, chase, view, road, alternate, rescue, insert };
}

describe("TV and replay incident sight lines", () => {
  it("keeps the live AI spin in its pinned seat without losing the battling car or the lens", () => {
    const s = setup();
    s.driver.spinTimer = .25;
    expect(s.frame()).toBe(34);
    expect(s.trackside).toHaveBeenCalledWith(s.road, s.rival, 1 / 30, true, s.rivals, s.car, true, 1);
    expect(s.filmPass.mock.calls[0].slice(1, 5)).toEqual([s.rival, s.alternate, 1 / 30, s.car]);
    s.view.had = s.rival;
    s.driver.spinTimer = 0;
    s.frame();
    expect(s.trackside.mock.lastCall[3]).toBe(false);
    expect(s.filmPass.mock.lastCall[2]).toBe(s.road);
  });

  it("reserves the alternate for actual incidents and keeps onboards and missing stages safe", () => {
    const s = setup();
    s.rival.position.x = 8; // station lag along a straight
    s.frame();
    s.driver.pitPhase = "servicing";
    s.rival.position.z = 12;
    s.frame("tv", 0);
    delete s.driver.pitPhase;
    s.driver.i = 0;
    s.frame("tv", 0);
    s.driver.pitPhase = "track";
    s.insert.mode = "rearwing";
    expect(s.frame()).toBe(58);
    expect(s.trackside).not.toHaveBeenCalled();
    s.insert.mode = "trackside";
    s.frame();
    expect(s.filmPass.mock.lastCall[2]).toBe(s.alternate);
    s.rescue.medical = null;
    s.frame();
    expect(s.filmPass.mock.lastCall[2]).toBe(s.road);
  });

  it("distinguishes a start from a stopped car and does not reuse the rival's flags on the player", () => {
    const start = setup({ seconds: .4 });
    start.frame("tv", 0);
    expect(start.trackside).not.toHaveBeenCalled();
    const s = setup();
    s.frame("tv", 0);
    expect(s.trackside).toHaveBeenCalledOnce();
    s.driver.wreck = 2;
    s.frame("tv", 29, -1);
    expect(s.trackside).toHaveBeenCalledOnce();
    s.frame();
    expect(s.trackside).toHaveBeenCalledTimes(2);
  });

  it("follows the replay spin bit with either tripod or chase, never bumper, even with a removed car", () => {
    const s = setup();
    s.driver.spinning = true;
    s.frame();
    expect(s.trackside).toHaveBeenCalledOnce();
    s.frame("bumper");
    expect(s.chase).not.toHaveBeenCalled();
    s.frame("chase");
    expect(s.chase).toHaveBeenCalledWith(expect.anything(), expect.anything(), s.rival, 1 / 30, s.rivals, s.car, true, true);
    s.frame("chase", 31, -1);
    expect(s.chase.mock.lastCall[7]).toBe(false); // let a raised boom settle
  });
});
