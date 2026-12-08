# Contributing

Thanks for helping. Please read `docs/PROJECT_MEMORY.md` and `docs/ARCHITECTURE.md` first.

## Ground rules

1. **No real lecture data in the repository.** No transcripts, recording or session IDs, HAR files,
   cookies, screenshots of real recordings, or institution-identifying test data. Fixtures must be
   synthetic (`src/dev/synthetic.ts` can generate them).
2. **Never weaken the access safeguards** in `docs/ACCESS_AND_PERMISSIONS.md`: no retries on
   auth/access/rate-limit responses, no unbounded or parallel automated requests, no credential
   handling, no new host permissions without discussion.
3. **No network calls from extension pages and no telemetry.** Keep `connect-src 'none'`.
4. **Honesty in output.** Don't invent speech, don't overwrite `originalText`, flag every estimate, and
   don't report completeness percentages.
5. **No runtime dependencies** without a strong reason discussed in an issue.

## Development

```bash
npm install
npm run check        # typecheck + tests + build
npm run watch        # rebuild on change (reload the extension in chrome://extensions)
npm run mock-server  # synthetic Panopto at http://localhost:8765
npm run evaluate     # synthetic acquisition evaluation
node scripts/make-icons.mjs   # regenerate icons
```

## Pull requests

- Add or update tests for every behavioural change (`tests/unit` for pure logic, `tests/integration`
  for providers with mocked HTTP).
- Update `CHANGELOG.md` and, for discoveries or design decisions, `docs/PROJECT_MEMORY.md`.
- Keep the version in `manifest.json` and `package.json` in sync (the build checks this).

## Reporting compatibility findings

Panopto deployments differ. Open an issue with **numbers and field names only**: endpoint path,
`EventTargetType` names, result counts per query, whether captions exist. Never paste transcript
text or identifiers.
