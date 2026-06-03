# AGENTS.md

Project instructions for Codex.

This project is a Google Chrome extension for downloading videos from web pages and direct video URLs. The goal is similar in spirit to Video DownloadHelper: detect available video streams, choose the best available quality, download CDN/media chunks efficiently, and merge them into a single playable video file.

Prioritize small, safe, verifiable changes over broad rewrites.

## Core Behavior

- Do not assume unclear requirements.
- For ambiguous tasks, ask a concise clarification before editing.
- If the task is clear, proceed without unnecessary questions.
- Prefer the simplest working solution.
- Do not add features, abstractions, configuration, or error handling that were not requested.
- Make surgical changes only. Every changed line must directly support the requested task.
- Match the existing project style even if a different style would be preferable.
- Do not refactor unrelated code.
- Do not rename files, functions, routes, or public APIs unless explicitly requested.
- Do not change formatting-only code outside the touched area.

## Before Editing

For non-trivial tasks, first inspect the relevant files and then state a brief plan:

1. What will be changed
2. What will not be changed
3. How the result will be verified

Do not start coding until the relevant existing implementation is understood.

## File Discovery Priority

When working on a feature or bug, inspect files in this order:

1. The file or component mentioned by the user
2. Nearby files in the same feature/module
3. Chrome extension files: `manifest.json`, background/service worker, content scripts, popup/options UI
4. Shared types, stream parsers, download managers, storage helpers, message handlers, API clients, or utilities used by that feature
5. Tests related to the touched code
6. Project config only if the task requires it

Avoid scanning the whole repository unless local context is insufficient.

## Change Rules

- Keep changes minimal.
- Prefer editing existing functions/components over introducing new layers.
- Do not introduce single-use abstractions.
- Do not move code between files unless it clearly reduces complexity for the requested task.
- Remove only imports, variables, and functions made unused by your own changes.
- If unrelated dead code is noticed, mention it in the final response instead of deleting it.
- Preserve existing naming conventions.
- Preserve existing UI/component patterns.

## TypeScript / Chrome Extension Rules

- Keep types explicit where the project already uses explicit types.
- Preserve the existing extension architecture: Manifest V3, service worker, content scripts, popup/options pages, message passing, and storage patterns.
- Do not replace existing state management or messaging patterns unless requested.
- Do not introduce new dependencies unless the task cannot reasonably be solved without them.
- For popup/options UI changes, preserve existing component library usage and class naming style.
- Avoid unnecessary memoization. Use `useMemo`, `useCallback`, or `React.memo` only when there is a real render/performance reason.
- Do not silence TypeScript errors with `any`, `as unknown as`, or `// @ts-ignore` unless there is no safe alternative and the reason is documented.
- Keep Chrome API usage explicit and typed where possible.
- Do not request broader Chrome permissions than required for the task.
- Prefer narrow `host_permissions` over `<all_urls>` unless the feature explicitly requires broad page/video detection.
- Do not add persistent tracking, analytics, telemetry, or remote logging unless explicitly requested.
- Do not collect, store, or transmit user browsing history beyond what is required for the active download task.

## Video Download / CDN Chunk Rules

When working on video detection, stream parsing, downloading, merging, or file output:

- Correctness is more important than cleverness.
- Prioritize reliable handling of common streaming formats:
  - direct media files: `.mp4`, `.webm`, `.mov`, `.mkv` when supported
  - HLS playlists: `.m3u8`
  - MPEG-DASH manifests: `.mpd`
  - segmented media/chunked CDN URLs
- Prefer readable, testable parsing logic over hardcoded site-specific hacks.
- Do not hardcode one website unless the task explicitly targets that website.
- Do not change public request/response shapes between extension modules unless explicitly requested.
- Preserve existing download queue, progress, retry, cancellation, and merge behavior.
- When selecting quality, choose the best available stream by clear criteria:
  - resolution
  - bitrate
  - codec/container compatibility
  - audio availability
  - estimated size
- Do not download duplicate variants of the same video unless requested.
- Do not merge audio/video streams incorrectly. If audio and video are separate, keep the merge pipeline explicit.
- Do not assume that the highest bitrate is always the best choice if the container/codec is unsupported by the current merge/output path.
- Keep concurrency controlled. Do not create unbounded parallel chunk downloads.
- Preserve chunk order when merging.
- Validate that all required chunks were downloaded before producing the final file.
- Handle edge cases:
  - empty playlist/manifest
  - single media file without chunks
  - missing audio track
  - separate audio/video tracks
  - duplicate chunk URLs
  - relative chunk URLs
  - expiring signed CDN URLs
  - failed chunk download
  - network cancellation
  - large files
  - unknown content length
  - unsupported codec/container
  - CORS or browser permission limitations
- Do not bypass DRM, Widevine/EME, encryption, paywalls, login restrictions, anti-bot systems, or access controls.
- Do not add logic whose purpose is to evade platform restrictions or copyright protections.
- The extension should be designed for videos the user is allowed to access and download.
- If a site or stream is protected, encrypted, or intentionally restricted, report it clearly instead of attempting to bypass it.

## Browser / Download Pipeline Rules

- Keep the separation clear:
  - content script detects page-level video candidates
  - service worker coordinates extension state, permissions, messaging, and downloads
  - popup/options UI displays candidates, quality choices, progress, and errors
  - stream parser parses playlists/manifests
  - download manager downloads chunks/files
  - merger/processor combines chunks into final output
- Use Chrome APIs through existing wrappers/helpers when present.
- Do not block the popup UI with heavy parsing, downloading, or merging work.
- Avoid loading full large videos into memory when a streaming/chunked approach is available.
- Prefer resumable or retryable download logic where the existing architecture already supports it.
- For large files, avoid unnecessary Blob copies.
- Keep progress reporting accurate:
  - discovered variants
  - selected quality
  - chunks completed
  - bytes downloaded when known
  - merge/conversion stage
  - final save status
- Make error messages actionable but concise.
- Do not expose internal stack traces to users unless this is already the project convention.

## Backend / Companion App Rules

If the project includes a local backend, native host, worker process, or companion app:

- Preserve existing API contracts.
- Do not change request/response shapes unless explicitly requested.
- Keep validation close to existing validation patterns.
- Do not add broad catch-all error handling unless it changes user-facing behavior intentionally.
- Do not change database schema, native messaging schema, or local file format unless the task explicitly requires it.
- Keep browser-side and native-side responsibilities clear.
- Use native/companion processing only for tasks that the browser cannot reliably perform, such as heavy muxing, conversion, or codec/container handling.
- Do not require the companion app for simple direct downloads unless the current architecture already requires it.

## Verification

Before finishing, run the smallest relevant checks available.

Use the project’s existing commands. Prefer, in order:

1. Targeted tests for the changed module
2. Typecheck
3. Lint
4. Extension build
5. Manual extension load/check only when necessary
6. Full test suite only when necessary

For video/download features, verify the smallest relevant scenario available:

- direct video URL detection
- HLS playlist parsing
- DASH manifest parsing
- quality selection
- chunk ordering
- retry/failure behavior
- merge/output file creation

If commands are unknown, inspect `package.json`, extension config, backend config, or existing docs first.

If a check fails:
- Fix failures caused by your changes.
- Do not fix unrelated failures unless asked.
- Clearly report unrelated failures.

## Final Response Format

End every task with:

- Summary: what changed
- Verification: what was run and the result
- Notes: any important tradeoffs, assumptions, or unrelated issues noticed

Keep the final response concise.
Do not include large code dumps unless requested.