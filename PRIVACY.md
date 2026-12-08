# Privacy Policy — Panopto Transcript Extractor

**Short version: everything happens in your browser. The extension sends your data nowhere.**

## What the extension accesses

- **Only the tab you activate.** The extension uses Chrome's `activeTab` permission. It can access a
  page only after you click its toolbar icon on that page. It has no access to other sites or tabs.
- **Recording metadata and transcript text** that your own Panopto viewer can display (title,
  duration, caption tracks, search results), obtained through the Panopto page you are signed in to.
- **Files you choose to import** in the transcript viewer.

## What it never accesses or stores

- Passwords, cookies, authentication tokens or any other credentials.
- Video or audio streams.
- Your browsing history, other tabs, or other websites.

## Where data is kept

- Collected transcripts are kept in `chrome.storage.session`, which Chrome holds **in memory only**.
  It is deleted when you close the browser (or when you click "Clear transcript" under "More options" in the popup). This lets a job
  survive closing the popup without writing lecture content to disk.
- Exports (TXT, JSON, CSV, Markdown, SRT, VTT, quality report) are created locally and saved through
  your browser's normal download mechanism. Where they go after that is up to you.

## What is transmitted

- **To the Panopto site you are viewing:** the same kind of requests the Panopto viewer makes (recording
  metadata, captions, or searches you ask for), sent from that page with your existing session.
- **To anyone else: nothing.** No analytics, telemetry, crash reporting, advertising, remote
  configuration or remote code. The extension's own pages have a Content Security Policy that blocks
  all network connections (`connect-src 'none'`).

## Permissions explained

| Permission | Why |
|---|---|
| `activeTab` | Access the current tab only after you click the extension. |
| `scripting` | Run the extension's code in that tab once you have clicked. |
| `storage` | Keep the in-progress transcript in session memory so closing the popup loses nothing. |

## Contact and changes

This is an open-source project; changes to data handling will be recorded in `CHANGELOG.md` and
this file. Not affiliated with or endorsed by Panopto.
