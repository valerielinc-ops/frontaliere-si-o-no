import { originQuarantineReason } from './lib/origin-quarantine';
import { test, expect } from 'playwright/test';
import {
  countRenderedTables,
  hasRawTableSeparator,
  visibleTextFromHtml,
} from '../helpers/dailyBriefTableParity';
import {
  dailyBriefEditionId,
  dailyBriefPublicationState,
  shouldSkipUnpublishedDailyBrief,
} from '../helpers/dailyBriefLive';

/**
 * Live parity guard for the daily brief's pipe tables (issue #5415 §6, criterio 1).
 *
 * THE WINDOW THIS GUARDS IS THE ONE THAT BROKE. On 2026-08-08 the edition's two
 * tables reached readers as raw pipes in all four locales, and no gate saw it,
 * because the failure needs three things that only meet in production on
 * PUBLICATION DAY:
 *
 *   1. the static engine renders the body (`articleSeoFallback.ts`);
 *   2. the SPA bundle deployed that morning does NOT contain an edition dated
 *      that same day — it cannot, it was built before the edition existed;
 *   3. so the SPA rebuilds the markdown FROM THE STATIC HTML
 *      (`runtimeArticleResolution.ts`) and re-renders it.
 *
 * A unit test can pin any one of those. Only the live page has all three at
 * once, which is why this runs against production and not `localhost:4173`.
 *
 * ASSERTED ON BOTH SURFACES, because the bug was a DISAGREEMENT between them:
 *   - the static HTML the browser received (the navigation response itself, not
 *     a second request — a second request can land on a different cache
 *     variant, and this file exists because surfaces disagree);
 *   - the DOM after hydration, i.e. what the reader actually looks at.
 *
 * ON RAW SEPARATORS AND STATIC/HYDRATED PARITY, NOT ON `<table>` ALONE. A
 * `|---|` left in the VISIBLE TEXT is the reader-facing symptom; counting
 * tables alone both misses a page that renders one table and spills another as
 * pipes, and falsely rejects a valid edition whose live-data fallback contains
 * no table source at all. Visible text, not HTML: a `|` inside an attribute
 * harms nobody. When tables are present, both surfaces must preserve the same
 * count.
 *
 * ON TODAY'S EDITION, NOT A PINNED DATE. A spec pinned to one date guards the
 * day it was written and nothing after. The edition id is
 * `bollettino-frontaliere-<YYYY-MM-DD>`; when this runs before the morning's
 * generation, the publisher registry is authoritative. The URL can be a 404
 * or a transient 503 while the edition is absent, and only that confirmed
 * absence is skippable. A readable registry that contains the edition, or an
 * unreadable registry, remains a failing live response.
 *
 * ON THE PLAIN URL, NOT A CACHE-BUSTED ONE. What the edge serves IS what the
 * reader gets: measured 2026-08-08, the origin had already been fixed while
 * `cf-cache-status: HIT` kept serving the broken copy for the remainder of a
 * 4h `max-age`. Busting the cache here would turn a real reader-facing failure
 * into a green check. The live config's single CI retry absorbs genuine
 * propagation flap; a persistent failure means a purge is owed.
 */

const BASE = (process.env.LIVE_BASE_URL || 'https://frontaliereticino.ch').replace(/\/$/, '');

/** Per-locale hub path + edition slug prefix, as `dailyBriefSlugs` emits them. */
const LOCALES = [
  { locale: 'it', hub: '/articoli-frontaliere/', slug: 'bollettino-frontaliere' },
  { locale: 'en', hub: '/en/cross-border-articles/', slug: 'cross-border-daily-brief' },
  { locale: 'de', hub: '/de/grenzgaenger-artikel/', slug: 'grenzgaenger-tagesbulletin' },
  { locale: 'fr', hub: '/fr/articles-frontalier/', slug: 'bulletin-frontalier' },
] as const;

/** The edition is dated in UTC, the same clock `TODAY_ISO` uses in the generator. */
const editionDate = () => new Date().toISOString().slice(0, 10);

test.describe('daily brief — pipe tables survive both renders', () => {
  for (const { locale, hub, slug } of LOCALES) {
    test(`${locale}: static and hydrated table markup stay lossless`, async ({ page }) => {
      const quarantine = originQuarantineReason(hub);
      test.skip(quarantine !== '', quarantine);
      const url = `${BASE}${hub}${slug}-${editionDate()}/`;

      // The navigation response body IS the static HTML the browser got. Read it
      // from the response rather than re-fetching, so both halves of the
      // comparison describe the same delivered document.
      let staticHtml = '';
      page.on('response', async (res) => {
        if (res.url() === url && res.request().resourceType() === 'document') {
          staticHtml = await res.text().catch(() => '');
        }
      });

      const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
      const status = response?.status();
      const publicationState = status === 200
        ? 'published'
        : await dailyBriefPublicationState(dailyBriefEditionId(editionDate()));
      test.skip(
        shouldSkipUnpublishedDailyBrief(status, publicationState),
        `edition for ${editionDate()} not published yet in ${locale} — publisher registry has no entry; generation runs at 05:05 UTC`,
      );
      expect(status, `${url} must serve 200`).toBe(200);
      if (!staticHtml) staticHtml = await response!.text();

      // ── static surface ──
      const staticTables = countRenderedTables(staticHtml);
      expect(
        hasRawTableSeparator(visibleTextFromHtml(staticHtml)),
        'static HTML leaks a raw |---| separator into the visible text',
      ).toBe(false);

      // ── hydrated surface ──
      // Bounded like the other live specs (spa-hydration-contract-live.spec.ts,
      // job-company-link-visual-live.spec.ts): AdSense/analytics keep polling on
      // this site, so unbounded networkidle never resolves and eats the whole
      // 60s test timeout before the assertions below ever run.
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await page
        .waitForFunction(() => !!document.querySelector('#root')?.textContent?.trim(), { timeout: 30_000 })
        .catch(() => {});

      // WHAT THE READER SEES, NOT WHAT `#root` HOLDS. The article can end up on
      // either side of `#root` and both are correct (useNavigationState.ts,
      // resolvePendingArticle): the SPA adopts it and draws it inside `#root`,
      // or it "stays out" and the shard's static <main> — a sibling of `#root`
      // — remains on screen. Counting inside `#root` only reads the second,
      // legitimate outcome as "0 tables": run 37754770528 failed all four
      // locales that way while the page snapshot showed both tables rendered.
      // So: tables that are actually laid out, anywhere in the document.
      const readSurface = () =>
        page.evaluate(() => {
          const laidOut = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
          return {
            tables: Array.from(document.querySelectorAll('table')).filter(laidOut).length,
            // innerText, not textContent: only what is actually visible counts.
            text: document.body.innerText || '',
          };
        });

      // The takeover is not atomic — the static <main> goes first and the SPA
      // article follows (measured live 2026-10-08: 3–7 s apart, issue #12421)
      // — so a single read can land in between.
      // Read until the count has held for three consecutive seconds, bounded:
      // a page that never settles on the static count still fails below, with
      // the count it settled on.
      let hydrated = await readSurface();
      let steady = 0;
      for (let i = 0; i < 20 && steady < 3; i++) {
        await page.waitForTimeout(1_000);
        const next = await readSurface();
        steady = next.tables === hydrated.tables && next.tables === staticTables ? steady + 1 : 0;
        hydrated = next;
      }

      expect(
        hydrated.tables,
        'hydrated DOM must preserve the static table count (including a valid tableless fallback)',
      ).toBe(staticTables);
      expect(
        hasRawTableSeparator(hydrated.text),
        'hydrated DOM shows a raw |---| separator — the reconstruction lost the table',
      ).toBe(false);
    });
  }
});
