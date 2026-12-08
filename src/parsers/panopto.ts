import type { CaptionLanguage, RecordingInfo, SegmentInput, SegmentKind } from '../types/transcript';

/**
 * Parsers for Panopto web-viewer responses.
 *
 * These endpoints are undocumented and may differ between deployments and versions, so every parser
 * is lenient about shape: unknown or missing fields lead to "unknown" values or counted malformed
 * items, never exceptions.
 */

export type ParseFailure = { ok: false; error: string; serverMessage?: string };

function parseMaybeJson(raw: unknown): { ok: true; value: unknown } | ParseFailure {
  if (typeof raw !== 'string') return { ok: true, value: raw };
  const text = raw.trim();
  if (!text) return { ok: false, error: 'Empty response body.' };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, error: text.startsWith('<') ? 'Received HTML instead of JSON.' : 'Response is not valid JSON.' };
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function finiteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function stringOrNull(v: unknown): string | null {
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * Classify a Panopto search event type.
 * `MachineTranscript` is speech recognition output. Caption-like types are spoken content too.
 * OCR / slide / screen text and user notes are excluded from the spoken transcript.
 */
export function classifyEventType(type: unknown): SegmentKind {
  if (typeof type !== 'string') return 'other';
  const t = type.toLowerCase();
  if (t === 'machinetranscript' || t.includes('transcript') || t.includes('caption')) return 'speech';
  if (t.includes('ocr') || t.includes('slide') || t.includes('screen') || t.includes('powerpoint') || t.includes('ppt') || t.includes('objectvideo')) {
    return 'ocr';
  }
  return 'other';
}

export interface SearchParseResult {
  ok: true;
  events: number;
  segments: SegmentInput[];
  /** Events that were not usable (missing text/time) — counted, not thrown. */
  malformed: number;
}

/** Parse a `Viewer/Search/Results.aspx` JSON response. */
export function parseSearchResponse(raw: unknown): SearchParseResult | ParseFailure {
  const parsed = parseMaybeJson(raw);
  if (!parsed.ok) return parsed;
  const body = parsed.value;
  if (!isObject(body)) return { ok: false, error: 'Unexpected response shape (not an object).' };
  if (body.Error === true) {
    const message = typeof body.ErrorMessage === 'string' ? body.ErrorMessage : undefined;
    return { ok: false, error: 'The server reported an error.', ...(message ? { serverMessage: message } : {}) };
  }
  if (!Array.isArray(body.Events)) return { ok: false, error: 'Unexpected response shape (no Events array).' };

  const segments: SegmentInput[] = [];
  let malformed = 0;
  for (const event of body.Events) {
    if (!isObject(event)) {
      malformed += 1;
      continue;
    }
    const kind = classifyEventType(event.EventTargetType);
    const time = finiteNumber(event.Time);
    const text = typeof event.Data === 'string' ? event.Data : typeof event.Caption === 'string' ? event.Caption : null;
    if (kind === 'speech' && (time === null || text === null || text.trim() === '')) {
      malformed += 1;
      continue;
    }
    segments.push({
      id: stringOrNull(event.PublicId) ?? stringOrNull(event.ID),
      start: time,
      end: null,
      text: text ?? '',
      kind,
      ...(typeof event.EventTargetType === 'string' ? { rawType: event.EventTargetType } : {}),
    });
  }
  return { ok: true, events: body.Events.length, segments, malformed };
}

/** Parse ASP.NET `/Date(1700000000000)/`, ISO strings, or epoch numbers. */
export function parsePanoptoDate(v: unknown): string | null {
  if (typeof v === 'string') {
    const ms = /\/Date\((-?\d+)(?:[+-]\d{4})?\)\//.exec(v);
    if (ms) return new Date(Number(ms[1])).toISOString();
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 1e11) return new Date(v).toISOString();
  return null;
}

function captionLanguages(list: unknown): CaptionLanguage[] {
  if (!Array.isArray(list)) return [];
  const out: CaptionLanguage[] = [];
  for (const item of list) {
    if (typeof item === 'number' || typeof item === 'string') {
      out.push({ value: String(item), label: typeof item === 'string' ? item : `Language ${item}` });
    } else if (isObject(item)) {
      const value = stringOrNull(item.Language) ?? stringOrNull(item.LanguageId) ?? stringOrNull(item.Id);
      if (value === null) continue;
      const name = stringOrNull(item.LanguageName) ?? stringOrNull(item.DisplayName) ?? stringOrNull(item.Name);
      out.push({ value, label: name ?? `Language ${value}` });
    }
  }
  return out;
}

export interface DeliveryInfoResult {
  ok: true;
  recording: RecordingInfo;
}

/** Parse a `Viewer/DeliveryInfo.aspx` metadata response. */
export function parseDeliveryInfo(raw: unknown, recordingId: string | null): DeliveryInfoResult | ParseFailure {
  const parsed = parseMaybeJson(raw);
  if (!parsed.ok) return parsed;
  const body = parsed.value;
  if (!isObject(body)) return { ok: false, error: 'Unexpected response shape (not an object).' };
  if (body.ErrorCode !== undefined && body.ErrorCode !== null && body.ErrorCode !== 0 && !isObject(body.Delivery)) {
    const message = typeof body.ErrorMessage === 'string' ? body.ErrorMessage : undefined;
    return { ok: false, error: 'The server reported an error.', ...(message ? { serverMessage: message } : {}) };
  }
  const delivery = isObject(body.Delivery) ? body.Delivery : body;
  const languages = captionLanguages(delivery.AvailableCaptions ?? body.AvailableCaptions);
  const hasCaptionsFlag = typeof delivery.HasCaptions === 'boolean' ? delivery.HasCaptions : null;
  const durationRaw = finiteNumber(delivery.Duration);
  const title =
    stringOrNull(delivery.SessionName) ?? stringOrNull(body.SessionName) ?? stringOrNull(delivery.Name) ?? 'Untitled recording';
  const recordedAt =
    parsePanoptoDate(delivery.SessionStartTime) ??
    parsePanoptoDate(delivery.StartTime) ??
    parsePanoptoDate(body.SessionStartTime) ??
    parsePanoptoDate(delivery.CreationTime);
  return {
    ok: true,
    recording: {
      recordingId,
      title,
      durationSec: durationRaw !== null && durationRaw > 0 ? durationRaw : null,
      recordedAt,
      hasCaptions: languages.length > 0 ? true : hasCaptionsFlag,
      captionLanguages: languages,
    },
  };
}

export interface CaptionsParseResult {
  ok: true;
  segments: SegmentInput[];
  malformed: number;
}

/**
 * Parse a caption-track response (`DeliveryInfo.aspx?getCaptions=true`): an array of
 * `{ Caption, Time, ... }` items, or an object wrapping such an array.
 */
export function parseCaptionsResponse(raw: unknown): CaptionsParseResult | ParseFailure {
  const parsed = parseMaybeJson(raw);
  if (!parsed.ok) return parsed;
  let list: unknown = parsed.value;
  if (isObject(list)) {
    const container = isObject(list.Delivery) ? list.Delivery : list;
    list = container.Captions ?? container.Timestamps ?? container.Events ?? null;
  }
  if (!Array.isArray(list)) return { ok: false, error: 'Unexpected caption response shape.' };

  const segments: SegmentInput[] = [];
  let malformed = 0;
  for (const item of list) {
    if (!isObject(item)) {
      malformed += 1;
      continue;
    }
    const text = typeof item.Caption === 'string' ? item.Caption : typeof item.Data === 'string' ? item.Data : typeof item.Text === 'string' ? item.Text : null;
    const start = finiteNumber(item.Time) ?? finiteNumber(item.StartTime) ?? finiteNumber(item.Start);
    if (text === null || text.trim() === '' || start === null) {
      malformed += 1;
      continue;
    }
    const duration = finiteNumber(item.CaptionDuration) ?? finiteNumber(item.Duration);
    const explicitEnd = finiteNumber(item.EndTime) ?? finiteNumber(item.End);
    const end = explicitEnd ?? (duration !== null && duration > 0 ? Math.round((start + duration) * 1000) / 1000 : null);
    segments.push({
      id: stringOrNull(item.PublicId) ?? stringOrNull(item.ID),
      start,
      end,
      text,
      kind: 'speech',
      rawType: typeof item.EventTargetType === 'string' ? item.EventTargetType : 'Caption',
    });
  }
  return { ok: true, segments, malformed };
}
