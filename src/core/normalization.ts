/**
 * Text normalization. Pure functions with no DOM dependency so they run in content scripts,
 * extension pages and Node tests alike.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  times: '×',
  divide: '÷',
  deg: '°',
  plusmn: '±',
  le: '≤',
  ge: '≥',
  ne: '≠',
  eacute: 'é',
  egrave: 'è',
  agrave: 'à',
  uuml: 'ü',
  ouml: 'ö',
  auml: 'ä',
  ccedil: 'ç',
};

/** Decode named, decimal and hexadecimal HTML character references. Unknown entities are kept. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith('#')) {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const decoded = NAMED_ENTITIES[body.toLowerCase()];
    return decoded ?? match;
  });
}

/**
 * Remove HTML markup such as search-hit highlighting (`<b>`, `<span class="highlight">`, `<em>`).
 *
 * Only things that look like tags (`<` immediately followed by a tag name or `/`) are removed, so
 * spoken text such as "a < b" survives. Line-break tags become spaces.
 */
export function stripHtml(input: string): string {
  return input
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

/** Collapse all whitespace (including non-breaking spaces) to single spaces and trim. */
export function normalizeWhitespace(input: string): string {
  return input.replace(/[\s ​]+/g, ' ').trim();
}

/** Produce the cleaned text of a segment. The original is preserved separately by the caller. */
export function cleanSegmentText(original: string): string {
  // Strip tags before decoding so that encoded text like "&lt;b&gt;" is kept as literal text.
  return normalizeWhitespace(decodeHtmlEntities(stripHtml(original)));
}

/** Text form used only for comparison and deduplication (never shown to users). */
export function normalizeForComparison(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Word tokens for counting and similarity. */
export function tokenize(text: string): string[] {
  const normalized = normalizeForComparison(text);
  return normalized ? normalized.split(' ') : [];
}

export function wordCount(text: string): number {
  return tokenize(text).length;
}
