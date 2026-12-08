import type { PageKind } from '../types/transcript';

/**
 * Recognize Panopto recording pages from their URL. Detection uses the path, not the host, so it works
 * on institution-specific domains (e.g. `<school>.hosted.panopto.com`, `panopto.<school>.edu`).
 */

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PageDetection {
  kind: PageKind;
  recordingId: string | null;
  origin: string | null;
  /** Human-readable explanation when the page is unsupported. */
  reason?: string;
}

export function detectFromUrl(rawUrl: string): PageDetection {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { kind: 'unsupported', recordingId: null, origin: null, reason: 'This page has no valid address.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { kind: 'unsupported', recordingId: null, origin: null, reason: 'Open a Panopto recording in a normal browser tab.' };
  }
  const path = url.pathname;
  const isViewer = /\/Panopto\/Pages\/Viewer\.aspx$/i.test(path);
  const isEmbed = /\/Panopto\/Pages\/Embed\.aspx$/i.test(path);
  if (!isViewer && !isEmbed) {
    return {
      kind: 'unsupported',
      recordingId: null,
      origin: url.origin,
      reason: 'This is not a Panopto recording page. Open a recording (an address containing /Panopto/Pages/Viewer.aspx?id=…).',
    };
  }
  const id = url.searchParams.get('id') ?? url.searchParams.get('Id') ?? url.searchParams.get('ID');
  if (!id || !GUID.test(id)) {
    return { kind: 'unsupported', recordingId: null, origin: url.origin, reason: 'This Panopto page does not identify a single recording.' };
  }
  return { kind: isViewer ? 'viewer' : 'embed', recordingId: id.toLowerCase(), origin: url.origin };
}

/** Find embedded Panopto players (e.g. inside an LMS page) so the user can be sent to them directly. */
export function findEmbeddedRecordings(iframeSrcs: string[]): string[] {
  const out: string[] = [];
  for (const src of iframeSrcs) {
    const d = detectFromUrl(src);
    if (d.recordingId && d.origin) out.push(`${d.origin}/Panopto/Pages/Viewer.aspx?id=${d.recordingId}`);
  }
  return [...new Set(out)];
}
