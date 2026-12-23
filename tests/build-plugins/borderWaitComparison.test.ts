import { describe, expect, it, vi } from 'vitest';
import {
  getBorderComparisonCandidates,
  renderBorderWaitComparison,
  renderBorderWaitPicker,
} from '@/build-plugins/borderWaitComparison';

// The live file is rewritten at every collection and may hold no band at all.
vi.mock('@/data/border-wait-averages.json', () => ({
  default: {
    'chiasso-brogeda': { morning: '0-3 min', morningSamples: 40, evening: '0-8 min', eveningSamples: 40 },
    'chiasso-centro': { morning: '0 min', morningSamples: 40, evening: '0-5 min', eveningSamples: 40 },
    gaggiolo: { morningSamples: 6, eveningSamples: 6 },
    'maslianico-pizzamiglio': { morning: '2-9 min', morningSamples: 40, evening: '1-4 min', eveningSamples: 40 },
  },
}));

const sourceLabels = {
  tomtom: 'Stima TomTom',
  here: 'Stima HERE',
};

describe('border-wait comparison', () => {
  it('selects nearest peers from the same regional corridor only', () => {
    const peers = getBorderComparisonCandidates('chiasso-brogeda', 4);

    expect(peers).toHaveLength(4);
    expect(peers.map(({ slug }) => slug)).toEqual([
      'maslianico-pizzamiglio',
      'chiasso-strada',
      'maslianico-roggiana',
      'chiasso-centro',
    ]);
    expect(peers.every(({ crossing }) => crossing.province === 'CO')).toBe(true);
    expect(peers.every(({ distanceKm }, index) => index === 0 || distanceKm >= peers[index - 1].distanceKm)).toBe(true);
  });

  it('renders current and peer readings with provenance and separate history', () => {
    const html = renderBorderWaitComparison({
      locale: 'it',
      currentSlug: 'chiasso-brogeda',
      today: new Date('2026-09-09T07:05:00Z'),
      current: {
        totalCrossingMinutes: 0,
        waitQuality: 'live',
        crossingProvider: 'tomtom',
        waitTimeMinutes: 0,
        status: 'green',
        source: 'tomtom',
        lastUpdate: '2026-09-09T07:00:00.000Z',
      },
      perCrossing: {
        'chiasso-centro': {
          totalCrossingMinutes: 14,
          waitTimeMinutes: 14,
          waitQuality: 'live',
          crossingProvider: 'tomtom',
          status: 'yellow',
          source: 'here',
          lastUpdate: '2026-09-09T07:00:00.000Z',
        },
      },
      regionLabel: 'Ticino–Como',
      sourceLabels,
    });

    expect(html).toContain('data-bw-comparison="true"');
    expect(html).toContain('0 min');
    expect(html).not.toContain('Direzione');
    expect(html).not.toContain('IT → CH');
    expect(html).toContain('Stima TomTom');
    expect(html).toContain('14 min');
    expect(html).toContain('Profilo storico indicativo');
    expect(html).toContain('data-peer-comparison="1"');
    expect(html).toContain('<caption class="s-li0wom">Profilo storico indicativo</caption>');
    expect(html).toContain('<table role="table"');
    expect(html).toContain('role="columnheader"');
    expect(html).not.toContain('<th scope="row" role="rowheader"');
    expect(html).toContain('<td class="px-3 py-2 text-left font-normal"><a');
    expect(html).toContain('<td role="cell"');
    expect(html.match(/<th scope="col"/g)?.length).toBeGreaterThanOrEqual(11);
    expect(html).toContain('Classifica delle attese mattutine nel corridoio');
    expect(html).toContain('I valichi vicini, in ordine di distanza');
    expect(html.match(/data-bw-source-labels=/g)).toHaveLength(1);
    expect(html).not.toMatch(/data-bw-field="source" data-bw-source-labels=/);
    // The typical waits, with zero minutes kept and a gap where there is no band.
    const history = html.slice(html.indexOf('Profilo storico indicativo'));
    const historyRow = (slug: string) => history.split('</tr>').find((row) => row.includes(`/${slug}/`)) ?? '';
    expect(historyRow('chiasso-brogeda')).toMatch(/>0-3 min<[\s\S]*>0-8 min</);
    expect(historyRow('chiasso-centro')).toMatch(/>0 min<[\s\S]*>0-5 min</);
    expect(historyRow('maslianico-roggiana').match(/>n\.d\.</g)).toHaveLength(2);
    expect(html).toContain('Attesa tipica rilevata negli ultimi 30 giorni, al mattino (6–9) e la sera (16–19)');
    expect(html).not.toMatch(/avgWaitMorning|Medie editoriali/);
    expect(html).toContain('non disponibile');
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('drops the history table and keeps the distances when no crossing has a typical wait, in %s', (locale) => {
    const html = renderBorderWaitComparison({
      locale,
      currentSlug: 'ponte-tresa',
      current: undefined,
      perCrossing: {},
      regionLabel: 'Ticino–Varese',
      sourceLabels,
    });

    expect(html).toContain('data-bw-comparison-table');
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html).not.toContain('data-peer-comparison');
    expect(html).toMatch(/\(\d+[.,]\d km\)/);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('has localized picker controls in %s', (locale) => {
    const html = renderBorderWaitPicker({
      locale,
      region: 'ticino-como',
      crossings: ['chiasso-brogeda', 'chiasso-centro'],
    });

    expect(html).toContain('data-bw-picker="true"');
    expect(html).toContain('data-bw-picker-select');
    expect(html).toContain('data-bw-picker-go');
    expect(html).toContain('chiasso-brogeda');
    expect(html).toContain('details');
  });
});
