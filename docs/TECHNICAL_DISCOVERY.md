# Technical Discovery

What is known about Panopto's web-viewer interfaces, how it is known, and what is still unverified.
**Everything here concerns undocumented interfaces that may change or differ between
deployments.** Each claim lists its evidence level:

- **Observed** — seen in our own proof of concept on a real authorized recording.
- **Third-party** — read in other projects' source code (see EXISTING_SOLUTIONS_REVIEW.md).
- **Assumed** — implemented defensively but not verified on a real deployment.

## 1. Proof of concept (before this repository)

On one ~80-minute lecture hosted on a university Panopto deployment (identifiers deliberately not
recorded here):

- Recording metadata reported `AvailableCaptions: []`, `HasCaptions: false`, while podcast and
  audio-podcast encodes were complete. **Observed.**
- The viewer's ordinary search returned machine-generated speech segments anyway: Panopto had
  indexed the speech without publishing captions. **Observed.**
- The search request went to an endpoint named `Results.aspx`; the JSON response had
  `Error`, `ErrorMessage`, `Events[]`, each with `Data`, `EventTargetType` (`MachineTranscript`),
  `PublicId`, `Time` (seconds). **Observed.**

| Experiment | Unique speech segments |
|---|---:|
| Search "the" | 337 |
| "the" + "and" | 424 |
| 30 common words (automated) | 592 |

The merged transcript had ~10,000 words and spanned the lecture from opening to closing remarks.
**The true number of indexed segments is unknown**, so recovery could not be shown to be complete.

## 2. Endpoints used by this extension

### `POST /Panopto/Pages/Viewer/Search/Results.aspx`

- Form fields (Panopto Plus source, **third-party**): `id`, `type`, `query`, `notesUser`,
  `channelName`, `refreshAuthCookie=true`, `deliveryRelative=true`, `responseType=json`.
- In capture mode the extension *learns* the actual field set from the user's own search request
  (`learnTemplate`) and reuses it. This is the most robust way to handle deployment differences.
- Event types: `MachineTranscript` (**observed**). Others such as OCR/slide text and notes are
  assumed to exist; the classifier treats anything containing `transcript` or `caption` as speech,
  `ocr|slide|screen|powerpoint|ppt|objectvideo` as OCR, and everything else as "other" (excluded).
  **Assumed; verify the real type names** (checklist item M7).
- Search markup: the user observed HTML highlighting in results; the cleaner removes tags and
  decodes entities. Exact markup **unverified**.

### `POST /Panopto/Pages/Viewer/DeliveryInfo.aspx`

- Metadata: `deliveryId`, `responseType=json` (plus viewer flags) → `Delivery.SessionName`,
  `Delivery.Duration`, `Delivery.AvailableCaptions[]` (**third-party**, partly **observed**).
- Captions: same endpoint with `getCaptions=true&language=<AvailableCaptions[i].Language>` → array
  of `{ Caption, Time, … }` (**third-party**: winstxnhdw, kkzyx). Duration/end fields are not
  confirmed; the parser accepts `CaptionDuration`, `Duration`, `EndTime`, `End` if present.
- Recording date: parser accepts `SessionStartTime`, `StartTime`, `CreationTime` in ASP.NET
  `/Date(ms)/` or ISO format. **Assumed.**

### Used only as a fallback

- `GET /Panopto/Pages/Transcription/GenerateSRT.ashx?id=…&language=…` — the "Download captions"
  handler. It returns SRT without metadata, so DeliveryInfo stays the first choice. The extension
  sends **one** request here only when the DeliveryInfo caption response is unreadable, empty or
  HTTP 404/405/410, and never after 401/403/429 or a sign-in redirect. Parameter names are
  **assumed** from public download tools; verify them on a real deployment (manual test M5).

### Not used (and why)

- Panopto public REST API (`/Panopto/api/v1/...`) — requires OAuth client credentials that
  students do not have, and community answers say it exposes no caption text endpoint.

## 3. Hypotheses to verify on a real recording

| # | Question | Why it matters | How the extension helps |
|---|---|---|---|
| H1 | Does an **empty query** return all indexed `MachineTranscript` events? (Panopto Plus relied on this in 2019.) | If yes, one request replaces dozens, and coverage of the search index becomes knowable. | Automated mode sends `''` first; the query table shows its result count. |
| H2 | Does the server **cap results per query**? At what number? Which results are kept when capped (earliest? best match?) | Caps bias recovery. In the synthetic evaluation, an earliest-first cap of 50 loses roughly half of the segments, mostly later in the lecture. | The quality report flags identical maximum counts ("possibly capped"); the timeline shows where recovery thins out. |
| H3 | Is there **pagination** (fields such as `page`, `start`, `maxResults`)? | Could recover capped results through a supported mechanism. | Capture mode records the full form of real requests; inspect `learnedTemplate`. |
| H4 | Are `PublicId`s stable across queries? | Dedup correctness. | `idConflicts` counter in the quality report. |
| H5 | When both captions and search segments exist, how well do they agree? | Empirical coverage measure. | `compareToReference` (token recall/precision per 5-minute bin); see §5. |
| H6 | Does ASR segmentation in search match caption segmentation? | Overlap reporting and merge policy. | Overlap list in the quality report. |

## 4. Synthetic evaluation (reproducible, `npm run evaluate`)

Five seeded synthetic lectures (80 min, ~870 segments each, two deliberate silences each). These
numbers describe the **algorithm on synthetic data**, not Panopto:

| Scenario | Queries | Segment recall | Token recall vs captions | Silences flagged as gaps | Queries to 95% of final |
|---|---|---|---|---|---|
| Common words, no cap | 29 | 97.5% | 99.6% | 10/10 | 13.0 |
| Common words, cap 100/query | 29 | 81.1% | 86.8% | 10/10 | 28.4 |
| Common words, cap 50/query | 29 | 50.3% | 54.0% | 10/10 | 28.2 |
| Empty query answered with all + words | 30 | 100.0% | 100.0% | 10/10 | 1.0 |
| Only "the" + "and" | 2 | 75.3% | 84.2% | 10/10 | 1.0 |

Lessons:

1. Per-query caps matter more than the number of queries. The real cap (H2) is the most important
   unknown.
2. "No new results" can happen long before completeness when results are capped. This is why the
   extension never treats saturation as proof.
3. Gap detection reliably finds real silences, but on real data it will also find gaps caused by
   missed segments. The two cannot be told apart without a reference.
4. The synthetic vocabulary is small and repetitive, so real lectures will saturate more slowly.

## 5. Captions as a coverage reference

When a recording has both published captions and searchable speech, the published track can serve
as an *approximate* reference. `compareToReference(candidate, reference, { toleranceSec: 5 })` gives
token recall/precision and per-bin recall. It does not measure completeness against the audio:
captions may be edited or human-made, and ASR wording differs. Report the result as "agreement with
the caption track". The viewer shows it (overall and per interval) when a document holds both a
timed caption track and search-found segments; the JSON export and quality report include it.

## 6. Failed or rejected approaches

- **Exhaustive dictionary enumeration** — rejected: unbounded load, policy concerns, and caps make it
  unreliable anyway.
- **Treating saturation as completeness** — rejected (see §4).
- **Merging near-duplicate segments automatically** — rejected: risks deleting real speech. They are
  reported instead.
- **Cookie export / external scripts** — rejected for privacy and usability.
- **Broad host permissions with always-on content scripts** — rejected; `activeTab` is enough and
  works on custom domains.
- **Running jobs in the service worker** — rejected: MV3 terminates idle workers; the content
  script lives as long as the tab.
