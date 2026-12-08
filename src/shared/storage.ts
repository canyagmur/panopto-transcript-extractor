import { isTranscriptDocument } from '../core/reconstruction';
import type { TranscriptDocument } from '../types/transcript';

/**
 * Transcript persistence in `chrome.storage.session`: in memory only, cleared when the browser
 * closes, never synced. This preserves partial results if the popup closes or a job is interrupted,
 * without keeping lecture content on disk. Users keep data by exporting it.
 */

export const STORAGE_PREFIX = 'pte:doc:';

export function storageKeyFor(origin: string, recordingId: string): string {
  return `${STORAGE_PREFIX}${origin}|${recordingId}`;
}

export async function saveDocument(key: string, doc: TranscriptDocument): Promise<void> {
  await chrome.storage.session.set({ [key]: doc });
}

export async function loadDocument(key: string): Promise<TranscriptDocument | null> {
  const result = await chrome.storage.session.get(key);
  const value = result[key];
  return isTranscriptDocument(value) ? value : null;
}

export async function removeDocument(key: string): Promise<void> {
  await chrome.storage.session.remove(key);
}

export async function listDocumentKeys(): Promise<string[]> {
  const all = await chrome.storage.session.get(null);
  return Object.keys(all).filter((k) => k.startsWith(STORAGE_PREFIX));
}
