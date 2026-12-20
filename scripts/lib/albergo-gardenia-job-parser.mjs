#!/usr/bin/env node
/**
 * Albergo Gardenia authoritative source-state reader.
 *
 * The hotel does not publish vacancies today. Its legacy website has no
 * dedicated careers endpoint, so an empty snapshot is authoritative only
 * after every content page advertised by its sitemap has been fetched and
 * checked. Any incomplete inventory or newly observed career signal fails
 * closed and leaves the previous slice untouched.
 */
import { JSDOM } from 'jsdom';
import { ENTITY_MAP, ENTITY_PATTERN, decodeHtmlEntities } from './decode-html-entities.mjs';
import { isStealthBrowser, launchStealthOrChromium } from './stealth-browser.mjs';
import { CAREER_TOKEN_RX, HOST_DELAY_MS, UA } from './prospector/config.mjs';
import { NAMED, decodeEntities } from './prospector/entities.mjs';
import { extractJobPostingNodes } from './jobposting-jsonld.mjs';
import { politeFetch } from './prospector/polite-fetch.mjs';
import { RETRYABLE_STATUS, WAF_IP_BLOCK_STATUS } from './transient-fetch.mjs';

export const ALBERGO_GARDENIA_KEY = 'albergo-gardenia';
export const ALBERGO_GARDENIA_COMPANY_NAME = 'Albergo Gardenia';
export const ALBERGO_GARDENIA_COMPANY_DOMAIN = 'albergo-gardenia.ch';
export const ALBERGO_GARDENIA_HOME_URL = 'https://www.albergo-gardenia.ch/';
export const ALBERGO_GARDENIA_SITEMAP_URL = 'https://www.albergo-gardenia.ch/sitemap.xml';

export const ALBERGO_GARDENIA_FETCH_BUDGET = Object.freeze({
  sitemap: Object.freeze({ timeoutMs: 20_000, retries: 4, retryBaseMs: 1_500 }),
  content: Object.freeze({ timeoutMs: 15_000, retries: 2, retryBaseMs: 750 }),
});
export const ALBERGO_GARDENIA_TOTAL_BUDGET_MS = 30 * 60_000;
const CLOUDFLARE_BROWSER_ACTION_TIMEOUT_MS = 105_000;
const CLOUDFLARE_BROWSER_RENDERING_BACKENDS = Object.freeze([
  undefined,
  'kitesurf',
]);
const CLOUDFLARE_BROWSER_RENDERING_MAX_ATTEMPTS = CLOUDFLARE_BROWSER_RENDERING_BACKENDS.length;
const CLOUDFLARE_BROWSER_RENDERING_RETRY_DELAY_MS = 1_000;
const CLOUDFLARE_BROWSER_RENDERING_HTTP_ERROR = Symbol('cloudflare-browser-rendering-http-error');
// Cloudflare can reject the default Browser Rendering backend with 415 or
// 422 even when the same request is valid on the configured alternate backend
// (Gardenia runner issue #20950). Try the alternate once; keep other statuses
// and resource-identity failures fail-closed.
const CLOUDFLARE_BROWSER_RENDERING_BACKEND_RETRY_STATUSES = new Set([415, 422]);
export const ALBERGO_GARDENIA_MAX_DEADLINE_OVERHANG_MS = Math.max(
  ...Object.values(ALBERGO_GARDENIA_FETCH_BUDGET).map(({ timeoutMs, retries, retryBaseMs }) =>
    timeoutMs * (retries + 1) + retryBaseMs * retries * (retries + 1) / 2),
  CLOUDFLARE_BROWSER_ACTION_TIMEOUT_MS * CLOUDFLARE_BROWSER_RENDERING_MAX_ATTEMPTS
    + CLOUDFLARE_BROWSER_RENDERING_RETRY_DELAY_MS * (CLOUDFLARE_BROWSER_RENDERING_MAX_ATTEMPTS - 1),
);

const MIN_SITEMAP_URLS = 50;
const MIN_CONTENT_URLS = 40;
const CONTENT_PATH_RX = /^\/(?:index|story)\.php$/i;
const EXPECTED_BRAND_RX = /(?:albergo|villa|garni)\s+gardenia/i;
const GARDENIA_APEX_HOST = ALBERGO_GARDENIA_COMPANY_DOMAIN;
const GARDENIA_WWW_HOST = `www.${ALBERGO_GARDENIA_COMPANY_DOMAIN}`;
const GARDENIA_CLEAN_EGRESS_SOURCE_ID = 'gardenia-clean-egress-source';
const GARDENIA_CLEAN_EGRESS_ERROR_ID = 'gardenia-clean-egress-error';
// Bounded settle after `domcontentloaded` so a client-side redirect (e.g. a
// late inline `window.location = ...`) has a chance to land before we trust
// `page.url()`. Best-effort only: a timeout here just means no further
// navigation happened within the window, not a failure.
const POST_DOMCONTENTLOADED_SETTLE_TIMEOUT_MS = 2_000;

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

export function isAlbergoGardeniaJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');

  return (
    key === ALBERGO_GARDENIA_KEY
    || key.startsWith('albergo-gardenia')
    || company.includes('albergo gardenia')
    || isTrustedDomain(job?.url)
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === ALBERGO_GARDENIA_COMPANY_DOMAIN
      || host.endsWith(`.${ALBERGO_GARDENIA_COMPANY_DOMAIN}`);
  } catch {
    return false;
  }
}

function isSameGardeniaResource(leftUrl, rightUrl) {
  try {
    const left = new URL(leftUrl);
    const right = new URL(rightUrl);
    return isTrustedDomain(left.href)
      && isTrustedDomain(right.href)
      && left.pathname === right.pathname
      && left.search === right.search;
  } catch {
    return false;
  }
}

function isCanonicalGardeniaHost(hostname) {
  return hostname === GARDENIA_APEX_HOST || hostname === GARDENIA_WWW_HOST;
}

function gardeniaTransportCandidates(rawUrl, preferredHost = '') {
  const primary = new URL(rawUrl);
  if (!isCanonicalGardeniaHost(primary.hostname)) {
    return [primary.href];
  }
  const alternateHost = primary.hostname === GARDENIA_WWW_HOST
    ? GARDENIA_APEX_HOST
    : GARDENIA_WWW_HOST;
  const preferred = String(preferredHost || '').toLowerCase();
  const hosts = [preferred, primary.hostname, alternateHost]
    .filter((host, index, all) => isCanonicalGardeniaHost(host) && all.indexOf(host) === index);
  return hosts.map((host) => {
    const candidate = new URL(primary);
    candidate.hostname = host;
    return candidate.href;
  });
}

function isAllowedGardeniaBrowserUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:'
      && isCanonicalGardeniaHost(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Chromium transport used only after both ordinary HTTP aliases have produced
 * a connection-level status 0. GitHub runners have repeatedly exhausted the
 * Undici/DNS path to Gardenia while Chromium is already provisioned by Group19.
 * The browser is intentionally not a general proxy: every top-level request
 * and redirect remains HTTPS and on one of Gardenia's two canonical hosts;
 * subresources are unnecessary for the source-state proof and are blocked.
 * Eligibility also proves that politeFetch already evaluated robots.txt under
 * its documented unreachable-robots policy before this transport is entered.
 *
 * @param {{ launchBrowserImpl?: typeof launchStealthOrChromium, nowImpl?: () => number, sleepImpl?: (ms: number) => Promise<unknown> }} [runtime]
 */
export function createAlbergoGardeniaBrowserTransport({
  launchBrowserImpl = (options) => launchStealthOrChromium({
    purpose: 'crawler',
    ...options,
    fallbackOptions: options,
  }),
  nowImpl = Date.now,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let browserPromise = null;
  let contextPromise = null;
  let nextRequestAt = 0;

  async function reserveRequestSlot() {
    const now = nowImpl();
    const slot = Math.max(now, nextRequestAt);
    nextRequestAt = slot + HOST_DELAY_MS;
    if (slot > now) await sleepImpl(slot - now);
  }

  async function getContext() {
    if (!browserPromise) {
      browserPromise = launchBrowserImpl({
        headless: true,
        args: ['--disable-blink-features=AutomationControlled'],
      }).catch((error) => {
        browserPromise = null;
        throw error;
      });
    }
    if (!contextPromise) {
      contextPromise = (async () => {
        const browser = await browserPromise;
        const context = await browser.newContext(isStealthBrowser(browser)
          ? { viewport: null }
          : { userAgent: UA });
        await context.route('**/*', async (route) => {
          const request = route.request();
          if (
            request.resourceType() !== 'document'
            || !isAllowedGardeniaBrowserUrl(request.url())
          ) {
            await route.abort('blockedbyclient');
            return;
          }
          await route.continue();
        });
        return context;
      })().catch((error) => {
        contextPromise = null;
        throw error;
      });
    }
    return contextPromise;
  }

  return {
    async fetchPage(rawUrl, { timeoutMs = ALBERGO_GARDENIA_FETCH_BUDGET.content.timeoutMs } = {}) {
      if (!isAllowedGardeniaBrowserUrl(rawUrl)) {
        return {
          ok: false,
          status: 0,
          url: rawUrl,
          body: '',
          host: '',
          policyBlocked: true,
          error: 'Albergo Gardenia browser transport rejected a non-canonical URL',
        };
      }

      let page = null;
      try {
        await reserveRequestSlot();
        const context = await getContext();
        page = await context.newPage();
        const response = await page.goto(rawUrl, {
          waitUntil: 'domcontentloaded',
          timeout: timeoutMs,
        });
        if (!response) {
          return {
            ok: false,
            status: 0,
            url: rawUrl,
            body: '',
            host: new URL(rawUrl).hostname,
          };
        }
        const effectiveUrl = response.url();
        if (!isAllowedGardeniaBrowserUrl(effectiveUrl)) {
          return {
            ok: false,
            status: 0,
            url: effectiveUrl,
            body: '',
            host: '',
            policyBlocked: true,
            error: 'Albergo Gardenia browser transport escaped the canonical hosts',
          };
        }
        try {
          await page.waitForLoadState('networkidle', {
            timeout: POST_DOMCONTENTLOADED_SETTLE_TIMEOUT_MS,
          });
        } catch {
          // No further navigation settled within the bounded window; that is
          // fine, we still re-check page.url() below.
        }
        const settledUrl = page.url();
        if (!isSameGardeniaResource(settledUrl, effectiveUrl)) {
          return {
            ok: false,
            status: 0,
            url: settledUrl,
            body: '',
            host: '',
            policyBlocked: true,
            error: 'Albergo Gardenia browser transport observed a post-domcontentloaded redirect',
          };
        }
        const status = Number(response.status() || 0);
        const body = Buffer.from(await response.body()).toString('utf8');
        return {
          ok: status >= 200 && status < 300,
          status,
          url: effectiveUrl,
          body,
          host: new URL(effectiveUrl).hostname,
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          url: rawUrl,
          body: '',
          host: new URL(rawUrl).hostname,
          error: String(error?.message || error),
        };
      } finally {
        await page?.close?.().catch(() => {});
      }
    },

    async close() {
      const context = contextPromise ? await contextPromise.catch(() => null) : null;
      await context?.close?.().catch(() => {});
      const browser = browserPromise ? await browserPromise.catch(() => null) : null;
      await browser?.close?.().catch(() => {});
    },
  };
}

/**
 * Source text for the browser-side sitemap `<loc>` decoder, injected verbatim
 * into the Cloudflare browser-rendering script below. Built from the exact
 * same functions and lookup tables `decodeSitemapLocation()` uses on the Node
 * side (`.toString()` of the live functions, not a hand copy), so the two
 * contexts cannot drift apart the way the former DOM-`textarea` decoder did.
 */
export function gardeniaInjectedDecodeSource() {
  return `(() => {
    const ENTITY_MAP = ${JSON.stringify(ENTITY_MAP)};
    const ENTITY_PATTERN = new RegExp(${JSON.stringify(ENTITY_PATTERN.source)}, ${JSON.stringify(ENTITY_PATTERN.flags)});
    const NAMED = ${JSON.stringify(NAMED)};
    ${decodeHtmlEntities.toString()}
    ${decodeEntities.toString()}
    ${decodeSitemapLocation.toString()}
    return decodeSitemapLocation;
  })()`;
}

function gardeniaCloudflareInventoryScript() {
  return `(() => {
    const finish = (id, value) => {
      const output = document.createElement('pre');
      output.id = id;
      output.textContent = typeof value === 'string' ? value : JSON.stringify(value);
      document.body.replaceChildren(output);
    };
    const decode = ${gardeniaInjectedDecodeSource()};
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const contentPathRx = new RegExp(${JSON.stringify(CONTENT_PATH_RX.source)}, '${CONTENT_PATH_RX.flags}');
    (async () => {
      const sitemapResponse = await fetch('/sitemap.xml', {
        headers: { Accept: 'application/xml,text/xml,*/*' },
      });
      const sitemapBody = await sitemapResponse.text();
      const locations = [...sitemapBody.matchAll(/<loc>\\s*([^<]+?)\\s*<\\/loc>/gi)]
        .map((match) => decode(match[1]));
      const contentUrls = locations.filter((rawUrl) => {
        try { return contentPathRx.test(new URL(rawUrl).pathname); }
        catch { return false; }
      });
      const pages = [];
      for (const sourceUrl of contentUrls) {
        await sleep(${HOST_DELAY_MS});
        const gardeniaUrl = new URL(sourceUrl);
        gardeniaUrl.protocol = location.protocol;
        gardeniaUrl.hostname = location.hostname;
        const response = await fetch(gardeniaUrl.href, {
          headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
        });
        pages.push({
          requestedUrl: sourceUrl,
          status: response.status,
          url: response.url,
          body: await response.text(),
        });
      }
      finish('${GARDENIA_CLEAN_EGRESS_SOURCE_ID}', {
        homepageUrl: location.href,
        sitemap: {
          status: sitemapResponse.status,
          url: sitemapResponse.url,
          body: sitemapBody,
        },
        pages,
      });
    })().catch((error) => finish('${GARDENIA_CLEAN_EGRESS_ERROR_ID}', String(error?.message || error)));
  })();`;
}

/**
 * Clean-egress transport used only when the ordinary runner network and its
 * local Chromium process both time out before receiving any HTTP response.
 * One bounded Cloudflare browser session fetches the malformed sitemap as raw
 * text, then reads every advertised content page with the same solved browser
 * session and the usual host delay. The returned URLs and every page body are
 * still validated by the source-specific identity and zero-vacancy contract.
 *
 * @param {{ fetchImpl?: typeof fetch, sleepImpl?: (ms: number) => Promise<void>, gardeniaCfAccount?: string, gardeniaCfToken?: string, gardeniaCfKey?: string, gardeniaGithubToken?: string, gardeniaCfEmail?: string }} [runtime]
 */
export function createAlbergoGardeniaCleanEgressTransport({
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  gardeniaCfAccount = process.env.CF_ACCOUNT_ID,
  gardeniaCfToken = process.env.CF_API_TOKEN,
  gardeniaCfKey = process.env.CF_GLOBAL_API_KEY,
  gardeniaGithubToken = process.env.GITHUB_PAT,
  gardeniaCfEmail,
} = {}) {
  let inventoryPromise = null;

  async function loadAuthEmail(signal) {
    if (gardeniaCfEmail) return gardeniaCfEmail;
    if (!gardeniaGithubToken) throw Object.assign(new Error('GitHub token missing for Cloudflare auth identity'), { status: 401 });
    const response = await fetchImpl('https://api.github.com/user/emails', {
      headers: {
        Authorization: `Bearer ${gardeniaGithubToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': UA,
      },
      signal,
    });
    if (!response.ok) {
      throw Object.assign(new Error(`GitHub auth identity lookup failed (${response.status})`), {
        status: response.status,
      });
    }
    const emails = await response.json();
    const primary = Array.isArray(emails)
      ? emails.find((entry) => entry?.primary === true && entry?.verified === true)?.email
      : '';
    if (!primary) throw Object.assign(new Error('GitHub auth identity has no verified primary email'), { status: 401 });
    return primary;
  }

  async function loadInventory() {
    if (!gardeniaCfAccount || (!gardeniaCfToken && !gardeniaCfKey)) {
      throw Object.assign(new Error('Cloudflare clean-egress credentials are missing'), { status: 401 });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ALBERGO_GARDENIA_MAX_DEADLINE_OVERHANG_MS);
    try {
      const requestOptions = (authHeaders) => ({
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: ALBERGO_GARDENIA_HOME_URL,
          actionTimeout: CLOUDFLARE_BROWSER_ACTION_TIMEOUT_MS,
          gotoOptions: {
            waitUntil: 'domcontentloaded',
            timeout: 60_000,
          },
          addScriptTag: [{ content: gardeniaCloudflareInventoryScript() }],
          waitForSelector: {
            selector: `#${GARDENIA_CLEAN_EGRESS_SOURCE_ID}, #${GARDENIA_CLEAN_EGRESS_ERROR_ID}`,
            timeout: CLOUDFLARE_BROWSER_ACTION_TIMEOUT_MS,
          },
        }),
        signal: controller.signal,
      });
      const requestInventory = async (browserBackend) => {
        const authAttempts = [];
        if (gardeniaCfToken) {
          authAttempts.push({
            label: 'Cloudflare API token',
            getHeaders: async () => ({ Authorization: `Bearer ${gardeniaCfToken}` }),
          });
        }
        if (gardeniaCfKey) {
          authAttempts.push({
            label: 'Cloudflare Global API Key',
            getHeaders: async () => ({
              'X-Auth-Email': await loadAuthEmail(controller.signal),
              'X-Auth-Key': gardeniaCfKey,
            }),
          });
        }

        let response;
        for (const [index, attempt] of authAttempts.entries()) {
          const endpoint = new URL(
            `https://api.cloudflare.com/client/v4/accounts/${gardeniaCfAccount}/browser-rendering/content`,
          );
          if (browserBackend) endpoint.searchParams.set('browser', browserBackend);
          response = await fetchImpl(endpoint.toString(), requestOptions(await attempt.getHeaders()));
          const authRejected = response.status === 401 || response.status === 403;
          const hasFallback = index < authAttempts.length - 1;
          if (!authRejected || !hasFallback) break;
          console.warn(`  ⚠️ ${attempt.label} rejected by Cloudflare (${response.status}); trying the configured fallback credential.`);
        }
        if (!response.ok) {
          throw Object.assign(new Error(`Cloudflare browser rendering failed (${response.status})`), {
            status: response.status,
            [CLOUDFLARE_BROWSER_RENDERING_HTTP_ERROR]: true,
          });
        }
        const envelope = await response.json();
        if (!envelope?.success || typeof envelope?.result !== 'string') {
          throw Object.assign(new Error('Cloudflare browser rendering returned an invalid envelope'), { status: 502 });
        }
        const dom = new JSDOM(envelope.result);
        try {
          const remoteError = dom.window.document.getElementById(GARDENIA_CLEAN_EGRESS_ERROR_ID)?.textContent;
          if (remoteError) throw Object.assign(new Error(`Cloudflare Gardenia session failed: ${remoteError}`), { status: 502 });
          const payload = dom.window.document.getElementById(GARDENIA_CLEAN_EGRESS_SOURCE_ID)?.textContent;
          if (!payload) throw Object.assign(new Error('Cloudflare Gardenia session returned no inventory'), { status: 502 });
          return JSON.parse(payload);
        } finally {
          dom.window.close();
        }
      };

      for (let attempt = 1; attempt <= CLOUDFLARE_BROWSER_RENDERING_MAX_ATTEMPTS; attempt += 1) {
        const browserBackend = CLOUDFLARE_BROWSER_RENDERING_BACKENDS[attempt - 1];
        let snapshot;
        try {
          snapshot = await requestInventory(browserBackend);
        } catch (error) {
          const hasAnotherAttempt = attempt < CLOUDFLARE_BROWSER_RENDERING_MAX_ATTEMPTS;
          const status = Number(error?.status);
          const cloudflareHttpFailure = error?.[CLOUDFLARE_BROWSER_RENDERING_HTTP_ERROR] === true;
          if (!hasAnotherAttempt || !cloudflareHttpFailure
            || !CLOUDFLARE_BROWSER_RENDERING_BACKEND_RETRY_STATUSES.has(status)) throw error;
          console.warn(
            `  ⚠️ Cloudflare Gardenia browser API returned HTTP ${status} on attempt ${attempt}`
            + '; switching to the alternate rendering backend.',
          );
          await sleepImpl(CLOUDFLARE_BROWSER_RENDERING_RETRY_DELAY_MS);
          continue;
        }
        const hasWafResponse = gardeniaInventoryHasWafResponse(snapshot);
        const hasAnotherAttempt = attempt < CLOUDFLARE_BROWSER_RENDERING_MAX_ATTEMPTS;
        if (!hasWafResponse || !hasAnotherAttempt) return snapshot;
        const backendLabel = browserBackend ? ` (${browserBackend})` : '';
        console.warn(
          `  ⚠️ Cloudflare Gardenia inventory attempt ${attempt}/${CLOUDFLARE_BROWSER_RENDERING_MAX_ATTEMPTS}`
          + `${backendLabel} returned an HTTP WAF response; switching rendering backend.`,
        );
        await sleepImpl(CLOUDFLARE_BROWSER_RENDERING_RETRY_DELAY_MS);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async function inventory() {
    if (!inventoryPromise) {
      inventoryPromise = loadInventory().catch((error) => {
        inventoryPromise = null;
        throw error;
      });
    }
    return inventoryPromise;
  }

  return {
    async fetchPage(rawUrl) {
      if (!isAllowedGardeniaBrowserUrl(rawUrl)) {
        return {
          ok: false,
          status: 0,
          url: rawUrl,
          body: '',
          host: '',
          policyBlocked: true,
          error: 'Albergo Gardenia clean-egress transport rejected a non-canonical URL',
        };
      }
      try {
        const snapshot = await inventory();
        if (!isSameGardeniaResource(snapshot?.homepageUrl, ALBERGO_GARDENIA_HOME_URL)) {
          return {
            ok: false,
            status: 0,
            url: snapshot?.homepageUrl || '',
            body: '',
            host: '',
            policyBlocked: true,
            error: 'Albergo Gardenia clean-egress homepage identity mismatch',
          };
        }
        const target = new URL(rawUrl);
        const source = target.pathname === '/sitemap.xml'
          ? snapshot?.sitemap
          : snapshot?.pages?.find((page) => isSameGardeniaResource(page?.requestedUrl, rawUrl));
        if (!source) {
          return {
            ok: false,
            status: 502,
            url: rawUrl,
            body: '',
            host: target.hostname,
            error: 'Albergo Gardenia clean-egress inventory omitted the requested resource',
          };
        }
        let sourceHost;
        try {
          sourceHost = new URL(source.url || rawUrl).hostname;
        } catch {
          return {
            ok: false,
            status: 502,
            url: String(source.url || ''),
            body: '',
            host: '',
            error: 'Albergo Gardenia clean-egress resource URL is invalid',
          };
        }
        return {
          ok: Number(source.status || 0) >= 200 && Number(source.status || 0) < 300,
          status: Number(source.status || 0),
          url: source.url || rawUrl,
          body: String(source.body || ''),
          host: sourceHost,
        };
      } catch (error) {
        return {
          ok: false,
          status: Number(error?.status || 0),
          url: rawUrl,
          body: '',
          host: new URL(rawUrl).hostname,
          error: String(error?.message || error),
        };
      }
    },

    async close() {},
  };
}

function gardeniaFetchError(resource, response, sourceUrl = '') {
  const status = Number(response?.status || 0);
  /** @type {Error & { status?: number, code?: string, retryable?: boolean }} */
  const error = new Error(
    `Albergo Gardenia ${resource} fetch failed${sourceUrl ? ` for ${sourceUrl}` : ''} (${status})`,
  );
  // crawler-template may preserve data on connection-level failures. Tag every
  // response/policy outcome (including deterministic status 0 denials) so only
  // a genuine no-response exhaustion can enter that soft-exit branch.
  if (status > 0 || response?.blockedByRobots || response?.policyBlocked) {
    error.status = status;
  }
  if (response?.policyBlocked) error.code = 'ERR_PUBLIC_FETCH_POLICY';
  if (status === 0 && !response?.blockedByRobots && !response?.policyBlocked) {
    error.code = 'ERR_GARDENIA_CONNECTION_EXHAUSTED';
    error.retryable = true;
  }
  return error;
}

function gardeniaIdentityError(resource, wantedResource, actualUrl, status = 0) {
  const error = Object.assign(new Error(
    `Albergo Gardenia ${resource} identity mismatch: expected ${wantedResource}, received ${actualUrl || '(missing URL)'}`,
  ), {
    status: Number(status || 0),
    code: 'ERR_GARDENIA_RESOURCE_IDENTITY',
  });
  return error;
}

function gardeniaDeadlineError(sourceUrl) {
  const error = Object.assign(
    new Error(`Albergo Gardenia transport deadline exhausted before ${sourceUrl}`),
    {
      code: 'ERR_GARDENIA_CONNECTION_EXHAUSTED',
      retryable: true,
    },
  );
  return error;
}

function gardeniaInventoryHasWafResponse(snapshot) {
  if (WAF_IP_BLOCK_STATUS.has(Number(snapshot?.sitemap?.status))) return true;
  return Array.isArray(snapshot?.pages)
    && snapshot.pages.some((page) => WAF_IP_BLOCK_STATUS.has(Number(page?.status)));
}

/**
 * Fetch one bounded Gardenia source resource. The live host is served through
 * a two-hop CNAME chain and has intermittently timed out from GitHub Actions.
 * Give the slow origin an explicit per-attempt budget and, only after a pure
 * connection-level exhaustion (status 0), retry the byte-identical apex/www
 * host alias. Transient server/gateway responses use that same proven alias
 * boundary after the shared retry budget is exhausted: a 503 from one Gardenia
 * edge must not turn a complete authoritative inventory into a missing receipt.
 * Permanent HTTP responses, robots denials and URL-policy failures never cross
 * the alias boundary. An IP-reputation WAF response uses the bounded browser
 * fallback instead, because the alternate transport is specifically meant to
 * change egress identity. The caller still validates resource identity and
 * source content.
 *
 * @param {string} rawUrl
 * @param {{ kind?: 'sitemap'|'content', fetchPage?: typeof politeFetch, browserFetchPage?: typeof politeFetch, transportState?: { preferred?: 'browser', preferredHost?: string }, deadlineAt?: number, nowImpl?: () => number }} [runtime]
 */
export async function fetchAlbergoGardeniaSourcePage(
  rawUrl,
  {
    kind = 'content',
    fetchPage = politeFetch,
    browserFetchPage,
    transportState,
    deadlineAt = Infinity,
    nowImpl = Date.now,
  } = {},
) {
  const budget = ALBERGO_GARDENIA_FETCH_BUDGET[kind];
  if (!budget) throw new TypeError(`Unknown Albergo Gardenia fetch budget: ${kind}`);

  const fetchOptions = {
    ...budget,
    ...(kind === 'sitemap' ? { accept: 'application/xml,text/xml,*/*' } : {}),
  };
  if (transportState?.preferred === 'browser' && browserFetchPage) {
    if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(rawUrl);
    const response = await browserFetchPage(rawUrl, fetchOptions);
    if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(rawUrl);
    return response;
  }

  let last = null;
  const candidates = gardeniaTransportCandidates(rawUrl, transportState?.preferredHost);
  for (const [index, candidateUrl] of candidates.entries()) {
    if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(candidateUrl);
    const response = await fetchPage(candidateUrl, fetchOptions);
    if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(candidateUrl);
    last = response;
    if (response?.ok) {
      if (transportState && isCanonicalGardeniaHost(new URL(candidateUrl).hostname)) {
        transportState.preferredHost = new URL(candidateUrl).hostname;
      }
      return response;
    }

    const responseStatus = Number(response?.status || 0);
    const connectionFailure = responseStatus === 0
      && !response?.blockedByRobots
      && !response?.policyBlocked;
    const transientServerResponse = responseStatus >= 500
      && RETRYABLE_STATUS.has(responseStatus)
      && !response?.blockedByRobots
      && !response?.policyBlocked;
    const wafBlock = WAF_IP_BLOCK_STATUS.has(responseStatus)
      && !response?.blockedByRobots
      && !response?.policyBlocked;
    if (!connectionFailure && !transientServerResponse && !wafBlock) return response;
    if (wafBlock) {
      if (!browserFetchPage) return response;
      if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(rawUrl);
      console.warn(`  ⚠️ Gardenia HTTP WAF response (${responseStatus}) for ${rawUrl}; trying bounded Chromium transport.`);
      const browserResponse = await browserFetchPage(rawUrl, fetchOptions);
      if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(rawUrl);
      if (browserResponse?.ok && transportState) transportState.preferred = 'browser';
      return browserResponse;
    }
    if (index < candidates.length - 1) {
      const reason = transientServerResponse
        ? `transient HTTP ${responseStatus}`
        : 'origin connection exhaustion';
      console.warn(`  ⚠️ Gardenia ${reason} for ${candidateUrl}; trying the canonical host alias.`);
    }
  }

  const connectionFailure = Number(last?.status || 0) === 0
    && !last?.blockedByRobots
    && !last?.policyBlocked;
  const transientServerResponse = Number(last?.status || 0) >= 500
    && RETRYABLE_STATUS.has(Number(last?.status || 0))
    && !last?.blockedByRobots
    && !last?.policyBlocked;
  if ((connectionFailure || transientServerResponse) && browserFetchPage) {
    if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(rawUrl);
    const reason = transientServerResponse ? 'transient HTTP aliases exhausted' : 'HTTP aliases exhausted';
    console.warn(`  ⚠️ Gardenia ${reason} for ${rawUrl}; trying bounded Chromium transport.`);
    const response = await browserFetchPage(rawUrl, fetchOptions);
    if (nowImpl() >= deadlineAt) throw gardeniaDeadlineError(rawUrl);
    if (response?.ok && transportState) transportState.preferred = 'browser';
    return response;
  }
  return last;
}

export function decodeSitemapLocation(value = '') {
  let decoded = String(value).trim();
  // The live sitemap double-encodes query separators as `&amp;amp;`.
  // Decode to a fixed point instead of teaching URL identity about bad XML.
  for (let pass = 0; pass < 3; pass++) {
    const next = decodeEntities(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

/**
 * Parse and prove the bounded website inventory advertised by Gardenia.
 *
 * @param {string} xml
 * @returns {{ allUrls: string[], contentUrls: string[] }}
 */
export function parseAlbergoGardeniaSitemap(xml = '') {
  const locations = [...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)]
    .map((match) => decodeSitemapLocation(match[1]));
  if (locations.length < MIN_SITEMAP_URLS) {
    throw new Error(`Albergo Gardenia sitemap is incomplete (${locations.length} < ${MIN_SITEMAP_URLS})`);
  }

  const allUrls = [];
  const seen = new Set();
  for (const rawUrl of locations) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`Albergo Gardenia sitemap contains an invalid URL: ${rawUrl}`);
    }
    if (parsed.protocol !== 'https:' || !isTrustedDomain(parsed.href)) {
      throw new Error(`Albergo Gardenia sitemap escaped the trusted source: ${parsed.href}`);
    }
    parsed.hash = '';
    const normalized = parsed.toString();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      allUrls.push(normalized);
    }
  }
  if (allUrls.length !== locations.length) {
    throw new Error(`Albergo Gardenia sitemap contains duplicate identities (${locations.length - allUrls.length})`);
  }

  const contentUrls = allUrls.filter((url) => CONTENT_PATH_RX.test(new URL(url).pathname));
  if (contentUrls.length < MIN_CONTENT_URLS) {
    throw new Error(`Albergo Gardenia content inventory is incomplete (${contentUrls.length} < ${MIN_CONTENT_URLS})`);
  }
  if (allUrls.some((url) => CAREER_TOKEN_RX.test(new URL(url).pathname))) {
    throw new Error('Albergo Gardenia sitemap now advertises a career surface');
  }
  return { allUrls, contentUrls };
}

/**
 * Reject a newly introduced vacancy/career surface. We deliberately inspect
 * semantic headings and links rather than arbitrary body prose: old hotel
 * pages can mention work/jobs conversationally, while a navigable career
 * surface must expose a heading, link or structured JobPosting.
 *
 * @param {string} html
 * @param {string} pageUrl
 */
export function assertNoGardeniaCareerSurface(html = '', pageUrl = '') {
  const dom = new JSDOM(html, { url: pageUrl });
  try {
    const document = dom.window.document;
    const title = String(document.title || '').replace(/\s+/g, ' ').trim();
    if (!EXPECTED_BRAND_RX.test(title)) {
      throw new Error(`Albergo Gardenia source identity is missing at ${pageUrl}`);
    }

    if (extractJobPostingNodes(html).length > 0) {
      throw new Error(`Albergo Gardenia JobPosting detected at ${pageUrl}`);
    }

    const semanticNodes = document.querySelectorAll('title, h1, h2, h3, a[href]');
    for (const node of semanticNodes) {
      const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
      const href = node.tagName === 'A' ? String(node.getAttribute('href') || '') : '';
      if (CAREER_TOKEN_RX.test(text) || (href && CAREER_TOKEN_RX.test(href))) {
        throw new Error(`Albergo Gardenia career signal detected at ${pageUrl}`);
      }
    }
  } finally {
    dom.window.close();
  }
}

// Once `transportState.preferred` goes sticky to the browser (or clean-egress)
// transport, every remaining content page pays that transport's real cost
// instead of a plain HTTP fetch. `ALBERGO_GARDENIA_TOTAL_BUDGET_MS` is fixed;
// if the sitemap inventory grows past today's ~40 content pages while sticky,
// the run can silently run out of runway and only surface as a deadline
// error with no warning that it was close. Warn once, early, using the
// measured per-page cost of the sticky transport itself rather than a
// guessed constant.
const GARDENIA_STICKY_MARGIN_WARN_RATIO = 0.8;

function warnIfGardeniaStickyBudgetMarginThin({
  elapsedMs,
  pagesFetched,
  remainingPages,
  remainingBudgetMs,
  totalBudgetMs,
}) {
  if (remainingPages <= 0 || pagesFetched <= 0) return false;
  const avgMsPerPage = elapsedMs / pagesFetched;
  const projectedRemainingMs = avgMsPerPage * remainingPages;
  if (projectedRemainingMs < remainingBudgetMs * GARDENIA_STICKY_MARGIN_WARN_RATIO) return false;
  console.warn(
    `  ⚠️ Gardenia sticky transport budget margin thinning: ~${Math.round(avgMsPerPage)}ms/page`
    + ` × ${remainingPages} pages left ≈ ${Math.round(projectedRemainingMs)}ms projected,`
    + ` ${Math.round(remainingBudgetMs)}ms left in the ${totalBudgetMs}ms budget.`,
  );
  return true;
}

function markAuthoritativeEmptySnapshot(jobs, sourcePageCount) {
  Object.defineProperties(jobs, {
    gardeniaSnapshotState: { value: 'authoritative-site-zero', enumerable: false },
    discoveredCount: { value: 0, enumerable: false },
    sourcePageCount: { value: sourcePageCount, enumerable: false },
  });
  return jobs;
}

export function assertCompleteAlbergoGardeniaSnapshot(jobs) {
  if (
    !Array.isArray(jobs)
    || jobs.length !== 0
    || Reflect.get(jobs, 'gardeniaSnapshotState') !== 'authoritative-site-zero'
    || Number(Reflect.get(jobs, 'sourcePageCount')) < MIN_CONTENT_URLS
  ) {
    // Four conditions, so the message has to say WHICH one refused — see the
    // same reasoning on `assertCompleteArtisaSnapshot` (issue #7425 item 3):
    // a permanent parser drift and a transient fetch shortfall otherwise
    // produce the same red, and only one of them clears itself.
    throw new Error(
      'Albergo Gardenia snapshot is not a proven authoritative empty state: '
      + `rows=${Array.isArray(jobs) ? jobs.length : 'not-an-array'}, `
      + `state=${Array.isArray(jobs) ? Reflect.get(jobs, 'gardeniaSnapshotState') ?? '(unset)' : 'n/a'}, `
      + `sourcePageCount=${Array.isArray(jobs) ? Reflect.get(jobs, 'sourcePageCount') ?? '(unset)' : 'n/a'} `
      + `(min ${MIN_CONTENT_URLS})`,
    );
  }
  return true;
}

/**
 * @param {{ fetchPage?: typeof politeFetch, browserFetchPage?: typeof politeFetch, cleanEgressFetchPage?: typeof politeFetch, browserTransportFactory?: typeof createAlbergoGardeniaBrowserTransport, cleanEgressTransportFactory?: typeof createAlbergoGardeniaCleanEgressTransport, nowImpl?: () => number, totalBudgetMs?: number }} [runtime]
 */
export async function fetchAllAlbergoGardeniaJobs({
  fetchPage = politeFetch,
  browserFetchPage,
  cleanEgressFetchPage,
  browserTransportFactory = createAlbergoGardeniaBrowserTransport,
  cleanEgressTransportFactory = createAlbergoGardeniaCleanEgressTransport,
  nowImpl = Date.now,
  totalBudgetMs = ALBERGO_GARDENIA_TOTAL_BUDGET_MS,
} = {}) {
  console.log('🔍 Fetching Albergo Gardenia authoritative site inventory');
  console.log(`   Sitemap: ${ALBERGO_GARDENIA_SITEMAP_URL}\n`);
  const deadlineAt = nowImpl() + totalBudgetMs;
  const ownsBrowserTransport = !browserFetchPage && fetchPage === politeFetch;
  const browserTransport = ownsBrowserTransport ? browserTransportFactory() : null;
  const ownsCleanEgressTransport = !cleanEgressFetchPage && fetchPage === politeFetch;
  const cleanEgressTransport = ownsCleanEgressTransport ? cleanEgressTransportFactory() : null;
  const browserFetch = browserFetchPage || browserTransport?.fetchPage;
  const cleanEgressFetch = cleanEgressFetchPage || cleanEgressTransport?.fetchPage;
  let preferredFallback = browserFetch ? 'browser' : 'clean-egress';
  const effectiveBrowserFetch = browserFetch || cleanEgressFetch
    ? async (rawUrl, options) => {
        if (preferredFallback === 'clean-egress' || !browserFetch) {
          return cleanEgressFetch(rawUrl, options);
        }
        const response = await browserFetch(rawUrl, options);
        const responseStatus = Number(response?.status || 0);
        const connectionFailure = responseStatus === 0
          && !response?.blockedByRobots
          && !response?.policyBlocked;
        const wafBlock = WAF_IP_BLOCK_STATUS.has(responseStatus);
        if ((!connectionFailure && !wafBlock) || !cleanEgressFetch) return response;
        console.warn(`  ⚠️ Gardenia runner Chromium exhausted for ${rawUrl}; trying bounded clean-egress transport.`);
        const rescued = await cleanEgressFetch(rawUrl, options);
        if (rescued?.ok) preferredFallback = 'clean-egress';
        return rescued;
      }
    : undefined;
  const transportState = {};

  try {
    const sitemap = await fetchAlbergoGardeniaSourcePage(ALBERGO_GARDENIA_SITEMAP_URL, {
      kind: 'sitemap',
      fetchPage,
      browserFetchPage: effectiveBrowserFetch,
      transportState,
      deadlineAt,
      nowImpl,
    });
    if (!sitemap?.ok) throw gardeniaFetchError('sitemap', sitemap);
    if (!isSameGardeniaResource(
      sitemap.url || ALBERGO_GARDENIA_SITEMAP_URL,
      ALBERGO_GARDENIA_SITEMAP_URL,
    )) {
      throw gardeniaIdentityError(
        'sitemap',
        ALBERGO_GARDENIA_SITEMAP_URL,
        sitemap.url,
        sitemap.status,
      );
    }
    const { allUrls, contentUrls } = parseAlbergoGardeniaSitemap(sitemap.body);

    // The sitemap fetch can itself flip `transportState.preferred` to
    // 'browser' before this loop ever runs, so the sticky window may already
    // be open on content page 1 — seed the clock from here, not from the
    // first in-loop transition, or the first sticky page divides by a `null`
    // start time.
    let stickyTransportSince = transportState.preferred === 'browser' ? nowImpl() : null;
    let stickyTransportPageCount = 0;
    for (const [contentIndex, sourceUrl] of contentUrls.entries()) {
      const wasStickyBrowser = transportState.preferred === 'browser';
      const fetchStartedAt = nowImpl();
      const page = await fetchAlbergoGardeniaSourcePage(sourceUrl, {
        kind: 'content',
        fetchPage,
        browserFetchPage: effectiveBrowserFetch,
        transportState,
        deadlineAt,
        nowImpl,
      });
      if (!page?.ok) throw gardeniaFetchError('content', page, sourceUrl);
      if (!isSameGardeniaResource(page.url, sourceUrl)) {
        throw gardeniaIdentityError('content', sourceUrl, page.url, page.status);
      }
      assertNoGardeniaCareerSurface(page.body, page.url);

      if (transportState.preferred === 'browser') {
        if (!wasStickyBrowser) {
          stickyTransportSince = fetchStartedAt;
          stickyTransportPageCount = 0;
        }
        stickyTransportPageCount += 1;
        warnIfGardeniaStickyBudgetMarginThin({
          elapsedMs: nowImpl() - stickyTransportSince,
          pagesFetched: stickyTransportPageCount,
          remainingPages: contentUrls.length - (contentIndex + 1),
          remainingBudgetMs: deadlineAt - nowImpl(),
          totalBudgetMs,
        });
      }
    }

    console.log(`  ✅ ${allUrls.length} sitemap URLs; ${contentUrls.length} content pages; 0 vacancy surfaces.`);
    return markAuthoritativeEmptySnapshot([], contentUrls.length);
  } finally {
    await browserTransport?.close();
    await cleanEgressTransport?.close();
  }
}
