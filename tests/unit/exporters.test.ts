import { describe, expect, it } from 'vitest';
import { createDocument, mergeSegments } from '../../src/core/reconstruction';
import {
  csvCell,
  exportCsv,
  exportDocument,
  exportFilename,
  exportJson,
  exportMarkdown,
  exportPlainTxt,
  exportQualityReport,
  exportSrt,
  exportTxt,
  exportVtt,
  EXPORT_FORMATS,
  slugify,
} from '../../src/exporters';
import { parseImportFile } from '../../src/providers/importProvider';
import { parseSrt, parseVtt } from '../../src/parsers/subtitles';
import type { SegmentInput, TranscriptDocument } from '../../src/types/transcript';
import { FIXED_NOW } from '../helpers';

const speech = (start: number | null, text: string, end: number | null = null, id: string | null = null): SegmentInput => ({ id, start, end, text, kind: 'speech' });

function sampleDoc(): TranscriptDocument {
  const doc = createDocument(FIXED_NOW);
  doc.recording = { recordingId: 'r', title: 'Lecture 5: Auctions / Mechanisms?', durationSec: 200, recordedAt: '2026-02-10T09:00:00.000Z', hasCaptions: false, captionLanguages: [] };
  mergeSegments(doc, [speech(65.2, 'Second, with "quotes"', 68, 'id-2'), speech(1.5, 'First <b>line</b> &amp; more', null, 'id-1'), speech(150, '=SUM(A1) looks like a formula', null, 'id-3')], {
    provider: 'search-auto',
    query: 'line',
    now: FIXED_NOW,
  });
  return doc;
}

describe('text exports', () => {
  it('TXT with timestamps is chronological and uses cleaned text', () => {
    const out = exportTxt(sampleDoc(), { now: FIXED_NOW, includeHeader: false });
    expect(out).toBe('[00:00:01] First line & more\n[00:01:05] Second, with "quotes"\n[00:02:30] =SUM(A1) looks like a formula\n');
  });

  it('TXT header states that completeness is unknown', () => {
    expect(exportTxt(sampleDoc(), { now: FIXED_NOW })).toMatch(/# Completeness: unknown/);
  });

  it('plain TXT splits paragraphs at long pauses and has no timestamps', () => {
    const out = exportPlainTxt(sampleDoc(), { now: FIXED_NOW, includeHeader: false });
    expect(out).toBe('First line & more\n\nSecond, with "quotes"\n\n=SUM(A1) looks like a formula\n');
    expect(out).not.toMatch(/\d\d:\d\d/);
  });

  it('Markdown includes potential-gap markers and escapes markup', () => {
    const out = exportMarkdown(sampleDoc(), { now: FIXED_NOW });
    expect(out).toMatch(/^# Lecture 5: Auctions \/ Mechanisms\?/);
    expect(out).toMatch(/Potential gap 00:00:0\d–00:01:05/);
    expect(out).toContain('**[00:00:01]** First line & more');
  });
});

describe('structured exports', () => {
  it('JSON keeps original and cleaned text, provenance and estimated-end flags', () => {
    const parsed = JSON.parse(exportJson(sampleDoc(), { now: FIXED_NOW }));
    expect(parsed.schema).toBe('panopto-transcript-extractor/transcript');
    expect(parsed.segments).toHaveLength(3);
    expect(parsed.segments[0]).toMatchObject({ index: 1, segmentId: 'id-1', start: 1.5, endIsEstimated: true, originalText: 'First <b>line</b> &amp; more', cleanedText: 'First line & more', queries: ['line'] });
    expect(parsed.segments[1]).toMatchObject({ end: 68, endIsEstimated: false });
    expect(parsed.quality.completeness.status).toBe('unknown');
    expect(parsed.quality.bins).toBeUndefined();
  });

  it('JSON export round-trips through the importer', () => {
    const json = exportJson(sampleDoc(), { now: FIXED_NOW });
    const imported = parseImportFile('x.json', json);
    expect(imported.ok && imported.format).toBe('extension-json');
    if (!imported.ok) return;
    const segs = imported.batches[0]!.segments;
    expect(segs).toHaveLength(3);
    expect(segs[0]).toMatchObject({ id: 'id-1', start: 1.5, end: null, text: 'First <b>line</b> &amp; more' });
    expect(segs[1]).toMatchObject({ end: 68 });
  });

  it('CSV quotes fields and guards against formula injection', () => {
    const out = exportCsv(sampleDoc(), { now: FIXED_NOW });
    const lines = out.trimEnd().split('\r\n');
    expect(lines[0]).toBe('index,start_seconds,start,end_seconds,end_is_estimated,text,original_text,source,queries,segment_id');
    expect(lines[2]).toContain('"Second, with ""quotes"""');
    expect(lines[3]).toContain("'=SUM(A1) looks like a formula");
    expect(csvCell(null)).toBe('');
    expect(csvCell('-1 point')).toBe("'-1 point");
    expect(csvCell(-1)).toBe('-1');
  });
});

describe('subtitle exports', () => {
  it('SRT is valid and re-parses to the same start times', () => {
    const out = exportSrt(sampleDoc());
    expect(out.startsWith('1\n00:00:01,500 --> ')).toBe(true);
    const reparsed = parseSrt(out);
    expect(reparsed.malformed).toBe(0);
    expect(reparsed.segments.map((s) => s.start)).toEqual([1.5, 65.2, 150]);
  });

  it('VTT marks estimated end times in cue identifiers and a NOTE block', () => {
    const out = exportVtt(sampleDoc());
    expect(out.startsWith('WEBVTT\n\nNOTE\n')).toBe(true);
    expect(out).toContain('1 (end estimated)\n00:00:01.500 --> ');
    expect(out).toContain('\n2\n00:01:05.200 --> 00:01:08.000\n');
    const reparsed = parseVtt(out);
    expect(reparsed.segments.map((s) => s.end)).toEqual([null, 68, null]);
  });

  it('subtitle exports skip untimed segments', () => {
    const doc = sampleDoc();
    mergeSegments(doc, [speech(null, 'untimed note')], { provider: 'import' });
    expect(exportSrt(doc)).not.toContain('untimed note');
    expect(exportTxt(doc, { includeHeader: false })).toContain('untimed note');
  });
});

describe('quality report export', () => {
  it('contains completeness, summary, sources and query contributions', () => {
    const doc = sampleDoc();
    doc.queryLog.push({ provider: 'search-auto', query: '', at: '', status: 'ok', returnedEvents: 3, speechEvents: 3, newSegments: 3, duplicateSegments: 0 });
    const out = exportQualityReport(doc, { now: FIXED_NOW });
    expect(out).toContain('## Completeness');
    expect(out).toContain('**Unknown.**');
    expect(out).toContain('| Unique speech segments | 3 |');
    expect(out).toContain('Automated search: 3 segments');
    expect(out).toContain('| 1 | *(empty)* | 3 | 3 | 3 | 3 |  |');
  });
});

describe('filenames and dispatch', () => {
  it('builds meaningful, safe filenames from title and recording date', () => {
    expect(exportFilename(sampleDoc(), 'srt')).toBe('Lecture-5-Auctions-Mechanisms_2026-02-10_transcript.srt');
    expect(exportFilename(sampleDoc(), 'report')).toBe('Lecture-5-Auctions-Mechanisms_2026-02-10_quality-report.md');
    expect(exportFilename(createDocument(), 'txt', FIXED_NOW)).toBe('panopto-recording_2026-03-01_transcript.txt');
    expect(slugify('Ders 3: Oyun Kuramı — Giriş')).toBe('Ders-3-Oyun-Kuramı-Giriş');
    expect(slugify('***')).toBe('panopto-recording');
  });

  it('every listed format produces output', () => {
    const doc = sampleDoc();
    for (const f of EXPORT_FORMATS) expect(exportDocument(doc, f.id, { now: FIXED_NOW }).length).toBeGreaterThan(10);
  });

  it('exports of an empty document do not throw', () => {
    const doc = createDocument();
    for (const f of EXPORT_FORMATS) expect(() => exportDocument(doc, f.id)).not.toThrow();
  });
});
