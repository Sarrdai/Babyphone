"use strict";

// Motion detection on the parent device: wakes the night screen when something moves in the video.
// Runs on the received video, so it benefits from the image boost and each parent has its own threshold.
class MotionDetector {
  static WIDTH = 64; // strong downscaling averages out noise and compression artifacts
  static HEIGHT = 48;
  static MIN_DIFFERENCE = 10; // of 255
  static MAX_DIFFERENCE = 30;
  static FULL_SCALE = 0.25; // share of changed cells that counts as level 1

  constructor(video) {
    this.video = video;
    const canvas = document.createElement("canvas");
    canvas.width = MotionDetector.WIDTH;
    canvas.height = MotionDetector.HEIGHT;
    this.context = canvas.getContext("2d", { willReadFrequently: true });
    this.context.imageSmoothingQuality = "medium";
    this.background = null;
    this.brightness = 0; // 0..255
    // Another camera, orientation or resolution is not motion.
    for (const event of ["resize", "emptied"]) video.addEventListener(event, () => { this.background = null; });
  }

  // Returns the amount of motion as 0..1, or null without video.
  sample() {
    const { video, context } = this;
    const { WIDTH, HEIGHT, MIN_DIFFERENCE, MAX_DIFFERENCE, FULL_SCALE } = MotionDetector;
    if (!video.videoWidth || video.readyState < 2) {
      this.background = null;
      return null;
    }
    context.drawImage(video, 0, 0, WIDTH, HEIGHT);
    const { data } = context.getImageData(0, 0, WIDTH, HEIGHT);
    const now = new Float32Array(WIDTH * HEIGHT);
    for (let i = 0; i < now.length; i++) now[i] = 0.299 * data[4 * i] + 0.587 * data[4 * i + 1] + 0.114 * data[4 * i + 2];
    this.brightness = now.reduce((sum, v) => sum + v, 0) / now.length;

    const { background } = this;
    if (!background) {
      this.background = now;
      return 0;
    }
    // The median shift is a change in exposure, the median deviation is noise. Neither is motion.
    const median = values => Float32Array.from(values).sort()[values.length >> 1];
    const difference = now.map((v, i) => v - background[i]);
    const shift = median(difference);
    const deviation = difference.map(v => Math.abs(v - shift));
    const limit = Math.min(MAX_DIFFERENCE, Math.max(MIN_DIFFERENCE, 6 * median(deviation)));
    const changed = deviation.reduce((count, v) => count + (v > limit), 0) / now.length;

    if (changed > 0.6) { // the whole picture changed, e.g. light switched on or phone moved
      this.background = now;
      return 0;
    }
    for (let i = 0; i < now.length; i++) background[i] += 0.3 * (now[i] - background[i]);
    return Math.min(1, Math.sqrt(changed / FULL_SCALE)); // the root gives small motions more room on the scale
  }
}

const MOTION_INTERVAL_MS = 250;
const MOTION_SAMPLES = 3; // in a row, so a single corrupt frame does not wake the screen
const DIM_AGAIN_MS = 60000; // without motion, after motion woke the screen
const TOO_DARK = 12;

function setupMotionWake(video) {
  const detector = new MotionDetector(video);
  const toggle = $("motionWake");
  const slider = $("motionThreshold");
  let hits = 0;
  let lastMotion = 0;
  let dimAgain = false;       // only after waking by motion, and until the user takes over
  let keptFullscreen = false;

  try {
    toggle.checked = localStorage.getItem("babyphone-motion") !== "off";
    slider.value = localStorage.getItem("babyphone-motion-threshold") ?? 25;
  } catch { /* storage blocked */ }
  const apply = () => {
    $("motionOptions").hidden = !toggle.checked;
    $("motionThresholdText").textContent = `${slider.value} %`;
    detector.background = null;
    hits = 0;
    try {
      localStorage.setItem("babyphone-motion", toggle.checked ? "on" : "off");
      localStorage.setItem("babyphone-motion-threshold", slider.value);
    } catch { /* storage blocked */ }
  };
  toggle.onchange = slider.oninput = apply;
  apply();

  const takeOver = () => { dimAgain = false; };
  document.addEventListener("pointerdown", takeOver);
  document.addEventListener("keydown", takeOver);
  document.addEventListener("visibilitychange", takeOver);
  document.addEventListener("click", () => {
    if (keptFullscreen && $("dim").hidden) wakeScreen(); // leaves the leftover browser fullscreen
    keptFullscreen = false;
  });

  setInterval(() => {
    if (!toggle.checked) return;
    const level = detector.sample();
    const moving = level !== null && level >= slider.value / 100;
    $("motionLevel").style.transform = `scaleX(${level ?? 0})`;
    $("motionGate").classList.toggle("open", moving);
    const text = level === null ? "Kein Bild vom Baby-Handy, daher keine Erkennung."
      : detector.brightness < TOO_DARK ? "Das Bild ist zu dunkel. Bitte „Bild aufhellen“ einschalten."
      : "Regler nach links: reagiert schon auf kleine Bewegungen.";
    if ($("motionState").textContent !== text) $("motionState").textContent = text;

    if (moving) lastMotion = Date.now();
    // Connection problems stay visible.
    if (dimAgain && isHealthy() && age(lastMotion) > DIM_AGAIN_MS) {
      dimAgain = false;
      dimScreen();
    }

    // Only motion seen while the screen is dark counts.
    hits = moving && !$("dim").hidden ? hits + 1 : 0;
    if (hits < MOTION_SAMPLES) return;
    hits = 0;
    // Browser fullscreen is kept, because dimming again could not request it without a tap.
    $("dim").hidden = true;
    dimAgain = keptFullscreen = true;
    window.scrollTo(0, 0); // the video is at the top of the page
  }, MOTION_INTERVAL_MS);
}
