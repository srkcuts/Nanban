// Nanban link preview: reads a web page's title and picture for a logged-in user.
// Deploy in Supabase > Edge Functions with the name  link-preview  and "Verify JWT" OFF
// (this code checks the login itself).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function loggedIn(req: Request) {
  const auth = req.headers.get('authorization') || '';
  const key = req.headers.get('apikey') || Deno.env.get('SUPABASE_ANON_KEY') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const r = await fetch(Deno.env.get('SUPABASE_URL') + '/auth/v1/user', { headers: { authorization: auth, apikey: key } });
  return r.ok;
}

// Only ordinary public web addresses: never this server's own or a private network.
const privateIp = (ip: string) =>
  /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) ||
  ip.includes(':');
async function allowed(u: URL) {
  if (!/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h.startsWith('[') || /\.(local|internal|localhost)$/.test(h)) return false;
  if (/^[\d.]+$/.test(h)) return !privateIp(h);
  try {
    const ips = await Deno.resolveDns(h, 'A');
    return ips.length > 0 && !ips.some(privateIp);
  } catch (_e) {
    return false;
  }
}

async function get(start: URL) {
  let url = start;
  for (let hop = 0; hop < 5; hop++) {
    if (!(await allowed(url))) return null;
    const res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
      headers: { 'user-agent': 'facebookexternalhit/1.1 (NanbanPreview)', accept: 'text/html' },
    });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) { url = new URL(next, url); continue; }
    if (!res.ok || !(res.headers.get('content-type') || '').includes('text/html') || !res.body) return null;
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let html = '', size = 0;
    while (size < 600_000) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      html += decoder.decode(value, { stream: true });
    }
    reader.cancel().catch(() => {});
    return { html, url };
  }
  return null;
}

const clean = (s: string) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();

function meta(html: string, name: string) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (key?.toLowerCase() !== name) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (content) return clean(content[1] ?? content[2] ?? '');
  }
  return '';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST' || !(await loggedIn(req))) return reply({ error: 'not allowed' }, 401);
  try {
    const { url } = await req.json();
    const u = new URL(String(url).slice(0, 2000));
    const yt = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|live\/|shorts\/))([\w-]{11})/.exec(u.href);
    if (yt) {
      const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + yt[1]),
        { signal: AbortSignal.timeout(6000) });
      if (!r.ok) return reply({});
      const j = await r.json();
      return reply({ title: j.title, description: j.author_name, image: 'https://i.ytimg.com/vi/' + yt[1] + '/hqdefault.jpg' });
    }
    const page = await get(u);
    if (!page) return reply({});
    const title = meta(page.html, 'og:title') || clean(/<title[^>]*>([^<]*)<\/title>/i.exec(page.html)?.[1] || '');
    const image = meta(page.html, 'og:image');
    return reply({
      title: title.slice(0, 200),
      description: (meta(page.html, 'og:description') || meta(page.html, 'description')).slice(0, 300),
      image: image ? new URL(image, page.url).href : '',
    });
  } catch (_e) {
    return reply({});
  }
});
