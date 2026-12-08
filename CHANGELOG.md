# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow semantic versioning.

## [Unreleased]

### Changed
- Simpler popup: one main action chosen from the recording (**Get transcript** when captions are
  published, otherwise **Start collecting** with three short steps and a live search count). Copy
  and download straight from the popup. Automated search, import and clear moved under
  **More options**.
- Simpler viewer: export formats (including the quality report) in one **Download** menu that
  remembers the last choice; a four-number summary instead of a 14-row table; notes, gaps, searches
  and all statistics in collapsible sections; source tags only when sources are mixed;
  `/` focuses search and Escape clears it; dismissible messages; better narrow-window layout.

### Added
- Caption agreement panel: when a recording has both a timed caption track and search results, the
  viewer, JSON export and quality report show how many caption words search also found, per interval.
- Caption fallback: if the DeliveryInfo caption response is unreadable, empty or unavailable, one
  request to the viewer's caption download handler (`GenerateSRT.ashx`). Never tried after a
  sign-in, access or rate-limit refusal.
- `viewer.html?demo=captions` demo; mock-server recording `5555…` for the fallback.
- GitHub Actions workflow (typecheck, 133 tests, build).

## [0.1.0] — 2026-12-07 (unreleased MVP)

### Added
- Manifest V3 extension with `activeTab`, `scripting` and `storage` only.
- Recording detection for Panopto viewer/embed pages on any domain; embedded-player hints on LMS pages.
- Provider A: published captions via the viewer's DeliveryInfo interface.
- Provider B: search-based reconstruction:
  - "Capture my searches" — records responses to searches the user makes in Panopto's own UI;
    learns the deployment's request format.
  - Automated search (advanced, off by default): bounded (≤ 60 queries), sequential, ≥ 1 s delay,
    per-job confirmation, stops on any auth/access/rate-limit/server/format error, cancellable,
    resumable, empty query first.
- Provider C: offline import of Panopto search JSON (single or array), HAR files, caption JSON,
  this extension's JSON, SRT, WebVTT, TXT; multi-file merging.
- Reconstruction engine: HTML/entity cleaning with originals preserved, id + fingerprint
  deduplication, id-conflict detection, chronological ordering, flagged end-time estimates.
- Quality analysis: counts, words, first/last timestamps, potential gaps, overlaps (incl. cross-source),
  timeline bins, per-query marginal contribution, truncation heuristic, stop reasons, completeness
  always reported as unknown.
- Reference comparison (token recall/precision against a caption track) in the engine.
- Exports: TXT (with/without timestamps), Markdown, JSON, CSV, SRT, WebVTT, quality report; meaningful
  filenames.
- Transcript viewer: search, highlight, copy, original-text toggle, gap markers, timeline, seek-to-time,
  import, export; light/dark mode; synthetic demo mode.
- Partial-result preservation in session storage; interrupted-job detection.
- 121 automated tests; synthetic evaluation script; mock Panopto server for local end-to-end testing.
- Documentation: README, PRIVACY, CONTRIBUTING, architecture, technical discovery, access and
  permissions, testing (incl. manual checklist), roadmap, project memory, existing-solutions review.
