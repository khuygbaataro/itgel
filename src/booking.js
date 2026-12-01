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
 * Дүрэм: нэг ширээнд 2–12 хүн; 13–24 хүн бол яг 2 ширээ (нэг бүсэд).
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

  const needTables = people > TABLES.maxPerTable ? 2 : 1;
  if (uniq.length !== needTables) {
    return needTables === 2
      ? err(`${people} хүнд 2 ширээ хэрэгтэй (нэг ширээнд ${TABLES.maxPerTable} хүртэл). Дахиад нэг ширээ сонгох хэрэгтэй.`)
      : err(`${people} хүн нэг ширээнд багтана (${TABLES.maxPerTable} хүртэл), 1 ширээ сонгоно уу.`);
  }

  const full = uniq.filter((t) => fullTables.includes(t));
  if (full.length) return err(`${full.map(pad).join(', ')} ширээ дүүрсэн байна. Өөр ширээ сонгоно уу.`);

  // Хэсэгчлэн захиалагдсан ширээнд үлдсэн суудлаас олон хүн суулгахгүй
  const capacity = uniq.reduce((sum, t) => sum + (seatsLeft[t] ?? TABLES.maxPerTable), 0);
  if (people > capacity) {
    const partial = uniq.filter((t) => seatsLeft[t] != null);
    const left = partial.map((t) => `${pad(t)}-д ${seatsLeft[t]}`).join(', ');
    return err(`${left} сул суудал л үлдсэн тул ${people} хүн багтахгүй. Хүний тоогоо цөөлөх эсвэл өөр ширээ сонгоно уу.`);
  }

  const zones = [...new Set(uniq.map(zoneOf))];
  if (zones.length > 1) return err('2 ширээ нэг бүсэд (хоёулаа A эсвэл хоёулаа B) байх ёстой.');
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

/**
 * Хүмүүсийг ширээнүүдэд хуваана (вэбсайтын API нэг захиалгад нэг ширээ авдаг).
 * 2 ширээ бол аль болох тэнцүү, хэсэгчлэн сул ширээний үлдсэн суудлаас хэтрүүлэхгүй.
 * validateBooking-оор шалгасан өгөгдөл авна.
 * @returns {{table: number, guests: number}[]}
 */
export function splitGuests(tables, people, seatsLeft = {}) {
  if (tables.length === 1) return [{ table: tables[0], guests: people }];
  const [t1, t2] = tables;
  const cap1 = seatsLeft?.[t1] ?? TABLES.maxPerTable;
  const cap2 = seatsLeft?.[t2] ?? TABLES.maxPerTable;
  const a = Math.min(cap1, Math.max(Math.ceil(people / 2), people - cap2));
  return [{ table: t1, guests: a }, { table: t2, guests: people - a }];
}

/** Вэбсайтад бүртгэгдсэн захиалгын Telegram мэдэгдэл. parts — API-ийн booking хариунууд */
export function formatOnlineBookingNotification(b, parts) {
  const lines = [`🎟 <b>Шинэ захиалга — вэбсайтад бүртгэгдлээ</b>`, ''];
  for (const p of parts) {
    lines.push(`<b>${escapeHtml(p.reference)}</b> · ${pad(p.table)} · ${p.guests} хүн · ${escapeHtml(p.amountText || formatMoney(Number(p.amount)))}`);
    if (p.transferNote) lines.push(`  Гүйлгээний утга: «${escapeHtml(p.transferNote)}»`);
  }
  lines.push('', `Нэр: <b>${escapeHtml(b.name)}</b>`, `Утас: <b>${escapeHtml(b.phone)}</b>`);
  if (b.customerName) lines.push(`Facebook: ${escapeHtml(b.customerName)}`);
  if (parts[0]?.heldUntilText) lines.push(`Төлөх хугацаа: ${escapeHtml(parts[0].heldUntilText)} хүртэл (суудал түгжигдсэн)`);
  lines.push('', '👉 Төлбөр орж ирвэл вэбсайтын админаас баталгаажуулна уу. Хугацаандаа төлөгдөхгүй бол суудал автоматаар чөлөөлөгдөнө.');
  return lines.join('\n');
}
