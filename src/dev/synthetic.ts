/**
 * Synthetic lecture data for tests, the offline evaluation and the viewer's demo mode.
 *
 * Everything here is generated from a seeded pseudo-random generator and a small invented
 * vocabulary. It contains no real lecture content, recording identifiers or session data.
 */

export interface SyntheticSegment {
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface SyntheticLecture {
  title: string;
  durationSec: number;
  segments: SyntheticSegment[];
  /** Intervals deliberately left silent, for gap-detection checks. */
  silences: { start: number; end: number }[];
}

/** Mulberry32: small deterministic PRNG. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const OPENERS = ['so', 'okay so', 'now', 'right', 'and then', 'alright', 'well', 'notice that', 'remember'];
const SUBJECTS = ['the player', 'each agent', 'the mechanism', 'this strategy', 'the auction', 'our model', 'the buyer', 'every bidder', 'the designer', 'this function'];
const VERBS = ['chooses', 'maximizes', 'compares', 'reports', 'updates', 'computes', 'prefers', 'receives', 'selects', 'bounds'];
const OBJECTS = ['a best response', 'the expected utility', 'its private value', 'the reserve price', 'a mixed strategy', 'the social welfare', 'an equilibrium', 'the payment rule', 'the outcome', 'a lower bound'];
const TAILS = ['in this example', 'on the next slide', 'for any profile', 'with high probability', 'at the end', 'as we saw last time', 'given the others', 'in the worst case', 'if you think about it', ''];
const FILLERS = ['is that clear', 'any questions so far', 'let me write this down', 'okay', 'good', 'does that make sense'];

function pick<T>(rand: () => number, list: readonly T[]): T {
  return list[Math.floor(rand() * list.length)]!;
}

function sentence(rand: () => number): string {
  if (rand() < 0.12) return pick(rand, FILLERS);
  const parts = [pick(rand, OPENERS), pick(rand, SUBJECTS), pick(rand, VERBS), pick(rand, OBJECTS), pick(rand, TAILS)];
  return parts.filter(Boolean).join(' ');
}

function hexId(rand: () => number): string {
  const hex = (n: number): string =>
    Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
}

export function generateLecture(seed = 7, durationSec = 4800, title = 'Synthetic Lecture 7: Mechanism Design Basics'): SyntheticLecture {
  const rand = prng(seed);
  const silences = [
    { start: Math.round(durationSec * 0.35), end: Math.round(durationSec * 0.35) + 150 },
    { start: Math.round(durationSec * 0.72), end: Math.round(durationSec * 0.72) + 75 },
  ];
  const segments: SyntheticSegment[] = [];
  let t = 4 + rand() * 6;
  while (t < durationSec - 20) {
    const inSilence = silences.find((s) => t >= s.start && t < s.end);
    if (inSilence) {
      t = inSilence.end + 1 + rand() * 3;
      continue;
    }
    const text = sentence(rand);
    const length = Math.max(1, text.split(' ').length / 2.6);
    segments.push({ id: hexId(rand), start: Math.round(t * 100) / 100, end: Math.round((t + length) * 100) / 100, text });
    t += length + 0.3 + rand() * 2.5;
  }
  return { title, durationSec, segments, silences };
}

export interface SimulatedSearchOptions {
  /** Maximum events returned per query (models server-side truncation). */
  cap?: number;
  /** How the simulated server answers an empty query. */
  emptyQuery?: 'all' | 'none';
  /** Wrap matched words in highlight markup, like a search UI would. */
  highlight?: boolean;
  /** Add OCR events that the parser must exclude. */
  includeOcr?: boolean;
}

/** A Panopto-shaped search response computed from a synthetic lecture. */
export function simulateSearch(lecture: SyntheticLecture, query: string, options: SimulatedSearchOptions = {}): unknown {
  const q = query.trim().toLowerCase();
  const cap = options.cap ?? Number.POSITIVE_INFINITY;
  const wordRe = q ? new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i') : null;
  const matches = lecture.segments.filter((s) => (wordRe ? wordRe.test(s.text) : options.emptyQuery === 'all'));
  const events: Record<string, unknown>[] = [];
  if (options.includeOcr && q) {
    events.push({ Data: `Slide text mentioning ${q}`, EventTargetType: 'OCR', PublicId: `ocr-${q}`, Time: 100 });
  }
  for (const s of matches) {
    events.push({
      Data: options.highlight && wordRe ? s.text.replace(new RegExp(`\\b(${q})\\b`, 'gi'), '<span class="highlight">$1</span>') : s.text,
      EventTargetType: 'MachineTranscript',
      PublicId: s.id,
      Time: s.start,
    });
  }
  // The cap applies to the whole response, as a server-side result limit would.
  return { Error: false, ErrorMessage: null, Events: events.slice(0, cap) };
}

/** A caption-track response computed from a synthetic lecture. */
export function simulateCaptions(lecture: SyntheticLecture): unknown {
  return lecture.segments.map((s) => ({ Caption: s.text, Time: s.start, CaptionDuration: Math.round((s.end - s.start) * 100) / 100 }));
}
