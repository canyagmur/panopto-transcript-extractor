/**
 * Background service worker. Deliberately minimal: jobs run in the content script (tab lifetime),
 * not here, because MV3 service workers are terminated when idle.
 *
 * Its only job is to let the content script use chrome.storage.session (in-memory, cleared when the
 * browser closes) for partial-result preservation.
 */

function allowContentScriptSessionStorage(): void {
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }).catch((error: unknown) => {
    console.warn('[Panopto Transcript Extractor] Could not set storage access level:', error);
  });
}

chrome.runtime.onInstalled.addListener(allowContentScriptSessionStorage);
chrome.runtime.onStartup.addListener(allowContentScriptSessionStorage);
allowContentScriptSessionStorage();
