# Testing

## 1. Automated tests

```bash
npm install
npm test            # Vitest: unit + integration tests (Node, no browser, no network)
npm run typecheck   # tsc --noEmit (strict)
npm run check       # typecheck + tests + build
npm run evaluate    # synthetic acquisition evaluation (prints a Markdown table)
```

All network traffic in tests goes to mocked `HttpClient`s. All fixtures in `tests/fixtures/` are
synthetic (see the README there). **Do not add real lecture data, recording IDs, cookies or HAR files
from a real institution.**

Last run (2026-12-07): **10 test files, 133 tests, all passing**; strict typecheck clean. CI
(`.github/workflows/ci.yml`) runs the same `npm run check` on every push and pull request.

| Area | File | Covers |
|---|---|---|
| Text | `tests/unit/normalization.test.ts` | HTML removal (incl. `a < b` safety), entity decoding, whitespace, tokenization, time formatting/parsing |
| Parsers | `tests/unit/parsers.test.ts` | Search JSON parsing, speech filtering, OCR/other exclusion, malformed/empty/error responses, DeliveryInfo with and without captions, caption tracks, SRT/VTT/TXT |
| Engine | `tests/unit/reconstruction.test.ts` | Deduplication by id and by fingerprint, id conflicts, malformed inputs, chronological sorting, end-time estimation |
| Quality | `tests/unit/quality.test.ts` | Gap detection (leading/internal/trailing), overlaps (incl. cross-source), bins, marginal contributions, truncation heuristic, "unknown" completeness, reference comparison |
| Export | `tests/unit/exporters.test.ts` | All formats, estimated-end labelling, CSV escaping and formula-injection guard, JSON and SRT/VTT round-trips, filenames, empty documents |
| Import | `tests/unit/import.test.ts` | Format detection, HAR, multi-file merging, duplicate imports, bad files |
| Detection/HTTP | `tests/unit/detect-and-http.test.ts` | Supported and unsupported pages, embedded players, HTTP status / redirect / login-page classification |
| Search job | `tests/integration/searchJob.test.ts` | Sequential execution and delays, limits, stop on 401/403/404/429/5xx/redirect/malformed/network, cancellation (between queries and during delay), resume, diminishing returns, empty-query-first, partial-result preservation, capture ingestion |
| Captions | `tests/integration/captions.test.ts` | Recordings with and without published captions, access errors, cancellation, captions-as-reference evaluation, `GenerateSRT.ashx` fallback (used only for unreadable/empty/404 responses, never after 401/403/429, at most one extra request) |
| Evaluation | `tests/unit/evaluation.test.ts` | Which segments count as caption reference vs search-found; caption-agreement summary is absent unless both exist |

## 2. Browser verification already performed (development session)

The real built bundle `dist/content.js` was loaded into the mock Panopto viewer
(`npm run mock-server`) in a Chromium-based browser with a minimal stub of the `chrome.runtime` /
`chrome.storage.session` APIs. This exercised real `fetch`/XHR against a local HTTP server. Results:

- Detection + metadata via DeliveryInfo: title, duration, date, caption languages ✔
- Captions: 300 segments retrieved, persisted after each step ✔
- Capture: the compiled page hook recorded two manual searches made through the page's own
  XHR search form; the request template was learned; a forged message on the wrong channel was
  ignored; the page's own search kept working ✔
- Automated search refused without acknowledgment ✔; requested 100 ms delay clamped to 1 s ✔
- HTTP 429 after three searches → stopped with `rate-limited`, partial results kept ✔
- HTTP 401 → `auth-required`, with the page title used as a fallback ✔
- Cancel during a 5 s delay → stopped within ~100 ms ✔
- Page reload during a job → next session reports `interrupted` with partial results ✔
- Viewer (demo mode) rendered in light and dark mode; transcript search/highlighting ✔
- Popup rendered with a stubbed state ✔

**Not yet verified:** loading the packaged extension through `chrome://extensions` and using it on a
real Panopto deployment. That is the manual checklist below.

## 3. Manual test checklist (real, authorized recordings)

Use only recordings you are authorized to view. Use the **capture** workflow unless you have
confirmed that automated search is permitted (see ACCESS_AND_PERMISSIONS.md). Do not commit any
outputs from these tests to the repository.

### Setup
- [ ] M0 `npm install && npm run build`; load `dist/` as an unpacked extension (README).
- [ ] M1 Optional dry run against the mock server: `npm run mock-server`, open
      `http://localhost:8765/`, and repeat M3–M9 on the synthetic recordings (no real server involved).

### Detection
- [ ] M2 On a non-Panopto page, the popup explains the page is unsupported.
- [ ] M3 On your recording (`…/Panopto/Pages/Viewer.aspx?id=…`), the popup shows the correct title
      and duration, and offers **Start collecting** (no captions — expected for the proof-of-concept
      recording) or **Get transcript** (captions published).
- [ ] M4 On a course page that embeds the player (LMS), the popup offers a direct link to the recording.

### Captions (if you have access to any recording with published captions)
- [ ] M5 **Get transcript** retrieves the track; line count is plausible; open the viewer and compare
      a few lines with the player's Captions tab. If the result message says "via the caption download
      link", note it: the DeliveryInfo caption response was not readable on your deployment.

### Collect from my searches (recommended for the proof-of-concept recording)
- [ ] M6 Click **Start collecting**, close the popup, then search for "the" in Panopto's own search box.
      Reopen the popup: "Collecting — 1 search so far" and a line count (expect ~337 if the
      proof-of-concept behaviour holds).
- [ ] M7 Search "and": the count should grow (POC: 424 total). Open the viewer. Check that OCR or slide
      results are not in the transcript and the "Excluded OCR / other" count is non-zero if the
      search UI showed slide hits. **Note the real `EventTargetType` values** (export JSON → `rawType`).
- [ ] M8 Search with an **empty or one-character query** if the Panopto UI allows it, and note how many
      results appear (hypothesis H1).
- [ ] M9 Viewer: summary, timeline, possible gaps, search (`/` to focus, Escape to clear), Copy,
      "Raw text" toggle, clicking a timestamp moves the video (and brings its tab forward).

### Automated search (only if permitted)
- [ ] M10 Open **More options → Automated search**, leave the default list, max 30, delay 2 s, tick the confirmation,
      start. Watch progress; close and reopen the popup mid-run (the job continues).
- [ ] M11 Press Cancel mid-run; partial results remain and the stop reason says "Cancelled".
- [ ] M12 After completion, download **Quality report (.md)** from the viewer's Download menu. Record: result count of the empty query
      (H1), whether several queries returned an identical maximum (H2), total unique segments
      (POC: 592 with 30 words), and the number of potential gaps.

### Export
- [ ] M13 Download every format. Open the SRT/VTT in a video player or text editor; open the CSV in a
      spreadsheet (check non-ASCII text and quotes); check the filename has the title and date.
- [ ] M14 Import the exported JSON into a fresh viewer (open the viewer from a non-Panopto tab):
      the segment count should match.

### Robustness
- [ ] M15 Sign out of Panopto in another tab, then start an action: expect a sign-in message and an
      immediate stop.
- [ ] M16 Reload the Panopto tab during a job: on reopening the popup the job shows "Interrupted" and
      the partial results are still there.
- [ ] M17 Close the browser and reopen it: collected data is gone (session storage), as documented.

Record findings (numbers only, no transcript text or identifiers) in `docs/PROJECT_MEMORY.md`
under "Experimental results".
