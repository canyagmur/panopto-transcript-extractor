import { describe, expect, it } from 'vitest';
import { compareSearchWithCaptions, isReferenceSegment, isSearchFoundSegment } from '../../src/core/evaluation';
import { createDocument, mergeSegments } from '../../src/core/reconstruction';
import { exportJson, exportQualityReport } from '../../src/exporters';
import { importIntoDocument } from '../../src/providers/importProvider';
import { ingestSearchResponse } from '../../src/providers/searchProvider';
import type { SegmentInput } from '../../src/types/transcript';
import { fixture } from '../helpers';

const speech = (start: number, text: string, end: number | null = null, rawType?: string): SegmentInput => ({ id: null, start, end, text, kind: 'speech', ...(rawType ? { rawType } : {}) });

describe('compareSearchWithCaptions', () => {
  it('returns null unless both captions and search-found segments exist', () => {
    const doc = createDocument();
    expect(compareSearchWithCaptions(doc.segments)).toBeNull();
    mergeSegments(doc, [speech(1, 'alpha beta', 3, 'Caption')], { provider: 'captions' });
    expect(compareSearchWithCaptions(doc.segments)).toBeNull();
  });

  it('counts caption segments that a search also returned (deduplicated into the caption)', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(10, 'the payoff matrix', 12, 'Caption'), speech(400, 'closing remarks today', 403, 'Caption')], { provider: 'captions' });
    // The search returns the first caption line verbatim: it is a duplicate, but the query is recorded on it.
    ingestSearchResponse(doc, 'search-capture', 'payoff', JSON.stringify({ Events: [{ Data: 'the <b>payoff</b> matrix', EventTargetType: 'MachineTranscript', Time: 10, PublicId: 'p1' }] }), new Date());
    expect(doc.segments).toHaveLength(2);
    const caption = doc.segments[0]!;
    expect(isReferenceSegment(caption) && isSearchFoundSegment(caption)).toBe(true);
    const c = compareSearchWithCaptions(doc.segments, { binSec: 300 })!;
    expect(c.referenceSegments).toBe(2);
    expect(c.searchSegments).toBe(1);
    expect(c.result.tokenRecall).toBeCloseTo(3 / 6);
    expect(c.result.bins.map((b) => b.recall)).toEqual([1, 0]);
    expect(c.explanation).toMatch(/not completeness/);
  });

  it('treats imported SRT/VTT as a reference and imported search JSON as search-found', () => {
    const doc = createDocument();
    importIntoDocument(doc, 'captions.vtt', fixture('sample.vtt'));
    importIntoDocument(doc, 'search.json', fixture('search-response-basic.json'));
    expect(doc.segments.filter(isReferenceSegment)).toHaveLength(3);
    expect(doc.segments.filter(isSearchFoundSegment)).toHaveLength(3);
    expect(compareSearchWithCaptions(doc.segments)).not.toBeNull();
  });

  it('appears in the quality report and JSON export only when applicable', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(10, 'the payoff matrix', 12, 'Caption')], { provider: 'captions' });
    expect(exportQualityReport(doc)).not.toContain('Agreement with caption track');
    expect(JSON.parse(exportJson(doc)).captionAgreement).toBeNull();
    ingestSearchResponse(doc, 'search-auto', 'the', JSON.stringify({ Events: [{ Data: 'the payoff matrix', EventTargetType: 'MachineTranscript', Time: 10.2, PublicId: 'x' }] }), new Date());
    const report = exportQualityReport(doc);
    expect(report).toContain('## Agreement with caption track');
    expect(report).toContain('Caption words also found by search: 3 of 3 (100.0%)');
    expect(JSON.parse(exportJson(doc)).captionAgreement.result.tokenRecall).toBe(1);
  });
});
