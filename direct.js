"use strict";

// Beta mode (?direct) for phones in different networks: connection display, data saving, fast network switches.
// The normal Wi-Fi mode uses none of this.
const ROUTE_LOCAL = "WLAN";
const ROUTE_REMOTE = "Unterwegs (Beta)";
const routeName = local => local ? ROUTE_LOCAL : ROUTE_REMOTE;

// ---- Connection display ----
const candidateAddress = candidate => candidate?.address ?? candidate?.ip ?? "";
const ipVersion = address => address.includes(":") ? "IPv6" : /^\d+(\.\d+){3}$/.test(address) ? "IPv4" : "";
const isLocalAddress = address => isLocalCandidate(`candidate:0 1 udp 0 ${address}`);

// Phones in the same network share the first 64 bits of their public IPv6 addresses.
function sameIpv6Network(a, b) {
  if (!a.includes(":") || !b.includes(":")) return false;
  const prefix = address => {
    const [head, tail] = address.toLowerCase().split("::");
    const groups = head ? head.split(":") : [];
    const rest = tail ? tail.split(":") : [];
    const zeros = tail === undefined ? [] : Array(8 - groups.length - rest.length).fill("0");
    return [...groups, ...zeros, ...rest].slice(0, 4).map(g => parseInt(g, 16)).join(":");
  };
  return prefix(a) === prefix(b);
}

async function inspectLink(connection) {
  const stats = new Map();
  (await connection.getStats()).forEach(report => stats.set(report.id, report));
  const reports = [...stats.values()];

  const publicVersions = type => [...new Set(reports.filter(r => r.type === type)
    .map(candidateAddress).filter(a => ipVersion(a) && !isLocalAddress(a)).map(ipVersion))].sort();

  const selectedId = reports.find(r => r.type === "transport" && r.selectedCandidatePairId)?.selectedCandidatePairId;
  const pair = stats.get(selectedId)
    ?? reports.find(r => r.type === "candidate-pair" && r.nominated && r.state === "succeeded");
  const link = {
    own: publicVersions("local-candidate"), other: publicVersions("remote-candidate"),
    connected: Boolean(pair) && connection.connectionState === "connected", local: false, version: "", bytes: 0,
  };
  if (!link.connected) return link;

  // Browsers hide some addresses, so either end may be missing.
  const [own, other] = [pair.localCandidateId, pair.remoteCandidateId].map(id => candidateAddress(stats.get(id)));
  link.local = Boolean(other && isLocalAddress(other)) || sameIpv6Network(own, other);
  link.version = ipVersion(own) || ipVersion(other);
  link.bytes = (pair.bytesSent ?? 0) + (pair.bytesReceived ?? 0);
  return link;
}

// getTargets returns objects to store the result in, with their RTCPeerConnection. The first one is shown.
function setupDirectCard(panel, getTargets) {
  if (!DIRECT) return;
  panel.append($("directCard"));
  $("directCard").hidden = false;
  const startedAt = Date.now();
  let connectedAfter = null;
  let total = 0;
  let last = { connection: null, bytes: 0, time: 0 };

  const update = async () => {
    const targets = getTargets();
    await Promise.all(targets.map(async ({ target, connection }) => {
      target.link = connection && connection.connectionState !== "closed" ? await inspectLink(connection) : null;
    }));
    const { target, connection } = targets[0] ?? {};
    const link = target?.link;
    const connected = Boolean(link?.connected);
    if (connected) connectedAfter ??= Math.round((Date.now() - startedAt) / 1000);

    const now = Date.now();
    const same = last.connection === connection;
    const added = connected ? Math.max(0, link.bytes - (same ? last.bytes : 0)) : 0;
    total += added;
    const rate = connected && same ? `, ${Math.round(added * 8 / (now - last.time))} kbit/s` : "";
    if (connected || !same) last = { connection, bytes: connected ? link.bytes : 0, time: now };

    const list = versions => versions?.join(" und ") || "keine";
    // The other phone may know better, because browsers hide some addresses.
    $("directRoute").textContent = connected
      ? [routeName(link.local || parent_.baby.local), link.version].filter(Boolean).join(", ") : "Nicht verbunden";
    $("directTime").textContent = connectedAfter == null ? "–" : `${connectedAfter} s`;
    $("directOwn").textContent = list(link?.own);
    $("directOther").textContent = list(link?.other);
    $("directData").textContent = `${(total / 1e6).toFixed(1)} MB${rate}`;
  };
  const tick = () => update().catch(e => console.warn(e));
  tick();
  every(2 * TICK_MS, tick);
}

// ---- Network switches ----
function onNetworkChange(callback) {
  window.addEventListener("online", callback);
  // "change" also fires for mere speed estimates; the type is only known on Android.
  const network = navigator.connection;
  let type = network?.type;
  network?.addEventListener?.("change", () => {
    if (network.type === type) return;
    type = network.type;
    if (type !== "none") callback();
  });
}

// ---- Data saving, parent side: tells the baby device what is needed right now ----
const FULL_VIDEO = { size: 1280, fps: 15 };
const MOTION_VIDEO = { size: 240, fps: 5 }; // enough for the 64x48 motion detector
const WANT_REPEAT_MS = 5000;
const lastWant = { conn: null, text: "", time: 0 };

function wantedVideo() {
  const video = $("remote");
  if (document.pictureInPictureElement === video) return { size: 640, fps: 15 };
  if (document.visibilityState !== "visible") return null;
  if (!$("dim").hidden) return $("motionWake").checked ? MOTION_VIDEO : null;
  if (!video.videoWidth) return FULL_VIDEO;
  const box = video.getBoundingClientRect();
  const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight) * Math.min(2, devicePixelRatio);
  const size = scale * Math.max(video.videoWidth, video.videoHeight);
  return { size: Math.min(FULL_VIDEO.size, Math.max(320, Math.ceil(size / 160) * 160)), fps: FULL_VIDEO.fps };
}

function sendWant() {
  const { conn } = parent_;
  if (!DIRECT || !conn?.open) return;
  const want = { video: wantedVideo(), threshold: gate.threshold };
  const text = JSON.stringify(want);
  if (conn === lastWant.conn && text === lastWant.text && age(lastWant.time) < WANT_REPEAT_MS) return;
  Object.assign(lastWant, { conn, text, time: Date.now() });
  conn.send({ want });
}

function setupDataSaving() {
  if (!DIRECT) return;
  new MutationObserver(sendWant).observe($("dim"), { attributeFilter: ["hidden"] }); // no delay when waking up
  document.addEventListener("visibilitychange", sendWant);
}

// Below the threshold only silence arrives, so the baby device reports the level separately.
const reported = { level: 0, time: 0 };
function mergeReportedLevel(level) {
  if (age(reported.time) > 1200 || reported.level <= level) return level;
  $("parentLevel").style.transform = `scaleX(${reported.level})`;
  return reported.level;
}

// Fewer, larger audio packets, and almost none during silence. Discontinuous transmission may drop
// very faint sounds, so it stays off while the parent wants to hear everything.
function saveAudioData(sdp) {
  const opus = sdp.match(/^a=rtpmap:(\d+) opus\//mi)?.[1];
  if (!opus) return sdp;
  if (gate.threshold) sdp = sdp.replace(new RegExp(`^(a=fmtp:${opus} [^\\r\\n]*)`, "m"), "$1;usedtx=1");
  return sdp.replace(new RegExp(`^(a=rtpmap:${opus} [^\\r\\n]*)`, "m"), "$1\r\na=ptime:60");
}

// ---- Data saving, baby side ----
const LEVEL_REPORT_MS = 500;
const GATE_MARGIN = 0.06; // 3 dB, so the parent's own gate never waits for sound withheld here

function applyWant(conn, want) {
  const receiver = baby.receivers.get(conn);
  if (!DIRECT || !receiver) return;
  const { size, fps } = want.video ?? {};
  receiver.video = size > 0 && fps > 0 ? { size: Math.min(size, FULL_VIDEO.size), fps: Math.min(fps, FULL_VIDEO.fps) } : null;
  const threshold = Number.isFinite(want.threshold) ? want.threshold : 0;
  // Discontinuous transmission is negotiated per call.
  const renegotiate = receiver.threshold !== undefined && Boolean(receiver.threshold) !== Boolean(threshold);
  receiver.threshold = threshold;
  if (renegotiate) callReceiver(conn);
  shapeVideo(receiver).catch(e => console.warn(e));
}

async function shapeVideo(receiver) {
  const sender = receiver.call?.peerConnection?.getSenders().find(s => s.track?.kind === "video");
  const parameters = sender?.getParameters();
  const encoding = parameters?.encodings?.[0];
  if (!encoding) return;
  const wanted = receiver.video === undefined ? FULL_VIDEO : receiver.video;
  const change = { active: Boolean(wanted) };
  if (wanted) {
    const source = night.vision?.running ? $("nightCanvas") : sender.track.getSettings();
    const available = Math.max(source.width || 0, source.height || 0) || FULL_VIDEO.size;
    change.scaleResolutionDownBy = Math.max(1, available / wanted.size);
    change.maxFramerate = wanted.fps;
    change.maxBitrate = wanted.fps < FULL_VIDEO.fps ? 60_000 : Math.max(150_000, Math.round(500_000 * wanted.size / FULL_VIDEO.size));
  }
  if (Object.entries(change).every(([key, value]) => encoding[key] === value)) return;
  Object.assign(encoding, change);
  await sender.setParameters(parameters);
}

// Every receiver has its own threshold, so each one gets its own copy of the microphone track.
function directStream(receiver, stream) {
  receiver.audio?.stop();
  receiver.audio = stream.getAudioTracks()[0]?.clone();
  return new MediaStream([...(receiver.audio ? [receiver.audio] : []), ...stream.getVideoTracks()]);
}

// Sends silence while it is quieter than the receiver's threshold. In doubt sound is sent.
function gateReceivers(level) {
  if (!DIRECT) return;
  baby.receivers.forEach((receiver, conn) => {
    const { threshold = 0, audio } = receiver;
    const measuring = audioContext.state === "running";
    if (!threshold || !measuring || level >= threshold - GATE_MARGIN) receiver.lastLoud = Date.now();
    const open = Date.now() - (receiver.lastLoud ?? 0) < GATE_HOLD_MS;
    if (audio && audio.enabled !== open) audio.enabled = open;

    if (!threshold || !conn.open) return;
    receiver.peak = Math.max(receiver.peak ?? 0, level);
    const urgent = level >= threshold && !receiver.wasLoud;
    receiver.wasLoud = level >= threshold;
    if (!urgent && Date.now() - (receiver.levelSent ?? 0) < LEVEL_REPORT_MS) return;
    conn.send({ level: Number(receiver.peak.toFixed(2)) });
    receiver.levelSent = Date.now();
    receiver.peak = 0;
  });
}
