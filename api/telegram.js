import crypto from 'node:crypto';
import { config } from '../src/config.js';
import { sendTelegram } from '../src/telegram.js';
import { formatMoney, pad, escapeHtml } from '../src/booking.js';
import { getFullTables, getRecentBookings, setFullTables } from '../src/store.js';

const HELP = `<b>Ганган Өвөл бот — командууд</b>
/full 7 8 9 — ширээг дүүрсэн болгох (бот санал болгохгүй)
/free 7 — ширээг дахин нээх
/tables — дүүрсэн ширээний жагсаалт
/bookings — сүүлийн 10 захиалгын хүсэлт`;

/** Telegram бүлгээс ирэх админ командууд */
export async function POST(request) {
  // Зөвхөн Telegram (setWebhook-д өгсөн нууц үгтэй) хүсэлтийг хүлээн авна
  const secret = request.headers.get('x-telegram-bot-api-secret-token') || '';
  if (!config.telegramWebhookSecret || !safeEqual(secret, config.telegramWebhookSecret)) {
    return new Response('Forbidden', { status: 403 });
  }

  let update;
  try { update = await request.json(); } catch { return new Response('ok'); }

  try {
    const reply = await handleUpdate(update);
    if (reply) await sendTelegram(reply);
  } catch (err) {
    console.error('[telegram-admin] алдаа:', err);
  }
  // Telegram 200 авахгүй бол дахин дахин илгээдэг тул үргэлж 200
  return new Response('ok');
}

/** @returns {Promise<string|null>} буцааж бичих текст */
export async function handleUpdate(update) {
  const msg = update?.message;
  if (!msg?.text) return null;
  // Зөвхөн тохируулсан бүлгээс ирсэн командыг сонсоно
  if (String(msg.chat?.id) !== String(config.telegramChatId)) return null;

  const [rawCmd, ...args] = msg.text.trim().split(/\s+/);
  const cmd = rawCmd.split('@')[0].toLowerCase();
  const nums = args.flatMap((a) => a.split(',')).map((a) => Number(a.replace(/^№/, ''))).filter((n) => Number.isInteger(n));

  switch (cmd) {
    case '/full': {
      if (!nums.length) return 'Жишээ: /full 7 8 9';
      const list = await setFullTables([...(await getFullTables()), ...nums]);
      return `✅ Дүүрсэн ширээ: ${formatTables(list)}`;
    }
    case '/free': {
      if (!nums.length) return 'Жишээ: /free 7';
      const list = await setFullTables((await getFullTables()).filter((t) => !nums.includes(t)));
      return `✅ ${nums.map(pad).join(', ')} нээгдлээ. Дүүрсэн ширээ: ${formatTables(list)}`;
    }
    case '/tables':
      return `Дүүрсэн ширээ: ${formatTables(await getFullTables())}`;
    case '/bookings': {
      const list = await getRecentBookings(10);
      if (!list.length) return 'Одоогоор чатаар ирсэн захиалгын хүсэлт алга.';
      return ['<b>Сүүлийн хүсэлтүүд</b>', ...list.map((b) =>
        `#${escapeHtml(b.id)} · ${b.tables.map(pad).join(', ')} · ${b.people} хүн · ${formatMoney(b.total)} · ${escapeHtml(b.phone)}${b.notified ? '' : ' ⚠️мэдэгдэл очоогүй'}`,
      )].join('\n');
    }
    case '/start':
    case '/help':
      return HELP;
    default:
      return null;
  }
}

const formatTables = (list) => (list.length ? list.map(pad).join(', ') : 'байхгүй');

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
