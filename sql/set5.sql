-- Nanban Set 5: storage meter and "when did I last back up".
-- Run once in Supabase SQL Editor (after set4.sql), BEFORE uploading the new app files.

create table public.backup_log (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  done_at timestamptz not null default now()
);
alter table public.backup_log enable row level security;
revoke all on public.backup_log from anon, authenticated;

create function public.backup_done() returns void
language sql security definer set search_path = public as $$
  insert into backup_log (user_id) select id from profiles where id = auth.uid()
  on conflict (user_id) do update set done_at = now();
$$;

-- Only totals: how full the database and the file storage are, and my own last backup.
create function public.storage_usage()
returns table (db_bytes bigint, file_bytes bigint, last_backup timestamptz)
language sql stable security definer set search_path = public as $$
  select pg_database_size(current_database()),
         (select coalesce(sum((metadata->>'size')::bigint), 0)::bigint from storage.objects),
         (select done_at from backup_log where user_id = auth.uid());
$$;

revoke all on function public.backup_done(), public.storage_usage() from public, anon;
grant execute on function public.backup_done(), public.storage_usage() to authenticated;
