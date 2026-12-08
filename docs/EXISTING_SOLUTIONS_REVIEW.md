# Existing Solutions Review

*Investigation date: 2026-12-07. All repositories below were accessed on that date through the public
GitHub REST API and `raw.githubusercontent.com`; source files were read directly, not inferred from
README text. Star counts and dates are as reported by the GitHub API on that day.*

## 1. Summary

| Project | Type | Transcript source | Uses search endpoint? | License | Last push |
|---|---|---|---|---|---|
| evccedtech/panopto-transcript-downloader | Userscript | Viewer DOM (Captions tab) + `GenerateSRT.ashx` link | No | **none** | 2017-01 |
| maxlingenfelter/panopto-transcript | Python CLI | `DeliveryInfo.aspx` captions, `GenerateSRT.ashx`, REST `api/v1` | No | **none** | 2026-02 |
| crazoter/panplus (Panopto Plus) | Chrome ext. (MV2) | **`Viewer/Search/Results.aspx` with an empty query, filtered to `MachineTranscript`** | **Yes (single empty-query request)** | GPL-3.0 | 2023-05 |
| zane-programs/lecture-hero | Chrome ext. (MV3) + server | Viewer DOM (Captions tab), sent to a server / LLM chat | No | AGPL-3.0 | 2026-10 |
| pisanuw/panopto-transcriber | Python CLI | Downloads video with `yt-dlp`, transcribes locally with Whisper | No | MIT | 2026-10 |
| josev2046/Panopto-API-SRT-Extraction | Python script | OAuth2 → `api/v1/auth/legacyLogin` cookie → `GenerateSRT.ashx` | No | **none** | 2026-08 |

Additional repositories found by searching GitHub (`panopto transcript`, `panopto caption`,
`panopto chrome extension`, `panopto subtitles`, `panopto download`, `panopto MachineTranscript`,
`panopto Results.aspx`) and inspected by grepping their source for Panopto endpoints:

| Project | Finding |
|---|---|
| winstxnhdw/panopto-captions-scraper (TS, no license) | `DeliveryInfo.aspx` → `AvailableCaptions[0].Language` → `DeliveryInfo.aspx?getCaptions=true` |
| kkzyx/panopto-caption-downloader (MV3, no license) | Intercepts page `GenerateSRT`/`DeliveryInfo` traffic via a MAIN-world hook; falls back to `GenerateSRT.ashx`; broad `*.panopto.*` host permissions |
| ErdemOzbaykus/ieulearn-mcp (MIT) | MCP server; `GenerateSRT.ashx?language=0` and `DeliveryInfo.aspx` with exported cookies |
| meer4b/slidescribe (MIT) | Userscript; `DeliveryInfo.aspx` with `getCaptions` |
| michaelyoo88/Lecture-Transcript-Link-Script | Builds `GenerateSRT.ashx?id=…&language=0` link |
| BlazerYoo/panopto-caption (AGPL-3.0), Joshua-Baca/Panopto-Caption-Downloader (MIT), dvex3/panopto-captions-grabber, willparkhouse/panopto-transcript-extension, ajaytomgeorge/Panopto-Transcript-Extracter | Caption/DOM based; no search-endpoint usage found |

GitHub repository search for `panopto MachineTranscript` and `panopto Results.aspx` returned **zero**
repositories (repository search only covers names/descriptions/READMEs; code search requires
authentication and was not available). The only project found that actually calls the search endpoint
is Panopto Plus, discovered by reading its source.

Chrome Web Store (searched via web search; listings read, not installed or tested):

- *Panopto Captions and Video Downloader* — downloads transcripts after the user opens the Captions tab
  (i.e. it relies on published captions).
- *Panopto Custom Speed & Downloader* — speed control, downloads, AI notes; transcripts appear to rely
  on captions.
- *Panopto Plus* — the store build of crazoter/panplus; last updated in 2020.

## 2. Answers to the investigation questions

**Which projects retrieve published captions?** Almost all of them: evccedtech, maxlingenfelter,
josev2046, winstxnhdw, kkzyx, ieulearn-mcp, slidescribe, lecture-hero (via DOM), and the Web Store
caption downloaders. Three mechanisms recur:

1. Reading the viewer's **Captions tab DOM** (`.event-tab-list … .event-text`).
2. `POST /Panopto/Pages/Viewer/DeliveryInfo.aspx` with `deliveryId`, `responseType=json` for metadata
   (`Delivery.AvailableCaptions[].Language`), then the same endpoint with `getCaptions=true&language=<n>`
   for an array of `{Caption, Time, …}` objects. This is what the viewer itself does to display captions.
3. `GET /Panopto/Pages/Transcription/GenerateSRT.ashx?id=<id>&language=<n>` — the handler behind the
   viewer's "Download captions" link, returning SRT.

**Which projects generate transcripts from audio?** pisanuw/panopto-transcriber (downloads the
recording with `yt-dlp` using browser cookies, then runs Whisper locally). Panopto Plus contains a
voice-activity detector, but uses it for silence skipping, not ASR.

**Which projects use official Panopto APIs?** maxlingenfelter (`/Panopto/api/v1/sessions`,
`/folders`) and josev2046 (OAuth2 + `api/v1/auth/legacyLogin`). Panopto community answers indicate
the public REST API has **no endpoint for reading caption text**; `GET /api/v1/sessions/{id}` can expose
a caption download link, and that link requires a cookie session. Everything else, including caption
retrieval in every project above, goes through the **undocumented web-viewer handlers**.

**Does any project already implement search-based transcript reconstruction?** Partly.
**Panopto Plus (2019) calls `Results.aspx` with an empty `query` and keeps `EventTargetType ===
"MachineTranscript"` events** as its transcript. That is the same endpoint and the same event type as
our proof of concept. Its source documents the form fields it sends (`id`, `type`, `query`,
`notesUser`, `channelName`, `refreshAuthCookie`, `deliveryRelative`, `responseType=json`).

What Panopto Plus does **not** do, and what no other project found does:

- Issue multiple queries and merge them, deduplicating by `PublicId`;
- Measure per-query marginal contribution, overlap or truncation;
- Report coverage, gaps or the limits of what was recovered;
- Export the reconstructed transcript (Panopto Plus only displays it in the page).

So **we cannot claim the search-endpoint idea is novel.** The defensible contribution of this project
is the *engineering and analysis around it*: a provider-based pipeline (captions → captured searches →
bounded automated search → offline import), a tested reconstruction engine, and honest
coverage/quality reporting that does not claim a completeness figure.

An important open question raised by Panopto Plus: **does an empty query still return all indexed
speech segments on current Panopto deployments?** Our proof of concept did not try it. If it does, one
request would replace dozens. The extension therefore tries the empty query first in automated mode and
records the result, and the manual test checklist asks the user to check this.

## 3. Build independently or extend?

| Candidate | Why not extend it |
|---|---|
| Panopto Plus | Manifest V2 (no longer loadable in current Chrome), jQuery-era code, unmaintained ("no longer being actively maintained"), hard-coded to NUS domains, **GPL-3.0** (would force GPL on the whole project). Its value is the documented request shape, which is a fact about Panopto's interface and is not copied as code. |
| lecture-hero | AGPL-3.0; its purpose is sending transcripts to a server or chat LLM, which conflicts with our local-only privacy goal. |
| kkzyx/panopto-caption-downloader | Closest in spirit (MV3, captions), but no license (so legally "all rights reserved"), broad host permissions, Chinese-only UI, captions only. |
| Python CLIs | Need cookies exported by hand or OAuth client credentials. The target users are students with no programming knowledge. |

**Decision: independent implementation**, MIT-licensed, written from scratch. No code was copied from
any repository above. We used interface facts only: endpoint paths, field names and response
shapes. Those are needed for interoperability and are not copyrightable expression.

## 4. Privacy, usability and technical limitations observed

- **Cookie export** (maxlingenfelter, ieulearn-mcp, pisanuw headless mode) asks users to copy
  authentication cookies into files. That risks leaking credentials. **We never read or store cookies;**
  requests run inside the page's own origin, using the browser session the user already has.
- **Password-grant OAuth** (josev2046) needs institutional API client credentials that students do not
  have.
- **Broad host permissions** (kkzyx: `*://*.panopto.com/*` etc.; lecture-hero: always-on content
  scripts) mean the extension runs on every Panopto page. We use `activeTab` + `scripting`, so we only
  run after the user clicks.
- **Server/LLM upload** (lecture-hero) sends lecture text to third parties. We transmit nothing.
- **Domain allow-lists** (Panopto Plus) break on institutions with custom domains. `activeTab`
  avoids the problem because detection is based on the URL path, not the host.
- **Video download + ASR** (pisanuw) is heavy (ffmpeg, Whisper models, GPU/CPU time). It can also
  conflict with download restrictions set by course creators. We never download media.
- **No project reports quality or coverage.** Every DOM- or caption-based tool silently returns
  whatever it got.

## 5. Panopto policy finding that shapes the design

Panopto's Acceptable Use Policy (last updated 1 February 2026,
<https://www.panopto.com/acceptable-use-policy/>) lists, under "Conduct When Using the Panopto
Services", prohibitions on using "any automated system, such as 'robots,' 'spiders,'…", and on
accessing or searching the service by means other than its publicly supported interfaces. The policy
also says institutions may set further rules. Consequences for this project are in
[ACCESS_AND_PERMISSIONS.md](ACCESS_AND_PERMISSIONS.md). In short: the extension's default
search-based workflow **captures the results of searches the user performs in Panopto's own search
box**. Automated querying is off by default and requires an explicit statement that the user has
confirmed it is permitted.

## 6. Sources

- https://github.com/evccedtech/panopto-transcript-downloader (`panopto_transcript_downloader.user.js`)
- https://github.com/maxlingenfelter/panopto-transcript (`main.py`)
- https://github.com/crazoter/panplus (`PanoptoPlus/dev/panopto/js/transcript/transcript-source-panopto.js`, `manifest.json`, README)
- https://github.com/zane-programs/lecture-hero (`chrome-extension*/manifest.json`, `scripts/content.js`, `scripts/core.js`)
- https://github.com/pisanuw/panopto-transcriber (README, `src/panopto_transcriber/downloader.py`)
- https://github.com/josev2046/Panopto-API-SRT-Extraction (`SRT_fetch.py`, README)
- https://github.com/winstxnhdw/panopto-captions-scraper (`src/get-caption.ts`)
- https://github.com/kkzyx/panopto-caption-downloader (`manifest.json`, `src/lib/parse.js`)
- Panopto Community threads on caption retrieval through the REST API (community.panopto.com, discussions 2506 and 2736)
- Chrome Web Store listings: Panopto Captions and Video Downloader (`bpbkbbkpjkblnokinhegflmocggjlchm`), Panopto Custom Speed & Downloader (`fnoppdfnaklabgfllejlefomclegmnam`), Panopto Plus (`akbikmmpkifiidiegdmhaancnfoeokbh`)
- Panopto Acceptable Use Policy, https://www.panopto.com/acceptable-use-policy/
