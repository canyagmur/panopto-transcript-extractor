import { compareSearchWithCaptions } from '../core/evaluation';
import { analyzeQuality, type QualityReport } from '../core/quality';
import { sortedSegments, withEffectiveEnds, type TimedSegment } from '../core/reconstruction';
import { formatClock, formatDuration, formatSrtTime, formatVttTime } from '../core/time';
import { PROVIDER_LABELS, type ProviderId, type Segment, type TranscriptDocument } from '../types/transcript';

/**
 * Exporters. All output is generated locally as strings; the UI turns them into file downloads.
 * Estimated end times are always labelled as such where the format allows it.
 */

export type ExportFormat = 'txt' | 'txt-plain' | 'json' | 'csv' | 'md' | 'srt' | 'vtt' | 'report';

export const EXPORT_FORMATS: { id: ExportFormat; label: string; extension: string; mime: string }[] = [
  { id: 'txt', label: 'Text with timestamps (.txt)', extension: 'txt', mime: 'text/plain' },
  { id: 'txt-plain', label: 'Text without timestamps (.txt)', extension: 'txt', mime: 'text/plain' },
  { id: 'md', label: 'Markdown (.md)', extension: 'md', mime: 'text/markdown' },
  { id: 'json', label: 'JSON with segments and metadata (.json)', extension: 'json', mime: 'application/json' },
  { id: 'csv', label: 'CSV spreadsheet (.csv)', extension: 'csv', mime: 'text/csv' },
  { id: 'srt', label: 'SubRip subtitles (.srt)', extension: 'srt', mime: 'application/x-subrip' },
  { id: 'vtt', label: 'WebVTT subtitles (.vtt)', extension: 'vtt', mime: 'text/vtt' },
  { id: 'report', label: 'Quality report (.md)', extension: 'md', mime: 'text/markdown' },
];

export const GENERATOR = 'Panopto Transcript Extractor';

export interface ExportOptions {
  /** Include a short metadata header in text formats. */
  includeHeader?: boolean;
  now?: Date;
  generatorVersion?: string;
}

interface Prepared {
  ordered: Segment[];
  timed: TimedSegment[];
  untimed: Segment[];
  quality: QualityReport;
}

function prepare(doc: TranscriptDocument, now: Date): Prepared {
  const ordered = sortedSegments(doc);
  const timed = withEffectiveEnds(ordered);
  return { ordered, timed, untimed: ordered.filter((s) => s.start === null), quality: analyzeQuality(doc, { now }) };
}

function sourceList(doc: TranscriptDocument): string {
  const providers = [...new Set(doc.segments.map((s) => s.provenance.provider))];
  return providers.length ? providers.map((p) => PROVIDER_LABELS[p]).join(', ') : 'none';
}

function headerLines(doc: TranscriptDocument, q: QualityReport, now: Date, prefix: string): string[] {
  const r = doc.recording;
  return [
    `${prefix}Title: ${r?.title ?? 'Unknown recording'}`,
    ...(r?.recordedAt ? [`${prefix}Recorded: ${r.recordedAt.slice(0, 10)}`] : []),
    ...(r?.durationSec ? [`${prefix}Duration: ${formatDuration(r.durationSec)}`] : []),
    `${prefix}Sources: ${sourceList(doc)}`,
    `${prefix}Segments: ${q.segmentCount}, words: ${q.totalWords}`,
    `${prefix}Completeness: unknown (see quality report)`,
    `${prefix}Exported: ${now.toISOString()} by ${GENERATOR}`,
  ];
}

export function exportTxt(doc: TranscriptDocument, options: ExportOptions = {}): string {
  const now = options.now ?? new Date();
  const { ordered, quality } = prepare(doc, now);
  const lines = options.includeHeader === false ? [] : [...headerLines(doc, quality, now, '# '), ''];
  for (const s of ordered) lines.push(s.start === null ? s.cleanedText : `[${formatClock(s.start)}] ${s.cleanedText}`);
  return `${lines.join('\n')}\n`;
}

/** Plain prose. A new paragraph starts after a pause of at least `paragraphGapSec`. */
export function exportPlainTxt(doc: TranscriptDocument, options: ExportOptions & { paragraphGapSec?: number } = {}): string {
  const now = options.now ?? new Date();
  const { timed, untimed, quality } = prepare(doc, now);
  const gap = options.paragraphGapSec ?? 8;
  const paragraphs: string[] = [];
  let current: string[] = [];
  let lastEnd: number | null = null;
  for (const s of timed) {
    if (lastEnd !== null && s.start - lastEnd >= gap && current.length) {
      paragraphs.push(current.join(' '));
      current = [];
    }
    current.push(s.cleanedText);
    lastEnd = Math.max(lastEnd ?? 0, s.effectiveEnd);
  }
  if (current.length) paragraphs.push(current.join(' '));
  for (const s of untimed) paragraphs.push(s.cleanedText);
  const header = options.includeHeader === false ? '' : `${headerLines(doc, quality, now, '# ').join('\n')}\n\n`;
  return `${header}${paragraphs.join('\n\n')}\n`;
}

export function exportJson(doc: TranscriptDocument, options: ExportOptions = {}): string {
  const now = options.now ?? new Date();
  const { ordered, timed, quality } = prepare(doc, now);
  const endByKey = new Map(timed.map((t) => [t.key, t]));
  const { bins: _bins, ...qualitySummary } = quality;
  const payload = {
    schema: 'panopto-transcript-extractor/transcript',
    schemaVersion: 1,
    generator: { name: GENERATOR, version: options.generatorVersion ?? null },
    exportedAt: now.toISOString(),
    recording: doc.recording,
    notes: [
      'originalText is exactly as received from the source; cleanedText has markup removed and entities decoded.',
      'end is the observed end time when endIsEstimated is false, otherwise an estimate from word count.',
      'Completeness is unknown unless independently established.',
    ],
    segments: ordered.map((s, index) => {
      const t = endByKey.get(s.key);
      return {
        index: index + 1,
        segmentId: s.id,
        start: s.start,
        end: t ? t.effectiveEnd : null,
        endIsEstimated: t ? t.endIsEstimated : null,
        cleanedText: s.cleanedText,
        originalText: s.originalText,
        kind: s.kind,
        provider: s.provenance.provider,
        queries: s.provenance.queries,
        file: s.provenance.file ?? null,
        language: s.provenance.language ?? null,
        rawType: s.provenance.rawType ?? null,
        firstSeenAt: s.provenance.firstSeenAt,
      };
    }),
    quality: qualitySummary,
    captionAgreement: compareSearchWithCaptions(doc.segments),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** RFC 4180 quoting, plus a guard against spreadsheet formula injection. */
export function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function exportCsv(doc: TranscriptDocument, options: ExportOptions = {}): string {
  const now = options.now ?? new Date();
  const { ordered, timed } = prepare(doc, now);
  const endByKey = new Map(timed.map((t) => [t.key, t]));
  const rows: (string | number | boolean | null)[][] = [
    ['index', 'start_seconds', 'start', 'end_seconds', 'end_is_estimated', 'text', 'original_text', 'source', 'queries', 'segment_id'],
  ];
  ordered.forEach((s, i) => {
    const t = endByKey.get(s.key);
    rows.push([
      i + 1,
      s.start,
      s.start === null ? null : formatClock(s.start),
      t ? t.effectiveEnd : null,
      t ? t.endIsEstimated : null,
      s.cleanedText,
      s.originalText,
      s.provenance.provider,
      s.provenance.queries.join(' | '),
      s.id,
    ]);
  });
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function escapeMd(text: string): string {
  return text.replace(/([\\`*_[\]<>#|])/g, '\\$1');
}

export function exportMarkdown(doc: TranscriptDocument, options: ExportOptions = {}): string {
  const now = options.now ?? new Date();
  const { timed, untimed, quality } = prepare(doc, now);
  const out: string[] = [`# ${escapeMd(doc.recording?.title ?? 'Lecture transcript')}`, ''];
  if (options.includeHeader !== false) {
    out.push(...headerLines(doc, quality, now, '- '), '');
    out.push('> Potential gaps mark periods without recovered speech. They may be silence or pauses, not missing text.', '');
  }
  const gapsByStart = [...quality.gaps];
  for (const s of timed) {
    while (gapsByStart.length && gapsByStart[0]!.end <= s.start + 0.001) {
      const g = gapsByStart.shift()!;
      out.push(`> *Potential gap ${formatClock(g.start)}–${formatClock(g.end)} (${formatDuration(g.length)}) — no speech recovered.*`, '');
    }
    out.push(`**[${formatClock(s.start)}]** ${escapeMd(s.cleanedText)}`, '');
  }
  for (const g of gapsByStart) {
    out.push(`> *Potential gap ${formatClock(g.start)}–${formatClock(g.end)} (${formatDuration(g.length)}) — no speech recovered.*`, '');
  }
  if (untimed.length) {
    out.push('## Untimed imported text', '');
    for (const s of untimed) out.push(escapeMd(s.cleanedText), '');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

export function exportSrt(doc: TranscriptDocument): string {
  const timed = withEffectiveEnds(sortedSegments(doc));
  return timed
    .map((s, i) => `${i + 1}\n${formatSrtTime(s.start)} --> ${formatSrtTime(s.effectiveEnd)}\n${s.cleanedText}\n`)
    .join('\n');
}

export function exportVtt(doc: TranscriptDocument, options: ExportOptions = {}): string {
  const timed = withEffectiveEnds(sortedSegments(doc));
  const estimated = timed.filter((t) => t.endIsEstimated).length;
  const parts = ['WEBVTT', ''];
  if (options.includeHeader !== false) {
    parts.push(
      `NOTE\nGenerated by ${GENERATOR}. ${estimated} of ${timed.length} cue end times are estimated from word count; ` +
        'those cues have an identifier ending in "(end estimated)". Completeness of this transcript is unknown.',
      '',
    );
  }
  timed.forEach((s, i) => {
    const id = s.endIsEstimated ? `${i + 1} (end estimated)` : `${i + 1}`;
    // "-->" is not allowed inside cue text.
    parts.push(`${id}\n${formatVttTime(s.start)} --> ${formatVttTime(s.effectiveEnd)}\n${s.cleanedText.replace(/-->/g, '->')}`, '');
  });
  return `${parts.join('\n').trimEnd()}\n`;
}

const STOP_LABELS: Record<string, string> = {
  completed: 'Completed',
  cancelled: 'Cancelled by user',
  'max-queries': 'Query limit reached',
  'diminishing-returns': 'Stopped: no new results',
  'auth-required': 'Sign-in required',
  'access-denied': 'Access denied',
  'rate-limited': 'Rate limited',
  'endpoint-unavailable': 'Interface unavailable',
  'server-error': 'Server error',
  'malformed-response': 'Unreadable response',
  'network-error': 'Network error',
  'no-captions': 'No captions',
  interrupted: 'Interrupted (page closed or reloaded)',
};

export function stopLabel(code: string): string {
  return STOP_LABELS[code] ?? code;
}

export function exportQualityReport(doc: TranscriptDocument, options: ExportOptions = {}): string {
  const now = options.now ?? new Date();
  const q = analyzeQuality(doc, { now });
  const r = doc.recording;
  const fmt = (v: number | null): string => (v === null ? 'unknown' : formatClock(v));
  const out: string[] = [
    `# Transcript quality report — ${escapeMd(r?.title ?? 'Unknown recording')}`,
    '',
    `Generated ${now.toISOString()} by ${GENERATOR}.`,
    '',
    '## Completeness',
    '',
    `**${q.completeness.status === 'unknown' ? 'Unknown' : 'No data'}.** ${q.completeness.explanation}`,
    '',
    '## Summary',
    '',
    '| Measure | Value |',
    '|---|---|',
    `| Unique speech segments | ${q.segmentCount} |`,
    `| Total words | ${q.totalWords} |`,
    `| First recovered timestamp | ${fmt(q.firstTimestamp)} |`,
    `| Last recovered timestamp | ${fmt(q.lastTimestamp)} |`,
    `| Recording duration | ${q.recordingDuration === null ? 'unknown' : `${fmt(q.recordingDuration)} (${formatDuration(q.recordingDuration)})`} |`,
    `| Observed / estimated end times | ${q.observedEndTimes} / ${q.estimatedEndTimes} |`,
    `| Duplicate segments received | ${q.duplicateCount} |`,
    `| Identifier conflicts | ${q.idConflicts} |`,
    `| Potentially overlapping pairs | ${q.overlapCount} |`,
    `| Excluded OCR / other / malformed items | ${q.discarded.ocr} / ${q.discarded.other} / ${q.discarded.malformed} |`,
    `| Potential gaps ≥ ${q.gapThresholdSec} s | ${q.gaps.length} (total ${formatDuration(q.totalGapSeconds)}) |`,
    `| Searches performed / failed | ${q.queryCount} / ${q.failedQueryCount} |`,
    `| Stop reason | ${q.stopReason ? `${stopLabel(q.stopReason.code)} — ${escapeMd(q.stopReason.message)}` : 'n/a'} |`,
    '',
    '## Sources',
    '',
    ...Object.entries(q.sources).map(([p, n]) => `- ${PROVIDER_LABELS[p as ProviderId]}: ${n} segments`),
    ...(q.importedFiles.length ? ['', `Imported files: ${q.importedFiles.map(escapeMd).join(', ')}`] : []),
    '',
  ];
  if (q.warnings.length) out.push('## Caveats', '', ...q.warnings.map((w) => `- ${w}`), '');
  if (q.gaps.length) {
    out.push('## Potential gaps', '', 'Periods with no recovered speech. These may be silence, board work or pauses.', '', '| From | To | Length | Position |', '|---|---|---|---|');
    for (const g of q.gaps) out.push(`| ${formatClock(g.start)} | ${formatClock(g.end)} | ${formatDuration(g.length)} | ${g.position} |`);
    out.push('');
  }
  if (q.queries.length) {
    out.push('## Query contributions', '', '| # | Query | Returned | Speech | New | Cumulative | Note |', '|---|---|---|---|---|---|---|');
    q.queries.forEach((c, i) => {
      const note = c.status === 'error' ? `error: ${escapeMd(c.error ?? '')}` : c.possiblyTruncated ? 'possibly capped' : '';
      out.push(`| ${i + 1} | ${c.query === '' ? '*(empty)*' : escapeMd(c.query)} | ${c.returnedEvents} | ${c.speechEvents} | ${c.newSegments} | ${c.cumulativeSegments} | ${note} |`);
    });
    out.push('');
  }
  if (q.bins.length) {
    out.push(`## Timeline (segments per ${formatDuration(q.binSizeSec)})`, '', '```');
    const max = Math.max(1, ...q.bins.map((b) => b.segments));
    for (const b of q.bins) out.push(`${formatClock(b.start)} ${'█'.repeat(Math.round((b.segments / max) * 40)).padEnd(40, '·')} ${b.segments}`);
    out.push('```', '');
  }
  const comparison = compareSearchWithCaptions(doc.segments);
  if (comparison) {
    const r = comparison.result;
    const p = (x: number | null): string => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
    out.push(
      '## Agreement with caption track',
      '',
      comparison.explanation,
      '',
      `- Caption segments: ${comparison.referenceSegments}; search-found segments: ${comparison.searchSegments}`,
      `- Caption words also found by search: ${r.matchedReferenceTokens} of ${r.referenceTokens} (${p(r.tokenRecall)})`,
      `- Search words also in captions: ${r.matchedCandidateTokens} of ${r.candidateTokens} (${p(r.tokenPrecision)})`,
      '',
      '| From | To | Caption words | Found by search |',
      '|---|---|---|---|',
      ...r.bins.map((b) => `| ${formatClock(b.start)} | ${formatClock(b.end)} | ${b.referenceTokens} | ${p(b.recall)} |`),
      '',
    );
  }
  if (q.overlaps.length) {
    out.push('## Potential overlaps (first 20)', '');
    for (const o of q.overlaps.slice(0, 20)) {
      out.push(`- ${formatClock(o.a.start)} / ${formatClock(o.b.start)} (${o.reason}${o.crossSource ? ', different sources' : ''}): “${escapeMd(o.a.text.slice(0, 80))}” vs “${escapeMd(o.b.text.slice(0, 80))}”`);
    }
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

export function exportDocument(doc: TranscriptDocument, format: ExportFormat, options: ExportOptions = {}): string {
  switch (format) {
    case 'txt':
      return exportTxt(doc, options);
    case 'txt-plain':
      return exportPlainTxt(doc, options);
    case 'json':
      return exportJson(doc, options);
    case 'csv':
      return exportCsv(doc, options);
    case 'md':
      return exportMarkdown(doc, options);
    case 'srt':
      return exportSrt(doc);
    case 'vtt':
      return exportVtt(doc, options);
    case 'report':
      return exportQualityReport(doc, options);
  }
}

/** Filesystem-safe slug that keeps non-Latin letters. */
export function slugify(text: string, max = 80): string {
  const slug = text
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || 'panopto-recording';
}

export function exportFilename(doc: TranscriptDocument, format: ExportFormat, now: Date = new Date()): string {
  const title = slugify(doc.recording?.title ?? 'panopto-recording');
  const date = (doc.recording?.recordedAt ?? now.toISOString()).slice(0, 10);
  const info = EXPORT_FORMATS.find((f) => f.id === format)!;
  const suffix = format === 'report' ? 'quality-report' : format === 'txt-plain' ? 'transcript-plain' : 'transcript';
  return `${title}_${date}_${suffix}.${info.extension}`;
}
