/**
 * PwC and Agroscope merge in their own runner, not in the shared pipeline. A
 * deferred detail page is carried by a symbol mark from the parser to the
 * merge, and a copy that drops symbols on the way (JSON round trip,
 * structuredClone) would silently publish the listing text again. These tests
 * run each runner's main(), the real path between the two, with network and
 * writes replaced.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  stored: [] as object[],
  writeJson: vi.fn((_file: string, _value: unknown) => undefined),
}));

vi.mock('../scripts/assemble-jobs-dataset.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scripts/assemble-jobs-dataset.mjs')>()),
  readExistingCrawlerJobs: vi.fn(() => structuredClone(mocks.stored)),
  writeJobsCrawlerSlice: vi.fn(),
  writeSummaryCrawlerSlice: vi.fn(),
  registerCrawlerSummaryGuard: vi.fn(),
  assembleJobsDataset: vi.fn(async () => undefined),
}));

vi.mock('../scripts/lib/atomic-write-json.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scripts/lib/atomic-write-json.mjs')>()),
  writeJsonAtomic: mocks.writeJson,
}));

vi.mock('../scripts/lib/dedicated-crawler-common.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scripts/lib/dedicated-crawler-common.mjs')>()),
  translateMissingJobLocales: vi.fn(async () => undefined),
  validateDedicatedLocaleCoverage: vi.fn(),
}));

vi.mock('../scripts/jobs-url-helper.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scripts/jobs-url-helper.mjs')>()),
  writeCrawlChangeSummaryToGH: vi.fn(),
}));

// No platform pacing in tests: the stubbed fetch is the transport.
vi.mock('../scripts/lib/prospective-platform-fetch.mjs', () => ({
  prospectivePlatformFetch: (fetchImpl: unknown) => fetchImpl,
}));

import { main as runAgroscope } from '../scripts/update-agroscope-jobs.mjs';
import { main as runPwc } from '../scripts/update-pwc-jobs.mjs';

const INTRO = 'Join our team in Switzerland and work on demanding mandates for national and international organisations.';
const TASKS = [
  'Analyse complex questions for public and private clients and prepare the written advice',
  'Coordinate projects with colleagues in several offices and present the results',
];
const REQUIREMENTS = [
  'University degree in a relevant field and several years of professional experience',
  'Very good command of English and of at least one national language',
];
const PAGE_ONLY = 'Flexible working hours, hybrid work and paid study leave for professional qualifications.';
const list = (items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
const page = (title: string) => `<!doctype html><html><body><main><h1>${title}</h1><p>${INTRO}</p>
  <h2>Your tasks</h2>${list(TASKS)}<h2>Your profile</h2>${list(REQUIREMENTS)}
  <h2>Your Benefits</h2><p>${PAGE_ONLY}</p></main></body></html>`;

const RUNNERS = [
  {
    name: 'PwC',
    run: runPwc,
    title: 'Senior Tax Consultant',
    attributes: { '20': ['Lugano'], '30': ['Tax & Legal'], '40': ['Full-time'] },
    directlink: 'https://jobs.pwc.ch/job-vacancies/senior-tax-consultant/1b2c3d4e-1111-4222-8333-944455556666',
  },
  {
    name: 'Agroscope',
    run: runAgroscope,
    title: 'Scientific Collaborator',
    attributes: { verwaltungseinheit_1: ['Agroscope'], arbeitsort: ['6593 Cadenazzo'], region: ['Ticino'] },
    directlink: 'https://jobs.admin.ch/offene-stellen/scientific-collaborator/7c8d9e0f-2222-4333-8444-a55566667777',
  },
];

/** One runner execution; returns the job it wrote to its scratch dataset. */
async function crawl(runner: (typeof RUNNERS)[number], detailStatus: number) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).startsWith('https://ohws.prospective.ch/')) {
      const row = {
        id: 101,
        viewkey: 'vacancy-101',
        title: runner.title,
        attributes: runner.attributes,
        szas: {
          sza_introduction: `<p>${INTRO}</p>`,
          sza_tasks: list(TASKS),
          sza_requirements: list(REQUIREMENTS),
          sza_location: { city: 'Lugano', zip: '6900', street: 'Via della Posta 7', country: 'CH' },
        },
        links: { directlink: runner.directlink },
        language: 'en',
      };
      return new Response(JSON.stringify({ total: 1, jobs: [row] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(detailStatus === 200 ? page(runner.title) : '', { status: detailStatus, headers: { 'Content-Type': 'text/html' } });
  }));
  mocks.writeJson.mockClear();
  await runner.run();
  const [, jobs] = mocks.writeJson.mock.calls.find(([file]) => String(file).includes('frontaliere-jobs-scratch-'))!;
  return (jobs as Array<Record<string, any>>)[0];
}

afterEach(() => {
  mocks.stored = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(RUNNERS)('$name runner with a vacancy page on 429', (runner) => {
  it('carries the deferral from the parser to its merge and keeps the stored description', async () => {
    vi.stubEnv('JOBS_CRAWLER_RETRIES', '0');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const stored = await crawl(runner, 200);
    expect(stored.description).toContain('paid study leave');
    mocks.stored = [stored];

    const job = await crawl(runner, 429);

    expect(job.description).toBe(stored.description);
    expect(job.descriptionByLocale[job.sourceLang]).toBe(stored.description);
  });
});
