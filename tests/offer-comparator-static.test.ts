import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ComparedJob } from '../services/offerComparison';
import { formatInteger } from '../services/seo/simulationFaq';

const route = '/compara-servizi/confronta-offerte-lavoro/';
const canonical = 'https://frontaliereticino.ch' + route;

afterEach(() => {
  vi.useRealTimers();
});

async function expectOfferComparator(instant: string, tariffYear: 2026 | 2027) {
  vi.useFakeTimers({ now: new Date(instant), toFake: ['Date'] });
  vi.resetModules();
  const { BUILD_TARIFF_YEAR } = await import('../build-plugins/shared/buildTariffYear');
  const { staticPagesPlugin } = await import('../build-plugins/staticPagesPlugin');
  // Read under the same clock as the page: the default health premium changes on 1 January.
  const { DEFAULT_INPUTS } = await import('../constants');
  const { FISCAL_EXAMPLES_FX } = await import('../services/fiscalExamples2026');
  const { compareJob } = await import('../services/offerComparison');
  expect(BUILD_TARIFF_YEAR).toBe(tariffYear);
  const sitemap = readFileSync('public/sitemap-pages.xml', 'utf8');
  const source = sitemap.match(/<url>[\s\S]*?<\/url>/g)?.find(block => block.includes(`<loc>${canonical}</loc>`));
  expect(source).toBeDefined();
  const destination = mkdtempSync(path.join(tmpdir(), 'offer-comparator-static-'));
  try {
    mkdirSync(path.join(destination, 'public'));
    mkdirSync(path.join(destination, 'services/seo'), { recursive: true });
    writeFileSync(path.join(destination, 'public/sitemap-pages.xml'), `<urlset>${source}</urlset>`);
    copyFileSync('services/seo/seo-pages.ts', path.join(destination, 'services/seo/seo-pages.ts'));
    const closeBundle = staticPagesPlugin(destination).closeBundle as () => Promise<void>;
    await closeBundle();

    const html = readFileSync(path.join(destination, 'dist', route, 'index.html'), 'utf8');
    expect(html).toContain(`<title>Confronta Offerte Lavoro Svizzera ${tariffYear} | Netto Reale</title>`);
    expect(html).toContain(`<meta property="og:title" content="Confronto Offerte Lavoro Svizzera ${tariffYear} | Netto Reale Frontalieri">`);
    expect(html.match(/<h1\b[^>]*>(.*?)<\/h1>/g)).toHaveLength(1);
    expect(html).toContain(`Confronta offerte di lavoro in Svizzera per frontalieri ${tariffYear} — netto reale CHF/EUR</h1>`);
    expect(html).toContain(`<link rel="canonical" href="${canonical}">`);
    expect(html).toContain(`tariffe ${tariffYear}`);
    expect(html).toContain(`gli scaglioni IRPEF ${tariffYear}`);

    const today: ComparedJob = { country: 'IT', canton: '', company: '', salary: 35_000, distanceKm: 10,
      travelMinutes: 20, remoteDays: 0, tollsEUR: 0, parking: 0, dailyMeal: 0, monthlyBenefits: 0 };
    const offer: ComparedJob = { ...today, country: 'CH', canton: 'TI', salary: 68_000, distanceKm: 30,
      travelMinutes: 45, remoteDays: 1, tollsEUR: 2, parking: 80, dailyMeal: 8 };
    const current = compareJob(today, DEFAULT_INPUTS, FISCAL_EXAMPLES_FX, 6.5, 1.8, tariffYear);
    const proposed = compareJob(offer, DEFAULT_INPUTS, FISCAL_EXAMPLES_FX, 6.5, 1.8, tariffYear);
    for (const result of [current, proposed]) {
      expect(result.remainingEUR).not.toBeNull();
      expect(html).toContain(`Restano <strong>€ ${formatInteger(result.remainingEUR!, 'it')} al mese</strong>`);
      expect(html).toContain(`${result.travelHours.toLocaleString('it-IT', { maximumFractionDigits: 1 })} ore di viaggio`);
    }
    expect(html).toContain(`<strong>€ ${formatInteger(proposed.remainingEUR! - current.remainingEUR!, 'it')} in più al mese</strong>`);
    expect(html).toContain('Ticino, Grigioni e Vallese');
    expect(html).not.toContain('costo-opportunità');
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
}

// The first case, which loads the real plugin cold, exceeded 30 s in
// CI run 52333049165. The second case reuses Vite's transforms.
it('renders the offer comparator at 2026-12-31T22:59:59.000Z with tariff 2026',
  () => expectOfferComparator('2026-12-31T22:59:59.000Z', 2026), 60_000);
it('renders the offer comparator at 2026-12-31T23:00:00.000Z with tariff 2027',
  () => expectOfferComparator('2026-12-31T23:00:00.000Z', 2027), 30_000);
