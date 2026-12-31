// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PharmacyDirectory from '../components/pages/PharmacyDirectory';
import PharmacyItalyDutyCoverageMatrix from '../components/pharmacies/PharmacyItalyDutyCoverageMatrix';
import { ITALY_BORDER_PHARMACIES, ITALY_BORDER_PROVINCES, TICINO_CITIES, TICINO_PHARMACIES } from '../services/pharmacies/data';
import { buildDutyCoverageMatrix } from '../services/pharmacies/dutyCoverageMatrix';
import { buildItalyDutyWeekModel, currentItalyDutyWeekStart, hasPublishedItalyDutyIntervals } from '../services/pharmacies/italyDuty';
import { buildAtomicItalyDutySnapshots, type ItalyDutySnapshot } from '../services/pharmacies/italyRelease';
import { hasValidPharmacyCoordinates } from '../services/pharmacies/cityEnrichment';
import { buildPharmacyPath } from '../services/pharmacies/paths';
import { parsePharmacyRoute } from '../services/pharmacies/routePaths';
import {
  DECISION_MOMENT_BRIDGE_EVENT,
  DECISION_MOMENT_COMPLETED_ATTRIBUTE,
  DECISION_MOMENT_ID_ATTRIBUTE,
  DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE,
} from '../services/decisionMomentTelemetry';
import ticinoDutiesJson from '../data/pharmacy-duties-ticino.json';
import italyDutiesJson from '../data/pharmacy-duties-italy.json';
import italyStatusJson from '../data/pharmacy-duties-italy-status.json';

vi.mock('@/components/pharmacies/PharmacyMap', () => ({ default: () => null }));

const locales = ['it', 'en', 'de', 'fr'] as const;
const provincePaths = {
  it: ['/farmacie/italia/como/', '/farmacie/italia/varese/', '/farmacie/italia/verbano-cusio-ossola/'],
  en: ['/en/pharmacies/italy/como/', '/en/pharmacies/italy/varese/', '/en/pharmacies/italy/verbano-cusio-ossola/'],
  de: ['/de/apotheken/italien/como/', '/de/apotheken/italien/varese/', '/de/apotheken/italien/verbano-cusio-ossola/'],
  fr: ['/fr/pharmacies/italie/como/', '/fr/pharmacies/italie/varese/', '/fr/pharmacies/italie/verbano-cusio-ossola/'],
} as const;

afterEach(cleanup);
afterEach(() => vi.useRealTimers());

/**
 * One minute after the whole release was fetched. A release is a set of
 * snapshots taken one after the other (the duties, then the catalogue) and is
 * fresh only once the last one exists. Counting from `_fetchedAt` alone put
 * the clock 261 ms before the catalogue on 2026-10-08, when the cron took
 * 60.261 s between the two (54.7 to 58.5 s on the four releases before), and
 * the surface read as stale.
 */
function oneMinuteAfterRelease(dataset: {
  _fetchedAt?: unknown;
  _release?: { snapshots?: Record<string, { fetchedAt?: unknown }> };
}): Date {
  const instants = [
    dataset._fetchedAt,
    ...Object.values(dataset._release?.snapshots ?? {}).map((snapshot) => snapshot?.fetchedAt),
  ].map((value) => Date.parse(String(value))).filter(Number.isFinite);
  return new Date(Math.max(...instants) + 60_000);
}

function firstItalianDutyWeekFromFetch(dataset: {
  _fetchedAt?: unknown;
  duties?: Array<{ status?: unknown; startsAt?: unknown }>;
}): string | null {
  const fetchedAtMs = Date.parse(String(dataset._fetchedAt));
  if (!Number.isFinite(fetchedAtMs)) return null;
  const fetchWeekStart = currentItalyDutyWeekStart(new Date(fetchedAtMs));
  const weeks = new Set<string>();
  for (const duty of dataset.duties ?? []) {
    if (duty.status !== 'verified') continue;
    const startsAt = Date.parse(String(duty.startsAt));
    if (!Number.isFinite(startsAt)) continue;
    const weekStart = currentItalyDutyWeekStart(new Date(startsAt));
    if (weekStart >= fetchWeekStart) weeks.add(weekStart);
  }
  return [...weeks].sort()[0] ?? null;
}

function freshItalianSnapshotsAt(now: Date, { unavailableProvince }: { unavailableProvince?: string } = {}) {
  const fetchedAt = now.toISOString();
  const statusPayload = italyStatusJson as unknown as Record<string, unknown>;
  const statusProvinces = statusPayload._provinces as Record<string, Record<string, unknown>>;
  const dutiesPayload = italyDutiesJson as unknown as ItalyDutySnapshot;
  const missing = { dutyCount: 0, observedDutyCount: 0, freshness: 'unknown', coverage: 'not_published', state: 'not_published' };
  return buildAtomicItalyDutySnapshots({
    duties: {
      ...dutiesPayload,
      _fetchedAt: fetchedAt,
      duties: (dutiesPayload.duties as Array<{ province?: string }>).filter((duty) => duty.province !== unavailableProvince),
    },
    status: {
      ...statusPayload,
      _fetchedAt: fetchedAt,
      _attemptedAt: fetchedAt,
      _lastSuccessfulFetchAt: fetchedAt,
      _provinces: Object.fromEntries(
        Object.entries(statusProvinces).map(([province, status]) => [province, { ...status, fetchedAt, ...(province === unavailableProvince ? missing : {}) }]),
      ),
    },
    evaluatedAt: fetchedAt,
  });
}

const noItalianDutyInterval = {
  it: 'Nessun intervallo verificato per questa provincia nella settimana corrente.',
  en: 'No verified interval is available for this province in the current week.',
  de: 'Kein verifizierter Zeitraum für diese Provinz in der laufenden Woche.',
  fr: 'Aucun intervalle vérifié pour cette province pendant la semaine courante.',
} as const;

const italyHubCalendarCases = [
  { label: 'settimana vuota', kind: 'empty' as const, now: new Date('2026-10-14T12:00:00.000+02:00') },
  { label: 'settimana popolata', kind: 'populated' as const, now: new Date('2026-10-21T12:00:00.000+02:00') },
  { label: 'settimana successiva', kind: 'populated' as const, now: new Date('2026-11-18T12:00:00.000+01:00') },
] as const;

const provinceCounts = ITALY_BORDER_PROVINCES.map(
  (province) => ITALY_BORDER_PHARMACIES.filter((pharmacy) => pharmacy.province === province.code).length,
);

describe('pharmacy country SPA route', () => {
  it.each(locales)('renders only the three province hubs and no 542-card listing (%s)', (locale) => {
    const { container } = render(<PharmacyDirectory page={{ kind: 'country', country: 'IT', locale }} />);
    const provinceList = screen.getByRole('list');
    const links = within(provinceList).getAllByRole('link');

    expect(links).toHaveLength(3);
    expect(links.map((link) => link.getAttribute('href'))).toEqual(provincePaths[locale]);
    for (const [index, count] of provinceCounts.entries()) expect(links[index].textContent || '').toContain(String(count));
    expect(container.querySelectorAll('article')).toHaveLength(0);
    expect(container.querySelector('#pharmacy-search')).toBeNull();
    expect(container.querySelector('#pharmacy-map-heading')).toBeNull();
  });

  it.each(locales)('renders singleton Ticino town enrichment from published fields (%s)', (locale) => {
    const airoloPharmacy = TICINO_PHARMACIES.find((pharmacy) => pharmacy.city === 'Airolo');
    expect(TICINO_PHARMACIES.filter((pharmacy) => pharmacy.city === 'Airolo')).toHaveLength(1);
    expect(airoloPharmacy).toBeDefined();
    const { container } = render(<PharmacyDirectory page={{ kind: 'city', citySlug: 'airolo', locale }} />);
    const enrichment = container.querySelector('[data-single-pharmacy-city-enrichment="true"]');

    expect(enrichment).toBeInTheDocument();
    const distanceSelector = hasValidPharmacyCoordinates(airoloPharmacy!)
      ? '[data-distance-km]'
      : '[data-distance-unavailable="coordinates"]';
    expect(enrichment?.querySelector(distanceSelector)).toBeInTheDocument();
    expect(enrichment?.textContent).toContain(airoloPharmacy!.name);
    expect(enrichment?.querySelector('[data-city-duty-verified="true"], [data-city-duty-available="false"]')).toBeInTheDocument();
  });

  it('does not calculate a distance for a singleton locality without published coordinates', () => {
    const arbedoPharmacy = TICINO_PHARMACIES.find((pharmacy) => pharmacy.city === 'Arbedo');
    expect(arbedoPharmacy).toBeDefined();
    const { container } = render(<PharmacyDirectory page={{ kind: 'city', citySlug: 'arbedo', locale: 'it' }} />);
    const enrichment = container.querySelector('[data-single-pharmacy-city-enrichment="true"]');

    expect(enrichment).toHaveAttribute('data-pharmacy-id', arbedoPharmacy!.id);
    expect(enrichment?.querySelector('[data-distance-unavailable="coordinates"]')).toBeInTheDocument();
    expect(enrichment?.querySelector('[data-distance-km]')).toBeNull();
  });

  it('shows the fail-closed coverage matrix when the dataset has no active interval', () => {
    vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00.000Z') });
    const { container } = render(<PharmacyDirectory page={{ kind: 'duty-hub', locale: 'it' }} />);
    const matrix = container.querySelector('[data-coverage-matrix="true"]');

    expect(matrix).toHaveAttribute('data-release-ready', 'false');
    expect(screen.getByText(/Turni non mostrati:/)).toBeInTheDocument();
    // cron-count-ok: le cinque regioni ticinesi sono DUTY_WEEK_REGIONS, costante del codice.
    expect(matrix?.querySelectorAll('[data-coverage-kind="ticino-region"]')).toHaveLength(5);
    expect(matrix?.querySelectorAll('[data-coverage-kind="ticino-region"] [data-duty-id]')).toHaveLength(0);
    expect(matrix?.querySelectorAll('[data-coverage-kind="ticino-region"] time')).toHaveLength(0);
    // cron-count-ok: i 26 cantoni meno il Ticino (SOURCE_ONLY_CANTONS), costante del codice.
    expect(matrix?.querySelectorAll('[data-coverage-kind="source-only-canton"]')).toHaveLength(25);
    expect(container.textContent).toContain('Verifica sempre telefonicamente con la farmacia prima di recarti sul posto: orari e turni possono cambiare.');
  });

  it('keeps OpenStreetMap and Google Maps links visible after SPA hydration', () => {
    const pharmacy = ITALY_BORDER_PHARMACIES.find((candidate) => candidate.id === 'it-msal-3907');
    expect(pharmacy).toBeDefined();

    render(<PharmacyDirectory page={{
      kind: 'pharmacy',
      country: 'IT',
      areaSlug: 'varese',
      citySlug: 'casciago',
      pharmacySlug: pharmacy!.slug,
      locale: 'it',
    }} />);

    expect(screen.getByRole('link', { name: 'Apri in OpenStreetMap' })).toHaveAttribute('href', expect.stringContaining('openstreetmap.org'));
    expect(screen.getByRole('link', { name: 'Google Maps' })).toHaveAttribute('href', expect.stringContaining('google.com/maps/search/?api=1'));
    expect(screen.getByRole('heading', { name: 'Domande frequenti' })).toBeInTheDocument();
    expect(screen.getByText(`Dove si trova ${pharmacy!.name}?`)).toBeInTheDocument();
  });

  it('emits a measured completion and marks reviewed next actions on a fresh duty surface', () => {
    const now = oneMinuteAfterRelease(ticinoDutiesJson);
    vi.useFakeTimers({ now });
    // Whether the Ticino release is ready is in the snapshot the pharmacy cron
    // rewrites several times a day: the expectation follows the model, not
    // today's data, as for the Italian week below (#9743).
    const model = buildDutyCoverageMatrix({ locale: 'it', now });
    const measured = model.releaseReady && model.regions.some((region) => region.duties.length > 0);
    const completed = { kind: 'completed', surface: 'pharmacy', id: 'duty_lookup' };
    const events: unknown[] = [];
    const onBridge = (event: Event) => events.push((event as CustomEvent<unknown>).detail);
    window.addEventListener(DECISION_MOMENT_BRIDGE_EVENT, onBridge);

    const { container } = render(<PharmacyDirectory page={{ kind: 'duty-hub', locale: 'it' }} />);
    const matrix = container.querySelector('[data-coverage-matrix="true"]');

    expect(matrix).toHaveAttribute('data-release-ready', String(model.releaseReady));
    if (measured) {
      expect(matrix).toHaveAttribute(DECISION_MOMENT_COMPLETED_ATTRIBUTE, 'true');
      expect(matrix).toHaveAttribute(DECISION_MOMENT_ID_ATTRIBUTE, 'duty_lookup');
      expect(matrix?.querySelector(`[${DECISION_MOMENT_NEXT_ACTION_ATTRIBUTE}="open_pharmacy"]`)).toBeInTheDocument();
      expect(events).toContainEqual(completed);
    } else {
      expect(matrix).not.toHaveAttribute(DECISION_MOMENT_COMPLETED_ATTRIBUTE);
      expect(events).not.toContainEqual(completed);
    }

    window.removeEventListener(DECISION_MOMENT_BRIDGE_EVENT, onBridge);
  });

  it.each(locales)('keeps the canonical Italian duty hub on the coverage SPA route (%s)', (locale) => {
    const canonicalPath = buildPharmacyPath({ kind: 'duty-hub', country: 'IT', locale }, locale);
    const parsed = parsePharmacyRoute(canonicalPath);

    expect(parsed).toEqual({ kind: 'italy-duty-hub', country: 'IT', locale });
    const { container } = render(<PharmacyDirectory page={parsed!} />);
    expect(container.querySelector('[data-italy-duty-coverage="true"]')).toBeInTheDocument();
    expect(container.querySelector('[data-italy-duty-week="true"]')).toBeNull();
  });

  it('keeps duty-city pages city-scoped with the legacy card fallback', () => {
    vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00.000Z') });
    const city = TICINO_CITIES[0];
    const { container } = render(<PharmacyDirectory page={{ kind: 'duty-city', locale: 'it', citySlug: city.slug }} />);

    expect(screen.getByText('Nessun turno verificato per questa città o area nel dataset corrente.')).toBeInTheDocument();
    expect(container.querySelector('[data-coverage-matrix="true"]')).toBeNull();
    expect(container.querySelectorAll('article')).toHaveLength(0);
    expect(container.textContent).toContain('Verifica sempre telefonicamente con la farmacia prima di recarti sul posto: orari e turni possono cambiare.');
  });

  it.each(locales)('routes the Italian duty hub and week to a fail-closed country UI (%s)', (locale) => {
    const now = oneMinuteAfterRelease(italyDutiesJson);
    vi.useFakeTimers({ now });
    const fetchWeekStart = currentItalyDutyWeekStart(now);
    const weekStart = firstItalianDutyWeekFromFetch(italyDutiesJson);
    expect(weekStart).toBeTruthy();
    if (!weekStart) throw new Error('Italian duty release contains no verified week after its fetch week');
    const fetchWeekModel = buildItalyDutyWeekModel({ now, weekStart: fetchWeekStart });
    const weekModel = buildItalyDutyWeekModel({ now, weekStart });
    const expectedFetchRows = fetchWeekModel.provinces.flatMap((province) => province.duties).length;
    const expectedWeekRows = weekModel.provinces.flatMap((province) => province.duties).length;
    const expectedFetchExternalLinks = expectedFetchRows + fetchWeekModel.provinces.filter((province) => !province.publishable && province.sourceUrl).length;
    const expectedWeekExternalLinks = weekModel.provinces.filter((province) => province.sourceUrl).length + expectedWeekRows;
    expect(expectedWeekRows).toBeGreaterThan(0);
    // Quali province escono pubblicate, e quindi se la settimana e'
    // indicizzabile, lo decide lo snapshot che il cron farmacie riscrive (VB e'
    // `best-effort`): l'attesa segue il modello, non il dato di oggi (#9743).
    const publishedFetchProvinces = fetchWeekModel.provinces.filter((province) => province.publishable);
    const sourceOnlyFetchProvinces = fetchWeekModel.provinces.filter((province) => !province.publishable);
    expect(publishedFetchProvinces.length).toBeGreaterThan(0);
    const hub = render(<PharmacyDirectory page={{ kind: 'italy-duty-hub', country: 'IT', locale }} />);
    const hubRoot = hub.container.querySelector('[data-italy-duty-coverage="true"]');
    expect(hubRoot).toHaveAttribute('data-italy-duty-coverage', 'true');
    expect(hubRoot).toHaveAttribute('data-italy-release-state', 'fresh');
    expect(hubRoot).toHaveAttribute('data-italy-publishable', 'true');
    expect(hubRoot).toHaveAttribute('data-italy-indexable', String(fetchWeekModel.indexable));
    // cron-count-ok: le tre province ITALY_DUTY_PROVINCES, costante del codice.
    expect(hubRoot?.querySelectorAll('[data-coverage-kind="italy-province"]')).toHaveLength(3);
    expect(hubRoot?.querySelectorAll('[data-duty-country="IT"]')).toHaveLength(expectedFetchRows);
    if (expectedFetchRows > 0) {
      expect(hubRoot?.querySelectorAll('time').length).toBeGreaterThan(0);
    } else {
      // La UI resta esplicita e non inventa intervalli, date o timestamp
      // operativi quando il modello della settimana del fetch è vuoto.
      expect(hubRoot?.querySelectorAll('time')).toHaveLength(0);
      expect(screen.getAllByText(noItalianDutyInterval[locale]))
        .toHaveLength(fetchWeekModel.provinces.filter((province) => !hasPublishedItalyDutyIntervals(province)).length);
    }
    expect(hubRoot?.querySelectorAll('[data-coverage-kind="italy-province"][data-italy-duty-published]')).toHaveLength(publishedFetchProvinces.length);
    for (const province of sourceOnlyFetchProvinces) {
      expect(hubRoot?.querySelector(`[data-source-only-province="${province.code}"]`)).toBeInTheDocument();
      expect(hubRoot?.querySelectorAll(`[data-source-only-province="${province.code}"] [data-duty-country="IT"]`)).toHaveLength(0);
    }
    expect(hubRoot?.querySelectorAll('a[href^="https://"]')).toHaveLength(expectedFetchExternalLinks);

    cleanup();
    const week = render(<PharmacyDirectory page={{ kind: 'italy-duty-week', country: 'IT', locale, weekStart }} />);
    const weekRoot = week.container.querySelector('[data-italy-duty-week="true"]');
    expect(weekRoot).toHaveAttribute('data-italy-release-state', 'fresh');
    expect(weekRoot).toHaveAttribute('data-italy-publishable', 'true');
    expect(weekRoot).toHaveAttribute('data-italy-indexable', String(weekModel.indexable));
    // cron-count-ok: le tre province ITALY_DUTY_PROVINCES, costante del codice.
    expect(weekRoot?.querySelectorAll('[data-italy-duty-province]')).toHaveLength(3);
    expect(weekRoot?.querySelectorAll('[data-duty-country="IT"]')).toHaveLength(expectedWeekRows);
    expect(weekRoot?.querySelectorAll('time').length).toBeGreaterThan(0);
    expect(weekRoot?.querySelectorAll('[data-italy-duty-published]')).toHaveLength(weekModel.provinces.filter((province) => province.publishable).length);
    for (const province of weekModel.provinces.filter((candidate) => !candidate.publishable)) {
      expect(weekRoot?.querySelector(`[data-italy-duty-province="${province.code}"][data-italy-duty-published]`)).toBeNull();
    }
    expect(weekRoot?.querySelectorAll('a[href^="https://"]')).toHaveLength(expectedWeekExternalLinks);
  });

  it.each(locales)('covers empty and populated Italian hub weeks from the real calendar (%s)', (locale) => {
    vi.useFakeTimers();
    for (const scenario of italyHubCalendarCases) {
      vi.setSystemTime(scenario.now);
      const now = new Date();
      // Le righe restano quelle del dataset reale; si ribasano solo i metadati
      // del release per non confondere il ramo calendario con la scadenza a 72h.
      const snapshots = freshItalianSnapshotsAt(now);
      const model = buildItalyDutyWeekModel({
        now,
        weekStart: currentItalyDutyWeekStart(now),
        duties: snapshots.duties,
        status: snapshots.status,
      });
      const expectedRows = model.provinces.flatMap((province) => province.duties).length;
      if (scenario.kind === 'empty') expect(expectedRows).toBe(0);
      else expect(expectedRows).toBeGreaterThan(0);

      const { container } = render(<PharmacyItalyDutyCoverageMatrix locale={locale} duties={snapshots.duties} status={snapshots.status} />);
      const hubRoot = container.querySelector('[data-italy-duty-coverage="true"]');
      expect(hubRoot?.querySelectorAll('[data-duty-country="IT"]')).toHaveLength(expectedRows);
      expect(hubRoot?.querySelectorAll('a[href^="https://"]')).toHaveLength(
        expectedRows + model.provinces.filter((province) => !province.publishable && province.sourceUrl).length,
      );
      if (expectedRows > 0) {
        expect(hubRoot?.querySelectorAll('time').length).toBeGreaterThan(0);
      } else {
        expect(hubRoot?.querySelectorAll('time')).toHaveLength(0);
        expect(screen.getAllByText(noItalianDutyInterval[locale]))
          .toHaveLength(model.provinces.filter((province) => !hasPublishedItalyDutyIntervals(province)).length);
      }
      cleanup();
    }
  });

  it.each(locales)('says «no interval» for every province of an empty week, the source-only one included (%s)', (locale) => {
    // VCO is best-effort: some days its release is missing while Como and
    // Varese are published. The scenario is built here, not left to the day's data.
    const now = italyHubCalendarCases[0].now;
    vi.useFakeTimers({ now });
    const snapshots = freshItalianSnapshotsAt(now, { unavailableProvince: 'VB' });
    const model = buildItalyDutyWeekModel({ now, duties: snapshots.duties, status: snapshots.status });
    expect(model.publishable).toBe(true);
    expect(model.provinces.filter((province) => !province.publishable).map((province) => province.code)).toEqual(['VB']);
    expect(model.provinces.flatMap((province) => province.duties)).toHaveLength(0);

    const { container } = render(<PharmacyItalyDutyCoverageMatrix locale={locale} duties={snapshots.duties} status={snapshots.status} />);
    for (const province of model.provinces) {
      const card = container.querySelector<HTMLElement>(`[data-province-code="${province.code}"]`);
      expect(within(card!).getByText(noItalianDutyInterval[locale])).toBeInTheDocument();
    }
    expect(container.querySelectorAll('[data-source-only-province="VB"]')).toHaveLength(1);
  });

  it.each(locales)('routes the generic Italian duty aliases to the standalone coverage matrix (%s)', (locale) => {
    const now = oneMinuteAfterRelease(italyDutiesJson);
    vi.useFakeTimers({ now });
    const italyModel = buildItalyDutyWeekModel({ now, weekStart: currentItalyDutyWeekStart(now) });
    const expectedRows = italyModel.provinces.flatMap((province) => province.duties).length;
    const { container } = render(<PharmacyDirectory page={{ kind: 'duty-hub', country: 'IT', locale }} />);
    const matrix = container.querySelector('[data-italy-duty-coverage="true"]');

    expect(matrix).toHaveAttribute('data-release-ready', 'true');
    expect(matrix).toHaveAttribute('data-week-ready', String(italyModel.indexable));
    // cron-count-ok: le tre province ITALY_DUTY_PROVINCES, costante del codice.
    expect(matrix?.querySelectorAll('[data-coverage-kind="italy-province"]')).toHaveLength(3);
    expect(matrix?.querySelectorAll('[data-duty-country="IT"]')).toHaveLength(expectedRows);
    for (const province of italyModel.provinces.filter((candidate) => !candidate.publishable)) {
      expect(matrix?.querySelectorAll(`[data-source-only-province="${province.code}"]`)).toHaveLength(1);
      expect(matrix?.querySelectorAll(`[data-source-only-province="${province.code}"] [data-duty-id]`)).toHaveLength(0);
    }
    const weekSegment = locale === 'it' ? 'settimana' : locale === 'en' ? 'week' : locale === 'de' ? 'woche' : 'semaine';
    expect(matrix?.querySelector(`a[href*="/${weekSegment}/"]`)).toHaveAttribute('href', expect.stringContaining(currentItalyDutyWeekStart(now)));
  });
});
