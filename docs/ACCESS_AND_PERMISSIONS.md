# Access, Permissions and Responsible Use

This document explains what the extension does on a Panopto site, why, and where the user is
responsible for checking their institution's rules. It is not legal advice.

## 1. What Panopto's policy says

Panopto's Acceptable Use Policy (<https://www.panopto.com/acceptable-use-policy/>, last updated
1 February 2026), section "Conduct When Using the Panopto Services", asks users not to:

- use automated systems ("robots", "spiders", "offline readers") to access the services;
- access or search the services by means other than its publicly supported interfaces (giving
  "scraping" as an example);
- access user content by means other than the services or other explicitly authorized means;
- attempt to bypass authentication, security or software protection;
- interfere with the proper working of the services.

Institutions add their own terms on top of Panopto's (recording consent, redistribution, download
permissions). Course creators can also disable downloads for viewers.

## 2. How each workflow relates to these rules

| Workflow | Requests sent by the extension | Assessment |
|---|---|---|
| **Published captions** (default when captions exist) | One metadata request and one caption request — the same requests the Panopto viewer itself makes to display captions in the player. Only if that caption response is unreadable or empty: one request to the viewer's own "Download captions" link. | Uses the viewer's own interface to obtain text the user can already see. Captions are an accessibility feature offered to viewers. |
| **Collect from my searches** (default for recordings without captions) | **None.** The user types searches into Panopto's own search box; the extension records the responses the page already received. | The user is operating the supported interface by hand. The extension only saves what is shown. |
| **Local import** | None (offline). | Works on files the user already has. |
| **Automated search** (advanced, off by default) | A bounded list of search requests (default 30, hard maximum 60), one at a time, ≥ 1 s apart (default 2 s). | **This is automated access to an undocumented endpoint.** Panopto's AUP appears to prohibit it unless explicitly authorized. It is available only after the user ticks a per-job confirmation that they have permission. |

We cannot determine on the user's behalf whether automated search is permitted at their
institution. The extension therefore:

- keeps automated search collapsed and off by default, labelled "advanced", with the policy warning
  visible next to the control;
- requires a fresh confirmation checkbox for every automated job (it is not remembered);
- recommends the capture workflow, which needs no automation, as the normal path.

Students who want automated reconstruction should ask their institution's Panopto administrator or
teaching-technology office. Administrators can also enable captions (including Panopto's automatic
captions) for recordings. That is the best long-term fix and makes Provider A work.

## 3. Technical safeguards (enforced in code)

- **No credential handling.** The extension never reads, stores or transmits cookies, tokens or
  passwords. Requests are same-origin `fetch` calls made from the Panopto page with
  `credentials: 'same-origin'`; the browser attaches the user's existing session the same way it does
  for the viewer. `createPageHttpClient` refuses cross-origin URLs.
- **User-initiated only.** Permissions are `activeTab`, `scripting` and `storage`. There are no host
  permissions and no persistent content scripts. Nothing runs on a page until the user clicks the
  extension icon on that tab, and nothing runs in the background on other tabs.
- **Stop on any refusal.** HTTP 401/403/429/5xx, redirects to sign-in pages, HTML login forms,
  server-reported authorization errors, malformed responses and network errors all stop the job
  immediately. **There are no retries**, no backoff-and-retry and no workaround attempts
  (`src/providers/http.ts`, `runSearchJob`).
- **Bounded automation.** `sanitizeOptions` clamps every job: minimum delay 1 s, hard maximum 60
  queries, duplicate queries removed, sequential execution only. An optional "diminishing returns"
  stop ends the job after N consecutive queries without new results.
- **Cancellation.** Cancel works during a request or a delay; partial results are kept.
- **No circumvention.** The extension does not touch video streams, DRM, download restrictions,
  hidden or unpublished content, or other users' notes. It only reads data the signed-in user's own
  viewer can display. If metadata or captions are refused, it reports the refusal.
- **No external transmission.** Extension pages run under a Content Security Policy with
  `connect-src 'none'`, so the popup and viewer cannot make network requests at all. There is no
  analytics, telemetry or remote code.

## 4. Data the extension keeps

See [PRIVACY.md](../PRIVACY.md). In short: transcripts live in `chrome.storage.session` (in memory,
cleared when the browser closes) until the user exports them; exports are written only to the user's
own downloads.

## 5. Redistribution

A transcript of a lecture is usually covered by the same copyright and consent terms as the recording.
Exports are for the user's personal study unless their institution permits more. The extension does
not upload or share anything.
