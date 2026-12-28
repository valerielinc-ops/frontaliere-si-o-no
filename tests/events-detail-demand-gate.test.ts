// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILD_DATE_STAMP } from '../build-plugins/constants';
import { assignLiveEventSlugs, eventDetailDemandGate, eventsSeoPagesPlugin, pathForEventDetail } from '../build-plugins/eventsSeoPagesPlugin';
import { reset } from '../build-plugins/sharedWriteRegistry';
import { replaceEmittedEventArchivePaths } from '../build-plugins/shared/eventArchiveCompat';
import { _resetForTests as resetTrafficEvidence, GSC_DEMAND_MIN_IMPRESSED_PATHS, GSC_DEMAND_WINDOW_DAYS } from '../build-plugins/shared/trafficEvidenceFilter';

const fixtures = vi.hoisted(() => ({ events: [] as Array<Record<string, unknown>> }));
vi.mock('../scripts/lib/events-utils.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/lib/events-utils.mjs')>();
  return { ...actual, loadEventsDataset: (file?: string) => ({ events: file ? [] : fixtures.events, totalEvents: file ? 0 : fixtures.events.length }) };
});
vi.mock('../build-plugins/shared/buildSignals', () => ({ staticPagesFlushed: Promise.resolve() }));

const roots: string[] = [];
const temporary = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'events-demand-gate-')); roots.push(root); return root; };
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  fixtures.events = [];
  reset();
  replaceEmittedEventArchivePaths([]);
  resetTrafficEvidence();
});

const day = (offset: number) => new Date(Date.parse(`${BUILD_DATE_STAMP}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
const event = (key: string, canton: string, comune: string, offset: number) => ({
  id: `fixture-agenda:${key}`, title: `Rassegna ${key}`, description: `Rassegna ${key}: concerti, mercato e visite guidate nel centro storico.`,
  startDate: day(offset), endDate: day(offset), canton, comune,
  url: `https://agenda.example.ch/${key}`, sourceKey: 'fixture-agenda', sourceName: 'Agenda di prova',
});
const FIXTURE = [
  event('ti-upcoming', 'TI', 'Lugano', 5),
  event('ti-past', 'TI', 'Lugano', -30),
  event('ge-upcoming', 'GE', 'Lancy', 5),
  event('ge-shown', 'GE', 'Lancy', 6),
  event('ge-past', 'GE', 'Lancy', -30),
];

async function emit(root: string, events = FIXTURE) {
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'swiss-stops.json'), '{"stops":[]}');
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fixtures.events = events.map((ev) => ({ ...ev }));
  reset();
  replaceEmittedEventArchivePaths([]);
  resetTrafficEvidence();
  const close = eventsSeoPagesPlugin(root).closeBundle;
  if (typeof close !== 'function') throw new Error('Expected the normal event producer hook');
  await close.call({} as never);
}

/** Italian detail pages by fixture key → { urlPath, html }. */
function itDetails(distDir: string, events = FIXTURE): Map<string, { urlPath: string; html: string }> {
  const out = new Map<string, { urlPath: string; html: string }>();
  const slugs = assignLiveEventSlugs(events);
  const keysBySlug = new Map(events.map((ev) => [slugs.get(ev.id), ev.id.split(':')[1]]));
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (entry.name !== 'index.html') continue;
      const html = fs.readFileSync(full, 'utf8');
      if (!/data-events-page=["']?event_detail\b/.test(html)) continue;
      const urlPath = `/${path.relative(distDir, path.dirname(full)).split(path.sep).join('/')}/`;
      if (/^\/(en|de|fr)\//.test(urlPath)) continue;
      const key = keysBySlug.get(path.basename(path.dirname(full)));
      if (key) out.set(key, { urlPath, html });
    }
  };
  walk(distDir);
  return out;
}

const robotsOf = (html: string) => html.match(/<meta[^>]*\bname=["']?robots["']?[^>]*\bcontent=["']?([^"'>]+)/i)?.[1]?.replace(/\s+/g, '');

function readUpcomingSitemaps(distDir: string): string {
  return fs.readdirSync(distDir)
    .filter((file) => /^sitemap-eventi(?:-[a-z0-9-]+)?\.xml$/.test(file) && file !== 'sitemap-eventi-storici.xml')
    .map((file) => fs.readFileSync(path.join(distDir, file), 'utf8'))
    .join('\n');
}

describe('event detail indexability', () => {
  it('keeps genuine event details indexable without demand evidence', async () => {
    const root = temporary();
    await emit(root);
    const details = itDetails(path.join(root, 'dist'));
    expect([...details.keys()].sort()).toEqual(['ge-past', 'ge-shown', 'ge-upcoming', 'ti-past', 'ti-upcoming']);
    for (const [key, { html }] of details) expect(robotsOf(html), key).not.toMatch(/noindex/);
  });

  it('lists genuine upcoming details regardless of demand and keeps rich past details in the archive', async () => {
    const discovery = temporary();
    await emit(discovery);
    const shownIt = itDetails(path.join(discovery, 'dist')).get('ge-shown')!.urlPath;
    // Only the EN alternate of ge-shown has Search Console demand.
    const upcomingIt = itDetails(path.join(discovery, 'dist')).get('ge-upcoming')!.urlPath;
    const shownSlug = shownIt.split('/').filter(Boolean).pop()!;
    expect(pathForEventDetail('it', 'Lancy', shownSlug, 'GE')).toBe(shownIt);
    const shownEn = pathForEventDetail('en', 'Lancy', shownSlug, 'GE');

    const root = temporary();
    const pages: Record<string, number> = { [shownEn]: 4 };
    for (let index = 0; index < GSC_DEMAND_MIN_IMPRESSED_PATHS; index++) pages[`/fixture-impressed-${index}/`] = 1;
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'evidence-index.json'), JSON.stringify({ windowDays: GSC_DEMAND_WINDOW_DAYS, gsc: { pages } }));
    await emit(root);

    const legacyGate = eventDetailDemandGate(root, true);
    expect(legacyGate({ canton: 'GE', comune: 'Lancy', slug: shownSlug }, false)).toBe(true);
    expect(legacyGate({ canton: 'GE', comune: 'Lancy', slug: upcomingIt.split('/').filter(Boolean).pop()! }, false)).toBe(false);
    const details = itDetails(path.join(root, 'dist'));
    const upcomingSitemap = readUpcomingSitemaps(path.join(root, 'dist'));
    const historicalSitemap = fs.readFileSync(path.join(root, 'dist', 'sitemap-eventi-storici.xml'), 'utf8');
    const inUpcomingSitemap = (urlPath: string) => upcomingSitemap.includes(`<loc>https://frontaliereticino.ch${urlPath}</loc>`);
    const inHistoricalSitemap = (urlPath: string) => historicalSitemap.includes(`<loc>https://frontaliereticino.ch${urlPath}</loc>`);
    // Every locale of an upcoming event is listed, not only the Italian one.
    expect(inUpcomingSitemap(shownEn)).toBe(true);
    const ended = new Set(['ti-past', 'ge-past']);
    expect([...details.keys()].sort()).toEqual(['ge-past', 'ge-shown', 'ge-upcoming', 'ti-past', 'ti-upcoming']);
    for (const [key, detail] of details) {
      expect(robotsOf(detail.html), key).not.toMatch(/noindex/);
      expect(inUpcomingSitemap(detail.urlPath), key).toBe(!ended.has(key));
      expect(inHistoricalSitemap(detail.urlPath), key).toBe(ended.has(key));
    }
  });

  it('keeps source test records out of the upcoming sitemap while listing a ski test event', async () => {
    const root = temporary();
    const events = [
      { ...event('source-test', 'ZH', 'Zurich', 5), title: 'TEST - Wein' },
      { ...event('ski-test', 'ZH', 'Zurich', 6), title: 'Test sci Stöckli' },
      { ...event('exact-title', 'ZH', '', 7), title: 'Test Veranstaltung' },
      { ...event('border-test', 'TI', 'Lugano', 8), title: 'Test Event' },
      { ...event('past-test', 'ZH', 'Zurich', -30), title: 'Test Event' },
    ];
    await emit(root, events);

    const distDir = path.join(root, 'dist');
    const details = itDetails(distDir, events);
    const sitemap = readUpcomingSitemaps(distDir);
    for (const key of ['source-test', 'exact-title']) {
      const detail = details.get(key)!;
      expect(robotsOf(detail.html), key).toBe('noindex,follow');
      expect(sitemap).not.toContain(`<loc>https://frontaliereticino.ch${detail.urlPath}</loc>`);
    }
    for (const key of ['ski-test', 'border-test']) {
      const detail = details.get(key)!;
      expect(robotsOf(detail.html), key).not.toMatch(/noindex/);
      expect(sitemap).toContain(`<loc>https://frontaliereticino.ch${detail.urlPath}</loc>`);
    }
    expect(robotsOf(details.get('past-test')!.html)).not.toMatch(/noindex/);
  });
});
