import { logQuery, mergeSegments, setStopReason } from '../core/reconstruction';
import { parseSearchResponse } from '../parsers/panopto';
import type { ProviderId, QueryRecord, StopReason, TranscriptDocument } from '../types/transcript';
import { classifyResponse, classifyServerMessage, type HttpClient } from './http';

/**
 * Provider B — search-based reconstruction.
 *
 * Two modes share the same parsing and merging code:
 *  - Capture (default): the user types searches into Panopto's own search box; responses that the
 *    Panopto page itself receives are recorded. The extension sends no requests of its own.
 *  - Automated (opt-in, off by default): the extension issues a short, bounded list of queries,
 *    sequentially, with a delay, and stops at the first sign of trouble.
 */

export const SEARCH_PATH = '/Panopto/Pages/Viewer/Search/Results.aspx';

/**
 * Form fields observed in Panopto's own viewer search request (also documented in the Panopto Plus
 * source). `{id}` and `{query}` are substituted. If the user has performed a search in capture mode,
 * the fields of that real request are used instead (see `learnTemplate`).
 */
export const DEFAULT_SEARCH_TEMPLATE: Record<string, string> = {
  id: '{id}',
  type: '',
  query: '{query}',
  notesUser: '',
  channelName: '',
  refreshAuthCookie: 'true',
  deliveryRelative: 'true',
  responseType: 'json',
};

/**
 * Starting vocabulary: an empty query (which some deployments answer with all indexed transcript
 * events) followed by very frequent English words, so each query is likely to hit many spoken
 * segments. Bounded and short by design; this is not dictionary enumeration.
 */
export const DEFAULT_QUERIES: readonly string[] = [
  '', 'the', 'and', 'to', 'of', 'a', 'that', 'is', 'in', 'it', 'you', 'so', 'we', 'this', 'i',
  'what', 'be', 'for', 'on', 'with', 'have', 'are', 'not', 'can', 'if', 'one', 'or', 'do', 'right', 'okay',
];

export const LIMITS = {
  /** Never send requests faster than this, whatever the user configures. */
  minDelayMs: 1000,
  defaultDelayMs: 2000,
  maxDelayMs: 30000,
  /** Hard ceiling on queries in one automated job. */
  hardMaxQueries: 60,
  defaultMaxQueries: 30,
  defaultStopAfterZeroNew: 8,
} as const;

export interface SearchJobOptions {
  queries: string[];
  delayMs: number;
  maxQueries: number;
  /** Stop after this many consecutive queries add nothing new (0 disables). */
  stopAfterZeroNew: number;
}

/** Clamp user-supplied options to the safe limits above and remove duplicate queries. */
export function sanitizeOptions(input: Partial<SearchJobOptions>): SearchJobOptions {
  const seen = new Set<string>();
  const queries = (input.queries ?? [...DEFAULT_QUERIES])
    .map((q) => q.trim().slice(0, 100))
    .filter((q) => (seen.has(q.toLowerCase()) ? false : (seen.add(q.toLowerCase()), true)));
  const clamp = (v: number | undefined, lo: number, hi: number, d: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d;
  return {
    queries,
    delayMs: clamp(input.delayMs, LIMITS.minDelayMs, LIMITS.maxDelayMs, LIMITS.defaultDelayMs),
    maxQueries: clamp(input.maxQueries, 1, LIMITS.hardMaxQueries, LIMITS.defaultMaxQueries),
    stopAfterZeroNew: clamp(input.stopAfterZeroNew, 0, LIMITS.hardMaxQueries, LIMITS.defaultStopAfterZeroNew),
  };
}

export interface SearchTemplate {
  path: string;
  fields: Record<string, string>;
  learned: boolean;
}

export function defaultTemplate(): SearchTemplate {
  return { path: SEARCH_PATH, fields: { ...DEFAULT_SEARCH_TEMPLATE }, learned: false };
}

/**
 * Derive a request template from a search the Panopto page performed itself. Returns null unless the
 * request is a same-site search for this recording with a `query` field.
 */
export function learnTemplate(url: string, body: string, origin: string, recordingId: string): SearchTemplate | null {
  let parsedUrl: URL;
  let params: URLSearchParams;
  try {
    parsedUrl = new URL(url, origin);
    params = new URLSearchParams(body);
  } catch {
    return null;
  }
  if (parsedUrl.origin !== origin || !/\/Search\/Results\.aspx$/i.test(parsedUrl.pathname)) return null;
  if (!params.has('query')) return null;
  const id = params.get('id') ?? params.get('deliveryId');
  if (!id || id.toLowerCase() !== recordingId.toLowerCase()) return null;
  const fields: Record<string, string> = {};
  for (const [key, value] of params) fields[key] = value;
  fields.query = '{query}';
  if ('id' in fields) fields.id = '{id}';
  if ('deliveryId' in fields) fields.deliveryId = '{id}';
  return { path: parsedUrl.pathname, fields, learned: true };
}

export function buildSearchFields(template: SearchTemplate, recordingId: string, query: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(template.fields)) {
    out[key] = value === '{id}' ? recordingId : value === '{query}' ? query : value;
  }
  return out;
}

export type IngestResult =
  | { ok: true; record: QueryRecord }
  | { ok: false; record: QueryRecord; code: Exclude<StopReason['code'], 'completed'>; message: string };

/** Parse one search response body and merge it. Shared by capture mode, automated mode and tests. */
export function ingestSearchResponse(doc: TranscriptDocument, provider: ProviderId, query: string, bodyText: string, now: Date): IngestResult {
  const parsed = parseSearchResponse(bodyText);
  if (!parsed.ok) {
    const c = parsed.serverMessage ? classifyServerMessage(parsed.serverMessage) : { kind: 'malformed-response' as const, message: parsed.error };
    const record: QueryRecord = { provider, query, at: now.toISOString(), status: 'error', returnedEvents: 0, speechEvents: 0, newSegments: 0, duplicateSegments: 0, error: c.message };
    logQuery(doc, record);
    return { ok: false, record, code: c.kind, message: c.message };
  }
  const merged = mergeSegments(doc, parsed.segments, { provider, query, now });
  doc.discarded.malformed += parsed.malformed;
  const record: QueryRecord = {
    provider,
    query,
    at: now.toISOString(),
    status: 'ok',
    returnedEvents: parsed.events,
    speechEvents: parsed.segments.filter((s) => s.kind === 'speech').length,
    newSegments: merged.added,
    duplicateSegments: merged.duplicates,
  };
  logQuery(doc, record);
  return { ok: true, record };
}

export interface SearchJobProgress {
  done: number;
  total: number;
  currentQuery: string | null;
  segments: number;
  lastRecord: QueryRecord | null;
}

export interface SearchJobDeps {
  http: HttpClient;
  doc: TranscriptDocument;
  recordingId: string;
  template: SearchTemplate;
  options: SearchJobOptions;
  signal: AbortSignal;
  /** Called after every query; the caller persists the document here (partial-result preservation). */
  onProgress: (progress: SearchJobProgress) => void | Promise<void>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => Date;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Run an automated search job. Sequential, delayed, bounded; stops on the first error of any kind.
 * Queries already present in the document's log as successful are skipped, so a job can be resumed.
 */
export async function runSearchJob(deps: SearchJobDeps): Promise<StopReason> {
  const { http, doc, recordingId, template, options, signal, onProgress } = deps;
  const sleep = deps.sleep ?? abortableSleep;
  const now = deps.now ?? (() => new Date());
  const alreadyDone = new Set(doc.queryLog.filter((q) => q.status === 'ok' && q.provider === 'search-auto').map((q) => q.query.toLowerCase()));
  const pending = options.queries.filter((q) => !alreadyDone.has(q.toLowerCase())).slice(0, options.maxQueries);
  const stop = (code: StopReason['code'], message: string): StopReason => {
    setStopReason(doc, code, message, now());
    return doc.stopReason!;
  };

  let zeroStreak = 0;
  for (let i = 0; i < pending.length; i += 1) {
    const query = pending[i]!;
    if (signal.aborted) return stop('cancelled', `Cancelled after ${i} of ${pending.length} queries.`);
    if (i > 0) {
      await sleep(options.delayMs, signal);
      if (signal.aborted) return stop('cancelled', `Cancelled after ${i} of ${pending.length} queries.`);
    }
    await onProgress({ done: i, total: pending.length, currentQuery: query, segments: doc.segments.length, lastRecord: null });

    let response;
    try {
      response = await http.postForm(template.path, buildSearchFields(template, recordingId, query), signal);
    } catch (error) {
      if (signal.aborted) return stop('cancelled', `Cancelled after ${i} of ${pending.length} queries.`);
      const message = `Network error: ${(error as Error).message}`;
      logQuery(doc, { provider: 'search-auto', query, at: now().toISOString(), status: 'error', returnedEvents: 0, speechEvents: 0, newSegments: 0, duplicateSegments: 0, error: message });
      await onProgress({ done: i + 1, total: pending.length, currentQuery: null, segments: doc.segments.length, lastRecord: doc.queryLog.at(-1) ?? null });
      return stop('network-error', message);
    }

    const classified = classifyResponse(response);
    if (classified.kind !== 'ok') {
      logQuery(doc, { provider: 'search-auto', query, at: now().toISOString(), status: 'error', returnedEvents: 0, speechEvents: 0, newSegments: 0, duplicateSegments: 0, error: classified.message });
      await onProgress({ done: i + 1, total: pending.length, currentQuery: null, segments: doc.segments.length, lastRecord: doc.queryLog.at(-1) ?? null });
      return stop(classified.kind, classified.message);
    }

    const ingested = ingestSearchResponse(doc, 'search-auto', query, classified.bodyText, now());
    await onProgress({ done: i + 1, total: pending.length, currentQuery: null, segments: doc.segments.length, lastRecord: ingested.record });
    if (!ingested.ok) return stop(ingested.code, ingested.message);

    zeroStreak = ingested.record.newSegments === 0 ? zeroStreak + 1 : 0;
    if (options.stopAfterZeroNew > 0 && zeroStreak >= options.stopAfterZeroNew && i < pending.length - 1) {
      return stop(
        'diminishing-returns',
        `Stopped after ${zeroStreak} consecutive queries added no new segments. This does not prove the transcript is complete.`,
      );
    }
  }

  const reachedCap = options.queries.filter((q) => !alreadyDone.has(q.toLowerCase())).length > options.maxQueries;
  return reachedCap
    ? stop('max-queries', `Reached the limit of ${options.maxQueries} queries.`)
    : stop('completed', `Finished all ${pending.length} queries.`);
}
