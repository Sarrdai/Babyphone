# Babyphone

Browser-based baby monitor (audio and video) for phones on the same Wi-Fi. Static files only, no build step.

1. Enable GitHub Pages: *Settings → Pages → Deploy from a branch*, folder `/ (root)`.
2. Open the page on the baby's phone and tap "Beim Baby".
3. Scan the QR code with each parent phone and tap "Verbinden".

Media flows directly between the phones via WebRTC. The public PeerJS server (`0.peerjs.com`) is only used to
set up connections. No STUN/TURN is configured, and candidates with public addresses are dropped.

Limits: keep the page in the foreground with the screen on, and keep both phones charging.
This is not a certified baby monitor.
