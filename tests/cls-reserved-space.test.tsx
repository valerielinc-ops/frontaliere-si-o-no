// @vitest-environment jsdom
/**
 * Layout jumps measured in the browser on 2026-12-24 (load, desktop or phone):
 * plate auctions 0.93, «Buongiorno» 0.21, border-wait map 0.15. Each was a box
 * that did not keep the size it was about to have.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/services/authService', () => ({ useAuth: () => ({ user: null }), getUserDisplayName: () => '' }));
vi.mock('@/services/analytics', () => ({ Analytics: { trackComparatorView: vi.fn(), trackUIInteraction: vi.fn() } }));
vi.mock('@/services/gamificationService', () => ({ unlockAchievement: vi.fn() }));
vi.mock('@/services/errorReporter', () => ({ reportCaughtError: vi.fn() }));
vi.mock('@/services/exchangeRateService', () => ({
  getCachedExchangeRate: () => null,
  useExchangeRate: () => ({ rate: 1.05, loading: true }),
}));
vi.mock('@/services/trafficService', () => ({
  trafficService: { getTrafficData: () => new Promise(() => {}), clearCache: vi.fn() },
  effectiveTrafficWaitMinutes: () => null,
}));
vi.mock('@/services/weather/openMeteoFetcher', () => ({ fetchOpenMeteo: () => new Promise(() => {}) }));

import MorningDashboard from '@/components/vita/MorningDashboard';

const source = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');

afterEach(cleanup);

describe('«Buongiorno» while its data is on the way', () => {
  it('draws every card, the five crossings and the forecast unseen, under a spinner', () => {
    const { container } = render(<MorningDashboard />);
    // Two weather cards, the rate, the traffic list and two forecast strips.
    const covers = screen.getAllByTestId('morning-pending');
    expect(covers).toHaveLength(6);
    for (const cover of covers) {
      const unseen = cover.previousElementSibling as HTMLElement;
      expect(unseen.classList).toContain('invisible');
      expect(unseen.getAttribute('aria-hidden')).toBe('true');
    }
    expect(container.textContent).toContain('morning.forecast.title');
    expect(covers[3].previousElementSibling?.children).toHaveLength(5);
    // Nothing that reads as a measurement before there is one.
    expect(container.textContent).not.toContain('0°C');
    expect(container.textContent).not.toContain('Invalid Date');
  });
});

describe('served pages that keep their place', () => {
  /** The selectors of the plate hand-off that key on the live page being there. */
  const plateSelectors = () => source('index.css').split('\n')
    .filter((line) => line.startsWith('body:has(') && /plate-auction/.test(line))
    .map((line) => line.replace(/\s*\{$/, ''));

  it('lets go of the plate snapshot only when the live page says it is ready', () => {
    const selectors = plateSelectors();
    expect(selectors).toHaveLength(5);
    for (const selector of selectors) {
      // The page writes the attribute with either value: its presence says nothing.
      expect(selector).toContain('[data-dynamic-ready="true"]');
      expect(selector).not.toContain('[data-dynamic-ready]');
    }
    expect(source('components/pages/PlateAuctionsPage.tsx')).toContain("data-dynamic-ready={liveReady ? 'true' : 'false'}");
    expect(source('App.tsx')).toContain("' plate-auctions-main'");
  });

  it('never hides a side rail that holds something', () => {
    const hiding = plateSelectors().find((selector) => selector.includes('> .ft-rail-grid'));
    expect(hiding).toContain(':not(:has(> aside > *))');
  });

  it('gives the live badge of the border map a row of its own, whatever its text', () => {
    const rule = /\.bw-head-row\{[^}]*\}/.exec(source('public/assets/seo-static.css'))?.[0] ?? '';
    expect(rule).toContain('flex-direction:column');
  });
});
