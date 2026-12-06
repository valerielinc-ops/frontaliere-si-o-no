import { describe, expect, it } from 'vitest';
import {
  NEW_JOBS_SITEMAP_EMPTY,
  NEW_JOBS_SITEMAP_FILE,
  NEW_JOBS_WINDOW_MS,
  isWithinNewJobsWindow,
  mergeNewJobsSitemap,
  newJobFirstSeenIso,
  parseNewJobsSitemapBlocks,
  pruneNewJobsSitemapForServing,
  pruneNewJobsSitemapXml,
  renderNewJobsSitemap,
  renderNewJobsSitemapEntry,
} from '../scripts/lib/new-jobs-sitemap.mjs';
import { isJobSitemapFilename, isJobSitemapShardFilename } from '../scripts/lib/sitemap-shard.mjs';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const entry = (path: string, lastmod: string) =>
  renderNewJobsSitemapEntry({
    loc: `https://frontaliereticino.ch${path}`,
    alternates: [
      { hreflang: 'it', href: `https://frontaliereticino.ch${path}` },
      { hreflang: 'x-default', href: `https://frontaliereticino.ch${path}` },
    ],
    lastmod,
  });

describe('sitemap-new-jobs.xml name', () => {
  it('is not a job-sitemap family name, so the shard reconciler cannot prune or delete it', () => {
    expect(NEW_JOBS_SITEMAP_FILE).toBe('sitemap-new-jobs.xml');
    expect(isJobSitemapFilename(NEW_JOBS_SITEMAP_FILE)).toBe(false);
    expect(isJobSitemapShardFilename(NEW_JOBS_SITEMAP_FILE)).toBe(false);
    // The rejected name WOULD have been taken for a shard.
    expect(isJobSitemapShardFilename('sitemap-jobs-new.xml')).toBe(true);
  });
});

describe('72-hour window', () => {
  it('keeps a job first seen 71h ago and drops one first seen 73h ago', () => {
    expect(newJobFirstSeenIso({ firstSeenAt: hoursAgo(71) }, NOW)).toBe(hoursAgo(71));
    expect(newJobFirstSeenIso({ firstSeenAt: hoursAgo(73) }, NOW)).toBeNull();
  });

  it('the boundary is exclusive at exactly 72h and a future date is invalid', () => {
    expect(isWithinNewJobsWindow(NOW - NEW_JOBS_WINDOW_MS, NOW)).toBe(false);
    expect(isWithinNewJobsWindow(NOW - NEW_JOBS_WINDOW_MS + 1, NOW)).toBe(true);
    expect(isWithinNewJobsWindow(NOW + 1, NOW)).toBe(false);
    expect(newJobFirstSeenIso({ firstSeenAt: hoursAgo(-2) }, NOW)).toBeNull();
  });

  it('a job without a valid firstSeenAt is never listed, whatever its other dates', () => {
    expect(newJobFirstSeenIso({}, NOW)).toBeNull();
    expect(newJobFirstSeenIso({ firstSeenAt: 'not-a-date' }, NOW)).toBeNull();
    expect(newJobFirstSeenIso({ datePosted: hoursAgo(1), crawledAt: hoursAgo(1), postingDateSource: 'reported' }, NOW)).toBeNull();
  });

  it('lastmod is a full UTC datetime, not a day', () => {
    expect(newJobFirstSeenIso({ firstSeenAt: '2026-12-04T09:30:00+02:00' }, NOW)).toBe('2026-12-04T07:30:00.000Z');
  });
});

describe('document', () => {
  it('lists newest first, one block per loc, with the hreflang group', () => {
    const xml = renderNewJobsSitemap([
      entry('/a/', hoursAgo(10)),
      entry('/b/', hoursAgo(1)),
      entry('/a/', hoursAgo(2)),
    ]);
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(['https://frontaliereticino.ch/b/', 'https://frontaliereticino.ch/a/']);
    expect(xml).toContain('hreflang="x-default"');
    expect(xml.startsWith('<?xml')).toBe(true);
    expect(xml.trimEnd().endsWith('</urlset>')).toBe(true);
  });

  it('returns an empty string, never an empty urlset', () => {
    expect(renderNewJobsSitemap([])).toBe('');
  });

  it('is bounded by the cap, keeping the newest', () => {
    const xml = renderNewJobsSitemap([entry('/old/', hoursAgo(50)), entry('/new/', hoursAgo(1))], 1);
    expect(xml).toContain('/new/');
    expect(xml).not.toContain('/old/');
  });
});

describe('pruneNewJobsSitemapXml (serve-time and publish-time pruning)', () => {
  const xml = renderNewJobsSitemap([
    entry('/fresh/', hoursAgo(5)),
    entry('/edge/', hoursAgo(71.5)),
    entry('/stale/', hoursAgo(80)),
  ]);

  it('drops rows older than 72h at the given clock', () => {
    const pruned = pruneNewJobsSitemapXml(xml, NOW);
    expect(pruned).toContain('/fresh/');
    expect(pruned).toContain('/edge/');
    expect(pruned).not.toContain('/stale/');
  });

  it('later in time the same document loses more rows, and ends empty', () => {
    expect(pruneNewJobsSitemapXml(xml, NOW + 2 * 3_600_000)).not.toContain('/edge/');
    expect(pruneNewJobsSitemapXml(xml, NOW + 100 * 3_600_000)).toBe('');
  });

  it('drops a row with no or invalid lastmod', () => {
    const bad = ' <url>\n <loc>https://frontaliereticino.ch/x/</loc>\n </url>';
    expect(pruneNewJobsSitemapXml(`<urlset>\n${bad}\n</urlset>`, NOW)).toBe('');
  });

  it('is idempotent', () => {
    const once = pruneNewJobsSitemapXml(xml, NOW);
    expect(pruneNewJobsSitemapXml(once, NOW)).toBe(once);
    expect(parseNewJobsSitemapBlocks(once)).toHaveLength(2);
  });
});

describe('empty and serve-time document', () => {
  it('serves a valid empty urlset when pruning leaves nothing, never a stale row', () => {
    const stale = renderNewJobsSitemap([entry('/stale/', hoursAgo(100))]);
    const served = pruneNewJobsSitemapForServing(stale, NOW);
    expect(served).toBe(NEW_JOBS_SITEMAP_EMPTY);
    expect(served).not.toContain('<url>');
    expect(served.startsWith('<?xml')).toBe(true);
  });

  it('serves the pruned document when rows remain', () => {
    const xml = renderNewJobsSitemap([entry('/fresh/', hoursAgo(5)), entry('/stale/', hoursAgo(100))]);
    const served = pruneNewJobsSitemapForServing(xml, NOW);
    expect(served).toContain('/fresh/');
    expect(served).not.toContain('/stale/');
  });
});

describe('mergeNewJobsSitemap (fast lane)', () => {
  const live = renderNewJobsSitemap([entry('/live-a/', hoursAgo(30)), entry('/live-b/', hoursAgo(80))]);
  const locOf = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace('https://frontaliereticino.ch', ''));

  it('adds the run, prunes the window, keeps the rest newest first', () => {
    const merged = mergeNewJobsSitemap(live, [entry('/new/', hoursAgo(0.1))], { nowMs: NOW });
    expect(locOf(merged)).toEqual(['/new/', '/live-a/']);
  });

  it('a block of the run replaces the live row with the same loc', () => {
    const merged = mergeNewJobsSitemap(live, [entry('/live-a/', hoursAgo(1))], { nowMs: NOW });
    expect(locOf(merged)).toEqual(['/live-a/']);
    expect(merged).toContain(hoursAgo(1));
  });

  it('removed locs leave, even when the run also lists them', () => {
    const merged = mergeNewJobsSitemap(live, [entry('/new/', hoursAgo(0.1))], {
      nowMs: NOW,
      removeLocs: ['https://frontaliereticino.ch/live-a/', 'https://frontaliereticino.ch/new/'],
    });
    expect(merged).toBe('');
  });

  it('starts from nothing when there is no live document', () => {
    expect(locOf(mergeNewJobsSitemap('', [entry('/n/', hoursAgo(1))], { nowMs: NOW }))).toEqual(['/n/']);
    expect(mergeNewJobsSitemap('', [], { nowMs: NOW })).toBe('');
  });
});
