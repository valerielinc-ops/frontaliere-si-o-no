import { buildCityHubSeo } from '@/build-plugins/cityJobsHub';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  buildJobCareVariantLandingModel,
  buildJobOfficialGazetteLandingModel,
  buildJobTodayLandingModel,
  buildJobLocationLandingModel,
  buildJobLocationTypeLandingModel,
  buildJobLocationSectorLandingModel,
  buildJobNursesHubLandingModel,
  buildJobSectorRegionLandingModel,
  buildLocationSectorSlug,
  buildLocationSlug,
  buildLocationTypeSlug,
  countJobCareVariantMatches,
  isJobTodayLandingSlug,
  JOB_NURSES_HUB_SLUGS,
  JOB_OFFICIAL_GAZETTE_LANDING_SLUGS,
  resolveEditorialJobLandingDescriptor,
  JOB_TODAY_LANDING_SLUGS,
  partitionByLocation,
  partitionCareClusters,
} from '../build-plugins/jobEditorialLanding';

function job(overrides: Record<string, unknown> = {}) {
  return {
    slug: String(overrides.slug || overrides.id || 'job-id'),
    title: String(overrides.title || 'Software Engineer'),
    titleByLocale: overrides.titleByLocale || {},
    company: String(overrides.company || 'Swisscom'),
    location: String(overrides.location || 'Lugano'),
    contract: String(overrides.contract || 'Full time'),
    postingDateSource: 'reported',
    postedDate: String(overrides.postedDate || '2026-03-09'),
    crawledAt: String(overrides.crawledAt || '2026-03-09T08:00:00.000+01:00'),
    ...overrides,
  };
}

describe('jobEditorialLanding', () => {
  it('builds the editorial landing model with freshness buckets and city hubs', () => {
    const jobs = [
      job({
        slug: 'job-lugano-1',
        title: 'Backend Developer',
        location: 'Lugano',
        contract: 'Tempo pieno',
        postedDate: '2026-03-09',
      }),
      job({
        slug: 'job-lugano-2',
        title: 'Customer Support 60%',
        location: 'Lugano',
        contract: 'Part-time',
        postedDate: '2026-03-08',
      }),
      job({
        slug: 'job-bellinzona-1',
        title: 'Nurse',
        location: 'Bellinzona',
        contract: '80%',
        postedDate: '2026-03-07',
      }),
      job({
        slug: 'job-locarno-old',
        title: 'Electrician',
        location: 'Locarno',
        contract: 'Full time',
        postedDate: '2026-03-01',
      }),
    ];

    const model = buildJobTodayLandingModel({
      jobs,
      locale: 'it',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (job) => String(job.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(model.slug).toBe(JOB_TODAY_LANDING_SLUGS.it);
    expect(model.title).toContain('Offerte di lavoro Ticino oggi');
    expect(model.sections.last24Hours.jobs).toHaveLength(1);
    expect(model.sections.last3Days.jobs).toHaveLength(3);
    expect(model.sections.partTime.jobs).toHaveLength(2);
    expect(model.sections.cities[0]).toMatchObject({
      name: 'Lugano',
      count: 2,
      href: 'https://frontaliereticino.ch/cerca-lavoro-ticino/lugano/',
    });
    expect(model.internalLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Ultime 24 ore' }),
        expect.objectContaining({ label: 'Ultimi 3 giorni' }),
        expect.objectContaining({ label: 'Part-time in Ticino' }),
      ]),
    );
  });

  it('localizes the landing slugs and section labels in four languages', () => {
    expect(JOB_TODAY_LANDING_SLUGS).toEqual({
      it: 'offerte-di-lavoro-ticino-oggi',
      en: 'ticino-jobs-today',
      de: 'jobs-tessin-heute',
      fr: 'offres-emploi-tessin-aujourdhui',
    });

    const model = buildJobTodayLandingModel({
      jobs: [job({ slug: 'job-1', title: 'Software Engineer', location: 'Chiasso', contract: 'Part-time' })],
      locale: 'de',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (job) => String(job.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'jobs-im-tessin',
      localePrefix: '/de',
    });

    expect(model.slug).toBe('jobs-tessin-heute');
    expect(model.heading).toContain('Jobs im Tessin');
    expect(model.sections.last24Hours.label).toBe('Neue Jobs in den letzten 24 Stunden');
    expect(model.sections.last3Days.label).toBe('Jobs der letzten 3 Tage');
    expect(model.sections.partTime.label).toBe('Teilzeitjobs im Tessin');
    expect(model.sections.cityHubLabel).toBe('Nach Stadt suchen');
    expect(model.sections.cities[0].href).toBe('https://frontaliereticino.ch/de/jobs-im-tessin/chiasso/');
  });

  it('shares lightweight location slugs with the emitted page models in every locale', () => {
    const locationJob = job({ slug: 'baden-part-time', title: 'Finance assistant', location: 'Baden', canton: 'AG', contract: 'Part-time' });
    const jobs = [locationJob];
    const partition = partitionByLocation(jobs, ['Baden']);
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const localePrefix = locale === 'it' ? '' : `/${locale}`;
      const common = {
        jobs,
        locale,
        now: new Date().toISOString(),
        localizedSlug: (item: Record<string, unknown>) => String(item.slug),
        baseUrl: 'https://frontaliereticino.ch',
        sectionSlug: 'jobs-in-aargau',
        localePrefix,
        partition,
      };
      expect(buildLocationSlug(locale, 'Baden')).toBe(buildJobLocationLandingModel({ ...common, location: 'Baden' }).slug);
      expect(buildLocationTypeSlug(locale, 'Baden', 'partTime')).toBe(
        buildJobLocationTypeLandingModel({ ...common, location: 'Baden', typeKey: 'partTime' }).slug,
      );
      expect(buildLocationSectorSlug(locale, 'Baden', 'finance')).toBe(
        buildJobLocationSectorLandingModel({ ...common, location: 'Baden', sectorKey: 'finance' }).slug,
      );
    }
  });

  it('names each category with the noun phrase its language needs', () => {
    const common = {
      jobs: [
        job({ slug: 'a', title: 'Apprendista cuoco' }),
        job({ slug: 'b', title: 'Private Banker', category: 'finance' }),
      ],
      location: 'Lugano',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item: { slug?: string }) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'jobs',
      localePrefix: '',
    };
    const labels = (['it', 'en', 'de', 'fr'] as const).map((locale) => {
      const type = buildJobLocationTypeLandingModel({ ...common, locale, typeKey: 'apprenticeship' });
      const sector = buildJobLocationSectorLandingModel({ ...common, locale, sectorKey: 'finance' });
      return [type.feed.label, type.latestLabel, sector.feed.label, sector.latestLabel];
    });
    expect(labels).toEqual([
      ['Offerte di apprendistato a Lugano', 'Nuove offerte di apprendistato a Lugano negli ultimi 3 giorni', 'Offerte nella finanza a Lugano', 'Nuove offerte nella finanza a Lugano'],
      ['Apprenticeships in Lugano', 'Newest apprenticeships in Lugano', 'Finance jobs in Lugano', 'Newest finance jobs in Lugano'],
      ['Lehrstellen in Lugano', 'Neueste Lehrstellen in Lugano', 'Stellen im Finanzwesen in Lugano', 'Neueste Stellen im Finanzwesen in Lugano'],
      ['Offres d’apprentissage à Lugano', 'Nouvelles offres d’apprentissage à Lugano', 'Offres dans la finance à Lugano', 'Nouvelles offres dans la finance à Lugano'],
    ]);
  });

  it('recognizes editorial landing slugs in all supported languages', () => {
    expect(isJobTodayLandingSlug('offerte-di-lavoro-ticino-oggi')).toBe(true);
    expect(isJobTodayLandingSlug('ticino-jobs-today')).toBe(true);
    expect(isJobTodayLandingSlug('jobs-tessin-heute')).toBe(true);
    expect(isJobTodayLandingSlug('offres-emploi-tessin-aujourdhui')).toBe(true);
    expect(isJobTodayLandingSlug('software-engineer-lugano')).toBe(false);
    expect(resolveEditorialJobLandingDescriptor(JOB_OFFICIAL_GAZETTE_LANDING_SLUGS.it)).toMatchObject({ kind: 'official-gazette' });
    expect(resolveEditorialJobLandingDescriptor(JOB_OFFICIAL_GAZETTE_LANDING_SLUGS.en)).toMatchObject({ kind: 'official-gazette' });
  });

  it('builds editorial location landing models for Lugano and localized type combinations', () => {
    const jobs = [
      job({ slug: 'lugano-appr-1', title: 'Apprendistato impiegato di commercio AFC', location: 'Lugano', contract: 'Full time', postedDate: '2026-03-09' }),
      job({ slug: 'lugano-stage-1', title: 'Stage marketing', location: 'Lugano', contract: 'internship', postedDate: '2026-03-08' }),
      job({ slug: 'lugano-pt-1', title: 'Customer support', location: 'Lugano', contract: 'Part-time', postedDate: '2026-03-07' }),
      job({ slug: 'bellinzona-1', title: 'Back office', location: 'Bellinzona', contract: 'Full time', postedDate: '2026-03-09' }),
    ];

    const locationModel = buildJobLocationLandingModel({
      jobs,
      locale: 'it',
      location: 'Lugano',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(locationModel.slug).toBe('ricerca-lugano');
    // The words of the static page: the app replaces that page's head with this model.
    expect(locationModel).toMatchObject({
      heading: buildCityHubSeo('it', 'lugano', 3, 2026).h1,
      title: buildCityHubSeo('it', 'lugano', 3, 2026).title,
      description: buildCityHubSeo('it', 'lugano', 3, 2026).desc,
    });
    expect(locationModel.heading).toBe('Offerte di lavoro a Lugano: 3 annunci attivi');
    const loading = buildJobLocationLandingModel({
      jobs: jobs.slice(0, 1),
      countPending: true,
      locale: 'it',
      location: 'Lugano',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });
    expect(loading.heading).toBe('Offerte di lavoro a Lugano');
    expect(`${loading.title} ${loading.description}`).not.toMatch(/\b1\b/);
    expect(locationModel.totalJobs).toBe(3);
    expect(locationModel.feed.jobs).toHaveLength(3);
    expect(locationModel.relatedTypeLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Apprendistati a Lugano' }),
        expect.objectContaining({ label: 'Stage a Lugano' }),
        expect.objectContaining({ label: 'Part-time a Lugano' }),
      ]),
    );

    const typeModel = buildJobLocationTypeLandingModel({
      jobs,
      locale: 'en',
      location: 'Lugano',
      typeKey: 'apprenticeship',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'find-jobs-ticino',
      localePrefix: '/en',
    });

    expect(typeModel.slug).toBe('search-lugano-apprenticeship');
    expect(typeModel.heading).toBe('Apprenticeship jobs in Lugano, Ticino');
    expect(typeModel.title).toContain('Updated job offers');
    expect(typeModel.totalJobs).toBe(1);
    expect(typeModel.feed.jobs[0]).toMatchObject({
      title: 'Apprendistato impiegato di commercio AFC',
      location: 'Lugano',
    });
    expect(typeModel.parentLocationHref).toBe('https://frontaliereticino.ch/en/find-jobs-ticino/search-lugano/');
  });

  it('supports new city hubs and city plus sector landings', () => {
    const jobs = [
      job({ slug: 'chiasso-fin-1', title: 'Payroll Specialist', location: 'Chiasso', category: 'finance', postedDate: '2026-03-09' }),
      job({ slug: 'chiasso-tech-1', title: 'Software Engineer', location: 'Chiasso', category: 'tech', postedDate: '2026-03-08' }),
      job({ slug: 'locarno-health-1', title: 'Nurse', location: 'Locarno', category: 'health', postedDate: '2026-03-09' }),
    ];

    const chiassoModel = buildJobLocationLandingModel({
      jobs,
      locale: 'it',
      location: 'Chiasso',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(chiassoModel.slug).toBe('ricerca-chiasso');
    expect(chiassoModel.relatedSectorLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Finanza a Chiasso' }),
        expect.objectContaining({ label: 'Tecnologia a Chiasso' }),
      ]),
    );

    const sectorModel = buildJobLocationSectorLandingModel({
      jobs,
      locale: 'it',
      location: 'Chiasso',
      sectorKey: 'finance',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(sectorModel.slug).toBe('ricerca-chiasso-finanza');
    expect(sectorModel.heading).toBe('Finanza a Chiasso in Ticino');
    expect(sectorModel.title).toContain('Finanza a Chiasso');
    expect(sectorModel.description).toContain('ultimi 3 giorni');
    expect(sectorModel.totalJobs).toBe(1);
    expect(sectorModel.feed.jobs[0]).toMatchObject({ title: 'Payroll Specialist', location: 'Chiasso' });
  });

  it('keeps bare acronym collisions in free-text descriptions out of unrelated sector landings', () => {
    const jobs = [
      job({
        slug: 'rolex-5d5fcc9ce3ba',
        title: 'Administrateur BI SAP BW/BO (H/F)',
        company: 'Rolex',
        location: 'Chiasso',
        category: 'operations',
        description: 'Applique les notes de securite et OSS. Administre les serveurs SAP BW/BO. Ensure it meets client requirements. Contact Hr. Rossi for questions.',
        postedDate: '2026-03-09',
      }),
      job({ slug: 'chiasso-health-1', title: 'OSS Ospedale Regionale', location: 'Chiasso', category: 'health', postedDate: '2026-03-09' }),
      job({ slug: 'chiasso-tech-2', title: 'IT Specialist', location: 'Chiasso', category: 'tech', postedDate: '2026-03-09' }),
      job({ slug: 'chiasso-admin-1', title: 'HR Assistant', location: 'Chiasso', category: 'admin', postedDate: '2026-03-09' }),
    ];

    for (const [sectorKey, expectedTitle] of [
      ['health', 'OSS Ospedale Regionale'],
      ['tech', 'IT Specialist'],
      ['admin', 'HR Assistant'],
    ] as const) {
      const sectorModel = buildJobLocationSectorLandingModel({
        jobs,
        locale: 'it',
        location: 'Chiasso',
        sectorKey,
        now: '2026-03-09T10:00:00.000+01:00',
        localizedSlug: (item) => String(item.slug),
        baseUrl: 'https://frontaliereticino.ch',
        sectionSlug: 'cerca-lavoro-ticino',
        localePrefix: '',
      });

      expect(sectorModel.totalJobs).toBe(1);
      expect(sectorModel.feed.jobs[0]).toMatchObject({ title: expectedTitle });
    }
  });

  it('requires health category and a healthcare role in the title', () => {
    const expectedTitles = [
      'Infermiere di reparto',
      'Registered Nurse',
      'Pflegefachfrau EFZ',
      'Fachfrau Gesundheit EFZ',
      'Fachmann Gesundheit EFZ',
      'Fachfrau/Fachmann Gesundheit EFZ',
      'Infirmière diplômée',
      'Aide-soignante',
      'Aides-soignants',
      'Assistente di studio medico',
    ];
    const unrelatedTitles = [
      'Giardiniere',
      'Professore di marketing',
      'Idraulico',
      'Consulente assicurativo',
      'Ingegnere qualità',
      'Fachfrau Marketing',
      'Fachmann Verkauf',
      'Aide administrative',
    ];
    const jobs = [
      ...expectedTitles.map((title, index) => job({
        slug: `health-role-${index}`,
        title,
        category: 'health',
        location: 'Chiasso',
        postedDate: '2026-03-09',
      })),
      ...unrelatedTitles.map((title, index) => job({
        slug: `health-unrelated-${index}`,
        title,
        category: 'health',
        location: 'Chiasso',
        postedDate: '2026-03-09',
      })),
      job({ slug: 'nurse-wrong-category', title: 'Registered Nurse', category: 'finance', location: 'Chiasso' }),
    ];
    const model = buildJobLocationSectorLandingModel({
      jobs,
      locale: 'it',
      location: 'Chiasso',
      sectorKey: 'health',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(model.totalJobs).toBe(expectedTitles.length);
    expect(new Set(model.feed.jobs.map((item) => item.title))).toEqual(new Set(expectedTitles));
  });

  it('builds an official gazette landing from indexed canton competitions', () => {
    const jobs = [
      job({
        slug: 'concorso-generale-2026',
        title: 'Concorso generale 2026',
        company: 'Repubblica e Cantone Ticino',
        location: 'Bellinzona',
        companyDomain: 'concorsi.ti.ch',
        url: "https://www.concorsi.ti.ch/offerte-d'impieghi.html?yid=3994",
        postedDate: '2026-03-09',
      }),
      job({
        slug: 'apprendisti-amministrazione',
        title: 'Apprendisti/e operatori/trici AFC',
        company: 'Amministrazione cantonale',
        location: 'Bellinzona',
        url: 'https://www.concorsi.ti.ch/offerte-d-impieghi.html?yid=4063',
        postedDate: '2026-03-08',
      }),
      job({
        slug: 'backend-lugano',
        title: 'Backend Developer',
        company: 'Swisscom',
        location: 'Lugano',
        postedDate: '2026-03-09',
      }),
    ];

    const model = buildJobOfficialGazetteLandingModel({
      jobs,
      locale: 'it',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(model.slug).toBe(JOB_OFFICIAL_GAZETTE_LANDING_SLUGS.it);
    expect(model.title).toContain('Foglio ufficiale');
    expect(model.totalJobs).toBe(2);
    expect(model.feed.jobs).toHaveLength(2);
    // latestJobs is deduped against feed.jobs by href. Both fixture jobs are
    // already in feed, so latestJobs collapses to empty here.
    expect(model.latestJobs).toHaveLength(0);
    // The counter still says how many are new.
    expect(model.latestCount).toBe(2);
    expect(model.feed.jobs[0]).toMatchObject({ company: 'Repubblica e Cantone Ticino' });
    expect(model.explainerCards).toHaveLength(3);
    expect(model.faq).toHaveLength(3);
  });

  it('includes Foglio ufficiale notices beyond the old cap and forwards source deadlines', () => {
    const jobs = Array.from({ length: 22 }, (_, index) => job({
      slug: `foglio-${index + 1}`,
      title: `Ruolo pubblico ${index + 1}`,
      company: 'Ente pubblico di prova',
      companyKey: 'foglio-ufficiale-ti',
      location: 'Bellinzona',
      url: `https://www.amtsblattportal.ch/api/v1/publications/public-${index + 1}/pdf`,
      postedDate: `2026-12-${String(index + 1).padStart(2, '0')}`,
      deadline: '2027-01-31',
      validThrough: '2027-01-31',
      validThroughSource: 'source',
    }));
    const options = {
      jobs,
      now: '2027-01-01T10:00:00.000+01:00',
      localizedSlug: (item: Record<string, unknown>) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    };

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const model = buildJobOfficialGazetteLandingModel({ ...options, locale });
      expect(model.totalJobs).toBe(22);
      expect(model.feed.jobs).toHaveLength(22);
      expect(model.feed.jobs[0]).toMatchObject({ title: 'Ruolo pubblico 22', applicationDeadline: '2027-01-31' });
    }
  });

  it('does not use a recent Foglio read to age out the separate canton portal feed', () => {
    const model = buildJobOfficialGazetteLandingModel({
      jobs: [
        job({
          slug: 'old-canton-portal',
          title: 'Posto del portale cantonale',
          company: 'Repubblica e Cantone Ticino',
          companyDomain: 'concorsi.ti.ch',
          url: 'https://www.concorsi.ti.ch/offerte-d-impieghi.html?yid=old',
          postedDate: '2026-11-01',
          crawledAt: '2026-11-02T04:00:00.000Z',
        }),
        job({
          slug: 'fresh-foglio',
          title: 'Posto del Foglio ufficiale',
          company: 'Comune di prova',
          companyKey: 'foglio-ufficiale-ti',
          url: 'https://www.amtsblattportal.ch/api/v1/publications/fresh/pdf',
          postedDate: '2026-12-27',
          crawledAt: '2026-12-27T04:00:00.000Z',
          deadline: '2027-01-31',
        }),
      ],
      locale: 'it',
      now: '2026-12-27T12:00:00.000Z',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(model.totalJobs).toBe(2);
  });

  it('counts only the official competitions still open and links the public competitions page', () => {
    const official = (slug: string, extra: Record<string, unknown>) => job({
      slug,
      title: slug,
      company: 'Repubblica e Cantone Ticino',
      location: 'Bellinzona',
      url: `https://www.concorsi.ti.ch/offerte-d-impieghi.html?yid=${slug}`,
      postedDate: '2026-12-01',
      ...extra,
    });
    const model = buildJobOfficialGazetteLandingModel({
      jobs: [
        official('open', { crawledAt: '2026-12-23T04:00:00Z', description: '## Scadenza\n31 gennaio 2027' }),
        official('deadline-passed', { crawledAt: '2026-12-23T04:00:00Z', description: '## Scadenza\n9 dicembre 2026' }),
        official('dropped-by-source', { crawledAt: '2026-11-02T04:00:00Z' }),
        official('no-stated-deadline', { crawledAt: '2026-12-22T04:00:00Z' }),
      ],
      locale: 'it',
      now: '2026-12-23T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(model.totalJobs).toBe(2);
    expect(model.internalLinks[0]).toEqual({ label: 'Concorsi pubblici Ticino', href: 'https://frontaliereticino.ch/concorsi-pubblici-lugano/' });
    expect(model.internalLinks).toContainEqual({ label: 'Concorsi scolastici Ticino', href: 'https://frontaliereticino.ch/concorsi-scolastici-ticino/' });
  });

  it('closes a competition at midnight in Switzerland, not at midnight UTC', () => {
    const modelAt = (now: string) => buildJobOfficialGazetteLandingModel({
      jobs: [job({
        slug: 'last-day',
        title: 'last-day',
        company: 'Repubblica e Cantone Ticino',
        location: 'Bellinzona',
        url: 'https://www.concorsi.ti.ch/offerte-d-impieghi.html?yid=last-day',
        postedDate: '2026-12-01',
        crawledAt: '2026-12-31T04:00:00Z',
        description: '## Scadenza\n31 dicembre 2026',
      })],
      locale: 'it',
      now,
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });
    expect(modelAt('2026-12-31T23:30:00+01:00').totalJobs).toBe(1);
    expect(modelAt('2027-01-01T00:30:00+01:00').totalJobs).toBe(0);
  });

  it('builds a nurses hub with care variants and localized copy', () => {
    const jobs = [
      job({ slug: 'infermiere-clinica', title: 'Infermiere di clinica', description: 'Ruolo in clinica privata a Lugano', company: 'Clinica Sant Anna', location: 'Lugano', category: 'health', postedDate: '2026-03-09' }),
      job({ slug: 'oss-casa-anziani', title: 'Operatore sociosanitario OSS', company: 'Casa Anziani Serena', location: 'Bellinzona', category: 'health', postedDate: '2026-03-08' }),
      job({ slug: 'educatore-comunita', title: 'Educatore sociale', company: 'Fondazione Crescere', location: 'Mendrisio', category: 'health', postedDate: '2026-03-07' }),
      job({ slug: 'infermiere-casa-anziani', title: 'Infermiere casa anziani', description: 'Attivita in casa anziani del Locarnese', company: 'Casa Anziani Sole', location: 'Locarno', category: 'health', postedDate: '2026-03-09' }),
    ];

    const model = buildJobNursesHubLandingModel({
      jobs,
      locale: 'it',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    expect(model.slug).toBe(JOB_NURSES_HUB_SLUGS.it);
    expect(model.title).toContain('Infermieri in Ticino');
    expect(model.totalJobs).toBe(4);
    expect(model.feed.jobs.map((item) => item.title).sort()).toEqual([
      'Infermiere di clinica',
      'Infermiere casa anziani',
    ].sort());
    expect(model.nearbyRoles).toMatchObject({
      label: 'Ruoli vicini',
      jobs: [
        expect.objectContaining({ title: 'Operatore sociosanitario OSS' }),
        expect.objectContaining({ title: 'Educatore sociale' }),
      ],
    });
    expect(model.variants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Cliniche in Ticino' }),
        expect.objectContaining({ label: 'Case anziani in Ticino' }),
        expect.objectContaining({ label: 'OSS in Ticino' }),
        expect.objectContaining({ label: 'Educatori in Ticino' }),
      ]),
    );
    expect(model.explainerCards).toHaveLength(3);
    expect(model.faq).toHaveLength(3);
  });

  it('separates nurse titles from nearby care roles in all four locales without losing links', () => {
    const jobs = [
      job({ slug: 'nurse-it', title: 'Infermiere di reparto', category: 'health' }),
      job({ slug: 'nurse-en', title: 'Registered Nurse', category: 'health' }),
      job({ slug: 'nurse-de', title: 'Pflegefachfrau EFZ', category: 'health' }),
      job({ slug: 'nurse-fr', title: 'Infirmière diplômée', category: 'health' }),
      job({ slug: 'nearby-oss-it', title: 'Operatore sociosanitario OSS', category: 'health' }),
      job({ slug: 'nearby-assistant-en', title: 'Nursing assistant', category: 'health' }),
      job({ slug: 'nearby-fage-de', title: 'Fachfrau Gesundheit EFZ', category: 'health' }),
      job({ slug: 'nearby-fage-slash-de', title: 'Fachfrau/-mann Gesundheit EFZ', category: 'health', description: '' }),
      job({ slug: 'nearby-aide-fr', title: 'Aide-soignante', category: 'health' }),
      job({ slug: 'nearby-home-admin-en', title: 'Nursing Home Administrator', category: 'health', description: '' }),
      job({
        slug: 'unrelated-health-description',
        title: 'Payroll administrator',
        category: 'health',
        description: 'Supports hospital staff and nurses with payroll reports.',
      }),
    ];
    const partition = partitionCareClusters(jobs);
    const nurseSlugs = ['nurse-it', 'nurse-en', 'nurse-de', 'nurse-fr'];
    const nearbySlugs = ['nearby-oss-it', 'nearby-assistant-en', 'nearby-fage-de', 'nearby-fage-slash-de', 'nearby-aide-fr', 'nearby-home-admin-en'];
    const nearbyLabels = {
      it: 'Ruoli vicini',
      en: 'Nearby roles',
      de: 'Weitere passende Berufe',
      fr: 'Métiers proches',
    } as const;

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const options: Parameters<typeof buildJobNursesHubLandingModel>[0] = {
        jobs,
        locale,
        now: '2026-03-09T10:00:00.000+01:00',
        localizedSlug: (item) => String(item.slug),
        baseUrl: 'https://frontaliereticino.ch',
        sectionSlug: 'cerca-lavoro-ticino',
        localePrefix: locale === 'it' ? '' : `/${locale}`,
      };
      const model = buildJobNursesHubLandingModel({ ...options, partition });
      const withoutPartition = buildJobNursesHubLandingModel(options);

      expect(model).toEqual(withoutPartition);
      expect(model.totalJobs).toBe(10);
      expect(model.feed.jobs).toHaveLength(4);
      expect(model.feed.jobs.every((item) => nurseSlugs.includes(String(item.slug)))).toBe(true);
      expect(model.nearbyRoles?.label).toBe(nearbyLabels[locale]);
      expect(model.nearbyRoles?.jobs.map((item) => item.slug).sort()).toEqual(nearbySlugs.slice().sort());
      expect(model.feed.jobs.some((item) => item.slug === 'unrelated-health-description')).toBe(false);

      const visibleSlugs = [
        ...model.feed.jobs,
        ...(model.nearbyRoles?.jobs ?? []),
        ...model.latestJobs,
      ].map((item) => item.slug);
      expect(new Set(visibleSlugs)).toEqual(new Set([...nurseSlugs, ...nearbySlugs]));
      expect(visibleSlugs).toHaveLength(new Set(visibleSlugs).size);
    }
  });

  it('shows nearby roles separately only below five nurse links', () => {
    const nurses = Array.from({ length: 5 }, (_, index) => job({
      slug: `threshold-nurse-${index + 1}`,
      title: `Registered Nurse ${index + 1}`,
      category: 'health',
    }));
    const nearby = job({ slug: 'threshold-nearby-oss', title: 'Operatore sociosanitario OSS', category: 'health' });
    const options: Omit<Parameters<typeof buildJobNursesHubLandingModel>[0], 'jobs'> = {
      locale: 'it' as const,
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    };
    const belowThreshold = buildJobNursesHubLandingModel({ ...options, jobs: [...nurses.slice(0, 4), nearby] });
    const atThreshold = buildJobNursesHubLandingModel({ ...options, jobs: [...nurses, nearby] });
    const noNearby = buildJobNursesHubLandingModel({ ...options, jobs: nurses.slice(0, 4) });

    expect(belowThreshold.feed.jobs).toHaveLength(4);
    expect(belowThreshold.nearbyRoles?.jobs.map((item) => item.slug)).toEqual(['threshold-nearby-oss']);
    expect(atThreshold.nearbyRoles).toBeUndefined();
    expect(atThreshold.feed.jobs.slice(0, 5).every((item) => String(item.slug).startsWith('threshold-nurse-'))).toBe(true);
    expect(atThreshold.feed.jobs.map((item) => item.slug)).toContain('threshold-nearby-oss');
    expect(noNearby.nearbyRoles).toBeUndefined();
  });

  it('renders nearby jobs in the nurses page, latest kicker and ItemList', () => {
    const source = readFileSync(new URL('../build-plugins/jobsSeoPagesPlugin.ts', import.meta.url), 'utf8');
    const start = source.indexOf('const model = buildJobNursesHubLandingModel');
    const end = source.indexOf("recordEmit('editorial-nurses'", start);
    const nursesRenderer = source.slice(start, end);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(nursesRenderer).toContain('...(model.nearbyRoles?.jobs ?? [])');
    expect(nursesRenderer).toContain('${model.nearbyRoles ? `<section class="s-KZc0LQ">');
    expect(nursesRenderer).toContain('${esc(model.nearbyRoles.label)}');
    expect(nursesRenderer).toContain('${renderJobList(model.nearbyRoles.jobs)}');
  });

  it('builds care variant pages with parent hub and sibling links', () => {
    const jobs = [
      job({ slug: 'infermiere-clinica', title: 'Infermiere di clinica', description: 'Ruolo in clinica privata a Lugano', company: 'Clinica Sant Anna', location: 'Lugano', category: 'health', postedDate: '2026-03-09' }),
      job({ slug: 'oss-casa-anziani', title: 'Operatore sociosanitario OSS', company: 'Casa Anziani Serena', location: 'Bellinzona', category: 'health', postedDate: '2026-03-08' }),
      job({ slug: 'educatore-comunita', title: 'Educatore sociale', company: 'Fondazione Crescere', location: 'Mendrisio', category: 'health', postedDate: '2026-03-07' }),
      job({ slug: 'infermiere-casa-anziani', title: 'Infermiere casa anziani', description: 'Attivita in casa anziani del Locarnese', company: 'Casa Anziani Sole', location: 'Locarno', category: 'health', postedDate: '2026-03-09' }),
    ];

    const model = buildJobCareVariantLandingModel({
      jobs,
      locale: 'en',
      clusterKey: 'clinics',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'find-jobs-ticino',
      localePrefix: '/en',
    });

    expect(model.slug).toBe('clinics-ticino-jobs');
    expect(model.heading).toContain('Clinics in Ticino');
    expect(model.totalJobs).toBe(1);
    expect(model.parentHubHref).toBe('https://frontaliereticino.ch/en/find-jobs-ticino/nurses-in-ticino/');
    expect(model.siblingLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Care homes in Ticino' }),
        expect.objectContaining({ label: 'Healthcare assistants in Ticino' }),
      ]),
    );
  });

  it('excludes jobs whose description mentions "OSS" as unrelated jargon, not the healthcare role', () => {
    // Regression: rolex-5d5fcc9ce3ba ("Administrateur BI SAP BW/BO") was
    // showing up on /oss-ginevra/ because its description mentions applying
    // "notes de securite et OSS" (SAP's Online Service System support
    // notes) — unrelated to "operatore socio-sanitario". Bare "oss" must
    // only be trusted in the curated title, not free-text description.
    const jobs = [
      job({
        slug: 'rolex-5d5fcc9ce3ba',
        title: 'Administrateur BI SAP BW/BO (H/F)',
        description: 'Appliquer les notes de securite et OSS. Administrer les serveurs associes a BW et BO.',
        company: 'Rolex',
        location: 'Geneve',
        canton: 'GE',
        category: 'Amministrazione',
        postedDate: '2026-03-09',
      }),
      job({
        slug: 'oss-casa-anziani-ge',
        title: 'Operatore sociosanitario OSS',
        company: 'Casa Anziani Serena',
        location: 'Geneve',
        canton: 'GE',
        category: 'health',
        postedDate: '2026-03-08',
      }),
    ];

    const model = buildJobCareVariantLandingModel({
      jobs,
      locale: 'it',
      clusterKey: 'oss',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ginevra',
      localePrefix: '',
      canton: 'GE',
    });

    expect(model.totalJobs).toBe(1);
    expect(model.feed.jobs[0]).toMatchObject({ company: 'Casa Anziani Serena' });
  });

  it('keeps the canton display casing in lowercased care-variant labels', () => {
    const jobs = [
      job({ slug: 'educatore-comunita', title: 'Educatore sociale', company: 'Fondazione Crescere', location: 'Mendrisio', category: 'health', postedDate: '2026-03-07' }),
    ];

    const model = buildJobCareVariantLandingModel({
      jobs,
      locale: 'it',
      clusterKey: 'educators',
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    });

    // The label is lowercased for mid-sentence use, but the canton display
    // name must keep its casing ("educatori in Ticino", never "in ticino").
    expect(model.feed.label).toBe('Offerte educatori in Ticino');
    expect(model.latestLabel).toBe('Nuove offerte educatori in Ticino negli ultimi 3 giorni');
    expect(model.heading).toBe('Educatori in Ticino');
    expect(model.intro).toBe('Questa pagina mostra solo gli annunci della voce «Educatori in Ticino», scelti tra tutte le offerte di lavoro nella sanità.');
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('writes the healthcare, gazette and today pages for readers, not for us (%s)', (locale) => {
    const base = {
      jobs: [job({ slug: 'infermiere-reparto', title: 'Infermiere di reparto', company: 'Clinica Esempio', location: 'Lugano', category: 'health', postedDate: '2026-03-07' })],
      locale,
      now: '2026-03-09T10:00:00.000+01:00',
      localizedSlug: (item: { slug?: unknown }) => String(item.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
    };
    // Property names such as `clusterKey` are ours; only what a reader sees counts.
    const strings = (value: unknown): string[] => (typeof value === 'string'
      ? (/\s/.test(value) ? [value] : [])
      : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
    const copy = strings([
      buildJobNursesHubLandingModel(base),
      buildJobOfficialGazetteLandingModel(base),
      buildJobCareVariantLandingModel({ ...base, clusterKey: 'educators' }),
      buildJobTodayLandingModel(base),
    ]).join('\n');
    expect(copy.length).toBeGreaterThan(1000);
    expect(copy).not.toMatch(/cluster|convert|high-intent|forte intention|job board|index(?:ed|iert|és|ees|izzati)|\bhub\b|\bfeed (?:include|can)|landing/i);
  });

  it('resolves location and location+type editorial descriptors from route slugs', () => {
    expect(resolveEditorialJobLandingDescriptor('infermieri-in-ticino')).toMatchObject({
      kind: 'nurses-hub',
    });
    expect(resolveEditorialJobLandingDescriptor('cliniche-ticino')).toMatchObject({
      kind: 'care-variant',
      clusterKey: 'clinics',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-lugano')).toMatchObject({
      kind: 'location',
      location: 'Lugano',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-lugano-apprendistato')).toMatchObject({
      kind: 'location-type',
      location: 'Lugano',
      typeKey: 'apprenticeship',
    });
    expect(resolveEditorialJobLandingDescriptor('search-bellinzona-internship')).toMatchObject({
      kind: 'location-type',
      location: 'Bellinzona',
      typeKey: 'internship',
    });
    expect(resolveEditorialJobLandingDescriptor('search-chiasso-finance')).toMatchObject({
      kind: 'location-sector',
      location: 'Chiasso',
      sectorKey: 'finance',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-random')).toBeNull();
  });

  it('resolves sector-region descriptors (sector-first pattern)', () => {
    // Italian: ricerca-{sector}-ticino
    expect(resolveEditorialJobLandingDescriptor('ricerca-sanita-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'health',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-finanza-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'finance',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-tecnologia-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'tech',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-ingegneria-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'engineering',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-amministrazione-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'admin',
    });

    // English: search-{sector}-ticino
    expect(resolveEditorialJobLandingDescriptor('search-health-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'health',
    });

    // German: suche-{sector}-tessin
    expect(resolveEditorialJobLandingDescriptor('suche-gesundheit-tessin')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'health',
    });

    // French: recherche-{sector}-tessin
    expect(resolveEditorialJobLandingDescriptor('recherche-sante-tessin')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'health',
    });

    // SEO plugin alias slugs (Italian keys that differ from JOB_SECTOR_DEFS)
    expect(resolveEditorialJobLandingDescriptor('ricerca-informatica-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'tech',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-vendita-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'sales',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-ristorazione-ticino')).toMatchObject({
      kind: 'sector-region',
      sectorKey: 'hospitality',
    });

    // Unknown sector should still return null
    expect(resolveEditorialJobLandingDescriptor('ricerca-unknown-ticino')).toBeNull();
    // Non-region suffix should still return null
    expect(resolveEditorialJobLandingDescriptor('ricerca-sanita-roma')).toBeNull();
  });

  it('does not break existing location-first patterns', () => {
    expect(resolveEditorialJobLandingDescriptor('ricerca-lugano')).toMatchObject({
      kind: 'location',
      location: 'Lugano',
    });
    expect(resolveEditorialJobLandingDescriptor('search-chiasso-finance')).toMatchObject({
      kind: 'location-sector',
      location: 'Chiasso',
      sectorKey: 'finance',
    });
    expect(resolveEditorialJobLandingDescriptor('ricerca-lugano-apprendistato')).toMatchObject({
      kind: 'location-type',
      location: 'Lugano',
      typeKey: 'apprenticeship',
    });
  });

  it('builds a sector-region landing model', () => {
    const healthJobs = [
      job({ id: 'h1', title: 'Infermiere di reparto', category: 'health', location: 'Lugano' }),
      job({ id: 'h2', title: 'Assistente di studio medico', category: 'health', location: 'Bellinzona' }),
      job({ id: 'f1', title: 'Contabile', category: 'finance', location: 'Lugano' }),
    ];
    const model = buildJobSectorRegionLandingModel({
      jobs: healthJobs,
      locale: 'it',
      sectorKey: 'health',
      now: '2025-07-01T12:00:00Z',
      localizedSlug: (j) => String(j.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'lavoro-ticino',
      localePrefix: '',
    });
    expect(model.kind).toBe('sector-region');
    expect(model.sectorKey).toBe('health');
    expect(model.totalJobs).toBe(2);
    expect(model.heading).toContain('Sanità');
    expect(model.heading).toContain('Ticino');
    expect(model.siblingSectorLinks.every((l) => l.key !== 'health')).toBe(true);
    expect(model.siblingSectorLinks.find((l) => l.key === 'finance')).toBeTruthy();
  });

  it('scopes the today landing to the requested canton (BASILEA = BS + BL)', () => {
    // Regression: per-canton today pages used to surface jobs from every
    // canton (recent24h/recent3d/partTime did not filter by canton). For
    // BASILEA the URL-group key never matched any job's canton field, so
    // naive equality would have produced 0 jobs.
    const now = '2026-05-15T10:00:00.000+02:00';
    const mixed = [
      job({ slug: 'bs-1', title: 'Pflegefachperson Basel', location: 'Basel', canton: 'BS', postedDate: '2026-05-15' }),
      job({ slug: 'bl-1', title: 'Sachbearbeiter Liestal', location: 'Liestal', canton: 'BL', postedDate: '2026-05-14' }),
      job({ slug: 'bs-2', title: 'Disponent 60%', location: 'Allschwil', canton: 'BS', contract: 'Part-time', postedDate: '2026-05-13' }),
      job({ slug: 'ti-1', title: 'Backend Developer', location: 'Lugano', canton: 'TI', postedDate: '2026-05-15' }),
      job({ slug: 'zh-1', title: 'UX Designer', location: 'Zurich', canton: 'ZH', postedDate: '2026-05-15' }),
    ];

    const basilea = buildJobTodayLandingModel({
      jobs: mixed,
      locale: 'it',
      now,
      localizedSlug: (j) => String(j.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-basilea',
      localePrefix: '',
      canton: 'BASILEA',
    });
    expect(basilea.totalJobs).toBe(3);
    const allFeedSlugs = [
      ...basilea.sections.last24Hours.jobs,
      ...basilea.sections.last3Days.jobs,
      ...basilea.sections.partTime.jobs,
    ].map((j) => j.href);
    expect(allFeedSlugs.every((href) => !href.includes('/ti-1/'))).toBe(true);
    expect(allFeedSlugs.every((href) => !href.includes('/zh-1/'))).toBe(true);
    expect(basilea.sections.partTime.jobs.some((j) => j.href.includes('/bs-2/'))).toBe(true);
    expect(basilea.sections.cities.length).toBeGreaterThan(0);
    expect(basilea.sections.cities.every((c) => ['Basel', 'Liestal', 'Allschwil'].includes(c.name))).toBe(true);

    const ti = buildJobTodayLandingModel({
      jobs: mixed,
      locale: 'it',
      now,
      localizedSlug: (j) => String(j.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-ticino',
      localePrefix: '',
      canton: 'TI',
    });
    expect(ti.totalJobs).toBe(1);
  });

  it('scopes nurses-hub and care-variant to the requested canton', () => {
    // Job titles must match HEALTHCARE_TITLE_ROLE_REGEX inside
    // `isNursingHubJob`; `Pflegefachperson` alone does not (the regex covers
    // `nurse`, `infermier*`, `oss`, etc.). Use roles that the regex matches.
    const now = '2026-05-15T10:00:00.000+02:00';
    const nursing = [
      job({ slug: 'bs-pflege-1', title: 'Nurse clinic Basel Universitätsspital', location: 'Basel', canton: 'BS', category: 'health', description: 'Hospital ward in Basel clinic', postedDate: '2026-05-15' }),
      job({ slug: 'ti-infermiere-1', title: 'Infermiere reparto medicina ospedale Lugano', location: 'Lugano', canton: 'TI', category: 'health', description: 'Clinica e ospedale Lugano', postedDate: '2026-05-14' }),
      job({ slug: 'ti-infermiere-2', title: 'Infermiera diplomata clinica Bellinzona', location: 'Bellinzona', canton: 'TI', category: 'health', description: 'Clinica e ospedale Bellinzona', postedDate: '2026-05-13' }),
    ];

    const basileaNurses = buildJobNursesHubLandingModel({
      jobs: nursing,
      locale: 'it',
      now,
      localizedSlug: (j) => String(j.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-basilea',
      localePrefix: '',
      canton: 'BASILEA',
    });
    expect(basileaNurses.totalJobs).toBe(1);
    expect(basileaNurses.feed.jobs.every((j) => !j.href.includes('/ti-'))).toBe(true);

    const basileaClinics = buildJobCareVariantLandingModel({
      jobs: nursing,
      locale: 'it',
      clusterKey: 'clinics',
      now,
      localizedSlug: (j) => String(j.slug),
      baseUrl: 'https://frontaliereticino.ch',
      sectionSlug: 'cerca-lavoro-basilea',
      localePrefix: '',
      canton: 'BASILEA',
    });
    expect(basileaClinics.feed.jobs.every((j) => !j.href.includes('/ti-'))).toBe(true);
    const carePartition = partitionCareClusters(nursing);
    expect(countJobCareVariantMatches(nursing, 'clinics', 'BASILEA')).toBe(basileaClinics.totalJobs);
    expect(countJobCareVariantMatches(nursing, 'clinics', 'BASILEA', carePartition)).toBe(basileaClinics.totalJobs);
  });

  it('links the care variants of the canton of the page, and only those with a page', () => {
    const now = '2026-05-15T10:00:00.000+02:00';
    const jobs = [
      job({ slug: 'ag-1', title: 'Infermiere clinica Aarau', location: 'Aarau', canton: 'AG', category: 'health', description: 'Clinica', postedDate: '2026-05-15' }),
      job({ slug: 'ag-2', title: 'OSS casa anziani Baden', location: 'Baden', canton: 'AG', category: 'health', description: 'Casa anziani', postedDate: '2026-05-14' }),
      job({ slug: 'ti-1', title: 'Infermiere clinica Lugano', location: 'Lugano', canton: 'TI', category: 'health', description: 'Clinica', postedDate: '2026-05-14' }),
      job({ slug: 'ti-2', title: 'Educatore sociale Lugano', location: 'Lugano', canton: 'TI', category: 'health', description: 'Educatore', postedDate: '2026-05-14' }),
    ];
    const sections = {
      AG: { it: 'cerca-lavoro-argovia', en: 'find-jobs-aargau', de: 'jobs-im-aargau', fr: 'trouver-emploi-argovie' },
      TI: { it: 'cerca-lavoro-ticino', en: 'find-jobs-ticino', de: 'jobs-im-tessin', fr: 'trouver-emploi-tessin' },
    } as const;
    const partition = partitionCareClusters(jobs);
    const keys = ['clinics', 'careHomes', 'oss', 'educators'] as const;
    for (const canton of ['AG', 'TI'] as const) {
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        const localePrefix = locale === 'it' ? '' : `/${locale}`;
        const base = `https://frontaliereticino.ch${localePrefix}/${sections[canton][locale]}`;
        const common = {
          jobs, locale, now, canton, localePrefix,
          localizedSlug: (j: Record<string, unknown>) => String(j.slug),
          baseUrl: 'https://frontaliereticino.ch',
          sectionSlug: sections[canton][locale],
        };
        // The build emits a variant page exactly when the canton has a match for it.
        const emitted = keys.filter((key) => countJobCareVariantMatches(jobs, key, canton, partition) > 0);
        const variantPage = (clusterKey: (typeof keys)[number]) => {
          const page = buildJobCareVariantLandingModel({ ...common, clusterKey, partition });
          return { key: clusterKey, href: `${base}/${page.slug}/`, label: page.heading, count: page.totalJobs };
        };
        const byKey = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key);
        const expected = emitted.map(variantPage).sort(byKey);
        for (const shared of [undefined, partition]) {
          const hub = buildJobNursesHubLandingModel({ ...common, partition: shared });
          expect([...hub.variants].sort(byKey)).toEqual(expected);
          const clinics = buildJobCareVariantLandingModel({ ...common, clusterKey: 'clinics', partition: shared });
          expect([...clinics.siblingLinks].sort(byKey)).toEqual(expected.filter((link) => link.key !== 'clinics'));
          if (canton === 'AG') {
            expect(emitted).not.toContain('educators');
            const shown = [...hub.variants, ...clinics.siblingLinks].map((link) => `${link.label} ${new URL(link.href).pathname}`);
            expect(shown.filter((text) => /ticino|tessin/i.test(text))).toEqual([]);
          }
        }
      }
    }
  });
});
