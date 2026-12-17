// Adjust only the 3D buffer. A discrete ladder limits allocations, and
// sustained headroom is required before increasing the workload again.
const scales = [1, .92, .84, .76, .68, .6];
export class FrameBudget {
  constructor(target = 60) {
    this.reset(target);
  }

  reset(target = this.target) {
    this.target = target;
    this.step = 0;
    this.filtered = 0;
    this.over = this.under = this.settle = 0;
  }

  get scale() { return scales[this.step]; }

  // Feed asynchronous GPU times, never rAF intervals. A frame limited by
  // display refresh, JS, input or a background tab must not blur the road.
  sample(ms) {
    if (!this.target || !Number.isFinite(ms) || ms <= 0 || ms > 200) return;
    if (this.settle > 0) { this.settle--; return; }
    const budget = 1000 / this.target;
    const cost = Math.min(ms, budget*2);
    this.filtered = this.filtered ? .75*this.filtered + .25*cost : cost;
    this.over = this.filtered > budget*.94 ? this.over+1 : 0;
    this.under = this.filtered < budget*.65 ? this.under+1 : 0;
    const direction = this.over >= 5 ? 1 : this.under >= 24 ? -1 : 0;
    const next = this.step + direction;
    if (!direction || next < 0 || next >= scales.length) return;
    this.step = next;
    this.settle = 4;
    this.filtered = this.over = this.under = 0;
  }
}

// Poll only completed work. Never use finish(), readPixels or a busy wait
// in the race loop. Unsupported drivers retain the requested fixed scale.
export class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    this.pending = [];
    this.free = [];
    this.active = null;
  }

  begin() {
    if (!this.ext || this.active || this.pending.length >= 4) return;
    this.active = this.free.pop() ?? this.gl.createQuery();
    if (this.active) this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.active);
  }

  end() {
    if (!this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }

  poll() {
    const {gl, pending} = this;
    if (!pending.length) return null;
    if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
      this.clear();
      return null;
    }
    if (!gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) return null;
    const q = pending.shift();
    this.free.push(q);
    return gl.getQueryParameter(q,gl.QUERY_RESULT) / 1e6;
  }

  clear() {
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending.length = 0;
    for (const q of this.free) this.gl.deleteQuery(q);
    this.free.length = 0;
    if (this.active) {
      this.gl.deleteQuery(this.active);
      this.active = null;
    }
  }
}
