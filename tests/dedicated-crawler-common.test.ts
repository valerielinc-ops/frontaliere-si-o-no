import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getCompanyBoilerplateIT, hardenJobLocaleFields, mergeAndDeduplicate, mergePreserveLocaleData, eocContinuityKey, seedCrawlerSlicesFromDataJobs, shouldSeedCrawlerSlicesFromDataJobs, addPreviousSlugForLocale, captureLostSlugs, hasFullLocaleCoverage, hasCompleteLocaleTextCoverage, hasCorrectLocaleCoverage, normalizeContract, mergeLocaleTextMap, pickMergedPostedDate, pickMergedCrawledAt, isActiveJobPastRetirement, ACTIVE_JOB_RETIREMENT_DAYS, DEFAULT_PREV_SLUG_CAP, LEGACY_PREV_SLUGS_CAP } from '../scripts/lib/dedicated-crawler-common.mjs';

const daysAgoIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
import { canonicalizeCompanyDefinition, legacyTruncatedCompanyKey, normalizeCompanyKey } from '../scripts/lib/company-key.mjs';
import { getEvents, clear as clearSlugHistoryJournal } from '../scripts/lib/slug-history-journal.mjs';
import { CRAWLER_GRACE_PERIOD_MAX_MISSES } from '../scripts/lib/crawler-grace-policy.mjs';
import { isolateCrawlerHistoricalData } from './helpers/isolate-crawler-historical-data.mjs';

isolateCrawlerHistoricalData();

describe('normalizeCompanyKey', () => {
  it('keeps short normalized keys stable', async () => {
    const { normalizeCompanyKey } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    expect(normalizeCompanyKey('Crédit Agricole')).toBe('credit-agricole');
  });

  it('disambiguates long keys with a digest of the complete normalized value', async () => {
    const { normalizeCompanyKey } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const first = normalizeCompanyKey(`${'x'.repeat(63)} one`);
    const second = normalizeCompanyKey(`${'x'.repeat(63)} two`);

    expect(first).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(second.length).toBeLessThanOrEqual(64);
    expect(first).not.toMatch(/-$/);
    expect(second).not.toMatch(/-$/);
    expect(first).toMatch(/^[a-z0-9-]+$/);
    expect(second).toMatch(/^[a-z0-9-]+$/);
  });
});

describe('legacy company-key migration', () => {
  it('derives the digest from the full name and migrates a historical truncated key', async () => {
    const firstName = `${'x'.repeat(63)} one`;
    const secondName = `${'x'.repeat(63)} two`;
    const firstLegacyKey = legacyTruncatedCompanyKey(firstName);
    const secondLegacyKey = legacyTruncatedCompanyKey(secondName);
    const firstCanonicalKey = normalizeCompanyKey(firstName);
    const secondCanonicalKey = normalizeCompanyKey(secondName);

    expect(firstLegacyKey).toHaveLength(64);
    expect(secondLegacyKey).toBe(firstLegacyKey);
    expect(firstCanonicalKey).not.toBe(firstLegacyKey);
    expect(secondCanonicalKey).not.toBe(firstLegacyKey);

    const first = canonicalizeCompanyDefinition({ name: firstName, key: firstLegacyKey });
    const second = canonicalizeCompanyDefinition({ name: secondName, key: secondLegacyKey });
    expect(first.key).toBe(firstCanonicalKey);
    expect(second.key).toBe(secondCanonicalKey);
    expect(first.companyKeyAliases).toContain(firstLegacyKey);
    expect(second.companyKeyAliases).toContain(secondLegacyKey);

    const { __testables } = await import('../scripts/lib/shared-jobs-crawler.mjs');
    const resolver = __testables.buildCompanyKeyResolver([first, second], {});
    // A colliding old cut is not assigned arbitrarily. The full company name
    // still makes each persisted job migrate to its own digest key.
    expect(resolver.resolve(firstLegacyKey)).toBe(firstLegacyKey);
    expect(resolver.resolveRecord({ company: firstName, companyKey: firstLegacyKey })).toBe(firstCanonicalKey);
    expect(resolver.resolveRecord({ company: secondName, companyKey: secondLegacyKey })).toBe(secondCanonicalKey);

    const migrated = __testables.migrateCompanyJobKeys([
      { company: firstName, companyKey: firstLegacyKey },
      { company: secondName, companyKey: secondLegacyKey },
    ], resolver);
    expect(migrated.map((job) => job.companyKey)).toEqual([firstCanonicalKey, secondCanonicalKey]);
  });

  it('resolves an existing adapter registered under the historical alias', async () => {
    const name = `${'y'.repeat(63)} legacy adapter`;
    const legacyKey = legacyTruncatedCompanyKey(name);
    const canonicalKey = normalizeCompanyKey(name);
    const adapter = { enabled: true, crawlerModes: ['html'] };
    const { __testables } = await import('../scripts/lib/shared-jobs-crawler.mjs');

    __testables.setCompanyAdaptersForTests(new Map([[legacyKey, adapter]]));
    try {
      expect(__testables.getCompanyAdapter({
        name,
        key: canonicalKey,
        companyKeyAliases: [legacyKey],
      })).toBe(adapter);
    } finally {
      __testables.setCompanyAdaptersForTests(new Map());
    }
  });
});

describe('normalizeContract — workload percentage-range classification (#3482)', () => {
  it('classifies a range title by its upper bound, not the first number found', () => {
    expect(normalizeContract('', '70% - 100%', '')).toBe('full-time');
    expect(normalizeContract('', 'IT-Support (m/w/d) 70% - 100%', '')).toBe('full-time');
    expect(normalizeContract('80% - 100%', '', '')).toBe('full-time');
  });

  it('still classifies a range whose upper bound stays below the full-time threshold as part-time', () => {
    expect(normalizeContract('', '40% - 60%', '')).toBe('part-time');
  });

  it('still classifies a single below-threshold percentage as part-time', () => {
    expect(normalizeContract('', 'Verkäufer 60%', '')).toBe('part-time');
  });

  it('still classifies a single at/above-threshold percentage as full-time', () => {
    expect(normalizeContract('', 'Verkäufer 100%', '')).toBe('full-time');
  });

  it('never lets a marketing percent in the NOISY description override an explicit title workload', () => {
    // Swiss ads routinely carry benefit/marketing figures ("100% Lohnfortzahlung",
    // "zu 95% weiterempfohlen") — a blanket max over the whole ad would flip an
    // explicit part-time title to full-time (local review of #3536).
    expect(normalizeContract('', 'Verkäufer 60%', 'Wir bieten 100% Lohnfortzahlung bei Krankheit')).toBe('part-time');
    expect(normalizeContract('', 'Pflegefachfrau 50-80%', 'Von Mitarbeitenden zu 95% weiterempfohlen')).toBe('part-time');
  });

  it('uses the description percent only when raw and title carry none', () => {
    expect(normalizeContract('', 'Sachbearbeiter Finanzen', 'Pensum: 60%')).toBe('part-time');
    expect(normalizeContract('', 'Sachbearbeiter Finanzen', 'Pensum: 60% - 100%')).toBe('full-time');
  });

  it('rawContract percent takes precedence over both title and description', () => {
    expect(normalizeContract('50%', 'Stellvertretung 100%', '')).toBe('part-time');
  });
});

describe('dedicated-crawler-common locale hardening', () => {
  it('flags wrong-language copied locales for retranslation without deleting (deploy has no AI)', () => {
    // hardenJobLocaleFields runs in the deploy pipeline where no AI is available.
    // Deleting wrong-language placeholders would leave locales empty and block the
    // deploy gate. Instead, we keep the value and set needsRetranslation=true so
    // the translate pipeline can retranslate with AI when quota is available.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const jobs = [{
      slug: 'demo-job',
      title: 'Impiegato/a del commercio',
      description: 'Ti piace scoprire il mondo e ami il contatto con le persone. Questa descrizione è chiaramente italiana e abbastanza lunga da attivare il detector.',
      titleByLocale: {
        it: 'Impiegato/a del commercio',
        en: 'Impiegato/a del commercio',
        de: 'Impiegato/a del commercio',
        fr: 'Impiegato/a del commercio',
      },
      descriptionByLocale: {
        it: 'Ti piace scoprire il mondo e ami il contatto con le persone. Questa descrizione è chiaramente italiana e abbastanza lunga da attivare il detector.',
        en: 'Ti piace scoprire il mondo e ami il contatto con le persone. Questa descrizione è chiaramente italiana e abbastanza lunga da attivare il detector.',
        de: 'Ti piace scoprire il mondo e ami il contatto con le persone. Questa descrizione è chiaramente italiana e abbastanza lunga da attivare il detector.',
        fr: 'Ti piace scoprire il mondo e ami il contatto con le persone. Questa descrizione è chiaramente italiana e abbastanza lunga da attivare il detector.',
      },
      slugByLocale: {
        it: 'demo-job',
        en: 'demo-job',
        de: 'demo-job',
        fr: 'demo-job',
      },
    }];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    const result = hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(result.changed).toBe(true);
    expect(after[0].sourceLang).toBe('it');
    // Source locale content is preserved correctly
    expect(after[0].descriptionByLocale.it).toContain('Ti piace scoprire il mondo');
    // Wrong-language copies are KEPT as placeholders (not deleted) to avoid empty locales.
    // The job is flagged for retranslation — the translate pipeline will fix it with AI.
    expect(after[0].descriptionByLocale.en).toBeDefined();
    expect(after[0].descriptionByLocale.de).toBeDefined();
    expect(after[0].descriptionByLocale.fr).toBeDefined();
    expect(after[0].needsRetranslation).toBe(true);
  });

  it('keeps an unsupported Romansh source out of the four published text slots', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-rm-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const romansh = 'Ils candidats vegnan a lavurar cun nossa equipa e porschan '
      + 'in servetsch precis a las persunas interessadas. '.repeat(8);
    const jobs = [{
      slug: 'fufragnadi-srg-ssr-cuira',
      title: 'Fufragnadi',
      description: romansh,
      sourceLang: 'rm',
      sourceLangOriginal: 'rm',
      titleByLocale: { rm: 'Fufragnadi' },
      descriptionByLocale: { rm: romansh },
      slugByLocale: { rm: 'fufragnadi-srg-ssr-cuira' },
      needsRetranslation: true,
    }];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'))[0];

    expect(after.sourceLang).toBe('rm');
    expect(after.titleByLocale).toEqual({
      rm: 'Fufragnadi',
      it: 'Posizione',
      en: 'Job opening',
      de: 'Stellenangebot',
      fr: "Offre d'emploi",
    });
    expect(['it', 'en', 'de', 'fr'].every((locale) => after.titleByLocale[locale].length >= 3)).toBe(true);
    expect(after.descriptionByLocale).toEqual({ rm: romansh.trim() });
    expect(after.needsRetranslation).toBe(true);
  });

  it('fills known unsupported-source role titles without copying Romansh', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-rm-title-fallback-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const romansh = 'La redacziun coordinescha ils cussegls editorials e publitgescha '
      + 'cuntegn per la Svizra rumantscha. '.repeat(8);
    const jobs = [{
      slug: 'redactura-redactur-surselva-srg-ssr-zurich',
      title: 'Redactura / Redactur Surselva',
      description: romansh,
      sourceLang: 'rm',
      sourceLangOriginal: 'rm',
      titleByLocale: { rm: 'Redactura / Redactur Surselva' },
      descriptionByLocale: { rm: romansh },
      slugByLocale: { rm: 'redactura-redactur-surselva-srg-ssr-zurich' },
      needsRetranslation: true,
    }];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'))[0];

    expect(after.sourceLang).toBe('rm');
    expect(after.titleByLocale).toMatchObject({
      rm: 'Redactura / Redactur Surselva',
      it: 'Redattrice / Redattore Surselva',
      en: 'Editor Surselva',
      de: 'Redaktorin / Redaktor Surselva',
      fr: 'Rédactrice / Rédacteur Surselva',
    });
    expect(after.needsRetranslation).toBe(true);
  });

  it('preserves an unsupported source slot during locale-aware merges', () => {
    const existing = {
      rm: 'Ils candidats vegnan a lavurar cun nossa equipa e porschan in servetsch precis.',
      it: 'Descrizione italiana tradotta e completa.',
    };
    const fresh = {
      rm: 'Ils candidats vegnan a lavurar cun nossa equipa e porschan in servetsch precis oz.',
      it: 'Copia italiana dalla fonte.',
    };
    const merged = mergeLocaleTextMap(existing, fresh, 3, 'rm');

    expect(merged.rm).toBe(fresh.rm);
    expect(merged.it).toBe(existing.it);
  });

  it('rehomes real titles stored under the wrong locale instead of keeping fake copies', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const jobs = [{
      slug: 'quality-technician',
      title: 'Quality Technician (80-100%)',
      description: 'Posizione tecnica con responsabilita di qualita e supporto operativo. Questa descrizione e italiana e sufficientemente lunga da identificare la lingua sorgente in modo affidabile per il test.',
      titleByLocale: {
        it: 'Technicien Qualité (80-100%)',
      },
      descriptionByLocale: {
        it: 'Posizione tecnica con responsabilita di qualita e supporto operativo. Questa descrizione e italiana e sufficientemente lunga da identificare la lingua sorgente in modo affidabile per il test.',
      },
      slugByLocale: {
        it: 'quality-technician',
      },
    }];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(after[0].titleByLocale.en).toBe('Quality Technician (80-100%)');
    expect(after[0].titleByLocale.fr).toBe('Technicien Qualité (80-100%)');
    expect(after[0].titleByLocale.it).toBe('Quality Technician (80-100%)');
  });

  it('rebuilds federal localized slugs when they still contain the raw German department placeholder', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const jobs = [{
      slug: 'responsabile-sistemi-di-comando-e-informazione-swiss-armed-forces-vtg-rivera',
      title: 'Leiter/-in Führungs- und Informationssysteme',
      company: 'Swiss Armed Forces (VTG)',
      location: 'Rivera',
      description: 'Deutschsprachige Stellenbeschreibung mit ausreichend Inhalt, damit die Quellsprache fuer diesen VTG-Job stabil deutsch bleibt und nur die lokalisierten Slugs repariert werden muessen.',
      titleByLocale: {
        it: 'Responsabile Sistemi di Comando e Informazione',
        en: 'Head of Command and Information Systems',
        de: 'Leiter/-in Führungs- und Informationssysteme',
        fr: "Responsable Systèmes de Commandement et d'Information",
      },
      descriptionByLocale: {
        de: 'Deutschsprachige Stellenbeschreibung mit ausreichend Inhalt, damit die Quellsprache fuer diesen VTG-Job stabil deutsch bleibt und nur die lokalisierten Slugs repariert werden muessen.',
      },
      slugByLocale: {
        it: 'responsabile-sistemi-di-comando-e-informazione-swiss-armed-forces-vtg-rivera',
        en: 'head-of-command-and-information-systems-eidgenossisches-departement-fur-verteidigung-bevolkerungsschutz-und-sport-vbs-rivera',
        de: 'leiter-in-fuhrungs-und-informationssysteme-eidgenossisches-departement-fur-verteidigung-bevolkerungsschutz-und-sport-vbs-rivera',
        fr: 'chef-des-systemes-de-commandement-et-d-information-eidgenossisches-departement-fur-verteidigung-bevolkerungsschutz-und-sport-vbs-rivera',
      },
    }];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    const result = hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(result.changed).toBe(true);
    expect(after[0].slugByLocale.en).toBe('head-of-command-and-information-systems-swiss-armed-forces-vtg-rivera');
    expect(after[0].slugByLocale.de).toBe('leiter-in-fuhrungs-und-informationssysteme-swiss-armed-forces-vtg-rivera');
    expect(after[0].slugByLocale.fr).toBe('responsable-systemes-de-commandement-et-d-information-swiss-armed-forces-vtg-rivera');
    expect(after[0].previousSlugs).toContain('head-of-command-and-information-systems-eidgenossisches-departement-fur-verteidigung-bevolkerungsschutz-und-sport-vbs-rivera');
    expect(after[0].previousSlugs).toContain('leiter-in-fuhrungs-und-informationssysteme-eidgenossisches-departement-fur-verteidigung-bevolkerungsschutz-und-sport-vbs-rivera');
    expect(after[0].previousSlugs).toContain('chef-des-systemes-de-commandement-et-d-information-eidgenossisches-departement-fur-verteidigung-bevolkerungsschutz-und-sport-vbs-rivera');
  });

  it('heuristically repairs italian titles and slugs when german or french source titles leak into locale fields', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const jobs = [
      {
        slug: 'mitarbeiter-in-telemarketing',
        title: 'Mitarbeiter:in Telemarketing',
        company: 'AXA Svizzera',
        location: 'Winterthur',
        description: 'Komm zur AXA. Diese deutschsprachige Beschreibung ist bewusst lang genug, damit die Sprachenerkennung eine deutsche Quelle erkennt und die Heuristik fuer den italienischen Titel aktivieren kann.',
        titleByLocale: {
          de: 'Mitarbeiter:in Telemarketing',
          it: 'Mitarbeiter:in Telemarketing',
        },
        descriptionByLocale: {
          de: 'Komm zur AXA. Diese deutschsprachige Beschreibung ist bewusst lang genug, damit die Sprachenerkennung eine deutsche Quelle erkennt und die Heuristik fuer den italienischen Titel aktivieren kann.',
          it: 'Descrizione italiana gia disponibile per evitare che il test dipenda da una traduzione esterna. Questa frase e abbastanza lunga da mantenere il job stabile durante il repair.',
        },
        slugByLocale: {
          de: 'mitarbeiter-in-telemarketing-axa-svizzera-winterthur',
          it: 'mitarbeiter-in-telemarketing',
        },
      },
      {
        slug: 'vendeuse-vendeur-landi-cdd-d-avril-a-aout-2026-f-h-d-landi-rhone-lavaux-sa-saxon',
        title: "Vendeuse/vendeur LANDI - CDD d'avril à août 2026 (f/h/d)",
        company: 'LANDI Rhône-Lavaux SA',
        location: 'Saxon',
        description: "Description française suffisamment longue pour que la détection de langue identifie correctement une source FR et déclenche la réparation heuristique du titre et du slug italiens sur ce job de vente LANDI.",
        titleByLocale: {
          fr: "Vendeuse/vendeur LANDI - CDD d'avril à août 2026 (f/h/d)",
          it: "Vendeuse/vendeur LANDI - CDD d'avril à août 2026 (f/h/d)",
        },
        descriptionByLocale: {
          fr: "Description française suffisamment longue pour que la détection de langue identifie correctement une source FR et déclenche la réparation heuristique du titre et du slug italiens sur ce job de vente LANDI.",
          it: 'Descrizione italiana gia presente. Serve solo a mantenere il test stabile e ad evitare dipendenze da traduttori esterni durante il repair locale.',
        },
        slugByLocale: {
          fr: 'vendeuse-vendeur-landi-cdd-d-avril-a-aout-2026-f-h-d-landi-rhone-lavaux-sa-saxon',
          it: 'vendeuse-vendeur-landi-cdd-d-avril-a-aout-2026-f-h-d-landi-rhone-lavaux-sa-saxon',
        },
      },
    ];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(after[0].titleByLocale.it).toBe('Collaboratore/trice Telemarketing');
    expect(after[0].slugByLocale.it).toBe('collaboratore-trice-telemarketing-axa-svizzera-winterthur');
    expect(after[0].slug).toBe('collaboratore-trice-telemarketing-axa-svizzera-winterthur');

    expect(after[1].titleByLocale.it).toBe('Venditrice / Venditore LANDI - contratto a termine da aprile ad agosto 2026 (f/m/d)');
    // Gender trigraph is canonicalized to "m-w-d" in the slug to prevent churn
    // when the AI translator emits a different permutation (f/m/d → m/w/d here).
    expect(after[1].slugByLocale.it).toBe('venditrice-venditore-landi-contratto-a-termine-da-aprile-ad-agosto-2026-m-w-d-landi-rhone-lavaux-sa-saxon');
    expect(after[1].slug).toBe('venditrice-venditore-landi-contratto-a-termine-da-aprile-ad-agosto-2026-m-w-d-landi-rhone-lavaux-sa-saxon');
  });

  // Issue 5253: this case used to assert that hardening padded the thin
  // Italian slot to >= 300 characters with the AGIE company paragraph of
  // COMPANY_BOILERPLATE_IT — text the source never published. Hardening now
  // adds nothing, and removes that paragraph (with its "## title / **company**
  // — place" header) from a slot stored before the change.
  it('adds no company paragraph to a thin italian description and removes a stored one', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const thinIt = 'AGIE Charmilles SA cerca Mechanical Simulation Engineer a Losone.';
    const paragraph = getCompanyBoilerplateIT('AGIE Charmilles SA');
    expect(paragraph).toContain('Georg Fischer');
    const base = {
      title: 'Mechanical Simulation Engineer',
      company: 'AGIE Charmilles SA',
      location: 'Losone',
      description: 'Short source description kept on purpose to trigger the thin-description enrichment flow for recurring AGIE crawler outputs.',
      titleByLocale: {
        en: 'Mechanical Simulation Engineer',
        it: 'Ingegnere di simulazione meccanica',
      },
    };
    const jobs = [
      {
        ...base,
        slug: 'mechanical-simulation-engineer-agie-losone',
        url: 'https://example.test/agie/1/',
        descriptionByLocale: { it: thinIt },
        slugByLocale: { it: 'ingegnere-di-simulazione-meccanica-agie-charmilles-sa-losone' },
      },
      {
        ...base,
        slug: 'mechanical-simulation-engineer-agie-losone-2',
        url: 'https://example.test/agie/2/',
        descriptionByLocale: {
          it: `## Ingegnere di simulazione meccanica\n\n**AGIE Charmilles SA** — Losone (TI)\n\n${thinIt}\n\n${paragraph}`,
        },
        slugByLocale: { it: 'ingegnere-di-simulazione-meccanica-agie-charmilles-sa-losone-2' },
      },
    ];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    for (const job of after) {
      expect(job.descriptionByLocale.it).toBe(thinIt);
      expect(job.descriptionByLocale.it).not.toContain('Georg Fischer');
    }
  });

  it('repairs remaining german and french italian slugs from recurring live regressions', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const jobs = [
      {
        slug: 'lehre-als-logistiker-in-efz-distribution-gemischte-zustellung-briefe-und-pakete-post-ch-ag-davos',
        title: 'Lehre als Logistiker:in EFZ Distribution gemischte Zustellung (Briefe und Pakete)',
        company: 'Post CH AG',
        location: 'Davos',
        description: 'Deutschsprachige Lehrstellenbeschreibung mit genügend Inhalt, damit die Heuristik auf der italienischen Seite denselben Job stabil umschreibt und den slug nicht deutsch belässt.',
        titleByLocale: {
          de: 'Lehre als Logistiker:in EFZ Distribution gemischte Zustellung (Briefe und Pakete)',
          it: 'Lehre als Logistiker:in EFZ Distribution gemischte Zustellung (Briefe und Pakete)',
        },
        descriptionByLocale: {
          de: 'Deutschsprachige Lehrstellenbeschreibung mit genügend Inhalt, damit die Heuristik auf der italienischen Seite denselben Job stabil umschreibt und den slug nicht deutsch belässt.',
          it: 'Descrizione italiana minima usata solo per evitare dipendenze esterne durante il repair locale. Il titolo e lo slug devono comunque essere ricostruiti in italiano.',
        },
        slugByLocale: {
          de: 'lehre-als-logistiker-in-efz-distribution-gemischte-zustellung-briefe-und-pakete-post-ch-ag-davos',
          it: 'lehre-als-logistiker-in-efz-distribution-gemischte-zustellung-briefe-und-pakete-post-ch-ag-davos',
        },
      },
      {
        slug: 'gerante-adjointe-gerant-adjoint-h-f-d-volg-anniviers',
        title: 'Gérante adjointe / gérant adjoint (h/f/d)',
        company: 'VOLG',
        location: 'Anniviers',
        description: 'Description française suffisamment longue pour conserver la source et déclencher la réparation heuristique du titre et du slug italiens sur cette offre VOLG.',
        titleByLocale: {
          fr: 'Gérante adjointe / gérant adjoint (h/f/d)',
          it: 'Gérante adjointe / gérant adjoint (h/f/d)',
        },
        descriptionByLocale: {
          fr: 'Description française suffisamment longue pour conserver la source et déclencher la réparation heuristique du titre et du slug italiens sur cette offre VOLG.',
          it: 'Descrizione italiana breve ma sufficiente per mantenere stabile il test mentre titolo e slug vengono corretti in modo locale.',
        },
        slugByLocale: {
          fr: 'gerante-adjointe-gerant-adjoint-h-f-d-volg-anniviers',
          it: 'gerante-adjointe-gerant-adjoint-h-f-d-volg-anniviers',
        },
      },
      {
        slug: 'projektleiter-in-installationen-oder-junior-projektleiter-in-100-elektro-saas-znl-der-tz-stromag-saas-fee',
        title: 'Projektleiter/in Installationen oder Junior Projektleiter/in (100%)',
        company: 'Elektro Saas, ZNL der TZ Stromag',
        location: 'Saas-Fee',
        description: 'Deutschsprachige Stellenbeschreibung mit genug Text, damit der italienische Titel und der italienische slug für diesen Burkhalter-Fall vollständig aus der Heuristik abgeleitet werden können.',
        titleByLocale: {
          de: 'Projektleiter/in Installationen oder Junior Projektleiter/in (100%)',
          it: 'Projektleiter/in Installationen oder Junior Projektleiter/in (100%)',
        },
        descriptionByLocale: {
          de: 'Deutschsprachige Stellenbeschreibung mit genug Text, damit der italienische Titel und der italienische slug für diesen Burkhalter-Fall vollständig aus der Heuristik abgeleitet werden können.',
          it: 'Descrizione italiana di supporto usata per mantenere il test autosufficiente mentre il titolo e lo slug vengono ricostruiti correttamente.',
        },
        slugByLocale: {
          de: 'projektleiter-in-installationen-oder-junior-projektleiter-in-100-elektro-saas-znl-der-tz-stromag-saas-fee',
          it: 'projektleiter-in-installationen-oder-junior-projektleiter-in-100-elektro-saas-znl-der-tz-stromag-saas-fee',
        },
      },
      {
        slug: 'nachwuchskader-verkauf-coop-mezzovico',
        title: 'Nachwuchskader Verkauf',
        company: 'Coop',
        location: 'Mezzovico',
        description: 'Deutschsprachige Coop-Beschreibung mit ausreichend Text, damit die italienische Heuristik auf dem bestehenden Datensatz greift und der slug nicht deutsch bleibt.',
        titleByLocale: {
          de: 'Nachwuchskader Verkauf',
          it: 'Nachwuchskader Verkauf',
        },
        descriptionByLocale: {
          de: 'Deutschsprachige Coop-Beschreibung mit ausreichend Text, damit die italienische Heuristik auf dem bestehenden Datensatz greift und der slug nicht deutsch bleibt.',
          it: 'Descrizione italiana di servizio usata solo per mantenere il test indipendente da traduttori esterni.',
        },
        slugByLocale: {
          de: 'nachwuchskader-verkauf-coop-mezzovico',
          it: 'nachwuchskader-verkauf-coop-mezzovico',
        },
      },
      {
        slug: 'vendeuse-vendeur-f-m-d-volg-vissoie',
        title: 'vendeuse / vendeur (h/f/d)',
        company: 'VOLG',
        location: 'Vissoie',
        description: 'Description française assez longue pour que la réparation heuristique du titre italien soit déclenchée même lorsque le titre contient des espaces autour de la barre.',
        titleByLocale: {
          fr: 'vendeuse / vendeur (h/f/d)',
          it: 'vendeuse / vendeur (f/m/d)',
        },
        descriptionByLocale: {
          fr: 'Description française assez longue pour que la réparation heuristique du titre italien soit déclenchée même lorsque le titre contient des espaces autour de la barre.',
          it: 'Descrizione italiana breve usata solo come appoggio per il test locale.',
        },
        slugByLocale: {
          fr: 'vendeuse-vendeur-h-f-d-volg-vissoie',
          it: 'vendeuse-vendeur-f-m-d-volg-vissoie',
        },
      },
    ];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(after[0].titleByLocale.it).toBe('Apprendistato come impiegata/impiegato in logistica CFC Distribuzione recapito misto (lettere e pacchi)');
    expect(after[0].slugByLocale.it).toBe('apprendistato-come-impiegata-impiegato-in-logistica-cfc-distribuzione-recapito-misto-lettere-e-pacchi-post-ch-ag-davos');
    expect(after[0].slug).toBe('apprendistato-come-impiegata-impiegato-in-logistica-cfc-distribuzione-recapito-misto-lettere-e-pacchi-post-ch-ag-davos');

    expect(after[1].titleByLocale.it).toBe('Vicegerente / Gerente aggiunto/a (f/m/d)');
    // Gender trigraph canonicalized to "m-w-d" in slug (stable across translator runs).
    expect(after[1].slugByLocale.it).toBe('vicegerente-gerente-aggiunto-a-m-w-d-volg-anniviers');
    expect(after[1].slug).toBe('vicegerente-gerente-aggiunto-a-m-w-d-volg-anniviers');

    expect(after[2].titleByLocale.it).toBe('Responsabile di progetto installazioni o Junior responsabile di progetto (100%)');
    expect(after[2].slugByLocale.it).toBe('responsabile-di-progetto-installazioni-o-junior-responsabile-di-progetto-100-elektro-saas-znl-der-tz-stromag-saas-fee');
    expect(after[2].slug).toBe('responsabile-di-progetto-installazioni-o-junior-responsabile-di-progetto-100-elektro-saas-znl-der-tz-stromag-saas-fee');

    expect(after[3].titleByLocale.it).toBe('Responsabile junior vendita');
    expect(after[3].slugByLocale.it).toBe('responsabile-junior-vendita-coop-mezzovico');
    expect(after[3].slug).toBe('responsabile-junior-vendita-coop-mezzovico');

    expect(after[4].titleByLocale.it).toBe('Venditrice / Venditore (f/m/d)');
    // Gender trigraph canonicalized to "m-w-d" in slug (stable across translator runs).
    expect(after[4].slugByLocale.it).toBe('venditrice-venditore-m-w-d-volg-vissoie');
    expect(after[4].slug).toBe('venditrice-venditore-m-w-d-volg-vissoie');
  });

  // Issue 5253: this case also asserted that the thin Italian slot was padded
  // to >= 300 characters with the Ticino Premium Properties paragraph of
  // COMPANY_BOILERPLATE_IT. The localization of the German title and slug
  // stays; the padding is gone, and a stored one is removed.
  it('localizes german real-estate roles for ticino premium properties without padding the italian description', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const thinIt = 'Engel & Völkers cerca una figura commerciale ad Ascona.';
    const paragraph = getCompanyBoilerplateIT('Ticino Premium Properties SA');
    expect(paragraph).toContain('Engel & Völkers attiva nel mercato immobiliare di pregio');
    const deDescription = 'Deutschsprachige Immobilienbeschreibung mit ausreichend Text, damit die italienische Lokalisierung aus der Heuristik erfolgt und gleichzeitig die dünne Beschreibung mit Boilerplate ergänzt wird.';
    const jobs = [false, true].map((stored) => ({
      slug: `engel-volkers-immobilienberater-in-100-ascona-ticino-premium-properties-sa-ascona${stored ? '-2' : ''}`,
      url: `https://example.test/tpp/${stored ? 2 : 1}/`,
      title: 'Engel & Völkers | Immobilienberater/in 100 % | Ascona',
      company: 'Ticino Premium Properties SA',
      location: 'Ascona',
      description: deDescription,
      titleByLocale: {
        de: 'Engel & Völkers | Immobilienberater/in 100 % | Ascona',
        it: 'Engel & Völkers | Immobilienberater/in 100 % | Ascona',
      },
      descriptionByLocale: {
        de: deDescription,
        it: stored
          ? `## Engel & Völkers | Consulente immobiliare 100 % | Ascona\n\n**Ticino Premium Properties SA** — Ascona (TI)\n\n${thinIt}\n\n${paragraph}`
          : thinIt,
      },
      slugByLocale: {
        de: 'engel-volkers-immobilienberater-in-100-ascona-ticino-premium-properties-sa-ascona',
        it: 'engel-volkers-immobilienberater-in-100-ascona-ticino-premium-properties-sa-ascona',
      },
    }));
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    for (const job of after) {
      expect(job.titleByLocale.it).toBe('Engel & Völkers | Consulente immobiliare 100 % | Ascona');
      expect(job.slugByLocale.it).toBe('engel-volkers-consulente-immobiliare-100-ascona-ticino-premium-properties-sa-ascona');
      expect(job.descriptionByLocale.it).toBe(thinIt);
      expect(job.descriptionByLocale.de).toBe(deDescription);
    }
  });

  it('repairs recurring VTG and Hamilton italian slug regressions from localized titles', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-locale-hardening-'));
    const jobsPath = path.join(tempDir, 'jobs.json');
    const jobs = [
      {
        slug: 'lernende-r-strassentransportfachmann-frau-cfc-swiss-armed-forces-vtg-claro-ti',
        title: 'Lernende/-r Strassentransportfachmann/-frau EFZ',
        company: 'Swiss Armed Forces (VTG)',
        location: 'Claro (TI)',
        description: 'Deutschsprachige Stellenbeschreibung mit ausreichend Inhalt, damit die italienische Reparatur fuer diesen VTG-Lehrberuf ohne externe Uebersetzung reproduzierbar getestet werden kann.',
        titleByLocale: {
          de: 'Lernende/-r Strassentransportfachmann/-frau EFZ',
          it: 'Lernende/-r Strassentransportfachmann/-frau CFC',
        },
        descriptionByLocale: {
          de: 'Deutschsprachige Stellenbeschreibung mit ausreichend Inhalt, damit die italienische Reparatur fuer diesen VTG-Lehrberuf ohne externe Uebersetzung reproduzierbar getestet werden kann.',
          it: 'Descrizione italiana di supporto usata solo per mantenere stabile il test locale durante la riparazione del titolo e dello slug.',
        },
        slugByLocale: {
          de: 'lernende-r-strassentransportfachmann-frau-efz-swiss-armed-forces-vtg-claro-ti',
          it: 'lernende-r-strassentransportfachmann-frau-cfc-swiss-armed-forces-vtg-claro-ti',
        },
      },
      {
        slug: 'entwickler-fur-crm-systeme-80-100-m-w-d-hamilton-bonaduz-ag-bonaduz',
        title: 'ICT Developer CRM 80 - 100 % (w/m/d)',
        company: 'Hamilton Bonaduz AG',
        location: 'Bonaduz',
        description: 'Deutschsprachige Hamilton-Beschreibung mit genug Text, damit der Source-Lang deutsch bleibt, waehrend der eigentliche Jobtitel englisch ist und die italienische Reparatur deterministisch erfolgen muss.',
        titleByLocale: {
          en: 'ICT Developer CRM 80 - 100 % (w/m/d)',
          de: 'IKT-Entwickler CRM 80 - 100 % (w/m/d)',
          it: 'Entwickler für CRM-Systeme (80 - 100 %) (m/w/d)',
        },
        descriptionByLocale: {
          de: 'Deutschsprachige Hamilton-Beschreibung mit genug Text, damit der Source-Lang deutsch bleibt, waehrend der eigentliche Jobtitel englisch ist und die italienische Reparatur deterministisch erfolgen muss.',
          it: 'Descrizione italiana di supporto usata solo per mantenere stabile il test locale mentre titolo e slug vengono ricostruiti.',
        },
        slugByLocale: {
          en: 'ict-developer-crm-80-100-w-m-d-hamilton-bonaduz-ag-bonaduz',
          de: 'ikt-entwickler-crm-80-100-w-m-d-hamilton-bonaduz-ag-bonaduz',
          it: 'entwickler-fur-crm-systeme-80-100-m-w-d-hamilton-bonaduz-ag-bonaduz',
        },
      },
    ];
    fs.writeFileSync(jobsPath, `${JSON.stringify(jobs, null, 2)}\n`, 'utf-8');

    hardenJobLocaleFields({ dataJobsPath: jobsPath });
    const after = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(after[0].titleByLocale.it).toBe('Apprendista Specialista in trasporti stradali CFC');
    expect(after[0].slugByLocale.it).toBe('apprendista-specialista-in-trasporti-stradali-cfc-swiss-armed-forces-vtg-claro-ti');
    expect(after[0].slug).toBe('apprendista-specialista-in-trasporti-stradali-cfc-swiss-armed-forces-vtg-claro-ti');

    expect(after[1].titleByLocale.it).toBe('Sviluppatore/trice ICT CRM 80 - 100 % (w/m/d)');
    // Note: gender trigraph is canonicalized to "m-w-d" in the slug even when the
    // title retains the original "(w/m/d)" form. This prevents slug churn when the
    // AI translator swaps between trigraph permutations across runs.
    expect(after[1].slugByLocale.it).toBe('sviluppatore-trice-ict-crm-80-100-m-w-d-hamilton-bonaduz-ag-bonaduz');
    expect(after[1].slug).toBe('sviluppatore-trice-ict-crm-80-100-m-w-d-hamilton-bonaduz-ag-bonaduz');
  });
});

describe('mergePreserveLocaleData URL matching', () => {
  it('matches URLs with &amp; vs & encoding differences', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

    const existing = [{
      url: 'https://careers.orior.ch/job/Stabio-Buyer-ingredienti-&-trade%2C-100-TI/1375846633/',
      title: 'Buyer ingredienti & trade, 100%',
      titleByLocale: {
        it: 'Ingredienti d\'acquisto e commercio, 100%',
        en: 'Buyer ingredienti & trade, 100%',
        de: 'Einkäufer Zutaten & Handel, 100%',
        fr: 'Acheteur Ingrédients & Commerce, 100%',
      },
      slugByLocale: {
        it: 'buyer-ingredienti-trade-100-rapelli-stabio',
        en: 'buyer-ingredienti-trade-100-rapelli-stabio',
        de: 'einkaufer-zutaten-handel-100-rapelli-stabio',
        fr: 'acheteur-ingredients-commerce-100-rapelli-stabio',
      },
    }];

    const fresh = [{
      url: 'https://careers.orior.ch/job/Stabio-Buyer-ingredienti-&amp;-trade%2C-100-TI/1375846633/',
      title: 'Buyer ingredienti & trade, 100%',
      titleByLocale: { it: 'Buyer ingredienti & trade, 100%' },
      slugByLocale: { it: 'buyer-ingredienti-trade-100-rapelli-stabio' },
    }];

    const merged = mergePreserveLocaleData(existing, fresh);
    expect(merged).toHaveLength(1);
    // DE/FR translations must be preserved from existing
    expect(merged[0].titleByLocale.de).toBe('Einkäufer Zutaten & Handel, 100%');
    expect(merged[0].titleByLocale.fr).toBe('Acheteur Ingrédients & Commerce, 100%');
    expect(merged[0].slugByLocale.de).toBe('einkaufer-zutaten-handel-100-rapelli-stabio');
    expect(merged[0].slugByLocale.fr).toBe('acheteur-ingredients-commerce-100-rapelli-stabio');
  });

  it('preserves translations when fresh job only has source locale', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

    const existing = [{
      url: 'https://example.com/job/123',
      title: 'Product Manager',
      titleByLocale: {
        it: 'Responsabile del prodotto',
        en: 'Product Manager',
        de: 'Produktmanager',
        fr: 'Chef de produit',
      },
      slugByLocale: {
        it: 'responsabile-del-prodotto-example-zurich',
        en: 'product-manager-example-zurich',
        de: 'produktmanager-example-zurich',
        fr: 'chef-de-produit-example-zurich',
      },
    }];

    const fresh = [{
      url: 'https://example.com/job/123',
      title: 'Product Manager',
      titleByLocale: { it: 'Product Manager' },
      slugByLocale: { it: 'product-manager-example-zurich' },
    }];

    const merged = mergePreserveLocaleData(existing, fresh);
    expect(merged).toHaveLength(1);
    expect(merged[0].titleByLocale.de).toBe('Produktmanager');
    expect(merged[0].titleByLocale.fr).toBe('Chef de produit');
    expect(merged[0].slugByLocale.de).toBe('produktmanager-example-zurich');
    expect(merged[0].slugByLocale.fr).toBe('chef-de-produit-example-zurich');
  });

  it('skips the bridge for a colliding (non-injective) matchKey instead of cross-contaminating', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

    // Two distinct postings that collapse to the same slug bridge key (the
    // Geberit `…-geberit-ch` + `…-geberit-ch-2` collision pair). Each fresh job
    // emits the RAW slug (no `-2` suffix) → identical matchKey. Binding both to
    // one old record would duplicate `old.id` and cross-contaminate previousSlugs
    // / translations onto the wrong job. The guard must let them re-index fresh.
    const existing = [
      {
        id: 'geberit-OLD-A',
        slug: 'talent-for-sales-management-a-100-geberit-ch',
        url: 'https://jobs.geberit.com/job/X/1363323000/',
        title: 'Talent for Sales Management a 100%',
        previousSlugs: ['old-bridge-a'],
        titleByLocale: { it: 'Talento Vendite A', de: 'Verkaufstalent A' },
      },
      {
        id: 'geberit-OLD-B',
        slug: 'talent-for-sales-management-a-100-geberit-ch-2',
        url: 'https://jobs.geberit.com/job/Y/1363323999/',
        title: 'Talent for Sales Management a 100%',
        previousSlugs: ['old-bridge-b'],
        titleByLocale: { it: 'Talento Vendite B', de: 'Verkaufstalent B' },
      },
    ];

    const fresh = [
      {
        id: 'geberit-1799',
        slug: 'talent-for-sales-management-a-100-geberit-ch',
        url: 'https://jobs.geberit.com/job-invite/1799/',
        title: 'Talent for Sales Management a 100%',
        titleByLocale: { de: 'Verkaufstalent A' },
        sourceLang: 'de',
      },
      {
        id: 'geberit-1800',
        slug: 'talent-for-sales-management-a-100-geberit-ch',
        url: 'https://jobs.geberit.com/job-invite/1800/',
        title: 'Talent for Sales Management a 100%',
        titleByLocale: { de: 'Verkaufstalent B' },
        sourceLang: 'de',
      },
    ];

    const matchKey = (job: { slug?: string }) =>
      String(job?.slug || '').trim().toLowerCase();
    const merged = mergePreserveLocaleData(existing, fresh, { matchKey });

    // Both fresh kept with their own distinct ids — no inheritance from a single
    // old, no duplicate id, no cross-contaminated previousSlugs. `geberit-OLD-B`
    // has its own unique (non-colliding) key and no fresh job matched it this
    // run, so the grace-period guard retains it as-is (own previousSlugs are
    // fine here — that's B's own history, not contamination from A).
    expect(merged).toHaveLength(3);
    const freshJobs = merged.filter((j) => j.id !== 'geberit-OLD-B');
    const ids = freshJobs.map((j) => j.id).sort();
    expect(ids).toEqual(['geberit-1799', 'geberit-1800']);
    expect(new Set(ids).size).toBe(2);
    for (const job of freshJobs) {
      expect(job.previousSlugs ?? []).not.toContain('old-bridge-a');
      expect(job.previousSlugs ?? []).not.toContain('old-bridge-b');
    }

    const retainedB = merged.find((j) => j.id === 'geberit-OLD-B');
    expect(retainedB).toBeDefined();
    expect(retainedB.previousSlugs).toEqual(['old-bridge-b']);
    expect(retainedB.crawlerMissStreak).toBe(1);
  });

  it('preserves Sigma job history through renames without mixing distinct requisitions', () => {
    const ids = ['1010222-433-35', '1010222-345-58', '1010222-346-58'];
    const roles = ['Comptable', 'Architecte', 'Electricien'];
    const existing = ids.map((id, i) => ({
      id: `stored-${id}`,
      url: `https://sigma.tech/offres-d-emploi/ancien-${roles[i]}/${id}/`,
      slug: `ancien-${id}`,
      title: roles[i],
      sourceLang: 'fr',
      titleByLocale: { fr: roles[i], en: `Translated ${roles[i]}` },
      previousSlugs: [`archive-${id}`],
    }));
    const fresh = ids.map((id, i) => ({
      id: `fresh-${id}`,
      url: `https://sigma.tech/offres-d-emploi/nouveau-${roles[i]}/${id}/`,
      slug: `nouveau-${id}`,
      title: roles[i],
      sourceLang: 'fr',
      titleByLocale: { fr: roles[i] },
    })).reverse();

    const merged = mergePreserveLocaleData(existing, fresh, { retainMissingJobs: false });
    expect(merged).toHaveLength(ids.length);
    expect(merged.map((job) => ({
      id: job.id,
      title: job.titleByLocale.en,
      history: job.previousSlugs.filter((slug) => slug.startsWith('archive-')),
    }))).toEqual(ids.map((id, i) => ({
      id: `stored-${id}`,
      title: `Translated ${roles[i]}`,
      history: [`archive-${id}`],
    })).reverse());
  });

  it('keeps ETA requisition continuity for a wording rewrite with meaningful title overlap', () => {
    const url = 'https://www.eta.ch/en/jobs-careers/vacancies/detail/3770';
    const existing = [{
      id: 'eta-old',
      url,
      slug: 'polymechaniker-in-produktion-eta',
      title: 'Polymechaniker in Produktion',
      sourceLang: 'de',
      previousSlugs: ['polymechaniker-old'],
      titleByLocale: { de: 'Polymechaniker in Produktion' },
    }];
    const fresh = [{
      id: 'eta-fresh',
      url,
      slug: 'polymechaniker-production-specialist-eta',
      title: 'Polymechaniker Production Specialist',
      sourceLang: 'de',
      titleByLocale: { de: 'Polymechaniker Production Specialist' },
    }];

    const [merged] = mergePreserveLocaleData(existing, fresh, { retainMissingJobs: false });
    expect(merged.id).toBe('eta-old');
    expect(merged.title).toBe('Polymechaniker Production Specialist');
    expect(merged.previousSlugs).toContain('polymechaniker-old');
  });

  it('does not inherit from a recycled ETA role when old and fresh records share one requisition', () => {
    const url = 'https://www.eta.ch/en/jobs-careers/vacancies/detail/3770';
    const existing = [{
      id: 'eta-poly-old',
      url,
      slug: 'polymechaniker-in-produktion-eta',
      title: 'Polymechaniker in Produktion',
      sourceLang: 'de',
      previousSlugs: ['polymechaniker-old'],
      titleByLocale: { de: 'Polymechaniker in Produktion', en: 'Polymechaniker' },
    }];
    const fresh = [{
      id: 'eta-qa-fresh',
      url,
      slug: 'responsabile-qualitaetssicherung-eta',
      title: 'Responsabile Qualitätssicherung',
      sourceLang: 'de',
      titleByLocale: { de: 'Responsabile Qualitätssicherung' },
    }];

    const merged = mergePreserveLocaleData(existing, fresh, { retainMissingJobs: false });
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('eta-qa-fresh');
    expect(merged[0].titleByLocale?.en).toBeUndefined();
    expect(merged[0].previousSlugs || []).not.toContain('polymechaniker-old');
  });
});

describe('EOC Umantis source continuity across vacancy-ID rotation', () => {
  const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
  let previousRegistryOverride;

  beforeEach(() => {
    previousRegistryOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ft-eoc-continuity-registry-')),
      'slug-registry.json',
    );
  });

  afterEach(() => {
    if (previousRegistryOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    else process.env.SLUG_REGISTRY_PATH_OVERRIDE = previousRegistryOverride;
  });

  const baseJob = (overrides: Record<string, unknown> = {}) => ({
    title: 'Medico Perito SAM con specializzazione in medicina interna generale',
    company: 'EOC – Ente Ospedaliero Cantonale',
    companyKey: 'eoc-ente-ospedaliero-cantonale',
    location: 'Bellinzona',
    canton: 'TI',
    slug: 'medico-perito-sam-con-specializzazione-in-medicina-interna-generale-eoc-ente-ospedaliero-cantonale-bellinzona',
    slugByLocale: {
      it: 'medico-perito-sam-con-specializzazione-in-medicina-interna-generale-eoc-ente-ospedaliero-cantonale-bellinzona',
    },
    description: 'D'.repeat(140),
    sourceLang: 'it',
    ...overrides,
  });

  it('carries id, firstSeenAt, and URL lineage across a rotated vacancy number', () => {
    const oldIdentity = 'url:https://recruitingapp-2761.umantis.com/vacancies/2670/description/4';
    const existing = [baseJob({
      id: 'eoc-old-id',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2670/Description/4',
      sourceIdentity: oldIdentity,
      firstSeenAt: '2026-05-26T22:48:33.043Z',
    })];
    const fresh = [baseJob({
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2696/Description/4',
      firstSeenAt: '2026-09-23T23:53:42.243Z',
    })];

    const result = mergeAndDeduplicate(existing, fresh, cfg, { continuityKey: eocContinuityKey });

    expect(result.merged).toHaveLength(1);
    expect(result.merged[0]).toMatchObject({
      id: 'eoc-old-id',
      url: fresh[0].url,
      firstSeenAt: '2026-05-26T22:48:33.043Z',
      sourceIdentity: 'url:https://recruitingapp-2761.umantis.com/vacancies/2696/description/4',
    });
    expect(result.merged[0].sourceIdentityHistory).toContainEqual({
      sourceIdentity: oldIdentity,
      firstSeenAt: '2026-05-26T22:48:33.043Z',
      title: existing[0].title,
    });
  });

  it('requires both the EOC company key and the EOC Umantis host', () => {
    const existing = [baseJob({
      id: 'eoc-old-id',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2670/Description/4',
      firstSeenAt: '2026-05-26T22:48:33.043Z',
    })];

    const otherHost = [baseJob({
      url: 'https://jobs.example.test/Vacancies/2696/Description/4',
      firstSeenAt: '2026-09-23T23:53:42.243Z',
    })];
    const otherCompany = [baseJob({
      companyKey: 'other-company',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2696/Description/4',
      firstSeenAt: '2026-09-23T23:53:42.243Z',
    })];

    expect(mergeAndDeduplicate(existing, otherHost, cfg, { continuityKey: eocContinuityKey }).merged)
      .toHaveLength(2);
    expect(mergeAndDeduplicate(existing, otherCompany, cfg, { continuityKey: eocContinuityKey }).merged)
      .toHaveLength(2);
  });

  it('does not bridge a same-title record whose location differs', () => {
    const existing = [baseJob({
      id: 'eoc-bellinzona',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2670/Description/4',
      firstSeenAt: '2026-05-26T22:48:33.043Z',
    })];
    const fresh = [baseJob({
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2696/Description/4',
      location: 'Lugano',
      firstSeenAt: '2026-09-23T23:53:42.243Z',
    })];

    const result = mergeAndDeduplicate(existing, fresh, cfg, { continuityKey: eocContinuityKey });

    expect(result.merged).toHaveLength(2);
    expect(result.merged.some((job) => job.id === 'eoc-bellinzona')).toBe(true);
    expect(result.merged.some((job) => job.url === fresh[0].url && job.id !== 'eoc-bellinzona')).toBe(true);
  });

  it('does not bridge when the semantic key is non-injective', () => {
    const existing = [
      baseJob({
        id: 'eoc-old-a',
        url: 'https://recruitingapp-2761.umantis.com/Vacancies/2670/Description/4',
        firstSeenAt: '2026-05-26T22:48:33.043Z',
      }),
      baseJob({
        id: 'eoc-old-b',
        url: 'https://recruitingapp-2761.umantis.com/Vacancies/2671/Description/4',
        firstSeenAt: '2026-05-27T22:48:33.043Z',
      }),
    ];
    const fresh = [baseJob({
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2696/Description/4',
      firstSeenAt: '2026-09-23T23:53:42.243Z',
    })];

    const result = mergeAndDeduplicate(existing, fresh, cfg, { continuityKey: eocContinuityKey });

    expect(result.merged).toHaveLength(3);
    expect(result.merged.some((job) => job.id === 'eoc-old-a')).toBe(true);
    expect(result.merged.some((job) => job.id === 'eoc-old-b')).toBe(true);
    expect(result.merged.some((job) => job.url === fresh[0].url && !['eoc-old-a', 'eoc-old-b'].includes(job.id))).toBe(true);
  });
});

describe('mergeLocaleTextMap / mergePreserveLocaleData — source-locale drift guard (#4569)', () => {
  it('mergeLocaleTextMap drops non-source-locale translations when the source text is unrelated', () => {
    // Reproduces the EOC/Umantis bug: a vacancy URL got reused for a totally
    // different posting. Old (source=it) is a Physiotherapist job; fresh
    // (same matched key) is a Cook job. The non-source locales must NOT
    // silently inherit the old (now-wrong) Physiotherapist translations.
    const old = {
      it: 'Fisioterapista dipl. SSS 40%',
      en: 'Dipl. Physiotherapist FH 40% (m/f/d)',
      de: 'Dipl. Physiotherapeut FH 40% (m/w/d)',
      fr: 'Dipl. Physiothérapeute FH 40% (m/f/d)',
    };
    const fresh = { it: 'Cuoco/a e/o Cuoco/a in dietetica' };

    const merged = mergeLocaleTextMap(old, fresh, 3, 'it');
    expect(merged.it).toBe('Cuoco/a e/o Cuoco/a in dietetica');
    expect(merged.en).toBeUndefined();
    expect(merged.de).toBeUndefined();
    expect(merged.fr).toBeUndefined();
  });

  // Staffing agencies (sta.jobs, Stellentreff, Stellenpartner) serve the same
  // paragraphs in a different order on every visit. The drift guard compared
  // only the first 140 slug characters, so the reorder looked like a different
  // job and the translations were dropped (2026-10-13, group-10 crawl: 596 of
  // 773 reordered Stellentreff descriptions).
  const AGENCY_PARAGRAPHS = [
    'Die Arbeit umfasst das Bedienen und Überwachen von Maschinen in einem modernen Hobelwerk.',
    'Es erwartet dich ein kollegiales Umfeld mit langfristiger Perspektive und fairen Arbeitszeiten.',
    'Tätigkeiten\n- Plattenzuschnitte an der Plattensäge herstellen\n- Bauteile aus Brandschutzmaterial anfertigen',
    'Profil\n- Abgeschlossene Lehre als Zimmermann EFZ\n- Führerausweis Kategorie B von Vorteil',
  ];

  it('mergeLocaleTextMap keeps translations when a long description only changes paragraph order', () => {
    const before = AGENCY_PARAGRAPHS.join('\n');
    const reordered = [AGENCY_PARAGRAPHS[2], AGENCY_PARAGRAPHS[0], AGENCY_PARAGRAPHS[3], AGENCY_PARAGRAPHS[1]].join('\n');
    const old = {
      de: before,
      it: 'Il lavoro comprende la conduzione e la sorveglianza di macchine in una moderna piallatrice. '.repeat(3),
      en: 'The work includes operating and monitoring machines in a modern planing mill. '.repeat(3),
      fr: 'Le travail comprend la conduite et la surveillance de machines dans une raboterie moderne. '.repeat(3),
    };
    const merged = mergeLocaleTextMap(old, { de: reordered }, 30, 'de');
    expect(merged.de).toBe(reordered);
    expect(merged.it).toBe(old.it.trim());
    expect(merged.en).toBe(old.en.trim());
    expect(merged.fr).toBe(old.fr.trim());
  });

  it('mergeLocaleTextMap still drops translations when a long description is a different posting', () => {
    const old = {
      de: AGENCY_PARAGRAPHS.join('\n'),
      it: 'Il lavoro comprende la conduzione e la sorveglianza di macchine in una moderna piallatrice. '.repeat(3),
    };
    const other = [
      'Als Pflegefachperson HF betreust du Patientinnen und Patienten auf der chirurgischen Station.',
      'Du arbeitest im Schichtbetrieb mit einem interdisziplinären Team aus Ärzten und Therapeuten.',
      'Voraussetzung ist ein Diplom in Pflege sowie Freude an der Arbeit mit Menschen jeden Alters.',
    ].join('\n');
    const merged = mergeLocaleTextMap(old, { de: other }, 30, 'de');
    expect(merged.de).toBe(other);
    expect(merged.it).toBeUndefined();
  });

  it('mergeLocaleTextMap still preserves translations for ordinary wording edits to the same job', () => {
    const old = {
      it: 'Impiegato/a di commercio per la Ricerca 80-100%',
      en: 'Commercial Employee for Research 80-100%',
      de: 'Kaufmann/-frau für Forschung 80-100%',
      fr: 'Employé(e) de commerce pour la Recherche 80-100%',
    };
    // Minor rewording of the same posting (still clearly the same role).
    const fresh = { it: 'Impiegato/a di commercio di ricerca 80-100%' };

    const merged = mergeLocaleTextMap(old, fresh, 3, 'it');
    expect(merged.it).toBe('Impiegato/a di commercio di ricerca 80-100%');
    expect(merged.en).toBe('Commercial Employee for Research 80-100%');
    expect(merged.de).toBe('Kaufmann/-frau für Forschung 80-100%');
    expect(merged.fr).toBe('Employé(e) de commerce pour la Recherche 80-100%');
  });

  it('mergePreserveLocaleData end-to-end: reused vacancy URL does not contaminate the new posting and flags retranslation', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

    const existing = [{
      id: 'eoc-old-id',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/1950/Description/4',
      title: 'Fisioterapista dipl. SSS 40%',
      sourceLang: 'it',
      titleByLocale: {
        it: 'Fisioterapista dipl. SSS 40%',
        en: 'Dipl. Physiotherapist FH 40% (m/f/d)',
        de: 'Dipl. Physiotherapeut FH 40% (m/w/d)',
        fr: 'Dipl. Physiothérapeute FH 40% (m/f/d)',
      },
    }];

    const fresh = [{
      id: 'eoc-fresh-id',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/1950/Description/4',
      title: 'Cuoco/a e/o Cuoco/a in dietetica',
      sourceLang: 'it',
      titleByLocale: { it: 'Cuoco/a e/o Cuoco/a in dietetica' },
    }];

    const merged = mergePreserveLocaleData(existing, fresh);
    expect(merged).toHaveLength(1);
    const job = merged[0];
    expect(job.titleByLocale.it).toBe('Cuoco/a e/o Cuoco/a in dietetica');
    // Must NOT carry over the unrelated Physiotherapist translations — left
    // empty (undefined) rather than contaminated, ready for retranslation.
    expect(job.titleByLocale.en || '').not.toMatch(/Physiotherapist/);
    expect(job.titleByLocale.de || '').not.toMatch(/Physiotherapeut/);
    expect(job.titleByLocale.fr || '').not.toMatch(/Physiothérapeute/);
    // Flagged so the AI/local-MT pipeline (re)populates en/de/fr against the
    // new source text instead of leaving them empty indefinitely.
    expect(job.needsRetranslation).toBe(true);
  });
});

describe('mergePreserveLocaleData grace-period retention (silent job loss guard)', () => {
  it('retains a job missing from a single run instead of dropping it immediately', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

    const existing = [
      { id: 'still-open', url: 'https://example.com/job/still-open', title: 'Still Open Role' },
      { id: 'shows-up', url: 'https://example.com/job/shows-up', title: 'Shows Up Role' },
    ];
    // Simulates a pagination fail-soft: only job "shows-up" was captured on
    // this run; "still-open" is genuinely still live but got missed.
    const fresh = [
      { url: 'https://example.com/job/shows-up', title: 'Shows Up Role' },
    ];

    const merged = mergePreserveLocaleData(existing, fresh);
    expect(merged).toHaveLength(2);
    const retained = merged.find((j) => j.id === 'still-open');
    expect(retained).toBeDefined();
    expect(retained.crawlerMissStreak).toBe(1);
  });

  it('drops a job only after it has been missing for more consecutive successful crawls than the grace period allows', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

    // A successful crawl that lists another job but not this one is the
    // ordinary non-empty path that may charge a miss.
    const otherJob = { url: 'https://example.com/job/other', title: 'Other Role' };
    let dataset = [
      { id: 'flaky-source', url: 'https://example.com/job/flaky-source', title: 'Flaky Source Role' },
    ];

    const t0 = Date.parse('2026-12-10T21:00:00Z');
    const hours = (n: number) => n * 3_600_000;

    // Successful crawl 1: not listed (miss streak 1) — retained, the grace period.
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 });
    expect(dataset.find((j) => j.id === 'flaky-source')?.crawlerMissStreak).toBe(CRAWLER_GRACE_PERIOD_MAX_MISSES);
    expect(CRAWLER_GRACE_PERIOD_MAX_MISSES).toBe(1);

    // Successful crawl 2, 24 h later (one wave a day): not listed again — the
    // grace period is exhausted and the job is dropped (flows into
    // computeCrawlDiff's removedJobs / archive path from here).
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 + hours(24) });
    expect(dataset.find((j) => j.id === 'flaky-source')).toBeUndefined();
  });

  it('two successful crawls 12 h apart (two waves a day) do NOT retire a job; the crawl 24 h after the first does', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const hours = (n: number) => n * 3_600_000;
    const t0 = Date.parse('2026-12-10T09:00:00Z');
    const otherJob = { url: 'https://example.com/job/other', title: 'Other Role' };
    let dataset: Array<Record<string, unknown>> = [
      { id: 'vanished', url: 'https://example.com/job/vanished', title: 'Vanished Role' },
    ];
    const stateOf = () => dataset.find((j) => j.id === 'vanished');

    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 });
    expect(stateOf()?.crawlerMissStreak).toBe(1);
    const chargedAt = stateOf()?.crawlerMissAt;
    expect(chargedAt).toBe(new Date(t0).toISOString());

    // 12 h later: kept, streak and charge time untouched.
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 + hours(12) });
    expect(stateOf()?.crawlerMissStreak).toBe(1);
    expect(stateOf()?.crawlerMissAt).toBe(chargedAt);

    // 19 h after the charged miss: still inside the minimum interval.
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 + hours(19) });
    expect(stateOf()).toBeDefined();

    // 24 h after the first miss: retired.
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 + hours(24) });
    expect(stateOf()).toBeUndefined();
  });

  it('a row whose streak predates crawlerMissAt restarts the interval instead of being retired early', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const hours = (n: number) => n * 3_600_000;
    const t0 = Date.parse('2026-12-10T21:00:00Z');
    const otherJob = { url: 'https://example.com/job/other', title: 'Other Role' };
    let dataset: Array<Record<string, unknown>> = [
      { id: 'legacy', url: 'https://example.com/job/legacy', title: 'Legacy Role', crawlerMissStreak: 1 },
    ];
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 });
    expect(dataset.find((j) => j.id === 'legacy')).toMatchObject({
      crawlerMissStreak: 1,
      crawlerMissAt: new Date(t0).toISOString(),
    });
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 + hours(12) });
    expect(dataset.find((j) => j.id === 'legacy')).toBeDefined();
    dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 + hours(24) });
    expect(dataset.find((j) => j.id === 'legacy')).toBeUndefined();
  });

  it('resets the miss streak once the job is captured again by a later run', async () => {
    const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

    let dataset = [
      { id: 'intermittent', url: 'https://example.com/job/intermittent', title: 'Intermittent Role' },
    ];

    const otherJob = { url: 'https://example.com/job/other', title: 'Other Role' };

    // Missed once.
    dataset = mergePreserveLocaleData(dataset, [otherJob]);
    expect(dataset.find((j) => j.id === 'intermittent')?.crawlerMissStreak).toBe(1);

    // Reappears — miss streak must clear, not keep climbing toward the drop threshold.
    dataset = mergePreserveLocaleData(dataset, [
      { url: 'https://example.com/job/intermittent', title: 'Intermittent Role' },
    ]);
    const reappeared = dataset.find((j) => j.id === 'intermittent');
    expect(reappeared).toBeDefined();
    expect(reappeared).not.toHaveProperty('crawlerMissStreak');
    expect(reappeared).not.toHaveProperty('crawlerMissAt');

    // Missed again after reappearing — streak restarts from 1, not from where it left off.
    dataset = mergePreserveLocaleData(dataset, [otherJob]);
    expect(dataset.find((j) => j.id === 'intermittent')?.crawlerMissStreak).toBe(1);
  });

  describe('a failed or empty crawl never counts as a missed observation', () => {
    const otherJob = { url: 'https://example.com/job/other', title: 'Other Role' };
    const stored = (over: Record<string, unknown> = {}) => ({
      id: 'stored-role',
      url: 'https://example.com/job/stored-role',
      title: 'Stored Role',
      ...over,
    });

    it('keeps the streak untouched for an empty batch (transport failure, timeout, block, empty parse)', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      // No prior streak: no streak is created.
      const clean = mergePreserveLocaleData([stored()], []);
      expect(clean).toHaveLength(1);
      expect(clean[0]).not.toHaveProperty('crawlerMissStreak');

      // A job already at the ceiling is neither dropped nor advanced by a run
      // that observed nothing, however many such runs happen in a row.
      let dataset = [stored({ crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES })];
      for (let run = 0; run < 5; run += 1) dataset = mergePreserveLocaleData(dataset, []);
      expect(dataset).toHaveLength(1);
      expect(dataset[0].crawlerMissStreak).toBe(CRAWLER_GRACE_PERIOD_MAX_MISSES);
    });

    it('uses the existing miss grace for an explicit source-proven empty census', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');
      const t0 = Date.parse('2026-12-10T21:00:00Z');
      const day = 24 * 3_600_000;
      const existing = [stored()];

      const firstZero = mergePreserveLocaleData(existing, [], {
        sourceProvenEmptySnapshot: true,
        nowMs: t0,
      });
      expect(firstZero).toHaveLength(1);
      expect(firstZero[0]).toMatchObject({
        id: 'stored-role',
        crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES,
        crawlerMissAt: new Date(t0).toISOString(),
      });

      const nextZeroAfterGrace = mergePreserveLocaleData(firstZero, [], {
        sourceProvenEmptySnapshot: true,
        nowMs: t0 + day,
      });
      expect(nextZeroAfterGrace).toHaveLength(0);
    });

    it.each([
      'anti_bot_block',
      'selector_miss',
      'connection_error',
      'exhausted_retry',
      'robots_disallowed',
      'feed_endpoint_unavailable',
    ])('keeps the streak untouched for a partial batch that reports %s', async (fetchOutcome) => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      const noStreak = mergePreserveLocaleData([stored()], [otherJob], { fetchOutcome });
      const kept = noStreak.find((j) => j.id === 'stored-role');
      expect(kept).toBeDefined();
      expect(kept).not.toHaveProperty('crawlerMissStreak');

      const atCeiling = mergePreserveLocaleData(
        [stored({ crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES })],
        [otherJob],
        { fetchOutcome },
      );
      expect(atCeiling.find((j) => j.id === 'stored-role')?.crawlerMissStreak).toBe(CRAWLER_GRACE_PERIOD_MAX_MISSES);
    });

    it('keeps the streak untouched when the run counted failed requests', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      const merged = mergePreserveLocaleData(
        [stored({ crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES })],
        [otherJob],
        { fetchFailureCount: 3 },
      );
      expect(merged.find((j) => j.id === 'stored-role')?.crawlerMissStreak).toBe(CRAWLER_GRACE_PERIOD_MAX_MISSES);
    });

    it('fails closed on an outcome outside the vocabulary', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      const merged = mergePreserveLocaleData(
        [stored({ crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES })],
        [otherJob],
        { fetchOutcome: 'selector-miss' },
      );
      expect(merged.find((j) => j.id === 'stored-role')?.crawlerMissStreak).toBe(CRAWLER_GRACE_PERIOD_MAX_MISSES);
    });

    it('still counts a miss for a successful crawl that lists other jobs but not this one', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      const t0 = Date.parse('2026-12-10T21:00:00Z');
      for (const opts of [{}, { fetchOutcome: 'ok' }, { fetchOutcome: null }, { fetchFailureCount: 0 }]) {
        const first = mergePreserveLocaleData([stored()], [otherJob], { ...opts, nowMs: t0 });
        expect(first.find((j) => j.id === 'stored-role')?.crawlerMissStreak).toBe(1);
        const second = mergePreserveLocaleData(first, [otherJob], { ...opts, nowMs: t0 + 24 * 3_600_000 });
        expect(second.find((j) => j.id === 'stored-role')).toBeUndefined();
      }
    });

    it('a failed crawl in between does not reset or advance a streak: only successful crawls move it', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      const t0 = Date.parse('2026-12-10T21:00:00Z');
      const day = 24 * 3_600_000;
      let dataset = mergePreserveLocaleData([stored()], [otherJob], { nowMs: t0 });
      expect(dataset.find((j) => j.id === 'stored-role')?.crawlerMissStreak).toBe(1);
      dataset = mergePreserveLocaleData(dataset, [], { nowMs: t0 + day });
      dataset = mergePreserveLocaleData(dataset, [otherJob], { fetchOutcome: 'connection_error', nowMs: t0 + 2 * day });
      expect(dataset.find((j) => j.id === 'stored-role')?.crawlerMissStreak).toBe(1);
      // The next successful crawl that still does not list it retires it.
      dataset = mergePreserveLocaleData(dataset, [otherJob], { nowMs: t0 + 3 * day });
      expect(dataset.find((j) => j.id === 'stored-role')).toBeUndefined();
    });

    it('an authoritative snapshot still retires immediately, with or without a failure report', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      const merged = mergePreserveLocaleData([stored()], [otherJob], { retainMissingJobs: false });
      expect(merged.find((j) => j.id === 'stored-role')).toBeUndefined();
    });

    it('the 60-day crawledAt retirement still applies to a run that observed nothing', async () => {
      const { mergePreserveLocaleData } = await import('../scripts/lib/dedicated-crawler-common.mjs');

      const old = stored({ crawledAt: daysAgoIso(ACTIVE_JOB_RETIREMENT_DAYS + 1) });
      expect(mergePreserveLocaleData([old], [])).toHaveLength(0);
    });
  });

  it('retires a fixture whose crawledAt is 61 days old even on the first miss', () => {
    const stale = {
      id: 'eoc-uilr3r',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/1950/Description/4',
      title: 'Stale EOC role',
      crawledAt: daysAgoIso(ACTIVE_JOB_RETIREMENT_DAYS + 1),
    };
    const fresh = {
      id: 'still-live',
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/1951/Description/4',
      title: 'Live EOC role',
      crawledAt: daysAgoIso(1),
    };
    expect(isActiveJobPastRetirement(stale)).toBe(true);
    expect(isActiveJobPastRetirement(fresh)).toBe(false);

    const merged = mergePreserveLocaleData([stale, fresh], [fresh]);
    expect(merged.map((job) => job.id)).toEqual(['still-live']);
  });
});

describe('mergeAndDeduplicate — crawledAt older than 60 days leaves the active slice', () => {
  const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
  let registryOverridePath: string;
  let prevOverride: string | undefined;

  beforeEach(() => {
    prevOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    registryOverridePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-slug-registry-')), 'slug-registry.json');
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryOverridePath;
  });

  afterEach(() => {
    if (prevOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    else process.env.SLUG_REGISTRY_PATH_OVERRIDE = prevOverride;
  });

  const baseJob = (over: Record<string, unknown> = {}) => ({
    id: 'jysk-6h1xzk',
    title: 'Verkäufer/in',
    company: 'JYSK',
    location: 'Lugano, Ticino',
    url: 'https://jobs.de.jysk.ch/offene-stellen/stale-role',
    description: 'D'.repeat(60),
    slug: 'verkaeuferin-jysk-lugano',
    ...over,
  });

  it('excludes an unmatched existing job whose crawledAt is 61 days old', () => {
    const stale = baseJob({ crawledAt: daysAgoIso(ACTIVE_JOB_RETIREMENT_DAYS + 1) });
    expect(isActiveJobPastRetirement(stale)).toBe(true);
    const { merged } = mergeAndDeduplicate([stale], [], cfg);
    expect(merged).toHaveLength(0);
  });

  it('keeps an unmatched existing job whose crawledAt is 59 days old', () => {
    const recent = baseJob({ crawledAt: daysAgoIso(ACTIVE_JOB_RETIREMENT_DAYS - 1) });
    expect(isActiveJobPastRetirement(recent)).toBe(false);
    const { merged } = mergeAndDeduplicate([recent], [], cfg);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('jysk-6h1xzk');
  });

  it('keeps distinct ETA roles separate when the collision spans existing and incoming jobs', () => {
    const url = 'https://www.eta.ch/en/jobs-careers/vacancies/detail/3770';
    const existing = baseJob({
      id: 'eta-poly-old',
      url,
      slug: 'polymechaniker-in-produktion-eta',
      title: 'Polymechaniker in Produktion',
      sourceLang: 'de',
      titleByLocale: { de: 'Polymechaniker in Produktion', en: 'Polymechaniker' },
      previousSlugs: ['polymechaniker-old'],
    });
    const incoming = baseJob({
      id: 'eta-qa-fresh',
      url,
      slug: 'responsabile-qualitaetssicherung-eta',
      title: 'Responsabile Qualitätssicherung',
      sourceLang: 'de',
      titleByLocale: { de: 'Responsabile Qualitätssicherung' },
    });

    const { merged } = mergeAndDeduplicate([existing], [incoming], cfg);
    expect(merged.map((job) => job.id).sort()).toEqual(['eta-poly-old', 'eta-qa-fresh']);
    const qa = merged.find((job) => job.id === 'eta-qa-fresh');
    expect(qa?.titleByLocale?.en).toBeUndefined();
    expect(qa?.previousSlugs || []).not.toContain('polymechaniker-old');
  });
});

describe('mergeAndDeduplicate — regional source locale protects copied descriptions', () => {
  const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
  let registryOverridePath: string;
  let previousRegistryOverride: string | undefined;

  beforeEach(() => {
    previousRegistryOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    registryOverridePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-regional-source-registry-')), 'slug-registry.json');
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryOverridePath;
  });

  afterEach(() => {
    if (previousRegistryOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    else process.env.SLUG_REGISTRY_PATH_OVERRIDE = previousRegistryOverride;
  });

  it('keeps an existing real translation when an it-CH source copy is longer', () => {
    const sourceMapText = 'Descrizione italiana della posizione con responsabilità e requisiti specifici. '.repeat(8);
    const flatSourceText = 'Descrizione raccolta dal campo legacy, distinta dal testo della mappa locale. '.repeat(5);
    const existingTranslation = 'The established English translation describes the position, the team, and its responsibilities. '.repeat(3);
    expect(sourceMapText.length).toBeGreaterThan(existingTranslation.length);
    expect(sourceMapText).not.toBe(flatSourceText);

    const common = {
      title: 'Tecnico di laboratorio',
      company: 'Example Company',
      location: 'Lugano, Ticino',
      url: 'https://example.com/jobs/regional-source-language',
      slug: 'tecnico-laboratorio-example-company-lugano',
      sourceLang: 'it-CH',
      description: flatSourceText,
    };
    const existing = {
      ...common,
      id: 'regional-source-language-job',
      crawledAt: daysAgoIso(2),
      descriptionByLocale: { it: sourceMapText, en: existingTranslation },
    };
    const incoming = {
      ...common,
      descriptionByLocale: { it: sourceMapText, en: sourceMapText },
    };

    const { merged } = mergeAndDeduplicate([existing], [incoming], cfg);

    expect(merged).toHaveLength(1);
    expect(merged[0].descriptionByLocale.it).toBe(sourceMapText.trim());
    expect(merged[0].descriptionByLocale.en).toBe(existingTranslation.trim());
  });
});

describe('Swiss-only location filtering (Swatch Group US-jobs leak, 2026-06-17)', () => {
  it('isTargetSwissLocation: bare common words that collide with tiny communes are not Swiss', async () => {
    const { isTargetSwissLocation } = await import('../scripts/lib/target-swiss-locations.mjs');
    // Sâles (FR), Concise (VD), Court (BE): real but tiny communes whose
    // accent-stripped names are common job-prose words.
    expect(isTargetSwissLocation('Retail Sales Advisor')).toBe(false);
    expect(isTargetSwissLocation('a concise job description')).toBe(false);
    expect(isTargetSwissLocation('tennis court attendant')).toBe(false);
    // Genuine target locations still match.
    expect(isTargetSwissLocation('Lugano, Ticino')).toBe(true);
    expect(isTargetSwissLocation('Sion, Valais')).toBe(true);
  });

  it('foreign gates use word boundaries, not substrings ("company" must not match commune "Pany")', async () => {
    const { isExplicitlyOutsideTarget, isLocationExplicitlyForeign } = await import(
      '../scripts/lib/dedicated-crawler-common.mjs'
    );
    // "company address ... United States" must read as foreign — previously the
    // substring "pany" matched commune "Pany" (GR) and cancelled the rejection.
    const usText = 'Company address The Swatch Group (U.S.) Inc. 800 Waterford Way Miami FL United States';
    expect(isExplicitlyOutsideTarget(usText)).toBe(true);
    expect(isLocationExplicitlyForeign('Garden City, company HQ, United States')).toBe(true);
    expect(isLocationExplicitlyForeign('Lugano, Italy')).toBe(true);
    expect(isLocationExplicitlyForeign('Lugano, Italien')).toBe(true);
    expect(isLocationExplicitlyForeign('Lugano, Italie')).toBe(true);
    expect(isLocationExplicitlyForeign('Lugano, IT')).toBe(true);
    expect(isLocationExplicitlyForeign('IT')).toBe(true);
    expect(isLocationExplicitlyForeign('IT Support in Lugano')).toBe(false);
    expect(isLocationExplicitlyForeign('IT, Support in Lugano')).toBe(false);
    expect(isLocationExplicitlyForeign('Brussels, BE')).toBe(true);
    expect(isLocationExplicitlyForeign('Athens, GR')).toBe(true);
    expect(isLocationExplicitlyForeign('Jefferson City, MO')).toBe(true);
    expect(isLocationExplicitlyForeign('Windeck')).toBe(true);
    // Pizzarotti's InRecruiting board returns these Italian localities without
    // a country suffix; they must still be positive foreign evidence for the
    // filtered-empty health proof.
    for (const locality of ['Parma', 'Ponte Taro', 'Baragiano', 'Campomorone']) {
      expect(isExplicitlyOutsideTarget(locality)).toBe(true);
      expect(isLocationExplicitlyForeign(locality)).toBe(true);
    }
    // Overseas territory labels are explicit foreign evidence even when the
    // source omits the parent country. This is the live Pizzarotti detail
    // shape that previously remained unclassified.
    for (const locality of [
      'Saint-Laurent-du-Maroni (Guyane française)',
      'Saint-Laurent-du-Maroni (French Guiana)',
      'Cayenne, French Guiana',
    ]) {
      expect(isExplicitlyOutsideTarget(locality)).toBe(true);
      expect(isLocationExplicitlyForeign(locality)).toBe(true);
    }
    expect(isLocationExplicitlyForeign('Saint-Laurent-du-Maroni')).toBe(true);
    // AR is both a US state and a Swiss canton; the location resolver must
    // keep the ambiguous suffix conservative when the locality is Swiss.
    expect(isLocationExplicitlyForeign('Appenzell, AR')).toBe(false);

    // Mid-field country code. An end-of-field anchor could not see it, and the
    // three tenants below each reached production with a wrong published city
    // because of it: csl-behring 12 of 25 records (US-PA King of Prussia,
    // US-MA Waltham, GB Berkshire-Maidenhead published as Glattbrugg/Opfikon/
    // Bern) and lonza 1 of 215 (IN - Hyderabad published as Visp/VS).
    expect(isLocationExplicitlyForeign('Americas, US-PA, King of Prussia, CSL Behring')).toBe(true);
    expect(isLocationExplicitlyForeign('EMEA, GB, Berkshire, Maidenhead, CSL Behring')).toBe(true);
    expect(isLocationExplicitlyForeign('Americas, US-MA, Waltham, CSL Behring')).toBe(true);
    expect(isLocationExplicitlyForeign('IN - Hyderabad')).toBe(true);
    // A Swiss place anywhere in the field keeps a mid-field code ambiguous, so
    // the same tenant shape stays Swiss when the workplace IS Swiss, and a
    // two-letter DEPARTMENT label is not mistaken for a country. The case
    // directly above ('IT, Support in Lugano') is the one that caught this.
    expect(isLocationExplicitlyForeign('EMEA, CH, Glattbrugg, CSL Behring')).toBe(false);
    expect(isLocationExplicitlyForeign('EMEA, CH, Kanton Bern, Bern, CSL Behring')).toBe(false);
    expect(isLocationExplicitlyForeign('Zurich, IT, Engineering')).toBe(false);
    // Canton-shaped codes are deliberately NOT read mid-field: they keep the
    // final-position rule, so these two verdicts are unchanged from before.
    expect(isLocationExplicitlyForeign('Industriestrasse 10, SG')).toBe(false);
    expect(isLocationExplicitlyForeign('Berner Switzerland - Headquarters Reinach')).toBe(false);
    expect(isLocationExplicitlyForeign('Paris, FR')).toBe(true);
    expect(isLocationExplicitlyForeign('Lugano, CH')).toBe(false);
    expect(isLocationExplicitlyForeign('Bern, BE')).toBe(false);
    expect(isLocationExplicitlyForeign('Lugano, Switzerland')).toBe(false);
    expect(isLocationExplicitlyForeign('Zurich, Germany')).toBe(true);
    expect(isLocationExplicitlyForeign('country: DE')).toBe(true);
    expect(isLocationExplicitlyForeign('addressCountry="FR"')).toBe(true);
    expect(isLocationExplicitlyForeign('Zurich, DE')).toBe(true);
    expect(isLocationExplicitlyForeign('Hasselt, BE')).toBe(true);
    expect(isLocationExplicitlyForeign('Hasselt, 3500, BE')).toBe(true);
    expect(isLocationExplicitlyForeign('Rue de la Gare, Lausanne')).toBe(false);
    expect(isLocationExplicitlyForeign('St. Gallen, SG')).toBe(false);
    expect(isLocationExplicitlyForeign('Lausanne, VD')).toBe(false);
    expect(isLocationExplicitlyForeign('Zürich, CH')).toBe(false);
    expect(isLocationExplicitlyForeign('Zurich, FR')).toBe(true);
    // A bare canton code is ambiguous in free-text location fields: it may be
    // a Swiss canton, while the same token is also an ISO country code.
    // Structured country fields classify BE/FR/GR separately; free text must
    // not manufacture an explicit foreign result from the token alone.
    expect(isLocationExplicitlyForeign('BE')).toBe(false);
    expect(isLocationExplicitlyForeign('FR')).toBe(false);
    expect(isLocationExplicitlyForeign('GR')).toBe(false);
  });

  it('does not reject Swiss address text that ends with any canton code', async () => {
    const { isLocationExplicitlyForeign } = await import(
      '../scripts/lib/dedicated-crawler-common.mjs'
    );
    const { ALL_CANTON_CODES } = await import('../scripts/lib/crawler-location-config.mjs');

    for (const code of ALL_CANTON_CODES) {
      expect(isLocationExplicitlyForeign(`Industriestrasse 10, ${code}`)).toBe(false);
    }
    expect(isLocationExplicitlyForeign('Athens 10, GR')).toBe(true);
    expect(isLocationExplicitlyForeign('Industriestrasse 10, SG')).toBe(false);
    expect(isLocationExplicitlyForeign('Sâles, FR')).toBe(false);
    expect(isLocationExplicitlyForeign('CH-9000 St. Gallen, SG')).toBe(false);
  });

  it('foreign-job gates do not treat a foreign border town as a Swiss location', async () => {
    const { isExplicitlyOutsideTarget, isLocationExplicitlyForeign } = await import(
      '../scripts/lib/dedicated-crawler-common.mjs'
    );
    const { isTargetSwissLocation } = await import('../scripts/lib/target-swiss-locations.mjs');
    // BORDER_PROXIMITY_BY_CANTON lists foreign towns (Como/Varese for TI,
    // Evian/Thonon for VS) so cross-border jobs surface — but they must NOT be
    // read as "this text names a Swiss location" by the foreign-job gates, or an
    // explicit foreign job (e.g. "Como, Italy") would have its rejection cancelled.
    for (const loc of ['Como, Italy', 'Varese, Italia', 'Evian, France']) {
      expect(isTargetSwissLocation(loc, { includeBorderProximity: false })).toBe(false);
      expect(isLocationExplicitlyForeign(loc)).toBe(true);
      expect(isExplicitlyOutsideTarget(loc)).toBe(true);
    }
    // The border keyword still surfaces cross-border relevance for the default
    // (inclusion) callers, and a genuine border-area Swiss city is kept.
    expect(isTargetSwissLocation('Como')).toBe(true);
    expect(isLocationExplicitlyForeign('Chiasso, Ticino')).toBe(false);
  });

  it('jobLocationBlockCountryIsForeign: reads the authoritative ATS job-location country', async () => {
    const { jobLocationBlockCountryIsForeign } = await import(
      '../scripts/lib/dedicated-crawler-common.mjs'
    );
    const usBlock =
      'Job location • Stevens Creek Boulevard 2855 • 95050 Santa Clara CA (California) • United States • Company address • The Swatch Group (U.S.) Inc.';
    const auBlock = 'Job location 2000 Sydney Company address The Swatch Group (Australia)';
    const usTruncated = 'Job location 75225 Dallas TX Company address Swatch Group';
    const chBlock =
      'Job location Rue des Sors 3 2074 Marin (Neuchatel) Switzerland Company address Swatch Group';
    expect(jobLocationBlockCountryIsForeign(usBlock)).toBe(true);
    expect(jobLocationBlockCountryIsForeign(auBlock)).toBe(true);
    expect(jobLocationBlockCountryIsForeign(usTruncated)).toBe(true);
    // Swiss block (and Swiss-HQ boilerplate) must be kept.
    expect(jobLocationBlockCountryIsForeign(chBlock)).toBe(false);
    // No structured block, or casual prose, never matches.
    expect(jobLocationBlockCountryIsForeign('this job location is flexible, some travel')).toBe(false);
    expect(jobLocationBlockCountryIsForeign('')).toBe(false);
  });

  it('getMergeExclusionReasons excludes a US Swatch store but keeps a Swiss one', async () => {
    const { getMergeExclusionReasons } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
    const usJob = {
      title: 'Swatch Part Time Keyholder - Valley Fair (CA)',
      company: 'The Swatch Group (U.S.) Inc.',
      location: 'Ticino',
      url: 'https://www.swatchgroup.com/en/job/31148',
      description:
        'Swatch Part Time Keyholder. As a member of the Retail Sales Team you will be coached on sales techniques. Job location • Stevens Creek Boulevard 2855 • 95050 Santa Clara CA (California) • United States • Company address • The Swatch Group (U.S.) Inc. • 800 Waterford Way • Miami FL 33126',
    };
    const chJob = {
      title: 'SALES ASSOCIATE 50-100% ZÜRICH',
      company: 'The Swatch Group',
      location: 'Zürich',
      url: 'https://www.swatchgroup.com/en/job/40000',
      description:
        'Sales Associate role in our boutique. Job location Bahnhofstrasse 69 8001 Zurich (Zurich) Switzerland Company address Swatch Group',
    };
    expect(getMergeExclusionReasons(usJob, cfg)).toContain('job_location_block_foreign');
    expect(getMergeExclusionReasons(chJob, cfg)).not.toContain('job_location_block_foreign');
  });

  it('getMergeExclusionReasons: seed target-scope does not rescue an EXPLICITLY foreign posting (#4587)', async () => {
    const { getMergeExclusionReasons } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
    // Reproduces the zurich-insurance-sede-ticino bug: the seed URL was
    // reached via a Switzerland-targeting search term (locationsearch=
    // Switzerland), so _targetScope claims Swiss relevance for every result
    // the seed returns — but this particular posting is explicitly in Köln
    // (Germany). Before the fix, hasSeedMetaTargetScope(job) being true
    // unconditionally suppressed 'location_explicitly_foreign' and
    // 'explicitly_outside_target', letting the foreign posting merge in
    // with a forged Swiss location downstream.
    const foreignJobWithSeedScope = {
      title: 'HR Consultant / Personalreferent Köln (m/w/d)',
      company: 'Zurich Insurance (sede Ticino)',
      location: 'Köln',
      url: 'https://careers.zurich.com/job/Koeln-HR-Consultant-Personalreferent-Koeln/1363854557/',
      description: 'Wir suchen einen HR Consultant für unser Team in Köln, Deutschland.',
      _targetScope: { canton: 'TI', location: 'Ticino' },
    };
    const reasons = getMergeExclusionReasons(foreignJobWithSeedScope, cfg);
    expect(reasons).toContain('location_explicitly_foreign');
    // A genuinely Swiss posting from the same seed-scoped crawler must still
    // be kept — the fix must not turn seed scope into a dead flag entirely.
    const genuineSwissJobWithSeedScope = {
      title: 'Underwriter Sachversicherung (m/w/d) 80-100%',
      company: 'Zurich Insurance (sede Ticino)',
      location: 'Ticino',
      url: 'https://careers.zurich.com/job/Lugano-Underwriter/1363800001/',
      description: 'Underwriter-Position für unser Team in Lugano, Ticino, Schweiz.',
      _targetScope: { canton: 'TI', location: 'Ticino' },
    };
    expect(getMergeExclusionReasons(genuineSwissJobWithSeedScope, cfg)).not.toContain('location_explicitly_foreign');
  });

  it('rejects a foreign posting when the ATS URL carries the real location but the field was seeded as Lugano', async () => {
    const { getMergeExclusionReasons } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
    const reasons = getMergeExclusionReasons({
      title: 'Engineer Surveyor, Lift & Crane',
      company: 'Zurich Insurance (sede Ticino)',
      location: 'Lugano',
      canton: 'TI',
      url: 'https://www.careers.zurich.com/job/Birmingham-Engineer-Surveyor%2C-Lift-&-Crane-Sutton-Coldfield-GB-B/1367923757/',
      description: 'Engineer Surveyor role for the Sutton Coldfield area in the United Kingdom.',
      _targetScope: { canton: 'TI', location: 'Ticino' },
    }, cfg);
    expect(reasons).toContain('location_explicitly_foreign');
  });

  it('does not classify the Zurich employer hostname as a foreign location', async () => {
    const { getMergeExclusionReasons } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
    const reasons = getMergeExclusionReasons({
      title: 'Underwriter Sachversicherung 80-100%',
      company: 'Zurich Insurance (sede Ticino)',
      location: 'Lugano',
      canton: 'TI',
      url: 'https://www.careers.zurich.com/job/Lugano-Underwriter-Sachversicherung/1363800001/',
      description: 'Underwriter role for our team in Lugano, Ticino, Switzerland.',
      _targetScope: { canton: 'TI', location: 'Ticino' },
    }, cfg);
    expect(reasons).not.toContain('location_explicitly_foreign');
  });

  it('does not inspect title slugs from unrelated ATS hosts as locations', async () => {
    const { getMergeExclusionReasons } = await import('../scripts/lib/dedicated-crawler-common.mjs');
    const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
    const reasons = getMergeExclusionReasons({
      title: 'Senior Sales Manager Austria Market Coverage',
      company: 'Swiss Employer',
      location: 'Lugano',
      canton: 'TI',
      url: 'https://jobs.example.com/company/senior-sales-manager-austria-market-coverage/12345',
      description: 'Swiss-based role serving international markets.',
      _targetScope: { canton: 'TI', location: 'Ticino' },
    }, cfg);
    expect(reasons).not.toContain('location_explicitly_foreign');
  });
});

// ─── seedCrawlerSlicesFromDataJobs (issue #3089 items 2 + 3) ────────────────
//
// This is the raw, pre-quality-gate seed that `runDedicatedBaseCrawler` runs
// against the freshly-merged `data/jobs.json` before the shared crawler reads
// each crawler's slice back. Two "should never happen" invariants shipped in
// #3107/#3122 but had no direct unit coverage — this locks them in.
describe('seedCrawlerSlicesFromDataJobs (#3089 items 2 + 3)', () => {
  function makeRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-seed-slices-'));
    fs.mkdirSync(path.join(root, 'data', 'jobs', 'by-crawler'), { recursive: true });
    return root;
  }

  const sliceDir = (root: string) => path.join(root, 'data', 'jobs', 'by-crawler');
  const dataJobsPath = (root: string) => path.join(root, 'data', 'jobs.json');

  it('keeps the previous committed slice as the baseline when localize-only already has an explicit working set', () => {
    const root = makeRoot();
    const workingSet = dataJobsPath(root);
    fs.writeFileSync(workingSet, '[]');

    expect(shouldSeedCrawlerSlicesFromDataJobs({
      localizeExistingOnly: true,
      dataJobsPath: workingSet,
      resolvedDataJobsPath: workingSet,
    })).toBe(false);
    expect(shouldSeedCrawlerSlicesFromDataJobs({
      localizeExistingOnly: false,
      dataJobsPath: workingSet,
      resolvedDataJobsPath: workingSet,
    })).toBe(true);
    expect(shouldSeedCrawlerSlicesFromDataJobs({
      localizeExistingOnly: true,
      dataJobsPath: path.join(root, 'missing.json'),
      resolvedDataJobsPath: path.join(root, 'missing.json'),
    })).toBe(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('item 2: warns instead of silently leaving a stale slice when a scoped companyKey matches 0 jobs but an on-disk slice already holds jobs (alias/canton-suffix mismatch)', () => {
    const root = makeRoot();
    // The merged data/jobs.json only has jobs under a differently-shaped key
    // (e.g. a canton-suffixed alias), never the plain scoped key "acme".
    fs.writeFileSync(
      dataJobsPath(root),
      JSON.stringify([{ companyKey: 'acme-ti', title: 'Some job' }]),
    );
    // A previous run's slice for the scoped key still holds jobs on disk.
    const staleSlicePath = path.join(sliceDir(root), 'acme.json');
    const staleJobs = { jobs: [{ companyKey: 'acme', title: 'Stale job' }] };
    fs.writeFileSync(staleSlicePath, JSON.stringify(staleJobs));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(() => seedCrawlerSlicesFromDataJobs(root, ['acme'])).not.toThrow();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/companyKey "acme" matched 0 jobs.*slice NOT refreshed/s),
    );
    // The slice is left untouched (not silently emptied nor silently kept
    // stale without any signal) — the warn IS the signal.
    expect(JSON.parse(fs.readFileSync(staleSlicePath, 'utf-8'))).toEqual(staleJobs);
    void logSpy;
  });

  it('item 2: a scoped companyKey matching 0 jobs with no pre-existing slice is a legitimate no-op (info log, no warn)', () => {
    const root = makeRoot();
    fs.writeFileSync(dataJobsPath(root), JSON.stringify([{ companyKey: 'other-co', title: 'Some job' }]));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(() => seedCrawlerSlicesFromDataJobs(root, ['brand-new-co'])).not.toThrow();

    expect(warnSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringMatching(/companyKey "brand-new-co" matched 0 jobs \(no slice to refresh\)/),
    );
  });

  it('item 2: a matching companyKey still reseeds the slice from the fresh merge (happy path unaffected)', () => {
    const root = makeRoot();
    fs.writeFileSync(
      dataJobsPath(root),
      JSON.stringify([
        { companyKey: 'acme', title: 'Fresh job 1' },
        { companyKey: 'acme', title: 'Fresh job 2' },
        { companyKey: 'other-co', title: 'Not scoped' },
      ]),
    );
    const slicePath = path.join(sliceDir(root), 'acme.json');
    fs.writeFileSync(slicePath, JSON.stringify({ jobs: [{ companyKey: 'acme', title: 'Old stale job' }] }));

    seedCrawlerSlicesFromDataJobs(root, ['acme']);

    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    expect(written.jobs).toHaveLength(2);
    expect(written.jobs.map((j: { title: string }) => j.title)).toEqual(['Fresh job 1', 'Fresh job 2']);
  });

  it('item 3: rethrows (and logs via console.error) instead of silently proceeding stale when data/jobs.json is corrupt', () => {
    const root = makeRoot();
    fs.writeFileSync(dataJobsPath(root), '{ this is not valid json');
    const slicePath = path.join(sliceDir(root), 'acme.json');
    fs.writeFileSync(slicePath, JSON.stringify({ jobs: [{ companyKey: 'acme', title: 'Stale job' }] }));

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => seedCrawlerSlicesFromDataJobs(root, ['acme'])).toThrow();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/Slice seed failed/));
    // Nothing was silently rewritten — the stale slice is untouched, and the
    // failure is CI-visible (thrown), not just a console.warn.
    expect(JSON.parse(fs.readFileSync(slicePath, 'utf-8')).jobs[0].title).toBe('Stale job');
  });

  it('item 3: rethrows when the per-crawler slice write fails mid-loop (e.g. target path collides with a directory)', () => {
    const root = makeRoot();
    fs.writeFileSync(
      dataJobsPath(root),
      JSON.stringify([{ companyKey: 'acme', title: 'Fresh job' }]),
    );
    // Make the write target a directory instead of a file so writeJsonAtomic's
    // rename-into-place fails mid-loop (simulates a real write failure, not a
    // parse error).
    fs.mkdirSync(path.join(sliceDir(root), 'acme.json'));

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => seedCrawlerSlicesFromDataJobs(root, ['acme'])).toThrow();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/Slice seed failed/));
  });
});

// Regression tests for issue #3284 (previousSlugs writer regression: 6136
// losses in 24h). Root cause: mergeAndDeduplicate() had three dedup passes
// (existing-vs-existing fingerprint collision, heuristic-key collision, and
// the final post-registry fingerprint collision) that called preferJob(a, b)
// bare — preferJob returns ONE of the two whole job objects, so the loser's
// previousSlugs / previousSlugsByLocale history (accumulated separately on
// each duplicate record) was silently discarded with no journal entry. Fixed
// by routing all three passes through mergeDuplicateJobPreservingSlugHistory,
// which unions previousSlugs/previousSlugsByLocale before preferJob picks a
// winner, and journals via captureLostSlugs.
describe('mergeAndDeduplicate — previousSlugs history preserved across duplicate collapse (#3284)', () => {
  const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
  let registryOverridePath;
  let prevOverride;

  beforeEach(() => {
    // mergeAndDeduplicate() reads/writes a persistent slug registry
    // (data/slug-registry.json in the real repo). Point it at a throwaway
    // temp file for the duration of this test so we never mutate the
    // tracked registry as a side effect of running the suite.
    prevOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    registryOverridePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-slug-registry-')), 'slug-registry.json');
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryOverridePath;
  });

  afterEach(() => {
    if (prevOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    else process.env.SLUG_REGISTRY_PATH_OVERRIDE = prevOverride;
  });

  it('unions previousSlugsByLocale from both sides of an existing-vs-existing fingerprint collision instead of discarding the loser', () => {
    // Two existing-slice records for the SAME posting (same url ⇒ same
    // fingerprint) that accumulated DIFFERENT previousSlugsByLocale entries
    // on separate crawl runs — exactly the shape observed in the flagged
    // commits (e.g. coop-ticino.json company-9wwgfj: active slug unchanged,
    // but previousSlugsByLocale.en/.fr silently shrank).
    const base = {
      id: 'job-dup-1',
      title: 'Department Manager',
      company: 'Coop',
      location: 'Ticino',
      url: 'https://example.com/jobs/dup-1',
      description: 'A'.repeat(50),
      slug: 'department-manager-coop',
      slugByLocale: { it: 'responsabile-reparto-coop', en: 'department-manager-coop' },
      postedDate: '2026-06-30',
      crawledAt: daysAgoIso(3),
    };
    const existingA = {
      ...base,
      previousSlugsByLocale: { en: ['department-manager-including-deputy-management-coop'] },
    };
    const existingB = {
      ...base,
      previousSlugsByLocale: { en: ['department-manager-with-deputy-management-responsibilities-coop'] },
    };

    const result = mergeAndDeduplicate([existingA, existingB], [], cfg);
    const jobs = result.merged;
    expect(jobs.length).toBe(1);
    const merged = jobs[0];

    // BOTH sides' historical slugs must survive the collapse.
    expect(merged.previousSlugsByLocale?.en || []).toContain(
      'department-manager-including-deputy-management-coop'
    );
    expect(merged.previousSlugsByLocale?.en || []).toContain(
      'department-manager-with-deputy-management-responsibilities-coop'
    );
  });

  it('journals the loser\'s active slug when it differs from the winner\'s, instead of dropping it untracked', () => {
    const existingA = {
      id: 'job-dup-2',
      title: 'Sales Associate',
      company: 'Coop',
      location: 'Ticino',
      url: 'https://example.com/jobs/dup-2',
      description: 'B'.repeat(50),
      slug: 'sales-associate-coop',
      slugByLocale: { it: 'addetto-vendita-coop', en: 'sales-associate-coop' },
      postedDate: '2026-06-30',
      crawledAt: daysAgoIso(3),
      featured: true, // ensures deterministic winner via preferJob's score
    };
    const existingB = {
      ...existingA,
      featured: false,
      slug: 'sales-associate-coop-old',
      slugByLocale: { it: 'addetto-vendita-coop', en: 'sales-associate-coop-old' },
    };

    const result = mergeAndDeduplicate([existingA, existingB], [], cfg);
    const jobs = result.merged;
    expect(jobs.length).toBe(1);
    const merged = jobs[0];

    // existingA wins (featured), but existingB's now-superseded active EN
    // slug must be captured into previousSlugsByLocale, not lost.
    const allEn = [
      ...(merged.previousSlugsByLocale?.en || []),
      ...(Array.isArray(merged.previousSlugs) ? merged.previousSlugs : []),
    ];
    expect(allEn).toContain('sales-associate-coop-old');
  });

  // Regression tests for issues #3313/#3314: every previousSlugs-history
  // cap-trim (`.slice(0, 20)` keep-oldest) in this file used to drop the
  // overflow silently, with no journal entry — the same un-journaled
  // cap-trim construct #3284 fixed for the bare preferJob() drop, just at
  // a different step (trimming AFTER the union, not the union itself).
  // Each site must now call recordSlugMutation({action: 'cap-trim', ...})
  // for every entry it trims beyond the 20-cap.
  it('journals cap-trim (not silent-drop) when the existing-vs-existing union exceeds the legacy flat cap (mergeDuplicateJobPreservingSlugHistory)', () => {
    clearSlugHistoryJournal();
    const base = {
      title: 'Warehouse Operator',
      company: 'Coop',
      location: 'Ticino',
      url: 'https://example.com/jobs/dup-cap-1',
      description: 'C'.repeat(50),
      slug: 'warehouse-operator-coop',
      slugByLocale: { it: 'warehouse-operator-coop' },
      postedDate: '2026-06-30',
      crawledAt: daysAgoIso(3),
    };
    // LEGACY_PREV_SLUGS_CAP (issue #3630) is the flat legacy array's cap —
    // it unions across multiple sources (here: two merging job records), so
    // it must be sized bigger than any single-bucket cap. Each side supplies
    // more than half the cap so their union overflows it.
    const half = Math.ceil(LEGACY_PREV_SLUGS_CAP / 2) + 5;
    const existingA = { ...base, id: 'job-cap-a', previousSlugs: Array.from({ length: half }, (_, i) => `a-slug-${i}`) };
    const existingB = { ...base, id: 'job-cap-b', previousSlugs: Array.from({ length: half }, (_, i) => `b-slug-${i}`) };

    const result = mergeAndDeduplicate([existingA, existingB], [], cfg);
    const jobs = result.merged;
    expect(jobs.length).toBe(1);
    const merged = jobs[0];

    // 2*half unique entries capped to LEGACY_PREV_SLUGS_CAP — the merge must
    // not silently drop the overflow; it must journal a cap-trim event.
    expect(merged.previousSlugs.length).toBe(LEGACY_PREV_SLUGS_CAP);
    const trims = getEvents().filter((e) => e.action === 'cap-trim');
    expect(trims.some((e) => e.source.includes('mergeDuplicateJobPreservingSlugHistory'))).toBe(true);
  });

  it('journals cap-trim (not silent-drop) on the incoming-vs-existing merge path when previousSlugs/previousSlugsByLocale union exceeds the cap (mergeAndDeduplicate "best" merge)', () => {
    clearSlugHistoryJournal();
    // Per-locale union (existing.it + incoming.it) stays at the unchanged
    // per-locale DEFAULT_PREV_SLUG_CAP (20): 15+15=30 still exceeds it, so
    // that trim path is unaffected by the #3630 fix. The flat union needs
    // its own larger fixtures to exceed the now-bigger LEGACY_PREV_SLUGS_CAP.
    const flatHalf = Math.ceil(LEGACY_PREV_SLUGS_CAP / 2) + 5;
    const existing = {
      id: 'job-cap-c',
      title: 'Logistics Coordinator',
      company: 'Coop',
      location: 'Ticino',
      url: 'https://example.com/jobs/dup-cap-2',
      description: 'D'.repeat(50),
      slug: 'logistics-coordinator-coop',
      slugByLocale: { it: 'logistics-coordinator-coop' },
      postedDate: '2026-06-30',
      crawledAt: '2026-06-30T00:00:00.000Z',
      previousSlugs: Array.from({ length: flatHalf }, (_, i) => `existing-slug-${i}`),
      previousSlugsByLocale: { it: Array.from({ length: 15 }, (_, i) => `existing-it-${i}`) },
    };
    const incoming = {
      ...existing,
      id: undefined,
      crawledAt: '2026-07-01T00:00:00.000Z',
      previousSlugs: Array.from({ length: flatHalf }, (_, i) => `incoming-slug-${i}`),
      previousSlugsByLocale: { it: Array.from({ length: 15 }, (_, i) => `incoming-it-${i}`) },
    };

    const result = mergeAndDeduplicate([existing], [incoming], cfg);
    const jobs = result.merged;
    expect(jobs.length).toBe(1);
    const merged = jobs[0];

    // Flat union (2*flatHalf → LEGACY_PREV_SLUGS_CAP) and per-locale union
    // (30→20) must both be capped WITHOUT silently discarding overflow —
    // each must journal.
    expect(merged.previousSlugs.length).toBe(LEGACY_PREV_SLUGS_CAP);
    expect(merged.previousSlugsByLocale.it.length).toBe(DEFAULT_PREV_SLUG_CAP);
    const trims = getEvents().filter((e) => e.action === 'cap-trim');
    expect(trims.some((e) => e.source.includes('mergeAndDeduplicate'))).toBe(true);
  });

  // Regression test for issue #3377: "previousSlugs writer regression: 4193
  // losses in 24 hours". addPreviousSlugForLocale's per-locale cap was
  // already correct, but it also rebuilds the flat legacy `previousSlugs`
  // mirror via syncLegacyPreviousSlugs — that internal helper unioned the
  // locale-aware (fresh) entries BEFORE the legacy (stale) entries, then
  // capped with `.slice(0, cap)` (oldest-kept). Net effect: a slug captured
  // by THIS call was silently dropped instead of the truly stale ones once
  // the job's history exceeded the 20-entry cap — an inverted LRU.
  it('addPreviousSlugForLocale keeps a freshly-captured slug on the flat previousSlugs mirror when the job is already at cap (#3377)', () => {
    clearSlugHistoryJournal();
    // The flat mirror is capped at LEGACY_PREV_SLUGS_CAP (issue #3630: it
    // unions across locale buckets, not a single bucket), so the job must
    // already be at THAT cap — not the per-locale DEFAULT_PREV_SLUG_CAP —
    // for this call to exercise the eviction path at all.
    const job = {
      id: 'job-3377-a',
      slug: 'old-active-slug',
      previousSlugs: Array.from({ length: LEGACY_PREV_SLUGS_CAP }, (_, i) => `stale-slug-${i}`),
    };
    addPreviousSlugForLocale(job, 'it', 'freshly-captured-slug', DEFAULT_PREV_SLUG_CAP, 'test-source');
    expect(job.previousSlugs).toHaveLength(LEGACY_PREV_SLUGS_CAP);
    expect(job.previousSlugs).toContain('freshly-captured-slug');
    expect(job.previousSlugs).not.toContain('stale-slug-0');
  });

  // Same regression, exercised through captureLostSlugs — the helper the
  // 54 hand-rolled company-crawler mergeJobs() functions were codemodded to
  // call in this PR (they previously did `{...prev, ...job}` with no
  // capture call at all, silently clobbering the flat `job.slug` field on
  // every re-crawl with zero history preserved).
  it('captureLostSlugs preserves the previous active slug when the job is already at the legacy flat cap (#3377)', () => {
    clearSlugHistoryJournal();
    // Same LEGACY_PREV_SLUGS_CAP vs DEFAULT_PREV_SLUG_CAP distinction as the
    // addPreviousSlugForLocale test above (issue #3630).
    const merged = {
      id: 'job-3377-b',
      slug: 'new-active-slug-from-this-crawl',
      previousSlugs: Array.from({ length: LEGACY_PREV_SLUGS_CAP }, (_, i) => `stale-slug-${i}`),
    };
    captureLostSlugs(merged, {}, 'old-active-slug-about-to-be-lost', DEFAULT_PREV_SLUG_CAP);
    expect(merged.previousSlugs).toHaveLength(LEGACY_PREV_SLUGS_CAP);
    expect(merged.previousSlugs).toContain('old-active-slug-about-to-be-lost');
  });
});

describe('mergeAndDeduplicate — publication dates require explicit source evidence', () => {
  const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
  let registryOverridePath;
  let prevOverride;

  beforeEach(() => {
    prevOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    registryOverridePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-slug-registry-')), 'slug-registry.json');
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryOverridePath;
  });

  afterEach(() => {
    if (prevOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    else process.env.SLUG_REGISTRY_PATH_OVERRIDE = prevOverride;
  });

  const baseJob = (over = {}) => ({
    id: 'job-dateposted-1',
    title: 'Infermiere diplomato',
    company: 'Clinica Test',
    location: 'Lugano, Ticino',
    url: 'https://example.com/jobs/dateposted-1',
    description: 'D'.repeat(60),
    slug: 'infermiere-diplomato-clinica-test',
    ...over,
  });

  it('preserves a reported datePosted alias when neither side carries postedDate', () => {
    const prev = baseJob({ datePosted: '2026-06-15', crawledAt: '2026-06-20T00:00:00.000Z' });
    const next = baseJob({ datePosted: '2026-06-15', postingDateSource: 'reported' });
    const { merged } = mergeAndDeduplicate([prev], [next], cfg);
    expect(merged).toHaveLength(1);
    // Before the fix this fabricated today's nowIsoDate.
    expect(merged[0].postedDate).toBe('2026-06-15');
  });

  it('keeps the older real source date when prev.postedDate was fabricated by an earlier merge run', () => {
    // prev.postedDate = nowIsoDate stamped by a pre-fix merge; the incoming
    // refreshed job explicitly carries verified employer publication evidence.
    const prev = baseJob({ postedDate: '2026-07-01', crawledAt: '2026-07-01T00:00:00.000Z' });
    const next = baseJob({ datePosted: '2026-06-10', postingDateSource: 'reported' });
    const { merged } = mergeAndDeduplicate([prev], [next], cfg);
    expect(merged).toHaveLength(1);
    expect(merged[0].postedDate).toBe('2026-06-10');
  });

  it('does not let a crawler that stamps datePosted=today churn an established older postedDate forward (preserveOlder semantics)', () => {
    const today = new Date().toISOString().split('T')[0];
    const prev = baseJob({ postedDate: '2026-06-01', postingDateSource: 'reported', crawledAt: '2026-06-01T00:00:00.000Z' });
    const next = baseJob({ datePosted: today });
    const { merged } = mergeAndDeduplicate([prev], [next], cfg);
    expect(merged).toHaveLength(1);
    expect(merged[0].postedDate).toBe('2026-06-01');
  });

  it('existing-vs-existing collapse (mergeDuplicateJobPreservingSlugHistory path) keeps the older datePosted-only date instead of the winner\'s fabricated one', () => {
    const winner = baseJob({ postedDate: '2026-07-05', crawledAt: daysAgoIso(3), featured: true });
    const loser = baseJob({ datePosted: '2026-05-20', postingDateSource: 'reported', crawledAt: daysAgoIso(3), featured: false });
    const { merged } = mergeAndDeduplicate([winner, loser], [], cfg);
    expect(merged).toHaveLength(1);
    expect(merged[0].postedDate).toBe('2026-05-20');
  });

  it('pickMergedPostedDate: lets next win when it is actually older, prefers real dates over unparseable ones, and returns empty when both sides are blank', () => {
    expect(pickMergedPostedDate(
      { postedDate: '2026-07-01', postingDateSource: 'reported' },
      { postedDate: '2026-06-01', postingDateSource: 'reported' },
    )).toBe('2026-06-01');
    expect(pickMergedPostedDate(
      { postedDate: 'not-a-date' },
      { datePosted: '2026-06-01', postingDateSource: 'reported' },
    )).toBe('2026-06-01');
    expect(pickMergedPostedDate({}, {})).toBe('');
  });
});

// Regression tests for the crawledAt semantics fix (follow-up announced in
// PR #4137). crawledAt = last time the posting was seen LIVE on the source
// site (newest-wins) — the mirror image of postedDate's older-wins rule.
// mergeAndDeduplicate previously did `prev.crawledAt || next.crawledAt`
// (oldest-wins-forever) on the incoming-vs-existing merge, so every job that
// flows through the shared pipeline (shared-jobs-crawler.mjs) fell out of
// send-job-alerts' 24h MATCH_WINDOW_MS a day after FIRST crawl even though
// each subsequent run re-verified it live (~7k of 25.7k jobs stale), while
// the dedicated-crawler path (mergePreserveLocaleData) correctly refreshed it.
describe('mergeAndDeduplicate — crawledAt is last-seen-live, refreshed on every re-crawl (newest-wins)', () => {
  const cfg = { minQualityScore: 0, minDescriptionChars: 0 };
  let registryOverridePath;
  let prevOverride;

  beforeEach(() => {
    prevOverride = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    registryOverridePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-slug-registry-')), 'slug-registry.json');
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryOverridePath;
  });

  afterEach(() => {
    if (prevOverride === undefined) delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    else process.env.SLUG_REGISTRY_PATH_OVERRIDE = prevOverride;
  });

  const STALE_CRAWLED_AT = daysAgoIso(10);

  const baseJob = (over = {}) => ({
    id: 'job-crawledat-1',
    title: 'Infermiere diplomato',
    company: 'Clinica Test',
    location: 'Lugano, Ticino',
    url: 'https://example.com/jobs/crawledat-1',
    description: 'D'.repeat(60),
    slug: 'infermiere-diplomato-clinica-test',
    ...over,
  });

  it('a re-crawled existing job exits the merge with the FRESH crawledAt, with firstSeenAt and postedDate preserved', () => {
    const testStart = Date.now();
    const prev = baseJob({
      crawledAt: STALE_CRAWLED_AT,
      firstSeenAt: '2026-05-20T08:00:00.000Z',
      postedDate: '2026-05-18',
      postingDateSource: 'reported',
    });
    const next = baseJob({}); // incoming re-crawl; merge stamps crawledAt=now
    const { merged } = mergeAndDeduplicate([prev], [next], cfg);
    expect(merged).toHaveLength(1);
    // Before the fix: merged[0].crawledAt === STALE_CRAWLED_AT, forever.
    expect(merged[0].crawledAt).not.toBe(STALE_CRAWLED_AT);
    expect(Date.parse(merged[0].crawledAt)).toBeGreaterThanOrEqual(testStart);
    // set-once / older-wins fields must NOT churn with the heartbeat:
    expect(merged[0].firstSeenAt).toBe('2026-05-20T08:00:00.000Z');
    expect(merged[0].postedDate).toBe('2026-05-18');
  });

  it('refreshes crawledAt even when preferJob returns prev wholesale (bare-preferJob discard pattern, as #3284/#3843)', () => {
    const testStart = Date.now();
    // featured + longer description ⇒ prev outscores the incoming job in
    // preferJob, so `chosen` is prev wholesale — the fresh timestamp must
    // still be forced onto it.
    const prev = baseJob({
      crawledAt: STALE_CRAWLED_AT,
      firstSeenAt: '2026-05-20T08:00:00.000Z',
      featured: true,
      description: 'D'.repeat(400),
    });
    const next = baseJob({ description: 'D'.repeat(60) });
    const { merged } = mergeAndDeduplicate([prev], [next], cfg);
    expect(merged).toHaveLength(1);
    expect(merged[0].featured).toBe(true); // prev really won preferJob
    expect(merged[0].crawledAt).not.toBe(STALE_CRAWLED_AT);
    expect(Date.parse(merged[0].crawledAt)).toBeGreaterThanOrEqual(testStart);
    expect(merged[0].firstSeenAt).toBe('2026-05-20T08:00:00.000Z');
  });

  it('existing-vs-existing collapse (mergeDuplicateJobPreservingSlugHistory path) keeps the NEWER crawledAt even when the staler record wins preferJob', () => {
    const winner = baseJob({
      crawledAt: STALE_CRAWLED_AT,
      firstSeenAt: '2026-05-20T08:00:00.000Z',
      featured: true, // outscores loser ⇒ wins preferJob despite staler crawledAt
      description: 'D'.repeat(400),
    });
    const newerCrawledAt = daysAgoIso(2);
    const loser = baseJob({
      crawledAt: newerCrawledAt,
      featured: false,
      description: 'D'.repeat(60),
    });
    const { merged } = mergeAndDeduplicate([winner, loser], [], cfg);
    expect(merged).toHaveLength(1);
    expect(merged[0].featured).toBe(true);
    expect(merged[0].crawledAt).toBe(newerCrawledAt);
    expect(merged[0].firstSeenAt).toBe('2026-05-20T08:00:00.000Z');
  });

  it('pickMergedCrawledAt: newest wins, real timestamps beat unparseable ones, blank sides fall through, both blank returns empty', () => {
    expect(pickMergedCrawledAt(
      { crawledAt: '2026-06-01T00:00:00.000Z' },
      { crawledAt: '2026-07-01T00:00:00.000Z' },
    )).toBe('2026-07-01T00:00:00.000Z');
    expect(pickMergedCrawledAt(
      { crawledAt: '2026-07-01T00:00:00.000Z' },
      { crawledAt: '2026-06-01T00:00:00.000Z' },
    )).toBe('2026-07-01T00:00:00.000Z');
    expect(pickMergedCrawledAt(
      { crawledAt: '2026-06-01T00:00:00.000Z' },
      { crawledAt: 'not-a-date' },
    )).toBe('2026-06-01T00:00:00.000Z');
    expect(pickMergedCrawledAt(
      { crawledAt: 'not-a-date' },
      { crawledAt: '2026-06-01T00:00:00.000Z' },
    )).toBe('2026-06-01T00:00:00.000Z');
    expect(pickMergedCrawledAt({}, { crawledAt: '2026-06-01T00:00:00.000Z' })).toBe('2026-06-01T00:00:00.000Z');
    expect(pickMergedCrawledAt({ crawledAt: '2026-06-01T00:00:00.000Z' }, {})).toBe('2026-06-01T00:00:00.000Z');
    expect(pickMergedCrawledAt({}, {})).toBe('');
  });
});

describe('mergePreserveLocaleData — cap-trim journaling (#3313/#3314)', () => {
  beforeEach(() => clearSlugHistoryJournal());

  it('journals cap-trim when merged previousSlugsByLocale[locale] exceeds the 20-entry cap', () => {
    const oldArr = Array.from({ length: 15 }, (_, i) => `old-it-${i}`);
    const freshArr = Array.from({ length: 15 }, (_, i) => `fresh-it-${i}`);
    const existingJobs = [{
      id: 'job-mpl-1',
      url: 'https://example.com/jobs/mpl-1',
      previousSlugsByLocale: { it: oldArr },
    }];
    const freshJobs = [{
      id: 'job-mpl-1',
      url: 'https://example.com/jobs/mpl-1',
      previousSlugsByLocale: { it: freshArr },
    }];

    const [merged] = mergePreserveLocaleData(existingJobs, freshJobs, { matchKey: (j) => j.id });
    expect(merged.previousSlugsByLocale.it).toHaveLength(20);
    const trims = getEvents().filter((e) => e.action === 'cap-trim');
    expect(trims.some((e) => e.source.includes('mergePreserveLocaleData'))).toBe(true);
  });

  it('journals cap-trim in syncLegacyPreviousSlugs when the flat previousSlugs union across locales exceeds the cap', () => {
    // Issue #3630: LEGACY_PREV_SLUGS_CAP (= DEFAULT_PREV_SLUG_CAP * 4 locales)
    // is the theoretical ceiling a union built PURELY from per-locale-capped
    // buckets can reach — 3 locales at 8 each can never trip it alone. Real
    // production jobs (e.g. company-de3q6m) also carry flat-only legacy
    // entries pre-dating locale attribution (syncLegacyPreviousSlugs's own
    // doc comment: "PLUS any existing legacy entries that haven't been
    // attributed to a locale yet"). Model that here with extra flat-only
    // stale entries so the union still genuinely exceeds the cap while every
    // individual locale bucket stays comfortably under DEFAULT_PREV_SLUG_CAP.
    const perLocaleCount = 8;
    const localeCount = 3; // it/en/de below
    const staleFlatOnlyCount = LEGACY_PREV_SLUGS_CAP - perLocaleCount * localeCount + 10;
    const existingJobs = [{
      id: 'job-mpl-2',
      url: 'https://example.com/jobs/mpl-2',
      previousSlugs: Array.from({ length: staleFlatOnlyCount }, (_, i) => `stale-flat-${i}`),
      previousSlugsByLocale: {
        it: Array.from({ length: perLocaleCount }, (_, i) => `it-${i}`),
        en: Array.from({ length: perLocaleCount }, (_, i) => `en-${i}`),
        de: Array.from({ length: perLocaleCount }, (_, i) => `de-${i}`),
      },
    }];
    const freshJobs = [{
      id: 'job-mpl-2',
      url: 'https://example.com/jobs/mpl-2',
      previousSlugsByLocale: {},
    }];

    const [merged] = mergePreserveLocaleData(existingJobs, freshJobs, { matchKey: (j) => j.id });
    // Each locale array stays under its own DEFAULT_PREV_SLUG_CAP (8 entries
    // each), so the per-locale trim never fires — but the flat legacy union
    // (stale flat-only entries + all locale buckets) DOES exceed
    // LEGACY_PREV_SLUGS_CAP, so syncLegacyPreviousSlugs must trim it.
    expect(merged.previousSlugsByLocale.it).toHaveLength(perLocaleCount);
    expect(merged.previousSlugsByLocale.en).toHaveLength(perLocaleCount);
    expect(merged.previousSlugsByLocale.de).toHaveLength(perLocaleCount);
    expect(merged.previousSlugs.length).toBe(LEGACY_PREV_SLUGS_CAP);
    const trims = getEvents().filter((e) => e.action === 'cap-trim');
    expect(trims.some((e) => e.source.includes('syncLegacyPreviousSlugs'))).toBe(true);
  });
});

describe('hasFullLocaleCoverage — post-merge needsRetranslation guard (#3442)', () => {
  // Dedicated crawlers that set `needsRetranslation = true` in their OWN
  // post-processing step (after runDedicatedBaseCrawler's merge already ran)
  // bypass the merge-time translation-stability lock entirely. Coop
  // (repairJobFromJsonLd) and Lastminute (SR API enrichment) both used to
  // unconditionally re-flag an already fully-translated job on every
  // re-crawl, forcing the AI pipeline to re-translate the same source title
  // and churn slugByLocale (and, downstream, previousSlugs) every cycle.
  // hasFullLocaleCoverage() is the shared guard both call sites now check
  // before setting the flag.
  const fullJob = {
    titleByLocale: { it: 'Venditore', en: 'Salesperson', de: 'Verkaufer', fr: 'Vendeur' },
    slugByLocale: { it: 'venditore-x', en: 'salesperson-x', de: 'verkaufer-x', fr: 'vendeur-x' },
    descriptionByLocale: {
      it: 'x'.repeat(150), en: 'x'.repeat(150), de: 'x'.repeat(150), fr: 'x'.repeat(150),
    },
  };

  it('returns true when title/slug/description are all present in every locale', () => {
    expect(hasFullLocaleCoverage(fullJob)).toBe(true);
  });

  it('returns false when a locale description is missing (translation genuinely pending)', () => {
    const partial = { ...fullJob, descriptionByLocale: { ...fullJob.descriptionByLocale, en: '' } };
    expect(hasFullLocaleCoverage(partial)).toBe(false);
  });

  it('returns false when a locale slug is missing', () => {
    const partial = { ...fullJob, slugByLocale: { ...fullJob.slugByLocale, fr: '' } };
    expect(hasFullLocaleCoverage(partial)).toBe(false);
  });

  it('returns false for an empty/undefined job (never crashes)', () => {
    expect(hasFullLocaleCoverage({})).toBe(false);
    expect(hasFullLocaleCoverage(undefined)).toBe(false);
  });
});

describe('hasCompleteLocaleTextCoverage — queue guard for partial translations', () => {
  const sourceTitle = 'Facharzt Allgemeine Innere Medizin';
  const sourceDescription = 'Beschreibung der Stelle mit ausreichend langem Inhalt. '.repeat(6);
  const completeJob = {
    sourceLang: 'de',
    titleByLocale: {
      de: sourceTitle,
      it: 'Medico specialista in medicina interna',
      en: 'Specialist in general internal medicine',
      fr: 'Médecin spécialiste en médecine interne générale',
    },
    descriptionByLocale: {
      de: sourceDescription,
      it: 'Descrizione italiana della posizione con dettagli operativi. '.repeat(6),
      en: 'English description of the position with operational details. '.repeat(6),
      fr: 'Description française du poste avec des détails opérationnels. '.repeat(6),
    },
  };

  it('requires all four title/description pairs', () => {
    expect(hasCompleteLocaleTextCoverage(completeJob)).toBe(true);
    expect(hasCompleteLocaleTextCoverage({
      ...completeJob,
      descriptionByLocale: { ...completeJob.descriptionByLocale, fr: '' },
    })).toBe(false);
  });

  it('does not treat source-language copies as completed translations', () => {
    expect(hasCompleteLocaleTextCoverage({
      ...completeJob,
      titleByLocale: { ...completeJob.titleByLocale, it: sourceTitle },
    })).toBe(false);
    expect(hasCompleteLocaleTextCoverage({
      ...completeJob,
      descriptionByLocale: { ...completeJob.descriptionByLocale, en: sourceDescription },
    })).toBe(false);
  });
});

describe('hasCorrectLocaleCoverage — rejects locale-mislabeled titles (#4788)', () => {
  // hasFullLocaleCoverage only checks presence: a job with a DE title stuck
  // in the IT slot still passes it (4/4 non-empty), which let the merge-time
  // stability lock (and the Coop/Lastminute sibling guards) silently
  // re-suppress needsRetranslation forever once the source title stopped
  // changing. hasCorrectLocaleCoverage adds a per-locale correctness check
  // on top of the same presence check.
  const fullJob = {
    titleByLocale: { it: 'Venditore', en: 'Salesperson', de: 'Verkaufer', fr: 'Vendeur' },
    slugByLocale: { it: 'venditore-x', en: 'salesperson-x', de: 'verkaufer-x', fr: 'vendeur-x' },
    descriptionByLocale: {
      it: 'x'.repeat(150), en: 'x'.repeat(150), de: 'x'.repeat(150), fr: 'x'.repeat(150),
    },
  };

  it('returns true for a fully and correctly translated job', () => {
    expect(hasCorrectLocaleCoverage(fullJob, 'de')).toBe(true);
  });

  it('returns false when a non-source locale title still reads as the source language', () => {
    // live case from #4788: DE source title dumped verbatim into the IT slot.
    const mislabeled = {
      ...fullJob,
      titleByLocale: {
        ...fullJob.titleByLocale,
        it: 'Fachperson Gesundheit Universitäre Klinik für Altersmedizin',
      },
    };
    expect(hasCorrectLocaleCoverage(mislabeled, 'de')).toBe(false);
    // presence-only check still can't see it — this is exactly the gap.
    expect(hasFullLocaleCoverage(mislabeled)).toBe(true);
  });

  it('falls back to presence-only when srcLang is unknown', () => {
    expect(hasCorrectLocaleCoverage(fullJob, null)).toBe(true);
    expect(hasCorrectLocaleCoverage(fullJob, undefined)).toBe(true);
  });

  it('returns false when presence itself is incomplete, regardless of srcLang', () => {
    const partial = { ...fullJob, descriptionByLocale: { ...fullJob.descriptionByLocale, en: '' } };
    expect(hasCorrectLocaleCoverage(partial, 'de')).toBe(false);
  });
});

describe('mergePreserveLocaleData — translation stability lock respects locale correctness (#4788)', () => {
  // Reproduces the live bug: a job already indexed with a wrong-locale title
  // (DE stuck in the IT slot) gets correctly re-flagged needsRetranslation by
  // the per-crawl locale-hardening step, but the merge-time stability lock
  // (Fix 2) used to clear it right back to false whenever the source title
  // was unchanged and hasFullLocaleCoverage(old) passed on presence alone.
  const baseTitles = { it: 'Venditore', en: 'Salesperson', de: 'Verkaufer', fr: 'Vendeur' };
  const baseSlugs = { it: 'venditore-x', en: 'salesperson-x', de: 'verkaufer-x', fr: 'vendeur-x' };
  const baseDescriptions = {
    it: 'Descrizione italiana della posizione con dettagli operativi. '.repeat(4),
    en: 'English description of the position with operational details. '.repeat(4),
    de: 'Deutsche Beschreibung der Stelle mit operativen Details. '.repeat(4),
    fr: 'Description française du poste avec des détails opérationnels. '.repeat(4),
  };

  it('keeps needsRetranslation=true when the previous record has a locale-mislabeled title', () => {
    const old = {
      url: 'https://example.com/job/1',
      sourceLang: 'de',
      title: 'Fachperson Gesundheit',
      titleByLocale: {
        ...baseTitles,
        it: 'Fachperson Gesundheit Universitäre Klinik für Altersmedizin',
      },
      slugByLocale: baseSlugs,
      descriptionByLocale: baseDescriptions,
    };
    const fresh = {
      url: 'https://example.com/job/1',
      sourceLang: 'de',
      title: 'Fachperson Gesundheit',
      needsRetranslation: true,
      titleByLocale: { ...old.titleByLocale },
      slugByLocale: { ...baseSlugs },
      descriptionByLocale: { ...baseDescriptions },
    };
    const [merged] = mergePreserveLocaleData([old], [fresh]);
    expect(merged.needsRetranslation).toBe(true);
  });

  it('still clears needsRetranslation when the previous record is genuinely correct in every locale', () => {
    const old = {
      url: 'https://example.com/job/2',
      sourceLang: 'de',
      title: 'Verkaufer',
      titleByLocale: { ...baseTitles },
      slugByLocale: { ...baseSlugs },
      descriptionByLocale: { ...baseDescriptions },
    };
    const fresh = {
      url: 'https://example.com/job/2',
      sourceLang: 'de',
      title: 'Verkaufer',
      needsRetranslation: true,
      titleByLocale: { ...baseTitles },
      slugByLocale: { ...baseSlugs },
      descriptionByLocale: { ...baseDescriptions },
    };
    const [merged] = mergePreserveLocaleData([old], [fresh]);
    expect(merged.needsRetranslation).toBe(false);
  });

  it('marks a newly merged partial record instead of relying on a later audit', () => {
    const [merged] = mergePreserveLocaleData([], [{
      url: 'https://example.com/job/partial-new',
      sourceLang: 'de',
      title: 'Facharzt Allgemeine Innere Medizin',
      description: 'Beschreibung der Stelle mit ausreichend langem Inhalt. '.repeat(6),
      titleByLocale: { de: 'Facharzt Allgemeine Innere Medizin' },
      descriptionByLocale: { de: 'Beschreibung der Stelle mit ausreichend langem Inhalt. '.repeat(6) },
    }]);

    expect(merged.needsRetranslation).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// mergeLocaleTextMap — sourceLocale-aware merge (regression, issue #3453)
// ─────────────────────────────────────────────────────────────
//
// Several dedicated crawlers (Coop, Oscam, La Fonte, AIL) rebuild a job's
// description from freshly fetched source data every crawl cycle and used to
// reset the ENTIRE descriptionByLocale map to just the freshly fetched
// locale whenever the rebuilt text differed from the previously stored
// description by more than 100 chars — a bound easily crossed by incidental
// reformatting (footer/company/locality lines shift the assembled length)
// rather than a genuine rewrite of the source posting. That wiped
// already-translated locales outright. The fix reuses this exact function
// (already the safe-merge primitive for titleByLocale/slugByLocale
// elsewhere) with an explicit `sourceLocale` so only the fetched locale's
// slot is authoritative and every other locale keeps its real translation,
// no matter how large the source-locale delta is.
describe('mergeLocaleTextMap — sourceLocale-aware merge (issue #3453)', () => {
  it('preserves other-locale translations even when the source-locale text changes drastically (>100 chars)', () => {
    const existing = {
      it: 'Breve descrizione originale.',
      de: 'Eine bereits vollständig übersetzte und lange deutsche Stellenbeschreibung mit vielen Details zur Position.',
      en: 'A fully translated, long English job description with plenty of detail about the role.',
      fr: "Une description de poste française déjà entièrement traduite et détaillée.",
    };
    // Freshly rebuilt source-locale text, far longer than the prior stored
    // description (delta > 100 chars) — e.g. after incidental reformatting
    // of the Coop detail-page footer/header, not a real content rewrite.
    const freshItText =
      'Descrizione italiana completamente ricostruita, molto più lunga del testo precedente, con intestazione azienda, sede e piè di pagina aggiornati per riflettere il nuovo formato del template di assemblaggio.';
    expect(Math.abs(freshItText.length - existing.it.length)).toBeGreaterThan(100);

    const merged = mergeLocaleTextMap(existing, { it: freshItText }, 30, 'it');

    // Source locale is refreshed...
    expect(merged.it).toBe(freshItText);
    // ...but the other, already-translated locales are NOT wiped.
    expect(merged.de).toBe(existing.de);
    expect(merged.en).toBe(existing.en);
    expect(merged.fr).toBe(existing.fr);
  });

  it('still fills a genuinely empty non-source locale from the incoming map instead of leaving it missing', () => {
    const existing = { it: 'Testo sorgente originale abbastanza lungo da superare la soglia minima.' };
    const merged = mergeLocaleTextMap(
      existing,
      { it: 'Testo sorgente riscritto, molto più lungo del precedente per superare la soglia di 100 caratteri di differenza.', de: 'Ein neuer deutscher Text, der lang genug ist, um die Mindestzeichenzahl zu erreichen.' },
      30,
      'it',
    );
    expect(merged.de).toContain('neuer deutscher Text');
  });

  it('updates the source locale regardless of delta size (no reset gate needed)', () => {
    const existing = { it: 'Testo corto.', en: 'A short but real english translation of the posting.' };
    const tinyEdit = 'Testo corto!'; // 1-char delta, well under 100
    const merged = mergeLocaleTextMap(existing, { it: tinyEdit }, 3, 'it');
    expect(merged.it).toBe(tinyEdit);
    expect(merged.en).toBe(existing.en);
  });
});

describe('normalizeContract — whole words only', () => {
  it.each([
    ['', 'Contabile', 'Lavoriamo in un\u2019azienda internazionale.'],
    ['', 'Vendite area internazionale', ''],
    ['', 'Tornitore', 'Comunicazione interna e uso di Internet.'],
    ['', 'Analyst, early-stage ventures', ''],
    ['', 'Stage Manager', ''],
    ['', 'Contabile', 'Ha già svolto un tirocinio in contabilità.'],
    ['', 'Magazziniere', 'Posto a tempo pieno.'],
    ['Tempo pieno', 'Magazziniere', ''],
    ['', 'Tecnico della temperatura', 'Risposte tempestive e contemporaneamente precise.'],
    ['', 'Responsabile reparto', 'Segui le persone e gli apprendisti/e Lernende del team.'],
    ['', 'Infermiere reparto di medicina interna', ''],
    ['', 'Physiotherapeut/in', 'Du unterstützt die Studierenden während ihres Praktikums.'],
  ])('keeps %j / %j full-time', (raw, title, description) => {
    expect(normalizeContract(raw, title, description)).toBe('full-time');
  });

  // The site prints "internship" as Stage / Praktikum: an apprenticeship is neither.
  it.each([
    ['Lehrstelle Logistik EFZ', ''],
    ['3 Lernende Logistiker/-innen EFZ', ''],
    ['Apprendista panettiere AFC', 'Frequenza a tempo pieno la Scuola professionale.'],
    ['Apprentissage de gestionnaire du commerce de détail', ''],
  ])('keeps the apprenticeship %j out of internship and temporary', (title, description) => {
    expect(normalizeContract('', title, description)).toBe('full-time');
  });

  it.each([
    ['', 'Stage in contabilità', '', 'internship'],
    ['', 'Praktikum Marketing', '', 'internship'],
    ['', 'Hochschulpraktikum HR', '', 'internship'],
    ['', 'Stage o apprendistato in falegnameria', '', 'internship'],
    ['', 'Marketing', 'Offriamo uno stage di sei mesi.', 'internship'],
    ['', 'Young Talent', 'Join our internship program.', 'internship'],
    ['', 'Young Talent', 'Rejoignez notre programme de stage.', 'internship'],
    ['', 'Bankeinstieg nach der Matura', 'Unser XY-Praktikum ist das Richtige für dich.', 'internship'],
    ['Stagiaire', 'Comptabilité', '', 'internship'],
    ['Tempo pieno', 'Tirocinio commessa', '', 'internship'],
    ['INTERN', 'Assistant', '', 'internship'],
    ['', 'Contabile', 'Contratto a tempo determinato.', 'temporary'],
    ['', 'Contabile', 'Vertragsart: Temporär', 'temporary'],
    ['FIXED_TERM', 'Assistant', '', 'temporary'],
    ['Temporär', 'Monteur', '', 'temporary'],
    ['Tempo parziale', 'Addetto vendite', '', 'part-time'],
    ['', 'Consultant freelance', '', 'contract'],
  ])('reads %j / %j / %j as %s', (raw, title, description, expected) => {
    expect(normalizeContract(raw, title, description)).toBe(expected);
  });
});

describe('normalizeContract — source values and clear description sentences', () => {
  it.each([
    ['https://schema.org/PartTimeEmployee', 'part-time'],
    ['https://schema.org/TemporaryEmployee', 'temporary'],
    ['InternshipEmployee', 'internship'],
    ['http://schema.org/FULL_TIME', 'full-time'],
    ['Temporary employment', 'temporary'],
    ['https://schema.org/FullTimeEmployment', 'full-time'],
    ['FULL_TIME,PART_TIME', 'full-time'],
  ])('reads the source value %j as %s', (raw, expected) => {
    expect(normalizeContract(raw, 'Assistant', '')).toBe(expected);
  });

  it.each([
    ['This is an internship for students.', 'internship'],
    ['We are looking for an intern to join us.', 'internship'],
    ['Il presente stage ha una durata di sei mesi.', 'internship'],
    ['Offriamo un tirocinio di 6 mesi.', 'internship'],
    ['Die Stelle ist temporär, 6 Monate.', 'temporary'],
    ['Un contrat freelance est proposé.', 'contract'],
  ])('reads the description %j as %s', (description, expected) => {
    expect(normalizeContract('', 'Assistant', description)).toBe(expected);
  });

  it.each([
    'Richiesta esperienza o tirocinio concluso.',
    'Offriamo un tirocinio di 3 anni come impiegato di commercio.',
    'In this role you will supervise interns.',
    'We are looking for an intern coordinator.',
    'Du unterstützt die Studierenden während ihres Praktikums.',
    'The product is still at a concept stage.',
    'Internship experience is a plus.',
    'Zu deinen Aufgaben gehört die Betreuung von Praktikanten.',
  ])('keeps the description %j full-time', (description) => {
    expect(normalizeContract('', 'Assistant', description)).toBe('full-time');
  });
});

describe('historical canton routes', () => {
  const original = {
    id: 'same-job',
    url: 'https://example.test/vacancies/same-job',
    slug: 'existing-sales-job',
    slugByLocale: { de: 'bestehende-verkaufsstelle' },
    canton: 'JU',
  };

  it('appends the outgoing canton across two moves, including unchanged slugs', () => {
    const [ag] = mergePreserveLocaleData([original], [{ ...original, canton: 'AG' }]);
    const [zh] = mergePreserveLocaleData([ag], [{
      ...original, canton: 'ZH', slug: 'updated-sales-job', slugDisambiguator: 'new-suffix',
    }]);
    expect(zh.historicalJobRoutes).toEqual(expect.arrayContaining([
      { path: '/cerca-lavoro-giura/existing-sales-job/', locale: 'it', ownerId: original.id, sourcePostingUrlHref: original.url },
      { path: '/cerca-lavoro-argovia/existing-sales-job/', locale: 'it', ownerId: original.id, sourcePostingUrlHref: original.url },
    ]));
    expect(new Set(zh.historicalJobRoutes.map(({ path }) => path)).size).toBe(zh.historicalJobRoutes.length);
  });

  it.each([{ id: 'different-job' }, { url: 'https://example.test/vacancies/different-job' }])(
    'keeps an unproven merge from inheriting historical route custody (%o)',
    change => {
      const [ag] = mergePreserveLocaleData([original], [{ ...original, canton: 'AG' }]);
      const [next] = mergePreserveLocaleData([ag], [{ ...ag, ...change, canton: 'ZH', historicalJobRoutes: undefined }], {
        matchKey: () => 'unsafe-generic-match',
      });
      expect(next.historicalJobRoutes).toBeUndefined();
    },
  );
});
