(() => {
  'use strict';
  const cfg = window.NANBAN_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  if (!cfg.SUPABASE_URL || cfg.SUPABASE_URL.startsWith('PASTE') || !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_ANON_KEY.startsWith('PASTE')) {
    $('config-warning').hidden = false;
    return;
  }
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  const BUCKET = 'chat-media';
  const VAPID_PUBLIC_KEY = 'BFYExmm61xIx2-zgXCv0JIGx1sq3KdI81JHdUodKpR8LbszgjRhoRIFPC3CSUOieHaL8h84IrKfldvLHVNlqhts';  // public by design; the private half lives only in the Supabase edge function
  const COLS = 'id, sender_id, body, kind, media_path, duration_ms, created_at';

  let me = null;            // { id, username, display_name }
  let current = null;       // { id, other }
  let channel = null;
  let shownIds = new Set();
  let lastDay = '';

  // Built-in stickers: drawn by the app, nothing is stored. Message body is "builtin:<id>".
  const BUILTIN = [
    ['super', 'SUPER!', '#ffd84d', 0], ['sorry', 'SORRY', '#ffc2b8', 1], ['okda', 'OK DA', '#bfe8cb', 0],
    ['enga', 'ENGA?', '#cdd6ff', 1], ['lol', 'LOL', '#f2dcf5', 0], ['night', 'GOOD NIGHT', '#d4af37', 1],
    ['seri', 'SERI', '#ffe2c7', 0], ['aama', 'AAMA', '#c8f0ee', 1], ['illa', 'ILLA', '#ffd0dc', 0],
    ['dei', 'DEI!', '#e6f2a8', 1], ['vaa', 'VAA DA', '#ffd84d', 0], ['thanks', 'THANKS', '#bfe8cb', 1],
    ['love', 'LOVE U', '#ffc2d4', 0], ['miss', 'MISS U', '#f2dcf5', 1], ['wait', 'WAIT', '#cdd6ff', 0], ['busy', 'BUSY', '#ffe2c7', 1]
  ].map(([id, text, color, round]) => ({ id, text, color, round }));
  const builtinById = Object.fromEntries(BUILTIN.map((s) => [s.id, s]));

  const views = ['v-login', 'v-list', 'v-chat'];
  const show = (id) => views.forEach((v) => { $(v).hidden = v !== id; });
  const initials = (n) => (n || '?').trim().slice(0, 2).toUpperCase();
  const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const fmtDay = (iso) => {
    const d = new Date(iso), t = new Date();
    const y = new Date(); y.setDate(t.getDate() - 1);
    if (d.toDateString() === t.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const fmtList = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? fmtTime(iso) : fmtDay(iso));
  const preview = (m) => (m.kind === 'image' ? 'Photo' : m.kind === 'sticker' ? 'Sticker' : m.kind === 'voice' ? 'Voice note' : m.body);
  const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  let toastTimer;
  function toast(text) {
    const t = $('toast'); t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  // ---------- signed urls (media bucket is private) ----------
  const urlCache = new Map();
  const fresh = (c) => c && c.exp > Date.now();
  async function getUrl(path) {
    const c = urlCache.get(path);
    if (fresh(c)) return c.url;
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
    if (error || !data) return null;
    urlCache.set(path, { url: data.signedUrl, exp: Date.now() + 55 * 60 * 1000 });
    return data.signedUrl;
  }
  async function warmUrls(paths) {
    const need = [...new Set(paths)].filter((p) => p && !fresh(urlCache.get(p)));
    if (!need.length) return;
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(need, 3600);
    (data || []).forEach((d) => { if (d.signedUrl && d.path) urlCache.set(d.path, { url: d.signedUrl, exp: Date.now() + 55 * 60 * 1000 }); });
  }

  // ---------- image helpers ----------
  async function shrink(file, max, type, quality) {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (_e) {
      bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    }
    const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
    const s = Math.min(1, max / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * s)), h = Math.max(1, Math.round(h0 * s));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    if (type === 'image/jpeg') { x.fillStyle = '#ffffff'; x.fillRect(0, 0, w, h); }
    x.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise((r) => c.toBlob(r, type, quality));
    if (!blob) throw new Error('encode failed');
    return blob;
  }
  function openViewer(src) { if (!src) return; $('viewer-img').src = src; $('viewer').hidden = false; }
  $('viewer').addEventListener('click', () => { $('viewer').hidden = true; $('viewer-img').removeAttribute('src'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('viewer').hidden = true; $('stk-modal').hidden = true; } });

  // ---------- auth ----------
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').textContent = '';
    const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
    if (error) $('login-error').textContent = 'Login failed. Check email and password.';
  });
  $('btn-logout').addEventListener('click', async () => {
    // stop alerts for this account on this device (they come back on next login)
    try { const sub = await currentSub(); if (sub) await sb.rpc('delete_push_subscription', { p_endpoint: sub.endpoint }); } catch (_e) { /* ignore */ }
    sb.auth.signOut();
  });

  sb.auth.onAuthStateChange((_evt, session) => {
    // Never await Supabase calls directly inside this callback.
    setTimeout(() => (session ? onSignedIn(session.user) : onSignedOut()), 0);
  });

  let signingIn = null;
  async function onSignedIn(user) {
    // Supabase reports "signed in" again on every return to the app; don't jump back to the list then.
    if (me && me.id === user.id) { catchUp(); return; }
    if (signingIn === user.id) return;
    signingIn = user.id;
    const { data, error } = await sb.from('profiles').select('id, username, display_name').eq('id', user.id).single();
    signingIn = null;
    if (error || !data) { $('login-error').textContent = 'No profile for this account.'; await sb.auth.signOut(); return; }
    me = data;
    $('me-name').textContent = '@' + me.username;
    await loadList();
    show('v-list');
    startInbox();
    refreshNotifBtn();
    if (pendingChat) { const id = pendingChat; pendingChat = null; openChatById(id); }
  }
  // Fetch whatever arrived while the app was in the background.
  async function catchUp() {
    if (!current) { if (!$('v-list').hidden) loadList(); return; }
    const id = current.id;
    const { data } = await sb.from('messages').select(COLS).eq('conversation_id', id).order('id', { ascending: false }).limit(100);
    if (current && current.id === id) (data || []).reverse().forEach((m) => addMsg(m));
  }
  function onSignedOut() {
    stopRec(false);
    me = null; current = null; urlCache.clear();
    if (channel) { sb.removeChannel(channel); channel = null; }
    if (inbox) { sb.removeChannel(inbox); inbox = null; }
    $('password').value = '';
    $('stk-modal').hidden = true; $('viewer').hidden = true;
    show('v-login');
  }

  // ---------- live inbox + notifications ----------
  let inbox = null;
  let pendingChat = new URLSearchParams(location.search).get('chat');
  if (pendingChat) history.replaceState(null, '', location.pathname);
  function startInbox() {
    if (inbox) sb.removeChannel(inbox);
    // Row level security means this only delivers messages from my own chats.
    inbox = sb.channel('inbox')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => {
        const m = p.new;
        if (!me || m.sender_id === me.id) return;
        if (current && current.id === m.conversation_id) return;      // that chat is open and updates itself
        if (!$('v-list').hidden) loadList(); else toast('New message');
      })
      .subscribe();
  }
  async function openChatById(id) {
    if (!me) { pendingChat = id; return; }
    const { data: c } = await sb.from('conversations').select('id, user_a, user_b').eq('id', id).maybeSingle();
    if (!c) return;
    const { data: o } = await sb.from('profiles').select('id, username, display_name').eq('id', c.user_a === me.id ? c.user_b : c.user_a).maybeSingle();
    if (o) openChat(id, o);
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'open-chat') openChatById(e.data.id); });
  }

  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const keyBytes = (b64) => { const pad = '='.repeat((4 - (b64.length % 4)) % 4); const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (ch) => ch.charCodeAt(0)); };
  async function currentSub() {
    if (!pushSupported) return null;
    try { const reg = await navigator.serviceWorker.ready; return await reg.pushManager.getSubscription(); } catch (_e) { return null; }
  }
  async function saveSub(sub) {
    const j = sub.toJSON();
    if (!j.endpoint || !j.keys) return false;
    const { error } = await sb.rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
    return !error;
  }
  // A registration made with an older VAPID key can never receive pushes: replace it.
  function sameKey(sub) {
    const old = sub.options && sub.options.applicationServerKey;
    if (!old) return true;
    const a = new Uint8Array(old), b = keyBytes(VAPID_PUBLIC_KEY);
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  async function renewSub(sub) {
    try {
      await sb.rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
      await sub.unsubscribe();
      const reg = await navigator.serviceWorker.ready;
      return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
    } catch (_e) { return null; }      // the button then shows "Enable notifications"
  }
  async function refreshNotifBtn() {
    const b = $('btn-notif');
    b.hidden = false; b.disabled = false; b.dataset.on = '';
    if (!pushSupported) { b.textContent = 'Notifications need the installed app'; b.disabled = true; return; }
    if (Notification.permission === 'denied') { b.textContent = 'Notifications blocked'; b.disabled = true; return; }
    let sub = await currentSub();
    if (Notification.permission === 'granted' && sub && !sameKey(sub)) sub = await renewSub(sub);
    if (Notification.permission === 'granted' && sub) {
      b.textContent = 'Notifications on'; b.dataset.on = '1';
      saveSub(sub);                                   // re-link this device to whoever is signed in now
    } else b.textContent = 'Enable notifications';
  }
  $('btn-notif').addEventListener('click', async () => {
    if ($('btn-notif').dataset.on) {
      const sub = await currentSub();
      if (sub) { await sb.rpc('delete_push_subscription', { p_endpoint: sub.endpoint }); await sub.unsubscribe(); }
      toast('Notifications off.'); refreshNotifBtn(); return;
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Notifications were not allowed.'); refreshNotifBtn(); return; }
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
      if (!(await saveSub(sub))) throw new Error('save failed');
      toast('Notifications on.');
    } catch (_e) { toast('Could not turn on notifications.'); }
    refreshNotifBtn();
  });

  // ---------- chat list ----------
  async function loadList() {
    const { data: convs, error } = await sb.from('conversations').select('id, user_a, user_b');
    const box = $('chat-list');
    box.replaceChildren();
    if (error) { $('list-empty').hidden = false; $('list-empty').textContent = 'Could not load chats.'; return; }
    $('list-empty').hidden = convs.length > 0;
    $('list-empty').textContent = 'No chats yet. Tap + to start one.';
    const otherIds = convs.map((c) => (c.user_a === me.id ? c.user_b : c.user_a));
    const { data: profs } = otherIds.length ? await sb.from('profiles').select('id, username, display_name').in('id', otherIds) : { data: [] };
    const byId = Object.fromEntries((profs || []).map((p) => [p.id, p]));
    const rows = await Promise.all(convs.map(async (c) => {
      const other = byId[c.user_a === me.id ? c.user_b : c.user_a];
      const { data: last } = await sb.from('messages').select('body, kind, created_at, sender_id').eq('conversation_id', c.id).order('id', { ascending: false }).limit(1);
      return { c, other, last: last && last[0] };
    }));
    rows.sort((a, b) => new Date(b.last ? b.last.created_at : 0) - new Date(a.last ? a.last.created_at : 0));
    for (const r of rows) {
      if (!r.other) continue;
      const btn = document.createElement('button');
      btn.className = 'item';
      const av = document.createElement('div'); av.className = 'avatar'; av.textContent = initials(r.other.display_name);
      const body = document.createElement('div'); body.className = 'body';
      const top = document.createElement('div'); top.className = 'top';
      const name = document.createElement('span'); name.className = 'name'; name.textContent = r.other.display_name;
      const time = document.createElement('span'); time.className = 'time'; time.textContent = r.last ? fmtList(r.last.created_at) : '';
      top.append(name, time);
      const lastEl = document.createElement('div'); lastEl.className = 'last';
      lastEl.textContent = r.last ? (r.last.sender_id === me.id ? 'You: ' : '') + preview(r.last) : 'Say hi';
      body.append(top, lastEl);
      btn.append(av, body);
      btn.addEventListener('click', () => openChat(r.c.id, r.other));
      box.append(btn);
    }
  }

  // ---------- new chat ----------
  $('btn-new').addEventListener('click', () => { $('new-error').textContent = ''; $('new-username').value = ''; $('modal').hidden = false; $('new-username').focus(); });
  $('new-cancel').addEventListener('click', () => { $('modal').hidden = true; });
  $('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const uname = $('new-username').value.trim().toLowerCase().replace(/^@/, '');
    const { data: other } = await sb.from('profiles').select('id, username, display_name').eq('username', uname).maybeSingle();
    if (!other) { $('new-error').textContent = 'No user with that username.'; return; }
    if (other.id === me.id) { $('new-error').textContent = 'That is you.'; return; }
    const { data: cid, error } = await sb.rpc('start_chat', { other: other.id });
    if (error) { $('new-error').textContent = 'Could not start chat.'; return; }
    $('modal').hidden = true;
    openChat(cid, other);
  });

  // ---------- chat ----------
  function addDay(iso) {
    const label = fmtDay(iso);
    if (label === lastDay) return;
    lastDay = label;
    const d = document.createElement('div'); d.className = 'day'; d.textContent = label;
    $('msgs').append(d);
  }
  const toBottom = () => { $('msgs').scrollTop = $('msgs').scrollHeight; };
  function stickerTile(s) {
    const t = document.createElement('div');
    t.className = 'stk-tile' + (s.round ? ' round' : '');
    t.style.background = s.color; t.textContent = s.text;
    return t;
  }
  function mediaImg(m) {
    const img = document.createElement('img');
    img.alt = m.kind === 'sticker' ? 'Sticker' : 'Photo';
    img.addEventListener('load', () => {
      const box = $('msgs');
      if (box.scrollHeight - box.scrollTop - box.clientHeight < 500) toBottom();
    });
    if (m._localUrl) img.src = m._localUrl;
    else getUrl(m.media_path).then((u) => { if (u) img.src = u; else img.alt = 'Could not load'; });
    if (m.kind === 'image') img.addEventListener('click', () => openViewer(img.currentSrc || img.src));
    return img;
  }
  let playing = null;       // only one voice note plays at a time
  function voicePlayer(m) {
    const wrap = document.createElement('div'); wrap.className = 'vp';
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'vp-btn';
    btn.setAttribute('aria-label', 'Play voice note'); btn.textContent = '▶';
    const bar = document.createElement('div'); bar.className = 'vp-bar';
    const fill = document.createElement('div'); fill.className = 'vp-fill'; bar.append(fill);
    const dur = document.createElement('span'); dur.className = 'vp-dur'; dur.textContent = fmtDur(m.duration_ms || 0);
    let audio = null;
    const total = Math.max(1, m.duration_ms || 1);
    const reset = () => { fill.style.width = '0'; dur.textContent = fmtDur(total); btn.textContent = '▶'; btn.setAttribute('aria-label', 'Play voice note'); };
    btn.addEventListener('click', async () => {
      if (audio && !audio.paused) { audio.pause(); return; }
      if (!audio) {
        const url = m._localUrl || await getUrl(m.media_path);
        if (!url) { toast('Could not load voice note.'); return; }
        audio = new Audio(url);
        // recorded files often report no duration, so progress uses the duration we stored
        audio.addEventListener('timeupdate', () => { fill.style.width = Math.min(100, audio.currentTime * 100000 / total) + '%'; dur.textContent = fmtDur(audio.currentTime * 1000); });
        audio.addEventListener('play', () => { if (playing && playing !== audio) playing.pause(); playing = audio; btn.textContent = '❚❚'; btn.setAttribute('aria-label', 'Pause voice note'); });
        audio.addEventListener('pause', () => { btn.textContent = '▶'; btn.setAttribute('aria-label', 'Play voice note'); });
        audio.addEventListener('ended', reset);
      }
      audio.play().catch(() => toast('Could not play this voice note.'));
    });
    wrap.append(btn, bar, dur);
    return wrap;
  }
  function addMsg(m, pending) {
    if (!pending && shownIds.has(m.id)) return;
    if (!pending) shownIds.add(m.id);
    addDay(m.created_at);
    const el = document.createElement('div');
    const kind = m.kind || 'text';
    el.className = 'msg ' + (m.sender_id === me.id ? 'me' : 'them') + (pending ? ' pending' : '') + (kind === 'image' ? ' media' : '') + (kind === 'sticker' ? ' sticker' : '') + (kind === 'voice' ? ' voice' : '');
    if (kind === 'voice') el.append(voicePlayer(m));
    else if (kind === 'text') el.textContent = m.body;                       // textContent only: never parsed as HTML
    else if (kind === 'image') { el.append(mediaImg(m)); if (m.body) { const c = document.createElement('div'); c.textContent = m.body; c.style.padding = '6px 8px 0'; el.append(c); } }
    else if (kind === 'sticker') {
      const b = m.body && m.body.startsWith('builtin:') ? builtinById[m.body.slice(8)] : null;
      el.append(b ? stickerTile(b) : mediaImg(m));
    }
    const t = document.createElement('time'); t.textContent = fmtTime(m.created_at);
    el.append(t);
    $('msgs').append(el);
    toBottom();
    return el;
  }

  async function openChat(id, other) {
    current = { id, other };
    shownIds = new Set(); lastDay = '';
    $('msgs').replaceChildren();
    $('chat-title').textContent = other.display_name;
    $('chat-avatar').textContent = initials(other.display_name);
    $('msg-input').value = ''; syncComposer();
    show('v-chat');
    if (channel) { sb.removeChannel(channel); channel = null; }
    channel = sb.channel('chat-' + id)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: 'conversation_id=eq.' + id },
        (p) => { if (current && current.id === id) { removePending(p.new); addMsg(p.new); } })
      .subscribe();
    const { data } = await sb.from('messages').select(COLS).eq('conversation_id', id).order('id', { ascending: false }).limit(100);
    if (!current || current.id !== id) return;
    const list = (data || []).reverse();
    await warmUrls(list.filter((m) => m.media_path).map((m) => m.media_path));
    if (!current || current.id !== id) return;
    list.forEach((m) => addMsg(m));
  }
  function removePending(m) {
    if (m.sender_id !== me.id) return;
    const p = $('msgs').querySelector('.msg.pending');
    if (p) p.remove();
  }

  // Send one message. `before` (optional) runs first, e.g. a photo upload; it returns an error or null.
  async function sendRow(row, tempExtra, before) {
    if (!current) return false;
    const conv = current.id;
    const temp = addMsg({ id: 'tmp', sender_id: me.id, created_at: new Date().toISOString(), body: null, media_path: null, ...row, ...(tempExtra || {}) }, true);
    const fail = (msg) => { if (temp) temp.append(' (not sent)'); if (msg) toast(msg); return false; };
    if (before) { const err = await before(); if (err) return fail('Upload failed. Check your connection.'); }
    const { data, error } = await sb.from('messages').insert({ conversation_id: conv, ...row }).select(COLS).single();
    if (error) return fail();
    if (temp) temp.remove();
    if (current && current.id === conv) addMsg(data);
    return true;
  }

  $('send-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const body = $('msg-input').value.trim();
    if (!body || !current) return;
    $('msg-input').value = '';
    syncComposer();
    sendRow({ kind: 'text', body });
  });
  function syncComposer() {
    const has = $('msg-input').value.trim().length > 0;
    $('btn-send').hidden = !has; $('btn-mic').hidden = has;
  }
  $('msg-input').addEventListener('input', syncComposer);

  // ---------- voice notes ----------
  const MAX_REC_MS = 180000;
  let rec = null;
  function pickMime() {
    if (!window.MediaRecorder) return '';
    return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }
  async function startRec() {
    if (rec) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) { toast('Voice notes are not supported in this browser.'); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (_e) { toast('Allow the microphone to send voice notes.'); return; }
    const mime = pickMime();
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
    const r = { mr, stream, chunks: [], start: Date.now(), cancelled: false, mime: mr.mimeType || mime || 'audio/webm', timer: null };
    mr.ondataavailable = (e) => { if (e.data && e.data.size) r.chunks.push(e.data); };
    mr.onstop = () => finishRec(r);
    rec = r;
    mr.start();
    $('send-form').hidden = true; $('rec-bar').hidden = false; $('rec-time').textContent = '0:00';
    r.timer = setInterval(() => {
      const ms = Date.now() - r.start;
      $('rec-time').textContent = fmtDur(ms);
      if (ms >= MAX_REC_MS) stopRec(true);
    }, 250);
  }
  function stopRec(send) {
    const r = rec;
    if (!r) return;
    rec = null;
    r.cancelled = !send;
    clearInterval(r.timer);
    $('rec-bar').hidden = true; $('send-form').hidden = false;
    if (r.mr.state !== 'inactive') r.mr.stop();
    r.stream.getTracks().forEach((t) => t.stop());
  }
  async function finishRec(r) {
    if (r.cancelled || !current) return;
    const ms = Date.now() - r.start;
    if (ms < 700) { toast('Hold on a little longer to record.'); return; }
    const type = (r.mime || 'audio/webm').split(';')[0];
    const blob = new Blob(r.chunks, { type });
    const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
    const path = current.id + '/' + uuid() + '.' + ext;
    const local = URL.createObjectURL(blob);
    await sendRow({ kind: 'voice', media_path: path, duration_ms: Math.min(ms, MAX_REC_MS) }, { _localUrl: local }, async () => {
      const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: type, cacheControl: '3600' });
      return error;
    });
    setTimeout(() => URL.revokeObjectURL(local), 60000);
  }
  $('btn-mic').addEventListener('click', startRec);
  $('rec-send').addEventListener('click', () => stopRec(true));
  $('rec-cancel').addEventListener('click', () => stopRec(false));

  // ---------- photos ----------
  $('btn-photo').addEventListener('click', () => $('photo-input').click());
  $('photo-input').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f || !current) return;
    if (!f.type.startsWith('image/')) { toast('Choose a photo.'); return; }
    if (f.size > 40 * 1024 * 1024) { toast('That photo is too big.'); return; }
    let blob;
    try { blob = await shrink(f, 1280, 'image/jpeg', 0.8); } catch (_e) { toast('Could not read this photo.'); return; }
    const path = current.id + '/' + uuid() + '.jpg';
    const local = URL.createObjectURL(blob);
    await sendRow({ kind: 'image', media_path: path }, { _localUrl: local }, async () => {
      const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', cacheControl: '3600' });
      return error;
    });
    setTimeout(() => URL.revokeObjectURL(local), 60000);
  });

  // ---------- stickers ----------
  let stkTab = 'builtin', stkEdit = false;
  function setTab(t) {
    stkTab = t; stkEdit = false;
    $('tab-builtin').classList.toggle('on', t === 'builtin');
    $('tab-mine').classList.toggle('on', t === 'mine');
    $('tab-builtin').setAttribute('aria-selected', t === 'builtin');
    $('tab-mine').setAttribute('aria-selected', t === 'mine');
    renderStickers();
  }
  async function renderStickers() {
    const grid = $('stk-grid');
    grid.replaceChildren();
    $('stk-actions').hidden = stkTab !== 'mine';
    $('stk-empty').hidden = true;
    $('stk-edit').textContent = stkEdit ? 'Done' : 'Edit';
    if (stkTab === 'builtin') {
      for (const s of BUILTIN) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'stk-btn'; b.setAttribute('aria-label', 'Send sticker ' + s.text);
        b.append(stickerTile(s));
        b.addEventListener('click', () => sendSticker({ body: 'builtin:' + s.id }));
        grid.append(b);
      }
      return;
    }
    const folder = 'stickers/' + me.id;
    const { data } = await sb.storage.from(BUCKET).list(folder, { limit: 100, sortBy: { column: 'created_at', order: 'desc' } });
    if (stkTab !== 'mine') return;
    const paths = (data || []).filter((f) => f.id && f.name).map((f) => folder + '/' + f.name);
    await warmUrls(paths);
    $('stk-empty').hidden = paths.length > 0;
    for (const p of paths) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'stk-btn';
      b.setAttribute('aria-label', stkEdit ? 'Delete sticker' : 'Send sticker');
      const img = document.createElement('img'); img.alt = ''; getUrl(p).then((u) => { if (u) img.src = u; });
      b.append(img);
      if (stkEdit) { const d = document.createElement('span'); d.className = 'del'; d.textContent = '×'; b.append(d); }
      b.addEventListener('click', async () => {
        if (!stkEdit) { sendSticker({ media_path: p }); return; }
        const { error } = await sb.storage.from(BUCKET).remove([p]);
        if (error) toast('Could not delete.'); else renderStickers();
      });
      grid.append(b);
    }
  }
  function sendSticker(part) {
    $('stk-modal').hidden = true;
    sendRow({ kind: 'sticker', body: part.body || null, media_path: part.media_path || null });
  }
  $('btn-sticker').addEventListener('click', () => { $('stk-modal').hidden = false; setTab(stkTab); });
  $('stk-close').addEventListener('click', () => { $('stk-modal').hidden = true; });
  $('tab-builtin').addEventListener('click', () => setTab('builtin'));
  $('tab-mine').addEventListener('click', () => setTab('mine'));
  $('stk-edit').addEventListener('click', () => { stkEdit = !stkEdit; renderStickers(); });
  $('stk-add').addEventListener('click', () => $('sticker-input').click());
  $('sticker-input').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (!f.type.startsWith('image/')) { toast('Choose a picture.'); return; }
    let blob;
    try { blob = await shrink(f, 256, 'image/webp', 0.9); } catch (_e) { toast('Could not read this picture.'); return; }
    const ext = blob.type === 'image/png' ? 'png' : 'webp';
    const { error } = await sb.storage.from(BUCKET).upload('stickers/' + me.id + '/' + uuid() + '.' + ext, blob, { contentType: blob.type, cacheControl: '3600' });
    if (error) { toast('Could not add sticker.'); return; }
    stkEdit = false; renderStickers();
  });

  $('btn-back').addEventListener('click', async () => {
    stopRec(false);
    if (playing) playing.pause();
    current = null;
    if (channel) { sb.removeChannel(channel); channel = null; }
    await loadList();
    show('v-list');
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
