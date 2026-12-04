import { describe, expect, it } from 'vitest';
import { EDGE_PUSHED_FILES, resolveEdgePushedFileEntry } from '../infra/cloudflare-worker/locale-router.js';
import { selectedEntries } from '../scripts/publish-edge-files.mjs';
import { newJobsSitemapBlocksForRun } from '../scripts/publish-jobs-fast.mjs';
import { NEW_JOBS_SITEMAP_PATH, renderNewJobsSitemapEntry } from '../scripts/lib/new-jobs-sitemap.mjs';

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
