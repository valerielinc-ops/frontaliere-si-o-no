import { describe, expect, it } from 'vitest';
import {
  ANNUAL_RECURRING_JOB_ROUTES,
  applyAnnualRecurringJobRoutes,
} from '../scripts/lib/annual-recurring-job-routes.mjs';

const row = (overrides = {}) => ({
  companyKey: 'example-canton',
  role: 'general administrative competition',
  titlePattern: /^general competition \d{4} administrative staff/i,
  active: true,
  oldSlugs: { it: 'old-it', en: 'old-en', de: 'old-de', fr: 'old-fr' },
  ...overrides,
});

const posting = (overrides = {}) => ({
  id: 'new-edition',
  companyKey: 'example-canton',
  title: 'General competition 2027 Administrative staff',
  slug: 'new-it',
  slugByLocale: { it: 'new-it', en: 'new-en', de: 'new-de', fr: 'new-fr' },
  ...overrides,
});

describe('annual recurring job routes', () => {
  it('reuses the prior address and keeps the new address as an alias', () => {
    const jobs = [posting()];
    expect(applyAnnualRecurringJobRoutes(jobs, [row()])).toEqual({ changed: 1, reason: 'applied' });
    expect(jobs[0].slugByLocale).toEqual({ it: 'old-it', en: 'old-en', de: 'old-de', fr: 'old-fr' });
    expect(jobs[0].slug).toBe('old-it');
    expect(jobs[0].previousSlugsByLocale).toEqual({
      it: ['new-it'], en: ['new-en'], de: ['new-de'], fr: ['new-fr'],
    });
    expect(jobs[0].previousSlugs).toEqual(['new-it', 'new-en', 'new-de', 'new-fr']);
  });

  it('is identical on the second pass', () => {
    const jobs = [posting()];
    applyAnnualRecurringJobRoutes(jobs, [row()]);
    const first = structuredClone(jobs);
    expect(applyAnnualRecurringJobRoutes(jobs, [row()]).changed).toBe(0);
    expect(jobs).toEqual(first);
  });

  it('does nothing when role recognition is ambiguous', () => {
    const jobs = [posting(), posting({ id: 'second', slug: 'other-it' })];
    const before = structuredClone(jobs);
    expect(applyAnnualRecurringJobRoutes(jobs, [row()]).changed).toBe(0);
    expect(jobs).toEqual(before);
  });

  it('does nothing when the new edition is absent', () => {
    const jobs = [posting({ title: 'General competition 2026 Food aid' })];
    expect(applyAnnualRecurringJobRoutes(jobs, [row()]).changed).toBe(0);
    expect(jobs[0].slug).toBe('new-it');
  });

  it('does nothing for an inactive table row', () => {
    const jobs = [posting()];
    expect(applyAnnualRecurringJobRoutes(jobs, [row({ active: false })]).changed).toBe(0);
    expect(jobs[0].slug).toBe('new-it');
  });

  it('does nothing if another active posting already owns the old address', () => {
    const jobs = [posting(), posting({ id: 'owner', companyKey: 'other-company', slug: 'taken', slugByLocale: { it: 'old-it' } })];
    const before = structuredClone(jobs);
    expect(applyAnnualRecurringJobRoutes(jobs, [row()]).changed).toBe(0);
    expect(jobs).toEqual(before);
  });

  it('keeps missing locales on their fresh address', () => {
    const jobs = [posting()];
    expect(applyAnnualRecurringJobRoutes(jobs, [row({ oldSlugs: { it: 'old-it', fr: 'old-fr' } })]).changed).toBe(1);
    expect(jobs[0].slugByLocale).toEqual({ it: 'old-it', en: 'new-en', de: 'new-de', fr: 'old-fr' });
    expect(jobs[0].previousSlugsByLocale).toEqual({ it: ['new-it'], fr: ['new-fr'] });
  });

  it('keeps the production pilot scoped to the canton role', () => {
    expect(ANNUAL_RECURRING_JOB_ROUTES.filter((entry) => entry.active).map((entry) => entry.companyKey))
      .toEqual(['amministrazione-cantonale-ti']);
    expect(ANNUAL_RECURRING_JOB_ROUTES.every((entry) => Object.keys(entry.oldSlugs || {}).length > 0)).toBe(true);
    expect(ANNUAL_RECURRING_JOB_ROUTES.filter((entry) => !entry.active)
      .every((entry) => entry.reason === 'si attiva se la prova riesce, lettura dopo 3 settimane')).toBe(true);
  });
});
