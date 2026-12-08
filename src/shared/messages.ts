import type { SearchJobOptions } from '../providers/searchProvider';
import type { PageKind, RecordingInfo, StopReason } from '../types/transcript';

/** Messages exchanged between the popup / viewer page and the content script. */

export type JobState = 'idle' | 'detecting' | 'captions' | 'searching' | 'capturing';

export interface JobStatus {
  state: JobState;
  progress: { done: number; total: number; currentQuery: string | null } | null;
  segments: number;
  queries: number;
  lastStop: StopReason | null;
  /** Whether a learned request template from a real Panopto search is available. */
  learnedTemplate: boolean;
  capturedSearches: number;
}

export interface PageState {
  kind: PageKind;
  recordingId: string | null;
  origin: string | null;
  reason?: string;
  embeddedRecordings: string[];
  recording: RecordingInfo | null;
  metadataError: string | null;
  storageKey: string | null;
  status: JobStatus;
}

export type Request =
  | { type: 'pte:state'; refreshMetadata?: boolean }
  | { type: 'pte:captions'; language: string }
  | { type: 'pte:search-start'; options: Partial<SearchJobOptions>; acknowledged: true }
  | { type: 'pte:capture-start'; channel: string }
  | { type: 'pte:capture-stop' }
  | { type: 'pte:cancel' }
  | { type: 'pte:reset' }
  | { type: 'pte:seek'; time: number };

export type Response = { ok: true; state: PageState } | { ok: false; error: string; state?: PageState };

/** Broadcast from the content script while a job runs (popup may or may not be open). */
export interface ProgressBroadcast {
  type: 'pte:progress';
  storageKey: string;
  status: JobStatus;
}
