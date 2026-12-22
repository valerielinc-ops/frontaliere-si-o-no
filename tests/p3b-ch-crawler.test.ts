import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  P3B_CH_KEY,
  P3B_CH_COMPANY_NAME,
  fetchAllP3bChJobs,
  isP3bChJob,
  isTrustedDomain,
} from '../scripts/lib/p3b-ch-job-parser.mjs';
import { mergePreserveLocaleData } from '../scripts/lib/dedicated-crawler-common.mjs';
import { restoreExistingSlugIdentity } from '../scripts/lib/slug-history-journal.mjs';

const ORIGIN = 'https://www.p3b.ch';
const START = 'Ab sofort oder nach Vereinbarung';
const STREET = 'Waisenhausplatz 14';

type Page = { title: string; facts?: string[]; teaser?: string; ogTitle?: string; text?: string };

const BODY = Array.from({ length: 12 }, (_, i) => (
  `<li><p class="norm">Aufgabe ${i + 1}: du betreust Systeme und Anwendungen im Alltag</p></li>`)).join('');
const FOOTER = `<footer class="section--footer"><div class="vcard" itemscope itemtype="http://schema.org/Localbusiness">
  <address class="adr" itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
    <span class="name" itemprop="name">p3b ag</span><br>
    <span class="street" itemprop="streetAddress">${STREET}</span><br>
    <span class="postal-code" itemprop="postalCode">3001 </span>
    <span class="locality" itemprop="addressLocality">Bern</span>
  </address></div></footer>`;

/** The source page structure with invented vacancies. */
function detailHtml({ title, facts = [], teaser = '', ogTitle, text = '' }: Page) {
  const list = facts.map((fact) => `<li><p class="norm">${fact}</p></li>`).join('');
  return `<html lang="de"><head><title>p3b - ${title}</title>
    <meta property="og:title" content="${ogTitle || title}"/></head><body><main>
    <div id="head"><h1>${title}</h1></div>
    <p class="cbDynamicContent__element teaserText">${teaser}</p>
    <ul class="list list--bullet">${list}</ul>
    <h2>Dein Job</h2><p>${text}</p><ul class="list list--bullet">${BODY}</ul></main>${FOOTER}</body></html>`;
}

/** Run the real parser and the real prospector runtime over an offline site. */
async function crawl(pages: Record<string, Page>) {
  const listing = `<html><body><main>${Object.entries(pages).map(([slug, page]) => (
    `<a class="ns-teaser" href="${ORIGIN}/jobs/${slug}"><h5>${page.title}</h5></a>`)).join('')}</main></body></html>`;
  const requested: string[] = [];
  const jobs = await fetchAllP3bChJobs({
    fetchImpl: async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requested.push(url.pathname);
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
      const page = pages[url.pathname.replace('/jobs/', '')];
      const body = url.pathname === '/jobs' ? listing : page && detailHtml(page);
      return body
        ? new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
        : new Response('not found', { status: 404 });
    },
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
  });
  return { jobs: jobs as Array<Record<string, any>> & Record<string, any>, requested };
}

const ANCHOR: Page = { title: 'Support Engineer 100%', facts: ['Thun', START, '100%', 'Unbefristet'] };
const OPENINGS: Record<string, Page> = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`stelle-${i}`, {
  title: `System Engineer ${i} 80-100%`,
  facts: ['Thun und teilweise im Homeoffice', START, '80–100%', 'Unbefristet'],
}]));
/** The four pages the source lists under /jobs next to its openings. */
const NON_OPENINGS: Record<string, Page> = {
  'jobsuche-im-urlaub': { title: 'Jobsuche im Urlaub', facts: ['Weltreise, Sabbatical, Auszeit', 'Das hast du dir verdient.'] },
  'einstieg-ins-berufsleben': { title: 'Einstieg ins IT Berufsleben', teaser: 'Wir unterstützen dich nach deinem Abschluss' },
  'spontan-blindbewerbung-fuer-informatiker-innen': {
    title: 'Spontan-/Blindbewerbung für Informatiker:innen',
    ogTitle: 'p3b - Spontan-/ Blindbewerbung für Informatiker:innen',
    facts: ['Bern, Zürich, Deutschschweiz', START, '60–100%', 'Unbefristet'],
  },
  'gesucht-informatiker-innen': {
    title: 'Gesucht: Informatiker:innen',
    facts: ['Deutschschweiz', START, '80–100%', 'Unbefristet'],
    teaser: '<strong>Deutschschweiz</strong> - Auch für dich!',
  },
};

describe('p3b ag crawler parser', () => {
  it('exports valid company key and name', () => {
    expect(P3B_CH_KEY).toBe('p3b-ch');
    expect(P3B_CH_COMPANY_NAME).toBe('p3b ag');
  });

  it('matches its own jobs by key, name or domain, never those of the sister agency', () => {
    expect([
      { companyKey: 'p3b-ch' },
      { company: 'p3b ag' },
      { url: `${ORIGIN}/jobs/123` },
    ].map(isP3bChJob)).toEqual([true, true, true]);
    expect([
      null, undefined, {},
      { companyKey: 'p4b-ch', company: 'p4b ag', url: 'https://www.p4b.ch/jobs/123' },
      { companyKey: 'p3b-ch-partner', url: 'https://partner.example/job' },
      { company: 'Jobs at p3b ag partner', url: 'https://partner.example/job' },
      { company: 'Other', url: 'https://partner.example/opening?next=p3b.ch' },
    ].map(isP3bChJob)).toEqual(Array(7).fill(false));
  });

  it('trusts only its own domain', () => {
    expect(['https://p3b.ch/jobs/a', `${ORIGIN}/jobs/a`].map(isTrustedDomain)).toEqual([true, true]);
    expect(['https://www.p4b.ch/jobs', '', 'not-a-url'].map(isTrustedDomain)).toEqual([false, false, false]);
  });

  describe('fetchAllP3bChJobs', () => {
    it('publishes the openings only and names the other pages for retirement', async () => {
      // 14 candidates as in the source: were the four pages plain rejections,
      // the shared 15% guard (from 10 candidates) would refuse the snapshot.
      const { jobs } = await crawl({ ...OPENINGS, ...NON_OPENINGS });
      expect(jobs.map((job) => job.url)).toEqual(Object.keys(OPENINGS).map((slug) => `${ORIGIN}/jobs/${slug}`));
      expect(jobs.discoveredCount).toBe(14);
      expect(jobs.expectedFilterCount).toBe(4);
      expect(jobs.detailDrop).toMatchObject({ candidates: 10, dropped: 0 });
      expect([...jobs.excludedVacancyUrls].sort())
        .toEqual(Object.keys(NON_OPENINGS).map((slug) => `${ORIGIN}/jobs/${slug}`).sort());
    });

    it('publishes an opening that takes over one of those addresses', async () => {
      const { jobs } = await crawl({
        'gesucht-informatiker-innen': { title: 'Informatiker:in 100%', facts: ['Thun', START, '100%'] },
        'einstieg-ins-berufsleben': { title: 'Junior Informatiker:in 100%', facts: ['Burgdorf', START, '100%'] },
      });
      expect(jobs.map((job) => job.location)).toEqual(['Thun', 'Burgdorf']);
      expect(jobs.excludedVacancyUrls).toEqual([]);
    });

    it('counts an unclear place at the pool address as a rejection, not as a reason to retire the job', async () => {
      const { jobs } = await crawl({
        anchor: ANCHOR,
        'gesucht-informatiker-innen': { title: 'Informatiker:in 100%', facts: ['Region Mittelland', START, '100%'] },
      });
      expect(jobs).toHaveLength(1);
      expect(jobs.excludedVacancyUrls).toEqual([]);
      expect(jobs.detailDrop).toMatchObject({ rejected: 1 });
    });

    it('reads the place in front of the home-office share', async () => {
      const { jobs } = await crawl({
        a: { title: 'Engineer A 100%', facts: ['Exklusiv bei p3b für die Muster AG', 'Moosseedorf und teilweise im Homeoffice', START, '100%'] },
        b: { title: 'Engineer B 100%', facts: ['Stadt Bern, Homeoffice-Möglichkeiten bis 50%', START, '100%'] },
        c: { title: 'Engineer C 100%', facts: ['Thun (teilweise Homeoffice)', START, '100%'] },
        d: { title: 'Engineer D 100%', facts: ['Langenthal mit Möglichkeit für Homeoffice', START, '100%'] },
        e: { title: 'Engineer E 100%', facts: ['Teilweise im Homeoffice', START, '100%'], teaser: '<strong>Burgdorf</strong> - Du willst mitwirken?' },
      });
      expect(jobs.map((job) => [job.addressLocality, job.canton])).toEqual([
        ['Moosseedorf', 'BE'], ['Bern', 'BE'], ['Thun', 'BE'], ['Langenthal', 'BE'], ['Burgdorf', 'BE'],
      ]);
      expect(jobs.some((job) => job.streetAddress === STREET)).toBe(false);
    });

    it('publishes an area as an area: canton only, no commune, postal code or street', async () => {
      const { jobs } = await crawl({
        a: { title: 'Engineer A 100%', facts: ['Region Bern', START, '100%'] },
        b: { title: 'Engineer B 100%', facts: ['Region Bern mit Möglichkeit für Homeoffice', START, '100%'] },
        c: { title: 'Engineer C 100%', facts: ['Raum Bern, teilweise im Homeoffice oder bei den Kund:innen vor Ort', START, '100%'], teaser: '<strong>Raum Bern </strong>- Server und Cloud' },
      });
      expect(jobs.map((job) => job.location)).toEqual(['Region Bern', 'Region Bern', 'Raum Bern']);
      for (const job of jobs) {
        expect(job).toMatchObject({ canton: 'BE', addressRegion: 'BE' });
        for (const field of ['addressLocality', 'postalCode', 'streetAddress']) expect(job).not.toHaveProperty(field);
      }
    });

    it('uses the employer address only when the vacancy names no place', async () => {
      const { jobs, requested } = await crawl({
        silent: { title: 'Engineer A 100%', facts: ['Exklusiv bei p3b', 'Teilweise im Homeoffice', START, '100%'] },
        prose: { title: 'Engineer B 100%', facts: [START, '100%'], text: 'Standort: Thun' },
        abroad: { title: 'Engineer C 100%', facts: ['Homeoffice in Paris', START, '100%'] },
      });
      expect(jobs.map((job) => [job.title, job.location, job.streetAddress === STREET])).toEqual([
        ['Engineer A 100%', 'Bern', true],
        ['Engineer B 100%', 'Thun', false],
      ]);
      expect(jobs[0].postalCode).toBe('3001');
      expect(jobs.detailDrop).toMatchObject({ rejected: 1 });
      // The parser owns the fallback: no extra page is read to find an address.
      expect(requested).not.toContain('/impressum');
    });

    it('fails closed when the key-facts markup disappears from the source', async () => {
      const pages = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`stelle-${i}`, { title: `Engineer ${i}` }]));
      await expect(crawl(pages)).rejects.toThrow(/detail snapshot incompleto/);
    });

    it('emits a complete job in the source locale only', async () => {
      const { jobs: [job] } = await crawl({ anchor: { ...ANCHOR, ogTitle: 'p3b' } });
      expect(job).toMatchObject({
        title: 'Support Engineer 100%',
        company: 'p3b ag',
        companyKey: 'p3b-ch',
        companyDomain: 'p3b.ch',
        source: 'p3b ag Dedicated Parser',
        sourceLang: 'de',
        url: `${ORIGIN}/jobs/anchor`,
        contract: 'full-time',
      });
      expect(job.id).toMatch(/^p3b-ch-[0-9a-f]{12}$/);
      expect(job.slug).toMatch(/^[a-z0-9][a-z0-9-]*-p3b-ch-ch$/);
      expect(Object.keys(job.slugByLocale)).toEqual(['de']);
      expect(job.description).toContain('Aufgabe 12');
    });
  });
});

describe('p3b ag published URLs', () => {
  afterEach(() => {
    vi.doUnmock('../scripts/lib/crawler-template.mjs');
    vi.resetModules();
  });

  /** The options the real runner hands to the shared pipeline. */
  async function runnerOptions(): Promise<Record<string, unknown>> {
    const runStandardCrawlerPipeline = vi.fn(async (_options: Record<string, unknown>) => undefined);
    vi.resetModules();
    vi.doMock('../scripts/lib/crawler-template.mjs', () => ({ runStandardCrawlerPipeline }));
    await import('../scripts/update-p3b-ch-jobs.mjs');
    expect(runStandardCrawlerPipeline).toHaveBeenCalledTimes(1);
    return runStandardCrawlerPipeline.mock.calls[0][0];
  }

  it('keeps every locale URL of an opening whose place is corrected', async () => {
    const page = (place: string): Record<string, Page> => ({ a: { title: 'Engineer A 100%', facts: [place, START, '100%'] } });
    const { jobs: [first] } = await crawl(page('Bern'));
    const { jobs: [corrected] } = await crawl(page('Region Bern'));
    const slugByLocale = { ...first.slugByLocale, it: 'ingegnere-a-p3b-ag-bern', en: 'engineer-a-p3b-ag-bern', fr: 'ingenieur-a-p3b-ag-bern' };
    const published = { ...first, slug: slugByLocale.it, slugByLocale };

    // Same opening, but the corrected place alone derives another slug.
    expect(corrected.id).toBe(published.id);
    expect(corrected.slugByLocale.de).not.toBe(slugByLocale.de);

    // The two steps of the shared pipeline, driven by the runner's own option.
    const merged = mergePreserveLocaleData([published], [corrected]);
    const { preserveExistingSlugs } = await runnerOptions();
    const [job] = (preserveExistingSlugs
      ? restoreExistingSlugIdentity([published], merged).jobs
      : merged) as Array<Record<string, any>>;
    expect(job.location).toBe('Region Bern');
    expect(job.slug).toBe(published.slug);
    expect(job.slugByLocale).toEqual(slugByLocale);
  });
});
