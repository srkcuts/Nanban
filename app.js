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
  const COLS = 'id, sender_id, body, kind, media_path, duration_ms, created_at, reply_to, forwarded, edited_at, deleted_at, file_size';

  let me = null;            // { id, username, display_name }
  let current = null;       // { id, other }
  let channel = null;
  let shownIds = new Set();

  // Built-in stickers: drawn by the app, nothing is stored. Message body is "builtin:<id>".
  const BUILTIN = [
    ['super', 'SUPER!', '#ffd84d', 0], ['sorry', 'SORRY', '#ffc2b8', 1], ['okda', 'OK DA', '#bfe8cb', 0],
    ['enga', 'ENGA?', '#cdd6ff', 1], ['lol', 'LOL', '#f2dcf5', 0], ['night', 'GOOD NIGHT', '#d4af37', 1],
    ['seri', 'SERI', '#ffe2c7', 0], ['aama', 'AAMA', '#c8f0ee', 1], ['illa', 'ILLA', '#ffd0dc', 0],
    ['dei', 'DEI!', '#e6f2a8', 1], ['vaa', 'VAA DA', '#ffd84d', 0], ['thanks', 'THANKS', '#bfe8cb', 1],
    ['love', 'LOVE U', '#ffc2d4', 0], ['miss', 'MISS U', '#f2dcf5', 1], ['wait', 'WAIT', '#cdd6ff', 0], ['busy', 'BUSY', '#ffe2c7', 1]
  ].map(([id, text, color, round]) => ({ id, text, color, round }));
  // moving stickers: an emoji with a word, animated by CSS
  const ANIM = [
    ['a_hi', '\u{1F44B}', 'HI DA', 'wave'], ['a_love', '\u2764\uFE0F', 'LOVE U', 'beat'], ['a_lol', '\u{1F923}', 'HA HA', 'shake'], ['a_super', '\u{1F929}', 'SUPER', 'bounce'],
    ['a_vanakkam', '\u{1F64F}', 'VANAKKAM', 'float'], ['a_ok', '\u{1F44D}', 'OK DA', 'bounce'], ['a_cry', '\u{1F62D}', 'SORRY', 'shake'], ['a_angry', '\u{1F621}', 'KOVAM', 'shake'],
    ['a_night', '\u{1F319}', 'GOOD NIGHT', 'float'], ['a_morning', '\u{1F31E}', 'GOOD MORNING', 'spin'], ['a_party', '\u{1F973}', 'PARTY', 'bounce'], ['a_bday', '\u{1F382}', 'HAPPY BDAY', 'beat'],
    ['a_food', '\u{1F35B}', 'SAAPTIYA?', 'float'], ['a_think', '\u{1F914}', 'ENNA?', 'wave'], ['a_sleep', '\u{1F634}', 'THOOKAM', 'float'], ['a_bless', '\u2728', 'GOD BLESS', 'beat']
  ].map(([id, emoji, text, anim]) => ({ id, emoji, text, anim }));
  const builtinById = Object.fromEntries(BUILTIN.concat(ANIM).map((s) => [s.id, s]));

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
  const preview = (m) => (m.deleted_at || m.kind === 'deleted' ? 'This message was deleted' : m.kind === 'image' ? 'Photo' : m.kind === 'sticker' ? 'Sticker' : m.kind === 'voice' ? 'Voice note' : m.kind === 'video' ? 'Video' : m.kind === 'file' ? 'Document: ' + m.body : m.body);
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
  let viewing = null;       // the chat photo shown full screen (profile photos have no download)
  function openViewer(src, m) {
    if (!src) return;
    viewing = m && m.media_path ? m : null;
    $('viewer-save').hidden = !viewing;
    $('viewer-img').src = src; $('viewer').hidden = false;
  }
  // Save a photo, video, voice note or document to the phone's Downloads.
  async function download(m) {
    const ext = m.media_path.slice(m.media_path.lastIndexOf('.'));
    const d = new Date(m.created_at), two = (n) => String(n).padStart(2, '0');
    const name = m.kind === 'file' ? m.body
      : 'nanban-' + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) + ext;
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(m.media_path, 60, { download: name });
    if (error || !data) { toast('Could not download.'); return; }
    // always downloaded, never opened as a web page
    const a = document.createElement('a'); a.href = data.signedUrl; a.download = name; a.rel = 'noopener';
    document.body.append(a); a.click(); a.remove();
    toast('Downloading\u2026');
  }
  $('viewer-save').addEventListener('click', (e) => { e.stopPropagation(); if (viewing) download(viewing); });
  $('viewer').addEventListener('click', () => { $('viewer').hidden = true; $('viewer-img').removeAttribute('src'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeOverlays(); });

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
    try { await sb.rpc('set_presence', { p_online: false }); } catch (_e) { /* ignore */ }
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
    const { data, error } = await sb.from('profiles').select('id, username, display_name, avatar_path').eq('id', user.id).single();
    signingIn = null;
    if (error || !data) { $('login-error').textContent = 'No profile for this account.'; await sb.auth.signOut(); return; }
    me = data;
    setAvatar($('me-name'), me.display_name, me.avatar_path);
    $('chat-filter').value = '';
    startPresence();
    await sb.rpc('mark_delivered_all');
    await loadList();
    show('v-list');
    startInbox();
    startCallInbox();
    setTimeout(remindBackup, 4000);
    refreshNotifBtn();
    if (pendingChat) { const id = pendingChat; pendingChat = null; openChatById(id); }
    checkShare();
  }
  // Fetch whatever arrived while the app was in the background.
  async function catchUp() {
    checkShare();
    if (current) loadPin(current.id);
    checkRinging();
    if (!current) { await sb.rpc('mark_delivered_all'); if (!$('v-list').hidden) loadList(); return; }
    const id = current.id;
    const { data } = await sb.from('messages').select(COLS).eq('conversation_id', id).gt('id', newestId).order('id', { ascending: true }).limit(500);
    if (!current || current.id !== id) return;
    await loadExtras(data || []);
    (data || []).forEach((m) => addMsg(m));
    const shown = [...byId.keys()];
    if (shown.length) {
      const { data: changed } = await sb.from('messages').select(COLS).in('id', shown).or('edited_at.not.is.null,deleted_at.not.is.null');
      const { data: r } = await sb.from('reactions').select('message_id, user_id, emoji').in('message_id', shown);
      if (!current || current.id !== id) return;
      (changed || []).forEach(updateMsg);
      (r || []).forEach(applyReaction);
    }
    await loadReceipts(id);
  }
  function onSignedOut() {
    stopRec(false);
    stopCalls();
    stopPresence();
    closeOverlays();
    stopPin(); clearDrafts(); closeEditor();
    store.set('nanban-lock', 'null'); setLocked(false); prefs.clear();   // next login is with the password anyway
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
  history.replaceState(null, '', location.pathname);   // start clean so the back button works
  function startInbox() {
    if (inbox) sb.removeChannel(inbox);
    // Row level security means this only delivers messages from my own chats.
    inbox = sb.channel('inbox')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => {
        const m = p.new;
        if (!me || m.sender_id === me.id) return;
        if (current && current.id === m.conversation_id) return;      // that chat is open and updates itself
        sb.rpc('mark_seen', { p_conv: m.conversation_id, p_upto: m.id, p_read: false }).then(() => {});
        if (!$('v-list').hidden) loadList(); else if (!prefOf(m.conversation_id).muted) toast('New message');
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

    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'open-chat') openChatById(e.data.id); checkRinging(); });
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
    const { data, error } = await sb.rpc('chat_list');
    if (!me) return;
    const box = $('chat-list');
    box.replaceChildren();
    if (error) { $('list-empty').hidden = false; $('list-empty').textContent = 'Could not load chats.'; return; }
    $('list-empty').hidden = data.length > 0;
    $('list-empty').textContent = 'No chats yet. Tap + to start one.';
    prefs.clear();
    data.forEach((r) => prefs.set(r.conversation_id, { pinned: !!r.pinned, muted: !!r.muted, archived: !!r.archived }));
    const archived = data.filter((r) => r.archived).length;
    if (!archived) showArchived = false;
    if (archived) {
      const b = button(showArchived ? '\u2039 Back to all chats' : 'Archived (' + archived + ')', () => { showArchived = !showArchived; loadList(); }, 'arch-row');
      box.append(b);
    }
    for (const r of data) {
      const other = { id: r.other_id, username: r.username, display_name: r.display_name };
      const unread = Number(r.unread) || 0;
      const btn = document.createElement('button');
      btn.className = 'item' + (unread ? ' unread' : '') + (r.muted ? ' muted-chat' : '');
      btn.dataset.archived = r.archived ? '1' : '';
      const av = document.createElement('div'); av.className = 'avatar'; setAvatar(av, other.display_name, r.avatar_path);
      const body = document.createElement('div'); body.className = 'body';
      const top = document.createElement('div'); top.className = 'top';
      const name = document.createElement('span'); name.className = 'name'; name.textContent = other.display_name;
      const time = document.createElement('span'); time.className = 'time'; time.textContent = r.last_at ? fmtList(r.last_at) : '';
      top.append(name, time);
      const bottom = document.createElement('div'); bottom.className = 'bottom';
      const last = document.createElement('div'); last.className = 'last';
      last.textContent = r.last_at ? (r.last_sender === me.id ? 'You: ' : '') + preview({ kind: r.last_kind, body: r.last_body }) : 'Say hi';
      const draft = getDraft(r.conversation_id);
      if (draft) { const tag = document.createElement('b'); tag.className = 'draft'; tag.textContent = 'Draft: '; last.replaceChildren(tag, draft); }
      bottom.append(last);
      const marks = (r.muted ? '\u{1F515}' : '') + (r.pinned ? '\u{1F4CC}' : '');
      if (marks) { const s = document.createElement('span'); s.className = 'marks'; s.textContent = marks; bottom.append(s); }
      if (unread) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = unread > 99 ? '99+' : unread; bottom.append(b); }
      body.append(top, bottom);
      btn.append(av, body);
      holdMenu(btn, r.conversation_id);
      btn.addEventListener('click', () => openChat(r.conversation_id, other));
      btn.dataset.find = (other.display_name + ' ' + other.username).toLowerCase();
      box.append(btn);
    }
    filterChats();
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
  const PAGE = 50;
  let oldestId = 0, newestId = 0, hasMore = false, loadingOld = false, missed = 0;
  let theirs = { delivered: 0, read: 0 };   // how far the other person has got
  let seenSent = 0;                         // newest id I have reported as read
  const nearBottom = () => { const b = $('msgs'); return b.scrollHeight - b.scrollTop - b.clientHeight < 150; };
  function toBottom() { $('msgs').scrollTop = $('msgs').scrollHeight; missed = 0; syncDown(); }
  function syncDown() {
    $('btn-down').hidden = nearBottom();
    if ($('btn-down').hidden) missed = 0;
    $('down-count').hidden = !missed; $('down-count').textContent = missed;
  }
  // Day labels are rebuilt after every change, so older pages slot in correctly.
  function fixDays() {
    const box = $('msgs');
    box.querySelectorAll('.day').forEach((d) => d.remove());
    let last = '';
    box.querySelectorAll('.msg').forEach((el) => {
      const label = fmtDay(el.dataset.at);
      if (label === last) return;
      last = label;
      const d = document.createElement('div'); d.className = 'day'; d.textContent = label;
      box.insertBefore(d, el);
    });
  }
  function updateTicks() {
    $('msgs').querySelectorAll('.msg.me').forEach((el) => {
      const t = el.querySelector('.tick');
      if (!t) return;
      const id = Number(el.dataset.id || 0);
      const state = !id ? 'wait' : id <= theirs.read ? 'read' : id <= theirs.delivered ? 'delivered' : 'sent';
      t.textContent = state === 'wait' ? '\u25F7' : state === 'sent' ? '\u2713' : '\u2713\u2713';
      t.className = 'tick ' + state;
      t.title = state === 'wait' ? 'Sending' : state[0].toUpperCase() + state.slice(1);
      t.setAttribute('aria-label', t.title);
    });
  }
  function applyReceipt(r) {
    if (!current || !r || r.user_id !== current.other.id || r.conversation_id !== current.id) return;
    theirs = { delivered: Math.max(theirs.delivered, Number(r.delivered_id)), read: Math.max(theirs.read, Number(r.read_id)) };
    updateTicks();
  }
  async function loadReceipts(id) {
    const { data } = await sb.from('receipts').select('conversation_id, user_id, delivered_id, read_id').eq('conversation_id', id);
    (data || []).forEach(applyReceipt);
  }
  function markRead() {
    if (!current || document.visibilityState !== 'visible' || newestId <= seenSent) return;
    seenSent = newestId;
    sb.rpc('mark_seen', { p_conv: current.id, p_upto: newestId, p_read: true }).then(() => {});
  }
  $('msgs').addEventListener('scroll', () => { syncDown(); if ($('msgs').scrollTop < 80) loadOlder(); });
  $('btn-down').addEventListener('click', toBottom);
  new ResizeObserver(() => { if (stick) toBottom(); }).observe($('msgs'));
  let stick = true;                         // stay at the bottom while the keyboard or composer resizes
  $('msgs').addEventListener('scroll', () => { stick = nearBottom(); });

  function stickerTile(s) {
    if (s.emoji) {
      const a = document.createElement('div'); a.className = 'stk-anim a-' + s.anim;
      const e = document.createElement('b'); e.textContent = s.emoji;
      const w = document.createElement('span'); w.textContent = s.text;
      a.append(e, w);
      return a;
    }
    const t = document.createElement('div');
    t.className = 'stk-tile' + (s.round ? ' round' : '');
    t.style.background = s.color; t.textContent = s.text;
    return t;
  }
  function mediaImg(m) {
    const img = document.createElement('img');
    img.alt = m.kind === 'sticker' ? 'Sticker' : 'Photo';
    img.addEventListener('load', () => { if (stick) toBottom(); });
    if (m._localUrl) img.src = m._localUrl;
    else getUrl(m.media_path).then((u) => { if (u) img.src = u; else img.alt = 'Could not load'; });
    if (m.kind === 'image') img.addEventListener('click', () => openViewer(img.currentSrc || img.src, m));
    return img;
  }
  let playing = null;       // only one voice note plays at a time
  const voiceRate = () => { const r = Number(store.get('nanban-speed')); return r === 1.5 || r === 2 ? r : 1; };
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
      audio.defaultPlaybackRate = audio.playbackRate = voiceRate();
      audio.play().catch(() => toast('Could not play this voice note.'));
    });
    const speed = button('', () => {
      const next = { 1: 1.5, 1.5: 2, 2: 1 }[voiceRate()] || 1;
      store.set('nanban-speed', String(next));
      $('msgs').querySelectorAll('.vp-speed').forEach((x) => { x.textContent = next + '\u00d7'; });
      if (playing) playing.playbackRate = next;
    }, 'vp-speed');
    speed.textContent = voiceRate() + '\u00d7'; speed.setAttribute('aria-label', 'Playback speed');
    wrap.append(btn, bar, dur, speed);
    return wrap;
  }
  // Put text into an element with web links that can be tapped. Built from text nodes: never parsed as HTML.
  const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
  function linkify(el, value) {
    let at = 0;
    for (const found of String(value).matchAll(LINK)) {
      let url = found[0].replace(/[.,;:!?'*_~]+$/, '');                 // a full stop after a link is not part of it
      while (/[)\]}]$/.test(url) && url.split(/[([{]/).length < url.split(/[)\]}]/).length) url = url.slice(0, -1);
      if (/^(https?:\/\/|www\.)$/i.test(url)) continue;
      const a = document.createElement('a');
      a.href = /^www\./i.test(url) ? 'https://' + url : url;
      a.target = '_blank'; a.rel = 'noopener noreferrer'; a.draggable = false; a.textContent = url;
      el.append(String(value).slice(at, found.index), a);
      at = found.index + url.length;
    }
    el.append(String(value).slice(at));
    return el;
  }
  // Fill (or refill, after an edit or delete) the bubble of one message.
  function renderBody(el, m) {
    el.replaceChildren();
    const kind = m.kind || 'text';
    const gone = !!m.deleted_at;
    el.className = 'msg ' + (m.sender_id === me.id ? 'me' : 'them') + (gone ? ' gone' : (kind === 'image' ? ' media' : '') + (kind === 'sticker' ? ' sticker' : '') + (kind === 'voice' ? ' voice' : '') + (kind === 'video' ? ' video' : ''));
    const text = (value) => { const d = document.createElement('span'); d.className = 'text'; return linkify(d, value); };
    if (gone) el.append(text('This message was deleted'));
    else {
      if (m.forwarded) { const f = document.createElement('span'); f.className = 'fwd'; f.textContent = 'Forwarded'; el.append(f); }
      if (m.reply_to) el.append(quoteBox(m.reply_to));
      if (kind === 'voice') el.append(voicePlayer(m));
      else if (kind === 'text') { const t = text(m.body), card = linkCard(t); if (card) { el.classList.add('has-lp'); el.append(card); } el.append(t); }
      else if (kind === 'image' || kind === 'video') { el.append(kind === 'image' ? mediaImg(m) : mediaVideo(m)); if (m.body) { const c = text(m.body); c.classList.add('cap'); el.append(c); } }
      else if (kind === 'file') el.append(docBox(m));
      else if (kind === 'sticker') {
        const b = m.body && m.body.startsWith('builtin:') ? builtinById[m.body.slice(8)] : null;
        el.append(b ? stickerTile(b) : mediaImg(m));
      }
    }
    const t = document.createElement('time');
    t.textContent = (starred.has(m.id) && !gone ? '\u2605 ' : '') + (m.edited_at && !gone ? 'edited ' : '') + fmtTime(m.created_at);
    if (m.sender_id === me.id && !gone) { const k = document.createElement('span'); k.className = 'tick'; t.append(k); }
    el.append(t);
    if (!gone && kind === 'text' && !m.reply_to && onlyEmoji(m.body)) el.classList.add('jumbo');
    if (!gone) drawReactions(el, m.id);
  }
  function addMsg(m, pending, bulk) {
    if (!pending && (shownIds.has(m.id) || hidden.has(m.id))) return;
    if (!pending) { shownIds.add(m.id); byId.set(m.id, m); newestId = Math.max(newestId, m.id); }
    const follow = nearBottom();
    const el = document.createElement('div');
    el.dataset.at = m.created_at;
    if (!pending) el.dataset.id = m.id;
    renderBody(el, m);
    if (pending) el.classList.add('pending');
    // keep messages in order: before any newer one, and before ones still being sent
    const later = pending ? null : [...$('msgs').querySelectorAll('.msg')].find((x) => !x.dataset.id || Number(x.dataset.id) > m.id);
    $('msgs').insertBefore(el, later || null);
    if (bulk) return el;                    // the caller fixes days, ticks and scroll once
    fixDays(); updateTicks();
    if (follow || m.sender_id === me.id) toBottom(); else { missed += 1; syncDown(); }
    return el;
  }

  async function openChat(id, other) {
    stopRec(false);
    saveDraft();
    current = { id, other };
    shownIds = new Set(); oldestId = 0; newestId = 0; hasMore = false; loadingOld = false; missed = 0; seenSent = 0; stick = true;
    theirs = { delivered: 0, read: 0 };
    byId.clear(); reacts.clear(); starred.clear(); hidden.clear(); clearCtx();
    $('msgs').replaceChildren(); $('btn-down').hidden = true;
    $('chat-title').textContent = other.display_name;
    setAvatar($('chat-avatar'), other.display_name, other.avatar_path);
    loadTheirProfile(other);
    applyWall();
    $('msg-input').value = getDraft(id); syncComposer();
    watchPin(id);
    if (!history.state || !history.state.chat) history.pushState({ chat: true }, '');
    show('v-chat');
    watchStatus();
    if (channel) { sb.removeChannel(channel); channel = null; }
    channel = sb.channel('chat-' + id)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: 'conversation_id=eq.' + id },
        (p) => {
          if (!current || current.id !== id) return;
          removePending(p.new); addMsg(p.new);
          if (p.new.sender_id !== me.id) { setTyping(false); markRead(); }
        })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: 'conversation_id=eq.' + id },
        (p) => { if (current && current.id === id) updateMsg(p.new); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reactions', filter: 'conversation_id=eq.' + id }, (p) => applyReaction(p.new))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'receipts', filter: 'conversation_id=eq.' + id }, (p) => applyReceipt(p.new))
      .on('broadcast', { event: 'typing' }, (p) => { if (p.payload && p.payload.from === other.id) setTyping(true); })
      .subscribe();
    const { data } = await sb.from('messages').select(COLS).eq('conversation_id', id).order('id', { ascending: false }).limit(PAGE);
    if (!current || current.id !== id) return;
    const list = (data || []).reverse();
    await warmUrls(list.filter((m) => m.media_path).map((m) => m.media_path));
    await loadExtras(list);
    if (!current || current.id !== id) return;
    hasMore = list.length === PAGE;
    if (list.length) oldestId = list[0].id;
    list.forEach((m) => addMsg(m, false, true));
    fixDays(); updateTicks(); toBottom();
    await loadReceipts(id);
    markRead();
  }
  // Scrolling to the top brings in older messages, all the way back to the first one.
  async function loadOlder() {
    if (!current || !hasMore || loadingOld) return;
    const id = current.id;
    loadingOld = true;
    const { data, error } = await sb.from('messages').select(COLS).eq('conversation_id', id).lt('id', oldestId).order('id', { ascending: false }).limit(PAGE);
    if (!current || current.id !== id) return;
    if (error) { loadingOld = false; return; }
    const list = (data || []).reverse();
    await warmUrls(list.filter((m) => m.media_path).map((m) => m.media_path));
    await loadExtras(list);
    if (!current || current.id !== id) return;
    hasMore = list.length === PAGE;
    if (list.length) {
      oldestId = list[0].id;
      const box = $('msgs'), fromBottom = box.scrollHeight - box.scrollTop;
      box.style.overflowAnchor = 'none';
      list.forEach((m) => addMsg(m, false, true));
      fixDays(); updateTicks();
      box.scrollTop = box.scrollHeight - fromBottom;     // keep the same message under the thumb
      box.style.overflowAnchor = '';
    }
    loadingOld = false;
  }
  function closeChat() {
    stopRec(false);
    saveDraft();
    stopPin();
    if (playing) playing.pause();
    current = null;
    clearCtx();
    stopStatus();
    if (channel) { sb.removeChannel(channel); channel = null; }
    $('stk-modal').hidden = true;
    show('v-list');
    loadList();
  }
  // Phone back button: close what is on top, then the chat, and only then leave the app.
  function closeOverlays() {
    let closed = false;
    if (!$('edit').hidden) { closeEditor(); return true; }
    ['viewer', 'stk-modal', 'modal', 'set-modal', 'act-modal', 'pick-modal', 'send-modal', 'info-modal'].forEach((id) => { if (!$(id).hidden) { $(id).hidden = true; closed = true; } });
    return closed;
  }
  window.addEventListener('popstate', () => {
    if (!me) return;
    if (call) {
      if (!$('call').classList.contains('mini')) { minimize(true); history.pushState(current ? { chat: true } : { call: true }, ''); return; }
      if (!current && !closeOverlays()) { history.pushState({ call: true }, ''); toast('The call is still on. End it before leaving.'); return; }
      if (!current) return;
    }
    if (closeOverlays()) { if (current) history.pushState({ chat: true }, ''); return; }
    if (current) closeChat();
  });

  // ---------- reply, edit, delete, react, forward, star ----------
  const byId = new Map(), reacts = new Map(), starred = new Set(), hidden = new Set();
  const quoted = new Map();                  // originals of replies that are not on screen
  const EMOJI = ['\u{1F44D}', '\u2764\uFE0F', '\u{1F602}', '\u{1F62E}', '\u{1F622}', '\u{1F64F}'];
  const EDIT_MS = 15 * 60 * 1000;
  let replyTo = null, editing = null;
  const nameOf = (uid) => (uid === me.id ? 'You' : current ? current.other.display_name : '');

  async function loadExtras(list) {
    const ids = list.map((m) => m.id);
    if (!ids.length) return;
    list.forEach((m) => quoted.set(m.id, m));
    const need = [...new Set(list.map((m) => m.reply_to).filter((r) => r && !quoted.has(r)))];
    const [r, s, h, q] = await Promise.all([
      sb.from('reactions').select('message_id, user_id, emoji').in('message_id', ids),
      sb.from('stars').select('message_id').in('message_id', ids),
      sb.from('hidden_messages').select('message_id').in('message_id', ids),
      need.length ? sb.from('messages').select(COLS).in('id', need) : { data: [] }
    ]);
    (r.data || []).forEach((x) => { const o = reacts.get(x.message_id) || {}; o[x.user_id] = x.emoji; reacts.set(x.message_id, o); });
    (s.data || []).forEach((x) => starred.add(x.message_id));
    (h.data || []).forEach((x) => hidden.add(x.message_id));
    (q.data || []).forEach((m) => quoted.set(m.id, m));
  }
  const elOf = (id) => $('msgs').querySelector('.msg[data-id="' + Number(id) + '"]');
  function quoteBox(id) {
    const o = byId.get(id) || quoted.get(id);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'quote'; b.dataset.ref = id;
    const who = document.createElement('strong'); who.textContent = o ? nameOf(o.sender_id) : 'Message';
    const what = document.createElement('span'); what.textContent = o ? preview(o) : 'Tap to see';
    b.append(who, what);
    b.addEventListener('click', () => jumpTo(id));
    return b;
  }
  async function jumpTo(id) {
    const chat = current && current.id;
    for (let i = 0; i < 40 && !elOf(id) && hasMore && !loadingOld && current && current.id === chat; i++) await loadOlder();
    const el = elOf(id);
    if (!el) { toast('That message is not here.'); return; }
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
  function redraw(id) {
    const el = elOf(id), m = byId.get(id);
    if (!el || !m) return;
    const follow = nearBottom();
    renderBody(el, m); updateTicks();
    if (follow) toBottom();
  }
  function updateMsg(m) {
    quoted.set(m.id, m);
    if (pinned && pinned.id === m.id) { pinned = { ...pinned, ...m }; showPin(); }
    if (byId.has(m.id)) {
      const old = byId.get(m.id);
      if (old.body !== m.body || old.deleted_at !== m.deleted_at || old.edited_at !== m.edited_at) { byId.set(m.id, m); redraw(m.id); }
    }
    // replies that quote it show the new text too
    $('msgs').querySelectorAll('.quote[data-ref="' + Number(m.id) + '"] span').forEach((s) => { s.textContent = preview(m); });
    if (m.deleted_at && ((replyTo && replyTo.id === m.id) || (editing && editing.id === m.id))) clearCtx();
  }
  function drawReactions(el, id) {
    const all = Object.values(reacts.get(id) || {}).filter(Boolean);
    el.querySelector('.react-chip')?.remove();
    el.classList.toggle('reacted', all.length > 0);
    if (!all.length) return;
    const c = document.createElement('span'); c.className = 'react-chip';
    c.textContent = [...new Set(all)].join('') + (all.length > 1 ? ' ' + all.length : '');
    el.append(c);
  }
  function applyReaction(r) {
    if (!r || !r.message_id) return;
    const o = reacts.get(r.message_id) || {}; o[r.user_id] = r.emoji; reacts.set(r.message_id, o);
    const el = elOf(r.message_id), m = byId.get(r.message_id);
    if (el && m && !m.deleted_at) { const follow = nearBottom(); drawReactions(el, r.message_id); if (follow) toBottom(); }
  }
  async function react(m, emoji) {
    const before = (reacts.get(m.id) || {})[me.id] || null;
    const next = before === emoji ? null : emoji;
    applyReaction({ message_id: m.id, user_id: me.id, emoji: next });
    const { error } = await sb.rpc('react', { p_id: m.id, p_emoji: next });
    if (error) { applyReaction({ message_id: m.id, user_id: me.id, emoji: before }); toast('Could not react.'); }
  }

  function showCtx(title, text) { $('ctx-title').textContent = title; $('ctx-preview').textContent = text; $('ctx-bar').hidden = false; $('msg-input').focus(); }
  function clearCtx() {
    const was = editing;
    replyTo = null; editing = null; $('ctx-bar').hidden = true;
    if (was) { $('msg-input').value = ''; syncComposer(); }
  }
  function startReply(m) { clearCtx(); replyTo = m; showCtx('Replying to ' + nameOf(m.sender_id), preview(m)); }
  function startEdit(m) { clearCtx(); editing = m; $('msg-input').value = m.body; syncComposer(); showCtx('Editing message', m.body); }
  async function saveEdit(body) {
    const m = editing;
    clearCtx();
    if (body === m.body) return;
    const { error } = await sb.rpc('edit_message', { p_id: m.id, p_body: body });
    if (error) { toast('Could not edit. Messages can be edited for 15 minutes.'); return; }
    updateMsg({ ...m, body, edited_at: new Date().toISOString() });
  }
  $('ctx-close').addEventListener('click', clearCtx);

  async function toggleStar(m) {
    const on = !starred.has(m.id);
    const { error } = on ? await sb.from('stars').insert({ message_id: m.id }) : await sb.from('stars').delete().eq('message_id', m.id);
    if (error) { toast('Could not update star.'); return; }
    if (on) starred.add(m.id); else starred.delete(m.id);
    redraw(m.id);
  }
  async function deleteForMe(m) {
    const { error } = await sb.from('hidden_messages').insert({ message_id: m.id });
    if (error) { toast('Could not delete.'); return; }
    hidden.add(m.id); byId.delete(m.id); elOf(m.id)?.remove(); fixDays();
  }
  async function deleteForAll(m) {
    const { error } = await sb.rpc('delete_for_everyone', { p_id: m.id });
    if (error) { toast('Could not delete.'); return; }
    updateMsg({ ...m, body: null, media_path: null, deleted_at: new Date().toISOString() });
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch (_e) { toast('Could not copy.'); }
  }

  // Forward: photos and voice notes are copied into the other chat, because files are private to a chat.
  async function forward(m, to) {
    let path = m.media_path || null;
    if (path && !path.startsWith('stickers/')) {
      const dest = to + '/' + uuid() + path.slice(path.lastIndexOf('.'));
      const { error } = await sb.storage.from(BUCKET).copy(path, dest);
      if (error) { toast('Could not forward.'); return; }
      path = dest;
    }
    const { error } = await sb.from('messages').insert({ conversation_id: to, kind: m.kind, body: m.body, media_path: path, duration_ms: m.duration_ms || null, file_size: m.file_size || null, forwarded: true });
    toast(error ? 'Could not forward.' : 'Forwarded.');
  }

  function button(label, fn, cls) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener('click', fn);
    return b;
  }
  // Lifting the finger after a long press must not press whatever just appeared under it:
  // the menu only accepts a tap that also started on the menu.
  let armed = false;
  $('act-modal').addEventListener('pointerdown', () => { armed = true; }, true);
  $('act-modal').addEventListener('click', (e) => { if (!armed && e.detail !== 0) { e.stopPropagation(); e.preventDefault(); } }, true);
  function openActions(m) {
    armed = false;
    if (!m || m.deleted_at && !current) return;
    const emoji = $('act-emoji'), list = $('act-list');
    emoji.replaceChildren(); list.replaceChildren();
    const close = () => { $('act-modal').hidden = true; };
    const item = (label, fn, cls) => list.append(button(label, () => { close(); fn(); }, cls));
    if (!m.deleted_at) {
      const mine = (reacts.get(m.id) || {})[me.id];
      EMOJI.forEach((e) => emoji.append(button(e, () => { close(); react(m, e); }, mine === e ? 'on' : '')));
      const more = button('+', () => {
        const grid = document.createElement('div'); grid.className = 'emo-grid';
        CATS[0][2].concat(CATS[1][2], CATS[2][2]).forEach((e) => grid.append(button(e, () => { close(); react(m, e); })));
        emoji.replaceChildren(); list.replaceChildren(grid);
      });
      more.setAttribute('aria-label', 'More reactions');
      emoji.append(more);
      if (m.kind === 'sticker' && m.media_path && !m.media_path.startsWith('stickers/' + me.id + '/')) item('Add to my stickers', () => keepSticker(m.media_path));
      item('Reply', () => startReply(m));
      if (m.kind === 'text') item('Copy', () => copyText(m.body));
      if (m.media_path && m.kind !== 'sticker') item('Download', () => download(m));
      item('Forward', () => openForward(m));
      const isPinned = pinned && pinned.id === m.id;
      item(isPinned ? 'Unpin' : 'Pin', () => setPin(isPinned ? null : m));
      item(starred.has(m.id) ? 'Remove star' : 'Star', () => toggleStar(m));
      if (m.sender_id === me.id && m.kind === 'text' && Date.now() - new Date(m.created_at).getTime() < EDIT_MS) item('Edit', () => startEdit(m));
    }
    item('Delete', () => askDelete(m), 'danger');
    $('act-modal').hidden = false;
  }
  function askDelete(m) {
    const list = $('act-list');
    $('act-emoji').replaceChildren(); list.replaceChildren();
    const item = (label, fn, cls) => list.append(button(label, () => { $('act-modal').hidden = true; fn(); }, cls));
    item('Delete for me', () => deleteForMe(m), 'danger');
    if (m.sender_id === me.id && !m.deleted_at) item('Delete for everyone', () => deleteForAll(m), 'danger');
    item('Cancel', () => {});
    $('act-modal').hidden = false;
  }
  $('act-modal').addEventListener('click', (e) => { if (e.target === $('act-modal')) $('act-modal').hidden = true; });

  function pickRow(title, sub, fn) {
    const b = button('', () => { $('pick-modal').hidden = true; fn(); });
    b.textContent = title;
    const s = document.createElement('small'); s.textContent = sub; b.append(s);
    $('pick-list').append(b);
  }
  async function openPicker(title, fill) {
    $('pick-title').textContent = title; $('pick-list').replaceChildren(); $('pick-modal').hidden = false;
    await fill();
  }
  function openForward(m) {
    openPicker('Forward to', async () => {
      const { data } = await sb.rpc('chat_list');
      (data || []).forEach((r) => pickRow(r.display_name, '@' + r.username, () => forward(m, r.conversation_id)));
    });
  }
  $('btn-stars').addEventListener('click', () => openPicker('Starred messages', async () => {
    const [st, chats] = await Promise.all([sb.from('stars').select('message_id').order('created_at', { ascending: false }).limit(100), sb.rpc('chat_list')]);
    const ids = (st.data || []).map((x) => x.message_id);
    const { data } = ids.length ? await sb.from('messages').select(COLS + ', conversation_id').in('id', ids).order('id', { ascending: false }) : { data: [] };
    const rows = (data || []).filter((m) => !m.deleted_at);
    if (!rows.length) { pickRow('No starred messages yet', 'Hold a message and tap Star.', () => {}); return; }
    rows.forEach((m) => {
      const c = (chats.data || []).find((x) => x.conversation_id === m.conversation_id);
      if (!c) return;
      pickRow(preview(m), (m.sender_id === me.id ? 'You' : c.display_name) + ' \u00b7 ' + fmtDay(m.created_at) + ' ' + fmtTime(m.created_at), async () => {
        await openChat(c.conversation_id, { id: c.other_id, username: c.username, display_name: c.display_name });
        jumpTo(m.id);
      });
    });
  }));
  $('pick-close').addEventListener('click', () => { $('pick-modal').hidden = true; });

  // Long press (or right click) opens the actions; swipe right replies.
  (() => {
    const box = $('msgs');
    let timer = null, start = null, held = false;
    const msgOf = (e) => { const el = e.target.closest('.msg[data-id]'); return el ? { el, m: byId.get(Number(el.dataset.id)) } : null; };
    const stop = () => { clearTimeout(timer); if (start) { start.el.style.transform = ''; start = null; } };
    box.addEventListener('pointerdown', (e) => {
      held = false; stop();
      const hit = msgOf(e);
      if (!hit || !hit.m || e.button !== 0 || e.target.closest('video')) return;
      start = { ...hit, x: e.clientX, y: e.clientY, dx: 0, touch: e.pointerType !== 'mouse' };
      timer = setTimeout(() => { held = true; const m = start && start.m; stop(); if (m) openActions(m); }, 500);
    });
    box.addEventListener('pointermove', (e) => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) clearTimeout(timer);
      if (start.touch && !start.m.deleted_at && dx > 10 && Math.abs(dx) > Math.abs(dy)) { start.dx = Math.min(dx, 80); start.el.style.transform = 'translateX(' + start.dx + 'px)'; }
    });
    box.addEventListener('pointerup', () => { const s = start; stop(); if (s && s.dx > 55) { held = true; startReply(s.m); } });
    box.addEventListener('pointercancel', stop);
    // a long press or swipe must not also play, zoom or jump
    box.addEventListener('click', (e) => { if (held) { e.stopPropagation(); e.preventDefault(); held = false; } }, true);
    box.addEventListener('contextmenu', (e) => {
      const hit = msgOf(e);
      if (!hit || !hit.m) return;
      e.preventDefault(); if (start && start.touch) held = true; stop();
      if ($('act-modal').hidden) openActions(hit.m);
    });
  })();

  // ---------- online / last seen / typing ----------
  let beat = null, statusTimer = null, typingTimer = null, statusText = '', lastTypingSent = 0;
  const ping = (on) => { if (me) sb.rpc('set_presence', { p_online: on }).then(() => {}); };
  function startPresence() {
    stopPresence();
    ping(document.visibilityState === 'visible');
    beat = setInterval(() => { if (document.visibilityState === 'visible') ping(true); }, 25000);
  }
  function stopPresence() { clearInterval(beat); beat = null; stopStatus(); }
  function showStatus() { $('chat-status').textContent = typingTimer ? 'typing\u2026' : statusText; }
  function setTyping(on) {
    clearTimeout(typingTimer);
    typingTimer = on ? setTimeout(() => { typingTimer = null; showStatus(); }, 3500) : null;
    showStatus();
  }
  async function refreshStatus() {
    if (!current || document.visibilityState !== 'visible') return;
    const who = current.other.id;
    const { data } = await sb.from('profiles').select('online, last_seen_at').eq('id', who).maybeSingle();
    if (!current || current.other.id !== who) return;
    const at = data && data.last_seen_at;
    if (!at) statusText = '';
    else if (data.online && Date.now() - new Date(at).getTime() < 60000) statusText = 'online';
    else {
      const day = fmtDay(at);
      statusText = 'last seen ' + (day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day) + ' at ' + fmtTime(at);
    }
    showStatus();
  }
  function watchStatus() {
    stopStatus();
    refreshStatus();
    statusTimer = setInterval(refreshStatus, 15000);
  }
  function stopStatus() {
    clearInterval(statusTimer); clearTimeout(typingTimer);
    statusTimer = null; typingTimer = null; statusText = ''; showStatus();
  }
  document.addEventListener('visibilitychange', () => {
    if (!me) return;
    const visible = document.visibilityState === 'visible';
    ping(visible);
    if (!visible) return;
    catchUp().then(markRead);
    refreshStatus();
  });
  function removePending(m) {
    if (m.sender_id !== me.id) return;
    const p = $('msgs').querySelector('.msg.pending');
    if (p) p.remove();
  }

  // Send one message. `before` (optional) runs first, e.g. a photo upload; it returns an error or null.
  async function sendRow(row, tempExtra, before) {
    if (!current) return false;
    const conv = current.id;
    if (replyTo) { row = { ...row, reply_to: replyTo.id }; clearCtx(); }
    const temp = addMsg({ id: 'tmp', sender_id: me.id, created_at: new Date().toISOString(), body: null, media_path: null, ...row, ...(tempExtra || {}) }, true);
    const fail = (msg) => { if (temp) temp.append(' (not sent)'); if (msg) toast(msg); return false; };
    if (before) { const err = await before(); if (err) return fail('Upload failed. Check your connection.'); }
    const { data, error } = await sb.from('messages').insert({ conversation_id: conv, ...row }).select(COLS).single();
    if (error) return fail();
    if (temp) temp.remove();
    if (current && current.id === conv) { addMsg(data); fixDays(); }
    return true;
  }

  $('send-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const body = $('msg-input').value.trim();
    if (!body || !current) return;
    if (editing) { saveEdit(body); return; }
    $('msg-input').value = '';
    syncComposer();
    saveDraft();
    lastTypingSent = 0;
    sendRow({ kind: 'text', body });
  });
  function syncComposer() {
    const box = $('msg-input');
    const has = box.value.trim().length > 0;
    $('btn-send').hidden = !has; $('btn-mic').hidden = has;
    box.style.height = '';
    if (box.value && box.scrollHeight) box.style.height = Math.min(132, box.scrollHeight + 2) + 'px';
  }
  $('msg-input').addEventListener('focus', () => { $('stk-modal').hidden = true; });
  $('msg-input').addEventListener('input', () => {
    syncComposer();
    if (channel && current && $('msg-input').value && Date.now() - lastTypingSent > 2000) {
      lastTypingSent = Date.now();
      channel.send({ type: 'broadcast', event: 'typing', payload: { from: me.id } });
    }
  });
  // Computer: Enter sends, Shift+Enter makes a new line. Phone: Enter makes a new line.
  $('msg-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('send-form').requestSubmit(); }
  });
  $('btn-send').addEventListener('pointerdown', (e) => e.preventDefault());   // keeps the phone keyboard open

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

  // ---------- photos, videos, documents ----------
  const MAX_FILE = 16 * 1024 * 1024;
  const fmtSize = (n) => (!n ? '' : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
  const extOf = (name) => { const x = /\.([A-Za-z0-9]{1,8})$/.exec(name || ''); return x ? x[1].toLowerCase() : 'bin'; };
  let outgoing = null;                      // chosen file waiting for "Send"

  $('btn-photo').addEventListener('click', () => openPicker('Attach', () => {
    pickRow('Camera', 'Take a photo now', () => $('camera-input').click());
    pickRow('Video camera', 'Record a video, up to 16 MB', () => $('camvideo-input').click());
    pickRow('Photos or videos', 'Up to 10 at once. Videos up to 16 MB each', () => $('photo-input').click());
    pickRow('Document', 'Any file up to 16 MB', () => $('file-input').click());
    pickRow('Location', 'Send where you are now', sendLocation);
  }));
  function closePreview() {
    if (outgoing) (outgoing.many || [outgoing]).forEach((o) => URL.revokeObjectURL(o.url));
    outgoing = null; $('send-modal').hidden = true; $('preview-box').replaceChildren(); $('caption').value = '';
  }
  async function choose(f, asDocument) {
    if (!f || !current) return;
    closePreview();
    const kind = asDocument ? 'file' : f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : 'file';
    let blob = f;
    if (kind === 'image') {
      if (f.size > 40 * 1024 * 1024) { toast('That photo is too big.'); return; }
      try { blob = await shrink(f, 1280, 'image/jpeg', 0.8); } catch (_e) { toast('Could not read this photo.'); return; }
    } else if (f.size > MAX_FILE) { toast('Too big. The limit is 16 MB.'); return; }
    if (!current) return;
    outgoing = { kind, blob, name: (f.name || 'file').slice(-200), url: URL.createObjectURL(blob), conv: current.id };
    let view;
    if (kind === 'image') { view = document.createElement('img'); view.alt = 'Photo to send'; view.src = outgoing.url; }
    else if (kind === 'video') { view = document.createElement('video'); view.controls = true; view.playsInline = true; view.src = outgoing.url; }
    else { view = document.createElement('p'); view.textContent = '\u{1F4C4} ' + outgoing.name + ' (' + fmtSize(blob.size) + ')'; }
    $('preview-box').append(view);
    if (kind === 'image') { const item = outgoing; $('preview-box').append(button('\u270F\uFE0F Crop, draw, write', () => openEditor(item, view), 'link edit-open')); }
    $('caption').hidden = kind === 'file';
    $('send-modal').hidden = false;
  }
  $('photo-input').addEventListener('change', (e) => { const files = Array.from(e.target.files); e.target.value = ''; if (files.length > 1) chooseMany(files); else choose(files[0], false); });
  $('file-input').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; choose(f, true); });
  $('preview-cancel').addEventListener('click', closePreview);
  $('preview-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const o = outgoing, caption = $('caption').value.trim();
    if (!o || !current || current.id !== o.conv) { closePreview(); return; }
    outgoing = null; $('send-modal').hidden = true; $('preview-box').replaceChildren(); $('caption').value = '';
    if (o.many) { await sendMany(o, caption); return; }
    const ext = o.kind === 'image' ? 'jpg' : extOf(o.name);
    const type = o.kind === 'image' ? 'image/jpeg' : o.blob.type || 'application/octet-stream';
    const path = o.conv + '/' + uuid() + '.' + ext;
    const row = { kind: o.kind, media_path: path, file_size: o.blob.size };
    if (o.kind === 'file') row.body = o.name; else if (caption) row.body = caption;
    await sendRow(row, { _localUrl: o.url }, async () => {
      const { error } = await sb.storage.from(BUCKET).upload(path, o.blob, { contentType: type, cacheControl: '3600' });
      return error;
    });
    setTimeout(() => URL.revokeObjectURL(o.url), 60000);
  });
  function mediaVideo(m) {
    const v = document.createElement('video');
    v.controls = true; v.preload = 'metadata'; v.playsInline = true;
    v.addEventListener('loadedmetadata', () => { if (stick) toBottom(); });
    if (m._localUrl) v.src = m._localUrl;
    else getUrl(m.media_path).then((u) => { if (u) v.src = u; });
    return v;
  }
  function docBox(m) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'doc';
    const icon = document.createElement('b'); icon.textContent = '\u{1F4C4}';
    const label = document.createElement('span'); label.textContent = m.body;
    const size = document.createElement('small'); size.textContent = fmtSize(m.file_size);
    label.append(size); b.append(icon, label);
    b.addEventListener('click', () => download(m));
    return b;
  }

  // ---------- profiles ----------
  function setAvatar(el, name, path) {
    el.textContent = initials(name);
    el.dataset.path = path || '';
    if (!path) return;
    getUrl(path).then((u) => {
      if (!u || el.dataset.path !== path) return;
      const img = document.createElement('img'); img.alt = ''; img.src = u;
      el.replaceChildren(img);
    });
  }
  async function loadTheirProfile(other) {
    const { data } = await sb.from('profiles').select('about, avatar_path').eq('id', other.id).maybeSingle();
    if (!data || !current || current.other.id !== other.id) return;
    Object.assign(current.other, data);
    setAvatar($('chat-avatar'), other.display_name, data.avatar_path);
  }
  function openInfo(title) { $('info-title').textContent = title; $('info-body').replaceChildren(); $('info-modal').hidden = false; return $('info-body'); }
  $('info-close').addEventListener('click', () => { $('info-modal').hidden = true; });
  function line(text, cls) { const p = document.createElement('p'); p.textContent = text; p.className = cls || ''; return p; }
  function rows(...items) { const d = document.createElement('div'); d.className = 'act-list'; d.append(...items); return d; }

  function openContact() {
    if (!current) return;
    const o = current.other;
    const body = openInfo('Contact');
    const av = document.createElement('div'); av.className = 'avatar big'; setAvatar(av, o.display_name, o.avatar_path);
    if (o.avatar_path) av.addEventListener('click', async () => openViewer(await getUrl(o.avatar_path)));
    body.append(av, line(o.display_name, 'center-text'), line('@' + o.username, 'center-text muted'), line(o.about || '', 'center-text'),
      rows(button('Media, documents and links', openGallery), button('Search in this chat', openSearch), button('Wallpaper', openWalls), button('Save a copy of this chat', () => backup([{ conversation_id: current.id, display_name: o.display_name }])),
        ...prefButtons(current.id, () => { $('info-modal').hidden = true; })));
  }
  $('btn-menu').addEventListener('click', openContact);
  $('chat-avatar').addEventListener('click', openContact);
  $('chat-title').parentElement.addEventListener('click', openContact);

  async function openMyProfile() {
    const body = openInfo('My profile');
    const { data } = await sb.from('profiles').select('display_name, about, avatar_path').eq('id', me.id).maybeSingle();
    if (!data || $('info-modal').hidden) return;
    const av = document.createElement('div'); av.className = 'avatar big'; setAvatar(av, data.display_name, data.avatar_path);
    const field = (value, label, max) => { const i = document.createElement('input'); i.value = value || ''; i.maxLength = max; i.placeholder = label; i.setAttribute('aria-label', label); return i; };
    const name = field(data.display_name, 'Your name', 40), about = field(data.about, 'About', 140);
    body.replaceChildren(av, rows(button(data.avatar_path ? 'Change photo' : 'Add photo', () => $('avatar-input').click())), name, about,
      rows(
        button('Save name and about', async () => {
          const display_name = name.value.trim();
          if (!display_name) { toast('Name cannot be empty.'); return; }
          const { error } = await sb.from('profiles').update({ display_name, about: about.value.trim() || null }).eq('id', me.id);
          if (error) { toast('Could not save.'); return; }
          me.display_name = display_name; setAvatar($('me-name'), display_name, me.avatar_path); toast('Saved.');
        }),
        button('Back up all chats', async () => {
          const { data: chats, error } = await sb.rpc('chat_list');
          if (error) { toast('Backup failed.'); return; }
          backup(chats || []);
        })));
  }
  $('me-name').addEventListener('click', openMyProfile);
  $('avatar-input').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f || !me) return;
    let blob;
    try { blob = await shrink(f, 512, 'image/jpeg', 0.85); } catch (_e) { toast('Could not read this photo.'); return; }
    const path = 'avatars/' + me.id + '/' + uuid() + '.jpg';
    const { data: before } = await sb.from('profiles').select('avatar_path').eq('id', me.id).maybeSingle();
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', cacheControl: '3600' });
    const saved = error ? { error } : await sb.from('profiles').update({ avatar_path: path }).eq('id', me.id);
    if (saved.error) { toast('Could not save the photo.'); return; }
    if (before && before.avatar_path) await sb.storage.from(BUCKET).remove([before.avatar_path]);
    me.avatar_path = path; setAvatar($('me-name'), me.display_name, path);
    toast('Photo updated.');
    openMyProfile();
  });

  // ---------- settings, theme, chat filter ----------
  function applyTheme() {
    const pick = store.get('nanban-theme') || 'auto';
    if (pick === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = pick;
    const light = pick === 'light' || (pick === 'auto' && matchMedia('(prefers-color-scheme: light)').matches);
    document.querySelector('meta[name="theme-color"]').content = light ? '#ffffff' : '#0e0e10';
    document.querySelectorAll('[data-theme-pick]').forEach((b) => { const on = b.dataset.themePick === pick; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  }
  document.querySelectorAll('[data-theme-pick]').forEach((b) => b.addEventListener('click', () => { store.set('nanban-theme', b.dataset.themePick); applyTheme(); }));
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
  const closeSettings = () => { $('set-modal').hidden = true; };
  $('btn-settings').addEventListener('click', () => { $('set-modal').hidden = false; });
  $('set-close').addEventListener('click', closeSettings);
  $('set-modal').addEventListener('click', (e) => { if (e.target === $('set-modal')) closeSettings(); });
  ['btn-stars', 'btn-logout'].forEach((id) => $(id).addEventListener('click', closeSettings));
  $('btn-profile').addEventListener('click', () => { closeSettings(); openMyProfile(); });
  function filterChats() {
    const q = $('chat-filter').value.trim().toLowerCase();
    // searching looks through archived chats too
    $('chat-list').querySelectorAll('.item').forEach((el) => { el.hidden = q ? !el.dataset.find.includes(q) : !!el.dataset.archived !== showArchived; });
  }
  $('chat-filter').addEventListener('input', filterChats);

  // ---------- search ----------
  function openSearch() {
    if (!current) return;
    const conv = current.id;
    const body = openInfo('Search');
    const input = document.createElement('input'); input.type = 'search'; input.placeholder = 'Search messages'; input.setAttribute('aria-label', 'Search messages');
    const out = rows();
    body.append(input, out);
    let timer = null, turn = 0;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const mine = ++turn;
      timer = setTimeout(async () => {
        const q = input.value.trim();
        if (q.length < 2) { out.replaceChildren(); return; }
        const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
        const { data, error } = await sb.from('messages').select(COLS).eq('conversation_id', conv).ilike('body', pattern).neq('kind', 'sticker').order('id', { ascending: false }).limit(50);
        if (mine !== turn || !current || current.id !== conv) return;
        const ids = (data || []).map((m) => m.id);
        const { data: gone } = ids.length ? await sb.from('hidden_messages').select('message_id').in('message_id', ids) : { data: [] };
        const skip = new Set((gone || []).map((x) => x.message_id));
        const found = (data || []).filter((m) => !m.deleted_at && !skip.has(m.id));
        out.replaceChildren();
        if (error || !found.length) { out.append(line(error ? 'Search failed.' : 'Nothing found.', 'muted')); return; }
        found.forEach((m) => {
          const b = button(preview(m), () => { $('info-modal').hidden = true; jumpTo(m.id); });
          const s = document.createElement('small'); s.textContent = nameOf(m.sender_id) + ' \u00b7 ' + fmtDay(m.created_at) + ' ' + fmtTime(m.created_at);
          b.append(s); out.append(b);
        });
      }, 300);
    });
    input.focus();
  }

  // ---------- wallpaper (kept on this phone only) ----------
  const WALLS = {
    plain: '',
    gold: 'radial-gradient(circle at 50% 0, var(--w-gold), var(--chat) 70%)',
    dots: 'radial-gradient(var(--gold-deep) 1.5px, transparent 1.6px) 0 0/22px 22px var(--chat)',
    night: 'linear-gradient(160deg, var(--w-night), var(--chat))',
    forest: 'linear-gradient(160deg, var(--w-forest), var(--chat))',
    wine: 'linear-gradient(160deg, var(--w-wine), var(--chat))'
  };
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (_e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch (_e) { return false; } }
  };
  setTimeout(applyTheme, 0);      // after the whole script has run
  function applyWall() {
    const pick = store.get('nanban-wall') || 'plain';
    const photo = pick === 'photo' && store.get('nanban-wall-photo');
    document.querySelector('.msgs-wrap').style.background = photo ? 'linear-gradient(rgba(0,0,0,.45),rgba(0,0,0,.45)), url("' + photo + '") center/cover' : WALLS[pick] || '';
  }
  function openWalls() {
    const body = openInfo('Wallpaper');
    const grid = document.createElement('div'); grid.className = 'walls';
    Object.keys(WALLS).forEach((key) => {
      const b = button('', () => { store.set('nanban-wall', key); applyWall(); openWalls(); }, (store.get('nanban-wall') || 'plain') === key ? 'on' : '');
      b.setAttribute('aria-label', key + ' wallpaper');
      b.style.background = WALLS[key] || 'var(--chat)';
      grid.append(b);
    });
    body.append(grid, rows(button('Use my own photo', () => $('wall-input').click())));
  }
  $('wall-input').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const blob = await shrink(f, 1280, 'image/jpeg', 0.7);
      const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
      if (!store.set('nanban-wall-photo', url) || !store.set('nanban-wall', 'photo')) throw new Error('full');
      applyWall(); $('info-modal').hidden = true;
    } catch (_e) { toast('Could not use this photo.'); }
  });

  // ---------- backup: a text copy of the messages (files stay in Supabase) ----------
  let backingUp = false;
  async function backup(chats) {
    if (backingUp) return;
    backingUp = true;
    toast('Preparing backup\u2026');
    try {
      let out = 'Nanban backup, ' + new Date().toLocaleString() + '\n';
      for (const c of chats) {
        out += '\n===== Chat with ' + c.display_name + ' =====\n';
        let after = 0;
        for (;;) {
          const { data, error } = await sb.from('messages').select(COLS).eq('conversation_id', c.conversation_id).gt('id', after).order('id', { ascending: true }).limit(500);
          if (error) throw error;
          if (!data.length) break;
          for (const m of data) {
            const what = m.deleted_at ? '(deleted)' : m.kind === 'text' ? m.body
              : m.kind === 'sticker' ? '<Sticker>' : '<' + (m.kind === 'image' ? 'Photo' : m.kind === 'voice' ? 'Voice note' : m.kind === 'video' ? 'Video' : 'Document') + '>' + (m.body ? ' ' + m.body : '');
            out += '[' + new Date(m.created_at).toLocaleString() + '] ' + (m.sender_id === me.id ? me.display_name : c.display_name) + ': ' + what + '\n';
          }
          after = data[data.length - 1].id;
        }
      }
      const url = URL.createObjectURL(new Blob([out], { type: 'text/plain;charset=utf-8' }));
      const a = document.createElement('a'); a.href = url; a.download = 'nanban-backup-' + new Date().toISOString().slice(0, 10) + '.txt';
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast('Backup saved to Downloads.');
    } catch (_e) { toast('Backup failed. Check your connection.'); }
    backingUp = false;
  }

  // ---------- emoji and stickers ----------
  const words = (t) => t.split(' ');
  const CATS = [
    ['Smileys', '\u{1F600}', words('😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖 🙈 🙉 🙊')],
    ['Hands', '\u{1F44B}', words('👋 🤚 ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 👂 👃 👀 👅 👄 👶 🧒 👦 👧 🧑 👨 👩 🧓 👴 👵 🙅 🙆 💁 🙋 🙇 🤦 🤷 🏃 🚶 💃 🕺')],
    ['Hearts', '\u2764\uFE0F', words('❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💋 💌 💯 💢 💥 💫 💦 💨 💬 💭 💤 ✨ 🎉 🎊 🔥 ⭐ 🌟 ✅ ❌ ❓ ❗')],
    ['Nature', '\u{1F436}', words('🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🐺 🐴 🦄 🐝 🦋 🐌 🐞 🐜 🐢 🐍 🐙 🐠 🐬 🐳 🐘 🐪 🦒 🐐 🐑 🌵 🎄 🌲 🌳 🌴 🌱 🌿 🍀 🌺 🌻 🌹 🌷 🌸 💐 🌞 🌙 ⛅ 🌧️ ⛈️ 🌈 ❄️ 🌊')],
    ['Food', '\u{1F35B}', words('🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥕 🌽 🌶️ 🥒 🥔 🍠 🥐 🍞 🥖 🧀 🥚 🍳 🥞 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🌮 🌯 🥗 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍚 🍙 🍧 🍨 🍦 🧁 🍰 🎂 🍭 🍬 🍫 🍿 🍩 🍪 🥛 ☕ 🍵 🥤 🧃')],
    ['Things', '\u26BD', words('⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🏸 🏏 🥅 ⛳ 🎣 🥊 🎯 🎮 🎲 🎭 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🎻 🏆 🥇 🥈 🥉 🚗 🚕 🚌 🚓 🚑 🚒 🚲 🛵 🏍️ 🚂 ✈️ 🚀 ⛵ 🏠 🏫 🏥 ⛪ 🏖️ ⌚ 📱 💻 📷 📺 💡 🔦 📚 📝 ✏️ 📌 📎 🔑 🎁 🎈 💰 💳 ⏰ 📞')]
  ];
  const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null;
  const chars = (t) => (seg ? [...seg.segment(t)].map((x) => x.segment) : Array.from(t));
  function onlyEmoji(body) {
    const c = chars((body || '').trim());
    return !!seg && c.length >= 1 && c.length <= 3 && c.every((x) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(x));
  }
  function recents(key) { try { const v = JSON.parse(store.get(key) || '[]'); return Array.isArray(v) ? v : []; } catch (_e) { return []; } }
  function remember(key, item, max) {
    const id = JSON.stringify(item);
    store.set(key, JSON.stringify([item, ...recents(key).filter((x) => JSON.stringify(x) !== id)].slice(0, max)));
  }

  function insertEmoji(e) {
    const box = $('msg-input');
    if (box.value.length + e.length > box.maxLength) return;
    box.setRangeText(e, box.selectionStart, box.selectionEnd, 'end');
    remember('nanban-emoji', e, 24);
    box.dispatchEvent(new Event('input'));
  }
  $('emo-del').addEventListener('click', () => {
    const box = $('msg-input');
    let from = box.selectionStart; const to = box.selectionEnd;
    if (from === to) { const last = chars(box.value.slice(0, to)).pop(); if (!last) return; from = to - last.length; }
    box.setRangeText('', from, to, 'end');
    box.dispatchEvent(new Event('input'));
  });
  function renderEmoji() {
    const grid = $('emo-grid');
    grid.replaceChildren();
    const add = (title, list) => {
      if (!list.length) return null;
      const h = document.createElement('h3'); h.textContent = title; grid.append(h);
      list.forEach((e) => grid.append(button(e, () => insertEmoji(e))));
      return h;
    };
    add('Recent', recents('nanban-emoji').filter((x) => typeof x === 'string'));
    const cats = $('emo-cats');
    cats.replaceChildren();
    CATS.forEach(([name, icon, list]) => {
      const head = add(name, list);
      const b = button(icon, () => head.scrollIntoView({ block: 'start' }));
      b.setAttribute('aria-label', name);
      cats.append(b);
    });
  }

  let stkTab = 'emoji', stkEdit = false;
  const TABS = ['emoji', 'anim', 'builtin', 'mine'];
  function setTab(t) {
    stkTab = t; stkEdit = false;
    TABS.forEach((n) => { $('tab-' + n).classList.toggle('on', t === n); $('tab-' + n).setAttribute('aria-selected', t === n); });
    const emo = t === 'emoji';
    $('emo-grid').hidden = !emo; $('emo-cats').hidden = !emo; $('emo-del').hidden = !emo; $('stk-grid').hidden = emo;
    $('stk-grid').parentElement.scrollTop = 0;
    renderStickers();
  }
  function builtinButton(s) {
    const b = button('', () => sendSticker({ body: 'builtin:' + s.id }), 'stk-btn');
    b.setAttribute('aria-label', 'Send sticker ' + s.text);
    b.append(stickerTile(s));
    return b;
  }
  function pictureButton(p) {
    const b = button('', null, 'stk-btn');
    const img = document.createElement('img'); img.alt = ''; getUrl(p).then((u) => { if (u) img.src = u; });
    b.append(img);
    return b;
  }
  async function renderStickers() {
    const grid = $('stk-grid');
    grid.replaceChildren();
    $('stk-actions').hidden = stkTab !== 'mine';
    $('stk-empty').hidden = true;
    $('stk-edit').textContent = stkEdit ? 'Done' : 'Edit';
    if (stkTab === 'emoji') { renderEmoji(); return; }
    const head = (t) => { const h = document.createElement('div'); h.className = 'stk-head-row'; h.textContent = t; grid.append(h); };
    if (stkTab === 'builtin') { BUILTIN.forEach((s) => grid.append(builtinButton(s))); return; }
    if (stkTab === 'anim') {
      const used = recents('nanban-stickers').filter((x) => x && (x.media_path || builtinById[String(x.body).slice(8)])).slice(0, 8);
      if (used.length) {
        head('Recent');
        used.forEach((x) => {
          if (!x.media_path) { grid.append(builtinButton(builtinById[x.body.slice(8)])); return; }
          const b = pictureButton(x.media_path); b.setAttribute('aria-label', 'Send sticker');
          b.addEventListener('click', () => sendSticker(x));
          grid.append(b);
        });
        head('All');
      }
      ANIM.forEach((s) => grid.append(builtinButton(s)));
      return;
    }
    const folder = 'stickers/' + me.id;
    const { data } = await sb.storage.from(BUCKET).list(folder, { limit: 100, sortBy: { column: 'created_at', order: 'desc' } });
    if (stkTab !== 'mine') return;
    const paths = (data || []).filter((f) => f.id && f.name).map((f) => folder + '/' + f.name);
    await warmUrls(paths);
    if (stkTab !== 'mine') return;
    grid.replaceChildren();
    $('stk-empty').hidden = paths.length > 0;
    for (const p of paths) {
      const b = pictureButton(p);
      b.setAttribute('aria-label', stkEdit ? 'Delete sticker' : 'Send sticker');
      if (stkEdit) { const d = document.createElement('span'); d.className = 'del'; d.textContent = '\u00d7'; b.append(d); }
      b.addEventListener('click', async () => {
        if (!stkEdit) { sendSticker({ media_path: p }); return; }
        const { data: gone, error } = await sb.storage.from(BUCKET).remove([p]);
        if (error) toast('Could not delete.');
        else if (!gone || !gone.length) toast('This sticker was sent in a chat, so it is kept.');
        else renderStickers();
      });
      grid.append(b);
    }
  }
  async function keepSticker(path) {
    const dest = 'stickers/' + me.id + '/' + uuid() + path.slice(path.lastIndexOf('.'));
    const { error } = await sb.storage.from(BUCKET).copy(path, dest);
    toast(error ? 'Could not add sticker.' : 'Added to your stickers.');
  }
  function sendSticker(part) {
    remember('nanban-stickers', part, 8);
    $('stk-modal').hidden = true;
    sendRow({ kind: 'sticker', body: part.body || null, media_path: part.media_path || null });
  }
  $('btn-sticker').addEventListener('click', () => {
    if (!$('stk-modal').hidden) { $('stk-modal').hidden = true; $('msg-input').focus(); return; }
    $('msg-input').blur();                     // the panel takes the keyboard's place
    $('stk-modal').hidden = false;
    setTab(stkTab);
  });
  $('stk-close').addEventListener('click', () => { $('stk-modal').hidden = true; });
  TABS.forEach((n) => $('tab-' + n).addEventListener('click', () => setTab(n)));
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

  $('btn-back').addEventListener('click', () => { if (history.state && history.state.chat) history.back(); else closeChat(); });

  // ---------- pin, mute, archive ----------
  const prefs = new Map();                   // chat id -> { pinned, muted, archived }
  let showArchived = false;
  const prefOf = (id) => prefs.get(id) || { pinned: false, muted: false, archived: false };
  async function setPref(id, patch) {
    const next = { ...prefOf(id), ...patch };
    if (patch.archived) next.pinned = false;
    const { error } = await sb.from('chat_prefs').upsert({ user_id: me.id, conversation_id: id, ...next }, { onConflict: 'user_id,conversation_id' });
    if (error) { toast('Could not save. Has set4.sql been run?'); return; }
    prefs.set(id, next);
    toast('pinned' in patch ? (next.pinned ? 'Chat pinned.' : 'Chat unpinned.') : 'muted' in patch ? (next.muted ? 'Muted: no notifications from this chat.' : 'Unmuted.') : next.archived ? 'Chat archived.' : 'Chat unarchived.');
    if (!$('v-list').hidden) loadList();
  }
  function prefButtons(id, done) {
    const p = prefOf(id);
    const b = (label, patch) => button(label, () => { done(); setPref(id, patch); });
    return [b(p.pinned ? 'Unpin chat' : 'Pin chat', { pinned: !p.pinned }), b(p.muted ? 'Unmute' : 'Mute notifications', { muted: !p.muted }), b(p.archived ? 'Unarchive chat' : 'Archive chat', { archived: !p.archived })];
  }
  function chatMenu(id) {
    armed = false;
    $('act-emoji').replaceChildren();
    $('act-list').replaceChildren(...prefButtons(id, () => { $('act-modal').hidden = true; }));
    $('act-modal').hidden = false;
  }
  // Long press (or right click) on a chat in the list.
  function holdMenu(el, id) {
    let timer = null, held = false, x = 0, y = 0;
    const stop = () => clearTimeout(timer);
    el.addEventListener('pointerdown', (e) => { held = false; x = e.clientX; y = e.clientY; stop(); if (e.button === 0) timer = setTimeout(() => { held = true; chatMenu(id); }, 500); });
    el.addEventListener('pointermove', (e) => { if (Math.abs(e.clientX - x) > 8 || Math.abs(e.clientY - y) > 8) stop(); });
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); stop(); held = true; if ($('act-modal').hidden) chatMenu(id); });
    el.addEventListener('click', (e) => { if (held) { e.stopImmediatePropagation(); held = false; } });
  }

  // ---------- media, documents and links of one chat ----------
  function openGallery() {
    if (!current) return;
    const conv = current.id;
    const body = openInfo('Shared in this chat');
    const seg = document.createElement('div'); seg.className = 'seg';
    const out = document.createElement('div');
    body.append(seg, out);
    let turn = 0;
    const tabs = [['Media', 'media'], ['Documents', 'docs'], ['Links', 'links']].map(([label, key]) => { const b = button(label, () => pick(key)); b.dataset.tab = key; seg.append(b); return b; });
    async function pick(tab) {
      const mine = ++turn;
      tabs.forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
      const list = document.createElement('div'); list.className = tab === 'media' ? 'gallery' : 'act-list';
      const more = button('Show older', () => page(), 'link');
      out.replaceChildren(list, more); more.hidden = true;
      let before = Number.MAX_SAFE_INTEGER;
      async function page() {
        more.disabled = true;
        let q = sb.from('messages').select(COLS).eq('conversation_id', conv).lt('id', before);
        q = tab === 'media' ? q.in('kind', ['image', 'video']) : tab === 'docs' ? q.eq('kind', 'file') : q.eq('kind', 'text').ilike('body', '%http%');
        const { data, error } = await q.order('id', { ascending: false }).limit(60);
        if (mine !== turn || !current || current.id !== conv) return;
        more.disabled = false;
        if (error) { toast('Could not load.'); return; }
        const ids = data.map((m) => m.id);
        const { data: gone } = ids.length ? await sb.from('hidden_messages').select('message_id').in('message_id', ids) : { data: [] };
        const skip = new Set((gone || []).map((x) => x.message_id));
        if (mine !== turn) return;
        for (const m of data.filter((m) => !m.deleted_at && !skip.has(m.id))) add(list, tab, m);
        if (data.length) before = data[data.length - 1].id;
        more.hidden = data.length < 60;
        if (!list.childElementCount && more.hidden) out.replaceChildren(line('Nothing here yet.', 'muted center'));
      }
      page();
    }
    function add(list, tab, m) {
      const go = () => { $('info-modal').hidden = true; jumpTo(m.id); };
      if (tab === 'media') {
        if (m.kind === 'video') { const b = button('\u25B6', go, 'g-video'); b.setAttribute('aria-label', 'Video, show in chat'); list.append(b); return; }
        const b = button('', () => openViewer(img.currentSrc || img.src, m), 'g-photo'); b.setAttribute('aria-label', 'Photo');
        const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; getUrl(m.media_path).then((u) => { if (u) img.src = u; });
        b.append(img); list.append(b); return;
      }
      const when = () => { const s = document.createElement('small'); s.textContent = nameOf(m.sender_id) + ' \u00b7 ' + fmtDay(m.created_at); return s; };
      if (tab === 'docs') { const b = button('\u{1F4C4} ' + m.body, () => download(m)); b.append(when()); list.append(b); return; }
      (m.body.match(/https?:\/\/[^\s<>"]+/gi) || []).forEach((url) => {
        const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = url; a.append(when());
        list.append(a);
      });
    }
    pick('media');
  }

  // ---------- app lock (a PIN for this phone only) ----------
  const LOCK_AFTER = 30000;
  const lockInfo = () => { try { return JSON.parse(store.get('nanban-lock') || 'null'); } catch (_e) { return null; } };
  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  async function pinHash(pin, salt) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 150000, hash: 'SHA-256' }, key, 256));
  }
  let hiddenAt = 0, pickingAt = 0, wrong = 0, waitUntil = 0;
  function setLocked(on) {
    $('lock').hidden = !on;
    Array.from($('app').children).forEach((el) => { if (el.id !== 'lock' && el.id !== 'call' && el.id !== 'toast') el.inert = on; });
    if (on) { $('lock-pin').value = ''; $('lock-error').textContent = ''; if (document.activeElement) document.activeElement.blur(); }
  }
  $('lock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const info = lockInfo(), pin = $('lock-pin').value;
    if (!info) { setLocked(false); return; }
    if (Date.now() < waitUntil) { $('lock-error').textContent = 'Too many tries. Wait a little.'; return; }
    if (await pinHash(pin, info.salt) === info.hash) { wrong = 0; setLocked(false); return; }
    if (++wrong >= 5) { waitUntil = Date.now() + 30000; wrong = 0; }
    $('lock-pin').value = ''; $('lock-error').textContent = 'Wrong PIN.';
  });
  $('lock-forgot').addEventListener('click', () => { store.set('nanban-lock', 'null'); setLocked(false); $('btn-logout').click(); });
  // Choosing a photo or file sends the app to the background for a moment; that should not lock it.
  document.addEventListener('click', (e) => { if (e.target.type === 'file') pickingAt = Date.now(); }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    const picking = Date.now() - pickingAt < 180000;
    pickingAt = 0;
    if (lockInfo() && !picking && hiddenAt && Date.now() - hiddenAt > LOCK_AFTER) setLocked(true);
  });
  function openLockSettings() {
    const body = openInfo('App lock');
    const info = lockInfo();
    const pin = (label) => { const i = document.createElement('input'); i.type = 'password'; i.inputMode = 'numeric'; i.maxLength = 8; i.autocomplete = 'off'; i.placeholder = label; i.setAttribute('aria-label', label); return i; };
    if (info) {
      const old = pin('Current PIN');
      body.append(line('App lock is on.', 'muted'), old, rows(button('Turn off app lock', async () => {
        if (await pinHash(old.value, info.salt) !== info.hash) { toast('Wrong PIN.'); return; }
        store.set('nanban-lock', 'null'); $('info-modal').hidden = true; toast('App lock is off.');
      })));
      return;
    }
    const a = pin('New PIN (4 to 8 numbers)'), b = pin('Type it again');
    body.append(line('The app asks for this PIN when you open it. Notifications still show on the phone.', 'muted'), a, b, rows(button('Turn on app lock', async () => {
      if (!/^\d{4,8}$/.test(a.value)) { toast('Use 4 to 8 numbers.'); return; }
      if (a.value !== b.value) { toast('The two PINs are different.'); return; }
      const salt = uuid();
      if (!store.set('nanban-lock', JSON.stringify({ salt, hash: await pinHash(a.value, salt) }))) { toast('Could not save on this phone.'); return; }
      $('info-modal').hidden = true; toast('App lock is on.');
    })));
  }
  $('btn-lock').addEventListener('click', () => { closeSettings(); openLockSettings(); });
  if (lockInfo()) setLocked(true);

  // ---------- several photos at once ----------
  const MAX_MANY = 10;
  async function chooseMany(files) {
    if (!current) return;
    closePreview();
    const conv = current.id;
    if (files.length > MAX_MANY) toast('Only ' + MAX_MANY + ' at a time. The first ' + MAX_MANY + ' are chosen.');
    const items = [];
    for (const f of files.slice(0, MAX_MANY)) {
      const kind = f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : null;
      let blob = f;
      if (kind === 'image') { try { blob = await shrink(f, 1280, 'image/jpeg', 0.8); } catch (_e) { toast('One photo could not be read.'); continue; } }
      else if (kind !== 'video' || f.size > MAX_FILE) { toast('A video over 16 MB was left out.'); continue; }
      items.push({ kind, blob, name: f.name || 'file', url: URL.createObjectURL(blob) });
    }
    if (!items.length || !current || current.id !== conv) return;
    outgoing = { many: items, conv, url: '' };
    const grid = document.createElement('div'); grid.className = 'gallery';
    items.forEach((it) => { const v = document.createElement(it.kind === 'image' ? 'img' : 'video'); v.src = it.url; if (it.kind === 'image') { v.alt = 'Photo to send'; v.addEventListener('click', () => openEditor(it, v)); } grid.append(v); });
    $('preview-box').append(line(items.length + ' selected. Tap a photo to edit it.', 'muted'), grid);
    $('caption').hidden = false;
    $('send-modal').hidden = false;
  }
  async function sendMany(o, caption) {
    let failed = 0;
    for (const [n, it] of o.many.entries()) {
      const ext = it.kind === 'image' ? 'jpg' : extOf(it.name);
      const type = it.kind === 'image' ? 'image/jpeg' : it.blob.type || 'video/mp4';
      const path = o.conv + '/' + uuid() + '.' + ext;
      const row = { kind: it.kind, media_path: path, file_size: it.blob.size };
      if (!n && caption) row.body = caption;
      const upload = async () => (await sb.storage.from(BUCKET).upload(path, it.blob, { contentType: type, cacheControl: '3600' })).error;
      let ok;
      if (current && current.id === o.conv) ok = await sendRow(row, { _localUrl: it.url }, upload);
      else ok = !(await upload()) && !(await sb.from('messages').insert({ conversation_id: o.conv, ...row })).error;   // they left the chat: still send
      if (!ok) failed++;
      setTimeout(() => URL.revokeObjectURL(it.url), 60000);
    }
    if (failed) toast(failed + ' could not be sent.');
  }

  // ---------- voice and video calls ----------
  // Sound and picture travel between the two phones (WebRTC). Supabase only passes the "how to reach me" notes.
  const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  const RING_MS = 45000;
  let call = null, callInbox = null, tone = null;

  async function iceList() {
    try {
      const { data } = await sb.rpc('ice_servers');
      const extra = data ? JSON.parse(data) : [];
      return STUN.concat(Array.isArray(extra) ? extra : []);
    } catch (_e) { return STUN; }
  }
  // Collect our network addresses first, so one note each way is enough.
  function gathered(pc) {
    return new Promise((done) => {
      if (pc.iceGatheringState === 'complete') return done();
      const t = setTimeout(done, 4000);
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); done(); } });
    });
  }
  function ring(incoming) {
    stopRing();
    let ctx = null;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_e) { /* silent */ }
    const beep = () => {
      if (incoming && navigator.vibrate) { try { navigator.vibrate([500, 200, 500]); } catch (_e) { /* ignore */ } }
      if (!ctx) return;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = incoming ? 660 : 425; g.gain.value = incoming ? 0.2 : 0.06;
      o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.9);
    };
    beep();
    tone = { timer: setInterval(beep, 2000), ctx };
  }
  function stopRing() {
    if (!tone) return;
    clearInterval(tone.timer);
    if (tone.ctx) tone.ctx.close().catch(() => {});
    if (navigator.vibrate) { try { navigator.vibrate(0); } catch (_e) { /* ignore */ } }
    tone = null;
  }
  function callStatus(text) { $('call-status').textContent = text; barText(); }
  // Shrink the call to a strip at the top, so the chat can be used while talking.
  function barText() { if (call) $('call-bar').textContent = call.other.display_name + ' \u00b7 ' + $('call-status').textContent + ' \u00b7 Tap to return'; }
  function minimize(on) {
    $('call').classList.toggle('mini', on);
    $('app').classList.toggle('oncall', on);
    $('call-bar').hidden = !on;
    if (on) { barText(); $('call-dim').hidden = true; clearTimeout(dimTimer); } else dimSoon();
  }
  $('call-min').addEventListener('click', () => minimize(true));
  $('call-bar').addEventListener('click', () => minimize(false));
  function showCall(c, incoming) {
    $('call-name').textContent = c.other.display_name;
    $('call-kind').textContent = 'Nanban ' + (c.video ? 'video' : 'voice') + ' call';
    setAvatar($('call-avatar'), c.other.display_name, c.other.avatar_path);
    $('call').classList.toggle('video', c.video);
    $('call').classList.remove('live');
    $('call-incoming').hidden = !incoming;
    $('call-controls').hidden = incoming;
    $('call-cam').hidden = $('call-flip').hidden = !c.video;
    $('call-mute').classList.remove('on'); $('call-cam').classList.remove('on');
    $('call-speaker').hidden = true; $('call-speaker').classList.remove('on');
    $('call-min').hidden = incoming;
    minimize(false);
    $('call').hidden = false;
  }
  async function getMedia(video) {
    if (!navigator.mediaDevices || !window.RTCPeerConnection) throw new Error('unsupported');
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: video ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } : false });
  }
  // Earpiece or loudspeaker. A web page cannot choose the output directly, but Chrome on Android lists
  // "Headset earpiece" and "Speakerphone" as microphones, and the sound follows the one in use.
  async function routes() {
    const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    const find = (re) => mics.find((d) => re.test(d.label));
    const r = { ear: find(/earpiece/i), speaker: find(/speakerphone/i) };
    // with a headset plugged in or paired, leave the sound where the phone puts it
    return r.ear && r.speaker && !find(/wired headset|bluetooth|usb/i) ? r : null;
  }
  async function setRoute(c, want) {
    let r = null;
    try { r = await routes(); } catch (_e) { /* no choice on this device */ }
    if (!r || call !== c || c.switching) return;
    c.switching = true;
    const old = c.stream.getAudioTracks()[0];
    const open = async (extra) => (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, ...extra } })).getAudioTracks()[0];
    const chosen = { deviceId: { exact: r[want].deviceId } };
    let next = null;
    try { next = await open(chosen); }
    catch (_e) {
      old.stop();                                    // some phones allow only one microphone open at a time
      try { next = await open(chosen); } catch (_e2) { want = c.route; toast('Could not switch the speaker.'); try { next = await open({}); } catch (_e3) { /* handled below */ } }
    }
    c.switching = false;
    if (!next) { if (call === c) { toast('The microphone stopped.'); endCall('ended'); } return; }
    if (call !== c) { next.stop(); return; }
    next.enabled = !$('call-mute').classList.contains('on');
    c.stream.removeTrack(old); c.stream.addTrack(next);
    const sender = c.pc && c.pc.getSenders().find((s) => s.track === old || (s.track && s.track.kind === 'audio'));
    if (sender) await sender.replaceTrack(next);
    old.stop();
    c.route = want;
    $('call-speaker').hidden = false;
    $('call-speaker').classList.toggle('on', want === 'speaker');
    dimSoon();
  }
  // Held to the ear, a cheek can press buttons (a web page cannot switch the screen off), so cover them.
  let dimTimer = null, lastTap = 0;
  function dimSoon() {
    clearTimeout(dimTimer);
    $('call-dim').hidden = true;
    const c = call;
    if (c && c.since && !c.video && c.route === 'ear' && !$('call').classList.contains('mini')) dimTimer = setTimeout(() => { if (call === c && c.route === 'ear') $('call-dim').hidden = false; }, 5000);
  }
  $('call-dim').addEventListener('pointerup', () => { if (Date.now() - lastTap < 500) dimSoon(); lastTap = Date.now(); });
  $('call-speaker').addEventListener('click', () => { if (call && call.stream) setRoute(call, call.route === 'speaker' ? 'ear' : 'speaker'); });
  // ---- keeping a call alive ----
  const GIVE_UP_MS = 45000;
  let wake = null;
  // A sleeping screen can stop the microphone, so keep the screen on during a call.
  async function keepAwake() {
    if (!navigator.wakeLock || !call || document.visibilityState !== 'visible' || (wake && !wake.released)) return;
    try { const w = await navigator.wakeLock.request('screen'); if (call) wake = w; else w.release(); } catch (_e) { /* battery saver */ }
  }
  function letSleep() { if (wake) wake.release().catch(() => {}); wake = null; }
  document.addEventListener('visibilitychange', keepAwake);
  // On a weak network the voice matters more than the picture.
  function limitRates(pc) {
    pc.getSenders().forEach(async (s) => {
      if (!s.track) return;
      try {
        const p = s.getParameters();
        if (!p.encodings || !p.encodings.length) return;
        p.encodings[0].maxBitrate = s.track.kind === 'audio' ? 32000 : 500000;
        p.encodings[0].networkPriority = s.track.kind === 'audio' ? 'high' : 'low';
        await s.setParameters(p);
      } catch (_e) { /* keep the browser's own choice */ }
    });
  }
  // When the network drops or changes (Wi-Fi to mobile data), the two phones find each other again.
  const note = (c, payload) => { if (c.side) c.side.send({ type: 'broadcast', event: 'ice', payload }); };
  function sideChannel(c) {
    c.side = sb.channel('call-' + c.id).on('broadcast', { event: 'ice' }, (m) => onNote(c, m.payload || {})).subscribe();
  }
  async function newOffer(c) {
    if (c.offering || Date.now() - (c.offeredAt || 0) < 5000) return;
    c.offering = true;
    try {
      await c.pc.setLocalDescription(await c.pc.createOffer({ iceRestart: true }));
      await gathered(c.pc);
      if (call === c) { c.seq = (c.seq || 0) + 1; c.offeredAt = Date.now(); note(c, { type: 'offer', seq: c.seq, sdp: c.pc.localDescription.sdp }); }
    } catch (_e) { /* tried again shortly */ }
    c.offering = false;
  }
  async function onNote(c, m) {
    if (call !== c || !c.pc) return;
    try {
      if (c.role === 'caller') {
        if (m.type === 'ask') await newOffer(c);
        else if (m.type === 'answer' && m.seq === c.seq && c.pc.signalingState === 'have-local-offer') await c.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
      } else if (m.type === 'offer') {
        await c.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
        await c.pc.setLocalDescription(await c.pc.createAnswer());
        await gathered(c.pc);
        if (call === c) note(c, { type: 'answer', seq: m.seq, sdp: c.pc.localDescription.sdp });
      }
    } catch (_e) { /* tried again shortly */ }
  }
  function reconnect(c) {
    clearTimeout(c.lost);
    if (call !== c || !c.lostAt) return;
    if (c.role === 'caller') newOffer(c); else note(c, { type: 'ask' });
    c.lost = setTimeout(() => reconnect(c), 6000);
  }
  function found(c) { c.lostAt = 0; clearTimeout(c.lost); clearTimeout(c.giveUp); }
  function dropped(c, now) {
    callStatus('Reconnecting\u2026');
    if (!c.lostAt) {
      c.lostAt = Date.now();
      c.giveUp = setTimeout(() => { if (call === c) { toast('Call dropped: the network was lost.'); endCall('ended'); } }, GIVE_UP_MS);
    }
    clearTimeout(c.lost);
    c.lost = setTimeout(() => reconnect(c), now ? 0 : 2500);
  }

  async function makePeer(c) {
    await setRoute(c, c.video ? 'speaker' : 'ear');
    const pc = new RTCPeerConnection({ iceServers: await iceList() });
    c.pc = pc;
    c.stream.getTracks().forEach((t) => pc.addTrack(t, c.stream));
    $('call-local').srcObject = c.video ? c.stream : null;
    $('call-local').classList.toggle('on', c.video);
    pc.addEventListener('track', (e) => { const v = $('call-remote'); if (v.srcObject !== e.streams[0]) v.srcObject = e.streams[0]; v.play().catch(() => {}); });
    pc.addEventListener('connectionstatechange', () => {
      if (call !== c) return;
      const s = pc.connectionState;
      if (s === 'connected') { found(c); clearTimeout(c.ringTimer); stopRing(); if (!c.since) c.since = Date.now(); $('call').classList.add('live'); tick(); dimSoon(); limitRates(pc); keepAwake(); }
      else if (s === 'failed' && !c.since) { toast('Could not connect on this network. A TURN server is needed.'); endCall('ended'); }
      else if (s === 'failed' || s === 'disconnected') dropped(c, s === 'failed');
    });
    return pc;
  }
  function tick() { if (call && call.since && call.pc.connectionState === 'connected') callStatus(fmtDur(Date.now() - call.since)); }
  // Watch the call row too, in case a live update is missed.
  function watch(c) {
    clearInterval(c.poll);
    sideChannel(c);
    c.poll = setInterval(async () => {
      tick();
      if (call !== c || !c.id || c.busy) return;
      c.busy = true;
      const { data } = await sb.from('calls').select('*').eq('id', c.id).maybeSingle();
      c.busy = false;
      if (data) onCallRow(data);
    }, 1500);
  }
  function newCall(data) {
    call = { since: 0, ringTimer: null, lost: null, poll: null, ...data };
    stopRec(false);
    if (playing) playing.pause();
    if (document.activeElement) document.activeElement.blur();
    keepAwake();
    history.pushState({ call: true }, '');     // so the back button stays inside the app
    return call;
  }

  async function startCall(video) {
    if (!current || call) return;
    const c = newCall({ role: 'caller', conv: current.id, other: current.other, video, id: null });
    showCall(c, false); callStatus('Calling\u2026');
    try { c.stream = await getMedia(video); } catch (_e) { if (call === c) { closeCall(); toast('Allow the microphone' + (video ? ' and camera' : '') + ' to call.'); } return; }
    if (call !== c) { c.stream.getTracks().forEach((t) => t.stop()); return; }
    try {
      const pc = await makePeer(c);
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (call !== c) return;
      const { data: id, error } = await sb.rpc('start_call', { p_conv: c.conv, p_video: video, p_offer: pc.localDescription.sdp });
      if (error || !id) throw new Error('start failed');
      if (call !== c) { sb.rpc('end_call', { p_id: id, p_status: 'missed' }).then(() => {}); return; }
      c.id = id; callStatus('Ringing\u2026'); ring(false); watch(c);
      c.ringTimer = setTimeout(() => { if (call === c && !c.answered) { toast('No answer.'); endCall('missed'); } }, RING_MS);
    } catch (_e) { if (call === c) { closeCall(); toast('Could not start the call.'); } }
  }
  async function incoming(row) {
    if (call || !me) return;
    const c = newCall({ role: 'callee', conv: row.conversation_id, video: row.video, id: row.id, offer: row.offer, other: { id: row.caller_id, display_name: 'Nanban' } });
    const { data: o } = await sb.from('profiles').select('id, username, display_name, avatar_path').eq('id', row.caller_id).maybeSingle();
    if (call !== c) return;
    if (o) c.other = o;
    showCall(c, true); callStatus(c.video ? 'Incoming video call' : 'Incoming voice call'); ring(true); watch(c);
    c.ringTimer = setTimeout(() => { if (call === c && !c.answered) closeCall(); }, RING_MS + 5000);
  }
  async function acceptCall() {
    const c = call;
    if (!c || c.role !== 'callee' || c.answered) return;
    c.answered = true; stopRing(); clearTimeout(c.ringTimer);
    $('call-incoming').hidden = true; $('call-controls').hidden = false; $('call-min').hidden = false; callStatus('Connecting\u2026');
    try { c.stream = await getMedia(c.video); } catch (_e) { if (call === c) { toast('Allow the microphone' + (c.video ? ' and camera' : '') + ' to answer.'); endCall('declined'); } return; }
    if (call !== c) { c.stream.getTracks().forEach((t) => t.stop()); return; }
    try {
      const pc = await makePeer(c);
      await pc.setRemoteDescription({ type: 'offer', sdp: c.offer });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      if (call !== c) return;
      const { data: ok, error } = await sb.rpc('answer_call', { p_id: c.id, p_answer: pc.localDescription.sdp });
      if (error || !ok) { closeCall(); toast('The call has already ended.'); }
    } catch (_e) { if (call === c) { toast('Could not answer the call.'); endCall('ended'); } }
  }
  function onCallRow(row) {
    if (!me || !row || !row.id) return;
    const c = call;
    if (c && row.id === c.id) {
      if (row.status === 'accepted') {
        if (c.role === 'caller' && !c.answered && row.answer && c.pc) {
          c.answered = true; clearTimeout(c.ringTimer); stopRing(); callStatus('Connecting\u2026');
          c.pc.setRemoteDescription({ type: 'answer', sdp: row.answer }).catch(() => endCall('ended'));
        } else if (c.role === 'callee' && !c.answered) closeCall();          // answered on another device
      } else if (row.status !== 'ringing') {
        const why = row.status === 'declined' ? 'Call declined.' : row.status === 'busy' ? 'Busy on another call.' : 'Call ended.';
        closeCall(); toast(why);
      }
      return;
    }
    if (row.callee_id === me.id && row.status === 'ringing') {
      if (!c) checkRinging();
      else if (c.id) sb.rpc('end_call', { p_id: row.id, p_status: 'busy' }).then(() => {});
    }
  }
  async function checkRinging() {
    if (!me || call) return;
    const { data } = await sb.rpc('ringing_call');
    const row = Array.isArray(data) ? data[0] : data;
    if (row && row.offer) incoming(row);
  }
  // Hang up, decline or give up, and tell the other phone.
  function endCall(status) {
    const c = call;
    if (!c) return;
    if (c.id) sb.rpc('end_call', { p_id: c.id, p_status: status }).then(() => {});
    closeCall();
  }
  function closeCall() {
    const c = call;
    if (!c) return;
    call = null;
    stopRing();
    clearTimeout(dimTimer); $('call-dim').hidden = true;
    clearTimeout(c.ringTimer); clearTimeout(c.lost); clearTimeout(c.giveUp); clearInterval(c.poll);
    if (c.side) sb.removeChannel(c.side);
    letSleep();
    if (c.stream) c.stream.getTracks().forEach((t) => t.stop());
    if (c.pc) c.pc.close();
    $('call-remote').srcObject = null; $('call-local').srcObject = null; $('call-local').classList.remove('on', 'back');
    minimize(false);
    $('call').hidden = true;
    // the caller leaves one line about the call in the chat
    if (c.role === 'caller' && c.id && me) {
      const what = c.video ? 'video call' : 'voice call';
      const body = '\u{1F4DE} ' + (c.since ? what[0].toUpperCase() + what.slice(1) + ' \u00b7 ' + fmtDur(Date.now() - c.since) : 'Missed ' + what);
      sb.from('messages').insert({ conversation_id: c.conv, kind: 'text', body }).select(COLS).single()
        .then(({ data }) => { if (data && current && current.id === c.conv) { addMsg(data); fixDays(); } });
    }
  }
  function startCallInbox() {
    if (callInbox) sb.removeChannel(callInbox);
    callInbox = sb.channel('calls')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'calls' }, (p) => onCallRow(p.new))
      .subscribe();
    checkRinging();
  }
  function stopCalls() {
    endCall('ended');
    if (callInbox) { sb.removeChannel(callInbox); callInbox = null; }
  }

  $('btn-call').addEventListener('click', () => startCall(false));
  $('btn-video').addEventListener('click', () => startCall(true));
  $('call-accept').addEventListener('click', acceptCall);
  $('call-decline').addEventListener('click', () => endCall('declined'));
  $('call-end').addEventListener('click', () => endCall(call && call.role === 'caller' && !call.answered ? 'missed' : 'ended'));
  $('call-mute').addEventListener('click', () => {
    if (!call || !call.stream) return;
    const off = $('call-mute').classList.toggle('on');
    call.stream.getAudioTracks().forEach((t) => { t.enabled = !off; });
  });
  $('call-cam').addEventListener('click', () => {
    if (!call || !call.stream) return;
    const off = $('call-cam').classList.toggle('on');
    call.stream.getVideoTracks().forEach((t) => { t.enabled = !off; });
  });
  $('call-flip').addEventListener('click', async () => {
    const c = call;
    if (!c || !c.pc || !c.video) return;
    const old = c.stream.getVideoTracks()[0];
    const facing = c.facing === 'environment' ? 'user' : 'environment';
    old.stop();                                   // many phones allow only one camera open at a time
    let next;
    try { next = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } })).getVideoTracks()[0]; c.facing = facing; }
    catch (_e) { toast('Could not switch camera.'); try { next = (await navigator.mediaDevices.getUserMedia({ video: true })).getVideoTracks()[0]; } catch (_e2) { return; } }
    if (call !== c) { next.stop(); return; }
    next.enabled = !$('call-cam').classList.contains('on');
    c.stream.removeTrack(old); c.stream.addTrack(next);
    const sender = c.pc.getSenders().find((s) => s.track === old || (s.track && s.track.kind === 'video'));
    if (sender) await sender.replaceTrack(next);
    $('call-local').classList.toggle('back', c.facing === 'environment');   // only the front camera is mirrored
    $('call-local').srcObject = c.stream;
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkRinging(); });
  // closing the app hangs up
  window.addEventListener('pagehide', (e) => { if (!e.persisted && call && call.answered) endCall('ended'); });   // only when really closed

  // ---------- storage meter ----------
  const DB_LIMIT = 500 * 1048576, FILE_LIMIT = 1024 * 1048576;     // Supabase Free plan
  const BACKUP_EVERY = 7 * 86400000;
  const canFolder = () => typeof window.showDirectoryPicker === 'function';
  async function usage() {
    const { data, error } = await sb.rpc('storage_usage');
    const row = Array.isArray(data) ? data[0] : data;
    return error || !row ? null : row;
  }
  function meter(label, used, limit) {
    const pct = Math.min(100, used * 100 / limit);
    const box = document.createElement('div'); box.className = 'meter' + (pct >= 80 ? ' full' : '');
    const mb = (n) => (n < 1048576 ? (n ? '<1' : '0') : Math.round(n / 1048576)) + ' MB';
    const bar = document.createElement('div'); bar.className = 'meter-bar';
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', label); bar.setAttribute('aria-valuenow', Math.round(pct)); bar.setAttribute('aria-valuemin', 0); bar.setAttribute('aria-valuemax', 100);
    const fill = document.createElement('div'); fill.style.width = Math.max(used ? 1 : 0, pct) + '%'; bar.append(fill);
    box.append(line(label + ': ' + mb(used) + ' of ' + mb(limit) + ' (' + Math.round(pct) + '%)'), bar);
    return box;
  }
  async function openStorage() {
    const body = openInfo('Storage and backup');
    body.append(line('Loading\u2026', 'muted'));
    const u = await usage();
    if ($('info-title').textContent !== 'Storage and backup' || $('info-modal').hidden) return;
    body.replaceChildren();
    if (u) {
      body.append(meter('Messages (database)', Number(u.db_bytes), DB_LIMIT), meter('Photos and files', Number(u.file_bytes), FILE_LIMIT),
        line(u.last_backup ? 'Last full backup: ' + fmtDay(u.last_backup) : 'No full backup yet.', 'label'));
    } else body.append(line('Could not read the storage size. Has set5.sql been run?', 'error'));
    if (canFolder()) body.append(line('Choose the same folder every time: only new photos and files are downloaded.', 'muted'), rows(button('Back up everything to a folder', folderBackup)), line('', 'muted backup-progress'));
    else body.append(line('For a full backup with photos, open Nanban on a computer (Chrome or Edge), log in, and come to this screen.', 'muted'));
  }
  $('btn-storage').addEventListener('click', () => { closeSettings(); openStorage(); });
  async function remindBackup() {
    const u = await usage();
    if (!u || !me) return;
    if (Number(u.db_bytes) > DB_LIMIT * 0.8 || Number(u.file_bytes) > FILE_LIMIT * 0.8) toast('Storage is almost full. See Settings > Storage and backup.');
    else if (!u.last_backup || Date.now() - new Date(u.last_backup).getTime() > BACKUP_EVERY) toast('Backup is due. See Settings > Storage and backup.');
  }

  // ---------- full backup into a folder on a computer ----------
  const safeName = (s) => String(s).replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').trim().slice(0, 40) || 'chat';
  const RISKY = /^(html?|xhtml|svg|xml|js|mjs|bat|cmd|ps1|vbs|exe|msi|scr|lnk|hta|jar)$/;   // saved with .txt added, so nothing runs by accident
  const mediaName = (m) => { const e = extOf(m.media_path); return m.id + '.' + e + (RISKY.test(e) ? '.txt' : ''); };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  async function writeFile(dir, name, data) {
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await w.write(data);
    await w.close();                              // the old copy is replaced only when this succeeds
  }
  async function readOld(dir) {
    let text;
    try { text = await (await (await dir.getFileHandle('messages.json')).getFile()).text(); } catch (e) { if (e.name === 'NotFoundError') return []; throw e; }
    return JSON.parse(text);                      // a damaged file stops the backup instead of being overwritten
  }
  async function haveFile(dir, name) {
    try { return (await (await dir.getFileHandle(name)).getFile()).size > 0; } catch (_e) { return false; }
  }
  function chatPage(title, list) {
    const out = ['<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' file:; media-src \'self\' file:; style-src \'unsafe-inline\'">',
      '<title>' + esc(title) + '</title><style>body{font:15px system-ui;max-width:640px;margin:auto;padding:16px;background:#f3eee1;color:#1d1b16}div{background:#fff;border-radius:12px;padding:8px 12px;margin:6px 15% 6px 0;white-space:pre-wrap;overflow-wrap:anywhere}div.me{background:#fbe9a9;margin:6px 0 6px 15%}small{display:block;color:#6f695b;font-size:11px}img,video{display:block;max-width:100%;max-height:420px}</style>',
      '<h2>' + esc(title) + '</h2>'];
    for (const m of list) {
      let what;
      const src = m.file ? 'media/' + encodeURIComponent(m.file) : '';
      if (m.deleted_at) what = '<i>This message was deleted</i>';
      else if (m.kind === 'text') what = esc(m.body);
      else if (!src) what = m.kind === 'sticker' ? '[Sticker]' : '<i>[' + esc(m.kind) + ': file could not be saved]</i> ' + esc(m.body);
      else if (m.kind === 'image' || m.kind === 'sticker') what = '<img src="' + src + '" alt="' + esc(m.kind) + '" loading="lazy">' + esc(m.body);
      else if (m.kind === 'voice') what = '<audio controls preload="none" src="' + src + '"></audio>';
      else if (m.kind === 'video') what = '<video controls preload="none" src="' + src + '"></video>' + esc(m.body);
      else what = '<a href="' + src + '" download>' + esc(m.body) + '</a>';
      out.push('<div' + (m.mine ? ' class="me"' : '') + '><small>' + esc(m.from) + ' \u00b7 ' + esc(new Date(m.created_at).toLocaleString()) + '</small>' + what + '</div>');
    }
    return out.join('\n');
  }
  let folderBusy = false;
  async function folderBackup() {
    if (folderBusy) return;
    let root;
    try { root = await window.showDirectoryPicker({ id: 'nanban', mode: 'readwrite' }); } catch (_e) { return; }   // cancelled
    folderBusy = true;
    const say = (t) => { const p = $('info-body').querySelector('.backup-progress'); if (p) p.textContent = t; };
    let saved = 0, failed = 0;
    try {
      const base = await root.getDirectoryHandle('Nanban backup', { create: true });
      const { data: chats, error } = await sb.rpc('chat_list');
      if (error) throw error;
      for (const c of chats) {
        const dir = await base.getDirectoryHandle(safeName(c.display_name) + ' ' + c.conversation_id.slice(0, 8), { create: true });
        const media = await dir.getDirectoryHandle('media', { create: true });
        // start from the last backup, so nothing already saved here can disappear
        const all = new Map((await readOld(dir)).map((m) => [m.id, m]));
        let after = 0;
        for (;;) {
          const { data, error: e2 } = await sb.from('messages').select(COLS).eq('conversation_id', c.conversation_id).gt('id', after).order('id', { ascending: true }).limit(500);
          if (e2) throw e2;
          if (!data.length) break;
          for (const m of data) {
            const old = all.get(m.id);
            all.set(m.id, { ...m, mine: m.sender_id === me.id, from: m.sender_id === me.id ? me.display_name : c.display_name, file: old && old.file });
          }
          after = data[data.length - 1].id;
          say(c.display_name + ': ' + all.size + ' messages\u2026');
        }
        const list = [...all.values()].sort((a, b) => a.id - b.id);
        for (const m of list) {
          if (!m.media_path || m.deleted_at) continue;
          const name = mediaName(m);
          if (await haveFile(media, name)) { m.file = name; continue; }
          say(c.display_name + ': saving file ' + (saved + failed + 1) + '\u2026');
          const { data: blob, error: e3 } = await sb.storage.from(BUCKET).download(m.media_path);
          if (e3 || !blob) { failed++; continue; }
          await writeFile(media, name, blob);
          m.file = name; saved++;
        }
        await writeFile(dir, 'messages.json', JSON.stringify(list));
        await writeFile(dir, 'chat.html', chatPage('Chat with ' + c.display_name, list));
      }
      if (!failed) await sb.rpc('backup_done');
      say(failed ? 'Saved, but ' + failed + ' file(s) failed. Run it again.' : 'Done. ' + saved + ' new file(s) saved in "Nanban backup". Open chat.html to read.');
    } catch (_e) { say('Backup stopped. Check the internet and the folder, then try again.'); }
    folderBusy = false;
  }

  // ---------- link preview cards ----------
  const PREVIEW_DAYS = 7 * 86400000;
  let previews = null;
  const asking = new Map();
  function previewStore() {
    if (!previews) { try { previews = JSON.parse(store.get('nanban-previews') || '{}') || {}; } catch (_e) { previews = {}; } }
    return previews;
  }
  const ytId = (url) => (/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|live\/|shorts\/))([\w-]{11})/.exec(url) || [])[1];
  const mapSpot = (url) => (/^https:\/\/maps\.google\.com\/\?q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(url) || null);
  function askPreview(url) {
    const hit = previewStore()[url];
    if (hit && Date.now() - hit.at < PREVIEW_DAYS) return Promise.resolve(hit);
    if (!asking.has(url)) asking.set(url, (async () => {
      let data = null;
      try { const r = await sb.functions.invoke('link-preview', { body: { url } }); if (!r.error) data = r.data; } catch (_e) { /* function not set up */ }
      if (!data || !data.title) return null;            // try again next time the app is opened
      const keep = { title: String(data.title).slice(0, 200), description: String(data.description || '').slice(0, 300), image: String(data.image || '').slice(0, 1000), at: Date.now() };
      const all = previewStore();
      all[url] = keep;
      Object.keys(all).sort((a, b) => all[a].at - all[b].at).slice(0, -150).forEach((k) => delete all[k]);
      store.set('nanban-previews', JSON.stringify(all));
      return keep;
    })());
    return asking.get(url);
  }
  function fillCard(card, url, info) {
    const follow = nearBottom();
    card.replaceChildren();
    if (info.image && /^https:\/\//i.test(info.image)) {
      const img = document.createElement('img'); img.alt = ''; img.referrerPolicy = 'no-referrer'; img.src = info.image;
      img.addEventListener('error', () => img.remove());
      img.addEventListener('load', () => { if (stick) toBottom(); });
      card.append(img);
    }
    const add = (cls, value) => { if (!value) return; const s = document.createElement('span'); s.className = cls; s.textContent = value; card.append(s); };
    let host = '';
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (_e) { /* leave empty */ }
    add('lp-title', info.title); add('lp-desc', info.description); add('lp-host', host);
    card.hidden = false;
    if (follow && $('msgs').contains(card)) toBottom();
  }
  // The card for the first link of a message.
  function linkCard(textEl) {
    const link = textEl.querySelector('a');
    if (!link) return null;
    const url = link.href;
    const card = document.createElement('a'); card.className = 'lp'; card.href = url; card.target = '_blank'; card.rel = 'noopener noreferrer'; card.draggable = false; card.hidden = true;
    const spot = mapSpot(url), yt = ytId(url);
    if (spot) { fillCard(card, url, { title: '\u{1F4CD} Location', description: 'Tap to open in Maps' }); return card; }
    const picture = yt ? 'https://i.ytimg.com/vi/' + yt + '/hqdefault.jpg' : '';
    if (yt) fillCard(card, url, { title: 'YouTube video', image: picture });    // shows even before the title arrives
    askPreview(url).then((info) => { if (info) fillCard(card, url, { ...info, image: picture || info.image }); });
    return card;
  }

  // ---------- drafts ----------
  const draftKey = (conv) => 'nanban-draft-' + (me ? me.id : '') + '-' + conv;
  const getDraft = (conv) => store.get(draftKey(conv)) || '';
  function saveDraft() {
    if (!me || !current || editing) return;
    const value = $('msg-input').value;
    if (value.trim() || getDraft(current.id)) store.set(draftKey(current.id), value.trim() ? value : '');
  }
  function clearDrafts() { try { Object.keys(localStorage).filter((k) => k.startsWith('nanban-draft-')).forEach((k) => localStorage.removeItem(k)); } catch (_e) { /* private mode */ } }
  $('msg-input').addEventListener('input', saveDraft);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveDraft(); });
  window.addEventListener('pagehide', saveDraft);

  // ---------- camera ----------
  ['camera-input', 'camvideo-input'].forEach((id) => $(id).addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; choose(f, false); }));

  // ---------- send my location ----------
  function sendLocation() {
    if (!current) return;
    const conv = current.id;
    const body = openInfo('Send location');
    body.append(line('Finding where you are\u2026', 'muted'));
    if (!navigator.geolocation) { body.replaceChildren(line('This phone cannot share its location.', 'error')); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      if ($('info-modal').hidden || !current || current.id !== conv) return;
      const url = 'https://maps.google.com/?q=' + p.coords.latitude.toFixed(6) + ',' + p.coords.longitude.toFixed(6);
      const see = document.createElement('a'); see.href = url; see.target = '_blank'; see.rel = 'noopener noreferrer'; see.textContent = 'Check it on the map'; see.className = 'link';
      body.replaceChildren(line('Found you, within about ' + Math.round(p.coords.accuracy) + ' metres. It is sent once; it does not follow you.', 'muted'), see,
        rows(button('Send this location', () => { $('info-modal').hidden = true; if (current && current.id === conv) sendRow({ kind: 'text', body: '\u{1F4CD} My location\n' + url }); })));
    }, () => { body.replaceChildren(line('Could not get the location. Turn location on and allow it for this app.', 'error')); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  }

  // ---------- pinned message ----------
  let pinned = null, pinChannel = null;
  function showPin() {
    const m = pinned;
    const on = !!(m && current && m.conversation_id === current.id && !m.deleted_at && !hidden.has(m.id));
    $('pin-bar').hidden = !on;
    if (on) $('pin-text').textContent = preview(m);
  }
  async function loadPin(conv) {
    const { data: row } = await sb.from('pins').select('message_id').eq('conversation_id', conv).maybeSingle();
    let m = null;
    if (row && row.message_id) {
      const { data } = await sb.from('messages').select(COLS + ', conversation_id').eq('id', row.message_id).maybeSingle();
      m = data;
    }
    if (!current || current.id !== conv) return;
    pinned = m; showPin();
  }
  function watchPin(conv) {
    stopPin();
    // its own channel: chat updates keep working even if set6.sql has not been run
    pinChannel = sb.channel('pin-' + conv)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pins', filter: 'conversation_id=eq.' + conv }, () => loadPin(conv))
      .subscribe();
    loadPin(conv);
  }
  function stopPin() {
    if (pinChannel) { sb.removeChannel(pinChannel); pinChannel = null; }
    pinned = null; $('pin-bar').hidden = true;
  }
  async function setPin(m) {
    const conv = current && current.id;
    if (!conv) return;
    const { data, error } = m ? await sb.rpc('pin_message', { p_id: m.id }) : await sb.rpc('unpin_message', { p_conv: conv });
    if (error || (m && data === false)) { toast('Could not pin. Has set6.sql been run?'); return; }
    toast(m ? 'Pinned for both of you.' : 'Unpinned.');
    loadPin(conv);
  }
  $('pin-go').addEventListener('click', () => { if (pinned) jumpTo(pinned.id); });
  $('pin-off').addEventListener('click', () => setPin(null));

  // ---------- shared from another app ----------
  async function checkShare() {
    if (!me || !window.caches) return;
    let meta = null; const files = [];
    try {
      const box = await caches.open('nanban-share');
      const res = await box.match('share-meta');
      if (!res) return;
      meta = await res.json();
      for (const [i, f] of meta.files.entries()) { const r = await box.match('share-file-' + i); if (r) files.push(new File([await r.blob()], f.name, { type: f.type })); }
      await caches.delete('nanban-share');
    } catch (_e) { return; }
    if (Date.now() - meta.at > 600000 || (!meta.text && !files.length)) return;
    openPicker('Share to', async () => {
      const { data } = await sb.rpc('chat_list');
      if (!data || !data.length) { pickRow('No chats yet', 'Start a chat first, then share again.', () => {}); return; }
      data.forEach((r) => pickRow(r.display_name, '@' + r.username, () => {
        openChat(r.conversation_id, { id: r.other_id, username: r.username, display_name: r.display_name, avatar_path: r.avatar_path });
        if (files.length) {
          const media = files.filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/'));
          if (media.length > 1) { if (meta.text) $('caption').value = meta.text.slice(0, 1000); chooseMany(media); }
          else { const f = media[0] || files[0]; choose(f, !media.length).then(() => { if (meta.text && media.length) $('caption').value = meta.text.slice(0, 1000); }); }
          if (files.length > Math.max(1, media.length)) toast('Share documents one at a time.');
        } else {
          const box = $('msg-input');
          box.value = (box.value.trim() ? box.value.trim() + '\n' : '') + meta.text.slice(0, 3900);
          syncComposer(); saveDraft();
        }
      }));
    });
  }

  // ---------- edit a photo before sending ----------
  const PEN = ['#ff3b30', '#ffd60a', '#34c759', '#0a84ff', '#ffffff', '#000000'];
  let ed = null;
  const canvas = () => $('edit-canvas');
  function fitCanvas() {
    const c = canvas(), stage = $('edit-stage');
    const k = Math.min(1, stage.clientWidth / c.width, stage.clientHeight / c.height);
    c.style.width = Math.floor(c.width * k) + 'px'; c.style.height = Math.floor(c.height * k) + 'px';
  }
  const copyOf = (c) => { const x = document.createElement('canvas'); x.width = c.width; x.height = c.height; x.getContext('2d').drawImage(c, 0, 0); return x; };
  function keepStep() { ed.past.push(copyOf(canvas())); if (ed.past.length > 8) ed.past.shift(); $('edit-undo').disabled = false; }
  function paint(src) { const c = canvas(); c.width = src.width; c.height = src.height; c.getContext('2d').drawImage(src, 0, 0); fitCanvas(); }
  function setTool(tool) {
    ed.tool = tool; ed.crop = null; $('edit-box').hidden = true;
    // its space is kept while cropping, so the photo does not move under the finger
    $('edit-apply').hidden = tool !== 'crop'; $('edit-apply').style.visibility = 'hidden';
    ['draw', 'text', 'crop'].forEach((t) => $('edit-' + t).classList.toggle('on', t === tool));
    $('edit-colors').hidden = tool === 'crop';
    $('edit-words').hidden = tool !== 'text';
    $('edit-hint').textContent = tool === 'draw' ? 'Draw with your finger' : tool === 'text' ? 'Type, then tap the photo' : 'Drag over the part to keep';
    fitCanvas();
  }
  async function openEditor(item, view) {
    const img = new Image();
    img.src = item.url;
    try { await img.decode(); } catch (_e) { toast('Could not edit this photo.'); return; }
    ed = { item, view, past: [], tool: 'draw', color: PEN[0], crop: null, down: null };
    $('edit').hidden = false;
    $('edit-undo').disabled = true; $('edit-words').value = '';
    paint(img);
    setTool('draw');
    fitCanvas();
  }
  const closeEditor = () => { ed = null; $('edit').hidden = true; };
  const point = (e) => {
    const c = canvas(), r = c.getBoundingClientRect();
    return { x: Math.max(0, Math.min(c.width, (e.clientX - r.left) * c.width / r.width)), y: Math.max(0, Math.min(c.height, (e.clientY - r.top) * c.height / r.height)) };
  };
  function pen(ctx) { ctx.strokeStyle = ctx.fillStyle = ed.color; ctx.lineWidth = Math.max(3, canvas().width / 130); ctx.lineCap = ctx.lineJoin = 'round'; }
  canvas().addEventListener('pointerdown', (e) => {
    if (!ed) return;
    e.preventDefault(); canvas().setPointerCapture(e.pointerId);
    const p = point(e), ctx = canvas().getContext('2d');
    if (ed.tool === 'text') {
      const words = $('edit-words').value.trim();
      if (!words) { toast('Type the words first.'); return; }
      keepStep(); pen(ctx);
      const size = Math.max(18, Math.round(canvas().width / 14));
      ctx.font = '700 ' + size + 'px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = size / 8; ctx.strokeStyle = ed.color === '#000000' ? '#ffffff' : '#000000';
      ctx.strokeText(words, p.x, p.y, canvas().width); ctx.fillText(words, p.x, p.y, canvas().width);
      return;
    }
    ed.down = p;
    if (ed.tool === 'draw') { keepStep(); pen(ctx); ctx.beginPath(); ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, 7); ctx.fill(); }
  });
  canvas().addEventListener('pointermove', (e) => {
    if (!ed || !ed.down) return;
    const p = point(e);
    if (ed.tool === 'draw') {
      const ctx = canvas().getContext('2d');
      pen(ctx); ctx.beginPath(); ctx.moveTo(ed.down.x, ed.down.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      ed.down = p;
      return;
    }
    const x = Math.min(p.x, ed.down.x), y = Math.min(p.y, ed.down.y), w = Math.abs(p.x - ed.down.x), h = Math.abs(p.y - ed.down.y);
    ed.crop = { x, y, w, h };
    const c = canvas(), k = c.getBoundingClientRect().width / c.width, box = $('edit-box');
    box.hidden = false;
    Object.assign(box.style, { left: c.offsetLeft + x * k + 'px', top: c.offsetTop + y * k + 'px', width: w * k + 'px', height: h * k + 'px' });
    $('edit-apply').style.visibility = w < 20 || h < 20 ? 'hidden' : 'visible';
  });
  ['pointerup', 'pointercancel'].forEach((t) => canvas().addEventListener(t, () => { if (ed) ed.down = null; }));
  ['draw', 'text', 'crop'].forEach((t) => $('edit-' + t).addEventListener('click', () => { if (ed) setTool(t); }));
  $('edit-apply').addEventListener('click', () => {
    if (!ed || !ed.crop) return;
    keepStep();
    const k = ed.crop, part = document.createElement('canvas');
    part.width = Math.round(k.w); part.height = Math.round(k.h);
    part.getContext('2d').drawImage(canvas(), k.x, k.y, k.w, k.h, 0, 0, part.width, part.height);
    paint(part); setTool('crop');
  });
  $('edit-rotate').addEventListener('click', () => {
    if (!ed) return;
    keepStep();
    const c = canvas(), turned = document.createElement('canvas');
    turned.width = c.height; turned.height = c.width;
    const ctx = turned.getContext('2d'); ctx.translate(turned.width, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(c, 0, 0);
    paint(turned); setTool(ed.tool);
  });
  $('edit-undo').addEventListener('click', () => { if (!ed || !ed.past.length) return; paint(ed.past.pop()); $('edit-undo').disabled = !ed.past.length; setTool(ed.tool); });
  PEN.forEach((color) => {
    const b = button('', () => { if (!ed) return; ed.color = color; Array.from($('edit-colors').children).forEach((x) => x.classList.toggle('on', x === b)); });
    b.style.background = color; b.setAttribute('aria-label', 'Colour ' + color); if (color === PEN[0]) b.className = 'on';
    $('edit-colors').append(b);
  });
  $('edit-cancel').addEventListener('click', closeEditor);
  $('edit-done').addEventListener('click', () => {
    if (!ed) return;
    const { item, view } = ed;
    if (!ed.past.length) { closeEditor(); return; }
    canvas().toBlob((blob) => {
      if (blob) { URL.revokeObjectURL(item.url); item.blob = blob; item.url = URL.createObjectURL(blob); view.src = item.url; }
      closeEditor();
    }, 'image/jpeg', 0.85);
  });
  window.addEventListener('resize', () => { if (ed) fitCanvas(); });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  // ---------- keep the screen still when the phone keyboard opens ----------
  // Some phones (iPhone) slide the whole page up instead of shrinking it.
  const vv = window.visualViewport;
  if (vv) {
    const fit = () => {
      if (vv.scale > 1.01) return;                 // the user is pinch-zooming
      document.documentElement.style.setProperty('--app-h', Math.round(vv.height) + 'px');
      window.scrollTo(0, 0);
    };
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    fit();
  }
})();
