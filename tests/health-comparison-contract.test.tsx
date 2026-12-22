import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readItalianComparisonSummary, staticPagesPlugin } from '../build-plugins/staticPagesPlugin';
import { HEALTH_HREF } from '../build-plugins/shared/comparatorHref';
import type { CheapestPremium } from '../components/comparators/LamalSsnBreakeven';
import HealthInsurance from '../components/comparators/HealthInsurance';
import { EU_PREMIUM_YEAR_META, isCurrentEuPremiumSnapshot, italianPremiumCopy, summarizeItalianAdultPremiums } from '../services/healthPremiumResidency';
import itCore from '../services/locales/it-core';
import enCore from '../services/locales/en-core';
import deCore from '../services/locales/de-core';
import frCore from '../services/locales/fr-core';

vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ locale: 'it', t: (key: string) => key }) }));
vi.mock('@/services/analytics', () => ({ Analytics: {} }));
vi.mock('@/services/cdnDataBase', () => ({ cdnDataUrl: (url: string) => url }));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: () => () => null }));
vi.mock('@/components/comparators/LamalSsnBreakeven', () => ({
  default: ({ computeCheapestPremium }: { computeCheapestPremium: (franchise: number, age: '26+') => CheapestPremium | null }) =>
    <output data-testid="ssn-quote">{JSON.stringify(computeCheapestPremium(300, '26+'))}</output>,
}));
vi.mock('@/components/shared/ProviderLogo', () => ({ default: () => null }));
vi.mock('@/components/shared/DataFreshness', () => ({ default: () => null }));

// Load the producer natively: its optional workbook parser is irrelevant to the EU CSV fixture.
const { buildEuPremiumSnapshot } = createRequire(import.meta.url)('../scripts/fetch-eu-health-premiums.mjs') as
  typeof import('../scripts/fetch-eu-health-premiums.mjs');

const core = { it: itCore, en: enCore, de: deCore, fr: frCore };
function fixture(year: number) {
  const result: unknown = buildEuPremiumSnapshot(readFileSync(`tests/fixtures/health-eu/italy-${year}.csv`, 'utf8'), {
    year, sourceUrl: 'https://www.priminfo.admin.ch/it/versicherungen/eu_efta',
  });
  if (!isCurrentEuPremiumSnapshot(result, year)) throw new Error('Invalid official fixture');
  return result;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.querySelector(`meta[name="${EU_PREMIUM_YEAR_META}"]`)?.remove();
  window.history.replaceState(null, '', '/');
});

it('emits the verified premium ranges and metadata on all four canonical routes after rollover', async () => {
  vi.setSystemTime(new Date('2027-01-01T01:00:00Z'));
  const root = mkdtempSync(path.join(tmpdir(), 'health-comparison-contract-'));
  const publicDir = path.join(root, 'public');
  const mirrorDir = path.join(publicDir, 'data', 'health-premiums-eu');
  try {
    mkdirSync(mirrorDir, { recursive: true });
    mkdirSync(path.join(root, 'services', 'seo'), { recursive: true });
    const sitemap = readFileSync('public/sitemap-pages.xml', 'utf8');
    const entry = sitemap.match(/<url>[\s\S]*?<\/url>/g)?.find(block => block.includes(`<loc>https://frontaliereticino.ch${HEALTH_HREF.it}</loc>`));
    expect(entry).toBeDefined();
    writeFileSync(path.join(publicDir, 'sitemap-pages.xml'), `<urlset>${entry}</urlset>`);
    copyFileSync('services/seo/seo-pages.ts', path.join(root, 'services/seo/seo-pages.ts'));
    expect(readItalianComparisonSummary(publicDir, 2027)).toBeNull();
    const former = JSON.stringify(fixture(2026));
    writeFileSync(path.join(mirrorDir, '2026.json'), former);
    writeFileSync(path.join(mirrorDir, '2027.json'), former);
    expect(readItalianComparisonSummary(publicDir, 2027)?.year).toBe(2026);
    const current = fixture(2027);
    expect(Object.keys(current.countries.IT.insurers)).toHaveLength(14);
    expect(summarizeItalianAdultPremiums(current).rows).toEqual([
      { withAccident: false, min: 306.9, max: 509.4 },
      { withAccident: true, min: 330, max: 534.8 },
    ]);
    writeFileSync(path.join(mirrorDir, '2027.json'), JSON.stringify(current));
    const closeBundle = staticPagesPlugin(root).closeBundle as () => Promise<void>;
    await closeBundle();
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const route = HEALTH_HREF[locale];
      const html = readFileSync(path.join(root, 'dist', route, 'index.html'), 'utf8');
      const description = italianPremiumCopy(locale).description;
      expect(core[locale]['seo.health.description']).toBe(description);
      expect(new DOMParser().parseFromString(html, "text/html").querySelector('meta[name="description"]')?.getAttribute("content"), locale).toBe(description);
      expect(html, locale).toContain(`<link rel="canonical" href="https://frontaliereticino.ch${route}">`);
      expect(html, locale).toContain('data-ft-eu-premium-year="2027"');
      expect(html, locale).toContain(`name="${EU_PREMIUM_YEAR_META}" data-path="${route}"`);
      expect(html, locale).toMatch(/306[.,]90–509[.,]40/);
      expect(html, locale).toMatch(/3[^0-9]?682[.,]80/);
      expect(html, locale).not.toMatch(/CHF 300-500|50-100|moltiplicatore età|age multiplier/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps the historical HTML summary if the pinned CDN year is unavailable', async () => {
  vi.setSystemTime(new Date('2027-01-01T01:00:00Z'));
  window.history.replaceState(null, '', HEALTH_HREF.it);
  const meta = document.createElement('meta');
  meta.name = EU_PREMIUM_YEAR_META;
  meta.dataset.path = HEALTH_HREF.it;
  meta.content = JSON.stringify(summarizeItalianAdultPremiums(fixture(2026)));
  document.head.append(meta);
  const fetchMock = vi.fn(async () => ({ ok: false }));
  vi.stubGlobal('fetch', fetchMock);
  render(<HealthInsurance />);
  expect(screen.getByRole('table')).toHaveAttribute('data-ft-eu-premium-year', '2026');
  expect(screen.getByRole('table').textContent).toContain('Dati storici');
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/data/health-premiums-eu/2026.json'));
  expect(fetchMock).not.toHaveBeenCalledWith('/data/health-premiums-eu/2027.json');
  expect(screen.getByText(/Premi interattivi non disponibili/)).toBeTruthy();
});

it('uses the previous year during unpinned SPA navigation when the current mirror is missing', async () => {
  vi.setSystemTime(new Date('2027-01-01T01:00:00Z'));
  const fetchMock = vi.fn(async (url: string) => url.endsWith('health-premiums-eu/2026.json')
    ? { ok: true, json: async () => fixture(2026) } : { ok: false });
  vi.stubGlobal('fetch', fetchMock);
  render(<HealthInsurance />);
  const table = await screen.findByRole('table');
  expect(table).toHaveAttribute('data-ft-eu-premium-year', '2026');
  expect(table.textContent).toContain('279,00–487,20');
  expect(screen.getByTestId('ssn-quote').textContent).toBe('null');
  expect(screen.getByText(italianPremiumCopy('it').breakevenPending)).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith('/data/health-premiums-eu/2027.json');
});

it('updates both the table and interactive quotes from a revised mirror of the pinned year', async () => {
  vi.setSystemTime(new Date('2027-01-01T01:00:00Z'));
  window.history.replaceState(null, '', HEALTH_HREF.it);
  const snapshot = fixture(2026);
  const meta = document.createElement('meta');
  meta.name = EU_PREMIUM_YEAR_META;
  meta.dataset.path = HEALTH_HREF.it;
  meta.content = JSON.stringify(summarizeItalianAdultPremiums(snapshot));
  document.head.append(meta);
  const updated = structuredClone(snapshot);
  for (const insurer of Object.values(updated.countries.IT.insurers)) {
    insurer.premiums['26+'].withoutAccident.ordinary += 50;
  }
  const fetchMock = vi.fn(async (url: string) => url.endsWith('health-premiums-eu/2026.json')
    ? { ok: true, json: async () => updated } : { ok: false });
  vi.stubGlobal('fetch', fetchMock);
  render(<HealthInsurance />);
  expect(screen.getByRole('table').textContent).toContain('279,00–487,20');
  await waitFor(() => expect(screen.getByRole('table').textContent).toContain('329,00–537,20'));
  expect(screen.getByRole('table')).toHaveAttribute('data-ft-eu-premium-year', '2026');
  expect(screen.getAllByText(/329\.00/).length).toBeGreaterThan(0);
  expect(fetchMock).not.toHaveBeenCalledWith('/data/health-premiums-eu/2027.json');
});

it('supplies the current-year LAMal premium and year to the SSN comparison', async () => {
  vi.setSystemTime(new Date('2027-01-01T01:00:00Z'));
  const fetchMock = vi.fn(async (url: string) => url.endsWith('health-premiums-eu/2027.json')
    ? { ok: true, json: async () => fixture(2027) } : { ok: false });
  vi.stubGlobal('fetch', fetchMock);
  render(<HealthInsurance />);
  await waitFor(() => {
    const quote = JSON.parse(screen.getByTestId('ssn-quote').textContent ?? 'null') as CheapestPremium | null;
    expect(quote).toMatchObject({ premium: 306.9, premiumYear: 2027, residenceCountry: 'IT' });
  });
  expect(screen.queryByText(italianPremiumCopy('it').breakevenPending)).toBeNull();
});
