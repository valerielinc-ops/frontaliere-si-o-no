import { describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import OldFrontierHealthNotice from '@/components/calculator/OldFrontierHealthNotice';
import { FAQ_famiglia } from '@/data/faq-hub/category-famiglia';
import itComparatori from '@/services/locales/it-comparatori';
import enComparatori from '@/services/locales/en-comparatori';
import deComparatori from '@/services/locales/de-comparatori';
import frComparatori from '@/services/locales/fr-comparatori';

const source = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');

describe('fatti corretti dopo la seconda visita', () => {
  it('l’assegno unico porta gli importi INPS 2026 (circolare 7 del 30-01-2026)', () => {
    const entry = FAQ_famiglia.find((faq) => faq.id === 'famiglia-assegno-unico-universale-inps')!;
    for (const [locale, min, max] of [['it', '58,30', '203,80'], ['en', '58.30', '203.80'], ['de', '58,30', '203,80'], ['fr', '58,30', '203,80']] as const) {
      expect(entry.answer[locale]).toContain(min);
      expect(entry.answer[locale]).toContain(max);
    }
    const everything = JSON.stringify(entry) + source('build-plugins/comparisonsHubCopy.ts') + source('build-plugins/editorialContent.ts');
    expect(everything).not.toMatch(/57[.,]45|199[.,]40|€57-189/);
  });

  it('il calcolatore trasporti non promette deduzioni senza base né un treno che non conta', () => {
    for (const strings of [itComparatori, enComparatori, deComparatori, frComparatori]) {
      const tips = [1, 2, 3].map((n) => strings[`transport.taxTip${n}`]).join(' ');
      expect(tips).not.toMatch(/0[.,]30/);
      expect(tips).toContain('TUIR');
      expect(strings['transport.option.ebike']).not.toContain('+');
    }
  });

  it('la ricerca non propone ai frontalieri una franchigia che non esiste', () => {
    expect(source('components/shared/SiteSearch.tsx')).not.toMatch(/franchigia 2[.']?500/i);
  });

  it('il vecchio frontaliere entro 20 km vede il contributo sanitario, gli altri no', () => {
    const base = { frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM', enableOldFrontierHealthTax: false } as const;
    render(<OldFrontierHealthNotice inputs={base} />);
    expect(screen.getByTestId('old-frontier-health-notice').textContent).toContain('calc.oldHealth.excluded');
    expect(screen.getAllByRole('link')).toHaveLength(2);
    cleanup();
    render(<OldFrontierHealthNotice inputs={{ ...base, enableOldFrontierHealthTax: true }} />);
    expect(screen.getByTestId('old-frontier-health-notice').textContent).toContain('calc.oldHealth.simulated');
    cleanup();
    render(<OldFrontierHealthNotice inputs={{ ...base, frontierWorkerType: 'NEW' }} />);
    render(<OldFrontierHealthNotice inputs={{ ...base, distanceZone: 'OVER_20KM' }} />);
    expect(screen.queryByTestId('old-frontier-health-notice')).toBeNull();
  });
});
