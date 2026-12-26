import { OnlineLink } from "./online-link.js";
import { OnlineRace } from "./online-race.js";

// The dialog owns one connection across rematches. Opening it never contacts
// a server. Only creating or answering an invite starts ICE gathering.
export function onlineRoom({ event, enabled, prepare, start, finish, exit, sample }) {
  const el = id => document.getElementById("online" + id);
  const box = el("Room"), out = el("Out"), input = el("In"), ready = el("Ready");
  const relay = el("Relay"), ticket = el("Ticket");
  let link, race, busy = false, preparing = false;
  const status = (msg, bad = false) => {
    el("Status").textContent = msg;
    el("Status").toggleAttribute("data-error", bad);
  };
  const clearCodes = () => { out.value = input.value = ticket.value = ""; };
  function controls() {
    el("Create").disabled = el("Stun").disabled = busy;
    el("Join").disabled = el("Accept").disabled = busy || !input.value.trim();
    ready.disabled = preparing || !!race?.localReady;
  }
  function disconnect() {
    link?.close();
    link = race = null;
    busy = preparing = false;
    clearCodes();
  }
  function leave() {
    disconnect();
    el("Hud").hidden = true;
    if (box.open) box.close();
    exit();
  }
  function failed(reason) {
    if (race?.phase === "done") {
      // An already agreed finish survives the other driver leaving.
      ready.hidden = true;
      status(race.result.reason + " · " + (race.result.tick / 400).toFixed(3) + " s · Rival left");
      return;
    }
    if (race && race.phase !== "void") return race.fail(reason);
    link?.close();
    clearCodes();
    el("Pair").hidden = el("Grid").hidden = ready.hidden = el("Hud").hidden = true;
    if (!box.open) box.showModal();
    relay.hidden = !globalThis.apexRelay || !!race || link?.relayed;
    finish();
    status(reason, true);
  }
  function change(r) {
    if (r !== race) return;
    if (r.phase === "void") return failed(r.error);
    if (r.phase === "lights") {
      box.close();
      el("Hud").hidden = false;
      el("Retire").disabled = false;
      el("Retire").textContent = "Retire";
      start(r);
      return;
    }
    if (r.phase === "live") return;
    if (r.phase === "sync") return status("Synchronising the start lights…");
    clearCodes();
    el("Pair").hidden = relay.hidden = true;
    el("Grid").hidden = ready.hidden = false;
    el("Mine").textContent = r.localReady ? "Ready" : "Grid " + (r.seat + 1);
    el("Peer").textContent = r.peerReady ? "Ready" : "Grid " + (2 - r.seat);
    ready.textContent = r.round > 1 ? "Rematch" : "Ready";
    el("Verdict").hidden = !r.result;
    if (r.result) {
      const { winner, tick, reason } = r.result;
      el("Verdict").textContent = winner === -1 ? reason : winner === r.seat ? "You win" : "Rival wins";
      el("Hud").hidden = true;
      if (!box.open) box.showModal();
      finish();
      status(reason + " · " + (tick / 400).toFixed(3) + " s · Both simulations agree");
    } else status(r.localReady ? "Waiting for your rival…" : r.peerReady ? "Rival ready. Take your place on the grid." : link.relayed ? "Relay connected. Choose Ready to race." : "Connected directly. Choose Ready to race.");
    controls();
  }
  function connect(seat) {
    disconnect();
    const l = link = new OnlineLink({
      stun: el("Stun").checked,
      onOpen(assignedSeat = seat) {
        if (l !== link) return;
        race = new OnlineRace({ event, seat: assignedSeat, send: p => l.send(p), change, sample });
        race.open();
      },
      onStatus: msg => { if (l === link) status(msg); },
      onMessage: p => { if (l === link) race?.receive(p); },
      onClose: msg => { if (l === link) failed(msg); },
    });
    return l;
  }
  async function exchange(mode) {
    if (busy) return;
    const code = input.value;
    const l = mode === "accept" ? link : connect(mode === "join" ? 1 : 0);
    busy = true;
    controls();
    try {
      const generated = mode === "create" ? await l.invite() : mode === "join" ? await l.join(code) : await l.accept(code);
      if (link !== l || race) return;
      input.value = "";
      el("First").hidden = el("Join").hidden = true;
      el("Sender").hidden = mode === "accept";
      el("Receiver").hidden = mode !== "create";
      el("Accept").hidden = false;
      if (mode !== "accept") {
        out.value = generated;
        el("OutLabel").textContent = mode === "create" ? "Send your invite" : "Send this reply back to the host";
        el("InLabel").textContent = "Paste their reply";
        status(mode === "create" ? "Your friend opens Online and pastes your invite." : "Waiting for the host to connect…");
      } else clearCodes();
    } catch (e) {
      if (l !== link) return;
      if (l.closed) return failed(e.message);
      if (mode !== "accept") { disconnect(); input.value = code; }
      status(e.message, true);
    } finally {
      if (l === link || !link) { busy = false; controls(); }
    }
  }
  el("Tab").onclick = () => {
    if (box.open || !enabled()) return;
    disconnect();
    const track = document.getElementById("trackName");
    el("Track").textContent = [...track.children].map(n => n.textContent.trim()).join(" ") || track.textContent;
    el("Sender").hidden = el("Accept").hidden = el("Grid").hidden = ready.hidden = true;
    el("Join").hidden = el("First").hidden = el("Receiver").hidden = false;
    el("Pair").hidden = false;
    relay.hidden = !globalThis.apexRelay;
    relay.open = false;
    el("InLabel").textContent = "Or paste a friend’s invite";
    el("Copy").textContent = "Copy";
    status("");
    controls();
    box.showModal();
    if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.RTCPeerConnection)
      failed("Use HTTPS or localhost in a browser with WebRTC support.");
  };
  el("ConnectRelay").onclick = () => {
    if (!globalThis.apexRelay || race || !box.open || relay.hidden) return;
    const code = ticket.value.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return status("Enter your one-use ticket.", true);
    const connection = connect();
    el("Pair").hidden = relay.hidden = true;
    try { connection.relay(code); }
    catch { failed("Relay unavailable. Try a direct race."); }
  };
  el("Create").onclick = () => exchange("create");
  el("Join").onclick = () => exchange("join");
  el("Accept").onclick = () => exchange("accept");
  input.oninput = controls;
  el("Copy").onclick = async () => {
    try { await navigator.clipboard.writeText(out.value); el("Copy").textContent = "Copied"; }
    catch { out.focus(); out.select(); status("Code selected. Copy it and send it privately."); }
  };
  ready.onclick = async () => {
    if (!race || preparing || race.localReady) return;
    const r = race;
    preparing = true;
    controls();
    status("Preparing both cars…");
    try {
      const world = await prepare(r);
      if (race === r && r.phase !== "void") r.ready(world);
    } catch (e) {
      if (race === r) r.fail(e.message);
    } finally { preparing = false; controls(); }
  };
  el("Leave").onclick = leave;
  box.oncancel = e => { e.preventDefault(); leave(); };
  el("Retire").onclick = () => {
    if (!race) return;
    race.retiring = true;
    el("Retire").disabled = true;
    el("Retire").textContent = "Retiring";
  };
  window.addEventListener("pagehide", () => {
    if (link || box.open) leave();
  });
  return {
    get race() { return race; },
    get open() { return box.open; },
    pump() {
      race?.pump();
      if (!race || el("Hud").hidden) return;
      const [a, b] = race.world.states;
      const d = (a.lapProgress - b.lapProgress) * (race.seat ? -1 : 1);
      const place = Math.abs(d) < 0.0001 ? "Side by side" : d > 0 ? "P1 / 2" : "P2 / 2";
      const gap = race.phase === "confirm" ? "Checking finish" : race.phase === "lights" ? "1 lap" :
        Math.abs(d) < 0.0001 ? "1 lap" : Math.abs(100 * d).toFixed(1) + "% " + (d > 0 ? "ahead" : "behind");
      if (el("Place").textContent !== place) el("Place").textContent = place;
      if (el("Gap").textContent !== gap) el("Gap").textContent = gap;
    },
  };
}
