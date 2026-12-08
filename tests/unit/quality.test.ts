import { describe, expect, it } from 'vitest';
import { analyzeQuality, buildBins, detectGaps, detectOverlaps } from '../../src/core/quality';
import { createDocument, mergeSegments, sortedSegments, withEffectiveEnds } from '../../src/core/reconstruction';
import { compareToReference } from '../../src/core/evaluation';
import type { QueryRecord, SegmentInput } from '../../src/types/transcript';

const speech = (start: number, text: string, end: number | null = null): SegmentInput => ({ id: null, start, end, text, kind: 'speech' });

function docWith(inputs: SegmentInput[], duration: number | null = null) {
  const doc = createDocument();
  doc.recording = { recordingId: null, title: 'T', durationSec: duration, recordedAt: null, hasCaptions: null, captionLanguages: [] };
  mergeSegments(doc, inputs, { provider: 'search-auto', query: 'q' });
  return doc;
}

describe('gap detection', () => {
  it('finds leading, internal and trailing gaps above the threshold', () => {
    const doc = docWith([speech(40, 'a b c', 42), speech(50, 'd', 52), speech(200, 'e', 205)], 300);
    const gaps = detectGaps(withEffectiveEnds(sortedSegments(doc)), 300, 30);
    expect(gaps).toEqual([
      { start: 0, end: 40, length: 40, position: 'leading' },
      { start: 52, end: 200, length: 148, position: 'internal' },
      { start: 205, end: 300, length: 95, position: 'trailing' },
    ]);
  });

  it('reports no gaps for dense speech and no trailing gap when duration is unknown', () => {
    const doc = docWith([speech(1, 'a', 5), speech(6, 'b', 9), speech(20, 'c', 25)]);
    expect(detectGaps(withEffectiveEnds(sortedSegments(doc)), null, 30)).toEqual([]);
  });

  it('measures gaps from the furthest covered end, not the previous segment', () => {
    const doc = docWith([speech(0, 'long', 100), speech(10, 'short', 12), speech(120, 'x', 121)]);
    // The short segment ending at 12 s must not make the gap appear to start at 12 s (108 s long).
    expect(detectGaps(withEffectiveEnds(sortedSegments(doc)), null, 15)).toEqual([{ start: 100, end: 120, length: 20, position: 'internal' }]);
  });
});

describe('overlap detection', () => {
  it('flags observed time overlaps and near-duplicate text nearby, including across sources', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(10, 'the payoff matrix is symmetric', 15), speech(12, 'completely different words', 14)], { provider: 'captions' });
    mergeSegments(doc, [speech(30.5, 'payoff matrix is symmetric here'), speech(31, 'the payoff matrix is symmetric')], { provider: 'search-auto' });
    const overlaps = detectOverlaps(withEffectiveEnds(sortedSegments(doc)));
    expect(overlaps.map((o) => o.reason)).toEqual(['time-overlap', 'similar-text-nearby']);
    expect(overlaps[0]!.crossSource).toBe(false);
  });

  it('marks cross-source overlaps', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(10, 'we define the best response', 13)], { provider: 'captions' });
    mergeSegments(doc, [speech(10.6, 'define the best response')], { provider: 'search-auto' });
    const overlaps = detectOverlaps(withEffectiveEnds(sortedSegments(doc)));
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]!.crossSource).toBe(true);
  });
});

describe('timeline bins', () => {
  it('uses friendly bin sizes and counts segments and words', () => {
    const doc = docWith([speech(5, 'one two'), speech(65, 'three'), speech(70, 'four five six')]);
    const { bins, binSize } = buildBins(withEffectiveEnds(sortedSegments(doc)), 120, 2);
    expect(binSize).toBe(60);
    expect(bins.map((b) => [b.segments, b.words])).toEqual([
      [1, 2],
      [2, 4],
    ]);
  });
});

describe('analyzeQuality', () => {
  it('summarizes counts and timestamps and never claims a completeness percentage', () => {
    const doc = docWith([speech(3, 'hello there', 4), speech(500, 'goodbye now')], 600);
    const q = analyzeQuality(doc);
    expect(q).toMatchObject({ segmentCount: 2, totalWords: 4, firstTimestamp: 3, lastTimestamp: 500, recordingDuration: 600, observedEndTimes: 1, estimatedEndTimes: 1 });
    expect(q.completeness.status).toBe('unknown');
    expect(JSON.stringify(q.completeness)).not.toMatch(/%|percent/i);
    expect(q.gaps.length).toBeGreaterThan(0);
    expect(q.warnings.join(' ')).toMatch(/silence/);
  });

  it('reports no-data for an empty document', () => {
    expect(analyzeQuality(createDocument()).completeness.status).toBe('no-data');
  });

  it('computes marginal contributions, trailing zero-yield queries and possible truncation', () => {
    const doc = createDocument();
    const rec = (query: string, returnedEvents: number, newSegments: number, status: 'ok' | 'error' = 'ok'): QueryRecord => ({
      provider: 'search-auto', query, at: '', status, returnedEvents, speechEvents: returnedEvents, newSegments, duplicateSegments: returnedEvents - newSegments,
    });
    doc.queryLog.push(rec('the', 100, 100), rec('and', 100, 40), rec('of', 60, 5), rec('so', 30, 0), rec('we', 12, 0));
    const q = analyzeQuality(doc);
    expect(q.queries.map((c) => c.cumulativeSegments)).toEqual([100, 140, 145, 145, 145]);
    expect(q.trailingZeroYieldQueries).toBe(2);
    expect(q.possibleTruncationLimit).toBe(100);
    expect(q.queries.filter((c) => c.possiblyTruncated).map((c) => c.query)).toEqual(['the', 'and']);
    expect(q.warnings.join(' ')).toMatch(/do not prove/);
  });

  it('does not flag truncation when counts differ', () => {
    const doc = createDocument();
    doc.queryLog.push(
      { provider: 'search-auto', query: 'a', at: '', status: 'ok', returnedEvents: 80, speechEvents: 80, newSegments: 80, duplicateSegments: 0 },
      { provider: 'search-auto', query: 'b', at: '', status: 'ok', returnedEvents: 55, speechEvents: 55, newSegments: 10, duplicateSegments: 45 },
    );
    expect(analyzeQuality(doc).possibleTruncationLimit).toBeNull();
  });
});

describe('reference comparison', () => {
  it('measures token agreement with a reference and localizes missing regions', () => {
    const ref = createDocument();
    mergeSegments(ref, [speech(0, 'alpha beta gamma', 3), speech(400, 'delta epsilon zeta', 403)], { provider: 'captions' });
    const cand = createDocument();
    mergeSegments(cand, [speech(0.5, 'alpha beta gamma')], { provider: 'search-auto' });
    const r = compareToReference(cand.segments, ref.segments, { toleranceSec: 5, binSec: 300 });
    expect(r.referenceTokens).toBe(6);
    expect(r.matchedReferenceTokens).toBe(3);
    expect(r.tokenRecall).toBe(0.5);
    expect(r.tokenPrecision).toBe(1);
    expect(r.bins.map((b) => b.recall)).toEqual([1, 0]);
  });

  it('returns null ratios for empty inputs', () => {
    const r = compareToReference([], []);
    expect(r.tokenRecall).toBeNull();
    expect(r.tokenPrecision).toBeNull();
  });
});
