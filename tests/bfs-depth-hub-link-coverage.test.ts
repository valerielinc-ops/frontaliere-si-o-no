/**
 * `audit:max-bfs-depth` Causa B, pinned at the three seams that produced it
 * (issue #5434).
 *
 * The audit measures a property of the LINK GRAPH, and the graph only exists
 * after a full build — so the failure mode is a page family that is emitted,
 * sitemapped, and rendered perfectly while being reachable by nobody. Nothing
 * in the type system or the per-plugin tests could see it: each of the three
 * defects below is locally correct code.
 *
 *   1. `borderMunicipalityPagesPlugin` emitted and sitemapped all 320 corridor
 *      comuni but its hub linked a 16-name literal (`CANDIDATE_HUB_LINKS`).
 *      304 pages had no inbound link at all.
 *   2. `eventsSeoPagesPlugin` capped its comune hubs at 80 event CARDS and
 *      dropped the tail. In the two buckets over the cap that orphaned 689
 *      event pages — the cap was doing double duty as a display-density
 *      measure and, unintentionally, as a reachability cliff.
 *   3. The home shell (`index.html`) is the BFS root. `/eventi/` was not on it,
 *      so the whole events family entered one hop lower than it needed to and
 *      130 pages sat past `maxDepth`; the border-comuni hub had exactly ONE
 *      indexable depth-1 inbound (`/vivere-in-ticino/confronta-asili-nido/`),
 *      because its "official" door `/guida-frontaliere/comuni-di-frontiera/` is
 *      `noindex,follow`; both reachability auditors must follow that bridge
 *      because it remains crawlable despite being excluded from the index.
 *
 * These assert the INVARIANT ("every emitted page of the family is linked from
 * its hub"), not the counts of the day, so they keep holding as the corpus
 * grows — which is the point: both defects arrived through growth, not through
 * an edit to the linking code.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHubPatch } from '../build-plugins/borderMunicipalityPagesPlugin';
import { borderMunicipalityPathFor } from '../build-plugins/borderMunicipalityData';
import {
  renderComunePage,
  renderOtherEventsPage,
  renderHubPage,
  pathForEventDetail,
  renderOverflowLadderPage,
  overflowLadderPageCount,
  overflowLadderPath,
  indexableLadderPages,
  buildSitemap,
  pathFor,
  cantonLadders,
  sitemapLadders,
} from '../build-plugins/eventsSeoPagesPlugin';
import { MIN_INDEXABLE_WORDS } from '../build-plugins/constants';

type EventFixture = Parameters<typeof renderComunePage>[0]['events'][number];
type EventLocale = Parameters<typeof renderComunePage>[0]['locale'];
type EventDetailHref = NonNullable<Parameters<typeof renderComunePage>[0]['detailHref']>;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = mkdtempSync(path.join(os.tmpdir(), 'bfs-hub-links-'));

/**
 * Every internal `href` in a blob of HTML, de-duplicated.
 *
 * Both quoted and bare attribute values: `buildSeoPageHtml()` runs the finished
 * page through a minifier that drops quotes around values with no whitespace,
 * so a `href="…"`-only pattern silently matches NOTHING on a rendered page —
 * and an emptied `Set` makes every "is X linked" assertion below fail in a way
 * that looks like the fix regressed. Same trap as `data-…="1"`, see MARKER_RE.
 */
function hrefs(html: string): Set<string> {
  const out = new Set<string>();
  for (const m of html.matchAll(/href=(?:"(\/[^"]*)"|(\/[^\s>]+))/g)) out.add(m[1] ?? m[2]);
  return out;
}

/** Matches the overflow-index marker whether or not the minifier kept quotes. */
const MARKER_RE = /data-events-overflow-index=["']?1/;

// ── 1. border comuni hub ────────────────────────────────────────────────────

/**
 * Deliberately includes names that are NOT in `CANDIDATE_HUB_LINKS` and spans
 * two provinces: the old code linked only the shortlist, so a fixture made only
 * of shortlist names would pass against the bug.
 */
const MUNICIPALITIES = [
  { name: 'Como', province: 'CO', lat: 45.808, lng: 9.085, distanceKm: 5.1, fascia: 1 },
  { name: 'Cernobbio', province: 'CO', lat: 45.842, lng: 9.076, distanceKm: 3.4, fascia: 1 },
  { name: 'Grandate', province: 'CO', lat: 45.777, lng: 9.05, distanceKm: 9.8, fascia: 2 },
  { name: 'Olgiate Comasco', province: 'CO', lat: 45.783, lng: 8.968, distanceKm: 12.2, fascia: 2 },
  { name: 'Varese', province: 'VA', lat: 45.821, lng: 8.825, distanceKm: 11.4, fascia: 1 },
  { name: 'Gavirate', province: 'VA', lat: 45.844, lng: 8.716, distanceKm: 18.9, fascia: 2 },
  { name: 'Besozzo', province: 'VA', lat: 45.852, lng: 8.663, distanceKm: 21.3, fascia: 3 },
];

describe('border-comuni hub links every comune the plugin emits (#5434)', () => {
  const html = buildHubPatch(MUNICIPALITIES as never);
  const linked = hrefs(html);

  it('links every input comune, not just the editorial shortlist', () => {
    const missing = MUNICIPALITIES.filter((m) => !linked.has(borderMunicipalityPathFor('it', m.name))).map((m) => m.name);
    expect(missing).toEqual([]);
  });

  it('covers comuni outside CANDIDATE_HUB_LINKS — the actual 304-page regression', () => {
    // Grandate/Olgiate/Gavirate/Besozzo are in no shortlist; before the fix
    // these were emitted, sitemapped, and linked from nowhere.
    for (const name of ['Grandate', 'Olgiate Comasco', 'Gavirate', 'Besozzo']) {
      expect(linked.has(borderMunicipalityPathFor('it', name))).toBe(true);
    }
  });

  it('groups the full index by province', () => {
    expect(html).toContain('data-border-municipality-index="1"');
    expect(html).toContain('>Como (4)</th>');
    expect(html).toContain('>Varese (3)</th>');
  });

  it('keeps the compact list form instead of rendering a card for every comune', () => {
    // MARGINAL cost, not average: the section's fixed chrome (headings, intro
    // copy, the 16 shortlist cards) dwarfs a 7-comune fixture and would make an
    // average-based assertion meaningless. What matters at 320 comuni is what
    // ONE more comune costs, and that number separates a table row (~150 B, with
    // province, distance and crossing) from a card (~240 B) unambiguously.
    const bigger = buildHubPatch([
      ...MUNICIPALITIES,
      { name: 'Appiano Gentile', province: 'CO', lat: 45.735, lng: 8.978, distanceKm: 15.6, fascia: 3 },
    ] as never);
    const marginal = Buffer.byteLength(bigger) - Buffer.byteLength(html);
    expect(marginal).toBeGreaterThan(0);
    expect(marginal).toBeLessThan(200);
  });
});

// ── 2. events comune hub / other-events sentinel ────────────────────────────

const BASE_EVENT = {
  id: 'e:0',
  title: 'Concerto',
  startDate: '2026-07-04',
  endDate: '2026-07-04',
  category: 'musica',
  venue: 'Sala comunale',
  comune: 'Lugano',
  canton: 'TI',
  url: 'https://example.org/e/0',
  sourceKey: 'guidle',
  sourceName: 'Guidle',
  description: 'Un concerto della stagione estiva con ingresso libero e programma dedicato al repertorio romantico.',
};

/** `EVENT_CARD_CAP` is 80; 95 puts 15 events past it. */
const MANY = Array.from({ length: 95 }, (_, i) => ({
  ...BASE_EVENT,
  id: `e:${i}`,
  title: `Evento numero ${i}`,
  startDate: `2026-07-${String((i % 27) + 1).padStart(2, '0')}`,
}));

const eventDetailHref = (e: { id: string }) => pathForEventDetail('it', 'Lugano', `slug-${e.id.replace(':', '-')}`);

const ISSUE_20954_EVENT_SAMPLE = [
  { canton: 'AG', comune: 'Baden', slug: 'creazione-di-candele-nella-yurta-in-piazza-della-2026-11-20', startDate: '2026-11-20' },
  { canton: 'BE', comune: 'Bern', slug: 'hedwig-hayoz-hafeli-seelenfutter-teil-ii-2026-10-01', startDate: '2026-10-01' },
  { canton: 'BE', comune: 'Bern', slug: 'ausbildung-atemtherapie-2026-10-16', startDate: '2026-10-16' },
  { canton: 'BE', comune: 'Bern', slug: 'philipp-moll-sunday-12pm-jazz-2026-10-18', startDate: '2026-10-18' },
  { canton: 'BE', comune: 'Bern', slug: 'loredana-kilian-warum-ist-sie-er-so-2026-11-06', startDate: '2026-11-06' },
] as const;

const EVENT_LOCALES = ['it', 'en', 'de', 'fr'] as const;

describe('events hubs link their whole event list past the card cap (#5434)', () => {
  it('a comune hub with 95 events links all 95 detail pages', () => {
    const { html } = renderComunePage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: MANY as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(['2026-07-04', '2026-07-05']),
      distDir,
      detailHref: eventDetailHref as never,
    });
    const linked = hrefs(html);
    const missing = MANY.filter((e) => !linked.has(eventDetailHref(e))).map((e) => e.id);
    expect(missing).toEqual([]);
    expect(html).toMatch(MARKER_RE);
  });

  it('keeps the original 20 stale event detail URLs reachable after future cards move ahead (#20954)', () => {
    const dateStamp = '2026-12-03';
    const expectedPaths = ISSUE_20954_EVENT_SAMPLE.flatMap((event) => EVENT_LOCALES.map((locale) =>
      pathForEventDetail(locale, event.comune, event.slug, event.canton)));
    expect(expectedPaths).toHaveLength(20);

    for (const bucket of [
      { canton: 'AG', comune: 'Baden' },
      { canton: 'BE', comune: 'Bern' },
    ]) {
      const samples = ISSUE_20954_EVENT_SAMPLE.filter((event) => event.canton === bucket.canton);
      const events: EventFixture[] = [
        ...samples.map((event): EventFixture => ({
          ...BASE_EVENT,
          id: `issue-20954:${event.slug}`,
          title: event.slug,
          startDate: event.startDate,
          endDate: event.startDate,
          comune: bucket.comune,
          canton: bucket.canton,
        })),
        ...Array.from({ length: 80 }, (_, i): EventFixture => ({
          ...BASE_EVENT,
          id: `issue-20954-future:${bucket.canton}:${i}`,
          title: `Upcoming event ${bucket.canton} ${i}`,
          startDate: '2026-12-04',
          endDate: '2026-12-04',
          comune: bucket.comune,
          canton: bucket.canton,
        })),
      ];
      const slugById = new Map<string, string>();
      for (const event of events) {
        slugById.set(
          event.id,
          event.id.startsWith('issue-20954:')
            ? event.id.slice('issue-20954:'.length)
            : event.id.replace(/:/g, '-'),
        );
      }

      for (const locale of EVENT_LOCALES) {
        const detailHref: EventDetailHref = (event) => {
          const slug = slugById.get(event.id);
          if (slug === undefined) throw new Error(`Missing fixture slug for event ${event.id}`);
          return pathForEventDetail(locale, bucket.comune, slug, bucket.canton);
        };
        const { html } = renderComunePage({
          locale,
          canton: bucket.canton,
          comune: bucket.comune,
          events,
          dateStamp,
          weekendDays: new Set<string>(),
          distDir,
          detailHref,
        });
        const linked = hrefs(html);
        const missing = samples.map((event) => pathForEventDetail(locale, event.comune, event.slug, event.canton))
          .filter((href) => !linked.has(href));
        expect({ locale, canton: bucket.canton, missing }).toEqual({ locale, canton: bucket.canton, missing: [] });
      }
    }
  });

  it('the other-events sentinel — the largest bucket in the corpus — does the same', () => {
    const { html } = renderOtherEventsPage({
      locale: 'it',
      canton: 'TI',
      events: MANY.map((e) => ({ ...e, comune: undefined })) as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(['2026-07-04', '2026-07-05']),
      distDir,
      detailHref: eventDetailHref as never,
    });
    const linked = hrefs(html);
    const missing = MANY.filter((e) => !linked.has(eventDetailHref(e))).map((e) => e.id);
    expect(missing).toEqual([]);
  });

  /**
   * The sentinel bucket carries its own, lower `OTHER_EVENTS_CARD_CAP` (24)
   * because 80 cards on the largest page in the corpus were ~111 KB of markup
   * on their own (issue #7331). The cut is a presentation decision, so it is
   * only legitimate while reachability is untouched: fewer cards must mean
   * MORE overflow rows, never fewer linked events. That is the #5434 invariant
   * again, and it is precisely what stops "make the page lighter" from being
   * implemented by dropping events.
   */
  it('the sentinel renders a smaller card block than a comune hub, and links the same events', () => {
    const otherEvents = MANY.map((e) => ({ ...e, comune: undefined }));
    const { html: sentinel } = renderOtherEventsPage({
      locale: 'it',
      canton: 'TI',
      events: otherEvents as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(['2026-07-04', '2026-07-05']),
      distDir,
      detailHref: eventDetailHref as never,
    });
    const { html: hub } = renderComunePage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: MANY as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(['2026-07-04', '2026-07-05']),
      distDir,
      detailHref: eventDetailHref as never,
    });

    // Minifier-tolerant on purpose: `class="ev-card group"` keeps its quotes
    // (it has whitespace), `class="ev-lnk"` does NOT — a quoted-only pattern
    // matches zero overflow rows and the invariant below passes vacuously.
    const cards = (html: string) => html.match(/<article class=["']?ev-card/g)?.length ?? 0;
    const overflowRows = (html: string) => html.match(/<a class=["']?ev-lnk/g)?.length ?? 0;

    expect(cards(sentinel)).toBe(24);
    // The hub cap is deliberately NOT lowered — cards are the discovery
    // surface there, and its pages are nowhere near the byte budget.
    expect(cards(hub)).toBe(80);

    // Every event is still exactly once on the page: carded or listed.
    expect(cards(sentinel) + overflowRows(sentinel)).toBe(MANY.length);
    expect(hrefs(sentinel).size).toBeGreaterThanOrEqual(MANY.length);
  });

  it('renders no overflow block when the list fits under the cap', () => {
    const { html } = renderComunePage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: MANY.slice(0, 12) as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set<string>(),
      distDir,
      detailHref: eventDetailHref as never,
    });
    expect(html).not.toMatch(MARKER_RE);
  });
});

// ── 3. the BFS root ────────────────────────────────────────────────────────

/**
 * `scripts/audit-bfs-depth.mjs` starts its walk at `dist/index.html`, which is
 * built from this file. Both hrefs below are load-bearing depth-1 entry points,
 * NOT decoration — losing either one pushes a whole family back over `maxDepth`
 * (see the header). Kept as a literal string check on the source shell because
 * that is the artefact the audit reads.
 */
describe('the home shell carries the two depth-1 entry points the audit needs (#5434)', () => {
  const INDEX_HTML = readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  it('links /eventi/ — /vivere-in-ticino/ is NOT a substitute, it is one hop lower', () => {
    expect(INDEX_HTML).toContain('href="/eventi/"');
  });

  it('links the border-comuni hub directly, so it does not hang off a single inbound', () => {
    expect(INDEX_HTML).toContain('href="/vivere-in-ticino/comuni-di-frontiera/"');
  });
});

// ── 4. the overflow ladder ──────────────────────────────────────────────────

/**
 * The overflow ladder (issue #7329) keeps each page navigable by moving rows
 * past `OVERFLOW_ROWS_PER_PAGE` onto `<bucket>/page-N/`. That trade is only
 * legitimate while reachability is untouched — the same bargain the sentinel's
 * lower card cap makes above — and here it is sharper: a ladder page is the
 * ONLY inbound of every row it carries.
 *
 * Both reachability auditors must follow `noindex,follow` pages and stop only
 * at an explicit `nofollow` barrier. A noindex ladder therefore does not
 * re-orphan every row it was built to carry. These structural assertions keep
 * the page ladder covered independently of the full-build audits.
 */
describe('the overflow ladder keeps the rows it carries reachable (#7329)', () => {
  /**
   * Large enough to span a real ladder: past the cap the remainder must exceed
   * `OVERFLOW_ROWS_PER_PAGE` (300) or there is no page 2 to assert about, and a
   * fixture that never builds one would pass against the bug.
   */
  const LADDER_EVENTS: EventFixture[] = Array.from({ length: 700 }, (_, i) => ({
    id: `ev:${i}`,
    title: `Concerto della banda cittadina numero ${i}`,
    startDate: `2026-07-${String((i % 27) + 1).padStart(2, '0')}`,
    url: `https://events.example.test/ladder-${i}`,
    category: 'musica',
    venue: 'Centro polivalente comunale',
    canton: 'altri-cantoni',
    sourceKey: 'guidle',
    sourceName: 'Guidle',
  }));

  /** Mirrors the sentinel bucket's own lower cap; passed explicitly so this
   *  test states its scenario instead of pinning the plugin's constant. */
  const CAP = 24;
  const ladderHref: EventDetailHref = (e) =>
    pathForEventDetail('it', 'altri-eventi', `slug-${e.id.replace(':', '-')}`, 'altri-cantoni');

  const pageCount = overflowLadderPageCount(LADDER_EVENTS, CAP, '2026-09-04', ladderHref);

  const ladderPage = (page: number) =>
    renderOverflowLadderPage({
      locale: 'it',
      canton: 'altri-cantoni',
      comune: undefined,
      events: LADDER_EVENTS,
      cap: CAP,
      page,
      dateStamp: '2026-09-04',
      distDir,
      detailHref: ladderHref,
    });

  /**
   * Minifier-tolerant, same trap as `hrefs()` and `MARKER_RE`: `index,follow`
   * carries no whitespace, so the quotes around it are dropped on the rendered
   * page and a `content="…"`-only pattern matches nothing.
   */
  const robotsOf = (html: string) =>
    html.match(/<meta[^>]*\bname=["']?robots["']?[^>]*\bcontent=(?:"([^"]*)"|([^\s>]+))/i)?.slice(1).find(Boolean) ?? '';

  it('builds a real ladder for the fixture — otherwise the rest asserts nothing', () => {
    expect(pageCount).toBeGreaterThan(1);
  });

  it('renders ladder pages indexable — a noindex ladder re-orphans every row it carries', () => {
    // Parity with the base page, not a literal: the plugin expands the gate's
    // `index,follow` into a full directive string (`max-snippet:-1`, …) shared
    // by every template, so pinning the literal here would fail the day that
    // preview policy changes for reasons that have nothing to do with #7329.
    // What must hold is that the ladder is not the odd one out.
    const { html: base } = renderOtherEventsPage({
      locale: 'it',
      canton: 'altri-cantoni',
      events: LADDER_EVENTS,
      dateStamp: '2026-09-04',
      weekendDays: new Set(['2026-07-04', '2026-07-05']),
      distDir,
      detailHref: ladderHref,
    });
    const baseRobots = robotsOf(base);
    expect(baseRobots).toMatch(/^index\b/);

    for (let page = 2; page <= pageCount; page += 1) {
      const robots = robotsOf(ladderPage(page).html);
      expect(robots).not.toMatch(/\bnoindex\b/);
      expect(robots).toBe(baseRobots);
    }
  });

  it('links every event past the cap across the base page and its ladder', () => {
    const { html: base } = renderOtherEventsPage({
      locale: 'it',
      canton: 'altri-cantoni',
      events: LADDER_EVENTS,
      dateStamp: '2026-09-04',
      weekendDays: new Set(['2026-07-04', '2026-07-05']),
      distDir,
      detailHref: ladderHref,
    });

    const linked = hrefs(base);
    for (let page = 2; page <= pageCount; page += 1) {
      for (const href of hrefs(ladderPage(page).html)) linked.add(href);
    }

    const missing = LADDER_EVENTS.filter((e) => !linked.has(ladderHref(e))).map((e) => e.id);
    expect(missing).toEqual([]);
  });

  it('uses one future-first order for mixed-date ladder counts, rows, and OG metadata', () => {
    const mixedDateEvents: EventFixture[] = Array.from({ length: 315 }, (_, i) => {
      const staleEvent: EventFixture = {
        id: `stale:${i}`,
        title: `Evento passato ${i}`,
        startDate: `2026-07-${String((i % 27) + 1).padStart(2, '0')}`,
        url: `https://events.example.test/stale-${i}`,
        category: 'musica',
        venue: 'Centro polivalente comunale',
        canton: 'altri-cantoni',
        sourceKey: 'guidle',
        sourceName: 'Guidle',
        ...(i === 9 ? {
          imageUrl: '/images/events/library/event-musica-ticino-confine-primavera-estate.webp',
          imageAssetId: 'event-musica-ticino-confine-primavera-estate',
          imageAssetSha256: 'a'.repeat(64),
          imageLicense: 'generated-provider',
          imageLicenseUrl: 'https://openai.com/policies/terms-of-use/',
          imageCredit: 'frontaliereticino.ch',
          imageProvider: 'openai-codex',
        } : {}),
      };
      const futureEvent: EventFixture = {
        id: `future:${i}`,
        title: `Evento futuro ${i}`,
        startDate: '2026-09-10',
        url: `https://events.example.test/future-${i}`,
        category: 'musica',
        venue: 'Centro polivalente comunale',
        canton: 'altri-cantoni',
        sourceKey: 'guidle',
        sourceName: 'Guidle',
      };

      return [staleEvent, futureEvent];
    }).flat();
    const mixedHref: EventDetailHref = (event) => {
      // These future rows are visible-card candidates and intentionally lack
      // detail pages. When ordering differs, whether they consume the card cap
      // changes the linkable overflow population from 606 to 594, crossing the
      // 600-row boundary between two and three ladder pages.
      if (/^future:(?:[0-9]|1[0-9]|2[0-3])$/.test(event.id)) return null;
      return ladderHref(event);
    };
    const mixedLadderPageCount = overflowLadderPageCount(
      mixedDateEvents,
      CAP,
      '2026-09-04',
      mixedHref,
    );
    const mixedDetailHrefs = new Set(
      mixedDateEvents.map((event) => mixedHref(event)).filter((href): href is string => href !== null),
    );
    const eventHrefsInOverflow = (html: string) => {
      return [...html.matchAll(/href=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
        .map((match) => match[1] ?? match[2] ?? match[3] ?? '')
        .filter((href) => mixedDetailHrefs.has(href));
    };
    const metaContent = (html: string, name: string) => {
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tag = html.match(new RegExp(`<meta\\b(?=[^>]*\\b(?:property|name)=(?:"${escapedName}"|'${escapedName}'|${escapedName}(?=\\s|>)))[^>]*>`))?.[0];
      const content = tag?.match(/\bcontent=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/);
      return content?.[1] ?? content?.[2] ?? content?.[3];
    };
    const hrefForId = (id: string): string | null => {
      const event = mixedDateEvents.find((candidate) => candidate.id === id);
      if (event === undefined) throw new Error(`Missing fixture event ${id}`);
      return mixedHref(event);
    };

    const base = renderOtherEventsPage({
      locale: 'it',
      canton: 'altri-cantoni',
      events: mixedDateEvents,
      dateStamp: '2026-09-04',
      weekendDays: new Set(['2026-09-12', '2026-09-13']),
      distDir,
      detailHref: mixedHref,
    });
    const second = renderOverflowLadderPage({
      locale: 'it',
      canton: 'altri-cantoni',
      comune: undefined,
      events: mixedDateEvents,
      cap: CAP,
      page: 2,
      dateStamp: '2026-09-04',
      distDir,
      detailHref: mixedHref,
    });
    const third = renderOverflowLadderPage({
      locale: 'it',
      canton: 'altri-cantoni',
      comune: undefined,
      events: mixedDateEvents,
      cap: CAP,
      page: 3,
      dateStamp: '2026-09-04',
      distDir,
      detailHref: mixedHref,
    });

    expect(mixedLadderPageCount).toBe(3);
    expect(hrefs(second.html)).toContain(overflowLadderPath('it', 'altri-cantoni', undefined, 3));
    expect(eventHrefsInOverflow(base.html)[0]).toBe(hrefForId('future:24'));
    expect(eventHrefsInOverflow(second.html)).toHaveLength(300);
    expect(eventHrefsInOverflow(second.html)[0]).toBe(hrefForId('stale:9'));
    expect(eventHrefsInOverflow(third.html)).toHaveLength(6);
    expect(metaContent(second.html, 'og:image:alt')).toBe('Evento passato 9 — Immagine illustrativa generata con IA');
  });

  it('links the whole ladder from every ladder page, so no page sits deeper than the base', () => {
    const linked = hrefs(ladderPage(2).html);
    for (let page = 3; page <= pageCount; page += 1) {
      expect(linked).toContain(overflowLadderPath('it', 'altri-cantoni', undefined, page));
    }
  });

  /**
   * `comune` is optional in `overflowLadderPath`, so the ladder of a
   * comune-less bucket is `<canton-base>/page-N/` — the same shape `pathFor()`
   * mints for a comune bucket. Whoever is emitted second overwrites the first:
   * either the ladder page or a whole comune bucket disappears. The guard is
   * `slugifyComune()` reserving `^page-\d+$`, so this asserts the two path
   * families are disjoint over the real comuni AND over the adversarial names
   * that used to collide (#7743).
   */
  it('no ladder page ever lands on a comune bucket path', () => {
    const comuni = [
      ...Object.values(
        (JSON.parse(readFileSync(path.join(ROOT, 'data', 'canton-municipalities.json'), 'utf8')).cantons ?? {}) as Record<
          string,
          { municipalities?: string[] }
        >,
      ).flatMap((c) => c.municipalities ?? []),
      'Page 2',
      'Page-3',
      'PAGE 07',
    ];
    const bucketPaths = new Set(comuni.map((c) => pathFor('it', 'altri-cantoni', c)));
    expect(bucketPaths.size).toBeGreaterThan(2000);
    for (let page = 2; page <= 40; page += 1) {
      expect(bucketPaths).not.toContain(overflowLadderPath('it', 'altri-cantoni', undefined, page));
    }
  });

  // P1 noindex plan (paginationIndexPolicy, 2026-10-24) supersedes the #7741
  // contract "a ladder page is sitemapped when it passes its word-count gate":
  // no page 2+ of a listing is advertised any more, whatever its word count.
  // The word-count gate still drives the ladder's robots (tested above).
  it('never sitemaps a ladder page, whatever its word count (P1 pagination policy)', () => {
    const renderedPages = [
      { page: 2, wordCount: MIN_INDEXABLE_WORDS },
      { page: 3, wordCount: MIN_INDEXABLE_WORDS - 1 },
    ];
    const pages = indexableLadderPages(renderedPages);
    const sitemap = buildSitemap([
      {
        canton: 'altri-cantoni',
        comuni: [],
        digests: [],
        ladders: [{ comune: undefined, pages }],
      },
    ]);

    expect(pages).toEqual([]);
    expect(sitemap).not.toContain(overflowLadderPath('it', 'altri-cantoni', undefined, 2));
    expect(sitemap).not.toContain(overflowLadderPath('it', 'altri-cantoni', undefined, 3));
  });
});

// ── 5. the ladder is counted once, not once per consumer ────────────────────

/**
 * The hub pills, the pages the emit loop writes and the sitemap entries used to
 * be three independent recomputations of `overflowLadderPageCount()` from three
 * different `detailHref`s — two per-locale and one pinned to `it` (issue
 * #7742). They agreed only because `detailHref` returned `null` on a
 * locale-INDEPENDENT property (the event has no detail page in any language),
 * and nothing asserted that coincidence.
 *
 * This fixture removes the coincidence: `detailHref` is null for a subset of
 * events in ONE locale only. Under it the three answers genuinely differ, which
 * is the state in which a hub pill without a page behind it is an internal 404
 * and a sitemapped `<loc>` carries an `xhtml:link` alternate that 404s.
 */
describe('the ladder has one source of truth across locales (#7742)', () => {
  const LOCALES = ['it', 'en', 'de', 'fr'] as const satisfies readonly EventLocale[];
  /** Mirrors the sentinel bucket's own lower cap, stated rather than imported —
   *  same reason as the `CAP` above. */
  const CAP = 24;
  const EVENTS: EventFixture[] = Array.from({ length: 700 }, (_, i) => ({
    id: `ev:${i}`,
    title: `Sagra del borgo numero ${i}`,
    startDate: `2026-07-${String((i % 27) + 1).padStart(2, '0')}`,
    url: `https://events.example.test/locale-ladder-${i}`,
    category: 'tradizioni',
    venue: 'Piazza del municipio',
    canton: 'altri-cantoni',
    sourceKey: 'guidle',
    sourceName: 'Guidle',
  }));

  /** The point of the fixture: in `fr` the tail of the bucket has no detail
   *  page, so `fr` has a SHORTER ladder than the other three. */
  const hrefFor = (locale: EventLocale): EventDetailHref => (event) =>
    locale === 'fr' && Number(event.id.slice(3)) >= 400
      ? null
      : pathForEventDetail(locale, 'altri-eventi', `slug-${event.id.replace(':', '-')}`, 'altri-cantoni');

  /** Page numbers of the ladder pills the hub actually draws. Minifier-tolerant
   *  (see `hrefs()`): only ladder URLs end in `page-N/`. */
  const pillPages = (locale: EventLocale): number[] => {
    const { html } = renderHubPage({
      locale,
      canton: 'altri-cantoni',
      events: EVENTS,
      byComune: new Map<string, EventFixture[]>(),
      dateStamp: '2026-09-04',
      weekendDays: new Set(['2026-07-04', '2026-07-05']),
      distDir,
      detailHref: hrefFor(locale),
      otherEvents: EVENTS,
    });
    return [...hrefs(html)]
      .map((h) => h.match(/\/page-(\d+)\/$/)?.[1])
      .filter((n): n is string => Boolean(n))
      .map(Number)
      .sort((a, b) => a - b);
  };

  /**
   * Ground truth, derived from CONTENT and not from the counter under test: the
   * pages that actually carry rows. A ladder page past the end renders no
   * overflow index at all (`renderOverflowIndex` returns '' on an empty slice),
   * so it has no `ev-lnk` row — that is the page a stale pill would link to.
   */
  const pagesWithRows = (locale: EventLocale): number[] => {
    const out: number[] = [];
    for (let page = 2; page <= 8; page += 1) {
      const { html } = renderOverflowLadderPage({
        locale,
        canton: 'altri-cantoni',
        comune: undefined,
        events: EVENTS,
        cap: CAP,
        page,
        dateStamp: '2026-09-04',
        distDir,
        detailHref: hrefFor(locale),
      });
      if (html.includes('ev-lnk')) out.push(page);
    }
    return out;
  };

  it('exercises a real per-locale divergence — otherwise the rest asserts nothing', () => {
    const it_ = overflowLadderPageCount(EVENTS, CAP, '2026-09-04', hrefFor('it'));
    const fr = overflowLadderPageCount(EVENTS, CAP, '2026-09-04', hrefFor('fr'));
    expect(it_).toBeGreaterThan(1);
    expect(fr).toBeLessThan(it_);
  });

  it('draws exactly the pills the emit loop backs with a page, in every locale', () => {
    for (const locale of LOCALES) {
      expect({ locale, pills: pillPages(locale) }).toEqual({ locale, pills: pagesWithRows(locale) });
    }
  });

  it('sitemaps only the ladder pages every locale emits — a <loc> promises all four alternates', () => {
    const byLocale = new Map<EventLocale, ReturnType<typeof cantonLadders>>();
    for (const locale of LOCALES) {
      byLocale.set(locale, cantonLadders(new Map<string, EventFixture[]>(), EVENTS, '2026-09-04', hrefFor(locale)));
    }
    // Concrete, not a restatement of the implementation: `it`/`en`/`de` reach
    // page 3 here and `fr` stops at page 2, so the sitemap must stop at 2 too.
    // The `it`-pinned count this replaced would have published `page-3/` with
    // an `hreflang="fr"` alternate that 404s.
    const italianLadders = byLocale.get('it');
    const frenchLadders = byLocale.get('fr');
    if (italianLadders === undefined || frenchLadders === undefined) {
      throw new Error('Expected ladder assignments for both Italian and French locales');
    }
    expect(italianLadders.map((ladder) => ladder.pageCount)).toEqual([3]);
    expect(frenchLadders.map((ladder) => ladder.pageCount)).toEqual([2]);
    expect(sitemapLadders(byLocale).map((l) => l.pageCount)).toEqual([2]);
  });
});
