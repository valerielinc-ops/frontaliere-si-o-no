import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deriveLocalizedJobSlug, type JobListing } from '@/components/community/JobBoard';
import type { Locale } from '@/services/i18n';

const SOURCE = readFileSync(resolve(__dirname, '../components/community/JobBoard.tsx'), 'utf8');
const LOCALES = ['en', 'de', 'fr'] as const;

function routeJob(locale: Locale, localizedSlug?: string): JobListing {
  return {
    id: 'auth-return-job',
    slug: 'master-auth-return-route',
    slugByLocale: localizedSlug === undefined ? {} : { [locale]: localizedSlug },
    title: 'Nurse',
    company: 'Example hospital',
    location: 'Lugano',
  } as unknown as JobListing;
}

describe('JobBoard post-auth return routes', () => {
  it.each(LOCALES)('falls back to the emitted master route for missing or blank %s slug', (locale) => {
    expect(deriveLocalizedJobSlug(routeJob(locale), locale)).toBe('master-auth-return-route');
    expect(deriveLocalizedJobSlug(routeJob(locale, '   '), locale)).toBe('master-auth-return-route');
  });

  it.each(LOCALES)('keeps the current localized route for nonblank %s slug', (locale) => {
    expect(deriveLocalizedJobSlug(routeJob(locale, `${locale}-auth-route`), locale)).toBe(`${locale}-auth-route`);
  });

  it('uses the same derived slug in modal and inline LinkedIn return URLs', () => {
    const slugResolver = 'const jobSlug = deriveLocalizedJobSlug(job, locale);';
    const returnUrl = "signInWithLinkedIn(`${prefix}/${section}/${jobSlug}/`).replace(/\\/+/g, '/')";

    expect(SOURCE.split(slugResolver)).toHaveLength(3);
    expect(SOURCE.split(returnUrl)).toHaveLength(3);
    expect(SOURCE).not.toContain('const jobSlug = job.slugByLocale?.[locale] ?? job.slug;');
  });
});
