-- Nanban Set 6: pinned message (one per chat, seen by both people).
-- Run once in Supabase SQL Editor, BEFORE uploading the new app files.

create table public.pins (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  message_id bigint references public.messages(id) on delete set null,   -- null = nothing pinned
  pinned_by uuid references public.profiles(id) on delete set null,
  pinned_at timestamptz not null default now()
);
alter table public.pins enable row level security;
revoke all on public.pins from anon, authenticated;
grant select on public.pins to authenticated;
create policy "pins of my chats" on public.pins for select to authenticated using (
  exists (select 1 from public.conversations c where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)));

create function public.pin_message(p_id bigint) returns boolean
language plpgsql security definer set search_path = public as $$
declare conv uuid;
begin
  select m.conversation_id into conv from messages m join conversations c on c.id = m.conversation_id
    where m.id = p_id and m.deleted_at is null and auth.uid() in (c.user_a, c.user_b);
  if conv is null then return false; end if;
  insert into pins (conversation_id, message_id, pinned_by) values (conv, p_id, auth.uid())
    on conflict (conversation_id) do update set message_id = excluded.message_id, pinned_by = excluded.pinned_by, pinned_at = now();
  return true;
end $$;

create function public.unpin_message(p_conv uuid) returns void
language sql security definer set search_path = public as $$
  update pins p set message_id = null, pinned_by = auth.uid(), pinned_at = now()
  from conversations c where p.conversation_id = p_conv and c.id = p.conversation_id and auth.uid() in (c.user_a, c.user_b);
$$;

revoke all on function public.pin_message(bigint), public.unpin_message(uuid) from public, anon;
grant execute on function public.pin_message(bigint), public.unpin_message(uuid) to authenticated;

alter publication supabase_realtime add table public.pins;
