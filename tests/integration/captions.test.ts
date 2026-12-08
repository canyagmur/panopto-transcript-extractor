import { describe, expect, it } from 'vitest';
import { compareToReference } from '../../src/core/evaluation';
import { createDocument } from '../../src/core/reconstruction';
import { generateLecture, simulateCaptions, simulateSearch } from '../../src/dev/synthetic';
import { acquireCaptions, DELIVERY_INFO_PATH, fetchRecordingMetadata, GENERATE_SRT_PATH } from '../../src/providers/captionsProvider';
import { ingestSearchResponse } from '../../src/providers/searchProvider';
import { fixture, jsonResponse, mockHttp } from '../helpers';

const RID = '00000000-0000-4000-a000-000000000000';

describe('recording metadata', () => {
  it('recording WITHOUT published captions: reports none and needs only one request', async () => {
    const http = mockHttp(() => jsonResponse(fixture('delivery-info-no-captions.json')));
    const r = await fetchRecordingMetadata(http, RID);
    expect(r).toMatchObject({ ok: true, recording: { hasCaptions: false, captionLanguages: [] } });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({ path: DELIVERY_INFO_PATH, fields: { deliveryId: RID, responseType: 'json' } });
  });

  it('recording WITH published captions: lists languages', async () => {
    const r = await fetchRecordingMetadata(mockHttp(() => jsonResponse(fixture('delivery-info-captions.json'))), RID);
    expect(r.ok && r.recording.captionLanguages.map((l) => l.value)).toEqual(['0', '7']);
  });

  it('reports access problems instead of guessing', async () => {
    expect(await fetchRecordingMetadata(mockHttp(() => jsonResponse('{}', 403)), RID)).toMatchObject({ ok: false, code: 'access-denied' });
    expect(await fetchRecordingMetadata(mockHttp(() => jsonResponse({ ErrorCode: 1, ErrorMessage: 'Please log in' })), RID)).toMatchObject({ ok: false, code: 'auth-required' });
    const throwing = mockHttp(() => {
      throw new TypeError('offline');
    });
    expect(await fetchRecordingMetadata(throwing, RID)).toMatchObject({ ok: false, code: 'network-error' });
  });
});

describe('caption acquisition', () => {
  it('retrieves a caption track with observed end times in one request', async () => {
    const http = mockHttp(() => jsonResponse(fixture('captions-response.json')));
    const doc = createDocument();
    const r = await acquireCaptions(http, doc, RID, '0');
    expect(r.stop.code).toBe('completed');
    expect(r.added).toBe(3);
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]!.fields).toMatchObject({ deliveryId: RID, getCaptions: 'true', language: '0' });
    expect(doc.segments[1]).toMatchObject({ cleanedText: 'Today: games & equilibria.', end: 6.5, provenance: { provider: 'captions', language: '0' } });
    expect(doc.discarded.malformed).toBe(1);
  });

  it('reports an empty track as no-captions', async () => {
    const r = await acquireCaptions(mockHttp(() => jsonResponse([])), createDocument(), RID, '0');
    expect(r.stop.code).toBe('no-captions');
  });

  it('stops on auth failures and malformed responses', async () => {
    expect((await acquireCaptions(mockHttp(() => jsonResponse('{}', 401)), createDocument(), RID, '0')).stop.code).toBe('auth-required');
    expect((await acquireCaptions(mockHttp(() => jsonResponse('"just a string"')), createDocument(), RID, '0')).stop.code).toBe('malformed-response');
  });

  it('reports cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await acquireCaptions(mockHttp(() => jsonResponse([])), createDocument(), RID, '0', controller.signal);
    expect(r.stop.code).toBe('cancelled');
  });
});

describe('captions as a reference for search-based coverage (synthetic)', () => {
  it('computes agreement between search reconstruction and the caption track', async () => {
    const lecture = generateLecture(3, 1800);
    // Reference: the simulated published caption track, acquired through the captions provider.
    const refDoc = createDocument();
    await acquireCaptions(mockHttp(() => jsonResponse(simulateCaptions(lecture))), refDoc, RID, '0');
    // Candidate: a search-based reconstruction with only two queries.
    const ingest = createDocument();
    ingestSearchResponse(ingest, 'search-auto', 'the', JSON.stringify(simulateSearch(lecture, 'the')), new Date());
    ingestSearchResponse(ingest, 'search-auto', 'a', JSON.stringify(simulateSearch(lecture, 'a')), new Date());
    expect(refDoc.segments).toHaveLength(lecture.segments.length);
    const result = compareToReference(ingest.segments, refDoc.segments, { toleranceSec: 5 });
    expect(result.tokenRecall).not.toBeNull();
    expect(result.tokenRecall!).toBeGreaterThan(0);
    expect(result.tokenRecall!).toBeLessThan(1); // two queries cannot recover everything
    expect(result.tokenPrecision!).toBeGreaterThan(0.95); // everything recovered is real speech
  });
});

describe('GenerateSRT.ashx fallback', () => {
  const SRT = '1\n00:00:01,000 --> 00:00:03,000\nHello from the download link.\n\n2\n00:00:04,000 --> 00:00:06,500\nSecond line.\n';
  const text = (body: string, status = 200, contentType = 'text/plain') => ({ status, redirected: false, finalUrl: '', contentType, bodyText: body });

  it('is not used when DeliveryInfo captions work', async () => {
    const http = mockHttp(() => jsonResponse(fixture('captions-response.json')));
    const r = await acquireCaptions(http, createDocument(), RID, '0');
    expect(r.via).toBe('delivery-info');
    expect(http.requests.map((q) => q.method)).toEqual(['POST']);
  });

  it.each([
    ['unreadable', text('<html>odd</html>', 200, 'text/html')],
    ['empty', jsonResponse([])],
    ['unavailable', jsonResponse('{}', 404)],
  ])('is used when the DeliveryInfo caption response is %s', async (_label, first) => {
    const http = mockHttp((_p, _f, call) => (call === 1 ? first : text(SRT, 200, 'application/x-subrip')));
    const doc = createDocument();
    const r = await acquireCaptions(http, doc, RID, '7');
    expect(r).toMatchObject({ via: 'generate-srt', added: 2, stop: { code: 'completed' } });
    expect(r.stop.message).toMatch(/download link/);
    expect(http.requests[1]).toEqual({ method: 'GET', path: GENERATE_SRT_PATH, fields: { id: RID, language: '7' } });
    expect(doc.segments[0]).toMatchObject({ start: 1, end: 3, cleanedText: 'Hello from the download link.', provenance: { provider: 'captions', rawType: 'SRT' } });
  });

  it.each([
    [401, 'auth-required'],
    [403, 'access-denied'],
    [429, 'rate-limited'],
  ])('is never tried after HTTP %i', async (status, code) => {
    const http = mockHttp(() => jsonResponse('{}', status));
    const r = await acquireCaptions(http, createDocument(), RID, '0');
    expect(r.stop.code).toBe(code);
    expect(http.requests).toHaveLength(1);
  });

  it('stops (no third request) if the fallback is refused, and explains both failures if both are empty', async () => {
    const refused = mockHttp((_p, _f, call) => (call === 1 ? jsonResponse([]) : text('', 401)));
    expect((await acquireCaptions(refused, createDocument(), RID, '0')).stop.code).toBe('auth-required');
    expect(refused.requests).toHaveLength(2);
    const bothEmpty = mockHttp((_p, _f, call) => (call === 1 ? jsonResponse([]) : text('')));
    const r = await acquireCaptions(bothEmpty, createDocument(), RID, '0');
    expect(r.stop.code).toBe('no-captions');
    expect(r.stop.message).toMatch(/did not work either/);
  });
});
