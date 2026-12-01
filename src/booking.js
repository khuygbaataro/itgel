import crypto from 'node:crypto';
import { EVENT, TABLES } from './config.js';

/** Ширээний дугаараас бүсийг олно ('A' | 'B' | null) */
export function zoneOf(table) {
  for (const [zone, z] of Object.entries(TABLES.zones)) {
    if (table >= z.from && table <= z.to) return zone;
  }
  return null;
}

export function formatMoney(n) {
  return `${n.toLocaleString('en-US')}₮`;
}

export const pad = (t) => `№${String(t).padStart(2, '0')}`;

/**
 * Монгол утасны дугаарыг цэвэрлэж шалгана. "+976 9911-2233" → "99112233".
 * @returns {string|null} 8 оронтой дугаар эсвэл null
 */
export function normalizePhone(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let d = String(input).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('976')) d = d.slice(3);
  return /^[5-9]\d{7}$/.test(d) ? d : null;
}

/**
 * Ширээ, хүний тооны дүрмийг шалгаад үнийг бодно.
 * Дүрэм (ITGEL-ийн API-тай ижил): нэг ширээнд 2–12 хүн; 13–48 хүн бол хэрэгтэй тооны (13–24 → 2, 25–36 → 3, 37–48 → 4)
 * нэг бүсийн, огт захиалгагүй ширээ.
 * @param {{tables: number[], people: number}} req
 * @param {number[] | {full: number[], seatsLeft?: Record<number, number>}} availability
 *   дүүрсэн ширээнүүд, эсвэл getAvailability()-ийн үр дүн (хэсэгчлэн сул ширээний үлдсэн суудалтай)
 */
export function validateBooking({ tables, people }, availability = []) {
  const err = (error) => ({ ok: false, error });
  const fullTables = Array.isArray(availability) ? availability : availability.full || [];
  const seatsLeft = Array.isArray(availability) ? {} : availability.seatsLeft || {};

  if (!Number.isInteger(people)) return err('Хүний тоо тодорхойгүй байна.');
  if (people < TABLES.minPeople) return err(`Захиалга ${TABLES.minPeople} хүнээс эхэлнэ. 1 хүний суудлын талаар менежер ${EVENT.phones[0]} дугаараар зөвлөнө.`);
  const maxPeople = TABLES.maxPerTable * TABLES.maxTables;
  if (people > maxPeople) return err(`Чатаар ${maxPeople} хүртэл хүний захиалга авна. Үүнээс олон бол менежертэй шууд ярилцах хэрэгтэй.`);

  if (!Array.isArray(tables) || tables.length === 0) return err('Ширээний дугаар сонгоогүй байна.');
  const uniq = [...new Set(tables)];
  if (uniq.length !== tables.length) return err('Ижил ширээг давхар сонгосон байна.');
  for (const t of uniq) {
    if (!Number.isInteger(t) || t < 1 || t > TABLES.count) return err(`${t} гэсэн ширээ байхгүй. Ширээ №01–№${TABLES.count} хүртэл байна.`);
  }

  const needTables = Math.ceil(people / TABLES.maxPerTable);
  if (uniq.length !== needTables) {
    if (needTables === 1) return err(`${people} хүн нэг ширээнд багтана (${TABLES.maxPerTable} хүртэл), 1 ширээ сонгоно уу.`);
    const fix = uniq.length < needTables ? `Дахиад ${needTables - uniq.length} ширээ сонгох` : `${uniq.length - needTables} ширээг хасах`;
    return err(`${people} хүнд яг ${needTables} ширээ хэрэгтэй (нэг ширээнд ${TABLES.maxPerTable} хүртэл). ${fix} хэрэгтэй.`);
  }

  const full = uniq.filter((t) => fullTables.includes(t));
  if (full.length) return err(`${full.map(pad).join(', ')} ширээ дүүрсэн байна. Өөр ширээ сонгоно уу.`);

  const zones = [...new Set(uniq.map(zoneOf))];
  if (zones.length > 1) return err(`${uniq.length} ширээ нэг бүсэд (бүгд A эсвэл бүгд B) байх ёстой.`);

  // Олон ширээг нэг захиалгаар зөвхөн огт захиалгагүй ширээнүүдээс авна
  if (uniq.length > 1) {
    const shared = uniq.filter((t) => seatsLeft[t] != null);
    if (shared.length) {
      return err(`Олон ширээ авахад бүх ширээ огт захиалгагүй байх ёстой. ${shared.map(pad).join(', ')} ширээнд өөр зочид захиалсан байна — өөр хоосон ширээ сонгоно уу.`);
    }
  }

  // Хэсэгчлэн захиалагдсан ширээнд үлдсэн суудлаас олон хүн суулгахгүй
  const capacity = uniq.reduce((sum, t) => sum + (seatsLeft[t] ?? TABLES.maxPerTable), 0);
  if (people > capacity) {
    const partial = uniq.filter((t) => seatsLeft[t] != null);
    const left = partial.map((t) => `${pad(t)}-д ${seatsLeft[t]}`).join(', ');
    return err(`${left} сул суудал л үлдсэн тул ${people} хүн багтахгүй. Хүний тоогоо цөөлөх эсвэл өөр ширээ сонгоно уу.`);
  }

  const zone = zones[0];
  const price = TABLES.zones[zone].price;

  return { ok: true, tables: uniq.sort((a, b) => a - b), people, zone, price, total: price * people };
}

/** Хүнд уншигдахуйц богино дугаар: GU-7K3QX9 */
export function newBookingId() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return `GU-${s}`;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Telegram руу явах захиалгын мэдэгдэл (HTML) */
export function formatBookingNotification(b, { tableHistory = [], userPrevious = [] } = {}) {
  const lines = [
    `🎟 <b>Шинэ захиалгын хүсэлт</b> #${escapeHtml(b.id)}`,
    '',
    `Ширээ: <b>${b.tables.map(pad).join(', ')}</b> (${b.zone} бүс)`,
    `Хүний тоо: <b>${b.people}</b>`,
    `Нийт: <b>${formatMoney(b.total)}</b> (${formatMoney(b.price)} × ${b.people})`,
    `Утас: <b>${escapeHtml(b.phone)}</b>`,
  ];
  if (b.name) lines.push(`Нэр: ${escapeHtml(b.name)}`);
  if (b.customerName) lines.push(`Facebook: ${escapeHtml(b.customerName)}`);
  lines.push(`Цаг: ${new Date(b.createdAt).toLocaleString('sv-SE', { timeZone: 'Asia/Ulaanbaatar' })}`);

  const warn = tableHistory.filter((h) => h.requests > 0);
  if (warn.length) {
    lines.push('', '⚠️ Эдгээр ширээнд өмнө нь чатаар хүсэлт ирсэн:');
    for (const h of warn) lines.push(`  ${pad(h.table)}: ${h.requests} хүсэлт, нийт ${h.people} хүн`);
  }
  if (userPrevious.length) {
    lines.push('', `ℹ️ Энэ хэрэглэгчийн өмнөх хүсэлт: ${userPrevious.map((id) => '#' + escapeHtml(id)).join(', ')}`);
  }
  lines.push('', '👉 Залгаж баталгаажуулаад дансны мэдээллээ өгнө үү. Ширээ дүүрвэл: /full ' + b.tables.join(' '));
  return lines.join('\n');
}

/** "№35 — 8 хүн, №36 — 7 хүн" (API-ийн booking.tables-аас) */
export function formatTableSplit(apiTables) {
  return (apiTables || []).map((t) => `№${String(t.label).padStart(2, '0')} — ${t.guests} хүн`).join(', ');
}

/** Вэбсайтад бүртгэгдсэн захиалгын Telegram мэдэгдэл. api — POST /bookings-ийн booking хариу */
export function formatOnlineBookingNotification(b, api) {
  const lines = [`🎟 <b>Шинэ захиалга — вэбсайтад бүртгэгдлээ</b>`, ''];
  lines.push(`<b>${escapeHtml(api.reference)}</b> · ${b.tables.map(pad).join(', ')} · ${b.people} хүн · ${escapeHtml(api.amountText || formatMoney(b.total))}`);
  if (b.tables.length > 1 && api.tables?.length) lines.push(`  Хуваарилалт: ${escapeHtml(formatTableSplit(api.tables))}`);
  if (api.transferNote) lines.push(`  Гүйлгээний утга: «${escapeHtml(api.transferNote)}»`);
  lines.push('', `Нэр: <b>${escapeHtml(b.name)}</b>`, `Утас: <b>${escapeHtml(b.phone)}</b>`);
  if (b.customerName) lines.push(`Facebook: ${escapeHtml(b.customerName)}`);
  if (api.heldUntilText) lines.push(`Төлөх хугацаа: ${escapeHtml(api.heldUntilText)} хүртэл (суудал түгжигдсэн)`);
  lines.push('', '👉 Төлбөр орж ирвэл вэбсайтын админаас баталгаажуулна уу. Хугацаандаа төлөгдөхгүй бол суудал автоматаар чөлөөлөгдөнө.');
  return lines.join('\n');
}
