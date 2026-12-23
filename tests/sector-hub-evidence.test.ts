import { describe, expect, it } from 'vitest';
import {
  SECTOR_HUB_DISPLAY,
  SECTOR_HUB_KEYS,
  buildSectorHubSeo,
  buildSectorProse,
} from '../build-plugins/jobSectorLanding';
import { sectorEvidenceSentence, sectorHubEvidence } from '../build-plugins/shared/sectorHubEvidence';
import type { JobBoardLocale } from '../build-plugins/jobBoardSeoPure';

const LOCALES: readonly JobBoardLocale[] = ['it', 'en', 'de', 'fr'];
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const JOBS = [
  { company: 'Trasporti Alfa', location: 'Stabio', postingDateSource: 'reported', datePosted: daysAgo(3) },
  { company: 'TRASPORTI ALFA', location: 'Stabio', postingDateSource: 'reported', datePosted: daysAgo(9) },
  { company: 'Trasporti Alfa', location: 'Cadenazzo', postingDateSource: 'reported', datePosted: daysAgo(20) },
  { company: 'Magazzini Beta', location: 'Stabio', postingDateSource: 'reported', datePosted: daysAgo(5) },
];

describe('sector hub — who publishes is read from the listing', () => {
  it('no sector page names employers that are not in its listing', () => {
    const evidence = sectorHubEvidence(JOBS);
    for (const locale of LOCALES) {
      for (const sector of SECTOR_HUB_KEYS) {
        const { intro } = buildSectorHubSeo(locale, sector, JOBS.length, 2026, evidence);
        expect(intro, `${locale} ${sector}`).toContain('Trasporti Alfa (3)');
        expect(intro, `${locale} ${sector}`).not.toMatch(/scuole e cooperative ticinesi|rete EOC|OSCAM|RIS Lugano|Pregassona/);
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

  it('with no ads it names nobody', () => {
    for (const locale of LOCALES) {
      const sentence = sectorEvidenceSentence(sectorHubEvidence([]), locale);
      expect(sentence.length).toBeGreaterThan(30);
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

  it('the prose carries no unsourced pay gap, trend or head count, and stays above 200 words', () => {
    for (const locale of LOCALES) {
      for (const jobs of [[], JOBS]) {
        const block = buildSectorProse('settore-senza-scheda', locale, SECTOR_HUB_DISPLAY[locale].logistica, {}, sectorHubEvidence(jobs));
        expect(block.wordCount).toBeGreaterThanOrEqual(200);
        expect(block.html).not.toMatch(/30-50|79[.,  ]000|crescita moderata|growing moderately|wachsen je nach|progressent moderement/);
      }
    }
  });
});
