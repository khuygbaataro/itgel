import { waitUntil } from '@vercel/functions';
import { config } from '../src/config.js';
import { verifySignature } from '../src/signature.js';
import { createMessenger } from '../src/messenger.js';
import { handleMessagingEvent } from '../src/bot.js';

/** Facebook webhook баталгаажуулалт (Meta Developer дээр Callback URL тохируулах үед) */
export function GET(request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge');

  if (mode === 'subscribe' && config.fbVerifyToken && token === config.fbVerifyToken) {
    return new Response(challenge, { status: 200 });
  }
  return new Response('Forbidden', { status: 403 });
}

/** Messenger-ээс ирэх мессежүүд */
export async function POST(request) {
  const raw = await request.text();

  if (config.fbAppSecret) {
    if (!verifySignature(raw, request.headers.get('x-hub-signature-256'), config.fbAppSecret)) {
      return new Response('Invalid signature', { status: 401 });
    }
  } else {
    console.warn('FB_APP_SECRET тохируулаагүй — гарын үсэг шалгахгүй байна');
  }

  let body;
  try { body = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
  if (body.object !== 'page') return new Response('Not found', { status: 404 });

  // Facebook 20 секундэд 200 хүлээдэг тул шууд хариулаад, боловсруулалтыг ард нь үргэлжлүүлнэ
  waitUntil(processBody(body));
  return new Response('EVENT_RECEIVED', { status: 200 });
}

export async function processBody(body, messenger = createMessenger()) {
  const events = (body.entry || []).flatMap((e) => e.messaging || []);
  // Нэг хэрэглэгчийн мессежүүдийг дарааллаар, өөр хэрэглэгчдийнхийг зэрэг боловсруулна
  const byUser = new Map();
  for (const evt of events) {
    const key = evt.message?.is_echo ? evt.recipient?.id : evt.sender?.id;
    if (!byUser.has(key)) byUser.set(key, []);
    byUser.get(key).push(evt);
  }
  await Promise.all(
    [...byUser.values()].map(async (list) => {
      for (const evt of list) {
        try {
          await handleMessagingEvent(evt, { messenger });
        } catch (err) {
          console.error('[webhook] event боловсруулахад алдаа:', err);
        }
      }
    }),
  );
}
