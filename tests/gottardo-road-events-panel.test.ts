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
    expect(html).toContain('<strong>Direzione : Nord</strong>');
    expect(html).toContain('A2 Chiasso -&gt; S. Gottardo');
    expect(html).toContain('A13 Bellinzona -&gt; San Bernardino');
    expect(html).not.toContain('non conferma che la strada sia aperta');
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

    expect(exactlyAtThreshold).toContain('FEDRO notice');
    expect(exactlyAtThreshold).toContain('Northbound');
    expect(justPastThreshold).toContain('Status cannot be verified.');
    expect(justPastThreshold).toContain('Last feed data:');
    expect(justPastThreshold).not.toContain('Situazione: colonna');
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

    expect(content.innerHTML).toContain('FEDRO notice');
    await vi.advanceTimersByTimeAsync(60_002);
    expect(content.innerHTML).toContain('Status cannot be verified.');
    expect(content.innerHTML).not.toContain('FEDRO notice');
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });
});
