-- Nanban Phase 1 schema. Run once in Supabase: SQL Editor > New query > paste > Run.

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text not null,
  created_at timestamptz not null default now()
);

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references public.profiles(id) on delete cascade,
  user_b uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (user_a < user_b),
  unique (user_a, user_b)
);

create table public.messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index messages_conv_idx on public.messages (conversation_id, id desc);

-- Profile is created automatically when you add a user in the dashboard.
-- Put {"username":"dani","display_name":"Dani"} in the user's metadata, or it falls back to the email name.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare uname text;
begin
  uname := lower(regexp_replace(coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1)), '[^a-zA-Z0-9_]', '', 'g'));
  insert into public.profiles (id, username, display_name)
  values (new.id, uname, coalesce(new.raw_user_meta_data->>'display_name', uname));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Start (or reopen) a 1-to-1 chat with another user.
create function public.start_chat(other uuid) returns uuid
language plpgsql security invoker set search_path = public as $$
declare a uuid; b uuid; cid uuid;
begin
  if other = auth.uid() then raise exception 'cannot chat with yourself'; end if;
  a := least(auth.uid(), other); b := greatest(auth.uid(), other);
  insert into conversations (user_a, user_b) values (a, b) on conflict (user_a, user_b) do nothing;
  select id into cid from conversations where user_a = a and user_b = b;
  return cid;
end $$;

alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;

create policy "profiles readable by members" on public.profiles
  for select to authenticated using (true);
create policy "edit own profile" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "see own conversations" on public.conversations
  for select to authenticated using (auth.uid() in (user_a, user_b));
create policy "create own conversations" on public.conversations
  for insert to authenticated with check (auth.uid() in (user_a, user_b));

create policy "read messages of own conversations" on public.messages
  for select to authenticated using (
    exists (select 1 from public.conversations c
            where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)));
create policy "send messages as yourself" on public.messages
  for insert to authenticated with check (
    sender_id = auth.uid() and
    exists (select 1 from public.conversations c
            where c.id = conversation_id and auth.uid() in (c.user_a, c.user_b)));

revoke all on all tables in schema public from anon;
grant select, update on public.profiles to authenticated;
grant select, insert on public.conversations to authenticated;
grant select, insert on public.messages to authenticated;
grant execute on function public.start_chat(uuid) to authenticated;

alter publication supabase_realtime add table public.messages;
