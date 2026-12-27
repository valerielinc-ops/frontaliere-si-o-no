import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localeJobsSplitPlugin } from '../../build-plugins/localeJobsSplitPlugin';
import { decodeJobBoardCatalog } from '../../services/jobBoardCatalog';
import { clearJobCanonOrderingFields, getJobCanonOrderingFields } from '../../build-plugins/shared/jobCanonInputs';

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

describe('published active job ID index', () => {
  let root = '';
  let previousOrderingHandoffPath: string | undefined;

  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = '';
    clearJobCanonOrderingFields();
    if (previousOrderingHandoffPath === undefined) delete process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
    else process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = previousOrderingHandoffPath;
    previousOrderingHandoffPath = undefined;
  });

  it('emits a fresh, deduplicated index from exactly the published listing inventory', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-active-ids-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    const active = {
      id: 'active-job-1', slug: 'active-job-1', title: 'Engineer', company: 'Acme SA',
      canton: 'TI', location: 'Lugano', url: 'https://jobs.example.test/active-job-1',
      datePosted: daysAgo(24).slice(0, 10), firstSeenAt: daysAgo(23),
    };
    const newerDuplicate = {
      ...active,
      slug: 'newest-active-route',
      title: 'Newest Engineer',
      datePosted: daysAgo(1).slice(0, 10),
      firstSeenAt: daysAgo(1),
      url: 'https://jobs.example.test/newest-active-route',
    };
    const grace = {
      ...active, id: 'grace-job-1', slug: 'grace-job-1', crawlerMissStreak: 2,
      url: 'https://jobs.example.test/grace-job-1',
    };
    const retiredUrl = 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify([
      active,
      newerDuplicate,
      grace,
      { ...active, id: 'expired-job-1', slug: 'expired-job-1', expiredAt: daysAgo(1) },
      { ...active, id: 'retired-job-1', slug: 'retired-job-1', url: retiredUrl, sourceUrl: retiredUrl },
      { slug: 'slug-only-job', title: 'Analyst', company: 'Acme SA', canton: 'ZH', location: 'Zürich' },
      { id: 'foreign-job', title: 'Engineer abroad', company: 'Acme SA', location: 'London' },
      { id: 'missing-title', title: '  ', company: 'Acme SA', canton: 'TI', location: 'Lugano' },
    ]));

    previousOrderingHandoffPath = process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH;
    const handoffPath = path.join(root, '.cache', 'job-canon-ordering-fields.json');
    process.env.BUILD_JOB_CANON_ORDERING_HANDOFF_PATH = handoffPath;
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    const index = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/jobs-active-ids.json'), 'utf8'));
    const italianIndex = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/jobs-it-index.json'), 'utf8'));
    const firstPage = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/jobs-it-index-first.json'), 'utf8'));
    const cantonManifest = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/jobs-by-canton/manifest.json'), 'utf8'));
    const ticinoShard = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/jobs-by-canton/TI-it.json'), 'utf8'));

    expect(index.schemaVersion).toBe(1);
    expect(Number.isFinite(Date.parse(index.generatedAt))).toBe(true);
    expect(index.total).toBe(3);
    expect(index.ids).toEqual(['active-job-1', 'grace-job-1', 'slug-only-job']);
    expect(italianIndex).toHaveLength(3);
    expect(firstPage).toHaveLength(3);
    expect(cantonManifest.total).toBe(3);
    expect(ticinoShard.filter((job: { id: string }) => job.id === 'active-job-1')).toHaveLength(1);
    expect(new Set(index.ids).size).toBe(index.ids.length);
    expect(fs.existsSync(path.join(root, 'dist/data/job-detail/expired-job-1.json'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'dist/data/job-detail/retired-job-1.json'))).toBe(false);
    const slugMapEntry = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/jobs-slug-map.json'), 'utf8'))
      .find((job: { id: string }) => job.id === 'active-job-1');
    expect(slugMapEntry.datePosted).toBeUndefined();
    expect(slugMapEntry.firstSeenAt).toBeUndefined();
    expect(getJobCanonOrderingFields()?.get('active-job-1')).toEqual({
      datePosted: newerDuplicate.datePosted,
      firstSeenAt: newerDuplicate.firstSeenAt,
    });
    const handoff = JSON.parse(fs.readFileSync(handoffPath, 'utf8')) as Array<[string, Record<string, unknown>]>;
    expect(handoff).toContainEqual(['active-job-1', {
      datePosted: newerDuplicate.datePosted,
      firstSeenAt: newerDuplicate.firstSeenAt,
    }]);
    expect(handoff).toContainEqual(['slug-only-job', {}]);
    const detail = JSON.parse(fs.readFileSync(path.join(root, 'dist/data/job-detail/active-job-1.json'), 'utf8'));
    expect(detail.url).toBe(newerDuplicate.url);
    expect(italianIndex.find((job: { id: string }) => job.id === 'active-job-1').title)
      .toBe(newerDuplicate.title);
    expect(slugMapEntry.slug).toBe(newerDuplicate.slug);
  });

  it('writes a compact catalogue and a live-jobs popularity map per locale, next to the untouched index', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-board-catalog-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    const job = (id: string) => ({
      id, slug: id, title: 'Engineer', company: 'Acme SA', canton: 'TI', location: 'Lugano',
      url: `https://jobs.example.test/${id}`, description: 'Ruolo inventato per il test.', datePosted: daysAgo(2).slice(0, 10),
    });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify([job('viewed-job'), job('seen-once-job')]));
    fs.writeFileSync(path.join(root, 'data/job-popularity.json'), JSON.stringify({
      'viewed-job': 12, 'seen-once-job': 1, 'expired-long-ago': 300,
    }));
    (localeJobsSplitPlugin(root).closeBundle as () => void)();

    const read = (file: string) => JSON.parse(fs.readFileSync(path.join(root, 'dist/data', file), 'utf8'));
    for (const locale of ['it', 'en', 'de', 'fr']) {
      const index = read(`jobs-${locale}-index.json`);
      expect(index[0]).toHaveProperty('descriptionPreview');
      expect(index[0]).toHaveProperty('url');
      const board = await decodeJobBoardCatalog(read(`jobs-${locale}-board.json`));
      expect(board.map((entry) => entry.id)).toEqual(index.map((entry: { id: string }) => entry.id));
      expect(read(`job-popularity-${locale}.json`)).toEqual({ 'viewed-job': 12 });
    }
  });

  it('builds with empty popularity maps when the source file is missing', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-no-popularity-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), '[]');
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    expect(JSON.parse(fs.readFileSync(path.join(root, 'dist/data/job-popularity-it.json'), 'utf8'))).toEqual({});
  });
});
