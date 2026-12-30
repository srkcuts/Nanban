const CACHE = 'nanban-v20';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'config.js', 'vendor/supabase.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/badge.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== 'nanban-share').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Something shared to Nanban from another app: keep it for a moment, then open the app.
async function takeShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll('files').filter((f) => f && f.size).slice(0, 10);
    let text = String(form.get('text') || '');
    const url = String(form.get('url') || ''), title = String(form.get('title') || '');
    if (url && !text.includes(url)) text = (text ? text + '\n' : '') + url;
    if (!text && !files.length) text = title;
    await caches.delete('nanban-share');
    const box = await caches.open('nanban-share');
    for (let i = 0; i < files.length; i++) await box.put('share-file-' + i, new Response(files[i]));
    await box.put('share-meta', new Response(JSON.stringify({ text, at: Date.now(), files: files.map((f) => ({ name: f.name, type: f.type })) })));
  } catch (_e) { /* open the app anyway */ }
  return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
}
// App files only: network first, cache as offline fallback. Supabase calls are never cached.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.origin === location.origin && url.pathname.endsWith('/share-target')) { e.respondWith(takeShare(e.request)); return; }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});

// Push notifications: shown only when the app is not open and focused.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_err) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((c) => c.visibilityState === 'visible' && c.focused)) return;
    await self.registration.showNotification(d.title || 'Nanban', {
      body: d.body || '',
      icon: 'icons/icon-192.png',
      badge: 'icons/badge.png',
      tag: d.conversation_id || 'nanban',
      renotify: true,
      data: { conversation_id: d.conversation_id || null }
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const id = e.notification.data && e.notification.data.conversation_id;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.length) {
      try { await wins[0].focus(); } catch (_err) { /* some browsers refuse; still pass the chat id on */ }
      if (id) wins[0].postMessage({ type: 'open-chat', id });
      return;
    }
    await self.clients.openWindow(id ? './?chat=' + encodeURIComponent(id) : './');
  })());
});
