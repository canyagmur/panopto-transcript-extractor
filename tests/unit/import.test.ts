import { describe, expect, it } from 'vitest';
import { createDocument } from '../../src/core/reconstruction';
import { importIntoDocument, parseImportFile } from '../../src/providers/importProvider';
import { FIXED_NOW, fixture } from '../helpers';

describe('format detection', () => {
  it.each([
    ['search-response-basic.json', 'panopto-search'],
    ['captions-response.json', 'panopto-captions'],
    ['sample.har', 'har'],
    ['sample.srt', 'srt'],
    ['sample.vtt', 'vtt'],
    ['sample-timestamped.txt', 'txt'],
  ])('%s → %s', (name, format) => {
    const r = parseImportFile(name, fixture(name));
    expect(r.ok && r.format).toBe(format);
  });

  it('detects by content when the extension is missing or wrong', () => {
    expect(parseImportFile('noext', fixture('sample.vtt'))).toMatchObject({ ok: true, format: 'vtt' });
    expect(parseImportFile('captions.txt', fixture('sample.srt'))).toMatchObject({ ok: true, format: 'srt' });
  });

  it('accepts an array of search responses', () => {
    const combined = `[${fixture('search-response-basic.json')},${fixture('search-response-and.json')}]`;
    const r = parseImportFile('all.json', combined);
    expect(r.ok && r.batches.length).toBe(2);
  });

  it('extracts the query from HAR post data', () => {
    const r = parseImportFile('session.har', fixture('sample.har'));
    expect(r.ok && r.batches[0]!.query).toBe('and');
  });

  it('reports unusable files clearly', () => {
    expect(parseImportFile('a.json', '{"hello": 1}')).toMatchObject({ ok: false });
    expect(parseImportFile('a.json', '{broken')).toMatchObject({ ok: false, error: 'The file is not valid JSON.' });
    expect(parseImportFile('a.txt', '   ')).toMatchObject({ ok: false, error: 'The file is empty.' });
    expect(parseImportFile('a.har', '{"log":{"entries":[]}}')).toMatchObject({ ok: false });
    expect(parseImportFile('err.json', fixture('search-response-error.json'))).toMatchObject({ ok: false });
  });
});

describe('importIntoDocument (offline merging of multiple sources)', () => {
  it('merges several files, deduplicates across them and logs search batches as queries', () => {
    const doc = createDocument(FIXED_NOW);
    const a = importIntoDocument(doc, 'the.json', fixture('search-response-basic.json'), FIXED_NOW);
    const b = importIntoDocument(doc, 'session.har', fixture('sample.har'), FIXED_NOW);
    const c = importIntoDocument(doc, 'captions.srt', fixture('sample.srt'), FIXED_NOW);
    expect(a).toMatchObject({ format: 'panopto-search', added: 3, duplicates: 0 });
    expect(b).toMatchObject({ format: 'har', added: 1, duplicates: 1 });
    expect(c).toMatchObject({ format: 'srt', added: 3 });
    expect(doc.segments).toHaveLength(7);
    expect(doc.importedFiles).toEqual(['the.json', 'session.har', 'captions.srt']);
    expect(doc.queryLog.map((q) => [q.query, q.newSegments])).toEqual([
      ['(imported: the.json)', 3],
      ['and', 1],
    ]);
    expect(doc.discarded).toMatchObject({ ocr: 1, other: 1 });
    expect(doc.segments.every((s) => s.provenance.provider === 'import')).toBe(true);
  });

  it('importing the same file twice adds nothing new', () => {
    const doc = createDocument();
    importIntoDocument(doc, 'x.vtt', fixture('sample.vtt'));
    const again = importIntoDocument(doc, 'x.vtt', fixture('sample.vtt'));
    expect(again).toMatchObject({ added: 0, duplicates: 3 });
  });

  it('returns an error summary without modifying the document for bad files', () => {
    const doc = createDocument();
    const r = importIntoDocument(doc, 'bad.json', 'nope{');
    expect(r.error).toBeDefined();
    expect(doc.segments).toHaveLength(0);
    expect(doc.importedFiles).toHaveLength(0);
  });
});
