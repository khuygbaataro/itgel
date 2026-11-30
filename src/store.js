import { Redis } from '@upstash/redis';
import { config } from './config.js';

/**
 * Энгийн key-value санах ой. Upstash Redis тохируулсан бол түүнийг,
 * эс бөгөөс (локал туршилтад) process доторх Map ашиглана.
 */
class MemoryStore {
  constructor() { this.map = new Map(); }
  _alive(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.exp && e.exp < Date.now()) { this.map.delete(key); return undefined; }
    return e;
  }
  async get(key) { return this._alive(key)?.value ?? null; }
  async set(key, value, ttlSec) {
    this.map.set(key, { value, exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 });
  }
  /** Түлхүүр байхгүй үед л бичнэ. Бичсэн бол true. */
  async setIfAbsent(key, value, ttlSec) {
    if (this._alive(key)) return false;
    await this.set(key, value, ttlSec);
    return true;
  }
  async del(key) { this.map.delete(key); }
}

class RedisStore {
  constructor(redis) { this.redis = redis; }
  async get(key) {
    const v = await this.redis.get(key);
    if (v == null) return null;
    if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } }
    return v;
  }
  async set(key, value, ttlSec) {
    await this.redis.set(key, JSON.stringify(value), ttlSec ? { ex: ttlSec } : undefined);
  }
  async setIfAbsent(key, value, ttlSec) {
    const r = await this.redis.set(key, JSON.stringify(value), { nx: true, ex: ttlSec });
    return r === 'OK';
  }
  async del(key) { await this.redis.del(key); }
}

let store;
export function getStore() {
  if (!store) {
    if (config.redisUrl && config.redisToken) {
      store = new RedisStore(new Redis({ url: config.redisUrl, token: config.redisToken }));
    } else {
      if (process.env.VERCEL) console.warn('[store] Redis тохируулаагүй — яриа санах, операторын төлөв найдвартай хадгалагдахгүй.');
      store = new MemoryStore();
    }
  }
  return store;
}

export { MemoryStore };

// --- Ярианы түүх ---
const historyKey = (psid) => `hist:${psid}`;

export async function getHistory(psid, s = getStore()) {
  const h = await s.get(historyKey(psid));
  return Array.isArray(h) ? h : [];
}

export async function appendHistory(psid, messages, s = getStore()) {
  const h = await getHistory(psid, s);
  const next = [...h, ...messages].slice(-config.historyMaxMessages);
  // Эхний мессеж user байх ёстой
  while (next.length && next[0].role !== 'user') next.shift();
  await s.set(historyKey(psid), next, config.historyTtlDays * 86400);
  return next;
}

// --- Оператор горим (бот түр зогсох) ---
const pauseKey = (psid) => `pause:${psid}`;

export async function pauseBot(psid, hours = config.operatorPauseHours, s = getStore()) {
  await s.set(pauseKey(psid), { since: Date.now() }, Math.round(hours * 3600));
}
export async function resumeBot(psid, s = getStore()) { await s.del(pauseKey(psid)); }
export async function isPaused(psid, s = getStore()) { return (await s.get(pauseKey(psid))) != null; }

/** Хэрэглэгчийн хадгалсан бүх мэдээллийг устгана (мэдээлэл устгах хүсэлт) */
export async function deleteUserData(psid, s = getStore()) {
  await s.del(historyKey(psid));
  await s.del(pauseKey(psid));
}

// --- Давхар ирсэн webhook-ийг шүүх ---
export async function markProcessed(id, s = getStore()) {
  return s.setIfAbsent(`seen:${id}`, 1, 86400);
}
