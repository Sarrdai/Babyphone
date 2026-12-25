"use strict";

// Experimental direct mode (?direct): shows whether and how the two phones reached each other.
const DIRECT_VIDEO_BITRATE = 500_000; // protects mobile data plans

const candidateAddress = candidate => candidate?.address ?? candidate?.ip ?? "";
const ipVersion = address => address.includes(":") ? "IPv6" : /^\d+(\.\d+){3}$/.test(address) ? "IPv4" : "";
const isLocalAddress = address => isLocalCandidate(`candidate:0 1 udp 0 ${address}`);

async function inspectLink(connection) {
  const stats = new Map();
  (await connection.getStats()).forEach(report => stats.set(report.id, report));
  const reports = [...stats.values()];

  const publicVersions = type => [...new Set(reports.filter(r => r.type === type)
    .map(candidateAddress).filter(a => ipVersion(a) && !isLocalAddress(a)).map(ipVersion))].sort();

  const selectedId = reports.find(r => r.type === "transport" && r.selectedCandidatePairId)?.selectedCandidatePairId;
  const pair = stats.get(selectedId)
    ?? reports.find(r => r.type === "candidate-pair" && r.nominated && r.state === "succeeded");
  const result = { own: publicVersions("local-candidate"), other: publicVersions("remote-candidate"), route: null, bytes: 0 };
  if (!pair || connection.connectionState !== "connected") return result;

  // Browsers hide some addresses, so either end may be missing.
  const addresses = [pair.localCandidateId, pair.remoteCandidateId].map(id => candidateAddress(stats.get(id)));
  const remote = addresses[1];
  const version = addresses.map(ipVersion).find(Boolean) ?? "IP-Version unbekannt";
  result.route = remote && isLocalAddress(remote) ? `Lokales Netz (${version})` : `Direkt (${version})`;
  result.bytes = (pair.bytesSent ?? 0) + (pair.bytesReceived ?? 0);
  return result;
}

async function limitVideo(connection) {
  for (const sender of connection.getSenders()) {
    if (sender.track?.kind !== "video") continue;
    const parameters = sender.getParameters();
    const encoding = parameters.encodings?.[0];
    if (!encoding || encoding.maxBitrate === DIRECT_VIDEO_BITRATE) continue;
    encoding.maxBitrate = DIRECT_VIDEO_BITRATE;
    await sender.setParameters(parameters);
  }
}

// getConnections returns the current RTCPeerConnections; the first one is shown.
function setupDirectCard(panel, getConnections) {
  if (!DIRECT) return;
  panel.append($("directCard"));
  $("directCard").hidden = false;
  const startedAt = Date.now();
  let connectedAfter = null;
  let last = { connection: null, bytes: 0, time: 0 };

  const update = async () => {
    const connections = getConnections().filter(c => c && c.connectionState !== "closed");
    for (const c of connections) limitVideo(c).catch(e => console.warn(e));
    const connection = connections[0];
    const link = connection && await inspectLink(connection);
    if (link?.route) connectedAfter ??= Math.round((Date.now() - startedAt) / 1000);

    const now = Date.now();
    const rate = link?.route && last.connection === connection
      ? Math.max(0, Math.round((link.bytes - last.bytes) * 8 / (now - last.time))) : null;
    last = { connection, bytes: link?.bytes ?? 0, time: now };

    const list = versions => versions?.join(" und ") || "keine";
    $("directRoute").textContent = link?.route ?? "Nicht verbunden";
    $("directTime").textContent = connectedAfter == null ? "–" : `${connectedAfter} s`;
    $("directOwn").textContent = list(link?.own);
    $("directOther").textContent = list(link?.other);
    $("directData").textContent = link?.route ? `${(link.bytes / 1e6).toFixed(1)} MB${rate == null ? "" : `, ${rate} kbit/s`}` : "–";
  };
  const tick = () => update().catch(e => console.warn(e));
  tick();
  every(2 * TICK_MS, tick);
}
