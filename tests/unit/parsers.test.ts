import { describe, expect, it } from 'vitest';
import { classifyEventType, parseCaptionsResponse, parseDeliveryInfo, parsePanoptoDate, parseSearchResponse } from '../../src/parsers/panopto';
import { parseSrt, parseTxt, parseVtt } from '../../src/parsers/subtitles';
import { fixture } from '../helpers';

describe('Panopto search response parsing', () => {
  it('parses events, keeps speech, classifies OCR/other, and counts malformed items', () => {
    const r = parseSearchResponse(fixture('search-response-basic.json'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.events).toBe(7);
    expect(r.malformed).toBe(2); // null Data, missing Time
    expect(r.segments.filter((s) => s.kind === 'speech')).toHaveLength(3);
    expect(r.segments.filter((s) => s.kind === 'ocr')).toHaveLength(1);
    expect(r.segments.filter((s) => s.kind === 'other')).toHaveLength(1);
    const first = r.segments[0]!;
    expect(first.id).toBe('aaaaaaaa-0000-4000-a000-000000000002');
    expect(first.start).toBe(12.5);
    expect(first.text).toContain('<span class="highlight">'); // original preserved by the parser
  });

  it('handles empty responses', () => {
    const r = parseSearchResponse({ Error: false, Events: [] });
    expect(r).toEqual({ ok: true, events: 0, segments: [], malformed: 0 });
  });

  it('rejects malformed bodies without throwing', () => {
    expect(parseSearchResponse('')).toMatchObject({ ok: false });
    expect(parseSearchResponse('{not json')).toMatchObject({ ok: false, error: 'Response is not valid JSON.' });
    expect(parseSearchResponse('<html>login</html>')).toMatchObject({ ok: false, error: 'Received HTML instead of JSON.' });
    expect(parseSearchResponse('[1,2]')).toMatchObject({ ok: false });
    expect(parseSearchResponse({ Events: 'nope' })).toMatchObject({ ok: false });
    expect(parseSearchResponse(null)).toMatchObject({ ok: false });
  });

  it('surfaces server-reported errors', () => {
    expect(parseSearchResponse(fixture('search-response-error.json'))).toEqual({
      ok: false,
      error: 'The server reported an error.',
      serverMessage: 'You are not authorized to view this session.',
    });
  });

  it('accepts numeric strings for Time and numeric ids', () => {
    const r = parseSearchResponse({ Events: [{ Data: 'x', EventTargetType: 'MachineTranscript', Time: '5.5', ID: 42 }] });
    expect(r.ok && r.segments[0]).toMatchObject({ start: 5.5, id: '42' });
  });

  it('classifies event types', () => {
    expect(classifyEventType('MachineTranscript')).toBe('speech');
    expect(classifyEventType('Caption')).toBe('speech');
    expect(classifyEventType('OCR')).toBe('ocr');
    expect(classifyEventType('PowerPoint')).toBe('ocr');
    expect(classifyEventType('UserNote')).toBe('other');
    expect(classifyEventType(undefined)).toBe('other');
  });
});

describe('DeliveryInfo parsing', () => {
  it('reads metadata for a recording without published captions', () => {
    const r = parseDeliveryInfo(fixture('delivery-info-no-captions.json'), 'rec-1');
    expect(r).toMatchObject({
      ok: true,
      recording: { title: 'Synthetic Lecture 3: Example Topic', durationSec: 4812.4, hasCaptions: false, captionLanguages: [], recordingId: 'rec-1' },
    });
    expect(r.ok && r.recording.recordedAt).toBe('2026-01-15T15:00:00.000Z');
  });

  it('reads caption languages for a recording with captions', () => {
    const r = parseDeliveryInfo(fixture('delivery-info-captions.json'), null);
    expect(r.ok && r.recording.captionLanguages).toEqual([
      { value: '0', label: 'English' },
      { value: '7', label: 'Language 7' },
    ]);
    expect(r.ok && r.recording.hasCaptions).toBe(true);
  });

  it('reports server errors and malformed bodies', () => {
    expect(parseDeliveryInfo({ ErrorCode: 3, ErrorMessage: 'Access denied' }, null)).toMatchObject({ ok: false, serverMessage: 'Access denied' });
    expect(parseDeliveryInfo('<html>', null)).toMatchObject({ ok: false });
  });

  it('treats missing caption info as unknown, not as "no captions"', () => {
    const r = parseDeliveryInfo({ Delivery: { SessionName: 'X' } }, null);
    expect(r.ok && r.recording.hasCaptions).toBeNull();
    expect(r.ok && r.recording.durationSec).toBeNull();
  });

  it('parses Panopto date formats', () => {
    expect(parsePanoptoDate('/Date(0)/')).toBe('1970-01-01T00:00:00.000Z');
    expect(parsePanoptoDate('2026-02-03T10:00:00Z')).toBe('2026-02-03T10:00:00.000Z');
    expect(parsePanoptoDate('garbage')).toBeNull();
  });
});

describe('caption response parsing', () => {
  it('parses caption items with observed end times', () => {
    const r = parseCaptionsResponse(fixture('captions-response.json'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.segments).toHaveLength(3);
    expect(r.malformed).toBe(1);
    expect(r.segments[0]).toMatchObject({ start: 1, end: 3.5, kind: 'speech' });
    expect(r.segments[2]).toMatchObject({ start: 8, end: null });
  });

  it('accepts wrapped arrays and rejects unknown shapes', () => {
    expect(parseCaptionsResponse({ Delivery: { Timestamps: [{ Caption: 'a', Time: 1 }] } })).toMatchObject({ ok: true });
    expect(parseCaptionsResponse({ foo: 1 })).toMatchObject({ ok: false });
  });
});

describe('subtitle and text parsing', () => {
  it('parses SRT including multi-line cues, SSA tags and broken blocks', () => {
    const r = parseSrt(fixture('sample.srt'));
    expect(r.segments).toHaveLength(3);
    expect(r.malformed).toBe(1);
    expect(r.segments[1]).toMatchObject({ start: 3.5, end: 6.5, text: '<i>Today</i> we discuss equilibria.' });
    expect(r.segments[2]).toMatchObject({ start: 3723.25, text: 'Late remark.' });
  });

  it('parses WebVTT, skipping header and NOTE blocks and honouring estimated-end markers', () => {
    const r = parseVtt(fixture('sample.vtt'));
    expect(r.segments).toHaveLength(3);
    expect(r.warnings).toEqual([]);
    expect(r.segments[0]).toMatchObject({ start: 1, end: 3.5 });
    expect(r.segments[1]).toMatchObject({ start: 3.5, end: 6.5 });
    expect(r.segments[2]).toMatchObject({ start: 70, end: null });
  });

  it('warns when a VTT header is missing', () => {
    expect(parseVtt('00:01.000 --> 00:02.000\nhi').warnings).toHaveLength(1);
  });

  it('parses timestamped TXT with continuation lines', () => {
    const r = parseTxt(fixture('sample-timestamped.txt'));
    expect(r.segments.map((s) => [s.start, s.text])).toEqual([
      [5, 'First line of speech.'],
      [70, 'Second line continues here.'],
      [3723, 'Late remark with short stamp.'],
    ]);
  });

  it('imports TXT without timestamps as untimed paragraphs with a warning', () => {
    const r = parseTxt(fixture('sample-plain.txt'));
    expect(r.segments).toHaveLength(2);
    expect(r.segments.every((s) => s.start === null)).toBe(true);
    expect(r.warnings).toHaveLength(1);
  });
});
