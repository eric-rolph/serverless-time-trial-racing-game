const el = id => document.getElementById(id);
const panel = document.querySelector("section");
const colors = ["#4ce4df", "#ff8971"];
const ticket = location.hash.slice(1);
const keys = new Set();
const pad = { ArrowUp: "KeyW", ArrowDown: "KeyS", ArrowLeft: "KeyA", ArrowRight: "KeyD" };
let frame, previous, received, period, lastReply, route, action = 0;
const ready = () => { if (!el("ready").disabled && !el("ready").hidden) action = 1; };
el("ready").onclick = ready;
el("retire").onclick = () => { action = 2; };
window.onkeydown = e => {
  if (e.code === "Enter") ready();
  if (e.code === "Escape" && frame?.phase === "live") action = 2;
  if (e.code === "Space" || pad[e.code]) e.preventDefault();
  keys.add(pad[e.code] || e.code);
};
window.onkeyup = e => keys.delete(pad[e.code] || e.code);
window.onblur = () => keys.clear();
for (const button of document.querySelectorAll("[data-key]")) {
  button.onpointerdown = e => {
    button.setPointerCapture(e.pointerId);
    keys.add(button.dataset.key);
  };
  button.onlostpointercapture = () => keys.delete(button.dataset.key);
}

const down = code => Number(keys.has(code));
function status(ms) {
  const t = Math.max(0, ms);
  el("clock").textContent = String(Math.floor(t / 60000)).padStart(2, "0") + ":" + ((t % 60000) / 1000).toFixed(3).padStart(6, "0");
  const { cars, seat, phase, winners } = frame, me = cars[seat];
  const racing = phase === "live", done = phase === "done";
  const number = i => "0" + (i + 1);
  cars.forEach((car, i) => {
    const text = car.reason || (!car.online ? "Offline" : car.ready ? "Ready" : phase === "grid" ? "On grid" : Math.floor(car.progress * 100) + "%");
    el(i ? "two" : "one").textContent = number(i) + (seat === i ? " YOU · " : "     · ") + text;
  });
  el("speed").textContent = me.kmh;
  el("charge").textContent = me.charge + "%";
  el("gear").textContent = me.gear;
  const target = route[(Math.round(me.progress * route.length) + 4) % route.length][3];
  el("cue").textContent = phase === "lights" ? Math.ceil(-ms / 1000) :
    racing && !me.reason ? (ms < 900 ? "GO" : me.kmh > target + 4 ? "BRAKE" : "") : "";
  panel.hidden = phase === "lights" || (racing && !me.reason);
  el("retire").hidden = !racing || !!me.reason;
  if (panel.hidden) return;
  el("headline").textContent = done
    ? winners.length === 2 ? "Dead heat" : winners.length ? (winners[0] === seat ? "You win" : "Driver " + number(winners[0]) + " wins") : "No finisher"
    : racing ? me.reason : "Driver " + number(seat);
  el("help").textContent = racing ? "Your rival is finishing the lap." : done ? (me.reason || "First clean lap takes the flag.") :
    "Stay on the asphalt. Follow the dashed line and slow down at the brake cue. Both drivers must be ready.";
  el("ready").hidden = racing;
  el("ready").disabled = me.ready;
  el("ready").textContent = me.ready ? "Waiting for rival…" : done ? "Rematch" : "Ready";
}

// One request in flight. An uncertain delivery is resolved with a read-only
// handshake. No resending queued packets or guessing the host's tick.
async function poll() {
  const start = performance.now();
  const packet = frame && lastReply ? [frame.round, frame.next, action, down("KeyA") - down("KeyD"), down("KeyW"), down("KeyS"), down("Space")] : null;
  action = 0;
  try {
    const response = await fetch("/drive", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + ticket },
      body: JSON.stringify(packet), signal: AbortSignal.timeout(800),
    });
    if (response.status === 401 || response.status === 403) return unavailable();
    if (!response.ok && response.status !== 409) throw Error("Waiting");
    const update = await response.json();
    const now = performance.now();
    previous = frame && frame.round === update.round ? frame : update;
    period = Math.min(80, now - (received || now));
    frame = update;
    received = lastReply = now;
    el("network").textContent = "LAN · " + Math.round(now - start) + " ms";
    status(frame.ms);
  } catch {
    el("network").textContent = "Reconnecting…";
    lastReply = 0;
  }
  const interval = !lastReply ? 300 : frame.phase === "live" || frame.phase === "lights" ? 33 : 150;
  setTimeout(poll, Math.max(1, interval - (performance.now() - start)));
}

function unavailable() {
  panel.hidden = false;
  el("retire").hidden = true;
  el("headline").textContent = "Seat unavailable";
  el("network").textContent = "Offline";
  el("ready").hidden = true;
  el("help").textContent = "Open the full private link from the host, including the part after #.";
}

const ctx = el("road").getContext("2d");
const mini = el("map").getContext("2d");
let course, edges, scenery, scale, midX, midZ;

function prepare(barriers) {
  course = new Path2D();
  const xs = [], zs = [];
  for (const [x, z] of route) {
    course.lineTo(x, z);
    xs.push(x);
    zs.push(z);
  }
  course.closePath();
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...zs), bottom = Math.max(...zs);
  midX = (left + right) / 2;
  midZ = (top + bottom) / 2;
  scale = Math.min(336 / (right - left), 186 / (bottom - top));
  // Use the width of each station. A fixed-width stroke gives the wrong
  // impression of where the kernel enforces track limits in tight bends.
  edges = new Path2D();
  for (const side of [-1, 1]) {
    const line = new Path2D();
    for (let i = 0; i < route.length; i++) {
      const [x, z, width] = route[i];
      const a = route[(i + route.length - 1) % route.length], b = route[(i + 1) % route.length];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const amount = side * width / (2 * Math.hypot(dx, dz));
      line.lineTo(x + dz * amount, z - dx * amount);
    }
    line.closePath();
    edges.addPath(line);
  }
  scenery = ["#263136", "#b2bcb9", "#8d969c", "#276150", "#898578"].map(color => [new Path2D(), color]);
  for (const [x, z, halfX, halfZ, angle, kind] of barriers) {
    const path = scenery[kind][0];
    if (kind === 3) {
      path.moveTo(x + 2.4, z);
      path.arc(x, z, 2.4, 0, Math.PI * 2);
    } else {
      const rect = new Path2D();
      rect.rect(-halfX, -halfZ, 2 * halfX, 2 * halfZ);
      path.addPath(rect, new DOMMatrix().translate(x, z).rotate(-angle * 180 / Math.PI));
    }
  }
}

function draw(now) {
  requestAnimationFrame(draw);
  if (!frame) return;
  const amount = Math.max(0, Math.min(1, (now - received) / Math.max(1, period)));
  const cars = frame.cars.map((car, i) => {
    const a = previous.cars[i], angle = car.yaw - a.yaw;
    return {
      x: a.x + amount * (car.x - a.x), z: a.z + amount * (car.z - a.z),
      yaw: a.yaw + amount * Math.atan2(Math.sin(angle), Math.cos(angle)),
    };
  });
  const me = cars[frame.seat];
  const dpr = Math.min(devicePixelRatio, 2);
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
  }
  ctx.fillStyle = "#183e36";
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  const zoom = Math.min(w / 58, h / (76 + frame.cars[frame.seat].kmh * .24));
  ctx.translate(w / 2, .68 * h);
  ctx.scale(zoom, zoom);
  ctx.rotate(Math.PI + me.yaw);
  ctx.translate(-me.x, -me.z);
  ctx.lineJoin = "round";
  for (const [path, color] of scenery) {
    ctx.fillStyle = color;
    ctx.fill(path);
  }
  for (const [thickness, color, dash] of [
    [6, "#315145", []], [1.8, "#df6250", []], [1.8, "#e4e8df", [3, 3]],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.setLineDash(dash);
    ctx.stroke(edges);
  }
  ctx.fillStyle = "#434d51";
  ctx.fill(edges, "evenodd");
  ctx.setLineDash([]);
  ctx.strokeStyle = "#f5f1df";
  ctx.lineWidth = .24;
  ctx.stroke(edges);
  ctx.strokeStyle = "#bbd7b2";
  ctx.lineWidth = .13;
  ctx.setLineDash([1.5, 2.5]);
  ctx.stroke(course);
  const width = route[0][2];
  ctx.save();
  ctx.translate(route[0][0], route[0][1]);
  ctx.rotate(-Math.atan2(route[1][0] - route[0][0], route[1][1] - route[0][1]));
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = i % 2 ? "white" : "black";
    ctx.fillRect(width * (i / 24 - .5), 0, width / 24, .6);
  }
  ctx.restore();
  for (const i of [1 - frame.seat, frame.seat]) {
    const car = cars[i];
    ctx.save();
    ctx.translate(car.x, car.z);
    ctx.rotate(-car.yaw);
    ctx.globalAlpha = i === frame.seat ? 1 : .58;
    ctx.fillStyle = "#0c1119";
    for (const side of [-1, 1]) for (const axle of [-1, 1]) ctx.fillRect(side * .86 - .21, axle * 1.65 - .4, .42, .8);
    ctx.fillStyle = colors[i];
    ctx.fillRect(-.66, -1.75, 1.32, 2.35);
    ctx.fillRect(-.25, -.2, .5, 2.52);
    ctx.fillRect(-1.05, 2.1, 2.1, .32);
    ctx.fillRect(-.92, -2.25, 1.84, .46);
    ctx.fillStyle = "#0c1119";
    ctx.fillRect(-.32, -.53, .64, .86);
    ctx.restore();
  }
  ctx.restore();
  mini.clearRect(0, 0, 360, 210);
  mini.save();
  mini.translate(180, 105);
  mini.scale(scale, scale);
  mini.translate(-midX, -midZ);
  mini.strokeStyle = "#8196a4";
  mini.lineWidth = 5 / scale;
  mini.stroke(course);
  cars.forEach(({ x, z }, i) => {
    mini.fillStyle = colors[i];
    mini.beginPath();
    mini.arc(x, z, 9 / scale, 0, Math.PI * 2);
    mini.fill();
  });
  mini.restore();
}

if (/^[\w-]{32}$/.test(ticket)) {
  const circuit = await (await fetch("/circuit")).json();
  route = circuit.route;
  prepare(circuit.barriers);
  requestAnimationFrame(draw);
  poll();
} else unavailable();
