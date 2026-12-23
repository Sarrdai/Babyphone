"use strict";

(function main() {
  const showStart = () => {
    const roomId = location.hash.slice(1);
    const isInvite = /^baby-[0-9a-f]{32}$/.test(roomId);
    $("join").hidden = !isInvite;
    $("home").hidden = isInvite;
    $("startParent").onclick = () => startParent(roomId);
  };
  showStart();

  // Opening another invite in a running tab only changes the hash.
  window.addEventListener("hashchange", () => {
    if ($("baby").hidden && $("parent").hidden) showStart();
    else location.reload();
  });
  $("startBaby").onclick = startBaby;
  $("leaveJoin").onclick = () => { location.hash = ""; };

  for (const id of ["babyDim", "parentDim"]) $(id).onclick = () => { updateClock(); $("dim").hidden = false; };
  setInterval(updateClock, 5000);
  $("dim").onclick = () => { $("dim").hidden = true; };
})();
