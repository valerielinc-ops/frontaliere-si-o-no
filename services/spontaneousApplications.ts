import { useEffect, useState } from 'react';
import { getPublicConfigValue } from './firebase';
import { cdnDataUrl, cdnFreshUrl } from './cdnDataBase';
import { canonicalCompanyProfileSlug, rawCompanySlug } from '@/build-plugins/shared/companyProfileSlug.mjs';
import type { Locale } from './i18n';
import {
  SPONTANEOUS_APPLICATIONS_RC_KEY,
  SPONTANEOUS_APPLICATION_KIND,
  isSpontaneousChannelFresh,
  isSpontaneousChannelListing,
  isSpontaneousJobId,
  normalizeDesiredArea,
  normalizeDesiredRole,
  spontaneousOrderTitle,
} from '@/functions/src/lib/spontaneousApplication.js';

export { SPONTANEOUS_APPLICATIONS_RC_KEY, isSpontaneousChannelFresh, isSpontaneousChannelListing, normalizeDesiredArea, normalizeDesiredRole };

/**
 * Candidatura spontanea: l'azienda non cerca una figura precisa, accetta candidature. NON e' un annuncio: i canali
 * stanno in un file a parte (`/data/spontaneous-channels.json`), mai fra i posti, e non producono `JobPosting`.
 */
export interface SpontaneousChannel {
  id: string;
  company: string;
  companyKey: string;
  url: string;
  canton: string;
  location: string;
  titleLang: string;
  /** The link opens a list of entries by role, not one form: official link only, no assisted application. */
  listing?: true;
  evidence: 'page' | 'feed';
  lastSeenAt: string | null;
  lastVerifiedAt: string | null;
}

/** True only once Remote Config says `on`; every doubt (loading, error, off) is false. */
export function useSpontaneousApplicationsEnabled(): boolean {
  return useSpontaneousApplicationsStatus() === true;
}

/** Null until Remote Config has resolved. */
export function useSpontaneousApplicationsStatus(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    getPublicConfigValue(SPONTANEOUS_APPLICATIONS_RC_KEY)
      .then((value) => { if (!cancelled) setEnabled(String(value ?? '').trim().toLowerCase() === 'on'); })
      .catch(() => { if (!cancelled) setEnabled(false); });
    return () => { cancelled = true; };
  }, []);
  return enabled;
}

function parseChannels(data: unknown, nowMs: number): SpontaneousChannel[] {
  const raw = data as { version?: unknown; channels?: unknown } | null;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.channels)) return [];
  return raw.channels.filter((record): record is SpontaneousChannel => Boolean(record
    && isSpontaneousJobId((record as SpontaneousChannel).id)
    && typeof (record as SpontaneousChannel).company === 'string' && (record as SpontaneousChannel).company
    && /^https:\/\//i.test(String((record as SpontaneousChannel).url || ''))
    && /^(?:it|en|de|fr)$/.test(String((record as SpontaneousChannel).titleLang || ''))
    && isSpontaneousChannelFresh(record, nowMs)));
}

let channelsRequest: Promise<SpontaneousChannel[]> | null = null;

/** The channels, read once per page load. Any failure is an empty list: nothing is shown. */
export function loadSpontaneousChannels(): Promise<SpontaneousChannel[]> {
  channelsRequest ??= fetch(cdnFreshUrl(cdnDataUrl('/data/spontaneous-channels.json')))
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => parseChannels(data, Date.now()))
    .catch(() => []);
  return channelsRequest;
}

/** Test helper: forget the page's cached read. */
export function resetSpontaneousChannelsRequest(): void {
  channelsRequest = null;
}

/** The channels, only while the switch is on. */
export function useSpontaneousChannels(enabled: boolean): SpontaneousChannel[] | null {
  const [channels, setChannels] = useState<SpontaneousChannel[] | null>(null);
  useEffect(() => {
    if (!enabled) { setChannels(null); return undefined; }
    let cancelled = false;
    void loadSpontaneousChannels().then((list) => { if (!cancelled) setChannels(list); });
    return () => { cancelled = true; };
  }, [enabled]);
  return channels;
}

function normalizeName(value: string): string {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * The channels of one employer's page. With a company key on both sides only the key counts: an equal name with
 * a different key is another employer, and a paid application must never reach it. The (normalized) name stands
 * in only when the key is missing on either side, and only if exactly one channel of the whole file has that
 * name: two employers with the same name give nothing.
 */
export function channelsOfCompany(channels: SpontaneousChannel[], names: { company?: string | null; companyKey?: string | null; companySlug?: string | null }): SpontaneousChannel[] {
  const key = String(names.companyKey || '').trim();
  const name = normalizeName(names.company || '');
  const sameName = name ? channels.filter((channel) => normalizeName(channel.company) === name) : [];
  return channels.filter((channel) => {
    // A crawler key can cover several employers even if only one has a channel.
    // Require the channel's own company route as well as a compatible identity.
    if (names.companySlug && names.companySlug !== rawCompanySlug(channel.company)) {
      const isCanonicalNameRoute = name === normalizeName(channel.company)
        && names.companySlug === canonicalCompanyProfileSlug(channel.company, channel.companyKey);
      if (!isCanonicalNameRoute) return false;
    }

    const channelKey = String(channel.companyKey || '').trim();
    if (key && channelKey) {
      if (key !== channelKey) return false;
      // A crawler key shared by several channels (an aggregator uses one for many employers) names no one of them.
      return channels.filter((other) => String(other.companyKey || '').trim() === key).length === 1
        || (sameName.length === 1 && sameName[0] === channel);
    }
    return sameName.length === 1 && sameName[0] === channel;
  });
}

/**
 * The channels that match every word of the search. A word of 2-3 letters must be a whole word of the company or
 * the place («ag» is not «Magazzino»); from 4 letters it is the start of a word. A canton code («TI») finds the
 * channels of that canton. An empty search matches all.
 */
export function channelsMatchingQuery(channels: SpontaneousChannel[], query: string): SpontaneousChannel[] {
  const words = normalizeName(query).split(' ').filter(Boolean);
  if (!words.length) return channels;
  return channels.filter((channel) => {
    const own = normalizeName(`${channel.company} ${channel.location}`).split(' ').filter(Boolean);
    const canton = normalizeName(channel.canton);
    return words.every((word) => (
      (canton !== '' && word === canton)
      || (word.length <= 3 ? own.includes(word) : own.some((candidate) => candidate.startsWith(word)))
    ));
  });
}

const SPONTANEOUS_DRAFT_KEY = 'frontaliere:spontaneous-board-draft';

export function storeSpontaneousBoardDraft(id: string, choice: SpontaneousChoice): void {
  try {
    sessionStorage.setItem(SPONTANEOUS_DRAFT_KEY, JSON.stringify({ id, ...choice, expiresAt: Date.now() + 10 * 60_000 }));
  } catch {
    // The board can still open the form when browser storage is unavailable.
  }
}

export function takeSpontaneousBoardDraft(id: string): SpontaneousChoice | null {
  try {
    const raw = sessionStorage.getItem(SPONTANEOUS_DRAFT_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (draft?.id !== id || typeof draft.expiresAt !== 'number' || draft.expiresAt <= Date.now()) return null;
    sessionStorage.removeItem(SPONTANEOUS_DRAFT_KEY);
    const desiredRole = normalizeDesiredRole(draft.desiredRole);
    const desiredArea = normalizeDesiredArea(draft.desiredArea);
    return { desiredRole, ...(desiredArea ? { desiredArea } : {}) };
  } catch {
    return null;
  }
}

export interface SpontaneousChoice {
  desiredRole: string;
  desiredArea?: string;
}

/**
 * The offer's job for a channel: the same shape the job board hands to the paid offer, with the kind and the
 * desired role the checkout sends. It never joins the job list; it exists only inside the offer.
 */
export function spontaneousJobFromChannel(
  channel: SpontaneousChannel,
  choice: SpontaneousChoice,
  descriptionByLocale: Record<Locale, string>,
): Record<string, unknown> {
  const role = normalizeDesiredRole(choice.desiredRole);
  const area = normalizeDesiredArea(choice.desiredArea);
  const locales: Locale[] = ['it', 'en', 'de', 'fr'];
  const titleByLocale = Object.fromEntries(locales.map((locale) => [locale, spontaneousOrderTitle(locale, role)]));
  return {
    id: channel.id,
    company: channel.company,
    companyKey: channel.companyKey || undefined,
    title: titleByLocale.it,
    titleByLocale,
    location: channel.location,
    canton: channel.canton,
    category: 'other',
    contract: 'full-time',
    currency: 'CHF',
    description: descriptionByLocale.it,
    descriptionByLocale,
    requirements: [],
    featured: false,
    displayPostingDate: '',
    postedDate: '',
    url: channel.url,
    applyUrl: channel.url,
    applicationKind: SPONTANEOUS_APPLICATION_KIND,
    desiredRole: role,
    ...(area ? { desiredArea: area } : {}),
  };
}

export function isSpontaneousJob(job: unknown): boolean {
  return (job as { applicationKind?: unknown } | null)?.applicationKind === SPONTANEOUS_APPLICATION_KIND;
}

/** The fields the checkout adds for a spontaneous application; nothing for an ordinary job. */
export function spontaneousCheckoutFields(job: unknown): { applicationKind?: 'spontaneous'; desiredRole?: string; desiredArea?: string } {
  if (!isSpontaneousJob(job)) return {};
  const source = job as { desiredRole?: string; desiredArea?: string };
  return {
    applicationKind: 'spontaneous',
    desiredRole: normalizeDesiredRole(source.desiredRole),
    ...(normalizeDesiredArea(source.desiredArea) ? { desiredArea: normalizeDesiredArea(source.desiredArea) } : {}),
  };
}

const CHECKOUT_ERROR_KEYS: Record<string, string> = {
  spontaneous_already_applied: 'jobBoard.spontaneous.alreadyApplied',
  spontaneous_channel_unavailable: 'jobBoard.spontaneous.channelUnavailable',
  spontaneous_unavailable: 'jobBoard.spontaneous.channelUnavailable',
  spontaneous_role_required: 'jobBoard.spontaneous.roleRequired',
};

/** The locale key that explains a spontaneous checkout error, or null for any other code. */
export function spontaneousCheckoutErrorKey(code: string): string | null {
  return CHECKOUT_ERROR_KEYS[code] ?? null;
}
