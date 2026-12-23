import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SECTOR_HUB_DISPLAY,
  SECTOR_HUB_KEYS,
  buildSectorHubSeo,
  buildSectorProse,
  loadSectorProseData,
} from '../build-plugins/jobSectorLanding';
import { sectorEvidenceSentence, sectorHubEvidence } from '../build-plugins/shared/sectorHubEvidence';
import type { JobBoardLocale } from '../build-plugins/jobBoardSeoPure';
import { findGermanTransliterations } from '../scripts/lib/german-orthography.mjs';
import { findUnaccentedItalianForms } from '../scripts/lib/italian-orthography.mjs';

const LOCALES: readonly JobBoardLocale[] = ['it', 'en', 'de', 'fr'];
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const JOBS = [
  { company: 'Trasporti Alfa', location: 'Stabio', postingDateSource: 'reported', datePosted: daysAgo(3) },
  { company: 'TRASPORTI ALFA', location: 'Stabio', postingDateSource: 'reported', datePosted: daysAgo(9) },
  { company: 'Trasporti Alfa', location: 'Cadenazzo', postingDateSource: 'reported', datePosted: daysAgo(20) },
  { company: 'Magazzini Beta', location: 'Stabio', postingDateSource: 'reported', datePosted: daysAgo(5) },
];

const PROSE = loadSectorProseData(resolve(__dirname, '..'));
const plain = (html: string) => html
  .replace(/<[^>]+>/g, '\n').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** Every text a sector page prints besides the ads: intro, FAQ, meta description and the prose block. */
function sectorCopy(locale: JobBoardLocale, sector: (typeof SECTOR_HUB_KEYS)[number], jobs: typeof JOBS): string {
  const evidence = sectorHubEvidence(jobs);
  const seo = buildSectorHubSeo(locale, sector, jobs.length, 2026, evidence);
  const prose = buildSectorProse(sector, locale, SECTOR_HUB_DISPLAY[locale][sector], PROSE, evidence);
  return [seo.title, seo.desc, seo.h1, seo.intro, ...seo.faq.flatMap((f) => [f.question, f.answer]), plain(prose.html)].join('\n');
}
const eachSectorPage = (check: (copy: string, where: string, locale: JobBoardLocale) => void) => {
  for (const locale of LOCALES) {
    for (const sector of SECTOR_HUB_KEYS) check(sectorCopy(locale, sector, JOBS), `${locale} ${sector}`, locale);
  }
};
/** Names the old copy printed on every page of a sector, whatever its listing contained. */
const HAND_PICKED_EMPLOYERS = /\b(?:Migros|Coop|Lidl|Manor|DHL|FedEx|UPS|EOC|FART|AutoPostale|Swisscom|UBS|Cornèr|Banca\s?Stato|Cardada|OSCAM|RIS)\b/;

describe('sector hub — the copy of every real sector, in four languages', () => {
  it('names only the employers of its own listing', () => {
    eachSectorPage((copy, where) => expect(copy, where).not.toMatch(HAND_PICKED_EMPLOYERS));
    expect('grande distribuzione (Migros, Coop, Lidl), corrieri (DHL, FedEx, UPS)').toMatch(HAND_PICKED_EMPLOYERS);
  });

  it('a figure outside the salary bands carries its source and its year', () => {
    const unsourced = (text: string) => text
      .split(/(?<=[.!?])\s+(?=\p{Lu})/u)
      .filter((sentence) => /\d/.test(sentence) && !/\((?:Fonte|Source|Quelle)\s?: [^)]*20\d\d\)/.test(sentence));
    expect(Object.keys(PROSE).length).toBeGreaterThan(10);
    for (const [sector, byLocale] of Object.entries(PROSE)) {
      for (const locale of LOCALES) {
        const entry = byLocale[locale];
        expect(entry, `${locale} ${sector}`).toBeTruthy();
        expect(unsourced(`${entry?.intro} ${entry?.requirements}`), `${locale} ${sector}`).toEqual([]);
        // Bands are estimates, or come from a named source.
        if (/\d/.test(entry?.salaryRange ?? '')) {
          expect(entry?.salaryRange, `${locale} ${sector}`).toMatch(/Stima|estimate|Schätzung|Estimation|\((?:Fonte|Source|Quelle)\s?: [^)]*20\d\d\)/);
        }
      }
    }
    expect(unsourced('Il settore conta oltre 6.500 lavoratori. La domanda cresce del 5% annuo.')).toHaveLength(2);
  });

  it('writes umlauts and accents', () => {
    const missingAccent = /\b(?:mensilita|anzianita|responsabilita|indennita|sanita|qualita|attivita|difficolta|disponibilita|possibilita|stagionalita|localita)\b|(?:^|[.!?]\s)E (?:richiest|necessari|obbligatori|indispensabil)|\be (?:richiest[oa]|obbligatori[oa]|indispensabile|essenziale|possibile accedere|un nodo|una colonna)/m;
    eachSectorPage((copy, where, locale) => {
      if (locale === 'de') expect(findGermanTransliterations(copy), where).toEqual([]);
      if (locale === 'it') {
        expect(findUnaccentedItalianForms(copy), where).toEqual([]);
        expect(copy, where).not.toMatch(missingAccent);
      }
    });
    for (const old of ['e obbligatoria la patente', 'E richiesto il diploma', 'scatti di anzianita', 'Il Ticino e un nodo strategico']) {
      expect(old).toMatch(missingAccent);
    }
  });

  it('says each thing once: no repeated sentence, no paragraph used as padding', () => {
    const repeatedLines = (copy: string) => {
      const sentences = copy.split(/\n|(?<=[.!?])\s+(?=\p{Lu})/u).map((s) => s.trim()).filter((s) => s.split(/\s+/).length > 7);
      return sentences.filter((s, i) => sentences.indexOf(s) !== i);
    };
    for (const locale of LOCALES) {
      for (const sector of SECTOR_HUB_KEYS) {
        for (const jobs of [[], JOBS]) {
          const evidence = sectorHubEvidence(jobs);
          const intro = buildSectorHubSeo(locale, sector, jobs.length, 2026, evidence).intro;
          const prose = buildSectorProse(sector, locale, SECTOR_HUB_DISPLAY[locale][sector], PROSE, evidence);
          expect(prose.wordCount, `${locale} ${sector}`).toBeGreaterThanOrEqual(200);
          expect(repeatedLines(`${intro}\n${plain(prose.html)}`), `${locale} ${sector}`).toEqual([]);
          expect(plain(prose.html), `${locale} ${sector}`).not.toContain(sectorEvidenceSentence(evidence, locale));
        }
      }
    }
  });
});

describe('German orthography check', () => {
  it('finds transliterated umlauts', () => {
    expect(findGermanTransliterations('beschaeftigt ueber 4.100 Grenzgaenger mit Fuehrerschein, Loehne, Zuerich, Muell'))
      .toEqual(['beschaeftigt', 'ueber', 'Grenzgaenger', 'Fuehrerschein', 'Loehne', 'Zuerich', 'Muell']);
  });

  it('leaves real words alone', () => {
    expect(findGermanTransliterations(
      'neue Quellensteuer, Bauer, Mauer, Dauer, Frauen, aktuell, manuell, individuell, eventuell, visuell, zuerst, zueinander, bequem, betreuen, soeben, Koeffizient, Quelle, Steuererklärung, Führerausweis',
    )).toEqual([]);
  });
});

describe('sector hub — who publishes is read from the listing', () => {
  it('the intro names the employers of its listing, with their ads', () => {
    const evidence = sectorHubEvidence(JOBS);
    for (const locale of LOCALES) {
      for (const sector of SECTOR_HUB_KEYS) {
        const { intro } = buildSectorHubSeo(locale, sector, JOBS.length, 2026, evidence);
        expect(intro, `${locale} ${sector}`).toContain('Trasporti Alfa (3)');
      }
    }
  });

  it('says how many ads, how many employers and the date of the newest one', () => {
    const evidence = sectorHubEvidence([...JOBS, { company: 'Gamma', location: 'Lugano' }, { company: 'Delta', location: 'Lugano' }]);
    expect(evidence).toMatchObject({ jobCount: 6, employerCount: 4, latestDay: daysAgo(3), topCities: ['Stabio', 'Lugano', 'Cadenazzo'] });
    const sentence = sectorEvidenceSentence(evidence, 'it');
    expect(sentence).toContain('6 annunci attivi di 4 datori di lavoro');
    expect(sentence).toContain('Offerta più recente pubblicata');
  });

  it('counts one employer once, whatever the spacing or the case', () => {
    const evidence = sectorHubEvidence([{ company: 'Trasporti  Alfa' }, { company: ' trasporti alfa ' }, { company: 'Trasporti Alfa' }]);
    expect(evidence.employerCount).toBe(1);
    expect(evidence.topEmployers).toEqual([{ name: 'Trasporti Alfa', count: 3 }]);
  });

  it('with no ads it names nobody', () => {
    for (const locale of LOCALES) {
      const sentence = sectorEvidenceSentence(sectorHubEvidence([]), locale);
      expect(sentence.length).toBeGreaterThan(20);
      expect(sentence).not.toMatch(/undefined|\b0\b/);
    }
  });

  it('the count in the title speaks the language of the page', () => {
    const title = (locale: JobBoardLocale) => buildSectorHubSeo(locale, 'logistica', 42, 2026).title;
    expect(title('it')).toContain('42 offerte');
    expect(title('en')).toContain('42 openings');
    expect(title('de')).toContain('42 Stellen');
    expect(title('fr')).toContain('42 offres');
  });

  it('a sector without its own text carries no unsourced pay gap or trend, and stays above 200 words', () => {
    for (const locale of LOCALES) {
      for (const jobs of [[], JOBS]) {
        const block = buildSectorProse('settore-senza-scheda', locale, SECTOR_HUB_DISPLAY[locale].logistica, {}, sectorHubEvidence(jobs));
        expect(block.wordCount).toBeGreaterThanOrEqual(200);
        expect(block.html).not.toMatch(/30-50|79[.,  ]000|crescita moderata|growing moderately|wachsen je nach|progressent moderement/);
      }
    }
  });
});
