// As much of IndexedDB as lap-store.js uses: one writer at a time, all or nothing, and a limit on the total size.
export function fakeIndexedDB({ room = Infinity } = {}) {
  const data = new Map();
  const size = (v) => v instanceof ArrayBuffer ? v.byteLength : ArrayBuffer.isView(v) ? v.byteLength
    : typeof v === "string" ? 2 * v.length : v && typeof v === "object" ? Object.values(v).reduce((n, x) => n + 8 + size(x), 0) : 8;
  const used = () => [...data.values()].reduce((n, store) => n + [...store.values()].reduce((m, v) => m + size(v), 0), 0);
  let tail = Promise.resolve();
  const db = {
    createObjectStore: (name) => data.set(name, new Map()),
    transaction(names, mode) {
      const t = { error: null }, before = names.map((n) => [n, new Map(data.get(n))]);
      const queue = [];
      let failed = null;
      const ask = (work) => {
        const request = {};
        queue.push(() => {
          if (failed) return;
          try { request.result = work(); } catch (e) { failed = e; return; }
          request.onsuccess?.({ target: request });
        });
        return request;
      };
      t.objectStore = (name) => {
        const store = data.get(name);
        return {
          get: (k) => ask(() => structuredClone(store.get(k))),
          getAll: () => ask(() => structuredClone([...store.values()])),
          delete: (k) => ask(() => { store.delete(k); }),
          put(v, k) {
            const copy = structuredClone(v);
            return ask(() => {
              store.set(k, copy);
              if (used() > room) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
            });
          },
          openCursor() {
            const rows = [...store];
            const request = { };
            const next = (i) => queue.push(() => {
              request.result = i < rows.length ? { key: rows[i][0], value: structuredClone(rows[i][1]), continue: () => next(i + 1) } : null;
              request.onsuccess?.({ target: request });
            });
            next(0);
            return request;
          },
        };
      };
      tail = tail.then(async () => {
        await null;
        while (queue.length && !failed) { queue.shift()(); await null; }
        if (!failed) return t.oncomplete?.();
        for (const [n, was] of before) { data.get(n).clear(); for (const [k, v] of was) data.get(n).set(k, v); }
        t.error = failed;
        t.onabort?.();
      });
      void mode;
      return t;
    },
    close() {},
  };
  return {
    data, used,
    set room(n) { room = n; },
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = db;
        if (!data.size) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

export function fakeLocalStorage(entries = [], room = Infinity) {
  const kept = new Map(entries), used = () => [...kept].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    kept,
    get length() { return kept.size; },
    key: (i) => [...kept.keys()][i] ?? null,
    getItem: (k) => kept.get(k) ?? null,
    removeItem: (k) => { kept.delete(k); },
    setItem(k, v) {
      const was = kept.get(k);
      kept.set(k, String(v));
      if (used() <= room) return;
      if (was === undefined) kept.delete(k); else kept.set(k, was);
      throw new Error("QuotaExceededError");
    },
  };
}
