import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_KEY,
  jobsOf,
  migrateRetiredSkanJobs,
  runMigration,
  skanComIdentity,
} from '../scripts/migrate-retired-skan.mjs';
import { localeRouteKeys } from '../scripts/reconcile-crawler-company-ownership.mjs';

const slugs = (slug: string) => ({ it: slug, en: slug, de: slug, fr: slug });
const job = (key: string, url: string, slug: string, extra: Record<string, unknown> = {}) => {
  const identity = key === CANONICAL_KEY ? skanComIdentity(url) : { id: `skan-old-${slug}`, url };
  return {
    id: identity.id,
    url: identity.url,
    applyUrl: identity.url,
    company: key === CANONICAL_KEY ? 'SKAN AG' : 'Skan AG',
    companyKey: key,
    companyDomain: 'jobs.skan.com',
    canton: 'TI',
    source: key === CANONICAL_KEY ? 'SKAN AG Dedicated Parser' : 'Skan AG Dedicated Parser',
    title: slug,
    slug,
    slugByLocale: slugs(slug),
    previousSlugs: [],
    ...extra,
  };
};

const retiredUrl = (id: string, title = 'Field-Engineer') => `https://jobs.skan.com/job/Allschwil-${title}/${id}/`;
const twinUrl = (id: string, title = 'field-engineer') => `https://jobs.skan.com/job/allschwil-${title}/${id}`;

describe('skanComIdentity', () => {
  it('gives the retired URL the form and the id the skan-com parser gives the same vacancy', () => {
    const { url, id } = skanComIdentity(retiredUrl('1374656857'));
    expect(url).toBe(twinUrl('1374656857'));
    expect(id).toMatch(/^skan-com-[0-9a-f]{12}$/);
    expect(skanComIdentity(twinUrl('1374656857'))).toEqual({ url, id });
  });

  it('refuses a URL outside the Skan host', () => {
    expect(() => skanComIdentity('https://example.org/job/x/1/')).toThrow(/unexpected retired Skan host/);
  });
});

describe('migrateRetiredSkanJobs', () => {
  it('collapses a twin and moves the retired slug history onto the survivor', () => {
    const survivor = job(CANONICAL_KEY, twinUrl('1374656857'), 'field-skan-com');
    const retired = job('skan', retiredUrl('1374656857'), 'field-skan-ag', { previousSlugs: ['field-old'] });
    const result = migrateRetiredSkanJobs([survivor], [retired]);
    expect(result.jobs).toHaveLength(1);
    expect(result.collapsed).toBe(1);
    expect(result.rehomed).toBe(0);
    const routes = [...localeRouteKeys(result.jobs[0])];
    expect(routes.some((route: string) => route.includes('field-skan-ag'))).toBe(true);
    expect(routes.some((route: string) => route.includes('field-skan-com'))).toBe(true);
  });

  it('keeps the active twin when absorbing it would lose its legacy-TI mirror', () => {
    const survivor = job(CANONICAL_KEY, twinUrl('1374656857'), 'field-skan-com', { canton: 'BL' });
    const retired = job('skan', retiredUrl('1374656857'), 'field-skan-ag', { canton: 'BL' });
    const result = migrateRetiredSkanJobs([survivor], [retired]);
    expect(result.collapsed).toBe(0);
    expect(result.jobs).toHaveLength(2);
    expect(result.routesAfter).toBe(result.routesBefore);
    expect(result.jobs.flatMap((entry: object) => [...localeRouteKeys(entry)]))
      .toContain('/cerca-lavoro-ticino/field-skan-ag');
  });

  it('re-homes a record without a twin under skan-com with the survivor URL form, keeping its routes', () => {
    const survivor = job(CANONICAL_KEY, twinUrl('1111111111', 'other'), 'other-skan-com');
    const retired = job('skan', retiredUrl('1348986457', 'Process-Validation-Engineer'), 'process-validation');
    const result = migrateRetiredSkanJobs([survivor], [retired]);
    expect(result.jobs).toHaveLength(2);
    expect(result.rehomed).toBe(1);
    const moved = result.jobs.find((candidate: { slug: string }) => candidate.slug === 'process-validation');
    expect(moved.companyKey).toBe(CANONICAL_KEY);
    expect(moved.company).toBe('SKAN AG');
    expect(moved.url).toBe(twinUrl('1348986457', 'process-validation-engineer'));
    expect(moved.id).toBe(skanComIdentity(retiredUrl('1348986457', 'Process-Validation-Engineer')).id);
    expect(moved.slugByLocale).toEqual(slugs('process-validation'));
  });

  it('never loses a locale route and is idempotent on its own output', () => {
    const survivor = job(CANONICAL_KEY, twinUrl('1374656857'), 'field-skan-com');
    const retired = [
      job('skan', retiredUrl('1374656857'), 'field-skan-ag'),
      job('skan', retiredUrl('1348986457', 'Process-Validation-Engineer'), 'process-validation'),
    ];
    const before = new Set([survivor, ...retired].flatMap((record) => [...localeRouteKeys(record)]));
    const once = migrateRetiredSkanJobs([survivor], retired);
    const after = new Set(once.jobs.flatMap((record: object) => [...localeRouteKeys(record)]));
    for (const route of before) expect(after.has(route)).toBe(true);
    const twice = migrateRetiredSkanJobs(once.jobs, []);
    expect(twice.jobs).toEqual(once.jobs);
    expect(twice.collapsed + twice.rehomed).toBe(0);
  });
});

describe('runMigration: forma delle slice', () => {
  const setup = (retiredContent: string) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-skan-'));
    const dir = path.join(root, 'data/jobs/by-crawler');
    fs.mkdirSync(dir, { recursive: true });
    const canonicalText = JSON.stringify({ jobs: [job(CANONICAL_KEY, twinUrl('1374656857'), 'field-skan-com')] }, null, 2);
    fs.writeFileSync(path.join(dir, 'skan-com.json'), canonicalText);
    fs.writeFileSync(path.join(dir, 'skan.json'), retiredContent);
    return { root, dir, canonicalText };
  };

  it('jobsOf rifiuta una forma non valida invece di leggerla come slice vuota', () => {
    expect(() => jobsOf({ jobs: 'bad' }, 'skan')).toThrow(/unexpected shape/);
    expect(() => jobsOf(null, 'skan')).toThrow(/unexpected shape/);
    expect(jobsOf([], 'skan')).toEqual([]);
    expect(jobsOf({ jobs: [] }, 'skan')).toEqual([]);
  });

  it('con skan.json = {"jobs":"bad"} --apply fallisce senza toccare skan-com.json ne\' cancellare skan.json', () => {
    const { root, dir, canonicalText } = setup('{"jobs":"bad"}');
    try {
      expect(() => runMigration({ root, apply: true })).toThrow(/unexpected shape/);
      expect(fs.readFileSync(path.join(dir, 'skan-com.json'), 'utf8')).toBe(canonicalText);
      expect(fs.existsSync(path.join(dir, 'skan.json'))).toBe(true);
      expect(fs.readFileSync(path.join(dir, 'skan.json'), 'utf8')).toBe('{"jobs":"bad"}');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('una skan-com.json di forma non valida blocca --apply e lascia skan.json', () => {
    const { root, dir } = setup('[]');
    try {
      fs.writeFileSync(path.join(dir, 'skan-com.json'), '{"jobs":42}');
      expect(() => runMigration({ root, apply: true })).toThrow(/unexpected shape/);
      expect(fs.existsSync(path.join(dir, 'skan.json'))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
