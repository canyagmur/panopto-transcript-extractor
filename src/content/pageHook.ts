/**
 * Search-capture hook, injected into the Panopto page's MAIN world by `chrome.scripting.executeScript`
 * only after the user clicks "Capture my searches".
 *
 * It observes responses to the viewer's own search requests (`…/Viewer/Search/Results.aspx`) that the
 * page makes when the user types in Panopto's search box, and forwards a copy to the extension's
 * content script via `window.postMessage`. It never issues requests, never modifies requests or
 * responses, and ignores every other URL.
 *
 * IMPORTANT: this function is serialized with `Function.prototype.toString()`. It must not reference
 * anything outside its own body (no imports, no module-level helpers).
 */
export function installSearchHook(channel: string): string {
  type HookState = { channel: string; active: boolean };
  type HookWindow = Window & { __pteSearchHook?: HookState };
  type TaggedXhr = XMLHttpRequest & { __pteUrl?: string };

  const w = window as HookWindow;
  if (w.__pteSearchHook) {
    w.__pteSearchHook.channel = channel;
    w.__pteSearchHook.active = true;
    return 'updated';
  }
  const state: HookState = { channel, active: true };
  w.__pteSearchHook = state;

  const isSearchUrl = (url: string): boolean => /\/Viewer\/Search\/Results\.aspx/i.test(url);
  const bodyToString = (body: unknown): string => {
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof FormData) {
      const p = new URLSearchParams();
      body.forEach((v, k) => {
        if (typeof v === 'string') p.append(k, v);
      });
      return p.toString();
    }
    return '';
  };
  const forward = (url: string, requestBody: string, responseText: string, status: number): void => {
    if (!state.active) return;
    window.postMessage({ __pteChannel: state.channel, kind: 'search-response', url, requestBody, responseText, status }, window.location.origin);
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: TaggedXhr, ...args: unknown[]) {
    try {
      this.__pteUrl = String(args[1]);
    } catch {
      this.__pteUrl = '';
    }
    return (originalOpen as (...a: unknown[]) => void).apply(this, args);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: TaggedXhr, body?: Document | XMLHttpRequestBodyInit | null) {
    const url = this.__pteUrl ?? '';
    if (isSearchUrl(url)) {
      const requestBody = bodyToString(body);
      this.addEventListener('load', () => {
        try {
          let text = '';
          if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
          else if (this.responseType === 'json') text = JSON.stringify(this.response);
          forward(new URL(url, window.location.href).href, requestBody, text, this.status);
        } catch {
          /* never interfere with the page */
        }
      });
    }
    return originalSend.call(this, body);
  };

  const originalFetch = window.fetch;
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const response = await originalFetch.call(window, input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (isSearchUrl(url)) {
        const requestBody = bodyToString(init?.body);
        response
          .clone()
          .text()
          .then((text) => forward(new URL(url, window.location.href).href, requestBody, text, response.status))
          .catch(() => undefined);
      }
    } catch {
      /* never interfere with the page */
    }
    return response;
  };
  return 'installed';
}

/** Turn capture forwarding off without unpatching (unpatching could break other wrappers). */
export function disableSearchHook(): void {
  const w = window as Window & { __pteSearchHook?: { active: boolean } };
  if (w.__pteSearchHook) w.__pteSearchHook.active = false;
}
