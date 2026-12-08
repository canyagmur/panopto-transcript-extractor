import type { ProviderId, QueryRecord, StopReason, TranscriptDocument } from '../types/transcript';
import { textSimilarity } from './deduplication';
import { wordCount } from './normalization';
import { sortedSegments, withEffectiveEnds, type TimedSegment } from './reconstruction';

/**
 * Transcript quality and coverage analysis.
 *
 * Scientific caveats (also shown to users):
 *  - A gap between recovered segments does NOT necessarily mean missing speech. It may be silence,
 *    board work, a demonstration, or a pause.
 *  - Reaching a point where more searches return nothing new does NOT prove complete recovery.
 *  - Therefore completeness is reported as "unknown". No percentage is invented.
 */

export interface Gap {
  start: number;
  end: number;
  length: number;
  position: 'leading' | 'internal' | 'trailing';
}

export interface Overlap {
  a: { start: number; text: string; provider: ProviderId };
  b: { start: number; text: string; provider: ProviderId };
  reason: 'time-overlap' | 'similar-text-nearby';
  crossSource: boolean;
}

export interface TimelineBin {
  start: number;
  end: number;
  segments: number;
  words: number;
}

export interface QueryContribution extends QueryRecord {
  /** Running total of unique segments after this query. */
  cumulativeSegments: number;
  /** Returned exactly the largest event count seen, which appeared more than once (possible cap). */
  possiblyTruncated: boolean;
}

export type CompletenessAssessment =
  | { status: 'unknown'; explanation: string }
  | { status: 'no-data'; explanation: string };

export interface QualityReport {
  generatedAt: string;
  segmentCount: number;
  timedSegmentCount: number;
  untimedSegmentCount: number;
  totalWords: number;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
  /** End of the last segment (observed or estimated). */
  lastSegmentEnd: number | null;
  recordingDuration: number | null;
  observedEndTimes: number;
  estimatedEndTimes: number;
  duplicateCount: number;
  idConflicts: number;
  discarded: TranscriptDocument['discarded'];
  gapThresholdSec: number;
  gaps: Gap[];
  totalGapSeconds: number;
  largestGap: Gap | null;
  overlaps: Overlap[];
  overlapCount: number;
  bins: TimelineBin[];
  binSizeSec: number;
  sources: Partial<Record<ProviderId, number>>;
  importedFiles: string[];
  queryCount: number;
  failedQueryCount: number;
  queries: QueryContribution[];
  /** Number of consecutive queries at the end of the log that produced no new segments. */
  trailingZeroYieldQueries: number;
  possibleTruncationLimit: number | null;
  stopReason: StopReason | null;
  completeness: CompletenessAssessment;
  warnings: string[];
}

export interface QualityOptions {
  /** Minimum silence/absence length reported as a potential gap. */
  gapThresholdSec?: number;
  /** Approximate number of timeline bins. */
  targetBins?: number;
  /** Maximum overlaps listed in detail (all are counted). */
  maxListedOverlaps?: number;
  now?: Date;
}

export function detectGaps(timed: TimedSegment[], duration: number | null, threshold: number): Gap[] {
  const gaps: Gap[] = [];
  if (timed.length === 0) return gaps;
  const first = timed[0]!;
  if (first.start >= threshold) gaps.push({ start: 0, end: first.start, length: first.start, position: 'leading' });
  let coveredUntil = first.effectiveEnd;
  for (let i = 1; i < timed.length; i += 1) {
    const segment = timed[i]!;
    if (segment.start - coveredUntil >= threshold) {
      gaps.push({ start: coveredUntil, end: segment.start, length: segment.start - coveredUntil, position: 'internal' });
    }
    coveredUntil = Math.max(coveredUntil, segment.effectiveEnd);
  }
  if (duration !== null && duration - coveredUntil >= threshold) {
    gaps.push({ start: coveredUntil, end: duration, length: duration - coveredUntil, position: 'trailing' });
  }
  return gaps.map((g) => ({ ...g, start: round(g.start), end: round(g.end), length: round(g.length) }));
}

const OVERLAP_WINDOW_SEC = 2;
const OVERLAP_SIMILARITY = 0.6;

/**
 * Potentially overlapping segments: observed time ranges that intersect, or similar text that
 * starts within a short window (typically the same speech found by two sources, or slightly
 * different segmentations). Overlaps are reported, never merged.
 */
export function detectOverlaps(timed: TimedSegment[]): Overlap[] {
  const overlaps: Overlap[] = [];
  for (let i = 0; i < timed.length; i += 1) {
    const a = timed[i]!;
    for (let j = i + 1; j < timed.length; j += 1) {
      const b = timed[j]!;
      if (b.start - a.start > OVERLAP_WINDOW_SEC && (a.end === null || b.start >= a.end)) break;
      let reason: Overlap['reason'] | null = null;
      if (!a.endIsEstimated && b.start < a.effectiveEnd - 0.05) reason = 'time-overlap';
      else if (b.start - a.start <= OVERLAP_WINDOW_SEC && textSimilarity(a.cleanedText, b.cleanedText) >= OVERLAP_SIMILARITY) {
        reason = 'similar-text-nearby';
      }
      if (reason) {
        overlaps.push({
          a: { start: a.start, text: a.cleanedText, provider: a.provenance.provider },
          b: { start: b.start, text: b.cleanedText, provider: b.provenance.provider },
          reason,
          crossSource: a.provenance.provider !== b.provenance.provider,
        });
      }
    }
  }
  return overlaps;
}

export function buildBins(timed: TimedSegment[], extent: number, targetBins: number): { bins: TimelineBin[]; binSize: number } {
  if (extent <= 0) return { bins: [], binSize: 0 };
  // Round bin size to a friendly value (10 s, 15 s, 30 s, 1 min, 2 min, 5 min ...).
  const raw = extent / Math.max(1, targetBins);
  const steps = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const binSize = steps.find((s) => s >= raw) ?? Math.ceil(raw / 3600) * 3600;
  const count = Math.max(1, Math.ceil(extent / binSize));
  const bins: TimelineBin[] = Array.from({ length: count }, (_, i) => ({
    start: i * binSize,
    end: Math.min(extent, (i + 1) * binSize),
    segments: 0,
    words: 0,
  }));
  for (const segment of timed) {
    const index = Math.min(count - 1, Math.floor(segment.start / binSize));
    const bin = bins[index]!;
    bin.segments += 1;
    bin.words += wordCount(segment.cleanedText);
  }
  return { bins, binSize };
}

function queryContributions(log: QueryRecord[]): { contributions: QueryContribution[]; truncationLimit: number | null } {
  const okCounts = log.filter((q) => q.status === 'ok').map((q) => q.returnedEvents);
  const max = okCounts.length ? Math.max(...okCounts) : 0;
  const maxRepeats = okCounts.filter((c) => c === max).length;
  // A repeated identical maximum (for common words that should differ in frequency) suggests a cap.
  const truncationLimit = max >= 20 && maxRepeats >= 2 ? max : null;
  let cumulative = 0;
  const contributions = log.map((q) => {
    cumulative += q.status === 'ok' ? q.newSegments : 0;
    return {
      ...q,
      cumulativeSegments: cumulative,
      possiblyTruncated: truncationLimit !== null && q.status === 'ok' && q.returnedEvents === truncationLimit,
    };
  });
  return { contributions, truncationLimit };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export function analyzeQuality(doc: TranscriptDocument, options: QualityOptions = {}): QualityReport {
  const gapThreshold = options.gapThresholdSec ?? 30;
  const sorted = sortedSegments(doc);
  const timed = withEffectiveEnds(sorted);
  const duration = doc.recording?.durationSec ?? null;
  const totalWords = sorted.reduce((sum, s) => sum + wordCount(s.cleanedText), 0);
  const lastEnd = timed.length ? Math.max(...timed.map((t) => t.effectiveEnd)) : null;

  const gaps = detectGaps(timed, duration, gapThreshold);
  const overlaps = detectOverlaps(timed);
  const extent = duration ?? lastEnd ?? 0;
  const { bins, binSize } = buildBins(timed, extent, options.targetBins ?? 60);

  const sources: Partial<Record<ProviderId, number>> = {};
  for (const s of sorted) sources[s.provenance.provider] = (sources[s.provenance.provider] ?? 0) + 1;

  const { contributions, truncationLimit } = queryContributions(doc.queryLog);
  let trailingZero = 0;
  for (let i = doc.queryLog.length - 1; i >= 0; i -= 1) {
    const q = doc.queryLog[i]!;
    if (q.status !== 'ok' || q.newSegments > 0) break;
    trailingZero += 1;
  }

  const warnings: string[] = [];
  const usedSearch = doc.queryLog.length > 0;
  if (usedSearch) {
    warnings.push(
      'Search-based reconstruction can only recover segments that match at least one query. ' +
        'Queries returning no new segments do not prove that the transcript is complete.',
    );
  }
  if (truncationLimit !== null) {
    warnings.push(
      `Several queries returned exactly ${truncationLimit} results. The server may cap results per query, ` +
        'so frequent words may have matched more segments than were returned.',
    );
  }
  if (gaps.length > 0) {
    warnings.push('Potential gaps are periods without recovered speech. They may be silence, board work or pauses, not missing text.');
  }
  if (timed.some((t) => t.endIsEstimated)) {
    warnings.push('Some segment end times were not provided by the source and are estimated from word count.');
  }
  if (doc.idConflicts > 0) {
    warnings.push(`${doc.idConflicts} segment(s) reused an identifier with different content; the first version was kept.`);
  }
  if (duration !== null && timed.length > 0 && timed[timed.length - 1]!.start > duration + 5) {
    warnings.push('Some segment timestamps lie beyond the reported recording duration.');
  }
  if (sorted.length - timed.length > 0) {
    warnings.push(`${sorted.length - timed.length} imported segment(s) have no timestamps and are excluded from the timeline.`);
  }

  const completeness: CompletenessAssessment =
    sorted.length === 0
      ? { status: 'no-data', explanation: 'No spoken-content segments have been collected.' }
      : {
          status: 'unknown',
          explanation: usedSearch
            ? 'Completeness cannot be established: the number of speech segments indexed by Panopto is not exposed, ' +
              'and search results only reveal segments matching a query.'
            : 'Completeness relative to the audio cannot be verified by this tool. Published caption tracks may ' +
              'themselves be edited, partial or machine-generated.',
        };

  const totalGapSeconds = round(gaps.reduce((sum, g) => sum + g.length, 0));
  const largestGap = gaps.reduce<Gap | null>((best, g) => (!best || g.length > best.length ? g : best), null);
  const maxListed = options.maxListedOverlaps ?? 200;

  return {
    generatedAt: (options.now ?? new Date()).toISOString(),
    segmentCount: sorted.length,
    timedSegmentCount: timed.length,
    untimedSegmentCount: sorted.length - timed.length,
    totalWords,
    firstTimestamp: timed[0]?.start ?? null,
    lastTimestamp: timed.length ? timed[timed.length - 1]!.start : null,
    lastSegmentEnd: lastEnd,
    recordingDuration: duration,
    observedEndTimes: timed.filter((t) => !t.endIsEstimated).length,
    estimatedEndTimes: timed.filter((t) => t.endIsEstimated).length,
    duplicateCount: doc.duplicateCount,
    idConflicts: doc.idConflicts,
    discarded: { ...doc.discarded },
    gapThresholdSec: gapThreshold,
    gaps,
    totalGapSeconds,
    largestGap,
    overlaps: overlaps.slice(0, maxListed),
    overlapCount: overlaps.length,
    bins,
    binSizeSec: binSize,
    sources,
    importedFiles: [...doc.importedFiles],
    queryCount: doc.queryLog.length,
    failedQueryCount: doc.queryLog.filter((q) => q.status === 'error').length,
    queries: contributions,
    trailingZeroYieldQueries: trailingZero,
    possibleTruncationLimit: truncationLimit,
    stopReason: doc.stopReason,
    completeness,
    warnings,
  };
}
