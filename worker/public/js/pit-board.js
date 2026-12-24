// The board at the pit wall: place, laps to go and the gap, held out over the wall when the player's car comes past.
//
//   const board = new PitBoard({ THREE, applyWorldAtmosphere, sideX, at })    at: { x, y, z, wall } his place, and the height of the wall
//   board.tell(state)               what the info boards of the circuit are told: playerRank, lap, totalLaps, lastMs, bestMs
//   board.update(dt, car)           car: [x, z] in the same frame, or null; afterwards `poleA` and `poleB` are the two grips
import { repainted } from "./texture-pack.js";

const W = 0.58, H = 0.92, POLE = 0.98;            // metres; the pole points from the edge of the board to the man
const PX = [256, 384];
const smooth = (t) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

const time = (ms) => { const s = ms / 1000, m = Math.floor(s / 60); return m ? `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}` : s.toFixed(1); };

export class PitBoard {
  constructor({ THREE: T, applyWorldAtmosphere = null, sideX, at = { x: 0, y: 0, z: 0, wall: 1.8 } }) {
    this.side = sideX; this.at = at; this.out = 0; this.lines = ["P1", "", ""]; this.shown = null; this.next = null;
    this.poleA = new Float64Array(3); this.poleB = new Float64Array(3);
    const c = this.canvas = document.createElement("canvas"); [c.width, c.height] = PX;
    this.texture = new T.CanvasTexture(repainted(c)); this.texture.colorSpace = T.SRGBColorSpace; this.texture.anisotropy = 8;
    // one shape: the panel shows the picture, everything else its dark corner
    const P = [], N = [], U = [], box = (x0, x1, y0, y1, z0, z1, face) => {
      const v = [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]];
      for (const [q, n] of [[[0, 1, 2, 3], [0, 0, 1]], [[4, 5, 6, 7], [0, 0, -1]], [[5, 0, 3, 6], [-1, 0, 0]], [[1, 4, 7, 2], [1, 0, 0]], [[3, 2, 7, 6], [0, 1, 0]], [[5, 4, 1, 0], [0, -1, 0]]]) {
        const front = face && n[2] === 1, uv = front ? [[0, 0], [1, 0], [1, 1], [0, 1]] : [[0.01, 0.005], [0.02, 0.005], [0.02, 0.01], [0.01, 0.01]];
        for (const k of [0, 1, 2, 0, 2, 3]) { P.push(...v[q[k]]); N.push(...n); U.push(...uv[k]); }
      }
    };
    const s = -sideX; box(-W / 2, W / 2, -H / 2, H / 2, -0.012, 0.012, true);
    const a = s * (W / 2 - 0.02), b = s * (W / 2 + POLE); box(Math.min(a, b), Math.max(a, b), -0.014, 0.014, -0.014, 0.014, false);
    const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(P, 3)); g.setAttribute("normal", new T.Float32BufferAttribute(N, 3)); g.setAttribute("uv", new T.Float32BufferAttribute(U, 2));
    const m = new T.MeshStandardMaterial({ map: this.texture, emissiveMap: this.texture, emissive: 0xffffff, emissiveIntensity: 0.16, roughness: 0.55, metalness: 0 });
    m.onBeforeCompile = (sh) => applyWorldAtmosphere?.(sh, { cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: false, cloudStrength: 0.6 }); m.customProgramCacheKey = () => "pit-board-1";
    this.mesh = new T.Mesh(g, m); this.mesh.name = "pit board"; this.mesh.receiveShadow = true; this.mesh.visible = false; this.mesh.userData.skipProbe = this.mesh.userData.dynamicTransform = true;
    this._yaw = new T.Quaternion(); this._roll = new T.Quaternion(); this._y = new T.Vector3(0, 1, 0); this._z = new T.Vector3(0, 0, 1); this._v = new T.Vector3();
    this._draw();
  }

  /** New words are painted while the board is down. */
  tell(s) {
    if (!s || s.mode === "replay") return;
    const race = Number.isFinite(s.playerRank) && s.playerRank > 0 && s.totalLaps > 1, left = Math.max(0, (s.totalLaps ?? 1) - (s.lap ?? 1));
    const a = race ? `P${s.playerRank}` : s.lastMs > 0 ? time(s.lastMs) : "GO", b = race ? `L${left}` : s.lastMs > 0 && s.bestMs > 0 ? (s.lastMs <= s.bestMs ? "BEST" : `+${((s.lastMs - s.bestMs) / 1000).toFixed(1)}`) : "";
    if (this.lines[0] !== a || this.lines[1] !== b) { this.lines[0] = a; this.lines[1] = b; this.next = true; }
  }

  _draw() {
    const g = this.canvas.getContext("2d"), [w, h] = PX; this.next = null;
    g.fillStyle = "#0b0c0e"; g.fillRect(0, 0, w, h); g.fillStyle = "#c8201c"; g.fillRect(8, 8, w - 16, 58);
    g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = "#ffffff"; g.font = "italic 900 50px Arial, sans-serif"; g.fillText("27", w / 2, 39);
    const row = (text, y, colour) => { let px = 150; g.font = `900 ${px}px Arial, sans-serif`; const l = g.measureText(text).width || 1; if (l > w - 24) { px = Math.floor(px * (w - 24) / l); g.font = `900 ${px}px Arial, sans-serif`; } g.fillStyle = colour; g.fillText(text, w / 2, y); };
    row(this.lines[0], 150, "#f4f6f8"); g.fillStyle = "#33373d"; g.fillRect(16, 226, w - 32, 4); if (this.lines[1]) row(this.lines[1], 306, "#ffd21c");
    this.texture.needsUpdate = true;
  }

  update(dt, car) {
    const { x, y, z, wall } = this.at, G = this.side, m = this.mesh;
    // the cars pass on the other side of the wall
    const near = car && (car[0] - x) * -G > 1.5 && car[1] > z - 300 && car[1] < z + 6;
    this.out = Math.max(0, Math.min(1, this.out + (near ? dt / 1.2 : -dt / 1.4)));
    if (this.next && this.out <= 0) this._draw();
    // down in his hands, its face to the pit lane; swung up along the wall; turned to the cars that come; pushed out over the wall
    const u = this.out, up = smooth(u / 0.42), turn = smooth((u - 0.34) / 0.34), push = smooth((u - 0.62) / 0.38), a = 0.75 - 0.45 * push, b = 0.45 - 0.42 * push;
    m.quaternion.copy(this._yaw.setFromAxisAngle(this._y, G * Math.PI / 2 * (1 + turn))).multiply(this._roll.setFromAxisAngle(this._z, -G * Math.PI / 2 * (1 - up)));
    const v = this._v.set(-G, 0, 0).applyQuaternion(m.quaternion), A = this.poleA, B = this.poleB, r = W / 2 + POLE - a; // along the pole, towards him
    A[0] = x - G * (0.30 - 0.05 * push); A[1] = y + 0.92 + (wall + 0.51 - y - 0.92) * up; A[2] = z - 0.36;
    B[0] = A[0] + v.x * (a - b); B[1] = A[1] + v.y * (a - b); B[2] = A[2] + v.z * (a - b);
    m.position.set(A[0] - v.x * r, A[1] - v.y * r, A[2] - v.z * r);
  }
}
