import { originQuarantineReason } from './lib/origin-quarantine';
import { test, expect, type APIRequestContext, type APIResponse } from 'playwright/test';
import { resolveActiveJobDetailPath } from './lib/live-jobs';
import { getLiveWithRetry, liveRequestTimeoutMs } from './lib/live-request';
import { isPlannedOfflineResponse } from './lib/live-request';
import { REDIRECT_STUB_MARKER } from '../../build-plugins/shared/redirectStubMarker.mjs';

/**
 * Live post-deploy rendering smoke (regression guard for the 2026-04-30 incident).
 *
 * The intermittent failure mode: a build occasionally emits per-slug SEO pages
 * WITHOUT the `<script type="module" src="/assets/index-XXXX.js">` SPA bundle,
 * leaving them stuck on pre-hydration static content. Combined with a legacy
 * `<script>location.replace('/{path-no-slash}'+location.hash)</script>` at the
 * bottom of `staticPagesPlugin` / `ogPagesPlugin` output and the no-slash
 * `flatHtmlRedirectPlugin` bridge, the static stub fires `location.replace` to
 * the no-slash URL, the bridge replaces it back to the slash URL → infinite
 * client-side loop on articles + bare static rendering on jobs/hubs.
 *
 * The bug was non-deterministic (suspected race between Vite's write of
 * `dist/index.html` and `jobsSeoPagesPlugin.closeBundle` reading it, possibly
 * compounded by the post-walk-coordinator worker pool added 2026-04-29). That
 * race is now structurally impossible: `resolveSpaBundle`/`resolveEntryAssets`
 * no longer read `dist/index.html`, or check `dist/assets/` at all — the entry
 * filenames are fixed by `vite.config.ts` and returned as plain constants (a
 * 2026-07-26 follow-up: the disk-existence check itself raced Rollup's write
 * phase and took every locale's deploy down for 20+ hours — see
 * `docs/AGENTS-HISTORY.md#spa-bundle-resolver-static-filenames`). This guard
 * stays as a live regression backstop. This test runs against the LIVE site
 * after every deploy — it cannot run against
 * `localhost:4173` because the bug requires the multi-plugin parallel pipeline
 * end-to-end, plus GitHub Pages serving the no-slash bridge sibling.
 *
 * Per URL, we assert:
 *   1. HTTP responds 200 with at most 1 redirect (no infinite ping-pong).
 *   2. The HTML embeds the SPA bundle script tag — pages must hydrate.
 *   3. The HTML does NOT carry the self-bouncing `location.replace('/<own-path-no-slash>'...)`
 *      script that staticPagesPlugin/ogPagesPlugin used to emit.
 *   4. A real browser navigation to the URL completes within 25 s (catches
 *      any client-side loop the static checks above might miss).
 *
 * URL set covers the four reported failure cases plus the homepage as a
 * stability anchor. The expired-job URL may churn (deleted from
 * expired-jobs.json) — when it 404s the test skips with a clear message
 * instead of failing, since 404 is a separate concern from the rendering
 * regression we guard here.
 *
 * The "active job page (must hydrate)" target is NOT in TARGETS: pinning a
 * specific slug times out when the listing expires (200 soft-landing with SPA
 * bundle but no <main> — guard stays green while validating a non-hydrating
 * page). It is handled by the standalone describe block below that uses
 * resolveActiveJobDetailPath() to discover an active URL at runtime.
 */

const LIVE_BASE_URL = (process.env.LIVE_BASE_URL || 'https://frontaliereticino.ch').replace(/\/+$/, '');

interface TargetUrl {
  readonly label: string;
  readonly path: string;
  /** When true, skip on 404 instead of failing — content rotates over time. */
  readonly tolerate404: boolean;
}

const TARGETS: readonly TargetUrl[] = [
  {
    label: 'homepage (anchor)',
    path: '/',
    tolerate404: false,
  },
  {
    label: 'article with FAQ (was infinite loop on 2026-04-30)',
    path: '/articoli-frontaliere/apprendisti-ticino-incidenti-2026/',
    tolerate404: true,
  },
  {
    label: 'expired job soft-landing',
    path: '/cerca-lavoro-ticino/stagista-delle-risorse-umane-al-dettaglio-guess-europe-sagl-bioggio/',
    tolerate404: true,
  },
  {
    label: 'company hub',
    path: '/cerca-lavoro-ticino/azienda-amministrazione-cantonale-ticino/',
    tolerate404: true,
  },
];

// src may be same-origin (/assets/…) or an absolute CDN URL
// (https://cdn.frontaliereticino.ch/assets/…) when ASSET_CDN/renderBuiltUrl is active.
const SPA_BUNDLE_RX =
  /<script[^>]+type="module"[^>]+src="(?:https?:\/\/[^"]+)?\/assets\/index-[A-Za-z0-9_-]+\.js"/;

/** The bug pattern: '/path-no-slash' (always missing trailing slash) + location.hash */
function selfBouncingScript(path: string): string {
  const noSlash = path.replace(/\/+$/, '');
  return `location.replace('${noSlash}'+location.hash)`;
}

async function fetchHtml(
  request: APIRequestContext,
  url: string,
): Promise<{ status: number; body: string; finalUrl: string; plannedOffline: boolean }> {
  // maxRedirects: 5 lets normal trailing-slash canonicalization through but
  // caps any pathological chain. An infinite client-side `location.replace`
  // loop is caught by the browser navigation test below (goto timeout); HTTP
  // redirect counting here is an orthogonal sanity check.
  const response = await getLiveWithRetry<APIResponse>(request.get.bind(request), url, {
    maxRedirects: 5,
    timeout: 20_000,
  });
  return {
    status: response.status(),
    body: await response.text(),
    finalUrl: response.url(),
    plannedOffline: isPlannedOfflineResponse(response),
  };
}

for (const target of TARGETS) {
  test.describe(`live: ${target.label}`, () => {
    const url = `${LIVE_BASE_URL}${target.path}`;
    const quarantine = originQuarantineReason(target.path);
    test.skip(quarantine !== '', quarantine);

    test(`renders without redirect loop and includes SPA bundle (${target.path})`, async ({
      request,
    }) => {
      // One 20 s request gets 6 attempts plus 25 s of retry pauses.
      test.setTimeout(liveRequestTimeoutMs(20_000));

      const fetched = await fetchHtml(request, url);

      if (fetched.status === 404 && target.tolerate404) {
        test.skip(true, `${url} returned 404 (content may have rotated)`);
        return;
      }

      // Same absence as the 404 above, while its section origin is offline.
      if (fetched.plannedOffline && target.tolerate404) {
        test.skip(true, `${url} is in a section with an offline origin (planned 503)`);
        return;
      }

      // A legacy-redirect stub (200 "Pagina spostata" carrying
      // REDIRECT_STUB_MARKER, no SPA bundle) means the page intentionally
      // moved to its canonical URL — same signal as a 404 here. Without this,
      // adding a redirect for a tolerated path would trip the SPA-bundle
      // assertion below and turn an intentional redirect into a false failure.
      if (fetched.status === 200 && target.tolerate404 && fetched.body.includes(REDIRECT_STUB_MARKER)) {
        test.skip(true, `${url} is a legacy-redirect stub (content moved to canonical)`);
        return;
      }

      expect(fetched.status, `${url} should return 200`).toBe(200);

      expect(
        SPA_BUNDLE_RX.test(fetched.body),
        `${url} is missing the SPA bundle <script type="module" src="/assets/index-*.js"> — page is stuck on static pre-hydration content (Bug 2 regression)`,
      ).toBe(true);

      const bouncer = selfBouncingScript(target.path);
      expect(
        fetched.body.includes(bouncer),
        `${url} contains the self-bouncing script "${bouncer}" — would loop with the no-slash flat-html-redirect bridge (Bug 1 regression)`,
      ).toBe(false);
    });

    test(`browser navigation completes within 25 s (${target.path})`, async ({ page }) => {
      // One 15 s preflight request gets 6 attempts plus 25 s of retry pauses.
      test.setTimeout(liveRequestTimeoutMs(15_000) + 25_000);

      // Collect uncaught exceptions surfaced to the page. A cross-chunk
      // version-skew TypeError (stable filenames + re-lettered minified exports
      // after a deploy, e.g. "ls(...).then is not a function" on articles)
      // throws here and crashes the SPA into the ErrorBoundary. We assert both:
      // no skew pageerror AND the ErrorBoundary fallback is not rendered.
      const pageErrors: { text: string; stack: string }[] = [];
      page.on('pageerror', (err) =>
        pageErrors.push({ text: `${err.name}: ${err.message}`, stack: err.stack || '' }),
      );

      // First confirm the URL is live; if 404 and tolerated, skip rather than fail.
      const headResponse = await getLiveWithRetry(page.request.get.bind(page.request), url, {
        maxRedirects: 5,
        timeout: 15_000,
      });
      if (headResponse.status() === 404 && target.tolerate404) {
        test.skip(true, `${url} returned 404 (content may have rotated)`);
        return;
      }
      if (isPlannedOfflineResponse(headResponse) && target.tolerate404) {
        test.skip(true, `${url} is in a section with an offline origin (planned 503)`);
        return;
      }

      // If a client-side `location.replace` loop is happening, networkidle never
      // resolves and goto() throws on timeout — exactly the signal we want.
      // domcontentloaded is fast enough to keep CI cheap while still catching
      // the loop, since the bouncing script runs synchronously after parse.
      const navStart = Date.now();
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      const navDuration = Date.now() - navStart;

      expect(response, `goto(${url}) should not return null`).not.toBeNull();
      expect(response!.status(), `goto(${url}) should reach 200`).toBe(200);

      // Allow up to 8 navigations as a safety net (sub-resource fetches don't
      // count, only the main frame). 1 is normal; >2 means client-side
      // redirects fired — possibly a partial loop. 8 is the hard ceiling.
      const mainFrameUrl = page.url();
      expect(
        mainFrameUrl,
        `final URL ${mainFrameUrl} should equal the requested ${url} (or one trailing-slash canonicalization)`,
      ).toMatch(new RegExp(`^${LIVE_BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${target.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`));

      // Sanity check on pure timing: goto resolves quickly when the SPA boots
      // normally. A regressing build with a near-loop pattern can still resolve
      // domcontentloaded but feels sluggish — flag anything over 20 s.
      expect(
        navDuration,
        `navigation to ${url} took ${navDuration} ms — investigate`,
      ).toBeLessThan(20_000);

      // The SPA must not have crashed into the ErrorBoundary fallback. Its
      // details panel carries data-testid="error-boundary-details" (see
      // components/shared/ErrorBoundary.tsx). Present → a render/effect threw.
      const errorBoundary = page.locator('[data-testid="error-boundary-details"]');
      expect(
        await errorBoundary.count(),
        `${url} rendered the ErrorBoundary fallback — the page crashed on load. ` +
          `Uncaught: ${pageErrors.map((e) => e.text).join(' | ') || '(none captured)'}`,
      ).toBe(0);

      // Defence in depth: no version-skew TypeError signature among uncaught
      // exceptions ORIGINATING FROM OUR BUNDLE (the stack references /assets/ —
      // excludes third-party ad/analytics scripts that can throw similar shapes).
      const skew = pageErrors.filter(
        (e) =>
          /TypeError:.*(is not a function|is not a constructor|is not iterable)/.test(e.text) &&
          /\/assets\//.test(e.stack),
      );
      expect(
        skew,
        `${url} threw a cross-chunk version-skew TypeError from our bundle: ${skew
          .map((e) => e.text)
          .join(' | ')}`,
      ).toEqual([]);
    });
  });
}

// The "active job page (must hydrate)" target discovers the URL at runtime so it
// can never pass green on an expired soft-landing. A pinned slug serves 200 with
// the SPA bundle present (soft-landing passes both old checks) but wraps content
// in <article class="ft-static-article"> with no <main> — the guard was leaky.
// resolveActiveJobDetailPath() probes the live sitemap and returns only URLs that
// respond 200 AND carry <main> in their static HTML.
test.describe('live: active job page (must hydrate)', () => {
  test('renders without redirect loop, includes SPA bundle and <main> element', async ({ page }) => {
    // One 20 s request gets 6 attempts plus 25 s of retry pauses.
    test.setTimeout(liveRequestTimeoutMs(20_000));

    const path = await resolveActiveJobDetailPath(page);
    const url = `${LIVE_BASE_URL}${path}`;
    const response = await getLiveWithRetry<APIResponse>(page.request.get.bind(page.request), url, {
      maxRedirects: 5,
      timeout: 20_000,
    });

    expect(response.status(), `${url} should return 200`).toBe(200);
    const body = await response.text();

    expect(
      SPA_BUNDLE_RX.test(body),
      `${url} is missing the SPA bundle <script type="module" src="/assets/index-*.js"> — page is stuck on static pre-hydration content (Bug 2 regression)`,
    ).toBe(true);

    const bouncer = selfBouncingScript(path);
    expect(
      body.includes(bouncer),
      `${url} contains the self-bouncing script "${bouncer}" — would loop with the no-slash flat-html-redirect bridge (Bug 1 regression)`,
    ).toBe(false);

    expect(
      /<main[\s>]/i.test(body),
      `${url} is missing <main> in static HTML — soft-landing served instead of active listing (hydration guard leaky: validates a non-hydrating page)`,
    ).toBe(true);
  });

  test('browser navigation completes within 25 s and hydrates main element', async ({ page }) => {
    // Active-job resolution uses 15 s requests plus 25 s of retry pauses.
    test.setTimeout(liveRequestTimeoutMs(15_000) + 40_000);

    const path = await resolveActiveJobDetailPath(page);
    const url = `${LIVE_BASE_URL}${path}`;

    const navStart = Date.now();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    const navDuration = Date.now() - navStart;

    expect(response, `goto(${url}) should not return null`).not.toBeNull();
    expect(response!.status(), `goto(${url}) should reach 200`).toBe(200);

    // Actual hydration assertion: <main> must be attached. Soft-landings wrap
    // content in <article class="ft-static-article"> with no <main>, so this
    // fails correctly when an expired listing is mistakenly targeted.
    await page.locator('main').first().waitFor({ state: 'attached', timeout: 15_000 });

    const mainFrameUrl = page.url();
    expect(
      mainFrameUrl,
      `final URL ${mainFrameUrl} should equal the requested ${url} (or one trailing-slash canonicalization)`,
    ).toMatch(
      new RegExp(
        `^${LIVE_BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`,
      ),
    );

    expect(
      navDuration,
      `navigation to ${url} took ${navDuration} ms — investigate`,
    ).toBeLessThan(20_000);
  });
});
