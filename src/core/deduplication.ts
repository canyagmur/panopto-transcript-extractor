import { normalizeForComparison, tokenize } from './normalization';

/**
 * Deduplication strategy
 * ----------------------
 * 1. If a segment has a stable source identifier (Panopto `PublicId`), it is matched by that id.
 * 2. Independently, every segment gets a content fingerprint: start time bucketed to 0.1 s plus
 *    comparison-normalized text. A fingerprint match is treated as a duplicate even when ids are
 *    missing or differ, which handles sources without ids (SRT/VTT/TXT imports) and
 *    inconsistent ids. Neighbouring time buckets are checked too, so 12.449 s and 12.451 s match.
 *
 * Segments that merely *overlap* (similar text at nearby times, e.g. the same sentence from
 * captions and from machine transcription) are NOT merged. They are reported by the quality
 * analysis, because silently merging them could drop real speech.
 */

const TIME_BUCKET = 0.1;

export function timeBucket(seconds: number): number {
  return Math.round(seconds / TIME_BUCKET);
}

export function idKey(id: string): string {
  return `id:${id}`;
}

/** Fingerprint keys to look up for a segment (its own bucket and the two neighbours). */
export function fingerprintCandidates(start: number | null, cleanedText: string): string[] {
  const text = normalizeForComparison(cleanedText);
  if (start === null) return [`fp:untimed:${text}`];
  const b = timeBucket(start);
  return [b, b - 1, b + 1].map((bucket) => `fp:${bucket}:${text}`);
}

/** The canonical fingerprint stored for a segment. */
export function fingerprint(start: number | null, cleanedText: string): string {
  return fingerprintCandidates(start, cleanedText)[0]!;
}

/**
 * Token-set similarity in [0, 1]: the overlap coefficient |A ∩ B| / min(|A|, |B|).
 * Using the minimum makes a fragment fully contained in a longer segment score 1.
 */
export function textSimilarity(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const token of ta) if (tb.has(token)) shared += 1;
  return shared / Math.min(ta.size, tb.size);
}
