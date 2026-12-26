-- Nanban Set 3: videos, documents, captions, profile photo and about.
-- Run once in Supabase SQL Editor (after set2.sql), BEFORE uploading the new app files.

alter table public.messages add column file_size bigint;
alter table public.messages drop constraint messages_kind_check;
alter table public.messages add constraint messages_kind_check check (kind in ('text','image','sticker','voice','video','file'));
alter table public.messages drop constraint messages_content_check;
alter table public.messages add constraint messages_content_check check (
  (deleted_at is not null and body is null and media_path is null)
  or (kind = 'text' and body is not null and char_length(body) between 1 and 4000)
  or (kind = 'image' and media_path is not null and (body is null or char_length(body) <= 1000))
  or (kind = 'video' and media_path is not null and (body is null or char_length(body) <= 1000))
  or (kind = 'file' and media_path is not null and body is not null and char_length(body) between 1 and 200)
  or (kind = 'sticker' and (media_path is not null or body ~ '^builtin:[a-z0-9_]{1,30}$'))
  or (kind = 'voice' and media_path is not null and duration_ms is not null and duration_ms between 1 and 300000)
);

-- Any file type now, 16 MB each. The bucket stays private.
update storage.buckets set file_size_limit = 16777216, allowed_mime_types = null where id = 'chat-media';

-- Profile photo and about.
alter table public.profiles
  add column about text check (char_length(about) <= 140),
  add column avatar_path text;
alter table public.profiles add constraint profiles_avatar_own check (avatar_path is null or avatar_path like 'avatars/' || id::text || '/%');

create policy "avatars read" on storage.objects for select to authenticated using (
  bucket_id = 'chat-media' and (storage.foldername(name))[1] = 'avatars');
create policy "avatars upload own" on storage.objects for insert to authenticated with check (
  bucket_id = 'chat-media' and (storage.foldername(name))[1] = 'avatars' and (storage.foldername(name))[2] = auth.uid()::text);
create policy "avatars delete own" on storage.objects for delete to authenticated using (
  bucket_id = 'chat-media' and (storage.foldername(name))[1] = 'avatars' and (storage.foldername(name))[2] = auth.uid()::text);

-- Chat list also returns the other person's photo.
drop function public.chat_list();
create function public.chat_list()
returns table (conversation_id uuid, other_id uuid, username text, display_name text,
               last_body text, last_kind text, last_sender uuid, last_at timestamptz, unread bigint, avatar_path text)
language sql stable security invoker set search_path = public as $$
  select c.id, p.id, p.username, p.display_name, l.body, l.kind, l.sender_id, l.created_at,
    (select count(*) from messages m where m.conversation_id = c.id and m.sender_id <> auth.uid() and m.deleted_at is null
       and m.id > coalesce((select r.read_id from receipts r where r.conversation_id = c.id and r.user_id = auth.uid()), 0)
       and not exists (select 1 from hidden_messages h where h.message_id = m.id and h.user_id = auth.uid())),
    p.avatar_path
  from conversations c
  join profiles p on p.id = case when c.user_a = auth.uid() then c.user_b else c.user_a end
  left join lateral (select m.body, case when m.deleted_at is null then m.kind else 'deleted' end as kind, m.sender_id, m.created_at
                     from messages m where m.conversation_id = c.id
                       and not exists (select 1 from hidden_messages h where h.message_id = m.id and h.user_id = auth.uid())
                     order by m.id desc limit 1) l on true
  where auth.uid() in (c.user_a, c.user_b)
  order by l.created_at desc nulls last;
$$;
revoke all on function public.chat_list() from public, anon;
grant execute on function public.chat_list() to authenticated;

-- Notification text for the new kinds.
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
