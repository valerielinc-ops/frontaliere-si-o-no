import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';

vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'ZH'] };
});

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const description = 'La posizione prevede la collaborazione con il gruppo di lavoro e la gestione delle attività quotidiane. Cerchiamo una persona con esperienza, precisione e capacità organizzative. Offriamo formazione continua, un contratto stabile e condizioni di lavoro trasparenti a chi desidera crescere in un ambiente qualificato.';

it('the canton pagination starts from the newest jobs, not from the last crawler that ran', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canton-pagination-newest-'));
  const dist = path.join(root, 'dist');
  // 60 jobs, one a day. The older the job, the more recent the crawl that confirmed it.
  const jobs = Array.from({ length: 60 }, (_, n) => ({
    id: `posizione-${n}`, slug: `posizione-esempio-${n}-zurigo`, title: `Posizione ${n}`,
    company: 'Esempio SA', companyKey: 'esempio', canton: 'ZH', location: 'Zürich', addressLocality: 'Zürich',
    description, descriptionByLocale: { it: description }, sourceLang: 'it', url: `https://ats.example/job/${n}/`,
    firstSeenAt: daysAgo(n + 1), datePosted: daysAgo(n + 1), postingDateSource: 'reported',
    crawledAt: new Date(Date.now() - (60 - n) * 60_000).toISOString(),
  }));
  try {
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(root, 'data', 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'it');
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

    const html = fs.readFileSync(path.join(dist, 'cerca-lavoro-zurigo', 'pagina-2', 'index.html'), 'utf8');
    const listed = jobs.filter((job) => html.includes(buildCanonicalJobDetailPath('it', 'ZH', job.slug))).map((job) => job.id);
    expect(listed).toEqual(jobs.slice(20, 40).map((job) => job.id));
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
