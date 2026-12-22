import { describe, it, expect } from 'vitest';
import {
  P4B_CH_KEY,
  P4B_CH_COMPANY_NAME,
  fetchAllP4bChJobs,
  isP4bChJob,
  isTrustedDomain,
} from '../scripts/lib/p4b-ch-job-parser.mjs';

const ORIGIN = 'https://www.p4b.ch';
const START = 'Ab sofort oder nach Vereinbarung';

type Page = { title: string; facts?: string[]; teaser?: string; ogTitle?: string; footer?: string; text?: string };

const BODY = Array.from({ length: 12 }, (_, i) => (
  `<li><p class="norm">Aufgabe ${i + 1}: du begleitest Kundinnen und Kunden im Alltag</p></li>`)).join('');
const FOOTER = `<footer class="section--footer"><div class="vcard" itemscope itemtype="http://schema.org/Localbusiness">
  <address class="adr" itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
    <span class="name" itemprop="name">p4b ag</span><br>
    <span class="street" itemprop="streetAddress">Waldeggstrasse 47</span><br>
    <span class="postal-code" itemprop="postalCode">3097 </span>
    <span class="locality" itemprop="addressLocality">Liebefeld b. Bern</span>
  </address></div></footer>`;

/** The source page structure with invented vacancies. */
function detailHtml({ title, facts = [], teaser = '', ogTitle, footer = FOOTER, text = '' }: Page) {
  const list = facts.map((fact) => `<li><p class="norm">${fact}</p></li>`).join('');
  return `<html lang="de"><head><title>p4b - ${title}</title>
    <meta property="og:title" content="${ogTitle || title}"/></head><body><main>
    <div id="head"><h1>${title}</h1></div>
    <p class="cbDynamicContent__element teaserText">${teaser}</p>
    <ul class="list list--bullet">${list}</ul>
    <h2>Dein Job</h2><p>${text}</p><ul class="list list--bullet">${BODY}</ul></main>${footer}</body></html>`;
}

/** Run the real parser and the real prospector runtime over an offline site. */
async function crawl(pages: Record<string, Page>) {
  const listing = `<html><body><main>${Object.entries(pages).map(([slug, page]) => (
    `<a class="ns-teaser" href="${ORIGIN}/jobs/${slug}"><h5>${page.title}</h5></a>`)).join('')}</main></body></html>`;
  const requested: string[] = [];
  const jobs = await fetchAllP4bChJobs({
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

const ANCHOR: Page = { title: 'Kundenberater:in 100%', facts: ['Thun', START, '100%', 'Unbefristet'] };

describe('p4b ag crawler parser', () => {
  it('exports valid company key and name', () => {
    expect(P4B_CH_KEY).toBe('p4b-ch');
    expect(P4B_CH_COMPANY_NAME).toBe('p4b ag');
  });

  it('matches its own jobs by key, name or domain, and nothing else', () => {
    expect([
      { companyKey: 'p4b-ch' },
      { company: 'p4b ag' },
      { url: `${ORIGIN}/jobs/123` },
    ].map(isP4bChJob)).toEqual([true, true, true]);
    expect([
      null, undefined, {},
      { companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' },
      { companyKey: 'p4b-ch-partner', url: 'https://partner.example/job' },
      { company: 'Jobs at p4b ag partner', url: 'https://partner.example/job' },
      { company: 'Other', url: 'https://partner.example/opening?next=p4b.ch' },
    ].map(isP4bChJob)).toEqual(Array(7).fill(false));
  });

  it('trusts only its own domain', () => {
    expect(['https://p4b.ch/jobs/a', `${ORIGIN}/jobs/a`].map(isTrustedDomain)).toEqual([true, true]);
    expect(['https://example.com/jobs', '', 'not-a-url'].map(isTrustedDomain)).toEqual([false, false, false]);
  });

  describe('fetchAllP4bChJobs', () => {
    it('publishes the place stated in the key facts, not the footer address', async () => {
      const { jobs } = await crawl({
        city: { title: 'Kundenberater:in &amp; Coach 80–100%', facts: ['Exklusiv bei p4b', 'Thun', START, '80–100%', 'Unbefristet'], teaser: '<strong>Bern</strong> - Du berätst gerne.' },
        stadt: { title: 'Projektleiter:in 100%', facts: ['Exklusiv bei p4b', 'Stadt Bern &amp; ganze Schweiz', START, '100%'] },
        ville: { title: 'Chef de projet 100%', facts: ['Ville de Berne &amp; toute la Suisse', 'Dès que possible ou selon entente', '100%'] },
        partTime: { title: 'Analyst:in 60%', facts: ['Thun', START, '60%'] },
      });
      expect(jobs.map((job) => [job.title, job.location, job.addressLocality, job.canton])).toEqual([
        ['Kundenberater:in & Coach 80–100%', 'Thun', 'Thun', 'BE'],
        ['Projektleiter:in 100%', 'Bern', 'Bern', 'BE'],
        ['Chef de projet 100%', 'Bern', 'Bern', 'BE'],
        ['Analyst:in 60%', 'Thun', 'Thun', 'BE'],
      ]);
      expect(jobs.map((job) => job.employmentType)).toEqual(['FULL_TIME', 'FULL_TIME', 'FULL_TIME', 'PART_TIME']);
      expect(jobs.some((job) => job.streetAddress === 'Waldeggstrasse 47')).toBe(false);
    });

    it('publishes an area as an area: canton only, no commune, postal code or street', async () => {
      const { jobs } = await crawl({
        // Named after a city, but still a region.
        bern: { title: 'Analyst:in 100%', facts: ['Region Bern', START, '100%'], teaser: '<strong>Bern</strong> - Du willst mitwirken?' },
        'bern-mittelland': { title: 'Spezialist:in 100%', facts: ['Region Bern-Mittelland', START, '100%'] },
        seeland: { title: 'Teamleiter:in 100%', facts: ['Region Berner Seeland', START, '100%'] },
        // "Mittelland" spans several cantons: the teaser gives only the canton.
        mittelland: { title: 'Prozessberater:in 100%', facts: ['Region Mittelland', START, '100%'], teaser: '<strong>Bern</strong> - Du willst mitwirken?' },
        umgebung: { title: 'Junior Berater:in 100%', facts: [START, '100%'], teaser: '<strong>Bern Umgebung</strong> - Dort einsteigen' },
        kanton: { title: 'Sachbearbeiter:in 100%', facts: [START, '100%'], teaser: '<strong>Kanton Bern</strong> - Für neugierige Köpfe' },
      });
      expect(jobs.map((job) => job.location)).toEqual([
        'Region Bern', 'Region Bern-Mittelland', 'Region Berner Seeland', 'Region Mittelland', 'Bern Umgebung', 'Kanton Bern',
      ]);
      for (const job of jobs) {
        expect(job).toMatchObject({ canton: 'BE', addressRegion: 'BE' });
        for (const field of ['addressLocality', 'postalCode', 'streetAddress']) expect(job).not.toHaveProperty(field);
      }
    });

    it('reads a place written only in the description instead of using the employer address', async () => {
      const silent = { facts: ['Exklusiv bei p4b', START, '100%'], teaser: 'Neugierig - dann passt diese Aufgabe zu dir.' };
      const { jobs } = await crawl({
        labelled: { ...silent, title: 'Berater:in A 100%', text: 'Standort: Thun' },
        prose: { ...silent, title: 'Berater:in B 100%', text: 'Dein Arbeitsplatz liegt mitten in Zug.' },
        area: { ...silent, title: 'Berater:in C 100%', text: 'Du arbeitest in der Region Thun.' },
      });
      expect(jobs.map((job) => [job.location, job.addressLocality, job.canton])).toEqual([
        ['Thun', 'Thun', 'BE'], ['Zug', 'Zug', 'ZG'], ['Region Thun', undefined, 'BE'],
      ]);
      expect(jobs.some((job) => job.streetAddress === 'Waldeggstrasse 47')).toBe(false);
    });

    it.each([
      ['two cities', 'Unsere Büros liegen in Zürich und Basel.'],
      ['only a client seat', 'Unsere Kundin mit Hauptsitz in Zürich wächst.'],
      ['a labelled foreign place', 'Standort: Paris'],
      ['a labelled foreign place and a Swiss city', 'Standort: Paris. Unser Team in Thun unterstützt dich.'],
      ['a foreign place labelled without a colon and a Swiss city', 'Dein Arbeitsort in Paris. Unser Team sitzt in Thun.'],
      ['an area of several cantons', 'Du arbeitest in der Region Mittelland.'],
    ])('drops a vacancy whose description names %s, never using the employer address', async (_case, text) => {
      const { jobs } = await crawl({
        anchor: ANCHOR,
        unclear: { title: 'Berater:in 100%', facts: [START, '100%'], text },
      });
      expect(jobs.map((job) => job.location)).toEqual(['Thun']);
      expect(jobs.detailDrop).toMatchObject({ rejected: 1 });
    });

    it('falls back to the employer address only when the vacancy names no place', async () => {
      const { jobs, requested } = await crawl({
        silent: { title: 'Assistent:in 100%', facts: ['Exklusiv bei p4b', START, '100%'], teaser: 'Neugierig - dann passt diese Aufgabe zu dir.', text: 'In dieser Rolle hast du Raum für Ideen.' },
      });
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        location: 'Liebefeld', addressLocality: 'Liebefeld', canton: 'BE', postalCode: '3097', streetAddress: 'Waldeggstrasse 47',
      });
      // The imprint also lists the web agency's addresses: it is never a source.
      expect(requested).not.toContain('/impressum');
    });

    it('drops a vacancy whose stated place is unresolved, and one with no place anywhere', async () => {
      const { jobs } = await crawl({
        anchor: ANCHOR,
        broad: { title: 'Consultant 100%', facts: ['Region Mittelland', START, '100%'], teaser: 'Du willst mitwirken?' },
        nowhere: { title: 'Trainer:in 100%', facts: [START, '100%'], footer: '' },
      });
      expect(jobs.map((job) => job.location)).toEqual(['Thun']);
      expect(jobs.detailDrop).toMatchObject({ rejected: 2 });
    });

    it('excludes the agency service page and the spontaneous application, even with a stale og:title', async () => {
      const { jobs } = await crawl({
        anchor: ANCHOR,
        'jobsuche-im-urlaub': { title: 'Jobsuche im Urlaub', facts: ['Weltreise, Sabbatical, Auszeit.'] },
        spontanbewerbung: { title: 'Spontanbewerbung Informatiker:in', ogTitle: 'p4b - Teamleiter:in 80-100%', facts: ['Region Bern', START, '60–100%'] },
      });
      expect(jobs.map((job) => job.title)).toEqual(['Kundenberater:in 100%']);
      expect(jobs.expectedFilterCount).toBe(2);
    });

    it('fails closed when the key-facts markup disappears from the source', async () => {
      // The shared 15% guard applies from 10 candidates; the source lists about 20.
      const pages = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`stelle-${i}`, { title: `Berater:in ${i}` }]));
      await expect(crawl(pages)).rejects.toThrow(/detail snapshot incompleto/);
    });

    it('does not file operations or operative roles under production', async () => {
      const { jobs } = await crawl({
        data: { ...ANCHOR, title: 'Teamleiter:in Data &amp; Digital Operations 80–100%' },
        projects: { ...ANCHOR, title: 'Projektleiter:in operative Projekte 100%' },
      });
      expect(jobs.map((job) => job.category)).toEqual(['IT', 'Altro']);
    });

    it('emits a complete job in the source locale only', async () => {
      const { jobs: [job] } = await crawl({ anchor: ANCHOR });
      expect(job).toMatchObject({
        company: 'p4b ag', companyKey: 'p4b-ch', sourceLang: 'de', url: `${ORIGIN}/jobs/anchor`, contract: 'full-time',
      });
      expect(job.id).toMatch(/^p4b-ch-[0-9a-f]{12}$/);
      expect(job.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
      expect(Object.keys(job.slugByLocale)).toEqual(['de']);
      expect(job.description).toContain('Aufgabe 12');
    });
  });
});
