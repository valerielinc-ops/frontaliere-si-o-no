import { describe, expect, it } from 'vitest';
import {
  applyAstraPublication, parseAstraSituations, projectAstraCrossingNotices,
} from '../scripts/lib/astra-situations.mjs';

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
