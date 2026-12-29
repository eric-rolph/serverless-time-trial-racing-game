import { OnlineLink } from "./online-link.js";
import { inviteActions, roomFromSearch, roomLink, INVITE_ORIGIN } from "./invite-share.js";
import { exchangeDuel, takeDuel } from "./duel-invite.js";
import { OnlineRace, startInputClock } from "./online-race.js";
import { OnlineMultiRace, roomClassification } from "./online-multi.js";
import { ROOM_CODE_RE, randomRoomCode, sanitizeDriverLabel } from "./online-room-protocol.js";
import { OnlineTape, saveReview, lastSavedReview, clearReview, readReviewFile, downloadReview,
  reviewTarget, stageReview, takeReview } from "./online-review.js";
import { GridPractice } from "./grid-practice.js";
import { GRID_COLOURS, gridLabel, waitCount } from "./online-field.js";

// The dialog owns one connection across rematches. Opening it never contacts
// a server. Only creating or answering an invite starts ICE gathering.
export function onlineRoom({ event, enabled, prepare, start, finish, exit, pausePractice, observeHardware, advanceVerified, sample, watch, archive, replayOnly = false }) {
  const el = id => document.getElementById("online" + id);
  const box = el("Room"), out = el("Out"), input = el("In"), ready = el("Ready");
  const relay = el("Relay"), ticket = el("Ticket");
  const three = el("Three"), distance = el("Distance");
  const shareRoom = inviteActions({ copy: el("CopyLink"), qr: el("RoomShow"), share: el("RoomShare"),
    canvas: el("RoomQR"), field: el("RoomLink"), status });
  three.onchange = () => { distance.textContent = three.checked ? "3 laps" : "1 lap"; };
  let stopClock, nextInterval = 0, finished = null, presenting = null;
  const interval = el("Interval"), practice = el("Practice");
  const canInvite = () => !!(globalThis.isSecureContext && globalThis.crypto?.subtle && globalThis.RTCPeerConnection);
  const duelRules = el("Rules").textContent;
  const privateHint = el("PrivateHint").textContent;
  const quickAvailable = () => canInvite() && location.origin === INVITE_ORIGIN && !replayOnly;
  const shareDuel = inviteActions({ copy: el("DuelCopy"), qr: el("DuelShow"), share: el("DuelShare"),
    canvas: el("DuelQR"), field: el("DuelLink"), status });
  let incoming = takeDuel(), guestInvite = null, exchangeSocket = null;
  function setManual(manual) {
    el("DuelCreate").hidden = manual;
    el("Manual").hidden = !quickAvailable();
    el("Manual").textContent = manual ? "Use a one-time link" : "Use manual codes / offline LAN";
    el("Manual").setAttribute("aria-expanded", String(manual));
    el("Create").hidden = el("Receiver").hidden = !manual;
    el("PrivateHint").textContent = manual ? privateHint :
      "Apex exchanges connection details for you. Only share with someone you trust. Your friend may see your IP address.";
  }
  function clearDuel() {
    guestInvite = null;
    exchangeSocket?.close();
    exchangeSocket = null;
    shareDuel("");
    el("DuelOffer").hidden = el("DuelPreview").hidden = true;
  }
  let pinned = false;
  const localHint = el("Local").textContent;
  const describeGrid = () => { practice.textContent = el("Bots").checked ? "Race 3 AI" : "Race AI"; };
  el("Bots").onchange = describeGrid;
  let link, race, busy = false, preparing = false;
  if (replayOnly) {
    el("Tab").textContent = el("Title").textContent = "Replays";
    el("Badge").hidden = true;
  }
  function hideSwitch() {
    el("Switch").hidden = true;
    el("Circuit").onclick = null;
  }
  function status(msg, bad = false) {
    hideSwitch();
    el("Status").textContent = msg;
    el("Status").toggleAttribute("data-error", bad);
  }
  const clearCodes = () => { out.value = input.value = ticket.value = ""; };
  let log = null, reviewing = false, reader = null, markTimer;
  function files() {
    // Saved reviews belong to direct duels. A room host can start a
    // rematch while the result is pinned, even if we never chose Ready.
    el("Files").hidden = !!race?.isMulti || busy || preparing || !!link && !link.closed && race?.phase !== "done";
    const local = !!race?.practice;
    el("Download").hidden = el("Forget").hidden = local || !log;
    el("Import").hidden = local;
    el("Summary").hidden = !log;
    el("Review").hidden = !log?.tick;
    el("Summary").textContent = log ? [log.reason, (log.tick / 400).toFixed(2) + " s", ...(log.laps ? [log.laps + " laps"] : []), log.cars + " cars",
      log.incidents.length + (log.incidents.length === 1 ? " moment" : " moments")].join(" · ") : "";
    for (const b of el("Files").querySelectorAll("button")) b.disabled = !!reader;
  }
  function capture(r) {
    if (!r?.tape) return;
    const latest = r.tape.finish(r);
    r.tape = null;
    if (r.practice) {
      log = latest;
      el("Local").textContent = log?.tick ? "Replay stays until you leave or race again." : "";
    } else if (latest) {
      log = latest;
      el("Local").textContent = saveReview(log)
        ? "Last race on this device · 7 days"
        : "Storage unavailable. Save a file to keep this race.";
    }
    files();
  }
  async function review(file, transferred) {
    if (race?.isMulti || reader || reviewing || !box.open || el("Files").hidden) return;
    const job = reader = new AbortController();
    controls();
    status("Checking replay…");
    try {
      const selected = transferred ?? (file ? await readReviewFile(file) : log);
      job.signal.throwIfAborted();
      if (!selected?.tick) throw Error("No driving to replay.");
      if (selected.event !== event) {
        const target = reviewTarget(selected.event, event, globalThis.apexCircuit?.trackHash, await archive.index());
        job.signal.throwIfAborted();
        status("");
        el("Switch").hidden = false;
        el("Circuit").textContent = "Watch on " + target.name;
        el("Circuit").onclick = () => {
          // If tab storage is denied the destination opens its file picker
          // panel. A shared file never replaces the saved home race.
          if (!box.open || reader || busy || preparing) return;
          stageReview(selected);
          location.assign(location.pathname + target.query);
        };
        return;
      }
      await watch(selected, {
        practice: !!race?.practice && selected === log,
        signal: job.signal,
        onProgress: fraction => status("Checking replay · " + Math.round(fraction * 100) + "%"),
      });
      if (!job.signal.aborted) {
        reviewing = true;
        box.close();
        status("Replay verified locally.");
      }
    } catch (e) {
      if (!job.signal.aborted) status(e.message || "Could not check the replay.", true);
    } finally {
      if (reader === job) reader = null;
      controls();
    }
  }
  el("Review").onclick = () => review();
  el("Download").onclick = () => {
    if (race?.practice) return;
    try { downloadReview(log); } catch { status("Could not save the replay.", true); }
  };
  el("Forget").onclick = () => { if (race?.practice) return; clearReview(); log = null; files(); status("Replay cleared."); };
  el("Import").onclick = () => el("File").click();
  el("File").onchange = () => {
    const file = el("File").files[0];
    el("File").value = "";
    if (file) void review(file);
  };
  el("Mark").onclick = () => {
    if (race?.phase !== "live" || !race.tape) return;
    el("Mark").textContent = race.tape.mark() ? "Marked" : "Limit";
    clearTimeout(markTimer);
    markTimer = setTimeout(() => { el("Mark").textContent = "Mark"; }, 1200);
  };
  function controls() {
    files();
    el("DuelCreate").disabled = el("Manual").disabled = el("DuelJoin").disabled =
      !quickAvailable() || busy || preparing || !!reader || !!link || !!race;
    practice.disabled = replayOnly || !!race || busy || preparing || !!reader || !!link;
    el("Bots").disabled = three.disabled = busy || preparing || !!reader || !!link || !!race;
    el("Create").disabled = el("Stun").disabled = !canInvite() || three.disabled;
    el("Join").disabled = el("Accept").disabled = !canInvite() || busy || preparing || !!reader || !input.value.trim();
    ready.disabled = preparing || !!reader || !!race?.localReady;
  }
  let renderedRequests;
  function renderRequests(requests) {
    if (renderedRequests === requests) return;
    renderedRequests = requests;
    const list = el("Requests");
    list.replaceChildren();
    list.hidden = !requests?.length;
    for (const { id, name } of requests ?? []) {
      const label = document.createElement("span"), row = document.createElement("div");
      label.textContent = name + " wants to join";
      row.append(label);
      for (const allow of [false, true]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = allow ? "Let in" : "Decline";
        button.setAttribute("aria-label", button.textContent + " " + name);
        button.onclick = () => race?.admit(id, allow);
        row.append(button);
      }
      list.append(row);
    }
  }
  function disconnect() {
    clearDuel();
    if (box.hasAttribute("data-preview")) {
      box.removeAttribute("data-preview");
      el("RoomJoin").classList.remove("primary");
      el("Title").textContent = "Online race";
    }
    renderRequests(null);
    shareRoom("");
    stopClock?.();
    stopClock = null;
    link?.close();
    if (race?.practice) log = null;
    finished = presenting = null;
    pinned = false;
    link = race = null;
    busy = preparing = false;
    clearCodes();
  }
  function leave() {
    hideSwitch();
    reader?.abort();
    disconnect();
    el("Hud").hidden = true;
    if (box.open) box.close();
    exit();
  }
  function visibleResult() {
    if (race?.phase === "done") return race.result;
    if (pinned && race?.phase === "lobby") return finished;
    return null;
  }
  function failed(reason) {
    clearDuel();
    const result = visibleResult();
    if (result) {
      // An already agreed finish survives the other driver leaving,
      // even after a peer has opened the next lobby in the background.
      ready.hidden = true;
      const note = race.isMulti ? "Room disconnected" : "Rival left";
      status(result.reason + " · " + (result.tick / 400).toFixed(3) + " s · " + note);
      return;
    }
    if (race && race.phase !== "void") return race.fail(reason);
    link?.close();
    clearCodes();
    el("Pair").hidden = el("Grid").hidden = ready.hidden = el("Hud").hidden = true;
    if (!box.open && !reviewing) box.showModal();
    capture(race);
    files();
    relay.hidden = !globalThis.apexRelay || !!race || link?.relayed;
    finish();
    status(reason, true);
  }
  function renderSeats(r) {
    const container = el("Seats");
    const targetLaps = r.world?.laps ?? r.laps ?? 1;
    const winTick = Number.isFinite(r.result?.tick) ? r.result.tick : 0;
    const rows = r.result ? roomClassification(r) : r.seats;
    const nodes = rows.map(s => {
      const row = document.createElement("div");
      row.className = "netSeatRow" + (s.seat === r.seat ? " is-you" : "") + (s.out ? " is-out" : "");
      row.style.setProperty("--seat-color", GRID_COLOURS[s.seat % GRID_COLOURS.length]);
      if (r.result) {
        const pos = document.createElement("span");
        pos.className = "netSeatPos";
        pos.textContent = s.out ? "OUT" : "P" + s.place;
        row.append(pos);
      }
      const name = document.createElement("span");
      name.className = "netSeatName";
      name.textContent = s.name || ("Driver " + (s.seat + 1));
      row.append(name);
      if (s.seat === r.seat) {
        const you = document.createElement("span");
        you.className = "netSeatTag";
        you.textContent = "You";
        row.append(you);
      }
      if (s.seat === r.host) {
        const host = document.createElement("span");
        host.className = "netSeatTag";
        host.textContent = "Host";
        row.append(host);
      }
      const state = document.createElement("span");
      state.className = "netSeatTag";
      if (r.result) {
        if (s.won) { state.textContent = "Winner"; state.classList.add("win"); }
        else if (s.finished && r.result.reason === "Dead heat") state.textContent = "Tie";
        else if (s.finished && winTick > 0 && s.finishTick >= winTick) { state.textContent = "+" + ((s.finishTick - winTick) / 400).toFixed(3) + " s"; }
        else if (Number.isFinite(s.progress) && s.progress > 0) { state.textContent = Math.min(99, Math.floor((s.progress / targetLaps) * 100)) + "%"; }
        else { state.textContent = "0%"; }
      } else if (s.reconnecting) {
        state.textContent = "Reconnecting";
        state.classList.add("warn");
      } else if (s.ready) {
        state.textContent = "Ready";
        state.classList.add("ready");
      } else {
        state.textContent = "Grid " + (s.seat + 1);
      }
      row.append(state);
      const ping = document.createElement("span");
      const rtt = s.rtt || 0;
      ping.className = "netSeatPing" + (rtt > 0 ? (rtt < 50 ? " good" : rtt <= 110 ? " mid" : " bad") : "");
      ping.textContent = rtt > 0 ? rtt + "ms" : "—";
      row.append(ping);
      return row;
    });
    container.replaceChildren(...nodes);
  }
  function change(r) {
    if (r !== race) return;
    if (stopClock && r.phase !== "live") { stopClock(); stopClock = null; }
    if (r.phase === "paused") return pausePractice();
    if (r.phase === "void") return failed(r.error);
    if (r.isMulti) {
      // A peer can request a new grid while we watch the finish. Keep the
      // original classified rows (including our seat) until we leave them.
      if (pinned && (r.phase === "lobby" || r.phase === "done")) {
        if (link?.closed) return failed("Room disconnected.");
        const note = r.desyncTick == null ? "" : " · Desync at tick " + r.desyncTick;
        status(finished.reason + note + (r.phase === "lobby" ? " · Rematch available" : ""));
        return;
      }
      if (r.phase === "lights") {
        shareRoom("");
        renderRequests(null);
        pinned = false;
        if (!r.world && !preparing) {
          preparing = true;
          status("Preparing the grid (" + r.cars + " drivers)…");
          prepare(r).then(world => {
            if (race === r && r.phase !== "void") {
              r.world = world;
              box.close();
              interval.textContent = "";
              nextInterval = 0;
              el("Hud").toggleAttribute("data-multi", r.laps > 1);
              el("Hud").hidden = false;
              el("Retire").disabled = false;
              el("Retire").textContent = "Retire";
              el("Mark").disabled = true;
              start(r);
              if (r.phase === "live") stopClock ??= startInputClock(r, observeHardware);
            }
          }).catch(e => { if (race === r) r.fail(e.message); })
            .finally(() => { preparing = false; });
        }
        return;
      }
      if (r.phase === "live") { if (r.world) stopClock ??= startInputClock(r, observeHardware); return; }
      clearCodes();
      el("Pair").hidden = relay.hidden = true;
      el("Grid").hidden = ready.hidden = false;
      el("ClassicRows").hidden = true;
      el("RoomBar").hidden = r.phase !== "lobby";
      el("CodeOut").textContent = r.code;
      shareRoom(r.phase === "lobby" ? roomLink(r.code) : "");
      el("Seats").hidden = false;
      const isHost = r.seat === r.host && !r.result;
      el("HostBar").hidden = !isHost;
      renderRequests(isHost ? r.requests : null);
      if (isHost) {
        el("LapsToggle").textContent = r.laps === 3 ? "3 laps (switch)" : "1 lap (switch)";
        el("StartNow").disabled = r.seats.filter(s => s.connected).length < 2;
      }
      distance.textContent = r.laps === 3 ? "3 laps" : "1 lap";
      el("BotRow").hidden = true;
      el("Rules").hidden = !!r.result;
      el("Rules").textContent = "Stay in this tab. Retiring puts you out. The race ends at the first finish or when one driver remains.";
      el("Quality").hidden = false;
      el("Quality").textContent = r.seats.length + "/8 drivers · " + r.rtt + " ms RTT · lead " + r.inputLeadMs + " ms · hub seal " + r.sealWaitMs + " ms";
      renderSeats(r);
      ready.textContent = r.result ? "Rematch" : r.localReady ? "Ready ✓" : "Ready";
      el("Verdict").hidden = !r.result;
      if (r.result) {
        const { winner, reason } = r.result;
        el("Verdict").textContent = winner === -1 ? reason
          : winner === r.seat ? "You win" : r.driverName(winner) + " wins";
        el("Hud").hidden = true;
        if (finished !== r.result) {
          const result = finished = r.result;
          pinned = true;
          const reveal = () => {
            if (r === race && pinned && finished === result && !box.open && !reviewing) box.showModal();
          };
          if (!finish(r, reveal)) reveal();
        }
        if (link?.closed) failed("Room disconnected.");
        else status(reason + (r.desyncTick != null ? " · Desync at tick " + r.desyncTick : ""));
      } else {
        status(r.localReady ? "Waiting for other drivers…" : isHost
          ? "Share the room and let in drivers you recognize." : "Choose Ready when you’re set to race.");
      }
      controls();
      return;
    }
    el("ClassicRows").hidden = false;
    el("Rules").textContent = duelRules;
    el("RoomBar").hidden = el("HostBar").hidden = el("Seats").hidden = true;
    if (r.phase === "lights") {
      if (r.practice) log = null;
      r.tape = new OnlineTape(r);
      el("Mark").disabled = true;
      el("Mark").textContent = "Mark";
      box.close();
      interval.textContent = "";
      nextInterval = 0;
      el("Hud").toggleAttribute("data-multi", r.laps > 1);
      el("Hud").hidden = false;
      el("Retire").disabled = false;
      el("Retire").textContent = "Retire";
      start(r);
      return;
    }
    if (r.phase === "live") { stopClock ??= startInputClock(r, observeHardware, advanceVerified); el("Mark").disabled = false; return; }
    if (r.phase === "sync") return status("Synchronising the start lights…");
    clearCodes();
    el("Pair").hidden = relay.hidden = true;
    el("Grid").hidden = ready.hidden = false;
    distance.textContent = r.laps === 3 ? "3 laps" : "1 lap";
    el("BotRow").hidden = r.cars !== 4;
    el("Rules").hidden = !!r.result;
    el("Quality").hidden = !!r.practice || r.round !== 1 || !!r.localReady && r.testTimes.length < 3;
    if (!r.testTimes.length) el("Quality").textContent = "Checking connection…";
    el("Mine").textContent = r.localReady ? "Ready" : "Grid " + (r.seat + 1);
    el("Peer").textContent = r.practice ? "AI 1" : r.peerReady ? "Ready" : "Grid " + (2 - r.seat);
    ready.textContent = r.practice ? "Race again" : r.round > 1 ? "Rematch" : "Ready";
    el("Verdict").hidden = !r.result;
    if (r.result) {
      const { winner, reason } = r.result;
      const out = r.practice && r.world.out[0];
      const won = r.practice || winner >= 2 ? gridLabel(winner, r.practice) + " wins" : "Rival wins";
      el("Verdict").textContent = out ? "You’re out" : r.practice && reason === "Retirement" ? "Retired"
        : winner === -1 ? reason : winner === r.seat ? "You win" : won;
      el("Hud").hidden = true;
      // A rematch request may arrive during the winner's lap. Seal the
      // tape first and leave the network running while the film plays.
      if (finished !== r.result) {
        const result = finished = r.result;
        capture(r);
        presenting = result;
        if (!finish(r, () => {
          if (r !== race || presenting !== result || r.result !== result) return;
          presenting = null;
          if (!box.open && !reviewing) box.showModal();
        })) presenting = null;
      }
      if (!presenting && !box.open && !reviewing) box.showModal();
      if (r.practice) status(out ? r.world.incidents.findLast(e => e.seats.includes(0))?.kind ?? "Out" : "");
      else status(r.peerReady ? "Rival ready for a rematch." : "Agreed · " + r.delay + " ms buffer · " + waitCount(r.stalls));
    } else status(r.localReady ? "Waiting for your rival…" : r.peerReady ? "Rival ready. Take your place on the grid." : link.relayed ? "Relay connected. Choose Ready to race." : "Connected directly. Choose Ready to race.");
    controls();
  }
  function connect(seat, quick = false) {
    disconnect();
    const l = link = new OnlineLink({
      stun: el("Stun").checked,
      onOpen(assignedSeat = seat) {
        if (l !== link) return;
        if (quick) {
          clearDuel();
          busy = false;
          el("Title").textContent = "Direct duel";
        }
        race = new OnlineRace({ event, seat: assignedSeat, cars: el("Bots").checked ? 4 : 2,
          laps: three.checked ? 3 : 1, relayed: l.relayed, send: p => l.send(p), change, sample });
        race.open();
      },
      onStatus: msg => { if (!quick && l === link) status(msg); },
      onMessage: p => { if (l === link) race?.receive(p); },
      onClose: msg => { if (l === link) failed(msg); },
    });
    return l;
  }
  function quickDuel(invite) {
    if (busy || preparing || race || reader || link || !box.open || !quickAvailable()) return;
    if (invite) el("Stun").checked = el("DuelStun").checked;
    const l = connect(invite ? 1 : 0, true);
    busy = true;
    el("Title").textContent = "Direct duel";
    el("Pair").hidden = relay.hidden = true;
    controls();
    status(invite ? "Checking your invitation…" : "Creating a private link…");
    const fail = message => {
      if (l !== link || race) return;
      busy = false;
      failed(message);
    };
    try {
      exchangeSocket = exchangeDuel({
        invite, link: l, fail, progress: status,
        publish(url) {
          if (l !== link) return;
          shareDuel(url);
          el("DuelOffer").hidden = !url;
          if (url) {
            status("Waiting for your friend…");
            el("DuelCopy").focus();
          }
        },
      });
    } catch { fail("Unable to open this invitation. Try a hosted room or manual codes."); }
  }
  el("DuelCreate").onclick = () => quickDuel(null);
  el("DuelJoin").onclick = () => { if (guestInvite) quickDuel(guestInvite); };
  el("Manual").onclick = () => {
    if (busy || preparing || race || reader || link || !quickAvailable()) return;
    setManual(el("Create").hidden);
    // Manual exchange must be usable without external ICE traffic.
    if (!el("Create").hidden) el("Stun").checked = false;
    input.value = "";
    controls();
  };
  async function exchange(mode) {
    if (busy || preparing || race || reader || replayOnly || !canInvite()) return;
    hideSwitch();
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
  function openRoom() {
    if (box.open || !enabled()) return;
    disconnect();
    log = lastSavedReview();
    el("Local").textContent = localHint;
    if (!replayOnly) el("Title").textContent = "Online race";
    describeGrid();
    three.checked = false;
    distance.textContent = "1 lap";
    const track = document.getElementById("trackName");
    el("Track").textContent = [...track.children].map(n => n.textContent.trim()).join(" ") || track.textContent;
    el("Sender").hidden = el("Accept").hidden = el("Grid").hidden = ready.hidden = true;
    el("Join").hidden = el("First").hidden = el("Receiver").hidden = false;
    el("Pair").hidden = replayOnly;
    setManual(!quickAvailable());
    el("Multi").hidden = replayOnly;
    el("Multi").open = false;
    el("ClassicRows").hidden = false;
    el("RoomBar").hidden = el("HostBar").hidden = el("Seats").hidden = true;
    try {
      const savedName = localStorage.getItem("apex.online.name") || localStorage.getItem("sttr-driver-name") || "";
      if (savedName && !el("DriverName").value) el("DriverName").value = sanitizeDriverLabel(savedName, "");
    } catch { /* storage blocked */ }
    relay.hidden = replayOnly || !globalThis.apexRelay;
    relay.open = false;
    el("InLabel").textContent = "Or paste a friend’s invite";
    el("Copy").textContent = "Copy";
    status("");
    controls();
    box.showModal();
    if (!replayOnly && !canInvite()) {
      el("Receiver").hidden = relay.hidden = true;
      status("Invites need HTTPS and WebRTC. You can race AI here.");
    }
    return true;
  }
  el("Tab").onclick = openRoom;
  el("ConnectRelay").onclick = () => {
    if (replayOnly || !globalThis.apexRelay || reader || race || !box.open || relay.hidden) return;
    const code = ticket.value.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return status("Enter your one-use ticket.", true);
    const connection = connect();
    distance.textContent = "1 lap";
    el("Pair").hidden = relay.hidden = true;
    try { connection.relay(code); }
    catch { failed("Relay unavailable. Try a direct race."); }
  };
  el("Create").onclick = () => exchange("create");
  el("Join").onclick = () => exchange("join");
  el("Accept").onclick = () => exchange("accept");
  function openMultiRoom(code, create = false) {
    if (busy || preparing || race || reader || replayOnly) return;
    const clean = String(code || "").trim().toUpperCase();
    if (!ROOM_CODE_RE.test(clean)) return status("Enter a 6-character room code.", true);
    disconnect();
    const chosenName = sanitizeDriverLabel(el("DriverName").value, "");
    try { if (chosenName) localStorage.setItem("apex.online.name", chosenName); } catch { /* ignore */ }
    const wsBase = (globalThis.apexRoomUrl || location.origin.replace(/^http/, "ws")).replace(/\/$/, "");
    const RECONNECT_DELAYS_MS = [450, 900, 1500, 2200, 3000];
    let socket, closedByUser = false, reconnecting = false, reconnectAttempt = 0, reconnectTimer = null;
    const r = race = new OnlineMultiRace({
      event,
      name: chosenName,
      laps: three.checked ? 3 : 1,
      sendText: obj => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(obj)); },
      sendBinary: bytes => { if (socket?.readyState === WebSocket.OPEN) socket.send(bytes); },
      change,
      sample,
    });
    // The last ordered group can be waiting for a paint when a socket
    // closes. It is already here. A rejoin is unavailable after "end".
    function keepFinish() {
      const onResults = visibleResult();
      if (!onResults && !r.terminal) return false;
      r.nextGrid = null;
      link.close();
      if (onResults) failed("Room disconnected.");
      return true;
    }
    function dial(isRejoin) {
      if (closedByUser || race !== r || keepFinish()) return;
      try {
        socket = new WebSocket(wsBase + "/api/room/" + clean + (isRejoin ? "?rejoin=1" : ""));
        socket.binaryType = "arraybuffer";
      } catch {
        reconnecting = false;
        return failed("Could not open room connection.");
      }
      socket.onopen = () => {
        if (closedByUser || race !== r || keepFinish()) return;
        if (isRejoin && (r.phase === "live" || r.phase === "lights") && r.rejoinToken) r.rejoin();
        else {
          r.open(create);
          create = false; // A reconnect can never create a new room.
        }
      };
      socket.onmessage = ({ data }) => {
        if (race !== r) return;
        if (typeof data === "string") {
          let msg;
          try { msg = JSON.parse(data); } catch { return; }
          if (msg.t === "waiting") {
            reconnecting = false;
            status("Waiting for the host of " + clean + " to let you in…");
            return;
          }
          if (msg.t === "welcome" || msg.t === "rejoined") {
            reconnecting = false;
            reconnectAttempt = 0;
          }
          r.receiveText(msg);
        } else if (data instanceof ArrayBuffer) {
          r.receiveBinary(new Uint8Array(data));
        }
      };
      socket.onerror = () => { /* onclose handles reconnect/fail */ };
      socket.onclose = () => {
        if (closedByUser || race !== r || r.phase === "void" || keepFinish()) return;
        const recoverable = (r.phase === "lobby") || (r.rejoinToken && (r.phase === "lights" || r.phase === "live"));
        if (recoverable && reconnectAttempt < RECONNECT_DELAYS_MS.length) {
          const delay = RECONNECT_DELAYS_MS[reconnectAttempt++];
          reconnecting = true;
          status("Reconnecting to room " + clean + " (" + reconnectAttempt + "/" + RECONNECT_DELAYS_MS.length + ")…");
          reconnectTimer = setTimeout(() => { reconnectTimer = null; dial(r.phase !== "lobby"); }, delay);
          return;
        }
        reconnecting = false;
        failed("Disconnected from room " + clean + ".");
      };
    }
    link = {
      relayed: true,
      get closed() { return !socket || socket.readyState >= WebSocket.CLOSING; },
      close() {
        closedByUser = true;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        reconnecting = false;
        try { socket?.close(1000, "leave"); } catch { /* ignore */ }
      },
    };
    el("Pair").hidden = relay.hidden = true;
    status(create ? "Creating room…" : "Requesting access to " + clean + "…");
    dial(false);
  }
  el("RoomCreate").onclick = () => openMultiRoom(randomRoomCode(), true);
  el("DriverName").onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing && box.hasAttribute("data-preview")) {
      e.preventDefault();
      el("RoomJoin").focus();
    }
  };
  el("RoomJoin").onclick = () => openMultiRoom(el("RoomCode").value);
  el("RoomCode").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); el("RoomJoin").click(); } };
  el("CopyCode").onclick = async () => {
    if (!race?.code) return;
    try { await navigator.clipboard.writeText(race.code); el("CopyCode").textContent = "Copied"; }
    catch { status("Room code: " + race.code); }
    setTimeout(() => { el("CopyCode").textContent = "Copy code"; }, 1400);
  };
  el("LapsToggle").onclick = () => {
    if (race?.isMulti && race.seat === race.host) race.setLaps(race.laps === 3 ? 1 : 3);
  };
  el("StartNow").onclick = () => {
    if (race?.isMulti && race.seat === race.host) race.startNow();
  };
  input.oninput = controls;
  el("Copy").onclick = async () => {
    try { await navigator.clipboard.writeText(out.value); el("Copy").textContent = "Copied"; }
    catch { out.focus(); out.select(); status("Code selected. Copy it and send it privately."); }
  };
  practice.onclick = () => {
    if (!box.open || replayOnly || busy || preparing || race || link || reader || reviewing) return;
    clearCodes();
    log = null;
    el("Title").textContent = "AI practice";
    el("Pair").hidden = relay.hidden = true;
    race = new GridPractice({ event, sample, change, cars: el("Bots").checked ? 4 : 2, laps: three.checked ? 3 : 1 });
    return prepareGrid();
  };
  ready.onclick = prepareGrid;
  async function prepareGrid() {
    if (!race || preparing || reader || reviewing || race.localReady) return;
    if (race.isMulti && link?.closed && visibleResult()) return failed("Room disconnected.");
    if (race.isMulti) {
      if (pinned && race.phase === "lobby") { pinned = false; change(race); }
      else if (race.phase === "done") { pinned = false; race.requestRematch(); }
      else race.ready(null);
      return;
    }
    const r = race;
    preparing = true;
    controls();
    status("Preparing the grid…");
    try {
      const world = await prepare(r);
      if (race === r && r.phase !== "void") r.ready(world);
    } catch (e) {
      if (race === r) r.fail(e.message);
    } finally { if (race === r) { preparing = false; controls(); } }
  }
  el("Leave").onclick = leave;
  box.oncancel = e => { e.preventDefault(); leave(); };
  el("Retire").onclick = () => {
    if (!race) return;
    race.retiring = true;
    el("Retire").disabled = true;
    el("Retire").textContent = "Retiring";
  };
  window.addEventListener("pagehide", () => {
    if (link || race || box.open) leave();
  });
  return {
    get race() { return race; },
    leavePractice() {
      if (race?.practice && race.phase === "paused") leave();
    },
    // Present the invitation after the first frame. Loading a circuit can
    // take minutes on a cold device. Only Join opens a connection.
    openInvitation() {
      if (replayOnly) return;
      if (incoming !== null) {
        const invite = incoming;
        incoming = null;
        if (!openRoom()) return;
        box.setAttribute("data-preview", "duel");
        el("Title").textContent = "Duel invitation";
        distance.textContent = "1 or 3 laps";
        el("Pair").hidden = true;
        if (!invite || !quickAvailable()) {
          status(invite ? "Direct duels require a browser with WebRTC." : "Invalid invitation. Ask for a fresh link.", true);
          el("Leave").focus();
          return;
        }
        guestInvite = invite;
        el("DuelPreview").hidden = false;
        el("DuelJoin").focus();
        return;
      }
      const code = roomFromSearch(location.search);
      if (code === null || !openRoom()) return;
      box.setAttribute("data-preview", "room");
      el("Title").textContent = "Room invitation";
      el("RoomJoin").classList.add("primary");
      distance.textContent = "1 or 3 laps";
      el("Multi").open = true;
      el("RoomCode").value = code;
      if (code) {
        el("DriverName").value ? el("RoomJoin").focus() : el("DriverName").focus();
      } else {
        status("Invalid room link. Ask the host for the six-character code.", true);
        el("RoomCode").focus();
      }
    },
    openTransfer() {
      if (!openRoom()) return;
      const pending = takeReview(event);
      if (pending) void review(null, pending);
      else status("Choose the replay file again.");
    },
    resume() {
      reviewing = false;
      if (!box.open) box.showModal();
      controls();
    },
    get open() { return box.open; },
    showStandings(board, now) {
      if (!race || el("Hud").hidden) {
        if (interval.textContent) interval.textContent = "";
        return;
      }
      const row = board.player;
      const place = row.out ? "Out" : "P" + row.pos + " / " + race.cars;
      const gap = race.phase === "confirm" ? "Checking finish" : race.laps > 1 ? "Lap " + row.lap + "/" + race.laps : "1 lap";
      if (el("Place").textContent !== place) el("Place").textContent = place;
      if (el("Gap").textContent !== gap) el("Gap").textContent = gap;
      if (race.phase !== "live" || row.out || row.finished) {
        if (interval.textContent) interval.textContent = "";
      } else if (now >= nextInterval) {
        nextInterval = now + 100;
        const text = board.interval();
        if (interval.textContent !== text) interval.textContent = text;
      }
    },
    pump() {
      // A closing socket cannot send a rematch. A quiet room can stay
      // in CLOSING for seconds before the browser dispatches close.
      if (pinned && !ready.hidden && link?.closed && visibleResult()) failed("Room disconnected.");
      race?.pump();
      if (race?.phase === "lobby" && !race.isMulti && race.round === 1 && race.testTimes.length >= 3) {
        const peak = Math.ceil(Math.max(...race.testTimes));
        const quality = peak <= 50 ? "Good connection" : peak <= 80 ? "Some delay" : "Expect steering delay";
        const label = quality + " · " + peak + " ms peak";
        if (el("Quality").textContent !== label) el("Quality").textContent = label;
      }
      if (!race || el("Hud").hidden) return;
      const pingEl = el("Ping");
      if (race.isMulti) {
        const m = race.metrics();
        const ghosts = m.ghostedCount;
        const label = ghosts ? ghosts + (ghosts === 1 ? " ghost" : " ghosts") : m.rtt + " ms";
        if (pingEl.textContent !== label) pingEl.textContent = label;
        pingEl.toggleAttribute("data-good", !ghosts && m.rtt < 50);
        pingEl.toggleAttribute("data-slow", ghosts > 0 || (m.rtt >= 50 && m.rtt <= 110));
        pingEl.toggleAttribute("data-bad", m.rtt > 110);
        pingEl.title = `Room ${m.code} · RTT ${m.rtt}ms ±${m.jitterMs}ms · lead ${m.inputLeadMs}ms · seal ${m.sealWaitMs}ms · rb ${m.rollbacks} (${m.selectiveRollbacks} sel / ${m.fullRollbacks} full) · hits ${m.predictionHits}`;
        return;
      }
      const lagging = race.waitAt != null && race.now() - race.waitAt > 80;
      const ping = race.practice ? "AI" : lagging ? "Waiting" : race.exchange + " ms";
      if (pingEl.textContent !== ping) {
        pingEl.textContent = ping;
        pingEl.removeAttribute("data-good");
        pingEl.removeAttribute("data-bad");
        pingEl.toggleAttribute("data-slow", lagging || race.exchange > 80);
      }
    },
  };
}
