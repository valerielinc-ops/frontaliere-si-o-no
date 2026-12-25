// The threads that clean job descriptions while the render thread writes pages.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';

import { CanonicalFallbackPool, type CanonicalFallbackTuple } from '../build-plugins/shared/canonicalFallbackPool';
import { canonicalizeFallbackCleaned } from '../services/jobs/canonicalFallback';

const tuple = (n: number): CanonicalFallbackTuple => ({
  key: `k${n}`,
  description: `Aufgaben\n- Sie planen Einsatz ${n} und beraten Kundinnen\n- Sie führen das Team\nAnforderungen: Erfahrung im Verkauf, Deutsch und Italienisch. Wir bieten ${n} Wochen Ferien.`,
  requirements: [`Berufserfahrung ${n}`, 'Führerausweis'],
});

class FakeWorker extends EventEmitter {
  refs: string[] = [];
  received: Array<{ id: number; request: CanonicalFallbackTuple[] }> = [];
  postMessage(message: { id: number; request: CanonicalFallbackTuple[] }) { this.received.push(message); }
  ref() { this.refs.push('ref'); }
  unref() { this.refs.push('unref'); }
  async terminate() { this.emit('exit', 1); return 1; }
  answer(message = this.received.shift()!) {
    this.emit('message', { id: message.id, result: message.request.map(({ key }) => ({ key, cleaned: key })) });
  }
}
function fakePool(size: number) {
  const workers: FakeWorker[] = [];
  const pool = new CanonicalFallbackPool(size, () => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as never;
  });
  return { pool, workers };
}

describe('CanonicalFallbackPool', () => {
  it('returns from real threads what the render thread would compute, batch after batch', async () => {
    const pool = new CanonicalFallbackPool(2);
    try {
      const batches = [Array.from({ length: 5 }, (_, n) => tuple(n)), [], [tuple(9)]];
      const results = await Promise.all(batches.map((batch) => pool.clean(batch)));
      results.forEach((entries, i) => {
        const byKey = new Map(entries.map(({ key, cleaned }) => [key, cleaned]));
        expect(byKey.size).toBe(batches[i].length);
        for (const { key, description, requirements } of batches[i]) {
          expect(byKey.get(key)).toEqual(canonicalizeFallbackCleaned(description, requirements));
        }
      });
    } finally { await pool.close(); }
  }, 60_000);

  it('keeps the process alive only while a batch is out', async () => {
    const { pool, workers: [worker] } = fakePool(1);
    const [first, second] = [pool.clean([tuple(1)]), pool.clean([tuple(2)])];
    expect(worker.refs).toEqual(['unref', 'ref']);
    worker.answer();
    await first;
    expect(worker.refs).toEqual(['unref', 'ref']);
    worker.answer();
    expect((await second).map(({ key }) => key)).toEqual(['k2']);
    expect(worker.refs).toEqual(['unref', 'ref', 'unref']);
  });

  it('a thread that dies rejects its batch and the later ones, without a hang', async () => {
    const { pool, workers } = fakePool(2);
    const out = pool.clean([tuple(1), tuple(2)]);
    workers[1].emit('exit', 137);
    await expect(out).rejects.toThrow('exited with code 137');
    await expect(pool.clean([tuple(3), tuple(4)])).rejects.toThrow('exited with code 137');
  });

  it('closing with a batch out rejects it', async () => {
    const { pool } = fakePool(1);
    const out = pool.clean([tuple(1)]);
    const rejected = expect(out).rejects.toThrow('closed');
    await pool.close();
    await rejected;
  });
});
