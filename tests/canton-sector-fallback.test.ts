import { describe, expect, it } from 'vitest';
import { jobMatchesSector } from '../build-plugins/jobSectorLanding';
import { findSimilarSectorJobs, recoverLocalSectorJobs, renderSimilarSectorJobs } from '../build-plugins/shared/cantonSectorFallback';

describe('canton sector recovery', () => {
  it('uses explicit employer industry across locales and preserves the energy boundary', () => {
    const job = { title: 'Responsable de projet', sector: 'Lusso / Orologeria' };
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(jobMatchesSector(job, 'orologeria', locale)).toBe(true);
      expect(jobMatchesSector({ ...job, sector: 'Industria e tecnologia (energia)' }, 'energia', locale)).toBe(false);
    }
  });

  it('prefers translated titles and reserves strong descriptions for empty title results', () => {
    const translated = { title: 'Collaborateur spécialisé', titleByLocale: { de: 'Uhrmacher EFZ' } };
    const qualified = { description: 'Voraussetzung ist ein Abschluss als Uhrmacher EFZ.' };
    const generic = { description: 'Vous travaillerez avec notre équipe et nos clients.' };
    expect(jobMatchesSector(translated, 'orologeria', 'fr')).toBe(false);
    expect(recoverLocalSectorJobs([translated, qualified], 'orologeria')).toEqual({ jobs: [translated], signal: 'title' });
    expect(recoverLocalSectorJobs([generic, qualified], 'orologeria')).toEqual({ jobs: [qualified], signal: 'description' });
  });

  it('rejects a translated software architect for the building profession', () => {
    expect(recoverLocalSectorJobs([{ titleByLocale: { en: 'IT Infrastructure Architect' } }], 'architetti').jobs).toEqual([]);
  });

  it('prefers bordering cantons and falls back to local related sectors without duplicates', () => {
    const neighbor = { id: 'vd' };
    const other = { id: 'zh' };
    const local = { id: 'ge' };
    const jobs = (canton: string, sector: string) => {
      if (canton === 'VD' && sector === 'cuochi') return [neighbor];
      if (canton === 'ZH' && sector === 'cuochi') return [other];
      if (canton === 'GE' && (sector === 'hotel' || sector === 'ristorazione')) return [local];
      return [];
    };
    expect(findSimilarSectorJobs('GE', 'cuochi', jobs)).toEqual({ jobs: [neighbor], source: 'neighbors' });
    expect(findSimilarSectorJobs('GE', 'cuochi', (c, s) => c === 'VD' ? [] : jobs(c, s)))
      .toEqual({ jobs: [local], source: 'related' });
  });

  it('adds suggestions to a short list without repeating the listed jobs', () => {
    const listed = [{ id: 'ge-1' }, { id: 'ge-2' }];
    const local = { id: 'ge-3' };
    const neighbor = { id: 'vd' };
    const related = (canton: string, sector: string) =>
      canton === 'GE' && (sector === 'hotel' || sector === 'ristorazione') ? [listed[1], local] : [];
    expect(findSimilarSectorJobs('GE', 'cuochi', related, listed)).toEqual({ jobs: [local], source: 'related' });
    // A neighbor that only repeats listed jobs has nothing to add: the related sectors do.
    expect(findSimilarSectorJobs('GE', 'cuochi', (c, s) => c === 'VD' ? [listed[0]] : related(c, s), listed))
      .toEqual({ jobs: [local], source: 'related' });
    expect(findSimilarSectorJobs('GE', 'cuochi', (c, s) => c === 'VD' ? [listed[0], neighbor] : related(c, s), listed))
      .toEqual({ jobs: [neighbor], source: 'neighbors' });
  });

  it.each([
    ['it', 'Annunci simili', 'cantoni confinanti', 'settori affini'],
    ['en', 'Similar job listings', 'neighboring cantons', 'related sectors'],
    ['de', 'Ähnliche Stellenangebote', 'Nachbarkantonen', 'verwandten Branchen'],
    ['fr', 'Offres similaires', 'cantons voisins', 'secteurs proches'],
  ] as const)('labels the origin of suggestions in %s', (locale, title, neighbors, related) => {
    const cards = '<li><a href="/offerte/test/">Test</a></li>';
    const html = renderSimilarSectorJobs(locale, 'neighbors', cards);
    expect(html).toContain('<h2 id="similar-sector-jobs">' + title);
    expect(html).toContain(neighbors);
    expect(html).toContain(cards);
    expect(html).not.toContain('application/ld+json');
    expect(renderSimilarSectorJobs(locale, 'related', cards)).toContain(related);
    expect(renderSimilarSectorJobs(locale, 'neighbors', '')).toBe('');
  });
});
