# Project Memory

A compact record for future contributors and coding agents. Read this first. Keep it current.

## Purpose

A free, local, privacy-preserving Chrome extension that lets students get, reconstruct, inspect and
export transcripts of Panopto recordings they are authorized to view. Its distinguishing feature is
honest quality and coverage reporting: no invented completeness percentages.

## Status (2026-12-07, v0.1.0)

- Phases 0–2 done; Phase 3 partly done (automated tests, synthetic browser verification). Real-deployment
  manual testing **not yet done**.
- Not published anywhere. Do not push or submit to the Chrome Web Store without the owner's explicit
  approval.

## Key discoveries

1. A recording can have **no published captions** (`AvailableCaptions: []`, `HasCaptions: false`)
   while its **speech is indexed for search**. The viewer's search (`Viewer/Search/Results.aspx`)
   returns `MachineTranscript` events with `Data`, `Time`, `PublicId`.
2. Proof of concept on one ~80-min lecture: "the" → 337 segments; +"and" → 424; 30 common words →
   592 unique segments, ~10,000 words, spanning start to end. True total unknown.
3. **Panopto Plus (crazoter/panplus, GPL-3.0, 2019)** already called `Results.aspx` with an *empty query*
   and kept `MachineTranscript` events. Do not claim the endpoint idea is novel. Whether empty queries
   still return everything is hypothesis H1.
4. Caption retrieval in the ecosystem: `DeliveryInfo.aspx` (`getCaptions=true&language=n`) and
   `GenerateSRT.ashx`. The public REST API has no caption-text endpoint.
5. **Panopto's Acceptable Use Policy** prohibits automated systems and access other than through publicly
   supported interfaces. Hence: capture mode by default, automated search off by default and gated by a
   per-job confirmation.
6. Synthetic evaluation: per-query result caps dominate recovery (cap 50 → ~50% recall); saturation
   ("no new results") is not completeness.

## Design decisions (and why)

| Decision | Reason |
|---|---|
| Independent MIT implementation, no copied code | GPL/AGPL/unlicensed prior art; MV2 legacy |
| `activeTab` + `scripting` + `storage`, no host permissions | Minimal access; works on custom institution domains |
| Jobs run in the content script | Survives popup closing; same-origin session; MV3 SW lifetime limits |
| `chrome.storage.session` for state | Partial-result preservation without writing lecture text to disk |
| Capture mode via MAIN-world XHR/fetch observer | Lets users build transcripts through Panopto's own UI with zero extra requests; also learns the deployment's real request format |
| Stop on any error, never retry | Respect auth, access and rate limits |
| Keep `originalText` and `cleanedText`; observed vs estimated ends | Never silently alter or invent content |
| Overlaps reported, not merged | Merging could delete real speech |
| Completeness always "unknown" (or "no data") | Cannot be established from search results |
| CSP `connect-src 'none'` on extension pages | Makes "sends nothing" enforceable |
| Zero runtime deps; esbuild + vitest + TS only | Small attack surface, easy review |

## Experimental results log

| Date | Recording (no ids!) | Method | Result |
|---|---|---|---|
| before repo | 80-min lecture, no captions | manual + scripted search | 337 / 424 / 592 segments (see above) |
| 2026-12-07 | synthetic ×5 | `npm run evaluate` | see TECHNICAL_DISCOVERY.md §4 |

*Add rows from the manual checklist here (numbers only).*

## Failed / rejected approaches

See TECHNICAL_DISCOVERY.md §6: exhaustive enumeration, saturation-as-completeness, auto-merging
overlaps, cookie export, broad host permissions, service-worker jobs.

## Known limitations / open issues

- Not yet tested on a real Panopto deployment through `chrome://extensions` (only via a stubbed harness
  against the mock server).
- Real `EventTargetType` names for OCR/notes and the real caption item fields are assumed.
- Players embedded in LMS iframes are not accessible with `activeTab`. The popup links to the direct
  recording URL instead.
- Seeking sets `currentTime` on all `<video>` elements. Panopto's multi-stream sync is unverified.
- SRT cannot mark estimated end times (VTT/JSON/CSV do; the UI warns).
- Untimed TXT imports are excluded from the timeline and subtitle exports.
- Imports in the viewer go to a separate "workspace" copy, so the live Panopto tab document is never
  overwritten. A later popup action on the tab will not include those imports.
- Caption agreement is shown only when a document has both a timed caption track and search-found
  segments. It measures agreement with the captions, not completeness against the audio.
- The `GenerateSRT.ashx` fallback's parameter names (`id`, `language`) are assumed, not verified.

## Outstanding tasks

See ROADMAP.md "Next (0.2)". Highest value: run checklist items M6–M8 and M12 to answer H1/H2.

## How to work on this repo

`npm install`, `npm run check`, `npm run mock-server` (synthetic Panopto at localhost:8765),
load `dist/` unpacked. The viewer demo is `viewer.html?demo=1`, served from `dist/` by any static server.
Never commit real transcripts, recording ids, HAR files or session information.
