// Only a one-time guest credential goes in the URL fragment. Neither the
// Worker nor a link preview sees it in the HTTP request. Signaling uses a
// separate, short-lived socket. The race itself stays on OnlineLink.
import { INVITE_ORIGIN } from "./invite-share.js";

const ID = /^[A-Za-z0-9_-]{16}$/;
const KEY = /^[A-Za-z0-9_-]{22}$/;
const unavailable = "This invite is unavailable or already used. Ask for a new link.";
const stopped = "The invitation was cancelled. Ask your friend for a new link.";
const expired = "The invitation expired. Make a fresh invitation.";
const noRoute = "Couldn’t connect directly. Try a hosted room or use manual codes on your LAN.";

function valid(value) {
  return typeof value?.id === "string" && ID.test(value.id) &&
    typeof value.key === "string" && KEY.test(value.key);
}

export function duelLink(invite, origin = location.origin) {
  return origin === INVITE_ORIGIN && valid(invite)
    ? INVITE_ORIGIN + "/#duel=" + invite.id + "." + invite.key : "";
}

// null means a normal page, false means an invalid or ambiguous invite.
// Strip the fragment before the app can copy a page address for other use.
export function takeDuel(loc = location, nav = history) {
  const hash = loc.hash;
  if (hash !== "#duel" && !hash.startsWith("#duel=")) return null;
  try { nav.replaceState(nav.state, "", loc.pathname + loc.search); }
  catch { return false; }
  if (loc.origin !== INVITE_ORIGIN || loc.pathname !== "/" || loc.search || hash.length !== 45) return false;
  const [id, key] = hash.slice(6).split(".");
  return valid({ id, key }) ? { id, key } : false;
}

// The owner calls close on cancellation, page exit or data channel open.
// Ignore late browser promises and avoid putting signaling details in errors.
export function exchangeDuel({ invite = null, link, publish, progress, fail }) {
  if (location.origin !== INVITE_ORIGIN || (invite !== null && !valid(invite))) throw Error(unavailable);
  const host = invite === null;
  const socket = new WebSocket(INVITE_ORIGIN.replace("https:", "wss:") + "/api/duel" + (host ? "" : "/" + invite.id));
  let step = "opening", timer;
  function deadline(ms, message) {
    clearTimeout(timer);
    timer = setTimeout(() => stop(message), ms);
  }
  function stop(message) {
    if (step === "done") return;
    step = "done";
    clearTimeout(timer);
    invite = null;
    socket.onmessage = socket.onopen = socket.onerror = socket.onclose = null;
    try { socket.close(1000); } catch { /* already closed */ }
    publish("");
    if (message) fail(message);
  }
  function send(data) {
    if (socket.readyState !== WebSocket.OPEN) return stop(stopped);
    try { socket.send(JSON.stringify(data)); } catch { stop(stopped); }
  }
  deadline(12000, noRoute);
  socket.onopen = () => {
    if (host) { step = "creating"; return; }
    step = "claiming";
    send({ t: "claim", key: invite.key });
    invite = null;
    // The host must gather its ICE candidates before it can send an offer.
    if (step === "claiming") deadline(30000, unavailable);
  };
  socket.onerror = () => stop(noRoute);
  socket.onclose = ({ code }) => {
    // The Worker closes after forwarding the answer. ICE/DTLS can still be
    // negotiating, so the data-channel deadline stays in force until onOpen.
    if (code === 1000 && step === "connecting") return;
    stop(code === 4001 ? unavailable : code === 4002 ? expired : code === 4003 ? stopped : noRoute);
  };
  socket.onmessage = async ({ data }) => {
    if (step === "done") return;
    try {
      if (typeof data !== "string" || data.length > 33000) return stop(noRoute);
      const msg = JSON.parse(data);
      if (step === "creating" && msg.t === "invite" && msg.ttl === 180 && valid(msg)) {
        step = "waiting";
        deadline(msg.ttl * 1000, expired);
        publish(duelLink(msg));
        return;
      }
      if (step === "waiting" && msg.t === "claimed") {
        step = "offering";
        publish("");
        progress("Your friend joined. Finding a direct connection…");
        const code = await link.invite();
        if (step !== "offering") return;
        step = "offered";
        send({ t: "offer", code });
        return;
      }
      if (step === "claiming" && msg.t === "offer") {
        step = "answering";
        progress("Finding a direct connection…");
        const code = await link.join(msg.code);
        if (step !== "answering") return;
        step = "connecting";
        deadline(30000, noRoute);
        send({ t: "answer", code });
        return;
      }
      if (step === "offered" && msg.t === "answer") {
        step = "connecting";
        deadline(30000, noRoute);
        progress("Connecting to your friend…");
        await link.accept(msg.code);
        return;
      }
      stop(noRoute);
    } catch { stop(noRoute); }
  };
  return { close: () => stop() };
}
