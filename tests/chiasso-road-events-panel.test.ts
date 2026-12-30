import { describe, expect, it, vi } from 'vitest';
import {
  CHIASSO_ROAD_EVENTS_FLAG,
  FEDRO_TDP_SOURCE_CITATION,
  FEDRO_TDP_SOURCE_URL,
  loadChiassoRoadEventsPanel,
  renderChiassoRoadEventsBody,
} from '../services/chiassoRoadEventsPanel';

const NOW = Date.parse('2026-12-28T15:00:00.000Z');

function makeSlot() {
  const content = { innerHTML: '' };
  const slot = {
    hidden: true,
    querySelector: vi.fn((selector: string) => selector === '[data-chiasso-road-events-content]' ? content : null),
  } as unknown as HTMLElement;
  return { slot, content };
}

function makeConfig(enabled: string, activated = true) {
  return {
    fetchAndActivate: vi.fn(async () => activated),
    getConfigValue: vi.fn(async (key: string) => {
      expect(key).toBe(CHIASSO_ROAD_EVENTS_FLAG);
      return enabled;
    }),
  };
}

/** The text shape FEDRO publishes, as projected by projectAstraRoadNotices. */
function a2(it: string, others: Record<string, string> = {}) {
  return { road: 'A2', cantons: ['TI'], title: it, titleByLocale: { it, ...others }, validFrom: NOW - 60_000, validTo: null };
}

const QUEUE = a2(
  'A2 S. Gottardo -> Chiasso tra Svincolo autostradale Mendrisio E Svincolo autostradale Chiasso Situazione: colonna lunghezza [km] 1.5 Causa: traffico congestionato Aggiunta 1: ritardi No. [min] 10',
  {
    de: 'A2 Gotthard -> Chiasso zwischen Anschluss Mendrisio und Anschluss Chiasso Sachlage: Stau Länge [km] 1.5 Ursache: Verkehrsüberlastung Zusatz 1: Zeitverlust Anz. [min] 10',
    fr: 'A2 St-Gothard -> Chiasso entre Jonction autoroutière Mendrisio et Jonction autoroutière Chiasso Situation: bouchon longueur [km] 1.5 Raison: surcharge de trafic Complément 1: retards Nbre. [min] 10',
  },
);
const WORKS = a2('A2 Chiasso <-> S. Gottardo tra Svincolo autostradale Lugano Sud E Svincolo autostradale Lugano Nord Situazione: problemi di traffico cantiere, lunghezza [km] 3.55 Limitazione del traffico: circolazione bidirezionale');

function payload(events: unknown[], ageMinutes = 5) {
  return { schemaVersion: 1, status: 'fresh', fetchedAt: new Date(NOW - ageMinutes * 60_000).toISOString(), events };
}

function render(events: unknown[], locale: 'it' | 'en' | 'de' | 'fr', ageMinutes = 5) {
  return renderChiassoRoadEventsBody(payload(events, ageMinutes), locale, NOW);
}

describe('Chiasso public road-events panel', () => {
  it('fetches and activates Remote Config first, and leaves the hidden slot untouched when the flag is off', async () => {
    const { slot, content } = makeSlot();
    const config = makeConfig('false');
    const fetchImpl = vi.fn<typeof fetch>();

    await loadChiassoRoadEventsPanel(slot, 'it', {
      loadConfig: async () => config,
      fetchImpl,
      now: () => NOW,
    });

    expect(config.fetchAndActivate).toHaveBeenCalledOnce();
    expect(config.getConfigValue).toHaveBeenCalledOnce();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(slot.hidden).toBe(true);
    expect(content.innerHTML).toBe('');
  });

  it('does not request the feed when Remote Config activation fails', async () => {
    const { slot } = makeSlot();
    const config = makeConfig('true', false);
    const fetchImpl = vi.fn<typeof fetch>();

    await loadChiassoRoadEventsPanel(slot, 'en', {
      loadConfig: async () => config,
      fetchImpl,
      now: () => NOW,
    });

    expect(config.fetchAndActivate).toHaveBeenCalledOnce();
    expect(config.getConfigValue).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(slot.hidden).toBe(true);
  });

  it('keeps unknown responses noncommittal and links the exact FEDRO citation', () => {
    const html = renderChiassoRoadEventsBody({
      schemaVersion: 1,
      status: 'unknown',
      source: 'Federal Roads Office (FEDRO) Traffic Data Platform (TDP)',
      fetchedAt: null,
      events: null,
    }, 'it', NOW);

    expect(html).toContain('Stato del traffico non verificabile al momento.');
    expect(html).not.toMatch(/non segnala code|nessuna coda|scorrevole/i);
    expect(html).toContain(`href="${FEDRO_TDP_SOURCE_URL}"`);
    expect(html).toContain(FEDRO_TDP_SOURCE_CITATION);
  });

  it('shows only the last-data time for data older than 30 minutes', () => {
    const html = render([QUEUE], 'en', 31);

    expect(html).toContain('Last data:');
    expect(html).not.toMatch(/queue|A2|cannot be verified/i);
    expect(html).toContain(FEDRO_TDP_SOURCE_CITATION);
  });

  it('puts the queue first, with direction and the numbers written in the official text', () => {
    const html = render([WORKS, QUEUE], 'it');

    expect(html).toContain('Code o rallentamenti segnalati sull’A2 tra Lugano e Chiasso.');
    expect(html).toContain('<strong>Direzione Chiasso</strong>, tra svincolo Mendrisio e svincolo Chiasso: coda (1.5 km, 10 min di ritardo)');
    expect(html).toContain('<strong>Nelle due direzioni</strong>, tra svincolo Lugano Sud e svincolo Lugano Nord: cantiere, possibili disagi (3.6 km)');
    expect(html.indexOf('coda (')).toBeLessThan(html.indexOf('cantiere, possibili'));
    expect(html).not.toContain('[km]');
    expect(html).not.toContain('non segnala code');
  });

  it.each([
    ['en', 'Towards Chiasso</strong>, between junction Mendrisio and junction Chiasso: queue (1.5 km, 10 min delay)'],
    ['de', 'Richtung Chiasso</strong>, zwischen Anschluss Mendrisio und Anschluss Chiasso: Stau (1.5 km, 10 Min. Zeitverlust)'],
    ['fr', 'Direction Chiasso</strong>, entre jonction Mendrisio et jonction Chiasso: bouchon (1,5 km, 10 min de retard)'],
  ] as const)('writes the notice in %s, although the feed has no English', (locale, expected) => {
    expect(render([QUEUE], locale)).toContain(expected);
  });

  it('ignores notices that name Chiasso only as a direction, and other roads', () => {
    const html = render([
      a2('A2 Chiasso -> S. Gottardo tra Svincolo autostradale Quinto E Parcheggio Area di dosaggio Airolo Situazione: colonna lunghezza [km] 1.0 Causa: traffico congestionato'),
      a2('A2 Chiasso -> S. Gottardo tra Svincolo autostradale Lugano Nord E Svincolo autostradale Rivera Situazione: problemi di traffico cantiere, lunghezza [km] 1.45'),
      { ...a2('A13 Bellinzona -> San Bernardino tra Svincolo autostradale Roveredo E Svincolo autostradale Lostallo Situazione: colonna'), road: 'A13' },
    ], 'it');

    expect(html).toContain('L’USTRA non segnala code sull’A2 tra Lugano e Chiasso.');
    expect(html).not.toMatch(/Quinto|Rivera|Roveredo/);
    expect(html).toContain('non l’attesa in dogana');
  });

  it('shows minutes only when the official text carries the whole number', () => {
    const head = 'A2 S. Gottardo -> Chiasso Svincolo autostradale Mendrisio Situazione: colonna Aggiunta 1: ';
    const empty = render([a2(`${head}ritardi No. [min]`)], 'it');
    expect(empty).toContain('svincolo Mendrisio: coda</li>');

    // The backend cuts the text at 240 characters: "[min] 1" may have been "[min] 15".
    const tail = 'ritardi No. [min] 1';
    const cut = render([a2(`${head}${'x'.repeat(239 - head.length - tail.length)} ${tail}`)], 'it');
    expect(cut).not.toContain('min di ritardo');
  });

  it('never says "no queues" next to a closure or a notice it cannot read', () => {
    const closed = render([a2('A2 S. Gottardo -> Chiasso Svincolo autostradale Balerna Situazione: chiusa cantiere, lunghezza [km] 2.0')], 'it');
    expect(closed).toContain('Avvisi attivi sull’A2 tra Lugano e Chiasso.');
    expect(closed).toContain('tratto chiuso per cantiere (2 km)');

    expect(render([a2('A2: avviso con un formato nuovo')], 'it')).toContain('Stato del traffico non verificabile');
    expect(render([null], 'it')).toContain('Stato del traffico non verificabile');
    const mixed = render([WORKS, a2('A2: avviso con un formato nuovo')], 'it');
    expect(mixed).toContain('Avvisi attivi');
    expect(mixed).not.toContain('non segnala code');
  });

  it('keeps the official wording, escaped, when a situation is new', () => {
    const html = render([a2('A2 S. Gottardo -> Chiasso Svincolo autostradale Melide Situazione: <b>oggetti</b> sulla carreggiata')], 'en');
    expect(html).toContain('<span lang="it">&lt;b&gt;oggetti&lt;/b&gt; sulla carreggiata</span>');
    expect(html).toContain('Active notices on the A2');
  });

  it('reads a notice that ends with its duration as roadworks, not as a new situation', () => {
    const html = render([a2('A2 Chiasso <-> S. Gottardo Parcheggio Chiasso-Dogana commerciale Situazione: problemi di traffico cantiere, lunghezza [km] 0.1 Durata: probabile 01.04.2026 05:00 fino 24.03.2027 16:00')], 'it');
    expect(html).toContain('L’USTRA non segnala code');
    expect(html).toContain('parcheggio Chiasso-Dogana commerciale: cantiere, possibili disagi (0.1 km)</li>');
  });

  it('drops revoked, future and expired notices', () => {
    const html = render([
      { ...QUEUE, revoked: true },
      { ...QUEUE, status: 'cancelled' },
      { ...QUEUE, validFrom: NOW + 60_000 },
      { ...QUEUE, validTo: NOW },
    ], 'it');
    expect(html).toContain('L’USTRA non segnala code');
    expect(html).not.toContain('<li');
  });

  it('never claims "no queues" from a notice whose validity cannot be read', () => {
    const works = a2('A2 Lugano -> Chiasso tra Balerna e Coldrerio Situazione: problemi di traffico cantiere');
    expect(render([works], 'it')).toContain('L’USTRA non segnala code');

    for (const boundary of [{ validTo: 'not-a-date' }, { validFrom: 'not-a-date' }, { validTo: '' }]) {
      const output = render([{ ...works, ...boundary }], 'it');
      expect(output).toContain('Stato del traffico non verificabile al momento.');
      expect(output).not.toContain('L’USTRA non segnala code');
      // A readable queue beside it is still reported.
      expect(render([{ ...works, ...boundary }, QUEUE], 'it')).toContain('coda (1.5 km, ');
    }

    // A boundary that already excludes the notice, or another road, settles it.
    expect(render([{ ...works, validFrom: 'not-a-date', validTo: NOW }], 'it')).toContain('L’USTRA non segnala code');
    expect(render([{ ...works, road: 'A13', validTo: 'not-a-date' }], 'it')).toContain('L’USTRA non segnala code');
  });

  it('tolerates a slow visitor clock but not a date in the future', () => {
    expect(render([], 'it', -3)).toContain('non segnala code');
    expect(render([], 'it', -6)).toContain('non verificabile');
  });

  it('withdraws the traffic claim from a tab left open when the data turns old', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const { slot, content } = makeSlot();
      const cleanup = await loadChiassoRoadEventsPanel(slot, 'it', {
        loadConfig: async () => makeConfig('true'),
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload([QUEUE], 20)))),
      });
      expect(content.innerHTML).toContain('Code o rallentamenti');
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 2_000);
      expect(content.innerHTML).toContain('Ultimo dato:');
      expect(content.innerHTML).not.toContain('Code o rallentamenti');
      cleanup();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders an uncertain panel, without a traffic claim, when the enabled public request fails', async () => {
    const { slot, content } = makeSlot();
    const config = makeConfig('true');
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));

    await loadChiassoRoadEventsPanel(slot, 'de', {
      loadConfig: async () => config,
      fetchImpl,
      now: () => NOW,
    });

    expect(fetchImpl).toHaveBeenCalledWith('/api/road-events/', expect.objectContaining({
      method: 'GET',
      credentials: 'omit',
    }));
    expect(slot.hidden).toBe(false);
    expect(content.innerHTML).toContain('Die Verkehrslage lässt sich derzeit nicht überprüfen.');
    expect(content.innerHTML).not.toMatch(/keinen Stau/i);
    expect(content.innerHTML).toContain(FEDRO_TDP_SOURCE_CITATION);
  });
});
