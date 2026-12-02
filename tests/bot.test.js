import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.FB_VERIFY_TOKEN = 'verify-me';
process.env.FB_APP_ID = '111';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;
process.env.AVAILABILITY_URL = 'off'; // тестэд вэбсайт руу хандахгүй

const { verifySignature } = await import('../src/signature.js');
const { splitText } = await import('../src/messenger.js');
const { buildInstructions } = await import('../src/prompt.js');
const { generateReply } = await import('../src/ai.js');
const { handleMessagingEvent, PAYLOADS } = await import('../src/bot.js');
const store = await import('../src/store.js');
const { GET, POST } = await import('../api/webhook.js');

function fakeMessenger() {
  const log = [];
  return {
    log,
    texts: () => log.filter((x) => x.type === 'text').map((x) => x.text),
    async senderAction() {},
    async sendText(psid, text) { log.push({ type: 'text', psid, text }); },
    async sendPhotos(psid, set) { log.push({ type: 'photos', psid, set }); },
    async getUserName() { return 'Бат Болд'; },
  };
}
function fakeNotify(ok = true) {
  const sent = [];
  const fn = async (text) => { sent.push(text); return ok; };
  fn.sent = sent;
  return fn;
}
/** AI-г дуурайна: өгсөн хэрэгслүүдийг дуудаад, үр дүнг нь буцаана */
function scriptedReply(calls, text = 'ok') {
  const r = async (history, { executeTool, availability }) => {
    r.history = history;
    r.availability = availability;
    r.outputs = [];
    for (const [name, args] of calls) r.outputs.push(await executeTool(name, args));
    return { text: typeof text === 'function' ? text(r.outputs) : text };
  };
  return r;
}
const userMsg = (psid, text, mid = crypto.randomUUID()) => ({ sender: { id: psid }, recipient: { id: 'page' }, message: { mid, text } });

// ---------- Туслах функцууд ----------

test('гарын үсэг шалгах', () => {
  const body = '{"object":"page"}';
  const sig = 'sha256=' + crypto.createHmac('sha256', 'secret').update(body).digest('hex');
  assert.equal(verifySignature(body, sig, 'secret'), true);
  assert.equal(verifySignature(body, sig, 'wrong'), false);
  assert.equal(verifySignature(body, null, 'secret'), false);
  assert.equal(verifySignature(body, 'sha256=abcd', 'secret'), false);
  assert.equal(verifySignature(body, 'sha256=zz', 'secret'), false);
});

test('урт текстийг 2000 тэмдэгтээр хуваах', () => {
  const text = Array.from({ length: 300 }, (_, i) => `Өгүүлбэр ${i}.`).join(' ');
  const parts = splitText(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 2000));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text);
  assert.ok(splitText('а'.repeat(4500)).every((p) => p.length <= 2000)); // зайгүй урт текст
  assert.deepEqual(splitText('богино'), ['богино']);
});

test('system prompt: мэдээлэл, дүүрсэн ширээ, үлдсэн хоног', () => {
  const p = buildInstructions(new Date('2026-11-30T10:00:00+08:00'), { fullTables: [7, 22] });
  assert.match(p, /440,000₮/);
  assert.match(p, /Бооёэ \(Ариунболд\)/);
  assert.match(p, /25 хоног үлдлээ/);
  assert.match(p, /Одоогоор дүүрсэн ширээ: №07, №22/);
  assert.match(p, /37–48 → 4 ширээ/);
  assert.match(buildInstructions(new Date('2026-12-26T10:00:00+08:00')), /шинэ захиалга авахгүй/);
});

test('webhook GET баталгаажуулалт', async () => {
  const ok = GET(new Request('https://x/api/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42'));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '42');
  const bad = GET(new Request('https://x/api/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42'));
  assert.equal(bad.status, 403);
});

test('webhook POST: object page биш бол 404, буруу JSON 400', async () => {
  assert.equal((await POST(new Request('https://x', { method: 'POST', body: '{"object":"user"}' }))).status, 404);
  assert.equal((await POST(new Request('https://x', { method: 'POST', body: 'nope' }))).status, 400);
});

test('generateReply: хэрэгсэл гүйцэтгээд үр дүнг AI руу буцаана', async () => {
  const calls = [];
  const openai = {
    responses: {
      async create(req) {
        calls.push(req);
        if (calls.length === 1) {
          return { id: 'r1', output_text: '', output: [{ type: 'function_call', name: 'check_booking', arguments: '{"tables":[12],"people":8}', call_id: 'c1' }] };
        }
        return { id: 'r2', output_text: 'Нийт 3,520,000₮ болно.', output: [{ type: 'message' }] };
      },
    },
  };
  const executed = [];
  const r = await generateReply([{ role: 'user', content: '12, 8 хүн' }], {
    openai, fullTables: [7], executeTool: async (n, a) => { executed.push([n, a]); return 'OK: 3,520,000₮'; },
  });
  assert.equal(r.text, 'Нийт 3,520,000₮ болно.');
  assert.deepEqual(executed, [['check_booking', { tables: [12], people: 8 }]]);
  assert.equal(calls[1].previous_response_id, 'r1');
  assert.deepEqual(calls[1].input, [{ type: 'function_call_output', call_id: 'c1', output: 'OK: 3,520,000₮' }]);
  assert.match(calls[0].instructions, /№07/);
});

test('generateReply: хэрэгсэл алдаа шидвэл унахгүй, хязгааргүй давталтгүй', async () => {
  let n = 0;
  const openai = { responses: { async create() { n++; return { id: `r${n}`, output_text: '', output: [{ type: 'function_call', name: 'check_booking', arguments: 'not json', call_id: `c${n}` }] }; } } };
  const r = await generateReply([{ role: 'user', content: 'x' }], { openai, executeTool: async () => { throw new Error('boom'); } });
  assert.equal(r.text, '');
  assert.ok(n <= 7, `${n} удаа дуудсан`);
});

// ---------- Ботын урсгал ----------

test('Эхлэх товч → нэг богино мэндчилгээ, дараагийн хариултад контекст үлдэнэ', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent({ sender: { id: 'u-start' }, timestamp: 9, postback: { payload: PAYLOADS.GET_STARTED } }, { messenger: m });
  assert.deepEqual(m.texts(), ['Сайн байна уу 😊 Ганган Өвөл шинэ жилийн цэнгүүнд оролцох уу?']);
  const reply = scriptedReply([]);
  await handleMessagingEvent(userMsg('u-start', 'тийм'), { messenger: m, reply });
  assert.match(reply.history.at(-2).content, /оролцох уу/);
  assert.equal(reply.availability.source, 'manual'); // сайт унтраалттай → /full жагсаалт
  assert.deepEqual(reply.availability.full, [7, 8, 9, 16, 22, 23, 24]);
});

test('вэбсайтын ширээний төлвөөр захиалга шалгана (хэсэгчлэн сул ширээ)', async () => {
  const m = fakeMessenger();
  const availability = async () => ({ source: 'live', fetchedAt: Date.now(), full: [7, 3], seatsLeft: { 17: 5 } });
  const reply = scriptedReply([
    ['check_booking', { tables: [3], people: 4 }],
    ['check_booking', { tables: [17], people: 6 }],
    ['check_booking', { tables: [17], people: 5 }],
  ]);
  await handleMessagingEvent(userMsg('u-live', 'сул ширээ байна уу'), { messenger: m, reply, notify: fakeNotify(), availability });
  assert.equal(reply.availability.source, 'live');
  assert.match(reply.outputs[0], /АЛДАА: №03 ширээ дүүрсэн/);
  assert.match(reply.outputs[1], /АЛДАА: №17-д 5 сул суудал л үлдсэн/);
  assert.match(reply.outputs[2], /^OK: №17, A бүс, 5 хүн/);
});

test('ширээний зураг: текстийн дараа зураг', async () => {
  const m = fakeMessenger();
  const reply = scriptedReply([['send_photos', { set: 'seatmap' }], ['send_photos', { set: 'seatmap' }], ['send_photos', { set: 'hack' }]], 'Энэ зурагнаас сонгоорой 😊');
  await handleMessagingEvent(userMsg('u-map', 'захиалъя'), { messenger: m, reply });
  assert.deepEqual(m.log.map((x) => x.type + ':' + (x.set || x.text)), ['text:Энэ зурагнаас сонгоорой 😊', 'photos:seatmap']);
});

test('захиалга: шалгаад бүртгэж Telegram руу мэдэгдэнэ', async () => {
  const m = fakeMessenger();
  const notify = fakeNotify(true);
  const reply = scriptedReply([
    ['check_booking', { tables: [12], people: 8 }],
    ['submit_booking_request', { tables: [12], people: 8, phone: '9911-2233' }],
  ], (o) => `Баярлалаа! ${o[1].match(/#GU-\w+/)[0]}`);
  await handleMessagingEvent(userMsg('u-book', 'тийм зөв'), { messenger: m, reply, notify });

  assert.match(reply.outputs[0], /^OK: №12, A бүс, 8 хүн × 440,000₮ = нийт 3,520,000₮/);
  assert.match(reply.outputs[1], /^БҮРТГЭГДЛЭЭ #GU-/);
  assert.equal(notify.sent.length, 1);
  assert.match(notify.sent[0], /№12/);
  assert.match(notify.sent[0], /99112233/);
  assert.match(notify.sent[0], /Бат Болд/);
  assert.match(notify.sent[0], /3,520,000₮/);

  const [saved] = await store.getRecentBookings(1);
  assert.equal(saved.phone, '99112233');
  assert.equal(saved.notified, true);
  assert.match(m.texts()[0], /Баярлалаа! #GU-/);

  // Ижил хүсэлтийг давхар бүртгэхгүй
  const again = scriptedReply([['submit_booking_request', { tables: [12], people: 8, phone: '99112233' }]]);
  await handleMessagingEvent(userMsg('u-book', 'дахиад'), { messenger: m, reply: again, notify });
  assert.match(again.outputs[0], /аль хэдийн бүртгэгдсэн/);
  assert.equal(notify.sent.length, 1);

  // Өөр хэрэглэгч ижил ширээ авбал менежерт анхааруулна
  const other = scriptedReply([['submit_booking_request', { tables: [12], people: 2, phone: '88112233' }]]);
  await handleMessagingEvent(userMsg('u-book2', 'тийм'), { messenger: m, reply: other, notify });
  assert.match(notify.sent[1], /өмнө нь чатаар хүсэлт ирсэн/);
  assert.match(notify.sent[1], /№12: 1 хүсэлт, нийт 8 хүн/);
});

test('захиалга: буруу утас, дүүрсэн ширээ, буруу хүний тоо → бүртгэхгүй', async () => {
  const m = fakeMessenger();
  const notify = fakeNotify(true);
  const reply = scriptedReply([
    ['submit_booking_request', { tables: [12], people: 8, phone: '1234' }],
    ['submit_booking_request', { tables: [7], people: 4, phone: '99112233' }],
    ['submit_booking_request', { tables: [12], people: 15, phone: '99112233' }],
    ['check_booking', { tables: [20, 21], people: 15 }],
  ]);
  await handleMessagingEvent(userMsg('u-bad', 'x'), { messenger: m, reply, notify });
  assert.match(reply.outputs[0], /АЛДАА: Утасны дугаар/);
  assert.match(reply.outputs[1], /АЛДАА: №07 ширээ дүүрсэн/);
  assert.match(reply.outputs[2], /АЛДАА: 15 хүнд яг 2 ширээ/);
  assert.match(reply.outputs[3], /АЛДАА: .*нэг бүсэд/);
  assert.equal(notify.sent.length, 0);
});

test('захиалга: Telegram унавал хадгалагдаж, хэрэглэгчийг залгахыг хүснэ', async () => {
  const m = fakeMessenger();
  const reply = scriptedReply([['submit_booking_request', { tables: [33], people: 2, phone: '95112233' }]]);
  await handleMessagingEvent(userMsg('u-tgdown', 'тийм'), { messenger: m, reply, notify: fakeNotify(false) });
  assert.match(reply.outputs[0], /мэдэгдэл очсонгүй.*8511-1381/);
  const [saved] = await store.getRecentBookings(1);
  assert.equal(saved.phone, '95112233');
  assert.equal(saved.notified, false);
});

test('захиалга: өдөрт 5-аас олон хүсэлт илгээхгүй', async () => {
  const m = fakeMessenger();
  const notify = fakeNotify(true);
  const outs = [];
  for (let i = 0; i < 7; i++) {
    const r = scriptedReply([['submit_booking_request', { tables: [30], people: 2 + i, phone: '99001122' }]]);
    await handleMessagingEvent(userMsg('u-spam', `x${i}`), { messenger: m, reply: r, notify });
    outs.push(r.outputs[0]);
  }
  assert.equal(outs.filter((o) => o.startsWith('БҮРТГЭГДЛЭЭ')).length, 5);
  assert.match(outs[5], /хэт олон/);
  assert.equal(notify.sent.length, 5);
});

test('AI менежерт шилжүүлбэл бот чимээгүй болж, Telegram-д мэдэгдэнэ', async () => {
  const m = fakeMessenger();
  const notify = fakeNotify(true);
  const reply = scriptedReply([['handoff_to_operator', { reason: 'буцаалт' }]], '');
  await handleMessagingEvent(userMsg('u-hand', 'мөнгөө буцааж авмаар байна'), { messenger: m, reply, notify });
  assert.equal(await store.isPaused('u-hand'), true);
  assert.match(m.texts()[0], /менежер/);
  assert.match(notify.sent[0], /Менежер хэрэгтэй/);
  assert.match(notify.sent[0], /буцаалт/);

  let called = false;
  await handleMessagingEvent(userMsg('u-hand', 'сайн уу?'), { messenger: m, reply: async () => { called = true; }, notify });
  assert.equal(called, false, 'paused үед AI дуудахгүй');
  assert.equal(m.log.length, 1);

  await handleMessagingEvent({ sender: { id: 'u-hand' }, timestamp: 5, postback: { payload: PAYLOADS.RESUME_BOT } }, { messenger: m, notify });
  assert.equal(await store.isPaused('u-hand'), false);
});

const botEcho = (psid, text) => ({ sender: { id: 'page' }, recipient: { id: psid }, message: { is_echo: true, mid: crypto.randomUUID(), app_id: 111, metadata: 'itgel-bot', text } });
const agentEcho = (psid, text, mid = crypto.randomUUID()) => ({ sender: { id: 'page' }, recipient: { id: psid }, message: { is_echo: true, mid, app_id: 263902037430900, text } });
const countingReply = () => { const r = async () => { r.n++; return { text: 'бот хариулав' }; }; r.n = 0; return r; };

test('ботын өөрийн echo ботыг зогсоохгүй', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent(botEcho('u-echo', 'bot'), { messenger: m });
  assert.equal(await store.isPaused('u-echo'), false);
  assert.equal(m.log.length, 0);
});

test('ажилтан бичихэд бот юу ч хэлэлгүй чимээгүй болно', async () => {
  const m = fakeMessenger();
  const reply = countingReply();
  await handleMessagingEvent(userMsg('u-ag', 'сайн уу'), { messenger: m, reply });
  assert.equal(reply.n, 1);

  await handleMessagingEvent(agentEcho('u-ag', 'Сайн байна уу, би Сараа байна'), { messenger: m });
  assert.equal(await store.isPaused('u-ag'), true);
  await handleMessagingEvent(agentEcho('u-ag', 'Хэдүүлээ ирэх вэ?'), { messenger: m });
  assert.deepEqual(m.texts(), ['бот хариулав'], 'бот хэрэглэгчид юу ч бичихгүй');

  await handleMessagingEvent(userMsg('u-ag', '8 хүн'), { messenger: m, reply });
  assert.equal(reply.n, 1, 'ажилтан ярьж байхад AI дуудахгүй');
  assert.equal(m.texts().length, 1);

  const h = (await store.getHistory('u-ag')).map((x) => x.content);
  assert.deepEqual(h.slice(-3), ['[Ажилтан] Сайн байна уу, би Сараа байна', '[Ажилтан] Хэдүүлээ ирэх вэ?', '8 хүн']);
});

test('бот ажилтны сүүлчийн мессежээс 10 минутын дараа дахин хариулна', async (t) => {
  const t0 = Date.UTC(2026, 11, 10, 3, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const m = fakeMessenger();
  const reply = countingReply();
  const min = 60_000;

  await handleMessagingEvent(agentEcho('u-slide', 'Сайн байна уу'), { messenger: m });
  t.mock.timers.setTime(t0 + 9 * min);
  await handleMessagingEvent(userMsg('u-slide', 'асуулт 1'), { messenger: m, reply });
  assert.equal(reply.n, 0, '9 минутад чимээгүй');

  await handleMessagingEvent(agentEcho('u-slide', 'За тэгье'), { messenger: m }); // 9 дэх минутад дахин бичлээ
  t.mock.timers.setTime(t0 + 18 * min);
  await handleMessagingEvent(userMsg('u-slide', 'асуулт 2'), { messenger: m, reply });
  assert.equal(reply.n, 0, 'ажилтны сүүлчийн мессежээс 9 мин — чимээгүй');

  t.mock.timers.setTime(t0 + 19 * min + 1000);
  await handleMessagingEvent(userMsg('u-slide', 'асуулт 3'), { messenger: m, reply });
  assert.equal(reply.n, 1, '10 мин өнгөрсний дараа бот хариулна');
  assert.deepEqual(m.texts(), ['бот хариулав'], 'ажилтан орохдоо мэдэгдэл илгээгээгүй');

  // Бот идэвхжсэний дараа ажилтан дахин бичвэл дахин чимээгүй болно
  await handleMessagingEvent(agentEcho('u-slide', 'Би буцаад ирлээ'), { messenger: m });
  assert.equal(await store.isPaused('u-slide'), true);
  assert.deepEqual(m.texts(), ['бот хариулав']);
});

test('давхар ирсэн болон зэрэг ирсэн ажилтны echo бот зогсооно, юу ч илгээхгүй', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent(agentEcho('u-agdup', 'сайн уу', 'mid-ag'), { messenger: m });
  await handleMessagingEvent(agentEcho('u-agdup', 'сайн уу', 'mid-ag'), { messenger: m });
  const h = (await store.getHistory('u-agdup')).filter((x) => x.content === '[Ажилтан] сайн уу');
  assert.ok(h.length <= 1, 'давхар echo түүхэнд давхардахгүй');

  const m2 = fakeMessenger();
  await Promise.all([1, 2, 3].map((i) => handleMessagingEvent(agentEcho('u-agpar', `мессеж ${i}`), { messenger: m2 })));
  assert.deepEqual(m2.texts(), []);
  assert.equal(await store.isPaused('u-agpar'), true);
});

test('бот бодож байх хооронд ажилтан орвол ботын хариулт илгээгдэхгүй', async () => {
  const m = fakeMessenger();
  // Echo нь тусдаа webhook-оор ирнэ: бот түгжээ барьж байх хооронд ажилтан бичнэ
  let echo;
  const reply = async () => {
    echo = handleMessagingEvent(agentEcho('u-agrace', 'Би хариулъя'), { messenger: m });
    await new Promise((r) => setImmediate(r));
    return { text: 'ботын хоцорсон хариулт' };
  };
  await handleMessagingEvent(userMsg('u-agrace', 'үнэ хэд вэ'), { messenger: m, reply });
  await echo;
  assert.ok((await store.getHistory('u-agrace')).some((x) => x.content === '[Ажилтан] Би хариулъя'));
  assert.deepEqual(m.texts(), []);
});

test('захиалга бүртгэгдсэн үед ажилтан орсон ч хэрэглэгч захиалгын дугаараа авна', async () => {
  const m = fakeMessenger();
  const notify = fakeNotify(true);
  const inner = scriptedReply([['submit_booking_request', { tables: [36], people: 4, phone: '99112255' }]], 'ботын текст');
  let echo;
  const reply = async (history, opts) => {
    const out = await inner(history, opts);
    echo = handleMessagingEvent(agentEcho('u-race2', 'Сайн байна уу'), { messenger: m });
    await new Promise((r) => setImmediate(r));
    return out;
  };
  await handleMessagingEvent(userMsg('u-race2', 'тийм'), { messenger: m, reply, notify });
  await echo;
  assert.equal(notify.sent.length, 1);
  assert.equal(m.texts().length, 1);
  assert.match(m.texts()[0], /#GU-/);
  assert.ok(!m.texts().includes('ботын текст'));
});

test('менежер рүү шилжүүлсний дараа ажилтан бичвэл 10 минутын горимд шилжинэ', async (t) => {
  const t0 = Date.UTC(2026, 11, 10, 5, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const m = fakeMessenger();
  const notify = fakeNotify(true);
  await handleMessagingEvent({ sender: { id: 'u-h2' }, timestamp: 1, postback: { payload: PAYLOADS.OPERATOR } }, { messenger: m, notify });
  assert.match(notify.sent[0], /10 минут/);
  t.mock.timers.setTime(t0 + 60 * 60_000);
  assert.equal(await store.isPaused('u-h2'), true, 'ажилтан бичээгүй бол хүлээсээр');

  await handleMessagingEvent(agentEcho('u-h2', 'Сайн байна уу'), { messenger: m });
  assert.equal(m.texts().length, 1, 'зөвхөн менежер рүү шилжүүлсэн текст');
  t.mock.timers.setTime(t0 + 71 * 60_000);
  assert.equal(await store.isPaused('u-h2'), false);
});

test('давхар ирсэн ижил mid-ийг алгасна', async () => {
  const m = fakeMessenger();
  let n = 0;
  const reply = async () => { n++; return { text: 'ok' }; };
  await handleMessagingEvent(userMsg('u-dup', 'hi', 'mid-dup'), { messenger: m, reply });
  await handleMessagingEvent(userMsg('u-dup', 'hi', 'mid-dup'), { messenger: m, reply });
  assert.equal(n, 1);
});

test('нэг хэрэглэгчийн зэрэг ирсэн мессежүүд дарааллаар боловсрогдоно', async () => {
  const m = fakeMessenger();
  const seen = [];
  const reply = async (history) => {
    seen.push(history.map((h) => h.content).join('|'));
    await new Promise((r) => setTimeout(r, 150));
    return { text: `хариу${seen.length}` };
  };
  await Promise.all([
    handleMessagingEvent(userMsg('u-race', '12'), { messenger: m, reply }),
    new Promise((r) => setTimeout(r, 20)).then(() => handleMessagingEvent(userMsg('u-race', '99112233'), { messenger: m, reply })),
  ]);
  assert.deepEqual(seen, ['12', '12|хариу1|99112233']);
});

test('AI алдаа гарвал хэрэглэгчид уучлалт гуйна', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent(userMsg('u-err', 'hi'), { messenger: m, reply: async () => { throw new Error('timeout'); } });
  assert.match(m.texts()[0], /Уучлаарай/);
});

test('захиалга бүртгэгдсэний дараа AI алдаа гарвал хэрэглэгчид баталгаа илгээнэ', async () => {
  const m = fakeMessenger();
  const notify = fakeNotify(true);
  const reply = async (history, { executeTool }) => {
    await executeTool('submit_booking_request', { tables: [36], people: 4, phone: '99887766' });
    throw new Error('OpenAI timeout');
  };
  await handleMessagingEvent(userMsg('u-aifail', 'тийм'), { messenger: m, reply, notify });
  assert.equal(notify.sent.length, 1);
  assert.match(m.texts()[0], /хүсэлтийг хүлээж авлаа \(#GU-\w+\)/);
});

test('Redis бүрэн унавал хэрэглэгчид уучлалт гуйна, унахгүй', async () => {
  const broken = new Proxy({}, { get: () => async () => { throw new Error('redis down'); } });
  const original = store.getStore();
  store.setStore(broken);
  try {
    const m = fakeMessenger();
    await handleMessagingEvent(userMsg('u-redis', 'hi'), { messenger: m, reply: async () => ({ text: 'ok' }) });
    assert.match(m.texts()[0], /Уучлаарай/);
  } finally {
    store.setStore(original);
  }
});

test('"УСТГАХ" гэж бичвэл түүх устаж, AI дуудахгүй', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent(userMsg('u-del', 'сайн уу'), { messenger: m, reply: async () => ({ text: 'ok' }) });
  assert.equal((await store.getHistory('u-del')).length, 2);
  await handleMessagingEvent(userMsg('u-del', ' устгах '), { messenger: m, reply: async () => { throw new Error('AI дуудах ёсгүй'); } });
  assert.deepEqual(await store.getHistory('u-del'), []);
  assert.match(m.texts().at(-1), /устгачихлаа/);
});

test('эвент эхэлсний дараа чатаар захиалга авахгүй', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 25, 10, 1) });
  const notify = fakeNotify(true);
  const reply = scriptedReply([['submit_booking_request', { tables: [35], people: 2, phone: '99112244' }]]);
  await handleMessagingEvent(userMsg('u-late', 'тийм'), { messenger: fakeMessenger(), reply, notify });
  assert.match(reply.outputs[0], /хугацаа дууссан/);
  assert.equal(notify.sent.length, 0);
});

test('онлайн линк хүсвэл линкийг текстээр явуулна', async () => {
  const m = fakeMessenger();
  await handleMessagingEvent(userMsg('u-link', 'онлайнаар'), { messenger: m, reply: scriptedReply([['share_booking_link', {}]], 'За 😊') });
  assert.deepEqual(m.texts(), ['За 😊', 'https://www.itgelevent.mn/events/690fdd48-b2e6-42cc-8ea7-877a2b0c7d78#booking']);
});
