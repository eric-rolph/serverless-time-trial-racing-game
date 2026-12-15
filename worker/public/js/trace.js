// First passage through 640 equally spaced stations. Recording from the 400 Hz
// simulation rather than the render loop keeps the graph independent of FPS.
import { stationMetres } from "./corner-practice.js";
const BINS = 640;
export class DistanceTrace {
  constructor() {
    this.speed = new Float32Array(BINS + 1);
    this.brake = new Float32Array(BINS + 1);
    this.tick = new Uint32Array(BINS + 1);
    this.x = new Float32Array(BINS + 1);
    this.z = new Float32Array(BINS + 1);
    this.cursor = 0;
  }

  record(state, brake, finished) {
    const index = finished ? BINS : Math.floor(state.lapProgress * BINS);
    while (this.cursor < index && this.cursor < BINS) {
      const i = ++this.cursor;
      this.x[i] = state.pos?.[0] ?? 0;
      this.z[i] = state.pos?.[2] ?? 0;
      this.speed[i] = state.speed;
      this.brake[i] = brake;
      this.tick[i] = state.tick;
    }
  }
}

export function lapGraph(trace, reference, label, guide, gates, unit) {
  const box = document.createElement("div");
  box.className = "analysis";
  const legend = document.createElement("div");
  legend.className = "legend";
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 240;
  const ctx = canvas.getContext("2d");
  const topSpeed = Math.max(1, ...trace.speed, ...(reference?.speed ?? []));
  const ratio = unit === "mph" ? 2.236936 : 3.6;
  const displaySpeed = v => Math.round(v * ratio) + " " + unit;
  const x = i => i * canvas.width / BINS;
  const line = (series, color, w, map) => {
    ctx.beginPath();
    for (let i = 0; i <= BINS; i++) ctx.lineTo(x(i), map(series[i]));
    ctx.lineWidth = w;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  for (const g of gates) {
    ctx.fillStyle = "#ffffff40";
    ctx.fillRect(g / (guide.distance.length - 1) * canvas.width, 0, 2, canvas.height);
  }
  const speedY = v => 166 - v / topSpeed * 150;
  const brakeY = v => 229 - v * 48;
  if (reference) {
    ctx.setLineDash([11, 7]);
    line(reference.speed, "#d1d9e8", 4, speedY);
    line(reference.brake, "#d1d9e8", 3, brakeY);
    ctx.setLineDash([]);
  }
  line(trace.speed, "#59e1d6", 5, speedY);
  line(trace.brake, "#ff594f", 4, brakeY);
  const bars = document.createElement("div");
  bars.className = "plot";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = 0; slider.max = BINS; slider.step = 1;
  slider.setAttribute("aria-label", "Inspect lap by distance");
  const text = document.createElement("output");
  const render = () => {
    const i = Number(slider.value);
    let summary = Math.round(stationMetres(guide, i / BINS)) + " m";
    const readout = data => displaySpeed(data.speed[i]) + " · " + Math.round(100 * data.brake[i]) + "%";
    if (reference) {
      const delta = (trace.tick[i] - reference.tick[i]) / 400;
      summary += "   " + (delta > 0 ? "+" : "") + delta.toFixed(3) + " s";
    }
    text.textContent = summary + "    " + readout(trace) + (reference ? "   vs   " + readout(reference) : "");
    slider.setAttribute("aria-valuetext", text.textContent);
  };
  const speed = document.createElement("span"), brake = document.createElement("span");
  speed.textContent = "Speed"; brake.textContent = "Brake";
  legend.append(speed, brake);
  if (reference) {
    const target = document.createElement("span");
    target.textContent = label;
    legend.append(target);
  }
  slider.value = trace.speed.indexOf(Math.max(...trace.speed));
  slider.oninput = render;
  render();
  bars.append(canvas, slider);
  box.append(legend, bars, text);
  return box;
}
