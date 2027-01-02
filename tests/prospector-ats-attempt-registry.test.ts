import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { openAttemptRegistry, registryWarning } from '../scripts/lib/prospector/ats-attempt-registry.mjs';
import { observeHistoricalAtsKeys, runVerifyCh } from '../scripts/lib/prospector/commoncrawl-ats-ch-observer.mjs';

const personio = 'personio.com';
const refline = 'refline.ch';
const host = (index: number) => `fixture${index}.jobs.personio.com`;
const newCredentials = () => ({
  client_email: 'job@example.invalid',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
});
const credentials = newCredentials();
const keys = { [personio]: Array.from({ length: 12 }, (_, i) => host(i)), [refline]: ['0007', '0008'] };
const snapshots = {
  platforms: { platforms: { [personio]: {}, [refline]: {} } },
  candidates: { candidates: {} },
  crawlers: [],
  checkoutSha: 'a'.repeat(40),
};
const privateBucket = {
  iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } },
  lifecycle: { rule: [{ action: { type: 'Delete' }, condition: { age: 90 } }] },
  softDeletePolicy: { retentionDurationSeconds: '0' },
};

function fakeStorage({ bucket = privateBucket as object, objects = new Map<string, string>() } = {}) {
  const fetchImpl = vi.fn(async (raw: string, init: RequestInit = {}) => {
    const url = new URL(raw);
    if (init.method === 'POST') {
      const name = url.searchParams.get('name')!;
      expect(url.searchParams.get('ifGenerationMatch')).toBe('0');
      if (objects.has(name)) return new Response(null, { status: 412 });
      objects.set(name, String(init.body));
      return Response.json({ generation: '1' });
    }
    return url.pathname.endsWith('/o')
      ? Response.json({ items: [...objects.keys()].map((name) => ({ name })) })
      : Response.json(bucket);
  });
  return { objects, fetchImpl };
}

const options = (storage: { fetchImpl: unknown }, extra = {}) => ({
  credentials, checkpoint: 'CC-MAIN-2026-51', accessToken: async () => 'token', sleep: async () => {},
  now: new Date('2099-01-02T00:00:00Z'), fetchImpl: storage.fetchImpl as typeof fetch, ...extra,
});

function verifyCh(storage: { fetchImpl: unknown }, extra = {}) {
  let now = 0;
  const fetched: string[] = [];
  const fetchImpl = async (url: string) => {
    fetched.push(url);
    return new Response(null, { status: 404 });
  };
  const report = runVerifyCh('50923451028', {
    loadInventory: async () => snapshots,
    extract: async () => ({
      keys,
      index: {
        locator_run: '50923451028', crawl: 'CC-MAIN-2026-51', groups: 2, requests: 13,
        manifest_bytes: 10, metadata_range_bytes: 20, chunk_bytes: 70, total_http_body_bytes: 100,
      },
    }),
    observe: (input: typeof keys, sources: typeof snapshots, _selected: unknown, sampling: object) =>
      observeHistoricalAtsKeys(input, sources, {
        ...sampling, fetchImpl, clock: () => now, sleep: async (ms: number) => { now += ms; },
      }),
    openRegistry: (input: typeof keys, registryOptions: object) =>
      openAttemptRegistry(input, { ...options(storage, extra), ...registryOptions }),
  });
  return report.then((output: any) => ({ output, fetched: fetched.filter((url) => !url.endsWith('/robots.txt')) }));
}

describe('private registry of ATS attempts', () => {
  it('does not repeat in the second run the tenants attempted in the first', async () => {
    const storage = fakeStorage();
    const first = await verifyCh(storage);
    expect(first.output.registry).toMatchObject({ status: 'ok', known: 0, recorded: 7, write_failed: 0 });
    const second = await verifyCh(storage);
    expect(second.output.registry).toMatchObject({ status: 'ok', known: 7, recorded: 5 });
    expect(second.output.live.providers[personio]).toMatchObject({ excluded: 5, selected: 5 });
    expect(second.output.live.providers[refline]).toMatchObject({ excluded: 2, selected: 0 });
    expect(second.fetched.filter((url) => first.fetched.includes(url))).toEqual([]);
    expect(second.fetched).toHaveLength(5);
  });

  it('stores keyed fingerprints and the synthetic outcome only', async () => {
    const storage = fakeStorage();
    const { output } = await verifyCh(storage);
    const stored = JSON.stringify([...storage.objects]);
    expect(stored).not.toMatch(/fixture\d|0007|0008/);
    expect(JSON.stringify(output)).not.toMatch(/fixture\d|0007|0008|ats-attempts/);
    for (const body of storage.objects.values()) {
      expect(Object.keys(JSON.parse(body))).toEqual(['version', 'provider', 'period', 'outcome', 'reason', 'checkpoint']);
    }
    const other = fakeStorage();
    await verifyCh(other, { credentials: newCredentials() });
    expect([...other.objects.keys()].filter((name) => storage.objects.has(name))).toEqual([]);
  });

  it('says that attempts stored with another key cannot be compared', async () => {
    const storage = fakeStorage();
    await verifyCh(storage);
    const { output } = await verifyCh(storage, { credentials: newCredentials() });
    expect(output.registry).toMatchObject({ status: 'ok', known: 0, other_key: 7 });
    expect(registryWarning(output.registry)).toContain("7 tentativi registrati con un'altra chiave");
  });

  it.each([
    ['public bucket', { ...privateBucket, iamConfiguration: { publicAccessPrevention: 'inherited', uniformBucketLevelAccess: { enabled: true } } }],
    ['no expiry', { ...privateBucket, lifecycle: undefined }],
    ['expiry on a prefix only', { ...privateBucket, lifecycle: { rule: [{ action: { type: 'Delete' }, condition: { age: 90, matchesPrefix: ['x/'] } }] } }],
    ['recoverable deletions', { ...privateBucket, softDeletePolicy: { retentionDurationSeconds: '604800' } }],
  ])('keeps the historical selection and writes nothing with %s', async (_, bucket) => {
    const storage = fakeStorage({ bucket });
    const { output } = await verifyCh(storage);
    expect(output.registry).toMatchObject({ status: 'unavailable', reason: 'bucket_policy' });
    expect(registryWarning(output.registry)).toContain('bucket_policy');
    expect(output.live.providers[personio]).toMatchObject({ selected: 5 });
    expect(output.live.providers[personio]).not.toHaveProperty('excluded');
    expect(storage.objects.size).toBe(0);
  });

  it.each([
    ['http_403', async () => new Response(null, { status: 403 }), 1],
    ['http_503', async () => new Response(null, { status: 503 }), 3],
    ['network_error', async () => { throw new TypeError('synthetic-sensitive-message'); }, 3],
  ])('reports %s after bounded tries', async (reason, fetchImpl, tries) => {
    const { output } = await verifyCh({ fetchImpl });
    expect(output.registry).toEqual({ status: 'unavailable', period: '2099-01', requests: tries, reason });
    expect(output.live.providers[personio].selected).toBe(5);
  });

  it('refuses a truncated or foreign listing instead of reading it as empty', async () => {
    const foreign = fakeStorage({ objects: new Map([['ats-attempts/v1/altro.json', '{}']]) });
    expect((await openAttemptRegistry(keys, options(foreign))).report).toMatchObject({ status: 'unavailable', reason: 'invalid_listing' });
    const endless = {
      fetchImpl: async (url: string) => Response.json(new URL(url).pathname.endsWith('/o') ? { nextPageToken: 'x' } : privateBucket),
    };
    expect((await openAttemptRegistry(keys, options(endless))).report).toMatchObject({ status: 'unavailable', reason: 'too_many_entries' });
  });

  it('survives missing credentials, a failed token and a token that never arrives', async () => {
    const storage = fakeStorage();
    const open = (extra: object) => openAttemptRegistry(keys, options(storage, extra)).then(({ report }) => (report as any).reason);
    await expect(open({ credentials: null })).resolves.toBe('credentials_missing');
    await expect(open({ accessToken: async () => { throw new Error('x'); } })).resolves.toBe('token');
    await expect(open({ accessToken: () => new Promise(() => {}), phaseMs: 20 })).resolves.toBe('timeout');
    expect(storage.fetchImpl).not.toHaveBeenCalled();
  });

  it('treats a repeated write as done and counts a failed one', async () => {
    const storage = fakeStorage();
    const attempt = { provider: refline, key: '0007', outcome: 'unavailable', reason: 'http_error' };
    const registry = await openAttemptRegistry(keys, options(storage));
    await registry.record([attempt]);
    await registry.record([attempt]);
    expect(registry.report).toMatchObject({ status: 'ok', recorded: 1, already_recorded: 1 });
    expect(registryWarning(registry.report)).toBeNull();
    storage.fetchImpl.mockImplementation(async () => new Response(null, { status: 403 }));
    await registry.record([{ ...attempt, key: '0008' }]);
    expect(registry.report).toMatchObject({ status: 'partial', write_failed: 1 });
    expect(registryWarning(registry.report)).toContain('1 tentativi non registrati');
  });
});
