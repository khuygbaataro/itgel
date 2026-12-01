import { config, TABLES } from '../src/config.js';
import { clearAvailabilityCache, describeAvailability, getAvailability, occupancyUrl } from '../src/availability.js';
import { zoneOf } from '../src/booking.js';
import { tablesSection } from '../src/prompt.js';

/**
 * Ботын харж буй ширээний төлвийг шалгах: https://itgel.vercel.app/api/tables
 * ?fresh=1 — санахыг алгасаж сайтаас шинээр уншина.
 * Ширээ бүрт: сайтын API-аас ирсэн түүхий өгөгдөл (site) ба бот түүнийг юу гэж ойлгосон (bot).
 * Зөвхөн сайт дээр олон нийтэд харагддаг мэдээлэл (хэрэглэгчийн хувийн мэдээлэлгүй).
 */
export async function GET(request) {
  if (new URL(request.url).searchParams.get('fresh') === '1') clearAvailabilityCache();
  const av = await getAvailability();
  const siteById = new Map((av.site?.tables || []).map((t) => [t.table, t]));

  const tables = [];
  for (let t = 1; t <= TABLES.count; t++) {
    const full = av.full.includes(t);
    const left = av.seatsLeft[t];
    const s = siteById.get(t);
    tables.push({
      table: t,
      zone: zoneOf(t),
      bot: full ? 'дүүрсэн' : left != null ? `${left} сул суудал` : 'сул',
      ...(av.manual.includes(t) ? { manualFull: true } : {}),
      ...(s ? { site: { seats: s.seats, capacity: s.capacity, ...(av.site.occupancy[s.id] || { booked: 0, whole: false }) } } : {}),
    });
  }

  const body = {
    source: av.source === 'live' ? 'live (вэбсайтын API-аас)' : 'manual (зөвхөн /full жагсаалт)',
    ...(av.error ? { error: av.error } : {}),
    ...(av.site?.warnings.length ? { warnings: av.site.warnings } : {}),
    fetchedAt: av.fetchedAt
      ? new Date(av.fetchedAt).toLocaleString('sv-SE', { timeZone: 'Asia/Ulaanbaatar' }) + ' (Улаанбаатар)'
      : null,
    sources: config.availabilityUrl ? { layout: config.availabilityUrl, occupancy: occupancyUrl(config.availabilityUrl) } : null,
    summary: describeAvailability(av).split('\n'),
    manualFull: av.manual,
    botPrompt: tablesSection(av).split('\n'),
    tables,
  };
  return new Response(JSON.stringify(body, null, 2), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
