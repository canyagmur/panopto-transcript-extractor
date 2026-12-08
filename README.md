# Panopto Transcript Extractor

A free, open-source Chrome extension for getting, reconstructing, inspecting and exporting
transcripts of Panopto lecture recordings **you are authorized to view**. Everything runs locally in
your browser. No servers, accounts, API keys or AI subscriptions are involved.

> **Unofficial.** This project is not affiliated with, endorsed by or supported by Panopto.
> Respect your institution's rules and Panopto's terms. See
> [docs/ACCESS_AND_PERMISSIONS.md](docs/ACCESS_AND_PERMISSIONS.md).

![Transcript viewer (synthetic demo data)](docs/screenshots/viewer-light-demo.jpg)

## Why this exists

Many recordings have **no published captions**, but Panopto has still indexed their speech for its
"search in this video" feature. Conventional transcript downloaders only fetch published captions,
so they return nothing for these recordings. This extension:

1. **Uses published captions when they exist** (the preferred, simplest path).
2. Otherwise **reconstructs the transcript from search results**, by default from the searches *you*
   type into Panopto's own search box (no automated requests). Results are deduplicated, cleaned and
   ordered by time.
3. **Tells you honestly how good the result is:** segment and word counts, a timeline, potential
   gaps, duplicates, overlaps, what each search contributed and why processing stopped. It never
   shows an invented "% complete"; completeness is reported as **unknown** unless it can be
   established.

How it differs from other tools is covered in
[docs/EXISTING_SOLUTIONS_REVIEW.md](docs/EXISTING_SOLUTIONS_REVIEW.md). The search endpoint itself
is not a new idea (Panopto Plus used it in 2019). What is new here is the bounded multi-source
reconstruction, the quality analysis and the export pipeline.

## Install (unpacked, for now)

Requirements: Google Chrome 116+ (or another Chromium browser) and Node.js to build it (developed and
tested with Node 26; see `.nvmrc`).

```bash
git clone https://github.com/canyagmur/panopto-transcript-extractor.git
cd panopto-transcript-extractor
npm install
npm run build
```

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `dist/` folder.
4. Optional: pin "Panopto Transcript Extractor" from the puzzle-piece menu.

After pulling changes, run `npm run build` again and click the reload icon on the extension card.

## Use

1. Open a Panopto recording (an address like `https://<school>.hosted.panopto.com/Panopto/Pages/Viewer.aspx?id=…`).
   If the player is embedded in a course page, the popup links you to the recording itself.
2. Click the extension icon. The popup shows one main action that fits the recording:
   - **Captions are published** → click **Get transcript**. Done.
   - **No captions** → click **Start collecting**, then search for short common words (`the`, `and`,
     `is`, `we`, …) in Panopto's own *Search* box next to the video. Every search adds the lines it
     finds; the popup shows a live count. You can close the popup while you search.
3. Click **Open transcript** to read, search (press `/`), copy and download it, or use **Copy text** /
   **Download .txt** straight from the popup.

**More options** in the popup holds the rest: collecting from searches even when captions exist,
importing files, clearing the collected transcript, and **Automated search (advanced)**, which you
should use only if your institution permits automated access: after you tick a confirmation it runs a
short, bounded list of searches one at a time and stops at any sign-in, access or rate-limit response.

The viewer shows a short summary (lines, words, time range, possible gaps), a coverage timeline and,
when both captions and search results exist, how well they agree. Notes, gaps, per-search
contributions and all statistics are one click away. Every export format, including the quality
report, is in the **Download** menu, and the viewer remembers the format you last chose.

You can export partial results at any time. Collected data stays in browser memory until you close
the browser or clear it, so export what you want to keep.

### Supported acquisition methods

| Provider | Source | Network requests by the extension |
|---|---|---|
| A · Published captions | Panopto caption track; if that response is unreadable or empty, the viewer's caption download link (SRT) | 2–3 (metadata + captions, + 1 fallback) |
| B · Captured searches | Responses to your own searches in Panopto's UI | 0 |
| B · Automated search | Bounded list of searches (opt-in) | ≤ 60, sequential, ≥ 1 s apart |
| C · Local import | Panopto search JSON, HAR files, caption JSON, SRT, WebVTT, TXT, this extension's JSON | 0 (offline) |

### Export formats

TXT with timestamps · TXT without timestamps · Markdown (with gap markers) · JSON (segments with
original and cleaned text, provenance and quality metadata) · CSV · SRT · WebVTT · Quality report (Markdown).

Where the source gives no end time, subtitle end times are **estimated** from word count. VTT, JSON and
CSV label every estimate; SRT has no comment syntax, so the viewer warns before exporting it.
Filenames include the recording title and date, e.g. `Lecture-5-Auctions_2026-02-10_transcript.srt`.

## Privacy

- Runs only on the tab where you click the extension (`activeTab`); no access to other sites.
- Never reads or stores passwords, cookies or tokens; requests use the page's existing session.
- Sends **nothing** anywhere except the Panopto page's own requests. No analytics or telemetry; extension
  pages block all network connections by Content Security Policy.
- Transcripts live in session memory and are deleted when the browser closes.

Details: [PRIVACY.md](PRIVACY.md).

## Known limitations

- Panopto's viewer interfaces are **undocumented** and differ between deployments and versions. This
  version has been verified against synthetic data and a local mock server, **not yet on a real
  deployment**. See [docs/TECHNICAL_DISCOVERY.md](docs/TECHNICAL_DISCOVERY.md).
- Search-based reconstruction finds only segments that match some query. If the server caps results per
  query, frequent words may hide segments. More queries returning nothing new does **not** prove
  completeness.
- A "potential gap" may be silence, board work or a pause, not missing speech.
- Players embedded in other sites' iframes must be opened directly.
- Clicking a timestamp moves the video player on a best-effort basis.
- Machine-generated text contains recognition errors; the extension does not correct them.

## Development

```bash
npm run check        # strict typecheck + 133 tests + build
npm test             # tests only
npm run watch        # rebuild on change
npm run mock-server  # synthetic Panopto viewer at http://localhost:8765 for end-to-end testing
npm run evaluate     # reproducible synthetic evaluation of acquisition strategies
```

Project layout, design and data model: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Testing, including the manual checklist for real recordings: [docs/TESTING.md](docs/TESTING.md).
Plans: [docs/ROADMAP.md](docs/ROADMAP.md). Context for contributors: [docs/PROJECT_MEMORY.md](docs/PROJECT_MEMORY.md),
[CONTRIBUTING.md](CONTRIBUTING.md).

## Screenshots

All screenshots use **synthetic demo data** (`viewer.html?demo`, or `?demo=captions` for the caption
agreement panel), not a real lecture.

| Viewer (dark) | Popup |
|---|---|
| ![Viewer in dark mode](docs/screenshots/viewer-dark-demo.jpg) | ![Popup](docs/screenshots/popup-demo.png) |

## License

[MIT](LICENSE). Panopto is a trademark of its owner; it is used here only to describe compatibility.
