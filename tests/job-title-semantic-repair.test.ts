import { describe, expect, it } from 'vitest';
import {
  hasVocabularyJobTitle,
  migrosServiceCounterTitleSourceLang,
  namesBrigadeRole,
  repairJobTitleSemanticsInPlace,
  repairJobDescriptionBrandsInPlace,
  repairJobTranslationSemanticsInPlace,
  repairMigrosServiceCounterTitleInPlace,
} from '../scripts/lib/job-title-semantic-repair.mjs';
import { enrichJobLocalesDCC } from '../scripts/lib/dedicated-crawler-common.mjs';
import { normalizeParsedJobsForSlice, normalizeAndPersistExpiredSlice } from '../scripts/assemble-jobs-dataset.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
function fixture() {
  return { title: 'Crew', company: "McDonald's Switzerland", sourceLang: 'fr',
    url: 'https://jobs.mcdonalds.ch/fr-ch/crew/job/P8-318369-1',
    titleByLocale: { fr: 'Crew', it: 'Nazioni Unite', en: 'United Nations', de: 'Besatzung' },
    slug: 'nazioni-unite', slugByLocale: { en: 'united-nations', fr: 'crew' }, previousSlugs: ['crew-old'],
    description: '', location: 'Lugano', canton: 'TI' };
}
describe('kitchen and dining room ranks', () => {
  const job = (over: Record<string, unknown>) => ({ ...fixture(), company: 'Ristorante Esempio', titleByLocale: {}, ...over }) as any;

  it('names the rank in every locale but the source one, and keeps the workload', () => {
    const ad = job({ title: 'Chef de partie (h/f) 80-100%', sourceLang: 'fr', titleByLocale: { fr: 'Chef de partie (h/f) 80-100%', it: 'Capo della festa' } });
    expect(hasVocabularyJobTitle(ad)).toBe(true);
    repairJobTitleSemanticsInPlace(ad);
    expect(ad.titleByLocale).toEqual({
      fr: 'Chef de partie (h/f) 80-100%',
      it: 'Capo partita in cucina 80-100%',
      de: 'Chef de Partie in der Küche 80-100%',
      en: 'Section chef (chef de partie) 80-100%',
    });
    expect(repairJobTitleSemanticsInPlace(ad)).toBe(0);
  });

  it.each(['xx', '', undefined])('leaves the titles alone when the source language is %s', (sourceLang) => {
    const ad = job({ title: 'Chef de rang', sourceLang, titleByLocale: { fr: 'Chef de rang' } });
    expect(repairJobTitleSemanticsInPlace(ad)).toBe(0);
    expect(ad.titleByLocale).toEqual({ fr: 'Chef de rang' });
    expect(hasVocabularyJobTitle(ad)).toBe(false);
  });

  it('leaves a title that says more than the rank to the reviewed translation', () => {
    for (const title of ['Chef de rang für das Seerestaurant', 'Sous-chef de gare']) {
      const ad = job({ title, sourceLang: 'de' });
      expect(repairJobTitleSemanticsInPlace(ad)).toBe(0);
      expect(ad.titleByLocale).toEqual({});
    }
  });

  it('finds the rank inside a longer title and not inside another word', () => {
    expect(namesBrigadeRole('Gelernte:r Koch als Chef de Partie')).toBe(true);
    expect(namesBrigadeRole('Chef de projet')).toBe(false);
  });
});

describe('SECO Job-Room occupational titles', () => {
  it.each([
    ['Cuoco', { it: 'Kaley Cuoco', de: 'Cuoco', en: 'Cook', fr: 'Cuo' },
      { it: 'Cuoco', de: 'Koch', en: 'Cook', fr: 'Cuisinier' }],
    ['Infermiere', { it: ' INFERIORE ', de: 'Infermiere', en: 'Inferred', fr: 'Infe\u0301re\u0301' },
      { it: 'Infermiere', de: 'Pflegefachperson', en: 'Nurse', fr: 'Infirmier' }],
  ] as const)('repairs persisted %s slots without changing route identity', async (title, slots, expected) => {
    const job = { ...fixture(), title, originalTitle: '', companyKey: 'seco-jobroom', sourceLang: 'de', titleByLocale: { ...slots } };
    const urls = structuredClone([job.slug, job.slugByLocale, job.previousSlugs]);
    const enriched = await enrichJobLocalesDCC(job, { aiLocalizationEnabled: false }, {});
    expect(enriched.titleByLocale).toEqual(expected);
    normalizeParsedJobsForSlice([job]);
    expect(job.titleByLocale).toEqual(expected);
    expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
    expect([job.slug, job.slugByLocale, job.previousSlugs]).toEqual(urls);
  });

  it('preserves valid alternatives and unrelated or qualified titles', () => {
    const record = { companyKey: 'seco-jobroom', title: 'Cuoco', titleByLocale: { it: 'Cuoco', de: 'Küchenkoch', en: 'Chef', fr: 'Chef cuisinier' } };
    for (const job of [record, { ...record, title: 'Kaley Cuoco' }, { ...record, title: '• Aiuto cuoco' }, {
      ...record, companyKey: 'another-crawler', titleByLocale: { it: 'Kaley Cuoco' },
    }]) {
      const original = structuredClone(job);
      expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
      expect(job).toEqual(original);
    }
  });
});

describe('source-backed French occupational titles', () => {
  it.each([
    ['H/F Polisseur', 'Ufficiale di polizia', 'Police officer', 'Polizist', 'Lucidatore (M/F)', 'Polisher (M/F)', 'Polierer (m/w)'],
    ['Cuisinier CFC', 'Frigorifero', 'Cooker', 'Cuisinier CFC', 'Cuoco AFC', 'Cook CFC', 'Koch EFZ'],
    ['Carreleur CFC à 100% (H/F/D)', 'Carrello', 'Carver', 'Carver', 'Piastrellista AFC 100 % (M/F/D)', 'Tiler CFC 100 % (M/F/D)', 'Plattenleger EFZ 100 % (m/w/d)'],
    ['Plongeur', 'Subacqueo', 'Diver', 'Taucher', 'Lavapiatti', 'Dishwasher', 'Tellerwäscher'],
    ['Décolleteur CNC (H/F)', 'Deflatore CNC', 'CNC deflator', 'CNC-Deflator', 'Tornitore su torni automatici CNC (M/F)', 'CNC bar turning operator (M/F)', 'CNC-Automatendreher (m/w)'],
    ['Menuisier CFC (80 % – 100 %) CDI', 'Menuisier', 'Carpen', 'Zimmermann', 'Falegname AFC 80-100 % a tempo indeterminato', 'Joiner CFC 80-100 % permanent contract', 'Schreiner EFZ 80-100 % unbefristet'],
    ['Installateur sanitaire / Installatrice sanitaire CFC', 'Facilità sanitaria', 'Sanitary facility', 'Sanitäreinrichtung', 'Installatore di impianti sanitari AFC (M/F)', 'Plumber CFC (M/F)', 'Sanitärinstallateur EFZ (m/w)'],
    ['Planificateur/trice-électricien(ne) CFC', 'Power planner', 'Power planner', 'Leistungsplaner', 'Pianificatore elettricista AFC (M/F)', 'Electrical planner CFC (M/F)', 'Elektroplaner EFZ (m/w)'],
    ['Cuisinière — AFP, CDD', 'Cuoco', 'Cooker', 'Koch', 'Cuoca CFP a tempo determinato', 'Cook AFP fixed-term contract', 'Köchin EBA befristet'],
    ['Polisseur(H/F)', 'Polizia', 'Policeman', 'Polizist', 'Lucidatore (M/F)', 'Polisher (M/F)', 'Polierer (m/w)'],
    ['Menuisier (CFC, 80-100%, H/F)', 'Menuisier', 'Carpen', 'Zimmermann', 'Falegname AFC 80-100 % (M/F)', 'Joiner CFC 80-100 % (M/F)', 'Schreiner EFZ 80-100 % (m/w)'],
    ['Installateur·trice sanitaire', 'Facilità sanitaria', 'Sanitary facility', 'Sanitäreinrichtung', 'Installatore di impianti sanitari (M/F)', 'Plumber (M/F)', 'Sanitärinstallateur (m/w)'],
    ['Électricien·ne de réseau', 'Elettricità', 'Electricity', 'Elektrizität', 'Elettricista per reti di distribuzione (M/F)', 'Power network electrician (M/F)', 'Netzelektriker (m/w)'],
    ['Serveur', 'Server', 'Server', 'Server', 'Cameriere', 'Waiter', 'Servicemitarbeiter'],
    ['Agent·e de nettoyage', 'Agente di manutenzione', 'Maintenance worker', 'Instandhaltung', 'Addetto alle pulizie (M/F)', 'Cleaner (M/F)', 'Reinigungskraft (m/w)'],
    ['Maçon·ne', 'Muratura', 'Masonry', 'Mauerwerk', 'Muratore (M/F)', 'Bricklayer (M/F)', 'Maurer (m/w)'],
    ['Planificateur/-trice-électricien', 'Power planner', 'Power planner', 'Leistungsplaner', 'Pianificatore elettricista (M/F)', 'Electrical planner (M/F)', 'Elektroplaner (m/w)'],
  ])('repairs %s independently of the body language and crawler', (title, it, en, de, expectedIt, expectedEn, expectedDe) => {
    const job = {
      ...fixture(), title, description: 'Préparation de la salle et plonge en cuisine de restaurant.', id: 'job-1', companyKey: 'other-crawler', sourceLang: 'de',
      titleByLocale: { fr: title, it, en, de },
    };
    const original = structuredClone(job);
    expect(repairJobTitleSemanticsInPlace(job)).toBe(3);
    expect(job).toEqual({ ...original, titleByLocale: { fr: title, it: expectedIt, en: expectedEn, de: expectedDe } });
    expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
  });

  it('requires the complete original role and preserves valid translations', () => {
    for (const job of [
      { title: 'Peintre en carrosserie', titleByLocale: { it: 'Verniciatore di carrozzeria' } },
      { title: 'Menuisier / Ébéniste (H/F)', titleByLocale: { it: 'Falegname / ebanista' } },
      { title: 'Décolleteur CNC - Metteur en train', titleByLocale: { it: 'Attrezzista CNC' } },
      { title: 'Responsable d’atelier', company: 'Polisseur SA', titleByLocale: { fr: 'Polisseur' } },
      { title: 'Menuisier (CFC, attrezzista)', titleByLocale: { it: 'Falegname AFC attrezzista' } },
      { title: 'Cuisinier', titleByLocale: { it: 'Cuoco', en: 'Chef', de: 'Küchenkoch' } },
      { title: 'Carreleur (H/F) 100%', titleByLocale: { it: 'Piastrellista 100% (M/F)', en: 'Tiler 100% (M/F)', de: 'Plattenleger 100 % (m/w)' } },
      { title: 'Plongeur', description: 'Missions de plongée', titleByLocale: { it: 'Subacqueo', en: 'Diver', de: 'Taucher' } },
      { title: 'Plongeur', description: 'Missions de plongée. Accès au restaurant.', titleByLocale: { it: 'Subacqueo', en: 'Diver', de: 'Taucher' } },
      { title: 'Serveur', description: 'Linux et virtualisation. Accès au restaurant.', titleByLocale: { it: 'Server', en: 'Server', de: 'Server' } },
      { title: 'Serveur', category: 'IT', description: 'Accès au restaurant.', titleByLocale: { it: 'Server', en: 'Server', de: 'Server' } },
      { title: 'Serveur', description: '', titleByLocale: { it: 'Server', en: 'Server', de: 'Server' } },
      { title: 'Lucidatore', originalTitle: 'Polisseur en horlogerie', titleByLocale: { fr: 'Polisseur' } },
      { title: 'Menuisier (80-100%)', titleByLocale: { it: 'Falegname 80-100%', en: 'Carpenter 80 – 100 %', de: 'Tischler 80-100 %' } },
      { title: 'Menuisier CFC 80,5%', titleByLocale: { it: 'Falegname AFC', en: 'Joiner CFC', de: 'Schreiner EFZ' } },
    ]) {
      const before = structuredClone(job);
      expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
      expect(job).toEqual(before);
    }
  });

  it('keeps equivalent translations when workload and qualification order differs', () => {
    const job = {
      title: 'Menuisier CFC 100%', originalTitle: 'Menuisier CFC 100%', sourceLang: 'fr',
      titleByLocale: {
        fr: 'Menuisier CFC 100%',
        it: 'Falegname 100% AFC',
        en: 'Joiner 100% CFC',
        de: 'Schreiner 100% EFZ',
      },
    };
    const before = structuredClone(job);

    expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
    expect(job).toEqual(before);
    expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
  });

  it('still repairs mismatched qualifications, workloads, and D/X gender markers', () => {
    const job = {
      title: 'Menuisier CFC 100% (H/F/D)', originalTitle: 'Menuisier CFC 100% (H/F/D)',
      titleByLocale: {
        fr: 'Menuisier CFC 100% (H/F/D)',
        it: 'Falegname 80% CFP (M/F/X)',
        en: 'Joiner 100% CFC (M/F/X)',
        de: 'Schreiner 100% EFZ (m/w/x)',
      },
    };

    expect(repairJobTitleSemanticsInPlace(job)).toBe(3);
    expect(job.titleByLocale).toEqual({
      fr: 'Menuisier CFC 100% (H/F/D)',
      it: 'Falegname AFC 100 % (M/F/D)',
      en: 'Joiner CFC 100 % (M/F/D)',
      de: 'Schreiner EFZ 100 % (m/w/d)',
    });
  });

  it('uses the original French title ahead of the localized Italian display title', () => {
    const job = {
      title: 'Cuoco', originalTitle: 'Cuisinier CFC', companyKey: 'seco-jobroom', sourceLang: 'de',
      titleByLocale: { fr: 'Cuo', it: 'Kaley Cuoco', en: 'Cooker', de: 'Cuisinier' },
    };
    expect(repairJobTitleSemanticsInPlace(job)).toBe(3);
    expect(job).toMatchObject({
      title: 'Cuoco', originalTitle: 'Cuisinier CFC',
      titleByLocale: { fr: 'Cuo', it: 'Cuoco AFC', en: 'Cook CFC', de: 'Koch EFZ' },
    });
    expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
  });

  it('uses an explicit original title when present and leaves the French slot as provided', () => {
    const job = {
      title: 'Polizist', originalTitle: 'Polisseur', sourceLang: 'de',
      titleByLocale: { fr: 'Polisseur H/F', de: 'Polizist' },
    };
    expect(repairJobTitleSemanticsInPlace(job)).toBe(3);
    expect(job).toEqual({
      title: 'Polizist', originalTitle: 'Polisseur', sourceLang: 'de',
      titleByLocale: { fr: 'Polisseur H/F', de: 'Polierer', it: 'Lucidatore', en: 'Polisher' },
    });
  });
});

describe('source-backed restaurant Crew semantic repair', () => {
  it('repairs corruptions without moving canonical URLs or aliases and is idempotent', () => {
    const job = fixture();
    const identity = JSON.stringify([job.slug, job.slugByLocale, job.previousSlugs]);
    expect(repairJobTitleSemanticsInPlace(job)).toBe(3);
    expect(Object.values(job.titleByLocale)).toEqual(['Crew', 'Crew', 'Crew', 'Crew']);
    expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
    expect(JSON.stringify([job.slug, job.slugByLocale, job.previousSlugs])).toBe(identity);
    job.titleByLocale.de = 'Vereinte Nationen';
    expect(repairJobTitleSemanticsInPlace(job)).toBe(1);
  });
  it('uses the original title when body source language points to a localized title slot', () => {
    const job = { ...fixture(), sourceLang: 'it', titleByLocale: { it: 'Equipaggio', de: 'Vereinte Nationen' } };
    expect(repairJobTitleSemanticsInPlace(job)).toBe(1);
    expect(job.titleByLocale).toEqual({ it: 'Equipaggio', de: 'Crew' });
    job.titleByLocale.it = 'Nazioni Unite';
    expect(repairJobTitleSemanticsInPlace(job)).toBe(1);
    expect(job.titleByLocale.it).toBe('Crew');
    expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
  });
  it('preserves genuine UN roles, aviation Crew and valid translations', () => {
    for (const job of [
      { ...fixture(), title: 'United Nations', titleByLocale: { fr: 'Nations Unies', en: 'United Nations' } },
      { ...fixture(), company: 'SWISS', url: 'https://careers.swiss.com/jobs/1' },
      { ...fixture(), titleByLocale: { fr: 'Crew', it: 'Collaboratore di ristorazione', en: 'Crew member' } },
    ]) {
      const before = structuredClone(job);
      expect(repairJobTitleSemanticsInPlace(job)).toBe(0);
      expect(job).toEqual(before);
    }
  });
  it('uses exact employer host evidence when company display name is abbreviated', () => {
    const job = { ...fixture(), company: 'McD' };
    expect(repairJobTitleSemanticsInPlace(job)).toBe(3);
    const unrelated = { ...fixture(), company: 'SWISS', url: 'https://jobs.mcdonalds.ch.example.org/job/1' };
    expect(repairJobTitleSemanticsInPlace(unrelated)).toBe(0);
  });
  it('repairs existing records with AI disabled without mutating the input', async () => {
    const original = fixture();
    const result = await enrichJobLocalesDCC(original, { aiLocalizationEnabled: false }, {});
    expect(result.titleByLocale.en).toBe('Crew');
    expect(original.titleByLocale.en).toBe('United Nations');
  });
  it('repairs the active assembly funnel', () => {
    const job = fixture();
    normalizeParsedJobsForSlice([job]);
    expect(job.titleByLocale.de).toBe('Crew');
  });
  it('persists historical repairs before aggregate caps and is repeatable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crew-title-repair-'));
    try {
      const file = join(dir, 'expired.json');
      const jobs = [{ ...fixture(), expiredAt: new Date(Date.now() - 86400000).toISOString() }];
      expect(normalizeAndPersistExpiredSlice(file, jobs)).toBeGreaterThan(0);
      expect(JSON.parse(readFileSync(file, 'utf8'))[0].titleByLocale.it).toBe('Crew');
      expect(normalizeAndPersistExpiredSlice(file, jobs)).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('source-backed Migros butcher-counter title repair', () => {
  it('uses the German source slot when the display title is already localized', () => {
    const job = {
      title: 'Assistente vendita servita da macelleria',
      company: 'Migros',
      titleByLocale: {
        de: 'Verkäufer*in Metzgerei bedient',
        it: 'Assistente vendita servita da macelleria',
      },
    };

    expect(migrosServiceCounterTitleSourceLang(job)).toBe('de');
    expect(repairMigrosServiceCounterTitleInPlace(job)).toBe(3);
    expect(job.titleByLocale).toMatchObject({
      de: 'Verkäufer*in Metzgerei bedient',
      it: 'Addetto/a alla vendita al banco macelleria',
      en: 'Meat Counter Sales Assistant',
      fr: 'Vendeur·euse au comptoir de boucherie',
    });
    expect(repairMigrosServiceCounterTitleInPlace(job)).toBe(0);
  });
});

describe('source-backed description brand repair', () => {
  function brandFixture() {
    return { ...fixture(), title: 'Crew Member', description: "Chez McDonald’s, bienvenue !",
      descriptionByLocale: { fr: "Chez McDonald’s, bienvenue !", en: "At McDonsons, welcome. Start at McDonkey's!", de: 'Bei McDonsons.' } };
  }
  it('changes only known brand spans and is idempotent', () => {
    const job = brandFixture();
    expect(repairJobDescriptionBrandsInPlace(job)).toBe(2);
    expect(job.descriptionByLocale.en).toBe('At McDonald’s, welcome. Start at McDonald’s!');
    expect(job.descriptionByLocale.de).toBe('Bei McDonald’s.');
    expect(job.descriptionByLocale.fr).toBe(job.description);
    expect(repairJobDescriptionBrandsInPlace(job)).toBe(0);
  });
  it('preserves original legitimate tokens, absent source anchors and unrelated employers', () => {
    for (const job of [
      { ...brandFixture(), descriptionByLocale: { fr: "McDonald’s and McDonsons", en: 'McDonsons' } },
      { ...brandFixture(), description: 'Restaurant', descriptionByLocale: { fr: 'Restaurant', en: 'McDonsons' } },
      { ...brandFixture(), company: 'Other restaurant', url: 'https://example.org/job' },
    ]) {
      const before = structuredClone(job);
      expect(repairJobDescriptionBrandsInPlace(job)).toBe(0);
      expect(job).toEqual(before);
    }
  });
  it('preserves URLs, markup attributes, schema and identities exactly', () => {
    const job = { ...brandFixture(), schema: { name: "McDonkey's" } };
    const protectedText = `<a title="x > McDonsons" href="/McDonsons/">Apply</a> <a title='x > McDonsons' href='/McDonsons/'>Apply</a> [Apply](/a(foo)/McDonsons/) https://example.org/McDonsons/`;
    job.descriptionByLocale.en = `At McDonsons. [McDonsons](/apply/) ${protectedText}`;
    const before = structuredClone(job);
    repairJobTranslationSemanticsInPlace(job);
    expect(job.descriptionByLocale.en).toBe(`At McDonald’s. [McDonald’s](/apply/) ${protectedText}`);
    expect(job.schema).toEqual(before.schema);
    expect(job.slugByLocale).toEqual(before.slugByLocale);
    expect(job.previousSlugs).toEqual(before.previousSlugs);
  });
  it('repairs disabled-AI and expired assembly paths without mutating source input', async () => {
    const original = brandFixture();
    const enriched = await enrichJobLocalesDCC(original, { aiLocalizationEnabled: false }, {});
    expect(enriched.descriptionByLocale.en).toBe('At McDonald’s, welcome. Start at McDonald’s!');
    expect(original.descriptionByLocale.en).toContain('McDonsons');
    const dir = mkdtempSync(join(tmpdir(), 'brand-repair-'));
    try {
      const file = join(dir, 'expired.json');
      const jobs = [{ ...brandFixture(), expiredAt: new Date(Date.now() - 86400000).toISOString() }];
      normalizeAndPersistExpiredSlice(file, jobs);
      expect(JSON.parse(readFileSync(file, 'utf8'))[0].descriptionByLocale.en).toBe(enriched.descriptionByLocale.en);
      expect(normalizeAndPersistExpiredSlice(file, jobs)).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
