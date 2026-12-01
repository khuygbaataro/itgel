import { config, TABLES } from './config.js';
import { getFullTables } from './store.js';
import { pad } from './booking.js';

/**
 * Ширээний одоогийн төлөвийг вэбсайтын (itgelevent.mn) захиалгын системээс уншина.
 *
 * Сайт 2 эх сурвалжтай:
 *  1) Ширээний бүтэц — эвентийн хуудасны өгөгдөлд (Next.js):
 *     {"id":"<uuid>","label":"17","zone":"A","minGuests":2,"seats":10,"capacity":12,"seatPrice":440000}
 *     Бараг өөрчлөгддөггүй тул 1 цаг санана.
 *  2) Захиалга — GET /api/table-bookings?event=<id> → {"occupancy":{"<uuid>":{"booked":5,"whole":false}}}
 *     Захиалгагүй ширээ жагсаалтад байхгүй. Хувийн мэдээлэлгүй. 30 секунд санана.
 *
 * Сул суудлын дүрэм нь сайтын өөрийн кодтой (bookableRange) яг ижил:
 *   whole → дүүрсэн; эс бөгөөс сул = booked ? seats − booked : capacity; сул < minGuests бол дүүрсэн.
 *
 * Үүнийг Telegram-ын /full жагсаалттай нэгтгэнэ. Сайт уншигдахгүй бол зөвхөн /full жагсаалт.
 *
 * @typedef {{table: number, id: string, zone: string, minGuests: number, seats: number, capacity: number, seatPrice: number}} SiteTable
 * @typedef {{source: 'live'|'manual', fetchedAt: number|null, full: number[], seatsLeft: Record<number, number>,
 *   manual: number[], site?: {tables: SiteTable[], occupancy: Record<string, {booked: number, whole: boolean}>, warnings: string[]}, error?: string}} Availability
 * full — захиалах боломжгүй ширээнүүд; seatsLeft — хэсэгчлэн захиалагдсан ширээнд үлдсэн суудал (захиалж болох дээд хүн).
 */

const LAYOUT_TTL_MS = 60 * 60 * 1000;
const TABLE_RE = /\{"id":"[0-9a-f-]{36}","label":"\d+"[^{}]*\}/g;

/** Эвентийн хуудасны HTML-ээс 40 ширээний бүтцийг гаргана. Олдохгүй бол алдаа шиднэ. */
export function parseLayout(html) {
  const text = String(html).replace(/\\"/g, '"'); // Next.js өгөгдөл script дотор escape-тэй байдаг
  const byNo = new Map();
  for (const raw of text.match(TABLE_RE) || []) {
    let t;
    try { t = JSON.parse(raw); } catch { continue; }
    const table = Number(t.label);
    if (!Number.isInteger(table) || table < 1 || table > TABLES.count || byNo.has(table)) continue;
    const num = (v, d) => (Number.isFinite(v) ? v : d);
    byNo.set(table, {
      table,
      id: t.id,
      zone: String(t.zone),
      minGuests: num(t.minGuests, TABLES.minPeople),
      seats: num(t.seats, 10),
      capacity: num(t.capacity, TABLES.maxPerTable),
      seatPrice: num(t.seatPrice, 0),
    });
  }
  if (byNo.size !== TABLES.count) {
    throw new Error(`ширээний бүтэц ${byNo.size}/${TABLES.count} л олдлоо — сайтын бүтэц өөрчлөгдсөн байж магадгүй`);
  }
  return [...byNo.values()].sort((a, b) => a.table - b.table);
}

/** Сайтын bookableRange-тэй ижил: захиалж болох дээд хүн, эсвэл 0 (дүүрсэн) */
export function bookableMax(t, occ) {
  if (occ?.whole) return 0;
  const left = occ?.booked ? t.seats - occ.booked : t.capacity;
  return left >= t.minGuests ? left : 0;
}

/** Бүтэц + захиалгаас ботын төлөв гаргана. Ботын үнэ, бүстэй зөрвөл анхааруулга нэмнэ. */
export function computeAvailability(layout, occupancy) {
  const full = [];
  const seatsLeft = {};
  const warnings = [];
  for (const t of layout) {
    const max = bookableMax(t, occupancy[t.id]);
    if (max === 0) full.push(t.table);
    else if (max < t.capacity) seatsLeft[t.table] = max;

    const zone = Object.entries(TABLES.zones).find(([, z]) => t.table >= z.from && t.table <= z.to);
    if (!zone || zone[0] !== t.zone) warnings.push(`${pad(t.table)}: сайтад ${t.zone} бүс, ботод ${zone?.[0] ?? '?'} бүс`);
    else if (t.seatPrice && t.seatPrice !== zone[1].price) warnings.push(`${pad(t.table)}: сайтад ${t.seatPrice}₮, ботод ${zone[1].price}₮`);
  }
  const known = new Set(layout.map((t) => t.id));
  const unknown = Object.keys(occupancy).filter((id) => !known.has(id));
  if (unknown.length) warnings.push(`бүтцэд байхгүй ${unknown.length} ширээний захиалга ирлээ`);
  return { full, seatsLeft, warnings };
}

/** Эвентийн хуудасны URL-аас захиалгын API-ийн URL */
export function occupancyUrl(pageUrl) {
  const u = new URL(pageUrl);
  const eventId = u.pathname.split('/').filter(Boolean).pop();
  return `${u.origin}/api/table-bookings?event=${encodeURIComponent(eventId)}`;
}

let layoutCache = null; // { at, url, data }
let occCache = null; // { at, url, data }

const HEADERS = { 'user-agent': 'itgel-messenger-bot/1.0' };

async function fetchLayout(fetchImpl, url, now) {
  if (layoutCache && layoutCache.url === url && now - layoutCache.at < LAYOUT_TTL_MS) return layoutCache.data;
  const res = await fetchImpl(url, { headers: { ...HEADERS, accept: 'text/html' }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`эвентийн хуудас HTTP ${res.status}`);
  const data = parseLayout(await res.text());
  layoutCache = { at: now, url, data };
  return data;
}

async function fetchOccupancy(fetchImpl, url, now) {
  if (occCache && occCache.url === url && now - occCache.at < config.availabilityCacheSec * 1000) return occCache.data;
  const res = await fetchImpl(url, { headers: { ...HEADERS, accept: 'application/json' }, signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`/api/table-bookings HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  const occ = body?.occupancy;
  if (!occ || typeof occ !== 'object' || Array.isArray(occ)) throw new Error('/api/table-bookings хариунд occupancy алга');
  const data = {};
  for (const [id, v] of Object.entries(occ)) {
    data[id] = { booked: Number(v?.booked) || 0, whole: v?.whole === true };
  }
  occCache = { at: now, url, data };
  return data;
}

/** Сайтаас бүтэц, захиалгыг уншиж ботын төлөв гаргана. Алдаа гарвал шиднэ. */
export async function fetchLiveAvailability({ fetchImpl = globalThis.fetch, now = Date.now(), url = config.availabilityUrl } = {}) {
  // allSettled: нэг нь унасан ч нөгөөг нь дуустал хүлээнэ (ард үлдсэн хүсэлт дараа нь cache-г өөрчлөхгүй)
  const [l, o] = await Promise.allSettled([
    fetchLayout(fetchImpl, url, now),
    fetchOccupancy(fetchImpl, occupancyUrl(url), now),
  ]);
  if (l.status === 'rejected') throw l.reason;
  if (o.status === 'rejected') throw o.reason;
  const layout = l.value;
  const occupancy = o.value;
  return { ...computeAvailability(layout, occupancy), layout, occupancy, fetchedAt: occCache?.at ?? now };
}

export function clearAvailabilityCache({ layout = true } = {}) {
  occCache = null;
  if (layout) layoutCache = null;
}

/**
 * Ботод хэрэглэх ширээний төлөв. Хэзээ ч алдаа шидэхгүй.
 * @returns {Promise<Availability>}
 */
export async function getAvailability({ fetchImpl, now = Date.now() } = {}) {
  const manual = await getFullTables().catch((err) => {
    console.error('[store] дүүрсэн ширээ уншиж чадсангүй:', err);
    return [...TABLES.defaultFullTables];
  });

  if (!config.availabilityUrl) {
    return { source: 'manual', fetchedAt: null, full: [...manual], seatsLeft: {}, manual, error: 'AVAILABILITY_URL=off' };
  }
  try {
    const live = await fetchLiveAvailability({ fetchImpl, now });
    if (live.warnings.length) console.warn('[availability] сайт ба бот зөрж байна:', live.warnings.join('; '));
    const full = [...new Set([...live.full, ...manual])].sort((a, b) => a - b);
    const seatsLeft = Object.fromEntries(Object.entries(live.seatsLeft).filter(([t]) => !full.includes(Number(t))));
    return {
      source: 'live',
      fetchedAt: live.fetchedAt,
      full,
      seatsLeft,
      manual,
      site: { tables: live.layout, occupancy: live.occupancy, warnings: live.warnings },
    };
  } catch (err) {
    console.error('[availability] сайтаас ширээний төлөв уншиж чадсангүй:', err.message);
    return { source: 'manual', fetchedAt: null, full: [...manual], seatsLeft: {}, manual, error: err.message };
  }
}

/** [1,2,3,5] → "№01–03, №05" */
export function formatRanges(list) {
  const sorted = [...list].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${pad(sorted[i])}–${String(sorted[j]).padStart(2, '0')}` : pad(sorted[i]));
    i = j;
  }
  return parts.join(', ');
}

/** Бүс бүрийн сул / хэсэгчлэн сул / дүүрсэн ширээг хүнд уншигдахаар бичнэ */
export function describeAvailability(av) {
  const lines = [];
  for (const [zone, z] of Object.entries(TABLES.zones)) {
    const all = Array.from({ length: z.to - z.from + 1 }, (_, i) => z.from + i);
    const full = all.filter((t) => av.full.includes(t));
    const partial = all.filter((t) => av.seatsLeft[t] != null && !full.includes(t));
    const free = all.filter((t) => !full.includes(t) && !partial.includes(t));
    const bits = [`сул ${free.length ? formatRanges(free) : 'байхгүй'}`];
    if (partial.length) bits.push(`хэсэгчлэн сул ${partial.map((t) => `${pad(t)} (${av.seatsLeft[t]} суудал)`).join(', ')}`);
    if (full.length) bits.push(`дүүрсэн ${formatRanges(full)}`);
    lines.push(`${zone} бүс: ${bits.join('; ')}`);
  }
  return lines.join('\n');
}
