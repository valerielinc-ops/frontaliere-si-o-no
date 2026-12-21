import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isTraceRetryDue, loadCandidates, saveCandidates, scheduleTraceRetry } from '../scripts/lib/prospector/candidate-store.mjs';
import { reconcileEmployerRegistry, scheduleEmployerTraceRetry, shareEmployerResolver } from '../scripts/lib/prospector/employer-registry.mjs';

function seat(key: string, zefixId?: number, fields = {}) {
  return {
    key, name: 'Impresa fittizia AG', canton: 'TI', status: 'new',
    sources: zefixId ? ['seco', 'zefix'] : ['seco'],
    zefixId, ...fields,
  };
}

function state(candidates: Record<string, any>) {
  return { candidates, candidateAliases: { old: 'a' }, employerRegistry: undefined };
}

describe('registro datori TRACE', () => {
  it('condivide la risoluzione positiva concorrente senza ripetere contabilità e lascia le sedi separate', async () => {
    const a = seat('a', 123, { city: 'Sede A', careersUrl: 'https://fittizio.example/a', adCount: 3 });
    const b = seat('b', 123, { city: 'Sede B', careersUrl: 'https://fittizio.example/b', adCount: 5 });
    const store = state({ a, b });
    const registry = reconcileEmployerRegistry(store, {});
    const resolve = vi.fn(async () => ({
      domain: 'fittizio.example', evidence: ['title'], source: 'google_places',
      googlePlaces: { requests: 1 }, placeId: 'test',
    }));
    const observe = vi.fn();
    const share = shareEmployerResolver(registry, resolve, { observe });
    const results = await Promise.all([
      share(a, { name: a.name, city: 'Sede A' }, {}),
      share(b, { name: b.name, city: 'Sede B' }, {}),
    ]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(results.map(result => result.domain)).toEqual(['fittizio.example', 'fittizio.example']);
    expect(results.filter(result => result.googlePlaces)).toHaveLength(1);
    expect(observe.mock.calls.map(([event]) => event.outcome)).toEqual(['resolved', 'reused']);
    expect(observe.mock.calls[0][0].window).toBe(observe.mock.calls[1][0].window);
    expect(store.candidates).toEqual({ a, b });
  });

  it('separa omonimi, identificatori diversi, provenienza non attestata e domini discordanti', () => {
    const store = state({
      a: seat('a', 11), b: seat('b', 12), c: seat('c'), d: seat('d'),
      e: seat('e', 11, { sources: ['seco'] }),
      f: seat('f', 15, { domain: 'diverso.example' }),
      g: seat('g', 15, { domain: 'altro.example' }),
    });
    const registry = reconcileEmployerRegistry(store, {});
    expect([...registry.byCandidate]).toEqual([['a', 'zefix:ehra:11'], ['b', 'zefix:ehra:12']]);
    expect(registry.conflictingGroups).toBe(1);
  });

  it('corrobora il nome e cantone con dominio verificato o tenant completo e non fonde percorsi ATS', () => {
    const store = state({
      a: seat('a', undefined, { tenantHost: 'apply.refline.ch/120', trailVia: 'seco_apply_tenant' }),
      b: seat('b', undefined, { tenantHost: 'apply.refline.ch/121', trailVia: 'seco_apply_tenant' }),
      c: seat('c', undefined, { tenantHost: 'apply.refline.ch/120' }),
      d: seat('d', undefined, { domain: 'fittizio.example', domainEvidence: ['title'] }),
      e: seat('e', undefined, { domain: 'fittizio.example', domainEvidence: ['all-tokens'] }),
    });
    const registry = reconcileEmployerRegistry(store, {});
    expect(registry.byCandidate.get('a')).not.toBe(registry.byCandidate.get('b'));
    expect(registry.byCandidate.has('c')).toBe(false);
    expect(registry.byCandidate.get('d')).toBe(registry.byCandidate.get('e'));
  });

  it('riusa un negativo durante il cooldown dopo riavvio e conserva nuove prove', async () => {
    const now = Date.now();
    const a = seat('a', 12);
    const b = seat('b', 12);
    const store = state({ a, b });
    const input = { name: a.name, domainHints: ['fittizio.example'] };
    const resolve = vi.fn(async () => ({ domain: null, retryable: true, triedHints: ['fittizio.example'] }));
    const first = shareEmployerResolver(reconcileEmployerRegistry(store, {}, now), resolve, { now: () => now });
    await Promise.all([first(a, input, {}), first(b, input, {})]);
    expect(resolve).toHaveBeenCalledTimes(1);
    const persisted = JSON.parse(JSON.stringify(store));
    const restart = shareEmployerResolver(reconcileEmployerRegistry(persisted, {}, now), resolve, { now: () => now });
    const reused = await restart(b, input, {});
    expect(reused.triedHints).toEqual(['fittizio.example']);
    expect(Date.parse(reused.employerRetryAt)).toBeGreaterThan(now);
    expect(resolve).toHaveBeenCalledTimes(1);
    await restart(b, { ...input, domainHints: ['nuova-prova.example'] }, {});
    expect(resolve).toHaveBeenCalledTimes(2);
    const later = Date.parse(reused.employerRetryAt) + 1;
    const expired = shareEmployerResolver(reconcileEmployerRegistry(persisted, {}, later), resolve, { now: () => later });
    await expired(b, input, {});
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it('mantiene il registro dopo il percorso load/save di un altro stadio ed è idempotente', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'employer-registry-'));
    try {
      const file = path.join(directory, 'candidates.json');
      const a = seat('a', 123);
      const store = state({ a });
      reconcileEmployerRegistry(store, {});
      const first = store.employerRegistry;
      saveCandidates(store, file);
      const next = loadCandidates(file);
      next.candidates.a.status = 'traced';
      saveCandidates(next, file);
      const after = loadCandidates(file);
      reconcileEmployerRegistry(after, {});
      expect(after.employerRegistry).toEqual(first);
      expect(after.candidates.a.status).toBe('traced');
    } finally {
      fs.rmSync(directory, { recursive: true });
    }
  });
});

it('deduplica una query senza identità solo per input e canale identici', async () => {
  const a = seat('a');
  const b = seat('b');
  const registry = reconcileEmployerRegistry(state({ a, b }), {});
  const resolve = vi.fn(async () => ({ domain: 'fittizio.example', googlePlaces: { requests: 1 } }));
  const share = shareEmployerResolver(registry, resolve, {
    queryScope: (options: { channel: string }) => options.channel,
  });
  const input = { name: a.name, zip: '1000', domainHints: ['a.example', 'b.example'] };
  const same = await Promise.all([share(a, input, { channel: 'free' }), share(b, input, { channel: 'free' })]);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(same.filter(result => result.googlePlaces)).toHaveLength(1);
  await share(b, { ...input, zip: '2000' }, { channel: 'free' });
  await share(b, input, { channel: 'different' });
  await share(b, { ...input, domainHints: ['b.example', 'a.example'] }, { channel: 'free' });
  await share({ ...b, sources: ['web'] }, input, { channel: 'free' });
  expect(resolve).toHaveBeenCalledTimes(5);
});

it('mantiene la prova già attestata se un lookup restituisce un dominio discordante', async () => {
  const a = seat('a', 12, { domain: 'fittizio.example' });
  const b = seat('b', 12);
  const registry = reconcileEmployerRegistry(state({ a, b }), {});
  const resolve = vi.fn(async () => ({ domain: 'discordante.example', source: 'seco_apply_host' }));
  const share = shareEmployerResolver(registry, resolve);
  const input = { name: a.name };
  expect(await share(b, input, {})).toMatchObject({ domain: null, retryable: true, source: null });
  expect(await share(b, input, {})).toMatchObject({ domain: null, retryable: true });
  expect(resolve).toHaveBeenCalledTimes(1);
});


it('marca consumata una prova fresca per una sede esaurita senza aumentare i tentativi', () => {
  const now = Date.now();
  const reason = 'dominio non risolto';
  const previous = seat('a', 12, { city: 'Città precedente', traceAttempts: 12 });
  const oldRetry = scheduleTraceRetry(previous, reason, now - 86400000);
  const refreshed = { ...previous, ...oldRetry, city: 'Città nuova' };
  expect(isTraceRetryDue(refreshed, now)).toBe(true);
  const patch = scheduleEmployerTraceRetry(refreshed, reason, new Date(now + 3600000).toISOString(), now);
  const updated = { ...refreshed, ...patch };
  expect(updated.traceAttempts).toEqual(refreshed.traceAttempts);
  expect(updated.traceLastAttemptAt).toEqual(refreshed.traceLastAttemptAt);
  expect(isTraceRetryDue(updated, now)).toBe(false);
});

it('non condivide i lookup con opzioni non supportate, anche per lo stesso EHRA', async () => {
  const a = seat('a', 12);
  const b = seat('b', 12);
  const registry = reconcileEmployerRegistry(state({ a, b }), {});
  const resolve = vi.fn(async () => ({ domain: null, retryable: false }));
  const share = shareEmployerResolver(registry, resolve);
  await share(a, { name: a.name }, { minScore: 3 });
  await share(b, { name: a.name }, { minScore: 5 });
  expect(resolve).toHaveBeenCalledTimes(2);
});

it('il giro manuale per chiave riprova una volta mentre il giro ordinario riusa il negativo', async () => {
  const now = Date.now();
  const a = seat('a', 120);
  const store = state({ a });
  const input = { name: a.name };
  const resolve = vi.fn(async () => ({ domain: null, retryable: true }));
  const initial = shareEmployerResolver(reconcileEmployerRegistry(store, {}, now), resolve, { now: () => now });
  await initial(a, input, {});
  resolve.mockClear();
  const persisted = JSON.parse(JSON.stringify(store));
  const registry = reconcileEmployerRegistry(persisted, {}, now);
  const scheduled = shareEmployerResolver(registry, resolve, { now: () => now });
  expect((await scheduled(a, input, {})).employerRetryAt).toBeDefined();
  expect(resolve).not.toHaveBeenCalled();
  const manual = shareEmployerResolver(registry, resolve, { manual: true, now: () => now });
  await manual(a, input, {});
  expect(resolve).toHaveBeenCalledTimes(1);
});
