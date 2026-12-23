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
 * calculator tool, standalone tool, overlay page.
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
] as const;

interface PageContent {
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
    const shown = (node: HTMLElement) => !!html || node.checkVisibility();
    return {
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
      expect(live.links, `links in the page body at ${at} s`).toBeGreaterThanOrEqual(served.links);
      expect(live.articleLinks, `article links at ${at} s`).toBeGreaterThanOrEqual(served.articleLinks);
      expect(live.faq, `FAQ entries at ${at} s`).toBeGreaterThanOrEqual(served.faq);
    }
  });
}
