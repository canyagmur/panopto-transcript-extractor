# Roadmap

Priorities follow the project principles: correctness, privacy and usability first. Nothing here
adds paid APIs, cloud services, accounts or AI dependencies to the core.

## Next (0.2) — validate on real deployments

- [ ] Run the manual checklist (docs/TESTING.md) on authorized recordings; record hypotheses H1–H6.
- [ ] Adjust `classifyEventType` to the real `EventTargetType` names observed.
- [ ] If H1 holds (an empty query returns everything), make "single empty-query request" the recommended
      search path, and add it to capture guidance if the Panopto UI allows empty searches.
- [ ] If H3 finds supported pagination, use it (still bounded and sequential).
- [x] Expose **reference comparison** in the viewer when both captions and search segments exist
      ("agreement with caption track", per-interval chart).
- [x] `GenerateSRT.ashx` as a caption fallback when DeliveryInfo captions fail.
- [x] Simplify the popup (one main action per recording) and the viewer (summary + collapsible detail).
- [x] Continuous integration (GitHub Actions: typecheck, tests, build).
- [ ] Popup: show the per-query table live during automated runs.
- [ ] Optional host permission (requested at runtime) to support players embedded in LMS iframes
      without opening the recording directly.

## Later

- [ ] Correction layer: user edits stored separately from `originalText`/`cleanedText`, with diff view.
- [ ] Academic terminology and mathematical-notation correction (rule-based glossary first).
- [ ] Chapter segmentation using pauses and slide changes (local heuristics).
- [ ] Local lecture library in IndexedDB (opt-in, clearly labelled as persistent storage).
- [ ] Multilingual transcripts (multiple caption tracks side by side).
- [ ] Optional local ASR for user-supplied audio (e.g. WebGPU Whisper). Off by default and never
      downloads media from Panopto.
- [ ] Optional, user-configured LLM integrations (summaries, flashcards, exam preparation) as separate
      modules. The core must stay fully useful without them.
- [ ] Batch processing of authorized recordings (only with explicit institutional permission).
- [ ] Other lecture platforms behind the same provider contract.

## Release preparation (Phase 4)

- [x] Screenshots from synthetic demo data (`docs/screenshots/`); replace with mock-server shots if useful.
- [ ] Chrome Web Store listing text, privacy-practices form (data use: none collected), single-purpose
      statement, permission justifications (see PRIVACY.md).
- [ ] Decide whether the automated-search mode ships in the store build at all, or only in source
      builds, after institutional feedback.
- [ ] GitHub Actions CI running `npm run check`.
