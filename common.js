"use strict";

const $ = id => document.getElementById(id);
const TICK_MS = 1000;

// Timers that stop when the session is ended.
const sessionTimers = [];
const every = (ms, callback) => sessionTimers.push(setInterval(callback, ms));

// Override (e.g. { host: "192.168.0.5", port: 9000 }) to use a self-hosted peerjs-server.
const SIGNALING = window.BABYPHONE_SIGNALING ?? {};

// Beta: with ?direct in the URL, phones in different networks may connect directly.
const DIRECT = new URLSearchParams(location.search).has("direct");
const PAGE = location.pathname + (DIRECT ? "?direct" : "");
// Separate pairing codes, so the one used at home is never reachable from the internet.
const STORAGE_PREFIX = DIRECT ? "babyphone-direct" : "babyphone";

// No TURN: media is never relayed. STUN only tells a phone its own public address.
const iceServers = DIRECT ? [{ urls: "stun:stun.l.google.com:19302" }] : [];
const peerOptions = extra => ({ ...SIGNALING, ...extra, config: { iceServers } });

// Without STUN, two devices could still meet over the internet via public IPv6.
// Dropping remote candidates with public addresses keeps connections on the LAN.
function isLocalCandidate(line) {
  const address = line.split(" ")[4]?.toLowerCase();
  if (!address) return true; // end-of-candidates marker
  return address.endsWith(".local")
    || /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)
    || /^(f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:|::1$)/.test(address);
}

(function restrictToLan() {
  if (DIRECT) return;
  const proto = RTCPeerConnection.prototype;
  const { addIceCandidate, setRemoteDescription } = proto;
  proto.addIceCandidate = function (candidate, ...rest) {
    if (candidate?.candidate && !isLocalCandidate(candidate.candidate)) return Promise.resolve();
    return addIceCandidate.call(this, candidate, ...rest);
  };
  proto.setRemoteDescription = function (description, ...rest) {
    if (description?.sdp) {
      const sdp = description.sdp.split("\r\n")
        .filter(l => !l.startsWith("a=candidate:") || isLocalCandidate(l)).join("\r\n");
      description = { type: description.type, sdp };
    }
    return setRemoteDescription.call(this, description, ...rest);
  };
})();

// Re-registers with the signaling server after a drop; existing media keeps running.
function keepRegistered(peer) {
  if (!peer.disconnected || peer.destroyed) return;
  try { peer.reconnect(); } catch (e) { console.warn(e); }
}

function setStatus(element, text, kind = "") {
  if (element.textContent !== text) element.textContent = text;
  element.className = `chip ${kind}`;
  $("dimText").textContent = text;
  $("dimText").className = kind;
}

// Asks before the page is closed or left by accident (not supported on iOS).
let guardActive = false;
function guardLeaving() {
  guardActive = true;
  window.addEventListener("beforeunload", e => { if (guardActive) e.preventDefault(); });
}
function reloadPage() { // intentional, no question asked
  guardActive = false;
  location.reload();
}

function setLabel(button, text) {
  button.querySelector("span").textContent = text;
}

// Fits the stage to the video, within limits that leave room for the controls.
function watchVideoSize(video, stage) {
  const update = () => {
    const { videoWidth: w, videoHeight: h } = video;
    stage.classList.toggle("no-video", !w);
    stage.style.aspectRatio = w ? Math.min(16 / 9, Math.max(4 / 5, w / h)) : "";
  };
  for (const event of ["resize", "loadedmetadata", "emptied"]) video.addEventListener(event, update);
  update();
}

// ---- Night screen ----
function updateClock() {
  const now = new Date();
  $("dimClock").textContent = now.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  // Drift a little every minute to avoid OLED burn-in.
  const minute = now.getMinutes();
  $("dimContent").style.transform = `translate(${(minute % 5 - 2) * 8}px, ${(minute % 7 - 3) * 14}px)`;
}

function dimScreen() {
  updateClock();
  $("dim").hidden = false;
}

function wakeScreen() {
  $("dim").hidden = true;
  if (document.fullscreenElement && !document.body.classList.contains("fullscreen")) document.exitFullscreen().catch(() => {});
}

// ---- Pause ----
// Covers everything while paused. Coming back to the page ends the pause, so it cannot be forgotten.
function showPause(on, text = "") {
  $("dim").hidden = true;
  $("paused").hidden = !on;
  $("pausedText").textContent = text;
  if (on) wakeLock?.release();
  else keepAwake();
}

// ---- Screen ----
let wakeLock = null;
async function keepAwake() {
  if (document.visibilityState !== "visible" || (wakeLock && !wakeLock.released)) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    $("wakeWarning").hidden = true;
  } catch {
    $("wakeWarning").hidden = false;
  }
}

// ---- Audio ----
let audioContext = null;
function unlockAudio() { // must run inside a user gesture
  if (navigator.audioSession && !$("parent").hidden) navigator.audioSession.type = "playback";
  audioContext ??= new AudioContext();
  audioContext.resume();
}

// After switching apps, iOS may report a running context although its clock stands still.
const audioClock = { context: null, time: 0, stalled: 0 };
function checkAudioClock() { // called periodically
  const time = audioContext.currentTime;
  const moving = audioContext !== audioClock.context || time > audioClock.time;
  Object.assign(audioClock, { context: audioContext, time, stalled: moving ? 0 : audioClock.stalled + 1 });
}
const audioStalled = () => audioContext === audioClock.context && audioClock.stalled > 1;
const audioRunning = () => audioContext.state === "running" && !audioStalled();

// An interrupted context may refuse to resume, a new one does not.
function renewAudio() {
  audioContext.close().catch(() => {});
  audioContext = meterAnalyser = null;
  unlockAudio();
}

let meterSource = null;
let meterAnalyser = null;
function attachMeter(stream) {
  meterSource?.disconnect();
  meterSource = audioContext.createMediaStreamSource(stream);
  if (!meterAnalyser) {
    meterAnalyser = audioContext.createAnalyser();
    meterAnalyser.fftSize = 8192; // longer than the polling interval, so no sound is missed
  }
  meterSource.connect(meterAnalyser);
}

// Reports the level as 0..1, mapped from -55..-5 dBFS.
function runMeter(bar, onLevel) {
  const samples = new Float32Array(8192);
  every(100, () => {
    if (!meterAnalyser) return;
    meterAnalyser.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
    const db = 20 * Math.log10(rms + 1e-5);
    const level = Math.min(1, Math.max(0, (db + 55) / 50));
    bar.style.transform = `scaleX(${level})`;
    document.body.style.setProperty("--level", level.toFixed(2));
    onLevel?.(level);
  });
}
