# Architecture

## 1. Goals that shaped the design

1. **Correct, honest output.** Never invent speech, never claim completeness, keep original text.
2. **Privacy.** Local only; no credentials; minimal permissions.
3. **Robustness to an undocumented, changing interface.** Isolate Panopto specifics behind parsers
   and providers, and parse leniently.
4. **A useful engine on its own.** The core runs (and is tested) in plain Node with no browser.

## 2. Technology choices

| Choice | Reason | Alternatives considered |
|---|---|---|
| TypeScript, strict mode | Catches shape errors in a code base that parses untyped JSON | Plain JS (Panopto Plus) |
| No UI framework; plain DOM via a small `el()` helper | Popup and viewer are small; avoids dependencies, supply-chain risk and Web Store review friction | Preact/React (overkill), Lit |
| esbuild | One dev dependency builds four bundles in milliseconds | Vite/webpack (heavier config), tsc only (no bundling) |
| Vitest | Fast TS-native tests in Node | Jest (more config for ESM/TS) |
| **Zero runtime dependencies** | Everything shipped is our own code | — |
| Manifest V3, `activeTab` + `scripting` + `storage` | Minimal permissions; works on any institution's domain without a host allow-list | Host permissions for `*.panopto.com` (broader, fails on custom domains) |

## 3. Components

```
┌────────────── Panopto tab (user-activated) ──────────────┐
│ MAIN world: pageHook.installSearchHook (capture mode only)│
│   observes viewer's own Results.aspx responses ──┐        │
│                                     postMessage  ▼        │
│ ISOLATED world: content/index.ts  (job runner)            │
│   providers/* ──► core/* ──► chrome.storage.session        │
└───────────────────────▲──────────────────────────┬────────┘
       chrome.tabs.sendMessage                      │ storage.onChanged
┌──────────────┐        │                 ┌─────────▼─────────┐
│ popup (UI)   ├────────┘                 │ viewer.html (tab) │
│ detect/start │──── opens ──────────────►│ preview, quality, │
│ cancel/export│                          │ import, export    │
└──────────────┘                          └───────────────────┘
 background/index.ts: only enables session storage for content scripts
```

### Why jobs run in the content script

MV3 service workers are terminated after about 30 s of inactivity, and the popup is destroyed when it
closes. The content script lives as long as the Panopto tab. Running jobs there means:

- closing the popup does not stop a job;
- requests are same-origin and carry the user's session with no credential handling;
- after **every** step the document is saved to `chrome.storage.session`. If the tab reloads mid-job,
  the next popup open finds the saved document. Its `_state` marker shows a job was running, so the
  stop reason becomes `interrupted` and the partial results are kept.

### Source layout

| Path | Responsibility |
|---|---|
| `src/types/transcript.ts` | Data model: `SegmentInput`, `Segment`, `Provenance`, `TranscriptDocument`, `QueryRecord`, `StopReason` |
| `src/core/normalization.ts` | HTML removal, entity decoding, whitespace, tokenization |
| `src/core/deduplication.ts` | Id keys, time+text fingerprints, text similarity |
| `src/core/reconstruction.ts` | `mergeSegments`, chronological ordering, end-time estimation |
| `src/core/quality.ts` | Gaps, overlaps, timeline bins, query contributions, truncation heuristic, completeness statement |
| `src/core/evaluation.ts` | Token-level comparison against a reference transcript |
| `src/core/time.ts` | Time formatting/parsing |
| `src/parsers/panopto.ts` | Search, DeliveryInfo and caption response parsers |
| `src/parsers/subtitles.ts` | SRT, WebVTT, TXT parsers |
| `src/providers/http.ts` | HTTP abstraction, response classification (stop codes), same-origin page client |
| `src/providers/captionsProvider.ts` | Provider A |
| `src/providers/searchProvider.ts` | Provider B (capture ingestion + bounded automated job) |
| `src/providers/importProvider.ts` | Provider C (offline import incl. HAR) |
| `src/exporters/index.ts` | TXT, plain TXT, Markdown, JSON, CSV, SRT, VTT, quality report, filenames |
| `src/content/*` | Page detection, page hook, job orchestration and messaging |
| `src/popup/*`, `src/viewer/*` | UI |
| `src/dev/synthetic.ts` | Synthetic lecture generator and simulated server responses (tests, demo, evaluation) |
| `scripts/*` | Build, icons, synthetic evaluation, mock Panopto server |

## 4. Provider contract

Providers are intentionally *functions over interfaces* rather than a class hierarchy:

- input: an `HttpClient` (or file text), a `TranscriptDocument`, options, an `AbortSignal`;
- output: segments merged into the document via `mergeSegments`, `QueryRecord`s logged, and a
  `StopReason` set.

A new authorized source (for example, an institution-provided caption API or a local ASR engine)
needs three things:

1. A parser that produces `SegmentInput[]` (pure, unit-testable).
2. An acquisition function that uses `HttpClient`, honours the abort signal and maps failures with
   `classifyResponse` (stop, no retries).
3. A new `ProviderId` plus UI wiring.

## 5. Data model invariants

- `Segment.originalText` is exactly what the source delivered; `cleanedText` is derived. Corrections
  (future) belong in separate fields, never overwriting either.
- `Segment.end` is an **observed** end only. Estimated ends are computed on demand
  (`withEffectiveEnds`) and always carry `endIsEstimated: true`.
- Only `kind === 'speech'` segments are stored. OCR and other result types are counted in
  `doc.discarded`.
- Deduplication: same stable id → duplicate (an id conflict is counted if content differs, and the
  first version is kept). Otherwise, same 0.1 s time bucket (±1) and same normalized text →
  duplicate. Overlapping but different text is **reported, not merged**.
- Every query, successful or failed, is logged with its marginal contribution (`newSegments`).

## 6. Security notes

- Untrusted text (transcripts, file names, imports) is only inserted with `textContent`; no
  `innerHTML`.
- The capture channel between MAIN and ISOLATED worlds uses a random per-session token and checks
  `event.source === window`. The page itself can read the token. That is acceptable: the page is the
  data source anyway, and the worst it could do is add its own text to its own transcript.
- CSV export guards against spreadsheet formula injection.
- Extension pages: CSP `script-src 'self'; object-src 'none'; connect-src 'none'`.
