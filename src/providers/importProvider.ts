import { mergeSegments } from '../core/reconstruction';
import { parseCaptionsResponse, parseSearchResponse } from '../parsers/panopto';
import { parseSrt, parseTxt, parseVtt } from '../parsers/subtitles';
import type { QueryRecord, RecordingInfo, SegmentInput, TranscriptDocument } from '../types/transcript';

/**
 * Provider C — local import. Works entirely offline on files the user selects.
 *
 * Supported inputs:
 *  - Panopto search responses (`{ Events: [...] }`), or an array of them
 *  - Browser HAR files containing `Results.aspx` responses (DevTools → Network → "Save all as HAR")
 *  - Panopto caption responses (`[{ Caption, Time }]`)
 *  - JSON exported by this extension
 *  - SRT, WebVTT, TXT
 */

export type ImportFormat = 'panopto-search' | 'har' | 'panopto-captions' | 'extension-json' | 'srt' | 'vtt' | 'txt';

/** A batch of segments found in one file (a HAR file can yield one batch per captured search). */
export interface ImportBatch {
  segments: SegmentInput[];
  query?: string;
  returnedEvents?: number;
}

export interface ParsedImport {
  ok: true;
  format: ImportFormat;
  batches: ImportBatch[];
  malformed: number;
  warnings: string[];
  recording?: RecordingInfo | null;
}

export type ImportParseResult = ParsedImport | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function extensionOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1]!.toLowerCase() : '';
}

function queryFromForm(body: unknown): string | undefined {
  if (typeof body !== 'string') return undefined;
  try {
    const value = new URLSearchParams(body).get('query');
    return value ?? undefined;
  } catch {
    return undefined;
  }
}

function parseHar(har: Record<string, unknown>): ParsedImport | { ok: false; error: string } {
  const log = isObject(har.log) ? har.log : null;
  const entries = log && Array.isArray(log.entries) ? log.entries : [];
  const batches: ImportBatch[] = [];
  let malformed = 0;
  for (const entry of entries) {
    if (!isObject(entry) || !isObject(entry.request) || !isObject(entry.response)) continue;
    const url = typeof entry.request.url === 'string' ? entry.request.url : '';
    if (!/\/Viewer\/Search\/Results\.aspx/i.test(url)) continue;
    const content = isObject(entry.response.content) ? entry.response.content : null;
    let text = content && typeof content.text === 'string' ? content.text : '';
    if (content && content.encoding === 'base64' && text) {
      try {
        text = atob(text);
      } catch {
        malformed += 1;
        continue;
      }
    }
    const parsed = parseSearchResponse(text);
    if (!parsed.ok) {
      malformed += 1;
      continue;
    }
    const postData = isObject(entry.request.postData) ? entry.request.postData : null;
    const query = queryFromForm(postData?.text) ?? (() => {
      try {
        return new URL(url).searchParams.get('query') ?? undefined;
      } catch {
        return undefined;
      }
    })();
    malformed += parsed.malformed;
    batches.push({ segments: parsed.segments, returnedEvents: parsed.events, ...(query !== undefined ? { query } : {}) });
  }
  if (batches.length === 0) return { ok: false, error: 'The HAR file contains no Panopto search responses (Results.aspx).' };
  return { ok: true, format: 'har', batches, malformed, warnings: [] };
}

function parseExtensionJson(value: Record<string, unknown>): ParsedImport | { ok: false; error: string } {
  const segments = Array.isArray(value.segments) ? value.segments : [];
  const out: SegmentInput[] = [];
  let malformed = 0;
  for (const s of segments) {
    if (!isObject(s)) {
      malformed += 1;
      continue;
    }
    const start = typeof s.start === 'number' ? s.start : null;
    const observedEnd = typeof s.end === 'number' && s.endIsEstimated !== true ? s.end : null;
    const text = typeof s.originalText === 'string' ? s.originalText : typeof s.text === 'string' ? s.text : null;
    if (text === null) {
      malformed += 1;
      continue;
    }
    out.push({
      id: typeof s.segmentId === 'string' ? s.segmentId : null,
      start,
      end: observedEnd,
      text,
      kind: 'speech',
      ...(typeof s.rawType === 'string' ? { rawType: s.rawType } : {}),
    });
  }
  const recording = isObject(value.recording) ? (value.recording as unknown as RecordingInfo) : null;
  return { ok: true, format: 'extension-json', batches: [{ segments: out }], malformed, warnings: [], recording };
}

function parseJsonImport(text: string): ImportParseResult {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' };
  }
  if (isObject(value) && value.schema === 'panopto-transcript-extractor/transcript') return parseExtensionJson(value);
  if (isObject(value) && isObject(value.log) && Array.isArray(value.log.entries)) return parseHar(value);
  const responses = Array.isArray(value) && value.every((v) => isObject(v) && Array.isArray(v.Events)) ? value : isObject(value) && Array.isArray(value.Events) ? [value] : null;
  if (responses && responses.length) {
    const batches: ImportBatch[] = [];
    let malformed = 0;
    for (const response of responses) {
      const parsed = parseSearchResponse(response);
      if (!parsed.ok) return { ok: false, error: parsed.serverMessage ? `${parsed.error} (${parsed.serverMessage})` : parsed.error };
      malformed += parsed.malformed;
      batches.push({ segments: parsed.segments, returnedEvents: parsed.events });
    }
    return { ok: true, format: 'panopto-search', batches, malformed, warnings: [] };
  }
  const captions = parseCaptionsResponse(value);
  if (captions.ok && captions.segments.length) {
    return { ok: true, format: 'panopto-captions', batches: [{ segments: captions.segments }], malformed: captions.malformed, warnings: [] };
  }
  return { ok: false, error: 'Unrecognized JSON. Expected a Panopto search response, caption response, HAR file, or an export from this extension.' };
}

/** Detect the format of one file and parse it. Never throws. */
export function parseImportFile(name: string, text: string): ImportParseResult {
  const ext = extensionOf(name);
  const trimmed = text.replace(/^﻿/, '').trimStart();
  if (!trimmed) return { ok: false, error: 'The file is empty.' };
  if (ext === 'json' || ext === 'har' || trimmed.startsWith('{') || trimmed.startsWith('[')) return parseJsonImport(trimmed);
  if (ext === 'vtt' || trimmed.startsWith('WEBVTT')) {
    const r = parseVtt(trimmed);
    return { ok: true, format: 'vtt', batches: [{ segments: r.segments }], malformed: r.malformed, warnings: r.warnings };
  }
  if (ext === 'srt' || /^\d+\s*\n\s*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->/.test(trimmed.replace(/\r/g, ''))) {
    const r = parseSrt(trimmed);
    return { ok: true, format: 'srt', batches: [{ segments: r.segments }], malformed: r.malformed, warnings: r.warnings };
  }
  const r = parseTxt(trimmed);
  return { ok: true, format: 'txt', batches: [{ segments: r.segments }], malformed: r.malformed, warnings: r.warnings };
}

export interface ImportSummary {
  file: string;
  format: ImportFormat | null;
  added: number;
  duplicates: number;
  malformed: number;
  warnings: string[];
  error?: string;
}

/** Parse a file and merge it into the document. Search batches are logged as queries. */
export function importIntoDocument(doc: TranscriptDocument, name: string, text: string, now = new Date()): ImportSummary {
  const parsed = parseImportFile(name, text);
  if (!parsed.ok) return { file: name, format: null, added: 0, duplicates: 0, malformed: 0, warnings: [], error: parsed.error };
  let added = 0;
  let duplicates = 0;
  let malformed = parsed.malformed;
  const isSearch = parsed.format === 'panopto-search' || parsed.format === 'har';
  for (const batch of parsed.batches) {
    const result = mergeSegments(doc, batch.segments, {
      provider: 'import',
      file: name,
      now,
      ...(isSearch ? { query: batch.query ?? `(imported: ${name})` } : {}),
    });
    added += result.added;
    duplicates += result.duplicates;
    malformed += result.discarded.malformed;
    if (isSearch) {
      const record: QueryRecord = {
        provider: 'import',
        query: batch.query ?? `(imported: ${name})`,
        at: now.toISOString(),
        status: 'ok',
        returnedEvents: batch.returnedEvents ?? batch.segments.length,
        speechEvents: batch.segments.filter((s) => s.kind === 'speech').length,
        newSegments: result.added,
        duplicateSegments: result.duplicates,
      };
      doc.queryLog.push(record);
    }
  }
  // The parser-level malformed count was not passed through mergeSegments; record it once.
  doc.discarded.malformed += parsed.malformed;
  if (!doc.recording && parsed.recording) doc.recording = parsed.recording;
  doc.importedFiles.push(name);
  return { file: name, format: parsed.format, added, duplicates, malformed, warnings: parsed.warnings };
}
