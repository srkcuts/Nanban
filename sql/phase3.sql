-- Nanban Phase 3: voice notes. Run once in Supabase SQL Editor (after schema.sql and phase2.sql).

alter table public.messages add column duration_ms integer;

alter table public.messages drop constraint messages_kind_check;
alter table public.messages add constraint messages_kind_check check (kind in ('text','image','sticker','voice'));

alter table public.messages drop constraint messages_content_check;
alter table public.messages add constraint messages_content_check check (
  (kind = 'text' and body is not null and char_length(body) between 1 and 4000)
  or (kind = 'image' and media_path is not null and (body is null or char_length(body) <= 1000))
  or (kind = 'sticker' and (media_path is not null or body ~ '^builtin:[a-z0-9_]{1,30}$'))
  or (kind = 'voice' and media_path is not null and duration_ms is not null and duration_ms between 1 and 300000)
);

-- Voice notes use the same private bucket and the same per-chat folder rules as photos.
update storage.buckets
set allowed_mime_types = array['image/jpeg','image/png','image/webp','audio/webm','audio/mp4','audio/ogg','audio/mpeg']
where id = 'chat-media';
