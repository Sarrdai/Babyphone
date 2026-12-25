# Babyphone

Browser-based baby monitor (audio and video) for phones on the same Wi-Fi. Static files only, no build step.

1. Enable GitHub Pages: *Settings → Pages → Deploy from a branch*, folder `/ (root)`.
2. Open the page on the baby's phone and tap "Beim Baby".
3. Scan the QR code with each parent phone and tap "Verbinden".

Media flows directly between the phones via WebRTC. The public PeerJS server (`0.peerjs.com`) is only used to
set up connections. No STUN/TURN is configured, and candidates with public addresses are dropped.

Experimental: open the page with `?direct` on the baby's phone to let phones in different networks connect
(e.g. Wi-Fi and mobile data). This adds a public STUN server, allows public addresses, limits the video to 500 kbit/s and shows
connection details. There is still no relay, so it does not work between all networks.

Each parent phone watches the received video for motion and wakes its dimmed screen when something moves.
It dims again after a minute without motion, unless the phone was touched (can be switched off or adjusted under "Bewegung"). In a dark room this needs "Bild aufhellen".

"Beenden" on the parent phone ends the session. Closing the tab may not: the browser can keep it alive for a while.
Turning the screen off during a session raises the alarm. It starts softly and reaches full volume after 5 seconds. It can be silenced with the pause button on the lock
screen or a headset. Web pages cannot react to the volume keys.

Limits: keep the page in the foreground with the screen on, and keep both phones charging.
This is not a certified baby monitor.
