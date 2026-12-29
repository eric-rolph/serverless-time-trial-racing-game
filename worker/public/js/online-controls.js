// Multiplayer accepts one command every 25 ms. A late render can collect
// several commands. Keep only local hardware readings, never network data.
const MAX_READINGS = 128;
const deviceKey = pad => (pad.index ?? "") + "/" + pad.id;

class History {
  constructor(current = null) {
    this.current = current;
    this.queue = [];
    this.free = [];
  }

  add(value, now, stamp) {
    const last = this.queue.at(-1);
    // Some devices provide 0, a repeated time or an unrelated clock. A
    // reading without a reliable time can only affect the latest due group.
    const timed = Number.isFinite(stamp) && stamp > 0 && stamp <= now && stamp > (this.stamp ?? 0);
    const at = Math.max(last?.at ?? 0, timed ? stamp : now);
    if (timed) this.stamp = stamp;
    if (last?.at === at) this.release(this.queue.pop().value);
    if (this.queue.length >= MAX_READINGS) this.release(this.queue.shift().value);
    this.queue.push({ at, value, timed });
  }

  release(value) {
    if (value?.axes && this.free.length < 8) this.free.push(value);
  }

  read(at, latest) {
    while (this.queue.length) {
      const next = this.queue[0];
      if (next.at > at && (next.timed || !latest)) break;
      this.release(this.current);
      this.current = this.queue.shift().value;
    }
    return this.current;
  }
}

// Native gamepads and WebHID adapters may mutate in place. Only retained
// readings need a copy. Reuse older axes and buttons after consumption.
function copyPad(g, old) {
  const pad = old ?? { id: g.id, index: g.index, connected: true, axes: [], buttons: [] };
  pad.mapping = g.mapping;
  pad.timestamp = g.timestamp;
  pad.axes.length = g.axes?.length ?? 0;
  pad.buttons.length = g.buttons?.length ?? 0;
  for (let i = 0; i < pad.axes.length; ++i) pad.axes[i] = g.axes[i];
  for (let i = 0; i < pad.buttons.length; ++i) {
    const b = g.buttons[i], reuse = pad.buttons[i];
    if (typeof b === "object" && b) {
      const to = reuse && typeof reuse === "object" ? reuse : (pad.buttons[i] = {});
      to.pressed = b.pressed;
      to.touched = b.touched;
      to.value = b.value;
    } else pad.buttons[i] = b;
  }
  return pad;
}

export class OnlineControls {
  constructor(touch) {
    this.touch = new History({ ...touch });
    this.shift = new History(); // no reading yet is distinct from a released paddle
    this.devices = new Map();
    this.pads = [];
  }

  observeTouch(touch, at, now = performance.now()) {
    this.touch.add({ ...touch }, now, at);
  }

  disconnectPad(pad) {
    this.devices.delete(deviceKey(pad));
  }

  observePads(pads, shift, now = performance.now()) {
    for (const channel of this.devices.values()) channel.seen = false;
    for (const pad of pads) {
      if (!pad.connected) continue;
      const key = deviceKey(pad);
      let channel = this.devices.get(key);
      if (!channel) this.devices.set(key, channel = new History());
      channel.seen = true;
      channel.add(copyPad(pad, channel.free.pop()), now, pad.timestamp);
    }
    // A disconnected pedal must never remain held.
    for (const [key, channel] of this.devices) if (!channel.seen) this.devices.delete(key);
    if (this.lastShift !== shift) {
      this.shift.add(shift, now);
      this.lastShift = shift;
    }
  }

  sample(at, latest) {
    this.pads.length = 0;
    for (const channel of this.devices.values()) {
      const pad = channel.read(at, latest);
      if (pad) this.pads.push(pad);
    }
    this.shift.read(at, latest);
    return this.touch.read(at, latest);
  }
}
