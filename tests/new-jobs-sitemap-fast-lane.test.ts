import { buildNewJobSitemapRows, type ActiveJobSitemapLocale } from '../build-plugins/shared/activeJobSitemapEligibility';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EDGE_PUSHED_FILES, resolveEdgePushedFileEntry } from '../infra/cloudflare-worker/locale-router.js';
import { selectedEntries } from '../scripts/publish-edge-files.mjs';
import { newlyListedJobUrls, newJobsSitemapBlocksForRun } from '../scripts/publish-jobs-fast.mjs';
import { NEW_JOBS_SITEMAP_PATH, renderNewJobsSitemapEntry } from '../scripts/lib/new-jobs-sitemap.mjs';

import { submitNewJobsSitemap } from '../scripts/lib/new-jobs-search-notify.mjs';

const BASE = 'https://frontaliereticino.ch';
const block = (path: string) =>
  renderNewJobsSitemapEntry({ loc: `${BASE}${path}`, alternates: [], lastmod: '2026-12-04T10:00:00.000Z' });
const receipt = {
  sitemapEntries: [
    {
      loc: `${BASE}/it/`,
      newJobBlocks: [
        { loc: `${BASE}/it/`, block: block('/it/') },
        { loc: `${BASE}/en/x/`, block: block('/en/x/') },
        { loc: `${BASE}/de/x/`, block: block('/de/x/') },
      ],
    },
    { loc: `${BASE}/old/`, newJobBlocks: [] },
    { loc: `${BASE}/nofield/` },
  ],
};

describe('shared new-job rows', () => {
  it('admits a recent pending non-Italian source without a regular Italian row', () => {
    const now = Date.now();
    const firstSeenAt = new Date(now - 3_600_000).toISOString();
    const job = { firstSeenAt, needsRetranslation: true, sourceLang: 'de' };
    const pending = new Map<ActiveJobSitemapLocale, string>([['de', '/de/angebot/']]);
    const rows = buildNewJobSitemapRows(job, new Map(), pending, BASE, now).rows;
    expect(rows.map(({ loc }) => loc)).toEqual([`${BASE}/de/angebot/`]);
    expect(rows[0].block).toContain(`<lastmod>${firstSeenAt}</lastmod>`);
    expect(rows[0].block).not.toContain('hreflang');
    expect(newJobsSitemapBlocksForRun({ sitemapEntries: [{ newJobBlocks: rows }] }, new Set(['/de/angebot/']))).toEqual([rows[0].block]);
    expect(buildNewJobSitemapRows(job, new Map(), pending, BASE, now + 72 * 3_600_000).rows).toEqual([]);
  });
});

describe('sitemap-new-jobs.xml edge registration', () => {
  it('is served from R2 by the Worker and refreshed by the fast lane and the full publish', () => {
    const entry = resolveEdgePushedFileEntry(NEW_JOBS_SITEMAP_PATH);
    expect(entry).toEqual({
      cdnKey: '/edge/sitemap-new-jobs.xml',
      contentType: 'application/xml; charset=utf-8',
      producer: 'jobs-fast',
    });
    expect(EDGE_PUSHED_FILES[NEW_JOBS_SITEMAP_PATH]).toBe(entry);
  });

  it('publish-edge-files selects it for the full-build artifact and by name', () => {
    const byProducer = selectedEntries(['node', 'publish-edge-files.mjs', '--producer=jobs-fast']).map(([p]) => p);
    expect(byProducer).toContain(NEW_JOBS_SITEMAP_PATH);
    const only = selectedEntries(['node', 'publish-edge-files.mjs', `--only=${NEW_JOBS_SITEMAP_PATH}`]).map(([p]) => p);
    expect(only).toEqual([NEW_JOBS_SITEMAP_PATH]);
  });
});

describe('newJobsSitemapBlocksForRun', () => {
  it('lists only locs whose page this run verified live and indexable', () => {
    const blocks = newJobsSitemapBlocksForRun(receipt, new Set(['/it/', '/en/x/']));
    expect(blocks).toHaveLength(2);
    expect(blocks.join('')).toContain('/it/');
    expect(blocks.join('')).toContain('/en/x/');
    expect(blocks.join('')).not.toContain('/de/x/');
  });

  it('lists nothing when no page was verified (noindex or missing)', () => {
    expect(newJobsSitemapBlocksForRun(receipt, new Set())).toEqual([]);
  });

  it('ignores entries without the field and foreign hosts', () => {
    const foreign = { sitemapEntries: [{ newJobBlocks: [{ loc: 'https://example.com/it/', block: block('/it/') }] }] };
    expect(newJobsSitemapBlocksForRun(foreign, new Set(['/it/']))).toEqual([]);
    expect(newJobsSitemapBlocksForRun({}, new Set(['/it/']))).toEqual([]);
  });
});


describe('new-job publish notifications', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('only selects URLs from this run that were newly listed and survived live verification', () => {
    const blocks = newJobsSitemapBlocksForRun(receipt, new Set(['/it/', '/en/x/', '/de/x/']));
    const live = new Set([`${BASE}/it/`, `${BASE}/en/x/`, `${BASE}/unrelated/`]);
    expect(newlyListedJobUrls(blocks, block('/it/'), live)).toEqual([`${BASE}/en/x/`]);
  });

  it('submits the new-job sitemap once to the domain property', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(submitNewJobsSitemap('test-token')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Afrontaliereticino.ch/sitemaps/${encodeURIComponent(BASE + NEW_JOBS_SITEMAP_PATH)}`,
      expect.objectContaining({ method: 'PUT', headers: { Authorization: 'Bearer test-token' } }),
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('HTTP 204'));
  });

  it('warns and resolves on Search Console rejection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(submitNewJobsSitemap('test-token')).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 403'));
  });
});
