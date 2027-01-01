import { describe, expect, it } from 'vitest';

import { buildCompanySearchSlug, companyFilterKey, employerOfCompanySlugFilter, getJobBoardCompanyRoutePrefix } from '@/components/community/JobBoard.tsx';

describe('JobBoard company route slugs', () => {
  it('localizes the company prefix by locale', () => {
    expect(getJobBoardCompanyRoutePrefix('it')).toBe('azienda');
    expect(getJobBoardCompanyRoutePrefix('en')).toBe('company');
    expect(getJobBoardCompanyRoutePrefix('de')).toBe('unternehmen');
    expect(getJobBoardCompanyRoutePrefix('fr')).toBe('entreprise');
  });

  it('builds localized company search slugs instead of hardcoded Italian ones', () => {
    expect(buildCompanySearchSlug('USI - Universita della Svizzera italiana', undefined, 'en')).toBe('company-usi-universita-della-svizzera-italiana');
    expect(buildCompanySearchSlug('USI - Universita della Svizzera italiana', undefined, 'de')).toBe('unternehmen-usi-universita-della-svizzera-italiana');
    expect(buildCompanySearchSlug('USI - Universita della Svizzera italiana', undefined, 'fr')).toBe('entreprise-usi-universita-della-svizzera-italiana');
  });

  it('sends every declared name of an employer to one page and one filter option', () => {
    for (const name of ['Coop', 'Coop Genossenschaft']) {
      expect(buildCompanySearchSlug(name, 'coop-ticino', 'it')).toBe('azienda-coop');
      expect(companyFilterKey(name)).toBe(companyFilterKey('Coop'));
    }
    expect(employerOfCompanySlugFilter('azienda-coop-genossenschaft')).toBe('coop');
    expect(employerOfCompanySlugFilter('unternehmen-coop-city')).toBe('coop-city');
    expect(companyFilterKey('Coop City')).not.toBe(companyFilterKey('Coop'));
    // The saved filter is the name in lower case: an accent does not split it from its employer.
    expect(companyFilterKey('cornèr banca')).toBe(companyFilterKey('Cornèr Banca SA'));
  });
});
