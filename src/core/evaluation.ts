import type { Segment } from '../types/transcript';
import { tokenize } from './normalization';
import { sortedSegments, withEffectiveEnds } from './reconstruction';

/**
 * Empirical coverage evaluation against a reference transcript.
 *
 * When an authorized recording has BOTH a published caption track and searchable machine-transcript
 * segments, the captions can act as a reference for how much of the speech the search-based
 * reconstruction recovered. This is NOT a completeness measure for the audio: captions and ASR word
 * choices differ, captions may be edited, and the reference itself may be incomplete. Results must be
 * reported as "agreement with the reference".
 *
 * Method: every token gets an approximate time by spreading the segment's words evenly between its
 * start and (observed or estimated) end. A reference token is "matched" if the same normalized token
 * occurs in the candidate within ±toleranceSec. Recall = matched reference tokens / reference tokens;
 * precision is computed symmetrically.
 */

export interface EvaluationOptions {
  toleranceSec?: number;
  /** Bin size for the per-interval recall profile. */
  binSec?: number;
}

export interface EvaluationResult {
  referenceTokens: number;
  candidateTokens: number;
  matchedReferenceTokens: number;
  matchedCandidateTokens: number;
  tokenRecall: number | null;
  tokenPrecision: number | null;
  toleranceSec: number;
  bins: { start: number; end: number; referenceTokens: number; matched: number; recall: number | null }[];
}

interface TimedToken {
  token: string;
  time: number;
}

function timedTokens(segments: Segment[]): TimedToken[] {
  const timed = withEffectiveEnds(sortedSegments({ segments }));
  const out: TimedToken[] = [];
  for (const s of timed) {
    const tokens = tokenize(s.cleanedText);
    const span = Math.max(0, s.effectiveEnd - s.start);
    tokens.forEach((token, i) => {
      out.push({ token, time: s.start + (tokens.length > 1 ? (span * i) / tokens.length : 0) });
    });
  }
  return out;
}

function indexByToken(tokens: TimedToken[]): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (const t of tokens) {
    const list = map.get(t.token);
    if (list) list.push(t.time);
    else map.set(t.token, [t.time]);
  }
  for (const list of map.values()) list.sort((a, b) => a - b);
  return map;
}

function hasNear(sortedTimes: number[] | undefined, time: number, tolerance: number): boolean {
  if (!sortedTimes || sortedTimes.length === 0) return false;
  let lo = 0;
  let hi = sortedTimes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedTimes[mid]! < time - tolerance) lo = mid + 1;
    else hi = mid;
  }
  return Math.abs(sortedTimes[lo]! - time) <= tolerance;
}

export function compareToReference(candidate: Segment[], reference: Segment[], options: EvaluationOptions = {}): EvaluationResult {
  const tolerance = options.toleranceSec ?? 5;
  const binSec = options.binSec ?? 300;
  const ref = timedTokens(reference);
  const cand = timedTokens(candidate);
  const candIndex = indexByToken(cand);
  const refIndex = indexByToken(ref);

  const extent = ref.length ? ref[ref.length - 1]!.time : 0;
  const binCount = Math.max(1, Math.ceil((extent + 1e-9) / binSec));
  const bins = Array.from({ length: binCount }, (_, i) => ({
    start: i * binSec,
    end: (i + 1) * binSec,
    referenceTokens: 0,
    matched: 0,
    recall: null as number | null,
  }));

  let matchedRef = 0;
  for (const t of ref) {
    const bin = bins[Math.min(binCount - 1, Math.floor(t.time / binSec))]!;
    bin.referenceTokens += 1;
    if (hasNear(candIndex.get(t.token), t.time, tolerance)) {
      matchedRef += 1;
      bin.matched += 1;
    }
  }
  for (const bin of bins) bin.recall = bin.referenceTokens ? bin.matched / bin.referenceTokens : null;

  let matchedCand = 0;
  for (const t of cand) if (hasNear(refIndex.get(t.token), t.time, tolerance)) matchedCand += 1;

  return {
    referenceTokens: ref.length,
    candidateTokens: cand.length,
    matchedReferenceTokens: matchedRef,
    matchedCandidateTokens: matchedCand,
    tokenRecall: ref.length ? matchedRef / ref.length : null,
    tokenPrecision: cand.length ? matchedCand / cand.length : null,
    toleranceSec: tolerance,
    bins,
  };
}

const REFERENCE_RAW_TYPES = new Set(['Caption', 'SRT', 'WebVTT']);

/** Segments that belong to a published / imported caption track. */
export function isReferenceSegment(s: Segment): boolean {
  return s.provenance.provider === 'captions' || (s.provenance.provider === 'import' && REFERENCE_RAW_TYPES.has(s.provenance.rawType ?? ''));
}

/**
 * Segments found by at least one search. A caption segment that a search also returned is
 * deduplicated into the caption segment but keeps the query in its provenance, so it counts here.
 */
export function isSearchFoundSegment(s: Segment): boolean {
  return s.provenance.queries.length > 0;
}

export interface SourceComparison {
  result: EvaluationResult;
  referenceSegments: number;
  searchSegments: number;
  explanation: string;
}

/**
 * Compare what searches recovered with the caption track in the same document, if both exist.
 * Returns null when there is nothing to compare.
 */
export function compareSearchWithCaptions(segments: Segment[], options: EvaluationOptions = {}): SourceComparison | null {
  const timed = segments.filter((s) => s.start !== null);
  const reference = timed.filter(isReferenceSegment);
  const search = timed.filter(isSearchFoundSegment);
  if (reference.length === 0 || search.length === 0) return null;
  return {
    result: compareToReference(search, reference, options),
    referenceSegments: reference.length,
    searchSegments: search.length,
    explanation:
      'Agreement between search-recovered text and the caption track (same words within ±' +
      `${options.toleranceSec ?? 5} s). This is not completeness: captions may be edited or incomplete, and ` +
      'machine transcription words differ from caption words even when nothing is missing.',
  };
}
