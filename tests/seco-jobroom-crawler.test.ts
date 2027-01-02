import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildJobPostingSchema } from '../build-plugins/shared/jobPostingSchema';
import { evaluateAuthoritativeSnapshot } from '../scripts/lib/crawler-template.mjs';
import { mergePreserveLocaleData } from '../scripts/lib/dedicated-crawler-common.mjs';
import { needsTranslation } from '../scripts/relocalize-pending-jobs.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { fetchSecoAdSnapshot, fetchSecoEmployers, probeSecoOnlineSinceCeiling, probeSecoSearchWindow, readSecoSearchPage, SECO_WIDE_READ_SIZE } from '../scripts/lib/prospector/sources/seco-jobroom.mjs';
import {
  addJobsToCorpusIndex,
  buildCorpusIndex,
  emptyCorpusIndex,
  matchCorpus,
} from '../scripts/lib/seco-jobroom-corpus-index.mjs';
import {
  advertisedCity,
  cantonsFromEnv,
  classifyAdvertisement,
  fetchAllSecoJobroomJobs,
  formatRunCounters,
  isTrustedDomain,
  resolveSecoAdLanguage,
  restoreSecoRecoveryRoutes,
  resyncStoredSecoLanguages,
  SECO_JOBROOM_KEY,
  scrubContactData,
  selectPublishableJobs,
  validateReconciledSecoSnapshot,
} from '../scripts/lib/seco-jobroom-job-parser.mjs';
import { isTranslationHoldCrawlerKey } from '../scripts/lib/translation-publication-hold.mjs';
import { jobDetailOwnershipPathsFor } from '../scripts/lib/published-slug-stability.mjs';

const NOW = new Date();
const day = (offset: number) => new Date(NOW.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
const BODY = Array.from({ length: 70 }, (_, i) => `aufgabe${i}`).join(' ');

describe('SECO verified recovery route ownership', () => {
  it('preserves an archive alias owner when the same slug has an active route in another canton', () => {
    const url = 'https://www.job-room.ch/job-search/job/12345';
    const job = {
      id: '12345',
      url,
      companyKey: SECO_JOBROOM_KEY,
      canton: 'AG',
      postingDateSource: 'reported',
      sourceLang: 'de',
      title: 'Transportdisponent',
      slug: 'current-buchs-route',
      slugByLocale: { it: 'current-buchs-route' },
    };
    const previous = {
      ...job,
      slug: 'buchs-shared-opening',
      slugByLocale: { it: 'buchs-shared-opening' },
    };
    const archived = {
      ...previous,
      canton: 'SG',
      expiredAt: new Date(NOW.getTime() - 10 * 86_400_000).toISOString(),
    };

    const previousPath = jobDetailOwnershipPathsFor('it', 'buchs-shared-opening', previous, { expired: true })?.paths[0];
    const archivePath = jobDetailOwnershipPathsFor('it', 'buchs-shared-opening', archived, { expired: true })?.paths[0];
    expect(previousPath).toBeTruthy();
    expect(archivePath).toBeTruthy();
    expect(previousPath).not.toBe(archivePath);
    const restored = restoreSecoRecoveryRoutes(job, previous, archived);

    expect(restored).not.toBeNull();
    expect(jobDetailOwnershipPathsFor('it', 'buchs-shared-opening', restored, { expired: false })?.paths.sort())
      .toEqual([previousPath, '/cerca-lavoro-ticino/buchs-shared-opening'].sort());
    expect(restored?.routeOwners).toContainEqual({
      locale: 'it',
      slug: 'buchs-shared-opening',
      path: archivePath,
      canton: 'SG',
    });
  });

  it('leaves an advertisement unrecovered when an archive slug has no explicit canton owner', () => {
    const url = 'https://www.job-room.ch/job-search/job/67890';
    const job = {
      id: '67890', url, companyKey: SECO_JOBROOM_KEY, canton: 'AG', postingDateSource: 'reported',
      sourceLang: 'de', title: 'Transportdisponent', slug: 'buchs-current', slugByLocale: { it: 'buchs-current' },
    };
    const previous = {
      ...job, slug: 'buchs-history', slugByLocale: { it: 'buchs-history' },
    };
    const archived = {
      ...previous, canton: undefined, previousSlugCantonByLocale: {},
    };

    expect(jobDetailOwnershipPathsFor('it', 'buchs-history', archived, { expired: true })?.paths[0]).toBeUndefined();
    expect(restoreSecoRecoveryRoutes(job, previous, archived)).toBeNull();
  });
});

function ad(id: string, overrides: Record<string, any> = {}) {
  const { jobContent = {}, publication = {}, ...rest } = overrides;
  return {
    jobAdvertisement: {
      id,
      status: 'PUBLISHED_PUBLIC',
      sourceSystem: 'API',
      fingerprint: `fp-${id}`,
      externalReference: null,
      reportingObligation: false,
      reportingObligationEndDate: null,
      ...rest,
      publication: {
        startDate: day(-3), endDate: day(50), publicDisplay: true, restrictedDisplay: true, companyAnonymous: false,
        ...publication,
      },
      jobContent: {
        externalUrl: `https://careers.acme-${id}.example/jobs/${id}`,
        jobDescriptions: [{ languageIsoCode: 'de', title: `Techniker ${id}`, description: `${BODY} ${id}` }],
        company: { name: `Acme ${id} AG`, street: 'Via Roma', houseNumber: '4', postalCode: '6900', city: 'Lugano', surrogate: false },
        employment: { workloadPercentageMin: '100', workloadPercentageMax: '100', permanent: true, shortEmployment: false },
        location: { city: 'Lugano', postalCode: '6900', cantonCode: 'TI', countryIsoCode: 'CH' },
        applyChannel: null,
        publicContact: null,
        ...jobContent,
      },
    },
  };
}

const classify = (row: unknown) => classifyAdvertisement(row, NOW) as any;
const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];
const sleepImpl = async () => {};
const feedResponse = (url: string, status: number, body: string, total?: number) => {
  const response = new Response(body, {
    status,
    headers: total === undefined ? {} : { 'x-total-count': String(total) },
  });
  Object.defineProperty(response, 'url', { value: url });
  return response;
};

describe('classifyAdvertisement — what may be published', () => {
  it.each([
    ['Cuoco', { it: 'Cuoco', de: 'Koch', en: 'Cook', fr: 'Cuisinier' }],
    ['Infermiere', { it: 'Infermiere', de: 'Pflegefachperson', en: 'Nurse', fr: 'Infirmier' }],
    ['Aiuto cuoco', { de: 'Aiuto cuoco' }],
    ['Kaley Cuoco', { de: 'Kaley Cuoco' }],
  ])('separates the source title %s from the description language on entry', (title, titles) => {
    const { job } = classify(ad('role', {
      jobContent: { jobDescriptions: [{ languageIsoCode: 'de', title, description: BODY }] },
    })).candidate;
    expect(job).toMatchObject({ title, sourceLang: 'de', descriptionByLocale: { de: BODY } });
    expect(job.titleByLocale).toEqual(titles);
  });

  it.each([
    ['de', 'Gärtner für das Gewächshaus',
      'Wir suchen eine Person, die sich um unsere Pflanzen kümmert. Sie arbeiten mit uns im Gewächshaus und sorgen dafür, dass die jungen Pflanzen genug Wasser und Licht haben. Zu Ihren Aufgaben gehören die Pflege der Beete und die Vorbereitung der Aussaat. Gemeinsam mit dem Team dokumentieren Sie die Entwicklung der Pflanzen und planen den nächsten Anbau.'],
    ['fr', 'Jardinier pour notre serre',
      'Nous recherchons une personne pour entretenir les plantes dans notre serre. Vous préparez les semis avec notre équipe et vous veillez à ce que les jeunes plants reçoivent assez d’eau et de lumière. Vous entretenez aussi les outils et les espaces de travail. Vous notez les observations et vous aidez à organiser les prochaines plantations.'],
    ['it', 'Giardiniere per la nostra serra',
      'La nostra azienda ricerca una persona per la gestione della serra. Le mansioni comprendono la cura delle piante, la preparazione dei semi e la pulizia degli attrezzi. È richiesta esperienza di lavoro nel settore e capacità di collaborare con i colleghi. La persona si occupa anche del registro delle semine e del controllo degli impianti di irrigazione.'],
    ['en', 'Greenhouse gardener',
      'You will work with our gardening team to grow plants in the greenhouse. Your responsibilities include watering the plants, preparing the soil for planting and keeping the equipment clean. The role requires experience with seedlings and the ability to work with others. You will also record plant growth and help the team plan the next planting season.'],
  ])('uses the posting text to set the %s source and locale slots', (language, title, description) => {
    const { job } = classify(ad('garden', {
      jobContent: {
        jobDescriptions: [{ languageIsoCode: language === 'de' ? 'fr' : 'de', title, description }],
      },
    })).candidate;
    expect(job).toMatchObject({ sourceLang: language, title, description });
    expect(job.titleByLocale).toEqual({ [language]: title });
    expect(job.descriptionByLocale).toEqual({ [language]: description });
    expect(job.slugByLocale).toEqual({ [language]: job.slug });
    expect(job.requirementsByLocale).toEqual({ [language]: [] });
  });

  // French with Italian a close second: the trigram lead stays under 0.45 on a
  // whole page of French, and Job-Room labels the ad `de`.
  const FRENCH_BODY = 'Pour notre client, une menuiserie de la région, nous cherchons une personne soigneuse et ponctuelle. '
    + 'Vos tâches : pose de portes et de cloisons, montage de meubles, contrôle des finitions et entretien des outils. '
    + 'Votre profil : certificat professionnel, expérience sur les chantiers et permis de conduire. '
    + 'Nous offrons un poste stable dans une équipe agréable avec des horaires réguliers.';

  it('reads a French body filed under German from its function words', () => {
    const { job } = classify(ad('joinery', {
      jobContent: { jobDescriptions: [{ languageIsoCode: 'de', title: 'Menuisier CFC', description: FRENCH_BODY }] },
    })).candidate;
    expect(job.sourceLang).toBe('fr');
    expect(job.titleByLocale).toEqual({ fr: 'Menuisier CFC' });
    expect(job.descriptionByLocale).toEqual({ fr: FRENCH_BODY });
  });

  it.each([
    ['a short text without one German function word', 'Pose de cloisons et montage de meubles dans la région.', 'de', 'fr'],
    ['a French text under English headings', 'Responsibilities and tasks. Pose de cloisons pour nos clients et montage de meubles avec les outils.', 'de', 'fr'],
    ['a list with no function words at all', 'Pose, montage, finitions.', 'de', 'de'],
    ['an unknown label', 'Pose de cloisons et montage de meubles dans la région.', 'rm', 'fr'],
    ['a German body labelled German', BODY, 'de', 'de'],
  ])('resolves %s', (_case, description, label, expected) => {
    expect(resolveSecoAdLanguage('Menuisier', description, label)).toBe(expected);
  });

  describe('stored ads filed under the wrong language', () => {
    const ITALIAN = 'Per il nostro cliente, una falegnameria della regione, cerchiamo una persona precisa e puntuale. I tuoi compiti sono la posa di porte, il montaggio dei mobili, il controllo delle finiture e la cura degli attrezzi. È richiesta esperienza di lavoro presso il cantiere. Il nostro cliente offre un posto stabile nella sua squadra, con orari regolari, oltre alla formazione.';
    const stored = () => ({
      id: 'company-1', companyKey: 'seco-jobroom', url: 'https://www.job-room.ch/job-search/abc',
      title: 'Menuisier CFC', description: FRENCH_BODY, sourceLang: 'de',
      titleByLocale: { de: 'Menuisier CFC', fr: 'CFC usés', it: 'Falegname CFC', en: 'Carver CFC' },
      descriptionByLocale: { de: FRENCH_BODY, fr: `${FRENCH_BODY} usés`, it: ITALIAN, en: FRENCH_BODY.replace('Pour', 'For') },
      slugByLocale: { de: 'menuisier-cfc-sion', fr: 'cfc-uses-sion', it: 'falegname-cfc-sion' },
      slug: 'menuisier-cfc-sion',
    });

    it('moves the text to its language and keeps only the translations in their own', () => {
      const [job] = resyncStoredSecoLanguages([stored()]) as any[];
      expect(job.sourceLang).toBe('fr');
      expect(job.titleByLocale).toEqual({ fr: 'Menuisier CFC', it: 'Falegname CFC' });
      expect(job.descriptionByLocale).toEqual({ fr: FRENCH_BODY, it: ITALIAN });
      expect(job.slugByLocale).toEqual(stored().slugByLocale);
    });

    it.each([
      ['a plain ad', {}],
      ['an ad the queue had given up on', { localeMismatchSuppressed: true, localeMismatchSuppressedLen: FRENCH_BODY.length, retranslationAttempts: 3 }],
    ])('queues the empty languages of %s without the flag that hides pages', (_case, state) => {
      const [job] = resyncStoredSecoLanguages([{ ...stored(), ...state }]) as any[];
      expect(job.descriptionByLocale.de).toBeUndefined();
      expect(job).not.toHaveProperty('needsRetranslation');
      expect(needsTranslation(job)).toBe(true);
    });

    it('leaves an ad already in its language untouched, so a second run changes nothing', () => {
      const once = resyncStoredSecoLanguages([stored()]);
      const again = structuredClone(once);
      expect(resyncStoredSecoLanguages(structuredClone(again))).toEqual(again);
    });

    it('does not let the merge bring the French text back to the German page', () => {
      const fresh = {
        ...stored(), sourceLang: 'fr', slug: 'menuisier-cfc-sion',
        titleByLocale: { fr: 'Menuisier CFC' }, descriptionByLocale: { fr: FRENCH_BODY }, slugByLocale: { fr: 'menuisier-cfc-sion' },
      };
      const [job] = mergePreserveLocaleData(resyncStoredSecoLanguages([stored()]), [fresh]) as any[];
      expect(job.descriptionByLocale).toEqual({ fr: FRENCH_BODY, it: ITALIAN });
      expect(job.titleByLocale).toEqual({ fr: 'Menuisier CFC', it: 'Falegname CFC' });
      expect(job.needsRetranslation).toBe(true);
      // Published URLs stay reachable: kept in their slot or as a redirect.
      expect([...Object.values(job.slugByLocale), ...(job.previousSlugs || [])])
        .toEqual(expect.arrayContaining(['menuisier-cfc-sion', 'cfc-uses-sion', 'falegname-cfc-sion']));
    });

    it('is wired into the runner before the merge', () => {
      const runner = fs.readFileSync(new URL('../scripts/update-seco-jobroom-jobs.mjs', import.meta.url), 'utf8');
      expect(runner).toMatch(/prepareExistingJobs:\s*resyncStoredSecoLanguages/);
    });
  });

  it('detects the source language when the API leaves it out', () => {
    const description = 'You will work with our gardening team and take care of the plants in the greenhouse. You will water them every day and make sure they have enough light to grow. You will also prepare the soil for planting and keep the equipment clean. You will record the results and share them with the team at the end of every week.';
    const { job } = classify(ad('garden', {
      jobContent: { jobDescriptions: [{ title: 'Greenhouse gardener', description }] },
    })).candidate;
    expect(job.sourceLang).toBe('en');
  });

  it('keeps the API language when the posting mixes languages', () => {
    const title = 'Technicien / Techniker';
    const description = 'Vous entretenez les machines dans notre atelier et vous préparez les outils pour les autres membres de notre équipe. '
      + 'Ihr Arbeitsplatz ist in unserer Werkstatt. Sie sind für die Pflege der Maschinen verantwortlich und helfen bei der Kontrolle der Geräte, damit unser Team sicher mit ihnen arbeiten kann. '
      + 'Vous partagez vos observations avec votre équipe.';
    const { job } = classify(ad('workshop', {
      jobContent: { jobDescriptions: [{ languageIsoCode: 'fr', title, description }] },
    })).candidate;
    expect(job.sourceLang).toBe('fr');
    expect(job.descriptionByLocale).toEqual({ fr: description });
  });

  it('publishes a public ad with the source fields the job page needs', () => {
    const { job } = classify(ad('a1')).candidate;
    expect(job).toMatchObject({
      companyKey: 'seco-jobroom',
      companyLogoKey: 'acme-a1-ag',
      company: 'Acme a1 AG',
      employerDisclosed: true,
      url: 'https://www.job-room.ch/job-search/a1',
      applyUrl: 'https://careers.acme-a1.example/jobs/a1',
      location: 'Lugano',
      canton: 'TI',
      postalCode: '6900',
      streetAddress: 'Via Roma 4',
      employmentType: 'FULL_TIME',
      datePosted: day(-3),
      validThrough: day(50),
      sourceLang: 'de',
    });
    expect(isTrustedDomain(job.url)).toBe(true);
  });

  it('keeps the shared source key but records an employer-scoped logo key and verified domain', () => {
    const { job } = classify(ad('logo1', {
      jobContent: {
        company: {
          name: 'Adecco SA',
          website: 'https://www.adecco.com/swiss-careers',
          street: 'Via Roma',
          houseNumber: '4',
          postalCode: '6900',
        },
      },
    })).candidate;

    expect(job).toMatchObject({
      company: 'Adecco SA',
      companyKey: 'seco-jobroom',
      companyLogoKey: 'adecco-sa',
      companyDomain: 'adecco.com',
      companyDomainSource: 'seco-jobroom-api-company-website',
    });
  });

  it('gives the JobPosting builder every field Non-Negotiable #3 requires', () => {
    const { job } = classify(ad('a2')).candidate;
    const schema = buildJobPostingSchema(job, { locale: 'it', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/x/' }) as any;
    expect(schema.title).toBe(job.title);
    expect(schema.description.length).toBeGreaterThan(50);
    expect(schema.datePosted).toBeTruthy();
    expect(schema.hiringOrganization.name).toBe('Acme a2 AG');
    expect(schema.employmentType).toBeTruthy();
    expect(schema.baseSalary).toBeTruthy();
    const { address } = schema.jobLocation;
    expect(address.streetAddress).toBeTruthy();
    expect(address.postalCode).toBe('6900');
    expect(address.addressLocality).toBe('Lugano');
  });

  it.each([
    ['restricted status', { status: 'PUBLISHED_RESTRICTED' }],
    ['no public display', { publication: { publicDisplay: false } }],
  ])('keeps out %s', (_label, overrides) => {
    expect(classify(ad('r1', overrides)).reason).toBe('not-public');
  });

  it('keeps out the RAV window while it runs, including its last day and a missing date', () => {
    expect(classify(ad('r2', { reportingObligation: true, reportingObligationEndDate: day(3) })).reason).toBe('rav-exclusive');
    expect(classify(ad('r3', { reportingObligation: true, reportingObligationEndDate: day(1) })).reason).toBe('rav-exclusive');
    expect(classify(ad('r4', { reportingObligation: true, reportingObligationEndDate: null })).reason).toBe('rav-exclusive');
  });

  it('publishes a reportable ad once its window is over', () => {
    expect(classify(ad('r5', { reportingObligation: true, reportingObligationEndDate: day(-2) })).candidate).toBeTruthy();
  });

  it('keeps out an ad whose publication has ended and one with no Swiss workplace', () => {
    expect(classify(ad('e1', { publication: { endDate: day(-2) } })).reason).toBe('publication-ended');
    expect(classify(ad('e2', { jobContent: { location: { city: 'Vaduz', countryIsoCode: 'LI' } } })).reason).toBe('no-swiss-location');
  });

  it('does not place a German ad about «Termine» in the Ticino hamlet of that name', () => {
    const at = (text: string, city = 'Termine') => classify(ad('t1', { jobContent: {
      location: { city, postalCode: '6998', cantonCode: 'TI', countryIsoCode: 'CH' },
      jobDescriptions: [{ languageIsoCode: 'de', title: 'Techniker', description: `${BODY} ${text}` }],
    } }));
    expect(at('Du koordinierst Termine mit der Kundschaft.').reason).toBe('town-read-from-prose');
    // The assembly reads the workplace in the text; a real Termine and any other town stay.
    expect(at('Du koordinierst Termine. Der Arbeitsort ist Winterthur.').candidate.job.location).toBe('Termine');
    expect(at('Arbeitsort: 6998 Termine').candidate.job.location).toBe('Termine');
    expect(at('Du arbeitest im Team.').candidate.job.location).toBe('Termine');
    expect(at('Du koordinierst Termine.', 'Lugano').candidate.job.location).toBe('Lugano');
  });

  it.each([
    ['CHAUX-DE-FONDS', 'NE', 'La Chaux-de-Fonds'],
    ['Neuchâtel, Suisse', 'NE', 'Neuchâtel'],
    ['2400 Le Locle', 'NE', 'Le Locle'],
    ['Môtiers NE', 'NE', 'Môtiers'],
    ['Lausanne Dist', 'VD', 'Lausanne'],
    ['Lausanne et environs', 'VD', 'Lausanne'],
    ['Lausanne 26', 'VD', 'Lausanne'],
    ['Genève 15 Aéroport', 'GE', 'Genève'],
    ['St-Sulpice VD', 'VD', 'Saint-Sulpice'],
    ['Mont-sur-Lausanne', 'VD', 'Le Mont-sur-Lausanne'],
    ['DELEMONT', 'JU', 'Delémont'],
  ])('reads the town in %s (%s) as %s', (published, canton, town) => {
    expect(advertisedCity(published, canton)).toBe(town);
  });

  it.each([
    // Two towns, an unlisted hamlet and a town of another canton: as published.
    ['Lausanne, Ecublens', 'VD'],
    ['Realta', 'GR'],
    ['Lugano TI', 'GR'],
    ['St. Niklaus', 'VS'],
    ['Domat/Ems', 'GR'],
    ['Bellinzona', 'TI'],
  ])('leaves %s (%s) as published', (published, canton) => {
    expect(advertisedCity(published, canton)).toBe(published);
  });

  it('cleans the town without moving the page of the ad', () => {
    const at = (city: string) => classify(ad('c1', {
      jobContent: { location: { city, postalCode: '2300', cantonCode: 'NE', countryIsoCode: 'CH' } },
    })).candidate.job;
    const job = at('CHAUX-DE-FONDS');
    expect([job.location, job.addressLocality]).toEqual(['La Chaux-de-Fonds', 'La Chaux-de-Fonds']);
    expect(job.slug).toContain('-chaux-de-fonds-');
    expect(job.slug).not.toBe(at('La Chaux-de-Fonds').slug);
  });

  it('never attributes an anonymous ad, whatever name the payload carries', () => {
    expect(classify(ad('n1', { publication: { companyAnonymous: true }, jobContent: { company: { name: 'ORP Martigny' } } })).reason)
      .toBe('anonymous-employer');
    expect(classify(ad('n2', { jobContent: { company: { name: 'Recruteur anonyme' } } })).reason).toBe('anonymous-employer');
  });

  it('refuses a job board as employer, not an agency posting through that board', () => {
    expect(classify(ad('b1', { jobContent: { company: { name: 'Jobup' }, externalUrl: 'https://www.jobup.ch/de/jobs/detail/1/' } })).reason)
      .toBe('job-board-as-employer');
    const agency = classify(ad('b2', { jobContent: { company: { name: 'Hamilton AG' }, externalUrl: 'https://www.jobup.ch/de/jobs/detail/2/' } }));
    expect(agency.candidate.job.company).toBe('Hamilton AG');
  });

  it('attributes an agency ad to the agency and records that the employer is not disclosed', () => {
    const { job } = classify(ad('s1', {
      jobContent: { company: { name: 'Temp Personal AG', street: 'Bahnhofstrasse', postalCode: '6900', surrogate: true } },
    })).candidate;
    expect(job).toMatchObject({ company: 'Temp Personal AG', employerDisclosed: false });
    expect(job.streetAddress).toBeUndefined();
  });

  it('prefers a real employer over the agency when the payload names one', () => {
    const { job } = classify(ad('s2', {
      jobContent: { company: { name: 'Temp Personal AG', surrogate: true }, employer: { name: 'Officine Rossi SA' } },
    })).candidate;
    expect(job).toMatchObject({ company: 'Officine Rossi SA', employerDisclosed: true });
  });

  it('does not take a head office elsewhere for the workplace', () => {
    const { job } = classify(ad('s3', {
      jobContent: { company: { name: 'Acme AG', street: 'Hauptstrasse', postalCode: '8001' } },
    })).candidate;
    expect(job.streetAddress).toBeUndefined();
    expect(job.postalCode).toBe('6900');
  });

  it('absolutises a scheme-less channel and sends a board channel to the job-room page', () => {
    const own = classify(ad('u1', { jobContent: { externalUrl: 'careers.acme.example/jobs/77' } })).candidate.job;
    expect(own.applyUrl).toBe('https://careers.acme.example/jobs/77');
    const board = classify(ad('u2', { jobContent: { externalUrl: 'www.jobscout24.ch/de/job/9' } })).candidate.job;
    expect(board.applyUrl).toBe(board.url);
    const none = classify(ad('u3', { jobContent: { externalUrl: null } })).candidate.job;
    expect(none.applyUrl).toBe(none.url);
    const form = classify(ad('u4', { jobContent: { externalUrl: null, applyChannel: { formUrl: 'https://apply.acme.example/9', emailAddress: 'x@acme.example' } } })).candidate.job;
    expect(form.applyUrl).toBe('https://apply.acme.example/9');
  });

  it('uses only a source-backed HTTPS channel for applyUrl and otherwise keeps the HTTPS job-room page', () => {
    const httpOnly = classify(ad('u-http', {
      jobContent: { externalUrl: 'http://careers.acme.example/jobs/u-http' },
    })).candidate.job;
    expect(httpOnly.applyUrl).toBe(httpOnly.url);

    const mixed = classify(ad('u-mixed', {
      jobContent: {
        externalUrl: 'http://careers.acme.example/jobs/u-mixed',
        applyChannel: { formUrl: 'https://apply.acme.example/u-mixed' },
      },
    })).candidate.job;
    expect(mixed.applyUrl).toBe('https://apply.acme.example/u-mixed');

    const httpFormOnly = classify(ad('u-http-form', {
      jobContent: {
        externalUrl: null,
        applyChannel: { formUrl: 'http://apply.acme.example/u-http-form' },
      },
    })).candidate.job;
    expect(httpFormOnly.applyUrl).toBe(httpFormOnly.url);
  });

  it('reads the workload bound and a short engagement', () => {
    const partTime = classify(ad('w1', { jobContent: { employment: { workloadPercentageMin: '40', workloadPercentageMax: '60' } } })).candidate.job;
    expect(partTime).toMatchObject({ employmentType: 'PART_TIME', contract: 'part-time' });
    const range = classify(ad('w2', { jobContent: { employment: { workloadPercentageMin: '80', workloadPercentageMax: '100' } } })).candidate.job;
    expect(range.employmentType).toBe('FULL_TIME');
    const short = classify(ad('w3', { jobContent: { employment: { workloadPercentageMax: '100', shortEmployment: true } } })).candidate.job;
    expect(short.employmentType).toBe('TEMPORARY');
  });

  it('keeps the declared workload bounds, and none it cannot read', () => {
    const employment = (value: Record<string, unknown>) => classify(ad('w4', { jobContent: { employment: value } })).candidate.job;
    expect(employment({ workloadPercentageMin: '60', workloadPercentageMax: '80' })).toMatchObject({ pensumMin: 60, pensumMax: 80 });
    for (const value of [{}, { workloadPercentageMax: '80' }, { workloadPercentageMin: '90', workloadPercentageMax: '60' }]) {
      expect(employment(value)).not.toHaveProperty('pensumMax');
    }
  });

  it('applies the 50-word floor after the contact data is gone', () => {
    const words = Array.from({ length: 46 }, (_, i) => `wort${i}`).join(' ');
    const description = `${words}\nKontakt: Maria Muster, maria.muster@acme.example, 091 123 45 67`;
    expect(classify(ad('t1', {
      jobContent: {
        jobDescriptions: [{ languageIsoCode: 'de', title: 'Techniker', description }],
        publicContact: { firstName: 'Maria', lastName: 'Muster', email: 'maria.muster@acme.example' },
      },
    })).reason).toBe('thin-description');
  });

  it('carries no contact field into the job', () => {
    const { job } = classify(ad('p1', {
      jobContent: {
        applyChannel: { emailAddress: 'bewerbung.person@acme.example', phoneNumber: '+41911234567' },
        publicContact: { salutation: 'MS', firstName: 'Maria', lastName: 'Muster', phone: '+41911234567', email: 'maria.muster@acme.example' },
      },
    })).candidate;
    const serialized = JSON.stringify(job);
    expect(serialized).not.toMatch(/Muster|bewerbung\.person|41911234567/);
  });
});

describe('scrubContactData', () => {
  const contact = { firstName: 'Maria', lastName: 'Muster' };

  it('removes addresses, numbers and the named contact, keeping the sentence around them', () => {
    const text = 'Bewerbung bitte an unsere Personalabteilung senden, maria.muster@acme.example, sie antwortet gerne.\nTel. 091 123 45 67\nIhre Ansprechperson: Frau Maria Muster';
    const out = scrubContactData(text, contact);
    expect(out).not.toMatch(/@|123 45 67|Muster/);
    expect(out).toContain('Bewerbung bitte an unsere Personalabteilung senden');
  });

  it.each(['+41 91 123 45 67', '0041 91 123 45 67', '091/123.45.67', '079 123 45 67'])('removes %s', (number) => {
    expect(scrubContactData(`Sie erreichen uns während der Bürozeiten immer unter ${number} für alle Fragen.`)).not.toMatch(/\d{2}/);
  });

  it('does not touch a surname that is also a trade', () => {
    const text = 'Wir suchen einen Koch für unser Restaurant in Lugano.';
    expect(scrubContactData(text, { firstName: 'Anna', lastName: 'Koch' })).toBe(text);
  });

  it('removes a salutation with the surname even without the first name', () => {
    expect(scrubContactData('Für Fragen steht Ihnen Frau Muster gerne jederzeit zur Verfügung, Team Personal.', contact))
      .not.toContain('Muster');
  });

  it('removes the bare surname on a line that introduces the contact', () => {
    expect(scrubContactData('Für Auskünfte wenden Sie sich bitte an Muster aus unserem Personalbüro in Lugano.', contact))
      .not.toContain('Muster');
  });

  it('leaves dates, percentages and postal codes alone', () => {
    const text = 'Eintritt am 01.11.2026, Pensum 80-100%, Arbeitsort 6900 Lugano.';
    expect(scrubContactData(text)).toBe(text);
  });
});

describe('deduplication against the dedicated crawlers', () => {
  const dedicated = (url: string, extra: Record<string, any> = {}) => ({ url, company: 'Officine Rossi SA', title: 'Meccanico', ...extra });
  const candidate = (extra: Record<string, any> = {}) => ({
    company: 'Altra SA', title: 'Contabile', postalCode: '6500', city: 'Bellinzona', channelUrls: [], externalReference: null, ...extra,
  });

  it('matches the channel URL on the slice URL, applyUrl and stable id', () => {
    const index = addJobsToCorpusIndex(emptyCorpusIndex(), 'rossi', [
      dedicated('https://rossi.example/lavoro/meccanico-123456/', { applyUrl: 'https://apply.other.example/form/99' }),
    ]);
    addJobsToCorpusIndex(index, 'second', [dedicated('https://rossi.example/x')]);
    expect(matchCorpus(candidate({ channelUrls: ['https://rossi.example/lavoro/meccanico-123456'] }), index)).toBe('url');
    expect(matchCorpus(candidate({ channelUrls: ['https://apply.other.example/form/99'] }), index)).toBe('url');
    expect(matchCorpus(candidate({ channelUrls: ['https://rossi.example/annunci/altro-slug-123456'] }), index)).toBe('url');
  });

  it('does not take the same numeric id on another host for the same vacancy', () => {
    const index = addJobsToCorpusIndex(emptyCorpusIndex(), 'rossi', [dedicated('https://rossi.example/jobs/123456')]);
    addJobsToCorpusIndex(index, 'bianchi', [dedicated('https://rossi.example/other')]);
    expect(matchCorpus(candidate({ channelUrls: ['https://bianchi.example/jobs/123456'] }), index)).toBeNull();
  });

  it('lets a host read by one crawler claim the ad, never a shared ATS lobby or a job board', () => {
    const index = addJobsToCorpusIndex(emptyCorpusIndex(), 'rossi', [
      dedicated('https://jobs.rossi.example/1'),
      dedicated('https://ohws.prospective.ch/public/1'),
      dedicated('https://www.jobs.ch/de/stellenangebote/detail/1'),
    ]);
    addJobsToCorpusIndex(index, 'bianchi', [dedicated('https://ohws.prospective.ch/public/2')]);
    expect(matchCorpus(candidate({ channelUrls: ['https://jobs.rossi.example/nuovo'] }), index)).toBe('host');
    expect(matchCorpus(candidate({ channelUrls: ['https://ohws.prospective.ch/public/3'] }), index)).toBeNull();
    expect(matchCorpus(candidate({ channelUrls: ['https://www.jobs.ch/de/stellenangebote/detail/2'] }), index)).toBeNull();
  });

  it('matches the reference only inside the same employer', () => {
    const index = addJobsToCorpusIndex(emptyCorpusIndex(), 'rossi', [dedicated('https://rossi.example/jobs/ref-2026-77')]);
    addJobsToCorpusIndex(index, 'bianchi', [dedicated('https://rossi.example/other')]);
    expect(matchCorpus(candidate({ company: 'Officine Rossi AG', externalReference: 'ref-2026-77' }), index)).toBe('reference');
    expect(matchCorpus(candidate({ company: 'Altra SA', externalReference: 'ref-2026-77' }), index)).toBeNull();
  });

  it('matches employer, title up to the markers and place, on any stored locale', () => {
    const index = addJobsToCorpusIndex(emptyCorpusIndex(), 'rossi', [dedicated('https://rossi.example/1', {
      title: 'Mechaniker', titleByLocale: { it: 'Meccanico 80-100% (m/w/d)' }, postalCode: '6500', location: 'Bellinzona',
    })]);
    expect(matchCorpus(candidate({ company: 'Officine Rossi SA', title: 'Meccanico (m/f/d) 100%' }), index)).toBe('title');
    expect(matchCorpus(candidate({ company: 'Officine Rossi SA', title: 'Meccanico', postalCode: '6900', city: 'Lugano' }), index)).toBeNull();
    expect(matchCorpus(candidate({ company: 'Altra SA', title: 'Meccanico' }), index)).toBeNull();
  });

  describe('on disk', () => {
    let root = '';
    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'seco-corpus-')); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('reads the other slices and ignores its own', () => {
      const dir = path.join(root, 'data/jobs/by-crawler');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'rossi.json'), JSON.stringify({ jobs: [dedicated('https://rossi.example/1')] }));
      fs.writeFileSync(path.join(dir, 'seco-jobroom.json'), JSON.stringify({ jobs: [dedicated('https://mine.example/1')] }));
      const index = buildCorpusIndex(root, { excludeKey: 'seco-jobroom' });
      expect(index.sliceCount).toBe(1);
      expect(matchCorpus(candidate({ channelUrls: ['https://rossi.example/1'] }), index)).toBe('url');
      expect(matchCorpus(candidate({ channelUrls: ['https://mine.example/1'] }), index)).toBeNull();
    });

    it('fails rather than publish unchecked when no slice can be read', () => {
      expect(() => buildCorpusIndex(root, { excludeKey: 'seco-jobroom' })).toThrow(/no crawler slice/);
    });
  });
});

describe('selectPublishableJobs', () => {
  it('accounts for every ad read, by reason', () => {
    const index = addJobsToCorpusIndex(emptyCorpusIndex(), 'acme', [{ url: 'https://careers.acme-d1.example/jobs/d1', company: 'Acme d1 AG', title: 'x' }]);
    const twin = ad('c2');
    twin.jobAdvertisement.fingerprint = 'fp-c1';
    const rows = [
      ad('c1'),
      twin,
      ad('d1'),
      ad('r1', { reportingObligation: true, reportingObligationEndDate: day(2) }),
      ad('n1', { publication: { companyAnonymous: true } }),
    ];
    const { jobs, stats } = selectPublishableJobs(rows, { corpusIndex: index, now: NOW });
    expect(jobs.map((job: any) => job.company)).toEqual(['Acme c1 AG']);
    expect(stats).toMatchObject({ read: 5, published: 1 });
    expect(stats.deduplicated).toMatchObject({ feed: 1, url: 1 });
    expect(stats.excluded).toMatchObject({ 'rav-exclusive': 1, 'anonymous-employer': 1 });
    const total = stats.published + Object.values<number>(stats.deduplicated).reduce((a, b) => a + b, 0)
      + Object.values<number>(stats.excluded).reduce((a, b) => a + b, 0);
    expect(total).toBe(stats.read);
    expect(formatRunCounters(stats)).toBe(
      '[seco-jobroom] letti=5 pubblicabili=1 deduplicati=2 (feed=1 url=1) esclusi=2 (rav-exclusive=1 anonymous-employer=1)',
    );
  });

  it('keeps the same copy whatever the feed order', () => {
    const first = ad('k1');
    const second = ad('k2');
    second.jobAdvertisement.fingerprint = first.jobAdvertisement.fingerprint;
    const pick = (rows: unknown[]) => selectPublishableJobs(rows, { corpusIndex: emptyCorpusIndex(), now: NOW }).jobs.map((job: any) => job.id);
    expect(pick([first, second])).toEqual(pick([second, first]));
  });

  it('does not take a careers landing page shared by different roles for one vacancy', () => {
    const listing = (id: string) => ad(id, { jobContent: { externalUrl: 'https://l-agence.example/emplois' } });
    const { stats } = selectPublishableJobs([listing('l1'), listing('l2')], { corpusIndex: emptyCorpusIndex(), now: NOW });
    expect(stats.published).toBe(2);
  });

  it('collapses the same vacancy URL advertised twice', () => {
    const twin = (id: string) => ad(id, {
      jobContent: {
        externalUrl: 'https://acme.example/jobs/1',
        jobDescriptions: [{ languageIsoCode: 'de', title: 'Techniker', description: `${BODY} ${id}` }],
      },
    });
    const { stats } = selectPublishableJobs([twin('t1'), twin('t2')], { corpusIndex: emptyCorpusIndex(), now: NOW });
    expect(stats).toMatchObject({ published: 1, deduplicated: { feed: 1 } });
  });

  it('collapses one advertisement reposted word for word at the same workplace', () => {
    const copy = (id: string) => ad(id, {
      jobContent: {
        company: { name: 'Acme AG' },
        jobDescriptions: [{ languageIsoCode: 'de', title: 'Techniker (m/w/d)', description: BODY }],
      },
    });
    const { stats } = selectPublishableJobs([copy('i1'), copy('i2')], { corpusIndex: emptyCorpusIndex(), now: NOW });
    expect(stats).toMatchObject({ published: 1, deduplicated: { feed: 1 } });
  });
});

/**
 * A stand-in for the job-room search that behaves like the measured API: a
 * query shows only its first `window` rows, and a request whose
 * `(page + 1) * size` passes the window is refused with a 412. Filters mirror
 * the ones the crawler uses: canton, onlineSince (ads online for at most k
 * days), permanent, workload band (overlap) and the date sort.
 */
function jobRoom(ads: Array<{ id: string, canton?: string, age: number, permanent?: boolean, wl?: [number, number] }>, window = 100, maxOnlineSince = Infinity) {
  const rows = ads.map((spec) => ({
    spec,
    row: ad(spec.id, {
      publication: { startDate: day(-spec.age) },
      jobContent: {
        location: { city: 'Lugano', postalCode: '6900', cantonCode: spec.canton || 'TI', countryIsoCode: 'CH' },
        employment: {
          workloadPercentageMin: String((spec.wl || [100, 100])[0]),
          workloadPercentageMax: String((spec.wl || [100, 100])[1]),
          permanent: spec.permanent ?? true,
          shortEmployment: false,
        },
      },
    }),
  }));
  const log: Array<{ status: number, query: any, page: number, size: number, sort: string }> = [];
  // Test hook: add an ad to the feed while it is being read.
  const insert = (spec: { id: string, canton?: string, age: number }) => {
    rows.push({ spec, row: ad(spec.id, { publication: { startDate: day(-spec.age) } }) } as any);
  };
  const fetchImpl = async (url: unknown, init: any) => {
    const target = new URL(String(url));
    const page = Number(target.searchParams.get('page'));
    const size = Number(target.searchParams.get('size'));
    const sort = String(target.searchParams.get('sort'));
    const query = JSON.parse(init.body);
    if (query.onlineSince > maxOnlineSince) {
      log.push({ status: 400, query, page, size, sort });
      return feedResponse(String(url), 400, '{"title":"Method argument not valid"}');
    }
    if ((page + 1) * size > window) {
      log.push({ status: 412, query, page, size, sort });
      return feedResponse(String(url), 412, '{"title":"Invalid Search Parameters"}');
    }
    const matching = rows.filter(({ spec }) => (query.cantonCodes.length === 0 || query.cantonCodes.includes(spec.canton || 'TI'))
      && spec.age <= query.onlineSince
      && (query.permanent === null || query.permanent === (spec.permanent ?? true))
      && (spec.wl || [100, 100])[1] >= query.workloadPercentageMin
      && (spec.wl || [100, 100])[0] <= query.workloadPercentageMax);
    matching.sort((a, b) => (a.spec.age - b.spec.age) * (sort === 'date_asc' ? -1 : 1) || a.spec.id.localeCompare(b.spec.id));
    log.push({ status: 200, query, page, size, sort });
    return feedResponse(String(url), 200, JSON.stringify(matching.slice(page * size, (page + 1) * size).map((m) => m.row)), matching.length);
  };
  return { fetchImpl, log, insert };
}

describe('fetchAllSecoJobroomJobs', () => {
  const options = (fetchImpl: unknown, pageSize = 100) => ({
    now: NOW,
    cantons: ['TI'],
    corpusIndex: emptyCorpusIndex(),
    probeSearchWindow: false,
    fetchOptions: { pageSize, fetchImpl, lookupImpl, sleepImpl },
  });

  beforeEach(() => {
    clearPoliteFetchStateForTests();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const storedId = (suffix: string) => `22116633-4444-5555-6666-${suffix.padStart(12, '0')}`;
  const storedJob = (id: string, validThrough = day(10)) => ({
    url: `https://www.job-room.ch/job-search/${id}`,
    companyKey: 'seco-jobroom', datePosted: day(-45), validThrough,
  });
  const detailOrSearch = (responses: Map<string, [number, unknown]>, feed = jobRoom([{ id: 'fresh', age: 1 }])) => (
    async (url: unknown, init: any) => {
      const target = new URL(String(url));
      if (target.pathname.endsWith('/_search')) return feed.fetchImpl(url, init);
      expect(init.method).toBe('GET');
      expect(target.pathname).toMatch(/^\/jobadservice\/api\/jobAdvertisements\//);
      const response = responses.get(target.pathname.split('/').at(-1)!);
      if (!response) throw new Error('unexpected advertisement lookup');
      return feedResponse(String(url), response[0], JSON.stringify(response[1]));
    }
  );
  const notFound = (id: string) => ({
    type: 'https://job-room.ch/problem/entity-not-found',
    status: 404, path: `/api/jobAdvertisements/${id}`, aggregateId: id, aggregateName: 'JobAdvertisement',
  });
  const advertisementAt = (id: string, cantonCode: string) => {
    const advertisement = ad(id, { publication: { startDate: day(-45) } }).jobAdvertisement;
    advertisement.jobContent.location.cantonCode = cantonCode;
    return advertisement;
  };

  it('reconciles omitted IDs before admitting the snapshot or proving retirements', async () => {
    const [active, archived, cancelled, absent, expired, restricted] = ['1', '2', '3', '4', '5', '6'].map(storedId);
    const existingJobs = [active, archived, cancelled, absent, expired, restricted].map((id) => storedJob(id));
    const result = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([
        [active, [200, ad(active, { publication: { startDate: day(-45) } }).jobAdvertisement]],
        [archived, [200, { id: archived, status: 'ARCHIVED' }]],
        [cancelled, [200, { id: cancelled, status: 'CANCELLED' }]],
        [absent, [404, notFound(absent)]],
        [expired, [200, ad(expired, { publication: { endDate: day(-1) } }).jobAdvertisement]],
        [restricted, [200, { id: restricted, status: 'PUBLISHED_RESTRICTED' }]],
      ]))),
      existingJobs,
    });
    expect(result.jobs.map((job: any) => job.id)).toEqual(['seco-jobroom-fresh', `seco-jobroom-${active}`]);
    expect(result.reconciliation).toEqual({ omitted: 6, recovered: 1, retired: {
      'job-room-archived': 1, 'job-room-cancelled': 1, 'job-room-not-found': 1,
      'job-room-publication-ended': 1, 'job-room-no-longer-public': 1,
    } });
    expect(result.retiredSourceProof.map(({ job, definitive }) => [job.url, definitive]))
      .toEqual(existingJobs.slice(1).map(({ url }) => [url, true]));
    expect(validateReconciledSecoSnapshot(result.jobs)).toBe(true);
    expect(validateReconciledSecoSnapshot([...result.jobs])).toBe(false);
  });

  it('retires only an omitted ad from a known out-of-scope canton and recovers an active in-scope ad', async () => {
    const [outOfScope, inScope] = ['7', '8'].map(storedId);
    const existingJobs = [storedJob(outOfScope), storedJob(inScope)];
    const result = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([
        [outOfScope, [200, advertisementAt(outOfScope, 'NE')]],
        [inScope, [200, advertisementAt(inScope, 'TI')]],
      ]))),
      existingJobs,
    });

    expect(result.reconciliation).toEqual({
      omitted: 2,
      recovered: 1,
      retired: { 'canton-out-of-scope': 1 },
    });
    expect(result.retiredSourceProof.map(({ job, reason }) => [job.url, reason]))
      .toEqual([[existingJobs[0].url, 'canton-out-of-scope']]);
    expect(result.jobs.map((job: any) => job.id)).toEqual([
      'seco-jobroom-fresh', `seco-jobroom-${inScope}`,
    ]);
    expect(validateReconciledSecoSnapshot(result.jobs)).toBe(true);
  });

  it('retires a published ad that a rule on its own words now excludes, and reads the rest', async () => {
    const [prose, board, inScope] = ['11', '12', '13'].map(storedId);
    const existingJobs = [storedJob(prose), storedJob(board), storedJob(inScope)];
    const inTermine = advertisementAt(prose, 'TI');
    inTermine.jobContent.location.city = 'Termine';
    inTermine.jobContent.jobDescriptions[0].description = `${BODY} Du koordinierst Termine mit der Kundschaft.`;
    const byBoard = advertisementAt(board, 'TI');
    byBoard.jobContent.company.name = 'Jobup';
    byBoard.jobContent.externalUrl = 'https://www.jobup.ch/fr/emplois/detail/1/';
    const result = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([
        [prose, [200, inTermine]], [board, [200, byBoard]], [inScope, [200, advertisementAt(inScope, 'TI')]],
      ]))),
      existingJobs,
    });

    expect(result.reconciliation).toEqual({
      omitted: 3, recovered: 1, retired: { 'town-read-from-prose': 1, 'job-board-as-employer': 1 },
    });
    expect(result.retiredSourceProof.map(({ job, definitive }) => [job.url, definitive]))
      .toEqual([[existingJobs[0].url, true], [existingJobs[1].url, true]]);
  });

  it.each([
    ['thin-description', (ad: any) => { ad.jobContent.jobDescriptions[0].description = 'Breve.'; }],
    ['missing-title', (ad: any) => { ad.jobContent.jobDescriptions[0].title = ''; }],
    ['rav-exclusive', (ad: any) => { ad.reportingObligation = true; }],
  ])('keeps the slice when a published ad may only lack data or wait: %s', async (_reason, change) => {
    const id = storedId('14');
    const advertisement = advertisementAt(id, 'TI');
    change(advertisement);
    await expect(fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([[id, [200, advertisement]]]))), existingJobs: [storedJob(id)],
    })).rejects.toThrow(/incomplete omission reconciliation.*"unresolved":1,"preservedSlice":1/);
  });

  it('keeps the reconciliation fail-closed when a later omitted ad has an unknown canton', async () => {
    const [outOfScope, unresolved] = ['9', '10'].map(storedId);
    const existingJobs = [storedJob(outOfScope), storedJob(unresolved)];

    await expect(fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([
        [outOfScope, [200, advertisementAt(outOfScope, 'NE')]],
        [unresolved, [200, advertisementAt(unresolved, 'ZZ')]],
      ]))),
      existingJobs,
    })).rejects.toThrow(/incomplete omission reconciliation.*"unresolved":1,"preservedSlice":2/);

    expect(existingJobs.map(({ url }) => url)).toEqual([
      storedJob(outOfScope).url,
      storedJob(unresolved).url,
    ]);
    expect(validateReconciledSecoSnapshot(existingJobs)).toBe(false);
  });

  it.each([
    [404, { status: 404 }], [404, notFound(storedId('wrong'))], [410, { status: 410 }],
    [403, {}], [503, {}], [200, { id: storedId('2'), status: 'ARCHIVED' }],
    [200, { id: storedId('1'), status: 'UNKNOWN' }],
    [200, ad(storedId('1'), { publication: { endDate: '2000-02-31' } }).jobAdvertisement],
    [200, ad(storedId('1'), { jobContent: { location: { cantonCode: 'ZZ' } } }).jobAdvertisement],
    [200, ad(storedId('1'), { jobContent: { location: {} } }).jobAdvertisement],
  ])('refuses the whole slice when an omitted ID lacks conclusive evidence (%s)', async (status, data) => {
    const id = storedId('1');
    const existingJobs = [storedJob(id, day(-1)), storedJob(storedId('2'))];
    await expect(fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([[id, [status, data]]]))), existingJobs,
    })).rejects.toThrow(/incomplete omission reconciliation.*"unresolved":2,"preservedSlice":2/);
    expect(existingJobs.map(({ url }) => url)).toEqual([storedJob(id).url, storedJob(storedId('2')).url]);
  });

  it('does not retire a previous exact ID from a corpus title and workplace match alone', async () => {
    const id = storedId('1');
    const corpusIndex = emptyCorpusIndex();
    addJobsToCorpusIndex(corpusIndex, 'another-crawler', [{
      company: `Acme ${id} AG`, title: `Techniker ${id}`, postalCode: '6900', location: 'Lugano',
      url: 'https://other.example/jobs/12345',
    }]);
    const feed = jobRoom([{ id, age: 1 }]);
    const detail = ad(id).jobAdvertisement;
    const result = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([[id, [200, detail]]]), feed)),
      corpusIndex, existingJobs: [storedJob(id)],
    });
    expect(result.stats.deduplicated.title).toBe(1);
    expect(result.discoveredCount).toBe(1);
    expect(result.jobs.map((job: any) => job.id)).toEqual([`seco-jobroom-${id}`]);
    expect(result.retiredSourceProof).toEqual([]);
  });

  it('restores a previously retired exact ID using current publication and historical routes', async () => {
    const [active, closed, unknown] = ['7', '8', '9'].map(storedId);
    const recoveryRow = (id: string) => ({
      ...storedJob(id), id: `seco-jobroom-${id}`, canton: 'TI', slug: `historical-${id}`,
      slugByLocale: { de: `historisch-${id}`, it: `storico-${id}` },
      previousSlugsByLocale: { de: [`historisch-alt-${id}`] },
      previousSlugCantonByLocale: { de: { [`historisch-alt-${id}`]: 'GR' } },
      firstSeenAt: `${day(-60)}T08:00:00Z`,
    });
    const recoveryRows = [active, closed, unknown].map(recoveryRow);
    const fresh = ad(active, {
      publication: { startDate: day(-35) },
    }).jobAdvertisement;
    const result = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([
        [active, [200, fresh]], [closed, [404, notFound(closed)]],
        [unknown, [200, { id: closed, status: 'PUBLISHED_PUBLIC' }]],
      ]))), recoveryRows: recoveryRows.map(({ id, url, companyKey }) => ({ id, url, companyKey })),
      archiveRows: [{
        ...recoveryRows[0], sourceIdentity: `url:${recoveryRows[0].url}`,
        titleByLocale: { de: `Techniker ${active}`, it: 'Ingegnere elettrico', fr: 'Électrotechnicien', en: 'Electrical technician' },
        descriptionByLocale: { de: 'Texto antiguo', it: 'Descrizione vecchia' },
      }],
    });
    expect(result.recovery).toEqual({ recovered: 1, titlesReady: 1, closed: 1, unresolved: 1, alreadyActive: 0 });
    expect(result.retiredSourceProof).toEqual([]);
    expect(result.jobs.find((job: any) => job.id === recoveryRows[0].id)).toMatchObject({
      slug: recoveryRows[0].slug, slugByLocale: recoveryRows[0].slugByLocale,
      previousSlugsByLocale: recoveryRows[0].previousSlugsByLocale,
      previousSlugCantonByLocale: recoveryRows[0].previousSlugCantonByLocale,
      firstSeenAt: recoveryRows[0].firstSeenAt, datePosted: day(-35), postingDateSource: 'reported',
      titleByLocale: { it: 'Ingegnere elettrico', fr: 'Électrotechnicien', en: 'Electrical technician' },
    });

    expect(result.jobs.find((job: any) => job.id === recoveryRows[0].id)?.descriptionByLocale?.it).toBeUndefined();

    const rerun = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map(), jobRoom([{ id: active, age: 1 }]))),
      existingJobs: [storedJob(active)], recoveryRows: [recoveryRows[0]],
    });
    expect(rerun.recovery).toMatchObject({ recovered: 0, alreadyActive: 1 });
    expect(rerun.jobs).toHaveLength(1);
  });

  it('recovers the exact GR route and its archive alias when the archive has no default canton', async () => {
    const id = storedId('10');
    const live = ad(id, { jobContent: {
      location: { city: 'Chur', postalCode: '7000', cantonCode: 'GR', countryIsoCode: 'CH' },
    } }).jobAdvertisement;
    const prior = {
      ...storedJob(id), id: `seco-jobroom-${id}`, canton: 'GR', slug: 'historical-gr',
      slugByLocale: { it: 'historical-gr', de: 'historisch-gr' },
    };
    const archived = {
      companyKey: 'seco-jobroom', sourceIdentity: `url:${prior.url}`, id: prior.id,
      slug: 'archived-gr-alias', slugByLocale: { it: 'archived-gr-alias' },
      previousSlugsByLocale: { it: ['historical-gr'] },
      previousSlugCantonByLocale: { it: { 'historical-gr': 'GR', 'archived-gr-alias': 'GR' } },
    };
    const feed = jobRoom([{ id: 'fresh', age: 1 }]);
    const result = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([[id, [200, live]]]), feed)), cantons: ['TI', 'GR'],
      recoveryRows: [prior], archiveRows: [archived],
    });
    expect(result.recovery).toMatchObject({ recovered: 1, unresolved: 0 });
    expect(result.jobs.find((job: any) => job.id === prior.id)).toMatchObject({
      canton: 'GR', slug: 'historical-gr', datePosted: live.publication.startDate,
      previousSlugsByLocale: { it: ['archived-gr-alias'] },
      previousSlugCantonByLocale: { it: { 'archived-gr-alias': 'GR' } },
    });
  });

  it('does not convert a reconciled zero into a bypass of the shrink guard', async () => {
    const id = storedId('1');
    const result = await fetchAllSecoJobroomJobs({
      ...options(detailOrSearch(new Map([[id, [404, notFound(id)]]]), jobRoom([]))),
      existingJobs: [storedJob(id)],
    });
    expect(evaluateAuthoritativeSnapshot(result.jobs, { validateAuthoritativeSnapshot: validateReconciledSecoSnapshot }))
      .toEqual({ authoritativeSnapshotVerified: true, authoritativeEmptySnapshot: false });
  });

  it('reads a feed that fits one window in one request and logs the counters', async () => {
    const feed = jobRoom([{ id: 'f1', age: 1 }, { id: 'f2', age: 2 }, { id: 'f3', age: 3 }]);
    const result = await fetchAllSecoJobroomJobs(options(feed.fetchImpl));
    expect(result).toMatchObject({ discoveredCount: 3, fetchOutcome: 'ok' });
    expect(result.jobs).toHaveLength(3);
    expect(feed.log).toHaveLength(1);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('[seco-jobroom] letti=3 pubblicabili=3'));
  });

  it('reads a feed far larger than the search window by narrowing the query, never by paging deeper', async () => {
    const specs = Array.from({ length: 60 }, (_, i) => ({
      id: `w${i}`,
      canton: i % 2 ? 'TI' : 'GR',
      age: 1 + (i % 12),
      permanent: i % 3 !== 0,
    }));
    const feed = jobRoom(specs, 10);
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI', 'GR'], onlineSince: 30, pageSize: 10, fetchImpl: feed.fetchImpl, lookupImpl, sleepImpl,
    });
    expect(snapshot).toMatchObject({ outcome: 'complete', errorCode: null, firstDeclaredTotal: 60, lastDeclaredTotal: 60 });
    expect(snapshot.rows).toHaveLength(60);
    expect(new Set(snapshot.rows.map((row: any) => row.jobAdvertisement.id)).size).toBe(60);
    expect(feed.log.filter((entry) => entry.status === 412)).toEqual([]);
    expect(feed.log.every((entry) => entry.page === 0)).toBe(true);
  });

  it('splits a day that overflows the window on the permanent flag and the workload band', async () => {
    const specs = [
      ...Array.from({ length: 7 }, (_, i) => ({ id: `d${i}`, age: 5, permanent: true, wl: [100, 100] as [number, number] })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `e${i}`, age: 5, permanent: false, wl: [100, 100] as [number, number] })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, age: 5, permanent: true, wl: [60, 80] as [number, number] })),
    ];
    const feed = jobRoom(specs, 8);
    const snapshot = await fetchSecoAdSnapshot({ cantons: ['TI'], pageSize: 8, fetchImpl: feed.fetchImpl, lookupImpl, sleepImpl });
    expect(snapshot.outcome).toBe('complete');
    expect(snapshot.rows).toHaveLength(15);
    expect(feed.log.some((entry) => entry.query.permanent === true)).toBe(true);
    expect(feed.log.filter((entry) => entry.status === 412)).toEqual([]);
  });

  it('goes partial, not complete, when a cell cannot be narrowed under the window', async () => {
    const feed = jobRoom(Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, age: 4, permanent: true, wl: [100, 100] as [number, number] })), 5);
    const snapshot = await fetchSecoAdSnapshot({ cantons: ['TI'], pageSize: 5, fetchImpl: feed.fetchImpl, lookupImpl, sleepImpl });
    expect(snapshot).toMatchObject({ outcome: 'partial', errorCode: 'unpartitionable_leaf' });
    await expect(fetchAllSecoJobroomJobs(options(feed.fetchImpl, 5))).rejects.toThrow(/partial \(unpartitionable_leaf\)/);
  });

  it('stops at the request budget and reports a partial snapshot', async () => {
    const feed = jobRoom(Array.from({ length: 40 }, (_, i) => ({ id: `b${i}`, age: 1 + (i % 20) })), 5);
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI'], pageSize: 5, maxRequests: 3, fetchImpl: feed.fetchImpl, lookupImpl, sleepImpl,
    });
    expect(snapshot).toMatchObject({ outcome: 'partial', errorCode: 'request_budget_exceeded', pagesRead: 3 });
  });

  it('refuses a short read after one retry', async () => {
    let requests = 0;
    await expect(fetchAllSecoJobroomJobs(options(async (url: unknown) => {
      requests += 1;
      return feedResponse(String(url), 200, JSON.stringify([ad(`s${requests}`)]), 50);
    }))).rejects.toThrow(/incomplete extraction/);
    expect(requests).toBe(2);
  });

  it('refuses a snapshot with a row it could never classify, even when the total matches', async () => {
    const noId = { jobAdvertisement: { jobContent: {} } };
    const noContent = { jobAdvertisement: { id: 'x1' } };
    for (const row of [noId, noContent]) {
      clearPoliteFetchStateForTests();
      await expect(fetchAllSecoJobroomJobs(options(
        async (url: unknown) => feedResponse(String(url), 200, JSON.stringify([row]), 1),
      ))).rejects.toThrow(/malformed row/);
    }
  });

  it('refuses a read with no declared total', async () => {
    await expect(fetchAllSecoJobroomJobs(options(
      async (url: unknown) => feedResponse(String(url), 200, JSON.stringify([ad('z1')])),
    ))).rejects.toThrow(/missing_declared_total/);
  });

  it('marks a source outage as unavailable, so the stored slice is kept', async () => {
    await expect(fetchAllSecoJobroomJobs(options(async (url: unknown) => feedResponse(String(url), 503, 'down'))))
      .rejects.toMatchObject({ feedEndpointUnavailable: true });
  });

  it('lets a refused request surface as a real failure', async () => {
    await expect(fetchAllSecoJobroomJobs(options(async (url: unknown) => feedResponse(String(url), 403, 'no'))))
      .rejects.toMatchObject({ feedEndpointUnavailable: false });
    clearPoliteFetchStateForTests();
    await expect(fetchAllSecoJobroomJobs(options(async (url: unknown) => feedResponse(String(url), 412, 'narrow your search'))))
      .rejects.toMatchObject({ feedEndpointUnavailable: false });
  });

  it('reports a failure mid-sweep as partial', async () => {
    const feed = jobRoom(Array.from({ length: 30 }, (_, i) => ({ id: `q${i}`, age: 1 + (i % 10) })), 5);
    let calls = 0;
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI'], pageSize: 5, lookupImpl, sleepImpl,
      fetchImpl: async (url: unknown, init: any) => (++calls > 2
        ? feedResponse(String(url), 400, 'bad')
        : feed.fetchImpl(url, init)),
    });
    expect(snapshot).toMatchObject({ outcome: 'partial', errorCode: 'http_400', pagesRead: 2, firstDeclaredTotal: 30 });
  });

  it('goes partial when only the closing root query fails', async () => {
    const feed = jobRoom(Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, age: 1 + (i % 10) })), 5);
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI'], pageSize: 5, lookupImpl, sleepImpl,
      fetchImpl: async (url: unknown, init: any) => (new URL(String(url)).searchParams.get('size') === '1'
        ? feedResponse(String(url), 500, 'boom')
        : feed.fetchImpl(url, init)),
    });
    expect(snapshot).toMatchObject({ outcome: 'partial', firstDeclaredTotal: 30, lastDeclaredTotal: 30 });
    expect(snapshot.errorCode).toBeTruthy();
    await expect(fetchAllSecoJobroomJobs(options(async (url: unknown, init: any) => (new URL(String(url)).searchParams.get('size') === '1'
      ? feedResponse(String(url), 500, 'boom')
      : feed.fetchImpl(url, init)), 5))).rejects.toThrow(/partial/);
  });

  it('never sends a page behind the search window', async () => {
    const result = await readSecoSearchPage(1, { cantons: ['TI'], onlineSince: 30, pageSize: 100, lookupImpl, sleepImpl,
      fetchImpl: async () => { throw new Error('must not be called'); } });
    expect(result).toEqual({ ok: false, outcome: 'unavailable', errorCode: 'search_window_exceeded' });
  });

  it('sends the public-only search and leaves the prospector reader on the same request', async () => {
    const bodies: any[] = [];
    await fetchSecoEmployers({
      cantons: ['TI'],
      lookupImpl,
      sleepImpl,
      fetchImpl: async (url: unknown, init: any) => {
        bodies.push(JSON.parse(init.body));
        return feedResponse(String(url), 200, '[]', 0);
      },
    });
    expect(bodies[0]).toMatchObject({ displayRestricted: false, onlineSince: 30, cantonCodes: ['TI'] });
  });

  it('clamps an oversized prospector page and drops a persisted hint behind the window', async () => {
    const seen: Array<{ page: number, size: number }> = [];
    await fetchSecoEmployers({
      cantons: ['TI'], pageSize: 500, startAfterId: 'x', startPageHint: 3, lookupImpl, sleepImpl,
      fetchImpl: async (url: unknown) => {
        const target = new URL(String(url));
        seen.push({ page: Number(target.searchParams.get('page')), size: Number(target.searchParams.get('size')) });
        return feedResponse(String(url), 200, '[]', 0);
      },
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((entry) => entry.size === 100 && (entry.page + 1) * entry.size <= 100)).toBe(true);
  });
});

describe('search window measured at run time', () => {
  beforeEach(() => {
    clearPoliteFetchStateForTests();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());
  const io = { lookupImpl, sleepImpl };

  it.each([[100, 100, 6], [400, 250, 6], [3000, 2500, 3], [5000, 5000, 2], [10_000, 10_000, 2], [30_000, 20_000, 2]])(
    'measures a window of %s rows as %s with %s one-row requests',
    async (window, measured, requests) => {
      const feed = jobRoom([{ id: 'p1', age: 1 }], window);
      const probe = await probeSecoSearchWindow({ cantons: ['TI'], onlineSince: 30, fetchImpl: feed.fetchImpl, ...io });
      expect(probe.window).toBe(measured);
      expect(feed.log.every((entry) => entry.size === 1)).toBe(true);
      expect(feed.log.length).toBe(requests);
      expect(probe.probes).toBe(requests);
      expect(probe.outcome).toBe(measured === 20_000 ? 'ceiling' : 'measured');
    },
  );

  it('starts at the window last measured and only moves when the API says so', async () => {
    const feed = jobRoom([{ id: 'p1', age: 1 }], 10_000);
    await probeSecoSearchWindow({ cantons: ['TI'], onlineSince: 30, fetchImpl: feed.fetchImpl, ...io });
    // the last reachable position of 10,000 first, then one rung higher, which is refused
    expect(feed.log.map((entry) => [entry.page, entry.status])).toEqual([[9_999, 200], [19_999, 412]]);
  });

  it('keeps what it proved when the rung above the last measured one cannot be judged', async () => {
    const feed = jobRoom([{ id: 'p1', age: 1 }], 10_000);
    const flaky = async (url: unknown, init: any) => (
      Number(new URL(String(url)).searchParams.get('page')) === 19_999
        ? feedResponse(String(url), 503, 'down')
        : feed.fetchImpl(url, init)
    );
    const probe = await probeSecoSearchWindow({ cantons: ['TI'], onlineSince: 30, fetchImpl: flaky as any, ...io });
    expect(probe).toMatchObject({ window: 10_000, probes: 2, outcome: 'inconclusive' });
  });

  it('reads the paged feed in pages of 1000 rows by default, within the measured window', async () => {
    const specs = Array.from({ length: 2500 }, (_, i) => ({ id: `d${String(i).padStart(4, '0')}`, age: 1 + (i % 25) }));
    const feed = jobRoom(specs, 10_000);
    const snapshot = await fetchSecoAdSnapshot({ cantons: ['TI'], onlineSince: 30, searchWindow: 10_000, fetchImpl: feed.fetchImpl, ...io });
    expect(snapshot).toMatchObject({ outcome: 'complete', firstDeclaredTotal: 2500, lastDeclaredTotal: 2500 });
    expect(snapshot.rows).toHaveLength(2500);
    // three pages of 1000 rows plus the one-row closing total, none past the window
    expect(feed.log.map((entry) => [entry.page, entry.size, entry.status])).toEqual([[0, 1000, 200], [1, 1000, 200], [2, 1000, 200], [0, 1, 200]]);
    expect(SECO_WIDE_READ_SIZE).toBe(1000);
  });

  it('never accepts a page the source cut short: a body that is not valid JSON goes partial', async () => {
    const specs = Array.from({ length: 2500 }, (_, i) => ({ id: `c${String(i).padStart(4, '0')}`, age: 1 + (i % 25) }));
    const feed = jobRoom(specs, 10_000);
    // The API answered a 3,000-row request with a body cut mid-string (measured 2026-12-16).
    const cut = async (url: unknown, init: any) => {
      const answer = await feed.fetchImpl(url, init);
      if (Number(new URL(String(url)).searchParams.get('page')) !== 1) return answer;
      const body = await answer.text();
      return feedResponse(String(url), 200, body.slice(0, Math.floor(body.length * 0.6)), 2500);
    };
    const snapshot = await fetchSecoAdSnapshot({ cantons: ['TI'], onlineSince: 30, searchWindow: 10_000, fetchImpl: cut as any, ...io });
    expect(snapshot.outcome).toBe('partial');
    expect(snapshot.errorCode).toBe('malformed_json');
  });

  it('keeps the legacy window, without throwing, when the probe cannot tell', async () => {
    for (const fetchImpl of [
      async (url: unknown) => feedResponse(String(url), 503, 'down'),
      async (url: unknown) => feedResponse(String(url), 200, 'OK', 1),
      async () => { throw new Error('offline'); },
    ]) {
      clearPoliteFetchStateForTests();
      const probe = await probeSecoSearchWindow({ cantons: ['TI'], onlineSince: 30, fetchImpl: fetchImpl as any, ...io });
      expect(probe).toMatchObject({ window: 100, outcome: 'inconclusive' });
    }
  });

  it('reads a feed that fits the window in a few large pages, without partitioning it', async () => {
    const specs = Array.from({ length: 95 }, (_, i) => ({ id: `n${i}`, canton: i % 3 ? 'TI' : 'GR', age: 1 + (i % 25), permanent: i % 2 === 0 }));
    const feed = jobRoom(specs, 10_000);
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI', 'GR'], onlineSince: 30, pageSize: 100, searchWindow: 10_000, readSize: 40,
      fetchImpl: feed.fetchImpl, ...io,
    });
    expect(snapshot).toMatchObject({ outcome: 'complete', errorCode: null, firstDeclaredTotal: 95, lastDeclaredTotal: 95 });
    expect(new Set(snapshot.rows.map((row: any) => row.jobAdvertisement.id)).size).toBe(95);
    // three pages of 40 rows plus the one-row closing total
    expect(feed.log.map((entry) => [entry.page, entry.size])).toEqual([[0, 40], [1, 40], [2, 40], [0, 1]]);
    expect(feed.log.every((entry) => entry.status === 200 && entry.query.permanent === null)).toBe(true);
  });

  it('reads again when an ad inserted before the second page makes a page repeat a row and lose another', async () => {
    const specs = Array.from({ length: 1000 }, (_, i) => ({ id: `r${String(i).padStart(4, '0')}`, age: 1 + Math.floor(i / 40) }));
    const feed = jobRoom(specs, 10_000);
    let rootReads = 0;
    const moving = async (url: unknown, init: any) => {
      const answer = await feed.fetchImpl(url, init);
      const target = new URL(String(url));
      // right after the first page of the first attempt, a newer ad lands at the head
      if (target.searchParams.get('page') === '0' && target.searchParams.get('size') === '500' && ++rootReads === 1) {
        feed.insert({ id: 'late-arrival', age: 0 });
      }
      return answer;
    };
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI'], onlineSince: 30, pageSize: 100, searchWindow: 10_000, readSize: 500,
      fetchImpl: moving as any, ...io,
    });
    expect(snapshot.outcome).toBe('complete');
    const ids = snapshot.rows.map((row: any) => row.jobAdvertisement.id);
    expect(new Set(ids).size).toBe(1001);
    expect(ids).toContain('late-arrival');
    expect(ids).toContain('r0499');
    expect(snapshot).toMatchObject({ firstDeclaredTotal: 1001, lastDeclaredTotal: 1001 });
    expect(rootReads).toBe(2);
    expect(feed.log.every((entry) => entry.status === 200)).toBe(true);
  });

  it('falls back to the partition when the feed never holds still during the paged read', async () => {
    const specs = Array.from({ length: 60 }, (_, i) => ({ id: `s${String(i).padStart(3, '0')}`, age: 1 + (i % 12) }));
    const feed = jobRoom(specs, 10_000);
    let n = 0;
    const restless = async (url: unknown, init: any) => {
      const answer = await feed.fetchImpl(url, init);
      const target = new URL(String(url));
      if (target.searchParams.get('size') === '20' && target.searchParams.get('page') === '0') feed.insert({ id: `ins${n++}`, age: 0 });
      return answer;
    };
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI'], onlineSince: 30, pageSize: 100, searchWindow: 10_000, readSize: 20,
      fetchImpl: restless as any, ...io,
    });
    // three paged attempts moved the feed, the partitioned read then ran
    expect(n).toBeGreaterThanOrEqual(3);
    expect(['complete', 'partial']).toContain(snapshot.outcome);
    expect(new Set(snapshot.rows.map((row: any) => row.jobAdvertisement.id)).size).toBe(snapshot.rows.length);
  });

  it('falls back to the partition when the feed is larger than the measured window', async () => {
    const specs = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, age: 1 + (i % 12) }));
    const feed = jobRoom(specs, 30);
    const snapshot = await fetchSecoAdSnapshot({
      cantons: ['TI'], onlineSince: 30, pageSize: 30, searchWindow: 30, fetchImpl: feed.fetchImpl, ...io,
    });
    expect(snapshot.outcome).toBe('complete');
    expect(snapshot.rows).toHaveLength(60);
    expect(feed.log.filter((entry) => entry.status === 412)).toEqual([]);
    expect(feed.log.every((entry) => entry.page === 0)).toBe(true);
  });

  it('measures the widest onlineSince the API accepts', async () => {
    const feed = jobRoom([{ id: 'o1', age: 1 }], 10_000, 60);
    const probe = await probeSecoOnlineSinceCeiling({ cantons: ['TI'], fetchImpl: feed.fetchImpl, ...io });
    expect(probe).toMatchObject({ onlineSince: 60, outcome: 'measured' });
    clearPoliteFetchStateForTests();
    const refused = await probeSecoOnlineSinceCeiling({ cantons: ['TI'], fetchImpl: jobRoom([], 10_000, 10).fetchImpl, ...io });
    expect(refused).toMatchObject({ onlineSince: 30, outcome: 'measured' });
  });

  describe('through the crawler', () => {
    const storedId = (n: number) => `33116633-4444-5555-6666-${String(n).padStart(12, '0')}`;
    const storedJob = (id: string) => ({ url: `https://www.job-room.ch/job-search/${id}`, companyKey: 'seco-jobroom', datePosted: day(-45), validThrough: day(10) });
    const run = async (specs: any[], window: number, maxOnlineSince: number, existingJobs: any[], details: Map<string, [number, unknown]>) => {
      const feed = jobRoom(specs, window, maxOnlineSince);
      const lookups: string[] = [];
      const fetchImpl = async (url: unknown, init: any) => {
        const target = new URL(String(url));
        if (target.pathname.endsWith('/_search')) return feed.fetchImpl(url, init);
        const id = target.pathname.split('/').at(-1)!;
        lookups.push(id);
        const response = details.get(id);
        if (!response) throw new Error(`unexpected advertisement lookup ${id}`);
        return feedResponse(String(url), response[0], JSON.stringify(response[1]));
      };
      const result = await fetchAllSecoJobroomJobs({
        now: NOW, cantons: ['TI'], corpusIndex: emptyCorpusIndex(), existingJobs,
        fetchOptions: { fetchImpl, lookupImpl, sleepImpl },
      });
      return { result, lookups, feed };
    };

    it('asks for an omitted ad by ID only when the wider search does not list it', async () => {
      const older = Array.from({ length: 12 }, (_, i) => ({ id: storedId(100 + i), age: 40 + i }));
      const gone = storedId(900);
      const existing = [...older.map((spec) => storedJob(spec.id)), storedJob(gone)];
      const { result, lookups, feed } = await run(
        [{ id: 'fresh', age: 1 }, ...older], 10_000, 60, existing,
        new Map([[gone, [404, { type: 'https://job-room.ch/problem/entity-not-found', status: 404, path: `/api/jobAdvertisements/${gone}`, aggregateId: gone, aggregateName: 'JobAdvertisement' }]]]),
      );
      expect(lookups).toEqual([gone]);
      expect(result.reconciliation).toEqual({ omitted: 13, recovered: 12, retired: { 'job-room-not-found': 1 } });
      expect(result.jobs).toHaveLength(13);
      expect(feed.log.some((entry) => entry.query.onlineSince === 60)).toBe(true);
    });

    it('asks one by one, as before, when the wider search is not available', async () => {
      const older = Array.from({ length: 12 }, (_, i) => ({ id: storedId(200 + i), age: 40 + i }));
      const details = new Map(older.map((spec) => [spec.id, [200, ad(spec.id, { publication: { startDate: day(-spec.age) } }).jobAdvertisement] as [number, unknown]]));
      const { result, lookups } = await run([{ id: 'fresh', age: 1 }, ...older], 100, 30, older.map((spec) => storedJob(spec.id)), details);
      expect(lookups.sort()).toEqual(older.map((spec) => spec.id).sort());
      expect(result.reconciliation.recovered).toBe(12);
    });

    it('reaches the same verdicts from the wider search as from the detail pages', async () => {
      const specs = Array.from({ length: 12 }, (_, i) => ({ id: storedId(300 + i), age: 40 + i }));
      const details = new Map(specs.map((spec) => [spec.id, [200, ad(spec.id, { publication: { startDate: day(-spec.age) } }).jobAdvertisement] as [number, unknown]]));
      const existing = specs.map((spec) => storedJob(spec.id));
      const wide = await run([{ id: 'fresh', age: 1 }, ...specs], 10_000, 60, existing, details);
      clearPoliteFetchStateForTests();
      const oneByOne = await run([{ id: 'fresh', age: 1 }, ...specs], 100, 30, existing, details);
      expect(wide.lookups).toEqual([]);
      expect(oneByOne.lookups).toHaveLength(12);
      expect(wide.result.jobs.map((job: any) => job.id).sort()).toEqual(oneByOne.result.jobs.map((job: any) => job.id).sort());
      expect(wide.result.jobs).toEqual(oneByOne.result.jobs);
    });
  });
});

describe('crawler configuration', () => {
  it('covers the border cantons and French-speaking Switzerland, and widens through the environment', () => {
    expect(cantonsFromEnv({})).toEqual(['TI', 'GR', 'VS', 'NE', 'JU', 'FR', 'GE', 'VD']);
    expect(cantonsFromEnv({ SECO_JOBROOM_CANTONS: 'ti, be, TI' })).toEqual(['TI', 'BE']);
  });

  it('stays behind the translation admission threshold', () => {
    expect(isTranslationHoldCrawlerKey('seco-jobroom')).toBe(true);
  });
});
