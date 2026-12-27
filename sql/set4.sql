-- Nanban Set 4: pin / mute / archive chats, and voice + video calls.
-- Run once in Supabase SQL Editor (after set3.sql), BEFORE uploading the new app files.

-- 1. Each person's own settings for a chat.
create table public.chat_prefs (
  user_id uuid not null references public.profiles(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  pinned boolean not null default false,
  muted boolean not null default false,
  archived boolean not null default false,
  primary key (user_id, conversation_id)
);
alter table public.chat_prefs enable row level security;
revoke all on public.chat_prefs from anon, authenticated;
grant select, insert, update on public.chat_prefs to authenticated;
create policy "my chat settings" on public.chat_prefs for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (
    select 1 from public.conversations c where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)));

drop function public.chat_list();
create function public.chat_list()
returns table (conversation_id uuid, other_id uuid, username text, display_name text,
               last_body text, last_kind text, last_sender uuid, last_at timestamptz, unread bigint, avatar_path text,
               pinned boolean, muted boolean, archived boolean)
language sql stable security invoker set search_path = public as $$
  select c.id, p.id, p.username, p.display_name, l.body, l.kind, l.sender_id, l.created_at,
    (select count(*) from messages m where m.conversation_id = c.id and m.sender_id <> auth.uid() and m.deleted_at is null
       and m.id > coalesce((select r.read_id from receipts r where r.conversation_id = c.id and r.user_id = auth.uid()), 0)
       and not exists (select 1 from hidden_messages h where h.message_id = m.id and h.user_id = auth.uid())),
    p.avatar_path, coalesce(s.pinned, false), coalesce(s.muted, false), coalesce(s.archived, false)
  from conversations c
  join profiles p on p.id = case when c.user_a = auth.uid() then c.user_b else c.user_a end
  left join chat_prefs s on s.conversation_id = c.id and s.user_id = auth.uid()
  left join lateral (select m.body, case when m.deleted_at is null then m.kind else 'deleted' end as kind, m.sender_id, m.created_at
                     from messages m where m.conversation_id = c.id
                       and not exists (select 1 from hidden_messages h where h.message_id = m.id and h.user_id = auth.uid())
                     order by m.id desc limit 1) l on true
  where auth.uid() in (c.user_a, c.user_b)
  order by coalesce(s.pinned, false) desc, l.created_at desc nulls last;
$$;
revoke all on function public.chat_list() from public, anon;
grant execute on function public.chat_list() to authenticated;

-- No notification for a chat the receiver has muted.
create or replace function public.notify_new_message() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  recipient uuid; sender_name text; subs jsonb; txt text; fn_url text; fn_secret text;
begin
  select value into fn_url from private_settings where key = 'push_url';
  select value into fn_secret from private_settings where key = 'push_secret';
  if fn_url is null or fn_secret is null then return new; end if;

  select case when c.user_a = new.sender_id then c.user_b else c.user_a end
    into recipient from conversations c where c.id = new.conversation_id;
  if exists (select 1 from chat_prefs where user_id = recipient and conversation_id = new.conversation_id and muted) then
    return new;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', endpoint, 'p256dh', p256dh, 'auth', auth)), '[]'::jsonb)
    into subs from push_subscriptions where user_id = recipient;
  if subs = '[]'::jsonb then return new; end if;

  select display_name into sender_name from profiles where id = new.sender_id;
  txt := case new.kind
    when 'text' then left(new.body, 100)
    when 'image' then 'Sent a photo'
    when 'video' then 'Sent a video'
    when 'file' then 'Sent a document'
    when 'sticker' then 'Sent a sticker'
    when 'voice' then 'Sent a voice note'
    else 'New message' end;

  perform net.http_post(
    url := fn_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', fn_secret),
    body := jsonb_build_object('title', coalesce(sender_name, 'Nanban'), 'body', txt,
                               'conversation_id', new.conversation_id, 'subs', subs),
    timeout_milliseconds := 5000);
  return new;
exception when others then
  return new;
end $$;

-- 2. Calls. The sound and picture go straight between the two phones; this table only helps them find each other.
create table public.calls (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  caller_id uuid not null references public.profiles(id) on delete cascade,
  callee_id uuid not null references public.profiles(id) on delete cascade,
  video boolean not null default false,
  status text not null default 'ringing' check (status in ('ringing','accepted','ended','declined','missed','busy')),
  offer text,
  answer text,
  created_at timestamptz not null default now()
);
alter table public.calls enable row level security;
revoke all on public.calls from anon, authenticated;
grant select on public.calls to authenticated;
create policy "see my calls" on public.calls for select to authenticated using (auth.uid() in (caller_id, callee_id));

create function public.start_call(p_conv uuid, p_video boolean, p_offer text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare other uuid; new_id uuid; sender_name text; subs jsonb; fn_url text; fn_secret text;
begin
  select case when c.user_a = auth.uid() then c.user_b else c.user_a end into other
    from conversations c where c.id = p_conv and auth.uid() in (c.user_a, c.user_b);
  if other is null or p_offer is null or length(p_offer) > 60000 then raise exception 'not allowed'; end if;
  update calls set status = 'missed', offer = null, answer = null where caller_id = auth.uid() and status = 'ringing';
  insert into calls (conversation_id, caller_id, callee_id, video, offer)
    values (p_conv, auth.uid(), other, p_video, p_offer) returning id into new_id;

  begin
    select value into fn_url from private_settings where key = 'push_url';
    select value into fn_secret from private_settings where key = 'push_secret';
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', endpoint, 'p256dh', p256dh, 'auth', auth)), '[]'::jsonb)
      into subs from push_subscriptions where user_id = other;
    if fn_url is not null and fn_secret is not null and subs <> '[]'::jsonb then
      select display_name into sender_name from profiles where id = auth.uid();
      perform net.http_post(
        url := fn_url,
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', fn_secret),
        body := jsonb_build_object('title', coalesce(sender_name, 'Nanban'),
          'body', case when p_video then 'Incoming video call. Tap to answer.' else 'Incoming voice call. Tap to answer.' end,
          'conversation_id', p_conv, 'subs', subs),
        timeout_milliseconds := 5000);
    end if;
  exception when others then null;   -- a notification problem must not stop the call
  end;
  return new_id;
end $$;

-- The call that is ringing for me right now (judged by the server's clock).
create function public.ringing_call() returns setof public.calls
language sql stable security invoker set search_path = public as $$
  select * from calls where callee_id = auth.uid() and status = 'ringing' and created_at > now() - interval '50 seconds'
  order by created_at desc limit 1;
$$;

create function public.answer_call(p_id uuid, p_answer text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_answer is null or length(p_answer) > 60000 then return false; end if;
  update calls set status = 'accepted', answer = p_answer
    where id = p_id and callee_id = auth.uid() and status = 'ringing' and created_at > now() - interval '90 seconds';
  return found;
end $$;

-- The connection details are wiped as soon as a call is over.
create function public.end_call(p_id uuid, p_status text) returns void
language sql security definer set search_path = public as $$
  update calls set status = p_status, offer = null, answer = null
  where id = p_id and auth.uid() in (caller_id, callee_id) and status in ('ringing','accepted')
    and p_status in ('ended','declined','missed','busy');
$$;

-- Optional relay (TURN) servers, needed on some mobile networks. Only logged-in users can read them.
create function public.ice_servers() returns text
language sql stable security definer set search_path = public as $$
  select value from private_settings where key = 'ice_servers';
$$;

revoke all on function public.start_call(uuid, boolean, text), public.ringing_call(), public.answer_call(uuid, text),
  public.end_call(uuid, text), public.ice_servers() from public, anon;
grant execute on function public.start_call(uuid, boolean, text), public.ringing_call(), public.answer_call(uuid, text),
  public.end_call(uuid, text), public.ice_servers() to authenticated;

alter publication supabase_realtime add table public.calls;
