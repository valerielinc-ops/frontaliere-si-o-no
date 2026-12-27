import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { dedupHeuristicKey, fingerprintJob, mergeAndDeduplicate } from '../scripts/lib/dedicated-crawler-common.mjs';

const posting = (id: number) => ({
  title: 'Schreiner/in EFZ Werkstatt',
  company: 'Chrampfcheibe Dommen Nadig AG',
  companyKey: 'chrampfcheibe-ch-2',
  location: 'Sursee',
  canton: 'LU',
  contract: 'full-time',
  datePosted: '2026-09-11',
  url: 'https://chrampfcheibe.ch/stellenbeschreibung/' + id,
  description: 'Für die Werkstatt suchen wir eine Fachperson. Sie fertigt Bauteile nach Plan, arbeitet mit dem Montageteam zusammen und prüft die Qualität der Aufträge vor der Auslieferung. Wir bieten eine Einführung, feste Ansprechpartner und moderne Maschinen.',
});

it('uses the exact source number for dedup without changing the slug fingerprint', () => {
  const original = posting(1033715);
  const sibling = posting(1033583);
  const alias = { ...original, url: original.url.replace('://', '://www.') + '/?source=listing' };
  expect(dedupHeuristicKey(original)).not.toBe(dedupHeuristicKey(sibling));
  expect(dedupHeuristicKey(original)).toBe(dedupHeuristicKey(alias));
  expect(dedupHeuristicKey({ ...original, url: original.url.replace('.ch/', '.ch.example/') }))
    .not.toBe(dedupHeuristicKey(original));
  expect(fingerprintJob(original)).toBe('url|' + original.url);
});

it('keeps both listed openings through the localization merge', () => {
  const root = mkdtempSync(join(tmpdir(), 'chrampfcheibe-dedup-'));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubEnv('SLUG_REGISTRY_PATH_OVERRIDE', join(root, 'registry.json'));
  try {
    const rows = [posting(1033715), posting(1033583)];
    const result = mergeAndDeduplicate(rows, [], { minQualityScore: 0, minDescriptionChars: 0 }, {
      scopeCompanyKeys: ['chrampfcheibe-ch-2'],
      localizeExistingOnly: true,
    });
    expect(result.merged.map((row: { url: string }) => row.url).sort()).toEqual(rows.map((row) => row.url).sort());
  } finally {
    vi.unstubAllEnvs();
    log.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
