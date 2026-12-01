import { config, EVENT } from './config.js';
import { generateReply } from './ai.js';
import { BOT_METADATA } from './messenger.js';
import { sendTelegram } from './telegram.js';
import { getAvailability } from './availability.js';
import {
  escapeHtml, formatBookingNotification, formatMoney, newBookingId, normalizePhone, pad, validateBooking,
} from './booking.js';
import {
  acquireUserLock, allowBookingAttempt, appendHistory, claimBookingFingerprint, deleteUserData,
  getTableRequestStats, getUserBookingIds, isPaused, markAgentActive, markProcessed, pauseBot, releaseBookingFingerprint, resumeBot,
  saveBooking, updateBooking,
} from './store.js';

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
/** Page-ийн ажилтан чатад анх бичих үед хэрэглэгчид илгээнэ */
export const AGENT_JOINED_TEXT = 'Манай ажилтан чатанд нэмэгдлээ 🙂';
const ERROR_TEXT = `Уучлаарай, түр саатал гарлаа 🙏 Дахиад бичээд үзээрэй, эсвэл ${EVENT.phones[0]} руу залгаарай.`;

/**
 * Webhook-ийн нэг messaging event-ийг боловсруулна.
 * @param {object} evt entry[].messaging[] доторх event
 * @param {{messenger: ReturnType<import('./messenger.js').createMessenger>, reply?: typeof generateReply, notify?: typeof sendTelegram}} deps
 */
export async function handleMessagingEvent(evt, deps) {
  const message = evt.message;

  // 1) Page-ээс илгээсэн мессежийн echo: ажилтан бичсэн бол бот түр зогсоно
  if (message?.is_echo) {
    await handleAgentEcho(evt, deps).catch((err) => console.error('[bot] ажилтны echo боловсруулж чадсангүй:', err));
    return;
  }

  const psid = evt.sender?.id;
  if (!psid) return;

  // Facebook заримдаа нэг event-ийг давтан илгээдэг
  const eventId = message?.mid || (evt.postback ? `pb:${psid}:${evt.timestamp}` : null);
  if (eventId) {
    const fresh = await markProcessed(eventId).catch((err) => {
      console.error('[store] давхардал шалгаж чадсангүй:', err.message);
      return true; // Redis унасан ч хэрэглэгчид хариулна
    });
    if (!fresh) return;
  }

  // Нэг хэрэглэгчийн мессежүүдийг дарааллаар нь боловсруулна
  let release = async () => {};
  try {
    release = await acquireUserLock(psid);
    await handleUserEvent(psid, evt, deps);
  } catch (err) {
    // Redis, Graph API гэх мэт гэнэтийн алдаа: хэрэглэгчийг хариугүй орхихгүй
    console.error('[bot] алдаа:', err);
    await deps.messenger.sendText(psid, ERROR_TEXT).catch((e) => console.error('[bot] алдааны мессеж илгээж чадсангүй:', e.message));
  } finally {
    await release().catch(() => {});
  }
}

/**
 * Ажилтан Page inbox-оос хэрэглэгчид бичлээ. Бот ажилтны сүүлчийн мессежээс хойш
 * config.agentPauseMinutes минут чимээгүй байна. Анх орж ирэхэд хэрэглэгчид мэдэгдэнэ.
 */
async function handleAgentEcho(evt, { messenger }) {
  const message = evt.message;
  const fromBot = message.metadata === BOT_METADATA || (config.fbAppId && String(message.app_id) === String(config.fbAppId));
  const psid = evt.recipient?.id;
  if (fromBot || !psid) return;
  if (message.mid && !(await markProcessed(message.mid).catch(() => true))) return;

  // Ботыг шууд зогсооно (түгжээ хүлээхгүй) — бот яг одоо хариулт бэлдэж байвал тэр хариулт илгээгдэхгүй
  const joined = await markAgentActive(psid);
  console.log(`[agent] ${psid}: ажилтан ${joined ? 'чатад орлоо' : 'бичлээ'}, бот ${config.agentPauseMinutes} мин чимээгүй`);
  if (joined) {
    await messenger.sendText(psid, AGENT_JOINED_TEXT).catch((err) => console.error('[agent] мэдэгдэл илгээж чадсангүй:', err.message));
  }

  // Ажилтны бичснийг түүхэнд хадгална — бот дахин идэвхжихэд юу ярьсныг мэдэж байна
  const lines = [];
  if (message.text) lines.push({ role: 'assistant', content: `[Ажилтан] ${message.text.slice(0, 2000)}` });
  if (joined) lines.push({ role: 'assistant', content: AGENT_JOINED_TEXT });
  if (!lines.length) return;
  const release = await acquireUserLock(psid, { waitMs: 60000 });
  try {
    await appendHistory(psid, lines);
  } finally {
    await release().catch(() => {});
  }
}

async function handleUserEvent(psid, evt, { messenger, reply = generateReply, notify = sendTelegram, availability: loadAvailability = getAvailability }) {
  const message = evt.message;

  // 2) Postback (Эхлэх товч, цэс)
  const payload = evt.postback?.payload;
  if (payload === PAYLOADS.GET_STARTED) {
    await resumeBot(psid);
    await say(psid, messenger, WELCOME, 'Эхлэх');
    return;
  }
  if (payload === PAYLOADS.OPERATOR) {
    await handoff(psid, messenger, notify, 'Хэрэглэгч цэснээс менежертэй ярихыг хүссэн');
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

  // 3) Менежер ярьж байгаа бол бот хөндлөнгөөс оролцохгүй
  const text = describeUserMessage(message, evt);
  if (await isPaused(psid)) {
    if (text) await appendHistory(psid, [{ role: 'user', content: text.slice(0, 2000) }]);
    return;
  }
  if (!text) return;

  await messenger.senderAction(psid, 'mark_seen');
  await messenger.senderAction(psid, 'typing_on');

  // Вэбсайтаас ширээний одоогийн төлөв (сайт уншигдахгүй бол Telegram-ын /full жагсаалт). Хэзээ ч алдаа шидэхгүй.
  const [history, availability] = await Promise.all([
    appendHistory(psid, [{ role: 'user', content: text.slice(0, 2000) }]),
    loadAvailability(),
  ]);

  // AI-ийн дуудсан хэрэгслүүд: захиалгын хэрэгслийг шууд гүйцэтгэнэ, илгээх зүйлсийг хариултын дараа илгээнэ
  const after = { photos: new Set(), link: false, handoff: null, bookingId: null };
  const executeTool = async (name, args) => {
    switch (name) {
      case 'check_booking': {
        const v = validateBooking(args, availability);
        return v.ok
          ? `OK: ${v.tables.map(pad).join(', ')}, ${v.zone} бүс, ${v.people} хүн × ${formatMoney(v.price)} = нийт ${formatMoney(v.total)}`
          : `АЛДАА: ${v.error}`;
      }
      case 'submit_booking_request': {
        const out = await submitBooking(psid, args, { availability, notify, messenger });
        const id = out.match(/^БҮРТГЭГДЛЭЭ #(GU-\w+)/)?.[1];
        if (id) after.bookingId = id;
        return out;
      }
      case 'send_photos':
        if (['seatmap', 'poster', 'venue'].includes(args.set)) after.photos.add(args.set);
        return 'Зураг таны текстийн дараа илгээгдэнэ.';
      case 'share_booking_link':
        after.link = true;
        return 'Линк таны текстийн дараа тусдаа мессежээр очно. Линкийг текстэд бүү бич.';
      case 'handoff_to_operator':
        after.handoff = String(args.reason || '').slice(0, 300);
        return 'Менежер рүү шилжүүллээ. Хэрэглэгчид менежер удахгүй хариулна гэж нэг өгүүлбэрээр хэл.';
      default:
        return 'Ийм хэрэгсэл байхгүй.';
    }
  };

  let result;
  try {
    result = await reply(history, { executeTool, availability });
  } catch (err) {
    console.error('[ai] алдаа:', err);
    result = { text: '' };
    // Захиалга бүртгэгдсэн бол хэрэглэгчид заавал мэдэгдэнэ (доор), үгүй бол уучлалт гуйна
    if (!after.bookingId) {
      await messenger.sendText(psid, ERROR_TEXT);
      return;
    }
  }

  // Бот бодож байх хооронд ажилтан чатад орсон бол ботын хариултыг илгээхгүй (зөвхөн захиалгын баталгааг)
  if (await isPaused(psid).catch(() => false)) {
    console.log(`[bot] ${psid}: ажилтан чатад орсон тул ботын хариултыг илгээсэнгүй`);
    result = { text: '' };
    after.photos.clear();
    after.link = false;
    after.handoff = null;
  }

  const bookedText = after.bookingId
    ? `Баярлалаа! Таны хүсэлтийг хүлээж авлаа (#${after.bookingId}). Манай менежер удахгүй залгаж баталгаажуулна 😊`
    : '';
  const replyText = result.text || bookedText || (after.handoff != null ? HANDOFF_TEXT : '');
  if (replyText) {
    await messenger.sendText(psid, replyText);
    await appendHistory(psid, [{ role: 'assistant', content: replyText }]);
  }
  for (const set of after.photos) await messenger.sendPhotos(psid, set);
  if (after.link) {
    await messenger.sendText(psid, EVENT.bookingUrl);
    await appendHistory(psid, [{ role: 'assistant', content: EVENT.bookingUrl }]);
  }
  if (after.handoff != null) await handoff(psid, messenger, notify, after.handoff || 'AI шилжүүлсэн');
}

/** Захиалгын хүсэлтийг шалгаж, хадгалж, Telegram руу мэдэгдэнэ. AI-д буцах текст. */
async function submitBooking(psid, args, { availability, notify, messenger, now = Date.now() }) {
  if (now >= EVENT.bookingClosesAt) {
    return `АЛДАА: Чатаар захиалга авах хугацаа дууссан. ${EVENT.phones.join(', ')} руу залгахыг зөвлө.`;
  }
  const v = validateBooking(args, availability);
  if (!v.ok) return `АЛДАА: ${v.error}`;
  const phone = normalizePhone(args.phone);
  if (!phone) return 'АЛДАА: Утасны дугаар буруу байна. 8 оронтой дугаар (жишээ нь 99112233) асуу.';

  const draft = { tables: v.tables, people: v.people, phone };
  if (!(await claimBookingFingerprint(psid, draft))) {
    return 'Энэ хүсэлт аль хэдийн бүртгэгдсэн. Дахин бүү бүртгэ — менежер удахгүй залгана гэж хэл.';
  }
  if (!(await allowBookingAttempt(psid))) {
    await releaseBookingFingerprint(psid, draft);
    return `АЛДАА: Өнөөдөр хэт олон хүсэлт илгээсэн байна. Менежерийн утас ${EVENT.phones.join(', ')} руу залгахыг зөвлө.`;
  }

  const [customerName, tableHistory, userPrevious] = await Promise.all([
    Promise.resolve(messenger.getUserName?.(psid)).catch(() => null),
    getTableRequestStats(v.tables).catch(() => []),
    getUserBookingIds(psid).catch(() => []),
  ]);

  const booking = {
    id: newBookingId(),
    psid,
    tables: v.tables,
    zone: v.zone,
    people: v.people,
    price: v.price,
    total: v.total,
    phone,
    customerName: customerName || null,
    createdAt: Date.now(),
    notified: false,
  };
  // Эхлээд хадгална — Telegram унасан ч алдагдахгүй. Redis унасан ч Telegram-аар мэдэгдэнэ.
  let saved = true;
  try {
    await saveBooking(booking);
  } catch (err) {
    saved = false;
    console.error(`[booking] ${booking.id} Redis-д хадгалж чадсангүй:`, err);
  }

  let text = formatBookingNotification(booking, { tableHistory, userPrevious });
  if (!saved) text += '\n\n⚠️ Энэ хүсэлт системд хадгалагдсангүй — энэ мессежийг хадгална уу.';
  const notified = await notify(text);
  if (notified && saved) await updateBooking(booking.id, { notified: true }).catch(() => {});
  if (!notified) console.error(`[booking] ${booking.id} Telegram мэдэгдэл очсонгүй!`);

  if (!saved && !notified) {
    await releaseBookingFingerprint(psid, draft).catch(() => {});
    return `АЛДАА: Системийн алдаагаар хүсэлт бүртгэгдсэнгүй. Уучлалт гуйгаад ${EVENT.phones.join(', ')} руу залгахыг хүс.`;
  }

  const summary = `${booking.tables.map(pad).join(', ')}, ${booking.people} хүн, нийт ${formatMoney(booking.total)}, утас ${phone}`;
  return notified
    ? `БҮРТГЭГДЛЭЭ #${booking.id} (${summary}). Менежер удахгүй ${phone} руу залгаж баталгаажуулаад дансны мэдээлэл өгнө гэж хэрэглэгчид хэл.`
    : `БҮРТГЭГДЛЭЭ #${booking.id} (${summary}), гэхдээ менежерт мэдэгдэл очсонгүй. Хэрэглэгчээс ${EVENT.phones[0]} руу залгаж #${booking.id} дугаараа хэлэхийг эелдгээр хүс.`;
}

async function handoff(psid, messenger, notify, reason) {
  await pauseBot(psid);
  console.log(`[handoff] ${psid}: ${reason}`);
  const name = await Promise.resolve(messenger.getUserName?.(psid)).catch(() => null);
  await notify(`🙋 <b>Менежер хэрэгтэй</b>\n${name ? `Хэрэглэгч: ${escapeHtml(name)}\n` : ''}Шалтгаан: ${escapeHtml(reason)}\n👉 Page-ийн inbox-оос хариулна уу. Бот таныг бичихийг ${config.operatorPauseHours} цаг хүлээнэ, та бичсэнээс хойш ${config.agentPauseMinutes} минут чимээгүй байна.`);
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
