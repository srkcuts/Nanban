// Supabase Edge Function "push": sends a web push to the devices the database trigger hands over.
// Secrets needed (Edge Functions > Secrets): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, WEBHOOK_SECRET.
import webpush from 'npm:web-push@3.6.7';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) {
    return new Response('forbidden', { status: 403 });
  }
  let input: { title?: string; body?: string; conversation_id?: string; subs?: Array<{ endpoint: string; p256dh: string; auth: string }> };
  try { input = await req.json(); } catch (_e) { return new Response('bad request', { status: 400 }); }
  const subs = Array.isArray(input.subs) ? input.subs.slice(0, 20) : [];

  webpush.setVapidDetails(
    Deno.env.get('VAPID_SUBJECT')!,
    Deno.env.get('VAPID_PUBLIC_KEY')!,
    Deno.env.get('VAPID_PRIVATE_KEY')!,
  );
  const payload = JSON.stringify({
    title: String(input.title || 'Nanban').slice(0, 60),
    body: String(input.body || '').slice(0, 140),
    conversation_id: input.conversation_id || null,
  });
  const results = await Promise.allSettled(
    subs.map((s) => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: 'high' })),
  );
  const sent = results.filter((r) => r.status === 'fulfilled').length;
  return new Response(JSON.stringify({ sent, failed: results.length - sent }), { headers: { 'content-type': 'application/json' } });
});
