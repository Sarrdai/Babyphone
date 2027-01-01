"use strict";

// The alarm is a media element rather than Web Audio, because only media elements get controls on the
// lock screen. Pausing there (or on a headset) silences it. Web pages cannot see the volume keys.
const alarmSound = {
  audio: new Audio(),
  url: null,
  active: false,
  startedAt: 0,
  lastPosition: -1,
};
const ALARM_SECONDS = 90; // leaves slack for late ticks; Chrome shows no media controls for sounds of 5 s or less
const REWIND_SECONDS = 30; // the full alarm repeats by jumping back, so the soft start is not heard again
const SOFT_SECONDS = 30;
const SOFT_LEVEL = 0.03; // about -30 dB, so it rises by 1 dB per second

// Single short tones at first, slightly louder every second, then the full two-tone alarm.
function alarmStage(seconds) {
  const step = Math.floor(seconds);
  return step < SOFT_SECONDS
    ? { level: SOFT_LEVEL ** (1 - step / SOFT_SECONDS), length: 0.3 }
    : { level: 1, length: 0.6 };
}

function createWav(seconds, sampleAt) {
  const rate = 16000;
  const count = Math.round(seconds * rate);
  const view = new DataView(new ArrayBuffer(44 + count));
  const text = (offset, value) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + count, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true); // bits per sample
  text(36, "data");
  view.setUint32(40, count, true);
  for (let i = 0; i < count; i++) view.setUint8(44 + i, 128 + 127 * sampleAt(i / rate));
  return URL.createObjectURL(new Blob([view], { type: "audio/wav" }));
}

// Same pattern as beep(), once per second.
function alarmSample(time) {
  const t = time % 1;
  const { level, length } = alarmStage(time);
  if (t >= length) return 0;
  return ((t * (t < 0.3 ? 880 : 660)) % 1 < 0.5 ? 0.5 : -0.5) * level;
}

function unlockAlarm() { // must run inside a user gesture, iOS unlocks each element separately
  alarmSound.url = createWav(ALARM_SECONDS, alarmSample);
  alarmSound.audio.src = createWav(0.1, () => 0);
  alarmSound.audio.play().catch(() => {});
}

function setAlarmControls(onSilence) {
  if (!navigator.mediaSession) return;
  navigator.mediaSession.metadata = onSilence && new MediaMetadata({
    title: "Babyphone-Alarm",
    artist: "Pause schaltet den Alarm stumm",
    artwork: [{ src: "icons/icon-512.png", sizes: "512x512", type: "image/png" }],
  });
  navigator.mediaSession.playbackState = onSilence ? "playing" : "none";
  for (const action of ["pause", "stop"]) {
    try { navigator.mediaSession.setActionHandler(action, onSilence); } catch { /* action not supported */ }
  }
}

// Called on every tick while the alarm is on.
function soundAlarm(onSilence) {
  const { audio } = alarmSound;
  if (!alarmSound.active) {
    alarmSound.active = true;
    alarmSound.startedAt = Date.now();
    alarmSound.lastPosition = -1;
    audio.src = alarmSound.url;
    audio.loop = true;
    setAlarmControls(onSilence);
  }
  const stage = alarmStage(age(alarmSound.startedAt) / 1000);
  navigator.vibrate?.(stage.length * 800);
  if (alarmSound.lastPosition >= 0 && (audio.paused || audio.currentTime === alarmSound.lastPosition)) {
    beep(stage); // the system refused or interrupted playback, which must not mute the alarm
  }
  if (audio.currentTime > SOFT_SECONDS + REWIND_SECONDS) audio.currentTime -= REWIND_SECONDS;
  alarmSound.lastPosition = audio.currentTime;
  if (audio.paused) audio.play().catch(e => console.warn("alarm", e.name));
}

function stopAlarm() {
  if (!alarmSound.active) return;
  alarmSound.active = false;
  alarmSound.audio.pause();
  alarmSound.audio.removeAttribute("src"); // also removes the controls, "play" there would restart the sound
  alarmSound.audio.load();
  setAlarmControls(null);
  navigator.vibrate?.(0);
}
