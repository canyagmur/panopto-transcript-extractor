/**
 * Local mock of the few Panopto viewer endpoints the extension uses, serving SYNTHETIC data only.
 * It exists so the unpacked extension can be exercised end to end without contacting a real
 * university server.
 *
 *   npm run mock-server            # http://localhost:8765
 *
 * Recordings (open these in Chrome, then click the extension):
 *   /Panopto/Pages/Viewer.aspx?id=11111111-1111-4111-8111-111111111111   no captions, searchable (cap 100)
 *   /Panopto/Pages/Viewer.aspx?id=22222222-2222-4222-8222-222222222222   published captions + searchable
 *   /Panopto/Pages/Viewer.aspx?id=33333333-3333-4333-8333-333333333333   search returns HTTP 429 after 3 requests
 *   /Panopto/Pages/Viewer.aspx?id=44444444-4444-4444-8444-444444444444   every data request answers 401
 *   /Panopto/Pages/Viewer.aspx?id=55555555-5555-4555-8555-555555555555   captions only via GenerateSRT.ashx
 *                                                                          (DeliveryInfo caption request fails)
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { formatSrtTime } from '../src/core/time';
import { generateLecture, simulateCaptions, simulateSearch } from '../src/dev/synthetic';

const PORT = Number(process.env.PORT ?? 8765);
const NO_CAPTIONS = '11111111-1111-4111-8111-111111111111';
const WITH_CAPTIONS = '22222222-2222-4222-8222-222222222222';
const RATE_LIMITED = '33333333-3333-4333-8333-333333333333';
const UNAUTHORIZED = '44444444-4444-4444-8444-444444444444';
const SRT_ONLY = '55555555-5555-4555-8555-555555555555';

const lectures = new Map([
  [NO_CAPTIONS, generateLecture(21, 4800, 'Synthetic Lecture A (no captions)')],
  [WITH_CAPTIONS, generateLecture(22, 1800, 'Synthetic Lecture B (captioned)')],
  [RATE_LIMITED, generateLecture(23, 1200, 'Synthetic Lecture C (rate limited)')],
  [UNAUTHORIZED, generateLecture(24, 600, 'Synthetic Lecture D (unauthorized)')],
  [SRT_ONLY, generateLecture(25, 900, 'Synthetic Lecture E (captions via download link)')],
]);
const searchCounts = new Map<string, number>();

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });
}

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json; charset=utf-8'): void {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function viewerPage(id: string): string {
  const lecture = lectures.get(id);
  const title = lecture ? lecture.title : 'Unknown recording';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title} - Panopto (mock)</title>
<style>body{font-family:system-ui;margin:24px;max-width:760px}#results li{margin:4px 0}.banner{background:#fff4d6;padding:8px;border-radius:6px}</style></head>
<body>
<p class="banner">Mock Panopto viewer serving synthetic data from localhost. Not a real Panopto site.</p>
<h1 id="deliveryTitle">${title}</h1>
<video width="320" height="180" controls></video>
<form id="search-form"><input id="q" placeholder="Search in video" autocomplete="off"> <button>Search</button></form>
<ol id="results"></ol>
<script>
document.getElementById('search-form').addEventListener('submit', function (e) {
  e.preventDefault();
  var xhr = new XMLHttpRequest();
  xhr.open('POST', '/Panopto/Pages/Viewer/Search/Results.aspx');
  xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
  xhr.onload = function () {
    var list = document.getElementById('results');
    list.innerHTML = '';
    try {
      JSON.parse(xhr.responseText).Events.forEach(function (ev) {
        var li = document.createElement('li');
        li.textContent = Math.round(ev.Time) + 's [' + ev.EventTargetType + '] ' + ev.Data.replace(/<[^>]+>/g, '');
        list.appendChild(li);
      });
    } catch (err) { list.textContent = 'Error ' + xhr.status; }
  };
  var q = document.getElementById('q').value;
  xhr.send('id=${id}&type=&query=' + encodeURIComponent(q) + '&notesUser=&channelName=&refreshAuthCookie=true&deliveryRelative=true&responseType=json');
});
</script></body></html>`;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const path = url.pathname;
  if (req.method === 'GET' && path === '/') {
    const links = [...lectures.entries()].map(([id, l]) => `<li><a href="/Panopto/Pages/Viewer.aspx?id=${id}">${l.title}</a></li>`).join('');
    return send(res, 200, `<!doctype html><meta charset="utf-8"><title>Mock Panopto</title><h1>Mock Panopto (synthetic data)</h1><ul>${links}</ul>`, 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && /\/Panopto\/Pages\/(Viewer|Embed)\.aspx$/i.test(path)) {
    return send(res, 200, viewerPage(url.searchParams.get('id') ?? ''), 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && /\/Transcription\/GenerateSRT\.ashx$/i.test(path)) {
    const id = (url.searchParams.get('id') ?? '').toLowerCase();
    const lecture = lectures.get(id);
    console.log(`${new Date().toISOString()} GET ${path}${url.search}`);
    if (id === UNAUTHORIZED) return send(res, 401, '<html>Please sign in</html>', 'text/html');
    if (!lecture || (id !== SRT_ONLY && id !== WITH_CAPTIONS)) return send(res, 200, '', 'text/plain');
    const srt = lecture.segments.map((s, i) => `${i + 1}\n${formatSrtTime(s.start)} --> ${formatSrtTime(s.end)}\n${s.text}\n`).join('\n');
    return send(res, 200, srt, 'application/x-subrip; charset=utf-8');
  }
  if (req.method !== 'POST') return send(res, 404, { error: 'not found' });

  const fields = new URLSearchParams(await readBody(req));
  const id = (fields.get('deliveryId') ?? fields.get('id') ?? '').toLowerCase();
  const lecture = lectures.get(id);
  console.log(`${new Date().toISOString()} POST ${path} ${[...fields].map(([k, v]) => `${k}=${v}`).join('&')}`);
  if (id === UNAUTHORIZED) return send(res, 401, '<html>Please sign in</html>', 'text/html');
  if (!lecture) return send(res, 200, { ErrorCode: 2, ErrorMessage: 'Session not found or access denied.' });

  if (/\/Viewer\/DeliveryInfo\.aspx$/i.test(path)) {
    if (fields.get('getCaptions') === 'true') {
      if (id === SRT_ONLY) return send(res, 200, '<html>Unexpected page</html>', 'text/html');
      return send(res, 200, id === WITH_CAPTIONS ? simulateCaptions(lecture) : []);
    }
    return send(res, 200, {
      Delivery: {
        SessionName: lecture.title,
        Duration: lecture.durationSec,
        SessionStartTime: '/Date(1768489200000)/',
        AvailableCaptions: id === WITH_CAPTIONS || id === SRT_ONLY ? [{ Language: 0, LanguageName: 'English (synthetic)' }] : [],
        HasCaptions: id === WITH_CAPTIONS || id === SRT_ONLY,
      },
    });
  }
  if (/\/Viewer\/Search\/Results\.aspx$/i.test(path)) {
    const count = (searchCounts.get(id) ?? 0) + 1;
    searchCounts.set(id, count);
    if (id === RATE_LIMITED && count > 3) return send(res, 429, 'Too Many Requests', 'text/plain');
    return send(res, 200, simulateSearch(lecture, fields.get('query') ?? '', { cap: 100, emptyQuery: 'none', highlight: true, includeOcr: true }));
  }
  return send(res, 404, { error: 'not found' });
});

server.listen(PORT, () => {
  console.log(`Mock Panopto (synthetic data) listening on http://localhost:${PORT}/`);
});
