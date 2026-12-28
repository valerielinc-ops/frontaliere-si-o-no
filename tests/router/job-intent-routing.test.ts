import { describe, expect, it } from 'vitest';
import { parsePath } from '@/services/router';

describe('job intent landing routing', () => {
  it('keeps the canonical Ticino intent URL as a static overlay', () => {
    const parsed = parsePath('/cerca-lavoro-ticino/lavoro-tedesco-ticino/');

    expect(parsed).toMatchObject({
      locale: 'it',
      route: {
        activeTab: 'job-board',
        jobBoardCanton: 'TI',
        staticOverlay: true,
      },
    });
    expect(parsed.redirectTo).toBeUndefined();
  });

  it('redirects a Ticino intent slug written in another locale to its localized page', () => {
    const parsed = parsePath('/en/find-jobs-ticino/lavoro-tedesco-ticino/');

    expect(parsed.redirectTo).toBe('/en/find-jobs-ticino/german-speaking-jobs-ticino/');
    expect(parsed.route.jobBoardCanton).toBe('TI');
    expect(parsed.route.staticOverlay).toBe(true);
  });

  it('redirects intent pages nested under another canton to the emitted Ticino page', () => {
    const parsed = parsePath('/cerca-lavoro-san-gallo/lavoro-tedesco-ticino/');

    expect(parsed.redirectTo).toBe('/cerca-lavoro-ticino/lavoro-tedesco-ticino/');
    expect(parsed.route.jobBoardCanton).toBe('TI');
    expect(parsed.route.staticOverlay).toBe(true);
  });

  it.each([
    ['it', '/cerca-lavoro-ticino/lavoro-weekend-ticino/'],
    ['en', '/en/find-jobs-ticino/weekend-jobs-ticino/'],
    ['de', '/de/jobs-im-tessin/wochenendjobs-tessin/'],
    ['fr', '/fr/trouver-emploi-tessin/emplois-week-end-tessin/'],
  ])('serves the canonical %s weekend page as a static overlay', (locale, path) => {
    const parsed = parsePath(path);
    expect(parsed).toMatchObject({
      locale,
      route: { activeTab: 'job-board', jobBoardCanton: 'TI', staticOverlay: true },
    });
    expect(parsed.redirectTo).toBeUndefined();
  });

  it('redirects the wrong locale or canton to the Ticino weekend route', () => {
    expect(parsePath('/en/find-jobs-ticino/lavoro-weekend-ticino/').redirectTo)
      .toBe('/en/find-jobs-ticino/weekend-jobs-ticino/');
    expect(parsePath('/cerca-lavoro-san-gallo/lavoro-weekend-ticino/').redirectTo)
      .toBe('/cerca-lavoro-ticino/lavoro-weekend-ticino/');
  });

  it.each([
    '/cerca-lavoro-ticino/ricerca-part-time/',
    '/cerca-lavoro-san-gallo/ricerca-part-time/',
  ])('redirects the part-time search alias %s to the existing editorial landing', (path) => {
    expect(parsePath(path).redirectTo)
      .toBe('/cerca-lavoro-ticino/lavoro-part-time-ticino/');
  });

  it('redirects the commessa search alias to the existing editorial page', () => {
    expect(parsePath('/cerca-lavoro-ticino/ricerca-commessa/').redirectTo)
      .toBe('/ricerca/offerte-lavoro-ticino-commessa/');
  });
});
