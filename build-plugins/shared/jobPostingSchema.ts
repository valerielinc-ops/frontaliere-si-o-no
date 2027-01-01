import { correctedCrawlerCompanyWebsite, crawlerCompanyWebsites } from '../../scripts/lib/crawler-company-websites.mjs';
import { resolveRolloutSchemaPostingDate } from '../../scripts/lib/job-posting-date-rollout.mjs';
/**
 * Canonical `JobPosting` structured-data builder.
 *
 * Owner decisions 2026-10-24 and 2026-10-31: the schema is ALWAYS emitted for
 * an active job; required-field coverage never drops to improve quality. A
 * stronger source replaces a weak value, and unresolved addresses retain the
 * best available value with internal `to-enrich` provenance.
 * Always present (guaranteed by `assertMandatoryFieldsComplete`):
 *
 *   1. title
 *   2. description (≥ 50 chars)
 *   3. datePosted (ISO 8601, provenance chain of resolveRolloutSchemaPostingDate)
 *   4. hiringOrganization.name
 *   5. jobLocation (Place + PostalAddress)
 *   6. jobLocation.address.addressLocality / addressRegion / addressCountry
 *   7. jobLocation.address.postalCode / streetAddress
 *   8. employmentType
 *   9. baseSalary
 *  10. validThrough
 *
 * streetAddress and validThrough are mandatory in the site contract. The
 * address resolver prefers a source street, then a verified same-city
 * employer address, and otherwise preserves the best existing location with
 * `streetAddressSource: 'to-enrich'`. The deadline uses a plausible source
 * date or a bounded window from the last stored active observation.
 *
 * Derived values are deliberately conservative: salary bands are marked as
 * estimates in the page data and addresses remain coherent with the resolved
 * locality/canton.
 *
 * Shared by (as of this refactor):
 *   - `build-plugins/jobsSeoPagesPlugin.ts` (per-job active + soft-landing)
 *   - `build-plugins/weeklyEmployersPlugin.ts` (per-company × per-city hubs)
 *   - `services/seoService.ts` (runtime SPA JSON-LD injection)
 *
 * The builder also emits three further optional schema.org properties
 * when the source data supports them:
 *   - `industry` / `occupationalCategory` — derived from `job.sector`/
 *     `job.category` (already present on every job for the ONet mapping
 *     used elsewhere), so this is real signal, not invented data.
 *   - `applicantLocationRequirements` — only when `job.isRemote` is true
 *     (schema.org defines this property for TELECOMMUTE postings; stamping
 *     it on every job regardless of location type is a validator-visible
 *     but semantically wrong shortcut — see #jobLocationType below).
 *
 * `experienceRequirements` and `educationRequirements` are deliberately
 * NOT emitted: there is no reliable upstream source. A handful of ATS
 * parsers (`scripts/lib/fincons-job-parser.mjs`, `scripts/lib/board-job-
 * parser.mjs`) do scrape an `experienceRequirements` string, but it is
 * stashed in a per-crawler `metadata` bag that is never threaded into
 * `JobInput` and covers a tiny fraction of jobs/crawlers — wiring it in
 * would either fabricate the field for ~all other jobs or silently ship
 * inconsistent coverage. `educationRequirements` is mentioned only in a
 * doc comment (`scripts/lib/spitex-ch-job-parser.mjs`) describing what the
 * *source* JSON-LD contains — no parser actually extracts it. Revisit if a
 * crawler starts capturing either field consistently across companies.
 */

import {
  CANTON_CAPITAL_ADDRESSES,
  deriveCantonFromCity,
  regionLocalityCapital,
  resolveFallbackAddress,
} from './companyHqAddresses';
import { isAtsHost } from '../../services/atsHosts';
import { isKnownAggregatorDomain } from '../../scripts/lib/known-aggregator-domains.mjs';
import { foreignWorkSite } from '../../scripts/lib/foreign-work-sites.mjs';
import {
  isKnownSwissMunicipalityInCanton,
  isKnownSwissCity,
  inferAnyCanton,
  normalizeCantonCode,
} from '../../scripts/lib/target-swiss-locations.mjs';
import {
  CANTON_CAPITAL_POSTAL,
  isPostalCodeCoherentWithCity,
  isValidPostalCode,
  normalizePostalCityKey,
  resolveLocalityPostalCode,
} from './postalCodes';
import { sameOrg } from '../../scripts/lib/prospector/registrable.mjs';
import { CANTON_LOCATION_FALLBACK } from '../../scripts/lib/canton-postal-fallback.mjs';
import { resolveSalaryBand, type SalaryBand } from './salaryDefaults';
import {
  employmentTypeJsonLdValue,
  resolveJobEmploymentTypes,
} from '../../scripts/lib/job-employment-type.mjs';
import {
  isSalaryReportedBySource,
} from '../../scripts/lib/jobposting-field-provenance.mjs';
import {
  resolveActiveJobPostingDeadline,
  resolveJobPostingStreetAddress,
} from '../../scripts/lib/jobposting-field-enrichment.mjs';
import { classifyTrainingRole, TRAINING_FALLBACK_BAND } from '../../scripts/lib/training-role.mjs';
import { truncateCodeUnits } from './safeTruncate';
import { sanitizeBrowserJobTitle } from './literalMarkdown';
import {
  buildEmployerProfilePath,
  canonicalCompanyProfileSlug,
} from './companyProfileSlug.mjs';
export { MANDATORY_JOBPOSTING_FIELDS } from '../../scripts/lib/jobposting-mandatory-fields.mjs';

// ── Types ───────────────────────────────────────────────────────────────────

/**
 * Permissive input shape. All fields optional — the builder fills
 * defaults when missing. Additional source-specific fields may be
 * attached; the builder ignores unknown keys.
 */
export interface JobInput {
  readonly id?: string | null;
  readonly slug?: string | null;

  readonly title?: string | null;
  readonly titleByLocale?: Partial<Record<string, string>> | null;
  /**
   * Title as the employer wrote it, when `title` is a translation. Decides
   * whether the role is an apprenticeship or an internship; never emitted.
   */
  readonly sourceTitle?: string | null;

  readonly description?: string | null;
  readonly descriptionByLocale?: Partial<Record<string, string>> | null;

  readonly company?: string | null;
  readonly companyKey?: string | null;
  readonly externalId?: string | null;
  readonly officialApplicationEvidenceId?: string | null;
  readonly officialNoticeApplicationDelivery?: string | null;
  readonly companySlug?: string | null;
  /** Website used for hiringOrganization.sameAs; kept separate from the raw ownership domain. */
  readonly companyWebsite?: string | null;
  readonly companyDomain?: string | null;
  readonly companyLogoUrl?: string | null;

  readonly city?: string | null;
  readonly location?: string | null;
  readonly addressLocality?: string | null;
  readonly addressRegion?: string | null;
  readonly canton?: string | null;
  readonly addressCountry?: string | null;
  readonly postalCode?: string | null;
  readonly streetAddress?: string | null;
  /** Internal source tier; never emitted in JSON-LD. */
  readonly streetAddressSource?: string | null;
  readonly companyRegisteredAddress?: {
    readonly source?: string | null;
    readonly streetAddress?: string | null;
    readonly postalCode?: string | null;
    readonly addressLocality?: string | null;
    readonly addressRegion?: string | null;
  } | null;
  readonly companyKnownAddress?: {
    readonly streetAddress?: string | null;
    readonly postalCode?: string | null;
    readonly addressLocality?: string | null;
    readonly addressRegion?: string | null;
  } | null;
  readonly address?: string | null;

  readonly postingDateSource?: string | null;
  readonly postedDate?: string | null;
  readonly datePosted?: string | null;
  /** First crawler observation, used only when no source publication date exists. */
  readonly firstSeenAt?: string | null;
  readonly lastSeenAt?: string | null;
  readonly lastObservedAt?: string | null;
  readonly crawledAt?: string | null;
  readonly scrapedAt?: string | null;
  readonly updatedAt?: string | null;
  readonly validThrough?: string | null;
  readonly deadline?: string | null;
  /** Internal deadline provenance; never emitted in JSON-LD. */
  readonly validThroughSource?: string | null;
  readonly expiredAt?: string | null;

  readonly contract?: string | null;
  readonly contractType?: string | null;
  readonly employmentType?: string | null;

  readonly salary?: SalaryBand | null;
  readonly salaryMin?: number | null;
  readonly salaryMax?: number | null;
  readonly salaryCurrency?: string | null;
  readonly salaryPeriod?: string | null;
  /**
   * Salary provenance as persisted by the crawler pipeline. Reported values
   * reach `baseSalary` unchanged; estimates use the resolved fallback band.
   */
  readonly salarySource?: string | null;

  readonly sector?: string | null;
  readonly category?: string | null;

  readonly url?: string | null;
  readonly applyUrl?: string | null;

  readonly isRemote?: boolean | null;
}

/** Options for the canonical builder. */
export interface BuildJobPostingOptions {
  /** BCP-47 locale tag used for `inLanguage` and localised defaults. */
  readonly locale: string;
  /** Absolute canonical URL for the job page (`url` on the schema). */
  readonly url: string;
  /**
   * Optional site base URL — used to absolutize a same-origin (root-relative)
   * `hiringOrganization.logo` path. Never affects mandatory-field output.
   */
  readonly baseUrl?: string;
  /**
   * Canonical employer-profile slugs emitted by this build. A slug outside
   * this set must never be turned into a guessed `/aziende/<slug>/` URL.
   */
  readonly knownSlugs?: ReadonlySet<string>;
  /**
   * Optional build clock for deterministic SSG output. Callers that omit it
   * retain the historical wall-clock fallback (notably the runtime SPA).
   */
  readonly now?: Date;
  /**
   * schema.org `directApply`. Omitted → `true`: on an ACTIVE job page the site
   * offers its assisted application (the site applies on the user's behalf),
   * so the page itself is the application flow (owner decision 2026-11-10).
   * Archived postings pass their own value: a closed vacancy offers no
   * application flow on this site (`buildArchivedJobPosting`).
   */
  readonly directApply?: boolean;
}

/**
 * schema.org `PostalAddress` emitted by the builder. The CAP is required by
 * the site's completeness contract and resolves to a coherent source, HQ,
 * locality or canton-capital fallback; streetAddress preserves the best
 * existing value and records weak provenance when no street evidence exists.
 */
export interface PostalAddressSchema {
  readonly '@type': 'PostalAddress';
  readonly streetAddress: string;
  readonly postalCode: string;
  readonly addressLocality: string;
  readonly addressRegion: string;
  /** `DE` only for a site listed in scripts/lib/foreign-work-sites.mjs. */
  readonly addressCountry: 'CH' | 'DE';
}

/** Strict schema.org `Place` shape emitted by the builder. */
export interface PlaceSchema {
  readonly '@type': 'Place';
  readonly address: PostalAddressSchema;
}

/**
 * schema.org `MonetaryAmount` emitted by the builder. `maxValue` is present
 * only when the source states an upper bound: a single reported figure is a
 * single figure, not a range the builder widens by 20 %.
 */
export interface BaseSalarySchema {
  readonly '@type': 'MonetaryAmount';
  readonly currency: string;
  readonly value: {
    readonly '@type': 'QuantitativeValue';
    readonly minValue: number;
    readonly maxValue?: number;
    readonly unitText: 'YEAR';
  };
}

/** Strict schema.org `Organization` shape emitted by the builder. */
export interface HiringOrganizationSchema {
  readonly '@type': 'Organization';
  /** Stable first-party identity shared by every locale and employer surface. */
  readonly '@id'?: string;
  readonly name: string;
  /** Canonical employer profile URL when the build knows that route exists. */
  readonly url?: string;
  readonly sameAs?: string;
  readonly logo?: string;
}

/**
 * Output shape. The site's mandatory structured-data contract is **required**
 * here so the compiler flags a regression. Other schema.org properties remain
 * optional and are emitted only when their source signal exists.
 */
export interface JobPostingSchema {
  readonly '@context': 'https://schema.org';
  readonly '@type': 'JobPosting';
  readonly title: string;
  readonly description: string;
  readonly datePosted: string;
  readonly employmentType: EmploymentType | readonly EmploymentType[];
  readonly hiringOrganization: HiringOrganizationSchema;
  readonly jobLocation: PlaceSchema;
  readonly baseSalary: BaseSalarySchema;
  readonly url: string;
  readonly validThrough: string;
  readonly directApply?: boolean;
  readonly identifier?: {
    readonly '@type': 'PropertyValue';
    readonly name: string;
    readonly value: string;
  };
  readonly jobLocationType?: 'TELECOMMUTE';
  /** schema.org `industry` — Text, derived from `job.sector`/`job.category`. */
  readonly industry?: string;
  /** schema.org `occupationalCategory` — O*NET-SOC code, when the category maps. */
  readonly occupationalCategory?: string;
  /**
   * schema.org `applicantLocationRequirements` — only present alongside
   * `jobLocationType: 'TELECOMMUTE'` (i.e. `job.isRemote`); MUST be absent
   * for on-site postings.
   */
  readonly applicantLocationRequirements?: {
    readonly '@type': 'Country';
    readonly name: string;
  };
}

/**
 * Return true only when the apply destination belongs to the employer domain.
 * A merely present `url`/`applyUrl` is not proof of a direct employer flow:
 * crawled records commonly point at an aggregator or a hosted ATS. Missing
 * employer-domain evidence therefore stays conservatively false.
 */
export function isEmployerOwnedApplyUrl(
  job: Pick<JobInput, 'applyUrl' | 'companyDomain'>,
): boolean {
  const applyUrl = String(job?.applyUrl || '').trim();
  const companyDomain = String(job?.companyDomain || '').trim();
  if (!applyUrl || !companyDomain) return false;
  return sameOrg(applyUrl, companyDomain);
}

/** Schema.org `JobPosting.employmentType` closed set. */
export type EmploymentType =
  | 'FULL_TIME'
  | 'PART_TIME'
  | 'CONTRACTOR'
  | 'TEMPORARY'
  | 'INTERN'
  | 'VOLUNTEER'
  | 'PER_DIEM'
  | 'OTHER';

// ── Internal helpers ────────────────────────────────────────────────────────

/**
 * Canonical prod origin — fallback base for absolutizing a same-origin
 * (root-relative) `hiringOrganization.logo` path when the caller omits
 * `opts.baseUrl` (publisherAdPagesPlugin relies on this fallback; all
 * other callers pass it explicitly).
 */
const CANONICAL_ORIGIN = 'https://frontaliereticino.ch';

/**
 * Contract types the listing states, as schema.org tokens (see
 * scripts/lib/job-employment-type.mjs). Empty when the source says nothing
 * recognisable: visible facts preserve that absence, while the canonical
 * JobPosting emitter adds its deterministic FULL_TIME fallback at the final
 * serialization boundary.
 */
export function resolveEmploymentTypes(
  job: Pick<JobInput, 'employmentType' | 'contract' | 'contractType'>,
  title?: string | null,
): EmploymentType[] {
  return resolveJobEmploymentTypes(job, title) as EmploymentType[];
}

/**
 * `job.category`/`job.sector` → O*NET-SOC major-group code, for the
 * schema.org `occupationalCategory` property. Relocated here (from the
 * single previous call site in `jobsSeoPagesPlugin.ts`) so every caller of
 * `buildJobPostingSchema` — including the SPA path in `services/seoService.ts`
 * — emits the same field instead of drifting per-caller copies (AGENTS.md
 * anti-duplication rule).
 */
const CATEGORY_TO_ONET: Record<string, string> = {
  tech: '15-0000', technology: '15-0000', it: '15-0000', development: '15-0000',
  devops: '15-0000', analysis: '15-2000', 'IT / Software Development': '15-0000',
  'Corporate and Staff Functions/Information Technology': '15-0000',
  engineering: '17-0000', 'Ingegneria & Tecnica': '17-0000', impiantistica: '17-0000',
  meccanica: '17-0000', metallo: '17-0000', drafting: '17-3000', technician: '17-3000',
  architecture: '17-1000', 'Robotica & Automazione': '17-0000',
  health: '29-0000', healthcare: '29-0000', 'Life Science & Tecnologia Medica': '29-0000',
  'Chimica & Analisi': '19-0000', science: '19-0000', researcher: '19-0000',
  phd: '19-0000', sustainability: '19-0000',
  finance: '13-0000', finanza: '13-0000', assicurazioni: '13-0000', insurance: '13-0000',
  'Corporate and Staff Functions/Finance & Control': '13-0000', accounting: '13-2000',
  management: '11-0000', consulting: '11-0000', 'Consulenza gestionale': '11-0000',
  operations: '11-0000',
  admin: '43-0000', Administration: '43-0000', 'Servizi Aziendali': '43-0000',
  staff: '43-0000', general: '43-0000', 'public-administration': '43-0000',
  sales: '41-0000', vendita: '41-0000', 'Vendita & Commercio': '41-0000',
  'Commercio al dettaglio': '41-0000',
  logistics: '53-0000', 'Logistica & Trasporti': '53-0000', 'Logistica & Magazzino': '53-0000',
  Logistik: '53-0000', aviation: '53-0000',
  marketing: '27-3000', design: '27-1000', translation: '27-3000',
  hr: '13-1000', 'risorse-umane': '13-1000',
  legal: '23-0000',
  education: '25-0000', professor: '25-0000',
  'social-services': '21-0000', 'real-estate': '13-0000',
  'Turismo & Ospitalità': '35-0000', hospitality: '35-0000', gastronomy: '35-0000',
  cucina: '35-0000', servizio: '35-0000',
  'Agricoltura & Commercio': '45-0000',
  edilizia: '47-0000', cantiere: '47-0000',
  production: '51-0000', manufacturing: '51-0000',
  security: '33-0000', safety: '33-0000',
};

const CATCH_ALL_SECTOR_RE = /^(?:altro|altri|other|others|sonstige|autre|autres)$/i;
const HEALTH_SECTOR_RE = /sanit|health|medic/i;
const HEALTH_EVIDENCE_RE = /pfleg|spital|spitex|klinik|klinique|clinic|arzt|ärzt|medic|mediz|ospedal|h[oô]pital|hospital|infermier|infirmi|sanitar|sanità|santé|health|psych|therap|th[ée]rap|apothek|pharm|farmac|physio|fisio|\bergo|logop|hebamme|levatric|geburts|\blabor|radiolog|r[oö]ntgen|anästhes|altersheim|casa anziani/i;
const EDUCATION_TITLE_RE = /\bmaestr[ao]\b|\bmaestre\b|\bdocent[ei]\b|\binsegnant[ei]\b|\blehrperson|\blehrer|\blehrkraft|\bkinderg[aä]rtner|\benseignant|\bteacher\b/i;

/**
 * The sector text, when it says something about THIS job. Many parsers stamp
 * one tenant-wide default ('Sanità / Ospedali' is the shared parser default,
 * so a teacher or a road engineer inherits it): a health value needs a health
 * signal in the title or employer, and a catch-all carries no information.
 */
function resolveJobSector(job: JobInput): string {
  const raw = String(job.sector || job.category || '').trim();
  if (CATCH_ALL_SECTOR_RE.test(raw)) return '';
  if (!HEALTH_SECTOR_RE.test(raw)) return raw;
  const title = String(job.title || '');
  if (EDUCATION_TITLE_RE.test(title)) return '';
  return HEALTH_EVIDENCE_RE.test(`${title} ${job.company || ''}`) ? raw : '';
}

/** Resolve `job.sector`/`job.category` to an O*NET-SOC code, if known. */
function resolveOccupationalCategory(job: JobInput): string | undefined {
  const cat = resolveJobSector(job);
  return cat ? CATEGORY_TO_ONET[cat] : undefined;
}

/**
 * Resolve schema.org `industry` (Text) from the same category/sector
 * signal used for `occupationalCategory` — no separate source needed.
 */
function resolveIndustry(job: JobInput): string | undefined {
  return resolveJobSector(job) || undefined;
}

/**
 * Resolve `applicantLocationRequirements` — schema.org restricts this
 * property to TELECOMMUTE postings; it must be omitted for on-site jobs
 * (#applicantLocationRequirements hardcode fix). Country is always 'CH'
 * because this board only lists Swiss-based (frontalieri) remote roles.
 */
function resolveApplicantLocationRequirements(
  job: JobInput,
): { readonly '@type': 'Country'; readonly name: string } | undefined {
  return job.isRemote ? { '@type': 'Country', name: 'CH' } : undefined;
}

/** Normalise any date-ish input to an ISO 8601 string; `null` on failure. */
function toIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** Resolve the active deadline from source evidence or the last observation. */
export function resolveJobPostingValidThrough(job: JobInput, now?: Date): string | null {
  return resolveActiveJobPostingDeadline(job, now).validThrough;
}

/**
 * Emission gate, tolerance zero: an ACTIVE JobPosting is never emitted with a
 * `validThrough` at or before the clock it is emitted with. Google reads such
 * a posting as expired on arrival. Only the archived path
 * (`validThroughSource: 'archive-evidence'`, buildArchivedJobPosting) may carry
 * a past deadline, because that page is the closed vacancy. Every active
 * emitter funnels here: the full SSG render (buildJobPostingSchema), the
 * reused-page refresh (jobsSeoPagesPlugin buildActiveReuseFragments) and the
 * SPA runtime (services/seoService.ts through buildJobPostingSchema).
 */
export function assertActiveJobPostingDeadlineOpen(
  validThrough: string | null | undefined,
  emittedAt: Date | undefined,
  label: string,
): void {
  const clock = emittedAt && Number.isFinite(emittedAt.getTime()) ? emittedAt : new Date();
  const deadline = validThrough ? Date.parse(validThrough) : NaN;
  if (!Number.isFinite(deadline) || deadline <= clock.getTime()) {
    throw new Error(
      `active JobPosting "${label || '(unidentified job)'}" would be emitted already expired: validThrough ` +
      `${validThrough ?? '(missing)'} is not after the emission clock ${clock.toISOString()}`,
    );
  }
}

/**
 * The active deadline the reused-page refresh (jobsSeoPagesPlugin
 * buildActiveReuseFragments) writes into cached HTML, under the same emission
 * gate as a full render.
 */
export function resolveOpenActiveJobPostingValidThrough(job: JobInput, now?: Date): string | null {
  const clock = emissionClock(now);
  const validThrough = resolveJobPostingValidThrough(job, clock);
  assertActiveJobPostingDeadlineOpen(validThrough, clock, String(job.id || job.slug || job.title || ''));
  return validThrough;
}

/**
 * Clock of one active posting in a build that reuses HTML. Reuse pins time to
 * the start of the UTC day, so every build of a day prints the same page. A
 * deadline that has passed since midnight still looks open from there: such a
 * posting takes the real time of its render (`renderNow`) and resolves like in
 * a build without reuse, instead of being printed with a `validThrough` in the
 * past.
 */
export function resolveReuseEmissionClock(job: JobInput, buildDay?: Date, renderNow?: Date): Date | undefined {
  if (!buildDay || !renderNow) return buildDay;
  const deadline = resolveJobPostingValidThrough(job, buildDay);
  return deadline && Date.parse(deadline) <= renderNow.getTime() ? renderNow : buildDay;
}

/**
 * One clock per emission. Resolving the deadline and gating it with two
 * separate `new Date()` reads lets a run that crosses a deadline (e.g. a
 * date-only source deadline at 23:59:59.999Z) resolve it as open and then
 * reject it; a single captured instant keeps both decisions consistent.
 */
function emissionClock(now?: Date): Date {
  return now && Number.isFinite(now.getTime()) ? now : new Date();
}

/** Build a locale-aware fallback description ≥ 50 chars. */
function buildDescriptionFallback(
  title: string,
  company: string,
  city: string,
  locale: string,
): string {
  const short = (locale || 'it').slice(0, 2).toLowerCase();
  switch (short) {
    case 'en':
      return `${title} at ${company} in ${city}. Apply directly through Frontaliere Ticino — full details, requirements and information are available on the job posting page.`;
    case 'de':
      return `${title} bei ${company} in ${city}. Direkte Bewerbung über Frontaliere Ticino mit allen Details, Anforderungen und Informationen auf der Stellenanzeige.`;
    case 'fr':
      return `${title} chez ${company} à ${city}. Candidature directe via Frontaliere Ticino, avec tous les détails, exigences et informations sur la page de l'offre.`;
    case 'it':
    default:
      return `${title} presso ${company} a ${city}. Candidatura diretta tramite Frontaliere Ticino, con dettagli, requisiti e informazioni complete sulla pagina dell'offerta di lavoro.`;
  }
}

/** Pick the locale-specific title (and generate a fallback if missing). */
function resolveTitle(job: JobInput, locale: string): string {
  const short = (locale || 'it').slice(0, 2).toLowerCase();
  const byLocale = job.titleByLocale?.[short] || job.titleByLocale?.[locale];
  // Runtime callers must stay browser-parseable on the supported WebKit floor.
  // Narrative AI-title recovery remains a build-time concern in
  // stripLiteralMarkdown.ts; the corpus already publishes normalized titles.
  const base = sanitizeBrowserJobTitle(String(byLocale || job.title || '').trim());
  if (base.length > 0) return base;
  const company = (job.company || '').trim();
  switch (short) {
    case 'en':
      return `Open position${company ? ` — ${company}` : ''}`;
    case 'de':
      return `Offene Stelle${company ? ` — ${company}` : ''}`;
    case 'fr':
      return `Poste ouvert${company ? ` — ${company}` : ''}`;
    case 'it':
    default:
      return `Posizione non specificata${company ? ` — ${company}` : ''}`;
  }
}

/** Pick the locale-specific description with a ≥ 50-char guarantee. */
function resolveDescription(
  job: JobInput,
  title: string,
  company: string,
  city: string,
  locale: string,
): string {
  const short = (locale || 'it').slice(0, 2).toLowerCase();
  const byLocale = job.descriptionByLocale?.[short] || job.descriptionByLocale?.[locale];
  const base = String(byLocale || job.description || '').trim();
  // Surrogate-safe cap: a raw 5000-char slice can split an emoji pair (jobs are
  // crawled from ATS bodies that contain emoji) and leave a lone surrogate that
  // breaks JSON-LD parsing. truncateCodeUnits drops the dangling half whole.
  if (base.length >= 50) return truncateCodeUnits(base, 5000);
  return truncateCodeUnits(buildDescriptionFallback(title, company, city, locale), 5000);
}

/** Resolve the hiring organisation name with a localised fallback. */
function resolveCompanyName(job: JobInput, locale: string): string {
  const explicit = String(job.company || '').trim();
  if (explicit) return explicit;
  const short = (locale || 'it').slice(0, 2).toLowerCase();
  switch (short) {
    case 'en':
      return 'Confidential employer';
    case 'de':
      return 'Vertrauliches Unternehmen';
    case 'fr':
      return 'Employeur confidentiel';
    case 'it':
    default:
      return 'Azienda riservata';
  }
}

export interface BuildCompanyOrganizationOptions {
  /** Locale is used only for the localized confidential-employer fallback. */
  readonly locale: string;
  /** First-party origin used to build the canonical employer profile URL. */
  readonly baseUrl?: string;
  /** Real page URL used when the source does not carry a company identity. */
  readonly fallbackUrl?: string;
  /** Canonical employer-profile slugs emitted by this build. */
  readonly knownSlugs?: ReadonlySet<string>;
}

type CompanyProfileFields = Pick<JobInput, 'company' | 'companySlug' | 'companyKey'>;

function companyProfileSlugFor(job: CompanyProfileFields): string {
  const rawCompany = String(job.company || job.companySlug || job.companyKey || '').trim();
  return rawCompany
    ? canonicalCompanyProfileSlug(String(job.company || job.companySlug || rawCompany), String(job.companyKey || ''))
    : '';
}

/**
 * Whether `buildCompanyOrganization` links this employer's profile page. The
 * registry is read from disk at build time, so a page that reuses cached HTML
 * must carry this answer in its input hash.
 */
export function hasKnownEmployerProfile(job: CompanyProfileFields, knownSlugs: ReadonlySet<string>): boolean {
  const slug = companyProfileSlugFor(job);
  return slug !== '' && knownSlugs.has(slug);
}

/**
 * The employer's own website, or undefined. The `companyDomain` of an ad read
 * on a job board or an application platform is the board's or the platform's,
 * and callers without a domain pass this site: `sameAs` on any of them would
 * say that the employer IS job-room.ch, Workday or Frontaliere Ticino.
 */
export function employerWebsite(raw: unknown): string | undefined {
  const value = String(raw ?? '').trim();
  if (!value) return undefined;
  const url = (/^https?:\/\//i.test(value) ? value : `https://${value}`).replace(/^(https?:\/\/)(?:www\.){2,}/i, '$1www.');
  let host: string;
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return undefined; }
  if (host === new URL(CANONICAL_ORIGIN).hostname || isAtsHost(host) || isKnownAggregatorDomain(host)) return undefined;
  const corrected = correctedCrawlerCompanyWebsite(host);
  return corrected === undefined ? url : corrected ?? undefined;
}

/**
 * Build one stable Organization identity for every job/company emitter.
 *
 * Employer pages exist under `/aziende/<canonical-slug>/` for full profiles
 * and below-floor bridges. The profile URL is used only when its slug is in
 * the build's emitted-profile registry; source records often contain an
 * employer that has no profile page, and inventing that URL creates a broken
 * entity identity. Such callers can provide their real canonical page as
 * `fallbackUrl`. The source website remains `sameAs` so the schema keeps its
 * external provenance without making a locale-specific page URL the identity
 * of the company.
 */
export function buildCompanyOrganization(
  job: JobInput,
  opts: BuildCompanyOrganizationOptions,
): HiringOrganizationSchema {
  if (!opts?.locale) throw new Error('buildCompanyOrganization: opts.locale is required');

  const baseUrl = String(opts.baseUrl || CANONICAL_ORIGIN).replace(/\/+$/, '');
  const companyName = resolveCompanyName(job, opts.locale);
  const companySlug = companyProfileSlugFor(job);
  const profileUrl = companySlug && opts.knownSlugs?.has(companySlug)
    ? `${baseUrl}${buildEmployerProfilePath('it', companySlug)}`
    : '';
  const fallbackUrl = String(opts.fallbackUrl || '').trim();
  const identityUrl = profileUrl || (fallbackUrl ? (fallbackUrl.endsWith('/') ? fallbackUrl : `${fallbackUrl}/`) : '');

  const verifiedWebsite = crawlerCompanyWebsites.get(String(job.companyKey || ''));
  const sameAs = verifiedWebsite
    ? employerWebsite(verifiedWebsite.website)
    : employerWebsite(job.companyWebsite) ?? employerWebsite(job.companyDomain);
  const rawLogo = job.companyLogoUrl && String(job.companyLogoUrl).trim().length > 0
    ? String(job.companyLogoUrl).trim()
    : undefined;
  const logo = rawLogo && rawLogo.startsWith('/') && !rawLogo.startsWith('//')
    ? `${baseUrl}${rawLogo}`
    : rawLogo;

  return {
    '@type': 'Organization',
    name: companyName,
    ...(identityUrl ? { '@id': `${identityUrl}#organization`, url: identityUrl } : {}),
    ...(sameAs ? { sameAs } : {}),
    ...(logo ? { logo } : {}),
  };
}

/** Derive the schema.org canton code for the job. */
function resolveCanton(job: JobInput): string {
  const explicit = normalizeCantonCode(String(job.addressRegion || job.canton || ''));
  if (explicit) return explicit;
  const locationText = String(job.addressLocality || job.city || job.location || '');
  return inferAnyCanton(locationText) || deriveCantonFromCity(locationText);
}

/**
 * Reject a locality candidate that is not a real, known Swiss city (BFS
 * registry, all 26 cantons) or that names a city belonging to a DIFFERENT
 * canton than `region` — otherwise a JobPosting/visible page pairs an
 * incoherent locality with its region (e.g. "Bellinzona" text next to
 * addressRegion "BE"). A region name shipped as locality ("Ticino") is
 * substituted with the canton capital's coherent locality first. Garbage or
 * leaked free-text fails `isKnownSwissCity`; a real-but-wrong-canton city
 * fails the canton-agreement check. Returns '' when the raw value must NOT
 * be trusted — callers supply their own fallback (company HQ, city lookup,
 * canton-capital).
 *
 * `region` doubles as the canton hint for `isKnownSwissCity`: 161 BFS
 * municipalities exist only in the "<City> (XX)" disambiguated form (e.g.
 * "Küsnacht (ZH)"), so their bare name fails the unscoped check — but with
 * `region` already known here, the retry is unambiguous. See #6147.
 */
const LOCALITY_CANONICAL_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  BE: { biel: 'Biel/Bienne' },
  GR: { domat: 'Domat/Ems' },
  TI: { serfontana: 'Morbio Inferiore' },
  VS: { 'st-maurice': 'Saint-Maurice' },
  ZG: { oberwil: 'Oberwil b. Zug' },
  ZH: { 'hirslanden corporate office': 'Opfikon' },
};

/**
 * Resolve a source locality using the official locality directory and the
 * record's canton. A small set of exact source labels are normalized to the
 * municipality they identify; regional labels are handled by
 * `regionLocalityCapital` and remain at their canton capital.
 */
export function sanitizeLocalityForRegion(rawLocality: string, region: string): string {
  let cityRaw = String(rawLocality || '').trim();
  const regionCode = normalizeCantonCode(region) || String(region || '').trim().toUpperCase();
  const aliasKey = cityRaw.toLowerCase();
  const canonicalAlias = LOCALITY_CANONICAL_ALIASES[regionCode]?.[aliasKey];
  if (canonicalAlias) cityRaw = canonicalAlias;
  const regionCapital = regionLocalityCapital(cityRaw, regionCode);
  if (regionCapital) cityRaw = regionCapital.addressLocality;
  if (!cityRaw || !isKnownSwissCity(cityRaw, regionCode, { allowOfficialLocality: true })) return '';
  const isOfficialLocalityInRegion = isKnownSwissMunicipalityInCanton(
    cityRaw,
    regionCode,
    { allowOfficialLocality: true },
  );
  // The opt-in city check recognizes official localities from every canton;
  // require either an exact city match or membership in this canton.
  if (!isKnownSwissCity(cityRaw, regionCode) && !isOfficialLocalityInRegion) return '';
  const cityCanton = inferAnyCanton(cityRaw);
  if (cityCanton && cityCanton.toUpperCase() !== regionCode && !isOfficialLocalityInRegion) return '';
  return cityRaw;
}

/** Resolve the PostalAddress using the same enrichment tiers at every emitter. */
function resolveAddress(
  job: JobInput,
  _companyName: string,
): PostalAddressSchema {
  const companySlug = job.companySlug || job.companyKey || '';
  const rawCity = String(
    job.addressLocality || job.city || job.location || '',
  ).trim();

  // A listed work site abroad: its own address, no Swiss canton and no Swiss
  // fallback tuple, whatever canton the record is filed under.
  const abroad = foreignWorkSite(rawCity);
  if (abroad) {
    return {
      '@type': 'PostalAddress',
      streetAddress: abroad.streetAddressByCompany[companySlug.toLowerCase()] || abroad.addressLocality,
      postalCode: abroad.postalCode,
      addressLocality: abroad.addressLocality,
      addressRegion: abroad.addressRegion,
      addressCountry: 'DE',
    };
  }

  // resolveCanton() always resolves (deriveCantonFromCity defaults to
  // DEFAULT_CANTON_REGION when nothing else matches), so it is the sole
  // source of `region` here.
  const region = resolveCanton(job);
  const cityRaw = sanitizeLocalityForRegion(rawCity, region);

  const fallback = resolveFallbackAddress(
    companySlug ? companySlug.toLowerCase() : undefined,
    cityRaw ? cityRaw.toLowerCase() : undefined,
    region,
  );

  const addressLocality =
    cityRaw.length > 0 ? cityRaw : fallback.addressLocality;

  // A source CAP can be formally valid and still belong to another known
  // locality (for example 6500 on a Lugano posting). Treat that pair as
  // unusable by construction so every JobPosting consumer shares the same guard.
  const sourcePostalCode = isValidPostalCode(job.postalCode)
    ? String(job.postalCode).trim()
    : '';
  const localityPostalCode = resolveLocalityPostalCode(addressLocality, region);
  // Crawler fallbacks stamp a canton-level default CAP on jobs of other
  // localities: the capital's (Arisdorf BL with Liestal's 4410, Grand-Lancy
  // with Genève's 1204) or the representative one of canton-postal-fallback
  // (Brütten ZH with Zürich's 8000). isPostalCodeCoherentWithCity() does not
  // know those CAPs, so the pair would pass as coherent: reject it unless the
  // locality is the place that default stands for, or the CAP is its own.
  const sourcePostalIsCantonFallback = sourcePostalCode.length > 0
    && sourcePostalCode !== localityPostalCode
    && cantonFallbackPostalTuples(region).some(({ postalCode, locality }) => (
      postalCode === sourcePostalCode
      && normalizePostalCityKey(locality) !== normalizePostalCityKey(addressLocality)
    ));
  const sourcePostalIsCoherent = sourcePostalCode.length === 0
    || (isPostalCodeCoherentWithCity(addressLocality, sourcePostalCode) && !sourcePostalIsCantonFallback);
  const sourcePostal = sourcePostalIsCoherent ? sourcePostalCode : '';

  const streetResolution = resolveJobPostingStreetAddress(job, {
    addressLocality,
    addressRegion: region,
    postalCode: sourcePostal,
  });
  const selectedAddress = streetResolution.address;
  const selectedPostal = selectedAddress && isValidPostalCode(selectedAddress.postalCode)
    ? String(selectedAddress.postalCode).trim()
    : '';

  const postalCode = sourcePostalIsCoherent && sourcePostalCode.length > 0
    ? sourcePostalCode
    : selectedPostal ||
      localityPostalCode ||
      // Safe default: when the source locality has no postal entry, borrow the
      // fallback tuple's CAP while keeping the page's own locality. The street
      // below remains the locality's own fallback, never a mismatched capital.
      fallback.postalCode;

  const streetAddress = streetResolution.streetAddress;

  if (!postalCode || !addressLocality || !region) {
    throw new Error(
      `buildJobPostingSchema: could not resolve complete address for job ` +
      `"${job.id || job.slug || job.title || _companyName}"`,
    );
  }

  return {
    '@type': 'PostalAddress',
    streetAddress,
    postalCode,
    addressLocality,
    addressRegion: region,
    addressCountry: 'CH',
  };
}

/**
 * Canton-level default CAPs with the locality each one belongs to: the
 * capital tuple, the capital CAP table and the crawler-side representative
 * location. A job carrying one of them next to another locality carries a
 * stamped default, not its own CAP.
 */
function cantonFallbackPostalTuples(region: string): Array<{ postalCode: string; locality: string }> {
  const capital = CANTON_CAPITAL_ADDRESSES[region];
  const crawlerFallback = (CANTON_LOCATION_FALLBACK as Record<string, { city: string; postalCode: string }>)[region];
  return [
    ...(capital ? [
      { postalCode: capital.postalCode, locality: capital.addressLocality },
      { postalCode: CANTON_CAPITAL_POSTAL[region] || '', locality: capital.addressLocality },
    ] : []),
    ...(crawlerFallback ? [{ postalCode: crawlerFallback.postalCode, locality: crawlerFallback.city }] : []),
  ].filter(({ postalCode }) => postalCode.length > 0);
}

/**
 * Salary as the visible page states it: the listing's own figures, or the
 * pipeline's sector estimate flagged `isEstimate`. A job without any salary
 * value gets the sector band of salaryDefaults, also flagged: the page may
 * show an estimate, labelled as one; the same positive band is used for the
 * mandatory `baseSalary` fallback.
 */
export interface JobSalaryFact {
  readonly currency: string;
  readonly minValue: number;
  /** Present only when the source states an upper bound above minValue. */
  readonly maxValue?: number;
  readonly isEstimate: boolean;
  /** Set on apprenticeships and internships, whose estimate rests on other sources. */
  readonly training?: TrainingKind;
}

export type TrainingKind = keyof typeof TRAINING_FALLBACK_BAND;

export function resolveSalaryFact(job: JobInput): JobSalaryFact {
  const training = classifyTrainingRole(job.sourceTitle || job.title) as TrainingKind | null;
  const fact = resolveSalaryFigures(job, training);
  return training ? { ...fact, training } : fact;
}

function resolveSalaryFigures(job: JobInput, training: TrainingKind | null): JobSalaryFact {
  const reported = isSalaryReportedBySource(job);
  if (job.salary && Number.isFinite(job.salary.minValue) && job.salary.minValue > 0) {
    const min = job.salary.minValue;
    return {
      currency: String(job.salary.currency || 'CHF').toUpperCase(),
      minValue: min,
      ...(Number.isFinite(job.salary.maxValue) && job.salary.maxValue > min ? { maxValue: job.salary.maxValue } : {}),
      isEstimate: !reported,
    };
  }
  if (Number.isFinite(job.salaryMin) && Number(job.salaryMin) > 0) {
    const min = Number(job.salaryMin);
    const max = Number(job.salaryMax);
    return {
      currency: String(job.salaryCurrency || 'CHF').toUpperCase(),
      minValue: min,
      ...(Number.isFinite(max) && max > min ? { maxValue: max } : {}),
      isEstimate: !reported,
    };
  }
  if (training) {
    const { min, max } = TRAINING_FALLBACK_BAND[training];
    return { currency: 'CHF', minValue: min, maxValue: max, isEstimate: true };
  }
  const band = resolveSalaryBand(job.sector || job.category || '', resolveCanton(job));
  return { currency: band.currency, minValue: band.minValue, maxValue: band.maxValue, isEstimate: true };
}

/** Resolve a positive salary band, preserving estimates as schema data. */
function resolveBaseSalary(job: JobInput): BaseSalarySchema {
  const fact = resolveSalaryFact(job);
  return {
    '@type': 'MonetaryAmount',
    currency: fact.currency || 'CHF',
    value: {
      '@type': 'QuantitativeValue',
      minValue: fact.minValue,
      ...(fact.maxValue !== undefined ? { maxValue: fact.maxValue } : {}),
      unitText: 'YEAR',
    },
  };
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * The JobPosting `PostalAddress` alone, with the same locality sanitizer and
 * coherence rules as `buildJobPostingSchema`. For emitters that assemble their
 * own JobPosting (the SPA JobBoard) and must not pair a locality with another
 * place's street or CAP (issue 9852).
 */
export function resolveJobPostingAddress(job: JobInput, locale: string): PostalAddressSchema {
  return resolveAddress(job, resolveCompanyName(job, locale));
}

/**
 * Facts used by visible FAQ content. Unlike the schema they may carry an
 * estimated salary (flagged) and an empty contract list: the FAQ then says
 * so in words instead of presenting a guess as the employer's statement.
 */
export interface JobPostingFacts {
  readonly salary: JobSalaryFact;
  readonly employmentTypes: readonly EmploymentType[];
  readonly hiringOrganization: HiringOrganizationSchema;
  readonly jobLocation: PlaceSchema;
}

export interface BuildJobPostingFactsOptions {
  readonly baseUrl?: string;
  readonly fallbackUrl?: string;
  readonly knownSlugs?: ReadonlySet<string>;
}

export function buildJobPostingFacts(
  job: JobInput,
  locale: string,
  opts: BuildJobPostingFactsOptions = {},
): JobPostingFacts {
  const companyName = resolveCompanyName(job, locale);
  const title = resolveTitle(job, locale);
  return {
    salary: resolveSalaryFact(job),
    employmentTypes: resolveEmploymentTypes(job, title),
    hiringOrganization: buildCompanyOrganization(job, {
      locale,
      baseUrl: opts.baseUrl || CANONICAL_ORIGIN,
      fallbackUrl: opts.fallbackUrl,
      knownSlugs: opts.knownSlugs,
    }),
    jobLocation: { '@type': 'Place', address: resolveAddress(job, companyName) },
  };
}

/**
 * Build a JobPosting for an active job. Never returns null (owner decision
 * 2026-10-24: an active job ALWAYS emits JobPosting). `datePosted` follows the
 * provenance chain of resolveSchemaPostingDate(): reported source date ->
 * first-seen -> earliest crawler observation -> build date. The return type is
 * non-nullable so a future "withhold the schema" branch fails type-checking at
 * every caller instead of silently dropping Google for Jobs eligibility (the
 * 2026-10-04 regression of PR 11394).
 */
export function buildJobPostingSchema(
  job: JobInput,
  opts: BuildJobPostingOptions,
): JobPostingSchema {
  if (!opts || !opts.locale || !opts.url) {
    throw new Error('buildJobPostingSchema: opts.locale and opts.url are required');
  }

  const clock = emissionClock(opts.now);
  const { value: datePosted } = resolveRolloutSchemaPostingDate(job, clock);

  const companyName = resolveCompanyName(job, opts.locale);
  const title = resolveTitle(job, opts.locale);
  const address = resolveAddress(job, companyName);
  const description = resolveDescription(
    job,
    title,
    companyName,
    address.addressLocality,
    opts.locale,
  );
  const validThrough = resolveJobPostingValidThrough(job, clock);
  if (!validThrough) {
    throw new Error(
      `buildJobPostingSchema: could not resolve a source or observed deadline for job ` +
      `"${job.id || job.slug || job.title || companyName}"`,
    );
  }
  if (job.validThroughSource !== 'archive-evidence') {
    assertActiveJobPostingDeadlineOpen(
      validThrough,
      clock,
      String(job.id || job.slug || job.title || companyName),
    );
  }
  const resolvedEmploymentTypes = resolveEmploymentTypes(job, title);
  const employmentType = employmentTypeJsonLdValue(
    resolvedEmploymentTypes.length > 0 ? resolvedEmploymentTypes : ['FULL_TIME'],
  ) as JobPostingSchema['employmentType'];
  const baseSalary = resolveBaseSalary(job);
  const industry = resolveIndustry(job);
  const occupationalCategory = resolveOccupationalCategory(job);
  const applicantLocationRequirements = resolveApplicantLocationRequirements(job);

  const hiringOrganization = buildCompanyOrganization(job, {
    locale: opts.locale,
    baseUrl: opts.baseUrl,
    fallbackUrl: opts.url,
    knownSlugs: opts.knownSlugs,
  });

  const schema: JobPostingSchema = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title,
    description,
    datePosted,
    employmentType,
    hiringOrganization,
    jobLocation: {
      '@type': 'Place',
      address,
    },
    baseSalary,
    url: opts.url,
    validThrough,
    // decisione del proprietario 2026-11-10: true sulle offerte attive per la candidatura assistita
    directApply: opts.directApply ?? true,
    ...(job.id || job.slug
      ? {
          identifier: {
            '@type': 'PropertyValue',
            name: companyName,
            value: String(job.id || job.slug),
          },
        }
      : {}),
    ...(job.isRemote ? { jobLocationType: 'TELECOMMUTE' as const } : {}),
    ...(industry ? { industry } : {}),
    ...(occupationalCategory ? { occupationalCategory } : {}),
    ...(applicantLocationRequirements ? { applicantLocationRequirements } : {}),
  };

  assertMandatoryFieldsComplete(schema);
  return schema;
}

/**
 * Paranoid sanity-check — fails loudly if a future code change ever produces
 * an empty or malformed field in the site's mandatory structured-data
 * contract.
 */
function assertMandatoryFieldsComplete(schema: JobPostingSchema): void {
  const missing: string[] = [];
  if (!schema.title) missing.push('title');
  if (!schema.description || schema.description.length < 50) missing.push('description');
  if (!schema.datePosted) missing.push('datePosted');
  if (!schema.employmentType) missing.push('employmentType');
  if (!schema.hiringOrganization?.name) missing.push('hiringOrganization.name');

  const addr = schema.jobLocation?.address;
  if (!addr) missing.push('jobLocation');
  else {
    if (!addr.streetAddress) missing.push('jobLocation.address.streetAddress');
    if (!addr.addressLocality) missing.push('jobLocation.address.addressLocality');
    if (!addr.addressRegion) missing.push('jobLocation.address.addressRegion');
    // Abroad only as a listed site, with its exact postal code.
    const abroad = foreignWorkSite(addr.addressLocality);
    if (addr.addressCountry !== (abroad ? abroad.addressCountry : 'CH')) missing.push('jobLocation.address.addressCountry');
    if (abroad ? addr.postalCode !== abroad.postalCode : !isValidPostalCode(addr.postalCode)) {
      missing.push('jobLocation.address.postalCode');
    }
  }

  const types = Array.isArray(schema.employmentType) ? schema.employmentType : [schema.employmentType];
  if (types.length === 0) missing.push('employmentType');

  const sal = schema.baseSalary;
  if (!sal) missing.push('baseSalary');
  else {
    if (!sal.currency) missing.push('baseSalary.currency');
    if (!(sal.value?.minValue > 0)) missing.push('baseSalary.value.minValue');
    if (sal.value?.maxValue !== undefined && !(sal.value.maxValue >= sal.value.minValue)) missing.push('baseSalary.value.maxValue');
    if (sal.value?.unitText !== 'YEAR') missing.push('baseSalary.value.unitText');
  }

  if (!schema.validThrough || !toIsoDate(schema.validThrough)) missing.push('validThrough');

  if (missing.length > 0) {
    throw new Error(
      `buildJobPostingSchema produced a schema with missing/invalid fields: ${missing.join(', ')}`,
    );
  }
}
