import { config, EVENT } from './config.js';
import { generateReply } from './ai.js';
import { BOT_METADATA } from './messenger.js';
import { appendHistory, deleteUserData, isPaused, markProcessed, pauseBot, resumeBot } from './store.js';

/** Энэ үгийг бичвэл хэрэглэгчийн хадгалсан мэдээлэл устна (public/data-deletion.html-д заасан) */
const DELETE_KEYWORDS = new Set(['УСТГАХ', 'USTGAH', 'DELETE']);
const DELETED_TEXT = 'Таны ярианы мэдээллийг устгачихлаа ✅ Асуух зүйл гарвал хэзээ ч бичээрэй.';

export const PAYLOADS = {
  GET_STARTED: 'GET_STARTED',
  OPERATOR: 'OPERATOR',
  RESUME_BOT: 'RESUME_BOT',
};

const WELCOME = 'Сайн байна уу 😊 Ганган Өвөл шинэ жилийн цэнгүүнд оролцох уу?';
const HANDOFF_TEXT = `За, манай менежер удахгүй танд хариулна 🙏 Яаралтай бол ${EVENT.phones[0]} руу залгаарай.`;
const RESUME_TEXT = 'Сайн байна уу 😊 Юугаар туслах вэ?';
const ERROR_TEXT = `Уучлаарай, түр саатал гарлаа 🙏 Дахиад бичээд үзээрэй, эсвэл ${EVENT.phones[0]} руу залгаарай.`;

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

  // 2) Postback (Эхлэх товч, цэс)
  const payload = evt.postback?.payload;
  if (payload === PAYLOADS.GET_STARTED) {
    await resumeBot(psid);
    await say(psid, messenger, WELCOME, 'Эхлэх');
    return;
  }
  if (payload === PAYLOADS.OPERATOR) {
    await pauseBot(psid);
    await say(psid, messenger, HANDOFF_TEXT);
    return;
  }
  if (payload === PAYLOADS.RESUME_BOT) {
    await resumeBot(psid);
    await say(psid, messenger, RESUME_TEXT);
    return;
  }

  // Мэдээлэл устгах хүсэлт
  if (message?.text && DELETE_KEYWORDS.has(message.text.trim().toUpperCase())) {
    await deleteUserData(psid);
    await messenger.sendText(psid, DELETED_TEXT);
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
    await messenger.sendText(psid, replyText);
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
    await messenger.sendText(psid, EVENT.bookingUrl);
    await appendHistory(psid, [{ role: 'assistant', content: EVENT.bookingUrl }]);
  }
  if (handoffAction) {
    console.log(`[handoff] ${psid}: ${handoffAction.args.reason}`);
    await pauseBot(psid);
  }
}

/** Ботын бэлэн текстийг илгээгээд түүхэнд хадгална */
async function say(psid, messenger, text, userText) {
  await messenger.sendText(psid, text);
  const msgs = userText ? [{ role: 'user', content: userText }] : [];
  await appendHistory(psid, [...msgs, { role: 'assistant', content: text }]);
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
