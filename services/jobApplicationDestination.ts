import {
  getFoglioOfficialApplicationEvidenceById,
  getFoglioOfficialApplicationEvidenceByTargetUrl,
  resolveFoglioOfficialApplicationEvidence,
} from './foglioOfficialApplicationEvidence.mjs';

export interface JobApplicationDestinationJob {
  id?: string;
  externalId?: string;
  officialApplicationEvidenceId?: string;
  officialNoticeApplicationDelivery?: string;
  validThrough?: string | null;
  validThroughSource?: string | null;
  deadline?: string | null;
  companyKey?: string;
  company?: string;
  url?: string;
  applyUrl?: string;
}

export type JobActionDestination =
  | { kind: 'application'; href: string }
  | { kind: 'official-notice'; href: string }
  | { kind: 'official-portal'; href: string };

const FOGLIO_UFFICIALE_TI_KEY = 'foglio-ufficiale-ti';
const FOGLIO_UFFICIALE_TI_PDF_ORIGIN = 'https://www.amtsblattportal.ch';

function isFoglioOfficialPdfUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.origin === FOGLIO_UFFICIALE_TI_PDF_ORIGIN
      && /^\/api\/v1\/publications\/[A-Za-z0-9-]+\/pdf\/?$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function safeFoglioOfficialPdfHref(rawUrl: string): string {
  try {
    const url = new URL(String(rawUrl || '').trim());
    return isFoglioOfficialPdfUrl(url.href)
      && !url.username
      && !url.password
      && !url.port
      && !url.search
      && !url.hash
      ? url.href
      : '';
  } catch {
    return '';
  }
}

function foglioOfficialPdfId(job: JobApplicationDestinationJob): string {
  if (job.companyKey !== FOGLIO_UFFICIALE_TI_KEY) return '';

  const prefix = `${FOGLIO_UFFICIALE_TI_KEY}-`;
  const rawJobId = typeof job.id === 'string' ? job.id.trim() : '';
  const idFromJob = rawJobId.startsWith(prefix)
    ? rawJobId.slice(prefix.length)
    : '';
  const externalId = typeof job.externalId === 'string' ? job.externalId.trim() : '';
  if (rawJobId && !idFromJob) return '';
  if (externalId && idFromJob && externalId !== idFromJob) return '';

  const publicationId = externalId || idFromJob;
  return /^[A-Za-z0-9-]+$/.test(publicationId) ? publicationId : '';
}

/**
 * A Foglio listing's `url` is the signed official notice PDF. Treat it as a
 * notice link only when the employer key, publication ID and exact official
 * PDF route agree, so a generic URL from another employer cannot be mistaken
 * for the signed notice.
 */
export function isFoglioOfficialNoticePdf(job: JobApplicationDestinationJob): boolean {
  const publicationId = foglioOfficialPdfId(job);
  if (!publicationId) return false;

  const rawUrl = String(job.url || '').trim();
  try {
    const url = new URL(rawUrl);
    return url.origin === FOGLIO_UFFICIALE_TI_PDF_ORIGIN
      && url.pathname === `/api/v1/publications/${encodeURIComponent(publicationId)}/pdf`
      && !url.username
      && !url.password
      && !url.port
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

const KNOWN_DEAD_DESTINATION_HOSTS = new Set([
  'fa-eqai-saasfaprod1.fa.ocs.oraclecloud.com',
  'iaadtu.fa.ocs.oraclecloud.com',
  'iaadtu.fa.ocs.oraclecloud.eu',
  'ejwl.fa.us2.oraclecloud.com',
]);

const KNOWN_CAREER_SITE_BUILDER_HOSTS = new Set([
  'talents.hermes.com',
]);

const EMPLOYER_CAREERS_FALLBACKS: Record<string, string> = {
  'efg-international': 'https://www.efginternational.com/us/about/careers',
  ubp: 'https://www.ubp.com/en/about-us/careers/experienced-professionals',
};

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Career Site Builder job details use `/sites/{site}/job/{id}`. Some feeds
 * expose the plural `/jobs/{id}` form, which loads the site shell but resolves
 * to a not-found page. Restrict the rewrite to the verified Hermes host and
 * exact numeric detail route so unrelated ATS URLs are left intact.
 */
export function normalizeExternalJobDetailUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return rawUrl;
    if (!KNOWN_CAREER_SITE_BUILDER_HOSTS.has(url.hostname.toLowerCase())) return rawUrl;

    const match = url.pathname.match(/^(.*\/sites\/[^/]+)\/jobs\/(\d+)\/?$/);
    if (!match) return rawUrl;

    url.pathname = `${match[1]}/job/${match[2]}`;
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function isOracleCandidateUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (host.endsWith('.oraclecloud.com') || host.endsWith('.oraclecloud.eu'))
      && parsed.pathname.includes('/hcmUI/CandidateExperience/');
  } catch {
    return false;
  }
}

export function isKnownDeadJobDestination(rawUrl = ''): boolean {
  return KNOWN_DEAD_DESTINATION_HOSTS.has(hostOf(rawUrl));
}

function employerFallback(job: JobApplicationDestinationJob): string {
  const key = String(job.companyKey || '').trim().toLowerCase();
  if (EMPLOYER_CAREERS_FALLBACKS[key]) return EMPLOYER_CAREERS_FALLBACKS[key];

  const company = String(job.company || '').trim().toLowerCase();
  if (company.includes('efg international')) return EMPLOYER_CAREERS_FALLBACKS['efg-international'];
  if (company.includes('union bancaire privée')) return EMPLOYER_CAREERS_FALLBACKS.ubp;
  return '';
}

function isRetiredKnownEmployerOracleUrl(rawUrl: string, job: JobApplicationDestinationJob): boolean {
  if (!isOracleCandidateUrl(rawUrl)) return false;
  const key = String(job.companyKey || '').trim().toLowerCase();
  const company = String(job.company || '').trim().toLowerCase();
  return key.includes('efg')
    || key === 'ubp'
    || key.includes('marriott')
    || company.includes('efg international')
    || company.includes('union bancaire privée')
    || company.includes('marriott');
}

/**
 * Select the URL used by an application CTA.
 *
 * Crawler records retain their original `url` for provenance, but a handful
 * of Oracle tenants have been retired while their employer detail pages are
 * still valid. Prefer the live employer detail URL, or the explicit careers
 * fallback for EFG/UBP, instead of emitting a known dead ATS destination.
 */
export function resolveJobApplicationUrl(
  job: JobApplicationDestinationJob = {},
  fallbackUrl = '',
): string {
  const applyUrl = String(job.applyUrl || '').trim();
  const sourceUrl = String(job.url || '').trim();
  const candidate = applyUrl || sourceUrl || String(fallbackUrl || '').trim();
  const isDeadDestination = (url: string): boolean =>
    isKnownDeadJobDestination(url) || isRetiredKnownEmployerOracleUrl(url, job);

  if (!isDeadDestination(candidate)) return normalizeExternalJobDetailUrl(candidate);

  if (sourceUrl && !isDeadDestination(sourceUrl)) {
    return normalizeExternalJobDetailUrl(sourceUrl);
  }
  return normalizeExternalJobDetailUrl(employerFallback(job) || String(fallbackUrl || '').trim());
}

/**
 * Resolve the static job-detail action without treating the signed Foglio PDF
 * as an application handoff. Foglio requires a distinct resolved HTTPS
 * destination; a typed written-delivery mode or a missing, malformed, HTTP or
 * PDF URL points to the notice. L3 separately validates the crawler value and
 * typed delivery mode. Other crawlers keep the current application behavior.
 */
export function resolveJobActionDestination(
  job: JobApplicationDestinationJob = {},
  fallbackUrl = '',
  now = new Date(),
): JobActionDestination {
  const applicationUrl = String(job.applyUrl || '').trim();
  const stagedEvidenceId = String(job.officialApplicationEvidenceId || '').trim();
  const stagedEvidence = getFoglioOfficialApplicationEvidenceById(stagedEvidenceId)
    || getFoglioOfficialApplicationEvidenceByTargetUrl(applicationUrl);
  if (stagedEvidenceId || stagedEvidence) {
    const currentEvidence = resolveFoglioOfficialApplicationEvidence(job, now);
    if (currentEvidence?.kind === 'direct-posting'
      && currentEvidence.externalId === stagedEvidence?.externalId
      && applicationUrl === currentEvidence.targetUrl) {
      return { kind: 'application', href: currentEvidence.targetUrl };
    }

    // An exact registered target remains identifiable after serialization even
    // when its posting identity or source deadline has since changed. Do not
    // let the generic application fallback revive that stale override.
    const sourceUrl = String(job.url || '').trim();
    const hasMatchingRegisteredIdentity = Boolean(stagedEvidence)
      && job.companyKey === FOGLIO_UFFICIALE_TI_KEY
      && job.id === `${FOGLIO_UFFICIALE_TI_KEY}-${stagedEvidence?.externalId}`
      && (!job.externalId || job.externalId === stagedEvidence?.externalId);
    const noticeHref = safeFoglioOfficialPdfHref(sourceUrl)
      || (hasMatchingRegisteredIdentity ? stagedEvidence?.noticePdfUrl || '' : '');
    return { kind: 'official-notice', href: noticeHref };
  }

  if (isFoglioOfficialNoticePdf(job)) {
    if (job.officialNoticeApplicationDelivery === 'writing') {
      return { kind: 'official-notice', href: String(job.url).trim() };
    }
    const officialEvidence = resolveFoglioOfficialApplicationEvidence(job, now);
    if (officialEvidence?.kind === 'official-portal' && !applicationUrl) {
      return { kind: 'official-portal', href: officialEvidence.targetUrl };
    }
    if (officialEvidence?.kind === 'direct-posting'
      && applicationUrl === officialEvidence.targetUrl) {
      return { kind: 'application', href: officialEvidence.targetUrl };
    }
    try {
      const candidate = new URL(applicationUrl);
      const resolvedHref = resolveJobApplicationUrl(job, fallbackUrl);
      const resolved = new URL(resolvedHref);
      const verifiedExternalHandoff = candidate.protocol === 'https:'
        && !candidate.username
        && !candidate.password
        && !isFoglioOfficialPdfUrl(candidate.href)
        && resolved.protocol === 'https:'
        && !resolved.username
        && !resolved.password
        && !isFoglioOfficialPdfUrl(resolved.href);
      if (verifiedExternalHandoff) {
        return { kind: 'application', href: resolvedHref };
      }
    } catch {
      // A missing or malformed applyUrl is not an application handoff. The
      // exact source PDF remains the truthful destination; L3 owns the bad
      // crawler value and continues to report it.
    }
    return { kind: 'official-notice', href: String(job.url).trim() };
  }
  return { kind: 'application', href: resolveJobApplicationUrl(job, fallbackUrl) };
}

const OFFICIAL_ACTION_LABELS = {
  'official-notice': {
    it: 'Leggi l’avviso ufficiale',
    en: 'Read the official notice',
    de: 'Amtliche Bekanntmachung lesen',
    fr: 'Lire l’avis officiel',
  },
  'official-portal': {
    it: 'Apri il portale ufficiale',
    en: 'Open the official portal',
    de: 'Offizielles Portal öffnen',
    fr: 'Ouvrir le portail officiel',
  },
} as const;

export type JobActionLocale = keyof typeof OFFICIAL_ACTION_LABELS['official-notice'];

export function jobActionLabel(
  kind: JobActionDestination['kind'],
  locale: JobActionLocale,
  applicationLabel: string,
): string {
  return kind === 'application' ? applicationLabel : OFFICIAL_ACTION_LABELS[kind][locale];
}
