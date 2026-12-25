"use strict";

// Beta mode: a parent phone has to be confirmed once on the baby's phone before it receives anything.
// It identifies itself with a random secret, sent over the encrypted data channel only.
const isDeviceId = id => /^[0-9a-f]{32}$/.test(id ?? "");
// Shown on both phones, so a stranger's request can be told apart.
const approvalCode = device => String(parseInt(device.slice(0, 8), 16) % 10000).padStart(4, "0");

// ---- Parent side ----
let ownDevice = null;
function deviceId() {
  const key = `${STORAGE_PREFIX}-device`;
  try { ownDevice ??= localStorage.getItem(key); } catch { /* storage blocked */ }
  if (!isDeviceId(ownDevice)) {
    ownDevice = randomId();
    try { localStorage.setItem(key, ownDevice); } catch { /* confirmed again after a reload */ }
  }
  return ownDevice;
}

const isAwaitingApproval = () => age(parent_.approvalAt) < FRESH_MS;

function handleApproval(state) {
  parent_.approvalAt = state === "pending" ? Date.now() : 0;
  if (state === "denied") parent_.denied = true;
}

// ---- Baby side ----
const approval = {
  pending: new Map(), // connection -> { device, lastSeen }
  shown: null,        // device the dialog is asking about
};
const MAX_DEVICES = 20;

function handleUnapproved(conn, message) {
  const request = approval.pending.get(conn);
  if (request) request.lastSeen = Date.now();
  else if (isDeviceId(message?.device)) {
    if (baby.room.devices?.includes(message.device)) return addReceiver(conn);
    approval.pending.set(conn, { device: message.device, lastSeen: Date.now() });
    conn.send({ approval: "pending" });
    askForApproval();
  }
}

function forgetRequest(conn) {
  if (!approval.pending.delete(conn)) return;
  if (approval.shown && !requestsOf(approval.shown).length) $("confirmDevice").close("gone");
}

const requestsOf = device => [...approval.pending].filter(([, r]) => r.device === device).map(([conn]) => conn);

function askForApproval() {
  const next = approval.pending.values().next().value;
  if (approval.shown || !next) return;
  approval.shown = next.device;
  $("deviceCode").textContent = approvalCode(next.device);
  const dialog = $("confirmDevice"); // modal, so it also covers the night screen
  dialog.returnValue = "";
  dialog.showModal();
}

function setupApproval() {
  $("confirmDevice").onclose = () => {
    const device = approval.shown;
    const answer = $("confirmDevice").returnValue;
    approval.shown = null;
    if (answer === "ok") {
      baby.room.devices = [...(baby.room.devices ?? []), device].slice(-MAX_DEVICES);
      saveRoom(baby.room);
    }
    for (const conn of requestsOf(device)) {
      approval.pending.delete(conn);
      if (answer === "ok") {
        addReceiver(conn);
      } else {
        conn.send({ approval: "denied" });
        setTimeout(() => conn.close(), 1000); // lets the message through
      }
    }
    askForApproval();
  };
}

// Keeps waiting parents informed and drops the ones that are gone.
function approvalTick() {
  approval.pending.forEach(({ lastSeen }, conn) => {
    if (conn.open && Date.now() - lastSeen < RECEIVER_TIMEOUT_MS) return conn.send({ approval: "pending" });
    forgetRequest(conn);
    conn.close();
  });
}
