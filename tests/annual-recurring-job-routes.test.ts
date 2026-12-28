import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ANNUAL_RECURRING_JOB_ROUTES,
  applyAnnualRecurringJobRoutes,
  slugsNamedByOtherSlices,
} from '../scripts/lib/annual-recurring-job-routes.mjs';

const apply = (jobs: unknown[], table: unknown[], takenElsewhere: (slugs: string[]) => boolean = () => false) => (
  applyAnnualRecurringJobRoutes(jobs, { table, takenElsewhere })
);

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
    expect(apply(jobs, [row()])).toBe(1);
    expect(jobs[0]).toMatchObject({
      slug: 'old-it',
      slugByLocale: { it: 'old-it', en: 'old-en', de: 'old-de', fr: 'old-fr' },
      previousSlugsByLocale: { it: ['new-it'], en: ['older-en', 'new-en'], de: ['new-de'], fr: ['new-fr'] },
      previousSlugs: ['older-en', 'new-it', 'new-en', 'new-de', 'new-fr'],
    });
  });

  it('changes nothing on the second pass', () => {
    const jobs = [posting()];
    apply(jobs, [row()]);
    const first = structuredClone(jobs);
    expect(apply(jobs, [row()])).toBe(0);
    expect(jobs).toEqual(first);
  });

  it.each([
    ['two editions are open', [posting(), posting({ id: 'second', slug: 'other-it' })]],
    ['the vacancy is another competition', [posting({ title: 'General competition 2027 Kitchen help' })]],
    ['another vacancy uses the address', [posting(), posting({ id: 'owner', title: 'Clerk', slugByLocale: { it: 'old-it' } })]],
    ['another vacancy redirects the address', [posting(), posting({ id: 'owner', title: 'Clerk', slugByLocale: {}, previousSlugs: ['old-fr'] })]],
  ])('leaves the slice alone when %s', (_case, jobs) => {
    const before = structuredClone(jobs);
    expect(apply(jobs, [row()])).toBe(0);
    expect(jobs).toEqual(before);
  });

  describe('with the slices of the other crawlers', () => {
    let dir = '';
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
    const applyBeside = (other: Record<string, unknown>) => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-routes-'));
      fs.writeFileSync(path.join(dir, 'other-crawler.json'), JSON.stringify({ jobs: [other] }));
      // The slice being rewritten may still hold the address of an older pass.
      fs.writeFileSync(path.join(dir, 'example-canton.json'), JSON.stringify({ jobs: [{ previousSlugs: ['old-it'] }] }));
      const jobs = [posting()];
      const changed = apply(jobs, [row()], (slugs) => slugsNamedByOtherSlices(dir, 'example-canton', slugs));
      return { changed, jobs };
    };

    it.each([
      ['is live there', { slugByLocale: { de: 'old-de' } }],
      ['redirects there', { slug: 'clerk', previousSlugsByLocale: { fr: ['old-fr'] } }],
    ])('leaves both vacancies alone when one address %s', (_case, other) => {
      const { changed, jobs } = applyBeside(other);
      expect(changed).toBe(0);
      expect(jobs).toEqual([posting()]);
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'other-crawler.json'), 'utf8'))).toEqual({ jobs: [other] });
    });

    it('moves the address when no other slice names it', () => {
      expect(applyBeside({ slug: 'old-item', slugByLocale: { it: 'old-item' } }).changed).toBe(1);
    });
  });

  it('does not read the other slices once the address is in place', () => {
    const jobs = [posting()];
    apply(jobs, [row()]);
    expect(apply(jobs, [row()], () => { throw new Error('read again'); })).toBe(0);
  });

  it('keeps the fresh address in a language the archive does not have', () => {
    const jobs = [posting()];
    expect(apply(jobs, [row({ it: 'old-it', fr: 'old-fr' })])).toBe(1);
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
