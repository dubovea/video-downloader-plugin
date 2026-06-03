# CDN Video Downloader

Chrome MV3 extension for downloading user-provided direct video URLs and allowed HLS `.m3u8` streams.

## Development

```bash
npm install
npm run test
npm run typecheck
npm run build
```

## Load in Chrome

1. Run `npm run build`.
2. Open `chrome://extensions`.
3. Enable Developer mode.
4. Click Load unpacked.
5. Select the generated `dist` folder.

## Current Scope

- Direct media URLs: `.mp4`, `.webm`, `.mov`, `.mkv`.
- HLS playlists: master/media `.m3u8`, relative segment URLs, variant quality selection, init segments, byte-range segments, duplicate resource caching.
- Multiple URL downloads from the popup textarea.
- Page and network auto-detection for direct video files and HLS playlists.
- Download speed, per-job progress, pause/resume/cancel controls.
- Local download history stored in `chrome.storage.local`.
- Output for HLS is a concatenated `.ts` or fragmented `.mp4` file depending on segment type.
- Encrypted HLS, DRM, paywalls, login restrictions, and anti-bot bypasses are intentionally unsupported.
