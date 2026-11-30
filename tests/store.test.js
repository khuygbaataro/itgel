import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, RedisStore, acquireUserLock, appendHistory, getFullTables, setFullTables } from '../src/store.js';

/** Upstash Redis-ийн (automaticDeserialization: false) зан төлөвийг дуурайсан хуурамч client */
class FakeUpstash {
  constructor() { this.kv = new Map(); this.lists = new Map(); }
  async get(k) { return this.kv.has(k) ? this.kv.get(k) : null; }
  async set(k, v, opts = {}) {
    if (opts.nx && this.kv.has(k)) return null;
    this.kv.set(k, String(v));
    return 'OK';
  }
  async del(k) { this.kv.delete(k); this.lists.delete(k); return 1; }
  async incrby(k, by) { const n = Number(this.kv.get(k) || 0) + by; this.kv.set(k, String(n)); return n; }
  async expire() { return 1; }
  async lpush(k, v) { const l = this.lists.get(k) || []; l.unshift(String(v)); this.lists.set(k, l); return l.length; }
  async ltrim(k, a, b) { this.lists.set(k, (this.lists.get(k) || []).slice(a, b + 1)); return 'OK'; }
  async lrange(k, a, b) { return (this.lists.get(k) || []).slice(a, b + 1); }
  async ping() { return 'PONG'; }
}

for (const [name, make] of [['memory', () => new MemoryStore()], ['redis', () => new RedisStore(new FakeUpstash())]]) {
  test(`${name}: үндсэн үйлдлүүд`, async () => {
    const s = make();
    await s.set('obj', { a: 1, phone: '99112233' });
    assert.deepEqual(await s.get('obj'), { a: 1, phone: '99112233' });
    await s.set('str', 'GU-ABC234');
    assert.equal(await s.get('str'), 'GU-ABC234');
    await s.set('numstr', '99112233'); // тоо шиг string string хэвээр үлдэх ёстой
    assert.equal(await s.get('numstr'), '99112233');
    assert.equal(await s.get('missing'), null);

    assert.equal(await s.setIfAbsent('nx', 1, 60), true);
    assert.equal(await s.setIfAbsent('nx', 1, 60), false);

    assert.equal(await s.incr('c', 1, 60), 1);
    assert.equal(await s.incr('c', 5, 60), 6);
    assert.equal(Number(await s.get('c')), 6);

    for (const id of ['a', 'b', 'c']) await s.lpush('l', id, 2);
    assert.deepEqual(await s.lrange('l', 10), ['c', 'b']);

    await s.del('obj');
    assert.equal(await s.get('obj'), null);
  });

  test(`${name}: түүх, дүүрсэн ширээ`, async () => {
    const s = make();
    await appendHistory('u', [{ role: 'assistant', content: 'x' }], s); // эхний assistant хасагдана
    assert.equal((await appendHistory('u', [{ role: 'user', content: 'hi' }], s)).length, 1);
    assert.deepEqual(await getFullTables(s), [7, 8, 9, 16, 22, 23, 24]); // анхны утга
    assert.deepEqual(await setFullTables([3, 41, 3, 1, 0], s), [1, 3]);
    assert.deepEqual(await getFullTables(s), [1, 3]);
    assert.deepEqual(await setFullTables([], s), []);
    assert.deepEqual(await getFullTables(s), []); // хоосон жагсаалт анхны утга руу буцахгүй
  });

  test(`${name}: түгжээ дараалуулна`, async () => {
    const s = make();
    const order = [];
    const job = async (label, ms) => {
      const release = await acquireUserLock('u1', { s, waitMs: 5000 });
      order.push(`${label}-start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${label}-end`);
      await release();
    };
    await Promise.all([job('a', 300), new Promise((r) => setTimeout(r, 20)).then(() => job('b', 10))]);
    assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
  });
}
