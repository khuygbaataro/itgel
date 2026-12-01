import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TELEGRAM_BOT_TOKEN = 'TEST_TOKEN';
process.env.TELEGRAM_CHAT_ID = '-100500';
process.env.TELEGRAM_WEBHOOK_SECRET = 'sekret_123';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;
process.env.AVAILABILITY_URL = 'off'; // тестэд вэбсайт руу хандахгүй

// Telegram API-г дуурайна
const sentToTelegram = [];
let telegramStatus = 200;
globalThis.fetch = async (url, opts) => {
  if (String(url).startsWith('https://api.telegram.org/')) {
    sentToTelegram.push({ url: String(url), body: JSON.parse(opts.body) });
    return new Response(telegramStatus === 200 ? '{"ok":true}' : '{"ok":false,"parameters":{"retry_after":0}}', { status: telegramStatus });
  }
  throw new Error(`Гэнэтийн fetch: ${url}`);
};

const { POST, handleUpdate } = await import('../api/telegram.js');
const { sendTelegram } = await import('../src/telegram.js');
const { getFullTables } = await import('../src/store.js');

const update = (text, chatId = -100500) => ({ message: { text, chat: { id: chatId } } });
const req = (body, secret = 'sekret_123') => new Request('https://x/api/telegram', {
  method: 'POST',
  headers: secret ? { 'x-telegram-bot-api-secret-token': secret } : {},
  body: JSON.stringify(body),
});

test('sendTelegram: HTML горимоор зөв чат руу', async () => {
  sentToTelegram.length = 0;
  assert.equal(await sendTelegram('<b>hi</b>'), true);
  assert.equal(sentToTelegram[0].url, 'https://api.telegram.org/botTEST_TOKEN/sendMessage');
  assert.deepEqual(sentToTelegram[0].body, { chat_id: '-100500', text: '<b>hi</b>', parse_mode: 'HTML', disable_web_page_preview: true });
});

test('sendTelegram: 5xx бол дахин оролдоно, 400 бол оролдохгүй', async () => {
  sentToTelegram.length = 0;
  telegramStatus = 500;
  assert.equal(await sendTelegram('x'), false);
  assert.equal(sentToTelegram.length, 3);
  sentToTelegram.length = 0;
  telegramStatus = 400;
  assert.equal(await sendTelegram('x'), false);
  assert.equal(sentToTelegram.length, 1);
  telegramStatus = 200;
});

test('admin webhook: нууц үггүй/буруу бол 403', async () => {
  assert.equal((await POST(req(update('/tables'), null))).status, 403);
  assert.equal((await POST(req(update('/tables'), 'wrong'))).status, 403);
  assert.equal((await POST(req(update('/tables')))).status, 200);
});

test('admin: өөр чатаас ирсэн командыг үл тооно', async () => {
  assert.equal(await handleUpdate(update('/full 1', 12345)), null);
  assert.deepEqual(await getFullTables(), [7, 8, 9, 16, 22, 23, 24]);
});

test('admin: /full, /free, /tables', async () => {
  // /full жагсаалт зөвхөн админы нэмсэн ширээнүүд — сайтаас уншсан төлөв дээр нэмэгдэнэ
  assert.match(await handleUpdate(update('/full 3, №4 99 abc')), /\/full жагсаалт: №03, №04 \(/);
  assert.deepEqual(await getFullTables(), [3, 4]);
  assert.match(await handleUpdate(update('/free@GanganBot 3 7')), /хаслаа: №03, №07\. \/full жагсаалт: №04 /);
  assert.deepEqual(await getFullTables(), [4]);
  // сайт уншигдахгүй (тестэд off) үед: анхны дүүрсэн ширээнүүд + /full
  const tables = await handleUpdate(update('/tables'));
  assert.match(tables, /дүүрсэн №04, №07–09, №16/);
  assert.match(tables, /\/full жагсаалт: №04$/);
  assert.match(await handleUpdate(update('/full')), /Жишээ/);
  assert.match(await handleUpdate(update('/help')), /\/full/);
  assert.equal(await handleUpdate(update('сайн уу')), null);
  assert.equal(await handleUpdate({}), null);
});

test('admin: /bookings хоосон', async () => {
  assert.match(await handleUpdate(update('/bookings')), /алга/);
});
