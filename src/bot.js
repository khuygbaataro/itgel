import { config, EVENT } from './config.js';
import { generateReply } from './ai.js';
import { BOT_METADATA } from './messenger.js';
import { appendHistory, getHistory, isPaused, markProcessed, pauseBot, resumeBot } from './store.js';

export const PAYLOADS = {
  GET_STARTED: 'GET_STARTED',
  OPERATOR: 'OPERATOR',
  RESUME_BOT: 'RESUME_BOT',
};

export const MAIN_QUICK_REPLIES = [
  { content_type: 'text', title: '💰 Үнэ', payload: 'ASK' },
  { content_type: 'text', title: '🎤 Уран бүтээлчид', payload: 'ASK' },
  { content_type: 'text', title: '🍽 Цэс', payload: 'ASK' },
  { content_type: 'text', title: '🎟 Захиалах', payload: 'ASK' },
  { content_type: 'text', title: '👤 Оператор', payload: PAYLOADS.OPERATOR },
];

const WELCOME = `Сайн байна уу! 🎄✨ Итгэл Entertainment-ийн "Ганган Өвөл" нэгдсэн цэнгүүнд тавтай морил!

📅 2026.12.25, 18:00–23:00
📍 B Event Hall, Хороолол эцэст
💺 A бүс 440,000₮ · B бүс 400,000₮ (хоол, ундаа багтсан)

Танд юугаар туслах вэ?`;

const HANDOFF_TEXT = `Таны хүсэлтийг оператор руу шилжүүллээ 🙏 Манай ажилтан удахгүй танд хариулна. Яаралтай бол ${EVENT.phones.join(', ')} дугаарт залгаарай.`;
const RESUME_TEXT = 'AI туслах дахин идэвхжлээ 🤖 Эвентийн талаар юу ч асуугаарай!';
const ERROR_TEXT = `Уучлаарай, түр алдаа гарлаа 🙏 Дахин бичнэ үү эсвэл ${EVENT.phones.join(', ')} дугаарт залгаарай.`;

/**
 * Webhook-ийн нэг messaging event-ийг боловсруулна.
 * @param {object} evt entry[].messaging[] доторх event
 * @param {{messenger: ReturnType<import('./messenger.js').createMessenger>, reply?: typeof generateReply}} deps
 */
export async function handleMessagingEvent(evt, { messenger, reply = generateReply }) {
  const message = evt.message;

  // 1) Page-ээс илгээсэн мессежийн echo: хүн оператор хариулсан бол ботыг түр зогсооно
  if (message?.is_echo) {
    const fromBot = message.metadata === BOT_METADATA || (config.fbAppId && String(message.app_id) === String(config.fbAppId));
    const psid = evt.recipient?.id;
    if (!fromBot && psid) {
      await pauseBot(psid);
      if (message.text) await appendHistory(psid, [{ role: 'assistant', content: `[Оператор] ${message.text}` }]);
    }
    return;
  }

  const psid = evt.sender?.id;
  if (!psid) return;

  // Facebook заримдаа нэг event-ийг давтан илгээдэг
  const eventId = message?.mid || (evt.postback ? `pb:${psid}:${evt.timestamp}` : null);
  if (eventId && !(await markProcessed(eventId))) return;

  // 2) Postback болон quick reply товчнууд
  const payload = evt.postback?.payload || message?.quick_reply?.payload;
  if (payload === PAYLOADS.GET_STARTED) {
    await resumeBot(psid);
    await messenger.sendPhotos(psid, 'poster');
    await messenger.sendText(psid, WELCOME, MAIN_QUICK_REPLIES);
    return;
  }
  if (payload === PAYLOADS.OPERATOR) {
    await handoff(psid, messenger, HANDOFF_TEXT);
    return;
  }
  if (payload === PAYLOADS.RESUME_BOT) {
    await resumeBot(psid);
    await messenger.sendText(psid, RESUME_TEXT, MAIN_QUICK_REPLIES);
    return;
  }

  // 3) Оператор ярьж байгаа бол бот хөндлөнгөөс оролцохгүй
  if (await isPaused(psid)) {
    const t = describeUserMessage(message, evt);
    if (t) await appendHistory(psid, [{ role: 'user', content: t }]);
    return;
  }

  const text = describeUserMessage(message, evt);
  if (!text) return;

  await messenger.senderAction(psid, 'mark_seen');
  await messenger.senderAction(psid, 'typing_on');

  const history = await appendHistory(psid, [{ role: 'user', content: text }]);

  let result;
  try {
    result = await reply(history);
  } catch (err) {
    console.error('[ai] алдаа:', err);
    await messenger.sendText(psid, ERROR_TEXT);
    return;
  }

  const handoffAction = result.actions.find((a) => a.name === 'handoff_to_operator');
  const replyText = result.text || (handoffAction ? HANDOFF_TEXT : '');

  if (replyText) {
    await messenger.sendText(psid, replyText, handoffAction ? undefined : MAIN_QUICK_REPLIES);
    await appendHistory(psid, [{ role: 'assistant', content: replyText }]);
  }

  const sentPhotoSets = new Set();
  for (const a of result.actions) {
    if (a.name === 'send_photos' && !sentPhotoSets.has(a.args.set)) {
      sentPhotoSets.add(a.args.set);
      await messenger.sendPhotos(psid, a.args.set);
    }
  }
  if (result.actions.some((a) => a.name === 'share_booking_link')) {
    await messenger.sendBookingButtons(psid);
  }
  if (handoffAction) {
    console.log(`[handoff] ${psid}: ${handoffAction.args.reason}`);
    await pauseBot(psid);
  }
}

async function handoff(psid, messenger, text) {
  await pauseBot(psid);
  await messenger.sendText(psid, text);
  await appendHistory(psid, [{ role: 'assistant', content: text }]);
}

/** Текст биш мессежийг (стикер, зураг, дуу) AI-д ойлгомжтой тайлбар болгоно */
function describeUserMessage(message, evt) {
  if (evt.postback) return evt.postback.title || null;
  if (!message) return null;
  if (message.text) return message.text;
  const att = message.attachments?.[0];
  if (!att) return null;
  if (message.sticker_id) return '[Хэрэглэгч стикер илгээв 👍]';
  const kinds = { image: 'зураг', audio: 'дуут мессеж', video: 'видео', file: 'файл', location: 'байршил' };
  return `[Хэрэглэгч ${kinds[att.type] || 'хавсралт'} илгээв — чи үүнийг харж/сонсож чадахгүй, текстээр бичихийг эелдгээр хүс]`;
}
