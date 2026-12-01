// Ширээний зургийг одоогийн төлвөөр зурна (SVG → PNG). Messenger-т /api/seatmap?v=<төлөв> URL-аар илгээгдэнэ.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config, TABLES } from './config.js';

const W = 800;
const H = 940;
const SCALE = 1.5;

const COL = [81, 148, 232, 304, 386, 470, 553, 637];
const ROW = [368, 444, 541, 616, 691, 776];
/** Ширээ бүрийн төв (вэбсайтын ширээний зурагтай ижил байршил) */
export const TABLE_POS = (() => {
  const pos = {};
  const put = (t, c, r, x = COL[c]) => { pos[t] = [x, ROW[r]]; };
  [[1, 0], [2, 1], [3, 6], [4, 7]].forEach(([t, c]) => put(t, c, 0));
  for (let i = 0; i < 8; i++) { put(5 + i, i, 1); put(13 + i, i, 2); }
  for (let i = 0; i < 7; i++) put(21 + i, i + 1, 3);
  put(28, 0, 4, 76);
  for (let i = 0; i < 7; i++) put(29 + i, i + 1, 4);
  [[36, 1], [37, 2], [38, 5], [39, 6], [40, 7]].forEach(([t, c]) => put(t, c, 5));
  return pos;
})();

const C = {
  bg: '#0b1a33', frame: '#1c3050', hall: '#050d1f', wall: '#1e3a63',
  stage: '#1b2740', stageLine: '#2a3a58', dance: '#2a3550', text: '#e8edf5', muted: '#9fb0cc',
  zoneA: '#21252e', zoneB: '#15233f', divider: '#5d6b85',
  gold: '#d9b46a', blue: '#6f9fe6', green: '#1f9156', chair: '#31c26f',
  grey: '#4a5263', greyChair: '#4d5566', greyText: '#a3abbb', goldDim: '#7d6f52', blueDim: '#5a6886',
};
const CHAIRS = 12;

/**
 * Ширээ бүрийн төлөв: { status: 'empty'|'partial'|'full', free } — free = шинээр суух боломжтой суудал.
 * @param {{full: number[], seatsLeft: Record<string, number>}} av getAvailability()-ийн үр дүн
 */
export function tableStates(av) {
  const full = new Set(av?.full ?? []);
  const states = {};
  for (let t = 1; t <= TABLES.count; t++) {
    const left = av?.seatsLeft?.[t];
    if (full.has(t)) states[t] = { status: 'full', free: 0 };
    else if (left != null && left < TABLES.maxPerTable) states[t] = { status: 'partial', free: Math.max(0, left) };
    else states[t] = { status: 'empty', free: TABLES.maxPerTable };
  }
  return states;
}

/** Төлөв өөрчлөгдөх бүрт шинэ URL — Facebook хуучин зургийг cache-ээс явуулахгүй (10 мин тутам цагийг шинэчилнэ) */
export function seatmapVersion(av, now = Date.now()) {
  const s = tableStates(av);
  const key = Object.entries(s).filter(([, v]) => v.status !== 'empty').map(([t, v]) => `${t}:${v.free}`).join(',');
  return `${crypto.createHash('sha1').update(key).digest('hex').slice(0, 10)}-${Math.floor(now / 600000).toString(36)}`;
}

export function seatmapUrl(av, now = Date.now()) {
  return config.publicBaseUrl ? `${config.publicBaseUrl}/api/seatmap?v=${seatmapVersion(av, now)}` : null;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f = (n) => Math.round(n * 100) / 100;

/** Тойргийн секторын path (өнцөг радианаар, 12 цагийн чиглэлээс цагийн зүүний дагуу) */
function sector(cx, cy, r, a0, a1) {
  const p = (a) => `${f(cx + r * Math.sin(a))} ${f(cy - r * Math.cos(a))}`;
  return `M${cx} ${cy} L${p(a0)} A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)} Z`;
}

function drawTable(t, { status, free }) {
  const [cx, cy] = TABLE_POS[t];
  const zoneA = t <= TABLES.zones.A.to;
  const out = [];
  // Сандал: ногоон = сул, саарал = захиалагдсан
  for (let i = 0; i < CHAIRS; i++) {
    const a = (i / CHAIRS) * 2 * Math.PI;
    const d = 0.12;
    const p = (x) => `${f(cx + 31 * Math.sin(x))} ${f(cy - 31 * Math.cos(x))}`;
    const color = i < free ? C.chair : C.greyChair;
    out.push(`<path d="M${p(a - d)} A31 31 0 0 1 ${p(a + d)}" stroke="${color}" stroke-width="4.5" fill="none"/>`);
  }
  const ring = status === 'full' ? (zoneA ? C.goldDim : C.blueDim) : zoneA ? C.gold : C.blue;
  if (status === 'partial') {
    const share = (free / TABLES.maxPerTable) * 2 * Math.PI;
    out.push(`<circle cx="${cx}" cy="${cy}" r="21" fill="${C.grey}"/>`);
    if (free > 0) out.push(`<path d="${sector(cx, cy, 21, 0, share)}" fill="${C.green}"/>`);
  } else {
    out.push(`<circle cx="${cx}" cy="${cy}" r="21" fill="${status === 'full' ? C.grey : C.green}"/>`);
  }
  out.push(`<circle cx="${cx}" cy="${cy}" r="22.5" fill="none" stroke="${ring}" stroke-width="3"/>`);
  const label = `№${String(t).padStart(2, '0')}`;
  const txt = status === 'full' ? C.greyText : '#ffffff';
  out.push(`<text x="${cx}" y="${cy + 4.5}" font-size="12.5" font-weight="700" fill="${txt}" text-anchor="middle" stroke="#00000055" stroke-width="2" paint-order="stroke">${label}</text>`);
  if (status === 'partial') {
    const w = 46;
    out.push(`<rect x="${cx - w / 2}" y="${cy + 24}" width="${w}" height="15" rx="7.5" fill="#0b1a33" stroke="${C.chair}" stroke-width="1.2"/>`);
    out.push(`<text x="${cx}" y="${cy + 35}" font-size="10" font-weight="700" fill="${C.chair}" text-anchor="middle">${free} сул</text>`);
  }
  return out.join('');
}

/** "12.01 13:05" (Улаанбаатарын цагаар) */
function ubTime(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ulaanbaatar', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.month}.${p.day} ${p.hour}:${p.minute}`;
}

function timeLines(av, now) {
  return av?.source === 'live'
    ? [`${ubTime(av.fetchedAt ?? now)}-ийн байдлаар`, 'вэбсайтын системээс']
    : [ubTime(now), 'менежерийн жагсаалтаар'];
}

/** @returns {string} SVG */
export function buildSeatmapSvg(av, now = Date.now()) {
  const states = tableStates(av);
  const tables = Object.entries(states).map(([t, s]) => drawTable(Number(t), s)).join('\n');
  const counts = Object.values(states).reduce((m, s) => ({ ...m, [s.status]: (m[s.status] || 0) + 1 }), {});
  const legendY = 892;
  const pie = sector(286, legendY, 9, 0, Math.PI);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W * SCALE}" height="${H * SCALE}" viewBox="0 0 ${W} ${H}" font-family="Inter">
<rect x="0" y="0" width="${W}" height="${H}" fill="${C.bg}"/>
<rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="14" fill="none" stroke="${C.frame}" stroke-width="2"/>
<path d="M34 112 L565 30 L636 220 L677 283 L677 830 L34 830 Z" fill="${C.hall}" stroke="${C.wall}" stroke-width="8" stroke-linejoin="round"/>
<rect x="38" y="330" width="635" height="248" fill="${C.zoneA}"/>
<rect x="38" y="578" width="635" height="248" fill="${C.zoneB}"/>
<line x1="38" y1="578" x2="673" y2="578" stroke="${C.divider}" stroke-width="1.5" stroke-dasharray="6 5"/>
<rect x="230" y="56" width="201" height="187" fill="${C.stage}" stroke="${C.stageLine}" stroke-width="1"/>
<text x="330.5" y="174" font-size="20" font-weight="800" fill="${C.text}" text-anchor="middle" letter-spacing="3">ТАЙЗ</text>
<rect x="230" y="243" width="201" height="82" fill="${C.dance}"/>
<text x="330.5" y="293" font-size="13" font-weight="700" fill="${C.text}" text-anchor="middle" letter-spacing="0.5">БҮЖГИЙН ТАЛБАЙ</text>
<path d="M694 336 H699 V572 H694" fill="none" stroke="${C.gold}" stroke-width="2"/>
<text x="742" y="468" font-size="50" font-weight="800" fill="${C.gold}" text-anchor="middle">A</text>
<text x="742" y="483" font-size="13" font-weight="700" fill="${C.gold}" text-anchor="middle" letter-spacing="1">ZONE</text>
<path d="M694 585 H699 V820 H694" fill="none" stroke="${C.blue}" stroke-width="2"/>
<text x="742" y="716" font-size="50" font-weight="800" fill="${C.blue}" text-anchor="middle">B</text>
<text x="742" y="731" font-size="13" font-weight="700" fill="${C.blue}" text-anchor="middle" letter-spacing="1">ZONE</text>
<rect x="291" y="824" width="74" height="12" fill="${C.bg}"/>
<text x="328" y="817" font-size="11" font-weight="700" fill="${C.muted}" text-anchor="middle" letter-spacing="1">ОРЦ</text>
<text x="54" y="148" font-size="12" font-weight="700" fill="${C.text}">Ширээний одоогийн төлөв</text>
${timeLines(av, now).map((l, i) => `<text x="54" y="${168 + i * 16}" font-size="11" font-weight="600" fill="${C.muted}">${esc(l)}</text>`).join('')}
${tables}
<circle cx="56" cy="${legendY}" r="9" fill="${C.green}" stroke="${C.gold}" stroke-width="2"/>
<text x="74" y="${legendY + 4.5}" font-size="13" font-weight="600" fill="${C.text}">Сул (${counts.empty || 0})</text>
<circle cx="286" cy="${legendY}" r="9" fill="${C.grey}"/><path d="${pie}" fill="${C.green}"/>
<circle cx="286" cy="${legendY}" r="9" fill="none" stroke="${C.gold}" stroke-width="2"/>
<text x="304" y="${legendY + 4.5}" font-size="13" font-weight="600" fill="${C.text}">Хэсэгчлэн сул (${counts.partial || 0})</text>
<circle cx="526" cy="${legendY}" r="9" fill="${C.grey}" stroke="${C.goldDim}" stroke-width="2"/>
<text x="544" y="${legendY + 4.5}" font-size="13" font-weight="600" fill="${C.text}">Захиалагдсан (${counts.full || 0})</text>
<text x="400" y="${legendY + 30}" font-size="11" font-weight="600" fill="${C.muted}" text-anchor="middle">"N сул" — тухайн ширээнд одоо захиалж болох суудлын тоо</text>
</svg>`;
}

const FONT_FILES = ['Inter_600SemiBold.ttf', 'Inter_700Bold.ttf', 'Inter_800ExtraBold.ttf']
  .map((n) => fileURLToPath(new URL(`../assets/fonts/${n}`, import.meta.url)));

/** @returns {Promise<Buffer>} PNG */
export async function renderSeatmapPng(av, now = Date.now()) {
  // Native модулийг зөвхөн зураг зурах үед ачаална (webhook-д хэрэггүй)
  const { Resvg } = await import('@resvg/resvg-js');
  const resvg = new Resvg(buildSeatmapSvg(av, now), {
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Inter' },
  });
  return resvg.render().asPng();
}
