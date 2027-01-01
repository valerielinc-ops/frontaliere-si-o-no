import { describe, expect, it, vi } from 'vitest';
import {
  classifyHistoricalKeys,
  observeHistoricalAtsKeys,
} from '../scripts/lib/prospector/commoncrawl-ats-ch-observer.mjs';

const personio = 'personio.com';
const refline = 'refline.ch';
const personioHost = (label: string) => `${label}.jobs.personio.com`;
const snapshots = {
  platforms: {
    platforms: {
      [personio]: { hostSamples: [personioHost('p4')], hostEmployers: { [personioHost('owned')]: ['example.invalid'] } },
      [refline]: { pathHits: { '/03': 1 }, hostEmployers: { 'apply.refline.ch': ['example.invalid'] } },
    },
  },
  candidates: {
    candidates: {
      pending: { applyHosts: ['apply.refline.ch', personioHost('pending')], careersUrl: 'https://apply.refline.ch/02/positions.html' },
    },
  },
  crawlers: [{ seedUrls: ['https://apply.refline.ch/01/positions.html'] }],
};

const feed = (title = 'Tecnico collaudi', office = 'Lugano', employer = 'Officina Dimostrativa SA') =>
  `<workzag-jobs><position><id>0012</id><name>${title}</name><office>${office}</office><subcompany>${employer}</subcompany></position></workzag-jobs>`;
const listing = (title = 'Tecnico collaudi', workplace = 'Lugano', tenant = '0007') =>
  `<title>Officina Dimostrativa SA</title><table><tr><td class="position"><a href="https://apply.refline.ch/${tenant}/0010/pub/02/index.html">${title}</a></td><td class="workplace">${workplace}</td></tr></table>`;

function detail(overrides = {}) {
  const addr = { addressCountry: 'CH', addressLocality: 'Lugano', postalCode: '6900', streetAddress: 'Via Fittizia 1' };
  const posting = {
    '@type': 'JobPosting',
    title: 'Tecnico collaudi',
    hiringOrganization: { name: 'Officina Dimostrativa SA' },
    jobLocation: { address: addr },
    ...overrides,
  };
  return `<script type="application/ld+json">${JSON.stringify(posting)}</script>`;
}

function transport(routes: Record<string, string | Response | Error>) {
  let now = Date.now();
  const starts: number[] = [];
  const fetchImpl = vi.fn(async (url: string, opts: RequestInit) => {
    starts.push(now);
    expect(opts.method).toBe('GET');
    expect(opts.redirect).toBe('manual');
    const body = routes[url];
    if (body instanceof Error) throw body;
    return typeof body === 'string' ? new Response(body) : body ?? new Response(null, { status: 404 });
  });
  return {
    fetchImpl,
    starts,
    clock: () => now,
    sleep: async (ms: number) => { now += ms; },
  };
}

describe('P11 onboard CH observation', () => {
  it('deduplicates canonical keys against crawler, candidate and separate P4 evidence', () => {
    const result = classifyHistoricalKeys({
      [personio]: ['zeta', 'epsilon', 'delta', 'gamma', 'beta', 'alpha', 'owned', 'pending', 'p4', 'alpha'].map(personioHost),
      [refline]: ['01', '02', '03', '0007', '07', '0007'],
    }, snapshots);
    expect(result[personio].report).toEqual({ historical_unique: 9, associated_or_crawler: 1, candidate: 1, p4_sample: 1, unseen: 6 });
    expect(result[personio].selected).toEqual(['alpha', 'beta', 'delta', 'epsilon', 'gamma'].map(personioHost));
    expect(result[refline].report).toEqual({ historical_unique: 5, associated_or_crawler: 1, candidate: 1, p4_sample: 1, unseen: 2 });
    expect(result[refline].selected).toEqual(['0007', '07']);
    expect(() => classifyHistoricalKeys({ [personio]: ['fake.personio.com'], [refline]: [] }, snapshots)).toThrow();
  });

  it('requires an open posting and consistent structured CH workplace for both providers', async () => {
    const host = personioHost('new');
    const t = transport({
      [`https://${host}/xml`]: feed(),
      [`https://${host}/job/0012`]: detail(),
      'https://apply.refline.ch/0007/positions.html': listing(),
      'https://apply.refline.ch/0007/0010/pub/02/index.html': detail(),
    });
    const output = await observeHistoricalAtsKeys({ [personio]: [host], [refline]: ['0007'] }, snapshots, t);
    expect(output.providers[personio].confirmed_ch).toBe(1);
    expect(output.providers[refline].confirmed_ch).toBe(1);
    expect(output.requests).toBe(6);
    for (const [index, start] of t.starts.entries()) {
      if (index > 0) expect(start - t.starts[index - 1]).toBeGreaterThanOrEqual(1000);
    }
    expect(JSON.stringify(output)).not.toMatch(/0007|0012|Lugano|Officina|https:/);
  });

  it.each([
    ['expired', detail({ validThrough: new Date(Date.now() - 86_400_000).toISOString() })],
    ['generic location', detail({ jobLocation: { address: { addressCountry: 'CH', addressLocality: 'Svizzera' } } })],
    ['foreign location', detail({ jobLocation: { address: { addressCountry: 'IT' } } })],
    ['unrelated employer', detail({ hiringOrganization: { name: 'Altra organizzazione' } })],
  ])('leaves %s inconclusive', async (_, html) => {
    const host = personioHost('new');
    const t = transport({ [`https://${host}/xml`]: feed(), [`https://${host}/job/0012`]: html });
    const output = await observeHistoricalAtsKeys({ [personio]: [host], [refline]: [] }, snapshots, t);
    expect(output.providers[personio].confirmed_ch).toBe(0);
    expect(output.providers[personio].inconclusive).toBe(1);
    expect(output.providers[personio].terminal_reasons).toEqual({ insufficient_proof: 1 });
  });

  it('does not fetch spontaneous or robots-denied jobs or follow a redirect', async () => {
    const a = personioHost('aaa');
    const b = personioHost('bbb');
    const c = personioHost('ccc');
    const t = transport({
      [`https://${a}/xml`]: feed('Candidatura spontanea'),
      [`https://${b}/robots.txt`]: 'User-agent: *\nDisallow: /xml',
      [`https://${c}/xml`]: new Response(null, { status: 302, headers: { Location: 'https://example.invalid/' } }),
      'https://apply.refline.ch/0007/positions.html': listing('Initiativbewerbung'),
    });
    const output = await observeHistoricalAtsKeys({ [personio]: [a, b, c], [refline]: ['0007'] }, snapshots, t);
    expect(output.providers[personio].confirmed_ch + output.providers[refline].confirmed_ch).toBe(0);
    expect(output.providers[personio].terminal_reasons).toEqual({
      insufficient_proof: 1, robots_denied: 1, redirect: 1,
    });
    expect(t.fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      `https://${a}/robots.txt`, `https://${a}/xml`, `https://${b}/robots.txt`,
      `https://${c}/robots.txt`, `https://${c}/xml`,
      'https://apply.refline.ch/robots.txt', 'https://apply.refline.ch/0007/positions.html',
    ]);
  });

  it('reads no robots.txt with CRAWLER_RESPECT_ROBOTS=0, still one request at a time', async () => {
    vi.stubEnv('CRAWLER_RESPECT_ROBOTS', '0');
    try {
      const host = personioHost('new');
      const t = transport({
        [`https://${host}/robots.txt`]: 'User-agent: *\nDisallow: /',
        [`https://${host}/xml`]: feed(),
        [`https://${host}/job/0012`]: detail(),
      });
      const output = await observeHistoricalAtsKeys({ [personio]: [host], [refline]: [] }, snapshots, t);
      expect(output.providers[personio].confirmed_ch).toBe(1);
      expect(t.fetchImpl.mock.calls.map(([url]) => url)).toEqual([`https://${host}/xml`, `https://${host}/job/0012`]);
      expect(t.starts[1] - t.starts[0]).toBeGreaterThanOrEqual(1000);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('caps the sample and measured GETs and declines oversized declarations', async () => {
    const hosts = Array.from({ length: 7 }, (_, i) => personioHost(`x${i}`));
    const tenants = Array.from({ length: 7 }, (_, i) => `000${i + 10}`);
    const routes: Record<string, string> = {};
    for (const host of hosts) {
      routes[`https://${host}/xml`] = feed();
      routes[`https://${host}/job/0012`] = detail();
    }
    for (const tenant of tenants) {
      routes[`https://apply.refline.ch/${tenant}/positions.html`] = listing(undefined, undefined, tenant);
      routes[`https://apply.refline.ch/${tenant}/0010/pub/02/index.html`] = detail();
    }
    const t = transport(routes);
    const output = await observeHistoricalAtsKeys({ [personio]: hosts, [refline]: tenants }, snapshots, t);
    expect(output.providers[personio].selected).toBe(5);
    expect(output.providers[refline].selected).toBe(5);
    expect(output.requests).toBe(26);

    const first = hosts[0];
    const oversized = transport({
      [`https://${first}/xml`]: new Response(feed(), { headers: { 'Content-Length': '524289' } }),
    });
    const refused = await observeHistoricalAtsKeys({ [personio]: [first], [refline]: [] }, snapshots, oversized);
    expect(refused.requests).toBe(2);
    expect(refused.body_bytes).toBe(0);
    expect(refused.providers[personio].terminal_reasons).toEqual({ resource_limit: 1 });
    expect(refused.providers[personio].confirmed_ch).toBe(0);

    const streamed = transport({ [`https://${first}/xml`]: 'x'.repeat(600000) });
    const overflow = await observeHistoricalAtsKeys({ [personio]: [first], [refline]: [] }, snapshots, streamed);
    expect(overflow.body_bytes).toBe(512 * 1024);
    expect(overflow.requests).toBe(2);
    expect(overflow.providers[personio].confirmed_ch).toBe(0);
  });

  it('reconciles one terminal reason per selection across listing, robots and detail failures', async () => {
    const [invalid, network, timeout, badRobots, missingDetail] = ['broken', 'failed', 'slow', 'policy', 'missing'].map(personioHost);
    const t = transport({
      [`https://${invalid}/xml`]: '<invalid',
      [`https://${network}/xml`]: new Error('synthetic-sensitive-message'),
      [`https://${timeout}/xml`]: new DOMException('synthetic-sensitive-message', 'TimeoutError'),
      [`https://${badRobots}/robots.txt`]: '<html>Not a robots file</html>',
      [`https://${missingDetail}/xml`]: feed(),
      'https://apply.refline.ch/0007/positions.html': listing(),
      'https://apply.refline.ch/0007/0010/pub/02/index.html': detail(),
    });
    const output = await observeHistoricalAtsKeys({
      [personio]: [invalid, network, timeout, badRobots, missingDetail], [refline]: ['0007'],
    }, snapshots, t);
    expect(output.providers[personio]).toMatchObject({
      selected: 5, unavailable: 4, inconclusive: 1, confirmed_ch: 0, aggregator: 0,
      terminal_reasons: {
        invalid_format: 1, network_error: 1, timeout: 1, robots_policy: 1, http_error: 1,
      },
    });
    expect(output.providers[refline]).toMatchObject({ selected: 1, terminal_reasons: { confirmed_ch: 1 } });
    expect(output.requests).toBe(13);
    expect(JSON.stringify(output)).not.toMatch(/synthetic-sensitive-message|jobs\.personio|0007|Officina/);
  });

  it('samples deterministically in opt-in mode after excluding previously attempted keys', async () => {
    const hosts = Array.from({ length: 12 }, (_, i) => personioHost(`sample${i}`));
    const keys = { [personio]: hosts, [refline]: ['0007', '07', '0007'] };
    const sampling = {
      period: '2099-01',
      excluded: { [personio]: new Set([hosts[5]]), [refline]: new Set(['0007']) },
    };
    const selected = classifyHistoricalKeys(keys, snapshots, sampling);
    expect(selected).toEqual(classifyHistoricalKeys({
      [personio]: [...hosts].reverse(), [refline]: [...keys[refline]].reverse(),
    }, snapshots, sampling));
    expect(selected[personio].selected).toHaveLength(5);
    expect(selected[personio].selected).not.toContain(hosts[5]);
    expect(selected[personio].selected).not.toEqual(classifyHistoricalKeys(keys, snapshots)[personio].selected);
    expect(classifyHistoricalKeys(keys, snapshots, { ...sampling, period: '2099-02' })[personio].selected)
      .not.toEqual(selected[personio].selected);
    expect(() => classifyHistoricalKeys(keys, snapshots, { period: '2099-01' })).toThrow('Invalid ATS sampling options');

    const t = transport({});
    const output = await observeHistoricalAtsKeys(keys, snapshots, { ...t, sampling });
    expect(output.providers[personio]).toMatchObject({ unseen: 12, excluded: 1, selected: 5 });
    expect(output.providers[refline]).toMatchObject({ unseen: 2, excluded: 1, selected: 1 });
    expect(output.requests).toBe(12);
    expect(t.fetchImpl.mock.calls.map(([url]) => url).join(' ')).not.toMatch(/sample5\.|\/0007\//);
  });

  it('leaves conflicting Personio companies and Refline listing workplaces unconfirmed', async () => {
    const host = personioHost('multiple');
    const aggregate = feed().replace('</workzag-jobs>', '')
      + feed(undefined, undefined, 'Altra organizzazione').replace('<workzag-jobs>', '');
    const t = transport({
      [`https://${host}/xml`]: aggregate,
      'https://apply.refline.ch/0007/positions.html': listing(undefined, 'Zürich'),
      'https://apply.refline.ch/0007/0010/pub/02/index.html': detail(),
    });
    const output = await observeHistoricalAtsKeys({ [personio]: [host], [refline]: ['0007'] }, snapshots, t);
    expect(output.providers[personio].aggregator).toBe(1);
    expect(output.providers[refline].inconclusive).toBe(1);
    expect(output.requests).toBe(5);
  });
});

describe('P11 private Parquet bridge', () => {
  const fakeRun = '50923451028';
  const index = {
    locator_run: fakeRun, crawl: 'CC-MAIN-2026-51', groups: 2, requests: 13,
    manifest_bytes: 10, metadata_range_bytes: 20, chunk_bytes: 70, total_http_body_bytes: 100,
  };

  it('captures only the private descriptor with bounded size and redacts child failures', async () => {
    const { readPrivateObservation } = await import('../scripts/lib/prospector/commoncrawl-ats-ch-observer.mjs');
    const placeholder = 'synthetic-private-child-output';
    const payload = { keys: { [personio]: [personioHost('hidden')], [refline]: ['0012'] }, index };
    const fixture = `const {writeFileSync}=require('node:fs'); process.stdout.write('${placeholder}'); process.stderr.write('${placeholder}'); writeFileSync(3, ${JSON.stringify(JSON.stringify(payload))});`;
    await expect(readPrivateObservation(fakeRun, { executable: process.execPath, args: ['-e', fixture] })).resolves.toEqual(payload);
    const pythonFixture = [
      'import os, stat, sys',
      'mode = os.fstat(3).st_mode',
      'assert stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)',
      'os.write(3, sys.argv[1].encode("ascii"))',
    ].join('\n');
    await expect(readPrivateObservation(fakeRun, {
      executable: 'python3', args: ['-I', '-c', pythonFixture, JSON.stringify(payload)],
    })).resolves.toEqual(payload);
    const secretError = `process.stderr.write('${placeholder}'); process.exitCode = 2;`;
    await expect(readPrivateObservation(fakeRun, { executable: process.execPath, args: ['-e', secretError] }))
      .rejects.toThrow(/^Private ATS extraction failed$/);
    const oversize = "require('node:fs').writeFileSync(3, Buffer.alloc(262145, 97));";
    await expect(readPrivateObservation(fakeRun, { executable: process.execPath, args: ['-e', oversize] }))
      .rejects.toThrow(/^Private ATS extraction failed$/);
    expect(() => readPrivateObservation(placeholder)).toThrow(/^Unknown observation locator$/);
  });

  it('uses a tracked-only receipt and reports separate index and live budgets', async () => {
    const { runVerifyCh } = await import('../scripts/lib/prospector/commoncrawl-ats-ch-observer.mjs');
    const host = personioHost('privatefixture');
    const t = transport({
      [`https://${host}/xml`]: feed(),
      [`https://${host}/job/0012`]: detail(),
    });
    const raw = {
      keys: { [personio]: [host, personioHost('p4')], [refline]: ['03'] },
      index: { ...index, unused: 'https://fixture.invalid/private' },
    };
    const loadInventory = vi.fn(async () => ({ ...snapshots, checkoutSha: 'a'.repeat(40) }));
    const extract = vi.fn(async () => raw);
    const observe = vi.fn(async (keys, sources) => observeHistoricalAtsKeys(keys, sources, t));
    const output = await runVerifyCh(fakeRun, { loadInventory, extract, observe });
    expect(output.inventory).toMatchObject({
      scope: 'tracked_checkout_only',
      complete_production_inventory: false,
      novelty: 'unseen_in_loaded_inventories_only',
    });
    expect(output.parquet).toEqual(index);
    expect(output.candidate_writes).toBe(0);
    expect(output.live.providers[personio]).toMatchObject({ p4_sample: 1, confirmed_ch: 1 });
    expect(output.live.providers[refline].p4_sample).toBe(1);
    expect(output.live.requests).toBe(3);
    expect(JSON.stringify(output)).not.toMatch(/privatefixture|localhost|https:/);
    await expect(runVerifyCh('other', { loadInventory, extract, observe })).rejects.toThrow('Unknown observation locator');
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('preserves the historical workflow as the default', async () => {
    const { readFile } = await import('node:fs/promises');
    const workflow = await readFile(new URL('../.github/workflows/prospector-commoncrawl-ats-pilot.yml', import.meta.url), 'utf8');
    expect(workflow).toMatch(/default: historical/);
    expect(workflow).toMatch(/inputs\.mode == 'historical'[\s\S]*--locator-run "\$LOCATOR_RUN"\n\n+  verify-ch:/);
    expect(workflow).toMatch(/verify-ch:[\s\S]*github\.ref == 'refs\/heads\/main' && inputs\.mode == 'verify-ch'/);
  });
});

it('loads the three snapshot sources and stays closed after an inventory disappears', async () => {
  const { loadTrackedAtsInventory } = await import('../scripts/lib/prospector/commoncrawl-ats-ch-observer.mjs');
  const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const scratch = await mkdtemp(join(tmpdir(), 'p11-inventory-fixture-'));
  try {
    const root = join(scratch, 'data', 'prospector');
    await mkdir(join(root, 'crawlers'), { recursive: true });
    await writeFile(join(root, 'platforms.json'), JSON.stringify(snapshots.platforms));
    await writeFile(join(root, 'candidates.json'), JSON.stringify(snapshots.candidates));
    await writeFile(join(root, 'crawlers', 'fixture.json'), JSON.stringify(snapshots.crawlers[0]));
    const sha = 'b'.repeat(40);
    await expect(loadTrackedAtsInventory(scratch, sha)).resolves.toEqual({ ...snapshots, checkoutSha: sha });
    await rm(join(root, 'crawlers', 'fixture.json'));
    await expect(loadTrackedAtsInventory(scratch, sha)).rejects.toThrow('Invalid crawler descriptor inventory');
  } finally {
    await rm(scratch, { recursive: true });
  }
});
