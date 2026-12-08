/**
 * Core data model shared by providers, the reconstruction engine, analysis and exporters.
 *
 * Design rules:
 *  - The original text received from a source is never modified; cleaned text is stored separately.
 *  - Nothing in this model represents invented speech. Estimated values (e.g. end times) are always
 *    computed on demand and flagged as estimates; they are never written back into a segment.
 */

/** What a segment's content is. Only `speech` is part of the spoken transcript. */
export type SegmentKind = 'speech' | 'ocr' | 'other';

/** The acquisition provider that produced a segment. */
export type ProviderId = 'captions' | 'search-capture' | 'search-auto' | 'import';

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  captions: 'Published captions',
  'search-capture': 'Captured searches',
  'search-auto': 'Automated search',
  import: 'Imported file',
};

/** Where a segment came from and how it was found. */
export interface Provenance {
  provider: ProviderId;
  /** Search queries whose results contained this segment (search providers only). */
  queries: string[];
  /** Imported file name (import provider only). */
  file?: string;
  /** Caption language identifier (captions provider only). */
  language?: string;
  /** Raw source type, e.g. Panopto `EventTargetType` ("MachineTranscript"). */
  rawType?: string;
  /** ISO timestamp of when this segment was first collected. */
  firstSeenAt: string;
}

/** A segment as delivered by a parser, before it enters the transcript store. */
export interface SegmentInput {
  /** Stable source identifier (e.g. Panopto `PublicId`) if the source provides one. */
  id: string | null;
  /** Start time in seconds, or null for untimed imported text. */
  start: number | null;
  /** Observed end time in seconds, if the source provides one. */
  end: number | null;
  /** Text exactly as received (may contain HTML highlighting or entities). */
  text: string;
  kind: SegmentKind;
  rawType?: string;
}

/** A segment held by the transcript store. */
export interface Segment {
  /** Internal deduplication key. */
  key: string;
  /** Insertion sequence number; used for stable ordering of untimed segments. */
  seq: number;
  id: string | null;
  start: number | null;
  /** Observed end time. Estimated end times are never stored here. */
  end: number | null;
  originalText: string;
  cleanedText: string;
  kind: SegmentKind;
  provenance: Provenance;
}

export type PageKind = 'viewer' | 'embed' | 'unsupported';

export interface CaptionLanguage {
  /** Value to send back to Panopto when requesting this track. */
  value: string;
  label: string;
}

/** Recording metadata. Every field other than `title` may be unknown. */
export interface RecordingInfo {
  recordingId: string | null;
  title: string;
  durationSec: number | null;
  /** ISO date string of the recording, if known. */
  recordedAt: string | null;
  /** null = unknown (metadata could not be read). */
  hasCaptions: boolean | null;
  captionLanguages: CaptionLanguage[];
}

export type StopCode =
  | 'completed'
  | 'cancelled'
  | 'max-queries'
  | 'diminishing-returns'
  | 'auth-required'
  | 'access-denied'
  | 'rate-limited'
  | 'endpoint-unavailable'
  | 'server-error'
  | 'malformed-response'
  | 'network-error'
  | 'no-captions'
  | 'interrupted';

export interface StopReason {
  code: StopCode;
  message: string;
  at: string;
}

/** One request to a search endpoint (automated) or one captured search (manual). */
export interface QueryRecord {
  provider: ProviderId;
  query: string;
  at: string;
  status: 'ok' | 'error';
  /** Number of events of any type returned. */
  returnedEvents: number;
  /** Number of spoken-content events returned. */
  speechEvents: number;
  /** Segments that were new to the transcript (marginal contribution). */
  newSegments: number;
  /** Segments already present. */
  duplicateSegments: number;
  error?: string;
}

export interface DiscardCounts {
  ocr: number;
  other: number;
  malformed: number;
}

/** The complete, serializable state of one transcript reconstruction. */
export interface TranscriptDocument {
  schemaVersion: 1;
  recording: RecordingInfo | null;
  /** Origin of the Panopto site the data came from (kept local; never transmitted). */
  origin: string | null;
  segments: Segment[];
  queryLog: QueryRecord[];
  stopReason: StopReason | null;
  discarded: DiscardCounts;
  /** Segments received again after already being present. */
  duplicateCount: number;
  /** Same stable id received with different time or text; first occurrence kept. */
  idConflicts: number;
  /** Imported file names, in import order. */
  importedFiles: string[];
  nextSeq: number;
  createdAt: string;
  updatedAt: string;
}
