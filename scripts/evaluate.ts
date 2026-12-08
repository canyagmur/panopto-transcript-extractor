/**
 * Reproducible offline evaluation of acquisition strategies on SYNTHETIC lectures.
 *
 *   npm run evaluate
 *
 * It answers engineering questions: how fast do common-word queries saturate, how does a
 * per-query result cap change that, and how much does an empty query help if a server answers it?
 * It says nothing about real Panopto deployments. The real numbers must come from the manual
 * test checklist (docs/TESTING.md).
 */
import { compareToReference } from '../src/core/evaluation';
import { analyzeQuality } from '../src/core/quality';
import { createDocument } from '../src/core/reconstruction';
import { generateLecture, simulateCaptions, simulateSearch, type SimulatedSearchOptions } from '../src/dev/synthetic';
import { acquireCaptions } from '../src/providers/captionsProvider';
import type { HttpClient } from '../src/providers/http';
import { DEFAULT_QUERIES, defaultTemplate, runSearchJob, sanitizeOptions } from '../src/providers/searchProvider';

const RID = '00000000-0000-4000-a000-000000000000';

function server(handler: (fields: Record<string, string>) => unknown): HttpClient {
  const respond = async (fields: Record<string, string>) => ({
    status: 200,
    redirected: false,
    finalUrl: '',
    contentType: 'application/json',
    bodyText: JSON.stringify(handler(fields)),
  });
  return { postForm: async (_path, fields) => respond(fields), get: async (_path, params) => respond(params) };
}

interface Scenario {
  name: string;
  search: SimulatedSearchOptions;
  queries: string[];
}

const commonWords = DEFAULT_QUERIES.slice(1);
const scenarios: Scenario[] = [
  { name: 'Common words, no cap', search: { emptyQuery: 'none' }, queries: commonWords },
  { name: 'Common words, cap 100/query', search: { emptyQuery: 'none', cap: 100 }, queries: commonWords },
  { name: 'Common words, cap 50/query', search: { emptyQuery: 'none', cap: 50 }, queries: commonWords },
  { name: 'Empty query answered with all + words', search: { emptyQuery: 'all' }, queries: ['', ...commonWords] },
  { name: 'Only 2 words ("the", "and")', search: { emptyQuery: 'none' }, queries: ['the', 'and'] },
];

const seeds = [1, 2, 3, 4, 5];
const pct = (x: number | null): string => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

console.log('# Synthetic acquisition evaluation\n');
console.log(`Lectures: ${seeds.length} synthetic lectures (seeds ${seeds.join(', ')}), 80 min each, two deliberate silences each.`);
console.log('Ground truth is known only because the data is synthetic.\n');
console.log('| Scenario | Queries | True segments (mean) | Recovered (mean) | Segment recall | Token recall vs captions | Silences flagged as gaps | Queries to reach 95% of final |');
console.log('|---|---|---|---|---|---|---|---|');

for (const scenario of scenarios) {
  let trueTotal = 0;
  let recovered = 0;
  let tokenRecallSum = 0;
  let silencesFlagged = 0;
  let silencesTotal = 0;
  let saturationSum = 0;
  for (const seed of seeds) {
    const lecture = generateLecture(seed, 4800);
    const doc = createDocument();
    doc.recording = { recordingId: RID, title: 'synthetic', durationSec: lecture.durationSec, recordedAt: null, hasCaptions: true, captionLanguages: [] };
    await runSearchJob({
      http: server((f) => simulateSearch(lecture, f.query ?? '', scenario.search)),
      doc,
      recordingId: RID,
      template: defaultTemplate(),
      options: sanitizeOptions({ queries: scenario.queries, maxQueries: 60, stopAfterZeroNew: 0 }),
      signal: new AbortController().signal,
      sleep: async () => {},
      onProgress: () => {},
    });
    const reference = createDocument();
    await acquireCaptions(server(() => simulateCaptions(lecture)), reference, RID, '0');
    const evaluation = compareToReference(doc.segments, reference.segments, { toleranceSec: 5 });
    const quality = analyzeQuality(doc);
    trueTotal += lecture.segments.length;
    recovered += doc.segments.length;
    tokenRecallSum += evaluation.tokenRecall ?? 0;
    for (const s of lecture.silences) {
      silencesTotal += 1;
      if (quality.gaps.some((g) => g.start <= s.start + 5 && g.end >= s.end - 5)) silencesFlagged += 1;
    }
    const final = doc.segments.length;
    const idx = quality.queries.findIndex((q) => q.cumulativeSegments >= 0.95 * final);
    saturationSum += idx + 1;
  }
  const n = seeds.length;
  console.log(
    `| ${scenario.name} | ${scenario.queries.length} | ${(trueTotal / n).toFixed(0)} | ${(recovered / n).toFixed(0)} | ${pct(recovered / trueTotal)} | ${pct(tokenRecallSum / n)} | ${silencesFlagged}/${silencesTotal} | ${(saturationSum / n).toFixed(1)} |`,
  );
}

console.log('\nNotes:');
console.log('- "Segment recall" is only computable here because the synthetic ground truth is known; the extension never reports it for real recordings.');
console.log('- The synthetic vocabulary is small and repetitive, so common words saturate faster than in real lectures; treat absolute numbers as illustrative.');
