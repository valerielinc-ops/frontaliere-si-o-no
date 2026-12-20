/**
 * Inventario snello in memoria (perf-plan PR 3).
 *
 * La proiezione scarta campi grandi dei crawler e sposta `descriptionByLocale`
 * (il 70% di una riga) fuori dall'heap. Cio' e' lecito solo se il percorso del
 * sender non legge mai i campi scartati e se tutto il resto si comporta come
 * prima. Questo file lo dimostra:
 *
 *   - PARITA' con la vecchia `loadJobs()` (copiata qui alla lettera): stesso
 *     inventario, stesso indice geografico, stessi conteggi;
 *   - TRACCIA: un Proxy registra ogni campo che il sender, il matching, il
 *     ranking, il live-link, il manifest e l'email leggono davvero, e nessun
 *     campo scartato compare fra le letture;
 *   - PIANO IDENTICO: `planAlertMatch` su righe intere e su righe snelle, con
 *     ricerche che leggono `descriptionByLocale` dal getter fuori heap.
 */
import { describe, expect, it } from 'vitest';
import {
  INVENTORY_DROPPED_FIELDS,
  buildAlertInventory,
  projectJobForAlerts,
} from '../scripts/lib/job-alert-inventory.mjs';
import {
  DEFAULT_JOB_ALERT_PLAN_BATCH_SIZE,
  STATIC_CITY_CANTON_FLOOR,
  buildAlertEmail,
  createJobLivenessPrefetcher,
  jobPageUrl,
  planAlertMatch,
  rankLiveJobsForEmail,
  resolveJobAlertPlanBatchSize,
  runJobAlertMatcherHealth,
} from '../scripts/send-job-alerts.mjs';
import { createJobFeatureCache, createJobFeatureStore } from '../services/jobAlertMatching.mjs';
import { createJobAlertCandidateSelector, jobInventoryTimestampMs } from '../scripts/lib/job-alert-newness.mjs';
import { buildRankingJobsManifest } from '../functions/src/lib/jobEmailRankingStore.js';
import { rankEmailJobs, stableJobId } from '../functions/src/lib/jobEmailRanking.js';
import { jobDedupKey } from '../scripts/lib/alert-sent-jobs.mjs';
import { comparePlanOutcomes, createJobAlertCandidateIndex } from '../scripts/lib/job-alert-candidate-index.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-10T05:00:00Z');
const MATCH_WINDOW_MS = DAY;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function jobSlug(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('slug' in value)) return null;
  const slug = value.slug;
  return typeof slug === 'string' ? slug : null;
}

function row(i: number, overrides: Record<string, unknown> = {}) {
  const long = (lang: string) => `Descrizione ${lang} ${i}. Cerchiamo infermiere e cuoco. ${'Testo lungo. '.repeat(40)}`;
  return {
    id: `inv-${i}`,
    slug: `ruolo-${i}`,
    slugByLocale: { it: `ruolo-${i}`, de: `rolle-${i}`, fr: `role-${i}`, en: `role-en-${i}` },
    title: i % 2 ? 'Infermiere diplomato' : 'Software Engineer',
    titleByLocale: { de: i % 2 ? 'Pflegefachperson' : 'Softwareentwickler', en: i % 2 ? 'Nurse' : 'Software Engineer' },
    description: long('it'),
    descriptionByLocale: { it: long('it'), de: `${long('de')} speziellerbegriff${i}`, fr: long('fr'), en: `${long('en')} specialtoken${i}` },
    company: i % 3 ? 'EOC' : 'Coop Ticino',
    companyKey: i % 3 ? 'eoc' : 'coop-ticino',
    category: i % 2 ? 'sanità' : 'informatica',
    sector: i % 2 ? 'healthcare' : 'it',
    location: i % 4 ? 'Lugano' : 'Zürich',
    canton: i % 4 ? 'TI' : 'ZH',
    addressLocality: 'Lugano',
    addressRegion: 'Ticino',
    contract: 'full-time',
    url: `https://example.test/jobs/${i}`,
    firstSeenAt: iso(-2 * DAY),
    crawledAt: iso(-0.4 * DAY),
    // Campi dei crawler che il sender non deve leggere.
    previousSlugs: ['old-a', 'old-b'],
    previousSlugsByLocale: { it: ['old-a'], de: ['old-b'] },
    requirements: ['Diploma', 'Esperienza'],
    requirementsByLocale: { it: ['Diploma'], de: ['Diplom'] },
    applyUrl: `https://example.test/apply/${i}`,
    _migrosBenefits: 'x'.repeat(200),
    _migrosResponsibilities: 'y'.repeat(200),
    baseSalary: { value: { minValue: 80000, maxValue: 95000, unitText: 'YEAR' } },
    salaryMin: 80000,
    salaryMax: 95000,
    ...overrides,
  };
}

const ROWS = [
  ...Array.from({ length: 60 }, (_, i) => row(i)),
  row(900, { crawledAt: iso(-30 * DAY), firstSeenAt: iso(-60 * DAY) }), // vecchia: nell'inventario, fuori dalla finestra del log
  row(901, { crawledAt: undefined, postedDate: undefined, firstSeenAt: undefined }), // senza timestamp: quarantena
  row(902, { crawledAt: iso(+3 * DAY) }), // futura: quarantena
];

// ── la vecchia loadJobs(), alla lettera (prima della PR 3) ────────────────
function legacyLoadJobs(jobs: any[], now: number, windowMs: number) {
  const cutoff = now - windowMs;
  const inventory: any[] = [];
  const locationIndex = new Map();
  const cityToCanton = new Map(Object.entries(STATIC_CITY_CANTON_FLOOR));
  for (const j of jobs) {
    const geo = [j.location || j.addressLocality || '', j.canton || ''].filter(Boolean);
    const company = j.company || '';
    if (geo.length > 0 || company) {
      const meta = { geo, company };
      for (const key of [j.slug, ...Object.values(j.slugByLocale || {}), j.id]) {
        if (key) locationIndex.set(String(key).toLowerCase(), meta);
      }
    }
    const canton = String(j.canton || '').toLowerCase();
    if (canton) {
      for (const city of [j.location, j.addressLocality]) {
        const c = String(city || '').toLowerCase().trim();
        if (c && !cityToCanton.has(c)) cityToCanton.set(c, canton);
      }
    }
    const inventoryAt = jobInventoryTimestampMs(j);
    if (inventoryAt > 0 && inventoryAt <= now) inventory.push(j);
  }
  const recent = inventory.filter((job) => jobInventoryTimestampMs(job) >= cutoff);
  return { inventory, recent, locationIndex, cityToCanton };
}

describe('proiezione di una riga', () => {
  it('scarta solo i campi elencati e tiene tutto il resto, invariato', () => {
    const original = row(1);
    const projected: any = projectJobForAlerts(original);
    for (const field of INVENTORY_DROPPED_FIELDS) expect(Object.keys(projected)).not.toContain(field);
    for (const [key, value] of Object.entries(original)) {
      if ((INVENTORY_DROPPED_FIELDS as readonly string[]).includes(key) || key === 'descriptionByLocale') continue;
      expect(projected[key], key).toEqual(value);
    }
    // Un campo nuovo del dataset non viene perso in silenzio.
    expect(projectJobForAlerts({ ...original, brandNewField: 'keep me' } as any)).toHaveProperty('brandNewField', 'keep me');
    // L'originale non e' toccato.
    expect(original.previousSlugs).toEqual(['old-a', 'old-b']);
  });

  it('descriptionByLocale esce dall heap ma si legge uguale, solo su richiesta e non si copia con lo spread', () => {
    const original = row(2);
    const projected: any = projectJobForAlerts(original);
    expect(Object.keys(projected)).not.toContain('descriptionByLocale');
    expect(projected.descriptionByLocale).toEqual(original.descriptionByLocale);
    expect(projected.descriptionByLocale?.de).toBe(original.descriptionByLocale.de);
    expect({ ...projected }).not.toHaveProperty('descriptionByLocale');
    // Righe senza la mappa restano senza.
    expect((projectJobForAlerts(row(3, { descriptionByLocale: undefined })) as any).descriptionByLocale).toBeUndefined();
    expect((projectJobForAlerts(row(4, { descriptionByLocale: {} })) as any).descriptionByLocale).toBeUndefined();
  });

  it('con offHeapLocaleDescriptions spento tiene la mappa dov era', () => {
    const projected: any = projectJobForAlerts(row(5), { offHeapLocaleDescriptions: false });
    expect(Object.keys(projected)).toContain('descriptionByLocale');
  });
});

describe('inventario snello contro la vecchia loadJobs()', () => {
  const legacy = legacyLoadJobs(ROWS, NOW, MATCH_WINDOW_MS);
  const lean = buildAlertInventory(ROWS, {
    nowMs: NOW,
    windowMs: MATCH_WINDOW_MS,
    cityCantonFloor: STATIC_CITY_CANTON_FLOOR,
    isFresh: (job: any) => String(job.firstSeenAt || '') >= iso(-2 * DAY),
  });

  it('stesse righe, nello stesso ordine, stessa quarantena', () => {
    expect(lean.inventory.map((job: any) => job.id)).toEqual(legacy.inventory.map((job: any) => job.id));
    expect(lean.inventory.map((job: any) => job.id)).not.toContain('inv-901');
    expect(lean.inventory.map((job: any) => job.id)).not.toContain('inv-902');
  });

  it('stesso conteggio delle righe recenti, che ora e un numero e non un secondo array', () => {
    expect(lean.recentCount).toBe(legacy.recent.length);
    expect(lean).not.toHaveProperty('recent');
    expect(lean.freshCount).toBeGreaterThan(0);
  });

  it('mantiene l indice slug storico e risolve cityToCanton dagli annunci live', () => {
    expect([...lean.locationIndex.entries()]).toEqual([...legacy.locationIndex.entries()]);
    expect(lean.cityToCanton.get('lugano')).toBe('ti');
    expect(lean.cityToCanton.get('zürich')).toBe('zh');
    // L'indice tiene {geo, company}, mai la riga intera.
    for (const meta of lean.locationIndex.values()) expect(Object.keys(meta).sort()).toEqual(['company', 'geo']);
  });

  it('does not let an expired-only city seed a canton ahead of live alert offers', () => {
    const expiredCityRow = row(1003, {
      id: 'expired-city-seed',
      location: 'Shared City',
      addressLocality: 'Shared City',
      canton: 'ZH',
      expired: true,
    });
    const expiredOnlyCityRow = row(1004, {
      id: 'expired-only-city',
      location: 'Historical City',
      addressLocality: 'Historical City',
      canton: 'FR',
      expiredAt: iso(-DAY),
    });
    const liveCityRow = row(1005, {
      id: 'live-city-offer',
      location: 'Shared City',
      addressLocality: 'Shared City',
      canton: 'TI',
    });

    const loaded = buildAlertInventory([expiredCityRow, expiredOnlyCityRow, liveCityRow], {
      nowMs: NOW,
      windowMs: MATCH_WINDOW_MS,
      cityCantonFloor: {},
      lean: false,
    });

    expect(loaded.inventory).toEqual([
      expect.objectContaining({ id: 'live-city-offer' }),
    ]);
    expect(loaded.cityToCanton.get('shared city')).toBe('ti');
    expect(loaded.cityToCanton.has('historical city')).toBe(false);
    // Historic slug lookups remain available to the liveness prefetcher.
    expect(loaded.locationIndex.has(expiredCityRow.slug.toLowerCase())).toBe(true);
  });

  it('leaves a live locality unresolved when it claims two cantons, regardless of input order', () => {
    const buchsSg = row(1011, {
      id: 'buchs-sg-live',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'SG',
    });
    const buchsAg = row(1012, {
      id: 'buchs-ag-live',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'AG',
    });

    for (const jobs of [[buchsSg, buchsAg], [buchsAg, buchsSg]]) {
      const loaded = buildAlertInventory(jobs, {
        nowMs: NOW,
        windowMs: MATCH_WINDOW_MS,
        cityCantonFloor: {},
        lean: false,
      });

      expect(loaded.inventory).toHaveLength(2);
      expect(loaded.cityToCanton.has('buchs')).toBe(false);
    }
  });

  it('treats a live missing or invalid canton as an ownership ambiguity in either order', () => {
    const buchsSg = row(1023, {
      id: 'buchs-sg-owned',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'SG',
    });
    const buchsUnknown = row(1024, {
      id: 'buchs-unknown-canton',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'xx',
    });
    const buchsMissing = row(1025, {
      id: 'buchs-missing-canton',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: undefined,
    });

    for (const jobs of [
      [buchsSg, buchsUnknown],
      [buchsUnknown, buchsSg],
      [buchsSg, buchsMissing],
      [buchsMissing, buchsSg],
    ]) {
      const loaded = buildAlertInventory(jobs, {
        nowMs: NOW,
        windowMs: MATCH_WINDOW_MS,
        cityCantonFloor: {},
        lean: false,
      });

      expect(loaded.inventory).toHaveLength(2);
      expect(loaded.cityToCanton.has('buchs')).toBe(false);
    }
  });

  it('indexes only canonical canton codes and normalizes valid codes', () => {
    const malformedCanton = row(1021, {
      id: 'malformed-canton-live',
      location: 'Unknown Canton City',
      addressLocality: 'Unknown Canton City',
      canton: 'xx',
    });
    const normalizedCanton = row(1022, {
      id: 'normalized-canton-live',
      location: 'Normalized Canton City',
      addressLocality: 'Normalized Canton City',
      canton: ' TI ',
    });

    const loaded = buildAlertInventory([malformedCanton, normalizedCanton], {
      nowMs: NOW,
      windowMs: MATCH_WINDOW_MS,
      cityCantonFloor: { 'Static Unknown City': 'xx', 'Static Known City': ' TI ' },
      lean: false,
    });

    expect(loaded.cityToCanton.has('unknown canton city')).toBe(false);
    expect(loaded.cityToCanton.has('static unknown city')).toBe(false);
    expect(loaded.cityToCanton.get('normalized canton city')).toBe('ti');
    expect(loaded.cityToCanton.get('static known city')).toBe('ti');
  });

  it('keeps an authoritative static locality mapping despite malformed or conflicting live claims', () => {
    const buchsSg = row(1013, {
      id: 'buchs-static-sg-live',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'SG',
    });
    const buchsAg = row(1014, {
      id: 'buchs-static-ag-live',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'AG',
    });
    const buchsUnknown = row(1015, {
      id: 'buchs-static-unknown-live',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'xx',
    });

    const loaded = buildAlertInventory([buchsAg, buchsUnknown, buchsSg], {
      nowMs: NOW,
      windowMs: MATCH_WINDOW_MS,
      cityCantonFloor: { Buchs: 'SG' },
      lean: false,
    });

    expect(loaded.cityToCanton.get('buchs')).toBe('sg');
  });

  it('leaves conflicting normalized static floor claims ambiguous in either key order', () => {
    const liveBuchs = row(1016, {
      id: 'buchs-live-single-canton',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'SG',
    });
    const floors = [
      { Buchs: 'SG', ' buchs ': 'AG' },
      { ' buchs ': 'AG', Buchs: 'SG' },
    ];

    for (const cityCantonFloor of floors) {
      const loaded = buildAlertInventory([liveBuchs], {
        nowMs: NOW,
        windowMs: MATCH_WINDOW_MS,
        cityCantonFloor,
        lean: false,
      });

      expect(loaded.cityToCanton.has('buchs')).toBe(false);
    }
  });

  it('does not fill a declared but invalid static floor from a live row', () => {
    const liveBuchs = row(1017, {
      id: 'buchs-live-static-unknown',
      location: 'Buchs',
      addressLocality: 'Buchs',
      canton: 'SG',
    });

    const loaded = buildAlertInventory([liveBuchs], {
      nowMs: NOW,
      windowMs: MATCH_WINDOW_MS,
      cityCantonFloor: { Buchs: 'xx' },
      lean: false,
    });

    expect(loaded.cityToCanton.has('buchs')).toBe(false);
  });

  it('con lean=false restituisce le righe originali', () => {
    const full = buildAlertInventory(ROWS, { nowMs: NOW, windowMs: MATCH_WINDOW_MS, cityCantonFloor: STATIC_CITY_CANTON_FLOOR, lean: false });
    expect(full.inventory[0]).toBe(ROWS[0]);
  });

  it('con un input che non e un array restituisce un inventario vuoto', () => {
    expect(buildAlertInventory(null as any, { nowMs: NOW, windowMs: MATCH_WINDOW_MS }).inventory).toEqual([]);
  });

  it('il sender email riceve una sola route live per ID stabile e mantiene i segnali geografici storici', () => {
    const olderDuplicate = row(1001, {
      id: 'job-alert-stable-duplicate',
      slug: 'older-job-alert-route',
      firstSeenAt: iso(-2 * DAY),
    });
    const expired = row(1002, {
      id: 'job-alert-expired',
      slug: 'expired-job-alert-route',
      expiredAt: iso(-DAY),
    });
    const closedDuplicate = {
      ...olderDuplicate,
      slug: 'closed-job-alert-route',
      status: 'closed',
      firstSeenAt: iso(-0.5 * DAY),
    };
    const newestDuplicate = {
      ...olderDuplicate,
      slug: 'current-job-alert-route',
      firstSeenAt: iso(-DAY),
    };
    const loaded = buildAlertInventory([olderDuplicate, expired, closedDuplicate, newestDuplicate], {
      nowMs: NOW,
      windowMs: MATCH_WINDOW_MS,
      cityCantonFloor: STATIC_CITY_CANTON_FLOOR,
      lean: false,
    });

    expect(loaded.inventory.map(jobSlug)).toEqual(['current-job-alert-route']);
    expect(loaded.locationIndex.has('expired-job-alert-route')).toBe(true);
    const selected = createJobAlertCandidateSelector(loaded.inventory, { nowMs: NOW })({
      recipientLastSentAt: new Date(NOW - DAY),
      alertCreatedAt: 0,
      initialLookbackMs: DAY,
    }).jobs;
    const plan = planAlertMatch({
      id: 'alert-job-inventory-test',
      email: 'job-inventory@example.test',
      locale: 'it',
      keywords: ['infermiere'],
    }, {
      behaviorProfiles: new Map(),
      lastClickedUrlByEmail: new Map(),
      locationIndex: loaded.locationIndex,
      cityToCanton: loaded.cityToCanton,
      subscriberProfiles: new Map(),
      recentJobs: selected,
      now: NOW,
      allowDiscovery: false,
    });

    expect(plan.matched.map(jobSlug)).toEqual(['current-job-alert-route']);
  });
});

describe('piano di matching identico su righe intere e snelle', () => {
  const leanInventory = buildAlertInventory(ROWS, { nowMs: NOW, windowMs: MATCH_WINDOW_MS, cityCantonFloor: STATIC_CITY_CANTON_FLOOR }).inventory;
  const fullInventory = buildAlertInventory(ROWS, { nowMs: NOW, windowMs: MATCH_WINDOW_MS, cityCantonFloor: STATIC_CITY_CANTON_FLOOR, lean: false }).inventory;
  const alerts: any[] = [
    { id: 'kw', email: 'a@example.test', locale: 'it', keywords: ['infermiere'] },
    { id: 'kw-de', email: 'b@example.test', locale: 'de', keywords: ['pflegefachperson'], cantonFilter: ['TI'] },
    // La ricerca legge descriptionByLocale[locale]: il token esiste solo nella descrizione tedesca/inglese.
    { id: 'search-de', email: 'c@example.test', locale: 'de', backfilled_from: 'newsletter_subscribers:x', keywords: ['speziellerbegriff7'] },
    { id: 'search-en', email: 'd@example.test', locale: 'en', backfilled_from: 'newsletter_subscribers:x', keywords: ['specialtoken11'] },
    { id: 'geo', email: 'e@example.test', locale: 'fr', locations: ['Lugano'] },
    { id: 'soft', email: 'f@example.test', locale: 'it', sourceJobTitle: 'Software Engineer' },
  ];
  const subscribers = new Map([
    ['c@example.test', { job_search_query: 'speziellerbegriff7' }],
    ['d@example.test', { job_search_query: 'specialtoken11' }],
  ]);

  it('stesso esito per ogni alert, con la finestra legacy e con l indice', () => {
    const cursorMs = NOW - 2 * DAY;
    const selector = (inventory: any[]) => createJobAlertCandidateSelector(inventory, { nowMs: NOW })({
      recipientLastSentAt: new Date(cursorMs), alertCreatedAt: 0, initialLookbackMs: DAY,
    }).jobs;
    const run = (inventory: any[], useIndex: boolean) => alerts.map((alert) => {
      const context: any = {
        behaviorProfiles: new Map(), lastClickedUrlByEmail: new Map(), locationIndex: new Map(), cityToCanton: new Map(),
        subscriberProfiles: subscribers, now: NOW, featureCache: createJobFeatureCache(createJobFeatureStore()), compactMatches: true, allowDiscovery: false,
      };
      return useIndex
        ? planAlertMatch(alert, { ...context, candidateIndex: createJobAlertCandidateIndex(inventory, { nowMs: NOW }), candidateCursorMs: cursorMs })
        : planAlertMatch(alert, { ...context, recentJobs: selector(inventory) });
    });
    const reference = run(fullInventory, false);
    for (const plans of [run(leanInventory, false), run(leanInventory, true), run(fullInventory, true)]) {
      plans.forEach((plan: any, i: number) => {
        expect(comparePlanOutcomes(reference[i], plan), alerts[i].id).toEqual({ equal: true });
      });
    }
    // Le ricerche trovano davvero qualcosa leggendo la mappa per locale: il confronto non e vuoto.
    expect(reference[2].matched.length).toBeGreaterThan(0);
    expect(reference[3].matched.length).toBeGreaterThan(0);
    expect(reference[2].matched.map((job: any) => job.id)).toEqual(['inv-7']);
  });
});

describe('nessun campo scartato e letto dal percorso del sender', () => {
  it('traccia le letture di matching, ranking, live-link, manifest, email e health', async () => {
    const reads = new Set<string>();
    // Un `{...riga}` (la copia che fa il percorso non compatto) legge OGNI campo,
    // ma non e' una lettura di significato: la copia non li usa. Per la
    // specifica, lo spread fa [[GetOwnProperty]] e poi [[Get]] sulla stessa chiave;
    // una lettura vera e' un [[Get]] senza il [[GetOwnProperty]] davanti.
    const traced = ROWS.slice(0, 60).map((job: any) => {
      let spreadKey: string | symbol | null = null;
      return new Proxy(job, {
        getOwnPropertyDescriptor(target, key) {
          spreadKey = key;
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
        get(target, key, receiver) {
          if (spreadKey === key) spreadKey = null;
          else if (typeof key === 'string') reads.add(key);
          return Reflect.get(target, key, receiver);
        },
        has(target, key) {
          if (typeof key === 'string') reads.add(key);
          return Reflect.has(target, key);
        },
      });
    });
    const store = createJobFeatureStore();
    const alerts: any[] = [
      { id: 'a1', email: 'a@example.test', locale: 'it', keywords: ['infermiere'], locations: ['Lugano'] },
      { id: 'a2', email: 'b@example.test', locale: 'de', keywords: ['pflegefachperson'] },
      { id: 'a3', email: 'c@example.test', locale: 'en', backfilled_from: 'newsletter_subscribers:x', keywords: ['specialtoken11'] },
      { id: 'a4', email: 'd@example.test', locale: 'fr', sourceJobTitle: 'Software Engineer', sectors: ['it'] },
      { id: 'a5', email: 'e@example.test', locale: 'it', specificCompanyKey: 'eoc' },
    ];
    const subscribers = new Map([['c@example.test', { job_search_query: 'specialtoken11' }]]);
    const liveCache = new Map();
    for (const alert of alerts) {
      for (const compactMatches of [true, false]) {
        const plan = planAlertMatch(alert, {
          behaviorProfiles: new Map(), lastClickedUrlByEmail: new Map(), locationIndex: new Map(), cityToCanton: new Map(),
          subscriberProfiles: subscribers, now: NOW, featureCache: createJobFeatureCache(store), compactMatches,
          recentJobs: traced, allowDiscovery: false,
        } as any);
        const rankingOptions = { variant: 'control', config: { enabled: false }, rankingMetadata: (plan as any).rankingMetadata };
        const ranked = await rankLiveJobsForEmail(plan.matched, alert.locale, liveCache, rankingOptions as any, {
          check: async () => true,
        } as any);
        const top = ranked.length ? ranked : rankEmailJobs(plan.matched, rankingOptions as any);
        if (top.length === 0) continue;
        buildAlertEmail(alert, top, true, { deliveryId: 'jer_x', variant: 'control' }, { variant: 'control', inExperiment: false }, {});
        buildAlertEmail(alert, top, true, null, null, { discoveryMode: true });
        buildRankingJobsManifest(top);
        top.forEach((job: any) => { stableJobId(job); jobDedupKey(job); jobPageUrl(job, alert.locale); });
        const prefetcher = createJobLivenessPrefetcher(new Map(), { check: async () => true } as any);
        prefetcher.enqueue(top, alert.locale);
        await prefetcher.drain();
      }
    }
    runJobAlertMatcherHealth(traced, { now: NOW, planMatch: planAlertMatch } as any);

    const touched = [...INVENTORY_DROPPED_FIELDS].filter((field) => reads.has(field));
    expect(touched, `campi scartati ma letti dal sender: ${touched.join(', ')}`).toEqual([]);
    // La traccia e' significativa: ha letto i campi che servono davvero.
    for (const field of ['title', 'company', 'slugByLocale', 'canton', 'location', 'description', 'firstSeenAt']) {
      expect(reads.has(field), `la traccia non ha toccato ${field}`).toBe(true);
    }
    expect(reads.has('descriptionByLocale')).toBe(true);
  }, 60_000);
});

describe('dimensione del gruppo di pianificazione', () => {
  it('resta 8 senza Remote Config; un valore valido (1-256) la cambia; uno non valido no', () => {
    expect(DEFAULT_JOB_ALERT_PLAN_BATCH_SIZE).toBe(8);
    expect(resolveJobAlertPlanBatchSize({})).toBe(8);
    expect(resolveJobAlertPlanBatchSize({ JOB_ALERT_PLAN_BATCH_SIZE: '32' })).toBe(32);
    expect(resolveJobAlertPlanBatchSize({ JOB_ALERT_PLAN_BATCH_SIZE: ' 64 ' })).toBe(64);
    for (const bad of ['0', '-4', '1000', 'abc', '', '3.5x']) {
      expect(resolveJobAlertPlanBatchSize({ JOB_ALERT_PLAN_BATCH_SIZE: bad }), bad).toBe(8);
    }
  });
});
