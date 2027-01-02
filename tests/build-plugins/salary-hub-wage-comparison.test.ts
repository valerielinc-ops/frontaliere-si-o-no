import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { generatePageHtml } from '../../build-plugins/salaryHubContent';
import { generateAllScenarios, scenarioToInputs, SALARY_LEVELS } from '../../build-plugins/salaryHubScenarios';
import { nearestSectorWages, renderSalaryHubWageComparison } from '../../build-plugins/salaryHubWageComparison';
import { SALARY_STATS_LOCALES, listAllSalaryStatsPaths } from '../../build-plugins/salaryStatsData';
import { renderSalaryStatsPage } from '../../build-plugins/salaryStatsChCantonPages';
import { MIN_INDEXABLE_WORDS } from '../../build-plugins/constants';
import { calculateSimulation } from '../../services/calculationService';

const DIST = '/tmp/salary-hub-wage-comparison';

describe('Confronto tra lordo simulato e mediane BFS', () => {
  it('ordina per distanza e codice, gestisce estremi e corrispondenze esatte', () => {
    const sectors = [
      { code: '30', annual: 70_000, limited: false },
      { code: '20', annual: 50_000, limited: false },
      { code: '10', annual: 70_000, limited: false },
    ];

    const middle = nearestSectorWages(60_000, sectors);
    expect(middle.nearest.map(({ code }) => code)).toEqual(['10', '20', '30']);
    expect(middle.lower?.code).toBe('20');
    expect(middle.upper?.code).toBe('10');
    const below = nearestSectorWages(40_000, sectors);
    expect(below.nearest.map(({ code }) => code)).toEqual(['20', '10', '30']);
    expect(below.lower).toBeUndefined();
    const above = nearestSectorWages(80_000, sectors);
    expect(above.nearest.map(({ code }) => code)).toEqual(['10', '30', '20']);
    expect(above.upper).toBeUndefined();
    expect(nearestSectorWages(70_000, sectors).exact?.code).toBe('10');
  });

  it('mostra il confronto tradotto nelle quattro pagine base', () => {
    const scenarios = generateAllScenarios();
    const scenario = { salary: 55_000, frontierType: 'NEW', maritalStatus: 'SINGLE', children: 0, distanceZone: 'WITHIN_20KM' } as const;
    const result = calculateSimulation(scenarioToInputs(scenario));
    const titles = {
      it: 'Quali settori si avvicinano a questa cifra?',
      en: 'Which industries pay close to this amount?',
      de: 'In welchen Branchen liegt der Lohn nahe an diesem Betrag?',
      fr: 'Dans quels secteurs les salaires se rapprochent-ils de ce montant ?',
    };

    for (const locale of SALARY_STATS_LOCALES) {
      const block = renderSalaryHubWageComparison(scenario.salary, locale);
      expect(block).toContain(titles[locale]);
      expect(block).toContain('2024');
      const html = generatePageHtml(scenario, result, locale, scenarios, DIST);
      expect(html).toContain(titles[locale]);
      expect(new JSDOM(html).window.document.getElementById('salary-hub-sector-wages')).not.toBeNull();
    }
  });

  it('collega soltanto pagine cantonali emesse nella stessa lingua', () => {
    const routes = listAllSalaryStatsPaths();
    for (const locale of SALARY_STATS_LOCALES) {
      const ticino = routes.find(route => route.locale === locale && route.cantonKey === 'TI')!;
      const page = renderSalaryStatsPage({ ...ticino, distDir: DIST });
      expect(page.words).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);

      const canonical = new JSDOM(page.html).window.document.querySelector('link[rel="canonical"]');
      expect(canonical?.getAttribute('href')).toBe(`https://frontaliereticino.ch${ticino.path}`);

      for (const gross of SALARY_LEVELS) {
        const block = renderSalaryHubWageComparison(gross, locale);
        const links = Array.from(block.matchAll(/href="([^"]+)"/g), ([, href]) => href);
        expect(links).toEqual([ticino.path]);
      }
    }
  });
});
