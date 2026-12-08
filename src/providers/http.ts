import type { StopCode } from '../types/transcript';

/**
 * Minimal HTTP abstraction. In the extension the implementation is a same-origin `fetch` made from
 * the Panopto page itself, so the browser attaches the user's existing session. The extension never
 * reads, copies or sets cookies or authorization headers. Tests use a mock implementation.
 */
export interface HttpResponse {
  status: number;
  /** True if the request was redirected (e.g. to a sign-in page). */
  redirected: boolean;
  finalUrl: string;
  contentType: string;
  bodyText: string;
}

export interface HttpClient {
  /** POST an `application/x-www-form-urlencoded` body to a same-origin path. */
  postForm(path: string, fields: Record<string, string>, signal?: AbortSignal): Promise<HttpResponse>;
  /** GET a same-origin path with query parameters. */
  get(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<HttpResponse>;
}

export type Classified =
  | { kind: 'ok'; bodyText: string }
  | { kind: Exclude<StopCode, 'completed' | 'cancelled' | 'max-queries' | 'diminishing-returns' | 'no-captions' | 'interrupted'>; message: string };

const LOGIN_URL = /(login|signin|sign-in|sso|saml|oauth|auth\/|shibboleth|cas\/)/i;
const LOGIN_PAGE = /(type=["']?password|sign in|log in|single sign-on)/i;

/**
 * Classify a response before parsing it. Anything other than a plain successful JSON-ish response is
 * a reason to stop. There are no retries: authentication problems, access denials and rate limits
 * are reported to the user rather than worked around.
 */
export function classifyResponse(res: HttpResponse): Classified {
  if (res.status === 401) return { kind: 'auth-required', message: 'Panopto asked for sign-in (HTTP 401). Sign in to Panopto in this tab, then try again.' };
  if (res.status === 403) return { kind: 'access-denied', message: 'Access denied by Panopto (HTTP 403). You may not have permission for this action on this recording.' };
  if (res.status === 429) return { kind: 'rate-limited', message: 'Panopto is limiting requests (HTTP 429). Stopped; wait before trying again.' };
  if (res.status === 404 || res.status === 405 || res.status === 410) {
    return { kind: 'endpoint-unavailable', message: `This Panopto site does not offer this interface (HTTP ${res.status}).` };
  }
  if (res.status >= 500) return { kind: 'server-error', message: `Panopto returned a server error (HTTP ${res.status}).` };
  if (res.status < 200 || res.status >= 300) return { kind: 'access-denied', message: `Unexpected HTTP status ${res.status}.` };
  if (res.redirected && LOGIN_URL.test(res.finalUrl)) {
    return { kind: 'auth-required', message: 'Request was redirected to a sign-in page. Sign in to Panopto in this tab, then try again.' };
  }
  const body = res.bodyText.trimStart();
  if (/text\/html/i.test(res.contentType) || body.startsWith('<')) {
    if (LOGIN_PAGE.test(body)) return { kind: 'auth-required', message: 'Received a sign-in page instead of data. Sign in to Panopto in this tab, then try again.' };
    return { kind: 'malformed-response', message: 'Received an HTML page instead of data.' };
  }
  return { kind: 'ok', bodyText: res.bodyText };
}

/** Map a server-reported error message (inside a 200 JSON body) to a stop code. */
export function classifyServerMessage(message: string | undefined): { kind: Exclude<Classified['kind'], 'ok'>; message: string } {
  const text = message ?? 'The server reported an error.';
  if (/(not\s+authori[sz]ed|unauthori[sz]ed|sign\s*in|log\s*in|session\s+(has\s+)?expired|authenticat)/i.test(text)) {
    return { kind: 'auth-required', message: `Panopto: ${text}` };
  }
  if (/(access|permission|denied|forbidden|not\s+allowed)/i.test(text)) return { kind: 'access-denied', message: `Panopto: ${text}` };
  if (/(too\s+many|rate|throttl)/i.test(text)) return { kind: 'rate-limited', message: `Panopto: ${text}` };
  return { kind: 'server-error', message: `Panopto: ${text}` };
}

/** Same-origin fetch client used inside the Panopto page (content script). */
export function createPageHttpClient(origin: string): HttpClient {
  const send = async (url: URL, init: RequestInit, signal?: AbortSignal): Promise<HttpResponse> => {
    if (url.origin !== origin) throw new Error('Refusing to send a request to a different origin.');
    const response = await fetch(url.toString(), {
      ...init,
      credentials: 'same-origin',
      redirect: 'follow',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });
    return {
      status: response.status,
      redirected: response.redirected,
      finalUrl: response.url,
      contentType: response.headers.get('content-type') ?? '',
      bodyText: await response.text(),
    };
  };
  return {
    postForm(path, fields, signal) {
      return send(
        new URL(path, origin),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          body: new URLSearchParams(fields).toString(),
        },
        signal,
      );
    },
    get(path, params, signal) {
      const url = new URL(path, origin);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      return send(url, { method: 'GET' }, signal);
    },
  };
}
