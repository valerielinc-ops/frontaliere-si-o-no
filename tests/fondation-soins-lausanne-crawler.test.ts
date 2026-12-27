import { buildJobPostingSchema, buildJobPostingFacts } from '../build-plugins/shared/jobPostingSchema';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  FONDATION_SOINS_LAUSANNE_KEY,
  FONDATION_SOINS_LAUSANNE_COMPANY_NAME,
  isFondationSoinsLausanneJob,
  isTrustedDomain,
  fetchAllFondationSoinsLausanneJobs,
} from '../scripts/lib/fondation-soins-lausanne-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';

function cmsCard(uuid: string, title: string, location = '1010 Lausanne', employer = 'Fondation Soins Lausanne') {
  return '<article class="job-item"><h1><a href="https://www.jobup.ch/fr/emplois/detail/'
    + uuid + '/">' + title + '</a></h1><div class="txt"><span>' + location
    + ' R&#233;gion lausannoise</span><br><span>' + employer + '</span></div></article>';
}

function cmsListing(total: number, cards: string[], next = '') {
  return '<div class="filters-result-info"><div class="title">' + total + ' résultat(s) pour :</div>'
    + '<p>CMS de Lausanne - FSL</p></div><div class="jobs-grid">' + cards.join('')
    + '</div><nav class="pagination">' + next + '</nav>';
}

const CMS_CARDS = [
  cmsCard('a0d80b13-2f2c-4262-b2ac-5a559bb9832f', 'Assistant en soins et santé communautaire (H/F) - 60 – 80%'),
  cmsCard('93c8a1ae-ef5e-4f9d-a629-68d530736c27', 'Infirmiers de nuit (H/F) - 100%'),
  cmsCard('ee1ec102-1a05-4e05-90f2-9894f1af6f1f', 'Ergoth&#233;rapeute (H/F) - 50 – 70%', '1000 Lausanne 10'),
];
const CMS_HTML = cmsListing(3, CMS_CARDS);
const CMS_ORIGIN = 'https://www.cms-vaud.ch/';

/** A jobup detail page with a rich JobPosting JSON-LD block (>50-word description). */
const JOBUP_DETAIL_HTML = `<!doctype html><html><body>
<script type="application/ld+json">{"@context":"http://schema.org/","@type":"BreadcrumbList","itemListElement":[]}</script>
<script type="application/ld+json">{
  "@context": "https://schema.org",
  "@type": "JobPosting",
  "title": "Assistant en soins et santé communautaire (H/F)",
  "description": "<p>Nos centres Médico-Sociaux (CMS) offrent à la population lausannoise des prestations pluridisciplinaires de qualité. En rejoignant la Fondation Soins Lausanne, vous vous engagez de manière concrète en faveur de la santé et du bien-vivre dans le canton de Vaud, au sein d'équipes expertes, motivées et enthousiastes. Vous dispensez des soins à domicile, accompagnez les patients dans les gestes de la vie quotidienne, collaborez avec les infirmières et participez activement à la continuité des prestations sur l'ensemble du territoire de la ville de Lausanne.</p>",
  "datePosted": "2026-06-30T15:35:35+02:00",
  "hiringOrganization": { "@type": "Organization", "name": "Association Vaudoise d'Aide et de Soins à Domicile (AVASAD)" },
  "employmentType": "Durée indéterminée",
  "jobLocation": { "@type": "Place", "address": { "@type": "PostalAddress", "streetAddress": "Route d'Oron 2", "addressRegion": "Lausanne", "postalCode": "1010", "addressCountry": "CH" } }
}</script>
</body></html>`;

describe('Fondation Soins Lausanne crawler parser (CMS Vaud)', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(FONDATION_SOINS_LAUSANNE_KEY).toBe('fondation-soins-lausanne');
    expect(FONDATION_SOINS_LAUSANNE_COMPANY_NAME).toBe('Fondation Soins Lausanne');
  });

  // ── isFondationSoinsLausanneJob ──
  describe('isFondationSoinsLausanneJob', () => {
    it('matches by companyKey', () => {
      expect(isFondationSoinsLausanneJob({ companyKey: 'fondation-soins-lausanne' })).toBe(true);
    });
    it('matches by exact company name', () => {
      expect(isFondationSoinsLausanneJob({ company: 'Fondation Soins Lausanne' })).toBe(true);
    });
    it('rejects Fondation de Vernand (different employer, never fuzzy-matched)', () => {
      expect(isFondationSoinsLausanneJob({ company: 'Fondation de Vernand' })).toBe(false);
    });
    it('rejects the AVASAD umbrella', () => {
      expect(
        isFondationSoinsLausanneJob({ company: "Association Vaudoise d'Aide et de Soins à Domicile (AVASAD)" }),
      ).toBe(false);
    });
    it('handles null/undefined gracefully', () => {
      expect(isFondationSoinsLausanneJob(null)).toBe(false);
      expect(isFondationSoinsLausanneJob(undefined)).toBe(false);
      expect(isFondationSoinsLausanneJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts jobup.ch detail/apply URLs', () => {
      expect(isTrustedDomain('https://www.jobup.ch/fr/emplois/detail/a0d80b13-2f2c-4262-b2ac-5a559bb9832f/')).toBe(true);
      expect(isTrustedDomain('https://jobup.ch/fr/emplois/')).toBe(true);
    });
    it('trusts the FSL corporate domain', () => {
      expect(isTrustedDomain('https://www.fondationsoinslausanne.ch/')).toBe(true);
    });
    it('rejects other domains and invalid URLs', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  // ── slugify (imported from crawler-template) ──
  describe('slugify', () => {
    it('converts title to URL-safe slug and strips diacritics', () => {
      expect(slugify('Infirmier référent (H/F)')).toBe('infirmier-referent-h-f');
      expect(slugify('Ergothérapeute Lausanne')).toBe('ergotherapeute-lausanne');
    });
  });

  // ── fetchAllFondationSoinsLausanneJobs — end-to-end with strict filter ──
  describe('fetchAllFondationSoinsLausanneJobs', () => {
    const realFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = realFetch;
    });

    it.each(['past', 'future', 'missing'])('retains listings with %s publication evidence without using the collection clock', async kind => {
      const date = kind === 'missing' ? '' : new Date(Date.now() + (kind === 'past' ? -7 : 7) * 86400000).toISOString();
      const detail = JOBUP_DETAIL_HTML.replace(/"datePosted": "[^"]+",/, date ? `"datePosted": ${JSON.stringify(date)},` : '');
      globalThis.fetch = vi.fn(async (url: unknown) => new Response(String(url).startsWith(CMS_ORIGIN) ? CMS_HTML : detail, { status: 200 }));
      const jobs = await fetchAllFondationSoinsLausanneJobs();
      expect(jobs).toHaveLength(3);
      for (const job of jobs) {
        expect(job.postedDate).toBe(kind === 'past' ? date : '');
        expect(job.datePosted).toBe(job.postedDate);
        expect(job.postingDateSource).toBe(kind === 'past' ? 'reported' : 'unknown');
      // Unknown provenance still emits JobPosting; only datePosted falls back
      // to the observation/build clock rather than claiming employer evidence.
      for (const locale of ['it', 'en', 'de', 'fr']) {
        const schema = buildJobPostingSchema(job, { locale, url: job.url });
        if (kind === 'past') {
          expect(schema).not.toBeNull();
          expect(schema?.hiringOrganization.name).toBeTruthy();
          expect(schema?.datePosted).toBe(job.datePosted);
        } else {
          expect(schema).not.toBeNull();
          expect(schema?.datePosted).toBeTruthy();
        }
        expect(buildJobPostingFacts(job, locale).hiringOrganization.name).toBeTruthy();
      }
      expect(job.url).toMatch(/^https:\/\//);
      expect(job.description).toBeTruthy();
      }
    });

    it('reads the official employer inventory and enriches via Jobup JSON-LD', async () => {
      globalThis.fetch = vi.fn(async (url: any) => {
        const u = String(url);
        if (u.startsWith(CMS_ORIGIN)) {
          return new Response(CMS_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
        }
        // jobup.ch detail pages provide the rich JobPosting description.
        if (u.includes('jobup.ch/fr/emplois/detail/')) {
          return new Response(JOBUP_DETAIL_HTML, { status: 200 });
        }
        return new Response('', { status: 404 });
      }) as any;

      const jobs = await fetchAllFondationSoinsLausanneJobs();

      expect(jobs).toHaveLength(3);
      expect(jobs.every((j: any) => j.company === 'Fondation Soins Lausanne')).toBe(true);
      expect(jobs.some((j: any) => /vernand/i.test(j.company))).toBe(false);

      const job = jobs[0];
      expect(job).toMatchObject({
        company: 'Fondation Soins Lausanne',
        title: 'Assistant en soins et santé communautaire (H/F)',
        employmentType: 'PART_TIME',
        companyKey: 'fondation-soins-lausanne',
        location: 'Lausanne',
        canton: 'VD',
        postalCode: '1010',
        country: 'CH',
        addressCountry: 'CH',
      });
      expect(job.id).toMatch(/^fondation-soins-lausanne-/);
      expect(job.url).toBe('https://www.jobup.ch/fr/emplois/detail/a0d80b13-2f2c-4262-b2ac-5a559bb9832f/');
      expect(isTrustedDomain(job.url)).toBe(true);

      // Rich jobup.ch description merged in, well above the 50-word floor.
      const words = String(job.description || '').split(/\s+/).filter(Boolean).length;
      expect(words).toBeGreaterThan(50);

      // Structured-data mandatory fields (Non-Negotiable #3) all present.
      for (const f of ['postalCode', 'addressLocality', 'addressRegion', 'title', 'description', 'postedDate', 'employmentType']) {
        expect(job).toHaveProperty(f);
      }
    });

    it('writes no text of its own when jobup detail enrichment fails (issue 5253)', async () => {
      globalThis.fetch = vi.fn(async (url: any) => {
        const u = String(url);
        if (u.startsWith(CMS_ORIGIN)) {
          return new Response(CMS_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
        }
        // Detail fetch fails: the cards are still emitted, without a text the
        // crawler would have to write itself.
        return new Response('', { status: 500 });
      }) as any;

      const jobs = await fetchAllFondationSoinsLausanneJobs();
      expect(jobs).toHaveLength(3);
      for (const job of jobs) {
        expect(job.description).toBe('');
        // The stored French body (kept by the merge) and the slug stay in the
        // `fr` slot: no language guessed from the title alone.
        expect(job.sourceLang).toBe('fr');
        expect(job.descriptionByLocale).toEqual({ fr: '' });
        expect(Object.keys(job.slugByLocale)).toEqual(['fr']);
      }
    });

    it('quarantines only an officially unavailable JobUp detail and keeps valid siblings', async () => {
      const retiredUuid = 'a0d80b13-2f2c-4262-b2ac-5a559bb9832f';
      const retiredUrl = `https://www.jobup.ch/fr/emplois/detail/${retiredUuid}/`;
      globalThis.fetch = vi.fn(async (url: any) => {
        const requestUrl = String(url);
        if (requestUrl.startsWith(CMS_ORIGIN)) {
          return new Response(CMS_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
        }
        if (requestUrl === retiredUrl) {
          return new Response(
            '<!doctype html><html><body><p>La page que vous recherchez soit en pause café.</p></body></html>',
            { status: 404 },
          );
        }
        return new Response(JOBUP_DETAIL_HTML, { status: 200 });
      }) as any;

      const jobs = await fetchAllFondationSoinsLausanneJobs();

      expect(jobs).toHaveLength(2);
      expect(jobs.map((job: any) => job.url)).not.toContain(retiredUrl);
      expect(jobs.every((job: any) => job.company === 'Fondation Soins Lausanne')).toBe(true);
    });

    it('does not turn an HTTP failure into an empty listing', async () => {
      globalThis.fetch = vi.fn(async () => new Response('', { status: 503 }));
      await expect(fetchAllFondationSoinsLausanneJobs()).rejects.toMatchObject({ status: 503 });
    });

    it('rejects a card from a different foundation', async () => {
      const foreignCard = CMS_CARDS[0].replace('Fondation Soins Lausanne', 'Fondation de Vernand');
      globalThis.fetch = vi.fn(async () => new Response(cmsListing(1, [foreignCard])));
      await expect(fetchAllFondationSoinsLausanneJobs()).rejects.toThrow('without verifiable FSL identity');
    });

    it('rejects fewer unique requisitions than the inventory declares', async () => {
      globalThis.fetch = vi.fn(async () => new Response(cmsListing(2, [CMS_CARDS[0], CMS_CARDS[0]])));
      await expect(fetchAllFondationSoinsLausanneJobs()).rejects.toThrow('1/2 unique FSL requisitions');
    });

    it('keeps the employer filter across pagination', async () => {
      const first = cmsListing(2, [CMS_CARDS[0]], '<a class="next page-numbers" href="https://www.cms-vaud.ch/offres-d-emploi/page/2/">2</a>');
      const second = cmsListing(2, [CMS_CARDS[1]]);
      globalThis.fetch = vi.fn(async (url) => {
        if (!String(url).startsWith(CMS_ORIGIN)) return new Response(JOBUP_DETAIL_HTML);
        expect(new URL(String(url)).searchParams.get('employer')).toBe('fondation soins lausanne');
        return new Response(String(url).includes('/page/2/') ? second : first);
      });
      expect(await fetchAllFondationSoinsLausanneJobs()).toHaveLength(2);
    });

    it('distinguishes a confirmed zero from an unrelated successful response', async () => {
      globalThis.fetch = vi.fn(async () => new Response(cmsListing(0, [])));
      expect(await fetchAllFondationSoinsLausanneJobs()).toEqual([]);
      globalThis.fetch = vi.fn(async () => new Response('<main>Site indisponible</main>'));
      await expect(fetchAllFondationSoinsLausanneJobs()).rejects.toThrow('missing the Fondation Soins Lausanne result count');
    });
  });
});
