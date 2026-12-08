/** Time formatting and parsing helpers. All times are in seconds. */

function split(totalSeconds: number): { h: number; m: number; s: number; ms: number } {
  const safe = Math.max(0, totalSeconds);
  let totalMs = Math.round(safe * 1000);
  const h = Math.floor(totalMs / 3_600_000);
  totalMs -= h * 3_600_000;
  const m = Math.floor(totalMs / 60_000);
  totalMs -= m * 60_000;
  const s = Math.floor(totalMs / 1000);
  const ms = totalMs - s * 1000;
  return { h, m, s, ms };
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** `HH:MM:SS` — used in TXT, Markdown and CSV exports. */
export function formatClock(seconds: number): string {
  const { h, m, s } = split(Math.floor(Math.max(0, seconds)));
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/** Compact `M:SS` or `H:MM:SS` for display. */
export function formatShort(seconds: number): string {
  const { h, m, s } = split(Math.floor(Math.max(0, seconds)));
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** `HH:MM:SS,mmm` (SubRip). */
export function formatSrtTime(seconds: number): string {
  const { h, m, s, ms } = split(seconds);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

/** `HH:MM:SS.mmm` (WebVTT). */
export function formatVttTime(seconds: number): string {
  const { h, m, s, ms } = split(seconds);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
}

/** Human duration such as "1 h 20 min" or "45 s". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'unknown';
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${m} min`;
  return s ? `${m} min ${s} s` : `${m} min`;
}

/**
 * Parse `[H]H:MM:SS[.,mmm]` or `M:SS[.,mmm]` into seconds. Returns null on failure.
 * Also accepts a bare number of seconds.
 */
export function parseClock(input: string): number | null {
  const text = input.trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(text);
  if (!match) return null;
  const h = match[1] ? Number(match[1]) : 0;
  const m = Number(match[2]);
  const s = Number(match[3]);
  if (m >= 60 && match[1] !== undefined) return null;
  if (s >= 60) return null;
  const frac = match[4] ? Number(match[4].padEnd(3, '0')) / 1000 : 0;
  return h * 3600 + m * 60 + s + frac;
}
