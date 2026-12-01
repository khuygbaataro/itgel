import { test } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;
process.env.AVAILABILITY_URL = 'off';
process.env.FB_PAGE_ACCESS_TOKEN = 'page-token';

const { config } = await import('../src/config.js');
const { tableStates, seatmapVersion, seatmapUrl, buildSeatmapSvg, renderSeatmapPng, TABLE_POS } = await import('../src/seatmap.js');
const { createMessenger } = await import('../src/messenger.js');
const { handleMessagingEvent } = await import('../src/bot.js');

const live = { source: 'live', fetchedAt: Date.UTC(2026, 11, 1, 5, 3), full: [7, 8, 9, 16, 22, 23, 24, 27], seatsLeft: { 17: 5, 25: 3, 26: 2 } };

test('ширээ бүрийн төлөв: дүүрсэн, хэсэгчлэн сул, сул', () => {
  const s = tableStates(live);
  assert.equal(Object.keys(TABLE_POS).length, 40);
  assert.deepEqual(s[27], { status: 'full', free: 0 });
  assert.deepEqual(s[25], { status: 'partial', free: 3 });
  assert.deepEqual(s[1], { status: 'empty', free: 12 });
  assert.equal(Object.values(s).filter((x) => x.status === 'full').length, 8);
});

test('SVG: саарал ширээ, "N сул" тэмдэг, тайлбарын тоо, цаг', () => {
  const svg = buildSeatmapSvg(live);
  assert.match(svg, /3 сул/);
  assert.match(svg, /5 сул/);
  assert.match(svg, /Сул \(29\)/);
  assert.match(svg, /Хэсэгчлэн сул \(3\)/);
  assert.match(svg, /Захиалагдсан \(8\)/);
  assert.match(svg, /12\.01 13:03-ийн байдлаар/);
  // №27-ийн дугуй саарал
  const [x, y] = TABLE_POS[27];
  assert.ok(svg.includes(`<circle cx="${x}" cy="${y}" r="21" fill="#4a5263"/>`));
  // Сайт уншигдахгүй үед менежерийн жагсаалтаар
  assert.match(buildSeatmapSvg({ source: 'manual', full: [7], seatsLeft: {} }), /менежерийн жагсаалтаар/);
});

test('PNG зурна (фонттой)', async () => {
  const png = await renderSeatmapPng(live);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(png.length > 50000);
});

test('URL-ийн хувилбар төлөв өөрчлөгдөхөд солигдоно', () => {
  const now = Date.UTC(2026, 11, 1, 5, 5);
  assert.equal(seatmapVersion(live, now), seatmapVersion({ ...live }, now + 1000));
  assert.notEqual(seatmapVersion(live, now), seatmapVersion({ ...live, full: [...live.full, 30] }, now));
  assert.notEqual(seatmapVersion(live, now), seatmapVersion({ ...live, seatsLeft: { ...live.seatsLeft, 25: 2 } }, now));
  const prev = config.publicBaseUrl;
  config.publicBaseUrl = 'https://bot.example';
  try {
    assert.match(seatmapUrl(live, now), /^https:\/\/bot\.example\/api\/seatmap\?v=[0-9a-f]{10}-/);
  } finally { config.publicBaseUrl = prev; }
});

test('Messenger: одоогийн зургийг илгээнэ, болохгүй бол хуучин зураг', async () => {
  const prevBase = config.publicBaseUrl;
  const prevFetch = globalThis.fetch;
  config.publicBaseUrl = 'https://bot.example';
  const sent = [];
  let fail = true;
  globalThis.fetch = async (url, init) => {
    const url_ = JSON.parse(init.body).message.attachment.payload.url;
    sent.push(url_);
    if (fail) { fail = false; return new Response('{"error":{"message":"bad image"}}', { status: 400 }); }
    return Response.json({ message_id: 'm' });
  };
  try {
    const m = createMessenger();
    await m.sendPhotos('u1', 'seatmap', { liveUrl: 'https://bot.example/api/seatmap?v=abc' });
    assert.equal(sent.length, 2);
    assert.equal(sent[0], 'https://bot.example/api/seatmap?v=abc');
    assert.match(sent[1], /\/images\/seatmap\.png\?v=/);
    sent.length = 0;
    await m.sendPhotos('u1', 'seatmap', { liveUrl: 'https://bot.example/api/seatmap?v=abc' });
    assert.deepEqual(sent, ['https://bot.example/api/seatmap?v=abc']);
  } finally {
    config.publicBaseUrl = prevBase;
    globalThis.fetch = prevFetch;
  }
});

test('бот ширээний зургийг одоогийн төлвийн URL-аар илгээнэ', async () => {
  const prev = config.publicBaseUrl;
  config.publicBaseUrl = 'https://bot.example';
  const log = [];
  const messenger = {
    async senderAction() {}, async getUserName() { return null; },
    async sendText(psid, text) { log.push({ text }); },
    async sendPhotos(psid, set, opts) { log.push({ set, opts }); },
  };
  const reply = async (h, { executeTool }) => {
    await executeTool('send_photos', { set: 'seatmap' });
    await executeTool('send_photos', { set: 'poster' });
    return { text: 'Энэ зурагнаас сонгоорой' };
  };
  try {
    await handleMessagingEvent(
      { sender: { id: 'seatmap-user' }, recipient: { id: 'page' }, message: { mid: 'm-seat-1', text: 'ширээ' } },
      { messenger, reply, notify: async () => true, itgel: null, availability: async () => live },
    );
    const seat = log.find((x) => x.set === 'seatmap');
    assert.match(seat.opts.liveUrl, /^https:\/\/bot\.example\/api\/seatmap\?v=/);
    assert.equal(seat.opts.liveUrl.includes(seatmapVersion(live).split('-')[0]), true);
    assert.deepEqual(log.find((x) => x.set === 'poster').opts, {});
  } finally { config.publicBaseUrl = prev; }
});
