"use strict";

const baby = {
  peer: null,
  room: null,
  stream: null,
  boost: null, // { source, stream } while the microphone is amplified here
  receivers: new Map(), // connection -> { call, lastSeen }
  facingMode: "environment",
  wantVideo: true,
  busy: false,
  battery: null,
  hadReceivers: false,
  microphoneSince: 0, // last time the microphone worked or was restarted
};
const RECEIVER_TIMEOUT_MS = 20000;
const MICROPHONE_RETRY_MS = 10000;
const MICROPHONE_GAIN = 8; // +18 dB; the limiter's built-in make-up gain adds about 7 dB

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");

// Id and token are persisted, so the QR code stays valid after a page reload.
function loadRoom() {
  let room = null;
  try { room = JSON.parse(localStorage.getItem(`${STORAGE_PREFIX}-room`)); } catch { /* corrupt or blocked storage */ }
  if (!room?.id || !room?.token) {
    room = { id: `baby-${randomId()}`, token: randomId() };
    saveRoom(room);
  }
  return room;
}
function saveRoom(room) {
  try { localStorage.setItem(`${STORAGE_PREFIX}-room`, JSON.stringify(room)); } catch { /* private mode */ }
}

async function captureMedia() {
  // Noise suppression would filter out crying.
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
  const video = {
    facingMode: baby.facingMode,
    width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 },
  };
  if (baby.wantVideo) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video });
    } catch (e) {
      console.warn("Camera unavailable, falling back to audio only", e);
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio });
}

// iPhones have no automatic gain control without noise suppression, so quiet rooms would stay
// below the meter's range. The limiter keeps loud crying from clipping.
function boostMicrophone() {
  baby.boost?.source.disconnect();
  baby.boost = null;
  const [track] = baby.stream.getAudioTracks();
  if (!track || track.getSettings().autoGainControl === true) return;
  try {
    const source = audioContext.createMediaStreamSource(new MediaStream([track]));
    const gain = new GainNode(audioContext, { gain: MICROPHONE_GAIN });
    const limiter = new DynamicsCompressorNode(audioContext, { threshold: -12, knee: 0, ratio: 20, attack: 0.003, release: 0.25 });
    const output = audioContext.createMediaStreamDestination();
    source.connect(gain).connect(limiter).connect(output);
    baby.boost = { source, stream: output.stream };
  } catch (e) {
    console.warn("Microphone boost unavailable", e);
  }
}

// The sound receivers get and the meter shows.
const outgoingAudio = () => (baby.boost?.stream ?? baby.stream).getAudioTracks();

// (Re)starts capture and re-calls all receivers with the new stream.
async function restartMedia() {
  if (baby.busy) return;
  baby.busy = true;
  try {
    baby.stream?.getTracks().forEach(t => t.stop());
    baby.stream = null;
    baby.receivers.forEach(r => r.audio?.stop());
    baby.stream = await captureMedia();
    $("preview").srcObject = baby.stream;
    boostMicrophone();
    attachMeter(baby.boost?.stream ?? baby.stream);
    applyBoost();
    baby.receivers.forEach((_, conn) => callReceiver(conn));
  } catch (e) {
    console.error(e);
  } finally {
    baby.busy = false;
    babyTick();
  }
}

function restartMicrophone() {
  if (baby.busy) return;
  baby.microphoneSince = Date.now();
  if (audioContext.state !== "running") renewAudio();
  restartMedia();
}

// Another app or the browser's voice search may take the microphone. iOS then only mutes the
// track and does not always give it back, so capture has to be started again.
function recoverMicrophone() {
  if (microphoneOk() || baby.busy) baby.microphoneSince = Date.now();
  else if (document.visibilityState === "visible" && Date.now() - baby.microphoneSince > MICROPHONE_RETRY_MS) restartMicrophone();
}

function callReceiver(conn) {
  const receiver = baby.receivers.get(conn);
  if (!receiver || !baby.stream || !conn.open) return;
  receiver.call?.close();
  const stream = outgoingStream();
  receiver.call = baby.peer.call(conn.peer, DIRECT ? directStream(receiver, stream) : stream);
}

function addReceiver(conn) {
  baby.receivers.set(conn, { call: null, lastSeen: Date.now() });
  callReceiver(conn);
  babyTick();
}

function dropReceiver(conn) {
  const receiver = baby.receivers.get(conn);
  if (!receiver) return;
  baby.receivers.delete(conn);
  receiver.call?.close();
  receiver.audio?.stop();
  conn.close();
}

function openBabyPeer(room) {
  const peer = baby.peer = new Peer(room.id, peerOptions({ token: room.token }));
  peer.on("connection", conn => {
    conn.on("open", () => { if (!DIRECT) addReceiver(conn); }); // otherwise once approved
    conn.on("data", message => {
      const receiver = baby.receivers.get(conn);
      if (!receiver) return DIRECT ? handleUnapproved(conn, message) : undefined;
      receiver.lastSeen = Date.now();
      if (message?.night) changeNight(message.night);
      if (message?.want) applyWant(conn, message.want);
    });
    conn.on("close", () => { forgetRequest(conn); dropReceiver(conn); babyTick(); });
    conn.on("error", () => dropReceiver(conn));
  });
  peer.on("error", e => console.warn("peer", e.type));
}

const microphoneOk = () => {
  const track = baby.stream?.getAudioTracks()[0];
  // The amplified sound is silent while Web Audio is paused, which must raise the parents' alarm.
  return Boolean(track && track.readyState === "live" && !track.muted) && (!baby.boost || audioContext.state === "running");
};

// Browsers that hide the battery state report "100 %, charging" as the spec default.
// It cannot be told apart from a truly full battery, so it counts as unknown.
function batteryState() {
  const { level = null, charging = null } = baby.battery ?? {};
  return level === 1 && charging ? { battery: null, charging: null } : { battery: level, charging };
}

function babyTick() {
  const microphone = microphoneOk();
  const nightNow = nightState();
  renderNight(nightNow, true);
  baby.receivers.forEach((receiver, conn) => {
    if (Date.now() - receiver.lastSeen > RECEIVER_TIMEOUT_MS) return dropReceiver(conn);
    if (conn.open) conn.send({ microphone, ...batteryState(), night: nightNow, ...(DIRECT && { local: receiver.link?.local }) });
  });

  const count = baby.receivers.size;
  // Show the QR code only while it is needed, but let the user reopen it.
  if (Boolean(count) !== baby.hadReceivers) $("pairing").open = !count;
  baby.hadReceivers = Boolean(count);

  const missing = !microphone && !baby.busy;
  $("babyNotice").hidden = !missing;
  if (missing) {
    $("babyDetail").textContent = baby.stream
      ? "Eine andere App oder die Sprachsuche hat das Mikrofon übernommen. Es wird automatisch neu gestartet."
      : "Bitte den Zugriff auf das Mikrofon in den Browser-Einstellungen erlauben.";
  }
  if (missing) setStatus($("babyStatus"), "Mikrofon nicht verfügbar", "bad");
  else if (count) setStatus($("babyStatus"), `Sendet an ${count} Empfänger`, "ok");
  else if (baby.peer.open) setStatus($("babyStatus"), "Warte auf Eltern-Handy");
  else setStatus($("babyStatus"), "Verbinde …");
}

async function startBaby() {
  $("home").hidden = true;
  $("baby").hidden = false;
  unlockAudio();
  keepAwake();
  runMeter($("babyLevel"), gateReceivers);
  setupNightControls($("babyPanel"), changeNight);
  $("light").onclick = () => changeNight({ light: "off" });
  watchVideoSize($("preview"), $("babyStage"));
  setupDirectCard($("babyPanel"), () => [...baby.receivers.values()].map(r => ({ target: r, connection: r.call?.peerConnection })));

  const room = baby.room = loadRoom();
  setupApproval();
  const link = `${location.origin}${PAGE}#${room.id}`;
  const qr = qrcode(0, "M");
  qr.addData(link);
  qr.make();
  $("qr").innerHTML = qr.createSvgTag({ scalable: true });

  navigator.getBattery?.().then(b => { baby.battery = b; });
  guardLeaving();
  openBabyPeer(room);
  // The old signaling socket is dead after a network change; media connections are kept.
  const renewSignaling = () => { if (!baby.peer.destroyed) baby.peer.disconnect(); };
  if (DIRECT) onNetworkChange(renewSignaling);
  else window.addEventListener("online", renewSignaling);
  await restartMedia();

  setInterval(() => {
    keepAwake();
    if (audioContext.state !== "running") audioContext.resume();
    if (baby.peer.destroyed) openBabyPeer(room);
    else keepRegistered(baby.peer);
    // The OS may end capture, e.g. after a phone call.
    if (document.visibilityState === "visible" && (!baby.stream || baby.stream.getTracks().some(t => t.readyState === "ended"))) restartMedia();
    recoverMicrophone();
    tuneCamera();
    if (DIRECT) baby.receivers.forEach(r => shapeVideo(r).catch(e => console.warn(e)));
    approvalTick();
    babyTick();
  }, 2 * TICK_MS);

  $("restartMicrophone").onclick = restartMicrophone;
  $("switchCamera").onclick = () => {
    night.torch = false; // must not come back on by surprise later
    baby.facingMode = baby.facingMode === "user" ? "environment" : "user";
    restartMedia();
  };
  $("toggleVideo").onclick = () => {
    night.torch = false;
    baby.wantVideo = !baby.wantVideo;
    setLabel($("toggleVideo"), baby.wantVideo ? "Video aus" : "Video an");
    $("toggleVideo").querySelector("use").setAttribute("href", baby.wantVideo ? "#i-video" : "#i-video-off");
    $("switchCamera").disabled = !baby.wantVideo;
    restartMedia();
  };
  $("share").onclick = async () => {
    try {
      if (navigator.share) return await navigator.share({ title: "Babyphone", url: link });
      await navigator.clipboard.writeText(link);
      setLabel($("share"), "Link kopiert");
    } catch { /* share sheet dismissed */ }
  };
  const dialog = $("confirmNewRoom");
  $("newRoom").onclick = () => { dialog.returnValue = ""; dialog.showModal(); };
  dialog.onclose = () => {
    if (dialog.returnValue !== "ok") return;
    localStorage.removeItem(`${STORAGE_PREFIX}-room`);
    reloadPage();
  };
}
