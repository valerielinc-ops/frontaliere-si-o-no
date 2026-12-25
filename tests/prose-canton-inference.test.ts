// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { __testables } from '../scripts/lib/shared-jobs-crawler.mjs';
import {
  inferSwissTargetCanton,
  inferSwissTargetCantonFromProse,
} from '../scripts/lib/target-swiss-locations.mjs';

// #23362: a region label that is no municipality ("Limmattal") left the canton
// to the description, where the German word "alle" is the Jura village Alle.
describe('canton inferred from posting prose', () => {
  const description = 'Wir bieten allen Mitarbeitenden faire Bedingungen: alle Filialen, ein starkes Team und eine gründliche Einarbeitung.';

  it('never takes the canton from an everyday word of the description', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = __testables.toJobFromJsonLd(
      {
        '@type': 'JobPosting',
        title: 'Verkäufer/in 30-50% in der Region Limmattal',
        description,
        hiringOrganization: { name: 'JYSK' },
        jobLocation: { '@type': 'Place', address: { addressCountry: 'CH', addressLocality: 'Limmattal' } },
      },
      'JYSK',
      'https://jobs.de.jysk.ch/offene-stellen/verkauf-region-limmattal',
    );
    expect(result?.job?.canton ?? '').not.toBe('JU');
    expect(inferSwissTargetCantonFromProse(description)).toBe('');
  });

  it('keeps a town written with its canton, and leaves location fields alone', () => {
    expect(inferSwissTargetCantonFromProse('Arbeitsort Laufen (BL), alle Pensen')).toBe('BL');
    expect(inferSwissTargetCantonFromProse('Standort in Winterthur für alle')).toBe('ZH');
    expect(inferSwissTargetCanton('Alle')).toBe('JU');
  });
});
