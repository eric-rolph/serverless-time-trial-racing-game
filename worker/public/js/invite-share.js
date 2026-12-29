import { ROOM_CODE_RE } from "./online-room-protocol.js";

export const INVITE_ORIGIN = "https://sttr-referee.ericrolph.workers.dev";

export function roomLink(code, origin = location.origin) {
  if (origin !== INVITE_ORIGIN || typeof code !== "string" || !ROOM_CODE_RE.test(code)) return "";
  return INVITE_ORIGIN + "/?room=" + code;
}

// Read only a single locator. Opening the link never sends a join request.
export function roomFromSearch(search) {
  const codes = new URLSearchParams(search).getAll("room");
  if (!codes.length) return null;
  if (!/^[a-zA-Z2-9]{6}$/.test(codes[0])) return "";
  const code = codes[0].toUpperCase();
  return codes.length === 1 && ROOM_CODE_RE.test(code) ? code : "";
}

// Each panel owns its exact link. A delayed import, share or copy result
// cannot reveal a previous invite after cancellation or a change of seats.
export function inviteActions({ copy, qr, share, canvas, field, status }) {
  let url = "", task = 0, timer;
  function hide() {
    ++task;
    clearTimeout(timer);
    field.hidden = canvas.hidden = true;
    field.value = "";
    canvas.width = canvas.height = 0;
    qr.setAttribute("aria-expanded", "false");
    copy.textContent = "Copy link";
  }
  function selectLink() {
    field.value = url;
    field.hidden = false;
    field.focus();
    field.select();
    status("Select and copy the link, or show its QR code.");
  }
  copy.onclick = async () => {
    if (!url) return;
    const id = task;
    try {
      await navigator.clipboard.writeText(url);
      if (id !== task) return;
      if (!field.hidden) {
        field.hidden = true;
        field.value = "";
        status("Link copied.");
      }
      copy.textContent = "Copied";
      clearTimeout(timer);
      timer = setTimeout(() => { copy.textContent = "Copy link"; }, 1600);
    } catch { if (id === task) selectLink(); }
  };
  share.onclick = async () => {
    if (!url) return;
    const id = task;
    try { await navigator.share({ title: "Race in Apex", url }); }
    catch (e) { if (id === task && e.name !== "AbortError") selectLink(); }
  };
  qr.onclick = async () => {
    if (!url) return;
    if (!canvas.hidden || qr.getAttribute("aria-expanded") === "true") { hide(); return; }
    const id = ++task;
    qr.setAttribute("aria-expanded", "true");
    try {
      const source = new URL("./invite-qr.js", import.meta.url);
      const { drawInvite } = await import(source.href);
      if (id !== task) return;
      drawInvite(canvas, url);
      canvas.hidden = false;
      if (!field.hidden) {
        field.hidden = true;
        field.value = "";
        status("Scan to open the invitation.");
      }
    } catch {
      if (id !== task) return;
      hide();
      selectLink();
      status("QR code unavailable. Copy this link instead.");
    }
  };
  return next => {
    if (url !== next) { hide(); url = next; }
    copy.hidden = qr.hidden = !url;
    share.hidden = !url || typeof navigator.share !== "function";
  };
}
