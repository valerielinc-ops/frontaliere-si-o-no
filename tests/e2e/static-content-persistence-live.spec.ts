import { test, expect, type Page } from 'playwright/test';
import { getLiveWithRetry, liveRequestTimeoutMs } from './lib/live-request';

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  hasTouch: true,
  isMobile: true,
});

/**
 * What the served HTML shows is still on the page once the SPA has taken over.
 *
 * On 2026-12-23 the SPA replaced the copy of every tool, guide and article hub
 * with its own view: /articoli-frontaliere/ went from 68 article links to 7 and
 * changed its H1, /guida-frontaliere/mappa-confine/ lost its five FAQ, and
 * /guida-tassazione-frontalieri-2026/ was left blank. A page that is right in
 * the HTML and right "a while later" can still be empty in between, so the DOM
 * is read right away, after 6 s and after 20 s.
 *
 * One page per handoff: article hub, guide cover, tool inside a hub tab,
 * calculator tool, standalone tool, overlay page, page the router has no
 * pattern for (/eventi/altri-cantoni/ and /en/work-in-lugano/ turned into the
 * calculator, canonical included).
 */
const LIVE_BASE_URL = (process.env.LIVE_BASE_URL || 'https://frontaliereticino.ch').replace(/\/+$/, '');
const SAMPLES_S = [0, 6, 20] as const;

const TARGETS = [
  '/articoli-frontaliere/',
  '/guida-frontaliere/mappa-confine/',
  '/tasse-e-pensione/scadenze-fiscali/',
  '/calcola-stipendio/simula-cambio-residenza/',
  '/calcolo-tredicesima-frontaliere/',
  '/guida-tassazione-frontalieri-2026/',
  '/eventi/altri-cantoni/',
  '/en/work-in-lugano/',
] as const;

interface PageContent {
  readonly canonical: string | null;
  readonly h1: string[];
  readonly links: number;
  readonly articleLinks: number;
  readonly faq: number;
}

/** H1, links and FAQ of the page body: from the live DOM, or from served HTML. */
function readContent(page: Page, servedHtml?: string): Promise<PageContent> {
  return page.evaluate((html) => {
    const source = html ? new DOMParser().parseFromString(html, 'text/html') : document;
    // The page-wide link dump under the static copy repeats the footer.
    const inBody = (selector: string) => Array.from(source.querySelectorAll<HTMLElement>(selector))
      .filter((node) => node.closest('main') && !node.closest('nav.s-eazYqN'));
    // A closed answer is on the page: its links count in the served HTML, so they
    // count here too, as long as the outermost closed answer is on screen.
    const shown = (node: HTMLElement) => {
      if (html) return true;
      let target = node;
      for (let closed = node.closest<HTMLElement>('details:not([open])'); closed;
        closed = closed.parentElement?.closest<HTMLElement>('details:not([open])') ?? null) target = closed;
      return target.checkVisibility();
    };
    return {
      canonical: source.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null,
      h1: Array.from(source.querySelectorAll<HTMLElement>('h1'))
        .filter(shown).map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()),
      links: inBody('a[href]').filter(shown).length,
      articleLinks: inBody('a[href*="/articoli-"]').filter(shown).length,
      faq: inBody('dt, details > summary').filter(shown).length,
    };
  }, servedHtml);
}

for (const path of TARGETS) {
  test(`static content persists after hydration (${path})`, async ({ page }) => {
    test.setTimeout(liveRequestTimeoutMs(15_000) + 60_000);
    const url = `${LIVE_BASE_URL}${path}`;
    const response = await getLiveWithRetry(page.request.get.bind(page.request), url, {
      maxRedirects: 5,
      timeout: 15_000,
    });
    expect(response.status(), `${url} should respond 200`).toBe(200);
    const servedHtml = await response.text();

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    const served = await readContent(page, servedHtml);
    expect(served.h1, 'the served page has one H1').toHaveLength(1);

    let elapsed = 0;
    for (const at of SAMPLES_S) {
      await page.waitForTimeout((at - elapsed) * 1000);
      elapsed = at;
      const live = await readContent(page);
      expect(live.h1, `H1 at ${at} s`).toEqual(served.h1);
      expect(live.canonical, `canonical at ${at} s`).toBe(served.canonical);
      expect(live.links, `links in the page body at ${at} s`).toBeGreaterThanOrEqual(served.links);
      expect(live.articleLinks, `article links at ${at} s`).toBeGreaterThanOrEqual(served.articleLinks);
      expect(live.faq, `FAQ entries at ${at} s`).toBeGreaterThanOrEqual(served.faq);
    }
  });
}

/**
 * The home of every other language turned its H1 into the Italian one, next to
 * a second Italian H1, for up to a second while the language chunks loaded.
 */
for (const path of ['/', '/en/', '/de/', '/fr/']) {
  test(`the home never changes its H1 while the app starts (${path})`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.addInitScript(() => {
      const seen = new Set<string>();
      Object.assign(window, { __h1Seen: seen });
      const read = () => {
        const h1 = Array.from(document.querySelectorAll('h1'), (node) => (node.textContent ?? '').trim());
        if (h1.length) seen.add(h1.join(' | '));
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    });
    await page.goto(`${LIVE_BASE_URL}${path}`, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForTimeout(12_000);
    const seen = await page.evaluate(() => Array.from((window as unknown as { __h1Seen: Set<string> }).__h1Seen));
    expect(seen, 'every H1 shown between first paint and 12 s').toHaveLength(1);
  });
}

/**
 * The served title and copy belong to their page only: the next section must not
 * open under them, and going back must find them again.
 */
test('the served copy leaves with its page and comes back with it', async ({ page }) => {
  test.setTimeout(60_000);
  const start = '/tasse-e-pensione/festivita-ticino/';
  await page.goto(`${LIVE_BASE_URL}${start}`, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  const tabs = page.locator('.seo-hub-subnav a[aria-selected="false"]');
  await tabs.first().waitFor({ timeout: 20_000 });
  const { h1 } = await readContent(page);

  await tabs.first().click();
  await expect(page).not.toHaveURL(new RegExp(`${start}$`));
  await expect.poll(async () => (await readContent(page)).h1, 'H1 of the next section').not.toEqual(h1);
  // React hides the old copy at once and drops the hidden node when the code of
  // the next section arrives: on screen there is none from the first moment.
  expect(await page.locator('[data-static-page]:visible').count(), 'served parts shown on the next section').toBe(0);
  await expect(page.locator('[data-static-page]'), 'served parts left on the next section').toHaveCount(0, { timeout: 20_000 });

  await page.goBack();
  await expect.poll(async () => (await readContent(page)).h1, 'H1 after going back').toEqual(h1);
});

/**
 * An offer page showed a skeleton with no H1 for as long as the session check
 * took (between 6 and 12 s on a phone). What a signed-out visitor reads after
 * that check is the contract of docs/JOB-DETAIL-RENDERING-CONTRACT.md; the
 * title of the offer has to be there all along.
 */
test('a job page has its H1 at every moment of the handoff', async ({ page }) => {
  test.setTimeout(liveRequestTimeoutMs(15_000) + 60_000);
  const hub = await getLiveWithRetry(page.request.get.bind(page.request), `${LIVE_BASE_URL}/cerca-lavoro-ticino/`, {
    maxRedirects: 5,
    timeout: 15_000,
  });
  const jobPath = /<a[^>]+class="[^"]*jc-link[^"]*"[^>]+href="([^"]+)"|<a[^>]+href="([^"]+)"[^>]+class="[^"]*jc-link/.exec(await hub.text());
  const href = jobPath?.[1] ?? jobPath?.[2];
  expect(href, 'the hub links at least one offer').toBeTruthy();

  await page.goto(new URL(href!, LIVE_BASE_URL).href, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  for (let second = 0; second <= 20; second += 1) {
    const { h1 } = await readContent(page);
    expect(h1.filter(Boolean), `H1 at ${second} s`).toHaveLength(1);
    await page.waitForTimeout(1000);
  }
});
