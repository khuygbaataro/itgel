import { config, PHOTO_SETS } from './config.js';

const BOT_METADATA = 'itgel-bot';
const MAX_TEXT = 2000;

async function graph(path, body) {
  const url = `https://graph.facebook.com/${config.graphApiVersion}/${path}?access_token=${encodeURIComponent(config.fbPageAccessToken)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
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

    async sendText(psid, text) {
      for (const part of splitText(text)) await send(psid, { text: part });
    },

    /** @param {{liveUrl?: string|null}} [opts] liveUrl — одоогийн төлвөөр зурсан зураг (/api/seatmap); болохгүй бол статик файл */
    async sendPhotos(psid, set, { liveUrl } = {}) {
      const files = PHOTO_SETS[set] || [];
      if (!config.publicBaseUrl) { console.warn('PUBLIC_BASE_URL тохируулаагүй тул зураг илгээхгүй'); return; }
      if (liveUrl) {
        try {
          await send(psid, { attachment: { type: 'image', payload: { url: liveUrl } } });
          return;
        } catch (err) {
          console.error(`[messenger] ${set} зургийг одоогийн төлвөөр илгээж чадсангүй, хуучин зургийг илгээнэ:`, err.message);
        }
      }
      for (const f of files) {
        // ?v= — зургийг шинэчлэхэд Facebook хуучин хувилбарыг cache-ээс явуулахгүй
        await send(psid, {
          attachment: { type: 'image', payload: { url: `${config.publicBaseUrl}/images/${f}?v=${config.assetVersion}` } },
        });
      }
    },

    /** Хэрэглэгчийн Facebook нэр (менежерт мэдэгдэхэд). Олдохгүй бол null. */
    async getUserName(psid) {
      const url = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(psid)}?fields=first_name,last_name&access_token=${encodeURIComponent(config.fbPageAccessToken)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const p = await res.json();
      return [p.first_name, p.last_name].filter(Boolean).join(' ') || null;
    },
  };
}

export { BOT_METADATA };
