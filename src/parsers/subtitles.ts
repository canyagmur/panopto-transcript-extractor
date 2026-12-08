import type { SegmentInput } from '../types/transcript';
import { parseClock } from '../core/time';

/** Parsers for SRT, WebVTT and plain-text transcripts. All are line-based and tolerant. */

export interface TextParseResult {
  segments: SegmentInput[];
  malformed: number;
  warnings: string[];
}

const ARROW = /^\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})/;

function splitBlocks(text: string): string[][] {
  return text
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((block) => block.split('\n').filter((line, i, arr) => !(i === arr.length - 1 && line.trim() === '')))
    .filter((block) => block.some((line) => line.trim() !== ''));
}

/** Remove SSA-style override tags such as `{\an8}` that some SRT files contain. */
const stripSsa = (s: string): string => s.replace(/\{\\[^}]*\}/g, '');

export function parseSrt(text: string): TextParseResult {
  const segments: SegmentInput[] = [];
  let malformed = 0;
  for (const block of splitBlocks(text)) {
    const timeIndex = block.findIndex((line) => ARROW.test(line));
    if (timeIndex === -1) {
      malformed += 1;
      continue;
    }
    const match = ARROW.exec(block[timeIndex]!)!;
    const start = parseClock(match[1]!);
    const end = parseClock(match[2]!);
    const body = block.slice(timeIndex + 1).map(stripSsa).join(' ').trim();
    if (start === null || !body) {
      malformed += 1;
      continue;
    }
    segments.push({ id: null, start, end, text: body, kind: 'speech', rawType: 'SRT' });
  }
  return { segments, malformed, warnings: [] };
}

/** Remove WebVTT cue-text markup but keep the spoken words (voice spans keep their text). */
function cleanVttText(s: string): string {
  return s.replace(/<\d{1,3}:\d{2}(?::\d{2})?\.\d{3}>/g, '');
}

export function parseVtt(text: string): TextParseResult {
  const segments: SegmentInput[] = [];
  const warnings: string[] = [];
  let malformed = 0;
  const blocks = splitBlocks(text);
  if (!blocks.length || !/^WEBVTT/.test(blocks[0]![0]!.trim())) warnings.push('File does not start with a WEBVTT header.');
  for (const block of blocks) {
    const first = block[0]!.trim();
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(first)) continue;
    const timeIndex = block.findIndex((line) => ARROW.test(line));
    if (timeIndex === -1 || timeIndex > 1) {
      malformed += 1;
      continue;
    }
    const match = ARROW.exec(block[timeIndex]!)!;
    const start = parseClock(match[1]!);
    const end = parseClock(match[2]!);
    const body = cleanVttText(block.slice(timeIndex + 1).join(' ')).trim();
    if (start === null || !body) {
      malformed += 1;
      continue;
    }
    const cueId = timeIndex === 1 ? block[0]!.trim() : null;
    // Our own VTT export marks estimated ends in the cue id; do not import those as observed ends.
    const endEstimated = cueId !== null && /end estimated/i.test(cueId);
    segments.push({ id: null, start, end: endEstimated ? null : end, text: body, kind: 'speech', rawType: 'WebVTT' });
  }
  return { segments, malformed, warnings };
}

/**
 * Plain text. Lines that begin with a timestamp (`[00:01:02]`, `00:01:02`, `(1:02)`, `1:02 -`)
 * become timed segments; continuation lines are appended to the previous segment. Text without any
 * timestamps is imported as untimed paragraphs (not placed on the timeline).
 */
export function parseTxt(text: string): TextParseResult {
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const stamp = /^\s*[[(]?((?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\])]?\s*(?:[-–—:|]\s*)?(.*)$/;
  const timed: SegmentInput[] = [];
  let sawTimestamp = false;
  for (const line of lines) {
    if (line.trim().startsWith('#')) continue; // header/comment lines of our own export
    const m = stamp.exec(line);
    const seconds = m ? parseClock(m[1]!) : null;
    if (m && seconds !== null) {
      sawTimestamp = true;
      timed.push({ id: null, start: seconds, end: null, text: m[2]!.trim(), kind: 'speech', rawType: 'TXT' });
    } else if (line.trim() && timed.length) {
      const last = timed[timed.length - 1]!;
      last.text = `${last.text} ${line.trim()}`.trim();
    } else if (line.trim() && !sawTimestamp) {
      timed.push({ id: null, start: null, end: null, text: line.trim(), kind: 'speech', rawType: 'TXT' });
    }
  }
  if (sawTimestamp) {
    // Untimed lines that appeared before the first timestamp are kept as a single untimed preamble.
    return { segments: timed.filter((s) => s.text.trim()), malformed: timed.filter((s) => !s.text.trim()).length, warnings: [] };
  }
  // No timestamps at all: one untimed segment per paragraph.
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.split('\n').filter((l) => !l.trim().startsWith('#')).join(' ').trim())
    .filter(Boolean);
  return {
    segments: paragraphs.map((p) => ({ id: null, start: null, end: null, text: p, kind: 'speech' as const, rawType: 'TXT' })),
    malformed: 0,
    warnings: ['The text file has no timestamps. It was imported as untimed text and is not shown on the timeline.'],
  };
}
