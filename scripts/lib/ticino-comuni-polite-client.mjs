/**
 * Client HTTP dei crawler comunali ticinesi. Applica robots.txt quando
 * robotsEnforced() è attivo e riserva un turno per host a ogni richiesta.
 * Lo User-Agent è scelto prima della prima richiesta, in base al registro.
 * Un 403, 406 o 429 viene restituito senza cambiare identità o trasporto.
 */
import { isAllowed, robotsEnforced, robotsFromResponse } from './robots-policy.mjs';
import { CRAWLER_BROWSER_USER_AGENT } from './crawler-browser-user-agent.mjs';

export const TICINO_COMUNI_USER_AGENT =
  'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';
export const TICINO_COMUNI_AGENT_TOKEN = 'FrontaliereTicinoBot';
export const MIN_GAP_MS = 5_000;
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Un path che robots.txt vieta: non e' un guasto, e non si riprova. */
export class RobotsDisallowedError extends Error {
  constructor(url, rule) {
    super(`robots.txt vieta ${url} (${rule})`);
    this.name = 'RobotsDisallowedError';
    this.robotsDisallowed = true;
    this.url = url;
  }
}

/** robots.txt irraggiungibile (5xx/rete): RFC 9309, vale come divieto totale. */
export class RobotsUnreachableError extends Error {
  constructor(origin) {
    super(`robots.txt irraggiungibile per ${origin}: nessuna lettura in questo giro`);
    this.name = 'RobotsUnreachableError';
    this.code = 'ECONNRESET';
  }
}

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 *   clock?: () => number,
 *   timeoutMs?: number,
 *   respectRobots?: boolean,
 *   browserHosts?: string[],
 * }} [options]
 */
export function createPoliteClient({
  fetchImpl = fetch,
  sleep = defaultSleep,
  clock = Date.now,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  respectRobots = robotsEnforced(),
  browserHosts = [],
} = {}) {
  const browserHostSet = new Set(browserHosts);
  const usesBrowserAgent = (url) => browserHostSet.has(new URL(url).hostname);
  const robotsByOrigin = new Map();
  const nextSlotByHost = new Map();

  async function waitForSlot(host, gapMs) {
    const nowMs = clock();
    const slot = Math.max(nextSlotByHost.get(host) ?? 0, nowMs);
    nextSlotByHost.set(host, slot + gapMs);
    if (slot > nowMs) await sleep(slot - nowMs);
  }

  async function timedFetch(url, init = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8');
    }
    if (usesBrowserAgent(url)) headers.set('User-Agent', CRAWLER_BROWSER_USER_AGENT);
    else if (!headers.has('User-Agent')) headers.set('User-Agent', TICINO_COMUNI_USER_AGENT);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, {
        redirect: 'follow',
        ...init,
        signal: controller.signal,
        headers,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function readRobots(origin) {
    await waitForSlot(new URL(origin).host, MIN_GAP_MS);
    try {
      const response = await timedFetch(`${origin}/robots.txt`, { headers: { Accept: 'text/plain,*/*;q=0.5' } });
      return robotsFromResponse(response.status, await response.text());
    } catch {
      return robotsFromResponse(503, '');
    }
  }

  /** La promessa in cache: due letture contemporanee fanno una richiesta sola. */
  function robotsFor(origin) {
    if (!robotsByOrigin.has(origin)) robotsByOrigin.set(origin, readRobots(origin));
    return robotsByOrigin.get(origin);
  }

  /** Il verdetto di robots.txt per un URL, senza consumare il turno dell'host. */
  async function canFetch(url) {
    if (!respectRobots) return { allowed: true, rule: null, crawlDelay: null };
    const { origin } = new URL(url);
    const robots = await robotsFor(origin);
    if (robots.state === 'unreachable') throw new RobotsUnreachableError(origin);
    return isAllowed(robots.parsed, usesBrowserAgent(url) ? 'Mozilla' : TICINO_COMUNI_AGENT_TOKEN, url);
  }

  /** Verifica robots.txt e attende il turno dell'host: anche per il browser. */
  async function reserve(url) {
    const target = String(url);
    const verdict = await canFetch(target);
    if (!verdict.allowed) throw new RobotsDisallowedError(target, verdict.rule);
    const gapMs = Math.max(MIN_GAP_MS, (verdict.crawlDelay ?? 0) * 1000);
    await waitForSlot(new URL(target).host, gapMs);
    return gapMs;
  }

  /**
   * Stessa forma di `fetch`, cosi' si puo' passare a extractPdfJobContentFromUrl.
   * Un errore di rete si ritenta una volta sola, nel turno successivo dell'host.
   */
  async function politeFetch(url, init = {}) {
    const target = String(url);
    const gapMs = await reserve(target);
    try {
      return await timedFetch(target, init);
    } catch {
      await waitForSlot(new URL(target).host, gapMs);
      return timedFetch(target, init);
    }
  }

  return { fetch: politeFetch, canFetch, reserve };
}
