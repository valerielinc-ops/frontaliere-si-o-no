// @vitest-environment node
/**
 * «2501 Biel»: the bare name is also a Valais hamlet (3989 Biel), the code in
 * front of it is in the area of Biel/Bienne (BE). Physio swiss vacancies were
 * published in Valais, and archived rows without a canton lost the posting.
 */
import { describe, expect, it } from 'vitest';
import { unambiguousArchivedCanton } from '../build-plugins/shared/archivedRecordCanton';
import { resolveSourceBackedSwissGeography } from '../scripts/lib/prospector/location-evidence.mjs';

const canton = (value: Record<string, string>) => resolveSourceBackedSwissGeography(value)?.canton;

describe('a double-named town written with its postal code', () => {
  it.each(['2501', '2502', '2503', '2504'])('%s Biel is Bern when the vacancy is read', (postalCode) => {
    expect(canton({ location: `${postalCode} Biel`, addressLocality: 'Biel', postalCode })).toBe('BE');
  });

  it('keeps the Valais hamlet for its own code or a written canton', () => {
    expect(canton({ location: '3989 Biel', addressLocality: 'Biel', postalCode: '3989' })).toBe('VS');
    expect(canton({ location: 'Biel', addressLocality: 'Biel', addressRegion: 'VS', postalCode: '3989' })).toBe('VS');
  });

  it('proves the canton of an archived row that records none', () => {
    expect(unambiguousArchivedCanton({ location: '2501 Biel', postalCode: '2501', salaryCurrency: 'CHF' })).toBe('BE');
    expect(unambiguousArchivedCanton({ location: '2501 Bienne', postalCode: '2501', salaryCurrency: 'CHF' })).toBe('BE');
  });

  it('proves nothing from a code of a third area, or from the bare name', () => {
    expect(unambiguousArchivedCanton({ location: '8001 Biel', salaryCurrency: 'CHF' })).toBeNull();
    expect(unambiguousArchivedCanton({ location: 'Biel', salaryCurrency: 'CHF' })).toBeNull();
  });
});
