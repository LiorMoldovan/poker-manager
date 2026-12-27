import { createClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * Background PushSubscription rotation endpoint called by the Service Worker
 * (`pushsubscriptionchange` in public/sw.js) when the browser rotates or
 * re-mints an FCM/APNs endpoint while the app is closed.
 *
 * Authorization relies on possession of the previous secret `oldEndpoint`
 * already stored in `push_subscriptions`; no rows are created and no user or
 * group fields are modified.
 */
export default async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: JSON_HEADERS,
    });
  }

  try {
    const body = await req.json() as {
      oldEndpoint?: unknown;
      newEndpoint?: unknown;
      keys_p256dh?: unknown;
      keys_auth?: unknown;
    };

    const oldEndpoint = typeof body.oldEndpoint === 'string' ? body.oldEndpoint.trim() : '';
    const newEndpoint = typeof body.newEndpoint === 'string' ? body.newEndpoint.trim() : '';
    const p256dh = typeof body.keys_p256dh === 'string' ? body.keys_p256dh.trim() : '';
    const auth = typeof body.keys_auth === 'string' ? body.keys_auth.trim() : '';

    if (!oldEndpoint || !newEndpoint || !p256dh || !auth || !newEndpoint.startsWith('https://')) {
      return new Response(JSON.stringify({ error: 'Invalid subscription payload' }), {
        status: 400,
        headers: JSON_HEADERS,
      });
    }

    const supabaseUrl = process.env.SUPABASE_URL || 'https://ursjltxklmxmapfvkttj.supabase.co';
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
      return new Response(JSON.stringify({ error: 'SUPABASE_SERVICE_ROLE_KEY missing' }), {
        status: 500,
        headers: JSON_HEADERS,
      });
    }

    const db = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false },
    });

    const { data, error } = await db
      .from('push_subscriptions')
      .update({
        endpoint: newEndpoint,
        keys_p256dh: p256dh,
        keys_auth: auth,
        updated_at: new Date().toISOString(),
      })
      .eq('endpoint', oldEndpoint)
      .select('id');

    if (error) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500,
        headers: JSON_HEADERS,
      });
    }

    return new Response(JSON.stringify({ updated: Array.isArray(data) ? data.length : 0 }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid request';
    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }
}
