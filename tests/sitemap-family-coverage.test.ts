import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import {
  countSitemapFamilyUrls,
  diffSitemapFamilyUrls,
  evaluateSitemapFamilyCoverage,
  filterExternallyServedUrlsFromSitemapCoverage,
  validateSitemapFamilyBridgeEvidence,
} from '../scripts/lib/sitemap-family-coverage.mjs';

const NO_DECLARATIONS = { version: 1, decreases: [] };

const snapshot = (perSitemap: Record<string, string[]>) => ({ version: 3, perSitemap });
const familyUrls = (family: string, count: number, origin = 'https://frontaliereticino.ch') =>
  Array.from({ length: count }, (_, index) => `${origin}/${family}/${String(index).padStart(4, '0')}/`);

function bridgeEvidence(previous: { perSitemap: Record<string, string[]> }, current: { perSitemap: Record<string, string[]> }, family: string) {
  const previousUrls = new Set(Object.values(previous.perSitemap).flat());
  const currentUrls = new Set(Object.values(current.perSitemap).flat());
  const removed = [...previousUrls].filter((url) => !currentUrls.has(url));
  return {
    schemaVersion: 1,
    kind: 'sitemap-family-bridge-evidence',
    complete: true,
    entries: removed.map((url) => ({
      family,
      url,
      path: `${new URL(url).pathname.replace(/^\/+|\/+$/gu, '')}/index.html`,
      sha256: 'a'.repeat(64),
      robots: 'noindex,follow',
    })),
  };
}

describe('sitemap family URL coverage ratchet', () => {
  it('counts unique URLs across topic shards and the separate event archives', () => {
    const counts = countSitemapFamilyUrls(snapshot({
      'sitemap-topics-frontaliere.xml': ['https://frontaliereticino.ch/topic/a/', 'https://frontaliereticino.ch/topic/shared/'],
      'sitemap-topics-svizzera.xml': ['https://frontaliereticino.ch/topic/b/', 'https://frontaliereticino.ch/topic/shared/'],
      'sitemap-eventi.xml': ['https://frontaliereticino.ch/eventi/futuro/', 'https://frontaliereticino.ch/eventi/archivio/'],
      'sitemap-eventi-storici.xml': ['https://frontaliereticino.ch/eventi/passato/', 'https://frontaliereticino.ch/eventi/archivio/'],
      'sitemap-pages.xml': ['https://frontaliereticino.ch/una-pagina/'],
    }));

    expect(counts.topics).toBe(3);
    expect(counts.events).toBe(3);
    expect(counts['job-market']).toBe(0);
  });

  it('preserves coverage when an upcoming detail moves to a cantonal sitemap', () => {
    const hub = 'https://frontaliereticino.ch/eventi/zurigo/';
    const detail = `${hub}zurich/evento/`;
    const previous = snapshot({ 'sitemap-eventi.xml': [hub, detail] });
    const current = snapshot({ 'sitemap-eventi.xml': [hub], 'sitemap-eventi-zurigo.xml': [detail] });

    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS);
    expect(result.regressions).toEqual([]);
    expect(result.families.find(({ family }) => family === 'events')).toMatchObject({ previousCount: 2, currentCount: 2, delta: 0 });
  });

  it('passes when archived details move to a separate sitemap without lowering event coverage', () => {
    const previous = snapshot({
      'sitemap-eventi.xml': ['https://frontaliereticino.ch/eventi/futuro/', 'https://frontaliereticino.ch/eventi/passato/'],
      'sitemap-topics-frontaliere.xml': ['https://frontaliereticino.ch/topic/a/'],
    });
    const current = snapshot({
      'sitemap-eventi.xml': ['https://frontaliereticino.ch/eventi/futuro/'],
      'sitemap-eventi-storici.xml': ['https://frontaliereticino.ch/eventi/passato/'],
      'sitemap-topics-frontaliere.xml': ['https://frontaliereticino.ch/topic/a/'],
      'sitemap-topics-svizzera.xml': ['https://frontaliereticino.ch/topic/b/'],
    });

    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS);
    expect(result.regressions).toEqual([]);
    expect(result.families.find(({ family }) => family === 'events')?.delta).toBe(0);
    expect(result.families.find(({ family }) => family === 'topics')?.delta).toBe(1);
  });

  it('excludes corpus-owned article URLs from family coverage in both deploy gates', () => {
    const previous = snapshot({
      'sitemap-topics-frontaliere.xml': [
        'https://frontaliereticino.ch/articoli-frontaliere/argomenti/assicurazioni/',
        'https://frontaliereticino.ch/articoli-frontaliere/argomenti/lavoro/',
        'https://frontaliereticino.ch/tema-editoriale/',
      ],
    });
    const current = snapshot({
      'sitemap-topics-frontaliere.xml': [
        'https://frontaliereticino.ch/articoli-frontaliere/argomenti/lavoro/',
        'https://frontaliereticino.ch/tema-editoriale/',
      ],
    });
    const result = evaluateSitemapFamilyCoverage(
      filterExternallyServedUrlsFromSitemapCoverage(previous),
      filterExternallyServedUrlsFromSitemapCoverage(current),
      NO_DECLARATIONS,
    );

    expect(result.families.find(({ family }) => family === 'topics')).toMatchObject({
      previousCount: 1,
      currentCount: 1,
      delta: 0,
    });
    expect(result.regressions).toEqual([]);
  });

  it('fails a family count decrease unless the declaration matches both exact counts', () => {
    const previous = snapshot({ 'sitemap-profession-cities.xml': ['a', 'b', 'c'] });
    const current = snapshot({ 'sitemap-profession-cities.xml': ['a', 'b'] });

    const undeclared = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS);
    expect(undeclared.regressions).toEqual([
      { family: 'profession-cities', previousCount: 3, currentCount: 2, delta: -1 },
    ]);

    const declared = evaluateSitemapFamilyCoverage(previous, current, {
      version: 1,
      decreases: [{
        family: 'profession-cities',
        previousCount: 3,
        currentCount: 2,
        reason: 'Removed one URL after confirming its canonical route redirects permanently.',
      }],
    });
    expect(declared.regressions).toEqual([]);
    expect(declared.allowedDecreases).toHaveLength(1);
    expect(declared.staleDeclarations).toEqual([]);
  });

  it('keeps the structural events family ratchet strict', () => {
    const result = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-eventi.xml': familyUrls('events', 100) }),
      snapshot({ 'sitemap-eventi.xml': familyUrls('events', 99) }),
      NO_DECLARATIONS,
    );

    expect(result.regressions).toEqual([
      { family: 'events', previousCount: 100, currentCount: 99, delta: -1 },
    ]);
    expect(result.churn).toEqual([]);
  });

  it('reports the measured orphan-landings decrease as data-driven churn', () => {
    const result = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1913) }),
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1906) }),
      NO_DECLARATIONS,
      bridgeEvidence(
        snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1913) }),
        snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1906) }),
        'orphan-landings',
      ),
    );

    expect(result.regressions).toEqual([]);
    expect(result.churn).toHaveLength(1);
    expect(result.churn[0]).toMatchObject({
      family: 'orphan-landings', previousCount: 1913, currentCount: 1906, delta: -7, tolerance: 0.1,
    });
  });

  it.each([
    ['https://frontaliereticino.ch/articoli-frontaliere/argomenti/permesso-g/', true],
    ['https://frontaliereticino.ch/topic/permesso-g/', false],
  ])('requires bridge evidence only for locally served removals (%s)', (url, valid) => {
    const previous = snapshot({ 'sitemap-topics-frontaliere.xml': [url] });
    const current = snapshot({ 'sitemap-topics-frontaliere.xml': [] });
    const evidence = { ...bridgeEvidence(previous, current, 'topics'), entries: [] };

    expect(validateSitemapFamilyBridgeEvidence(previous, current, evidence, 'topics')).toEqual({
      valid,
      entries: [],
      errors: valid ? [] : [`topics: missing bridge evidence for removed URL ${url}`],
    });
  });

  it('fails a data-driven decrease closed when bridge evidence is absent', () => {
    const previous = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 100) });
    const current = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 93) });
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS);

    expect(result.churn).toEqual([]);
    expect(result.regressions).toEqual([{ family: 'orphan-landings', previousCount: 100, currentCount: 93, delta: -7 }]);
    expect(result.bridgeEvidenceErrors.join('\n')).toContain('missing or has an unsupported schema');
  });

  describe('a missing bridge page of one family does not void the receipt of the others', () => {
    const orphanPrevious = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 100) });
    const orphanCurrent = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 93) });
    const lostWeek = 'https://frontaliereticino.ch/mercato-fittizio/settimana-99-2099/';
    const withMissing = (missing: unknown[], complete = false) => ({
      ...bridgeEvidence(orphanPrevious, orphanCurrent, 'orphan-landings'),
      complete,
      missing,
    });

    it('accepts the bridges of a family when the only missing page belongs to another family', () => {
      // the measured shape of publish 50471103355: orphan-landings fully bridged, one
      // rolling-window page (job-market) absent from dist
      const week = (n: number) => `https://frontaliereticino.ch/mercato-fittizio/settimana-${n}-2099/`;
      const previous = snapshot({
        ...orphanPrevious.perSitemap,
        'sitemap-job-market.xml': [week(97), week(98), week(99)],
      });
      const current = snapshot({
        ...orphanCurrent.perSitemap,
        'sitemap-job-market.xml': [week(96), week(97), week(98)],
      });
      const evidence = {
        ...bridgeEvidence(previous, current, 'orphan-landings'),
        entries: bridgeEvidence(orphanPrevious, orphanCurrent, 'orphan-landings').entries,
        complete: false,
        missing: [{ family: 'job-market', url: week(99), reason: 'bridge file is absent from dist' }],
      };
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, evidence);

      expect(result.regressions).toEqual([]);
      expect(result.churn).toMatchObject([{ family: 'orphan-landings', previousCount: 100, currentCount: 93 }]);
      // only the family that lost a page answers for it, by name
      expect(result.bridgeEvidenceErrors).toHaveLength(1);
      expect(result.bridgeEvidenceErrors[0]).toMatch(/^job-market: /u);
      expect(result.bridgeEvidenceErrors[0]).toContain(week(99));
    });

    it('ignores a missing item whose URL did not leave the sitemap of its family', () => {
      const evidence = withMissing([{ family: 'job-market', url: lostWeek, reason: 'bridge file is absent from dist' }]);
      const result = evaluateSitemapFamilyCoverage(orphanPrevious, orphanCurrent, NO_DECLARATIONS, evidence);

      expect(result.bridgeEvidenceErrors).toEqual([]);
      expect(result.churn).toMatchObject([{ family: 'orphan-landings' }]);
    });

    it('still refuses the family whose own page is missing', () => {
      const evidence = withMissing([{ family: 'orphan-landings', url: familyUrls('orphan-landings', 100)[99], reason: 'bridge file is absent from dist' }]);
      const result = evaluateSitemapFamilyCoverage(orphanPrevious, orphanCurrent, NO_DECLARATIONS, evidence);

      expect(result.churn).toEqual([]);
      expect(result.regressions).toHaveLength(1);
      expect(result.bridgeEvidenceErrors.join('\n')).toContain('orphan-landings: bridge evidence is missing or has an unsupported schema');
    });

    it.each([
      ['an incomplete receipt that names nothing', []],
      ['a receipt that could not be built (item without a family)', [{ reason: 'cannot build bridge evidence: tar unreadable' }]],
      ['a missing item whose family is blank', [{ family: '', url: lostWeek, reason: 'bridge file is absent from dist' }]],
      ['a missing item attributed to an unknown family', [{ family: 'unexpected-family', url: lostWeek, reason: 'bridge file is absent from dist' }]],
    ])('fails closed for every family on %s', (_name, missing) => {
      const result = evaluateSitemapFamilyCoverage(orphanPrevious, orphanCurrent, NO_DECLARATIONS, withMissing(missing as unknown[]));

      expect(result.churn).toEqual([]);
      expect(result.regressions).toHaveLength(1);
      expect(result.bridgeEvidenceErrors.join('\n')).toContain('bridge evidence is missing or has an unsupported schema');
    });

    it('refuses by name a page that left a rolling-window family without lowering its count', () => {
      // job-market lists a window of weekly archives: week 98 slides out, week 97 slides in,
      // so the count is unchanged, but the page of the week that left is gone from dist.
      const week = (n: number) => `https://frontaliereticino.ch/mercato-fittizio/settimana-${n}-2099/`;
      const previous = snapshot({ 'sitemap-job-market.xml': [week(97), week(98), week(99)] });
      const current = snapshot({ 'sitemap-job-market.xml': [week(96), week(97), week(98)] });
      const evidence = {
        schemaVersion: 1,
        kind: 'sitemap-family-bridge-evidence',
        complete: false,
        entries: [],
        missing: [{ family: 'job-market', url: week(99), reason: 'bridge file is absent from dist' }],
      };
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, evidence);

      expect(result.families.find((entry) => entry.family === 'job-market')?.delta).toBe(0);
      expect(result.bridgeEvidenceErrors).toHaveLength(1);
      expect(result.bridgeEvidenceErrors[0]).toContain('job-market: 1 URL(s) left the sitemap');
      expect(result.bridgeEvidenceErrors[0]).toContain(week(99));
    });

    it.each([
      ['an unreadable file marker', [{ reason: 'evidence file sitemap-family-bridge-evidence-en.json is incomplete, unreadable or has an unsupported schema' }]],
      ['a receipt that could not be built', [{ reason: 'cannot build bridge evidence: tar unreadable' }]],
      ['an incomplete receipt that names nothing', []],
      ['a missing item attributed to an unknown family', [{ family: 'unexpected-family', url: 'https://frontaliereticino.ch/mercato-fittizio/settimana-50-2099/', reason: 'bridge file is absent from dist' }]],
    ])('refuses a count-neutral loss when the receipt is unusable for every family (%s)', (_name, missing) => {
      const week = (n: number) => `https://frontaliereticino.ch/mercato-fittizio/settimana-${n}-2099/`;
      const previous = snapshot({ 'sitemap-job-market.xml': [week(50)] });
      const current = snapshot({ 'sitemap-job-market.xml': [week(51)] });
      const evidence = { schemaVersion: 1, kind: 'sitemap-family-bridge-evidence', complete: false, entries: [], missing };
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, evidence);

      expect(result.bridgeEvidenceErrors).toEqual(['job-market: bridge evidence is missing or has an unsupported schema']);
    });

    it('names a lost URL once even if the receipt carries it twice', () => {
      const week = (n: number) => `https://frontaliereticino.ch/mercato-fittizio/settimana-${n}-2099/`;
      const previous = snapshot({ 'sitemap-job-market.xml': [week(50)] });
      const current = snapshot({ 'sitemap-job-market.xml': [week(51)] });
      const row = { family: 'job-market', url: week(50), reason: 'bridge file is absent from dist' };
      const evidence = { schemaVersion: 1, kind: 'sitemap-family-bridge-evidence', complete: false, entries: [], missing: [row, { ...row, reason: 'bridge file is not noindex,follow' }] };
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, evidence);

      expect(result.bridgeEvidenceErrors).toHaveLength(1);
      expect(result.bridgeEvidenceErrors[0]).toContain('job-market: 1 URL(s) left the sitemap');
    });

    it('does not report anything for a rolling-window family whose pages are all bridged', () => {
      const week = (n: number) => `https://frontaliereticino.ch/mercato-fittizio/settimana-${n}-2099/`;
      const previous = snapshot({ 'sitemap-job-market.xml': [week(97), week(98), week(99)] });
      const current = snapshot({ 'sitemap-job-market.xml': [week(96), week(97), week(98)] });
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, bridgeEvidence(previous, current, 'job-market'));

      expect(result.bridgeEvidenceErrors).toEqual([]);
      expect(result.regressions).toEqual([]);
    });
  });

  it('admits exactly the 10% collapse bound and rejects a decrease beyond it', () => {
    const atBound = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1000) }),
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 900) }),
      NO_DECLARATIONS,
      bridgeEvidence(
        snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1000) }),
        snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 900) }),
        'orphan-landings',
      ),
    );
    const beyondBound = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1000) }),
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 899) }),
      NO_DECLARATIONS,
    );

    expect(atBound.regressions).toEqual([]);
    expect(atBound.churn).toMatchObject([{ previousCount: 1000, currentCount: 900, delta: -100, tolerance: 0.1 }]);
    expect(beyondBound.regressions).toEqual([
      { family: 'orphan-landings', previousCount: 1000, currentCount: 899, delta: -101 },
    ]);
    expect(beyondBound.churn).toEqual([]);
  });

  it('treats a profession-cities collapse as a regression and the observed decrease as churn', () => {
    const collapsed = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-profession-cities.xml': familyUrls('profession-cities', 252) }),
      snapshot({ 'sitemap-profession-cities.xml': [] }),
      NO_DECLARATIONS,
    );
    const churn = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-profession-cities.xml': familyUrls('profession-cities', 252) }),
      snapshot({ 'sitemap-profession-cities.xml': familyUrls('profession-cities', 248) }),
      NO_DECLARATIONS,
      bridgeEvidence(
        snapshot({ 'sitemap-profession-cities.xml': familyUrls('profession-cities', 252) }),
        snapshot({ 'sitemap-profession-cities.xml': familyUrls('profession-cities', 248) }),
        'profession-cities',
      ),
    );

    expect(collapsed.regressions).toEqual([
      { family: 'profession-cities', previousCount: 252, currentCount: 0, delta: -252 },
    ]);
    expect(collapsed.churn).toEqual([]);
    expect(churn.regressions).toEqual([]);
    expect(churn.churn).toMatchObject([
      { family: 'profession-cities', previousCount: 252, currentCount: 248, delta: -4, tolerance: 0.1 },
    ]);
  });

  it('keeps churn empty when family coverage is unchanged or increases', () => {
    const unchanged = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 2) }),
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 2) }),
      NO_DECLARATIONS,
    );
    const increased = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 2) }),
      snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 3) }),
      NO_DECLARATIONS,
    );

    expect(unchanged.families.find(({ family }) => family === 'orphan-landings')?.delta).toBe(0);
    expect(unchanged.churn).toEqual([]);
    expect(increased.families.find(({ family }) => family === 'orphan-landings')?.delta).toBe(1);
    expect(increased.churn).toEqual([]);
  });

  describe('fuel-italian-stations data-driven churn', () => {
    const FUEL = 'sitemap-fuel-italian-stations.xml';
    const fuelSnapshots = (previousCount: number, currentCount: number) => ({
      previous: snapshot({ [FUEL]: familyUrls('fuel-italian-stations', previousCount) }),
      current: snapshot({ [FUEL]: familyUrls('fuel-italian-stations', currentCount) }),
    });

    it('reports 4120 -> 4112 with valid bridge evidence for the 8 removed URLs as churn', () => {
      const { previous, current } = fuelSnapshots(4120, 4112);
      const evidence = bridgeEvidence(previous, current, 'fuel-italian-stations');
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, evidence);

      expect(evidence.entries).toHaveLength(8);
      expect(result.regressions).toEqual([]);
      expect(result.bridgeEvidenceErrors).toEqual([]);
      expect(result.churn).toMatchObject([
        { family: 'fuel-italian-stations', previousCount: 4120, currentCount: 4112, delta: -8, tolerance: 0.1 },
      ]);
    });

    it('fails the same decrease closed without bridge evidence', () => {
      const { previous, current } = fuelSnapshots(4120, 4112);
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS);

      expect(result.churn).toEqual([]);
      expect(result.regressions).toEqual([
        { family: 'fuel-italian-stations', previousCount: 4120, currentCount: 4112, delta: -8 },
      ]);
      expect(result.bridgeEvidenceErrors.join('\n')).toContain('missing or has an unsupported schema');
    });

    it('rejects evidence that misses one removed URL', () => {
      const { previous, current } = fuelSnapshots(4120, 4112);
      const evidence = bridgeEvidence(previous, current, 'fuel-italian-stations');
      evidence.entries.pop();
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, evidence);

      expect(result.churn).toEqual([]);
      expect(result.regressions).toHaveLength(1);
      expect(result.bridgeEvidenceErrors.join('\n')).toContain('missing bridge evidence for removed URL');
    });

    it('treats a collapse beyond the 10% bound as a regression even with evidence', () => {
      const { previous, current } = fuelSnapshots(4120, 2000);
      const result = evaluateSitemapFamilyCoverage(
        previous, current, NO_DECLARATIONS, bridgeEvidence(previous, current, 'fuel-italian-stations'),
      );

      expect(result.churn).toEqual([]);
      expect(result.regressions).toEqual([
        { family: 'fuel-italian-stations', previousCount: 4120, currentCount: 2000, delta: -2120 },
      ]);
    });

    it('treats a decrease just beyond the bound as an undeclared regression', () => {
      const { previous, current } = fuelSnapshots(1000, 899);
      const result = evaluateSitemapFamilyCoverage(
        previous, current, NO_DECLARATIONS, bridgeEvidence(previous, current, 'fuel-italian-stations'),
      );

      expect(result.churn).toEqual([]);
      expect(result.regressions).toEqual([
        { family: 'fuel-italian-stations', previousCount: 1000, currentCount: 899, delta: -101 },
      ]);
    });
  });

  describe.each([
    ['job-market', ['sitemap-job-market.xml'], 400],
    ['profession-cantons', ['sitemap-profession-cantons.xml'], 1000],
    ['topics', ['sitemap-topics-news.xml'], 500],
  ] as const)('%s data-driven churn', (family, [sitemapFile], total) => {
    const snaps = (previousCount: number, currentCount: number) => ({
      previous: snapshot({ [sitemapFile]: familyUrls(family, previousCount) }),
      current: snapshot({ [sitemapFile]: familyUrls(family, currentCount) }),
    });

    it('reports a small decrease with valid bridge evidence as churn', () => {
      const { previous, current } = snaps(total, total - 4);
      const result = evaluateSitemapFamilyCoverage(
        previous, current, NO_DECLARATIONS, bridgeEvidence(previous, current, family),
      );

      expect(result.regressions).toEqual([]);
      expect(result.bridgeEvidenceErrors).toEqual([]);
      expect(result.churn).toMatchObject([
        { family, previousCount: total, currentCount: total - 4, delta: -4, tolerance: 0.1 },
      ]);
    });

    it('fails the same decrease closed without bridge evidence', () => {
      const { previous, current } = snaps(total, total - 4);
      const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS);

      expect(result.churn).toEqual([]);
      expect(result.regressions).toEqual([
        { family, previousCount: total, currentCount: total - 4, delta: -4 },
      ]);
      expect(result.bridgeEvidenceErrors.join('\n')).toContain('missing or has an unsupported schema');
    });

    it('treats a collapse beyond the 10% bound as a regression even with evidence', () => {
      const { previous, current } = snaps(total, Math.floor(total / 2));
      const result = evaluateSitemapFamilyCoverage(
        previous, current, NO_DECLARATIONS, bridgeEvidence(previous, current, family),
      );

      expect(result.churn).toEqual([]);
      expect(result.regressions).toHaveLength(1);
      expect(result.regressions[0]).toMatchObject({ family, previousCount: total, currentCount: Math.floor(total / 2) });
    });
  });

  it('keeps events a regression even when bridge evidence is supplied (no noindex bridge by construction)', () => {
    const previous = snapshot({ 'sitemap-eventi.xml': familyUrls('events', 100) });
    const current = snapshot({ 'sitemap-eventi.xml': familyUrls('events', 96) });
    const result = evaluateSitemapFamilyCoverage(
      previous, current, NO_DECLARATIONS, bridgeEvidence(previous, current, 'events'),
    );

    expect(result.churn).toEqual([]);
    expect(result.regressions).toEqual([
      { family: 'events', previousCount: 100, currentCount: 96, delta: -4 },
    ]);
  });

  it('keeps the existing exact fuel-stations declaration valid', () => {
    const result = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-fuel-italian-stations.xml': familyUrls('fuel-stations', 4116) }),
      snapshot({ 'sitemap-fuel-italian-stations.xml': familyUrls('fuel-stations', 4112) }),
      {
        version: 1,
        decreases: [{
          family: 'fuel-italian-stations',
          previousCount: 4116,
          currentCount: 4112,
          reason: 'Exact fuel-station decline declaration remains valid as an inline fixture.',
        }],
      },
    );

    expect(result.regressions).toEqual([]);
    expect(result.allowedDecreases).toMatchObject([
      { family: 'fuel-italian-stations', previousCount: 4116, currentCount: 4112, delta: -4 },
    ]);
    expect(result.invalidDeclarations).toEqual([]);
    expect(result.staleDeclarations).toEqual([]);
    expect(result.churn).toEqual([]);
  });

  it('diffs unique family URLs with sorted five-item samples without mutating snapshots', () => {
    const removedUrls = familyUrls('removed', 7);
    const addedUrls = familyUrls('added', 7);
    const sharedUrl = 'https://frontaliereticino.ch/shared/';
    const previous = snapshot({
      'sitemap-orphan-landings.xml': [...removedUrls, sharedUrl, removedUrls[0]],
      'archive/sitemap-orphan-landings.xml': [sharedUrl],
    });
    const current = snapshot({
      'sitemap-orphan-landings.xml': [...addedUrls, sharedUrl, addedUrls[0]],
      'archive/sitemap-orphan-landings.xml': [sharedUrl],
    });
    const previousBefore = structuredClone(previous);
    const currentBefore = structuredClone(current);

    expect(diffSitemapFamilyUrls(previous, current, 'orphan-landings')).toEqual({
      removed: 7,
      added: 7,
      removedSample: removedUrls.sort().slice(0, 5),
      addedSample: addedUrls.sort().slice(0, 5),
    });
    expect(previous).toEqual(previousBefore);
    expect(current).toEqual(currentBefore);
  });

  it('consumes an exact decrease declaration after its count becomes the live baseline', () => {
    const declaration = {
      version: 1,
      decreases: [{
        family: 'fuel-italian-stations',
        previousCount: 4,
        currentCount: 3,
        reason: 'Retired missing-price station URLs now resolve to noindex bridges.',
      }],
    };
    const deployed = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-fuel-italian-stations.xml': ['a', 'b', 'c'] }),
      snapshot({ 'sitemap-fuel-italian-stations.xml': ['a', 'b', 'c'] }),
      declaration,
    );
    const laterDecrease = evaluateSitemapFamilyCoverage(
      snapshot({ 'sitemap-fuel-italian-stations.xml': ['a', 'b', 'c'] }),
      snapshot({ 'sitemap-fuel-italian-stations.xml': ['a', 'b'] }),
      declaration,
    );

    expect(deployed.regressions).toEqual([]);
    expect(deployed.consumedDeclarations).toMatchObject([{ family: 'fuel-italian-stations' }]);
    expect(deployed.staleDeclarations).toEqual([]);
    expect(laterDecrease.regressions).toEqual([
      { family: 'fuel-italian-stations', previousCount: 3, currentCount: 2, delta: -1 },
    ]);
  });

  it('rejects broad, stale, malformed, and legacy flat declarations/snapshots', () => {
    const previous = snapshot({ 'sitemap-eventi.xml': ['a', 'b'] });
    const current = snapshot({ 'sitemap-eventi.xml': ['a'] });
    const stale = evaluateSitemapFamilyCoverage(previous, current, {
      version: 1,
      decreases: [{
        family: 'events', previousCount: 2, currentCount: 1,
        reason: 'A concrete reason with enough detail for a one-time change.',
      }],
    });
    expect(stale.invalidDeclarations).toHaveLength(0);

    const wrongCounts = evaluateSitemapFamilyCoverage(previous, current, {
      version: 1,
      decreases: [{
        family: 'events', previousCount: 200, currentCount: 100,
        reason: 'A concrete reason with enough detail for a one-time change.',
      }],
    });
    expect(wrongCounts.regressions).toHaveLength(1);
    expect(wrongCounts.staleDeclarations).toHaveLength(1);
    expect(() => evaluateSitemapFamilyCoverage([], current, NO_DECLARATIONS)).toThrow(/per-sitemap snapshot/);
    expect(() => evaluateSitemapFamilyCoverage(previous, current, { version: 1, decreases: [{}] }))
      .not.toThrow();
    const invalid = evaluateSitemapFamilyCoverage(previous, current, {
      version: 1,
      decreases: [{ family: 'events', previousCount: 2, currentCount: 1, reason: 'short' }],
    });
    expect(invalid.invalidDeclarations).toHaveLength(1);
  });

  it('does not mark a data-driven declaration stale during a smaller evidenced churn', () => {
    const previous = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1900) });
    const current = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1850) });
    const result = evaluateSitemapFamilyCoverage(previous, current, {
      version: 1,
      decreases: [{
        family: 'orphan-landings',
        previousCount: 1913,
        currentCount: 1906,
        reason: 'Exact deployed counts retained while URL bridge evidence covers the current smaller decrease.',
      }],
    }, bridgeEvidence(previous, current, 'orphan-landings'));

    expect(result.regressions).toEqual([]);
    expect(result.churn).toMatchObject([
      { family: 'orphan-landings', previousCount: 1900, currentCount: 1850, delta: -50 },
    ]);
    expect(result.staleDeclarations).toEqual([]);
  });

  it('does not mark the measured exact data-driven declaration stale when bridge evidence accepts it', () => {
    const previous = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1913) });
    const current = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1906) });
    const result = evaluateSitemapFamilyCoverage(previous, current, {
      version: 1,
      decreases: [{
        family: 'orphan-landings',
        previousCount: 1913,
        currentCount: 1906,
        reason: 'Exact deployed counts retained while URL bridge evidence covers the measured decrease.',
      }],
    }, bridgeEvidence(previous, current, 'orphan-landings'));

    expect(result.regressions).toEqual([]);
    expect(result.churn).toMatchObject([
      { family: 'orphan-landings', previousCount: 1913, currentCount: 1906, delta: -7 },
    ]);
    expect(result.staleDeclarations).toEqual([]);
  });

  it('continues to report stale declarations for structural families', () => {
    const unchangedEvents = snapshot({ 'sitemap-eventi.xml': familyUrls('events', 10) });
    const result = evaluateSitemapFamilyCoverage(unchangedEvents, unchangedEvents, {
      version: 1,
      decreases: [{
        family: 'events',
        previousCount: 2,
        currentCount: 1,
        reason: 'A deliberately stale structural family declaration for this test case.',
      }],
    });

    expect(result.invalidDeclarations).toEqual([]);
    expect(result.staleDeclarations).toMatchObject([{ family: 'events' }]);
  });

  it('continues to allow an exact declaration beyond the data-driven churn bound', () => {
    const previous = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 1000) });
    const current = snapshot({ 'sitemap-orphan-landings.xml': familyUrls('orphan-landings', 899) });
    const result = evaluateSitemapFamilyCoverage(previous, current, {
      version: 1,
      decreases: [{
        family: 'orphan-landings',
        previousCount: 1000,
        currentCount: 899,
        reason: 'Exact declared decrease beyond the data-driven churn bound remains explicitly permitted.',
      }],
    });

    expect(result.regressions).toEqual([]);
    expect(result.allowedDecreases).toMatchObject([
      { family: 'orphan-landings', previousCount: 1000, currentCount: 899, delta: -101 },
    ]);
    expect(result.churn).toEqual([]);
    expect(result.staleDeclarations).toEqual([]);
  });

  it('runs as a blocking post-deploy validator', () => {
    const workflow = readFileSync(resolve(import.meta.dirname, '../.github/workflows/post-deploy-validate-dist.yml'), 'utf8');
    const fastGate = readFileSync(resolve(import.meta.dirname, '../scripts/ci/publisher-fast-gate.mjs'), 'utf8');
    const sitemapDiff = readFileSync(resolve(import.meta.dirname, '../scripts/diff-sitemaps.mjs'), 'utf8');
    expect(workflow).toContain('node scripts/ci/publisher-fast-gate.mjs');
    expect(fastGate).toContain('evaluateSitemapFamilyCoverage');
    expect(sitemapDiff).toContain('filterExternallyServedUrlsFromSitemapCoverage');
    expect(fastGate).toContain('pre-deploy-sitemap-urls.json');
    expect(fastGate).toContain('data/sitemap-family-coverage-declarations.json');
  });

  it('downloads locale dists and builds bridge evidence before the fail-closed gate', () => {
    const workflowPath = resolve(import.meta.dirname, '../.github/workflows/post-deploy-validate-dist.yml');
    const source = readFileSync(workflowPath, 'utf8');
    const workflow = YAML.parse(source, { logLevel: 'silent' }) as any;
    const steps = workflow.jobs?.['fast-gate']?.steps ?? [];
    const download = steps.find((step: any) => step.name === 'Resolve non-IT validation artifact runs');
    const build = steps.find((step: any) => step.name === 'Build non-IT sitemap family bridge evidence');
    const gate = steps.find((step: any) => step.name === 'Run fail-closed publisher fast gate');
    const checkout = steps.find((step: any) => String(step.uses ?? '').startsWith('actions/checkout@'));
    const sparsePaths = String(checkout?.with?.['sparse-checkout'] ?? '')
      .split('\n')
      .map((entry: string) => entry.trim());

    expect(download?.env?.PUBLISHER_RUN_ID).toBe('${{ inputs.shard_artifact_run_id || github.run_id }}');
    expect(download?.run).toContain('Publish Pages build $SOURCE_RUN_ID @ $SOURCE_SHA');
    expect(download?.run).toContain('candidate_runs=${receipt_run:-$prior_runs}');
    expect(download?.run).toContain('Missing or expired section-page-manifest or locale-dist');
    for (const locale of ['en', 'de', 'fr']) {
      const run = '${{ steps.artifact-runs.outputs.' + locale + ' }}';
      for (const [stepName, artifact] of [
        ['Download publisher section manifests', 'section-page-manifest'],
        ['Download non-IT locale dist', 'locale-dist'],
      ]) {
        const step = steps.find((entry: any) => entry.name === `${stepName} (${locale})`);
        expect(step?.uses).toBe('actions/download-artifact@v8');
        expect(step?.with).toMatchObject({
          name: `${artifact}-${locale}-${run}`,
          'run-id': run,
          'github-token': '${{ github.token }}',
          repository: '${{ github.repository }}',
        });
        expect(step?.['continue-on-error']).toBeUndefined();
        expect(steps.indexOf(step)).toBeGreaterThan(steps.indexOf(download));
        expect(steps.indexOf(step)).toBeLessThan(steps.indexOf(build));
      }
    }
    expect(build?.['continue-on-error']).toBeUndefined();
    expect(build?.run).toContain('$locale_dist_root/locale-dist-$locale.tar');
    expect(String(build?.run ?? '')).not.toContain('${{');
    expect(String(build?.run ?? '')).toContain('for locale in en de fr');
    expect(String(build?.run ?? '')).toContain('rm -f "$tar_file"');
    expect(sparsePaths).toContain('scripts/ci/build-sitemap-family-bridge-evidence.mjs');
    expect(steps.indexOf(download)).toBeLessThan(steps.indexOf(build));
    expect(steps.indexOf(build)).toBeLessThan(steps.indexOf(gate));
  });
});
