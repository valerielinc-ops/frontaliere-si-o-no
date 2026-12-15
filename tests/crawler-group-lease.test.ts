import { describe, expect, it, vi } from 'vitest';
import {
  CRAWLER_GROUP_LEASE_BUSY_EXIT,
  CRAWLER_GROUP_LEASE_UNKNOWN_EXIT,
  acquireCrawlerGroupLease,
  normalizeGroupFile,
  releaseCrawlerGroupLease,
  runCli,
} from '../scripts/lib/crawler-group-lease.mjs';

const quiet = { warn: vi.fn(), error: vi.fn(), log: vi.fn() };

describe('lease di gruppo crawler fuori da GitHub Actions', () => {
  it('normalizza i nomi di gruppo e rifiuta i resti', () => {
    expect(normalizeGroupFile('7')).toBe('crawler-group-07.yml');
    expect(normalizeGroupFile('07')).toBe('crawler-group-07.yml');
    expect(normalizeGroupFile('crawler-group-25.yml')).toBe('crawler-group-25.yml');
    expect(() => normalizeGroupFile('../x')).toThrow();
  });

  it('acquisisce il documento ci_leases/crawler-group-live-NN con TTL di 6 ore', async () => {
    const acquire = vi.fn(async () => ({ acquired: true }));
    const result = await acquireCrawlerGroupLease('07', { acquire, logger: quiet });
    expect(result).toMatchObject({ ok: true, reason: 'acquired' });
    expect(result.leaseDoc).toMatch(/crawler-group-live-07/);
    expect(acquire.mock.calls[0][0].ttlMs).toBe(6 * 60 * 60 * 1000);
  });

  it('occupato: non parte (exit 3), e non rilascia quello degli altri', async () => {
    const acquire = vi.fn(async () => ({ acquired: false, busy: true, reason: 'active_owner', holder: { owner: 'altro' } }));
    const result = await acquireCrawlerGroupLease('07', { acquire, logger: quiet });
    expect(result).toMatchObject({ ok: false, reason: 'busy' });
    expect(await runCli(['acquire', '07'], { acquire, logger: quiet })).toBe(CRAWLER_GROUP_LEASE_BUSY_EXIT);
  });

  it('errore transitorio: ritenta e poi dichiara lo stato ignoto (exit 4)', async () => {
    const acquire = vi.fn(async () => ({ acquired: false, transientError: true, error: 'timeout' }));
    const sleep = vi.fn(async () => undefined);
    const result = await acquireCrawlerGroupLease('07', { acquire, sleep, logger: quiet });
    expect(result).toMatchObject({ ok: false, reason: 'unknown' });
    expect(acquire.mock.calls.length).toBeGreaterThan(1);
    expect(await runCli(['acquire', '07'], { acquire, sleep, logger: quiet })).toBe(CRAWLER_GROUP_LEASE_UNKNOWN_EXIT);
  });

  it('un errore dell\'API non diventa un\'acquisizione', async () => {
    const acquire = vi.fn(async () => { throw new Error('boom'); });
    expect(await acquireCrawlerGroupLease('07', { acquire, logger: quiet })).toMatchObject({ ok: false, reason: 'unknown' });
  });

  it('il rilascio non fa mai fallire il gruppo', async () => {
    const release = vi.fn(async () => { throw new Error('boom'); });
    expect(await releaseCrawlerGroupLease('07', { release, logger: quiet })).toMatchObject({ ok: false });
    expect(await runCli(['release', '07'], { release, logger: quiet })).toBe(0);
  });

  it('uso errato = exit 2', async () => {
    expect(await runCli([], { logger: quiet })).toBe(2);
    expect(await runCli(['acquire', '07', '-5'], { logger: quiet })).toBe(2);
  });
});
