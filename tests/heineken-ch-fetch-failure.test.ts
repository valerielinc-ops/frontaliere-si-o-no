import { beforeEach, describe, expect, it, vi } from 'vitest';

const crawlerMocks = vi.hoisted(() => ({
  createBrowser: vi.fn(),
  createPoliteContext: vi.fn(),
  fetchWithRateLimit: vi.fn(),
  closeAll: vi.fn(),
  fetchHtml: vi.fn(),
}));

vi.mock('../scripts/lib/ats-clients/playwright-runtime.mjs', () => ({
  createBrowser: crawlerMocks.createBrowser,
  createPoliteContext: crawlerMocks.createPoliteContext,
  fetchWithRateLimit: crawlerMocks.fetchWithRateLimit,
  closeAll: crawlerMocks.closeAll,
  AntiBotBlockError: class AntiBotBlockError extends Error {},
  BrowserLaunchError: class BrowserLaunchError extends Error {},
  NavigationTimeout: class NavigationTimeout extends Error {},
}));

vi.mock('../scripts/lib/crawler-template.mjs', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return { ...actual, fetchHtml: crawlerMocks.fetchHtml };
});

import { fetchAllHeinekenChJobs } from '../scripts/lib/heineken-ch-job-parser.mjs';
import { BrowserLaunchError } from '../scripts/lib/ats-clients/playwright-runtime.mjs';

describe('Heineken crawler fetch failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    crawlerMocks.createBrowser.mockResolvedValue({});
    crawlerMocks.createPoliteContext.mockResolvedValue({});
    crawlerMocks.closeAll.mockResolvedValue(undefined);
  });

  it('reports browser setup failure as an unobserved connection error', async () => {
    crawlerMocks.createBrowser.mockRejectedValueOnce(new BrowserLaunchError('Chromium unavailable'));

    await expect(fetchAllHeinekenChJobs()).resolves.toEqual({
      jobs: [],
      fetchOutcome: 'connection_error',
    });
  });

  it('propagates an unclassified browser setup error', async () => {
    crawlerMocks.createBrowser.mockRejectedValueOnce(new TypeError('runtime contract changed'));

    await expect(fetchAllHeinekenChJobs()).rejects.toThrow('runtime contract changed');
  });

  it('reports a reachable listing with no recognized job links as selector miss', async () => {
    const listingPage = {
      waitForSelector: vi.fn().mockRejectedValue(new Error('listing selector timeout')),
      close: vi.fn().mockResolvedValue(undefined),
    };
    crawlerMocks.fetchWithRateLimit.mockResolvedValueOnce(listingPage);
    crawlerMocks.fetchHtml.mockResolvedValueOnce('<html><body>No links</body></html>');

    await expect(fetchAllHeinekenChJobs()).resolves.toEqual({
      jobs: [],
      fetchOutcome: 'selector_miss',
    });
    expect(crawlerMocks.fetchHtml).toHaveBeenCalledTimes(1);
  });

  it('fails the detail snapshot when every listed vacancy is unreadable', async () => {
    const listingPage = {
      waitForSelector: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue([{
        href: '/job/heineken-switzerland/switzerland/engineer',
        title: 'Engineer',
      }]),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const detailPage = {
      waitForSelector: vi.fn().mockRejectedValue(new Error('article not rendered')),
      evaluate: vi.fn().mockResolvedValue({ articleText: '', applyHref: '', h1: '', docTitle: '' }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    crawlerMocks.fetchWithRateLimit
      .mockResolvedValueOnce(listingPage)
      .mockResolvedValueOnce(detailPage);

    await expect(fetchAllHeinekenChJobs()).rejects.toMatchObject({
      specDetailDrop: { candidates: 1, rejected: 1 },
      specDiscoveredCount: 1,
    });
  });
});
