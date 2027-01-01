# Babyphone

Browser-based baby monitor (audio and video) for phones on the same Wi-Fi. Static files only, no build step.

1. Enable GitHub Pages: *Settings → Pages → Deploy from a branch*, folder `/ (root)`.
2. Open the page on the baby's phone and tap "Beim Baby".
3. Scan the QR code with each parent phone and tap "Verbinden".

Media flows directly between the phones via WebRTC. The public PeerJS server (`0.peerjs.com`) is only used to
set up connections. No STUN/TURN is configured, and candidates with public addresses are dropped.

Beta: "Unterwegs-Modus" on the start page (`?direct`) lets phones in different networks connect, e.g. over mobile data.
It adds a public STUN server and allows public addresses. There is still no relay, so it does not work between all networks.
Each parent phone has to be confirmed once on the baby's phone; "Neuer Code" revokes all confirmations.
The status shows whether the phones are connected by Wi-Fi or remotely, and network switches reconnect automatically.
To save data, the baby's phone only sends video in the displayed size (small while the parent screen is dimmed, none if motion
wake-up is off, too) and only sends sound above the volume threshold set on the parent phone.

Each parent phone watches the received video for motion and wakes its dimmed screen when something moves.
It dims again after a minute without motion, unless the phone was touched (can be switched off or adjusted under "Bewegung"). In a dark room this needs "Bild aufhellen".

"Beenden" on the parent phone ends the session. Closing the tab may not: the browser can keep it alive for a while.
Turning the screen off during a session raises the alarm. It starts very softly and reaches full volume after 30 seconds. It can be silenced with the pause button on the lock
screen or a headset. Web pages cannot react to the volume keys.

Both phones have a "Pause" button for using other apps. On the baby's phone it releases camera and microphone and is passed on to the
parents, whose phones show it instead of raising the alarm. On a parent phone it stops sound and alarm there only.
Coming back to the page ends the pause.

iPhones stop music from other apps while a web page uses the microphone. Music on a separate speaker (e.g. Spotify Connect) is not affected.

Limits: keep the page in the foreground with the screen on, and keep both phones charging.
This is not a certified baby monitor.
