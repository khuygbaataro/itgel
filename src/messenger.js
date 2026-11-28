import { config, EVENT, PHOTO_SETS } from './config.js';

const BOT_METADATA = 'itgel-bot';
const MAX_TEXT = 2000;

async function graph(path, body) {
  const url = `https://graph.facebook.com/${config.graphApiVersion}/${path}?access_token=${encodeURIComponent(config.fbPageAccessToken)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph API ${path} ${res.status}: ${err}`);
  }
  return res.json();
}

/** Урт текстийг Messenger-ийн 2000 тэмдэгтийн хязгаараар (догол мөр, өгүүлбэрээр) хуваана */
export function splitText(text, max = MAX_TEXT) {
  const parts = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf('. ', max - 2) + 1;
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Messenger-т илгээх бодит client (Graph API) */
export function createMessenger() {
  const send = (psid, message) =>
    graph('me/messages', { recipient: { id: psid }, messaging_type: 'RESPONSE', message: { ...message, metadata: BOT_METADATA } });

  return {
    async senderAction(psid, action) {
      try { await graph('me/messages', { recipient: { id: psid }, sender_action: action }); } catch (e) { console.warn(e.message); }
    },

    async sendText(psid, text, quickReplies) {
      const parts = splitText(text);
      for (let i = 0; i < parts.length; i++) {
        const msg = { text: parts[i] };
        if (quickReplies && i === parts.length - 1) msg.quick_replies = quickReplies;
        await send(psid, msg);
      }
    },

    async sendBookingButtons(psid) {
      await send(psid, {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: '🎄 Сул ширээгээ сонгоод эндээс захиалаарай 👇',
            buttons: [
              { type: 'web_url', url: EVENT.bookingUrl, title: 'Ширээ захиалах' },
              { type: 'phone_number', title: `Залгах ${EVENT.phones[0]}`, payload: EVENT.phoneE164 },
            ],
          },
        },
      });
    },

    async sendPhotos(psid, set) {
      const files = PHOTO_SETS[set] || [];
      if (!config.publicBaseUrl) { console.warn('PUBLIC_BASE_URL тохируулаагүй тул зураг илгээхгүй'); return; }
      for (const f of files) {
        await send(psid, {
          attachment: { type: 'image', payload: { url: `${config.publicBaseUrl}/images/${f}`, is_reusable: true } },
        });
      }
    },
  };
}

export { BOT_METADATA };
