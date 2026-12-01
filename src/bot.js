import { config, EVENT } from './config.js';
import { generateReply } from './ai.js';
import { BOT_METADATA } from './messenger.js';
import { sendTelegram } from './telegram.js';
import { clearAvailabilityCache, getAvailability } from './availability.js';
import { getItgelClient, ItgelError } from './itgel.js';
import { seatmapUrl } from './seatmap.js';
import {
  escapeHtml, formatBookingNotification, formatMoney, formatOnlineBookingNotification, newBookingId, normalizePhone, pad,
  splitGuests, validateBooking,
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

/**
 * @param {{messenger: any, reply?: typeof generateReply, notify?: typeof sendTelegram,
 *   availability?: () => Promise<import('./availability.js').Availability>, itgel?: import('./itgel.js').ItgelClient|null}} deps
 * itgel — ITGEL чатбот API (ITGEL_API_KEY байвал). null бол захиалгыг менежерт (Telegram) дамжуулна.
 */
async function handleUserEvent(psid, evt, {
  messenger, reply = generateReply, notify = sendTelegram, itgel = getItgelClient(),
  availability: loadAvailability = () => getAvailability({ itgel }),
}) {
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
  const after = { photos: new Set(), link: false, handoff: null, bookingId: null, bookingMessages: [] };
  // Захиалгын idempotency_key-ийн үндэс: Messenger-ийн mid (webhook дахин ирэхэд давхар захиалга үүсэхгүй)
  const idempotencyBase = message?.mid || `pb:${psid}:${evt.timestamp || Date.now()}`;
  const executeTool = async (name, args) => {
    switch (name) {
      case 'check_booking': {
        const v = validateBooking(args, availability);
        return v.ok
          ? `OK: ${v.tables.map(pad).join(', ')}, ${v.zone} бүс, ${v.people} хүн × ${formatMoney(v.price)} = нийт ${formatMoney(v.total)}`
          : `АЛДАА: ${v.error}`;
      }
      case 'submit_booking_request': {
        const out = await submitBooking(psid, args, { availability, notify, messenger, itgel, idempotencyBase });
        if (out.bookingId) after.bookingId = out.bookingId;
        if (out.messages) after.bookingMessages.push(...out.messages);
        return out.output;
      }
      case 'check_booking_status':
        return checkBookingStatus(itgel, args.reference);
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

  // Вэбсайтад захиалсан бол төлбөрийн заавар (booking.message) өөрөө код агуулна; хүсэлт бол менежер залгана
  const bookedText = after.bookingMessages.length
    ? 'Баярлалаа! Таны захиалга бүртгэгдлээ 😊'
    : after.bookingId
      ? `Баярлалаа! Таны хүсэлтийг хүлээж авлаа (#${after.bookingId}). Манай менежер удахгүй залгаж баталгаажуулна 😊`
      : '';
  const replyText = result.text || bookedText || (after.handoff != null ? HANDOFF_TEXT : '');
  if (replyText) {
    await messenger.sendText(psid, replyText);
    await appendHistory(psid, [{ role: 'assistant', content: replyText }]);
  }
  // Төлбөрийн заавар (дүн, данс, гүйлгээний утга, хугацаа) — ITGEL-ийн бэлэн текстийг өөрчлөхгүй дамжуулна
  for (const text of after.bookingMessages) {
    await messenger.sendText(psid, text);
    await appendHistory(psid, [{ role: 'assistant', content: text }]);
  }
  // Ширээний зургийг одоогийн төлвөөр зурна (дүүрсэн ширээ саарал); болохгүй бол статик зураг
  for (const set of after.photos) {
    await messenger.sendPhotos(psid, set, set === 'seatmap' ? { liveUrl: seatmapUrl(availability) } : {});
  }
  if (after.link) {
    await messenger.sendText(psid, EVENT.bookingUrl);
    await appendHistory(psid, [{ role: 'assistant', content: EVENT.bookingUrl }]);
  }
  if (after.handoff != null) await handoff(psid, messenger, notify, after.handoff || 'AI шилжүүлсэн');
}

/**
 * Захиалга. ITGEL API холбогдсон бол ширээг вэбсайтын системд шууд захиалж (суудал 30 мин түгжигдэнэ),
 * төлбөрийн зааврыг хэрэглэгчид дамжуулна. API-гүй эсвэл систем унасан бол хүсэлтийг менежерт (Telegram) өгнө.
 * @returns {Promise<{output: string, bookingId?: string, messages?: string[]}>} output — AI-д буцах текст
 */
async function submitBooking(psid, args, { availability, notify, messenger, itgel = null, idempotencyBase, now = Date.now() }) {
  const fail = (output) => ({ output });
  if (now >= EVENT.bookingClosesAt) {
    return fail(`АЛДАА: Чатаар захиалга авах хугацаа дууссан. ${EVENT.phones.join(', ')} руу залгахыг зөвлө.`);
  }
  const v = validateBooking(args, availability);
  if (!v.ok) return fail(`АЛДАА: ${v.error}`);
  const phone = normalizePhone(args.phone);
  if (!phone) return fail('АЛДАА: Утасны дугаар буруу байна. 8 оронтой дугаар (жишээ нь 99112233) асуу.');
  const name = String(args.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (itgel && name.length < 2) return fail('АЛДАА: Захиалагчийн нэр дутуу байна. Ямар нэрээр захиалах вэ гэж асуу.');

  const draft = { tables: v.tables, people: v.people, phone };
  if (!(await claimBookingFingerprint(psid, draft))) {
    return fail(itgel
      ? 'Энэ захиалга дөнгөж сая хийгдсэн, төлбөрийн заавар нь өмнөх мессежид очсон. Дахин бүү захиал — тэр зааврын дагуу шилжүүлэхийг сануул.'
      : 'Энэ хүсэлт аль хэдийн бүртгэгдсэн. Дахин бүү бүртгэ — менежер удахгүй залгана гэж хэл.');
  }
  if (!(await allowBookingAttempt(psid))) {
    await releaseBookingFingerprint(psid, draft);
    return fail(`АЛДАА: Өнөөдөр хэт олон захиалга илгээсэн байна. Менежерийн утас ${EVENT.phones.join(', ')} руу залгахыг зөвлө.`);
  }

  const ctx = { psid, v, phone, name, draft, notify, messenger };
  let apiProblem = null;
  if (itgel) {
    const out = await bookOnline(itgel, availability, idempotencyBase, ctx);
    if (!out.systemError) return out;
    apiProblem = out.systemError;
  }
  return recordRequest(ctx, apiProblem);
}

/**
 * Вэбсайтын системд ширээ бүрийг захиална (13–24 хүн бол 2 захиалга).
 * Систем унасан (503, сүлжээ, түлхүүр буруу) бөгөөд нэг ч захиалга үүсээгүй бол {systemError} буцаана → менежерт дамжуулна.
 */
async function bookOnline(itgel, availability, idempotencyBase, { psid, v, phone, name, draft, notify, messenger }) {
  const done = [];
  let failure = null;
  for (const part of splitGuests(v.tables, v.people, availability?.seatsLeft)) {
    const key = `${idempotencyBase}:${part.table}:${part.guests}`.slice(0, 200);
    const book = (idempotencyKey) => itgel.book({ table: part.table, guests: part.guests, name, phone, idempotencyKey });
    try {
      let b;
      try {
        b = await book(key);
      } catch (err) {
        // Энэ түлхүүрийн хуучин захиалга дууссан (хугацаа нь өнгөрсөн) — шинэ түлхүүрээр дахин
        if (err?.code !== 'INACTIVE') throw err;
        b = await book(`${key}:${Date.now()}`.slice(-200));
      }
      if (!b?.reference || !b?.message) throw new ItgelError('Захиалгын системээс буруу хариу ирлээ.', 'BAD_RESPONSE', 200);
      done.push({ ...b, table: part.table, guests: part.guests });
    } catch (err) {
      failure = err;
      break;
    }
  }
  clearAvailabilityCache({ layout: false }); // дараагийн асуултад шинэ төлөв

  const userFacing = failure instanceof ItgelError && !failure.retryable
    && !['UNAUTHORIZED', 'BAD_RESPONSE', 'JSON', 'CONTENT_TYPE', 'BODY_SIZE'].includes(failure.code)
    && !/^HTTP_/.test(failure.code);
  if (failure) console.error(`[booking] ITGEL API: ${failure.code || ''} ${failure.message}`);

  if (!done.length) {
    await releaseBookingFingerprint(psid, draft).catch(() => {});
    if (!userFacing) return { systemError: `${failure?.code || 'ERROR'}: ${failure?.message}` };
    const hint = {
      TAKEN: 'Ширээний төлөв дөнгөж өөрчлөгдсөн. Үүнийг найрсгаар хэлээд хүний тоонд нь тохирох өөр сул ширээ санал болго.',
      UNAVAILABLE_TABLE: 'Өөр ширээ санал болго.',
      TABLE_NOT_FOUND: 'Ширээний дугаарыг (№01–40) дахин асуу.',
      GUESTS: 'Хүний тоог дахин асуу.',
      VALIDATION: 'Буруу талбарыг хэрэглэгчээс дахин асуу.',
      EVENT_ENDED: `Захиалга авах боломжгүй. ${EVENT.phones.join(', ')} руу залгахыг зөвлө.`,
      NO_ONLINE_BOOKING: `Утсаар (${EVENT.phones.join(', ')}) захиалахыг зөвлө.`,
      EVENT_NOT_FOUND: `Утсаар (${EVENT.phones.join(', ')}) захиалахыг зөвлө.`,
    }[failure.code] || '';
    return { output: `АЛДАА: ${failure.message} ${hint}`.trim() };
  }

  const customerName = await Promise.resolve(messenger.getUserName?.(psid)).catch(() => null);
  const total = done.reduce((s, b) => s + (Number(b.amount) || v.price * b.guests), 0);
  const booking = {
    id: done[0].reference,
    references: done.map((b) => b.reference),
    source: 'website',
    status: 'pending',
    psid,
    tables: done.map((b) => b.table),
    zone: v.zone,
    people: done.reduce((s, b) => s + b.guests, 0),
    price: v.price,
    total,
    phone,
    name,
    customerName: customerName || null,
    heldUntil: done[0].heldUntil || null,
    createdAt: Date.now(),
    notified: false,
  };
  const missed = failure ? v.tables.filter((t) => !booking.tables.includes(t)) : [];
  try {
    await saveBooking(booking);
  } catch (err) {
    console.error(`[booking] ${booking.id} Redis-д хадгалж чадсангүй (вэбсайтад бүртгэгдсэн):`, err);
  }
  let text = formatOnlineBookingNotification(booking, done);
  if (missed.length) text += `\n\n⚠️ ${missed.map(pad).join(', ')} захиалагдсангүй: ${escapeHtml(failure.message)}`;
  if (await notify(text)) await updateBooking(booking.id, { notified: true }).catch(() => {});

  const refs = done.map((b) => `${b.reference} (${pad(b.table)}, ${b.guests} хүн, ${b.amountText || formatMoney(Number(b.amount))})`).join(', ');
  const held = done[0].heldUntilText ? ` Суудал ${done[0].heldUntilText} хүртэл түгжигдсэн.` : '';
  const output = missed.length
    ? `ХАГАС ЗАХИАЛГА: ${refs} вэбсайтад захиалагдлаа.${held} Харин ${missed.map(pad).join(', ')}: ${failure.message} Үүнийг хэрэглэгчид тайлбарлаад үлдсэн ${v.people - booking.people} хүнд өөр ширээ санал болго (шинэ захиалга болно). Төлбөрийн заавар таны текстийн дараа автоматаар очно — дансны мэдээллийг өөрөө бүү бич.`
    : `ЗАХИАЛГА ҮҮСЛЭЭ: ${refs}, вэбсайтын системд бүртгэгдлээ.${held} Төлбөрийн заавар (дүн, данс, гүйлгээний утга, хугацаа, код) таны текстийн дараа тусдаа мессежээр автоматаар очно — үүнийг өөрөө бүү давт, дансны мэдээлэл бүү бич. Чи зөвхөн 1 богино өгүүлбэрээр баярлалаа гээд доорх зааврын дагуу хугацаандаа шилжүүлэхийг сануул.`;
  return { output, bookingId: booking.id, messages: done.map((b) => b.message) };
}

/** Захиалгын хүсэлтийг хадгалж менежерт (Telegram) мэдэгдэнэ — менежер залгаж баталгаажуулна */
async function recordRequest({ psid, v, phone, name, draft, notify, messenger }, apiProblem = null) {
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
    ...(name ? { name } : {}),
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
  if (apiProblem) text += `\n\n⚠️ Вэбсайтын системд автоматаар захиалж чадсангүй (${escapeHtml(apiProblem)}) — сайтын админаас гараар бүртгэнэ үү.`;
  if (!saved) text += '\n\n⚠️ Энэ хүсэлт системд хадгалагдсангүй — энэ мессежийг хадгална уу.';
  const notified = await notify(text);
  if (notified && saved) await updateBooking(booking.id, { notified: true }).catch(() => {});
  if (!notified) console.error(`[booking] ${booking.id} Telegram мэдэгдэл очсонгүй!`);

  if (!saved && !notified) {
    await releaseBookingFingerprint(psid, draft).catch(() => {});
    return { output: `АЛДАА: Системийн алдаагаар хүсэлт бүртгэгдсэнгүй. Уучлалт гуйгаад ${EVENT.phones.join(', ')} руу залгахыг хүс.` };
  }

  const summary = `${booking.tables.map(pad).join(', ')}, ${booking.people} хүн, нийт ${formatMoney(booking.total)}, утас ${phone}`;
  const output = notified
    ? `БҮРТГЭГДЛЭЭ #${booking.id} (${summary}). Менежер удахгүй ${phone} руу залгаж баталгаажуулаад дансны мэдээлэл өгнө гэж хэрэглэгчид хэл.`
    : `БҮРТГЭГДЛЭЭ #${booking.id} (${summary}), гэхдээ менежерт мэдэгдэл очсонгүй. Хэрэглэгчээс ${EVENT.phones[0]} руу залгаж #${booking.id} дугаараа хэлэхийг эелдгээр хүс.`;
  return { output, bookingId: booking.id };
}

/** Захиалгын төлөв (ITGEL API). Нэр, утас буцаагдахгүй. */
async function checkBookingStatus(itgel, reference) {
  const ref = String(reference ?? '').trim().toUpperCase();
  if (!itgel) return `Захиалгын төлөвийг чатаар шалгах боломжгүй. Менежер (${EVENT.phones.join(', ')}) хэлж өгнө.`;
  if (!/^[A-Z0-9-]{4,40}$/.test(ref)) return 'АЛДАА: Захиалгын код буруу байна (жишээ нь ITG07-4321). Кодоо асуу.';
  try {
    const b = await itgel.bookingStatus(ref);
    const held = b.status === 'pending' && b.heldUntil
      ? `, төлөх хугацаа ${new Date(b.heldUntil).toLocaleTimeString('en-GB', { timeZone: 'Asia/Ulaanbaatar', hour: '2-digit', minute: '2-digit' })} хүртэл`
      : '';
    return `${b.reference || ref}: ${b.statusText || b.status} — ширээ №${b.table}, ${b.guests} хүн, ${b.amountText || formatMoney(Number(b.amount))}${held}.`;
  } catch (err) {
    if (err instanceof ItgelError && err.code === 'BOOKING_NOT_FOUND') return `АЛДАА: ${err.message} Кодоо дахин шалгуул.`;
    console.error('[booking] төлөв шалгаж чадсангүй:', err.message);
    return `АЛДАА: Одоогоор төлөв шалгаж чадсангүй. Менежер (${EVENT.phones.join(', ')}) хэлж өгнө.`;
  }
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
