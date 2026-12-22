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

function transport(routes: Record<string, string | Response>) {
  let now = Date.now();
  const starts: number[] = [];
  const fetchImpl = vi.fn(async (url: string, opts: RequestInit) => {
    starts.push(now);
    expect(opts.method).toBe('GET');
    expect(opts.redirect).toBe('manual');
    const body = routes[url];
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
    expect(t.fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      `https://${a}/robots.txt`, `https://${a}/xml`, `https://${b}/robots.txt`,
      `https://${c}/robots.txt`, `https://${c}/xml`,
      'https://apply.refline.ch/robots.txt', 'https://apply.refline.ch/0007/positions.html',
    ]);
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
    expect(refused.providers[personio].confirmed_ch).toBe(0);

    const streamed = transport({ [`https://${first}/xml`]: 'x'.repeat(600000) });
    const overflow = await observeHistoricalAtsKeys({ [personio]: [first], [refline]: [] }, snapshots, streamed);
    expect(overflow.body_bytes).toBe(512 * 1024);
    expect(overflow.requests).toBe(2);
    expect(overflow.providers[personio].confirmed_ch).toBe(0);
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
