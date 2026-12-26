-- Nanban Phase 4: push notifications. Run once in Supabase SQL Editor (after phase3.sql).

create extension if not exists pg_net with schema extensions;

-- Browser push subscriptions. Nobody can read or write this table directly (RLS on, no policies);
-- the app only uses the two functions below.
create table public.push_subscriptions (
  endpoint text primary key check (endpoint like 'https://%'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

-- Private settings (edge function url and shared secret). Never readable from the app.
create table public.private_settings (
  key text primary key,
  value text not null
);
alter table public.private_settings enable row level security;
revoke all on public.private_settings from anon, authenticated;

create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create function public.delete_push_subscription(p_endpoint text) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
end $$;

revoke all on function public.save_push_subscription(text, text, text) from public;
revoke all on function public.delete_push_subscription(text) from public;
grant execute on function public.save_push_subscription(text, text, text) to authenticated;
grant execute on function public.delete_push_subscription(text) to authenticated;

-- After every new message, tell the edge function to push to the other person's devices.
-- A failure here never blocks sending the message.
create function public.notify_new_message() returns trigger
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

create trigger on_message_push after insert on public.messages
  for each row execute function public.notify_new_message();
