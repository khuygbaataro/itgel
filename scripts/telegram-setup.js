// Telegram ботын тохиргоо.
//   npm run telegram -- chat-id   → ботод бичсэн бүлэг/чатын ID-г харуулна (TELEGRAM_CHAT_ID)
//   npm run telegram -- webhook   → админ командын webhook-ийг Vercel рүү холбоно
//   npm run telegram -- test      → тест мэдэгдэл илгээнэ
import { config } from '../src/config.js';
import { sendTelegram } from '../src/telegram.js';

const token = config.telegramBotToken;
if (!token) {
  console.error('TELEGRAM_BOT_TOKEN тохируулаагүй байна (.env файлд бичнэ үү).');
  process.exit(1);
}
const api = async (method, body) => {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return res.json();
};

const cmd = process.argv[2];

if (cmd === 'chat-id') {
  const r = await api('getUpdates');
  if (!r.ok) { console.error(r); process.exit(1); }
  const chats = new Map();
  for (const u of r.result) {
    const c = (u.message || u.my_chat_member || u.channel_post)?.chat;
    if (c) chats.set(c.id, c.title || [c.first_name, c.last_name].filter(Boolean).join(' '));
  }
  if (!chats.size) console.log('Чат олдсонгүй. Ботыг бүлэгт нэмээд бүлэгт /start@<бот_нэр> гэж бичээд дахин ажиллуулна уу.\n(Webhook тохируулсан бол getUpdates ажиллахгүй — эхлээд chat-id-гаа аваарай.)');
  for (const [id, name] of chats) console.log(`TELEGRAM_CHAT_ID=${id}   (${name})`);
} else if (cmd === 'webhook') {
  if (!config.publicBaseUrl || !config.telegramWebhookSecret) {
    console.error('PUBLIC_BASE_URL болон TELEGRAM_WEBHOOK_SECRET тохируулна уу.');
    process.exit(1);
  }
  const url = `${config.publicBaseUrl}/api/telegram`;
  console.log(await api('setWebhook', { url, secret_token: config.telegramWebhookSecret, allowed_updates: ['message'], drop_pending_updates: true }));
  console.log(await api('setMyCommands', {
    commands: [
      { command: 'full', description: 'Ширээг дүүрсэн болгох: /full 7 8' },
      { command: 'free', description: 'Ширээг нээх: /free 7' },
      { command: 'tables', description: 'Дүүрсэн ширээнүүд' },
      { command: 'bookings', description: 'Сүүлийн захиалгын хүсэлтүүд' },
    ],
  }));
} else if (cmd === 'test') {
  console.log(await sendTelegram('✅ Ганган Өвөл чатбот Telegram-тай холбогдлоо.') ? 'Илгээлээ' : 'Илгээж чадсангүй');
} else {
  console.log('Хэрэглээ: npm run telegram -- chat-id | webhook | test');
}
