import { wordCount } from '../core/normalization';
import { formatDuration } from '../core/time';
import { disableSearchHook, installSearchHook } from '../content/pageHook';
import { exportDocument, exportFilename, stopLabel } from '../exporters';
import { DEFAULT_QUERIES, LIMITS } from '../providers/searchProvider';
import { downloadText, el } from '../shared/download';
import type { PageState, ProgressBroadcast, Request, Response } from '../shared/messages';
import { loadDocument } from '../shared/storage';
import type { StopCode } from '../types/transcript';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
};
const show = (id: string, visible: boolean): void => {
  $(id).classList.toggle('hidden', !visible);
};

let tabId: number | null = null;
let state: PageState | null = null;
let pollTimer: number | null = null;

async function send(request: Request): Promise<Response> {
  if (tabId === null) return { ok: false, error: 'No active tab.' };
  try {
    return (await chrome.tabs.sendMessage(tabId, request)) as Response;
  } catch (error) {
    return { ok: false, error: `The page did not respond: ${(error as Error).message}. Reload the Panopto tab and try again.` };
  }
}

function showError(message: string): void {
  const box = $('stop');
  box.className = 'notice small error';
  box.textContent = message;
}

const STOP_TONE: Partial<Record<StopCode, 'ok' | 'warn' | 'error' | 'info'>> = {
  completed: 'ok',
  cancelled: 'info',
  'max-queries': 'info',
  'diminishing-returns': 'info',
  'no-captions': 'warn',
  interrupted: 'warn',
};

async function render(next: PageState): Promise<void> {
  state = next;
  show('loading', false);
  if (next.kind === 'unsupported') {
    show('unsupported', true);
    $('unsupported-reason').textContent = next.reason ?? 'This page is not a supported Panopto recording.';
    const list = $('embedded-list');
    list.replaceChildren(...next.embeddedRecordings.map((url) => el('li', {}, el('a', { href: url, target: '_blank', rel: 'noopener', textContent: url }))));
    show('embedded', next.embeddedRecordings.length > 0);
    return;
  }

  const rec = next.recording;
  const status = next.status;
  $('rec-title').textContent = rec?.title ?? 'Panopto recording';
  const meta: string[] = [];
  if (rec?.durationSec) meta.push(formatDuration(rec.durationSec));
  if (rec?.recordedAt) meta.push(new Date(rec.recordedAt).toLocaleDateString());
  if (next.kind === 'embed') meta.push('embedded player');
  $('rec-meta').textContent = meta.join(' · ');
  $('metadata-error').textContent = next.metadataError ? `Could not read recording details: ${next.metadataError}` : '';
  show('metadata-error', !!next.metadataError);

  const running = status.state === 'captions' || status.state === 'searching';
  const capturing = status.state === 'capturing';
  const hasResults = status.segments > 0;

  // One main action: captions when published, otherwise collecting from the user's own searches.
  const languages = rec?.captionLanguages ?? [];
  const captionMode = languages.length > 0;
  show('captions-step', captionMode);
  show('collect-step', !captionMode);
  show('capture-alt', captionMode);
  show('more', true);

  const select = $<HTMLSelectElement>('caption-language');
  if (select.options.length !== languages.length) {
    select.replaceChildren(...languages.map((l) => el('option', { value: l.value, textContent: l.label })));
  }
  select.classList.toggle('hidden', languages.length < 2);
  select.disabled = running;
  $('captions-help').textContent =
    languages.length === 1 ? `Captions are published for this recording (${languages[0]!.label}).` : `Captions are published in ${languages.length} languages.`;
  const captionsButton = $<HTMLButtonElement>('get-captions');
  captionsButton.disabled = running;
  const captionsDone = hasResults && status.lastStop?.code === 'completed';
  captionsButton.textContent = captionsDone ? 'Get transcript again' : 'Get transcript';
  // Once there is a result, "Open transcript" is the next step; keep a single primary button.
  captionsButton.classList.toggle('primary', !hasResults);

  $('collect-help').textContent =
    rec?.hasCaptions === false
      ? 'No captions are published, so the transcript is collected from Panopto’s search.'
      : 'Captions could not be found, so the transcript is collected from Panopto’s search.';
  // The instructions matter until the first search arrives; after that they are noise.
  show('collect-steps', status.capturedSearches === 0 && !hasResults && !running);
  const toggleLabel = capturing ? 'Stop collecting' : status.capturedSearches > 0 ? 'Resume collecting' : 'Start collecting';
  for (const id of ['capture-toggle', 'capture-toggle-alt']) {
    const button = $<HTMLButtonElement>(id);
    button.textContent = toggleLabel;
    button.disabled = running;
  }
  $('capture-toggle').classList.toggle('primary', !capturing && !hasResults);
  show('capture-live', capturing);
  $('capture-count').textContent = status.capturedSearches
    ? `Collecting — ${status.capturedSearches} search${status.capturedSearches === 1 ? '' : 'es'} so far`
    : 'Collecting — search in Panopto now';

  // Automated
  $<HTMLButtonElement>('auto-start').disabled = running || !$<HTMLInputElement>('auto-ack').checked;
  $('template-note').textContent = status.learnedTemplate
    ? 'Will reuse the request format of a search you made in Panopto.'
    : 'Tip: collect one search of your own first so the exact request format of your Panopto site is used.';

  // Progress
  show('progress', running);
  if (running && status.progress) {
    const p = status.progress;
    $('progress-label').textContent = status.state === 'captions' ? 'Getting captions…' : `Search ${Math.min(p.done + 1, p.total)} of ${p.total}`;
    $<HTMLProgressElement>('progress-bar').max = Math.max(1, p.total);
    $<HTMLProgressElement>('progress-bar').value = p.done;
    $('progress-detail').textContent = `${p.currentQuery !== null ? `“${p.currentQuery || '(empty query)'}” · ` : ''}${status.segments} lines so far`;
  }

  // Outcome of the last job. A plain success is already visible in the result card.
  const stop = status.lastStop;
  const showStop = !!stop && !running && !(stop.code === 'completed' && hasResults);
  show('stop', showStop);
  if (stop && showStop) {
    const box = $('stop');
    box.className = `notice small ${STOP_TONE[stop.code] ?? 'error'}`;
    box.textContent = `${stopLabel(stop.code)}: ${stop.message}`;
  }

  // Result
  show('results', hasResults);
  $<HTMLButtonElement>('reset').disabled = !hasResults || running;
  $('seg-count').textContent = status.segments.toLocaleString();
  if (next.storageKey && hasResults) {
    const doc = await loadDocument(next.storageKey);
    if (doc) $('word-count').textContent = doc.segments.reduce((n, s) => n + wordCount(s.cleanedText), 0).toLocaleString();
  }

  schedulePoll(running || capturing);
}

function schedulePoll(active: boolean): void {
  if (pollTimer !== null) window.clearTimeout(pollTimer);
  pollTimer = active ? window.setTimeout(refresh, 1500) : null;
}

async function refresh(): Promise<void> {
  const response = await send({ type: 'pte:state' });
  if (response.ok) await render(response.state);
  else if (response.state) await render(response.state);
  else showError(response.error);
}

async function act(request: Request): Promise<void> {
  const response = await send(request);
  if (response.state) await render(response.state);
  if (!response.ok) {
    show('stop', true);
    showError(response.error);
  }
}

async function startCapture(): Promise<void> {
  if (tabId === null) return;
  const channel = crypto.randomUUID();
  try {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: installSearchHook, args: [channel] });
  } catch (error) {
    showError(`Could not start capturing: ${(error as Error).message}`);
    return;
  }
  await act({ type: 'pte:capture-start', channel });
}

async function stopCapture(): Promise<void> {
  if (tabId !== null) {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: disableSearchHook }).catch(() => undefined);
  }
  await act({ type: 'pte:capture-stop' });
}

function openViewer(): void {
  const params = new URLSearchParams();
  if (state?.storageKey) params.set('key', state.storageKey);
  if (tabId !== null && state?.kind !== 'unsupported') params.set('tab', String(tabId));
  void chrome.tabs.create({ url: chrome.runtime.getURL(`viewer.html?${params.toString()}`) });
}

function bind(): void {
  $<HTMLTextAreaElement>('auto-queries').value = DEFAULT_QUERIES.join('\n');
  $<HTMLInputElement>('auto-max').max = String(LIMITS.hardMaxQueries);
  $<HTMLInputElement>('auto-delay').min = String(LIMITS.minDelayMs / 1000);

  $('get-captions').addEventListener('click', () => {
    const language = $<HTMLSelectElement>('caption-language').value;
    void act({ type: 'pte:captions', language });
  });
  for (const id of ['capture-toggle', 'capture-toggle-alt']) {
    $(id).addEventListener('click', () => {
      void (state?.status.state === 'capturing' ? stopCapture() : startCapture());
    });
  }
  $('auto-ack').addEventListener('change', () => {
    if (state) void render(state);
  });
  $('auto-start').addEventListener('click', () => {
    if (!$<HTMLInputElement>('auto-ack').checked) return;
    const queries = $<HTMLTextAreaElement>('auto-queries').value.split('\n');
    // Keep a leading empty line as the empty query; drop other blank lines.
    const cleaned = queries.filter((q, i) => i === 0 || q.trim() !== '');
    void act({
      type: 'pte:search-start',
      acknowledged: true,
      options: {
        queries: cleaned,
        maxQueries: Number($<HTMLInputElement>('auto-max').value),
        delayMs: Number($<HTMLInputElement>('auto-delay').value) * 1000,
      },
    });
  });
  $('cancel').addEventListener('click', () => void act({ type: 'pte:cancel' }));
  $('reset').addEventListener('click', () => {
    if (confirm('Discard the transcript collected for this recording? Export it first if you want to keep it.')) void act({ type: 'pte:reset' });
  });
  $('open-viewer').addEventListener('click', openViewer);
  $('open-viewer-import').addEventListener('click', openViewer);
  $('open-viewer-more').addEventListener('click', openViewer);
  $('quick-txt').addEventListener('click', async () => {
    if (!state?.storageKey) return;
    const doc = await loadDocument(state.storageKey);
    if (doc) downloadText(exportFilename(doc, 'txt'), exportDocument(doc, 'txt'), 'text/plain');
  });
  $('quick-copy').addEventListener('click', async () => {
    if (!state?.storageKey) return;
    const doc = await loadDocument(state.storageKey);
    if (!doc) return;
    const button = $('quick-copy');
    try {
      await navigator.clipboard.writeText(exportDocument(doc, 'txt', { includeHeader: false }));
      button.textContent = 'Copied ✓';
    } catch {
      button.textContent = 'Copy failed';
    }
    window.setTimeout(() => (button.textContent = 'Copy text'), 1500);
  });

  chrome.runtime.onMessage.addListener((message: ProgressBroadcast) => {
    if (message?.type === 'pte:progress' && state && message.storageKey === state.storageKey) {
      void render({ ...state, status: message.status });
    }
  });
}

async function init(): Promise<void> {
  bind();
  // Ensure the content script can use session storage even if the service worker has not run yet.
  await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }).catch(() => undefined);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    await render(unsupportedState('No active tab.'));
    return;
  }
  tabId = tab.id;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch {
    await render(unsupportedState('This page cannot be accessed by extensions (for example, browser settings pages). Open a Panopto recording.'));
    return;
  }
  const response = await send({ type: 'pte:state' });
  if (response.ok || response.state) await render(response.ok ? response.state : response.state!);
  else await render(unsupportedState(response.error));
}

function unsupportedState(reason: string): PageState {
  return {
    kind: 'unsupported',
    recordingId: null,
    origin: null,
    reason,
    embeddedRecordings: [],
    recording: null,
    metadataError: null,
    storageKey: null,
    status: { state: 'idle', progress: null, segments: 0, queries: 0, lastStop: null, learnedTemplate: false, capturedSearches: 0 },
  };
}

void init();
