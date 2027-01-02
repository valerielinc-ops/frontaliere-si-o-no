import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyAstraPublication,
  astraShadowActive,
  countAstraFollowedPlaces,
  parseAstraSituations,
  projectAstraCrossingNotices,
  projectAstraRoadNotices,
} from '../scripts/lib/astra-situations.mjs';
import { renderChiassoRoadEventsBody } from '../services/chiassoRoadEventsPanel';
import { renderGottardoRoadEventsBody } from '../services/gottardoRoadEventsPanel';

const now = Date.now();
const iso = (offset = 0) => new Date(now + offset).toISOString();
const location = (code: string) => `
<groupOfLocations>
  <alertCLinear>
    <alertCLocationCountryCode>4</alertCLocationCountryCode>
    <alertCLocationTableNumber>9</alertCLocationTableNumber>
    <alertCLocationTableVersion>synthetic-1</alertCLocationTableVersion>
    <alertCDirection><alertCDirectionCoded>positive</alertCDirectionCoded></alertCDirection>
    <alertCMethod4PrimaryPointLocation>
      <alertCLocation><specificLocation>${code}</specificLocation></alertCLocation>
      <offsetDistance><offsetDistance>0</offsetDistance></offsetDistance>
    </alertCMethod4PrimaryPointLocation>
  </alertCLinear>
</groupOfLocations>`;

function record(id: string, {
  code = 'C', title = 'Chiasso, test sintetico', changed = 0, end = 60_000,
  kind = 'MaintenanceWorks', cancel = false,
} = {}) {
  return `<situationRecord id="${id}" version="0" xsi:type="${kind}">
    <situationRecordVersionTime>${iso(changed)}</situationRecordVersionTime>
    <validity><validityStatus>active</validityStatus><validityTimeSpecification>
      <overallStartTime>${iso(-60_000)}</overallStartTime><overallEndTime>${iso(end)}</overallEndTime>
    </validityTimeSpecification></validity>
    <generalPublicComment><comment><values>
      <value lang="it-CH">${title}</value>
    </values></comment></generalPublicComment>
    ${cancel ? '<management><lifeCycleManagement><cancel>true</cancel></lifeCycleManagement></management>' : ''}
    ${location(code)}
  </situationRecord>`;
}

const situation = (id: string, ...records: string[]) =>
  `<situation id="${id}" version="0">${records.join('')}</situation>`;

function document(body = '', changed = 0) {
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <s:Body><d2LogicalModel xmlns="http://datex2.eu/schema/2/2_0" modelBaseVersion="2">
      <payloadPublication xsi:type="SituationPublication">
        <publicationTime>${iso(changed)}</publicationTime>${body}
      </payloadPublication>
    </d2LogicalModel></s:Body>
  </s:Envelope>`;
}

const match = (ref: { tableVersion: string, direction: string, primary: { code: string } }) => {
  const crossings = new Map([['C', 'chiasso-commerciale'], ['B', 'basel-weil'], ['R', 'rheinfelden']]);
  return ref.tableVersion === 'synthetic-1' && ref.direction === 'positive' && crossings.has(ref.primary.code)
    ? { crossing: crossings.get(ref.primary.code), direction: ref.direction } : null;
};
const full = (body = '') => applyAstraPublication(null, parseAstraSituations(document(body)), { mode: 'full', requestedAt: now });
const delta = (state: ReturnType<typeof full>['state'], body: string, offset: number) => applyAstraPublication(
  state, parseAstraSituations(document(body, offset)),
  { mode: 'delta', requestedAt: now + offset, since: state?.watermark },
);
const show = (state: ReturnType<typeof full>['state'], at = now) =>
  projectAstraCrossingNotices(state, { now: at, resolveLocation: match });

describe('ASTRA DATEX II offline replay', () => {
  it('keeps only the verified A2 corridor and San Bernardino A13 notices, with exact cantons', () => {
    const { state } = full([
      situation('a2-corridor', record('1', { title: 'A2 Chiasso -> S. Gottardo: lavori' })),
      situation('a2-outside', record('2', { title: 'A2 Luzern verso Basel: lavori' })),
      situation('a13-san-bernardino', record('3', { title: 'A13 San Bernardino verso Mesocco: traffico' })),
      situation('a13-locarno', record('4', { title: 'A13 Ascona verso Locarno: lavori' })),
      situation('revoked', record('5', { title: 'A2 Airolo: Revocato', cancel: true })),
      situation('natural-end', record('6', { title: 'A2 Chiasso: lavori terminati', end: 0 })),
    ].join(''));

    expect(projectAstraRoadNotices(state, { now })).toMatchObject([
      { road: 'A13', cantons: ['GR'], situationId: 'a13-san-bernardino' },
      { road: 'A2', cantons: ['TI', 'UR'], situationId: 'a2-corridor' },
    ]);
  });

  it('publishes the notice from its road onwards, as the site panels read it', () => {
    const works = 'Approvato: A2 Chiasso -&gt; S. Gottardo tra Svincolo autostradale Mendrisio E Svincolo autostradale Melide Situazione: problemi di traffico cantiere, lunghezza [km] 1.45 Limitazione del traffico: corsie strette';
    const long = `${works} Aggiunta 1: ${'limite temporaneo larghezza '.repeat(5)}`;
    const { state } = full([
      situation('works', record('1', { title: works })),
      situation('long', record('2', { title: long })),
    ].join(''));
    const events = projectAstraRoadNotices(state, { now });

    expect(events).toHaveLength(2);
    for (const { title, titleByLocale } of events) {
      expect(title).toMatch(/^A2 Chiasso -> S\. Gottardo tra /u);
      expect(titleByLocale.it).toBe(title);
      expect(title).toMatch(/strette$|larghezza$|temporaneo$|limite$/u);
    }
    // The stored state keeps the source text: it is compared pull by pull.
    expect(state?.situations[0].situation.records[0].title).toMatch(/^Approvato: /u);

    const payload = { schemaVersion: 1, status: 'fresh', fetchedAt: iso(), events };
    const chiasso = renderChiassoRoadEventsBody(payload, 'it', now);
    expect(chiasso).toContain('tra svincolo Mendrisio e svincolo Melide: cantiere, possibili disagi (1.5 km)');
    expect(chiasso).toContain('L’USTRA non segnala code');
    const gottardo = renderGottardoRoadEventsBody(payload, 'it', now);
    expect(gottardo).toContain('<strong>Direzione nord</strong>, tra svincolo Mendrisio');
    expect(gottardo).not.toContain('non leggibile');
  });

  it('leaves out works that the text announces for later, in Swiss time', () => {
    const at = Date.parse('2026-12-29T22:30:00Z'); // 23:30 in Zurich
    const notice = (duration: string) => {
      const { state } = full(situation('works', record('1', {
        title: `Freigegeben: A2 Luzern -&gt; Gotthard Anschluss Stansstad Sachlage: Verkehrsbehinderung Baustelle ${duration}`, end: 400 * 86_400_000,
      })));
      return projectAstraRoadNotices({
        ...state, situations: state!.situations.map((entry) => ({
          ...entry, situation: { ...entry.situation, records: entry.situation.records.map((item) => ({ ...item, validFrom: null, validTo: null })) },
        })),
      }, { now: at }).length;
    };

    expect(notice('Dauer: tagsüber voraussichtlich 19.01.2027 09:00 bis 19.01.2027 12:00')).toBe(0);
    expect(notice('Dauer: voraussichtlich 29.12.2026 23:31 bis 30.12.2026 05:00')).toBe(0);
    expect(notice('Dauer: voraussichtlich 29.12.2026 23:30 bis 30.12.2026 05:00')).toBe(1);
    expect(notice('Dauer: voraussichtlich 01.04.2025 05:00 bis 24.03.2027 16:00')).toBe(1);
    // Without a start to read, the notice stays.
    expect(notice('Dauer: bis 24.03.2027 16:00 Uhr')).toBe(1);
    expect(notice('Dauer: vor')).toBe(1);
  });

  it('projects the two works, excludes the revoked queue and ignores the misleading locality', () => {
    const { state } = full([
      situation('chiasso', record('1')),
      situation('basel', record('1', { code: 'B', title: 'Basel-Weil, restringimento', kind: 'ConstructionWorks' })),
      situation('rheinfelden', record('1', { code: 'R', title: 'Coda A3', cancel: true, kind: 'AbnormalTraffic' })),
      situation('oberzollikofen', record('1', { code: 'O', title: 'Oberzollikofen, nome Chiasso nel testo' })),
    ].join(''));
    expect(state?.situations.find((entry) => entry.situation.id === 'rheinfelden')?.situation.revoked).toBe(true);
    const notices = show(state);
    expect(notices.map(({ crossing, type }) => [crossing, type])).toEqual([
      ['chiasso-commerciale', 'works'], ['basel-weil', 'works'],
    ]);
    expect(notices[0]).toEqual({
      crossing: 'chiasso-commerciale', direction: 'positive', type: 'works',
      title: 'Chiasso, test sintetico', source: 'astra-datex2', observedAt: now,
      validTo: now + 60_000, situationId: 'chiasso', recordId: '1',
    });
  });

  it('replaces the entire situation even when the provider leaves version at zero', () => {
    const { state } = full(situation('chiasso', record('1'), record('2')));
    const update = situation('chiasso', record('1', { changed: 1000, title: 'Lavori aggiornati' }));
    const next = delta(state, update + update, 1000);
    expect(show(next.state)).toMatchObject([{ recordId: '1', title: 'Lavori aggiornati', observedAt: now + 1000 }]);
    const duplicate = delta(next.state, update, 2000);
    expect(show(duplicate.state)).toEqual(show(next.state));
    expect(delta(duplicate.state, situation('chiasso', record('1')), 3000).state?.situations)
      .toEqual(duplicate.state?.situations);
    const divergent = situation('chiasso', record('1', { changed: 1000, title: 'Altra descrizione' }));
    expect(delta(duplicate.state, divergent, 3000)).toEqual({ status: 'conflicting-revision', state: duplicate.state });
    expect(delta(state, update + divergent, 3000)).toEqual(delta(state, divergent + update, 3000));
  });

  it('preserves a revocation through late data, duplicate cancellation and a stale full', () => {
    const start = full(situation('queue', record('1', { code: 'R', kind: 'AbnormalTraffic' })));
    const revoked = situation('queue', record('1', { code: 'R', changed: 1000, cancel: true }));
    const next = delta(start.state, revoked, 1000);
    const late = delta(next.state, situation('queue', record('1', { code: 'R' })), 2000);
    const duplicate = delta(late.state, revoked, 3000);
    expect(show(duplicate.state)).toEqual([]);
    expect(duplicate.state?.situations[0].observedAt).toBe(now + 1000);
    const oldFull = applyAstraPublication(duplicate.state, parseAstraSituations(document(
      situation('queue', record('1', { code: 'R' })), 500,
    )), { mode: 'full', requestedAt: now + 4000 });
    expect(oldFull).toEqual({ status: 'stale', state: duplicate.state });
    const recovery = applyAstraPublication(duplicate.state, parseAstraSituations(document('', 4000)),
      { mode: 'full', requestedAt: now + 4000 });
    expect(recovery.state?.situations[0].situation.revoked).toBe(true);
    expect(show(delta(recovery.state, situation('queue', record('1', { code: 'R' })), 5000).state)).toEqual([]);
  });

  it('uses the attested public revocation prefix when cancel is absent', () => {
    const { state } = full(situation('queue', record('1', { code: 'R', title: 'Revocato: coda A3' })));
    expect(show(state)).toEqual([]);
    const mixed = full(situation('mixed',
      record('1', { code: 'R', title: 'Revocato: coda A3' }),
      record('2', { code: 'C' }),
    ));
    expect(show(mixed.state)).toMatchObject([{ crossing: 'chiasso-commerciale', type: 'works', recordId: '2' }]);
  });

  it('expires notices, advances only the watermark for an empty delta and requires a full after a gap', () => {
    const { state } = full(situation('works', record('1')));
    const empty = delta(state, '', 5000);
    expect(empty.state?.watermark).toBe(now + 5000);
    expect(show(empty.state)).toEqual(show(state));
    expect(show(empty.state, now + 60_000)).toEqual([]);
    expect(delta(empty.state, '', 305_001)).toEqual({ status: 'needs-full', state: empty.state });
    expect(delta(null, '', 5000)).toEqual({ status: 'needs-full', state: null });
    const recovered = applyAstraPublication(empty.state, parseAstraSituations(document('', 305_001)),
      { mode: 'full', requestedAt: now + 305_001 });
    expect(recovered.state?.situations).toEqual([]);
  });

  it('accepts altered namespace prefixes but rejects faults, wrong namespaces, fragments and DTDs', () => {
    expect(parseAstraSituations(document().replace(/<(\/?)s:/gu, '<$1soap:').replace('xmlns:s=', 'xmlns:soap=')).situations).toEqual([]);
    expect(() => parseAstraSituations(document().replace('http://datex2.eu/schema/2/2_0', 'https://example.test/'))).toThrow();
    expect(() => parseAstraSituations(document().replace(/<d2LogicalModel[\s\S]*<\/d2LogicalModel>/u, '<s:Fault/>'))).toThrow();
    expect(() => parseAstraSituations(document().slice(0, -8))).toThrow();
    expect(() => parseAstraSituations('<!DOCTYPE d2LogicalModel>' + document())).toThrow();
  });
});

describe('ASTRA shadow counts', () => {
  it('says where every notice in force ends up', () => {
    const counts = countAstraFollowedPlaces(document([
      situation('followed', record('1', { title: 'A2 Chiasso-Dogana commerciale: lavori' }), record('2', { title: '' })),
      situation('a13', record('1', { title: 'A13 San Bernardino verso Mesocco: traffico' })),
      situation('outside', record('1', { title: 'A2 Dogana Basel-Weil: lavori' })),
      situation('a1', record('1', { title: 'A1 Zurigo, A21 Martigny: lavori' })),
      situation('ended', record('1', { title: 'A2 Chiasso: lavori', end: 0 })),
      situation('revoked', record('1', { title: 'A2 Chiasso-Dogana: lavori', cancel: true })),
    ].join('')), now, now);
    expect(counts).toEqual({
      roads: { A2: 1, A13: 1 },
      dropped: { noText: 1, otherRoad: 1, outsideStretchOrLater: 1 },
      customs: { named: 2, located: 2 },
    });
  });

  it('accepts only "true" or a UTC time still to come', () => {
    const at = Date.parse('2027-01-03T10:00:00Z');
    expect(astraShadowActive('true', at)).toBe(true);
    expect(astraShadowActive('2027-01-03T10:00:01Z', at)).toBe(true);
    for (const value of [undefined, '', 'false', '1', '2027-01-03T10:00:00Z', '2027-01-04', '2027-13-40T10:00:00Z']) {
      expect(astraShadowActive(value, at)).toBe(false);
    }
  });
});

describe('ASTRA shadow on the canton collector full', () => {
  const flag = 'ASTRA_ROAD_EVENTS_SHADOW_ENABLED';

  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.doUnmock('../scripts/lib/atomic-write-json.mjs');
    vi.doUnmock('../functions/src/trafficProviderMesh.js');
    vi.resetModules();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  async function collect(
    xml: string,
    enabled: string | undefined,
    expectedExit = 0,
    functionEnabled: boolean | null = false,
    rcReady = true,
  ) {
    vi.resetModules();
    vi.stubEnv(flag, enabled);
    if (functionEnabled === null) delete process.env.ASTRA_ROAD_EVENTS_FUNCTION_ENABLED;
    else vi.stubEnv('ASTRA_ROAD_EVENTS_FUNCTION_ENABLED', functionEnabled ? 'true' : 'false');
    vi.stubEnv('ASTRA_REMOTE_CONFIG_READY', rcReady ? 'true' : 'false');
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    vi.stubEnv('OPENTRANSPORTDATA_ASTRA_SITUATION_TOKEN', 'synthetic-only');
    vi.setSystemTime(now);
    const reads = new Map<string, object>([
      ['canton-municipalities.json', { cantons: { TI: { municipalities: ['Chiasso'] } } }],
      ['swiss-locality-postal-codes.json', { cantons: {} }],
      ['canton-url-slugs.json', { cantons: { TI: {} } }],
    ]);
    vi.doMock('node:fs', async (importOriginal) => {
      const fs = await importOriginal<typeof import('node:fs')>();
      return {
        ...fs,
        default: {
          ...fs.default,
          readFileSync(file: string) {
            const name = file.split('/').at(-1);
            if (name && reads.has(name)) return JSON.stringify(reads.get(name));
            if (name === 'road-events.json') throw new Error('No previous snapshot in this fixture');
            return fs.readFileSync(file, 'utf8');
          },
        },
      };
    });
    const writes = vi.fn();
    const reserve = vi.fn(async () => ({ allowed: true }));
    let privateSnapshot: Record<string, unknown> | null = null;
    const privateRef = {
      get: async () => ({ exists: privateSnapshot !== null, data: () => privateSnapshot }),
    };
    const privateDb = {
      collection: () => ({ doc: () => privateRef }),
      runTransaction: async (operation: (transaction: {
        get: typeof privateRef.get,
        set: (_ref: typeof privateRef, value: Record<string, unknown>) => void,
      }) => Promise<unknown>) => {
        let next: Record<string, unknown> | null = null;
        const result = await operation({ get: privateRef.get, set: (_ref, value) => { next = value; } });
        if (next !== null) privateSnapshot = next;
        return result;
      },
    };
    vi.doMock('../scripts/lib/atomic-write-json.mjs', () => ({ writeJsonAtomic: writes }));
    vi.doMock('../functions/src/trafficProviderMesh.js', () => ({ reserveTrafficProviderRequest: reserve }));
    vi.doMock('../functions/src/newsletterResendWebhookCore.js', () => ({ getAdminDb: () => privateDb }));
    if (functionEnabled) {
      const { storeAstraFullSnapshot } = await import('../functions/src/astraRoadEvents.js');
      await storeAstraFullSnapshot(privateDb, xml, { requestedAt: now, fetchedAt: now });
    }
    const transport = vi.fn(async (_url: string, options: RequestInit) => options.method === 'POST'
      ? new Response(xml) : new Response('', { status: 503 }));
    vi.stubGlobal('fetch', transport);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const done = new Error('CLI completed in fixture');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw done; });
    try {
      await expect(import('../scripts/collect-road-events.mjs')).rejects.toBe(done);
      expect(exit).toHaveBeenCalledWith(expectedExit);
      const shouldPull = functionEnabled !== true && rcReady;
      expect(reserve).toHaveBeenCalledTimes(shouldPull ? 1 : 0);
      if (shouldPull) {
        expect(reserve).toHaveBeenCalledExactlyOnceWith('opentransportdata', 'traffic-situations');
      }
      expect(transport.mock.calls.filter(([, options]) => options.method === 'POST'))
        .toHaveLength(shouldPull ? 1 : 0);
      expect(writes).toHaveBeenCalledTimes(expectedExit === 0 ? 2 : 0);
      return {
        requests: transport.mock.calls.map(([url, options]) => [url, options.method]),
        outputs: writes.mock.calls.map(([path, payload]) => [path, JSON.stringify(payload)]),
        shadow: log.mock.calls.map(([line]) => line).filter((line) => line.includes('astra-shadow:')),
      };
    } finally {
      log.mockRestore();
      exit.mockRestore();
    }
  }

  it('keeps both canton JSON outputs and one SOAP POST when shadow is off, succeeds or fails', async () => {
    const xml = document(situation('test-only-private-id', record('1', { title: 'Lavori Chiasso' })));
    const off = await collect(xml, undefined);
    expect(off.outputs.map(([path]) => path.match(/(?:public\/)?data\/road-events\.json$/u)?.[0]))
      .toEqual(['data/road-events.json', 'public/data/road-events.json']);
    expect(off.shadow).toEqual([]);

    const on = await collect(xml, 'true');
    expect(on.outputs).toEqual(off.outputs);
    expect(on.requests).toEqual(off.requests);
    expect(on.shadow).toHaveLength(1);
    expect(JSON.parse(on.shadow[0].split('astra-shadow: ')[1])).toMatchObject({
      source: 'astra-datex2', situations: 1, sharedSituations: 1, sharedTypeMatches: 1,
      records: { valid: 1 }, canonicalLocated: 1, publicationAgeSeconds: 0,
    });
    expect(on.shadow[0]).not.toMatch(/test-only-private-id|Chiasso|<s:Envelope|http/u);

    // A value with an end time switches the comparison off by itself.
    const until = (offset: number) => new Date(now + offset).toISOString().replace(/\.\d+/u, '');
    const inTime = await collect(xml, until(3_600_000));
    expect(inTime.shadow).toEqual(on.shadow);
    const ended = await collect(xml, until(-3_600_000));
    expect(ended.shadow).toEqual([]);
    expect(ended.outputs).toEqual(off.outputs);

    // The canton parser accepts the legacy tag layout despite a wrong namespace.
    const bad = await collect(xml.replace('http://datex2.eu/schema/2/2_0', 'https://example.test/'), 'true', 1);
    expect(bad.outputs).toEqual([]);
    expect(bad.requests).toEqual(off.requests);
    expect(bad.shadow).toEqual([]);
  });

  it('keeps the legacy ASTRA writer when the Function flag is absent', async () => {
    const xml = document(situation('test-only-private-id', record('1', { title: 'Lavori Chiasso' })));
    const absent = await collect(xml, undefined, 0, null);
    expect(absent.requests.filter(([, method]) => method === 'POST')).toHaveLength(1);
    expect(absent.outputs.map(([path]) => path.match(/(?:public\/)?data\/road-events\.json$/u)?.[0]))
      .toEqual(['data/road-events.json', 'public/data/road-events.json']);
  });

  it('switches the legacy collector to the private Function snapshot without dropping canton source collection', async () => {
    const xml = document(situation('test-only-private-id', record('1', { title: 'Lavori Chiasso' })));
    const switched = await collect(xml, undefined, 0, true);
    expect(switched.requests.filter(([, method]) => method === 'POST')).toEqual([]);
    expect(switched.requests.filter(([, method]) => method !== 'POST').length).toBeGreaterThan(0);
    expect(switched.outputs.map(([path]) => path.match(/(?:public\/)?data\/road-events\.json$/u)?.[0]))
      .toEqual(['data/road-events.json', 'public/data/road-events.json']);
  });

  it('keeps canton requests running but makes no ASTRA request when Remote Config is unavailable', async () => {
    const xml = document(situation('test-only-private-id', record('1', { title: 'Lavori Chiasso' })));
    const unavailable = await collect(xml, undefined, 1, false, false);
    expect(unavailable.requests.filter(([, method]) => method === 'POST')).toEqual([]);
    expect(unavailable.requests.filter(([, method]) => method !== 'POST').length).toBeGreaterThan(0);
    expect(unavailable.outputs).toEqual([]);
  });

  it('declares a site-only flag without putting it into either scoped loader group', async () => {
    const loader = await import('../scripts/load-rc-env.mjs');
    expect(loader.SITE_ONLY_RC_KEYS.has(flag)).toBe(true);
    expect(loader.RC_TO_ENV[flag]).toEqual([flag]);
    expect(loader.SOCIAL_SCOPED_RC_KEYS.has(flag)).toBe(false);
    expect(loader.SOCIAL_SERVER_RC_KEYS.has(flag)).toBe(false);
  });
});
