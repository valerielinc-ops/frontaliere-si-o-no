import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkdayRequestContext, WorkdayApiError, WorkdayRateLimitError } from '../scripts/lib/ats-clients/workday-client.mjs';
import { fetchAllAbbottJobs } from '../scripts/lib/abbott-job-parser.mjs';
import { fetchAllAlconJobs } from '../scripts/lib/alcon-job-parser.mjs';
import { fetchAllArxadaJobs } from '../scripts/lib/arxada-job-parser.mjs';
import { fetchAllArdianJobs } from '../scripts/lib/ardian-job-parser.mjs';
import { fetchAllBernerMontageJobs } from '../scripts/lib/berner-montage-job-parser.mjs';
import { fetchAllBossardJobs } from '../scripts/lib/bossard-job-parser.mjs';
import { fetchAllFielmannJobs } from '../scripts/lib/fielmann-job-parser.mjs';
import { fetchAllHuntsmanJobs } from '../scripts/lib/huntsman-job-parser.mjs';
import { fetchAllKsbJobs } from '../scripts/lib/ksb-job-parser.mjs';
import { fetchAllLindtSpruengliJobs } from '../scripts/lib/lindt-spruengli-job-parser.mjs';
import { fetchAllLogitechJobs } from '../scripts/lib/logitech-job-parser.mjs';
import { fetchAllNovartisJobs } from '../scripts/lib/novartis-job-parser.mjs';
import { fetchAllNvidiaZurichJobs } from '../scripts/lib/nvidia-zurich-job-parser.mjs';
import { fetchAllRocheJobs } from '../scripts/lib/roche-job-parser.mjs';
import { fetchAllSiegfriedJobs } from '../scripts/lib/siegfried-job-parser.mjs';
import { fetchAllSwissLifeJobs, fetchSwissListings } from '../scripts/lib/swiss-life-job-parser.mjs';
import { fetchAllStrykerJobs } from '../scripts/lib/stryker-job-parser.mjs';
import { fetchBraccoJobs } from '../scripts/update-bracco-jobs.mjs';
import { fetchCapriHoldingsJobs } from '../scripts/update-capri-holdings-jobs.mjs';
import { fetchFnzJobs } from '../scripts/update-fnz-jobs.mjs';
import { fetchJuliusBaerJobs } from '../scripts/update-julius-baer-jobs.mjs';
import { fetchOtisJobs } from '../scripts/update-otis-jobs.mjs';
import { fetchSwisscomJobs } from '../scripts/update-swisscom-jobs.mjs';
import { fetchTrumpfJobs } from '../scripts/update-trumpf-jobs.mjs';

vi.mock('../scripts/lib/ats-clients/workday-client.mjs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../scripts/lib/ats-clients/workday-client.mjs')>(),
  createWorkdayRequestContext: vi.fn(),
}));

const createContext = vi.mocked(createWorkdayRequestContext);
const injectedFnzBrowserFallback = vi.fn();

const contextCallers = [
  { name: 'Abbott', run: fetchAllAbbottJobs, sitePaths: ['/abbottcareers'] },
  { name: 'Alcon', run: fetchAllAlconJobs, sitePaths: ['/careers_alcon'] },
  { name: 'Ardian', run: fetchAllArdianJobs, sitePaths: ['/ArdianCareers'] },
  { name: 'Berner Montage', run: fetchAllBernerMontageJobs, sitePaths: ['/Careers_Berner_Group'] },
  { name: 'Bossard', run: fetchAllBossardJobs, sitePaths: ['/BossardJobs'] },
  {
    name: 'KSB',
    run: fetchAllKsbJobs,
    sitePaths: ['/ksb-careers'],
    options: expect.objectContaining({ publicUrl: expect.stringMatching(/\/de-DE\/ksb-careers$/) }),
  },
  { name: 'Lindt & Sprüngli', run: fetchAllLindtSpruengliJobs, sitePaths: ['/LindtSpruengliGroupCareers'] },
  { name: 'Logitech', run: fetchAllLogitechJobs, sitePaths: ['/Logitech'] },
  { name: 'Novartis', run: fetchAllNovartisJobs, sitePaths: ['/Novartis_Careers'] },
  { name: 'NVIDIA Zurich', run: fetchAllNvidiaZurichJobs, sitePaths: ['/NVIDIAExternalCareerSite'] },
  { name: 'Roche', run: fetchAllRocheJobs, sitePaths: ['/roche-ext'] },
  { name: 'Stryker', run: fetchAllStrykerJobs, sitePaths: ['/StrykerCareers'] },
  {
    name: 'FNZ',
    run: () => fetchFnzJobs({ browserFallback: injectedFnzBrowserFallback }),
    sitePaths: ['/fnz_careers'],
    options: { browserFallback: injectedFnzBrowserFallback },
  },
  {
    name: 'TRUMPF',
    run: fetchTrumpfJobs,
    sitePaths: ['/TRUMPF_Graduates_and_Professionals', '/TRUMPF_Apprenticeships'],
    options: undefined,
  },
  {
    name: 'Otis',
    run: fetchOtisJobs,
    sitePaths: ['/REC_Ext_Gateway'],
    options: undefined,
  },
  {
    name: 'Capri Holdings',
    run: fetchCapriHoldingsJobs,
    sitePaths: ['/Michael_Kors'],
    options: undefined,
  },
  { name: 'Arxada', run: fetchAllArxadaJobs, sitePaths: ['/Arxada_Careers'] },
  { name: 'Fielmann', run: fetchAllFielmannJobs, sitePaths: ['/External'] },
  { name: 'Huntsman', run: fetchAllHuntsmanJobs, sitePaths: ['/Huntsman'] },
  { name: 'Siegfried', run: fetchAllSiegfriedJobs, sitePaths: ['/external'] },
  { name: 'Swiss Life', run: fetchAllSwissLifeJobs, sitePaths: ['/Swiss_Life_Career_Site'] },
  {
    name: 'Bracco',
    run: () => fetchBraccoJobs({ browserFallback: null }),
    sitePaths: ['/BraccoCareers'],
    options: { browserFallback: null },
  },
  { name: 'Julius Baer', run: fetchJuliusBaerJobs, sitePaths: ['/External'] },
  { name: 'Swisscom', run: fetchSwisscomJobs, sitePaths: ['/SwisscomExternalCareers'] },
];

function mockContexts({ listingError, failOnDetail = false }: { listingError?: Error; failOnDetail?: boolean } = {}) {
  const contexts: Array<{
    apiBase: string;
    options: unknown;
    detailPath: string;
    request: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }> = [];
  const rateLimitError = new WorkdayRateLimitError('https://workday.example/jobs', {
    consecutiveFailures: 3,
    retryAfterMs: 0,
    circuitOpen: true,
  });

  createContext.mockImplementation((apiBase, options) => {
    const detailPath = `/job/Zurich/Engineer_R${contexts.length + 1}`;
    const detail = {
      jobPostingInfo: {
        title: 'Engineer',
        location: 'Zurich',
        jobDescription: '<p>Build and maintain manufacturing equipment.</p>',
      },
    };
    const close = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn(async (url: string, opts?: { method?: string }) => {
      expect(close).not.toHaveBeenCalled();
      if (url === `${apiBase}/jobs`) {
        expect(opts?.method).toBe('POST');
        if (listingError) throw listingError;
        return {
          total: 1,
          jobPostings: [{ title: 'Engineer', locationsText: 'Zurich, Switzerland', externalPath: detailPath }],
        };
      }
      if (url === `${apiBase}/sidebar`) return [];
      expect(url).toBe(`${apiBase}${detailPath}`);
      if (failOnDetail) throw rateLimitError;
      return detail;
    });
    contexts.push({ apiBase, options, detailPath, request, close });
    return { request, close };
  });

  return { contexts, rateLimitError };
}

afterEach(() => {
  createContext.mockReset();
});

const cxsCallers = [
  {
    file: 'scripts/update-trumpf-jobs.mjs',
    helpers: ['fetchWorkdayJsonWithRetry'],
  },
  {
    file: 'scripts/update-hamilton-jobs.mjs',
    helpers: ['fetchWorkdayJobDetail'],
  },
  {
    file: 'scripts/lib/otis-job-parser.mjs',
    helpers: ['fetchWorkdayJsonWithRetry', 'fetchWorkdayJobDetail'],
  },
  {
    file: 'scripts/lib/logitech-job-parser.mjs',
    helpers: ['fetchWorkdayJobDetail'],
  },
] as const;

describe('Workday CXS crawler transport', () => {
  it.each(cxsCallers)('$file routes CXS requests through the shared retry client', ({ file, helpers }) => {
    const source = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');

    for (const helper of helpers) expect(source).toContain(helper);
    expect(source).not.toMatch(/\bawait\s+fetch\s*\(/);
  });
});

describe('Workday request context lifecycle', () => {
  it.each(contextCallers)('$name reuses the context for details from the same CXS base', async ({ run, sitePaths, options }) => {
    const { contexts } = mockContexts();

    await run();

    expect(contexts).toHaveLength(sitePaths.length);
    for (const [index, sitePath] of sitePaths.entries()) {
      const context = contexts[index];
      expect(context.apiBase.endsWith(sitePath)).toBe(true);
      expect(context.options).toEqual(options);
      expect(context.request.mock.calls.map(([url]) => url)).toContain(`${context.apiBase}/jobs`);
      expect(context.request).toHaveBeenLastCalledWith(`${context.apiBase}${context.detailPath}`, expect.any(Object));
      expect(context.close).toHaveBeenCalledOnce();
    }
  });

  it.each(contextCallers)('$name propagates a detail 429 and closes every opened context', async ({ run, sitePaths }) => {
    const { contexts, rateLimitError } = mockContexts({ failOnDetail: true });

    await expect(run()).rejects.toBe(rateLimitError);

    expect(contexts).toHaveLength(sitePaths.length);
    for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
  });
});

describe('Workday listing context lifecycle', () => {
  it.each(contextCallers)('$name closes its context when the first listing request fails', async ({ run }) => {
    const listingError = Object.assign(
      new WorkdayApiError('Workday listing unavailable', 503, 'https://workday.example/jobs'),
      { retryExhausted: true },
    );
    const { contexts } = mockContexts({ listingError });

    await expect(run()).rejects.toBe(listingError);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].close).toHaveBeenCalledOnce();
  });

  it('keeps the custom browser fallback on the stand-alone Swiss Life listing', async () => {
    const browserFallback = vi.fn();
    const { contexts } = mockContexts();

    await expect(fetchSwissListings({ browserFallback })).resolves.toHaveLength(1);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].options).toEqual({ browserFallback });
    expect(contexts[0].request).toHaveBeenCalledOnce();
    expect(contexts[0].close).toHaveBeenCalledOnce();
  });
});
