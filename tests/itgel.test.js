import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;
delete process.env.ITGEL_API_KEY;
process.env.AVAILABILITY_URL = 'https://site.test/events/ev-1';

const { createItgelClient, ItgelError } = await import('../src/itgel.js');
const { fromChatbotTables, getAvailability, clearAvailabilityCache } = await import('../src/availability.js');
const { buildInstructions } = await import('../src/prompt.js');
const { TOOLS } = await import('../src/ai.js');
const { handleMessagingEvent } = await import('../src/bot.js');
const store = await import('../src/store.js');

// ---------- Туслах ----------

// 2026.12.01-ний бодит төлөв (GET /tables хариутай ижил бүтэц)
const BOOKED = { 7: 10, 8: 10, 9: 10, 16: 10, 17: 5, 22: 10, 23: 10, 24: 10, 25: 7, 26: 8, 27: 7 };
function apiTables(booked = BOOKED) {
  const tables = [];
  for (let t = 1; t <= 40; t++) {
    const zone = t <= 20 ? 'A' : 'B';
    const b = booked[t] || 0;
    const free = 10 - b;
    const status = b === 0 ? 'empty' : free < 2 ? 'full' : 'partial';
    tables.push({
      id: crypto.randomUUID(), label: String(t).padStart(2, '0'), zone, zoneName: `${zone} бүс`,
      seatPrice: zone === 'A' ? 440000 : 400000, seats: 10, capacity: 12, booked: b, freeSeats: Math.max(free, 0), status,
      guests: status === 'full' ? null : { min: 2, max: b === 0 ? 12 : free },
    });
  }
  return { event: { id: 'ev' }, summary: {}, holdMinutes: 30, bank: { bank: 'Банк', account: '123', holder: 'ITGEL' }, tables, message: '…' };
}

const money = (n) => `${n.toLocaleString('en-US')} ₮`;
function bookingFor({ tables, table, guests, name, phone }) {
  const list = (tables?.length ? tables : [table]).map(Number);
  const labels = list.map((x) => String(x).padStart(2, '0'));
  const t = labels.join('+');
  const amount = (list[0] <= 20 ? 440000 : 400000) * guests;
  const reference = `ITG${t}-${String(guests).padStart(4, '0')}`;
  // API хүнийг тэнцүү хуваана (17 → 9 + 8)
  const split = labels.map((label, i) => ({ label, guests: Math.floor(guests / list.length) + (i < guests % list.length ? 1 : 0) }));
  return {
    reference, status: 'pending', table: t, tables: split, guests, amount, amountText: money(amount),
    heldUntil: '2026-12-01T05:35:00Z', heldUntilText: '13:35', holdMinutes: 30,
    transferNote: `Ширээ ${t} ${name} ${phone}`,
    message: `Таны суудал түр түгжигдлээ.\nТөлөх дүн: ${money(amount)}.\n13:35 цагаас өмнө шилжүүлнэ үү.\nЗахиалгын код: ${reference}.`,
  };
}

/** ITGEL API-г дуурайна. book(b) өгвөл түүгээр хариулна. */
function fakeItgel({ book, booked } = {}) {
  const calls = [];
  return {
    calls,
    eventId: 'ev',
    books: () => calls.filter((c) => c[0] === 'book').map((c) => c[1]),
    async tables() { calls.push(['tables']); return apiTables(booked); },
    async book(b) { calls.push(['book', b]); return book ? book(b) : bookingFor(b); },
    async bookingStatus(ref) {
      calls.push(['status', ref]);
      if (ref !== 'ITG17-0004') throw new ItgelError('Ийм кодтой захиалга олдсонгүй.', 'BOOKING_NOT_FOUND', 404);
      return { reference: ref, status: 'pending', statusText: 'Төлбөр хүлээгдэж байна', table: '17', guests: 4, amount: 1760000, amountText: '1,760,000 ₮', heldUntil: '2026-12-01T05:35:00Z' };
    },
  };
}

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
function fakeNotify() {
  const sent = [];
  const fn = async (text) => { sent.push(text); return true; };
  fn.sent = sent;
  return fn;
}
function scriptedReply(calls, text = 'Баярлалаа 😊') {
  const r = async (history, { executeTool, availability }) => {
    r.availability = availability;
    r.outputs = [];
    for (const [name, args] of calls) r.outputs.push(await executeTool(name, args));
    return { text };
  };
  return r;
}
const userMsg = (psid, text, mid = `m_${crypto.randomUUID()}`) => ({ sender: { id: psid }, recipient: { id: 'page' }, message: { mid, text } });

beforeEach(() => clearAvailabilityCache());

// ---------- API клиент ----------

test('клиент: Bearer түлхүүр, POST /bookings-д зөвхөн баримтын талбарууд', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ ok: true, booking: bookingFor({ table: 7, guests: 6, name: 'Бат', phone: '99112233' }) }), { status: 200 });
  };
  const c = createItgelClient({ apiKey: 'k-123', baseUrl: 'https://api.test/chatbot', eventId: 'ev-9', fetchImpl });
  const b = await c.book({ table: 7, guests: 6, name: 'Бат', phone: '99112233', idempotencyKey: 'm_1:7:6' });
  assert.equal(b.reference, 'ITG07-0006');
  assert.equal(seen[0].url, 'https://api.test/chatbot/bookings');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer k-123');
  assert.equal(seen[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0].init.body), { event_id: 'ev-9', table: '7', guests: 6, name: 'Бат', phone: '99112233', idempotency_key: 'm_1:7:6' });

  await c.tables().catch(() => {});
  assert.equal(seen[1].url, 'https://api.test/chatbot/tables?event=ev-9');

  // Олон ширээ: `tables` массив, `table` талбаргүй
  await c.book({ tables: [7, 8], guests: 17, name: 'Бат', phone: '99112233', idempotencyKey: 'm_2:7+8:17' });
  assert.deepEqual(JSON.parse(seen[2].init.body), { event_id: 'ev-9', tables: ['7', '8'], guests: 17, name: 'Бат', phone: '99112233', idempotency_key: 'm_2:7+8:17' });
  await c.book({ tables: [9], guests: 4, name: 'Бат', phone: '99112233', idempotencyKey: 'm_3' });
  assert.deepEqual(JSON.parse(seen[3].init.body), { event_id: 'ev-9', table: '9', guests: 4, name: 'Бат', phone: '99112233', idempotency_key: 'm_3' });
  assert.throws(() => createItgelClient({ apiKey: '' }), /ITGEL_API_KEY/);
});

test('клиент: 503 бол ижил түлхүүрээр 1 удаа дахин, 409 бол дахихгүй', async () => {
  const bodies = [];
  let replies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(init.body);
    const [status, body] = replies.shift();
    return new Response(JSON.stringify(body), { status });
  };
  const c = createItgelClient({ apiKey: 'k', fetchImpl, retryDelayMs: 0 });
  const args = { table: 7, guests: 6, name: 'Бат', phone: '99112233', idempotencyKey: 'm_x' };

  replies = [[503, { error: 'Түр алдаа', code: 'UNAVAILABLE' }], [200, { ok: true, booking: bookingFor(args) }]];
  assert.equal((await c.book(args)).reference, 'ITG07-0006');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]); // ижил idempotency_key

  bodies.length = 0;
  replies = [[409, { error: '№07 ширээ дүүрсэн байна. Өөр ширээ сонгоно уу.', code: 'TAKEN' }]];
  const err = await c.book(args).catch((e) => e);
  assert.ok(err instanceof ItgelError);
  assert.equal(err.code, 'TAKEN');
  assert.equal(err.status, 409);
  assert.equal(err.message, '№07 ширээ дүүрсэн байна. Өөр ширээ сонгоно уу.');
  assert.equal(err.retryable, false);
  assert.equal(bodies.length, 1);

  const net = createItgelClient({ apiKey: 'k', fetchImpl: async () => { throw new TypeError('fetch failed'); }, retryDelayMs: 0 });
  const e2 = await net.book(args).catch((e) => e);
  assert.equal(e2.code, 'NETWORK');
  assert.equal(e2.retryable, true);
});

// ---------- Ширээний төлөв ----------

test('GET /tables хариунаас ботын төлөв (сайтын нийтийн өгөгдөлтэй ижил дүн)', () => {
  const r = fromChatbotTables(apiTables());
  assert.deepEqual(r.full, [7, 8, 9, 16, 22, 23, 24]);
  assert.deepEqual(r.seatsLeft, { 17: 5, 25: 3, 26: 2, 27: 3 });
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.tables[16], { table: 17, zone: 'A', seats: 10, capacity: 12, booked: 5, status: 'partial', maxGuests: 5, seatPrice: 440000 });
  assert.throws(() => fromChatbotTables({ tables: apiTables().tables.slice(0, 30) }), /30\/40/);
  assert.throws(() => fromChatbotTables({ error: 'x' }), /0\/40/);
});

test('getAvailability: чатбот API үндсэн, унавал вэбсайт, хоёулаа унавал анхны жагсаалт', async () => {
  await store.setFullTables([]);
  const itgel = fakeItgel();
  const siteCalls = [];
  const fetchImpl = async (url) => { siteCalls.push(url); throw new Error('сайт унасан'); };

  const av = await getAvailability({ itgel, fetchImpl, now: 1000 });
  assert.equal(av.source, 'live');
  assert.equal(av.site.via, 'chatbot-api');
  assert.deepEqual(av.full, [7, 8, 9, 16, 22, 23, 24]);
  assert.deepEqual(av.seatsLeft, { 17: 5, 25: 3, 26: 2, 27: 3 });
  assert.equal(siteCalls.length, 0);

  // 30 секунд санана
  await getAvailability({ itgel, fetchImpl, now: 20_000 });
  assert.equal(itgel.calls.length, 1);
  await getAvailability({ itgel, fetchImpl, now: 32_000 });
  assert.equal(itgel.calls.length, 2);

  // /full-ээр нэмсэн ширээ нэмэгдэнэ
  await store.setFullTables([3]);
  clearAvailabilityCache();
  assert.deepEqual((await getAvailability({ itgel, fetchImpl })).full, [3, 7, 8, 9, 16, 22, 23, 24]);
  await store.setFullTables([]);

  // API унавал → вэбсайт (энд бас унасан) → анхны дүүрсэн ширээнүүд
  clearAvailabilityCache();
  const broken = { async tables() { throw new ItgelError('Түр алдаа', 'UNAVAILABLE', 503); } };
  const down = await getAvailability({ itgel: broken, fetchImpl });
  assert.equal(down.source, 'manual');
  assert.deepEqual(down.full, [7, 8, 9, 16, 22, 23, 24]);
  assert.ok(siteCalls.length > 0);
});

test('prompt ба хэрэгсэл: нэр асууна, төлбөрийн заавар автоматаар очно', () => {
  const p = buildInstructions(new Date('2026-12-01T11:00:00+08:00'), { onlineBooking: true });
  assert.match(p, /захиалагчийн нэр, утасны дугаар — дөрвийг/);
  assert.match(p, /суудал 30 минут түгжигдэнэ/);
  assert.doesNotMatch(p, /менежер удахгүй залгаж баталгаажуулаад дансны мэдээлэл өгнө гэж хэл/);
  const off = buildInstructions(new Date('2026-12-01T11:00:00+08:00'), { onlineBooking: false });
  assert.match(off, /онлайн захиалгын систем холбогдоогүй/);

  const submit = TOOLS.find((t) => t.name === 'submit_booking_request');
  assert.deepEqual(submit.parameters.required, ['tables', 'people', 'name', 'phone']);
  assert.ok(TOOLS.find((t) => t.name === 'check_booking_status'));
});

// ---------- Ботын захиалгын урсгал ----------

test('захиалга вэбсайтад бүртгэгдэж, төлбөрийн заавар хэрэглэгчид очно', async () => {
  const itgel = fakeItgel();
  const m = fakeMessenger();
  const notify = fakeNotify();
  const reply = scriptedReply([['submit_booking_request', { tables: [17], people: 4, name: ' Бат-Эрдэнэ ', phone: '9911-2233' }]]);
  const evt = userMsg('on-1', 'Тийм', 'm_abc');

  await handleMessagingEvent(evt, { messenger: m, reply, notify, itgel });

  assert.deepEqual(itgel.books(), [{ tables: [17], guests: 4, name: 'Бат-Эрдэнэ', phone: '99112233', idempotencyKey: 'm_abc:17:4' }]);
  assert.match(reply.outputs[0], /^ЗАХИАЛГА ҮҮСЛЭЭ: ITG17-0004 \(№17, 4 хүн, 1,760,000 ₮\)/);
  assert.match(reply.outputs[0], /13:35 хүртэл түгжигдсэн/);
  // эхлээд AI-ийн текст, дараа нь ITGEL-ийн бэлэн заавар өөрчлөгдөөгүй
  assert.deepEqual(m.texts(), ['Баярлалаа 😊', bookingFor({ table: 17, guests: 4, name: 'Бат-Эрдэнэ', phone: '99112233' }).message]);
  assert.match(notify.sent[0], /вэбсайтад бүртгэгдлээ/);
  assert.match(notify.sent[0], /ITG17-0004<\/b> · №17 · 4 хүн · 1,760,000 ₮/);
  assert.match(notify.sent[0], /Гүйлгээний утга: «Ширээ 17 Бат-Эрдэнэ 99112233»/);
  assert.match(notify.sent[0], /Нэр: <b>Бат-Эрдэнэ<\/b>/);

  const [saved] = await store.getRecentBookings(1);
  assert.equal(saved.id, 'ITG17-0004');
  assert.equal(saved.source, 'website');
  assert.equal(saved.notified, true);
  assert.equal(saved.total, 1760000);

  // ижил захиалгыг дахин илгээвэл шинэ захиалга хийхгүй
  const again = scriptedReply([['submit_booking_request', { tables: [17], people: 4, name: 'Бат-Эрдэнэ', phone: '99112233' }]]);
  await handleMessagingEvent(userMsg('on-1', 'тийм тийм'), { messenger: m, reply: again, notify, itgel });
  assert.equal(itgel.books().length, 1);
  assert.match(again.outputs[0], /дөнгөж сая хийгдсэн/);
});

test('webhook дахин ирвэл (ижил mid) дахин захиалахгүй', async () => {
  const itgel = fakeItgel();
  const m = fakeMessenger();
  const evt = userMsg('on-2', 'Тийм', 'm_dup');
  const deps = { messenger: m, reply: scriptedReply([['submit_booking_request', { tables: [30], people: 2, name: 'Сараа', phone: '88112233' }]]), notify: fakeNotify(), itgel };
  await handleMessagingEvent(evt, deps);
  await handleMessagingEvent(evt, deps);
  assert.equal(itgel.books().length, 1);
});

test('ширээ дүүрсэн (TAKEN) бол API-ийн текстийг AI-д өгч, өөр ширээгээр дахин захиалж болно', async () => {
  const itgel = fakeItgel({
    book: (b) => {
      if (b.tables[0] === 12) throw new ItgelError('№12 ширээ дүүрсэн байна. Өөр ширээ сонгоно уу.', 'TAKEN', 409);
      return bookingFor(b);
    },
  });
  const m = fakeMessenger();
  const notify = fakeNotify();
  const reply = scriptedReply([
    ['submit_booking_request', { tables: [12], people: 6, name: 'Болд', phone: '99001122' }],
    ['submit_booking_request', { tables: [13], people: 6, name: 'Болд', phone: '99001122' }],
  ]);
  await handleMessagingEvent(userMsg('on-3', 'Тийм'), { messenger: m, reply, notify, itgel });

  assert.equal(reply.outputs[0], 'АЛДАА: №12 ширээ дүүрсэн байна. Өөр ширээ сонгоно уу. Ширээний төлөв дөнгөж өөрчлөгдсөн. Үүнийг найрсгаар хэлээд хүний тоонд нь тохирох өөр сул ширээ санал болго.');
  assert.match(reply.outputs[1], /^ЗАХИАЛГА ҮҮСЛЭЭ: ITG13-0006/);
  assert.equal(notify.sent.length, 1); // алдаа менежерт очихгүй
  assert.equal(m.texts().length, 2);
});

test('захиалгын систем унавал (503) хүсэлтийг менежерт дамжуулна', async () => {
  const itgel = fakeItgel({ book: () => { throw new ItgelError('Түр алдаа', 'UNAVAILABLE', 503); } });
  const m = fakeMessenger();
  const notify = fakeNotify();
  const reply = scriptedReply([['submit_booking_request', { tables: [31], people: 5, name: 'Туяа', phone: '95112233' }]], '');
  await handleMessagingEvent(userMsg('on-4', 'Тийм'), { messenger: m, reply, notify, itgel });

  assert.match(reply.outputs[0], /^БҮРТГЭГДЛЭЭ #GU-\w+ .*Менежер удахгүй 95112233 руу залгаж/);
  assert.match(notify.sent[0], /Шинэ захиалгын хүсэлт/);
  assert.match(notify.sent[0], /Нэр: Туяа/);
  assert.match(notify.sent[0], /Вэбсайтын системд автоматаар захиалж чадсангүй \(UNAVAILABLE: Түр алдаа\)/);
  assert.match(m.texts()[0], /менежер удахгүй залгаж баталгаажуулна/);
});

test('нэргүй бол захиалахгүй; дүүрсэн ширээг API руу явуулахгүй', async () => {
  const itgel = fakeItgel();
  const reply = scriptedReply([
    ['submit_booking_request', { tables: [33], people: 2, name: ' ', phone: '99112233' }],
    ['submit_booking_request', { tables: [7], people: 2, name: 'Бат', phone: '99112233' }],
    ['submit_booking_request', { tables: [26], people: 3, name: 'Бат', phone: '99112233' }],
  ]);
  await handleMessagingEvent(userMsg('on-5', 'Тийм'), { messenger: fakeMessenger(), reply, notify: fakeNotify(), itgel });
  assert.match(reply.outputs[0], /^АЛДАА: Захиалагчийн нэр дутуу/);
  assert.match(reply.outputs[1], /№07 ширээ дүүрсэн/);
  assert.match(reply.outputs[2], /№26-д 2 сул суудал л үлдсэн/);
  assert.equal(itgel.books().length, 0);
  assert.equal(reply.availability.site.via, 'chatbot-api');
});

test('17 хүн 2 ширээ: нэг захиалга, нэг код, нэг заавар', async () => {
  const itgel = fakeItgel();
  const m = fakeMessenger();
  const notify = fakeNotify();
  const reply = scriptedReply([['submit_booking_request', { tables: [36, 35], people: 17, name: 'Ганаа', phone: '99112266' }]]);
  await handleMessagingEvent(userMsg('on-6', 'Тийм', 'm_two'), { messenger: m, reply, notify, itgel });

  assert.deepEqual(itgel.books(), [{ tables: [35, 36], guests: 17, name: 'Ганаа', phone: '99112266', idempotencyKey: 'm_two:35+36:17' }]);
  assert.match(reply.outputs[0], /^ЗАХИАЛГА ҮҮСЛЭЭ: ITG35\+36-0017 \(№35, №36, 17 хүн, 6,800,000 ₮ — №35 — 9 хүн, №36 — 8 хүн\)/);
  assert.equal(m.texts().length, 2);
  assert.match(m.texts()[1], /ITG35\+36-0017/);
  assert.match(notify.sent[0], /ITG35\+36-0017<\/b> · №35, №36 · 17 хүн · 6,800,000 ₮/);
  assert.match(notify.sent[0], /Хуваарилалт: №35 — 9 хүн, №36 — 8 хүн/);
  const [saved] = await store.getRecentBookings(1);
  assert.deepEqual(saved.references, ['ITG35+36-0017']);
  assert.deepEqual(saved.tables, [35, 36]);
  assert.equal(saved.total, 6800000);
});

test('40 хүн 4 ширээ; хэсэгчлэн сул ширээ олон ширээтэй захиалгад орохгүй; API-ийн TABLES алдаа', async () => {
  const itgel = fakeItgel({
    book: (b) => {
      if (b.tables.includes(40)) throw new ItgelError('30 хүнд нэг бүсийн 3 хоосон ширээ хэрэгтэй.', 'TABLES', 400);
      return bookingFor(b);
    },
  });
  const reply = scriptedReply([
    ['submit_booking_request', { tables: [25, 28], people: 15, name: 'Ганаа', phone: '99112277' }],
    ['submit_booking_request', { tables: [38, 39, 40], people: 30, name: 'Ганаа', phone: '99112277' }],
    ['submit_booking_request', { tables: [1, 2, 3, 4], people: 40, name: 'Ганаа', phone: '99112277' }],
  ]);
  await handleMessagingEvent(userMsg('on-7', 'Тийм', 'm_four'), { messenger: fakeMessenger(), reply, notify: fakeNotify(), itgel });

  assert.match(reply.outputs[0], /^АЛДАА: Олон ширээ авахад бүх ширээ огт захиалгагүй.*№25/);
  assert.match(reply.outputs[1], /^АЛДАА: 30 хүнд нэг бүсийн 3 хоосон ширээ хэрэгтэй\. Ширээний тоо эсвэл бүс/);
  assert.match(reply.outputs[2], /^ЗАХИАЛГА ҮҮСЛЭЭ: ITG01\+02\+03\+04-0040 .*№01 — 10 хүн, №02 — 10 хүн, №03 — 10 хүн, №04 — 10 хүн/);
  assert.deepEqual(itgel.books().map((b) => b.tables), [[38, 39, 40], [1, 2, 3, 4]]);
});

test('захиалгын төлөв шалгах', async () => {
  const itgel = fakeItgel();
  const reply = scriptedReply([
    ['check_booking_status', { reference: 'itg17-0004' }],
    ['check_booking_status', { reference: 'ITG99-9999' }],
    ['check_booking_status', { reference: 'юу' }],
    ['check_booking_status', { reference: 'itg35+36-0017' }],
  ]);
  await handleMessagingEvent(userMsg('on-8', 'захиалга маань?'), { messenger: fakeMessenger(), reply, notify: fakeNotify(), itgel });
  assert.equal(reply.outputs[0], 'ITG17-0004: Төлбөр хүлээгдэж байна — ширээ №17, 4 хүн, 1,760,000 ₮, төлөх хугацаа 13:35 хүртэл.');
  assert.match(reply.outputs[1], /^АЛДАА: Ийм кодтой захиалга олдсонгүй/);
  assert.match(reply.outputs[2], /^АЛДАА: Захиалгын код буруу/);
  assert.equal(itgel.calls.at(-1)[1], 'ITG35+36-0017'); // "+" тэмдэгтэй код API руу очно
});
