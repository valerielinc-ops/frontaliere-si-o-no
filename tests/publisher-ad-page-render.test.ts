import { buildReportedJobPostingFixture } from './helpers/reported-job-schema';
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyTarget,
  employerProfileSlugsFromEmittedProfiles,
  publisherAdPagesPlugin,
  renderBody,
  resolveSlugCollisions,
  isCanaryOrTestAd,
} from '../build-plugins/publisherAdPagesPlugin';
import { buildJobPostingSchema, MANDATORY_JOBPOSTING_FIELDS } from '../build-plugins/shared/jobPostingSchema';
import { resolveEmployerProfilesFlushed } from '../build-plugins/shared/buildSignals';

const BASE_REC = {
  title: 'Prompt engineer da remoto',
  slug: 'prompt-engineer-da-remoto-thun-frontaliere-ticino',
  company: 'Frontaliere Ticino',
  companyLogo: 'https://cdn.example.ch/logo.png',
  location: 'Thun',
  canton: 'BE',
  postedDate: '2026-06-11T15:52:27.928Z',
  salaryMin: 45000,
  salaryMax: 50000,
  currency: 'CHF',
  description: 'Cerchiamo una persona motivata.\n\nSeconda riga di testo.',
  descriptionMd: '## Responsabilità\n- Progettare **prompt**\n- Testare la qualità\n\n## Offriamo\n- Lavoro remoto',
  applyMode: 'in_house',
  applyUrl: 'https://frontaliereticino.ch/lavoro/prompt-engineer-da-remoto-thun-frontaliere-ticino',
  employmentType: 'FULL_TIME',
  contractType: 'permanent',
  tier: 'sponsored',
  featured: true,
};

describe('applyTarget — the "Candidati ora" CTA destination', () => {
  it('in_house / forward_email → the /candidatura/ sub-page, never a self-link', () => {
    expect(applyTarget(BASE_REC, 'it')).toEqual({
      href: '/lavoro/prompt-engineer-da-remoto-thun-frontaliere-ticino/candidatura/',
      external: false,
    });
    expect(applyTarget({ ...BASE_REC, applyMode: 'forward_email' }, 'en').href)
      .toBe('/en/lavoro/prompt-engineer-da-remoto-thun-frontaliere-ticino/candidatura/');
  });

  it('external_url with a real URL → the employer page, new tab', () => {
    const rec = { ...BASE_REC, applyMode: 'external_url', applyUrl: 'https://acme.ch/careers/123' };
    expect(applyTarget(rec, 'it')).toEqual({ href: 'https://acme.ch/careers/123', external: true });
  });

  it('external_url whose applyUrl is the minted self /lavoro/ URL → candidatura fallback (no loop)', () => {
    const rec = { ...BASE_REC, applyMode: 'external_url' }; // applyUrl = self
    expect(applyTarget(rec, 'it').href).toMatch(/\/candidatura\/$/);
  });
});

describe('renderBody — sponsored /lavoro/ page', () => {
  const html = renderBody(BASE_REC, 'it');

  it('renders the publisher logo with the onerror initials fallback', () => {
    expect(html).toContain('src="https://cdn.example.ch/logo.png"');
    expect(html).toContain('alt="Logo Frontaliere Ticino"');
    expect(html).toContain('onerror=');
  });

  it('renders markdown sections (headings + bullets + bold) for sponsored ads', () => {
    expect(html).toContain('Responsabilità</h2>');
    expect(html).toMatch(/<li[^>]*>Progettare <strong>prompt<\/strong><\/li>/);
    expect(html).toContain('Offriamo</h2>');
  });

  it('CTA points to the candidatura page for in_house ads', () => {
    expect(html).toContain('href="/lavoro/prompt-engineer-da-remoto-thun-frontaliere-ticino/candidatura/"');
    // the page must never link the CTA to itself
    expect(html).not.toMatch(/href="\/lavoro\/prompt-engineer-da-remoto-thun-frontaliere-ticino\/"[^>]*rel="nofollow"/);
  });

  it('shows the sponsored badge and the salary tile', () => {
    expect(html).toContain('Sponsorizzato');
    expect(html).toContain('Retribuzione');
    expect(html).toContain('45');
  });

  it('free-tier ads: no markdown rendering, plain paragraphs, initials logo fallback', () => {
    const free = renderBody(
      { ...BASE_REC, tier: 'free', featured: false, companyLogo: undefined, applyMode: 'external_url', applyUrl: 'https://acme.ch/jobs/1' },
      'it',
    );
    expect(free).not.toContain('Responsabilità</h2>'); // markdown ignored on free
    expect(free).toContain('Cerchiamo una persona motivata.');
    expect(free).toContain('data:image/svg+xml'); // initials badge
    expect(free).toContain('href="https://acme.ch/jobs/1"');
    expect(free).not.toContain('Sponsorizzato');
  });
});

describe('resolveSlugCollisions — distinct-ad baseSlug guard (monetization)', () => {
  it('no collision: distinct slugs all pass through, deterministic order', () => {
    const recs = [
      { slug: 'a', publisherJobId: 'p1' },
      { slug: 'b', publisherJobId: 'p2' },
    ];
    const { toEmit, collisions } = resolveSlugCollisions(recs);
    expect(toEmit).toHaveLength(2);
    expect(collisions).toHaveLength(0);
  });

  it('two DISTINCT paid ads on the same slug → first wins, loser skipped + reported', () => {
    const recs = [
      { slug: 'cameriere-lugano-bar', publisherJobId: 'pubA', title: 'Cameriere', company: 'Bar' },
      { slug: 'cameriere-lugano-bar', publisherJobId: 'pubB', title: 'Cameriere', company: 'Bar' },
    ];
    const { toEmit, collisions } = resolveSlugCollisions(recs);
    expect(toEmit.map((r) => r.publisherJobId)).toEqual(['pubA']); // first-in-slice wins
    expect(collisions).toEqual([{ slug: 'cameriere-lugano-bar', winner: 'pubA', loser: 'pubB' }]);
  });

  it('SAME ad re-listed at the same slug is idempotent, not a collision', () => {
    const recs = [
      { slug: 's', publisherJobId: 'p1' },
      { slug: 's', publisherJobId: 'p1' },
    ];
    const { toEmit, collisions } = resolveSlugCollisions(recs);
    expect(toEmit).toHaveLength(2);
    expect(collisions).toHaveLength(0);
  });

  it('falls back to id then title|company when publisherJobId is absent', () => {
    const recs = [
      { slug: 's', id: 'idA', title: 'T', company: 'C' },
      { slug: 's', id: 'idB', title: 'T', company: 'C' }, // distinct id → collision
    ];
    const { toEmit, collisions } = resolveSlugCollisions(recs);
    expect(toEmit.map((r) => r.id)).toEqual(['idA']);
    expect(collisions).toEqual([{ slug: 's', winner: 'idA', loser: 'idB' }]);
  });

  it('slugless records pass through untouched (emit loop skips them later)', () => {
    const recs = [{ slug: '', publisherJobId: 'p1' }, { publisherJobId: 'p2' }];
    const { toEmit, collisions } = resolveSlugCollisions(recs);
    expect(toEmit).toHaveLength(2);
    expect(collisions).toHaveLength(0);
  });
});

describe('isCanaryOrTestAd — sitemap exclusion guard for owner verification fixtures (#4408)', () => {
  it('flags the real canary record: canary:true is the authoritative signal', () => {
    expect(isCanaryOrTestAd({
      canary: true,
      slug: 'specialista-marketing-digitale-canary-test-lugano-frontaliere-ticino',
      title: 'Specialista Marketing Digitale (Canary Test)',
    })).toBe(true);
  });

  it('flags a stray test record by slug pattern even without the canary flag', () => {
    expect(isCanaryOrTestAd({ slug: 'cameriere-canary-test-lugano-bar-ticino' })).toBe(true);
  });

  it('flags a stray test record by the "(Canary Test)" title suffix', () => {
    expect(isCanaryOrTestAd({ slug: 'some-other-slug', title: 'Cameriere (Canary Test)' })).toBe(true);
  });

  it('does NOT flag a real paid ad', () => {
    expect(isCanaryOrTestAd(BASE_REC)).toBe(false);
    expect(isCanaryOrTestAd({
      slug: 'fisioterapista-con-riconoscimento-crs-fisiocare-sagl-fisiocare-sagl',
      title: 'Fisioterapista con riconoscimento CRS',
      canary: false,
    })).toBe(false);
  });
});

describe('publisher-ads JobPosting structured data — complete mandatory contract', () => {
  // Real slice records (data/jobs/by-crawler/publisher-submitted.json) —
  // one free-tier ad with several null address fields, one canary/sponsored
  // ad with a full address. The site contract preserves street and deadline
  // coverage, with weak address values marked for enrichment internally.
  const FREE_TIER_RECORD = {
    postingDateSource: 'unknown', datePosted: '', postedDate: '',
    crawledAt: new Date(Date.now() - 86400000).toISOString(),
    title: 'Fisioterapista con riconoscimento CRS',
    slug: 'fisioterapista-con-riconoscimento-crs-fisiocare-sagl-fisiocare-sagl',
    company: 'Fisiocare Sagl',
    companyKey: 'fisiocare-sagl',
    location: 'Fisiocare Sagl',
    addressLocality: 'Fisiocare Sagl',
    postalCode: null,
    streetAddress: null,
    addressRegion: 'TI',
    addressCountry: 'CH',
    canton: 'TI',
    tier: 'free',
    description: 'Cerchiamo un fisioterapista con riconoscimento CRS per il nostro studio in Ticino, esperienza minima 2 anni, contratto a tempo indeterminato con benefit.',
  };
  const CANARY_RECORD = {
    postingDateSource: 'unknown', datePosted: '', postedDate: '',
    crawledAt: new Date(Date.now() - 86400000).toISOString(),
    title: 'Specialista Marketing Digitale (Canary Test)',
    slug: 'specialista-marketing-digitale-canary-test-lugano-frontaliere-ticino',
    company: 'Frontaliere Ticino',
    companyKey: 'frontaliere-ticino',
    location: 'Lugano',
    addressLocality: 'Lugano',
    postalCode: '6900',
    streetAddress: null,
    addressRegion: 'TI',
    addressCountry: 'CH',
    canton: 'TI',
    tier: 'sponsored',
    canary: true,
    salaryMin: 70000,
    salaryMax: 90000,
    currency: 'CHF',
    description: 'Annuncio dimostrativo interno usato per verificare end-to-end il funnel degli annunci sponsorizzati: pagina dedicata, ricerca, posizionamento in cima al listino, candidature in-house.',
  };

  it.each([
    ['free-tier ad (nulls in postalCode/streetAddress)', FREE_TIER_RECORD],
    ['canary/sponsored ad', CANARY_RECORD],
  ])('%s: a verified publication retains every mandatory field in every locale', (_label, rec) => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const url = `https://frontaliereticino.ch/${locale === 'it' ? '' : `${locale}/`}lavoro/${rec.slug}/`;
      // An undated ad still emits JobPosting (owner decision 2026-10-24).
      expect(buildJobPostingSchema(rec, { locale, url })['@type']).toBe('JobPosting');
      expect(renderBody(rec, locale)).toContain(rec.title);
      const reportedDate = new Date(Date.now() - 86400000).toISOString();
      // The plugin marks the employer-entered salary as reported.
      const schema = buildReportedJobPostingFixture({ ...rec, salarySource: 'reported', postingDateSource: 'reported', datePosted: reportedDate, postedDate: reportedDate }, { locale, url });
      // Source values win; omitted non-critical values use the canonical safe
      // defaults shared by SSG, publisher pages, and the SPA.
      if ('salaryMin' in rec) expect(schema.baseSalary?.value?.minValue).toBe(rec.salaryMin);
      else expect(schema.baseSalary?.value?.minValue).toBeGreaterThan(0);
      expect(schema.jobLocation?.address?.postalCode).toMatch(/^\d{4}$/);
      expect(schema.jobLocation?.address?.streetAddress).toBeTruthy();
      expect(schema.employmentType).toBe('FULL_TIME');
      expect(schema.validThrough).toBeTruthy();
      expect(schema.jobLocation?.address?.addressLocality).toBeTruthy();
      expect(schema.title).toBeTruthy();
      expect(schema.description?.length).toBeGreaterThanOrEqual(50);
      expect(schema.datePosted).toBeTruthy();
      expect(schema.hiringOrganization?.name).toBeTruthy();
      expect(schema.jobLocation).toBeTruthy();
      // Cross-check against the canonical required-field list so this test
      // regresses if the shared list ever changes without a matching assertion.
      expect(MANDATORY_JOBPOSTING_FIELDS.length).toBe(13);
    }
  });
});

describe('publisherAdPagesPlugin — emitted employer profile identity', () => {
  it('derives unique canonical slugs from the profile paths emitted by the build', () => {
    const knownSlugs = employerProfileSlugsFromEmittedProfiles([
      { path: '/aziende/acme-corp/' },
      { path: '/en/aziende/acme-corp/' },
      { path: '/de/aziende/other-ag/' },
      { path: '/fr/aziende/other-ag/' },
      { path: '/aziende/' },
      { path: '/aziende/not-a-profile' },
    ]);

    expect([...knownSlugs]).toEqual(['acme-corp', 'other-ag']);

    const url = 'https://frontaliereticino.ch/lavoro/acme-sviluppatore-lugano/';
    const schema = buildJobPostingSchema({
      ...BASE_REC,
      company: 'Acme Corp',
      companyKey: 'acme-corp',
      postingDateSource: 'reported',
      postedDate: new Date(Date.now() - 86400000).toISOString(),
    }, { locale: 'it', url, knownSlugs });

    expect(schema?.hiringOrganization).toMatchObject({
      '@id': 'https://frontaliereticino.ch/aziende/acme-corp/#organization',
      url: 'https://frontaliereticino.ch/aziende/acme-corp/',
    });
    expect(schema?.hiringOrganization['@id']).not.toBe(`${url}#organization`);
  });

  it('uses the emitted profile registry when rendering a static publisher JobPosting', async () => {
    const emittedProfiles = [{
      locale: 'it' as const,
      path: '/aziende/acme-corp/',
      label: 'Acme Corp',
      indexable: true,
      companyKey: 'acme-corp',
    }];
    // The build signal is process-wide by design; settle it with the same
    // producer payload the closeBundle consumer receives in production.
    resolveEmployerProfilesFlushed(emittedProfiles);

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-ad-profile-'));
    try {
      fs.mkdirSync(path.join(root, 'data', 'jobs', 'by-crawler'), { recursive: true });
      fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist', 'index.html'), '<!doctype html><html></html>');
      fs.writeFileSync(
        path.join(root, 'data', 'jobs', 'by-crawler', 'publisher-submitted.json'),
        JSON.stringify([{
          slug: 'acme-sviluppatore-lugano',
          title: 'Sviluppatore software',
          company: 'Acme Corp',
          companyKey: 'acme-corp',
          location: 'Lugano',
          canton: 'TI',
          postingDateSource: 'reported',
          postedDate: new Date(Date.now() - 86400000).toISOString(),
          description: 'Ruolo software presso Acme Corp con responsabilità su prodotti digitali e collaborazione con il team di Lugano. Seguirai campagne da 200000 impression e 5000 clic al mese.',
          employmentType: 'FULL_TIME',
          tier: 'free',
        }]),
      );

      const plugin = publisherAdPagesPlugin(root) as unknown as {
        closeBundle:
          | (() => Promise<void>)
          | { handler: () => Promise<void> };
      };
      const closeBundle = plugin.closeBundle;
      await (typeof closeBundle === 'function' ? closeBundle() : closeBundle.handler());
      const html = fs.readFileSync(
        path.join(root, 'dist', 'lavoro', 'acme-sviluppatore-lugano', 'index.html'),
        'utf8',
      );
      const jobPosting = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]) as Record<string, unknown>)
        .find((schema) => schema['@type'] === 'JobPosting');
      // The shared shell refuses search statistics, never an employer's own text.
      expect(html).toContain('200000 impression e 5000 clic');
      expect(jobPosting?.hiringOrganization).toMatchObject({
        '@id': 'https://frontaliereticino.ch/aziende/acme-corp/#organization',
        url: 'https://frontaliereticino.ch/aziende/acme-corp/',
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
