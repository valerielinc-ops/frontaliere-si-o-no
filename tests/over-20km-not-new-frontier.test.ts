/**
 * Oltre 20 km il comune è fuori dall'Accordo: nessuna pagina generata, titolo o
 * regime del calcolo può chiamare quel lavoratore «nuovo frontaliere».
 */
import { describe, expect, it, vi } from 'vitest';
import { generatePageHtml } from '@/build-plugins/salaryHubContent';
import { buildScenarioIndexHtml } from '@/build-plugins/salaryHubIndex';
import { generateAllScenarios, scenarioToInputs } from '@/build-plugins/salaryHubScenarios';
import { calculateSimulation } from '@/services/calculationService';
import { DEFAULT_INPUTS } from '@/constants';
import it_ from '@/services/locales/it-calculator';
import en from '@/services/locales/en-calculator';
import de from '@/services/locales/de-calculator';
import fr from '@/services/locales/fr-calculator';

// Cifre e tabelle della tariffa 2026.
vi.mock('@/build-plugins/shared/buildTariffYear', () => ({ BUILD_TARIFF_YEAR: 2026 }));

const NEW_WORKER = {
  it: /nuovo (frontaliere|>20km)|frontaliere nuovo|· Nuovo frontaliere/i,
  en: /new cross-border worker|· New cross-border/i,
  de: /neue[rn]? Grenzgänger|neuen Grenzgänger/i,
  fr: /nouveau(x)? frontalier/i,
} as const;

describe('oltre 20 km non è «nuovo frontaliere»', () => {
  const over = generateAllScenarios().find((s) => s.distanceZone === 'OVER_20KM' && s.children === 0)!;

  it.each(['it', 'en', 'de', 'fr'] as const)('pagina scenario %s: titolo, descrizione, occhiello e FAQ', (locale) => {
    const page = generatePageHtml(over, calculateSimulation(scenarioToInputs(over)), locale, generateAllScenarios(), '/tmp');
    // Le schede «scenari correlati» descrivono altri scenari, anche entro 20 km.
    const html = page.replace(/<a [^>]*class="?related-card"?>[\s\S]*?<\/a>/g, '');
    const head = [
      /<title>([^<]*)<\/title>/.exec(html)?.[1],
      /<meta name="description" content="([^"]*)"/.exec(html)?.[1],
    ].join(' ');
    expect(head).not.toMatch(/\bnuovo\b|\bnew\b|\bneuer\b|\bnouveau\b/i);
    expect(html).not.toMatch(NEW_WORKER[locale]);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('indice degli scenari %s: le voci oltre 20 km dicono solo la zona', (locale) => {
    const scenarios = generateAllScenarios().filter((s) => s.salary === 80_000);
    const html = buildScenarioIndexHtml({ locale, allScenarios: scenarios });
    const items = [...html.matchAll(/<li><a href="[^"]*">([^<]*)<\/a><\/li>/g)].map((m) => m[1]);
    const beyond = items.filter((label) => /(oltre|over|über|plus de) 20 km/i.test(label));
    expect(beyond.length).toBeGreaterThan(0);
    for (const label of beyond) expect(label).not.toMatch(NEW_WORKER[locale]);
  });

  it('il regime del calcolo è «fuori dall’Accordo», tradotto in quattro lingue', () => {
    const inputs = { ...DEFAULT_INPUTS, annualIncomeCHF: 80_000, frontierWorkerType: 'NEW' as const };
    const regime = (distanceZone: 'WITHIN_20KM' | 'OVER_20KM') =>
      calculateSimulation({ ...inputs, distanceZone }).itResident.details.regime;
    expect(regime('OVER_20KM')).toBe('calc.regime.outsideAgreement');
    expect(regime('WITHIN_20KM')).toBe('calc.regime.newFrontier');
    for (const texts of [it_, en, de, fr]) {
      expect((texts as Record<string, string>)['calc.regime.outsideAgreement']).toBeTruthy();
    }
  });
});
