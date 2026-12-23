import { describe, expect, it } from 'vitest';

import { CAREER_LANDING_COPY } from '../build-plugins/careerLandingsCopy';
import { CAREER_LOCALES } from '../build-plugins/careerLandingsData';

const COMPETITION_REF = /\b\d{1,3}\/\d{2}\b/g;
// Quoted by the copy as an example of the reference format, not as a live notice.
const REFERENCE_FORMAT_EXAMPLE = '23/26';

describe('career competition copy provenance', () => {
  it.each(CAREER_LOCALES)(
    'does not hard-code live competition references in the competitions copy (%s)',
    (locale) => {
      const copy = JSON.stringify(CAREER_LANDING_COPY[locale]['concorsi-pubblici-lugano']);
      const refs = copy.match(COMPETITION_REF) ?? [];

      expect(refs.filter((ref) => ref !== REFERENCE_FORMAT_EXAMPLE)).toEqual([]);
    },
  );
});
