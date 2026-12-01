import { config } from './config.js';

/**
 * ITGEL чатбот API (https://www.itgelevent.mn/api/chatbot) — вэбсайтын захиалгын систем.
 *  GET  /tables?event=<id>        — ширээ бүрийн бодит төлөв (кэшгүй)
 *  POST /bookings                  — 1–4 ширээ захиалж суудлыг 30 минут түгжинэ, хариунд төлбөрийн заавар
 *  GET  /bookings?reference=<код>  — захиалгын төлөв
 * Хариу бүрийн message / error текстийг хэрэглэгчид шууд дамжуулж болно.
 * Түлхүүр зөвхөн сервер талын env-д (ITGEL_API_KEY) — git, Messenger, браузерт бүү гарга.
 */

export class ItgelError extends Error {
  /** @param {string} message хэрэглэгчид харуулж болох текст @param {string} code @param {number} status */
  constructor(message, code, status) {
    super(message);
    this.name = 'ItgelError';
    this.code = code;
    this.status = status;
  }
  /** Түр алдаа: ижил idempotency_key-ээр дахин оролдож болно */
  get retryable() {
    return this.status >= 500 || this.code === 'NETWORK' || this.code === 'TIMEOUT';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{apiKey?: string, baseUrl?: string, eventId?: string, fetchImpl?: typeof fetch, retryDelayMs?: number}} [opts]
 */
export function createItgelClient({
  apiKey = config.itgelApiKey,
  baseUrl = config.itgelApiBase,
  eventId = config.itgelEventId,
  fetchImpl = globalThis.fetch,
  retryDelayMs = 1500,
} = {}) {
  if (!apiKey) throw new Error('ITGEL_API_KEY тохируулаагүй');

  async function request(path, { method = 'GET', body, timeoutMs = 8000 } = {}) {
    let res;
    try {
      res = await fetchImpl(baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'User-Agent': 'itgel-messenger-bot/1.0',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new ItgelError('Захиалгын систем түр хариу өгсөнгүй.', timeout ? 'TIMEOUT' : 'NETWORK', 0);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      throw new ItgelError(data?.error || `Захиалгын систем алдаа буцаалаа (HTTP ${res.status}).`, data?.code || `HTTP_${res.status}`, res.status);
    }
    return data;
  }

  return {
    eventId,

    /** Ширээ бүрийн бодит төлөв */
    tables() {
      return request(`/tables?event=${encodeURIComponent(eventId)}`, { timeoutMs: 5000 });
    },

    /**
     * Ширээ захиална. Түр алдаа (503, сүлжээ) гарвал ижил түлхүүрээр нэг удаа дахин оролдоно —
     * API давхар захиалга үүсгэхгүй, анхны захиалгыг буцаана.
     * 13–48 хүн бол нэг бүсийн 2–4 хоосон ширээг нэг захиалгаар (`tables` массив) — нэг код, нэг гүйлгээ, нэг түгжээ.
     * @param {{tables?: (number|string)[], table?: number|string, guests: number, name: string, phone: string, idempotencyKey: string}} b
     * @returns {Promise<object>} booking (reference, table "07+08", tables [{label, guests}], amountText, heldUntilText, transferNote, message …)
     */
    async book({ tables, table, guests, name, phone, idempotencyKey }) {
      const list = (tables?.length ? tables : [table]).map(String);
      const body = {
        event_id: eventId,
        ...(list.length > 1 ? { tables: list } : { table: list[0] }),
        guests, name, phone, idempotency_key: idempotencyKey,
      };
      try {
        return (await request('/bookings', { method: 'POST', body })).booking;
      } catch (err) {
        if (!(err instanceof ItgelError) || !err.retryable) throw err;
        await sleep(retryDelayMs);
        return (await request('/bookings', { method: 'POST', body })).booking;
      }
    },

    /** Захиалгын төлөв (нэр, утас буцаагдахгүй) */
    async bookingStatus(reference) {
      return (await request(`/bookings?reference=${encodeURIComponent(reference)}`, { timeoutMs: 5000 })).booking;
    },
  };
}

/** @typedef {ReturnType<typeof createItgelClient>} ItgelClient */

let defaultClient;
/** env-д түлхүүр байвал нийтлэг клиент, үгүй бол null (хуучин урсгал: менежер залгана) */
export function getItgelClient() {
  if (!config.itgelApiKey) return null;
  if (!defaultClient) defaultClient = createItgelClient();
  return defaultClient;
}
