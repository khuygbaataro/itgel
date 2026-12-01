import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;
process.env.AVAILABILITY_URL = 'https://site.test/events/ev-1';

const {
  parseLayout, bookableMax, computeAvailability, occupancyUrl, getAvailability, clearAvailabilityCache, formatRanges, describeAvailability,
} = await import('../src/availability.js');
const { validateBooking } = await import('../src/booking.js');
const { buildInstructions } = await import('../src/prompt.js');
const store = await import('../src/store.js');

const idOf = (t) => `00000000-0000-4000-8000-${String(t).padStart(12, '0')}`;

/** Сайтын эвентийн хуудас: Next.js өгөгдөл script дотор escape-тэй JSON байдаг */
function pageHtml({ count = 40, priceA = 440000 } = {}) {
  const tables = [];
  for (let t = 1; t <= count; t++) {
    const zone = t <= 20 ? 'A' : 'B';
    tables.push({ id: idOf(t), label: String(t).padStart(2, '0'), zone, x: 1, y: 2, minGuests: 2, seats: 10, capacity: 12, seatPrice: zone === 'A' ? priceA : 400000 });
  }
  const payload = JSON.stringify(JSON.stringify({ tables, initialOccupancy: {} })).slice(1, -1); // "..." → \"...\"
  return `<html><body><script>self.__next_f.push([1,"${payload}"])</script></body></html>`;
}

/** /api/table-bookings хариу. booked: { [ширээ]: тоо | 'whole' } */
function occupancyJson(booked = {}) {
  const occupancy = {};
  for (const [t, v] of Object.entries(booked)) occupancy[idOf(Number(t))] = v === 'whole' ? { booked: 12, whole: true } : { booked: v, whole: false };
  return JSON.stringify({ occupancy });
}

// Сайтын 2026.12.01-ний бодит төлөв
const BOOKED = { 7: 10, 8: 10, 9: 10, 16: 10, 17: 5, 22: 10, 23: 10, 24: 10, 25: 7, 26: 8, 27: 7 };

function fakeSite({ page = pageHtml(), occ = occupancyJson(BOOKED), pageStatus = 200, occStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/api/table-bookings')) return new Response(occ, { status: occStatus });
    return new Response(page, { status: pageStatus });
  };
  return { fetchImpl, calls };
}

beforeEach(() => clearAvailabilityCache());

test('эвентийн хуудаснаас 40 ширээний бүтэц унших', () => {
  const layout = parseLayout(pageHtml());
  assert.equal(layout.length, 40);
  assert.deepEqual(layout[16], { table: 17, id: idOf(17), zone: 'A', minGuests: 2, seats: 10, capacity: 12, seatPrice: 440000 });
  assert.throws(() => parseLayout(pageHtml({ count: 30 })), /30\/40/);
  assert.throws(() => parseLayout('<html>шинэ дизайн</html>'), /0\/40/);
});

test('сул суудлын дүрэм сайтын bookableRange-тэй ижил', () => {
  const t = { seats: 10, capacity: 12, minGuests: 2 };
  assert.equal(bookableMax(t, undefined), 12); // захиалгагүй → 12 хүртэл
  assert.equal(bookableMax(t, { booked: 0, whole: false }), 12);
  assert.equal(bookableMax(t, { booked: 5, whole: false }), 5);
  assert.equal(bookableMax(t, { booked: 8, whole: false }), 2);
  assert.equal(bookableMax(t, { booked: 9, whole: false }), 0); // 1 суудал → 2 хүнээс захиалах тул дүүрсэн
  assert.equal(bookableMax(t, { booked: 10, whole: false }), 0);
  assert.equal(bookableMax(t, { booked: 12, whole: false }), 0);
  assert.equal(bookableMax(t, { booked: 3, whole: true }), 0); // бүтэн ширээгээр захиалсан
});

test('бүтэц + захиалгаас ботын төлөв, сайтын үнэ зөрвөл анхааруулга', () => {
  const r = computeAvailability(parseLayout(pageHtml()), JSON.parse(occupancyJson(BOOKED)).occupancy);
  assert.deepEqual(r.full, [7, 8, 9, 16, 22, 23, 24]);
  assert.deepEqual(r.seatsLeft, { 17: 5, 25: 3, 26: 2, 27: 3 });
  assert.deepEqual(r.warnings, []);

  const w = computeAvailability(parseLayout(pageHtml({ priceA: 450000 })), { 'zz-unknown': { booked: 2, whole: false } });
  assert.equal(w.warnings.length, 21);
  assert.match(w.warnings[0], /№01: сайтад 450000₮, ботод 440000₮/);
  assert.match(w.warnings.at(-1), /бүтцэд байхгүй 1 ширээний захиалга/);
});

test('API-ийн URL эвентийн хуудаснаас', () => {
  assert.equal(occupancyUrl('https://www.itgelevent.mn/events/690fdd48-b2e6?x=1'), 'https://www.itgelevent.mn/api/table-bookings?event=690fdd48-b2e6');
});

test('getAvailability: сайтаас уншаад /full жагсаалттай нэгтгэнэ', async () => {
  const { fetchImpl, calls } = fakeSite();
  await store.setFullTables([3, 17]);
  try {
    const av = await getAvailability({ fetchImpl, now: 5 });
    assert.equal(av.source, 'live');
    assert.equal(av.fetchedAt, 5);
    assert.deepEqual(av.full, [3, 7, 8, 9, 16, 17, 22, 23, 24]);
    assert.deepEqual(av.seatsLeft, { 25: 3, 26: 2, 27: 3 }); // №17-г /full-ээр хаасан
    assert.deepEqual(av.manual, [3, 17]);
    assert.equal(av.site.tables.length, 40);
    assert.deepEqual(calls.sort(), ['https://site.test/api/table-bookings?event=ev-1', 'https://site.test/events/ev-1']);
  } finally {
    await store.setFullTables([7, 8, 9, 16, 22, 23, 24]);
  }
});

test('санах: захиалга 30 сек, бүтэц 1 цаг', async () => {
  const { fetchImpl, calls } = fakeSite();
  const count = (s) => calls.filter((u) => u.includes(s)).length;
  await getAvailability({ fetchImpl, now: 1_000_000 });
  await getAvailability({ fetchImpl, now: 1_020_000 });
  assert.equal(count('/api/'), 1);
  await getAvailability({ fetchImpl, now: 1_031_000 });
  assert.equal(count('/api/'), 2);
  assert.equal(count('/events/'), 1);
  await getAvailability({ fetchImpl, now: 1_000_000 + 3_601_000 });
  assert.equal(count('/events/'), 2);
});

test('getAvailability: сайт унавал, хариу буруу бол /full жагсаалтаар ажиллана', async () => {
  const cases = [
    fakeSite({ occStatus: 503 }),
    fakeSite({ pageStatus: 500 }),
    fakeSite({ occ: '<html>not json</html>' }),
    fakeSite({ occ: '{"error":"x"}' }),
    fakeSite({ page: '<html></html>' }),
    { fetchImpl: async () => { throw new Error('timeout'); } },
  ];
  for (const { fetchImpl } of cases) {
    clearAvailabilityCache();
    const av = await getAvailability({ fetchImpl });
    assert.equal(av.source, 'manual');
    assert.deepEqual(av.full, [7, 8, 9, 16, 22, 23, 24]);
    assert.deepEqual(av.seatsLeft, {});
    assert.ok(av.error);
  }
});

test('хэсэгчлэн сул ширээнд үлдсэн суудлаас олон хүн захиалахгүй', () => {
  const av = { full: [7], seatsLeft: { 17: 5, 25: 3, 26: 2 } };
  assert.equal(validateBooking({ tables: [17], people: 5 }, av).ok, true);
  assert.match(validateBooking({ tables: [17], people: 6 }, av).error, /№17-д 5 сул суудал л үлдсэн/);
  assert.equal(validateBooking({ tables: [26], people: 2 }, av).ok, true);
  assert.match(validateBooking({ tables: [26], people: 3 }, av).error, /№26-д 2/);
  assert.match(validateBooking({ tables: [7], people: 2 }, av).error, /дүүрсэн/);
  // Олон ширээг зөвхөн огт захиалгагүй ширээнүүдээс (ITGEL-ийн дүрэм)
  assert.equal(validateBooking({ tables: [28, 29], people: 15 }, av).ok, true);
  assert.match(validateBooking({ tables: [25, 28], people: 15 }, av).error, /огт захиалгагүй.*№25/);
  // хуучин хэлбэр (дүүрсэн ширээний массив) ажилласаар байна
  assert.match(validateBooking({ tables: [7], people: 2 }, [7]).error, /дүүрсэн/);
});

test('ширээний жагсаалтыг товчлох', () => {
  assert.equal(formatRanges([5, 1, 2, 3, 10, 12, 13]), '№01–03, №05, №10, №12–13');
  assert.equal(formatRanges([]), '');
});

test('бүс бүрийн төлвийн тайлбар', () => {
  const text = describeAvailability({ full: [7, 8, 9, 16, 22, 23, 24], seatsLeft: { 17: 5, 25: 3, 26: 2, 27: 3 } });
  assert.equal(text, [
    'A бүс: сул №01–06, №10–15, №18–20; хэсэгчлэн сул №17 (5 суудал); дүүрсэн №07–09, №16',
    'B бүс: сул №21, №28–40; хэсэгчлэн сул №25 (3 суудал), №26 (2 суудал), №27 (3 суудал); дүүрсэн №22–24',
  ].join('\n'));
});

test('system prompt: сайтаас уншсан бол одоогийн төлвийг харуулна', () => {
  const live = { source: 'live', fetchedAt: Date.parse('2026-12-01T03:05:00Z'), full: [7], seatsLeft: { 17: 5 } };
  const p = buildInstructions(new Date('2026-12-01T11:00:00+08:00'), { availability: live });
  assert.match(p, /ОДООГИЙН төлөв \(вэбсайтын захиалгын системээс, 11:05-ийн байдлаар\)/);
  assert.match(p, /A бүс: сул №01–06, №08–16, №18–20; хэсэгчлэн сул №17 \(5 суудал\); дүүрсэн №07/);
  assert.doesNotMatch(p, /Одоогоор дүүрсэн ширээ/);

  const manual = buildInstructions(new Date('2026-12-01T11:00:00+08:00'), { availability: { source: 'manual', full: [7, 22], seatsLeft: {} } });
  assert.match(manual, /Одоогоор дүүрсэн ширээ: №07, №22/);
});

test('/api/tables: сайтын түүхий өгөгдөл ба ботын ойлгосон төлөв', async () => {
  const { GET } = await import('../api/tables.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeSite().fetchImpl;
  try {
    const res = await GET(new Request('https://x/api/tables?fresh=1'));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const j = await res.json();
    assert.match(j.source, /^live/);
    assert.equal(j.sources.website.occupancy, 'https://site.test/api/table-bookings?event=ev-1');
    assert.equal(j.sources.chatbotApi, null); // тестэд ITGEL_API_KEY байхгүй
    assert.equal(j.onlineBooking, false);
    assert.equal(j.tables.length, 40);
    assert.deepEqual(j.tables[16], { table: 17, zone: 'A', bot: '5 сул суудал', site: { status: 'partial', seats: 10, capacity: 12, booked: 5, maxGuests: 5 } });
    assert.deepEqual(j.tables[0].site, { status: 'empty', seats: 10, capacity: 12, booked: 0, maxGuests: 12 });
    assert.equal(j.tables[6].bot, 'дүүрсэн');
    assert.equal(j.tables[6].manualFull, true);
    assert.match(j.botPrompt[0], /ОДООГИЙН төлөв/);
    assert.equal(j.warnings, undefined);

    clearAvailabilityCache();
    globalThis.fetch = fakeSite({ occStatus: 503 }).fetchImpl;
    const down = await (await GET(new Request('https://x/api/tables'))).json();
    assert.match(down.source, /^manual/);
    assert.match(down.error, /503/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
