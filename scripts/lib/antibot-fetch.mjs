/**
 * Anti-bot ladder for the members a source's protection keeps out.
 *
 * Owner decision (2026-12-15): for the members blocked by an anti-bot layer the
 * crawler may use, in this order and stopping at the first rung that works for
 * the member:
 *
 *   1. `browser`: a real headless Chromium (the one already in the crawler
 *      image) with the usual fingerprint patches (`navigator.webdriver`, the
 *      plugin and language lists, Europe/Zurich timezone), which lets the
 *      browser itself run the page's JavaScript challenge;
 *   2. `tls`: an HTTP client that speaks Chrome's TLS/HTTP2 fingerprint
 *      (`impit`, loaded on demand: it is not a dependency of the image yet);
 *   3. residential or rotating proxies: NOT implemented here. They cost money
 *      and are a separate decision.
 *   4. `cloakbrowser`: the same browser transport on the CloakBrowser binary (a
 *      Chromium patched at source level, MIT wrapper, one free licence seat),
 *      tried when rungs 1 and 2 are not enough and before any proxy. It goes
 *      through `launchStealthOrChromium`, so it also needs the
 *      `STEALTH_BROWSER_CRAWLER=1` flag and the licence key from Remote Config;
 *      when the binary is not usable (flag off, seat taken, licence refused) the
 *      rung reports itself unavailable and does NOT fall back to stock Chromium,
 *      so a member registered on this rung never silently runs on rung 1.
 *
 * Limits that make this a bounded, polite use and not an arms race:
 *   - public vacancy pages only: no login, no paywall, no private area;
 *   - no CAPTCHA solving, human or paid: a CAPTCHA the browser cannot pass is a
 *     failed fetch (`null`) and the member stays blocked;
 *   - robots.txt is obeyed unless the owner switch says otherwise
 *     (`robotsEnforced()`, CRAWLER_RESPECT_ROBOTS='0': the file is not read at
 *     all). When obeyed it is read through the same rung as the page (a source
 *     that challenges even robots.txt only answers a browser). A robots file
 *     that cannot be read for a reason other than "not found" is NOT read as
 *     permission: the fetch fails closed;
 *   - at most one request per host every `hostDelayMs` (default 2.5 s, or the
 *     host's own Crawl-delay when longer), with a growing wait after a 429/403;
 *   - a browser User-Agent is sent on these two rungs only.
 *
 * Opt-in per member: `antiBot: { step: 'browser' | 'tls' | 'cloakbrowser' }` in the member's
 * spec (`data/prospector/crawlers/<key>.json`). Nothing else in the crawler
 * fleet calls this module, and removing the field switches the member off.
 */
import { looksLikeAntiBotChallenge } from './jina-proxy.mjs';
import { robotsEnforced } from './robots-policy.mjs';
import { chromeUserAgent, isStealthBrowser, launchStealthOrChromium } from './stealth-browser.mjs';

export const ANTIBOT_STEPS = Object.freeze(['browser', 'tls', 'cloakbrowser']);
export const ANTIBOT_DEFAULT_HOST_DELAY_MS = 2_500;
const ROBOTS_MAX_CRAWL_DELAY_MS = 30_000;
const BACKOFF_MS = Object.freeze([5_000, 15_000, 45_000]);
/**
 * Worth another try: a throttle, or a gateway that could not reach the site
 * behind it (502/504 and Cloudflare's 520-524). One such answer on one detail
 * page is enough to drop a complete snapshot, and the next read usually works.
 */
const RETRYABLE_STATUSES = new Set([403, 429, 502, 503, 504, 520, 521, 522, 523, 524]);
const CHALLENGE_SETTLE_MS = 20_000;
const CHALLENGE_POLL_MS = 1_500;

/** The rung a member's spec asks for, or `null` when it did not opt in. */
export function antiBotStepFor(spec) {
  const step = spec?.antiBot?.step;
  return ANTIBOT_STEPS.includes(step) ? step : null;
}

/**
 * Patches applied to every page of the Chromium rung, before any page script.
 * They remove the signals a stock headless Chromium gives off; CloakBrowser,
 * when enabled, handles these in the binary and does not get the script.
 */
export const STEALTH_INIT_SCRIPT = `
(() => {
  try { Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => undefined }); } catch {}
  try { Object.defineProperty(navigator, 'languages', { get: () => ['it-CH', 'it', 'de-CH', 'en'] }); } catch {}
  try {
    Object.defineProperty(navigator, 'plugins', {
      get: () => [{ name: 'PDF Viewer' }, { name: 'Chrome PDF Viewer' }, { name: 'Chromium PDF Viewer' }],
    });
  } catch {}
  try { if (!window.chrome) window.chrome = { runtime: {} }; } catch {}
  try {
    const query = window.navigator.permissions && window.navigator.permissions.query;
    if (query) {
      window.navigator.permissions.query = (parameters) => (
        parameters && parameters.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : query.call(window.navigator.permissions, parameters)
      );
    }
  } catch {}
})();
`;

/**
 * Whether robots.txt allows `path` to our agent. Longest matching rule wins,
 * `Allow` beats `Disallow` on a tie (RFC 9309); the group for `*` is used
 * unless a group names our product token.
 *
 * @param {string} robotsText
 * @param {string} path  pathname plus search of the page
 * @param {string} [agentToken]
 * @returns {{ allowed: boolean, crawlDelayMs: number }}
 */
export function evaluateRobots(robotsText, path, agentToken = 'frontalierebot') {
  const groups = [];
  let current = null;
  let previousWasAgent = false;
  for (const raw of String(robotsText || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) { if (!line) previousWasAgent = false; continue; }
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === 'user-agent') {
      if (!previousWasAgent || !current) { current = { agents: [], rules: [], delay: 0 }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      previousWasAgent = true;
      continue;
    }
    previousWasAgent = false;
    if (!current) continue;
    if (field === 'allow' || field === 'disallow') current.rules.push({ allow: field === 'allow', pattern: value });
    else if (field === 'crawl-delay') current.delay = Math.max(0, Number(value) || 0);
  }
  const token = String(agentToken).toLowerCase();
  // RFC 9309: every group that names our product token applies, and their rules
  // are merged (a second group for the same crawler adds to the first, it does
  // not hide behind it); the `*` groups apply only when no group names us.
  const named = groups.filter((entry) => entry.agents.some((agent) => agent !== '*' && token.includes(agent)));
  const matching = named.length ? named : groups.filter((entry) => entry.agents.includes('*'));
  if (!matching.length) return { allowed: true, crawlDelayMs: 0 };
  const crawlDelayMs = Math.min(ROBOTS_MAX_CRAWL_DELAY_MS, Math.max(...matching.map((entry) => entry.delay)) * 1000);
  let best = null;
  for (const rule of matching.flatMap((entry) => entry.rules)) {
    if (!rule.pattern) continue; // "Disallow:" with no value allows everything
    const source = rule.pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const regex = new RegExp(`^${source.endsWith('\\$') ? source.slice(0, -2) + '$' : source}`);
    if (!regex.test(path)) continue;
    const length = rule.pattern.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) best = { allow: rule.allow, length };
  }
  return { allowed: best ? best.allow : true, crawlDelayMs };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Same scheme, host and port. */
export function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
}

/**
 * Whether a response URL is still the site that was asked for: same scheme-less
 * host once a leading `www.` is dropped. A redirect to another site was never
 * checked against that site's robots.txt, so it is not accepted.
 */
export function sameSiteAfterRedirect(requestedUrl, finalUrl) {
  if (!finalUrl) return true;
  try {
    const strip = (url) => new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return strip(requestedUrl) === strip(finalUrl);
  } catch {
    return false;
  }
}

/**
 * @typedef {{ status: number, body: string, url?: string }} AntiBotPage
 * @param {object} options
 * @param {'browser'|'tls'|'cloakbrowser'} options.step
 * @param {number} [options.hostDelayMs]
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.respectRobots] default: the owner switch CRAWLER_RESPECT_ROBOTS
 * @param {(url: string) => Promise<AntiBotPage>} [options.transport] tests: replaces the rung
 * @param {typeof launchStealthOrChromium} [options.launch] tests: replaces the browser launcher
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {(line: string) => void} [options.log]
 */
export function createAntiBotFetcher({
  step,
  hostDelayMs = ANTIBOT_DEFAULT_HOST_DELAY_MS,
  timeoutMs = 45_000,
  respectRobots = robotsEnforced(),
  transport,
  launch = launchStealthOrChromium,
  now = Date.now,
  sleep = defaultSleep,
  log = (line) => console.warn(line),
} = {}) {
  if (!ANTIBOT_STEPS.includes(step)) throw new TypeError(`antibot-fetch: unknown step "${step}"`);
  const nextSlotAt = new Map();
  // robots.txt is a policy of an origin (scheme, host and port), not of a host:
  // http://example.test and https://example.test may say different things.
  const robotsByOrigin = new Map();
  const stats = { requests: 0, challenged: 0, refused: 0, backoffs: 0, robotsBlocked: 0 };
  let session = null;
  let sessionInitPromise = null;
  let browserOperationTail = Promise.resolve();
  let closePromise = null;

  const rung = transport || (step === 'tls' ? tlsTransport : browserTransport);

  // The slot is reserved synchronously, before any await: two requests to one
  // host that arrive together read different slots, one `hostDelayMs` (or the
  // host's Crawl-delay) apart, instead of both reading the same free slot and
  // starting together.
  async function pace(host, extraDelayMs = 0) {
    const at = now();
    const slot = Math.max(at, nextSlotAt.get(host) ?? 0);
    nextSlotAt.set(host, slot + Math.max(hostDelayMs, extraDelayMs));
    if (slot > at) await sleep(slot - at);
  }

  async function initializeBrowserSession() {
    const browser = await launch({
      purpose: 'crawler',
      headless: true,
      locale: 'it-CH',
      timezone: 'Europe/Zurich',
      args: ['--disable-blink-features=AutomationControlled'],
      fallbackOptions: { headless: true, args: ['--disable-blink-features=AutomationControlled'] },
    });
    const current = { browser, context: null, page: null, navigations: [] };
    // Record each acquired handle before the next async initialization step so
    // close() can release a partially initialized session after any failure.
    session = current;
    try {
      const stealth = isStealthBrowser(browser);
      if (step === 'cloakbrowser' && !stealth) {
        const error = new Error('antibot-fetch: step "cloakbrowser" needs CloakBrowser, and this run got stock Chromium');
        error.antiBotUnavailable = 'cloakbrowser_not_available';
        throw error;
      }
      const context = await browser.newContext(stealth
        ? { viewport: null }
        : {
            userAgent: chromeUserAgent(typeof browser.version === 'function' ? browser.version() : ''),
            locale: 'it-CH',
            timezoneId: 'Europe/Zurich',
            viewport: { width: 1366, height: 800 },
            extraHTTPHeaders: { 'Accept-Language': 'it-CH,it;q=0.9,de-CH;q=0.8,en;q=0.7' },
          });
      current.context = context;
      if (!stealth) await context.addInitScript(STEALTH_INIT_SCRIPT);
      const page = await context.newPage();
      current.page = page;
      // Every main-frame document response, in order: the status of the one
      // that produced the body we return is the last of them (a challenge
      // answers 403, the page it reloads into answers for itself).
      page.on('response', (answer) => {
        try {
          if (answer.request().isNavigationRequest() && answer.frame() === page.mainFrame()) {
            current.navigations.push({ status: answer.status(), url: answer.url() });
          }
        } catch { /* a response that vanished with its frame proves nothing */ }
      });
      return current;
    } catch (error) {
      if (session === current) session = null;
      await closeSession(current);
      throw error;
    }
  }

  async function browserSession() {
    if (closePromise) throw new Error('antibot-fetch: browser session is already closed');
    if (session?.page) return session;
    if (!sessionInitPromise) sessionInitPromise = initializeBrowserSession();
    const pending = sessionInitPromise;
    try {
      return await pending;
    } finally {
      if (sessionInitPromise === pending) sessionInitPromise = null;
    }
  }

  async function browserTransport(url) {
    const current = await browserSession();
    if (closePromise) throw new Error('antibot-fetch: browser session is already closed');
    const operation = browserOperationTail.catch(() => {}).then(async () => {
      if (closePromise || session !== current) {
        throw new Error('antibot-fetch: browser session is already closed');
      }
      const { page } = current;
      current.navigations.length = 0;
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(timeoutMs, 30_000) });
      // A JavaScript challenge solves itself in the page and then reloads: give
      // it a bounded time, never more, and never touch a CAPTCHA.
      let html = await page.content();
      for (let waited = 0; waited < CHALLENGE_SETTLE_MS && looksLikeAntiBotChallenge(html); waited += CHALLENGE_POLL_MS) {
        await page.waitForTimeout(CHALLENGE_POLL_MS);
        html = await page.content().catch(() => html);
      }
      // One more try on the same page when the challenge did not clear: the
      // interstitial usually answers on the second navigation of a warm session.
      if (looksLikeAntiBotChallenge(html)) {
        await page.reload({ waitUntil: 'domcontentloaded', timeout: Math.max(timeoutMs, 30_000) }).catch(() => null);
        html = await page.content().catch(() => html);
        for (let waited = 0; waited < CHALLENGE_SETTLE_MS && looksLikeAntiBotChallenge(html); waited += CHALLENGE_POLL_MS) {
          await page.waitForTimeout(CHALLENGE_POLL_MS);
          html = await page.content().catch(() => html);
        }
      }
      // The status of the navigation that produced this body, not of the first
      // one: a challenge answers 403 and its reload answers for itself, so a reload
      // that ends in 404 or 500 stays a 404 or 500. The one exception is a challenge
      // that cleared WITHOUT another navigation (the interstitial rewrote the page
      // in place): the only response seen is its own 403, and the body is the page.
      const seen = current.navigations;
      let status = seen.length ? seen[seen.length - 1].status : (response?.status?.() ?? 0);
      if (seen.length <= 1 && status === 403 && !looksLikeAntiBotChallenge(html)) status = 200;
      const finalUrl = page.url?.() || (seen.length ? seen[seen.length - 1].url : url);
      if (!html || !html.trim()) return { status, body: '', url: finalUrl };
      // robots.txt is a text document: the browser wraps it in a <pre>.
      if (/\/robots\.txt(?:$|\?)/.test(url)) {
        const text = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
        return { status, body: text || html, url: finalUrl };
      }
      return { status, body: html, url: finalUrl };
    });
    browserOperationTail = operation.catch(() => {});
    return operation;
  }

  async function tlsTransport(url) {
    let Impit;
    try {
      ({ Impit } = await import('impit'));
    } catch {
      const error = new Error('antibot-fetch: step "tls" needs the `impit` package, which is not installed');
      error.antiBotUnavailable = 'impit_not_installed';
      throw error;
    }
    session ||= { client: new Impit({ browser: 'chrome', timeout: timeoutMs, followRedirects: true }) };
    const response = await session.client.fetch(url, {
      headers: { 'Accept-Language': 'it-CH,it;q=0.9,de-CH;q=0.8,en;q=0.7' },
    });
    return { status: response.status, body: await response.text(), url: response.url };
  }

  // The promise is cached, not the verdict: concurrent first requests to a host
  // share ONE robots.txt read.
  function readRobots(origin, host) {
    if (!robotsByOrigin.has(origin)) robotsByOrigin.set(origin, loadRobots(origin, host));
    return robotsByOrigin.get(origin);
  }

  async function loadRobots(origin, host) {
    await pace(host);
    let verdict;
    try {
      const robotsUrl = `${origin}/robots.txt`;
      const page = await rung(robotsUrl);
      if (!sameSiteAfterRedirect(robotsUrl, page.url)) verdict = { text: '', readable: false, reason: `robots.txt redirected to ${page.url}` };
      else if (page.status === 404 || page.status === 410) verdict = { text: '', readable: true };
      else if (page.status >= 200 && page.status < 300 && !looksLikeAntiBotChallenge(page.body)) verdict = { text: page.body, readable: true };
      else verdict = { text: '', readable: false, reason: `robots.txt HTTP ${page.status}` };
    } catch (error) {
      if (error?.antiBotUnavailable) throw error;
      verdict = { text: '', readable: false, reason: `robots.txt ${error?.message || error}` };
    }
    return verdict;
  }

  /**
   * One public page through the member's rung. Resolves to the HTML, or `null`
   * when robots.txt (if obeyed) forbids it or cannot be read, or the page stays
   * a challenge or a refusal after the bounded backoff.
   */
  async function fetchHtml(rawUrl) {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const host = url.host.toLowerCase();
    const robots = respectRobots ? await readRobots(url.origin, host) : { text: '', readable: true };
    if (!robots.readable) {
      log(`⚠️ antibot-fetch[${step}] ${host}: ${robots.reason}; robots.txt not readable, fetch refused`);
      return null;
    }
    const rules = evaluateRobots(robots.text, `${url.pathname}${url.search}`);
    if (!rules.allowed) {
      stats.robotsBlocked += 1;
      log(`⚠️ antibot-fetch[${step}] ${host}: robots.txt disallows ${url.pathname}`);
      return null;
    }
    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt += 1) {
      await pace(host, rules.crawlDelayMs);
      stats.requests += 1;
      const page = await rung(rawUrl);
      if (!sameSiteAfterRedirect(rawUrl, page.url)) {
        // The other site's robots.txt was never read: not a page we may take.
        stats.refused += 1;
        log(`⚠️ antibot-fetch[${step}] ${host}: redirected to another site (${new URL(page.url).host}) for ${url.pathname}`);
        return null;
      }
      if (respectRobots && page.url && !sameOrigin(rawUrl, page.url)) {
        // Same host, another scheme or port: that origin has its own robots.txt,
        // and it must allow the path the redirect landed on.
        const landed = new URL(page.url);
        const landedRobots = await readRobots(landed.origin, landed.host.toLowerCase());
        if (!landedRobots.readable || !evaluateRobots(landedRobots.text, `${landed.pathname}${landed.search}`).allowed) {
          stats.robotsBlocked += 1;
          log(`⚠️ antibot-fetch[${step}] ${host}: redirected to ${landed.origin}, whose robots.txt ${landedRobots.readable ? 'disallows' : 'cannot be read for'} ${landed.pathname}`);
          return null;
        }
      }
      const challenged = looksLikeAntiBotChallenge(page.body);
      if (page.status >= 200 && page.status < 300 && !challenged && page.body.trim()) return page.body;
      if (challenged) stats.challenged += 1;
      else stats.refused += 1;
      // A settled challenge or a 404 answers the same way the next time.
      const retryable = !challenged && RETRYABLE_STATUSES.has(page.status);
      if (!retryable || attempt >= BACKOFF_MS.length) {
        log(`⚠️ antibot-fetch[${step}] ${host}: HTTP ${page.status}${challenged ? ' (challenge not cleared)' : ''} for ${url.pathname} [${page.body.length} bytes: ${page.body.replace(/\s+/g, ' ').slice(0, 120)}]`);
        return null;
      }
      stats.backoffs += 1;
      await sleep(BACKOFF_MS[attempt]);
    }
    return null;
  }

  async function closeSession(current) {
    if (!current) return;
    try { await current.page?.close?.(); } catch { /* close remaining browser resources */ }
    try { await current.context?.close?.(); } catch { /* close remaining browser resources */ }
    try { await current.browser?.close?.(); } catch { /* close remaining browser resources */ }
  }

  function close() {
    if (!closePromise) {
      const pendingInit = sessionInitPromise;
      const pendingBrowserOperations = browserOperationTail;
      closePromise = (async () => {
        if (pendingInit) {
          try { await pendingInit; } catch { /* initialization already cleaned its partial session */ }
        }
        try { await pendingBrowserOperations; } catch { /* queued operations must not block cleanup */ }
        const current = session;
        session = null;
        await closeSession(current);
      })();
    }
    return closePromise;
  }

  return { fetchHtml, close, stats, step };
}

/**
 * `browserFetchImpl` for the spec crawler: the shape it already calls
 * (`(url, { timeoutMs }) => Promise<string|null>`), for a member whose spec
 * opted in. The caller owns this transport and must explicitly close it.
 */
export function antiBotFetchImplForSpec(spec, options = {}) {
  const step = antiBotStepFor(spec);
  if (!step) return null;
  const fetcher = createAntiBotFetcher({ step, ...options });
  const impl = (url) => fetcher.fetchHtml(url);
  impl.close = fetcher.close;
  impl.fetcher = fetcher;
  return impl;
}
