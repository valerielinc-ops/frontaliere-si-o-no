/**
 * nav-v1: on a phone, does a tap on a job ad keep the in-app navigation
 * (`control`) or does the browser follow the link to the ad's published page
 * (`document`)? This module is the one place that decides. Off, not known yet
 * or invalid = the in-app navigation and nobody enrolled.
 */

// useNavigationState imports this module: analytics, Firebase and the crawler
// list are loaded on demand, to stay out of its chunk.
import type { Analytics } from './analytics';
import { isLikelyBot } from './botPatterns';
import { JOB_BOARD_STATIC_CONTENT_SELECTOR } from './initialPaintBootstrap';
import { hashJobGateKey } from './jobGateExperimentCore.mjs';
import { jobPageExists } from './jobPageNavigation';
import { isNewsletterAutologinInFlight } from './newsletterAutologinSignal';
import { hasActiveReaderNoAdsEntitlement } from './readerEntitlement';

export const NAV_EXPERIMENT_ID = 'nav-v1';
export const NAV_RC_KEYS = Object.freeze({
  enabled: 'ADS_NAV_EXPERIMENT_ENABLED',
  arms: 'ADS_NAV_EXPERIMENT_ARMS',
  force: 'ADS_NAV_EXPERIMENT_FORCE',
});
export type NavArm = 'control' | 'document';
const NAV_ARMS: readonly NavArm[] = ['control', 'document'];

const isOn = (value: unknown): boolean => String(value ?? '').trim().toLowerCase() === 'true';

function parseWeights<Arm extends string>(raw: string, known: readonly Arm[]): Array<[Arm, number]> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const entries = Object.entries(parsed as Record<string, unknown>);
    const valid = entries.every(([arm, weight]) => known.includes(arm as Arm)
      && Number.isInteger(weight) && (weight as number) >= 0 && (weight as number) <= 10000);
    if (!valid || !entries.some(([, weight]) => (weight as number) > 0)) return null;
    return known.map((arm) => [arm, Number((parsed as Record<string, number>)[arm]) || 0]);
  } catch {
    return null;
  }
}

export interface AdExperimentInput {
  enabled?: string | null;
  arms?: string | null;
  force?: string | null;
  visitorId?: string | null;
}

/** The arm of a visitor, or null (not enrolled) for anything off or invalid. Shared by the ad tests. */
export function resolveAdExperimentArm<Arm extends string>(
  experimentId: string,
  known: readonly Arm[],
  { enabled, arms, force, visitorId }: AdExperimentInput,
): Arm | null {
  if (!isOn(enabled)) return null;
  const forced = String(force ?? '').trim().toLowerCase();
  if (forced) return known.includes(forced as Arm) ? forced as Arm : null;
  const weights = parseWeights(String(arms ?? ''), known);
  const id = String(visitorId ?? '').trim();
  if (!weights || !id) return null;
  let cursor = (hashJobGateKey(`${experimentId}:${id}`) / 4294967296)
    * weights.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [arm, weight] of weights) {
    if (cursor < weight) return arm;
    cursor -= weight;
  }
  return null;
}

export const resolveNavArm = (input: AdExperimentInput): NavArm | null =>
  resolveAdExperimentArm(NAV_EXPERIMENT_ID, NAV_ARMS, input);

/** Phones only; no ad-free subscribers. Bots never get an arm (readArm). */
function isPhoneWithAds(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(max-width: 767px)')?.matches === true
    && !hasActiveReaderNoAdsEntitlement();
}

let analytics: typeof Analytics | null = null;
let currentArm: NavArm | null = null;
let loading: Promise<NavArm | null> | null = null;
/** Job page path → its static page answers (false also while still asking). */
const publishedPages = new Map<string, boolean>();
let observer: IntersectionObserver | null = null;

/** Read a test's Remote Config keys and draw this visitor's arm; bots never get one. */
export async function readAdExperimentArm<Arm extends string>(
  keys: Readonly<{ enabled: string; arms: string; force: string }>,
  resolve: (input: AdExperimentInput) => Arm | null,
): Promise<Arm | null> {
  if (isLikelyBot()) return null;
  const { isCrawlerVisitorAgent } = await import('@/functions/src/lib/returnVisit.js');
  if (isCrawlerVisitorAgent(navigator.userAgent || '')) return null;
  const { getConfigValue } = await import('./firebase');
  const [enabled, arms, force] = await Promise.all([
    getConfigValue(keys.enabled),
    getConfigValue(keys.arms),
    getConfigValue(keys.force),
  ]);
  if (!isOn(enabled)) return null;
  const { getAssistedApplicationDistinctId } = await import('./assistedApplicationExperiment');
  return resolve({ enabled, arms, force, visitorId: getAssistedApplicationDistinctId() });
}

async function readArm(): Promise<NavArm | null> {
  return isPhoneWithAds() ? readAdExperimentArm(NAV_RC_KEYS, resolveNavArm) : null;
}

/** Resolve the arm once per document and tag both arms, before any tap. */
export function loadNavArm(): Promise<NavArm | null> {
  loading ??= readArm().then(async (arm) => {
    if (!arm) return null;
    analytics = (await import('./analytics')).Analytics;
    analytics.setAdExperiment(`${NAV_EXPERIMENT_ID}:${arm}`);
    currentArm = arm;
    return arm;
  }).catch(() => null);
  return loading;
}

/** True while a tap on a job ad should load a document. */
export function opensJobsAsDocuments(): boolean {
  // A page load would lose events still in memory and abort an email-link sign-in: stay in the app.
  return currentArm === 'document' && isPhoneWithAds() && analytics?.canLeaveDocument() === true
    && !isNewsletterAutologinInFlight();
}

function jobPath(href: string | null): string {
  if (!href) return '';
  try {
    const url = new URL(href, window.location.origin);
    return url.origin === window.location.origin ? url.pathname.replace(/\/+$/, '') || '/' : '';
  } catch {
    return '';
  }
}

/**
 * `ref` of a job link in the `document` arm: once the link comes into view, ask
 * whether its page is published, so that the tap itself needs no waiting.
 */
export function watchJobLink(link: HTMLAnchorElement | null): void {
  if (!link || typeof IntersectionObserver === 'undefined') return;
  observer ??= new IntersectionObserver((entries, self) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      self.unobserve(entry.target);
      const href = entry.target.getAttribute('href');
      const path = jobPath(href);
      // A card without a page of its own points at the page on screen: never remember that one.
      if (!href || !path || path === jobPath(window.location.href) || publishedPages.has(path)) continue;
      publishedPages.set(path, false);
      void jobPageExists(href).then((exists) => publishedPages.set(path, exists));
    }
  }, { rootMargin: '200px' });
  observer.observe(link);
}

/** Should the browser follow this job link? Only to a page known to be published. */
export function followsPublishedPage(link: Element): boolean {
  if (!opensJobsAsDocuments()) return false;
  const path = jobPath(link.getAttribute('href'));
  if (!path || path === jobPath(window.location.href)) return false;
  // A card of the prerendered listing was published together with its page.
  if (link.classList.contains('jc-link') && link.closest(JOB_BOARD_STATIC_CONTENT_SELECTOR)) return true;
  return publishedPages.get(path) === true;
}

export function resetNavExperimentForTests(): void {
  analytics = null;
  currentArm = null;
  loading = null;
  publishedPages.clear();
  observer = null;
}
