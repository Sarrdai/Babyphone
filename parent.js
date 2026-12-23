"use strict";

const parent_ = {
  roomId: null,
  peer: null,
  conn: null,
  call: null,
  attemptStarted: 0,
  startedAt: 0,
  packets: 0,
  lastAudio: 0,       // last time audio packets arrived
  lastMicrophone: 0,  // last time the baby device reported a working microphone
  everConnected: false,
  silenced: false,
  baby: {},
};
const ATTEMPT_TIMEOUT_MS = 10000;
const ALARM_AFTER_MS = 10000;
const FRESH_MS = 5000;

function connectToBaby() {
  const p = parent_;
  p.attemptStarted = Date.now();
  p.conn?.close();
  p.call?.close();
  p.conn = p.call = null;

  if (!p.peer || p.peer.destroyed) return openParentPeer();
  if (!p.peer.open) return keepRegistered(p.peer);

  const conn = p.conn = p.peer.connect(p.roomId, { serialization: "json", reliable: true });
  if (!conn) return;
  conn.on("data", message => {
    if (conn !== p.conn) return;
    p.baby = message;
    if (message.microphone) p.lastMicrophone = Date.now();
  });
  conn.on("error", e => console.warn("connection", e.type));
}

function openParentPeer() {
  const peer = parent_.peer = new Peer(peerOptions());
  peer.on("open", () => { if (!isHealthy()) connectToBaby(); });
  peer.on("error", e => console.warn("peer", e.type));
  // The baby device sends the media call once the data channel is open.
  peer.on("call", call => {
    if (call.peer !== parent_.roomId) return call.close();
    parent_.call?.close();
    parent_.call = call;
    parent_.packets = 0;
    call.on("stream", stream => {
      if (call !== parent_.call || $("remote").srcObject === stream) return;
      $("remote").srcObject = stream;
      attachMeter(stream);
      playRemote();
    });
    call.answer();
  });
}

function playRemote() {
  $("remote").play().then(
    () => { $("unblock").hidden = true; },
    e => { if (e.name === "NotAllowedError") $("unblock").hidden = false; });
}

async function measureAudio() {
  const connection = parent_.call?.peerConnection;
  if (!connection || connection.connectionState === "closed") return;
  let packets = 0;
  (await connection.getStats()).forEach(r => {
    if (r.type === "inbound-rtp" && r.kind === "audio") packets += r.packetsReceived;
  });
  if (packets > parent_.packets) parent_.lastAudio = Date.now();
  parent_.packets = packets;
}

const age = timestamp => Date.now() - timestamp;
const isHealthy = () => age(parent_.lastAudio) < FRESH_MS && age(parent_.lastMicrophone) < FRESH_MS;

function beep() {
  const start = audioContext.currentTime;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  oscillator.type = "square";
  oscillator.frequency.setValueAtTime(880, start);
  oscillator.frequency.setValueAtTime(660, start + 0.3);
  gain.gain.value = 0.5;
  oscillator.connect(gain).connect(audioContext.destination);
  oscillator.start(start);
  oscillator.stop(start + 0.6);
  navigator.vibrate?.(500);
}

function renderParent(alarm) {
  const p = parent_;
  const status = $("parentStatus");
  if (isHealthy()) {
    setStatus(status, "Verbunden", "ok");
  } else if (alarm) {
    const microphoneProblem = age(p.lastAudio) < FRESH_MS && p.baby.microphone === false;
    setStatus(status, microphoneProblem ? "Mikrofon am Baby-Handy ausgefallen!" : "Verbindung verloren! Verbinde neu …", "bad");
  } else if (!p.everConnected && age(p.startedAt) > 20000) {
    setStatus(status, "Baby-Handy nicht gefunden. Läuft die Seite dort, und sind beide im selben WLAN (kein Gastnetz)?", "bad");
  } else {
    setStatus(status, "Verbinde …");
  }

  const { battery, charging } = p.baby;
  $("info").textContent = battery == null ? ""
    : `Akku am Baby-Handy: ${Math.round(battery * 100)} %${charging ? " (lädt)" : battery < 0.2 ? " – bitte laden!" : ""}`;
  $("silence").hidden = !alarm || p.silenced;
}

async function parentTick() {
  const p = parent_;
  keepAwake();
  if (audioContext.state !== "running") audioContext.resume();
  try { await measureAudio(); } catch (e) { console.warn(e); }

  if (p.conn?.open) p.conn.send({ ping: true });
  if (p.peer) keepRegistered(p.peer);
  if ($("remote").srcObject && $("remote").paused) playRemote();

  if (isHealthy()) {
    p.everConnected = true;
    p.silenced = false;
  } else if (age(p.attemptStarted) > ATTEMPT_TIMEOUT_MS) {
    // Keep a working link when only the microphone is down.
    if (age(p.lastAudio) > FRESH_MS) connectToBaby();
  }

  const alarm = p.everConnected && !isHealthy()
    && (age(p.lastAudio) > ALARM_AFTER_MS || age(p.lastMicrophone) > ALARM_AFTER_MS);
  if (alarm && !p.silenced) {
    $("dim").hidden = true;
    beep();
  }
  renderParent(alarm);
}

function startParent(roomId) {
  $("join").hidden = true;
  $("parent").hidden = false;
  parent_.roomId = roomId;
  parent_.startedAt = Date.now();
  unlockAudio();
  $("remote").play().catch(() => {}); // unlocks later playback on iOS
  runMeter($("parentLevel"));
  connectToBaby();
  parentTick();
  setInterval(parentTick, TICK_MS);

  $("unblock").onclick = () => { unlockAudio(); playRemote(); };
  $("silence").onclick = () => { parent_.silenced = true; $("silence").hidden = true; };
  $("testAlarm").onclick = beep;
}
