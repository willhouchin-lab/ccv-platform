# Cambridge Common Voices — Recording Studio 0.3 — Multi-Voice

Static, mobile-first technical prototype. Deploy index.html to an HTTPS static host such as Cloudflare Pages (no build command; output directory `.`). For local development, serve the folder at localhost, e.g. `python -m http.server 8000`. A secure context is necessary for microphone access.

1. Import a local uncompressed score-partwise MusicXML file (the supplied Country Roads score has two voices sharing one staff). The score is deliberately not included in this repository/package.
2. Select the voice and excerpt, set reference BPM (80 is a provisional default when no tempo is encoded), and play the synthesized reference.
3. Wear headphones and record a guide following the four-beat count-in. Listen back, set a practice speed, and use the alignment offset to compensate for device latency. Record each voice separately using its own controls. Re-recording replaces only that voice after confirmation. Guides and alignment settings are saved in IndexedDB when available, and restored by importing the same MusicXML on the same browser/device. Download each guide as a backup.

The notation uses OpenSheetMusicDisplay 1.9.5 via CDN; internet access is necessary. Playback uses Web Audio and recorded audio uses MediaRecorder and pitch-preserving HTML audio playback. The current cursor mapping uses unique score onsets; validate against real score engraving. This is constant-tempo guided alignment, not automatic rubato alignment. Tempo changes, repeats, complex polyphony, compressed MXL, independently timed tracks, cloud take storage, accounts, member recording submissions and access control are not implemented. Microphone and browser playback require actual iOS/Android testing. Only use authorized music and test recordings. Do not collect real member data in this prototype.

The rehearsal mixer and the alignment check play from the earliest recorded measure to the latest. A voice with a shorter recording is silent outside its own measures. All guides in a mix still need the same reference tempo.
