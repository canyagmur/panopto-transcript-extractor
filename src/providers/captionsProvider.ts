import { mergeSegments, setStopReason } from '../core/reconstruction';
import { parseCaptionsResponse, parseDeliveryInfo } from '../parsers/panopto';
import { parseSrt } from '../parsers/subtitles';
import type { RecordingInfo, SegmentInput, StopReason, TranscriptDocument } from '../types/transcript';
import { classifyResponse, classifyServerMessage, type HttpClient } from './http';

/**
 * Provider A — published captions (preferred).
 *
 * Uses the same requests the Panopto viewer makes to show captions:
 *   1. DeliveryInfo.aspx (metadata: title, duration, available caption languages)
 *   2. DeliveryInfo.aspx with getCaptions=true for the chosen language
 *   3. Only if (2) is unreadable, empty or unavailable: GenerateSRT.ashx, the handler behind the
 *      viewer's "Download captions" link
 * At most three requests per user action (one metadata, at most two caption). No retries.
 */

export const DELIVERY_INFO_PATH = '/Panopto/Pages/Viewer/DeliveryInfo.aspx';

export type MetadataResult = { ok: true; recording: RecordingInfo } | { ok: false; code: StopReason['code']; message: string };

export async function fetchRecordingMetadata(http: HttpClient, recordingId: string, signal?: AbortSignal): Promise<MetadataResult> {
  let response;
  try {
    response = await http.postForm(
      DELIVERY_INFO_PATH,
      { deliveryId: recordingId, invocationId: '', isLiveNotes: 'false', refreshAuthCookie: 'true', isActiveBroadcast: 'false', isEditing: 'false', isKollectiveAgentInstalled: 'false', isEmbed: 'false', responseType: 'json' },
      signal,
    );
  } catch (error) {
    if (signal?.aborted) return { ok: false, code: 'cancelled', message: 'Cancelled.' };
    return { ok: false, code: 'network-error', message: `Network error: ${(error as Error).message}` };
  }
  const classified = classifyResponse(response);
  if (classified.kind !== 'ok') return { ok: false, code: classified.kind, message: classified.message };
  const parsed = parseDeliveryInfo(classified.bodyText, recordingId);
  if (!parsed.ok) {
    if (parsed.serverMessage) {
      const c = classifyServerMessage(parsed.serverMessage);
      return { ok: false, code: c.kind, message: c.message };
    }
    return { ok: false, code: 'malformed-response', message: parsed.error };
  }
  return parsed;
}

export interface CaptionJobResult {
  stop: StopReason;
  added: number;
  /** Which interface supplied the captions, if any. */
  via: 'delivery-info' | 'generate-srt' | null;
}

/**
 * The handler behind the viewer's "Download captions" link. Used only as a fallback when the
 * DeliveryInfo caption request answers with an unreadable, empty or unavailable result, never after a
 * sign-in, access or rate-limit refusal.
 */
export const GENERATE_SRT_PATH = '/Panopto/Pages/Transcription/GenerateSRT.ashx';

type Attempt = { ok: true; segments: SegmentInput[]; malformed: number } | { ok: false; code: StopReason['code']; message: string };

/** Failures after which trying the download-captions handler is reasonable. */
const FALLBACK_CODES = new Set<StopReason['code']>(['malformed-response', 'endpoint-unavailable', 'no-captions']);

async function viaDeliveryInfo(http: HttpClient, recordingId: string, language: string, signal?: AbortSignal): Promise<Attempt> {
  let response;
  try {
    response = await http.postForm(DELIVERY_INFO_PATH, { deliveryId: recordingId, getCaptions: 'true', language, responseType: 'json' }, signal);
  } catch (error) {
    if (signal?.aborted) return { ok: false, code: 'cancelled', message: 'Cancelled before captions were received.' };
    return { ok: false, code: 'network-error', message: `Network error: ${(error as Error).message}` };
  }
  const classified = classifyResponse(response);
  if (classified.kind !== 'ok') return { ok: false, code: classified.kind, message: classified.message };
  const parsed = parseCaptionsResponse(classified.bodyText);
  if (!parsed.ok) {
    if (parsed.serverMessage) {
      const c = classifyServerMessage(parsed.serverMessage);
      return { ok: false, code: c.kind, message: c.message };
    }
    return { ok: false, code: 'malformed-response', message: `Caption response could not be read: ${parsed.error}` };
  }
  if (parsed.segments.length === 0) return { ok: false, code: 'no-captions', message: 'The caption track is empty.' };
  return { ok: true, segments: parsed.segments, malformed: parsed.malformed };
}

async function viaGenerateSrt(http: HttpClient, recordingId: string, language: string, signal?: AbortSignal): Promise<Attempt> {
  let response;
  try {
    response = await http.get(GENERATE_SRT_PATH, { id: recordingId, language }, signal);
  } catch (error) {
    if (signal?.aborted) return { ok: false, code: 'cancelled', message: 'Cancelled before captions were received.' };
    return { ok: false, code: 'network-error', message: `Network error: ${(error as Error).message}` };
  }
  const classified = classifyResponse(response);
  if (classified.kind !== 'ok') return { ok: false, code: classified.kind, message: classified.message };
  const parsed = parseSrt(classified.bodyText);
  if (parsed.segments.length === 0) {
    return classified.bodyText.trim()
      ? { ok: false, code: 'malformed-response', message: 'The caption download could not be read as SRT.' }
      : { ok: false, code: 'no-captions', message: 'The caption download is empty.' };
  }
  return { ok: true, segments: parsed.segments, malformed: parsed.malformed };
}

/**
 * Retrieve one caption track and merge it into the document. At most two requests: DeliveryInfo,
 * then (only for unreadable/empty/unavailable results) the download-captions handler.
 */
export async function acquireCaptions(
  http: HttpClient,
  doc: TranscriptDocument,
  recordingId: string,
  language: string,
  signal?: AbortSignal,
  now: () => Date = () => new Date(),
): Promise<CaptionJobResult> {
  const finish = (code: StopReason['code'], message: string, added = 0, via: CaptionJobResult['via'] = null): CaptionJobResult => {
    setStopReason(doc, code, message, now());
    return { stop: doc.stopReason!, added, via };
  };
  let attempt = await viaDeliveryInfo(http, recordingId, language, signal);
  let via: CaptionJobResult['via'] = 'delivery-info';
  if (!attempt.ok && FALLBACK_CODES.has(attempt.code) && !signal?.aborted) {
    const first = attempt;
    attempt = await viaGenerateSrt(http, recordingId, language, signal);
    via = 'generate-srt';
    if (!attempt.ok && FALLBACK_CODES.has(attempt.code)) {
      return finish(first.code, `${first.message} The caption download link did not work either (${attempt.message})`);
    }
  }
  if (!attempt.ok) return finish(attempt.code, attempt.message);
  const merged = mergeSegments(doc, attempt.segments, { provider: 'captions', language, now: now() });
  doc.discarded.malformed += attempt.malformed;
  const source = via === 'generate-srt' ? ' via the caption download link' : '';
  return finish('completed', `Retrieved ${attempt.segments.length} caption segments${source} (${merged.added} new).`, merged.added, via);
}
