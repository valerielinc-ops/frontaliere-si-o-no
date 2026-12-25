import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { captureJobCanonActiveOwners, jobCanonOwnerHandoff } from '../../build-plugins/shared/jobCanonActiveOwners';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';
import { jobCanonV2ShardKey } from '../../services/jobSlugShards';

vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'GE'] };
});

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const slugs = (slug: string) => ({ it: slug, en: slug, de: slug, fr: slug });
const each = (names: string[]) => ({ it: names, en: names, de: names, fr: names });
const posting = (id: string, slug: string, extra: Record<string, unknown> = {}) => ({
  id,
  url: `https://jobs.example.ch/job/74400016822${id}`,
  title: 'Cuisinier',
  titleByLocale: slugs('Cuisinier'),
  company: 'Clinique Exemple',
  companyKey: 'clinique-exemple',
  location: 'Genève',
  addressLocality: 'Genève',
  canton: 'GE',
  description: 'Préparation des repas pour les patients et le personnel de la clinique. '.repeat(40),
  descriptionByLocale: slugs('Préparation des repas pour les patients et le personnel de la clinique. '.repeat(40)),
  datePosted: '2026-10-01',
  slug,
  slugByLocale: slugs(slug),
  ...extra,
});
const files = (dir: string, suffix: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return files(full, suffix);
  return entry.name.endsWith(suffix) ? [full] : [];
});

it('redirects a former address of a republished posting and leaves the closed copy its own, with no dead link', async () => {
  const standing = 'cuisinier-clinique-exemple-encore';
  const former = 'cuisinier-clinique-exemple-ancien';
  const open = posting('8743329', 'cuisinier-clinique-exemple', { previousSlugsByLocale: each([standing, former]) });
  const expiredAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const closed = [
    posting('8228829', standing, { expiredAt }),
    posting('8228830', 'cuisinier-clinique-exemple-puis', { expiredAt, previousSlugsByLocale: each([former]) }),
  ];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'republished-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([open]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify(closed));
    const route = (locale: typeof LOCALES[number], slug: string) => buildCanonicalJobDetailPath(locale, 'GE', slug);
    writeAllKnownJobSlugs(Object.fromEntries([standing, former].map(
      (slug) => [slug, Object.fromEntries(LOCALES.map((locale) => [locale, route(locale, slug)]))],
    )), root);
    const raw = path.join(root, 'source-fixture.json');
    fs.writeFileSync(raw, JSON.stringify([open]));
    const source = 'a'.repeat(40);
    const snapshot = captureJobCanonActiveOwners([raw], source, '123456789', 'b'.repeat(40));
    fs.writeFileSync(path.join(root, jobCanonOwnerHandoff), snapshot);
    vi.stubEnv('BUILD_LOCALE', '');
    vi.stubEnv('GITHUB_SHA', source);
    vi.stubEnv('DEPLOY_BUILD_ID', '123456789');
    vi.stubEnv('JOB_CANON_ACTIVE_OWNER_REQUIRED', '1');
    vi.stubEnv('JOB_CANON_ACTIVE_OWNER_SHA256', createHash('sha256').update(snapshot).digest('hex'));
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    const { jobCanonRedirectMapPlugin } = await import('../../build-plugins/jobCanonRedirectMapPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    await (jobCanonRedirectMapPlugin(root).closeBundle as () => Promise<void>)();

    const sitemaps = files(dist, '.xml').map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    const links = files(dist, '.html').map((file) => fs.readFileSync(file, 'utf8')).join('\n')
      .match(/href="[^"]*"/g)!.join('\n');
    const alias = (slug: string): Record<string, string> => {
      const shard = path.join(dist, 'job-canon/v2', `${jobCanonV2ShardKey(slug)}.json`);
      return fs.existsSync(shard) ? JSON.parse(fs.readFileSync(shard, 'utf8'))[slug]?.alias ?? {} : {};
    };
    for (const locale of LOCALES) {
      // The closed copy's own page: written, and therefore free to be listed.
      expect(fs.existsSync(path.join(dist, route(locale, standing), 'index.html')), `${locale} standing`).toBe(true);
      // The former address: a redirect to the open copy, and nothing that points at it.
      expect(fs.existsSync(path.join(dist, route(locale, former), 'index.html')), `${locale} former`).toBe(false);
      expect(alias(former)[locale]?.replace(/\/$/, ''), locale).toBe(route(locale, open.slug).replace(/\/$/, ''));
      for (const address of [route(locale, former).replace(/\/$/, '')]) {
        expect(sitemaps.includes(`${address}/<`) || sitemaps.includes(`${address}<`), `${locale} sitemap`).toBe(false);
        expect(links.includes(`${address}/"`) || links.includes(`${address}"`), `${locale} link`).toBe(false);
      }
    }
    // The check can see a listed address: the standing one is in a sitemap.
    expect(sitemaps).toContain(route('it', standing));
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 600_000);
