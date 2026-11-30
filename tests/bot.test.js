import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.FB_VERIFY_TOKEN = 'verify-me';
process.env.FB_APP_ID = '111';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

const { verifySignature } = await import('../src/signature.js');
const { splitText } = await import('../src/messenger.js');
const { buildInstructions } = await import('../src/prompt.js');
const { generateReply } = await import('../src/ai.js');
const { handleMessagingEvent, PAYLOADS } = await import('../src/bot.js');
const { isPaused } = await import('../src/store.js');
const { GET } = await import('../api/webhook.js');

function fakeMessenger() {
  const log = [];
  return {
    log,
    async senderAction() {},
    async sendText(psid, text) { log.push({ type: 'text', psid, text }); },
    async sendPhotos(psid, set) { log.push({ type: 'photos', psid, set }); },
  };
}
const userMsg = (psid, text, mid) => ({ sender: { id: psid }, recipient: { id: 'page' }, message: { mid, text } });

test('гарын үсэг шалгах', () => {
  const body = '{"object":"page"}';
  const sig = 'sha256=' + crypto.createHmac('sha256', 'secret').update(body).digest('hex');
  assert.equal(verifySignature(body, sig, 'secret'), true);
  assert.equal(verifySignature(body, sig, 'wrong'), false);
  assert.equal(verifySignature(body, null, 'secret'), false);
  assert.equal(verifySignature(body, 'sha256=abcd', 'secret'), false);
});

test('урт текстийг 2000 тэмдэгтээр хуваах', () => {
  const text = Array.from({ length: 300 }, (_, i) => `Өгүүлбэр ${i}.`).join(' ');
  const parts = splitText(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 2000));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text);
  assert.deepEqual(splitText('богино'), ['богино']);
});

test('system prompt мэдээллийн сантай, үлдсэн хоног зөв', () => {
  const p = buildInstructions(new Date('2026-11-28T10:00:00+08:00'));
  assert.match(p, /440,000₮/);
  assert.match(p, /Бооёэ \(Ариунболд\)/);
  assert.match(p, /27 хоног үлдлээ/);
});

test('webhook GET баталгаажуулалт', async () => {
  const ok = GET(new Request('https://x/api/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42'));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '42');
  const bad = GET(new Request('https://x/api/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42'));
  assert.equal(bad.status, 403);
});

test('generateReply: хэрэгсэл дуудаад эцсийн текст авна', async () => {
  const calls = [];
  const openai = {
    responses: {
      async create(req) {
        calls.push(req);
        if (calls.length === 1) {
          return { id: 'r1', output_text: '', output: [{ type: 'function_call', name: 'share_booking_link', arguments: '{}', call_id: 'c1' }] };
        }
        return { id: 'r2', output_text: 'Энэ товчоор захиалаарай!', output: [{ type: 'message' }] };
      },
    },
  };
  const r = await generateReply([{ role: 'user', content: 'захиалмаар байна' }], { openai });
  assert.equal(r.text, 'Энэ товчоор захиалаарай!');
  assert.deepEqual(r.actions, [{ name: 'share_booking_link', args: {} }]);
  assert.equal(calls[1].previous_response_id, 'r1');
  assert.equal(calls[1].input[0].call_id, 'c1');
});

test('энгийн асуулт → AI хариулт + захиалгын линк текстээр', async () => {
  const m = fakeMessenger();
  let seenHistory;
  const reply = async (h) => { seenHistory = h; return { text: 'A бүс 440,000₮', actions: [{ name: 'share_booking_link', args: {} }] }; };
  await handleMessagingEvent(userMsg('u1', 'une hed ve', 'm1'), { messenger: m, reply });
  assert.deepEqual(seenHistory, [{ role: 'user', content: 'une hed ve' }]);
  assert.deepEqual(m.log.map((x) => x.text), ['A бүс 440,000₮', 'https://www.itgelevent.mn/events/690fdd48-b2e6-42cc-8ea7-877a2b0c7d78#booking']);

  // Давхар ирсэн ижил mid-ийг алгасна
  await handleMessagingEvent(userMsg('u1', 'une hed ve', 'm1'), { messenger: m, reply });
  assert.equal(m.log.length, 2);
});

test('AI операторт шилжүүлбэл бот чимээгүй болно', async () => {
  const m = fakeMessenger();
  let n = 0;
  const reply = async () => { n++; return { text: '', actions: [{ name: 'handoff_to_operator', args: { reason: 'буцаалт' } }] }; };
  await handleMessagingEvent(userMsg('u2', 'мөнгөө буцааж авмаар байна', 'm2'), { messenger: m, reply });
  assert.equal(await isPaused('u2'), true);
  assert.match(m.log[0].text, /менежер/);

  await handleMessagingEvent(userMsg('u2', 'сайн уу?', 'm3'), { messenger: m, reply });
  assert.equal(n, 1, 'paused үед AI дуудахгүй');
  assert.equal(m.log.length, 1);

  await handleMessagingEvent({ sender: { id: 'u2' }, timestamp: 5, postback: { payload: PAYLOADS.RESUME_BOT } }, { messenger: m, reply });
  assert.equal(await isPaused('u2'), false);
});

test('page-ээс хүн хариулбал (echo) бот түр зогсоно, ботын өөрийн echo-г үл тооно', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent({ sender: { id: 'page' }, recipient: { id: 'u3' }, message: { is_echo: true, app_id: 111, metadata: 'itgel-bot', text: 'bot' } }, { messenger: m });
  assert.equal(await isPaused('u3'), false);
  await handleMessagingEvent({ sender: { id: 'page' }, recipient: { id: 'u3' }, message: { is_echo: true, app_id: 263902037430900, text: 'Сайн байна уу, менежер байна' } }, { messenger: m });
  assert.equal(await isPaused('u3'), true);
});

test('"УСТГАХ" гэж бичвэл түүх устаж, AI дуудахгүй', async () => {
  const { getHistory } = await import('../src/store.js');
  const m = fakeMessenger();
  const reply = async () => ({ text: 'ok', actions: [] });
  await handleMessagingEvent(userMsg('u5', 'сайн уу', 'm50'), { messenger: m, reply });
  assert.equal((await getHistory('u5')).length, 2);
  await handleMessagingEvent(userMsg('u5', ' устгах ', 'm51'), { messenger: m, reply: async () => { throw new Error('AI дуудах ёсгүй'); } });
  assert.deepEqual(await getHistory('u5'), []);
  assert.match(m.log.at(-1).text, /устгачихлаа/);
});

test('Эхлэх товч → нэг богино мэндчилгээ, дараагийн хариултад контекст үлдэнэ', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent({ sender: { id: 'u4' }, timestamp: 9, postback: { payload: PAYLOADS.GET_STARTED } }, { messenger: m });
  assert.deepEqual(m.log.map((x) => x.text), ['Сайн байна уу 😊 Ганган Өвөл шинэ жилийн цэнгүүнд оролцох уу?']);

  let seen;
  await handleMessagingEvent(userMsg('u4', 'тийм', 'm40'), { messenger: m, reply: async (h) => { seen = h; return { text: 'ok', actions: [] }; } });
  assert.equal(seen.at(-2).role, 'assistant');
  assert.match(seen.at(-2).content, /оролцох уу/);
});
