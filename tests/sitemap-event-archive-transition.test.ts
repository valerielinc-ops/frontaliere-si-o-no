// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EVENT_ARCHIVE_NOINDEX_TARGET_MARKER } from '../build-plugins/shared/eventArchiveNoindexTargetMarker.mjs';
import {
  buildSitemapFamilyBridgeEvidence,
  buildSitemapFamilyRetentionEvidence,
} from '../scripts/ci/build-sitemap-family-bridge-evidence.mjs';
import {
  SITEMAP_FAMILY_EVENT_ARCHIVE_BRIDGE_REASON,
  SITEMAP_FAMILY_EVENT_ARCHIVE_LIFECYCLE,
  SITEMAP_FAMILY_EVENT_ARCHIVE_PAGE_TYPE,
  SITEMAP_FAMILY_EVENT_ARCHIVE_TARGET_MARKER,
  evaluateSitemapFamilyCoverage,
} from '../scripts/lib/sitemap-family-coverage.mjs';

const ORIGIN = 'https://frontaliereticino.ch';
const NO_DECLARATIONS = { version: 1, decreases: [] };
const roots: string[] = [];
const snapshot = (urls: string[]) => ({ version: 3, perSitemap: { 'sitemap-eventi.xml': urls } });

function dist(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-event-archive-'));
  roots.push(root);
  for (const [relative, html] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('event municipal archive transition evidence', () => {
  it('attests only the explicitly marked municipal past archive transition', () => {
    const archiveUrl = `${ORIGIN}/de/veranstaltungen/bern/lützelflüh/`;
    const stillListedUrl = `${ORIGIN}/de/veranstaltungen/bern/biel/`;
    const previous = snapshot([archiveUrl, stillListedUrl]);
    const current = snapshot([stillListedUrl]);
    const html = [
      '<!doctype html><HTML><HEAD>',
      '<META NAME="ROBOTS" CONTENT="NoIndex, Follow">',
      `<LINK REL="canonical" HREF="${archiveUrl}">`,
      '</HEAD><BODY>',
      `<script>const decoy = '<div data-events-page="historical_archive" data-events-lifecycle="past">';</script>`,
      '<!-- <div data-events-page="historical_archive" data-events-lifecycle="past"> -->',
      EVENT_ARCHIVE_NOINDEX_TARGET_MARKER,
      '<DIV DATA-EVENTS-PAGE="historical_archive" DATA-EVENTS-LIFECYCLE="past">archivio</DIV>',
      '</BODY></HTML>',
    ].join('');
    const root = dist({ 'de/veranstaltungen/bern/lützelflüh/index.html': html });
    const bridge = buildSitemapFamilyBridgeEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, locale: 'de' });
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, locale: 'de' });
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, bridge, retention);

    expect(bridge).toMatchObject({ complete: true, entries: [{
      family: 'events',
      url: archiveUrl,
      path: 'de/veranstaltungen/bern/lützelflüh/index.html',
      robots: 'noindex,follow',
      canonicalSelf: true,
      reason: SITEMAP_FAMILY_EVENT_ARCHIVE_BRIDGE_REASON,
      targetMarker: SITEMAP_FAMILY_EVENT_ARCHIVE_TARGET_MARKER,
      pageType: SITEMAP_FAMILY_EVENT_ARCHIVE_PAGE_TYPE,
      lifecycle: SITEMAP_FAMILY_EVENT_ARCHIVE_LIFECYCLE,
    }] });
    expect(result.regressions).toEqual([]);
    expect(result.retained).toEqual([]);
    expect(result.eventArchiveTransitions).toMatchObject([{
      family: 'events', previousCount: 2, currentCount: 1, eventArchiveCount: 1,
    }]);
  });

  it.each([
    {
      label: 'event detail context',
      url: `${ORIGIN}/de/veranstaltungen/bern/lützelflüh/`,
      head: '',
      context: '<div data-events-page="event_detail" data-events-lifecycle="past">',
    },
    {
      label: 'duplicate robots headers',
      url: `${ORIGIN}/de/veranstaltungen/bern/lützelflüh/`,
      head: '<meta name="robots" content="index,follow">',
      context: '<div data-events-page="historical_archive" data-events-lifecycle="past">archivio</div>',
    },
    {
      label: 'canonical elsewhere',
      url: `${ORIGIN}/de/veranstaltungen/bern/lützelflüh/`,
      head: `<link rel="canonical" href="${ORIGIN}/de/veranstaltungen/bern/anderer-ort/">`,
      context: '<div data-events-page="historical_archive" data-events-lifecycle="past">archivio</div>',
    },
    {
      label: 'duplicate event page attributes',
      url: `${ORIGIN}/de/veranstaltungen/bern/lützelflüh/`,
      head: '',
      context: '<div data-events-page="historical_archive" data-events-page="event_detail" data-events-lifecycle="past">archivio</div>',
    },
    {
      label: 'duplicate canonical href attributes',
      url: `${ORIGIN}/de/veranstaltungen/bern/lützelflüh/`,
      head: `<link rel="canonical" href="${ORIGIN}/de/veranstaltungen/bern/lützelflüh/" href="${ORIGIN}/de/veranstaltungen/bern/anderer-ort/">`,
      context: '<div data-events-page="historical_archive" data-events-lifecycle="past">archivio</div>',
    },
    {
      label: 'no-slash sitemap alias',
      url: `${ORIGIN}/de/veranstaltungen/bern/lützelflüh`,
      head: '',
      context: '<div data-events-page="historical_archive" data-events-lifecycle="past">archivio</div>',
    },
    {
      label: 'query-bearing sitemap URL',
      url: `${ORIGIN}/de/veranstaltungen/bern/lützelflüh/?source=old`,
      head: '',
      context: '<div data-events-page="historical_archive" data-events-lifecycle="past">archivio</div>',
    },
  ])('does not use the archive proof for $label', ({ url: archiveUrl, head, context }) => {
    const stillListedUrl = `${ORIGIN}/de/veranstaltungen/bern/biel/`;
    const previous = snapshot([archiveUrl, stillListedUrl]);
    const current = snapshot([stillListedUrl]);
    const html = [
      '<html><head><meta name="robots" content="noindex,follow">',
      `<link rel="canonical" href="${archiveUrl}">`, head,
      '</head><body>', EVENT_ARCHIVE_NOINDEX_TARGET_MARKER, context, '</body></html>',
    ].join('');
    const root = dist({ 'de/veranstaltungen/bern/lützelflüh/index.html': html });
    const bridge = buildSitemapFamilyBridgeEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, locale: 'de' });
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, locale: 'de' });
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, bridge, retention);

    expect(bridge.entries).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('1 removed URL(s) have no retention evidence');
  });
});
