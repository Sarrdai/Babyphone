"use strict";

// Night mode. The baby device owns the state; every parent device shows it and sends changes.
const LIGHT_COLORS = { red: "#ff2a00", warm: "#ffad5c", white: "#ffffff" };

const night = {
  boost: false,
  torch: false,
  light: "off", // "off" or a key of LIGHT_COLORS
  lightLevel: 60,
  vision: null,        // NightVision, created on first use
  visionFailed: false,
  camera: null,        // settings last applied to the current track
  tuning: false,
};

const videoTrack = () => baby.stream?.getVideoTracks().find(t => t.readyState === "live") ?? null;
const cameraCapabilities = track => track?.getCapabilities?.() ?? {};

function nightState() {
  const track = videoTrack();
  return {
    boost: night.boost,
    torch: night.torch,
    light: night.light,
    lightLevel: night.lightLevel,
    frontCamera: baby.wantVideo && baby.facingMode === "user",
    canBoost: Boolean(track) && !night.visionFailed,
    canTorch: Boolean(cameraCapabilities(track).torch) && !(night.camera?.track === track && night.camera.torchFailed),
  };
}

// Changes come from other devices, so only known values are accepted.
function changeNight(change) {
  if (typeof change?.boost === "boolean") night.boost = change.boost;
  if (typeof change?.torch === "boolean") night.torch = change.torch;
  if (change?.light === "off" || Object.hasOwn(LIGHT_COLORS, change?.light)) {
    // With the night screen underneath, the room gets dark when the light goes off.
    if (change.light !== "off") dimScreen();
    night.light = change.light;
  }
  if (Number.isFinite(change?.lightLevel)) night.lightLevel = Math.min(100, Math.max(5, change.lightLevel));
  applyNight();
}

function applyNight() {
  $("light").hidden = night.light === "off";
  $("lightFill").style.background = LIGHT_COLORS[night.light] ?? "";
  $("lightFill").style.opacity = night.lightLevel / 100;
  applyBoost();
  tuneCamera();
  babyTick();
}

function applyBoost() {
  const active = night.boost && Boolean(videoTrack()) && !night.visionFailed;
  if (active) {
    try {
      night.vision ??= new NightVision($("preview"), $("nightCanvas"));
      night.vision.start();
    } catch (e) {
      console.warn("Night vision unavailable", e);
      night.visionFailed = true;
      night.boost = false;
    }
  } else {
    night.vision?.stop();
  }
  $("nightCanvas").hidden = !night.vision?.running;
  swapOutgoingVideo();
}

// The stream receivers get: camera video, or the amplified version of it.
function outgoingStream() {
  const video = night.vision?.running ? night.vision.track : videoTrack();
  return new MediaStream([...outgoingAudio(), ...(video ? [video] : [])]);
}

function swapOutgoingVideo() {
  if (!baby.stream) return;
  const track = outgoingStream().getVideoTracks()[0];
  if (!track) return;
  baby.receivers.forEach(({ call }) => {
    const sender = call?.peerConnection?.getSenders().find(s => s.track?.kind === "video");
    if (sender && sender.track !== track) sender.replaceTrack(track).catch(e => console.warn(e));
  });
}

// Next manual exposure for the measured brightness: longer exposure first, then higher ISO.
function nextExposure(current, brightness, { exposureTime, iso }) {
  let { time, gain } = current;
  const maxTime = Math.min(exposureTime.max, 2000); // unit is 100 µs; 200 ms still gives 5 fps
  if (brightness < 0.2) {
    if (time < maxTime) time = Math.min(maxTime, time * 2);
    else if (iso) gain = Math.min(iso.max, gain * 2);
  } else if (brightness > 0.55) {
    if (iso && gain > iso.min * 2) gain /= 2;
    else time = Math.max(exposureTime.min, time / 2);
  }
  return { time, gain };
}

// Applies torch and exposure where the browser supports it (mostly Chrome on Android).
// Called periodically, because exposure follows the light and capabilities may show up late.
async function tuneCamera() {
  const track = videoTrack();
  if (!track || night.tuning) return;
  if (night.camera?.track !== track) night.camera = { track, applied: "", exposure: null };
  const camera = night.camera;
  const capabilities = cameraCapabilities(track);
  const settings = {};

  if (capabilities.torch && !camera.torchFailed) settings.torch = night.torch;

  const boosting = Boolean(night.vision?.running);
  if (!camera.exposureFailed && (boosting || camera.exposure)) {
    if (capabilities.exposureTime && capabilities.exposureMode?.includes("manual")) {
      if (boosting) {
        const now = track.getSettings();
        const current = camera.exposure ?? { time: now.exposureTime || 330, gain: now.iso || 400 };
        camera.exposure = nextExposure(current, night.vision.brightness(), capabilities);
        settings.exposureMode = "manual";
        settings.exposureTime = camera.exposure.time;
        if (capabilities.iso) settings.iso = camera.exposure.gain;
      } else {
        settings.exposureMode = "continuous";
      }
    } else if (capabilities.exposureCompensation) {
      camera.exposure = {};
      settings.exposureCompensation = boosting ? capabilities.exposureCompensation.max : 0;
    }
  }

  const wanted = JSON.stringify(settings);
  if (wanted === camera.applied || (!camera.applied && (wanted === "{}" || wanted === '{"torch":false}'))) return;
  night.tuning = true;
  try {
    await track.applyConstraints({ advanced: [settings] });
    camera.applied = wanted;
    if (!boosting) camera.exposure = null;
  } catch (e) {
    console.warn("Camera settings rejected", settings, e);
    // Find the culprit by dropping exposure control first, the torch second.
    if (settings.exposureMode || "exposureCompensation" in settings) {
      camera.exposureFailed = true;
    } else {
      camera.torchFailed = true;
      night.torch = false;
    }
  } finally {
    night.tuning = false;
  }
}

// ---- Controls, shared by both roles ----
function setupNightControls(panel, send) {
  panel.append($("nightCard"));
  $("nightBoost").onchange = e => send({ boost: e.target.checked });
  $("nightTorch").onchange = e => send({ torch: e.target.checked });
  $("nightLight").onchange = e => send({ light: e.target.checked ? selectedColor() : "off" });
  $("lightColors").onchange = () => send({ light: selectedColor() });
  $("lightLevel").oninput = e => send({ lightLevel: Number(e.target.value) });
}

const selectedColor = () => document.querySelector("input[name=lightColor]:checked").value;

function renderNight(state, enabled) {
  $("nightCard").hidden = !state;
  if (!state) return;
  $("nightControls").disabled = !enabled;
  $("nightBoost").checked = state.boost;
  $("nightBoost").disabled = !state.canBoost;
  $("nightTorch").checked = state.torch && state.canTorch;
  $("nightTorch").disabled = !state.canTorch;
  $("torchHint").textContent = state.canTorch
    ? "Sehr hell. Nicht direkt auf das Baby richten."
    : state.frontCamera ? "Geht nur mit der Rückkamera. Für indirektes Licht: Rückkamera zum Baby richten und das Bildschirmlicht einschalten."
    : "Nicht verfügbar. Braucht die Rückkamera, eingeschaltetes Video und einen passenden Browser.";
  const lightOn = state.light !== "off";
  $("nightLight").checked = lightOn;
  $("lightOptions").hidden = !lightOn;
  const color = lightOn && document.querySelector(`input[name=lightColor][value="${CSS.escape(state.light)}"]`);
  if (color) color.checked = true;
  if (!$("lightLevel").matches(":active")) $("lightLevel").value = state.lightLevel;
}
