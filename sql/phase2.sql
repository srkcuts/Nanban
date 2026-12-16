-- Nanban Phase 2: photos and stickers. Run once in Supabase SQL Editor (after schema.sql).

alter table public.messages
  add column kind text not null default 'text' check (kind in ('text','image','sticker')),
  add column media_path text;

alter table public.messages alter column body drop not null;
alter table public.messages drop constraint messages_body_check;
alter table public.messages add constraint messages_content_check check (
  (kind = 'text' and body is not null and char_length(body) between 1 and 4000)
  or (kind = 'image' and media_path is not null and (body is null or char_length(body) <= 1000))
  or (kind = 'sticker' and (media_path is not null or body ~ '^builtin:[a-z0-9_]{1,30}$'))
);

-- Private bucket: 5 MB per file, images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-media', 'chat-media', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

-- Chat photos live in  <conversation_id>/<file>  : only the two people in that chat can read or add.
create policy "chat photos read" on storage.objects for select to authenticated using (
  bucket_id = 'chat-media' and exists (
    select 1 from public.conversations c
    where c.id::text = (storage.foldername(name))[1] and auth.uid() in (c.user_a, c.user_b)));
create policy "chat photos upload" on storage.objects for insert to authenticated with check (
  bucket_id = 'chat-media' and exists (
    select 1 from public.conversations c
    where c.id::text = (storage.foldername(name))[1] and auth.uid() in (c.user_a, c.user_b)));

-- Own stickers live in  stickers/<user_id>/<file> : any member can read, only the owner can add or delete.
create policy "stickers read" on storage.objects for select to authenticated using (
  bucket_id = 'chat-media' and (storage.foldername(name))[1] = 'stickers');
create policy "stickers upload own" on storage.objects for insert to authenticated with check (
  bucket_id = 'chat-media' and (storage.foldername(name))[1] = 'stickers'
  and (storage.foldername(name))[2] = auth.uid()::text);
create policy "stickers delete own" on storage.objects for delete to authenticated using (
  bucket_id = 'chat-media' and (storage.foldername(name))[1] = 'stickers'
  and (storage.foldername(name))[2] = auth.uid()::text);
