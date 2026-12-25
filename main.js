"use strict";

(function main() {
  const isRoomId = id => /^baby-[0-9a-f]{32}$/.test(id ?? "");
  const showStart = () => {
    const roomId = location.hash.slice(1);
    const isInvite = isRoomId(roomId);
    const last = lastRoom.get();
    $("rejoin").hidden = !isRoomId(last);
    $("rejoin").onclick = () => startParent(last);
    $("startBaby").classList.toggle("filled", !isRoomId(last));
    $("startBaby").classList.toggle("tonal", isRoomId(last));
    $("join").hidden = !isInvite;
    $("home").hidden = isInvite;
    $("startParent").onclick = () => startParent(roomId);
  };
  showStart();
  for (const note of document.querySelectorAll(".direct-note")) note.hidden = !DIRECT;
  for (const note of document.querySelectorAll(".wifi-note")) note.hidden = DIRECT;

  // Opening another invite in a running tab only changes the hash.
  window.addEventListener("hashchange", () => {
    if ($("baby").hidden && $("parent").hidden && $("ended").hidden) showStart();
    else reloadPage();
  });
  $("startBaby").onclick = startBaby;
  $("endedHome").onclick = () => location.replace(PAGE);
  $("leaveJoin").onclick = () => { location.hash = ""; };

  for (const id of ["babyDim", "parentDim"]) $(id).onclick = () => {
    dimScreen();
    // Needs a tap on this device; also lets the screen light cover the browser bars.
    document.documentElement.requestFullscreen?.().catch(() => {});
  };
  setInterval(updateClock, 5000);
  $("dim").onclick = wakeScreen;
})();
