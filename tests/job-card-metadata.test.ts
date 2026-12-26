import { describe, expect, it } from 'vitest';
import { formatJobContractLabel } from '@/services/jobs/jobCardMetadata';

describe('etichetta del contratto', () => {
  it('il valore canonico «apprenticeship» resta un contratto dichiarato, in quattro lingue', () => {
    expect((['it', 'en', 'de', 'fr'] as const).map((locale) => formatJobContractLabel('apprenticeship', locale)))
      .toEqual(['Apprendistato', 'Apprenticeship', 'Lehrstelle', 'Apprentissage']);
  });

  it('senza un contratto dichiarato non inventa un’etichetta', () => {
    expect(formatJobContractLabel(undefined, 'it', 'Elettromeccanico')).toBeNull();
    expect(formatJobContractLabel('', 'it', 'Apprenticeship Manager')).toBeNull();
  });
});
