(() => {
  'use strict';
  const cfg = window.NANBAN_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  if (!cfg.SUPABASE_URL || cfg.SUPABASE_URL.startsWith('PASTE') || !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_ANON_KEY.startsWith('PASTE')) {
    $('config-warning').hidden = false;
    return;
  }
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  let me = null;            // { id, email, username, display_name }
  let current = null;       // { id, other }
  let channel = null;
  let shownIds = new Set();
  let lastDay = '';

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
  const fmtList = (iso) => {
    const d = new Date(iso);
    return d.toDateString() === new Date().toDateString() ? fmtTime(iso) : fmtDay(iso);
  };

  // ---------- auth ----------
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').textContent = '';
    const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
    if (error) $('login-error').textContent = 'Login failed. Check email and password.';
  });
  $('btn-logout').addEventListener('click', () => sb.auth.signOut());

  sb.auth.onAuthStateChange((_evt, session) => {
    // Never await Supabase calls directly inside this callback.
    setTimeout(() => (session ? onSignedIn(session.user) : onSignedOut()), 0);
  });

  async function onSignedIn(user) {
    const { data, error } = await sb.from('profiles').select('id, username, display_name').eq('id', user.id).single();
    if (error || !data) { $('login-error').textContent = 'No profile for this account.'; await sb.auth.signOut(); return; }
    me = data;
    $('me-name').textContent = '@' + me.username;
    await loadList();
    show('v-list');
  }
  function onSignedOut() {
    me = null; current = null;
    if (channel) { sb.removeChannel(channel); channel = null; }
    $('password').value = '';
    show('v-login');
  }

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
      const { data: last } = await sb.from('messages').select('body, created_at, sender_id').eq('conversation_id', c.id).order('id', { ascending: false }).limit(1);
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
      lastEl.textContent = r.last ? (r.last.sender_id === me.id ? 'You: ' : '') + r.last.body : 'Say hi';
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
  function addMsg(m, pending) {
    if (!pending && shownIds.has(m.id)) return;
    if (!pending) shownIds.add(m.id);
    addDay(m.created_at);
    const el = document.createElement('div');
    el.className = 'msg ' + (m.sender_id === me.id ? 'me' : 'them') + (pending ? ' pending' : '');
    el.textContent = m.body;                       // textContent only: message text is never parsed as HTML
    const t = document.createElement('time'); t.textContent = fmtTime(m.created_at);
    el.append(t);
    $('msgs').append(el);
    $('msgs').scrollTop = $('msgs').scrollHeight;
    return el;
  }

  async function openChat(id, other) {
    current = { id, other };
    shownIds = new Set(); lastDay = '';
    $('msgs').replaceChildren();
    $('chat-title').textContent = other.display_name;
    $('chat-avatar').textContent = initials(other.display_name);
    show('v-chat');
    if (channel) { sb.removeChannel(channel); channel = null; }
    channel = sb.channel('chat-' + id)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: 'conversation_id=eq.' + id },
        (p) => { if (current && current.id === id) { removePending(p.new); addMsg(p.new); } })
      .subscribe();
    const { data } = await sb.from('messages').select('id, sender_id, body, created_at').eq('conversation_id', id).order('id', { ascending: false }).limit(100);
    if (!current || current.id !== id) return;
    (data || []).reverse().forEach((m) => addMsg(m));
    $('msg-input').focus();
  }
  function removePending(m) {
    if (m.sender_id !== me.id) return;
    const p = $('msgs').querySelector('.msg.pending');
    if (p) p.remove();
  }

  $('send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = $('msg-input').value.trim();
    if (!body || !current) return;
    $('msg-input').value = '';
    const temp = addMsg({ id: 'tmp', sender_id: me.id, body, created_at: new Date().toISOString() }, true);
    const { data, error } = await sb.from('messages').insert({ conversation_id: current.id, body }).select('id, sender_id, body, created_at').single();
    if (error) { if (temp) { temp.classList.add('pending'); temp.append(' (not sent)'); } return; }
    if (temp) temp.remove();
    addMsg(data);
  });

  $('btn-back').addEventListener('click', async () => {
    current = null;
    if (channel) { sb.removeChannel(channel); channel = null; }
    await loadList();
    show('v-list');
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
