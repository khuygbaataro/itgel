import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBookingNotification, newBookingId, normalizePhone, validateBooking, zoneOf, escapeHtml } from '../src/booking.js';

test('бүс', () => {
  assert.equal(zoneOf(1), 'A');
  assert.equal(zoneOf(20), 'A');
  assert.equal(zoneOf(21), 'B');
  assert.equal(zoneOf(40), 'B');
  assert.equal(zoneOf(0), null);
  assert.equal(zoneOf(41), null);
});

test('утасны дугаар', () => {
  assert.equal(normalizePhone('99112233'), '99112233');
  assert.equal(normalizePhone('9911-2233'), '99112233');
  assert.equal(normalizePhone('+976 8811 2233'), '88112233');
  assert.equal(normalizePhone('976-95112233'), '95112233');
  assert.equal(normalizePhone(99112233), '99112233');
  assert.equal(normalizePhone('9911223'), null); // 7 орон
  assert.equal(normalizePhone('991122334'), null); // 9 орон
  assert.equal(normalizePhone('11112233'), null); // 1-ээр эхэлсэн
  assert.equal(normalizePhone(''), null);
  assert.equal(normalizePhone(undefined), null);
  assert.equal(normalizePhone({}), null);
});

test('зөв захиалга: үнэ бодох', () => {
  assert.deepEqual(validateBooking({ tables: [12], people: 8 }), { ok: true, tables: [12], people: 8, zone: 'A', price: 440000, total: 3520000 });
  assert.equal(validateBooking({ tables: [33], people: 2 }).total, 800000);
  assert.equal(validateBooking({ tables: [5], people: 12 }).total, 5280000);
  const two = validateBooking({ tables: [30, 29], people: 20 });
  assert.equal(two.ok, true);
  assert.deepEqual(two.tables, [29, 30]);
  assert.equal(two.total, 8000000);
  assert.equal(validateBooking({ tables: [1, 2], people: 24 }).total, 10560000);
  // 25–36 хүн → 3 ширээ, 37–48 → 4 ширээ (нэг бүсэд)
  assert.equal(validateBooking({ tables: [33, 34, 35], people: 30 }).total, 12000000);
  assert.deepEqual(validateBooking({ tables: [32, 31, 30, 29], people: 48 }).tables, [29, 30, 31, 32]);
});

test('буруу захиалгууд', () => {
  const bad = (req, full = []) => validateBooking(req, full);
  assert.match(bad({ tables: [12], people: 1 }).error, /2 хүнээс/);
  assert.match(bad({ tables: [1, 2, 3, 4], people: 49 }).error, /48 хүртэл/);
  assert.match(bad({ tables: [12], people: 13 }).error, /яг 2 ширээ хэрэгтэй.*Дахиад 1 ширээ сонгох/);
  assert.match(bad({ tables: [1, 2], people: 25 }).error, /яг 3 ширээ/);
  assert.match(bad({ tables: [1, 2, 3], people: 20 }).error, /яг 2 ширээ.*1 ширээг хасах/);
  assert.match(bad({ tables: [18, 19, 21], people: 30 }).error, /3 ширээ нэг бүсэд/);
  assert.match(bad({ tables: [12, 13], people: 8 }).error, /1 ширээ/);
  assert.match(bad({ tables: [12, 12], people: 14 }).error, /давхар/);
  assert.match(bad({ tables: [41], people: 4 }).error, /байхгүй/);
  assert.match(bad({ tables: [0], people: 4 }).error, /байхгүй/);
  assert.match(bad({ tables: [2.5], people: 4 }).error, /байхгүй/);
  assert.match(bad({ tables: [], people: 4 }).error, /сонгоогүй/);
  assert.match(bad({ tables: 'x', people: 4 }).error, /сонгоогүй/);
  assert.match(bad({ tables: [12], people: '8' }).error, /тодорхойгүй/);
  assert.match(bad({ tables: [20, 21], people: 15 }).error, /нэг бүсэд/);
  assert.match(bad({ tables: [7], people: 4 }, [7, 8]).error, /№07 ширээ дүүрсэн/);
  assert.match(bad({ tables: [6, 8], people: 14 }, [7, 8]).error, /№08/);
});

test('захиалгын дугаар давхцахгүй, уншигдахуйц', () => {
  const ids = new Set(Array.from({ length: 2000 }, newBookingId));
  assert.equal(ids.size, 2000);
  for (const id of ids) assert.match(id, /^GU-[2-9A-HJ-NP-Z]{6}$/);
});

test('Telegram мэдэгдэл: HTML escape, анхааруулга', () => {
  const b = { id: 'GU-ABC234', tables: [12], zone: 'A', people: 8, price: 440000, total: 3520000, phone: '99112233', customerName: '<script>Бат</script>', createdAt: Date.UTC(2026, 10, 30, 7, 0) };
  const t = formatBookingNotification(b, { tableHistory: [{ table: 12, requests: 1, people: 4 }], userPrevious: ['GU-OLD234'] });
  assert.match(t, /№12/);
  assert.match(t, /3,520,000₮/);
  assert.match(t, /99112233/);
  assert.match(t, /&lt;script&gt;Бат&lt;\/script&gt;/);
  assert.doesNotMatch(t, /<script>/);
  assert.match(t, /өмнө нь чатаар хүсэлт ирсэн/);
  assert.match(t, /#GU-OLD234/);
  assert.match(t, /2026-11-30 15:00/); // Улаанбаатарын цаг
  assert.match(t, /\/full 12/);
  assert.equal(escapeHtml('a&b'), 'a&amp;b');
});
