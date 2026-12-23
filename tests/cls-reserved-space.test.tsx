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
  it('keeps the plate snapshot on screen until the live page has something to show', () => {
    const css = source('index.css');
    const waiting = ':not(:has(#main-content [data-dynamic-ready], #main-content [role="alert"])) #main-content.plate-auctions-main {';
    expect(css).toContain(`body:has(main.plate-auction-static) .app-shell-col${waiting}`);
    expect(css).toContain('body:has(#main-content.plate-auctions-main [data-dynamic-ready]) > .ft-rail-grid:has(> main.plate-auction-static)');
    expect(source('components/pages/PlateAuctionsPage.tsx')).toContain('data-dynamic-ready');
    expect(source('App.tsx')).toContain("' plate-auctions-main'");
  });

  it('gives the live badge of the border map a row of its own, whatever its text', () => {
    const rule = /\.bw-head-row\{[^}]*\}/.exec(source('public/assets/seo-static.css'))?.[0] ?? '';
    expect(rule).toContain('flex-direction:column');
  });
});
