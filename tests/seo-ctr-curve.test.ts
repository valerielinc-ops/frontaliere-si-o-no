import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  expectedCtrForPosition,
  ctrGapRatio,
  aggregateFamilyRows,
  rankBelowCurvePagesByLostClicks,
  renderBelowCurvePagesSection,
  belowCurvePagesForState,
  nextCtrMonitorCounter,
  ctrFamilyRecovered,
  ctrMonitorCountedAnchor,
  CTR_MONITOR_MIN_COUNTED_INTERVAL_DAYS,
  BELOW_CURVE_ISSUE_PAGE_LIMIT,
  BELOW_CURVE_STATE_PAGE_LIMIT,
  effectiveTargetCtr,
  discoverUnregisteredFamilies,
  familyPathPrefixes,
  classifyUnregisteredFamilyCandidate,
  loadAutoRegisteredFamilies,
  mergeRegisteredFamilies,
  shadowingManualPrefixes,
  __familyPathsFromSlugLookup,
  AUTO_FAMILIES_PATH,
  SEO_CTR_FAMILIES,
  MIN_IMPRESSIONS_TO_MONITOR,
} from '../scripts/lib/seo-ctr-curve.mjs';
import { CANTON_ARTICLE_SECTION_CORE } from '../packages/articles/engine/shared/cantonArticleSectionCore.generated.mjs';
import { SLUG_TABLES } from '../services/routeSlugs.data';
import {
  CANTON_URL_SLUGS,
  getJobBoardSlugForCanton,
  getAggregatorJobBoardSlug,
} from '../services/jobBoardSlugs';
import {
  FUEL_SECTION_SLUG,
  FUEL_DAILY_LOCALES,
  FUEL_ZONES,
  buildFuelTodayPath,
  buildFuelArchivePath,
  buildFuelStationPath,
  buildFuelItalianCityPath,
  buildFuelItalianStationPath,
} from '../build-plugins/fuelDailyData';

describe('seo-ctr-curve (issue #4300)', () => {
  describe('expectedCtrForPosition', () => {
    it('returns the position-1 CTR for position 1', () => {
      expect(expectedCtrForPosition(1)).toBe(0.316);
    });

    it('returns the tail CTR beyond position 20', () => {
      expect(expectedCtrForPosition(25)).toBe(0.006);
    });

    it('interpolates fractional positions between the integer buckets', () => {
      // bucket 7 = 0.037, bucket 8 = 0.032 → 40% of the way down
      expect(expectedCtrForPosition(7.4)).toBeCloseTo(0.037 + 0.4 * (0.032 - 0.037), 12);
      expect(expectedCtrForPosition(7.4)).toBeLessThan(expectedCtrForPosition(7));
      expect(expectedCtrForPosition(7.4)).toBeGreaterThan(expectedCtrForPosition(8));
    });

    it('keeps the integer buckets on their exact benchmark values', () => {
      expect(expectedCtrForPosition(6)).toBe(0.044);
      expect(expectedCtrForPosition(7)).toBe(0.037);
      expect(expectedCtrForPosition(20)).toBe(0.008);
      expect(expectedCtrForPosition(21)).toBe(0.006);
    });

    it('fades into the tail CTR over the last position instead of stepping onto it', () => {
      expect(expectedCtrForPosition(20.5)).toBeCloseTo(0.007, 12);
      expect(expectedCtrForPosition(20.9)).toBeGreaterThan(0.006);
      expect(expectedCtrForPosition(21)).toBe(0.006);
    });

    it('has no cliff: nearby positions give nearby expected CTRs (issue #7412)', () => {
      // The old Math.round curve jumped 0.037 → 0.044 (+19%) across 6.5, so a
      // hundredth of a position IMPROVEMENT moved the derived alarm floor by
      // 19%. Interpolated, no step anywhere on the curve exceeds what the
      // bucket gap itself justifies.
      for (let p = 1; p <= 22; p += 0.01) {
        const here = expectedCtrForPosition(p);
        const next = expectedCtrForPosition(p + 0.01);
        expect(next).toBeLessThanOrEqual(here + 1e-12); // monotonically non-increasing
        expect(Math.abs(next - here)).toBeLessThan(0.002); // continuous, no bucket cliff
      }
    });

    it('clamps non-finite / sub-1 positions to position 1', () => {
      expect(expectedCtrForPosition(0)).toBe(expectedCtrForPosition(1));
      expect(expectedCtrForPosition(NaN)).toBe(expectedCtrForPosition(1));
    });
  });

  describe('ctrGapRatio', () => {
    it('returns >1 when actual CTR beats the position curve', () => {
      const ratio = ctrGapRatio(0.5, 1); // expected @ pos1 = 0.316
      expect(ratio).toBeGreaterThan(1);
    });

    it('returns <1 when actual CTR underperforms the position curve', () => {
      const ratio = ctrGapRatio(0.01, 1);
      expect(ratio).toBeLessThan(1);
    });
  });

  describe('SEO_CTR_FAMILIES', () => {
    it('has the 3 monitored families from the issue with their target CTRs', () => {
      const byId = Object.fromEntries(SEO_CTR_FAMILIES.map((f) => [f.id, f]));
      expect(byId['articoli-frontaliere'].targetCtr).toBe(0.03);
      expect(byId['guida-frontaliere'].targetCtr).toBe(0.035);
      expect(byId['tasse-e-pensione'].targetCtr).toBe(0.03);
      expect(byId['articoli-frontaliere'].monitored).toBe(true);
      expect(byId['guida-frontaliere'].monitored).toBe(true);
      expect(byId['tasse-e-pensione'].monitored).toBe(true);
    });

    it('keeps the /de/ locale prefix report-only (unmonitored, no target)', () => {
      const byId = Object.fromEntries(SEO_CTR_FAMILIES.map((f) => [f.id, f]));
      expect(byId['de'].kind).toBe('locale');
      expect(byId['de'].monitored).toBe(false);
      expect(byId['de'].targetCtr).toBeNull();
    });

    it('monitors /cerca-lavoro-ticino/, the highest-volume family', () => {
      // Regression guard for the state this test itself used to pin: the
      // family was `monitored: false, targetCtr: null` while carrying
      // 1.008.226 impressioni / 90gg — 2,4× le tre famiglie sorvegliate insieme.
      const byId = Object.fromEntries(SEO_CTR_FAMILIES.map((f) => [f.id, f]));
      const fam = byId['cerca-lavoro-ticino'];
      expect(fam.kind).toBe('template');
      expect(fam.monitored).toBe(true);
      expect(fam.targetCtrCurveMultiple).toBeGreaterThan(1);
      expect(fam.targetCtr).toBeGreaterThan(0);
    });

    it('registers the localized events template and suppresses every locale discovery candidate', () => {
      const fam = SEO_CTR_FAMILIES.find((f) => f.id === 'eventi');
      expect(fam).toBeDefined();
      expect(fam).toMatchObject({
        pathContains: '/eventi/',
        kind: 'template',
        monitored: true,
        impressions90d: 106949,
        measuredCtr: 0.01558,
      });
      expect(fam!.targetCtr).toBeCloseTo(fam!.measuredCtr! * 0.8, 3);
      expect(familyPathPrefixes(fam!)).toEqual([
        '/eventi/',
        '/events/',
        '/veranstaltungen/',
        '/evenements/',
      ]);

      const localizedRows = [
        { path: '/eventi/ticino/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
        { path: '/en/events/ticino/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
        { path: '/de/veranstaltungen/tessin/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
        { path: '/fr/evenements/tessin/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
      ];
      expect(discoverUnregisteredFamilies(localizedRows)).toEqual([]);
    });

    it('registers the employer-profile template and suppresses every locale discovery candidate', () => {
      const fam = SEO_CTR_FAMILIES.find((f) => f.id === 'aziende');
      expect(fam).toMatchObject({
        pathContains: '/aziende/',
        kind: 'template',
        monitored: true,
        targetCtr: 0.03,
        impressions90d: 51016,
        measuredOn: '2026-11-08',
      });
      expect(familyPathPrefixes(fam!)).toEqual(['/aziende/']);

      const localizedRows = [
        { path: '/aziende/acme-sa/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
        { path: '/en/aziende/acme-sa/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
        { path: '/de/aziende/acme-sa/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
        { path: '/fr/aziende/acme-sa/', impressions: MIN_IMPRESSIONS_TO_MONITOR * 2 },
      ];
      expect(discoverUnregisteredFamilies(localizedRows)).toEqual([]);
    });

    it('every family carries a measured 90-day impression volume', () => {
      // The invariant below is only as good as its input: a family with no
      // `impressions90d` would slip under any volume threshold for free.
      for (const family of SEO_CTR_FAMILIES) {
        expect(
          Number.isFinite(family.impressions90d),
          `${family.id}: manca impressions90d (misura GSC a 90 giorni)`,
        ).toBe(true);
        expect(family.impressions90d, `${family.id}: impressions90d non positivo`).toBeGreaterThan(0);
        expect(typeof family.measuredOn, `${family.id}: manca measuredOn`).toBe('string');
      }
    });

    it('ogni moltiplicatore di curva vale l\'80% del CTR misurato, sulla curva DI OGGI (issue #7412)', () => {
      // L'osservatore che mancava. `targetCtrCurveMultiple` non e` un numero
      // scelto a mano: e` `0,8 × measuredCtr / expectedCtrForPosition(pos)`,
      // cioe` "il floor sta all'80% di quanto la famiglia rende oggi, quindi
      // il monitor scala dopo una regressione del ~20%". Quella derivazione
      // dipende dalla CURVA, e quando #7426 l'ha resa interpolata invece che
      // arrotondata i cinque multipli job-board sono rimasti tarati su valori
      // attesi che non esistono piu`: i floor andavano dal 76,6%
      // (`cerca-lavoro-grigioni`, allarme muto fino a -23,4%) all'86,7%
      // (`cerca-lavoro-vallese`, allarme che scattava gia` a -13,3%).
      // Nessun test se n'era accorto perche` la derivazione viveva nella
      // prosa dei commenti. Questo test la rifa` dai campi `measuredCtr` /
      // `measuredPosition` e fallisce alla prossima modifica della curva che
      // non ri-derivi i multipli — che e` esattamente il modo in cui la
      // deriva si e` prodotta.
      const offenders: string[] = [];
      for (const family of SEO_CTR_FAMILIES) {
        if (!Number.isFinite(Number(family.targetCtrCurveMultiple))) continue;
        expect(
          Number.isFinite(family.measuredCtr) && family.measuredCtr > 0,
          `${family.id}: dichiara targetCtrCurveMultiple ma non measuredCtr`,
        ).toBe(true);
        expect(
          Number.isFinite(family.measuredPosition) && family.measuredPosition >= 1,
          `${family.id}: dichiara targetCtrCurveMultiple ma non measuredPosition`,
        ).toBe(true);

        const floor = effectiveTargetCtr(family, family.measuredPosition)!;
        const fraction = floor / family.measuredCtr;
        // Tolleranza ±1 punto percentuale: i multipli sono arrotondati a due
        // (o tre) decimali, e l'arrotondamento sposta il floor di qualche
        // millesimo. Una curva ri-tarata sotto i piedi lo sposta di punti.
        if (Math.abs(fraction - 0.8) > 0.01) {
          offenders.push(
            `${family.id}: floor ${(floor * 100).toFixed(3)}% = ${(fraction * 100).toFixed(1)}% ` +
              `del CTR misurato ${(family.measuredCtr * 100).toFixed(3)}% (atteso 80%); ` +
              `moltiplicatore corretto per posizione ${family.measuredPosition}: ` +
              `${(0.8 * family.measuredCtr / expectedCtrForPosition(family.measuredPosition)).toFixed(3)}`,
          );
        }

        // Il floor assoluto di fallback e` la stessa soglia espressa senza
        // posizione: deve raccontare la stessa storia, non una piu` lasca.
        expect(
          Math.abs(family.targetCtr / family.measuredCtr - 0.8),
          `${family.id}: targetCtr ${family.targetCtr} non vale l'80% del CTR misurato ${family.measuredCtr}`,
        ).toBeLessThan(0.01);
      }
      expect(offenders, offenders.join('\n')).toEqual([]);
    });

    it('THE INVARIANT: every template family above the volume threshold is monitored with a usable target', () => {
      // This is the test the missing `/cerca-lavoro-ticino/` entry needed and
      // did not have. Without it, dropping `monitored: true` is a silent
      // one-word edit that no gate notices.
      const offenders = SEO_CTR_FAMILIES.filter(
        (f) => f.kind === 'template' && f.impressions90d >= MIN_IMPRESSIONS_TO_MONITOR && !f.monitored,
      ).map((f) => `${f.id} (${f.impressions90d} impressioni/90gg)`);
      expect(
        offenders,
        `famiglie template sopra ${MIN_IMPRESSIONS_TO_MONITOR} impressioni/90gg lasciate fuori dal monitor: ${offenders.join(', ')}`,
      ).toEqual([]);

      for (const family of SEO_CTR_FAMILIES.filter((f) => f.monitored)) {
        // A monitored family whose target resolves to null (or to 0) would
        // make `ctr < target` always false — a monitor that can never fire.
        const target = effectiveTargetCtr(family, 8);
        expect(target, `${family.id}: target effettivo non risolvibile`).not.toBeNull();
        expect(target, `${family.id}: target effettivo non positivo`).toBeGreaterThan(0);
      }
    });

    it('the `locale` exemption cannot be used to hide a template family', () => {
      // `kind: 'locale'` is the only way out of the invariant above, so it is
      // pinned to an actual locale root. Relabelling e.g. /cerca-lavoro-ticino/
      // as `locale` to silence the invariant fails here.
      for (const family of SEO_CTR_FAMILIES.filter((f) => f.kind === 'locale')) {
        expect(
          family.pathContains,
          `${family.id}: kind 'locale' ammesso solo su una radice /xx/`,
        ).toMatch(/^\/(en|de|fr|it)\/$/);
      }
      for (const family of SEO_CTR_FAMILIES) {
        expect(['template', 'locale', 'listing'], `${family.id}: kind sconosciuto`).toContain(family.kind);
      }
    });

    it('the `listing` exemption requires a documented justification note (issue #6306)', () => {
      // Unlike `locale`, `listing` isn't pinned to a fixed path shape, so the
      // `note` field is the only thing keeping the exemption auditable instead
      // of a silent way to dodge THE INVARIANT above.
      for (const family of SEO_CTR_FAMILIES.filter((f) => f.kind === 'listing')) {
        expect(family.monitored, `${family.id}: kind 'listing' deve restare monitored:false`).toBe(false);
        expect(
          typeof family.note === 'string' && family.note.length > 0,
          `${family.id}: kind 'listing' richiede un 'note' che giustifichi l'esenzione`,
        ).toBe(true);
      }
    });

    it('registers /vita-in-ticino/ as a heterogeneous listing, not an uncensed template (issue #6306)', () => {
      const byId = Object.fromEntries(SEO_CTR_FAMILIES.map((f) => [f.id, f]));
      const fam = byId['vita-in-ticino'];
      expect(fam).toBeDefined();
      expect(fam.pathContains).toBe('/vita-in-ticino/');
      expect(fam.kind).toBe('listing');
      expect(fam.monitored).toBe(false);
      expect(fam.impressions90d).toBe(96180);
    });

    it('registers /articoli-svizzera/ and its localized aliases as a listing (issue #9425)', () => {
      const fam = SEO_CTR_FAMILIES.find((f) => f.id === 'articoli-svizzera')!;
      expect(fam).toBeDefined();
      expect(fam).toMatchObject({
        pathContains: '/articoli-svizzera/',
        kind: 'listing',
        monitored: false,
        targetCtr: null,
        impressions90d: 56021,
      });
      expect(familyPathPrefixes(fam).sort()).toEqual([
        '/articles-suisse/',
        '/articoli-svizzera/',
        '/schweiz-artikel/',
        '/swiss-articles/',
      ]);

      const rows = familyPathPrefixes(fam).map((prefix) => ({
        path: `${prefix}notizia/`,
        impressions: MIN_IMPRESSIONS_TO_MONITOR * 2,
      }));
      expect(discoverUnregisteredFamilies(rows)).toEqual([]);
    });

    it('registers the pharmacy directory template with all locale roots (issue #19821)', () => {
      const fam = SEO_CTR_FAMILIES.find((f) => f.id === 'farmacie')!;
      expect(fam).toBeDefined();
      expect(fam).toMatchObject({
        pathContains: '/farmacie/',
        kind: 'template',
        monitored: true,
        targetCtr: 0.03,
        impressions90d: 50076,
      });
      expect(familyPathPrefixes(fam).sort()).toEqual([
        '/apotheken/',
        '/farmacie/',
        '/pharmacies/',
      ]);

      const rows = familyPathPrefixes(fam).map((prefix) => ({
        path: `${prefix}directory/`,
        impressions: MIN_IMPRESSIONS_TO_MONITOR * 2,
      }));
      expect(discoverUnregisteredFamilies(rows)).toEqual([]);
    });

    it('registers the fuel-price template with all four locale slugs (issue #6704)', () => {
      // Il caso che ha aperto la issue: lo slug IT e quello EN dello STESSO
      // template fuel superavano la soglia separatamente e venivano rialzati
      // come due famiglie non censite a ogni passata di discovery.
      const fam = SEO_CTR_FAMILIES.find((f) => f.id === 'prezzi-benzina')!;
      expect(fam).toBeDefined();
      expect(fam.kind).toBe('template');
      expect(fam.monitored).toBe(true);
      expect(fam.impressions90d).toBeGreaterThanOrEqual(MIN_IMPRESSIONS_TO_MONITOR);
      expect(familyPathPrefixes(fam).sort()).toEqual(
        ['/benzinpreis-schweiz/', '/gasoline-price-switzerland/', '/prezzi-benzina/', '/prix-essence-suisse/'],
      );
      // Nessuno dei quattro slug torna più come famiglia non censita,
      // qualunque sia quello che supera la soglia per primo.
      const rows = familyPathPrefixes(fam).map((prefix) => ({
        path: `${prefix}zona/oggi/`,
        impressions: MIN_IMPRESSIONS_TO_MONITOR * 2,
      }));
      expect(discoverUnregisteredFamilies(rows)).toEqual([]);
      // Il floor deve stare SOTTO il CTR misurato (1,23% a posizione 7,47),
      // altrimenti il monitor scatterebbe a ogni run dal primo giorno.
      const target = effectiveTargetCtr(fam, 7.47)!;
      expect(target).toBeGreaterThan(0);
      expect(target).toBeLessThan(0.0123);
      expect(target).toBeGreaterThan(0.0123 * 0.6);
    });

    it('registers the diesel twin of the same fuel generator (issue #6704, AGENTS.md #6)', () => {
      // Il gemello che la scoperta non rialza: la famiglia supera la soglia
      // (85.934 imp/90gg, misura 2026-09-05) ma nessuno dei suoi quattro slug la
      // supera da solo,
      // quindi senza questa entry resterebbe invisibile al monitor.
      const fam = SEO_CTR_FAMILIES.find((f) => f.id === 'prezzi-diesel')!;
      expect(fam).toBeDefined();
      expect(fam.kind).toBe('template');
      expect(fam.monitored).toBe(true);
      expect(fam.impressions90d).toBeGreaterThanOrEqual(MIN_IMPRESSIONS_TO_MONITOR);
      expect(familyPathPrefixes(fam).sort()).toEqual(
        ['/diesel-price-switzerland/', '/dieselpreis-schweiz/', '/prezzi-diesel/', '/prix-gasoil-suisse/'],
      );
      const target = effectiveTargetCtr(fam, 7.05)!;
      expect(target).toBeGreaterThan(0);
      expect(target).toBeLessThan(0.0103);
      expect(target).toBeGreaterThan(0.0103 * 0.6);
    });

    it('familyPathPrefixes covers the ENTIRE fuel family, archives included (issue #7412 item 2)', () => {
      // Il dubbio del reviewer: `pathContains` arriva a `fetchGscByPage` come
      // SUBSTRING, quindi il monitor aggrega anche gli archivi mensili
      // `/prezzi-benzina/<zona>/2026-08/` e le pagine per-stazione, non solo le
      // pagine "oggi". Se i target fossero stati tarati su un campione più
      // stretto (solo "oggi"), popolazione misurata ≠ popolazione monitorata e
      // i due floor sarebbero tarati sull'insieme sbagliato.
      //
      // La misura GSC 90gg ri-eseguita con ESATTAMENTE questi prefissi (vedi il
      // commento del registro) dice che i due insiemi coincidono e che gli
      // archivi pesano lo 0,28% delle impressioni. Questo test pinna la parte
      // strutturale di quella verifica: ogni FORMA di pagina che il generator
      // fuel emette deve cadere dentro i prefissi della famiglia, così che un
      // futuro restringimento del prefisso (o una rinomina di uno slug di
      // sezione) rompa qui invece di scollegare in silenzio il campione dal
      // monitorato.
      const shapesFor = (fuel: 'benzina' | 'diesel') =>
        FUEL_DAILY_LOCALES.flatMap((locale) => [
          buildFuelTodayPath(locale, fuel),
          buildFuelTodayPath(locale, fuel, FUEL_ZONES[0]),
          buildFuelArchivePath(locale, fuel, FUEL_ZONES[0], '2026-08'),
          buildFuelStationPath(locale, fuel, FUEL_ZONES[0], 'eni-via-roma'),
          buildFuelItalianCityPath(locale, fuel, 'como'),
          buildFuelItalianStationPath(locale, fuel, 'como', 'q8-via-milano'),
        ]);

      for (const [id, fuel] of [
        ['prezzi-benzina', 'benzina'],
        ['prezzi-diesel', 'diesel'],
      ] as const) {
        const fam = SEO_CTR_FAMILIES.find((f) => f.id === id)!;
        const prefixes = familyPathPrefixes(fam);
        for (const path of shapesFor(fuel)) {
          expect(
            prefixes.some((prefix) => path.includes(prefix)),
            `${path} non è coperta da nessun prefisso di ${id} (${prefixes.join(', ')})`,
          ).toBe(true);
        }
      }
    });

    it('no monitored template family cross-captures another one via substring (issue #7412 item 2)', () => {
      // Il rovescio dello stesso rischio: siccome il filtro è `contains` e non
      // `startsWith`, il prefisso di una famiglia potrebbe pescare pagine di
      // un'ALTRA famiglia censita, attribuendo le stesse impressioni a due
      // target diversi. Vale per la classe intera, non per le sole fuel: la
      // coppia benzina/diesel è solo quella che ha sollevato la domanda.
      const templates = SEO_CTR_FAMILIES.filter((f) => f.kind === 'template' && f.monitored);
      expect(templates.length).toBeGreaterThan(1);
      for (const fam of templates) {
        for (const other of templates) {
          if (other.id === fam.id) continue;
          for (const mine of familyPathPrefixes(fam)) {
            for (const theirs of familyPathPrefixes(other)) {
              expect(
                mine.includes(theirs) || theirs.includes(mine),
                `il prefisso ${mine} di ${fam.id} si sovrappone a ${theirs} di ${other.id}`,
              ).toBe(false);
            }
          }
        }
      }
    });

    it('carries pathAliases for every locale slug of a top-level template family (issue #5964)', () => {
      // Automates the manual audit issue #5964 asked for: any registered
      // template family whose `pathContains` matches a top-level
      // `SLUG_TABLES.it` key (the shape (b) prefix-kept-translated-segment
      // families like `guida-frontaliere`/`tasse-e-pensione`, and the
      // shape (a) prefix-dropped families like `articoli-frontaliere`/
      // `cerca-lavoro-ticino`) must list the en/de/fr translated slug for
      // that same key in `pathAliases` — otherwise each locale variant rolls
      // up as its own "unregistered family" once it crosses the volume
      // threshold on its own (see field docs above, issue #5961). This test
      // turns the one-off audit into a permanent guard against re-drift.
      const itSlugToKey = Object.fromEntries(
        Object.entries(SLUG_TABLES.it).map(([key, slug]) => [slug, key]),
      );
      const offenders = [];
      for (const family of SEO_CTR_FAMILIES) {
        if (family.kind !== 'template') continue;
        const itSlug = family.pathContains.replace(/^\/|\/$/g, '');
        const key = itSlugToKey[itSlug];
        if (!key) continue; // not a simple top-level tab slug — nothing to cross-check
        const aliases = new Set(family.pathAliases || []);
        for (const locale of ['en', 'de', 'fr']) {
          const expectedAlias = `/${SLUG_TABLES[locale][key]}/`;
          if (!aliases.has(expectedAlias)) {
            offenders.push(`${family.id}: manca pathAliases '${expectedAlias}' (locale ${locale}, chiave routeSlugs '${key}')`);
          }
        }
      }
      expect(offenders, offenders.join('\n')).toEqual([]);
    });
  });

  describe('effectiveTargetCtr', () => {
    const curveFamily = { id: 'x', targetCtr: 0.053, targetCtrCurveMultiple: 1.9 };
    const staticFamily = { id: 'y', targetCtr: 0.03 };

    it('derives the target from the position curve when a multiple is declared', () => {
      // expectedCtrForPosition(8.61) interpolates bucket 8 (0.032) → 9 (0.028)
      const expected = 0.032 + 0.61 * (0.028 - 0.032);
      expect(effectiveTargetCtr(curveFamily, 8.61)).toBeCloseTo(1.9 * expected, 10);
    });

    it('does not spike the floor when the position improves across a bucket edge (issue #7412)', () => {
      // Fuel families sit at ~6.5. Under the rounded curve, 6.51 → 6.49 (a
      // BETTER ranking) lifted the floor from 1.9 × 0.037 to 1.9 × 0.044.
      const worse = effectiveTargetCtr(curveFamily, 6.51);
      const better = effectiveTargetCtr(curveFamily, 6.49);
      expect(better).toBeGreaterThanOrEqual(worse);
      expect(better / worse).toBeLessThan(1.01);
    });

    it('moves the target with the position instead of freezing it', () => {
      const atFour = effectiveTargetCtr(curveFamily, 4);
      const atFifteen = effectiveTargetCtr(curveFamily, 15);
      expect(atFour).toBeGreaterThan(atFifteen);
    });

    it('falls back to the static target when the position is unusable', () => {
      expect(effectiveTargetCtr(curveFamily, null)).toBe(0.053);
      expect(effectiveTargetCtr(curveFamily, NaN)).toBe(0.053);
      expect(effectiveTargetCtr(curveFamily, 0)).toBe(0.053);
    });

    it('leaves families without a curve multiple on their static target', () => {
      expect(effectiveTargetCtr(staticFamily, 8.61)).toBe(0.03);
    });

    it('returns null for a report-only family', () => {
      expect(effectiveTargetCtr({ id: 'z', targetCtr: null }, 8.61)).toBeNull();
    });

    it('would not fire on the /cerca-lavoro-ticino/ CTR measured on 2026-09-05', () => {
      // Sanity check that the chosen threshold is neither ornamental nor
      // trigger-happy: at the measured 6,020% / pos 8,68 the family is above
      // target, and a 25% CTR regression at the same position drops below it.
      // Le costanti vengono dalla voce di registro invece di essere ribattute
      // a mano: la versione precedente ripeteva 0,0663 / 8,61 in linea, e la
      // rimisurazione di #7467 le avrebbe lasciate a raccontare una misura che
      // il registro non porta piu`.
      const fam = SEO_CTR_FAMILIES.find((f) => f.id === 'cerca-lavoro-ticino')!;
      const target = effectiveTargetCtr(fam, fam.measuredPosition)!;
      expect(fam.measuredCtr).toBeGreaterThan(target);
      expect(fam.measuredCtr * 0.75).toBeLessThan(target);
    });
  });

  describe('familyPathPrefixes (issue #5961)', () => {
    it('returns just pathContains when the family has no aliases', () => {
      expect(familyPathPrefixes({ pathContains: '/de/' })).toEqual(['/de/']);
    });

    it('appends pathAliases after pathContains', () => {
      const fam = { pathContains: '/articoli-frontaliere/', pathAliases: ['/cross-border-articles/', '/grenzgaenger-artikel/'] };
      expect(familyPathPrefixes(fam)).toEqual(['/articoli-frontaliere/', '/cross-border-articles/', '/grenzgaenger-artikel/']);
    });

    it('the real registry entries expose their known locale-slug aliases (issue #5961)', () => {
      const byId = Object.fromEntries(SEO_CTR_FAMILIES.map((f) => [f.id, f]));
      expect(familyPathPrefixes(byId['articoli-frontaliere'])).toContain('/cross-border-articles/');
      expect(familyPathPrefixes(byId['articoli-frontaliere'])).toContain('/grenzgaenger-artikel/');
      expect(familyPathPrefixes(byId['cerca-lavoro-ticino'])).toContain('/find-jobs-ticino/');
      expect(familyPathPrefixes(byId['cerca-lavoro-ticino'])).toContain('/jobs-im-tessin/');
      // prefix-kept, translated-segment shape (services/routeSlugs.data.ts's
      // `guida`/`fisco` keys) — same blind spot, different URL shape.
      expect(familyPathPrefixes(byId['guida-frontaliere'])).toContain('/cross-border-guide/');
      expect(familyPathPrefixes(byId['guida-frontaliere'])).toContain('/grenzgaenger-ratgeber/');
      expect(familyPathPrefixes(byId['guida-frontaliere'])).toContain('/guide-frontalier/');
      expect(familyPathPrefixes(byId['tasse-e-pensione'])).toContain('/taxes-and-pension/');
      expect(familyPathPrefixes(byId['tasse-e-pensione'])).toContain('/steuern-und-vorsorge/');
      expect(familyPathPrefixes(byId['tasse-e-pensione'])).toContain('/impots-et-retraite/');
    });
  });

  describe('discoverUnregisteredFamilies (issue #5656)', () => {
    const families = [
      { id: 'articoli-frontaliere', pathContains: '/articoli-frontaliere/' },
      { id: 'de', pathContains: '/de/' },
    ];

    it('excludes a pathAliases-covered segment (issue #5961)', () => {
      const aliasedFamilies = [
        { id: 'articoli-frontaliere', pathContains: '/articoli-frontaliere/', pathAliases: ['/cross-border-articles/', '/grenzgaenger-artikel/'] },
      ];
      const rows = [
        { path: '/cross-border-articles/some-post/', impressions: 90_000 },
        { path: '/grenzgaenger-artikel/anderer-beitrag/', impressions: 90_000 },
      ];
      const result = discoverUnregisteredFamilies(rows, { families: aliasedFamilies, minImpressions: 50_000 });
      expect(result).toEqual([]);
    });

    it('flags an unregistered segment above the threshold', () => {
      const rows = [
        { path: '/cerca-lavoro-ticino/qualche-annuncio/', impressions: 40_000 },
        { path: '/cerca-lavoro-ticino/altro-annuncio/', impressions: 20_000 },
      ];
      const result = discoverUnregisteredFamilies(rows, { families, minImpressions: 50_000 });
      expect(result).toEqual([{ pathContains: '/cerca-lavoro-ticino/', impressions90d: 60_000 }]);
    });

    it('excludes a prefix-kept-but-translated-segment alias (issue #5961, guida-frontaliere shape)', () => {
      const aliasedFamilies = [
        {
          id: 'guida-frontaliere',
          pathContains: '/guida-frontaliere/',
          pathAliases: ['/cross-border-guide/', '/grenzgaenger-ratgeber/'],
        },
      ];
      const rows = [
        { path: '/en/cross-border-guide/some-guide/', impressions: 90_000 },
        { path: '/de/grenzgaenger-ratgeber/anderer-leitfaden/', impressions: 90_000 },
      ];
      const result = discoverUnregisteredFamilies(rows, { families: aliasedFamilies, minImpressions: 50_000 });
      expect(result).toEqual([]);
    });

    it('rolls up locale-prefixed pages into the same segment as the default locale', () => {
      const rows = [
        { path: '/cerca-lavoro-ticino/annuncio-it/', impressions: 30_000 },
        { path: '/en/cerca-lavoro-ticino/annuncio-en/', impressions: 25_000 },
      ];
      const result = discoverUnregisteredFamilies(rows, { families, minImpressions: 50_000 });
      expect(result).toEqual([{ pathContains: '/cerca-lavoro-ticino/', impressions90d: 55_000 }]);
    });

    it('excludes segments already covered by a registered pathContains', () => {
      const rows = [{ path: '/articoli-frontaliere/qualche-post/', impressions: 1_000_000 }];
      const result = discoverUnregisteredFamilies(rows, { families, minImpressions: 50_000 });
      expect(result).toEqual([]);
    });

    it('drops segments below the impressions threshold', () => {
      const rows = [{ path: '/nuova-sezione/pagina/', impressions: 49_999 }];
      const result = discoverUnregisteredFamilies(rows, { families, minImpressions: 50_000 });
      expect(result).toEqual([]);
    });

    it('sorts multiple candidates by descending impressions', () => {
      const rows = [
        { path: '/sezione-a/x/', impressions: 60_000 },
        { path: '/sezione-b/x/', impressions: 90_000 },
      ];
      const result = discoverUnregisteredFamilies(rows, { families, minImpressions: 50_000 });
      expect(result.map((r) => r.pathContains)).toEqual(['/sezione-b/', '/sezione-a/']);
    });

    it('ignores rows with no path or root-only paths', () => {
      const rows = [
        { path: '/', impressions: 1_000_000 },
        { path: '', impressions: 1_000_000 },
        { impressions: 1_000_000 },
      ];
      const result = discoverUnregisteredFamilies(rows, { families, minImpressions: 50_000 });
      expect(result).toEqual([]);
    });

    it('defaults to SEO_CTR_FAMILIES and MIN_IMPRESSIONS_TO_MONITOR when not overridden', () => {
      const result = discoverUnregisteredFamilies([]);
      expect(result).toEqual([]);
    });

    it('aggregates generated canton article aliases before applying the unchanged floor', () => {
      const section = CANTON_ARTICLE_SECTION_CORE['canton-ti'];
      const rows = [
        { path: `/${section.indexSlug.it}/post-it/`, impressions: 18_000 },
        { path: `/en/${section.indexSlug.en}/post-en/`, impressions: 14_000 },
        { path: `/de/${section.indexSlug.de}/post-de/`, impressions: 11_000 },
        { path: `/fr/${section.indexSlug.fr}/post-fr/`, impressions: 7_000 },
      ];

      expect(MIN_IMPRESSIONS_TO_MONITOR).toBe(50_000);
      expect(rows.every((row) => row.impressions < MIN_IMPRESSIONS_TO_MONITOR)).toBe(true);
      expect(discoverUnregisteredFamilies(rows, { families: [] })).toEqual([
        { pathContains: `/${section.indexSlug.it}/`, impressions90d: 50_000 },
      ]);
    });

    it('maps every generated section locale to one IT-canonical candidate without duplicates', () => {
      const entries = Object.values(CANTON_ARTICLE_SECTION_CORE);
      const rows = entries.flatMap((entry) => Object.entries(entry.indexSlug).map(([locale, slug]) => ({
        path: locale === 'it' ? `/${slug}/synthetic-page/` : `/${locale}/${slug}/synthetic-page/`,
        impressions: 13_000,
      })));
      const discovered = discoverUnregisteredFamilies(rows, { families: [] });

      expect(entries).toHaveLength(24);
      expect(rows).toHaveLength(24 * 4);
      expect(discovered).toHaveLength(24);
      expect(new Set(discovered.map((candidate) => candidate.pathContains)).size).toBe(24);
      for (const entry of entries) {
        const candidate = discovered.find((item) => item.pathContains === `/${entry.indexSlug.it}/`);
        expect(candidate).toEqual({ pathContains: `/${entry.indexSlug.it}/`, impressions90d: 52_000 });
        const classified = classifyUnregisteredFamilyCandidate(candidate);
        expect(classified.kind).toBe('template');
        expect(classified.family?.pathContains).toBe(`/${entry.indexSlug.it}/`);
        expect(familyPathPrefixes(classified.family)).toEqual(
          expect.arrayContaining(Object.values(entry.indexSlug).map((slug) => `/${slug}/`)),
        );
        for (const slug of Object.values(entry.indexSlug)) {
          const aliasClassified = classifyUnregisteredFamilyCandidate({
            pathContains: `/${slug}/`,
            impressions90d: 52_000,
          });
          expect(aliasClassified.kind).toBe('template');
          expect(aliasClassified.family?.pathContains).toBe(`/${entry.indexSlug.it}/`);
          expect(familyPathPrefixes(aliasClassified.family)).toEqual(
            expect.arrayContaining(Object.values(entry.indexSlug).map((alias) => `/${alias}/`)),
          );
        }
      }
    });

    it('keeps missing locale aliases visible until all four section prefixes are registered', () => {
      const section = CANTON_ARTICLE_SECTION_CORE['canton-ti'];
      const rows = Object.entries(section.indexSlug).map(([locale, slug]) => ({
        path: locale === 'it' ? `/${slug}/synthetic-page/` : `/${locale}/${slug}/synthetic-page/`,
        impressions: 20_000,
      }));

      expect(discoverUnregisteredFamilies(rows, {
        families: [{ id: 'ticino-articles', pathContains: `/${section.indexSlug.it}/` }],
      })).toEqual([
        { pathContains: `/${section.indexSlug.it}/`, impressions90d: 80_000 },
      ]);
      expect(discoverUnregisteredFamilies(rows, {
        families: Object.entries(section.indexSlug).map(([locale, slug]) => ({
          id: `ticino-articles-${locale}`,
          pathContains: `/${slug}/`,
        })),
      })).toEqual([
        { pathContains: `/${section.indexSlug.it}/`, impressions90d: 80_000 },
      ]);
      expect(discoverUnregisteredFamilies(rows, {
        families: [{
          id: 'ticino-articles',
          pathContains: `/${section.indexSlug.it}/`,
          pathAliases: Object.entries(section.indexSlug)
            .filter(([locale]) => locale !== 'it')
            .map(([, slug]) => `/${slug}/`),
        }],
      })).toEqual([]);
    });

    it('keeps unknown and near-match article prefixes separate and unclassified', () => {
      const rows = [
        { path: '/unknown-article-family/post-one/', impressions: 31_000 },
        { path: '/en/unknown-article-family/post-two/', impressions: 22_846 },
        { path: '/lucerne-articles-extra/post-three/', impressions: 55_000 },
      ];
      const discovered = discoverUnregisteredFamilies(rows, { families: [] });

      expect(discovered).toEqual([
        { pathContains: '/lucerne-articles-extra/', impressions90d: 55_000 },
        { pathContains: '/unknown-article-family/', impressions90d: 53_846 },
      ]);
      for (const candidate of discovered) {
        expect(classifyUnregisteredFamilyCandidate(candidate)).toMatchObject({ kind: 'unknown', family: null });
      }
    });
  });

  describe('classifyUnregisteredFamilyCandidate (issue #7174)', () => {
    it('classifica il prefisso locale puro come kind locale', () => {
      const result = classifyUnregisteredFamilyCandidate({ pathContains: '/de/', impressions90d: 700_000 });
      expect(result.kind).toBe('locale');
      expect(result.family).toBeDefined();
      expect(result.family?.id).toBe('de');
      expect(result.family?.kind).toBe('locale');
      expect(result.family?.monitored).toBe(false);
      expect(result.family?.targetCtr).toBeNull();
    });

    it('classifica un job-board noto come template monitorabile', () => {
      const result = classifyUnregisteredFamilyCandidate({
        pathContains: '/find-jobs-ticino/',
        impressions90d: 70_000,
      });
      expect(result.kind).toBe('template');
      expect(result.family).toBeDefined();
      expect(result.family?.kind).toBe('template');
      // Canonicalizzata sullo slug IT, come le entry scritte a mano: lo slug
      // EN che ha superato la soglia per primo finisce fra gli alias.
      expect(result.family?.id).toBe('cerca-lavoro-ticino');
      expect(result.family?.pathContains).toBe('/cerca-lavoro-ticino/');
      expect(result.family?.pathAliases).toEqual(
        expect.arrayContaining([
          '/find-jobs-ticino/',
          '/jobs-im-tessin/',
          '/trouver-emploi-tessin/',
        ]),
      );
      expect(result.family?.pathAliases).not.toContain('/cerca-lavoro-ticino/');
      expect(result.family?.monitored).toBe(true);
    });

    it('classifica una sezione fuel nota come template monitorabile', () => {
      const result = classifyUnregisteredFamilyCandidate({ pathContains: '/prezzi-diesel/', impressions90d: 55_000 });
      expect(result.kind).toBe('template');
      expect(result.family).toBeDefined();
      expect(result.family?.kind).toBe('template');
      expect(result.family?.id).toBe('prezzi-diesel');
      expect(result.family?.pathContains).toBe('/prezzi-diesel/');
      expect(result.family?.pathAliases).toEqual(
        expect.arrayContaining([
          '/diesel-price-switzerland/',
          '/dieselpreis-schweiz/',
          '/prix-gasoil-suisse/',
        ]),
      );
      expect(result.family?.monitored).toBe(true);
    });

    it('lascia unknown per percorsi senza mapping noto', () => {
      const result = classifyUnregisteredFamilyCandidate({ pathContains: '/sezione-sconosciuta/', impressions90d: 60_000 });
      expect(result.kind).toBe('unknown');
      expect(result.family).toBeNull();
    });
  });

  // ── Guardia sugli slug interpolati in un path (issue #7388) ─────────────
  //
  // Il difetto non era un crash: era una entry SCRITTA su disco con
  // `pathContains: '/undefined/'`, che non matcha nessuna URL e fa risultare
  // «registrata» una famiglia che produrra' zero dati per sempre. La guardia
  // sta in `familyPathsFromSlugLookup`, l'unico punto in cui uno slug diventa
  // un path, cosi' che un terzo resolver aggiunto domani la erediti.
  describe('familyPathsFromSlugLookup — nessuno slug mancante finisce in un path (#7388)', () => {
    it('lancia invece di produrre "/undefined/" quando manca lo slug IT canonico', () => {
      const mappaSenzaIt: Record<string, string> = { en: 'find-jobs-nowhere', de: 'jobs-in-nowhere' };
      expect(() => __familyPathsFromSlugLookup((l: string) => mappaSenzaIt[l], 'test fuel=x'))
        .toThrow(/slug IT mancante per test fuel=x/);
    });

    it('filtra — non interpola — un alias di locale mancante', () => {
      const mappaBucata: Record<string, string> = { it: 'prezzi-benzina', en: 'petrol-prices' };
      const out = __familyPathsFromSlugLookup((l: string) => mappaBucata[l], 'test fuel=benzina');
      expect(out.pathContains).toBe('/prezzi-benzina/');
      // DE e FR mancano: assenti dagli alias, non presenti come "/undefined/".
      expect(out.pathAliases).toEqual(['/petrol-prices/']);
    });

    it('non produce mai la sottostringa "undefined" sugli slug reali del sito', () => {
      // Popolazione completa: ogni sezione carburante in ogni locale + ogni
      // job board cantonale/aggregato in ogni locale. Se una delle due mappe
      // perde una chiave rispetto a ROUTER_LOCALES, questo test diventa rosso
      // prima che la entry rotta raggiunga seo-ctr-auto-families.json.
      const segmenti: string[] = [];
      for (const locale of FUEL_DAILY_LOCALES) {
        for (const slug of Object.values(FUEL_SECTION_SLUG[locale])) segmenti.push(slug);
      }
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        segmenti.push(getAggregatorJobBoardSlug(locale));
        for (const canton of Object.keys(CANTON_URL_SLUGS.cantons)) {
          segmenti.push(getJobBoardSlugForCanton(canton, locale));
        }
      }
      expect(segmenti.length).toBeGreaterThan(20);

      const rotti: string[] = [];
      for (const segmento of [...new Set(segmenti)]) {
        const result = classifyUnregisteredFamilyCandidate({
          pathContains: `/${segmento}/`,
          impressions90d: 60_000,
        });
        const paths = [result.family?.pathContains, ...(result.family?.pathAliases ?? [])];
        for (const p of paths) {
          if (typeof p === 'string' && p.includes('undefined')) rotti.push(`${segmento} → ${p}`);
        }
      }
      expect(rotti).toEqual([]);
    });
  });

  // ── Collisione auto/manuale (issue #7387) ──────────────────────────────
  //
  // Lettore e scrittore del registro automatico devono chiedere alla STESSA
  // funzione che cosa e' gia' rivendicato: finche' lo scrittore guardava solo
  // il registro auto, scriveva entry che il lettore scartava, e il giro dopo
  // le rileggeva come «gia' presenti» senza mai ritentare.
  describe("shadowingManualPrefixes — stessa autorita' per lettore e scrittore (#7387)", () => {
    const manual = [
      { id: 'vallese', pathContains: '/cerca-lavoro-vallese/', pathAliases: ['/trouver-emploi-valais/'] },
      { id: 'benzina', pathContains: '/prezzi-benzina/' },
    ];

    it('rende [] per un candidato che nessuna manuale rivendica', () => {
      expect(shadowingManualPrefixes({ id: 'zurigo', pathContains: '/cerca-lavoro-zurigo/' }, manual)).toEqual([]);
    });

    it('nomina il prefisso in collisione anche quando la collisione e su un ALIAS', () => {
      // Il caso reale: la discovery trova lo slug FR, il resolver canonicalizza
      // sull'IT, e la manuale che lo rivendica non elenca quell'alias. Il
      // vecchio writer non vedeva la collisione perche' leggeva solo il
      // registro auto.
      expect(shadowingManualPrefixes({ id: 'x', pathContains: '/trouver-emploi-valais/' }, manual))
        .toEqual(['/trouver-emploi-valais/']);
      expect(shadowingManualPrefixes({ id: 'y', pathContains: '/nuovo/', pathAliases: ['/prezzi-benzina/'] }, manual))
        .toEqual(['/prezzi-benzina/']);
    });

    // L'invariante che tiene insieme scrittore e lettore: un candidato che il
    // predicato dichiara registrabile DEVE sopravvivere al merge, e uno che
    // dichiara in collisione DEVE essere scartato. Se le due logiche divergono,
    // torna esattamente il difetto #7387 — entry scritta, scartata, mai ritentata.
    it('concorda con mergeRegisteredFamilies su ogni candidato', () => {
      const candidati = [
        { id: 'ok', pathContains: '/cerca-lavoro-zurigo/' },
        { id: 'collide-pathContains', pathContains: '/prezzi-benzina/' },
        { id: 'collide-alias-manuale', pathContains: '/trouver-emploi-valais/' },
        { id: 'collide-via-proprio-alias', pathContains: '/nuovo/', pathAliases: ['/cerca-lavoro-vallese/'] },
      ];
      for (const candidato of candidati) {
        const inCollisione = shadowingManualPrefixes(candidato, manual).length > 0;
        const sopravvive = mergeRegisteredFamilies(manual, [candidato]).some((f: { id: string }) => f.id === candidato.id);
        expect(sopravvive).toBe(!inCollisione);
      }
    });

    it('usa il registro manuale reale quando non gliene passi uno', () => {
      // Il writer chiama `shadowingManualPrefixes(family)` senza secondo
      // argomento: il default deve essere MANUAL_SEO_CTR_FAMILIES, non [].
      const primaManuale = SEO_CTR_FAMILIES[0] as { pathContains: string };
      expect(shadowingManualPrefixes({ id: 'clone', pathContains: primaManuale.pathContains }))
        .toContain(primaManuale.pathContains);
    });
  });

  describe('aggregateFamilyRows', () => {
    const rows = [
      { path: '/a', clicks: 10, impressions: 200, position: 3, ctr: 0.05 },
      { path: '/b', clicks: 1, impressions: 100, position: 5, ctr: 0.01 }, // well below curve
      { path: '/c', clicks: 2, impressions: 10, position: 2, ctr: 0.2 }, // below minImpressions, excluded
    ];

    it('filters rows below minImpressions and aggregates the rest', () => {
      const agg = aggregateFamilyRows(rows, { minImpressions: 20 });
      expect(agg.pageCount).toBe(2);
      expect(agg.totalClicks).toBe(11);
      expect(agg.totalImpressions).toBe(300);
      expect(agg.avgCtr).toBeCloseTo(11 / 300, 6);
    });

    it('computes an impressions-weighted average position', () => {
      const agg = aggregateFamilyRows(rows, { minImpressions: 20 });
      const expected = (3 * 200 + 5 * 100) / 300;
      expect(agg.avgPosition).toBeCloseTo(expected, 6);
    });

    it('flags pages whose CTR falls below underperformRatio × expected-for-position', () => {
      // Expected CTR @ position 3 ≈ 0.106: /healthy sits well above it,
      // /weak sits well below it (ratio < 0.6) and should be the only flag.
      const flagRows = [
        { path: '/healthy', clicks: 30, impressions: 200, position: 3, ctr: 0.15 },
        { path: '/weak', clicks: 1, impressions: 100, position: 3, ctr: 0.01 },
      ];
      const agg = aggregateFamilyRows(flagRows, { minImpressions: 20, underperformRatio: 0.6 });
      expect(agg.belowCurveCount).toBe(1);
      expect(agg.belowCurvePages[0].path).toBe('/weak');
    });

    it('returns null avgCtr/avgPosition and zero counts for an empty/all-filtered input', () => {
      const agg = aggregateFamilyRows([], { minImpressions: 20 });
      expect(agg.pageCount).toBe(0);
      expect(agg.totalClicks).toBe(0);
      expect(agg.totalImpressions).toBe(0);
      expect(agg.avgCtr).toBeNull();
      expect(agg.avgPosition).toBeNull();
      expect(agg.belowCurveCount).toBe(0);
    });
  });

  describe('pagine sotto curva nella issue di famiglia (issue 5479)', () => {
    // Il monitor calcolava gia' `belowCurvePages` e le buttava: la issue
    // riceveva solo il numero di famiglia e il fixer chiudeva con «manca
    // l'evidenza per pagina». Questi casi tengono la tabella nel body.
    const MIN_IMPRESSIONS = 5;
    // Posizione 3: CTR attesa letta dalla curva, non scritta a mano.
    const expectedAt3 = expectedCtrForPosition(3);
    const rows = [
      // Sotto curva, tante impressioni ma divario piccolo: 1000 × (e − 0,55e).
      { path: '/big-small-gap/', clicks: 0, impressions: 1000, position: 3, ctr: expectedAt3 * 0.55 },
      // Sotto curva, meno impressioni ma CTR zero: 800 × e → perde di piu'.
      { path: '/mid-zero-ctr/', clicks: 0, impressions: 800, position: 3, ctr: 0 },
      // Sopra curva: mai in tabella, per quante impressioni abbia.
      { path: '/healthy/', clicks: 900, impressions: 5000, position: 3, ctr: 0.18 },
      // Sotto il minimo di impressioni: mai in tabella, anche a CTR zero.
      { path: '/too-few/', clicks: 0, impressions: MIN_IMPRESSIONS - 1, position: 3, ctr: 0 },
    ];

    it('ordina per click persi stimati, non per impressioni', () => {
      const agg = aggregateFamilyRows(rows, { minImpressions: MIN_IMPRESSIONS });
      // L'ordine nativo dell'aggregazione e' per impressioni…
      expect(agg.belowCurvePages.map((p: { path: string }) => p.path)).toEqual(['/big-small-gap/', '/mid-zero-ctr/']);
      // …quello della issue e' per click persi.
      const ranked = rankBelowCurvePagesByLostClicks(agg.belowCurvePages);
      expect(ranked.map((p: { path: string }) => p.path)).toEqual(['/mid-zero-ctr/', '/big-small-gap/']);
      expect(ranked[0].lostClicks).toBeCloseTo(800 * expectedAt3, 6);
      expect(ranked[1].lostClicks).toBeCloseTo(1000 * expectedAt3 * 0.45, 6);
    });

    it('riapplica il floor dopo aver normalizzato una CTR nulla da click e impressioni', () => {
      const page = {
        path: '/normalized-above-floor/',
        clicks: 8,
        impressions: 100,
        ctr: null,
        position: 1,
        expectedCtr: 0.1,
      };

      expect(rankBelowCurvePagesByLostClicks([page])).toEqual([]);
    });

    it('la sezione elenca le pagine sotto curva ed esclude quelle sopra curva e sotto il minimo', () => {
      const agg = aggregateFamilyRows(rows, { minImpressions: MIN_IMPRESSIONS });
      const section = renderBelowCurvePagesSection(agg.belowCurvePages);
      expect(section).toContain('| Path | Impressioni | Posizione | CTR | CTR attesa | Click persi stimati |');
      expect(section).not.toContain('/healthy/');
      expect(section).not.toContain('/too-few/');
      expect(section.indexOf('/mid-zero-ctr/')).toBeGreaterThan(-1);
      expect(section.indexOf('/mid-zero-ctr/')).toBeLessThan(section.indexOf('/big-small-gap/'));
      expect(section).toContain(
        `| \`/mid-zero-ctr/\` | 800 | 3.0 | 0.00% | ${(expectedAt3 * 100).toFixed(2)}% | ${(800 * expectedAt3).toFixed(1)} |`,
      );
    });

    it(`limita la tabella a ${BELOW_CURVE_ISSUE_PAGE_LIMIT} pagine e dichiara quante ne restano fuori`, () => {
      const many = Array.from({ length: 40 }, (_, i) => ({
        path: `/p-${String(i).padStart(2, '0')}/`,
        clicks: 0,
        impressions: 100 + i,
        position: 3,
        ctr: 0,
      }));
      const agg = aggregateFamilyRows(many, { minImpressions: MIN_IMPRESSIONS });
      const section = renderBelowCurvePagesSection(agg.belowCurvePages);
      const dataRows = section.split('\n').filter((line: string) => line.startsWith('| `/p-'));
      expect(BELOW_CURVE_ISSUE_PAGE_LIMIT).toBe(15);
      expect(dataRows).toHaveLength(BELOW_CURVE_ISSUE_PAGE_LIMIT);
      // Le 15 che perdono di piu' sono quelle con piu' impressioni (CTR zero ovunque).
      expect(dataRows[0]).toContain('/p-39/');
      expect(dataRows[14]).toContain('/p-25/');
      expect(section).toContain('15 di 40 pagine sotto curva');
    });

    it('con zero pagine sotto curva lo dice, invece di omettere la sezione', () => {
      const agg = aggregateFamilyRows([rows[2]], { minImpressions: MIN_IMPRESSIONS });
      const section = renderBelowCurvePagesSection(agg.belowCurvePages);
      expect(section).toContain('Nessuna pagina sotto la soglia');
      // Il criterio e' dichiarato: «sotto curva» e' 0,6 × la CTR attesa, non la curva piena.
      expect(section).toContain('CTR < 0,6 × la CTR attesa');
      expect(section).not.toContain('| Path |');
    });

    it('la tabella dichiara il criterio di «sotto curva»', () => {
      const agg = aggregateFamilyRows(rows, { minImpressions: MIN_IMPRESSIONS });
      expect(renderBelowCurvePagesSection(agg.belowCurvePages)).toContain('Sotto curva = CTR < 0,6 × la CTR attesa');
    });

    it('lo state file riceve le prime cinque per click persi, con sei campi arrotondati', () => {
      const many = Array.from({ length: 12 }, (_, i) => ({
        path: `/s-${String(i).padStart(2, '0')}/`,
        clicks: 0,
        impressions: 100 + i,
        position: 3,
        ctr: 0,
        query: 'campo estraneo che non deve finire nello state',
      }));
      const agg = aggregateFamilyRows(many, { minImpressions: MIN_IMPRESSIONS });
      const forState = belowCurvePagesForState(agg.belowCurvePages);
      expect(BELOW_CURVE_STATE_PAGE_LIMIT).toBe(5);
      expect(forState).toHaveLength(BELOW_CURVE_STATE_PAGE_LIMIT);
      expect(forState.map((p: { path: string }) => p.path)).toEqual(['/s-11/', '/s-10/', '/s-09/', '/s-08/', '/s-07/']);
      for (const page of forState) {
        expect(Object.keys(page)).toEqual(['path', 'impressions', 'position', 'ctr', 'expectedCtr', 'lostClicks']);
      }
      expect(forState[0]).toEqual({
        path: '/s-11/',
        impressions: 111,
        position: 3,
        ctr: 0,
        expectedCtr: Number(expectedAt3.toFixed(4)),
        lostClicks: Number((111 * expectedAt3).toFixed(1)),
      });
      // Ordine per click persi, non per impressioni: stesso caso della tabella.
      const mixed = belowCurvePagesForState(aggregateFamilyRows(rows, { minImpressions: MIN_IMPRESSIONS }).belowCurvePages);
      expect(mixed.map((p: { path: string }) => p.path)).toEqual(['/mid-zero-ctr/', '/big-small-gap/']);
      expect(belowCurvePagesForState(undefined)).toEqual([]);
    });

    it('il monitor usa la proiezione e la sezione del modulo della curva', () => {
      // Il monitor esegue main() all'import: il cablaggio si controlla sul nome
      // delle due funzioni, il comportamento e' nei casi qui sopra.
      const monitor = readFileSync(join(__dirname, '..', 'scripts', 'monitor-seo-ctr-by-template.mjs'), 'utf8');
      expect(monitor).toContain('belowCurvePagesForState(');
      expect(monitor).toContain('renderBelowCurvePagesSection(');
    });
  });
});

describe('registro famiglie — il punto cieco degli alias di locale (follow-up #5964)', () => {
  // #5961: una famiglia `template` esiste in quattro URL, uno per locale. Se
  // il registro ne conosce solo lo slug italiano, gli altri tre rotolano su
  // come «famiglia non registrata» appena superano la soglia di volume, e la
  // misura CTR della famiglia e' fatta su un quarto del suo traffico.
  //
  // L'audit richiesto dal follow-up e' questo, e vale piu' di una risposta
  // scritta una volta: `guida-frontaliere`/`tasse-e-pensione` erano gli unici
  // due nominati, ma la domanda era se ALTRE entry avessero la stessa forma.
  // Qui la domanda si ripone da sola a ogni run.
  it('ogni famiglia `template` dichiara gli alias di locale', () => {
    const senzaAlias = SEO_CTR_FAMILIES
      .filter((f) => f.kind === 'template')
      .filter((f) => !(Array.isArray(f.pathAliases) && f.pathAliases.length > 0))
      .map((f) => f.id);
    expect(senzaAlias, 'famiglia template senza pathAliases: i locale non-IT rotoleranno su come famiglia nuova').toEqual([]);
  });

  it('le famiglie senza alias non sono template, e il motivo e nel registro', () => {
    // Il verso opposto dell'invariante sopra: cio' che NON ha alias deve avere
    // una ragione strutturale per non averne, non una dimenticanza.
    //  - `listing`: pagine editoriali indipendenti, nessun generator condiviso
    //    e nessuna variante di locale emessa;
    //  - `locale`: `/de/` e' un PREFISSO, non un template — un alias non
    //    vorrebbe dire niente.
    for (const f of SEO_CTR_FAMILIES) {
      if (Array.isArray(f.pathAliases) && f.pathAliases.length) continue;
      expect(['listing', 'locale'], `${f.id}: senza alias ma di kind ${f.kind}`).toContain(f.kind);
    }
  });

  it('nessun alias duplica il pathContains di un altra famiglia', () => {
    // Due famiglie che rivendicano lo stesso prefisso renderebbero
    // l'attribuzione delle impression dipendente dall'ordine dell'array.
    const visti = new Map();
    for (const f of SEO_CTR_FAMILIES) {
      for (const p of familyPathPrefixes(f)) {
        expect(visti.has(p), `prefisso ${p} rivendicato sia da ${visti.get(p)} sia da ${f.id}`).toBe(false);
        visti.set(p, f.id);
      }
    }
  });
});

describe('LOCALE_PATH_PREFIXES — la locale di default non ha prefisso (follow-up #5964)', () => {
  it('nessun prefisso `it` compare fra gli alias registrati', () => {
    // Il reviewer chiedeva se esista un URL con prefisso `it`.
    // `localePrefix()` in services/router.ts rende '' per 'it' e `/${locale}`
    // per gli altri tre: un `/it/…` non e' producibile by construction.
    // L'assunzione e' quindi corretta — e questo test e' cio' che se ne
    // accorgerebbe se il router cambiasse idea, perche' il primo sintomo
    // sarebbe un alias `/it/…` che entra nel registro.
    for (const f of SEO_CTR_FAMILIES) {
      for (const p of familyPathPrefixes(f)) {
        expect(p.startsWith('/it/'), `${f.id}: alias con prefisso it — LOCALE_PATH_PREFIXES non lo strippa`).toBe(false);
      }
    }
  });

  it('il router non emette prefisso per la locale di default', () => {
    const src = readFileSync(new URL('../services/router.ts', import.meta.url), 'utf-8');
    // Se questa riga cambia, `LOCALE_PATH_PREFIXES` va riaperta insieme.
    expect(src).toMatch(/function localePrefix\([^)]*\)[^{]*\{\s*return locale === 'it' \? '' : `\/\$\{locale\}`;/);
  });
});

describe('registro auto-registrato (issue #7174)', () => {
  const FIXTURE_DIR = mkdtempSync(join(tmpdir(), 'seo-ctr-auto-'));
  const fixture = (name: string, content: string) => {
    const p = join(FIXTURE_DIR, name);
    writeFileSync(p, content, 'utf8');
    return p;
  };

  it('legge le famiglie auto-registrate da un file JSON', () => {
    const path = fixture(
      'ok.json',
      JSON.stringify([{ id: 'find-jobs-valais', pathContains: '/find-jobs-valais/', kind: 'template' }]),
    );
    expect(loadAutoRegisteredFamilies(path)).toHaveLength(1);
  });

  it('degrada a lista vuota su file assente o corrotto invece di rompere i consumer', () => {
    expect(loadAutoRegisteredFamilies(join(FIXTURE_DIR, 'non-esiste.json'))).toEqual([]);
    expect(loadAutoRegisteredFamilies(fixture('rotto.json', '{ non json'))).toEqual([]);
    expect(loadAutoRegisteredFamilies(fixture('oggetto.json', '{"families":[]}'))).toEqual([]);
  });

  it('il registro versionato è un array valido', () => {
    expect(Array.isArray(loadAutoRegisteredFamilies(AUTO_FAMILIES_PATH))).toBe(true);
  });

  it('unisce le auto in coda alle manuali', () => {
    const manual = [{ id: 'm', pathContains: '/manuale/', kind: 'template' }];
    const auto = [{ id: 'a', pathContains: '/auto/', kind: 'template' }];
    expect(mergeRegisteredFamilies(manual, auto).map((f) => f.id)).toEqual(['m', 'a']);
  });

  it('scarta una auto che rivendica un prefisso già registrato a mano', () => {
    // Il caso reale: un umano registra /cerca-lavoro-zurigo/ con i suoi alias
    // (#7172) dopo che una vecchia auto ne conosceva un solo slug. Contare due
    // volte lo stesso prefisso gonfierebbe le impression della famiglia.
    const manual = [
      {
        id: 'cerca-lavoro-zurigo',
        pathContains: '/cerca-lavoro-zurigo/',
        pathAliases: ['/find-jobs-zurich/', '/jobs-in-zurich/'],
        kind: 'template',
      },
    ];
    const auto = [{ id: 'find-jobs-zurich', pathContains: '/find-jobs-zurich/', kind: 'template' }];
    expect(mergeRegisteredFamilies(manual, auto)).toHaveLength(1);
  });

  it('una volta registrata, la famiglia non viene più riscoperta — nessuna nuova issue umana', () => {
    // L'invariante che la issue #7174 misura: "0 nuove issue famiglia non
    // censita per famiglie riconducibili a un generator noto".
    const rows = [
      { path: '/find-jobs-valais/', clicks: 400, impressions: 90_000, position: 8, ctr: 0.044 },
    ];
    const manual = [{ id: 'x', pathContains: '/altro/', kind: 'template' }];

    const before = discoverUnregisteredFamilies(rows, { families: manual });
    expect(before.map((c) => c.pathContains)).toEqual(['/find-jobs-valais/']);

    const classified = classifyUnregisteredFamilyCandidate(before[0]);
    expect(classified.kind).toBe('template');

    const after = discoverUnregisteredFamilies(rows, {
      families: mergeRegisteredFamilies(manual, [classified.family]),
    });
    expect(after).toEqual([]);
  });

  it('un path senza mapping resta unknown: quello sì apre issue umana', () => {
    const result = classifyUnregisteredFamilyCandidate({
      pathContains: '/qualcosa-di-mai-visto/',
      impressions90d: 80_000,
    });
    expect(result.kind).toBe('unknown');
    expect(result.family).toBeNull();
  });
});

// `consecutiveBelowRuns` e' pubblicato come «controlli settimanali
// consecutivi». Finche' contava ogni run, un dispatch manuale lo muoveva in
// entrambe le direzioni: misurato il 2026-10-03, a sei giorni dal cron, due
// famiglie da 4 a 5, una da 1 a 2 (con issue aperta un giorno prima del
// controllo settimanale) e una da 3 a 0 (serie cancellata).
describe('contatore del monitor CTR: un controllo conteggiato per cadenza', () => {
  const BASE_MS = Date.parse('2026-01-04T16:00:00.000Z');
  const HOUR_MS = 3_600_000;
  const at = (days: number, hours = 0) => new Date(BASE_MS + days * 24 * HOUR_MS + hours * HOUR_MS).toISOString();
  const lastCounted = at(0);

  it('conta il primo controllo di una famiglia mai vista', () => {
    expect(nextCtrMonitorCounter(undefined, { belowTarget: true, nowIso: at(0) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 1, lastCountedIso: at(0) });
    expect(nextCtrMonitorCounter({ consecutiveBelowRuns: 0 }, { belowTarget: false, nowIso: at(0) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 0, lastCountedIso: at(0) });
  });

  it('alla cadenza settimanale incrementa sotto target e azzera a target', () => {
    const prior = { consecutiveBelowRuns: 3, lastCountedIso: lastCounted, lastCheckedIso: lastCounted };
    expect(nextCtrMonitorCounter(prior, { belowTarget: true, nowIso: at(7) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 4, lastCountedIso: at(7) });
    expect(nextCtrMonitorCounter(prior, { belowTarget: false, nowIso: at(7) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 0, lastCountedIso: at(7) });
  });

  it.each([
    ['sotto target', true],
    ['a target', false],
  ])('un controllo fuori cadenza non muove il contatore (%s)', (_label, belowTarget) => {
    const prior = { consecutiveBelowRuns: 3, lastCountedIso: lastCounted, lastCheckedIso: lastCounted };
    for (const nowIso of [at(0, 1), at(1), at(5, 23)]) {
      expect(nextCtrMonitorCounter(prior, { belowTarget, nowIso }))
        .toEqual({ counted: false, consecutiveBelowRuns: 3, lastCountedIso: lastCounted });
    }
  });

  it('regge il ritardo di una run schedulata in entrambe le direzioni', () => {
    // Cron partito con 20 ore di ritardo, quello dopo puntuale: 6 giorni e 4 ore.
    const late = { consecutiveBelowRuns: 1, lastCountedIso: at(0, 20) };
    expect(nextCtrMonitorCounter(late, { belowTarget: true, nowIso: at(7) }).counted).toBe(true);
    // Cron puntuale, quello dopo in ritardo: piu' di sette giorni.
    expect(nextCtrMonitorCounter({ consecutiveBelowRuns: 1, lastCountedIso: lastCounted }, { belowTarget: true, nowIso: at(7, 20) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 2, lastCountedIso: at(7, 20) });
    // Il confine e' incluso.
    expect(nextCtrMonitorCounter({ consecutiveBelowRuns: 1, lastCountedIso: lastCounted }, {
      belowTarget: true,
      nowIso: at(CTR_MONITOR_MIN_COUNTED_INTERVAL_DAYS),
    }).counted).toBe(true);
  });

  it('un controllo fuori cadenza non sposta la cadenza: il cron successivo conta', () => {
    const prior = { consecutiveBelowRuns: 1, lastCountedIso: lastCounted, lastCheckedIso: lastCounted };
    const manual = nextCtrMonitorCounter(prior, { belowTarget: true, nowIso: at(5, 22) });
    expect(manual.counted).toBe(false);
    const afterManual = { consecutiveBelowRuns: manual.consecutiveBelowRuns, lastCountedIso: manual.lastCountedIso, lastCheckedIso: at(5, 22) };
    expect(nextCtrMonitorCounter(afterManual, { belowTarget: true, nowIso: at(7) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 2, lastCountedIso: at(7) });
  });

  it('usa lastCheckedIso come ancora per lo stato precedente a lastCountedIso', () => {
    const legacy = { consecutiveBelowRuns: 4, lastCheckedIso: lastCounted };
    expect(ctrMonitorCountedAnchor(legacy)).toBe(lastCounted);
    expect(nextCtrMonitorCounter(legacy, { belowTarget: true, nowIso: at(1) }))
      .toEqual({ counted: false, consecutiveBelowRuns: 4, lastCountedIso: lastCounted });
    expect(nextCtrMonitorCounter(legacy, { belowTarget: true, nowIso: at(7) }).consecutiveBelowRuns).toBe(5);
    expect(ctrMonitorCountedAnchor(undefined)).toBeNull();
    expect(ctrMonitorCountedAnchor({ lastCountedIso: at(3), lastCheckedIso: at(4) })).toBe(at(3));
  });

  // Il ramo di errore del monitor scrive `lastCheckedIso` (il controllo c'e'
  // stato) e riporta l'ancora cosi' com'era. Per una famiglia mai conteggiata
  // l'ancora e' `null`, ed e' un `null` SCRITTO: non deve ricadere su
  // `lastCheckedIso`, altrimenti il controllo valido che segue un errore
  // risulta fuori cadenza per sei giorni.
  it('un null esplicito in lastCountedIso vuol dire «mai conteggiato», non «campo assente»', () => {
    const afterFirstError = { consecutiveBelowRuns: 1, lastCountedIso: null, lastCheckedIso: at(0) };
    expect(ctrMonitorCountedAnchor(afterFirstError)).toBeNull();
    expect(nextCtrMonitorCounter(afterFirstError, { belowTarget: true, nowIso: at(0, 1) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 2, lastCountedIso: at(0, 1) });
  });

  it('errore GSC e poi controllo valido: la famiglia nuova conta, quella gia\' conteggiata resta in cadenza', () => {
    // Stessa scrittura del ramo di errore: { ...prior, lastCheckedIso, lastCountedIso: ancora(prior) }.
    const errorWrite = (prior: Record<string, unknown>, nowIso: string) => ({
      ...prior,
      lastCheckedIso: nowIso,
      lastCountedIso: ctrMonitorCountedAnchor(prior),
    });

    const neverSeen = errorWrite({ consecutiveBelowRuns: 0 }, at(0));
    expect(neverSeen.lastCountedIso).toBeNull();
    expect(nextCtrMonitorCounter(neverSeen, { belowTarget: true, nowIso: at(0, 2) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 1, lastCountedIso: at(0, 2) });

    // Stato vecchio (senza il campo), conteggiato una settimana prima: l'errore
    // del cron non sposta l'ancora, il re-run del giorno dopo conta.
    const legacyThenError = errorWrite({ consecutiveBelowRuns: 3, lastCheckedIso: at(0) }, at(7));
    expect(legacyThenError.lastCountedIso).toBe(at(0));
    expect(nextCtrMonitorCounter(legacyThenError, { belowTarget: true, nowIso: at(8) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 4, lastCountedIso: at(8) });

    // Conteggiata ieri, errore oggi: il re-run di oggi resta fuori cadenza.
    const countedThenError = errorWrite({ consecutiveBelowRuns: 3, lastCountedIso: at(6), lastCheckedIso: at(6) }, at(7));
    expect(nextCtrMonitorCounter(countedThenError, { belowTarget: true, nowIso: at(7, 1) }))
      .toEqual({ counted: false, consecutiveBelowRuns: 3, lastCountedIso: at(6) });
  });

  it("un'ancora illeggibile o nel futuro non congela il contatore", () => {
    expect(nextCtrMonitorCounter({ consecutiveBelowRuns: 2, lastCountedIso: 'non una data' }, { belowTarget: true, nowIso: at(0) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 3, lastCountedIso: at(0) });
    expect(nextCtrMonitorCounter({ consecutiveBelowRuns: 2, lastCountedIso: at(30) }, { belowTarget: true, nowIso: at(0) }))
      .toEqual({ counted: true, consecutiveBelowRuns: 3, lastCountedIso: at(0) });
    expect(() => nextCtrMonitorCounter({}, { belowTarget: true, nowIso: 'ieri' })).toThrow(TypeError);
  });

  it("ignora un contatore precedente che non e' un intero positivo", () => {
    for (const bad of [undefined, null, -2, 1.5, '3', Number.NaN]) {
      expect(nextCtrMonitorCounter({ consecutiveBelowRuns: bad as never, lastCountedIso: lastCounted }, { belowTarget: true, nowIso: at(7) })
        .consecutiveBelowRuns).toBe(1);
    }
  });

  // Replay dell'incidente con gli istanti reali: ultimo cron il 27-09 alle
  // 19:41Z, dispatch manuale il 03-10 alle 17:22Z, cron successivo il 04-10.
  it('replay del 2026-10-03: il dispatch manuale non conta, il cron della domenica si', () => {
    const lastCron = '2026-09-27T19:41:06.796Z';
    const manualDispatch = '2026-10-03T17:22:17.500Z';
    const sundayCron = '2026-10-04T16:05:00.000Z';
    const families: Array<[number, boolean]> = [[4, true], [1, true], [3, false]];
    for (const [runs, belowTarget] of families) {
      const prior = { consecutiveBelowRuns: runs, lastCheckedIso: lastCron };
      const manual = nextCtrMonitorCounter(prior, { belowTarget, nowIso: manualDispatch });
      expect(manual).toEqual({ counted: false, consecutiveBelowRuns: runs, lastCountedIso: lastCron });
      const sunday = nextCtrMonitorCounter(
        { consecutiveBelowRuns: manual.consecutiveBelowRuns, lastCountedIso: manual.lastCountedIso, lastCheckedIso: manualDispatch },
        { belowTarget: true, nowIso: sundayCron },
      );
      expect(sunday).toEqual({ counted: true, consecutiveBelowRuns: runs + 1, lastCountedIso: sundayCron });
    }
  });

  it('il monitor delega il contatore e apre o commenta la issue solo su un controllo conteggiato', () => {
    const monitor = readFileSync(join(__dirname, '..', 'scripts', 'monitor-seo-ctr-by-template.mjs'), 'utf8');
    expect(monitor).toContain('nextCtrMonitorCounter(prior, { belowTarget, nowIso })');
    expect(monitor).not.toMatch(/consecutiveBelowRuns\s*\|\|\s*0\)\s*\+\s*1/);
    expect(monitor).toContain('if (counted && consecutiveBelowRuns >= CONSECUTIVE_RUNS_TO_ESCALATE)');
    expect(monitor).toContain('lastCountedIso: ctrMonitorCountedAnchor(prior)');
    expect(monitor).toMatch(/lastCheckedIso: nowIso,\n\s+lastCountedIso,\n/);
  });
});

describe('ctrFamilyRecovered — the monitor closes the family issue only on a counted, measured recovery (11547 class)', () => {
  it('a counted check at or above target with a measured CTR is a recovery', () => {
    expect(ctrFamilyRecovered({ counted: true, ctr: 0.031, target: 0.03 })).toBe(true);
    expect(ctrFamilyRecovered({ counted: true, ctr: 0.03, target: 0.03 })).toBe(true);
  });

  it('below target, off cadence or unmeasured is not', () => {
    expect(ctrFamilyRecovered({ counted: true, ctr: 0.02, target: 0.03 })).toBe(false);
    expect(ctrFamilyRecovered({ counted: false, ctr: 0.05, target: 0.03 })).toBe(false);
    expect(ctrFamilyRecovered({ counted: true, ctr: null, target: 0.03 })).toBe(false);
    expect(ctrFamilyRecovered({ counted: true, ctr: 0.05, target: null })).toBe(false);
  });

  it('awaits and catches a rejected recovery resolver', () => {
    const monitor = readFileSync(join(__dirname, '..', 'scripts', 'monitor-seo-ctr-by-template.mjs'), 'utf8');
    expect(monitor).toMatch(
      /try \{\s*const \{ resolveGithubIssue \} = await import\('[^']+'\);\s*await resolveGithubIssue\(ctrBelowTargetTitle\(family\),[\s\S]*?\}\s*catch \(err\)/,
    );
  });
});
