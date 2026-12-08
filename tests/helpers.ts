import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HttpClient, HttpResponse } from '../src/providers/http';

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

export function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

export const FIXED_NOW = new Date('2026-03-01T12:00:00.000Z');

export function jsonResponse(body: unknown, status = 200): HttpResponse {
  return { status, redirected: false, finalUrl: 'https://example.invalid/x', contentType: 'application/json; charset=utf-8', bodyText: typeof body === 'string' ? body : JSON.stringify(body) };
}

export interface RecordedRequest {
  method: 'POST' | 'GET';
  path: string;
  fields: Record<string, string>;
}

/** Mock HTTP client: a handler decides each response; every request (POST or GET) is recorded. */
export function mockHttp(
  handler: (path: string, fields: Record<string, string>, call: number, method: 'POST' | 'GET') => HttpResponse | Promise<HttpResponse>,
): HttpClient & { requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const run = async (method: 'POST' | 'GET', path: string, fields: Record<string, string>, signal?: AbortSignal): Promise<HttpResponse> => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    requests.push({ method, path, fields });
    return handler(path, fields, requests.length, method);
  };
  return {
    requests,
    postForm: (path, fields, signal) => run('POST', path, fields, signal),
    get: (path, params, signal) => run('GET', path, params, signal),
  };
}

/** A sleep that resolves immediately but records the requested delays. */
export function instantSleep(): ((ms: number, signal: AbortSignal) => Promise<void>) & { delays: number[] } {
  const delays: number[] = [];
  const fn = async (ms: number) => {
    delays.push(ms);
  };
  return Object.assign(fn, { delays });
}
