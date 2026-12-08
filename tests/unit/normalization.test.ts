import { describe, expect, it } from 'vitest';
import { cleanSegmentText, decodeHtmlEntities, normalizeForComparison, stripHtml, tokenize, wordCount } from '../../src/core/normalization';
import { formatClock, formatDuration, formatShort, formatSrtTime, formatVttTime, parseClock } from '../../src/core/time';

describe('HTML removal', () => {
  it('removes search-highlight markup but keeps the words', () => {
    expect(stripHtml('talk about <span class="highlight">the</span> model')).toBe('talk about the model');
    expect(stripHtml('<b>The</b> <em>basic</em> model<br/>next')).toBe('The basic model next');
  });

  it('does not remove comparison operators in spoken text', () => {
    expect(stripHtml('if a < b and c > d')).toBe('if a < b and c > d');
  });

  it('removes script/style blocks and comments entirely', () => {
    expect(stripHtml('x<script>alert(1)</script>y<!-- c -->z')).toBe('x yz');
  });
});

describe('HTML entity decoding', () => {
  it('decodes named, decimal and hex entities', () => {
    expect(decodeHtmlEntities('A &amp; B &lt;3 &#8212; &#x2019; &nbsp;')).toBe('A & B <3 — ’  ');
  });

  it('keeps unknown or invalid entities verbatim', () => {
    expect(decodeHtmlEntities('&unknown; &#0; &#xFFFFFFF;')).toBe('&unknown; &#0; &#xFFFFFFF;');
  });
});

describe('cleanSegmentText', () => {
  it('strips tags before decoding so encoded markup stays as literal text', () => {
    expect(cleanSegmentText('players &lt;i&gt; and <b>j</b>')).toBe('players <i> and j');
  });

  it('collapses whitespace including non-breaking spaces', () => {
    expect(cleanSegmentText('  hello\n\t world&nbsp; ')).toBe('hello world');
  });
});

describe('comparison helpers', () => {
  it('normalizes case, punctuation and quotes', () => {
    expect(normalizeForComparison('It’s  THE Model!')).toBe("it's the model");
    expect(tokenize('Hello, world. Hello?')).toEqual(['hello', 'world', 'hello']);
    expect(wordCount('')).toBe(0);
    expect(wordCount('Größe und Maß')).toBe(3);
  });
});

describe('time helpers', () => {
  it('formats clocks and subtitle times', () => {
    expect(formatClock(3723.9)).toBe('01:02:03');
    expect(formatShort(65)).toBe('1:05');
    expect(formatShort(3725)).toBe('1:02:05');
    expect(formatSrtTime(3723.456)).toBe('01:02:03,456');
    expect(formatVttTime(0.5)).toBe('00:00:00.500');
    expect(formatSrtTime(59.9996)).toBe('00:01:00,000');
    expect(formatDuration(4800)).toBe('1 h 20 min');
    expect(formatDuration(45)).toBe('45 s');
  });

  it('parses clock strings and rejects invalid ones', () => {
    expect(parseClock('01:02:03,250')).toBeCloseTo(3723.25);
    expect(parseClock('2:05')).toBe(125);
    expect(parseClock('00:03.5')).toBeCloseTo(3.5);
    expect(parseClock('12.75')).toBe(12.75);
    expect(parseClock('1:75')).toBeNull();
    expect(parseClock('abc')).toBeNull();
  });
});
