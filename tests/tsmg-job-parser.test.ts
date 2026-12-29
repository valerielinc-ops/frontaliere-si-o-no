import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isTsmgTargetLocation,
  isTsmgExplicitlyForeignLocation,
  inferTsmgCanton,
  inferTsmgRegion,
  inferTsmgCategory,
  buildTsmgLocalizedContent,
  fetchTsmgPostingPublication,
  parseTsmgPostingPublication,
  resolveTsmgAdLanguage,
} from '../scripts/lib/tsmg-job-parser.mjs';
import {
  assertCompleteTsmgSourceSnapshot,
  buildJob,
  isTsmgSwissPosting,
  mergeTsmgJob,
  normalizeTsmgCountry,
} from '../scripts/update-tsmg-jobs.mjs';
import { functionWordLanguage } from '../scripts/lib/function-word-language.mjs';
import { extractStableJobId } from '../scripts/lib/job-match-key.mjs';
import { needsTranslation } from '../scripts/relocalize-pending-jobs.mjs';

describe('tsmg-job-parser', () => {
  it('keeps only Ticino and Grigioni locations', () => {
    expect(isTsmgTargetLocation('Bellinzona')).toBe(true);
    expect(isTsmgTargetLocation('Lugano')).toBe(true);
    expect(isTsmgTargetLocation('Chur')).toBe(true);
    expect(isTsmgTargetLocation('Landquart')).toBe(true);
    expect(isTsmgTargetLocation('Lugano, Italy')).toBe(false);
    // Cathedral 2026-05-10: Zurich (ZH) is now a target canton — assertion updated to true.
    expect(isTsmgTargetLocation('Zurich')).toBe(true);
    expect(isTsmgTargetLocation('Furttal')).toBe(true);
    expect(isTsmgTargetLocation('Les Diabterets')).toBe(true);
    expect(isTsmgTargetLocation('Mont Tendre')).toBe(true);
  });

  it('maps target locations to their cantons', () => {
    expect(inferTsmgRegion('Bellinzona').canton).toBe('TI');
    expect(inferTsmgRegion('Chur').canton).toBe('GR');
    expect(inferTsmgRegion('Furttal')).toEqual({ canton: 'ZH', country: 'CH' });
    expect(inferTsmgCanton('Les Diabterets')).toBe('VD');
    expect(inferTsmgRegion('Mont Tendre')).toEqual({ canton: 'VD', country: 'CH' });
    const furttalSnapshot = [{
      id: 'furttal-job',
      hostedUrl: 'https://jobs.lever.co/tsmg/furttal-job',
      country: 'CH',
      categories: { location: 'Furttal' },
    }];
    expect(assertCompleteTsmgSourceSnapshot(furttalSnapshot)).toEqual(furttalSnapshot);
  });

  it('builds localized content and locale slugs', () => {
    const job = {
      text: 'AI Speech Tester (Italian native speaker - Switzerland regional variant)',
      descriptionPlain: 'TSMG is a field data collection company.',
      openingPlain: 'We are looking for native speakers for a 2-hour recording session.',
      additionalPlain: 'Sessions are moderated on-site.',
      categories: { location: 'Bellinzona' },
      lists: [
        { text: 'Responsibilities', content: '<li>Participate in a paired conversation</li>' },
        { text: 'Requirements', content: '<li>Native speaker of the target language</li>' },
      ],
    };
    const localized = buildTsmgLocalizedContent(job);
    expect(localized.it.title).toContain('Tester conversazioni vocali AI');
    expect(localized.fr.description).toContain('TSMG recrute');
    expect(localized.de.slug).toContain('ki-sprachtester');
    expect(inferTsmgCategory(job.text)).toBe('tech');
  });

  it('keeps the employer date from the title-matched Lever JobPosting JSON-LD', async () => {
    const html = '<script type="application/ld+json">'
      + JSON.stringify({ '@type': 'JobPosting', title: 'Driver / Data Collector in Kreuzlingen, Switzerland', datePosted: '2024-06-11' })
      + '</script>';
    const url = 'https://jobs.lever.co/tsmg/1433c2dd-1bd6-4a6c-bd72-8b51a325bd18';
    expect(parseTsmgPostingPublication(html, url, 'Driver / Data Collector in Kreuzlingen, Switzerland')).toMatchObject({
      datePosted: '2024-06-11',
      postedDate: '2024-06-11',
      postingDateSource: 'reported',
    });
    await expect(fetchTsmgPostingPublication(url, 'Driver / Data Collector in Kreuzlingen, Switzerland', {
      fetchImpl: vi.fn(async () => ({
        ok: true,
        headers: { get: () => 'text/html; charset=utf-8' },
        text: async () => html,
      })),
    })).resolves.toMatchObject({ postingDateSource: 'reported', datePosted: '2024-06-11' });
  });

  it('fails closed when a source country is unknown instead of treating it as foreign', () => {
    expect(normalizeTsmgCountry('Germany')).toBe('FOREIGN');
    expect(normalizeTsmgCountry('UNKNOWN')).toBe('');
    expect(normalizeTsmgCountry('N/A')).toBe('');
    expect(() => assertCompleteTsmgSourceSnapshot([{
      id: 'unknown-country-job',
      hostedUrl: 'https://jobs.lever.co/tsmg/unknown-country-job',
      country: 'UNKNOWN',
      categories: { location: 'Unmapped City' },
    }])).toThrow(/not a recognised country value/);
  });

  it('discards foreign postings even when Lever exposes a Swiss-looking location', () => {
    const foreignSnapshot = [{
      id: 'foreign-with-swiss-looking-location',
      hostedUrl: 'https://jobs.lever.co/tsmg/foreign-with-swiss-looking-location',
      country: 'France',
      categories: { location: 'Villeneuve-sur-Lot' },
    }];

    expect(assertCompleteTsmgSourceSnapshot(foreignSnapshot)).toEqual(foreignSnapshot);
  });

  it('discards a foreign location misclassified as CH without failing the full snapshot', () => {
    const mismatchedSnapshot = [{
      id: 'foreign-location-marked-ch',
      hostedUrl: 'https://jobs.lever.co/tsmg/foreign-location-marked-ch',
      country: 'CH',
      categories: { location: 'France' },
    }];

    expect(assertCompleteTsmgSourceSnapshot(mismatchedSnapshot)).toEqual(mismatchedSnapshot);
    expect(isTsmgSwissPosting(mismatchedSnapshot[0])).toBe(false);
  });

  it('recognises deterministic foreign evidence when Lever omits country', () => {
    expect(isTsmgExplicitlyForeignLocation('Jefferson City, MO')).toBe(true);
    expect(isTsmgExplicitlyForeignLocation('Windeck')).toBe(true);
    expect(isTsmgExplicitlyForeignLocation('Unmapped City')).toBe(false);
  });

  /**
   * Issue 9320: Lever serviva 3 posting su 4334 senza `country` («Jefferson
   * City, MO», «Windeck») e 2 posting CH con località non riconosciuta («Les
   * Diabterets», «Mont Tendre»): ciascuno rifiutava l'intero snapshot e TSMG è
   * rimasto fermo dal 2026-09-17. La quarantena per record vale solo per
   * posting che non possono toccare lo slice pubblicato.
   */
  describe('unclassifiable postings (issue 9320)', () => {
    const posting = (id: string, location: string, country: string | null = 'CH') => ({
      id,
      hostedUrl: `https://jobs.lever.co/tsmg/${id}`,
      country,
      categories: { location },
    });
    const clean = [
      posting('lugano-job', 'Lugano'),
      posting('zurich-job', 'Zurich'),
      posting('france-job', 'Lyon', 'FR'),
      posting('germany-job', 'Berlin', 'DE'),
      posting('usa-job', 'Austin, TX', 'US'),
      posting('italy-job', 'Milano', 'IT'),
    ];

    beforeEach(() => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('quarantines a posting without country when its location proves foreign', () => {
      const missingCountry = posting('windeck-job', 'Windeck', null);
      const snapshot = [...clean, missingCountry, posting('jefferson-job', 'Jefferson City, MO', null)];

      const accepted = assertCompleteTsmgSourceSnapshot(snapshot);

      expect(accepted).toEqual(clean);
      expect(accepted.filter(isTsmgSwissPosting).map((job) => job.id)).toEqual(['lugano-job', 'zurich-job']);
    });

    it('accepts the known Swiss source aliases instead of quarantining them', () => {
      const snapshot = [...clean, posting('diablerets-job', 'Les Diabterets'), posting('tendre-job', 'Mont Tendre')];

      expect(assertCompleteTsmgSourceSnapshot(snapshot)).toEqual(snapshot);
    });

    it('stays fail-closed when a missing-country location is not proven foreign', () => {
      expect(() => assertCompleteTsmgSourceSnapshot([...clean, posting('unknown-job', 'Unmapped City', null)]))
        .toThrow(/missing country on a posting that is not proven foreign/);
    });

    it('stays fail-closed when a posting without country could be a target vacancy', () => {
      expect(() => assertCompleteTsmgSourceSnapshot([...clean, posting('bellinzona-job', 'Bellinzona', null)]))
        .toThrow(/posting 7 of 7: missing country on a posting that is not proven foreign or may be a published\/target Swiss vacancy \(id=bellinzona-job/);
    });

    it('stays fail-closed when an unclassifiable posting is already published', () => {
      const garbled = posting('published-job', 'Lugnao');
      const publishedKeys = new Set([extractStableJobId(garbled.hostedUrl)]);
      // Same posting, never published: quarantined like any non-target row.
      expect(assertCompleteTsmgSourceSnapshot([...clean, garbled])).toEqual(clean);

      expect(() => assertCompleteTsmgSourceSnapshot([...clean, garbled], { publishedKeys }))
        .toThrow(/"Lugnao" is not a recognised Swiss location \(id=published-job\)/);
      expect(() => assertCompleteTsmgSourceSnapshot([...clean, { ...garbled, country: null }], { publishedKeys }))
        .toThrow(/missing country on a posting that is not proven foreign or may be a published\/target Swiss vacancy/);
    });

    it('names the missing structural fields instead of quarantining them', () => {
      expect(() => assertCompleteTsmgSourceSnapshot([...clean, { id: 'no-url', country: 'CH', categories: {} }]))
        .toThrow(/posting 7 of 7: missing hostedUrl, categories\.location \(id=no-url\)/);
      expect(() => assertCompleteTsmgSourceSnapshot([null]))
        .toThrow(/posting 1 of 1: missing posting/);
    });

    it('rejects the whole snapshot when unclassifiable postings are systemic', () => {
      const snapshot = [
        posting('lugano-job', 'Lugano'),
        posting('a-job', 'Unmapped One'),
        posting('b-job', 'Unmapped Two'),
        posting('c-job', 'Unmapped Three'),
      ];

      expect(() => assertCompleteTsmgSourceSnapshot(snapshot)).toThrow(/3\/4 postings could not be classified/);
    });
  });

  // Issue 24007: the Lever text was filed under all four locales as English.
  describe('source language (issue 24007)', () => {
    const BODY = {
      it: 'Il tecnico controlla i sensori delle auto e tiene il deposito in ordine. Nella nostra squadra lavori con gli operatori che sono in strada, presso il deposito di Zurigo. Dalla mattina alla sera segui il piano dei test e scrivi un rapporto; anche il fine settimana è di turno. Questo lavoro richiede la patente ed esperienza nelle officine.',
      en: 'The technician checks the sensors of our cars and keeps the depot in order. You work with the operators on the road and with our team in Zurich. From morning to evening you follow the test plan and write a report, and the weekend shift is part of the job. You have a driving licence and you have worked in a garage.',
      de: 'Der Techniker prüft die Sensoren der Fahrzeuge und hält das Depot in Ordnung. Sie arbeiten mit den Fahrern auf der Strasse und mit dem Team in Zürich. Von morgens bis abends folgen Sie dem Testplan und schreiben einen Bericht, auch das Wochenende ist ein Teil der Schicht. Sie haben einen Führerschein und eine Ausbildung für die Werkstatt.',
      fr: 'Le technicien contrôle les capteurs des voitures et tient le dépôt en ordre. Vous travaillez avec les opérateurs qui sont sur la route et avec notre équipe à Zurich. Du matin au soir, vous suivez le plan des essais pour les véhicules et écrivez un rapport. Le week-end est une partie du poste. Vous avez un permis et une expérience dans les garages.',
    };
    const lever = (locale: keyof typeof BODY, text = 'Fleet Sensor Lead') => ({
      id: '1a2b3c4d-0000-4000-8000-000000000000',
      text,
      descriptionPlain: BODY[locale],
      hostedUrl: 'https://jobs.lever.co/tsmg/1a2b3c4d-0000-4000-8000-000000000000',
      country: 'CH',
      categories: { location: 'Zurich' },
    });
    /** What the crawler stored before: the same body in every slot, each behind its own intro. */
    const storedBefore = (locale: keyof typeof BODY) => {
      const localized = buildTsmgLocalizedContent(lever(locale));
      const pick = (field: 'title' | 'description') => Object.fromEntries(
        Object.entries(localized).map(([key, value]) => [key, (value as Record<string, string>)[field]]),
      );
      return {
        ...buildJob(lever(locale)),
        title: localized.it.title,
        description: localized.it.description,
        sourceLang: 'en',
        titleByLocale: pick('title'),
        descriptionByLocale: pick('description'),
      };
    };

    it.each(['it', 'en', 'de', 'fr'] as const)('reads %s from the Lever text, not from the English role title', (locale) => {
      expect(resolveTsmgAdLanguage(lever(locale))).toBe(locale);

      const job = buildJob(lever(locale));
      expect(job.sourceLang).toBe(locale);
      expect(Object.keys(job.descriptionByLocale)).toEqual([locale]);
      expect(job.description).toBe(job.descriptionByLocale[locale]);
      expect(job.titleByLocale).toEqual({ [locale]: 'Fleet Sensor Lead' });
      expect(needsTranslation(job)).toBe(true);
    });

    // Under 200 characters `functionWordLanguage` always abstains. The German text also has «an» and
    // «will», which are English function words too.
    it.each([
      ['de', 'Du fährst ein Messfahrzeug und sammelst Daten auf der Strasse. Wer gern unterwegs ist und an moderner Technik arbeiten will, ist bei uns richtig. Der Einsatz dauert drei Monate.'],
      ['fr', 'Vous conduisez un véhicule de mesure et collectez des données sur la route. Une formation est prévue avant le départ, avec un technicien. La mission dure trois mois.'],
      ['it', 'Guidi un veicolo di misura e raccogli dati sulla strada. La formazione è prevista prima della partenza, con un tecnico che ti segue. La missione dura tre mesi.'],
      ['en', 'You drive a measuring vehicle and collect data on the road. Training is planned before you leave, with a technician at your side. The assignment lasts three months.'],
    ] as const)('files a short %s text under its own language', (locale, descriptionPlain) => {
      expect(descriptionPlain.length).toBeLessThan(200);
      const job = buildJob({ ...lever(locale), descriptionPlain, openingPlain: '', additionalPlain: '', lists: [] });
      expect(job.sourceLang).toBe(locale);
      expect(Object.keys(job.descriptionByLocale)).toEqual([locale]);
      expect(job.descriptionByLocale[locale]).toContain(descriptionPlain);
    });

    it('falls back to English when no language leads', () => {
      expect(resolveTsmgAdLanguage({ descriptionPlain: 'Techniker gesucht.' })).toBe('en');
      expect(resolveTsmgAdLanguage({})).toBe('en');
      // Two stray function words do not decide a text full of other words.
      expect(resolveTsmgAdLanguage({ descriptionPlain: `der die ${'ZXQ '.repeat(60)}` })).toBe('en');
    });

    // From 200 characters on `functionWordLanguage` answers, but it needs 12 function words.
    it.each([
      ['de', 'Du fährst ein Messfahrzeug und sammelst Daten auf der Strasse. Wer gern unterwegs ist und moderne Technik mag, ist bei uns richtig. Einsatzdauer drei Monate, bezahlte Ausbildung findet vor Beginn jedes Einsatzes statt.'],
      ['fr', 'Vous conduisez un véhicule de mesure et collectez des données sur route. Formation prévue avant chaque départ, avec un technicien expérimenté. Cette mission dure trois mois et peut reprendre pendant la saison suivante.'],
    ] as const)('files a %s text of just over 200 characters under its own language', (locale, descriptionPlain) => {
      expect(descriptionPlain.length).toBeGreaterThan(200);
      expect(functionWordLanguage(descriptionPlain)).toBe('');
      expect(resolveTsmgAdLanguage({ descriptionPlain })).toBe(locale);
    });

    it('keeps the four titles the crawler translates itself, and the URLs of today', () => {
      const posting = lever('de', 'Driver/Data Collector');
      const job = buildJob(posting);
      const localized = buildTsmgLocalizedContent(posting);
      expect(job.title).toBe('Fahrer / Datenerfasser');
      expect(job.titleByLocale).toEqual({
        it: 'Autista / Addetto raccolta dati',
        en: 'Driver/Data Collector',
        de: 'Fahrer / Datenerfasser',
        fr: 'Chauffeur / Collecteur de données',
      });
      expect(job.slug).toBe(`${localized.it.slug}-1a2b3c4d`);
      expect(Object.keys(job.slugByLocale)).toEqual(['it', 'en', 'de', 'fr']);
    });

    it('removes the stored copies so the ad goes back to the translation queue', () => {
      const stored = storedBefore('de');

      const merged = mergeTsmgJob(
        { ...stored, localeMismatchSuppressed: true, retranslationAttempts: 3 },
        buildJob(lever('de')),
      );

      expect(merged.sourceLang).toBe('de');
      expect(Object.keys(merged.descriptionByLocale)).toEqual(['de']);
      expect(merged.descriptionByLocale.de).toContain('TSMG sucht');
      expect(merged.slugByLocale).toEqual(stored.slugByLocale);
      expect(merged).not.toHaveProperty('localeMismatchSuppressed');
      expect(merged).not.toHaveProperty('retranslationAttempts');
      // The flag would also take the good languages out of sitemap and hubs.
      expect(merged).not.toHaveProperty('needsRetranslation');
      expect(needsTranslation(merged)).toBe(true);
    });

    it('keeps the translations that are really in their language', () => {
      const stored = storedBefore('de');
      stored.descriptionByLocale.it = BODY.it;
      stored.titleByLocale.it = 'Responsabile sensori della flotta';

      const merged = mergeTsmgJob(stored, buildJob(lever('de')));

      expect(merged.descriptionByLocale.it).toBe(BODY.it);
      expect(merged.titleByLocale.it).toBe('Responsabile sensori della flotta');
      expect(merged.descriptionByLocale).not.toHaveProperty('en');
      expect(merged.descriptionByLocale).not.toHaveProperty('fr');
    });

    it('leaves a fully translated ad alone, crawl after crawl', () => {
      const translated = {
        ...buildJob(lever('fr')),
        titleByLocale: { it: 'Titolo tradotto', en: 'Translated title', de: 'Übersetzter Titel', fr: 'Fleet Sensor Lead' },
        descriptionByLocale: { ...BODY, fr: buildJob(lever('fr')).description },
      };
      const merged = mergeTsmgJob(translated, buildJob(lever('fr')));
      expect(merged.descriptionByLocale).toEqual(translated.descriptionByLocale);
      expect(merged.titleByLocale).toEqual(translated.titleByLocale);
    });
  });
});
