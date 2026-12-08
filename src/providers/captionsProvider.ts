import { mergeSegments, setStopReason } from '../core/reconstruction';
import { parseCaptionsResponse, parseDeliveryInfo } from '../parsers/panopto';
import type { RecordingInfo, StopReason, TranscriptDocument } from '../types/transcript';
import { classifyResponse, classifyServerMessage, type HttpClient } from './http';

/**
 * Provider A — published captions (preferred).
 *
 * Uses the same requests the Panopto viewer makes to show captions:
 *   1. DeliveryInfo.aspx (metadata: title, duration, available caption languages)
 *   2. DeliveryInfo.aspx with getCaptions=true for the chosen language
 * At most two requests per user action. No retries.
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
}

/** Retrieve one caption track and merge it into the document. */
export async function acquireCaptions(
  http: HttpClient,
  doc: TranscriptDocument,
  recordingId: string,
  language: string,
  signal?: AbortSignal,
  now: () => Date = () => new Date(),
): Promise<CaptionJobResult> {
  const finish = (code: StopReason['code'], message: string, added = 0): CaptionJobResult => {
    setStopReason(doc, code, message, now());
    return { stop: doc.stopReason!, added };
  };
  let response;
  try {
    response = await http.postForm(
      DELIVERY_INFO_PATH,
      { deliveryId: recordingId, getCaptions: 'true', language, responseType: 'json' },
      signal,
    );
  } catch (error) {
    if (signal?.aborted) return finish('cancelled', 'Cancelled before captions were received.');
    return finish('network-error', `Network error: ${(error as Error).message}`);
  }
  const classified = classifyResponse(response);
  if (classified.kind !== 'ok') return finish(classified.kind, classified.message);
  const parsed = parseCaptionsResponse(classified.bodyText);
  if (!parsed.ok) {
    if (parsed.serverMessage) {
      const c = classifyServerMessage(parsed.serverMessage);
      return finish(c.kind, c.message);
    }
    return finish('malformed-response', `Caption response could not be read: ${parsed.error}`);
  }
  if (parsed.segments.length === 0) return finish('no-captions', 'The caption track is empty.');
  const merged = mergeSegments(doc, parsed.segments, { provider: 'captions', language, now: now() });
  doc.discarded.malformed += parsed.malformed;
  return finish('completed', `Retrieved ${parsed.segments.length} caption segments (${merged.added} new).`, merged.added);
}
