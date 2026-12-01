import { config, TABLES } from '../src/config.js';
import { clearAvailabilityCache, describeAvailability, getAvailability, occupancyUrl } from '../src/availability.js';
import { zoneOf } from '../src/booking.js';
import { getItgelClient } from '../src/itgel.js';
import { tablesSection } from '../src/prompt.js';

const VIA = {
  'chatbot-api': 'live (ITGEL чатбот API-аас)',
  website: 'live (вэбсайтын нийтийн хуудаснаас — чатбот API ажиллахгүй байна)',
};

/**
 * Ботын харж буй ширээний төлвийг шалгах: https://itgel.vercel.app/api/tables
 * ?fresh=1 — санахыг алгасаж шинээр уншина.
 * Ширээ бүрт: сайтаас ирсэн өгөгдөл (site) ба бот түүнийг юу гэж ойлгосон (bot).
 * Хэрэглэгчийн хувийн мэдээлэл, API түлхүүр, дансны мэдээлэл агуулахгүй.
 */
export async function GET(request) {
  if (new URL(request.url).searchParams.get('fresh') === '1') clearAvailabilityCache();
  const itgel = getItgelClient();
  const av = await getAvailability({ itgel });
  const siteByNo = new Map((av.site?.tables || []).map((t) => [t.table, t]));

  const tables = [];
  for (let t = 1; t <= TABLES.count; t++) {
    const full = av.full.includes(t);
    const left = av.seatsLeft[t];
    const s = siteByNo.get(t);
    tables.push({
      table: t,
      zone: zoneOf(t),
      bot: full ? 'дүүрсэн' : left != null ? `${left} сул суудал` : 'сул',
      ...(av.manual.includes(t) ? { manualFull: true } : {}),
      ...(s ? { site: { status: s.status, seats: s.seats, capacity: s.capacity, booked: s.booked, maxGuests: s.maxGuests } } : {}),
    });
  }

  const body = {
    source: av.source === 'live' ? VIA[av.site.via] : 'manual (зөвхөн /full жагсаалт)',
    onlineBooking: Boolean(itgel),
    ...(av.error ? { error: av.error } : {}),
    ...(av.site?.apiError ? { apiError: av.site.apiError } : {}),
    ...(av.site?.warnings.length ? { warnings: av.site.warnings } : {}),
    fetchedAt: av.fetchedAt
      ? new Date(av.fetchedAt).toLocaleString('sv-SE', { timeZone: 'Asia/Ulaanbaatar' }) + ' (Улаанбаатар)'
      : null,
    sources: {
      chatbotApi: itgel ? `${config.itgelApiBase}/tables?event=${config.itgelEventId}` : null,
      website: config.availabilityUrl ? { layout: config.availabilityUrl, occupancy: occupancyUrl(config.availabilityUrl) } : null,
    },
    summary: describeAvailability(av).split('\n'),
    manualFull: av.manual,
    botPrompt: tablesSection(av).split('\n'),
    tables,
  };
  return new Response(JSON.stringify(body, null, 2), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
