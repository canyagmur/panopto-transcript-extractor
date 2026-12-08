import { compareSearchWithCaptions } from '../core/evaluation';
import { analyzeQuality, type QualityReport } from '../core/quality';
import { createDocument, mergeSegments, sortedSegments, withEffectiveEnds } from '../core/reconstruction';
import { formatClock, formatDuration, formatShort } from '../core/time';
import { generateLecture, simulateCaptions, simulateSearch } from '../dev/synthetic';
import { parseCaptionsResponse } from '../parsers/panopto';
import { EXPORT_FORMATS, exportDocument, exportFilename, stopLabel, type ExportFormat } from '../exporters';
import { importIntoDocument } from '../providers/importProvider';
import { DEFAULT_QUERIES, ingestSearchResponse } from '../providers/searchProvider';
import { downloadText, el } from '../shared/download';
import { loadDocument, saveDocument, STORAGE_PREFIX } from '../shared/storage';
import { PROVIDER_LABELS, type Segment, type TranscriptDocument } from '../types/transcript';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const params = new URLSearchParams(location.search);
const hasChrome = typeof chrome !== 'undefined' && !!chrome.storage?.session;
const demo = params.has('demo') || !hasChrome;
let storageKey = params.get('key');
const sourceTabId = params.get('tab') ? Number(params.get('tab')) : null;
/** After a local import the viewer works on its own copy and stops following the Panopto tab. */
let detached = false;

let doc: TranscriptDocument = createDocument();
let quality: QualityReport = analyzeQuality(doc);

let bannerTimer: number | undefined;
/** Show a message under the header. Confirmations fade out on their own; problems stay until dismissed. */
function banner(message: string, tone: 'info' | 'warn' | 'error' | 'ok' = 'info', sticky = tone !== 'ok'): void {
  window.clearTimeout(bannerTimer);
  $('banner').className = `notice row spread ${tone}`;
  $('banner-text').textContent = message;
  $('banner-wrap').classList.remove('hidden');
  if (!sticky) bannerTimer = window.setTimeout(hideBanner, 5000);
}
function hideBanner(): void {
  $('banner-wrap').classList.add('hidden');
}

/** Synthetic demo. `?demo=captions` adds a caption track so the agreement panel can be seen. */
function buildDemoDocument(withCaptions: boolean): TranscriptDocument {
  const lecture = generateLecture(7);
  const d = createDocument();
  d.recording = { recordingId: null, title: `${lecture.title} (demo data)`, durationSec: lecture.durationSec, recordedAt: '2026-01-15T15:00:00.000Z', hasCaptions: withCaptions, captionLanguages: [] };
  if (withCaptions) {
    const captions = parseCaptionsResponse(simulateCaptions(lecture));
    if (captions.ok) mergeSegments(d, captions.segments, { provider: 'captions', language: '0' });
  }
  const queries = DEFAULT_QUERIES.slice(1, withCaptions ? 5 : 13);
  for (const q of queries) {
    ingestSearchResponse(d, 'search-auto', q, JSON.stringify(simulateSearch(lecture, q, { cap: 120, highlight: true, includeOcr: true })), new Date());
  }
  d.stopReason = { code: 'completed', message: `Demo: ${queries.length} simulated searches over synthetic data.`, at: new Date().toISOString() };
  return d;
}

/** Wrap matches of `term` in <mark> using text nodes only (no HTML injection). */
function highlighted(text: string, term: string): (Node | string)[] {
  if (!term) return [text];
  const lower = text.toLowerCase();
  const needle = term.toLowerCase();
  const out: (Node | string)[] = [];
  let index = 0;
  for (;;) {
    const found = lower.indexOf(needle, index);
    if (found === -1) break;
    out.push(text.slice(index, found), el('mark', { textContent: text.slice(found, found + needle.length) }));
    index = found + needle.length;
  }
  out.push(text.slice(index));
  return out;
}

async function seek(time: number): Promise<void> {
  if (sourceTabId === null || !hasChrome) return;
  try {
    const response = (await chrome.tabs.sendMessage(sourceTabId, { type: 'pte:seek', time })) as { ok: boolean; error?: string };
    if (response?.ok) await chrome.tabs.update(sourceTabId, { active: true });
    else banner(response?.error ?? 'Could not move the video to that time.', 'warn');
  } catch {
    banner('The Panopto tab is no longer available, so the video cannot be moved to that time.', 'warn');
  }
}

function flashSegmentNear(time: number): void {
  const items = [...document.querySelectorAll<HTMLLIElement>('#transcript li.seg')];
  const target = items.find((li) => Number(li.dataset.start) >= time) ?? items.at(-1);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.add('flash');
  setTimeout(() => target.classList.remove('flash'), 1600);
}

function renderTranscript(): void {
  const term = $<HTMLInputElement>('search').value.trim();
  const showOriginal = $<HTMLInputElement>('show-original').checked;
  const showGaps = $<HTMLInputElement>('show-gaps').checked;
  const ordered = sortedSegments(doc);
  const list = $('transcript');
  // A source tag on every line is noise when everything came from one place.
  const mixedSources = new Set(ordered.map(sourceTag)).size > 1;
  // Gap markers are hidden while filtering: between search hits they would be misleading.
  const gaps = showGaps && !term ? [...quality.gaps] : [];
  const items: HTMLElement[] = [];
  let matches = 0;

  const gapItem = (g: QualityReport['gaps'][number]): HTMLElement =>
    el('li', { className: 'gap', textContent: `Potential gap ${formatShort(g.start)}–${formatShort(g.end)} (${formatDuration(g.length)}): no speech recovered. May be silence or a pause.` });

  for (const s of ordered) {
    if (s.start !== null) while (gaps.length && gaps[0]!.end <= s.start + 0.001) items.push(gapItem(gaps.shift()!));
    if (term && !s.cleanedText.toLowerCase().includes(term.toLowerCase())) continue;
    if (term) matches += 1;
    const ts = el('button', {
      className: 'ts',
      textContent: s.start === null ? 'untimed' : formatClock(s.start),
      title: s.start === null ? 'No timestamp' : sourceTabId !== null ? 'Play from here in the Panopto tab' : 'Timestamp',
      disabled: s.start === null || sourceTabId === null,
    });
    if (s.start !== null) ts.addEventListener('click', () => void seek(s.start!));
    const text = el('div', { className: 'text' }, ...highlighted(s.cleanedText, term));
    if (mixedSources && sourceTag(s)) text.append(el('span', { className: 'src', textContent: sourceTag(s) }));
    if (showOriginal && s.originalText !== s.cleanedText) text.append(el('span', { className: 'orig', textContent: s.originalText }));
    const li = el('li', { className: 'seg' }, ts, text);
    li.dataset.start = String(s.start ?? '');
    items.push(li);
  }
  if (!term) for (const g of gaps) items.push(gapItem(g));
  list.replaceChildren(...items);
  $('search-count').textContent = term ? `${matches} match${matches === 1 ? '' : 'es'}` : '';
  $('empty').classList.toggle('hidden', ordered.length > 0);
}

function sourceTag(s: Segment): string {
  const p = s.provenance;
  if (p.provider === 'import') return `· ${p.file ?? 'import'}`;
  if (p.provider === 'captions') return '· captions';
  return '';
}

function renderTimeline(): void {
  const container = $('timeline');
  const extent = quality.recordingDuration ?? quality.lastSegmentEnd ?? 0;
  if (!extent || !quality.bins.length) {
    container.replaceChildren(el('p', { className: 'small muted', textContent: 'No timed segments.' }));
    $('timeline-legend').textContent = '';
    return;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 1000 100`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const x = (t: number): number => (t / extent) * 1000;
  for (const g of quality.gaps) {
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', String(x(g.start)));
    r.setAttribute('width', String(Math.max(2, x(g.end) - x(g.start))));
    r.setAttribute('y', '0');
    r.setAttribute('height', '100');
    r.setAttribute('fill', 'var(--gap)');
    r.setAttribute('opacity', '0.35');
    const title = document.createElementNS(ns, 'title');
    title.textContent = `Potential gap ${formatShort(g.start)}–${formatShort(g.end)}`;
    r.append(title);
    svg.append(r);
  }
  const max = Math.max(1, ...quality.bins.map((b) => b.segments));
  for (const b of quality.bins) {
    if (!b.segments) continue;
    const h = (b.segments / max) * 92;
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', String(x(b.start) + 0.5));
    r.setAttribute('width', String(Math.max(1, x(b.end) - x(b.start) - 1)));
    r.setAttribute('y', String(100 - h));
    r.setAttribute('height', String(h));
    r.setAttribute('fill', 'var(--segment)');
    const title = document.createElementNS(ns, 'title');
    title.textContent = `${formatShort(b.start)}–${formatShort(b.end)}: ${b.segments} segments, ${b.words} words`;
    r.append(title);
    svg.append(r);
  }
  container.replaceChildren(svg);
  container.onclick = (event) => {
    const rect = container.getBoundingClientRect();
    flashSegmentNear(((event.clientX - rect.left) / rect.width) * extent);
  };
  $('timeline-legend').textContent = `0:00 – ${formatShort(extent)} · ${formatDuration(quality.binSizeSec)} bars`;
}

function renderQuality(): void {
  const q = quality;
  $('sum-lines').textContent = q.segmentCount.toLocaleString();
  $('sum-words').textContent = q.totalWords.toLocaleString();
  if (q.firstTimestamp !== null && q.lastTimestamp !== null) {
    $('sum-span').textContent = `${formatShort(q.firstTimestamp)}–${formatShort(q.lastSegmentEnd ?? q.lastTimestamp)}`;
    $('sum-span-label').textContent = q.recordingDuration === null ? 'time range' : `of ${formatShort(q.recordingDuration)}`;
  } else {
    $('sum-span').textContent = '—';
    $('sum-span-label').textContent = 'time range';
  }
  $('sum-gaps').textContent = String(q.gaps.length);
  $('sum-gaps-label').textContent = q.gaps.length ? `possible gaps · ${formatDuration(q.totalGapSeconds)}` : 'possible gaps';

  $('completeness').textContent =
    q.completeness.status === 'no-data' ? q.completeness.explanation : `Completeness: unknown. ${q.completeness.explanation}`;
  const stop = q.stopReason;
  $('last-run').textContent = stop ? `${stopLabel(stop.code)} — ${stop.message}` : '';
  $('last-run').className = `small ${!stop || stop.code === 'completed' ? 'muted' : 'warn-text'}`;

  const rows: [string, string][] = [
    ['Speech lines', String(q.segmentCount)],
    ['Words', q.totalWords.toLocaleString()],
    ['First / last timestamp', q.firstTimestamp === null ? '—' : `${formatShort(q.firstTimestamp)} / ${formatShort(q.lastTimestamp!)}`],
    ['Recording duration', q.recordingDuration === null ? 'unknown' : formatShort(q.recordingDuration)],
    [`Possible gaps (≥ ${q.gapThresholdSec} s)`, q.gaps.length ? `${q.gaps.length} · ${formatDuration(q.totalGapSeconds)}` : '0'],
    ['Largest gap', q.largestGap ? `${formatDuration(q.largestGap.length)} at ${formatShort(q.largestGap.start)}` : '—'],
    ['Duplicates received', String(q.duplicateCount)],
    ['Overlapping pairs', String(q.overlapCount)],
    ['Excluded OCR / other', `${q.discarded.ocr} / ${q.discarded.other}`],
    ['Malformed items', String(q.discarded.malformed)],
    ['End times observed / estimated', `${q.observedEndTimes} / ${q.estimatedEndTimes}`],
    ['Searches (failed)', `${q.queryCount} (${q.failedQueryCount})`],
    ['Sources', Object.entries(q.sources).map(([p, n]) => `${PROVIDER_LABELS[p as keyof typeof PROVIDER_LABELS]} ${n}`).join(', ') || '—'],
    ['Stopped', q.stopReason ? stopLabel(q.stopReason.code) : '—'],
  ];
  $('stats').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));

  $('warnings').replaceChildren(...q.warnings.map((w) => el('li', { textContent: w })));
  $('warnings-count').textContent = `(${q.warnings.length})`;
  $('warnings-card').classList.toggle('hidden', q.warnings.length === 0);
  $('queries-count').textContent = `(${q.queries.length})`;
  $('gaps-count').textContent = `(${q.gaps.length})`;

  const tbody = $('queries').querySelector('tbody')!;
  tbody.replaceChildren(
    ...q.queries.map((c, i) =>
      el(
        'tr',
        { title: c.status === 'error' ? c.error ?? 'error' : c.possiblyTruncated ? 'Returned the apparent per-query maximum; results may be capped.' : '' },
        el('td', { textContent: String(i + 1) }),
        el('td', { textContent: `${c.query === '' ? '(empty)' : c.query}${c.status === 'error' ? ' ⚠' : c.possiblyTruncated ? ' ⇥' : ''}` }),
        el('td', { textContent: String(c.returnedEvents) }),
        el('td', { textContent: String(c.newSegments) }),
        el('td', { textContent: String(c.cumulativeSegments) }),
      ),
    ),
  );
  $('queries-card').classList.toggle('hidden', q.queries.length === 0);
  $('gaps').replaceChildren(
    ...q.gaps.map((g) => {
      const a = el('a', { href: '#', textContent: `${formatShort(g.start)}–${formatShort(g.end)}` });
      a.addEventListener('click', (e) => {
        e.preventDefault();
        flashSegmentNear(g.end);
      });
      return el('li', {}, a, ` · ${formatDuration(g.length)} (${g.position})`);
    }),
  );
  $('gaps-card').classList.toggle('hidden', q.gaps.length === 0);
}

function renderAgreement(): void {
  const comparison = compareSearchWithCaptions(doc.segments);
  $('agreement-card').classList.toggle('hidden', !comparison);
  if (!comparison) return;
  const r = comparison.result;
  const pct = (x: number | null): string => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
  const rows: [string, string][] = [
    ['Caption segments', String(comparison.referenceSegments)],
    ['Segments found by search', String(comparison.searchSegments)],
    ['Caption words also found by search', `${pct(r.tokenRecall)} (${r.matchedReferenceTokens}/${r.referenceTokens})`],
    ['Search words also in captions', `${pct(r.tokenPrecision)} (${r.matchedCandidateTokens}/${r.candidateTokens})`],
  ];
  $('agreement-stats').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
  $('agreement-explanation').textContent = comparison.explanation;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 1000 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  const width = 1000 / Math.max(1, r.bins.length);
  r.bins.forEach((b, i) => {
    if (b.recall === null) return;
    const h = Math.max(2, b.recall * 96);
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', String(i * width + 1));
    rect.setAttribute('width', String(Math.max(1, width - 2)));
    rect.setAttribute('y', String(100 - h));
    rect.setAttribute('height', String(h));
    rect.setAttribute('fill', b.recall < 0.5 ? 'var(--gap)' : 'var(--segment)');
    const title = document.createElementNS(ns, 'title');
    title.textContent = `${formatShort(b.start)}–${formatShort(b.end)}: ${pct(b.recall)} of ${b.referenceTokens} caption words found by search`;
    rect.append(title);
    svg.append(rect);
  });
  $('agreement-chart').replaceChildren(svg);
}

function renderHeader(): void {
  const r = doc.recording;
  $('title').textContent = r?.title ?? (doc.importedFiles.length ? 'Imported transcript' : 'Transcript');
  document.title = `${r?.title ?? 'Transcript'} — Panopto Transcript Extractor`;
  const meta: string[] = [];
  if (r?.recordedAt) meta.push(new Date(r.recordedAt).toLocaleDateString());
  if (r?.durationSec) meta.push(formatDuration(r.durationSec));
  meta.push(`${quality.segmentCount.toLocaleString()} lines`);
  if (demo) meta.push('demo data (synthetic)');
  if (detached) meta.push('local copy with imports');
  $('meta').textContent = meta.join(' · ');
}

function renderAll(): void {
  quality = analyzeQuality(doc);
  renderHeader();
  renderQuality();
  renderTimeline();
  renderAgreement();
  renderTranscript();
}

async function handleImport(files: FileList): Promise<void> {
  const messages: string[] = [];
  let failed = false;
  for (const file of [...files]) {
    if (file.size > 50 * 1024 * 1024) {
      messages.push(`${file.name}: skipped (larger than 50 MB).`);
      failed = true;
      continue;
    }
    const summary = importIntoDocument(doc, file.name, await file.text());
    if (summary.error) {
      failed = true;
      messages.push(`${file.name}: ${summary.error}`);
    } else {
      messages.push(`${file.name}: ${summary.added} new, ${summary.duplicates} duplicate${summary.malformed ? `, ${summary.malformed} unreadable` : ''} (${summary.format}).${summary.warnings.length ? ` ${summary.warnings.join(' ')}` : ''}`);
    }
  }
  if (hasChrome && !demo) {
    if (!detached && storageKey) {
      // Keep the Panopto tab's live document untouched; continue in a separate local copy.
      storageKey = `${STORAGE_PREFIX}workspace|${crypto.randomUUID()}`;
      const url = new URL(location.href);
      url.searchParams.set('key', storageKey);
      history.replaceState(null, '', url.toString());
    }
    detached = true;
    storageKey ??= `${STORAGE_PREFIX}workspace|${crypto.randomUUID()}`;
    await saveDocument(storageKey, doc).catch(() => messages.push('Could not save the merged result in browser memory; export it to keep it.'));
  }
  banner(messages.join(' '), failed ? 'warn' : 'ok');
  renderAll();
}

function bind(): void {
  const select = $<HTMLSelectElement>('export-format');
  select.replaceChildren(...EXPORT_FORMATS.map((f) => el('option', { value: f.id, textContent: f.label })));
  const savedFormat = localStorage.getItem('pte:export-format');
  if (savedFormat && EXPORT_FORMATS.some((f) => f.id === savedFormat)) select.value = savedFormat;
  select.addEventListener('change', () => localStorage.setItem('pte:export-format', select.value));
  $('export').addEventListener('click', () => {
    const format = select.value as ExportFormat;
    if (!doc.segments.length) return banner('Nothing to export yet.', 'warn');
    const info = EXPORT_FORMATS.find((f) => f.id === format)!;
    if (format === 'report') return downloadText(exportFilename(doc, 'report'), exportDocument(doc, 'report'), info.mime);
    if (format === 'srt' && quality.estimatedEndTimes > 0) {
      banner(`SRT has no way to mark estimated values: ${quality.estimatedEndTimes} cue end times in this file are estimated. The JSON, CSV and VTT exports label them.`, 'warn');
    }
    downloadText(exportFilename(doc, format), exportDocument(doc, format, { generatorVersion: version() }), info.mime);
  });
  $('banner-close').addEventListener('click', hideBanner);
  // "/" focuses the search box, Escape clears it.
  document.addEventListener('keydown', (e) => {
    const search = $<HTMLInputElement>('search');
    if (e.key === '/' && document.activeElement !== search && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)) {
      e.preventDefault();
      search.focus();
      search.select();
    } else if (e.key === 'Escape' && document.activeElement === search && search.value) {
      search.value = '';
      renderTranscript();
    }
  });
  // Keep the sticky toolbar just under the (wrapping) sticky header.
  const header = document.querySelector<HTMLElement>('.page-header')!;
  new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`)).observe(header);
  $<HTMLInputElement>('import-input').addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.files?.length) void handleImport(input.files).finally(() => (input.value = ''));
  });
  let searchTimer: number | undefined;
  $('search').addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(renderTranscript, 120);
  });
  $('show-original').addEventListener('change', renderTranscript);
  $('show-gaps').addEventListener('change', renderTranscript);
  $('copy').addEventListener('click', async () => {
    const text = withEffectiveEnds(sortedSegments(doc))
      .map((s) => `[${formatClock(s.start)}] ${s.cleanedText}`)
      .concat(doc.segments.filter((s) => s.start === null).map((s) => s.cleanedText))
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      banner(`Copied ${doc.segments.length.toLocaleString()} lines to the clipboard.`, 'ok');
    } catch {
      banner('Copying failed. Use Download instead.', 'error');
    }
  });
}

function version(): string | undefined {
  try {
    return hasChrome ? chrome.runtime.getManifest().version : undefined;
  } catch {
    return undefined;
  }
}

async function init(): Promise<void> {
  bind();
  if (demo) {
    doc = buildDemoDocument(params.get('demo') === 'captions');
    banner('Demo mode: showing synthetic data generated locally. No real recording is involved.', 'info', true);
  } else if (storageKey) {
    const loaded = await loadDocument(storageKey);
    if (loaded) doc = loaded;
    else banner('No collected transcript was found in browser memory for this recording. You can import files instead.', 'warn');
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'session' || detached || !storageKey || !changes[storageKey]) return;
      const next = changes[storageKey]!.newValue as TranscriptDocument | undefined;
      if (next) {
        doc = next;
        renderAll();
      }
    });
  }
  renderAll();
}

void init();
