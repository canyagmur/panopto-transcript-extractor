import { createDocument, setRecording, setStopReason } from '../core/reconstruction';
import { acquireCaptions, fetchRecordingMetadata } from '../providers/captionsProvider';
import { createPageHttpClient } from '../providers/http';
import {
  defaultTemplate,
  ingestSearchResponse,
  learnTemplate,
  runSearchJob,
  sanitizeOptions,
  type SearchTemplate,
} from '../providers/searchProvider';
import type { JobStatus, PageState, ProgressBroadcast, Request, Response } from '../shared/messages';
import { loadDocument, removeDocument, saveDocument, storageKeyFor } from '../shared/storage';
import type { RecordingInfo, TranscriptDocument } from '../types/transcript';
import { detectFromUrl, findEmbeddedRecordings } from './detect';

/**
 * Content script. Injected into the active tab only when the user opens the popup (activeTab).
 * Jobs run here, inside the page, so closing the popup does not stop them and requests use the
 * page's own origin and session. State is saved to chrome.storage.session after every step.
 */

type ContentWindow = Window & { __pteContentLoaded?: boolean };

const RUNNING_STATES = new Set(['captions', 'searching']);

function main(): void {
  const w = window as ContentWindow;
  if (w.__pteContentLoaded) return;
  w.__pteContentLoaded = true;

  const detection = detectFromUrl(window.location.href);
  const storageKey = detection.recordingId && detection.origin ? storageKeyFor(detection.origin, detection.recordingId) : null;
  const http = detection.origin ? createPageHttpClient(detection.origin) : null;

  let doc: TranscriptDocument | null = null;
  let recording: RecordingInfo | null = null;
  let metadataError: string | null = null;
  let metadataLoaded = false;
  let template: SearchTemplate = defaultTemplate();
  let abort: AbortController | null = null;
  let captureChannel: string | null = null;
  let capturedSearches = 0;
  const status: JobStatus = { state: 'idle', progress: null, segments: 0, queries: 0, lastStop: null, learnedTemplate: false, capturedSearches: 0 };

  function domTitle(): string {
    const el = document.querySelector('#deliveryTitle, .viewer-title, [data-testid="session-title"]');
    const text = el?.textContent?.trim() || document.title.replace(/\s*[-|]\s*Panopto.*$/i, '').trim();
    return text || 'Untitled recording';
  }

  async function ensureDocument(): Promise<TranscriptDocument> {
    if (doc) return doc;
    const stored = storageKey ? await loadDocument(storageKey) : null;
    doc = stored ?? createDocument();
    if (stored && RUNNING_STATES.has(String((stored as TranscriptDocument & { _state?: string })._state))) {
      setStopReason(doc, 'interrupted', 'The previous job was interrupted (page reloaded or closed). Partial results were kept.');
    }
    status.segments = doc.segments.length;
    status.queries = doc.queryLog.length;
    status.lastStop = doc.stopReason;
    return doc;
  }

  async function persist(): Promise<void> {
    if (!doc || !storageKey) return;
    status.segments = doc.segments.length;
    status.queries = doc.queryLog.length;
    status.lastStop = doc.stopReason;
    status.capturedSearches = capturedSearches;
    status.learnedTemplate = template.learned;
    const snapshot = { ...doc, _state: status.state } as TranscriptDocument;
    try {
      await saveDocument(storageKey, snapshot);
    } catch (error) {
      console.warn('[Panopto Transcript Extractor] Could not save progress:', error);
    }
    const message: ProgressBroadcast = { type: 'pte:progress', storageKey, status: { ...status } };
    chrome.runtime.sendMessage(message).catch(() => undefined);
  }

  async function loadMetadata(force: boolean): Promise<void> {
    if (!http || !detection.recordingId) return;
    if (metadataLoaded && !force) return;
    metadataLoaded = true;
    const result = await fetchRecordingMetadata(http, detection.recordingId);
    if (result.ok) {
      recording = result.recording;
      metadataError = null;
    } else {
      metadataError = result.message;
      recording = {
        recordingId: detection.recordingId,
        title: domTitle(),
        durationSec: pageVideoDuration(),
        recordedAt: null,
        hasCaptions: null,
        captionLanguages: [],
      };
    }
    if (recording && recording.durationSec === null) recording.durationSec = pageVideoDuration();
    const d = await ensureDocument();
    setRecording(d, recording, detection.origin);
    await persist();
  }

  function pageVideoDuration(): number | null {
    const durations = [...document.querySelectorAll('video')].map((v) => v.duration).filter((x) => Number.isFinite(x) && x > 0);
    return durations.length ? Math.max(...durations) : null;
  }

  function pageState(): PageState {
    const iframes = [...document.querySelectorAll('iframe')].map((f) => f.src).filter(Boolean);
    return {
      kind: detection.kind,
      recordingId: detection.recordingId,
      origin: detection.origin,
      ...(detection.reason ? { reason: detection.reason } : {}),
      embeddedRecordings: detection.kind === 'unsupported' ? findEmbeddedRecordings(iframes) : [],
      recording,
      metadataError,
      storageKey,
      status: { ...status, capturedSearches, learnedTemplate: template.learned },
    };
  }

  function onWindowMessage(event: MessageEvent): void {
    if (event.source !== window || !captureChannel) return;
    const data = event.data as { __pteChannel?: string; kind?: string; url?: string; requestBody?: string; responseText?: string; status?: number };
    if (!data || data.__pteChannel !== captureChannel || data.kind !== 'search-response') return;
    if (!detection.recordingId || !detection.origin || typeof data.responseText !== 'string') return;
    void (async () => {
      const d = await ensureDocument();
      const params = new URLSearchParams(typeof data.requestBody === 'string' ? data.requestBody : '');
      const query = params.get('query') ?? '(unknown query)';
      if (typeof data.status === 'number' && (data.status < 200 || data.status >= 300)) return;
      const learned = learnTemplate(String(data.url), String(data.requestBody ?? ''), detection.origin!, detection.recordingId!);
      if (learned) template = learned;
      capturedSearches += 1;
      ingestSearchResponse(d, 'search-capture', query, data.responseText!, new Date());
      await persist();
    })();
  }

  async function handle(request: Request): Promise<Response> {
    if (request.type === 'pte:state') {
      if (detection.kind !== 'unsupported') {
        await ensureDocument();
        await loadMetadata(!!request.refreshMetadata);
      }
      return { ok: true, state: pageState() };
    }
    if (detection.kind === 'unsupported' || !http || !detection.recordingId) {
      return { ok: false, error: detection.reason ?? 'Unsupported page.', state: pageState() };
    }
    const d = await ensureDocument();

    switch (request.type) {
      case 'pte:captions': {
        if (RUNNING_STATES.has(status.state)) return { ok: false, error: 'A job is already running.', state: pageState() };
        abort = new AbortController();
        status.state = 'captions';
        status.progress = { done: 0, total: 1, currentQuery: null };
        await persist();
        void acquireCaptions(http, d, detection.recordingId, request.language, abort.signal).finally(async () => {
          status.state = captureChannel ? 'capturing' : 'idle';
          status.progress = null;
          abort = null;
          await persist();
        });
        return { ok: true, state: pageState() };
      }
      case 'pte:search-start': {
        if (request.acknowledged !== true) return { ok: false, error: 'Automated search requires explicit confirmation.', state: pageState() };
        if (RUNNING_STATES.has(status.state)) return { ok: false, error: 'A job is already running.', state: pageState() };
        const options = sanitizeOptions(request.options);
        abort = new AbortController();
        status.state = 'searching';
        status.progress = { done: 0, total: Math.min(options.queries.length, options.maxQueries), currentQuery: null };
        d.stopReason = null;
        await persist();
        void runSearchJob({
          http,
          doc: d,
          recordingId: detection.recordingId,
          template,
          options,
          signal: abort.signal,
          onProgress: async (p) => {
            status.progress = { done: p.done, total: p.total, currentQuery: p.currentQuery };
            await persist();
          },
        })
          .catch((error: unknown) => {
            setStopReason(d, 'network-error', `Unexpected error: ${(error as Error).message}`);
          })
          .finally(async () => {
            status.state = captureChannel ? 'capturing' : 'idle';
            status.progress = null;
            abort = null;
            await persist();
          });
        return { ok: true, state: pageState() };
      }
      case 'pte:capture-start': {
        captureChannel = request.channel;
        if (!RUNNING_STATES.has(status.state)) status.state = 'capturing';
        window.addEventListener('message', onWindowMessage);
        await persist();
        return { ok: true, state: pageState() };
      }
      case 'pte:capture-stop': {
        captureChannel = null;
        window.removeEventListener('message', onWindowMessage);
        if (status.state === 'capturing') status.state = 'idle';
        await persist();
        return { ok: true, state: pageState() };
      }
      case 'pte:cancel': {
        abort?.abort();
        return { ok: true, state: pageState() };
      }
      case 'pte:reset': {
        if (RUNNING_STATES.has(status.state)) return { ok: false, error: 'Cancel the running job first.', state: pageState() };
        doc = createDocument();
        if (recording) setRecording(doc, recording, detection.origin);
        capturedSearches = 0;
        if (storageKey) await removeDocument(storageKey);
        await persist();
        return { ok: true, state: pageState() };
      }
      case 'pte:seek': {
        const videos = [...document.querySelectorAll('video')].filter((v) => Number.isFinite(v.duration));
        if (!videos.length) return { ok: false, error: 'No video player found on the page.', state: pageState() };
        for (const v of videos) v.currentTime = Math.max(0, Math.min(request.time, v.duration || request.time));
        return { ok: true, state: pageState() };
      }
    }
    return { ok: false, error: 'Unknown request.', state: pageState() };
  }

  chrome.runtime.onMessage.addListener((request: Request, _sender, sendResponse) => {
    if (!request || typeof request.type !== 'string' || !request.type.startsWith('pte:')) return false;
    handle(request)
      .then(sendResponse)
      .catch((error: unknown) => sendResponse({ ok: false, error: (error as Error).message } satisfies Response));
    return true;
  });
}

main();
