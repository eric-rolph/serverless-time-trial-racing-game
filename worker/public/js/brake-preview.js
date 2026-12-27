import { brakeDemand } from "./input.js";

// The slider only probes the transfer function. It never writes to Input.
// A pedal, trigger or touch press takes over the marker until released.
export function setupBrakePreview(row) {
  const more = row.closest("details");
  const panel = row.closest("[role=tabpanel]");
  const slider = row.querySelector("#brakeTry");
  const title = row.querySelector("#brakeMode");
  const result = row.querySelector("#brakeResult");
  const line = row.querySelector("#brakeTrace");
  const guide = row.querySelector("#brakeGuide");
  const dot = row.querySelector("i");
  let start, end, curve, trimMin, trimMax, calibrated;
  let lastX, lastY, wasLive, lastPreview;

  return (settings, sample) => {
    if (!more.open || (panel.hidden && !row.classList.contains("found"))) return;
    const { travel, binding } = sample;
    const { brakeStart, brakeEnd, brakeCurve } = settings;
    if (start !== brakeStart || end !== brakeEnd || curve !== brakeCurve ||
        calibrated !== !!binding || trimMin !== binding?.min || trimMax !== binding?.max) {
      start = brakeStart; end = brakeEnd; curve = brakeCurve;
      calibrated = !!binding; trimMin = binding?.min; trimMax = binding?.max;
      let path = "M0 100";
      for (let i = 1; i <= 100; i++) {
        path += "L" + i + " " + (100 - 100 * brakeDemand(i / 100, settings, binding)).toFixed(2);
      }
      line.setAttribute("d", path);
      lastPreview = undefined;
    }
    const probe = slider.valueAsNumber;
    if (lastPreview !== probe) {
      lastPreview = probe;
      const applied = Math.round(100 * brakeDemand(probe / 100, settings, binding));
      slider.setAttribute("aria-valuetext", probe + "% in, " + applied + "% brake");
    }
    const live = travel >= .01 && !slider.matches(":active, :focus-visible");
    const fraction = live ? travel : probe / 100;
    const x = Math.round(fraction * 100);
    const y = Math.round(brakeDemand(fraction, settings, binding) * 100);
    if (x === lastX && y === lastY && live === wasLive) return;
    lastX = x; lastY = y; wasLive = live;
    title.textContent = live ? "Brake input" : "Brake preview";
    result.textContent = x + "% in → " + y + "% brake";
    dot.style.left = x + "%";
    dot.style.bottom = y + "%";
    guide.setAttribute("d", "M" + x + " 100V" + (100 - y) + "H0");
  };
}
