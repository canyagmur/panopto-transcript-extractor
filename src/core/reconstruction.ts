import type {
  DiscardCounts,
  ProviderId,
  QueryRecord,
  RecordingInfo,
  Segment,
  SegmentInput,
  StopReason,
  TranscriptDocument,
} from '../types/transcript';
import { fingerprint, fingerprintCandidates, idKey } from './deduplication';
import { cleanSegmentText, wordCount } from './normalization';

export function createDocument(now: Date = new Date()): TranscriptDocument {
  const iso = now.toISOString();
  return {
    schemaVersion: 1,
    recording: null,
    origin: null,
    segments: [],
    queryLog: [],
    stopReason: null,
    discarded: { ocr: 0, other: 0, malformed: 0 },
    duplicateCount: 0,
    idConflicts: 0,
    importedFiles: [],
    nextSeq: 0,
    createdAt: iso,
    updatedAt: iso,
  };
}

export interface MergeContext {
  provider: ProviderId;
  query?: string;
  file?: string;
  language?: string;
  now?: Date;
}

export interface MergeResult {
  added: number;
  duplicates: number;
  idConflicts: number;
  discarded: DiscardCounts;
}

/** Build lookup indexes for an existing document. Cheap enough to rebuild per merge. */
function buildIndex(doc: TranscriptDocument): { byId: Map<string, Segment>; byFingerprint: Map<string, Segment> } {
  const byId = new Map<string, Segment>();
  const byFingerprint = new Map<string, Segment>();
  for (const segment of doc.segments) {
    if (segment.id) byId.set(idKey(segment.id), segment);
    byFingerprint.set(fingerprint(segment.start, segment.cleanedText), segment);
  }
  return { byId, byFingerprint };
}

function isValidTime(value: number | null): boolean {
  return value === null || (Number.isFinite(value) && value >= 0);
}

function addQuery(segment: Segment, query: string | undefined): void {
  if (query === undefined) return;
  if (!segment.provenance.queries.includes(query)) segment.provenance.queries.push(query);
}

/**
 * Merge parsed segments into the document, in place.
 *
 * - Only `speech` segments enter the transcript. OCR and other result types are counted, not kept.
 * - Segments with invalid times or empty text are counted as malformed.
 * - Duplicates (same id or same fingerprint) are counted; the query that found them is recorded on
 *   the existing segment so marginal-contribution analysis stays accurate.
 */
export function mergeSegments(doc: TranscriptDocument, inputs: SegmentInput[], ctx: MergeContext): MergeResult {
  const now = (ctx.now ?? new Date()).toISOString();
  const { byId, byFingerprint } = buildIndex(doc);
  const result: MergeResult = { added: 0, duplicates: 0, idConflicts: 0, discarded: { ocr: 0, other: 0, malformed: 0 } };

  for (const input of inputs) {
    if (input.kind === 'ocr') {
      result.discarded.ocr += 1;
      continue;
    }
    if (input.kind === 'other') {
      result.discarded.other += 1;
      continue;
    }
    const cleaned = cleanSegmentText(typeof input.text === 'string' ? input.text : '');
    if (!cleaned || !isValidTime(input.start) || !isValidTime(input.end)) {
      result.discarded.malformed += 1;
      continue;
    }
    // An end before the start is not trustworthy; keep the segment but drop the end.
    const end = input.end !== null && input.start !== null && input.end <= input.start ? null : input.end;

    const existingById = input.id ? byId.get(idKey(input.id)) : undefined;
    if (existingById) {
      const sameContent =
        existingById.cleanedText === cleaned &&
        (existingById.start === input.start ||
          (existingById.start !== null && input.start !== null && Math.abs(existingById.start - input.start) < 0.05));
      if (!sameContent) result.idConflicts += 1;
      result.duplicates += 1;
      addQuery(existingById, ctx.query);
      continue;
    }

    const existingByFingerprint = fingerprintCandidates(input.start, cleaned)
      .map((key) => byFingerprint.get(key))
      .find((segment) => segment !== undefined);
    if (existingByFingerprint) {
      result.duplicates += 1;
      addQuery(existingByFingerprint, ctx.query);
      continue;
    }

    const seq = doc.nextSeq++;
    const segment: Segment = {
      key: input.id ? idKey(input.id) : `seq:${seq}`,
      seq,
      id: input.id,
      start: input.start,
      end,
      originalText: input.text,
      cleanedText: cleaned,
      kind: 'speech',
      provenance: {
        provider: ctx.provider,
        queries: ctx.query !== undefined ? [ctx.query] : [],
        firstSeenAt: now,
        ...(ctx.file !== undefined ? { file: ctx.file } : {}),
        ...(ctx.language !== undefined ? { language: ctx.language } : {}),
        ...(input.rawType !== undefined ? { rawType: input.rawType } : {}),
      },
    };
    doc.segments.push(segment);
    if (segment.id) byId.set(idKey(segment.id), segment);
    byFingerprint.set(fingerprint(segment.start, segment.cleanedText), segment);
    result.added += 1;
  }

  doc.duplicateCount += result.duplicates;
  doc.idConflicts += result.idConflicts;
  doc.discarded.ocr += result.discarded.ocr;
  doc.discarded.other += result.discarded.other;
  doc.discarded.malformed += result.discarded.malformed;
  doc.updatedAt = now;
  return result;
}

/** Record a query in the log (both successful and failed ones). */
export function logQuery(doc: TranscriptDocument, record: QueryRecord): void {
  doc.queryLog.push(record);
  doc.updatedAt = record.at;
}

export function setStopReason(doc: TranscriptDocument, code: StopReason['code'], message: string, now = new Date()): void {
  doc.stopReason = { code, message, at: now.toISOString() };
  doc.updatedAt = now.toISOString();
}

export function setRecording(doc: TranscriptDocument, recording: RecordingInfo, origin: string | null): void {
  doc.recording = recording;
  doc.origin = origin;
}

/**
 * Chronological order: timed segments by start (ties by insertion order), then untimed segments in
 * insertion order. Returns a new array; the document is not reordered.
 */
export function sortedSegments(doc: Pick<TranscriptDocument, 'segments'>): Segment[] {
  return [...doc.segments].sort((a, b) => {
    if (a.start === null && b.start === null) return a.seq - b.seq;
    if (a.start === null) return 1;
    if (b.start === null) return -1;
    return a.start - b.start || a.seq - b.seq;
  });
}

export interface TimedSegment extends Segment {
  start: number;
  /** End time to use for display/export: observed if available, otherwise estimated. */
  effectiveEnd: number;
  endIsEstimated: boolean;
}

/** Typical conversational lecture speech rate, used only to estimate missing end times. */
const WORDS_PER_SECOND = 2.5;
const MIN_ESTIMATED_DURATION = 0.8;
const MAX_ESTIMATED_DURATION = 12;

/**
 * Attach an effective end time to every timed segment. Observed ends are used when present.
 * Otherwise the end is estimated from the word count, capped at the next segment's start,
 * and flagged `endIsEstimated`.
 */
export function withEffectiveEnds(sorted: Segment[]): TimedSegment[] {
  const timed = sorted.filter((s): s is Segment & { start: number } => s.start !== null);
  return timed.map((segment, index) => {
    if (segment.end !== null && segment.end > segment.start) {
      return { ...segment, effectiveEnd: segment.end, endIsEstimated: false };
    }
    const byWords = Math.min(
      MAX_ESTIMATED_DURATION,
      Math.max(MIN_ESTIMATED_DURATION, wordCount(segment.cleanedText) / WORDS_PER_SECOND + 0.3),
    );
    let end = segment.start + byWords;
    // Cap at the next segment that starts strictly later.
    for (let j = index + 1; j < timed.length; j += 1) {
      const nextStart = timed[j]!.start;
      if (nextStart > segment.start) {
        end = Math.min(end, nextStart);
        break;
      }
    }
    if (end - segment.start < 0.2) end = segment.start + 0.2;
    return { ...segment, effectiveEnd: Math.round(end * 1000) / 1000, endIsEstimated: true };
  });
}

/** Defensive deserialization: verifies the essential shape of a stored or imported document. */
export function isTranscriptDocument(value: unknown): value is TranscriptDocument {
  if (!value || typeof value !== 'object') return false;
  const doc = value as Partial<TranscriptDocument>;
  return (
    doc.schemaVersion === 1 &&
    Array.isArray(doc.segments) &&
    Array.isArray(doc.queryLog) &&
    typeof doc.nextSeq === 'number' &&
    !!doc.discarded
  );
}
