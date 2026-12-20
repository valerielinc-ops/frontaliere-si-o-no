import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateExpiredCrawlerSlices } from '../scripts/reconcile-job-slugs.mjs';

const URL_ONE = 'https://jobs.example.com/offer/1001';
const posting = (extra: Record<string, unknown>) => ({
  title: 'Contabile senior',
  company: 'Example SA',
  companyKey: 'example-sa',
  location: 'Lugano',
  canton: 'TI',
  ...extra,
});
const active = (previous: string[] = []) => posting({
  id: 'example-1001',
  url: URL_ONE,
  slug: 'contabile-senior-example-lugano',
  canton: 'TI',
  slugByLocale: { it: 'contabile-senior-example-lugano' },
  previousSlugsByLocale: { de: previous },
});
const archived = (extra: Record<string, unknown> = {}) => posting({
  sourceIdentity: `url:${URL_ONE}`,
  slug: 'contabile-senior-example-lugano',
  canton: 'TI',
  slugByLocale: { it: 'contabile-senior-example-lugano' },
  previousSlugsByLocale: { de: ['buchhalter-example-lugano'] },
  ...extra,
});

describe('updateExpiredCrawlerSlices — a removal never drops a route from tracked data', () => {
  let root: string;
  let activeDir: string;
  let expiredDir: string;
  const write = (dir: string, name: string, value: unknown) => (
    fs.writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`)
  );
  const readExpired = (name = 'example-sa.json') => (
    JSON.parse(fs.readFileSync(path.join(expiredDir, name), 'utf8'))
  );
  const run = (
    activeJobs: unknown[],
    reconciledIds = new Set(['contabile-senior-example-lugano']),
  ) => updateExpiredCrawlerSlices(
    reconciledIds,
    activeJobs,
    { activeDir, expiredDir },
  );

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-retention-'));
    activeDir = path.join(root, 'active');
    expiredDir = path.join(root, 'expired');
    fs.mkdirSync(activeDir);
    fs.mkdirSync(expiredDir);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('keeps the record when one of its routes is served by no tracked record', () => {
    write(activeDir, 'example-sa.json', { jobs: [active()] });
    write(expiredDir, 'example-sa.json', [archived()]);

    run([active()]);

    expect(readExpired()).toEqual([archived()]);
  });

  it('does not count a route that only the in-memory active dataset holds', () => {
    write(activeDir, 'example-sa.json', { jobs: [active()] });
    write(expiredDir, 'example-sa.json', [archived()]);

    run([active(['buchhalter-example-lugano'])]);

    expect(readExpired()).toEqual([archived()]);
  });

  it('removes the record when the tracked active slice serves all its routes', () => {
    write(activeDir, 'example-sa.json', { jobs: [active(['buchhalter-example-lugano'])] });
    write(expiredDir, 'example-sa.json', [archived()]);

    run([active(['buchhalter-example-lugano'])]);

    expect(readExpired()).toEqual([]);
  });

  it('removes the record when a retained expired record in another file serves the route', () => {
    const keeper = posting({
      title: 'Altro ruolo',
      slug: 'altro-ruolo-example-lugano',
      previousSlugsByLocale: { de: ['buchhalter-example-lugano'] },
    });
    write(activeDir, 'example-sa.json', { jobs: [active()] });
    write(expiredDir, 'example-sa.json', [archived()]);
    write(expiredDir, 'example-sa.shard-001.json', [keeper]);

    run([active()]);

    expect(readExpired()).toEqual([]);
    expect(readExpired('example-sa.shard-001.json')).toEqual([keeper]);
  });

  it('does not let two removal candidates vouch for each other', () => {
    write(activeDir, 'example-sa.json', { jobs: [active()] });
    write(expiredDir, 'example-sa.json', [archived()]);
    write(expiredDir, 'example-sa.shard-001.json', [archived()]);

    run([active()]);

    expect(readExpired()).toEqual([archived()]);
    expect(readExpired('example-sa.shard-001.json')).toEqual([archived()]);
  });

  it('keeps the record when the active slice cannot be read', () => {
    fs.writeFileSync(path.join(activeDir, 'example-sa.json'), '{');
    write(expiredDir, 'example-sa.json', [archived()]);

    run([active(['buchhalter-example-lugano'])]);

    expect(readExpired()).toEqual([archived()]);
  });

  it('keeps the expired route when the same locale and slug belongs to another canton', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-canton';
    const slug = 'synthetic-analyst-fableworks-pseudoville';
    const expired = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug,
      slugByLocale: { it: slug },
      canton: 'ZH',
    });
    const current = posting({
      id: 'synthetic-active-analyst-001',
      url: syntheticUrl,
      slug,
      slugByLocale: { it: slug },
      canton: 'TI',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expired]);

    run([current], new Set([slug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([expired]);
  });

  it('uses previousSlugCantonByLocale when retaining an expired alias', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-alias';
    const currentSlug = 'synthetic-designer-fableworks-pseudoville';
    const oldSlug = 'synthetic-drafter-fableworks-pseudoville';
    const expired = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug: currentSlug,
      slugByLocale: { it: currentSlug },
      previousSlugsByLocale: { it: [oldSlug] },
      previousSlugCantonByLocale: { it: { [oldSlug]: 'ZH' } },
      canton: 'TI',
    });
    const current = posting({
      id: 'synthetic-active-designer-001',
      url: syntheticUrl,
      slug: currentSlug,
      slugByLocale: { it: currentSlug },
      previousSlugsByLocale: { it: [oldSlug] },
      canton: 'TI',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expired]);

    run([current], new Set([currentSlug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([expired]);
  });

  it('keeps an invalid explicit expired canton unresolved instead of matching a location fallback', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-invalid-canton';
    const slug = 'synthetic-editor-fableworks-pseudoville';
    const expired = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug,
      slugByLocale: { it: slug },
      canton: 'ZZ',
      location: 'Lugano',
    });
    const current = posting({
      id: 'synthetic-active-editor-001',
      url: syntheticUrl,
      slug,
      slugByLocale: { it: slug },
      canton: 'TI',
      location: 'Lugano',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expired]);

    run([current], new Set([slug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([expired]);
  });

  it('keeps an expired route with missing canton unresolved instead of matching a location fallback', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-missing-canton';
    const slug = 'synthetic-editor-fableworks-pseudoville';
    const expired = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug,
      slugByLocale: { it: slug },
      canton: undefined,
      location: 'Lugano',
    });
    const current = posting({
      id: 'synthetic-active-editor-002',
      url: syntheticUrl,
      slug,
      slugByLocale: { it: slug },
      canton: 'TI',
      location: 'Lugano',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expired]);

    run([current], new Set([slug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([expired]);
  });

  it('keeps an alias with an invalid mapped canton unresolved instead of using the row canton', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-invalid-alias';
    const currentSlug = 'synthetic-copywriter-fableworks-pseudoville';
    const oldSlug = 'synthetic-copy-editor-fableworks-pseudoville';
    const expired = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug: currentSlug,
      slugByLocale: { it: currentSlug },
      previousSlugsByLocale: { it: [oldSlug] },
      previousSlugCantonByLocale: { it: { [oldSlug]: 'ZZ' } },
      canton: 'TI',
    });
    const current = posting({
      id: 'synthetic-active-copywriter-001',
      url: syntheticUrl,
      slug: currentSlug,
      slugByLocale: { it: currentSlug },
      previousSlugsByLocale: { it: [oldSlug] },
      canton: 'TI',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expired]);

    run([current], new Set([currentSlug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([expired]);
  });

  it('counts only the Italian active legacy-TI mirror emitted for its master slug', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-mirror';
    const slug = 'synthetic-planner-fableworks-pseudoville';
    const expired = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug,
      slugByLocale: { it: slug },
      canton: 'TI',
    });
    const current = posting({
      id: 'synthetic-active-planner-001',
      url: syntheticUrl,
      slug,
      slugByLocale: { it: slug },
      canton: 'ZH',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expired]);

    run([current], new Set([slug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([]);
  });

  it('recognizes both emitted paths for a localized non-TI Italian master slug', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-localized-master';
    const masterSlug = 'synthetic-master-planner-fableworks-pseudoville';
    const localizedSlug = 'synthetic-localized-planner-fableworks-pseudoville';
    const expiredTi = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug: masterSlug,
      slugByLocale: { it: masterSlug },
      canton: 'TI',
    });
    const expiredZurich = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug: masterSlug,
      slugByLocale: { it: masterSlug },
      canton: 'ZH',
    });
    const current = posting({
      id: 'synthetic-active-localized-planner-001',
      url: syntheticUrl,
      slug: masterSlug,
      slugByLocale: { it: localizedSlug },
      canton: 'ZH',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expiredTi, expiredZurich]);

    run([current], new Set([masterSlug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([]);
  });

  it('counts both active master routes emitted for a localized non-TI job', () => {
    const syntheticUrl = 'https://jobs.example.invalid/offer/route-retention-localized-mirror';
    const masterSlug = 'synthetic-master-planner-fableworks-pseudoville';
    const currentItalianSlug = 'synthetic-localized-planner-fableworks-pseudoville';
    const expiredTi = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug: masterSlug,
      slugByLocale: { it: masterSlug },
      canton: 'TI',
    });
    const expiredZurich = posting({
      sourceIdentity: `url:${syntheticUrl}`,
      slug: masterSlug,
      slugByLocale: { it: masterSlug },
      canton: 'ZH',
    });
    const current = posting({
      id: 'synthetic-active-localized-planner-001',
      url: syntheticUrl,
      slug: masterSlug,
      slugByLocale: { it: currentItalianSlug },
      canton: 'ZH',
    });
    write(activeDir, 'synthetic-fableworks.json', { jobs: [current] });
    write(expiredDir, 'synthetic-fableworks.json', [expiredTi, expiredZurich]);

    run([current], new Set([masterSlug]));

    expect(readExpired('synthetic-fableworks.json')).toEqual([]);
  });
});
