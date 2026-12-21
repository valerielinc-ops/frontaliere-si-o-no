import { describe, expect, it } from 'vitest';
import { createJobPageUrlResolver } from '../scripts/lib/job-page-url.mjs';
import { buildJobPagesManifest, createJobPagesManifestLookup } from '../build-plugins/shared/jobPagesManifest.mjs';
import { readFileSync } from 'node:fs';

const cantonSlugFile = JSON.parse(readFileSync('data/canton-url-slugs.json', 'utf8'));
const municipalitiesFile = JSON.parse(readFileSync('data/canton-municipalities.json', 'utf8'));
const localePathPrefix = (locale: string) => (locale === 'it' ? '' : `/${locale}`);
const jobPageUrl = createJobPageUrlResolver({
  cantonSlugFile, municipalitiesFile, baseUrl: 'https://example.test', localePathPrefix,
});
const job = { canton: 'TI', location: 'Lugano', slug: 'ingegnere-esempio-lugano' };

describe('createJobPageUrlResolver', () => {
  it('termina con lo slash finale, in ogni lingua, e senza slug restituisce null', () => {
    for (const locale of ['it', 'en', 'de', 'fr']) {
      const url = jobPageUrl(job, locale);
      expect(url).toMatch(/\/ingegnere-esempio-lugano\/$/);
      expect(url).not.toMatch(/\/\/$/);
    }
    expect(jobPageUrl({ ...job, slug: '' }, 'it')).toBeNull();
  });

  it('il controllo «pagina online» riconosce la pagina nel manifest, che elenca i percorsi senza slash', () => {
    const url = jobPageUrl(job, 'en') as string;
    const dir = new URL(url).pathname.replace(/[^/]+\/$/, '').replace(/\/$/, '');
    // Formato vero del manifest: chiave = cartella senza slash finale, valore = slug.
    const manifest = buildJobPagesManifest({ paths: [`${dir}/ingegnere-esempio-lugano`, `${dir}/altro-annuncio`] });
    expect(Object.keys(manifest.pages)).toEqual([dir]);
    const lookup = createJobPagesManifestLookup(manifest)!;
    expect(lookup.has(url)).toBe(true);
    expect(lookup.has(`${url}?utm_source=x`)).toBe(true);
    expect(lookup.has(url.replace('ingegnere-esempio-lugano', 'scaduto'))).toBe(false);
  });

  it.each([
    ['en', 'find-jobs-ticino'],
    ['de', 'jobs-im-tessin'],
    ['fr', 'trouver-emploi-tessin'],
  ] as const)('%s uses the master when its localized slug is blank and Italian differs', (locale, section) => {
    const routeOwner = {
      ...job,
      slug: 'master-job-route',
      slugByLocale: { it: 'italian-canonical-route', [locale]: '  ' },
    };

    expect(jobPageUrl(routeOwner, locale)).toBe(
      `https://example.test/${locale}/${section}/master-job-route/`,
    );
  });

  it.each([
    ['en', 'find-jobs-ticino'],
    ['de', 'jobs-im-tessin'],
    ['fr', 'trouver-emploi-tessin'],
  ] as const)('%s uses the master when its localized slug is missing and Italian differs', (locale, section) => {
    const routeOwner = {
      ...job,
      slug: 'master-job-route',
      slugByLocale: { it: 'italian-canonical-route' },
    };

    expect(jobPageUrl(routeOwner, locale)).toBe(
      `https://example.test/${locale}/${section}/master-job-route/`,
    );
  });
});
