import { describe, expect, it } from 'vitest';
import { ANNUAL_RECURRING_JOB_ROUTES, applyAnnualRecurringJobRoutes } from '../scripts/lib/annual-recurring-job-routes.mjs';

const row = (slugs: Record<string, string> = { it: 'old-it', en: 'old-en', de: 'old-de', fr: 'old-fr' }) => ({
  companyKey: 'example-canton', titlePattern: /^general competition \d{4} administrative staff/i, slugs,
});
const posting = (overrides = {}) => ({
  id: 'new-edition',
  companyKey: 'example-canton',
  title: 'General competition 2027 Administrative staff',
  slug: 'new-it',
  slugByLocale: { it: 'new-it', en: 'new-en', de: 'new-de', fr: 'new-fr' },
  previousSlugsByLocale: {} as Record<string, string[]>,
  previousSlugs: [] as string[],
  ...overrides,
});

describe('annual recurring job routes', () => {
  it('gives the new edition the yearly address and redirects the fresh one', () => {
    const jobs = [posting({ previousSlugsByLocale: { en: ['older-en', 'old-en'] }, previousSlugs: ['older-en', 'old-en'] })];
    expect(applyAnnualRecurringJobRoutes(jobs, [row()])).toBe(1);
    expect(jobs[0]).toMatchObject({
      slug: 'old-it',
      slugByLocale: { it: 'old-it', en: 'old-en', de: 'old-de', fr: 'old-fr' },
      previousSlugsByLocale: { it: ['new-it'], en: ['older-en', 'new-en'], de: ['new-de'], fr: ['new-fr'] },
      previousSlugs: ['older-en', 'new-it', 'new-en', 'new-de', 'new-fr'],
    });
  });

  it('changes nothing on the second pass', () => {
    const jobs = [posting()];
    applyAnnualRecurringJobRoutes(jobs, [row()]);
    const first = structuredClone(jobs);
    expect(applyAnnualRecurringJobRoutes(jobs, [row()])).toBe(0);
    expect(jobs).toEqual(first);
  });

  it.each([
    ['two editions are open', [posting(), posting({ id: 'second', slug: 'other-it' })]],
    ['the vacancy is another competition', [posting({ title: 'General competition 2027 Kitchen help' })]],
    ['another vacancy uses the address', [posting(), posting({ id: 'owner', title: 'Clerk', slugByLocale: { it: 'old-it' } })]],
    ['another vacancy redirects the address', [posting(), posting({ id: 'owner', title: 'Clerk', slugByLocale: {}, previousSlugs: ['old-fr'] })]],
  ])('leaves the slice alone when %s', (_case, jobs) => {
    const before = structuredClone(jobs);
    expect(applyAnnualRecurringJobRoutes(jobs, [row()])).toBe(0);
    expect(jobs).toEqual(before);
  });

  it('keeps the fresh address in a language the archive does not have', () => {
    const jobs = [posting()];
    expect(applyAnnualRecurringJobRoutes(jobs, [row({ it: 'old-it', fr: 'old-fr' })])).toBe(1);
    expect(jobs[0].slugByLocale).toEqual({ it: 'old-it', en: 'new-en', de: 'new-de', fr: 'old-fr' });
    expect(jobs[0].previousSlugsByLocale).toEqual({ it: ['new-it'], fr: ['new-fr'] });
  });

  it('starts with the general competition of the canton, in four languages', () => {
    expect(ANNUAL_RECURRING_JOB_ROUTES).toHaveLength(1);
    const [canton] = ANNUAL_RECURRING_JOB_ROUTES;
    expect(Object.keys(canton.slugs)).toEqual(['it', 'en', 'de', 'fr']);
    expect(canton.titlePattern.test('Concorso generale 2027 Collaboratori/trici amministrativi/e, addetti/e')).toBe(true);
    expect(canton.titlePattern.test('Concorso generale 2026 Aiuto cucina')).toBe(false);
  });
});
