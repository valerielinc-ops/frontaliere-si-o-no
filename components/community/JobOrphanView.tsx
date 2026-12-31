import { jobDescriptionPreview } from '@/services/jobs/descriptionPreview';
import { isCrawlerVisitorAgent } from '@/functions/src/lib/returnVisit.js';
/**
 * JobOrphanView — view for slugs with no metadata in expired-jobs.json.
 *
 * Shown for GSC orphan slugs, legacy URLs, or true 404s that have a static
 * HTML page (from orphan soft-landing generation) but no job data available.
 *
 * Unauthenticated: 3-column ad grid (left rail | content | right rail) with
 * auth gate, Eye icon header, social proof, and AUTHGATE_* ad slots.
 *
 * Authenticated: shared JobDetail header and metadata, the standard 8/4
 * content/sidebar grid, and full-width related jobs.
 */

import { Suspense, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Briefcase, Building2, CheckCircle2, ChevronDown, Clock, Banknote, Eye, Loader2, Mail, MapPin, Search, Shield } from 'lucide-react';
import { useLocale, t, type Locale } from '@/services/i18n';
import EmployerHubCta from '@/components/community/EmployerHubCta';
import CompanyFollowCta from '@/components/community/CompanyFollowCta';
import JobPageSpontaneousChannel from '@/components/community/JobPageSpontaneousChannel';
import { Analytics } from '@/services/analytics';
import { useNavExperiment } from '@/hooks/useNavExperiment';
import { followsPublishedPage } from '@/services/navExperiment';
import { renderGoogleButton, signInWithLinkedIn, saveAuthJobContext } from '@/services/authService';
import { useLinkedInSignInAvailable, linkedInPendingClass } from '@/hooks/useLinkedInSignInAvailable';
import { AUTHGATE_HEADLINE_EXPERIMENT_ID, useAuthGateHeadlineVariant } from '@/services/authGateExperiment';
import { reportCaughtError } from '@/services/errorReporter';
import { upsertUnifiedEmailSubscriber } from '@/services/newsletterSubscribers';
import { currentJobGateAssignment, recordJobGateExposure, shouldBypassJobGateExperiment, useJobGateExperiment } from '@/hooks/useJobGateExperiment';
import { useLinkedInReturnRecovery } from '@/hooks/useLinkedInReturnRecovery';
import { LinkedInReturnEmailHint } from '@/components/community/LinkedInReturnEmailHint';
import { getJobGateSubscriberVariant, JOBGATE_EXPERIMENT_ID } from '@/services/jobGateExperiment';
import { jobGateSkin } from '@/components/community/jobGateSkin';
import EmailConsentCheckbox from '@/components/shared/EmailConsentCheckbox';
import { resolveCompanyLogoUrl } from '@/services/jobDataNormalization';
import { handleCompanyLogoError } from '@/services/logoService';
import { cdnImageUrl } from '@/services/cdnImageBase';
import { AD_SLOTS, shouldPlaceInfeedAd } from '@/services/adsenseSlots';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useCaptureImpression } from '@/hooks/useCaptureImpression';
import EmailInput, { validateEmailStrict } from '@/components/shared/EmailInput';
import AdSenseBanner from '@/components/shared/AdSenseBanner';
import Callout from '@/components/shared/Callout';
import ArticleRailAdStack from '@/components/shared/ArticleRailAdStack';
import JobAlertSection from '@/components/community/JobAlertSection';
import { useRailGridCollapse, RAIL_GRID_CLASS_X, RAIL_ASIDE_CLASS_X } from '@/components/shared/useRailGridCollapse';
import { AGGREGATE_KEY, SECTION_LEGACY_TI } from '@/build-plugins/shared/cantonSection';
import { jobCantonListing, resolveJobListingCanton, type ActiveEmployerJob } from '@/services/jobCantonListing';
import { buildPath } from '@/services/router';
import { onLandingUrl } from '@/services/seededExpiredJob';
import { cantonScopeText, openVacanciesHeading, provenSectionCanton } from '@/services/openVacanciesHeading';
import { canonicalCompanyProfileSlug } from '@/build-plugins/shared/companyProfileSlug.mjs';
import { isSpontaneousJob } from '@/services/spontaneousApplications';
import { readBestEffortLocalStorage, writeBestEffortLocalStorage } from '@/services/storageAvailability';
import { useJobCopyAttribution } from '@/hooks/useJobCopyAttribution';
import { JOB_COPY_SITE_ORIGIN } from '@/services/jobCopyAttribution';
import JobSaveButton from '@/components/community/JobSaveButton';
import { toSaveableJob, type SaveableJob } from '@/services/jobSaveGate';
import { formatDaysAgo, formatJobContractLabel, formatJobSalary } from '@/services/jobs/jobCardMetadata';
import { resolveReportedPostingDate } from '../../scripts/lib/job-posting-date.mjs';
import { formatJobLocation } from '../../scripts/lib/job-location-display.mjs';
import { localizedJobDisplayTitle } from '../../scripts/lib/job-title-identity.mjs';
import {
 JobDetailHeaderCard,
 JobDetailMetadataRow,
 JobDetailMetaPill,
 JOB_DETAIL_HEADER_CONTENT_CLASS,
 JOB_DETAIL_HEADER_COPY_CLASS,
 JOB_DETAIL_HEADER_LOGO_FRAME_CLASS,
 JOB_DETAIL_HEADER_TITLE_CLASS,
} from '@/components/community/JobDetailPresentation';

interface ActiveJobCardData {
 id: string;
 slug?: string | null;
 title: string;
 company: string;
 category?: string | null;
 canton?: string | null;
 companyKey?: string;
 companyDomain?: string;
 url?: string;
 location?: string;
 contract?: string;
 contractType?: string;
 employmentType?: string;
 datePosted?: string;
 postedDate?: string;
 postingDateSource?: string;
 salaryMin?: number;
 salaryMax?: number;
 salaryCurrency?: string;
 currency?: string;
 salarySource?: string;
}

interface JobOrphanViewProps {
 /** Resolves an active job from a link's slug, so its row can carry the bookmark. */
 findActiveJob?: (slug: string) => ActiveJobCardData | null;
 slug: string;
 /** Canton of the URL section: the only trace left of where the ad was. */
 canton?: string;
 onBack?: () => void;
 /** When true the user is already authenticated — hide the sign-in block. */
 hasAccess?: boolean;
 /** Auth state is still resolving, for example while an OAuth callback is active. */
 authLoading?: boolean;
 totalActiveJobs?: number;
 /** Active jobs, for the list of a URL without a page of its own. */
 activeJobs?: readonly OpenJob[];
 onNavigateToJob?: (jobSlug: string, canton?: string) => void;
}

// Canonical TI legacy section table — imported, never re-declared (issue #7491).
const SECTION_BY_LOCALE: Record<string, string> = SECTION_LEGACY_TI;
const PREFIX_BY_LOCALE: Record<string, string> = { it: '', en: '/en', de: '/de', fr: '/fr' };


const BANNER_COPY: Record<string, string> = {
 it: 'Questo annuncio non è più disponibile o non è stato trovato.',
 en: 'This job listing is no longer available or was not found.',
 de: 'Diese Stellenanzeige ist nicht mehr verfügbar oder wurde nicht gefunden.',
 fr: 'Cette offre n\'est plus disponible ou n\'a pas été trouvée.',
};
const SIGNUP_COPY: Record<string, string> = {
 it: 'Ricevi offerte simili via email',
 en: 'Receive similar job alerts by email',
 de: 'Ähnliche Stellenangebote per E-Mail erhalten',
 fr: 'Recevez des alertes d\'emplois similaires',
};

const JOB_EMAIL_ACCESS_KEY = 'ft_job_email';
const NO_ACTIVE_JOBS: readonly OpenJob[] = [];

/** Well-known company suffixes found in job slugs. */
const KNOWN_COMPANIES = [
 'eoc-ente-ospedaliero-cantonale', 'ubs', 'credit-suisse', 'abb', 'pwc',
 'swisscom', 'migros', 'coop', 'post', 'sbb', 'cornr-banca', 'corner-banca',
 'banca-stato', 'rsi', 'supsi', 'usi', 'franklin-university', 'lidl', 'aldi',
 'manor', 'denner', 'swatch', 'novartis', 'roche', 'lonza', 'stadler-rail',
 'mikron', 'helvetia', 'zurich-insurance', 'swiss-re', 'ems-chemie',
];

/** Known Swiss localities that appear at the end of job slugs. */
const KNOWN_LOCATIONS = [
 'lugano', 'bellinzona', 'locarno', 'mendrisio', 'chiasso', 'manno',
 'bioggio', 'stabio', 'novaggio', 'viganello', 'massagno', 'paradiso',
 'agno', 'mezzovico', 'taverne', 'rivera', 'cadenazzo', 'giubiasco',
 'arbedo', 'castione', 'gordola', 'minusio', 'muralto', 'ascona',
 'losone', 'maggia', 'faido', 'airolo', 'brig', 'zurich', 'bern',
 'basel', 'luzern', 'winterthur', 'st-gallen', 'chur', 'davos',
 'ticino', 'graubunden', 'svizzera',
];

interface SlugParts { title: string; company: string | null; location: string | null }

/** Extract structured info from a slug (best-effort heuristic). */
function parseSlug(slug: string): SlugParts {
 let remaining = slug;
 let company: string | null = null;
 let location: string | null = null;

 // Try to find known location at end
 for (const loc of KNOWN_LOCATIONS) {
 if (remaining.endsWith(`-${loc}`)) {
 location = loc.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
 remaining = remaining.slice(0, -(loc.length + 1));
 break;
 }
 }

 // Try to find known company, as whole words: «abbigliamento» is not ABB
 for (const comp of KNOWN_COMPANIES) {
 const idx = `${remaining}-`.indexOf(`-${comp}-`) + 1;
 if (idx > 0) {
 company = comp.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
 remaining = remaining.slice(0, idx - 1);
 break;
 }
 }

 // Clean up percentage suffixes and hash suffixes
 remaining = remaining.replace(/-[a-z0-9]{6}$/, '').replace(/-(\d{2,3})$/, ' ($1%)');

 const title = remaining
 .replace(/-/g, ' ')
 .replace(/\b\w/g, (c) => c.toUpperCase())
 .trim()
 .slice(0, 80);

 return { title, company, location };
}

/**
 * Read the static body HTML seeded by the build plugin (preserved across hydration).
 * It describes the URL the visitor landed on, never one opened from there.
 */
function getStaticBodyHtml(): string | null {
 try {
 if (!onLandingUrl()) return null;
 const html = (window as unknown as Record<string, unknown>).__STATIC_BODY_HTML__;
 if (typeof html === 'string' && html.length > 0) {
 const body = new DOMParser().parseFromString(html, 'text/html').body;
 // The React identity card already owns the page H1.
 body.querySelectorAll('h1').forEach((heading) => heading.remove());
 return body.innerHTML;
 }
 } catch { /* SSR or missing */ }
 return null;
}

/**
 * The H1 the build wrote for this URL: the proven title of a posting, or the
 * heading of the open-vacancies page of a URL no record proves
 * (`unresolvedJobLanding.ts`), with the canton of its list ('' for the whole
 * country). Null when the URL was opened inside the app.
 */
function getStaticHeading(): { text: string; landingCanton: string | null } | null {
 try {
 if (!onLandingUrl()) return null;
 const html = (window as unknown as Record<string, unknown>).__STATIC_BODY_HTML__;
 if (typeof html !== 'string') return null;
 const heading = new DOMParser().parseFromString(html, 'text/html').querySelector('h1');
 const text = heading?.textContent?.trim();
 return heading && text ? { text, landingCanton: heading.getAttribute('data-job-landing') } : null;
 } catch { return null; }
}

interface ActiveJobLink {
 href: string;
 title: string;
 company: string;
 location: string;
 canton?: string;
 /** From the `data-job-*` attributes: the bookmark works without the jobs dataset. */
 save?: SaveableJob;
}

type OpenJob = ActiveEmployerJob & {
 slug?: string | null;
 slugByLocale?: Record<string, string>;
 title?: string;
 titleByLocale?: Record<string, string>;
};

/**
 * A URL opened inside the app has no page of its own: the ad left the data after
 * the link to it was printed. The canton its section proves is all that is left,
 * so the view is the open vacancies there, or anywhere in Switzerland without one.
 */
function openJobsOfSection(jobs: readonly OpenJob[], section: string, locale: Locale): ActiveJobLink[] {
 const links: ActiveJobLink[] = [];
 for (const job of jobs) {
 if (links.length === 6) break;
 const jobSlug = job.slugByLocale?.[locale] || job.slug;
 const canton = resolveJobListingCanton(job);
 const title = localizedJobDisplayTitle(job, locale);
 if (!jobSlug || !title || isSpontaneousJob(job) || (section !== AGGREGATE_KEY && canton !== section)) continue;
 links.push({
 href: buildPath({ activeTab: 'job-board', jobBoardCanton: canton, jobSlug }, locale),
 title,
 company: job.company || '',
 location: job.location || '',
 canton,
 });
 }
 return links;
}

function decodeAttr(value: string): string {
 return value
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'")
  .replace(/&amp;/g, '&');
}

/** Extract links from the recent-active-jobs section of static HTML. */
export function extractActiveJobLinks(html: string): ActiveJobLink[] {
 const links: ActiveJobLink[] = [];
 // The current static renderer emits <li><a href="...">Title</a> — Location</li>.
 const liRegex = /<li><a href="([^"]+)"([^>]*)>([^<]+)<\/a>\s*(?:—|&mdash;)\s*([^<]+)<\/li>/g;
 let match;
 while ((match = liRegex.exec(html)) !== null) {
 const attrs = match[2];
 const attr = (name: string) => decodeAttr(new RegExp(` data-job-${name}="([^"]*)"`).exec(attrs)?.[1] ?? '');
 const fullText = match[4].trim();
 const title = match[3].trim();
 const id = attr('id');
 links.push({
 href: match[1].replace(/^https?:\/\/[^/]+/, ''),
 title,
   company: '',
   location: fullText,
 ...(id ? {
  save: {
   id,
   slug: attr('slug') || null,
   title: decodeAttr(title),
   company: attr('company'),
   canton: attr('canton') || null,
   category: attr('category') || null,
  },
 } : {}),
 });
 }
 return links;
}

export default function JobOrphanView({ slug, canton, findActiveJob, onBack, hasAccess: hasAccessProp, authLoading = false, totalActiveJobs, activeJobs = NO_ACTIVE_JOBS, onNavigateToJob }: JobOrphanViewProps) {
 const [locale] = useLocale();
 const jobLinkRef = useNavExperiment();
  const { headline: gateHeadline, variant: headlineVariant } = useAuthGateHeadlineVariant(locale, t('jobBoard.gate.title'));
 const isDesktopXl = useMediaQuery('(min-width: 1280px)');
 const isDesktopLg = useMediaQuery('(min-width: 1024px)');
 const googleButtonRef = useRef<HTMLDivElement>(null);
 const [googleButtonReady, setGoogleButtonReady] = useState(false);
 const linkedInAvailable = useLinkedInSignInAvailable();
 const [emailInput, setEmailInput] = useState('');
 const [emailBusy, setEmailBusy] = useState(false);
 const [emailError, setEmailError] = useState<string | null>(null);
 const [linkedInBusy, setLinkedInBusy] = useState(false);
 // Collapses the 300px xlw rail gutter when ArticleRailAdStack resolves an
 // all-empty verdict per side — shared with JobBoard/JobExpiredView/
 // BlogArticles (issue 4830).
 const { onLeftEmptyResolved, onRightEmptyResolved, style: railStyle } = useRailGridCollapse({ collapseOnEmpty: false });

 // Hide login block if user is already authenticated (prop) or has email access (localStorage)
 const isCrawlerVisitor = isCrawlerVisitorAgent(navigator.userAgent || '');
 const alreadySignedIn = isCrawlerVisitor || hasAccessProp || !!readBestEffortLocalStorage(JOB_EMAIL_ACCESS_KEY);
 const linkedinReturnFailed = useLinkedInReturnRecovery({
  linkedInBusy,
  emailBusy,
  authLoading,
  hasAccess: alreadySignedIn,
  clearLinkedInBusy: () => setLinkedInBusy(false),
 });
  const jobGate = useJobGateExperiment(shouldBypassJobGateExperiment() || alreadySignedIn);
  const gateVariant = jobGate.enrolled ? jobGate.arm : headlineVariant;
  const gateExperimentId = jobGate.enrolled ? JOBGATE_EXPERIMENT_ID : AUTHGATE_HEADLINE_EXPERIMENT_ID;
  const gateSkin = jobGateSkin(jobGate.arm);

 const staticBodyHtml = useMemo(() => getStaticBodyHtml(), [slug]);
 const staticHeading = useMemo(() => getStaticHeading(), [slug]);
 const descriptionPreview = useMemo(() => {
  if (!staticBodyHtml) return '';
  const body = new DOMParser().parseFromString(staticBodyHtml, 'text/html').body;
  const source = body.querySelector('[data-job-description-full]');
  // Exclude the renderer's translated label from the anonymous text budget.
  source?.querySelector('h2')?.remove();
  return jobDescriptionPreview(source?.textContent || '');
 }, [staticBodyHtml]);

 const prefix = PREFIX_BY_LOCALE[locale] ?? '';
 const sectionSlug = SECTION_BY_LOCALE[locale] ?? SECTION_BY_LOCALE.it;
 const listingPath = `${prefix}/${sectionSlug}/`.replace(/\/+/g, '/');
 // Canton of the heading, of the list and of the «all jobs» link. The build chose
 // it for its page of open vacancies; the page of a proven ad keeps its section; a
 // URL opened in the app has only what its section proves.
 const scopeCanton = staticHeading ? staticHeading.landingCanton ?? canton : provenSectionCanton(canton) ?? undefined;
 const allJobs = jobCantonListing({ canton: scopeCanton }, locale);
 const heading = staticHeading?.text
 ?? openVacanciesHeading(cantonScopeText(allJobs.canton === AGGREGATE_KEY ? null : allJobs.canton, locale), locale);

 // A reading of the URL, for statistics and for prefilled fields. Never shown as
 // the title, employer or place of the ad: no record proves them.
 const slugParts = useMemo(() => parseSlug(slug), [slug]);
 const newsletterJobContext = {
 slug,
 company: slugParts.company,
 location: slugParts.location,
 category: null,
 searchQuery: slugParts.title || null,
 };
 const handleGateCopy = useJobCopyAttribution({
 enabled: !alreadySignedIn,
 jobTitle: heading,
 url: `${JOB_COPY_SITE_ORIGIN}${listingPath}${slug}/`,
 lead: t('jobBoard.copyAttribution.lead'),
 analyticsValue: `${slugParts.company ?? ''}_${slugParts.title}`,
 });

 /**
  * The employer of the two header links. The address only suggests one: until an
  * open vacancy carries the same employer no record names it, and neither link is
  * shown. Name and key are the vacancy's own, so the hub and the alert (#5012)
  * mean the employer the site knows.
  */
 const employer = useMemo(() => {
 if (!slugParts.company) return null;
 const wanted = canonicalCompanyProfileSlug(slugParts.company);
 return activeJobs.find((job) => job.company && !isSpontaneousJob(job)
  && canonicalCompanyProfileSlug(job.company, job.companyKey) === wanted) ?? null;
 }, [activeJobs, slugParts.company]);
 // Memoized: it scans the active pool, and this view re-renders at every key
 // typed in the email field.
 const activeJobLinks = useMemo(
 () => staticBodyHtml ? extractActiveJobLinks(staticBodyHtml) : openJobsOfSection(activeJobs, allJobs.canton, locale),
 [staticBodyHtml, activeJobs, allJobs.canton, locale],
 );

 // ── Analytics ──

 useEffect(() => {
 Analytics.trackSelectContent('job_orphan_view', slug);
 }, [slug]);

 useEffect(() => {
 if (alreadySignedIn || !jobGate.ready) return;
 Analytics.trackJobAuthFunnel('gate_view', {
 company: slugParts.company ?? undefined,
 jobTitle: slugParts.title,
 location: slugParts.location ?? undefined,
 surface: 'orphan',
 variant: gateVariant,
 experimentId: gateExperimentId,
 jobSlug: slug,
 });
 }, [alreadySignedIn, jobGate.ready, gateVariant, gateExperimentId, slug, slugParts.company, slugParts.title, slugParts.location]);

 // Visible-gate impression, paired on cta_id with the email success below:
 // `job_auth_gate.orphan.unknown.view` → `job_auth_gate.orphan.email.success`.
 const gateImpressionRef = useCaptureImpression({
  page: 'job_auth_gate',
  section: 'orphan',
  variant: 'view',
  ctaId: 'job_auth_gate.orphan.unknown.view',
  enabled: !alreadySignedIn && jobGate.ready,
  emit: () => {
   recordJobGateExposure(jobGate);
   Analytics.trackJobAuthGate('view', {
   surface: 'orphan',
   authState: 'anonymous',
   variant: gateVariant,
   experimentId: gateExperimentId,
   jobSlug: slug,
   });
  },
 });

 // ── Auth methods ──

 useEffect(() => {
 if (alreadySignedIn) return;
 const container = googleButtonRef.current;
 if (!container) return;
 let cancelled = false;
 sessionStorage.setItem('auth_redirect_path', window.location.pathname);
 renderGoogleButton(container, {
  theme: 'outline',
  size: 'large',
  text: 'signin_with',
  click_listener: () => {
   Analytics.trackJobAuthGate('method_click', {
    surface: 'orphan',
    method: 'google',
    authState: 'anonymous',
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: slug,
   });
   Analytics.trackJobAuthFunnel('auth_method_click', {
    method: 'google',
    company: slugParts.company ?? undefined,
    jobTitle: slugParts.title,
    location: slugParts.location ?? undefined,
    surface: 'orphan',
    authState: 'anonymous',
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: slug,
   });
   saveAuthJobContext({
    slug: newsletterJobContext.slug,
    title: slugParts.title,
    company: newsletterJobContext.company,
    location: newsletterJobContext.location,
    category: newsletterJobContext.category,
    surface: 'orphan',
    variant: gateVariant,
    experimentId: gateExperimentId,
   });
  },
 })
 .then(() => {
 if (!cancelled) setGoogleButtonReady(container.children.length > 0);
 })
 .catch((err) => {
 if (!cancelled) reportCaughtError(err, 'jobOrphanView.renderGoogleButton');
 });
 return () => { cancelled = true; };
 }, [alreadySignedIn, listingPath, gateVariant, gateExperimentId, slug, slugParts.company, slugParts.title, slugParts.location]);

 useEffect(() => {
 if (alreadySignedIn) return;
 }, [alreadySignedIn]);

 // ── Handlers ──

 const handleRelatedJobClick = (e: MouseEvent<HTMLAnchorElement>, linkHref: string) => {
 if (!onNavigateToJob) return;
 const follows = followsPublishedPage(e.currentTarget);
 if (!follows) e.preventDefault();
 const jobSlug = linkHref.split('/').filter(Boolean).pop() || '';
 Analytics.trackSelectContent('job_orphan_related_click', jobSlug);
 if (!follows) onNavigateToJob(jobSlug);
 };

 const handleCtaClick = (e: { preventDefault(): void }) => {
 if (!onNavigateToJob) return;
 e.preventDefault();
 onNavigateToJob('', allJobs.canton);
 };

 const handleEmailSubmit = async (e: { preventDefault(): void }) => {
 e.preventDefault();
 const email = emailInput.trim();
 if (!email || !validateEmailStrict(email).valid) return;
 Analytics.trackJobAuthGate('method_click', {
  surface: 'orphan',
  method: 'email',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: slug,
 });
 Analytics.trackJobAuthFunnel('auth_method_click', {
  method: 'email',
  company: slugParts.company ?? undefined,
  jobTitle: slugParts.title,
  location: slugParts.location ?? undefined,
  surface: 'orphan',
  authState: 'anonymous',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: slug,
 });
 setEmailBusy(true);
 setEmailError(null);
 try {
 const [{ getFirestore }, { getApp }] = await Promise.all([
 import('firebase/firestore'),
 import('@/services/firebase'),
 ]);
 const firestore = getFirestore(await getApp());
 const subscriberVariant = getJobGateSubscriberVariant(await currentJobGateAssignment());
 await upsertUnifiedEmailSubscriber(firestore, {
 email,
 source: 'job_orphan',
 sourceChannel: 'job_gate',
 sourcePage: window.location.pathname,
 sourceCta: 'job_orphan_email_unlock',
 sourceComponent: 'JobOrphanView',
 sourceRouteFamily: 'job-board',
 jobContext: newsletterJobContext,
 ...(subscriberVariant ? { variant: subscriberVariant } : {}),
 });
 Analytics.trackJobAuthGate('success', {
  surface: 'orphan',
  method: 'email',
  authState: 'pending_email',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: slug,
 });
 Analytics.trackJobAuthFunnel('auth_success', {
  method: 'email',
  emailDomain: email.split('@')[1] || 'unknown',
  company: slugParts.company ?? undefined,
  jobTitle: slugParts.title,
  location: slugParts.location ?? undefined,
  surface: 'orphan',
  authState: 'pending_email',
  variant: gateVariant,
  experimentId: gateExperimentId,
  jobSlug: slug,
 });
 Analytics.trackNewsletter('subscribe', email.split('@')[1] || 'unknown', {
  sourceChannel: 'job_gate',
  sourceCta: 'job_orphan_email_unlock',
  sourcePage: window.location.pathname,
  jobSlug: slug,
  registrationMethod: 'email',
 });
 writeBestEffortLocalStorage(JOB_EMAIL_ACCESS_KEY, email.toLowerCase());
 window.location.href = listingPath;
 } catch {
 setEmailError(locale === 'it' ? 'Errore, riprova.' : 'Error, please retry.');
 } finally {
 setEmailBusy(false);
 }
 };

 // ── Shared elements ──

 const backButton = onBack && (
 <button
 onClick={onBack}
 className="inline-flex items-center gap-1.5 text-sm text-subtle hover:text-heading shrink-0"
 >
 <ArrowLeft size={14} />
 {t('jobBoard.backToList')}
 </button>
 );

 // Back link + top leaderboard share one row — same header as the active job
 // detail (JobBoard.tsx). Banner is lg+ only; mobile collapses to just the link.
 const topBannerRow = (
 <div className="flex items-center gap-4">
 {backButton}
 {isDesktopLg && AD_SLOTS.JOBDETAIL_TOP_BANNER.slot && (
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBDETAIL_TOP_BANNER.slot}
 adFormat={AD_SLOTS.JOBDETAIL_TOP_BANNER.format}
 fullWidthResponsive={AD_SLOTS.JOBDETAIL_TOP_BANNER.fullWidthResponsive}
 className="flex-1 min-w-0"
 />
 )}
 </div>
 );

 /**
  * CompanyAlert (#5012) — «Segui questa azienda» on an ORPHAN slug.
  *
  * The ad is not in the current dataset, so there is nothing left to apply to;
  * "tell me when this employer posts again" is the only offer that still helps.
  * A guessed name would be persisted as the alert's company key and silently
  * never match anything: only the employer of an open vacancy is followed.
  */
 const companyFollowCta = employer?.company ? (
   <Suspense fallback={null}>
     <CompanyFollowCta
       company={employer.company}
       companyKey={employer.companyKey || null}
       locale={locale as Locale}
       surface="company_follow_orphan"
       sourceJobSlug={slug}
       sourceJobTitle={slugParts.title || null}
     />
   </Suspense>
 ) : null;

 // Shared with JobExpiredView and the ACTIVE ad: `EmployerHubCta` owns the link,
 // the anchor and the proof that the build emitted the hub.
 const employerHubCta = (
 <EmployerHubCta company={employer?.company} companyKey={employer?.companyKey} locale={locale as Locale} />
 );

 // Same rule as the two links above: only an employer an open vacancy names, and after the gate.
 const spontaneousChannel = (
 <JobPageSpontaneousChannel company={employer?.company} companyKey={employer?.companyKey} boardPath={allJobs.href} />
 );

 const jobHeaderCard = (
 <JobDetailHeaderCard data-no-auto-ads="inside" onCopy={handleGateCopy}>
 <div className={JOB_DETAIL_HEADER_CONTENT_CLASS}>
 <div className={JOB_DETAIL_HEADER_LOGO_FRAME_CLASS} aria-hidden="true">
 <Briefcase className="w-9 h-9 text-muted" />
 </div>
 <div className={JOB_DETAIL_HEADER_COPY_CLASS}>
 <h1 className={JOB_DETAIL_HEADER_TITLE_CLASS}>{heading}</h1>
 </div>
 </div>
 {alreadySignedIn && staticHeading?.landingCanton == null && (
 <JobDetailMetadataRow>
  <JobDetailMetaPill tone="warning" icon={<Briefcase className="w-3 h-3" aria-hidden="true" />}>
   {BANNER_COPY[locale] ?? BANNER_COPY.it}
  </JobDetailMetaPill>
 </JobDetailMetadataRow>
 )}
 {employerHubCta}
 {/* Same move as JobExpiredView and the active ad: the follow CTA belongs
     next to the employer it follows, above the auth gate rather than below
     the alert form further down the page. On an orphan slug it is the
     only subscription still on offer. */}
 {companyFollowCta}
 </JobDetailHeaderCard>
 );


 // The heading of the page names its scope, this one what is listed: in the Ticino
 // section the board has loaded Ticino only, below a page about all Switzerland.
 const listedCantons = new Set(activeJobLinks.slice(0, 6)
 .map((link) => resolveJobListingCanton({ canton: link.canton ?? link.save?.canton ?? '' })));
 const [listedCanton] = listedCantons.size === 1 ? listedCantons : [AGGREGATE_KEY];
 const activeJobsSection = activeJobLinks.length > 0 && (
 <section className="rounded-2xl border border-edge bg-surface p-5">
 <h2 className="text-lg font-bold font-display text-heading mb-4">
 {locale === 'it' ? 'Posizioni attive simili' : locale === 'de' ? 'Ähnliche offene Stellen' : locale === 'fr' ? 'Postes similaires ouverts' : 'Similar active jobs'}
 {listedCanton !== AGGREGATE_KEY && ` ${cantonScopeText(listedCanton, locale)}`}
 </h2>
 <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" data-job-related-grid data-job-orphan-related-grid>
 {activeJobLinks.slice(0, 6).flatMap((link, index, links) => {
 const activeJob = findActiveJob?.(link.href.split('/').filter(Boolean).pop() ?? '') ?? null;
 const logo = activeJob
  ? cdnImageUrl(resolveCompanyLogoUrl({ company: activeJob.company, companyKey: activeJob.companyKey, companyDomain: activeJob.companyDomain, url: activeJob.url }))
  : null;
 const location = activeJob?.location
  ? formatJobLocation(activeJob.location, activeJob.canton, locale)
  : link.location;
 const company = activeJob?.company || link.company;
 const salary = activeJob ? formatJobSalary(activeJob, locale) : null;
 const contract = activeJob ? formatJobContractLabel(activeJob.contract || activeJob.employmentType || activeJob.contractType, locale, activeJob.title) : null;
 const posted = activeJob ? formatDaysAgo(resolveReportedPostingDate(activeJob) ?? undefined, locale) : null;
 const saveJob = activeJob?.id ? toSaveableJob(activeJob) : link.save;
 const card = (
 <article key={link.href} className="relative rounded-xl border border-edge bg-surface/50 p-3 sm:p-4 transition-colors min-h-[72px] hover:border-accent-border">
 {saveJob && <JobSaveButton job={saveJob} surface="card_related" />}
 <a
  ref={jobLinkRef}
  href={link.href}
  onClick={(e) => handleRelatedJobClick(e, link.href)}
  className="block pr-9 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
 >
  <div className="flex items-start gap-3">
   <div className="w-10 h-10 sm:w-14 sm:h-14 rounded-lg bg-surface-raised flex items-center justify-center overflow-hidden border border-edge shrink-0">
    {logo ? (
     <img src={logo} alt={`Logo ${company}`} className="w-7 h-7 sm:w-10 sm:h-10 object-contain" width={40} height={40} loading="lazy" onError={handleCompanyLogoError} />
    ) : (
     <Building2 className="w-5 h-5 text-muted" aria-hidden="true" />
    )}
   </div>
   <div className="min-w-0 flex-1">
    <span className="block text-sm sm:text-base font-bold leading-tight text-heading line-clamp-2">{link.title}</span>
    {company && <span className="block text-xs sm:text-sm text-subtle mt-0.5 line-clamp-2">{company}</span>}
    {salary && <span className="mt-1 inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-success"><Banknote className="w-3.5 h-3.5" aria-hidden="true" />{salary}</span>}
   </div>
  </div>
  <div className="mt-2 sm:mt-3 flex flex-wrap items-center gap-2 sm:gap-1.5 text-xs text-muted">
   {location && <span className="inline-flex items-center gap-1"><MapPin className="w-3 h-3" aria-hidden="true" />{location}</span>}
   {contract && <span className="px-1.5 py-0.5 rounded bg-surface-raised text-subtle">{contract}</span>}
   {posted && <span className="inline-flex items-center gap-1"><Clock className="w-3 h-3" aria-hidden="true" />{posted}</span>}
  </div>
 </a>
 </article>
 );
 const nodes: ReactNode[] = [card];
 if (index + 1 < links.length && shouldPlaceInfeedAd(index + 1)) {
  const ad = isDesktopLg ? AD_SLOTS.JOBLIST_INFEED_DESKTOP : AD_SLOTS.JOBLIST_INFEED_MOBILE;
  nodes.push(
   <div key={`orphan-related-ad-${link.href}`} className="col-span-full min-w-0" data-job-related-ad>
    <AdSenseBanner className="my-3" placement={`orphan-related-${index}`} adSlot={ad.slot} adFormat={ad.format} fullWidthResponsive={ad.fullWidthResponsive} />
   </div>,
  );
 }
 return nodes;
 })}
 </div>
 </section>
 );

 const ctaLink = (
 <a
 href={allJobs.href}
 onClick={handleCtaClick}
 className="flex items-center justify-center gap-2 w-full py-3 px-5 rounded-xl bg-accent hover:bg-accent-hover text-on-accent text-sm font-semibold transition-colors"
 >
 <Search size={16} />
 {allJobs.label}
 </a>
 );

 const staticContentDetails = staticBodyHtml && (
 <details open={isCrawlerVisitor || alreadySignedIn} className="group rounded-2xl border border-edge bg-surface overflow-hidden" data-job-detail-description>
 <summary className="px-5 py-3.5 text-sm font-semibold text-body cursor-pointer select-none hover:bg-surface-raised/60 transition-colors list-none flex items-center gap-2">
 <Search size={14} className="text-muted" />
 {locale === 'it' ? 'Informazioni per frontalieri' : locale === 'de' ? 'Informationen für Grenzgänger' : locale === 'fr' ? 'Informations pour frontaliers' : 'Information for cross-border workers'}
 <ArrowRight size={12} className="ml-auto text-muted transition-transform group-open:rotate-90" />
 </summary>
 <div
 className="px-5 pb-4 prose prose-sm dark:prose-invert max-w-none text-subtle [&_h1]:hidden [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-body [&_h2]:mt-4 [&_h2]:mb-1.5 [&_section]:border-t [&_section]:border-edge [&_section]:pt-3 [&_section:first-of-type]:border-0 [&_a]:text-accent [&_ul]:pl-0 [&_ul]:list-none [&_li]:pl-0"
 dangerouslySetInnerHTML={{ __html: staticBodyHtml }}
 />
 </details>
 );

 // ── Logged-in view: standard 8/4 detail grid ──

 if (alreadySignedIn) {
 return (
 <div className="space-y-6" data-orphan-layout="authenticated">
 {topBannerRow}

 {/* 3-column rail grid: left rail | content | right rail — same full-height
     side-rail layout as the active job detail. Rails 180px at xl (1280–1399),
     300px at xlw (≥1400) to host ArticleRailAd half-page creatives. */}
 <div className={RAIL_GRID_CLASS_X} style={railStyle}>

 {/* ── Left Rail (desktop xl only) ── */}
 <aside className={RAIL_ASIDE_CLASS_X}>
 <ArticleRailAdStack side="left" onEmptyResolved={onLeftEmptyResolved} />
 </aside>

 {/* ── Center content ── */}
 <div className="min-w-0 w-full grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6" data-orphan-detail-grid>
 <article className="lg:col-span-8 lg:self-start space-y-4 sm:space-y-5">
 {jobHeaderCard}

 {/* Mobile/tablet in-article ad */}
 {!isDesktopLg && AD_SLOTS.ARTICLE_INLINE_MOBILE.slot && (
 <AdSenseBanner
 adSlot={AD_SLOTS.ARTICLE_INLINE_MOBILE.slot}
 adFormat={AD_SLOTS.ARTICLE_INLINE_MOBILE.format}
 adLayout={AD_SLOTS.ARTICLE_INLINE_MOBILE.layout}
 />
 )}

 {staticContentDetails}
 {spontaneousChannel}
 </article>

 <aside className="lg:col-span-4 lg:self-start">
 <div className="space-y-4 lg:sticky lg:top-20">
 <Callout status="success" icon={<Search size={15} />} className="rounded-xl">
  {ctaLink}
 </Callout>
 <JobAlertSection initialKeyword={slugParts.title || ''} />
 </div>
 </aside>
 </div>

 {/* ── Right Rail (desktop xl only) ── */}
 <aside className={RAIL_ASIDE_CLASS_X}>
 <ArticleRailAdStack side="right" onEmptyResolved={onRightEmptyResolved} />
 </aside>
 </div>

 {/* Keep related jobs below the detail grid and end ad, like active details. */}
 {AD_SLOTS.JOBDETAIL_END_MULTIPLEX.slot && (
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBDETAIL_END_MULTIPLEX.slot}
 adFormat={AD_SLOTS.JOBDETAIL_END_MULTIPLEX.format}
 className="mt-2"
 />
 )}
 {activeJobsSection}
 </div>
 );
 }

 // ── Auth gate view: 3-column grid ──

 return (
 <div className="space-y-5">
 {topBannerRow}

 {/* 3-column grid: left rail | content | right rail. 180px at xl (1280–1399),
     300px at xlw (≥1400) to host ArticleRailAd half-page creatives. */}
 <div className={RAIL_GRID_CLASS_X} style={railStyle}>

 {/* ── Left Rail (desktop xl only) ── */}
 <aside className={RAIL_ASIDE_CLASS_X}>
 <ArticleRailAdStack side="left" onEmptyResolved={onLeftEmptyResolved} />
 </aside>

 {/* ── Center content ── */}
 <div className="space-y-4">

 {/* Job header card */}
 {jobHeaderCard}
 {descriptionPreview && <p data-job-description-preview className="text-sm leading-relaxed text-body">{descriptionPreview}</p>}

 {/* Sign-in / alert block */}
 <div ref={gateImpressionRef} id="job-auth-gate" role="region" aria-label={t('jobBoard.gate.title')} className={gateSkin.container} data-jobgate-arm={jobGate.enrolled ? jobGate.arm : undefined}>
 <h2 className={gateSkin.heading}>
 <Eye className={gateSkin.headingIcon} aria-hidden="true" />
 <span>{gateHeadline}</span>
 </h2>

 {/* Trust signals — 2 lines at text-sm (matches active job gate) */}
 <ul className={gateSkin.trustList}>
 <li className="flex items-center gap-2">
 <CheckCircle2 size={14} className={gateSkin.trustIcon} aria-hidden="true" />
 <span>{locale === 'it' ? 'Gratis · Per sempre' : locale === 'de' ? 'Kostenlos · Für immer' : locale === 'fr' ? 'Gratuit · Pour toujours' : 'Free · Forever'}</span>
 </li>
 <li className="flex items-center gap-2">
 <Shield size={14} className={gateSkin.trustIcon} aria-hidden="true" />
 <span>{t('jobBoard.gate.privacyNote')}</span>
 </li>
 </ul>

 <div className={gateSkin.actionsFirst ? 'space-y-3' : 'mt-4 space-y-3'}>
 <div className="space-y-2">
  <div ref={googleButtonRef} className="flex min-h-[44px] w-full items-center justify-center overflow-hidden rounded-stripe" />
  {!googleButtonReady && (
  <button
  type="button"
  onClick={() => {
   Analytics.trackJobAuthGate('method_click', {
    surface: 'orphan',
    method: 'google',
    authState: 'anonymous',
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: slug,
   });
   Analytics.trackJobAuthFunnel('auth_method_click', {
    method: 'google',
    company: slugParts.company ?? undefined,
    jobTitle: slugParts.title,
    location: slugParts.location ?? undefined,
    surface: 'orphan',
    authState: 'anonymous',
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: slug,
   });
  }}
  className={gateSkin.googleFallbackButton}
 >
 {t('newsletter.popup.googleSignIn')}
 </button>
 )}
 </div>
 {linkedInAvailable !== false && (
  <button
  type="button"
  disabled={linkedInBusy}
  onClick={() => {
   Analytics.trackJobAuthGate('method_click', {
    surface: 'orphan',
    method: 'linkedin',
    authState: 'anonymous',
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: slug,
   });
   Analytics.trackJobAuthFunnel('auth_method_click', {
    method: 'linkedin',
    company: slugParts.company ?? undefined,
    jobTitle: slugParts.title,
    location: slugParts.location ?? undefined,
    surface: 'orphan',
    authState: 'anonymous',
    variant: gateVariant,
    experimentId: gateExperimentId,
    jobSlug: slug,
   });
 setLinkedInBusy(true);
 saveAuthJobContext({
 slug: newsletterJobContext.slug,
  title: slugParts.title,
 company: newsletterJobContext.company,
 location: newsletterJobContext.location,
  category: newsletterJobContext.category,
  surface: 'orphan',
  variant: gateVariant,
  experimentId: gateExperimentId,
  });
 signInWithLinkedIn().catch(() => setLinkedInBusy(false));
 }}
  className={`${gateSkin.linkedInButton}${linkedInPendingClass(linkedInAvailable)}`}
 >
 {linkedInBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : (
 <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
 )}
 {locale === 'it' ? 'Continua con LinkedIn' : locale === 'de' ? 'Mit LinkedIn fortfahren' : locale === 'fr' ? 'Continuer avec LinkedIn' : 'Continue with LinkedIn'}
 </button>
 )}
 {/* Email — wrapped in <details open>: default expanded so the
 email channel stays visible, but user can collapse it. */}
 <details open className="group">
 <summary className="flex items-center gap-3 cursor-pointer list-none py-1 -my-1 [&::-webkit-details-marker]:hidden">
 <div className={gateSkin.divider} />
 <span className={gateSkin.dividerLabel}>
 {t('jobBoard.authGateOrEmail')}
 <ChevronDown size={14} className="transition-transform duration-200 group-open:rotate-180" aria-hidden="true" />
 </span>
 <div className={gateSkin.divider} />
 </summary>
 <form onSubmit={handleEmailSubmit} className="mt-3 space-y-2">
 <LinkedInReturnEmailHint visible={linkedinReturnFailed} />
 <EmailInput
 value={emailInput}
 onChange={setEmailInput}
 placeholder={t('jobBoard.authGateEmailPlaceholder')}
 className={gateSkin.emailInput}
 />
 <button
 type="submit"
 disabled={emailBusy || (gateSkin.emailSubmitDisabledWhenEmpty && !emailInput.trim())}
 className={gateSkin.emailSubmit}
 >
 {emailBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
 {t('jobBoard.gate.emailCta')}
 </button>
 </form>
 <EmailConsentCheckbox
   id="job-orphan-email-consent"
   consentKey="communicationsOptIn"
   locale={locale}
   className="mt-2 flex items-start gap-2 cursor-pointer"
   noticeClassName="text-[10px] text-muted leading-snug"
 />
 </details>
 </div>

 {emailError && <p className="text-sm text-danger mt-2">{emailError}</p>}
 </div>

 {/* AdSense — below auth gate */}
 {AD_SLOTS.JOBDETAIL_AUTH_GATE.slot && (
 <AdSenseBanner
 adSlot={AD_SLOTS.JOBDETAIL_AUTH_GATE.slot}
 adFormat={AD_SLOTS.JOBDETAIL_AUTH_GATE.format}
 fullWidthResponsive={AD_SLOTS.JOBDETAIL_AUTH_GATE.fullWidthResponsive}
 // 32px to what follows. Below xl this margin collapses with the 20px of the
 // parent's space-y-5; from xl the column is a grid item and the two add up.
 className="mt-8 mb-8 xl:mb-3"
 />
 )}
 </div>

 {/* ── Right Rail (desktop xl only) ── */}
 <aside className={RAIL_ASIDE_CLASS_X}>
 <ArticleRailAdStack side="right" onEmptyResolved={onRightEmptyResolved} />
 </aside>

 </div>

 {/* The complete static source is rendered only in the unlocked branch. */}

 {/* Never above the gate: the owner's rule of 23/12/2026 (same as JobExpiredView). */}
 {spontaneousChannel}
 {activeJobsSection}

 {/* Job alert opt-in */}
 <JobAlertSection initialKeyword={slugParts.title || ''} />

 {/* CTA */}
 {ctaLink}

 {/* AdSense — end multiplex, after the alert form and CTA so the two units never stack */}
 {AD_SLOTS.AUTHGATE_END_MULTIPLEX.slot && (
 <AdSenseBanner
 adSlot={AD_SLOTS.AUTHGATE_END_MULTIPLEX.slot}
 adFormat={AD_SLOTS.AUTHGATE_END_MULTIPLEX.format}
 className="mt-8"
 />
 )}
 </div>
 );
}
