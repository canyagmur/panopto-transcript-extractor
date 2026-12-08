import { describe, expect, it } from 'vitest';
import { fingerprint, textSimilarity } from '../../src/core/deduplication';
import { createDocument, isTranscriptDocument, mergeSegments, sortedSegments, withEffectiveEnds } from '../../src/core/reconstruction';
import { parseSearchResponse } from '../../src/parsers/panopto';
import type { SegmentInput } from '../../src/types/transcript';
import { FIXED_NOW, fixture } from '../helpers';

const speech = (start: number | null, text: string, id: string | null = null, end: number | null = null): SegmentInput => ({ id, start, end, text, kind: 'speech' });

function searchSegments(name: string): SegmentInput[] {
  const r = parseSearchResponse(fixture(name));
  if (!r.ok) throw new Error('fixture failed to parse');
  return r.segments;
}

describe('mergeSegments', () => {
  it('keeps only speech, excludes OCR/other, and preserves original next to cleaned text', () => {
    const doc = createDocument(FIXED_NOW);
    const result = mergeSegments(doc, searchSegments('search-response-basic.json'), { provider: 'search-auto', query: 'the', now: FIXED_NOW });
    expect(result).toMatchObject({ added: 3, duplicates: 0, discarded: { ocr: 1, other: 1, malformed: 0 } });
    const seg = doc.segments.find((s) => s.start === 12.5)!;
    expect(seg.originalText).toBe('So today we will talk about <span class="highlight">the</span> basic model.');
    expect(seg.cleanedText).toBe('So today we will talk about the basic model.');
    expect(seg.provenance).toMatchObject({ provider: 'search-auto', queries: ['the'], rawType: 'MachineTranscript' });
    expect(doc.segments.find((s) => s.start === 61.04)!.cleanedText).toBe('We say A & B are players <i> and j> — fine.');
  });

  it('deduplicates by stable id across queries and records every query that found a segment', () => {
    const doc = createDocument(FIXED_NOW);
    mergeSegments(doc, searchSegments('search-response-basic.json'), { provider: 'search-auto', query: 'the' });
    const second = mergeSegments(doc, searchSegments('search-response-and.json'), { provider: 'search-auto', query: 'and' });
    expect(second.added).toBe(1);
    expect(second.duplicates).toBe(1);
    expect(doc.segments).toHaveLength(4);
    expect(doc.segments.find((s) => s.start === 12.5)!.provenance.queries).toEqual(['the', 'and']);
    expect(doc.duplicateCount).toBe(1);
  });

  it('keeps the first version when an id is reused with different content (and counts the conflict)', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(10, 'first version', 'X')], { provider: 'import' });
    const r = mergeSegments(doc, [speech(99, 'something else', 'X')], { provider: 'import' });
    expect(r).toMatchObject({ added: 0, duplicates: 1, idConflicts: 1 });
    expect(doc.segments).toHaveLength(1);
    expect(doc.segments[0]!.cleanedText).toBe('first version');
    expect(doc.idConflicts).toBe(1);
  });

  it('deduplicates segments without ids by time and normalized text, tolerating tiny time differences', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(12.449, 'Hello, World!')], { provider: 'import' });
    const r = mergeSegments(doc, [speech(12.451, 'hello world'), speech(12.45, 'hello there')], { provider: 'import' });
    expect(r).toMatchObject({ added: 1, duplicates: 1 });
  });

  it('treats a segment with a different id but identical time and text as a duplicate', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(5, 'same words', 'A')], { provider: 'search-auto' });
    expect(mergeSegments(doc, [speech(5, 'same words', 'B')], { provider: 'import' })).toMatchObject({ added: 0, duplicates: 1 });
  });

  it('does not merge identical text spoken at different times', () => {
    const doc = createDocument();
    expect(mergeSegments(doc, [speech(5, 'okay'), speech(300, 'okay')], { provider: 'import' }).added).toBe(2);
  });

  it('counts malformed inputs (empty text, negative or non-finite times) and drops invalid end times', () => {
    const doc = createDocument();
    const r = mergeSegments(
      doc,
      [speech(1, '   '), speech(-1, 'neg'), speech(Number.NaN, 'nan'), speech(3, '<b></b>'), speech(4, 'ok', null, 2)],
      { provider: 'import' },
    );
    expect(r).toMatchObject({ added: 1, discarded: { malformed: 4 } });
    expect(doc.segments[0]!.end).toBeNull();
  });
});

describe('chronological ordering and end-time estimation', () => {
  it('sorts timed segments by start (stable on ties) and puts untimed segments last', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(null, 'untimed'), speech(30, 'c'), speech(10, 'a'), speech(10, 'b')], { provider: 'import' });
    expect(sortedSegments(doc).map((s) => s.cleanedText)).toEqual(['a', 'b', 'c', 'untimed']);
  });

  it('uses observed ends when available and flags estimated ones, capped at the next start', () => {
    const doc = createDocument();
    mergeSegments(doc, [speech(0, 'one two three four five six seven eight nine ten', null, null), speech(2, 'next', null, 3.5), speech(100, 'last')], { provider: 'import' });
    const timed = withEffectiveEnds(sortedSegments(doc));
    expect(timed[0]).toMatchObject({ effectiveEnd: 2, endIsEstimated: true });
    expect(timed[1]).toMatchObject({ effectiveEnd: 3.5, endIsEstimated: false });
    expect(timed[2]!.endIsEstimated).toBe(true);
    expect(timed[2]!.effectiveEnd).toBeGreaterThan(100);
    expect(timed[2]!.effectiveEnd).toBeLessThanOrEqual(112);
  });
});

describe('helpers', () => {
  it('computes token-set similarity', () => {
    expect(textSimilarity('the basic model', 'today the basic model is here')).toBe(1);
    expect(textSimilarity('alpha beta', 'gamma delta')).toBe(0);
    expect(textSimilarity('', 'x')).toBe(0);
  });

  it('fingerprints ignore case and punctuation', () => {
    expect(fingerprint(1, 'Hello, World')).toBe(fingerprint(1, 'hello world'));
  });

  it('validates serialized documents', () => {
    expect(isTranscriptDocument(createDocument())).toBe(true);
    expect(isTranscriptDocument(JSON.parse(JSON.stringify(createDocument())))).toBe(true);
    expect(isTranscriptDocument({ segments: [] })).toBe(false);
    expect(isTranscriptDocument(null)).toBe(false);
  });
});
