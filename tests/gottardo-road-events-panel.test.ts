import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GOTTARDO_ROAD_EVENTS_FLAG,
  GOTTARDO_ROAD_EVENTS_MAX_AGE_MS,
  loadGottardoRoadEventsPanel,
  renderGottardoRoadEventsBody,
} from '../services/gottardoRoadEventsPanel';

const NOW = Date.parse('2026-12-28T15:00:00.000Z');

function event(road: 'A2' | 'A13', title: string) {
  return {
    road,
    title,
    titleByLocale: { it: title },
    validFrom: NOW - 60_000,
    validTo: null,
  };
}

function payload(events: unknown[], ageMs = 5 * 60_000) {
  return {
    schemaVersion: 1,
    status: 'fresh',
    fetchedAt: new Date(NOW - ageMs).toISOString(),
    events,
  };
}

function makeSlot() {
  const content = { innerHTML: '' };
  const slot = {
    hidden: false,
    querySelector: vi.fn((selector: string) => selector === '[data-gottardo-road-events-content]' ? content : null),
  } as unknown as HTMLElement;
  return { slot, content };
}

function makeConfig(enabled: string, activated = true) {
  return {
    fetchAndActivate: vi.fn(async () => activated),
    getConfigValue: vi.fn(async (key: string) => {
      expect(key).toBe(GOTTARDO_ROAD_EVENTS_FLAG);
      return enabled;
    }),
  };
}

describe('Gotthard and San Bernardino public road-events panel', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps the public seed response unknown and never turns a missing event into an open-road claim', () => {
    const html = renderGottardoRoadEventsBody({
      schemaVersion: 1,
      status: 'unknown',
      fetchedAt: null,
      events: null,
    }, 'it', NOW);

    expect(html).toContain('Stato non verificabile');
    expect(html).toContain('A2 · asse del Gottardo');
    expect(html).toContain('A13 · asse del San Bernardino');
    expect(html).not.toMatch(/strada (?:è|e) aperta|strada aperta|tunnel aperto/i);
  });

  it('shows verified direction, official notice and feed time for both routes', () => {
    const a2 = event('A2', 'A2 Chiasso -> S. Gottardo tra Svincolo autostradale Airolo E Svincolo autostradale Göschenen Situazione: colonna');
    const a13 = event('A13', 'A13 Bellinzona -> San Bernardino tra Roveredo E Lostallo Situazione: traffico fortemente rallentato');
    const html = renderGottardoRoadEventsBody(payload([a2, a13]), 'it', NOW);

    expect(html).toContain('Feed aggiornato:');
    expect(html).toContain('USTRA / FEDRO');
    expect(html).toContain('<strong>Direzione nord</strong>, tra svincolo Airolo e svincolo Göschenen: coda</li>');
    expect(html).toContain('<strong>Direzione nord</strong>, tra Roveredo E Lostallo: traffico fortemente rallentato</li>');
    expect(html).not.toContain('non conferma che la strada sia aperta');
  });

  it('reads the direction from both ends of the route, not from the destination alone', () => {
    const direction = (road: 'A2' | 'A13', ends: string) => /<strong>([^<]+)<\/strong>, /u.exec(
      renderGottardoRoadEventsBody(payload([event(road, `${road} ${ends} Svincolo autostradale Prova Situazione: colonna`)]), 'it', NOW),
    )?.[1];

    expect(direction('A2', 'Chiasso -> S. Gottardo')).toBe('Direzione nord');
    expect(direction('A2', 'Luzern -> S. Gottardo')).toBe('Direzione sud');
    expect(direction('A2', 'S. Gottardo -> Luzern')).toBe('Direzione nord');
    expect(direction('A2', 'S. Gottardo -> Chiasso')).toBe('Direzione sud');
    expect(direction('A2', 'Chiasso <-> S. Gottardo')).toBe('Nelle due direzioni');
    expect(direction('A13', 'Coira -> S. Bernardino')).toBe('Direzione sud');
    expect(direction('A13', 'S. Bernardino -> Chur')).toBe('Direzione nord');
    // An unknown origin leaves both directions possible.
    expect(direction('A2', 'Paese Nuovo -> S. Gottardo')).toBeUndefined();
  });

  it('writes readable lines, queues first, and one line for the phases of the same works', () => {
    const works = event('A2', 'A2 Chiasso -> S. Gottardo tra Svincolo autostradale Lugano Nord E Svincolo autostradale Rivera Situazione: problemi di traffico cantiere, lunghezza [km] 1.45 Limitazione del traffico: corsie strette ridotta su una corsia');
    const tunnel = event('A2', 'A2 Chiasso <-> S. Gottardo Galleria Galleria del S. Gottardo Situazione: problemi di traffico cantiere, lunghezza [km] 0.3 Durata: probabile 25.06.2026 05:00');
    const queue = event('A2', 'A2 S. Gottardo -> Chiasso tra Parcheggio Area di dosaggio Airolo E Svincolo autostradale Airolo Situazione: colonna lunghezza [km] 2.0');
    const it_ = renderGottardoRoadEventsBody(payload([works, { ...works }, tunnel, queue]), 'it', NOW);

    expect(it_.match(/svincolo Rivera/gu)).toHaveLength(1);
    expect(it_).toContain('tra svincolo Lugano Nord e svincolo Rivera: cantiere, possibili disagi (1.5 km)');
    expect(it_).toContain('galleria del S. Gottardo: cantiere, possibili disagi (0.3 km)');
    expect(it_.indexOf('coda (2 km)')).toBeLessThan(it_.indexOf('cantiere, possibili'));
    expect(it_).not.toMatch(/\[km\]|Durata|Situazione/u);

    const en = renderGottardoRoadEventsBody(payload([tunnel, queue]), 'en', NOW);
    expect(en).toContain('<strong>Both directions</strong>, S. Gottardo tunnel: roadworks, possible delays (0.3 km)');
    expect(en).toContain('<strong>Southbound</strong>, between metering area Airolo and junction Airolo: queue (2 km)');
  });

  it('keeps the readable notices and says that another one could not be read', () => {
    const html = renderGottardoRoadEventsBody(payload([
      event('A2', 'A2 Chiasso -> S. Gottardo tra Airolo E Göschenen Situazione: colonna'),
      event('A2', 'A2: avviso con un formato nuovo'),
    ]), 'it', NOW);

    expect(html).toContain('coda</li>');
    expect(html).toContain('un dato non leggibile per questa tratta');
  });

  it('does not infer an open road from a fresh feed with no matching events', () => {
    const html = renderGottardoRoadEventsBody(payload([]), 'en', NOW);

    expect(html).toContain('No matching active FEDRO notice is in the feed, so there is no direction to report.');
    expect(html).toContain('This does not confirm that the road is open.');
    expect(html).not.toContain('<p>The road is open');
  });

  it('keeps the exact 30-minute age threshold fresh and turns older data into unknown', () => {
    const notice = event('A2', 'A2 Chiasso -> S. Gottardo tra Airolo E Göschenen Situazione: colonna');
    const exactlyAtThreshold = renderGottardoRoadEventsBody(
      payload([notice], GOTTARDO_ROAD_EVENTS_MAX_AGE_MS), 'en', NOW,
    );
    const justPastThreshold = renderGottardoRoadEventsBody(
      payload([notice], GOTTARDO_ROAD_EVENTS_MAX_AGE_MS + 1), 'en', NOW,
    );

    expect(exactlyAtThreshold).toContain('<strong>Northbound</strong>');
    expect(exactlyAtThreshold).toContain('queue</li>');
    expect(justPastThreshold).toContain('Status cannot be verified.');
    expect(justPastThreshold).toContain('Last feed data:');
    expect(justPastThreshold).not.toContain('queue');
  });

  it('leaves the static unknown panel untouched when the separate rollout is off', async () => {
    const { slot, content } = makeSlot();
    const config = makeConfig('false');
    const fetchImpl = vi.fn<typeof fetch>();

    const cleanup = await loadGottardoRoadEventsPanel(slot, 'it', {
      loadConfig: async () => config,
      fetchImpl,
      now: () => NOW,
    });

    expect(config.fetchAndActivate).toHaveBeenCalledOnce();
    expect(config.getConfigValue).toHaveBeenCalledOnce();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(slot.hidden).toBe(false);
    expect(content.innerHTML).toBe('');
    cleanup();
  });

  it('withdraws a fresh notice from a tab when the shared age threshold passes', async () => {
    vi.useFakeTimers({ now: NOW });
    const notice = event('A2', 'A2 Chiasso -> S. Gottardo tra Airolo E Göschenen Situazione: colonna');
    const { slot, content } = makeSlot();
    const cleanup = await loadGottardoRoadEventsPanel(slot, 'en', {
      loadConfig: async () => makeConfig('true'),
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload([notice], GOTTARDO_ROAD_EVENTS_MAX_AGE_MS - 60_000)))),
      now: () => Date.now(),
    });

    expect(content.innerHTML).toContain('queue</li>');
    await vi.advanceTimersByTimeAsync(60_002);
    expect(content.innerHTML).toContain('Status cannot be verified.');
    expect(content.innerHTML).not.toContain('queue');
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });
});
