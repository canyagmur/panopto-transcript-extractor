import { describe, expect, it } from 'vitest';
import { detectFromUrl, findEmbeddedRecordings } from '../../src/content/detect';
import { classifyResponse, classifyServerMessage } from '../../src/providers/http';
import { jsonResponse } from '../helpers';

const ID = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';

describe('recording page detection', () => {
  it('recognizes viewer and embed pages on any host', () => {
    expect(detectFromUrl(`https://school.hosted.panopto.com/Panopto/Pages/Viewer.aspx?id=${ID}`)).toEqual({ kind: 'viewer', recordingId: ID, origin: 'https://school.hosted.panopto.com' });
    expect(detectFromUrl(`https://panopto.example.edu/Panopto/Pages/Embed.aspx?id=${ID.toUpperCase()}&autoplay=false`)).toMatchObject({ kind: 'embed', recordingId: ID });
    expect(detectFromUrl(`https://x.panopto.eu/panopto/pages/viewer.aspx?id=${ID}#t=1`).kind).toBe('viewer');
  });

  it('explains unsupported pages', () => {
    const cases = [
      'https://school.hosted.panopto.com/Panopto/Pages/Sessions/List.aspx',
      'https://school.hosted.panopto.com/Panopto/Pages/Viewer.aspx',
      'https://school.hosted.panopto.com/Panopto/Pages/Viewer.aspx?id=not-a-guid',
      'https://www.example.com/',
      'chrome://extensions',
      'not a url',
    ];
    for (const url of cases) {
      const d = detectFromUrl(url);
      expect(d.kind).toBe('unsupported');
      expect(d.reason).toBeTruthy();
    }
  });

  it('finds embedded Panopto players in LMS pages', () => {
    expect(findEmbeddedRecordings([`https://s.hosted.panopto.com/Panopto/Pages/Embed.aspx?id=${ID}`, 'https://other.example/frame', `https://s.hosted.panopto.com/Panopto/Pages/Embed.aspx?id=${ID}`])).toEqual([
      `https://s.hosted.panopto.com/Panopto/Pages/Viewer.aspx?id=${ID}`,
    ]);
  });
});

describe('HTTP response classification', () => {
  it('accepts successful JSON', () => {
    expect(classifyResponse(jsonResponse({ Events: [] }))).toEqual({ kind: 'ok', bodyText: '{"Events":[]}' });
  });

  it.each([
    [401, 'auth-required'],
    [403, 'access-denied'],
    [429, 'rate-limited'],
    [404, 'endpoint-unavailable'],
    [500, 'server-error'],
    [503, 'server-error'],
    [302, 'access-denied'],
  ])('HTTP %i → %s', (status, kind) => {
    expect(classifyResponse(jsonResponse('{}', status)).kind).toBe(kind);
  });

  it('detects redirects to sign-in pages and HTML login forms', () => {
    expect(classifyResponse({ status: 200, redirected: true, finalUrl: 'https://idp.example.edu/idp/profile/SAML2/Redirect/SSO', contentType: 'text/html', bodyText: '<html>' }).kind).toBe('auth-required');
    expect(classifyResponse({ status: 200, redirected: false, finalUrl: '', contentType: 'text/html', bodyText: '<form><input type="password"></form>' }).kind).toBe('auth-required');
    expect(classifyResponse({ status: 200, redirected: false, finalUrl: '', contentType: 'text/html', bodyText: '<html>oops</html>' }).kind).toBe('malformed-response');
  });

  it('maps server-reported messages', () => {
    expect(classifyServerMessage('You are not authorized to view this session.').kind).toBe('auth-required');
    expect(classifyServerMessage('Access denied').kind).toBe('access-denied');
    expect(classifyServerMessage('Too many requests').kind).toBe('rate-limited');
    expect(classifyServerMessage('Something odd').kind).toBe('server-error');
    expect(classifyServerMessage(undefined).kind).toBe('server-error');
  });
});
