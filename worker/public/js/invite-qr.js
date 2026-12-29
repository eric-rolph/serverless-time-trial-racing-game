// The data is always a short ASCII Apex invite, constrained before rendering.
// Draw whole modules, including a four-module clear border on every edge.
import qrcode from "../vendor/qrcode.js";

export function drawInvite(canvas, text) {
  const symbol = qrcode(0, "M");
  symbol.addData(text, "Byte");
  symbol.make();
  const n = symbol.getModuleCount(), cell = Math.max(1, Math.floor(216 / (n + 8)));
  canvas.width = canvas.height = (n + 8) * cell;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (symbol.isDark(row, col)) context.fillRect((col + 4) * cell, (row + 4) * cell, cell, cell);
    }
  }
}
