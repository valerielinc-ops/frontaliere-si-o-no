import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Sources that rotate or truncate their listing drop open vacancies from it:
 * on 24-12-2026 such pages still answered with the vacancy and an apply button
 * hours after the site had retired them.
 */
import {
  CLOSURE_CHECK_MAX_ATTEMPTS,
  CLOSURE_CHECK_MAX_PER_RUN,
  UNLISTED_MAX_DAYS,
  closureCheckEnabled,
  keepUnlistedStillOpen,
  probeVacancyPage,
  withoutClosureState,
} from '../scripts/lib/unlisted-closure-check.mjs';

const HOUR = 60 * 60 * 1000;
const now = Date.now();
const ago = (hours: number) => new Date(now - hours * HOUR).toISOString();
const inDays = (days: number) => new Date(now + days * 24 * HOUR).toISOString().slice(0, 10);
const url = (n: number) => `https://example.com/stellen/${n}`;
const job = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `job-${n}`,
  url: url(n),
  title: `Fachperson Betreuung ${n}`,
  location: 'Bern',
  sourceLang: 'de',
  crawlerMissStreak: 2,
  crawlerMissAt: ago(30),
  ...extra,
});
const posting = (n: number, extra: Record<string, unknown> = {}) => `<script type="application/ld+json">${
  JSON.stringify({ '@graph': [{ '@type': 'JobPosting', title: `Fachperson Betreuung ${n}`, ...extra }] })
}</script>`;

const probeWith = (body: string, status = 200) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
  return probeVacancyPage(job(1), { now });
};

describe('probeVacancyPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads an open vacancy from its JobPosting', async () => {
    await expect(probeWith(posting(1, { validThrough: inDays(30) }))).resolves.toMatchObject({ state: 'open' });
    await expect(probeWith(posting(1, { validThrough: inDays(0) }))).resolves.toMatchObject({ state: 'open' });
  });

  it('accepts a title over an apply control when the page has no structured data', async () => {
    const html = '<h1>Fachperson <span>Betreuung 1</span></h1><a href="#f" class="button"><span>Jetzt bewerben</span></a>';
    await expect(probeWith(html)).resolves.toMatchObject({ state: 'open' });
    await expect(probeWith('<h1>Fachperson Betreuung 1</h1>')).resolves.toMatchObject({ state: 'unknown' });
  });

  it('reads an umantis page from the application link of the same vacancy', async () => {
    const page = (vacancy: number) => `<div>Fachperson</div><a href="/Vacancies/${vacancy}/Application/CheckLogin/1">Weiter</a>`;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(page(2600), { status: 200 })));
    const at = (vacancy: number) => probeVacancyPage(job(1, { url: `https://recruitingapp-1.umantis.com/Vacancies/${vacancy}/Description/1` }), { now });
    await expect(at(2600)).resolves.toMatchObject({ state: 'open' });
    await expect(at(2601)).resolves.toMatchObject({ state: 'unknown' });
  });

  // Shapes of the two real closed pages (24-12-2026), with invented vacancies.
  it('reads the expired notice printed far down the page, past the phrase window', async () => {
    const filler = `<style>${'a{}'.repeat(120_000)}</style>`;
    const notice = '<div class="single_job_listing"> <div class="job-manager-info">This listing has expired.</div> </div>';
    await expect(probeWith(`<h1>Fachperson Betreuung 1</h1>${filler}${notice}`)).resolves.toMatchObject({ state: 'closed' });
    await expect(probeWith(`<p>This listing has expired.</p>`)).resolves.toMatchObject({ state: 'closed' });
  });

  it('reads a posting template with no vacancy in it as a closure, an empty description alone not', async () => {
    const template = (node: Record<string, unknown>) => `<title>Example</title><script type="application/ld+json">${
      JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', description: '', ...node })
    }</script>`;
    await expect(probeWith(template({ title: 'Job', validThrough: 'undefinedTundefined' })))
      .resolves.toMatchObject({ state: 'closed', reason: 'blank-posting' });
    await expect(probeWith(template({ title: 'Fachperson Betreuung 1', validThrough: inDays(30) })))
      .resolves.toMatchObject({ state: 'open' });
  });

  it('reads a closure', async () => {
    await expect(probeWith('', 404)).resolves.toMatchObject({ state: 'closed' });
    await expect(probeWith('', 410)).resolves.toMatchObject({ state: 'closed' });
    await expect(probeWith(posting(1, { validThrough: inDays(-2) }))).resolves.toMatchObject({ state: 'closed' });
    await expect(probeWith(`<p>Diese Stelle wurde besetzt</p>${posting(1)}`)).resolves.toMatchObject({ state: 'closed' });
  });

  it('does not call a block, an error or another page closed or open', async () => {
    for (const status of [403, 429, 500, 503]) {
      await expect(probeWith(posting(1), status)).resolves.toMatchObject({ state: 'unknown' });
    }
    await expect(probeWith('<h1>Unsere offenen Stellen</h1><a>Jetzt bewerben</a>')).resolves.toMatchObject({ state: 'unknown' });
    await expect(probeWith(posting(7))).resolves.toMatchObject({ state: 'unknown' });
  });
});

describe('keepUnlistedStillOpen', () => {
  const keyOf = (row: { url?: string }) => String(row.url || '');
  const run = (stored: any[], state: string, extra: Record<string, unknown> = {}) => {
    const probe = vi.fn(async () => ({ state, reason: 'test' }));
    return keepUnlistedStillOpen({
      stored, fresh: [], merged: [], keyOf, probe, now, wait: async () => {}, ...extra,
    }).then((result) => ({ ...result, probe }));
  };

  it('keeps an open ad with its miss streak cleared and retires a closed one', async () => {
    const open = await run([job(1)], 'open');
    expect(open.retained).toHaveLength(1);
    expect(open.retained[0]).toMatchObject({ id: 'job-1', url: url(1), crawlerUnlistedSince: new Date(now).toISOString() });
    expect(open.retained[0]).not.toHaveProperty('crawlerMissStreak');
    expect((await run([job(1)], 'closed')).retained).toEqual([]);
  });

  it('retries an unreadable page a limited number of times, a day apart', async () => {
    let [stored] = (await run([job(1)], 'unknown')).retained;
    expect(stored).toMatchObject({ crawlerClosureChecks: 1, crawlerMissStreak: 2, crawlerMissAt: new Date(now).toISOString() });
    // twelve hours later: not read, still there
    const early = await run([{ ...stored, crawlerClosureCheckedAt: ago(12) }], 'closed');
    expect(early.probe).not.toHaveBeenCalled();
    expect(early.retained).toHaveLength(1);
    for (let attempt = 2; attempt <= CLOSURE_CHECK_MAX_ATTEMPTS; attempt += 1) {
      [stored] = (await run([{ ...stored, crawlerClosureCheckedAt: ago(30) }], 'unknown')).retained;
      expect(stored.crawlerClosureChecks).toBe(attempt);
    }
    const last = await run([{ ...stored, crawlerClosureCheckedAt: ago(30) }], 'unknown');
    expect(last.probe).not.toHaveBeenCalled();
    expect(last).toMatchObject({ retained: [], givenUp: 1 });
  });

  it('does not keep an ad outside the listing for ever', async () => {
    const old = job(1, { crawlerUnlistedSince: ago((UNLISTED_MAX_DAYS + 1) * 24) });
    const result = await run([old], 'open');
    expect(result.probe).not.toHaveBeenCalled();
    expect(result.retained).toEqual([]);
  });

  it('reads nothing for a job that stays or was published again under another address', async () => {
    const stayed = await run([job(1)], 'open', { merged: [job(1)] });
    expect(stayed.probe).not.toHaveBeenCalled();
    const twin = job(9, { title: job(1).title });
    const moved = await run([job(1)], 'open', { fresh: [twin], merged: [twin] });
    expect(moved.probe).not.toHaveBeenCalled();
    expect(moved.retained).toEqual([]);
  });

  it('keeps unread what is over the cap of one run', async () => {
    const many = Array.from({ length: CLOSURE_CHECK_MAX_PER_RUN + 3 }, (_, n) => job(n));
    const result = await run(many, 'closed');
    expect(result.probe).toHaveBeenCalledTimes(CLOSURE_CHECK_MAX_PER_RUN);
    expect(result).toMatchObject({ deferred: 3 });
    expect(result.retained.every((row: { crawlerClosureChecks?: number }) => !row.crawlerClosureChecks)).toBe(true);
  });

  it('never requests again a page that answered 403, and retires it after the same count', async () => {
    const forbidden = vi.fn(async () => ({ state: 'unknown', reason: 'blocked-403' }));
    let [stored] = (await run([job(1)], 'unknown', { probe: forbidden })).retained;
    expect(stored).toMatchObject({ crawlerClosureForbidden: true, crawlerClosureChecks: 1 });
    for (let attempt = 2; attempt <= CLOSURE_CHECK_MAX_ATTEMPTS; attempt += 1) {
      const next = await run([{ ...stored, crawlerClosureCheckedAt: ago(30) }], 'open', { probe: forbidden });
      [stored] = next.retained;
      expect(next).toMatchObject({ unknown: 1, open: 0 });
      expect(stored.crawlerClosureChecks).toBe(attempt);
    }
    expect((await run([{ ...stored, crawlerClosureCheckedAt: ago(30) }], 'open', { probe: forbidden })).retained).toEqual([]);
    expect(forbidden).toHaveBeenCalledTimes(1);
    expect(withoutClosureState(stored)).not.toHaveProperty('crawlerClosureForbidden');
  });

  it('gives no extension to a source that does not declare it', () => {
    for (const key of ['no-spec-crawler', 'coop', '', '../x', 'anker-swiss', 'apleona-schweiz-ag', 'seiro']) {
      expect(closureCheckEnabled(key, { env: {} }), key).toBe(false);
    }
  });

  it('is on for the sources where a closed vacancy is shown, unless a run turns it off', () => {
    for (const key of ['asanti-ch', 'medimeo', 'medimeo-ch', 'assura-ch']) {
      expect(closureCheckEnabled(key, { env: {} }), key).toBe(true);
    }
    // spitex-ch has no spec: its runner declares it
    expect(closureCheckEnabled('spitex-ch', { env: {}, declared: true })).toBe(true);
    expect(closureCheckEnabled('spitex-ch', { env: { CRAWLER_CLOSURE_CHECK: '0' }, declared: true })).toBe(false);
  });
});
