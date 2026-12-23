"use strict";

const $ = id => document.getElementById(id);
const TICK_MS = 1000;

// Override (e.g. { host: "192.168.0.5", port: 9000 }) to use a self-hosted peerjs-server.
const SIGNALING = window.BABYPHONE_SIGNALING ?? {};

// No STUN/TURN: media is never relayed.
const peerOptions = extra => ({ ...SIGNALING, ...extra, config: { iceServers: [] } });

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
  element.className = `status ${kind}`;
  $("dimText").textContent = text;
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
  setInterval(() => {
    if (!meterAnalyser) return;
    meterAnalyser.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
    const db = 20 * Math.log10(rms + 1e-5);
    const level = Math.min(1, Math.max(0, (db + 55) / 50));
    bar.style.transform = `scaleX(${level})`;
    onLevel?.(level);
  }, 100);
}
