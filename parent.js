"use strict";

const gate = { delay: null, gain: null, threshold: 0, lastLoud: 0, open: true };
const GATE_HOLD_MS = 3000;

const parent_ = {
  roomId: null,
  peer: null,
  conn: null,
  call: null,
  attemptStarted: 0,
  startedAt: 0,
  packets: 0,
  lastAudio: 0,       // last time audio packets arrived
  lastMessage: 0,     // last sign of life on the data channel
  lastMicrophone: 0,  // last time the baby device reported a working microphone
  everConnected: false,
  silenced: false,
  ended: false,
  paused: false,      // by the user of this phone
  babyPausedAt: 0,    // set while the baby device is paused, also after it went to the background
  failedAttempts: 0,
  lastTick: 0,
  resumedAt: 0,       // last return after the browser had suspended the page
  baby: {},
  link: null,         // how the phones are connected, beta mode only
  networkChangedAt: 0,
  approvalAt: 0,      // last time the baby device reported that it waits for confirmation
  denied: false,
};
const ATTEMPT_TIMEOUT_MS = DIRECT ? 20000 : 10000; // probing paths across networks takes longer
const NOT_FOUND_AFTER_MS = 2 * ATTEMPT_TIMEOUT_MS;
const ALARM_AFTER_MS = 10000;
const FRESH_MS = 5000;

function connectToBaby() {
  const p = parent_;
  if (p.paused || p.denied || isAwaitingApproval()) return; // reconnecting would ask again
  p.attemptStarted = Date.now();
  p.conn?.close();
  p.call?.close();
  p.conn = p.call = p.link = null;
  p.baby = { ...p.baby, local: undefined };

  // A signaling socket can be dead without notice, e.g. after a long suspension.
  if (++p.failedAttempts > 2) {
    p.failedAttempts = 0;
    p.peer?.destroy();
  }

  if (!p.peer || p.peer.destroyed) return openParentPeer();
  if (!p.peer.open) return keepRegistered(p.peer);

  const conn = p.conn = p.peer.connect(p.roomId, { serialization: "json", reliable: true });
  if (!conn) return;
  if (DIRECT) conn.on("open", () => conn.send({ device: deviceId() }));
  conn.on("data", message => {
    if (conn !== p.conn) return;
    if (message?.approval) return handleApproval(message.approval);
    if (p.approvalAt) { // just confirmed, the call follows
      p.approvalAt = 0;
      p.attemptStarted = Date.now();
    }
    p.lastMessage = Date.now();
    if (Number.isFinite(message?.level)) return Object.assign(reported, { level: message.level, time: Date.now() });
    p.baby = message;
    followBabyPause(Boolean(message.paused));
    renderNight(message.night, true);
    if (message.microphone) p.lastMicrophone = Date.now();
  });
  conn.on("error", e => console.warn("connection", e.type));
}

function followBabyPause(paused) {
  const p = parent_;
  if (paused === Boolean(p.babyPausedAt)) return;
  p.babyPausedAt = paused ? Date.now() : 0;
  if (paused) {
    p.call?.close();
    p.call = null;
    $("remote").srcObject = null; // a frozen picture would look like a live one
  } else {
    p.resumedAt = p.attemptStarted = Date.now(); // the new call follows
  }
}

function openParentPeer() {
  const peer = parent_.peer = new Peer(peerOptions());
  peer.on("open", () => { if (peer === parent_.peer && (!parent_.conn || !isHealthy())) connectToBaby(); });
  peer.on("error", e => {
    console.warn("peer", e.type);
    if (DIRECT && peer === parent_.peer) parent_.attemptStarted = Date.now() - ATTEMPT_TIMEOUT_MS + 2000; // try again soon
  });
  // A lost signaling socket is the first sign of a network switch on iPhones.
  peer.on("disconnected", () => {
    if (peer === parent_.peer && age(parent_.attemptStarted) > ATTEMPT_TIMEOUT_MS) parent_.networkChangedAt = Date.now();
  });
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
      meterSource.connect(gate.delay);
      playRemote();
    });
    call.answer(undefined, DIRECT ? { sdpTransform: saveAudioData } : {});
  });
}

// Beta mode: after a network switch, do not wait for the usual timeouts if the sound has stopped.
function followNetworkChange() {
  const p = parent_;
  if (!DIRECT || age(p.networkChangedAt) > 30000 || age(p.lastAudio) < 2500 || age(p.attemptStarted) < 3000) return;
  p.failedAttempts = 0;
  p.peer?.destroy();
  connectToBaby();
  p.networkChangedAt = 0;
}

// Sound is played through Web Audio so it can be gated. The short delay
// keeps the onset of a cry from being cut off while the gate opens.
function setupGate() {
  gate.delay = audioContext.createDelay(1);
  gate.delay.delayTime.value = 0.25;
  gate.gain = audioContext.createGain();
  gate.delay.connect(gate.gain).connect(audioContext.destination);

  const slider = $("threshold");
  try { slider.value = localStorage.getItem("babyphone-threshold") ?? 0; } catch { /* storage blocked */ }
  const apply = () => {
    slider.value = Math.min(slider.value, 95); // 100 would silence everything
    gate.threshold = slider.value / 100;
    gate.lastLoud = 0;
    $("thresholdText").textContent = gate.threshold ? `${slider.value} %` : "immer an";
    try { localStorage.setItem("babyphone-threshold", slider.value); } catch { /* storage blocked */ }
  };
  slider.oninput = apply;
  apply();
}

function updateGate(level) {
  if (level >= gate.threshold) gate.lastLoud = Date.now();
  gate.open = age(gate.lastLoud) < GATE_HOLD_MS;
  gate.gain.gain.setTargetAtTime(gate.open ? 1 : 0, audioContext.currentTime, 0.03);
  $("gateLevel").classList.toggle("open", gate.open);
  const text = !gate.threshold ? "Lautsprecher immer an. Zum Einstellen den Regler ziehen."
    : gate.open ? "Lautsprecher an" : "Lautsprecher stumm, unter der Schwelle";
  if ($("gateState").textContent !== text) $("gateState").textContent = text;
}

// CSS does the layout, because iPhones lack the Fullscreen API for normal elements.
function setFullscreen(on) {
  document.body.classList.toggle("fullscreen", on);
  if (on) document.documentElement.requestFullscreen?.().catch(() => {});
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

const lastRoom = {
  get() { try { return localStorage.getItem(`${STORAGE_PREFIX}-last`); } catch { return null; } },
  set(id) { try { localStorage.setItem(`${STORAGE_PREFIX}-last`, id); } catch { /* storage blocked */ } },
};

// Coming back after the browser suspended the page: reconnect at once, and give
// that a moment before raising the alarm.
function resumeParent() {
  const p = parent_;
  if (p.ended || document.visibilityState !== "visible") return;
  if (p.paused) return continueParent();
  if (age(p.lastTick) > FRESH_MS) p.resumedAt = Date.now();
  parentTick();
  setTimeout(() => {
    if (p.ended || p.paused || isHealthy() || age(p.attemptStarted) < 3000) return;
    p.peer?.destroy();
    connectToBaby();
  }, 1500);
}

// Disconnects, so neither sound nor alarm gets in the way of other apps.
function pauseParent() {
  const p = parent_;
  p.paused = true;
  stopAlarm();
  p.peer?.destroy();
  p.peer = p.conn = p.call = p.link = null;
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  $("remote").srcObject = null;
  audioContext.suspend();
  setFullscreen(false);
  showPause(true, "Dieses Handy empfängt gerade keinen Ton und löst keinen Alarm aus.");
}

function continueParent() {
  const p = parent_;
  if (!p.paused) return;
  p.paused = p.silenced = false;
  p.resumedAt = p.startedAt = Date.now();
  p.failedAttempts = 0;
  showPause(false);
  audioContext.resume();
  connectToBaby();
  parentTick();
}

function setupPictureInPicture() {
  const video = $("remote");
  const button = $("pip");
  button.hidden = !document.pictureInPictureEnabled || !video.requestPictureInPicture;
  button.onclick = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch (e) { console.warn(e); }
  };
  video.addEventListener("enterpictureinpicture", () => setLabel(button, "Bild schließen"));
  video.addEventListener("leavepictureinpicture", () => setLabel(button, "Bild im Bild"));
}

function playRemote() {
  // Fall back to direct, ungated playback while Web Audio is not running.
  $("remote").muted = audioContext.state === "running";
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

function beep({ level = 1, length = 0.6 } = {}) {
  const start = audioContext.currentTime;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  oscillator.type = "square";
  oscillator.frequency.setValueAtTime(880, start);
  oscillator.frequency.setValueAtTime(660, start + 0.3);
  gain.gain.value = 0.5 * level;
  oscillator.connect(gain).connect(audioContext.destination);
  oscillator.start(start);
  oscillator.stop(start + length);
}

function silenceAlarm() {
  parent_.silenced = true;
  stopAlarm();
  $("silence").hidden = true;
}

// Stops everything in place instead of reloading, so it also works while the network is down.
function endParent() {
  const p = parent_;
  p.ended = true;
  guardActive = false;
  sessionTimers.forEach(clearInterval);
  stopAlarm();
  p.peer?.destroy();
  p.peer = p.conn = p.call = null;
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  $("remote").srcObject = null;
  audioContext.close();
  wakeLock?.release();
  setFullscreen(false);
  $("dim").hidden = $("parent").hidden = $("wakeWarning").hidden = true;
  $("ended").hidden = false;
  history.replaceState(null, "", PAGE);
  window.scrollTo(0, 0);
}

function renderParent(alarm) {
  const p = parent_;
  const status = $("parentStatus");
  let detail = "";
  const linked = age(p.lastMessage) < FRESH_MS;
  if (p.babyPausedAt) {
    const since = new Date(p.babyPausedAt).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    setStatus(status, `Baby-Handy pausiert seit ${since}`);
    detail = "Das Baby wird gerade nicht überwacht. Es geht automatisch weiter, sobald die Seite auf dem Baby-Handy wieder geöffnet ist.";
  } else if (isHealthy()) {
    setStatus(status, p.link?.connected ? `Verbunden · ${routeName(p.link.local || p.baby.local)}` : "Verbunden", "ok");
  } else if (alarm || (linked && !p.everConnected && age(p.startedAt) > NOT_FOUND_AFTER_MS)) {
    const microphoneProblem = linked && p.baby.microphone === false;
    setStatus(status, microphoneProblem ? "Mikrofon ausgefallen" : "Verbindung verloren", "bad");
    detail = microphoneProblem ? "Das Mikrofon am Baby-Handy liefert keinen Ton. Bitte dort nachsehen."
      : "Kein Ton vom Baby-Handy. Die Verbindung wird neu aufgebaut.";
  } else if (p.denied) {
    setStatus(status, "Abgelehnt", "bad");
    detail = "Dieses Handy wurde am Baby-Handy nicht zugelassen. Für einen neuen Versuch die Seite neu laden.";
  } else if (isAwaitingApproval()) {
    setStatus(status, "Warte auf Bestätigung");
    detail = `Bitte einmalig am Baby-Handy bestätigen. Dort muss dieser Code stehen: ${approvalCode(deviceId())}`;
  } else if (!p.everConnected && age(p.startedAt) > NOT_FOUND_AFTER_MS) {
    setStatus(status, "Nicht gefunden", "bad");
    detail = DIRECT ? "Zwischen diesen Netzen ist vermutlich keine Direktverbindung möglich. Prüfe, ob die Seite auf dem Baby-Handy geöffnet ist. Sonst hilft ein Hotspot oder dasselbe WLAN."
      : "Ist die Seite auf dem Baby-Handy geöffnet, und sind beide im selben WLAN (kein Gastnetz)? Wurde dort ein neuer Code erzeugt, bitte neu scannen.";
  } else {
    setStatus(status, "Verbinde …");
  }

  const { battery, charging } = p.baby;
  renderNight(p.baby.night, Boolean(p.conn?.open));
  $("info").hidden = battery == null;
  $("info").classList.toggle("bad", battery != null && battery < 0.2 && !charging);
  $("info").textContent = battery == null ? "" : `Baby-Akku ${Math.round(battery * 100)} %${charging ? ", lädt" : ""}`;
  $("parentNotice").hidden = !detail;
  $("parentDetail").textContent = detail;
  $("silence").hidden = !alarm || p.silenced;
}

async function parentTick() {
  const p = parent_;
  p.lastTick = Date.now();
  if (p.paused) return;
  keepAwake();
  if (audioContext.state !== "running") audioContext.resume();
  try { await measureAudio(); } catch (e) { console.warn(e); }
  if (p.ended || p.paused) return;

  if (p.conn?.open) p.conn.send({ ping: true });
  sendWant();
  followNetworkChange();
  if (p.peer) keepRegistered(p.peer);
  const direct = !$("remote").muted;
  if ($("remote").srcObject && ($("remote").paused || direct === (audioContext.state === "running"))) playRemote();

  if (isHealthy()) {
    if (!p.everConnected) lastRoom.set(p.roomId);
    p.everConnected = true;
    p.silenced = false;
    p.failedAttempts = 0;
  } else if (age(p.attemptStarted) > ATTEMPT_TIMEOUT_MS || (DIRECT && p.lastAudio > p.attemptStarted)) {
    // Keep a working link when only the microphone is down or the baby device is paused.
    const working = p.babyPausedAt ? age(p.lastMessage) < FRESH_MS
      : age(p.lastAudio) < FRESH_MS && age(p.lastMessage) < ATTEMPT_TIMEOUT_MS;
    if (!working) connectToBaby();
  }

  $("pip").disabled = !$("remote").videoWidth;

  const alarm = p.everConnected && !p.babyPausedAt && !isHealthy() && age(p.resumedAt) > ALARM_AFTER_MS
    && (age(p.lastAudio) > ALARM_AFTER_MS || age(p.lastMicrophone) > ALARM_AFTER_MS);
  if (alarm && !p.silenced) {
    $("dim").hidden = true;
    setFullscreen(false);
    soundAlarm(silenceAlarm);
  } else {
    stopAlarm();
  }
  renderParent(alarm);
}

function startParent(roomId) {
  $("home").hidden = $("join").hidden = true;
  $("parent").hidden = false;
  history.replaceState(null, "", `#${roomId}`); // survives reload and "reopen closed tab"
  guardLeaving();
  parent_.roomId = roomId;
  parent_.startedAt = Date.now();
  unlockAudio();
  unlockAlarm();
  $("remote").play().catch(() => {}); // unlocks later playback on iOS
  watchVideoSize($("remote"), $("parentStage"));
  setupGate();
  setupNightControls($("parentPanel"), change => {
    if (parent_.conn?.open) parent_.conn.send({ night: change });
  });
  runMeter($("parentLevel"), level => updateGate(mergeReportedLevel(level)));
  setupDataSaving();
  if (DIRECT) onNetworkChange(() => { parent_.networkChangedAt = Date.now(); });
  setupMotionWake($("remote"));
  setupDirectCard($("parentPanel"), () => [{ target: parent_, connection: parent_.call?.peerConnection ?? parent_.conn?.peerConnection }]);
  connectToBaby();
  parentTick();
  every(TICK_MS, parentTick);

  setupPictureInPicture();
  document.addEventListener("visibilitychange", resumeParent);
  $("pauseParent").onclick = pauseParent;
  $("resume").onclick = continueParent;
  $("unblock").onclick = () => { unlockAudio(); playRemote(); };
  $("silence").onclick = silenceAlarm;
  $("testAlarm").onclick = () => { beep(); navigator.vibrate?.(500); };
  const dialog = $("confirmEnd");
  $("endParent").onclick = $("endAlarm").onclick = () => { dialog.returnValue = ""; dialog.showModal(); };
  dialog.onclose = () => { if (dialog.returnValue === "ok") endParent(); };
  $("fullscreen").onclick = () => setFullscreen(true);
  $("remote").onclick = () => setFullscreen(!document.body.classList.contains("fullscreen"));
  document.addEventListener("fullscreenchange", () => { // e.g. Android back gesture
    if (!document.fullscreenElement) setFullscreen(false);
  });
}
