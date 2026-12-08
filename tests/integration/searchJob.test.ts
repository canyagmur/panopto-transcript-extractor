import { describe, expect, it } from 'vitest';
import { analyzeQuality } from '../../src/core/quality';
import { createDocument } from '../../src/core/reconstruction';
import { generateLecture, simulateSearch } from '../../src/dev/synthetic';
import {
  buildSearchFields,
  defaultTemplate,
  ingestSearchResponse,
  learnTemplate,
  LIMITS,
  runSearchJob,
  sanitizeOptions,
  SEARCH_PATH,
  type SearchJobOptions,
} from '../../src/providers/searchProvider';
import type { HttpResponse } from '../../src/providers/http';
import { instantSleep, jsonResponse, mockHttp } from '../helpers';

const RID = '00000000-0000-4000-a000-000000000000';
const lecture = generateLecture(11, 3000);
const opts = (queries: string[], extra: Partial<SearchJobOptions> = {}): SearchJobOptions => sanitizeOptions({ queries, delayMs: 1500, maxQueries: 30, stopAfterZeroNew: 0, ...extra });

function lectureServer(cap = 80, emptyQuery: 'all' | 'none' = 'none') {
  return mockHttp((_path, fields) => jsonResponse(simulateSearch(lecture, fields.query ?? '', { cap, emptyQuery, highlight: true, includeOcr: true })));
}

describe('sanitizeOptions', () => {
  it('enforces minimum delay, hard query ceiling and removes duplicate queries', () => {
    const o = sanitizeOptions({ queries: ['the', 'The ', 'and', ''], delayMs: 10, maxQueries: 10_000, stopAfterZeroNew: -3 });
    expect(o.queries).toEqual(['the', 'and', '']);
    expect(o.delayMs).toBe(LIMITS.minDelayMs);
    expect(o.maxQueries).toBe(LIMITS.hardMaxQueries);
    expect(o.stopAfterZeroNew).toBe(0);
    expect(sanitizeOptions({ delayMs: Number.NaN }).delayMs).toBe(LIMITS.defaultDelayMs);
  });
});

describe('request templates', () => {
  it('fills the default template with the recording id and query', () => {
    expect(buildSearchFields(defaultTemplate(), RID, 'the')).toMatchObject({ id: RID, query: 'the', responseType: 'json' });
  });

  it('learns a template only from a same-origin search for the same recording', () => {
    const origin = 'https://s.example.edu';
    const body = `id=${RID}&query=matrix&type=&extra=1&responseType=json`;
    const t = learnTemplate(`${origin}${SEARCH_PATH}`, body, origin, RID);
    expect(t).toMatchObject({ learned: true, path: SEARCH_PATH, fields: { id: '{id}', query: '{query}', extra: '1' } });
    expect(learnTemplate(`https://evil.example${SEARCH_PATH}`, body, origin, RID)).toBeNull();
    expect(learnTemplate(`${origin}${SEARCH_PATH}`, body.replace(RID, 'other'), origin, RID)).toBeNull();
    expect(learnTemplate(`${origin}/Panopto/Pages/Other.aspx`, body, origin, RID)).toBeNull();
    expect(learnTemplate(`${origin}${SEARCH_PATH}`, `id=${RID}`, origin, RID)).toBeNull();
  });
});

describe('runSearchJob', () => {
  it('runs sequentially with the configured delay, merges and reports progress after every query', async () => {
    const http = lectureServer();
    const sleep = instantSleep();
    const doc = createDocument();
    const progress: number[] = [];
    const stop = await runSearchJob({
      http, doc, recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and', 'of']), signal: new AbortController().signal, sleep,
      onProgress: (p) => void progress.push(p.done),
    });
    expect(stop.code).toBe('completed');
    expect(http.requests.map((r) => r.fields.query)).toEqual(['the', 'and', 'of']);
    expect(http.requests.every((r) => r.path === SEARCH_PATH && r.fields.id === RID)).toBe(true);
    expect(sleep.delays).toEqual([1500, 1500]);
    expect(doc.queryLog).toHaveLength(3);
    expect(doc.segments.length).toBeGreaterThan(0);
    expect(doc.discarded.ocr).toBe(3);
    expect(progress).toEqual([0, 1, 1, 2, 2, 3]);
    // Marginal contributions add up to the number of unique segments.
    expect(doc.queryLog.reduce((n, q) => n + q.newSegments, 0)).toBe(doc.segments.length);
    // Highlight markup never reaches cleaned text.
    expect(doc.segments.some((s) => s.originalText.includes('<span'))).toBe(true);
    expect(doc.segments.some((s) => s.cleanedText.includes('<'))).toBe(false);
  });

  it('never exceeds maxQueries', async () => {
    const http = lectureServer();
    const stop = await runSearchJob({ http, doc: createDocument(), recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and', 'of', 'a', 'to'], { maxQueries: 2 }), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(http.requests).toHaveLength(2);
    expect(stop.code).toBe('max-queries');
  });

  it.each([
    [401, 'auth-required'],
    [403, 'access-denied'],
    [429, 'rate-limited'],
    [500, 'server-error'],
    [404, 'endpoint-unavailable'],
  ])('stops immediately on HTTP %i (%s) and keeps earlier results', async (status, code) => {
    const http = mockHttp((_p, fields, call) => (call === 2 ? jsonResponse('{}', status) : jsonResponse(simulateSearch(lecture, fields.query ?? ''))));
    const doc = createDocument();
    const stop = await runSearchJob({ http, doc, recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and', 'of', 'to']), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(stop.code).toBe(code);
    expect(http.requests).toHaveLength(2);
    expect(doc.segments.length).toBeGreaterThan(0); // partial results preserved
    expect(doc.queryLog.at(-1)).toMatchObject({ query: 'and', status: 'error' });
    expect(doc.stopReason?.code).toBe(code);
  });

  it('stops when redirected to a sign-in page', async () => {
    const login: HttpResponse = { status: 200, redirected: true, finalUrl: 'https://sso.example.edu/login', contentType: 'text/html', bodyText: '<html><form><input type=password></form></html>' };
    const http = mockHttp(() => login);
    const stop = await runSearchJob({ http, doc: createDocument(), recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and']), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(stop.code).toBe('auth-required');
    expect(http.requests).toHaveLength(1);
  });

  it('stops on malformed JSON and on server-reported authorization errors', async () => {
    const bad = await runSearchJob({ http: mockHttp(() => jsonResponse('{oops')), doc: createDocument(), recordingId: RID, template: defaultTemplate(), options: opts(['a', 'b']), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(bad.code).toBe('malformed-response');
    const denied = await runSearchJob({ http: mockHttp(() => jsonResponse({ Error: true, ErrorMessage: 'Not authorized' })), doc: createDocument(), recordingId: RID, template: defaultTemplate(), options: opts(['a', 'b']), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(denied.code).toBe('auth-required');
  });

  it('stops on network failures without retrying', async () => {
    const http = mockHttp(() => {
      throw new TypeError('Failed to fetch');
    });
    const doc = createDocument();
    const stop = await runSearchJob({ http, doc, recordingId: RID, template: defaultTemplate(), options: opts(['a', 'b', 'c']), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(stop.code).toBe('network-error');
    expect(http.requests).toHaveLength(1);
    expect(doc.queryLog[0]).toMatchObject({ status: 'error', error: 'Network error: Failed to fetch' });
  });

  it('cancels between queries and keeps partial results', async () => {
    const controller = new AbortController();
    const http = mockHttp((_p, fields, call) => {
      if (call === 2) controller.abort();
      return jsonResponse(simulateSearch(lecture, fields.query ?? ''));
    });
    const doc = createDocument();
    const stop = await runSearchJob({ http, doc, recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and', 'of', 'to']), signal: controller.signal, sleep: instantSleep(), onProgress: () => {} });
    expect(stop.code).toBe('cancelled');
    expect(http.requests).toHaveLength(2);
    expect(doc.queryLog).toHaveLength(2);
    expect(doc.segments.length).toBeGreaterThan(0);
  });

  it('cancels during the delay using the real abortable sleep', async () => {
    const controller = new AbortController();
    const http = lectureServer();
    const doc = createDocument();
    const started = Date.now();
    const promise = runSearchJob({ http, doc, recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and'], { delayMs: 30_000 }), signal: controller.signal, onProgress: () => {} });
    setTimeout(() => controller.abort(), 20);
    const stop = await promise;
    expect(stop.code).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(5000);
    expect(http.requests).toHaveLength(1);
  });

  it('stops for diminishing returns only after N consecutive zero-yield queries, and says this is not proof of completeness', async () => {
    // A tiny lecture where "the" already finds everything that "and"/"of"/"to" could find.
    const http = mockHttp((_p, fields) => jsonResponse(fields.query === 'first' ? simulateSearch(lecture, 'the') : { Error: false, Events: [] }));
    const stop = await runSearchJob({ http, doc: createDocument(), recordingId: RID, template: defaultTemplate(), options: opts(['first', 'x1', 'x2', 'x3', 'x4'], { stopAfterZeroNew: 3 }), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(stop.code).toBe('diminishing-returns');
    expect(stop.message).toMatch(/does not prove/);
    expect(http.requests).toHaveLength(4);
  });

  it('resumes by skipping queries that already succeeded', async () => {
    const doc = createDocument();
    const http1 = lectureServer();
    await runSearchJob({ http: http1, doc, recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and'], { maxQueries: 1 }), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    const http2 = lectureServer();
    const stop = await runSearchJob({ http: http2, doc, recordingId: RID, template: defaultTemplate(), options: opts(['the', 'and']), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(http2.requests.map((r) => r.fields.query)).toEqual(['and']);
    expect(stop.code).toBe('completed');
  });

  it('tries the empty query first by default and records whether it returned everything', async () => {
    const http = lectureServer(Number.POSITIVE_INFINITY, 'all');
    const doc = createDocument();
    await runSearchJob({ http, doc, recordingId: RID, template: defaultTemplate(), options: sanitizeOptions({ maxQueries: 3 }), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    expect(http.requests[0]!.fields.query).toBe('');
    expect(doc.queryLog[0]!.newSegments).toBe(lecture.segments.length);
    expect(doc.queryLog[1]!.newSegments).toBe(0);
  });
});

describe('search capture ingestion', () => {
  it('ingests a captured response and logs it as a capture', () => {
    const doc = createDocument();
    const r = ingestSearchResponse(doc, 'search-capture', 'model', JSON.stringify(simulateSearch(lecture, 'model')), new Date());
    expect(r.ok).toBe(true);
    expect(doc.queryLog[0]).toMatchObject({ provider: 'search-capture', query: 'model', status: 'ok' });
    expect(doc.segments.every((s) => s.provenance.provider === 'search-capture')).toBe(true);
  });

  it('records failures without throwing', () => {
    const doc = createDocument();
    const r = ingestSearchResponse(doc, 'search-capture', 'x', '<html>', new Date());
    expect(r.ok).toBe(false);
    expect(doc.queryLog[0]!.status).toBe('error');
  });
});

describe('search-based reconstruction on synthetic data (sanity)', () => {
  it('recovers a large share of a synthetic lecture with common words, reports truncation and keeps completeness unknown', async () => {
    const http = lectureServer(80);
    const doc = createDocument();
    doc.recording = { recordingId: RID, title: 'Synthetic', durationSec: lecture.durationSec, recordedAt: null, hasCaptions: false, captionLanguages: [] };
    await runSearchJob({ http, doc, recordingId: RID, template: defaultTemplate(), options: sanitizeOptions({ maxQueries: 30, stopAfterZeroNew: 0 }), signal: new AbortController().signal, sleep: instantSleep(), onProgress: () => {} });
    const q = analyzeQuality(doc);
    expect(q.segmentCount).toBeLessThanOrEqual(lecture.segments.length);
    expect(q.segmentCount).toBeGreaterThan(lecture.segments.length * 0.5);
    expect(q.possibleTruncationLimit).toBe(80);
    expect(q.completeness.status).toBe('unknown');
    // The two deliberate silences are reported as potential gaps.
    for (const s of lecture.silences) expect(q.gaps.some((g) => g.start <= s.start + 5 && g.end >= s.end - 5)).toBe(true);
  });
});
