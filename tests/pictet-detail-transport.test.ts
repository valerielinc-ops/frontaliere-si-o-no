import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAllPictetJobs } from '../scripts/lib/pictet-job-parser.mjs';
import {
  SuccessFactorsApiError,
  SuccessFactorsAuthError,
  fetchSuccessFactorsJobs,
} from '../scripts/lib/ats-clients/successfactors-client.mjs';
import {
  AntiBotBlockError,
  fetchWithRateLimit,
} from '../scripts/lib/ats-clients/playwright-runtime.mjs';

const runtimeState = vi.hoisted(() => ({
  SuccessFactorsAuthError: class extends Error {
    statusCode: number;
    constructor(message: string, statusCode: number) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

vi.mock('../scripts/lib/ats-clients/successfactors-client.mjs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../scripts/lib/ats-clients/successfactors-client.mjs')>(),
  fetchSuccessFactorsJobs: vi.fn(),
  SuccessFactorsAuthError: runtimeState.SuccessFactorsAuthError,
}));

vi.mock('../scripts/lib/ats-clients/playwright-runtime.mjs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../scripts/lib/ats-clients/playwright-runtime.mjs')>(),
  createBrowser: vi.fn(async () => ({})),
  createPoliteContext: vi.fn(async () => ({})),
  fetchWithRateLimit: vi.fn(),
  closeAll: vi.fn(async () => {}),
}));

const detailUrl = 'https://career012.successfactors.eu/career?career_ns=job_listing&company=banquepict&navBarLevel=JOB_SEARCH&career_job_req_id=42&selected_lang=en_GB';

beforeEach(() => {
  vi.mocked(fetchWithRateLimit).mockResolvedValue({
    waitForSelector: vi.fn(),
    $$eval: vi.fn(async () => [detailUrl]),
  } as unknown as Awaited<ReturnType<typeof fetchWithRateLimit>>);
});

afterEach(() => vi.resetAllMocks());

describe('Pictet detail transport', () => {
  it('propagates SuccessFactors authentication failures to the standard runner', async () => {
    const authError = new SuccessFactorsAuthError('HTTP 403', 403);
    vi.mocked(fetchSuccessFactorsJobs).mockImplementation(async function* () {
      throw authError;
    });

    await expect(fetchAllPictetJobs()).rejects.toBeInstanceOf(AntiBotBlockError);
  });

  it('continues to skip a detail reported as removed', async () => {
    vi.mocked(fetchSuccessFactorsJobs).mockImplementation(async function* () {
      throw new SuccessFactorsApiError('HTTP 404', 404);
    });

    await expect(fetchAllPictetJobs()).resolves.toEqual([]);
  });
});
