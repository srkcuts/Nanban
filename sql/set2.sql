-- Nanban Set 2: reply, forward, edit, delete, reactions, stars.
-- Run once in Supabase SQL Editor (after set1.sql), BEFORE uploading the new app files.
-- Nothing is ever lost: edited and deleted messages keep their original in message_archive.

alter table public.messages
  add column forwarded boolean not null default false,
  add column edited_at timestamptz,
  add column deleted_at timestamptz,
  add column reply_to bigint;
alter table public.messages add constraint messages_id_conv_key unique (id, conversation_id);
-- a reply can only point at a message of the same chat
alter table public.messages add constraint messages_reply_fkey
  foreign key (reply_to, conversation_id) references public.messages(id, conversation_id);

alter table public.messages drop constraint messages_content_check;
alter table public.messages add constraint messages_content_check check (
  (deleted_at is not null and body is null and media_path is null)
  or (kind = 'text' and body is not null and char_length(body) between 1 and 4000)
  or (kind = 'image' and media_path is not null and (body is null or char_length(body) <= 1000))
  or (kind = 'sticker' and (media_path is not null or body ~ '^builtin:[a-z0-9_]{1,30}$'))
  or (kind = 'voice' and media_path is not null and duration_ms is not null and duration_ms between 1 and 300000)
);

-- Originals. No access from the app; you can read it in the Supabase dashboard.
create table public.message_archive (
  id bigint generated always as identity primary key,
  message_id bigint not null references public.messages(id) on delete restrict,
  body text,
  media_path text,
  reason text not null check (reason in ('edit', 'delete')),
  archived_at timestamptz not null default now()
);
alter table public.message_archive enable row level security;
revoke all on public.message_archive from anon, authenticated;

create function public.edit_message(p_id bigint, p_body text) returns void
language plpgsql security definer set search_path = public as $$
declare m messages;
begin
  select * into m from messages where id = p_id and sender_id = auth.uid() and kind = 'text'
    and deleted_at is null and created_at > now() - interval '15 minutes' for update;
  if not found then raise exception 'cannot edit'; end if;
  if m.body = p_body then return; end if;
  insert into message_archive (message_id, body, reason) values (p_id, m.body, 'edit');
  update messages set body = p_body, edited_at = now() where id = p_id;
end $$;

create function public.delete_for_everyone(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare m messages;
begin
  select * into m from messages where id = p_id and sender_id = auth.uid() and deleted_at is null for update;
  if not found then raise exception 'cannot delete'; end if;
  insert into message_archive (message_id, body, media_path, reason) values (p_id, m.body, m.media_path, 'delete');
  update messages set body = null, media_path = null, deleted_at = now() where id = p_id;
end $$;

-- "Delete for me" and stars: each person's own list.
create table public.hidden_messages (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  message_id bigint not null references public.messages(id) on delete cascade,
  primary key (user_id, message_id)
);
create table public.stars (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  message_id bigint not null references public.messages(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, message_id)
);
alter table public.hidden_messages enable row level security;
alter table public.stars enable row level security;
revoke all on public.hidden_messages, public.stars from anon, authenticated;
grant select, insert on public.hidden_messages to authenticated;
grant select, insert, delete on public.stars to authenticated;
create policy "own hidden" on public.hidden_messages for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (select 1 from public.messages m where m.id = message_id));
create policy "own stars" on public.stars for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (select 1 from public.messages m where m.id = message_id));

-- Reactions: one per person per message. Removing one sets it to null so the other phone hears about it.
create table public.reactions (
  message_id bigint not null references public.messages(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  emoji text check (char_length(emoji) <= 16),
  primary key (message_id, user_id)
);
alter table public.reactions enable row level security;
revoke all on public.reactions from anon, authenticated;
grant select on public.reactions to authenticated;
create policy "see reactions of own chats" on public.reactions for select to authenticated using (
  exists (select 1 from public.conversations c where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)));

create function public.react(p_id bigint, p_emoji text) returns void
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  select m.conversation_id into cid from messages m join conversations c on c.id = m.conversation_id
  where m.id = p_id and m.deleted_at is null and auth.uid() in (c.user_a, c.user_b);
  if cid is null then raise exception 'cannot react'; end if;
  insert into reactions (message_id, conversation_id, user_id, emoji) values (p_id, cid, auth.uid(), p_emoji)
  on conflict (message_id, user_id) do update set emoji = excluded.emoji;
end $$;

-- A sticker picture that was ever sent stays, so old chats don't break.
create function public.media_in_use(p_path text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from messages where media_path = p_path)
      or exists (select 1 from message_archive where media_path = p_path);
$$;
drop policy "stickers delete own" on storage.objects;
create policy "stickers delete own" on storage.objects for delete to authenticated using (
  bucket_id = 'chat-media' and (storage.foldername(name))[1] = 'stickers'
  and (storage.foldername(name))[2] = auth.uid()::text and not public.media_in_use(name));

-- Chat list: skip messages I deleted for myself, show "deleted" ones as such.
create or replace function public.chat_list()
returns table (conversation_id uuid, other_id uuid, username text, display_name text,
               last_body text, last_kind text, last_sender uuid, last_at timestamptz, unread bigint)
language sql stable security invoker set search_path = public as $$
  select c.id, p.id, p.username, p.display_name, l.body, l.kind, l.sender_id, l.created_at,
    (select count(*) from messages m where m.conversation_id = c.id and m.sender_id <> auth.uid() and m.deleted_at is null
       and m.id > coalesce((select r.read_id from receipts r where r.conversation_id = c.id and r.user_id = auth.uid()), 0)
       and not exists (select 1 from hidden_messages h where h.message_id = m.id and h.user_id = auth.uid()))
  from conversations c
  join profiles p on p.id = case when c.user_a = auth.uid() then c.user_b else c.user_a end
  left join lateral (select m.body, case when m.deleted_at is null then m.kind else 'deleted' end as kind, m.sender_id, m.created_at
                     from messages m where m.conversation_id = c.id
                       and not exists (select 1 from hidden_messages h where h.message_id = m.id and h.user_id = auth.uid())
                     order by m.id desc limit 1) l on true
  where auth.uid() in (c.user_a, c.user_b)
  order by l.created_at desc nulls last;
$$;

revoke all on function public.edit_message(bigint, text), public.delete_for_everyone(bigint),
  public.react(bigint, text), public.media_in_use(text) from public, anon;
grant execute on function public.edit_message(bigint, text), public.delete_for_everyone(bigint),
  public.react(bigint, text), public.media_in_use(text) to authenticated;

alter publication supabase_realtime add table public.reactions;
