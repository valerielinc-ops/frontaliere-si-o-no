/**
 * What only an open job ad needs: its JobPosting, its FAQ and its place facts
 * (postal code, border crossings). With the address tables behind them they are
 * over a hundred KB that no job list uses: useJobDetailRuntime loads this file.
 */
import type { JobListing } from '@/components/community/JobBoard';
import type { Locale } from '@/services/i18n';
import { buildJobPostingSchema, type JobInput } from '@/build-plugins/shared/jobPostingSchema';
import { isFullyRemoteListing } from '@/scripts/lib/jobposting-field-provenance.mjs';
import { buildJobPostingEditorialFields } from '@/services/jobs/jobPostingEditorial';
import { sanitizeJobTitle } from '@/services/relatedSearchClusters';
import { localizedJobDisplayTitle } from '../../scripts/lib/job-title-identity.mjs';

export { buildJobPostingFacts } from '@/build-plugins/shared/jobPostingSchema';
export { buildJobPostingFaqPairs } from '@/build-plugins/shared/jobPostingFaq';
export { getJobLocationSnapshot } from '@/services/jobLocationSnapshot';

/** The JobPosting of the ad on screen, or null when the builder rejects the record. */
export function buildDetailJobPosting(
  job: JobListing,
  { locale, canonicalUrl, origin, rawLogo }: { locale: Locale; canonicalUrl: string; origin: string; rawLogo: string | null },
) {
  const description = (
    job.descriptionByLocale?.[locale] ||
    job.descriptionByLocale?.['it'] ||
    job.description ||
    ''
  ).trim();
  const localizedTitle = sanitizeJobTitle(localizedJobDisplayTitle(job, locale));
  const isRemote = isFullyRemoteListing({ title: job.title, location: job.location });
  // JSON-LD hiringOrganization.logo needs a fetchable URL — companyLogoUrl can
  // now return an inlined initials data: URI (fine for <img>, not for schema),
  // so fall back to the site icon for those rather than emitting a data URI.
  // Root-relative same-origin paths (CDN base not injected, e.g. dev) are
  // absolutized: schema.org `logo` is URL-typed and Google can ignore a
  // relative value (#3473). `//` = protocol-relative, never prefixed.
  const logo = rawLogo && !rawLogo.startsWith('data:')
    ? (rawLogo.startsWith('/') && !rawLogo.startsWith('//')
      ? `${origin}${rawLogo}`
      : rawLogo)
    : 'https://frontaliereticino.ch/icons/icon-512x512.png';
  const salaryMin = Number.isFinite(Number(job.salaryMin))
    ? Number(job.salaryMin)
    : Number(job.baseSalary?.value?.minValue);
  const salaryMax = Number.isFinite(Number(job.salaryMax))
    ? Number(job.salaryMax)
    : Number(job.baseSalary?.value?.maxValue);
  const salaryCurrency = String(job.currency || job.baseSalary?.currency || job.baseSalary?.value?.currency || 'CHF');
  // Sanitize address fields — reject crawler artifacts and non-geographic strings
  const isValidAddr = (s: string) => s && s.length <= 100 && (s.match(/\s/g) || []).length <= 8 && !/stampa|segnalazione|descrizione|annuncio|verifica|attività|dillo/i.test(s);
  const rawLocality = String(job.addressLocality || '').trim();
  const addressLocality = isValidAddr(rawLocality) ? rawLocality : String(job.location || 'Ticino');
  const addressRegion = String(job.canton || 'TI');
  // Same CAP/street pairing as the static JobPosting (#9108, #9841): discard
  // a source tuple when its CAP belongs to another locality (for example a
  // Chur job stamped with the employer HQ's Dübendorf CAP and street).
  // Street and CAP go to the canonical builder as source hints: it keeps
  // coherent values and supplies a locality-safe fallback when either is
  // missing or belongs to another place (#9108, #9841).
  const postalCode = String(job.postalCode || '').trim();
  const rawStreet = String(job.streetAddress || '').trim();
  const schema = buildJobPostingSchema({
    id: job.id,
    slug: job.slug,
    title: localizedTitle,
    description,
    company: job.company,
    companyKey: job.companyKey,
    companySlug: job.companySlug,
    companyDomain: job.companyDomain,
    companyLogoUrl: logo,
    addressLocality,
    addressRegion,
    addressCountry: job.addressCountry,
    postalCode,
    streetAddress: isValidAddr(rawStreet) ? rawStreet : '',
    streetAddressSource: job.streetAddressSource,
    companyRegisteredAddress: job.companyRegisteredAddress,
    companyKnownAddress: job.companyKnownAddress,
    postingDateSource: job.postingDateSource,
    datePosted: job.datePosted,
    postedDate: job.postedDate,
    firstSeenAt: job.firstSeenAt,
    lastSeenAt: job.lastSeenAt,
    lastObservedAt: job.lastObservedAt,
    crawledAt: job.crawledAt,
    scrapedAt: job.scrapedAt,
    updatedAt: job.updatedAt,
    // Source contract values, not the 'full-time'-defaulting filter bucket.
    employmentType: job.employmentType,
    contract: job.sourceContract,
    contractType: job.contractType,
    validThrough: job.validThrough,
    validThroughSource: job.validThroughSource,
    salaryMin,
    salaryMax,
    salaryCurrency,
    salarySource: job.salarySource,
    sector: job.sector,
    category: job.category,
    url: job.url,
    applyUrl: job.applyUrl,
    isRemote,
  } satisfies JobInput, {
    locale,
    url: canonicalUrl,
    baseUrl: origin,
  });
  if (!schema) return null;
  return {
    ...schema,
    ...buildJobPostingEditorialFields(description, job.requirementsByLocale?.[locale] || job.requirements || [], locale),
  };
}
