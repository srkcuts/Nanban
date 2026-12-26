-- Nanban Set 1: ticks, unread count, online / last seen, and chats that are never deleted.
-- Run once in Supabase SQL Editor (after phase4.sql). Run it BEFORE uploading the new app files.

-- 1. Deleting a user in the dashboard must not wipe chat history (it is now refused instead).
alter table public.messages drop constraint messages_sender_id_fkey,
  add constraint messages_sender_id_fkey foreign key (sender_id) references public.profiles(id) on delete restrict;
alter table public.messages drop constraint messages_conversation_id_fkey,
  add constraint messages_conversation_id_fkey foreign key (conversation_id) references public.conversations(id) on delete restrict;
alter table public.conversations drop constraint conversations_user_a_fkey,
  add constraint conversations_user_a_fkey foreign key (user_a) references public.profiles(id) on delete restrict;
alter table public.conversations drop constraint conversations_user_b_fkey,
  add constraint conversations_user_b_fkey foreign key (user_b) references public.profiles(id) on delete restrict;

-- 2. Online / last seen.
alter table public.profiles
  add column online boolean not null default false,
  add column last_seen_at timestamptz;

create function public.set_presence(p_online boolean) returns void
language sql security invoker set search_path = public as $$
  update profiles set online = p_online, last_seen_at = now() where id = auth.uid();
$$;

-- 3. How far each person has received and read each chat.
create table public.receipts (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  delivered_id bigint not null default 0,
  read_id bigint not null default 0,
  primary key (conversation_id, user_id)
);
alter table public.receipts enable row level security;
revoke all on public.receipts from anon, authenticated;
grant select on public.receipts to authenticated;
create policy "see receipts of own chats" on public.receipts for select to authenticated using (
  exists (select 1 from public.conversations c where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)));

-- Messages that already exist count as read, so old chats don't show as unread.
insert into public.receipts (conversation_id, user_id, delivered_id, read_id)
select c.id, u.id, m.top, m.top
from public.conversations c
cross join lateral (values (c.user_a), (c.user_b)) u(id)
cross join lateral (select coalesce(max(id), 0) as top from public.messages where conversation_id = c.id) m;

create function public.mark_seen(p_conv uuid, p_upto bigint, p_read boolean) returns void
language plpgsql security definer set search_path = public as $$
declare top bigint;
begin
  if not exists (select 1 from conversations where id = p_conv and auth.uid() in (user_a, user_b)) then return; end if;
  select coalesce(max(id), 0) into top from messages where conversation_id = p_conv and id <= p_upto;
  insert into receipts as r (conversation_id, user_id, delivered_id, read_id)
  values (p_conv, auth.uid(), top, case when p_read then top else 0 end)
  on conflict (conversation_id, user_id) do update
    set delivered_id = greatest(r.delivered_id, excluded.delivered_id),
        read_id = greatest(r.read_id, excluded.read_id)
    where excluded.delivered_id > r.delivered_id or excluded.read_id > r.read_id;
end $$;

create function public.mark_delivered_all() returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into receipts as r (conversation_id, user_id, delivered_id)
  select c.id, auth.uid(), max(m.id)
  from conversations c join messages m on m.conversation_id = c.id
  where auth.uid() in (c.user_a, c.user_b)
  group by c.id
  on conflict (conversation_id, user_id) do update
    set delivered_id = excluded.delivered_id where excluded.delivered_id > r.delivered_id;
end $$;

-- 4. Chat list in one request: other person, last message, unread count.
create function public.chat_list()
returns table (conversation_id uuid, other_id uuid, username text, display_name text,
               last_body text, last_kind text, last_sender uuid, last_at timestamptz, unread bigint)
language sql stable security invoker set search_path = public as $$
  select c.id, p.id, p.username, p.display_name, l.body, l.kind, l.sender_id, l.created_at,
    (select count(*) from messages m where m.conversation_id = c.id and m.sender_id <> auth.uid()
       and m.id > coalesce((select r.read_id from receipts r where r.conversation_id = c.id and r.user_id = auth.uid()), 0))
  from conversations c
  join profiles p on p.id = case when c.user_a = auth.uid() then c.user_b else c.user_a end
  left join lateral (select body, kind, sender_id, created_at from messages
                     where conversation_id = c.id order by id desc limit 1) l on true
  where auth.uid() in (c.user_a, c.user_b)
  order by l.created_at desc nulls last;
$$;

revoke all on function public.set_presence(boolean), public.mark_seen(uuid, bigint, boolean),
  public.mark_delivered_all(), public.chat_list() from public, anon;
grant execute on function public.set_presence(boolean), public.mark_seen(uuid, bigint, boolean),
  public.mark_delivered_all(), public.chat_list() to authenticated;

alter publication supabase_realtime add table public.receipts;
