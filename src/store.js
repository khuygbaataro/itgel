import crypto from 'node:crypto';
import { Redis } from '@upstash/redis';
import { config, TABLES } from './config.js';

/*
 * Key-value санах ой. Production-д Upstash Redis заавал хэрэгтэй:
 * Vercel-ийн function бүр тусдаа instance дээр ажилладаг тул Map-д хадгалсан
 * өгөгдөл instance хооронд дамжихгүй. MemoryStore зөвхөн локал туршилт, тестэд.
 */

const parse = (v) => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
};

export class MemoryStore {
  constructor() { this.map = new Map(); this.kind = 'memory'; }
  _alive(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.exp && e.exp < Date.now()) { this.map.delete(key); return undefined; }
    return e;
  }
  async get(key) { return this._alive(key)?.value ?? null; }
  async set(key, value, ttlSec) { this.map.set(key, { value, exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 }); }
  async setIfAbsent(key, value, ttlSec) {
    if (this._alive(key)) return false;
    await this.set(key, value, ttlSec);
    return true;
  }
  async del(key) { this.map.delete(key); }
  async incr(key, by = 1, ttlSec) {
    const e = this._alive(key);
    const value = (e ? Number(e.value) : 0) + by;
    this.map.set(key, { value, exp: e?.exp || (ttlSec ? Date.now() + ttlSec * 1000 : 0) });
    return value;
  }
  async lpush(key, value, max) {
    const list = this._alive(key)?.value || [];
    const next = [value, ...list].slice(0, max);
    this.map.set(key, { value: next, exp: 0 });
  }
  async lrange(key, n) { return (this._alive(key)?.value || []).slice(0, n); }
  async ping() { return true; }
}

export class RedisStore {
  constructor(redis) { this.redis = redis; this.kind = 'redis'; }
  async get(key) { const v = await this.redis.get(key); return v == null ? null : parse(v); }
  async set(key, value, ttlSec) {
    await this.redis.set(key, JSON.stringify(value), ttlSec ? { ex: ttlSec } : undefined);
  }
  async setIfAbsent(key, value, ttlSec) {
    return (await this.redis.set(key, JSON.stringify(value), { nx: true, ex: ttlSec })) === 'OK';
  }
  async del(key) { await this.redis.del(key); }
  async incr(key, by = 1, ttlSec) {
    const v = await this.redis.incrby(key, by);
    if (ttlSec && v === by) await this.redis.expire(key, ttlSec);
    return v;
  }
  async lpush(key, value, max) {
    await this.redis.lpush(key, JSON.stringify(value));
    if (max) await this.redis.ltrim(key, 0, max - 1);
  }
  async lrange(key, n) { return (await this.redis.lrange(key, 0, n - 1)).map(parse); }
  async ping() { return (await this.redis.ping()) === 'PONG'; }
}

let store;
export function getStore() {
  if (!store) {
    if (config.redisUrl && config.redisToken) {
      // automaticDeserialization: false — JSON-ийг зөвхөн нэг удаа өөрсдөө parse хийнэ
      store = new RedisStore(new Redis({ url: config.redisUrl, token: config.redisToken, automaticDeserialization: false }));
    } else {
      if (process.env.VERCEL) console.error('[store] Redis тохируулаагүй! Захиалга, яриа найдвартай хадгалагдахгүй. Vercel → Storage → Upstash Redis холбоно уу.');
      store = new MemoryStore();
    }
  }
  return store;
}

/** Тестэд санах ойг солих */
export function setStore(s) { store = s; }

// --- Ярианы түүх ---
const historyKey = (psid) => `hist:${psid}`;

export async function getHistory(psid, s = getStore()) {
  const h = await s.get(historyKey(psid));
  return Array.isArray(h) ? h : [];
}

export async function appendHistory(psid, messages, s = getStore()) {
  const h = await getHistory(psid, s);
  const next = [...h, ...messages].slice(-config.historyMaxMessages);
  while (next.length && next[0].role !== 'user') next.shift(); // эхний мессеж user байх ёстой
  await s.set(historyKey(psid), next, config.historyTtlDays * 86400);
  return next;
}

// --- Оператор горим (бот түр зогсох) ---
const pauseKey = (psid) => `pause:${psid}`;
const agentKey = (psid) => `agent:${psid}`;
export async function pauseBot(psid, seconds = config.operatorPauseHours * 3600, s = getStore()) {
  await s.set(pauseKey(psid), { since: Date.now() }, Math.round(seconds));
}
export async function resumeBot(psid, s = getStore()) {
  await s.del(pauseKey(psid));
  await s.del(agentKey(psid));
}
export async function isPaused(psid, s = getStore()) { return (await s.get(pauseKey(psid))) != null; }

/**
 * Page-ийн ажилтан чатад бичлээ: ботыг `seconds` хугацаанд зогсооно (бичих бүрт дахин тоологдоно).
 * Ажилтан энэ чатад шинээр орж ирсэн бол true (тэр үед л "ажилтан нэмэгдлээ" гэж мэдэгдэнэ).
 */
export async function markAgentActive(psid, seconds = config.agentPauseMinutes * 60, s = getStore()) {
  const ttl = Math.round(seconds);
  const now = Date.now();
  const joined = await s.setIfAbsent(agentKey(psid), now, ttl); // атомар: зэрэг ирсэн echo-оос нэг л удаа мэдэгдэнэ
  if (!joined) await s.set(agentKey(psid), now, ttl);
  await s.set(pauseKey(psid), { since: now, by: 'agent' }, ttl);
  return joined;
}

/** Хэрэглэгчийн ярианы мэдээллийг устгана (мэдээлэл устгах хүсэлт). Захиалгын бүртгэл менежерт үлдэнэ. */
export async function deleteUserData(psid, s = getStore()) {
  await s.del(historyKey(psid));
  await s.del(pauseKey(psid));
  await s.del(agentKey(psid));
}

// --- Давхар ирсэн webhook-ийг шүүх ---
export async function markProcessed(id, s = getStore()) {
  return s.setIfAbsent(`seen:${id}`, 1, 86400);
}

// --- Нэг хэрэглэгчийн мессежийг дараалуулах түгжээ ---
/**
 * Хэрэглэгч дараалан хурдан бичихэд (жишээ нь "12" гээд "99112233") хоёр хариулт
 * зэрэг үүсч, түүх эвдрэхээс сэргийлнэ. Түгжээ авч чадвал release функц буцаана.
 */
export async function acquireUserLock(psid, { waitMs = 50000, ttlSec = 100, s = getStore() } = {}) {
  const key = `lock:${psid}`;
  const token = crypto.randomUUID();
  const deadline = Date.now() + waitMs;
  let acquired = await s.setIfAbsent(key, token, ttlSec);
  while (!acquired && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    acquired = await s.setIfAbsent(key, token, ttlSec);
  }
  if (!acquired) console.warn(`[lock] ${psid} түгжээ авч чадсангүй, түгжээгүй үргэлжлүүлнэ`);
  return async () => {
    if (acquired && (await s.get(key)) === token) await s.del(key);
  };
}

// --- Дүүрсэн ширээ (Telegram-аас /full, /free командаар удирдана) ---
const FULL_KEY = 'tables:full';
export async function getFullTables(s = getStore()) {
  const v = await s.get(FULL_KEY);
  return Array.isArray(v) ? v : [...TABLES.defaultFullTables];
}
/** Зөвхөн админы /full-ээр тавьсан жагсаалт (анхны утгагүй) — сайтаас уншиж чадсан үед түүнтэй нэгтгэнэ */
export async function getManualFullTables(s = getStore()) {
  const v = await s.get(FULL_KEY);
  return Array.isArray(v) ? v : [];
}
export async function setFullTables(list, s = getStore()) {
  const clean = [...new Set(list)].filter((t) => Number.isInteger(t) && t >= 1 && t <= TABLES.count).sort((a, b) => a - b);
  await s.set(FULL_KEY, clean);
  return clean;
}

// --- Захиалгын хүсэлтүүд ---
const BOOKING_TTL = 120 * 86400;

/** Нэг хэрэглэгч 24 цагт хэт олон хүсэлт илгээхээс сэргийлнэ. Хязгаар хэтэрвэл false. */
export async function allowBookingAttempt(psid, s = getStore()) {
  const n = await s.incr(`bookrate:${psid}`, 1, 86400);
  return n <= config.maxBookingsPerDay;
}

/** Ижил хүсэлтийг (AI давхар дуудах, хэрэглэгч давтах) 10 минутын дотор дахин бүртгэхгүй */
const fingerprint = (psid, b) => `bookfp:${psid}:${b.tables.join('-')}:${b.people}:${b.phone}`;
export async function claimBookingFingerprint(psid, b, s = getStore()) {
  return s.setIfAbsent(fingerprint(psid, b), 1, 600);
}
export async function releaseBookingFingerprint(psid, b, s = getStore()) {
  await s.del(fingerprint(psid, b));
}

export async function saveBooking(b, s = getStore()) {
  await s.set(`booking:${b.id}`, b, BOOKING_TTL);
  await s.lpush('bookings:recent', b.id, 500);
  await s.lpush(`userbookings:${b.psid}`, b.id, 20);
  for (const t of b.tables) {
    await s.incr(`tablereq:${t}:count`, 1);
    await s.incr(`tablereq:${t}:people`, b.tables.length === 1 ? b.people : Math.ceil(b.people / b.tables.length));
  }
}

export async function updateBooking(id, patch, s = getStore()) {
  const b = await s.get(`booking:${id}`);
  if (!b) return null;
  const next = { ...b, ...patch };
  await s.set(`booking:${id}`, next, BOOKING_TTL);
  return next;
}

export async function getTableRequestStats(tables, s = getStore()) {
  return Promise.all(tables.map(async (table) => ({
    table,
    requests: Number((await s.get(`tablereq:${table}:count`)) || 0),
    people: Number((await s.get(`tablereq:${table}:people`)) || 0),
  })));
}

export async function getUserBookingIds(psid, s = getStore()) { return s.lrange(`userbookings:${psid}`, 20); }

export async function getRecentBookings(n = 10, s = getStore()) {
  const ids = await s.lrange('bookings:recent', n);
  const list = await Promise.all(ids.map((id) => s.get(`booking:${id}`)));
  return list.filter(Boolean);
}
