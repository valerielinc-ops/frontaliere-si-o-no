import { describe, expect, it } from 'vitest';
import {
  getBorderComparisonCandidates,
  renderBorderWaitComparison,
  renderBorderWaitPicker,
} from '@/build-plugins/borderWaitComparison';
import { borderCrossings } from '@/data/borderCrossings';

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
    const expectedMorning = borderCrossings.find(({ name }) => name === 'Chiasso-Brogeda')?.avgWaitMorning;
    expect(expectedMorning).toEqual(expect.any(String));
    if (!expectedMorning) throw new Error('Chiasso-Brogeda has no checked-in morning average');
    expect(html).toContain(expectedMorning);
    expect(html).toContain('non disponibile');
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
