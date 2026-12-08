# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow semantic versioning.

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
