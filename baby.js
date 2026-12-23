"use strict";

const baby = {
  peer: null,
  stream: null,
  receivers: new Map(), // connection -> { call, lastSeen }
  facingMode: "environment",
  wantVideo: true,
  busy: false,
  battery: null,
};
const RECEIVER_TIMEOUT_MS = 20000;

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");

// Id and token are persisted, so the QR code stays valid after a page reload.
function loadRoom() {
  let room = null;
  try { room = JSON.parse(localStorage.getItem("babyphone-room")); } catch { /* corrupt or blocked storage */ }
  if (!room?.id || !room?.token) {
    room = { id: `baby-${randomId()}`, token: randomId() };
    try { localStorage.setItem("babyphone-room", JSON.stringify(room)); } catch { /* private mode */ }
  }
  return room;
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

// (Re)starts capture and re-calls all receivers with the new stream.
async function restartMedia() {
  if (baby.busy) return;
  baby.busy = true;
  try {
    baby.stream?.getTracks().forEach(t => t.stop());
    baby.stream = null;
    baby.stream = await captureMedia();
    $("preview").srcObject = baby.stream;
    $("preview").hidden = !baby.stream.getVideoTracks().length;
    attachMeter(baby.stream);
    baby.receivers.forEach((_, conn) => callReceiver(conn));
  } catch (e) {
    console.error(e);
  } finally {
    baby.busy = false;
    babyTick();
  }
}

function callReceiver(conn) {
  const receiver = baby.receivers.get(conn);
  if (!receiver || !baby.stream || !conn.open) return;
  receiver.call?.close();
  receiver.call = baby.peer.call(conn.peer, baby.stream);
}

function dropReceiver(conn) {
  const receiver = baby.receivers.get(conn);
  if (!receiver) return;
  baby.receivers.delete(conn);
  receiver.call?.close();
  conn.close();
}

function openBabyPeer(room) {
  const peer = baby.peer = new Peer(room.id, peerOptions({ token: room.token }));
  peer.on("connection", conn => {
    conn.on("open", () => {
      baby.receivers.set(conn, { call: null, lastSeen: Date.now() });
      callReceiver(conn);
      babyTick();
    });
    conn.on("data", () => {
      const receiver = baby.receivers.get(conn);
      if (receiver) receiver.lastSeen = Date.now();
    });
    conn.on("close", () => { dropReceiver(conn); babyTick(); });
    conn.on("error", () => dropReceiver(conn));
  });
  peer.on("error", e => console.warn("peer", e.type));
}

const microphoneOk = () => {
  const track = baby.stream?.getAudioTracks()[0];
  return Boolean(track && track.readyState === "live" && !track.muted);
};

function babyTick() {
  const microphone = microphoneOk();
  baby.receivers.forEach((receiver, conn) => {
    if (Date.now() - receiver.lastSeen > RECEIVER_TIMEOUT_MS) return dropReceiver(conn);
    if (conn.open) conn.send({ microphone, battery: baby.battery?.level ?? null, charging: baby.battery?.charging ?? null });
  });

  const count = baby.receivers.size;
  if (!microphone) setStatus($("babyStatus"), "Mikrofon nicht verfügbar. Bitte den Zugriff erlauben.", "bad");
  else if (count) setStatus($("babyStatus"), `Sendet an ${count} Empfänger`, "ok");
  else if (baby.peer.open) setStatus($("babyStatus"), "Bereit. Warte auf Eltern-Handy …");
  else setStatus($("babyStatus"), "Verbinde mit dem Vermittlungsserver …");
}

async function startBaby() {
  $("home").hidden = true;
  $("baby").hidden = false;
  unlockAudio();
  keepAwake();
  runMeter($("babyLevel"));

  const room = loadRoom();
  const link = `${location.origin}${location.pathname}#${room.id}`;
  const qr = qrcode(0, "M");
  qr.addData(link);
  qr.make();
  $("qr").innerHTML = qr.createSvgTag({ scalable: true });

  navigator.getBattery?.().then(b => { baby.battery = b; });
  openBabyPeer(room);
  await restartMedia();

  setInterval(() => {
    keepAwake();
    if (audioContext.state !== "running") audioContext.resume();
    if (baby.peer.destroyed) openBabyPeer(room);
    else keepRegistered(baby.peer);
    // The OS may end capture, e.g. after a phone call.
    if (document.visibilityState === "visible" && (!baby.stream || baby.stream.getTracks().some(t => t.readyState === "ended"))) restartMedia();
    babyTick();
  }, 2 * TICK_MS);

  $("switchCamera").onclick = () => {
    baby.facingMode = baby.facingMode === "user" ? "environment" : "user";
    restartMedia();
  };
  $("toggleVideo").onclick = () => {
    baby.wantVideo = !baby.wantVideo;
    $("toggleVideo").textContent = baby.wantVideo ? "Video aus" : "Video an";
    $("switchCamera").disabled = !baby.wantVideo;
    restartMedia();
  };
  $("share").onclick = async () => {
    try {
      if (navigator.share) return await navigator.share({ title: "Babyphone", url: link });
      await navigator.clipboard.writeText(link);
      $("share").textContent = "Link kopiert";
    } catch { /* share sheet dismissed */ }
  };
  $("newRoom").onclick = () => {
    if (!confirm("Alle Empfänger werden getrennt und müssen neu scannen. Fortfahren?")) return;
    localStorage.removeItem("babyphone-room");
    location.reload();
  };
}
