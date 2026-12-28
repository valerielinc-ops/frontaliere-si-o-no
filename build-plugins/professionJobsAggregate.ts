import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { readJsonFile } from '../scripts/lib/read-large-json.mjs';
import { readJobsArrayStrict } from './shared/readJobsDatasetStrict';
import { selectLiveListingInventory } from '../scripts/lib/active-job-liveness.mjs';
/**
 * Build-time aggregator for the profession landings (AE-3 template B).
 *
 * Reads data/jobs.json once per build, derives per-profession metrics that
 * feed the new template B header (3 stat tiles + complete live inventory +
 * employer grid). PROFESSION_FACTS in professionLandingsData.ts stays as the frozen
 * authority for sector salary median / CCL / recognition — those are stable
 * editorial facts, not snapshot-driven.
 *
 * Matching strategy
 * -----------------
 * jobs.json `category` is a multilingual mess (`finance`, `Tecnica`,
 * `Gesundheitswesen`, `health`, `Infermieristica`, …) so we do NOT rely on
 * it alone. Each profession defines a multilingual title regex AND a set of
 * accepted category substrings (lowercased). A job matches a profession when
 * either signal fires; the title regex is the primary path.
 *
 * Output cached at the module level so multiple plugins (or repeated calls
 * during a single build) don't re-parse the 31 MB file.
 *
 * No write side effects: this module is read-only by design.
 */

import * as fs from 'node:fs';
import * as np from 'node:path';
import {
  ALL_CANTON_PROFESSION_IDS,
  PROFESSION_IDS,
  type AnyProfessionId,
  type CantonOnlyProfessionId,
  type ProfessionId,
  type ProfessionLocale,
} from './professionLandingsData';
import {
  ALL_PROFESSION_CITY_IDS,
  CITY_ONLY_ROLES,
  isCityOnlyProfessionId,
  type ProfessionCityId,
} from './professionCityRoles';
import { resolveJobCanton, resolveKnownJobCanton } from './shared/cantonSection';
import { realSalaryMedianChf, reportedSalarySummary, type ReportedSalarySummary } from './shared/realSalaryMedian';
import { firstParsableMs } from './shared/firstParsableDate';
import { resolveJobMunicipality } from './shared/municipalityResolver';
import type { ProfessionCityDef } from './professionCityData';
import { SECTION_LEGACY_TI_ROOT } from './shared/cantonSection';
import { ARCHITECT_TECH_QUALIFIER_RE } from './shared/architectTechQualifier';
import {
  FRENCH_WAIT_STAFF,
  SERVICE_STAFF_TITLE,
  DRIVER_TITLE_ADDITIONS,
  ACCOUNTING_TITLE_ADDITIONS,
  EDUCATOR_TITLE_ADDITIONS,
  HEALTHCARE_ASSISTANT_TITLE_ADDITIONS,
} from './shared/jobRoleTitleSignals';
import { CULINARY_ROLE_TITLE } from '../scripts/lib/culinary-role.mjs';
import { activeJobPersistedSlugForLocale } from '../scripts/lib/active-job-route-slug.mjs';

// ── Types ────────────────────────────────────────────────────────────────────

/** Subset of jobs.json record fields we actually need. */
interface JobRecord {
  id?: string;
  slug?: string;
  expiredAt?: string;
  sourceUrl?: string;
  sourceIdentity?: string;
  slugByLocale?: Partial<Record<ProfessionLocale, string>>;
  title?: string;
  titleByLocale?: Partial<Record<ProfessionLocale, string>>;
  company?: string;
  companyKey?: string;
  companyDomain?: string;
  contract?: string;
  category?: string;
  sector?: string;
  addressLocality?: string;
  location?: string;
  canton?: string;
  postalCode?: string | number;
  salaryMin?: number | null;
  salaryMax?: number | null;
  /** Salary provenance persisted by scripts/re-enrich-jobs.mjs —
   * 'reported' | 'existing' | 'estimated'. Absent on records not yet
   * re-enriched. */
  salarySource?: string;
  currency?: string;
  postingDateSource?: string;
  datePosted?: string;
  postedDate?: string;
  firstSeenAt?: string;
  featured?: boolean;
  employmentType?: string;
  url?: string;
  applyUrl?: string;
}

export interface FeaturedJob {
  readonly id: string;
  readonly title: string;
  readonly titleByLocale: Partial<Record<ProfessionLocale, string>>;
  readonly company: string;
  readonly companyKey: string | null;
  readonly companyDomain: string | null;
  readonly city: string;
  readonly addressLocality: string | null;
  readonly location?: string | null;
  readonly canton: string | null;
  readonly contract: string | null;
  readonly salaryMin: number | null;
  readonly salaryMax: number | null;
  readonly salarySource?: string;
  readonly currency?: string;
  readonly postingDateSource?: string;
  readonly datePosted?: string | null;
  readonly postedDate: string;
  readonly firstSeenAt?: string;
  readonly daysAgo: number;
  readonly slug: string;
  readonly slugByLocale: Partial<Record<ProfessionLocale, string>>;
  readonly employmentType: string | null;
  readonly url: string | null;
}

export interface ProfessionEmployerEvidence {
  readonly name: string;
  readonly companyKey: string | null;
  readonly city: string | null;
  readonly count: number;
  readonly source: 'active' | 'recently-expired';
}

export interface ProfessionJobsSnapshot {
  /** Live count of matching jobs in the dataset (all-time, no age filter). */
  readonly liveCount: number;
  /**
   * Count of matches with `postedDate` in the last 30 days — the "freshness"
   * signal that powers the third stat tile. Honest where Q-over-Q would lie
   * (the crawlers drop stale postings so a true trend is unobservable).
   */
  readonly fresh30Count: number;
  /** Median annual gross CHF salary computed from baseSalary midpoints. */
  readonly medianSalaryChf: number | null;
  /** Provenance-qualified annual CHF ranges; missing legacy summaries fail closed. */
  readonly reportedSalary?: ReportedSalarySummary;
  /** Top 3 freshest featured (else freshest) jobs that match this profession. */
  readonly featured: readonly FeaturedJob[];
  /** Complete valid live inventory: legacy Ticino profession landing and profession × city landings. */
  readonly jobs?: readonly FeaturedJob[];
  /** Top 6 employers by job count for this profession. */
  readonly topEmployers: ReadonlyArray<{ name: string; count: number }>;
  /** Company and municipality evidence taken from one matching listing per row. */
  readonly employerEvidence?: ReadonlyArray<ProfessionEmployerEvidence>;
  /** City snapshots only: matches the canton family does not count in the city's canton. */
  readonly outsideCantonCount?: number;
  /** City snapshots of city-only professions: matches in the city's canton. */
  readonly cantonLiveCount?: number;
}

// ── Matchers ─────────────────────────────────────────────────────────────────

interface ProfessionMatcher {
  /** Multilingual title regex — matches any tokenised role variant. */
  readonly title: RegExp;
  /** Further variants, OR-ed with `title`. Written with the `u` flag. */
  readonly also?: RegExp;
  /** Cut out of the title before `title` reads it. */
  readonly ignore?: RegExp;
  /**
   * Optional negative regex — when it matches, the job is rejected even if
   * `title` would have matched. Lets us strip cross-category false positives
   * like "Chef de Rang" sneaking into cuoco (it's a waiter title in DE/FR).
   */
  readonly exclude?: RegExp;
}

/**
 * Heuristic matchers — multi-locale (IT/EN/DE/FR) word stems. Title-only:
 * jobs.json `category` is too coarse and multilingual to use safely (a single
 * `gesundheitswesen` category catches psychologists, OSS, doctors AND nurses).
 * False positives compound on featured-jobs cards which a user sees and
 * judges immediately — so the bar for inclusion has to be the title itself.
 *
 * ## Stem vs whole word: why a trailing `\b` is not free (#5204, #5205)
 *
 * These alternations mix two kinds of alternative and they need *different*
 * right-hand boundaries:
 *
 * - **stems** (`autist`, `operai`, `impiegat`, `camerier`, `cuoc`, `saldator`)
 *   are prefixes by construction — the inflection is supposed to follow.
 *   A trailing `\b` after the group makes them match nothing at all:
 *   `/\b(autist)\b/` cannot match "Autista", because `t`→`a` is not a word
 *   boundary. Wrapping the whole group in `\b(...)\b` therefore silently
 *   deletes every stem in it.
 * - **whole words** (`engineer`, `cook`, `mason`, `truck driver`) need the
 *   trailing `\b` kept: without it `engineer` swallows "Engineering
 *   Manager" (a field, not the role) and `cook` swallows "Cookie
 *   consent manager".
 *
 * That is why the sibling matchers below that carry no trailing `\b` at all
 * (muratore, psicologo, farmacista, ostetrica, …) never had the bug: their
 * alternations are stem-only. Keep the two kinds separated when editing, and
 * see `tests/profession-matcher-boundaries.test.ts`, which pins both
 * directions with real corpus titles.
 *
 * Second boundary rule: a **leading** `\b` blocks German compounds. `\boptiker`
 * cannot match "Augenoptiker", `\bschweisser` cannot match
 * "Aluminiumschweisser" — in DE the role noun is routinely the tail of a
 * compound, so stems that legitimately appear compounded carry no leading `\b`.
 *
 * Third: Italian job titles are written gender-inclusive with a slash
 * ("Operatore/trice socio sanitario/a", "Tecnico/a di radiologia"), which
 * breaks any literal multi-word phrase. Phrases that must survive it spell the
 * optional `/suffix` out.
 */
const PROFESSION_MATCHERS: Record<ProfessionId, ProfessionMatcher> = {
  infermiere: {
    title: /\b(infermier|krankenpfleg|krankenschwester|pflegefach|pflegehelfer|registered nurse|infirmier|infirmière|fachperson gesundheit)/i,
    // Care roles written as «Pflege» after the ward or the function.
    also: /(?:anästhesie|intensiv|notfall)(?:fach)?pflege|(?:leitung|stationsleitung|teamleitung|expert\S*|fachverantwort\S*)\s+pflege|(?:leiter|leiterin|berufsbildner|teamleiter|teamleiterin|fachspezialist|fachspezialistin|stationsleiter|stationsleiterin)\S*(?:\s*\/\s*\S+)?\s+(?:\S+\s+)?pflege(?!\p{L})|advanced practice nurse/iu,
    // Reject the generic "nurse" assistant titles that aren't RN-grade roles.
    exclude: /\b(assistenzpsycholog|psychotherap|sozialarbeit|tieräpfleg)/i,
  },
  operaio: {
    // Stem-only alternation — the trailing `\b` used to void every entry
    // ("Operaio/a", "Produktionsmitarbeiter:in", "Tornitore" all missed).
    title: /\b(operai|produktionsmitarbeit|production worker|tornitor|fresator|saldator|magazzinier|aiuto-?reparto|lagerist|lagermitarbeit|aiuto-?cucina|hilfsarbeiter)/i,
  },
  impiegato: {
    // Stem-only alternation — see operaio.
    title: /\b(impiegat|sachbearbeiter|kaufm[äa]nn|kauffrau|kfm-?angestellte|administrative assistant|administrative officer|amministrativ|back-?office clerk|front-?office clerk|customer service representative|sekret[äa]r|segretari)/i,
    also: /employ[ée]\S*(?:\s*[-\/]\s*e)?\s+de commerce|impiegat\S+ di commercio|(?:klinik|stations|verwaltungs)sekret/iu,
  },
  ingegnere: {
    // The clearest case of the two boundaries pulling opposite ways. The
    // English `engineer` MUST keep its trailing `\b` — without it every
    // "… Engineering Manager" (the field, not the role) lands here. The
    // Italian/French stems must NOT have it, and did: `ingegner\b` matched
    // no Italian title at all, so the entire IT side of this profession was
    // riding on the English alternative. `[eia]\b` admits
    // ingegnere/ingegneri/ingegnera while keeping out "ingegneria" (the
    // discipline); `(?!bau)` keeps out "Ingenieurbau" draughtsman roles.
    title: /\b(?:(ingegner[eia]\b|ing[ée]nieur(?!bau)|ingenieur(?!bau))|(engineer|engineering specialist)\b)/i,
    also: /(?:bau|elektro|maschinen|verfahrens|entwicklungs|projekt|system)ingenieur(?!bau|büro|wesen)/iu,
  },
  educatore: {
    title: new RegExp(/\b(educator|educatore|educatrice|erzieher|éducateur|educateur|sozialp[äa]dagog|fachperson betreuung|operatore socio-?educativ|asilo nido|nido d'?infanzia)/i.source + '|' + EDUCATOR_TITLE_ADDITIONS.source, 'i'),
    also: /assistant\S{0,3} socio[- ]éducati|apprenti\S* ase(?![a-z])/iu,
  },
  autista: {
    // Stem-only alternation — the trailing `\b` voided `autist` against the
    // only forms that actually occur ("Autista", "Autisti", "Chauffeure").
    title: new RegExp(/\b(autist|chauffeur|conducente|camionist|berufsfahrer|lkw-?fahrer|truck driver|delivery driver)/i.source + '|' + DRIVER_TITLE_ADDITIONS.source, 'i'),
  },
  muratore: {
    title: /\b(murator|maurer|mason|maçon|macon|carpentier|carpentiere|bauarbeiter|construction worker|capomastr|casserator)/i,
  },
  cuoco: { title: CULINARY_ROLE_TITLE, also: /eventköch|(?<!\p{L})köchin/iu },
  cameriere: {
    // Stem-only alternation — see operaio. The `impiegat/collaborat …
    // ristorazione` alternative catches the official Swiss job-title forms
    // EOC uses ("Impiegato/a della ristorazione", "Collaboratore/trice di
    // ristorazione") that carry no camerier/kellner/waiter stem at all (#5413).
    // The shared additions cover Swiss service titles and civil-service/IT lookalikes.
    title: new RegExp(/\b(camerier|kellner|waiter|waitress|servicemitarbeiter(?:\/in)?\s+\d{1,3}\s*[–-]\s*\d{1,3}\s*%|servicehilfskraft\s+(?:rastaurant|restaurant)|restaurantangestellt|chef de rang|commis de salle|barista|barkeeper|(?:impiegat|collaborat)\S*\s+(?:di|della)\s+ristorazione)/i.source + '|' + FRENCH_WAIT_STAFF.source + '|' + SERVICE_STAFF_TITLE.source, 'i'),
    also: /chef\S? de rang|chefs de rang/iu,
  },
  elettricista: {
    title: /\b(elettricist|elektriker|electrician|électricien|electricien|elektromonteur|elektroinstallat)/i,
    also: /(?:betriebs|netz|industrie|gebäude)elektriker|manutentor\S+ elettric/iu,
  },
  psicologo: {
    title: /\b(psicolog|psycholog|psychothérap|psychotherap)/i,
  },
  fisioterapista: {
    title: /\b(fisioterap|physiotherap|physiothérap)/i,
  },
  logopedista: {
    title: /\b(logoped|logopäd|orthophonist|speech therap)/i,
  },
  farmacista: {
    title: /\b(farmacist|apotheker|pharmacien|pharmacist|pharma-?assistent)/i,
  },
  ostetrica: {
    title: /\b(ostetric|hebamme|sage-?femme|midwife)/i,
  },
  'assistente-dentale': {
    title: /\b(dentalassistent|dentalhygien|assistente dentale|igienista dentale|assistante dentaire|dental assistant|dental hygienist|prophylaxeassistent)/i,
    also: /assistant\S{0,3} dentaire|dentalassist/iu,
  },
  'tecnico-radiologia': {
    // "Tecnico/a di radiologia medica" and "Tecnici / tecniche di radiologia"
    // are how EOC actually writes it — the bare literal matched neither.
    title: /(radiologiefach|fachperson mtr|tecnic[oi](?:\/\w+)?(?:\s*\/\s*tecnich[ei])?\s+di\s+radiologia|technicien en radiologie|radiographer|\bmtra\b)/i,
    // Reject physician titles (Radiologe / medico radiologo are MDs, not TRM).
    exclude: /\b(arzt|ärztin|medico|facharzt|oberarzt)\b/i,
  },
  oss: {
    // `operat(ore|rice) socio` required a literal single space, so the two
    // forms EOC/LIS actually publish were both invisible: the gender-inclusive
    // slash ("Operatore/trice socio sanitario/a") and the closed compound
    // ("Operatori Sociosanitari"). Note `socio` stays open-ended, as before,
    // so socio-assistenziale keeps resolving here — consistent with
    // SECTOR_MATCHERS.oss, which already lists `operatore socio assistenz`.
    title: new RegExp(/(\boss\b|operat(?:ore|rice|ori|rici)(?:\/\w+)?\s+socio|socio-?sanitari|sociosanitari|fachfrau gesundheit|fachmann gesundheit|\bfage\b|assistant en soins|aide-?soignant)/i.source + '|' + HEALTHCARE_ASSISTANT_TITLE_ADDITIONS.source, 'i'),
    // «Fachfrau/-mann Gesundheit», which the literal pair above misses.
    also: /fach(?:frau|mann|person)(?:\s*[\/:*_]\s*-?\s*(?:frau|mann))?\s+gesundheit/iu,
  },
  'ottico-optometrista': {
    // No leading `\b` on the DE/FR stems: the role noun is the tail of a
    // compound ("Augenoptiker", "Augenoptikerin"). `ottic[oa]` keeps both
    // boundaries — it is a bare adjective in Italian and needs them.
    title: /(\bottic[oa]\b|optometrist|optiker|opticien)/i,
    // "ottico/ottica" is a common bare adjective in physics/tech titles
    // (fibra ottica, sensore ottico, ottica adattiva) — reject those so the
    // landing only features eyewear-profession ads.
    exclude: /(ottica adattiva|fibra ottic|sensore ottic|microscopio ottic|lettore ottic|cavo ottic|disco ottic|amplificatore ottic|ricercator|postdoc|dottorato|fisica|physics|laser)/i,
  },
  contabile: {
    title: new RegExp(/\b(contabil|buchhalt|comptab|accountant|accounting)/i.source + '|' + ACCOUNTING_TITLE_ADDITIONS.source, 'i'),
  },
  'assistente-sociale': {
    // `assistente sociale` was singular-only and missed the plural/feminine
    // Swiss job-posting forms ("Assistenti Sociali", "Assistente/a
    // Sociale") — `assistent[ei] social[ei]` covers both without letting in
    // unrelated "sociale" adjectives (#5413).
    title: /\b(assistent[ei] social[ei]|sozialarbeit|sozialp[äa]dagog|assistant social|social worker)/i,
  },
  macellaio: {
    title: /\b(macella|metzger|fleischfach|boucher\b|butcher)/i,
    also: /chefmetzger/iu,
  },
  saldatore: {
    // No leading `\b`: DE compounds the role noun ("Aluminiumschweisser").
    title: /(saldator|schweisser|schweißer|soudeur|welder)/i,
  },
  architetto: {
    // `architetto\b` missed the plural/feminine ("architetti", "architetta");
    // `architett[oaie]\b` catches them without letting in "Architettura", the
    // discipline. `architekt(?!ur)` does the same job for DE and additionally
    // covers the inclusive suffixes (ArchitektIn, Architekt:in, Architekt/-in)
    // the old hand-listed group only half-covered.
    title: /\b(architett[oaie]\b|architekt(?!ur)|architecte)/i,
    // The crawler dataset is dominated by IT/solution architects — reject any
    // title with a tech qualifier so featured cards only show building
    // architects. The vocabulary lives in shared/architectTechQualifier.ts
    // because SECTOR_MATCHERS.architetti separates the same two populations
    // with the same words; two hand-kept copies drift apart in silence.
    exclude: ARCHITECT_TECH_QUALIFIER_RE,
  },
};

/**
 * Matchers for the 5 canton-only professions (#3657). Kept separate from
 * PROFESSION_MATCHERS (which backs the TI-only aggregateProfessionJobs used by
 * the Ticino-bespoke landing system) so these ids never leak into that
 * loop — they only ever run inside aggregateProfessionJobsByCanton below.
 */
const CANTON_ONLY_MATCHERS: Record<CantonOnlyProfessionId, ProfessionMatcher> = {
  dietista: {
    title: /\b(dietist|dietolog|nutrizionist|nutritionist|di[ée]t[ée]ticien|dieteticien|ern[äa]hrungsberat|di[äa]tassistent)/i,
  },
  meccanico: {
    title: /(meccanic|m[ée]canicien|mechaniker|mechanic)/i,
    // Reject "mechanical engineer" / "ingegnere meccanico" style titles — those
    // are engineering roles, not the trade-mechanic profession this page targets.
    exclude: /\b(ingegner|engineer|ingenieur|ingénieur)\b/i,
  },
  automazione: {
    title: /(automatiker|automaticien|tecnico (?:di |in )?automazione|technicien en automatisation|automation technician|automatisierungstechniker)/i,
    // Reject software/IT/RPA "automation" roles — this profession targets the
    // industrial trade (Automatiker EFZ), not process/test automation software jobs.
    exclude: /\b(software|informatic|\bit\b|rpa|test automation|devops|cloud)\b/i,
  },
  montatore: {
    title: /(montator|montatric|montagg|monteur|monteuse)/i,
    // Reject compounds already covered by a different profession: electrician
    // ("Elektromonteur" / "monteur électricien") and French "monteur vidéo"
    // (video editor) — not the generic fitter/assembler role this page targets.
    exclude: /(elektromonteur|monteur[\s-]?[ée]lectricien|[ée]lectricien|elettricist|elektriker|vid[ée]o)/i,
  },
  'addetto-pulizie': {
    title: /(addett[oa]\s+(?:alle\s+)?pulizi|pulizi[ae]|cleaner|cleaning operative|reinigungskraft|raumpfleg|geb[äa]udereinig|agent de nettoyage|agent d'entretien|agent de propret[ée])/i,
    also: /reinigungsmitarbeit|mitarbeit\S*(?:\s*\/\s*\S+)?\s+reinigung|(?:unterhalts|fahrzeug|gebäude)reinig/iu,
  },
};

/** Matchers for every profession the per-canton family covers (24 + 5). */
const ALL_PROFESSION_MATCHERS: Record<AnyProfessionId, ProfessionMatcher> = {
  ...PROFESSION_MATCHERS,
  ...CANTON_ONLY_MATCHERS,
};

/** The city family adds professions no canton or Ticino page exists for. */
const CITY_MATCHERS: Record<ProfessionCityId, ProfessionMatcher> = {
  ...ALL_PROFESSION_MATCHERS,
  ...CITY_ONLY_ROLES,
};

// ── Cache + load ─────────────────────────────────────────────────────────────

let _snapshotCache: Record<ProfessionId, ProfessionJobsSnapshot> | null = null;
let _cacheRootDir: string | null = null;

const DAY_MS = 86_400_000;

function loadJobs(rootDir: string): readonly JobRecord[] {
  // Fail closed: an unreadable dataset aborts the build instead of yielding 0 jobs.
  return readJobsArrayStrict<JobRecord>(rootDir, 'profession-aggregate');
}

// Canonical `job.title` only — deliberately excludes `titleByLocale`. This
// match feeds a single job pool shared across every locale's profession
// page, so a mistranslation in any one locale's title must never be able
// to pull an unrelated job in. Every job carries a canonical `job.title`
// (confirmed against the live dataset), so this costs no matching
// coverage. See #4715 (same construct fixed in
// jobSectorLanding.ts::jobMatchesSector).
function jobMatchesProfession(job: JobRecord, m: ProfessionMatcher): boolean {
  return !!job.title && titleMatchesProfession(job.title.normalize('NFC'), m);
}

/** `title` in NFC: some sources send decomposed accents. */
function titleMatchesProfession(title: string, m: ProfessionMatcher): boolean {
  const read = m.ignore ? title.replace(m.ignore, ' ') : title;
  return (m.title.test(read) || !!m.also?.test(title)) && !m.exclude?.test(title);
}

function toFeatured(job: JobRecord, now: number): FeaturedJob | null {
  if (!job.id || !job.title || !job.slug) return null;
  // Keep the aggregate's publication field source-only. Card rendering gets
  // firstSeenAt separately and can apply the synthetic display fallback.
  const postedDate = resolveReportedPostingDate(job, new Date(now)) || '';
  const ts = firstParsableMs(postedDate);
  const daysAgo = ts ? Math.max(0, Math.round((now - ts) / DAY_MS)) : 9999;
  return {
    id: job.id,
    title: job.title,
    titleByLocale: job.titleByLocale ?? {},
    company: job.company ?? '',
    companyKey: job.companyKey ?? null,
    companyDomain: job.companyDomain ?? null,
    city: job.addressLocality ?? '',
    addressLocality: job.addressLocality ?? null,
    location: job.location ?? null,
    canton: job.canton ?? null,
    contract: job.employmentType ?? job.contract ?? null,
    salaryMin: typeof job.salaryMin === 'number' ? job.salaryMin : null,
    salaryMax: typeof job.salaryMax === 'number' ? job.salaryMax : null,
    salarySource: job.salarySource,
    currency: job.currency,
    postingDateSource: job.postingDateSource ?? undefined,
    datePosted: resolveReportedPostingDate(job, new Date(now)),
    postedDate,
    firstSeenAt: job.firstSeenAt,
    daysAgo,
    slug: job.slug,
    slugByLocale: job.slugByLocale ?? {},
    employmentType: job.employmentType ?? null,
    url: job.url ?? null,
  };
}

function employerEvidenceKey(row: Pick<ProfessionEmployerEvidence, 'name' | 'companyKey'>): string {
  return (row.companyKey?.trim() || row.name.trim()).normalize('NFC').toLowerCase();
}

function stableTextCompare(a: string, b: string): number {
  const left = a.normalize('NFC').toLowerCase();
  const right = b.normalize('NFC').toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

function listingIdentity(job: JobRecord): string {
  const id = job.id?.trim();
  if (id) return `id:${id}`;
  const sourceIdentity = job.sourceIdentity?.trim();
  if (sourceIdentity) return `source:${sourceIdentity}`;
  const route = job.url?.trim() || job.sourceUrl?.trim() || job.slug?.trim();
  return route ? `route:${route}` : '';
}

function stableListingCompareKey(job: JobRecord): string {
  return [
    listingIdentity(job),
    job.title ?? '',
    job.companyKey ?? '',
    job.company ?? '',
    job.addressLocality ?? '',
    job.location ?? '',
    job.slug ?? '',
  ].join('\u0000');
}

function summarizeEmployerListings(
  jobs: readonly JobRecord[],
  source: ProfessionEmployerEvidence['source'],
  timestampFor: (job: JobRecord) => number,
): ProfessionEmployerEvidence[] {
  // One employer may have active posts in several municipalities. Keep one
  // display row and take its city from that employer's newest listing with a
  // resolved municipality; an equal/missing publication date breaks ties by
  // municipality name so input order never changes the displayed pair.
  const seenListings = new Set<string>();
  const groups = new Map<string, {
    name: string;
    companyKey: string | null;
    city: string | null;
    cityTimestamp: number;
    count: number;
  }>();

  const orderedJobs = [...jobs].sort((a, b) => {
    const byTimestamp = timestampFor(b) - timestampFor(a);
    return byTimestamp || stableTextCompare(stableListingCompareKey(a), stableListingCompareKey(b));
  });
  for (const job of orderedJobs) {
    const listingKey = listingIdentity(job);
    if (listingKey && seenListings.has(listingKey)) continue;
    if (listingKey) seenListings.add(listingKey);

    const name = job.company?.trim() ?? '';
    if (!name) continue;
    // `resolveJobCanton` files a listing without geography under Ticino. That
    // default is no evidence that the employer hires there.
    if (!resolveKnownJobCanton(job)) continue;
    const companyKey = job.companyKey?.trim() || null;
    const key = (companyKey ?? name).normalize('NFC').toLowerCase();
    const timestamp = timestampFor(job);
    const municipality = resolveJobMunicipality(job);
    const city = municipality?.display ?? null;
    let group = groups.get(key);
    if (!group) {
      group = { name, companyKey, city, cityTimestamp: city ? timestamp : 0, count: 0 };
      groups.set(key, group);
    } else {
      if (stableTextCompare(name, group.name) < 0) group.name = name;
      if (!group.companyKey && companyKey) group.companyKey = companyKey;
      const cityIsBetter = city && (
        !group.city
        || timestamp > group.cityTimestamp
        || (timestamp === group.cityTimestamp && stableTextCompare(city, group.city) < 0)
      );
      if (cityIsBetter) {
        group.city = city;
        group.cityTimestamp = timestamp;
      }
    }
    group.count += 1;
  }

  return [...groups.values()]
    .map(({ name, companyKey, city, count }) => ({ name, companyKey, city, count, source }))
    .sort((a, b) => b.count - a.count || stableTextCompare(a.name, b.name));
}

function isAdjacentDistinctTitle(id: ProfessionId, title: string): boolean {
  if (id !== 'autista') return false;
  return /\b(?:maestr(?:o\/a|o|a)\s+conducente|rull(?:o|ista))\b/iu.test(title.normalize('NFC'));
}

function stableJobCompareKey(job: JobRecord): string {
  return (job.id?.trim() || job.slug?.trim() || job.title?.trim() || '').normalize('NFC').toLowerCase();
}

/** Current evidence wins; recent archive evidence only fills unused slots. */
export function selectProfessionEmployerEvidence(
  active: readonly ProfessionEmployerEvidence[],
  recentlyExpired: readonly ProfessionEmployerEvidence[],
  limit = 5,
): ProfessionEmployerEvidence[] {
  if (limit <= 0) return [];
  const chosen: ProfessionEmployerEvidence[] = [];
  const seenKeys = new Set<string>();
  const seenNames = new Set<string>();
  for (const row of [...active, ...recentlyExpired]) {
    const key = employerEvidenceKey(row);
    const nameKey = row.name.normalize('NFC').toLowerCase();
    if (!key || seenKeys.has(key) || seenNames.has(nameKey)) continue;
    seenKeys.add(key);
    seenNames.add(nameKey);
    chosen.push(row);
    if (chosen.length >= limit) break;
  }
  return chosen;
}

function buildSnapshotForProfession(
  jobs: readonly JobRecord[],
  matcher: ProfessionMatcher,
  now: number,
  includeAllJobs = false,
): ProfessionJobsSnapshot {
  const matches: JobRecord[] = [];
  for (const job of jobs) {
    if (jobMatchesProfession(job, matcher)) matches.push(job);
  }

  // Freshness: count matches posted in the last 30 days. Honest where a
  // quarter-over-quarter delta would lie — the crawlers drop stale postings
  // so the prior period is always near-empty.
  const last30 = now - 30 * DAY_MS;
  let fresh30 = 0;
  for (const job of matches) {
    const ts = firstParsableMs(resolveReportedPostingDate(job, new Date(now)));
    if (ts && ts >= last30 && ts <= now) fresh30++;
  }

  const medianSalary = realSalaryMedianChf(matches);

  const employerCounts = new Map<string, number>();
  for (const job of matches) {
    const name = (job.company ?? '').trim();
    if (!name) continue;
    employerCounts.set(name, (employerCounts.get(name) ?? 0) + 1);
  }
  const topEmployers = [...employerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, count]) => ({ name, count }));
  const employerEvidence = summarizeEmployerListings(matches, 'active', (job) =>
    firstParsableMs(resolveReportedPostingDate(job, new Date(now))),
  );

  // Featured: top 3 — prefer `featured: true`, then freshest postedDate.
  // Sort raw matches first so we can read the `featured` flag without losing it.
  const sortedMatches = [...matches].sort((a, b) => {
    const aAdjacent = matcher === PROFESSION_MATCHERS.autista && isAdjacentDistinctTitle('autista', a.title ?? '');
    const bAdjacent = matcher === PROFESSION_MATCHERS.autista && isAdjacentDistinctTitle('autista', b.title ?? '');
    if (aAdjacent !== bAdjacent) return aAdjacent ? 1 : -1;
    const aFeat = a.featured ? 1 : 0;
    const bFeat = b.featured ? 1 : 0;
    if (aFeat !== bFeat) return bFeat - aFeat;
    const aTs = firstParsableMs(resolveReportedPostingDate(a, new Date(now)));
    const bTs = firstParsableMs(resolveReportedPostingDate(b, new Date(now)));
    return bTs - aTs || stableTextCompare(stableJobCompareKey(a), stableJobCompareKey(b));
  });
  const projectedJobs: FeaturedJob[] = [];
  for (const job of sortedMatches) {
    const f = toFeatured(job, now);
    if (f) projectedJobs.push(f);
    if (!includeAllJobs && projectedJobs.length >= 3) break;
  }
  const featured = projectedJobs.slice(0, 3);

  return {
    liveCount: matches.length,
    fresh30Count: fresh30,
    medianSalaryChf: medianSalary,
    reportedSalary: reportedSalarySummary(matches),
    featured,
    ...(includeAllJobs ? { jobs: projectedJobs } : {}),
    topEmployers,
    employerEvidence,
  };
}

/**
 * Aggregate jobs.json into per-profession snapshots. Cached per `rootDir`.
 * Pass `now` to override the clock (used by tests); defaults to Date.now().
 *
 * Filters to canton=TI before aggregation. The profession landings
 * (`/lavoro-ticino-{profession}/`) are editorially Ticino-themed: section
 * titles say "Chi assume in Ticino" / "Principali datori di lavoro in
 * Ticino" / "Il mestiere in Ticino", and the employer-chip URLs all point
 * at `/cerca-lavoro-ticino/?q=<employer>`. Before this filter, the cathedral
 * dataset expansion (2026-05-10) caused non-TI employers (Luzerner Psychiatrie,
 * Psychiatrie Baselland, Stiftung Bachtelen, …) to surface in the TI section
 * and link to a TI search that returned zero results — visible 2026-05-20 on
 * /lavoro-ticino-educatore/. Filtering at the load boundary keeps content and
 * link target consistent without rewriting every downstream call site.
 */
export function aggregateProfessionJobs(
  rootDir: string,
  now: number = Date.now(),
): Record<ProfessionId, ProfessionJobsSnapshot> {
  if (_snapshotCache && _cacheRootDir === rootDir) return _snapshotCache;

  const allJobs = loadJobs(rootDir);
  const liveInventory = selectLiveListingInventory(allJobs);
  const jobs = liveInventory.filter((job) => resolveJobCanton(job as { canton?: string; location?: string }) === 'TI');
  const out = {} as Record<ProfessionId, ProfessionJobsSnapshot>;
  for (const id of PROFESSION_IDS) {
    out[id] = buildSnapshotForProfession(jobs, PROFESSION_MATCHERS[id], now, true);
  }
  _snapshotCache = out;
  _cacheRootDir = rootDir;
  return out;
}

// ── Recently-expired counts (job floor grace window, #5322) ──────────────────

/** `data/expired-jobs.json`, or `null` when missing or unparseable. */
function readExpiredJobs(rootDir: string): JobRecord[] | null {
  const expiredPath = np.join(rootDir, 'data', 'expired-jobs.json');
  if (!fs.existsSync(expiredPath)) return null;
  try {
    const parsed: unknown = readJsonFile(expiredPath);
    return Array.isArray(parsed) ? (parsed as JobRecord[]) : null;
  } catch (err) {
    console.warn('[profession-aggregate] failed to read expired-jobs.json:', err);
    return null;
  }
}

/**
 * Count, per profession, the TI openings that matched recently but have since
 * expired — the grace half of the legacy TI job floor
 * (`shared/professionJobsFloor.ts`).
 *
 * Reads `data/expired-jobs.json`, the archive every job lands in when it leaves
 * the active set (`scripts/lib/expired-jobs-archive.mjs` stamps `expiredAt` at
 * that moment). That makes it the cheapest honest answer to "was this
 * profession empty, or did the feed just blink?": a crawler that fails one
 * round moves its jobs here rather than deleting them, so they keep counting
 * for `withinDays`.
 *
 * Uses the exact same matcher table and TI predicate as
 * `aggregateProfessionJobs`, so the two halves of the floor are commensurable
 * — an expired job counts if and only if it would have counted while active.
 *
 * Returns `null` — NOT an empty tally — when the archive is missing or
 * unparseable. Those are the states a broken build is in, and callers must be
 * able to tell them apart from a genuine zero: see `meetsJobsFloor`, which
 * fails open on `null` rather than flipping live pages to `noindex` on the
 * strength of a file it could not read.
 */
export function aggregateRecentlyExpiredProfessionCounts(
  rootDir: string,
  withinDays: number,
  now: number = Date.now(),
): Record<ProfessionId, number> | null {
  const recentTi = loadRecentTicinoArchive(rootDir, withinDays, now);
  if (!recentTi) return null;

  const out = {} as Record<ProfessionId, number>;
  for (const id of PROFESSION_IDS) {
    const matcher = PROFESSION_MATCHERS[id];
    let n = 0;
    for (const job of recentTi) {
      if (jobMatchesProfession(job, matcher)) n++;
    }
    out[id] = n;
  }
  return out;
}

function loadRecentTicinoArchive(rootDir: string, withinDays: number, now: number): JobRecord[] | null {
  const rows = readExpiredJobs(rootDir);
  if (!rows) return null;

  const cutoff = now - withinDays * DAY_MS;
  return rows.filter((job) => {
    const ts = Date.parse(job?.expiredAt ?? '');
    if (!Number.isFinite(ts) || ts < cutoff || ts > now) return false;
    return resolveJobCanton(job as { canton?: string; location?: string }) === 'TI';
  });
}

/**
 * Recent expired listing evidence, with the employer and city preserved from
 * the same archived row. Invalid, old and future expiry timestamps are omitted.
 */
export function aggregateRecentTicinoProfessionEmployerEvidence(
  rootDir: string,
  ids: readonly ProfessionId[],
  withinDays: number,
  now: number,
): Partial<Record<ProfessionId, ProfessionEmployerEvidence[]>> {
  const recentTi = loadRecentTicinoArchive(rootDir, withinDays, now) ?? [];
  const out: Partial<Record<ProfessionId, ProfessionEmployerEvidence[]>> = {};
  for (const id of ids) {
    const matching = recentTi.filter((job) => jobMatchesProfession(job, PROFESSION_MATCHERS[id]));
    out[id] = summarizeEmployerListings(matching, 'recently-expired', (job) => Date.parse(job.expiredAt ?? ''));
  }
  return out;
}

/** Names only: archived vacancies are evidence of hiring, never offered as links. */
export function aggregateRecentTicinoProfessionEmployers(
  rootDir: string,
  ids: readonly ProfessionId[],
  withinDays: number,
  now: number,
): Partial<Record<ProfessionId, string[]>> {
  const evidence = aggregateRecentTicinoProfessionEmployerEvidence(rootDir, ids, withinDays, now);
  const out: Partial<Record<ProfessionId, string[]>> = {};
  for (const id of ids) {
    out[id] = [...new Set((evidence[id] ?? []).map(({ name }) => name))];
  }
  return out;
}

// ── Per-canton aggregation (profession × canton landings) ────────────────────

/** Half-canton URL-group collapse: AI/AR -> APPENZELLO, BL/BS -> BASILEA. */
const CANTON_URL_GROUP: Record<string, string> = { AI: 'APPENZELLO', AR: 'APPENZELLO', BL: 'BASILEA', BS: 'BASILEA' };

function jobCantonUrlKey(job: JobRecord): string {
  const code = resolveJobCanton(job as { canton?: string; location?: string });
  if (!code) return '';
  return CANTON_URL_GROUP[code] ?? code;
}

let _cantonSnapshotCache: Record<string, Record<AnyProfessionId, ProfessionJobsSnapshot>> | null = null;
let _cantonCacheRootDir: string | null = null;

/**
 * Aggregate jobs.json into per-(canton, profession) snapshots — the data source
 * for the per-canton profession landings. Unlike aggregateProfessionJobs (which
 * pins to TI and only the 24 Ticino-bespoke professions), this groups every
 * active job by its canton (half-cantons collapse to the URL group) and builds
 * a profession snapshot per canton — for the full ALL_CANTON_PROFESSION_IDS set
 * (24 + the 5 canton-only professions, #3657) — from the REAL jobs in that
 * canton: topEmployers, median salary and live counts are all corpus-derived,
 * so each canton page shows genuine local employers.
 *
 * Returns `Record<cantonUrlKey, Record<AnyProfessionId, snapshot>>`. Cached per rootDir.
 */
export function aggregateProfessionJobsByCanton(
  rootDir: string,
  now: number = Date.now(),
): Record<string, Record<AnyProfessionId, ProfessionJobsSnapshot>> {
  if (_cantonSnapshotCache && _cantonCacheRootDir === rootDir) return _cantonSnapshotCache;

  const allJobs = selectLiveListingInventory(loadJobs(rootDir));
  const byCanton = new Map<string, JobRecord[]>();
  for (const job of allJobs) {
    const key = jobCantonUrlKey(job);
    if (!key) continue;
    const list = byCanton.get(key);
    if (list) list.push(job);
    else byCanton.set(key, [job]);
  }

  const out: Record<string, Record<AnyProfessionId, ProfessionJobsSnapshot>> = {};
  for (const [cantonKey, jobs] of byCanton.entries()) {
    const perProfession = {} as Record<AnyProfessionId, ProfessionJobsSnapshot>;
    for (const id of ALL_CANTON_PROFESSION_IDS) {
      perProfession[id] = buildSnapshotForProfession(jobs, ALL_PROFESSION_MATCHERS[id], now);
    }
    out[cantonKey] = perProfession;
  }

  _cantonSnapshotCache = out;
  _cantonCacheRootDir = rootDir;
  return out;
}

// ── Per-city aggregation (profession × city landings) ────────────────────────

/** Per municipality, then per profession; a pair with no listing is absent. */
export type ProfessionCitySnapshots = Record<string, Partial<Record<ProfessionCityId, ProfessionJobsSnapshot>>>;

interface CityMatches {
  readonly def: ProfessionCityDef;
  readonly byProfession: Map<ProfessionCityId, JobRecord[]>;
}

/**
 * One pass over `jobs`: the municipality of each listing comes from
 * `shared/municipalityResolver.ts`, so a region or a canton never is a city.
 * `cantonTally` counts city-only matches per «canton id», town or not: the
 * canton aggregate does not cover them.
 */
function groupByMunicipality(
  jobs: readonly JobRecord[],
  cantonTally?: Map<string, number>,
): Map<string, CityMatches> {
  const out = new Map<string, CityMatches>();
  for (const job of jobs) {
    const title = job.title?.normalize('NFC');
    if (!title) continue;
    const ids = ALL_PROFESSION_CITY_IDS.filter((id) => titleMatchesProfession(title, CITY_MATCHERS[id]));
    if (ids.length === 0) continue;
    const canton = cantonTally ? jobCantonUrlKey(job) : '';
    if (cantonTally && canton) {
      for (const id of ids) {
        if (isCityOnlyProfessionId(id)) cantonTally.set(`${canton} ${id}`, (cantonTally.get(`${canton} ${id}`) ?? 0) + 1);
      }
    }
    const def = resolveJobMunicipality(job);
    if (!def) continue;
    let city = out.get(def.key);
    if (!city) out.set(def.key, (city = { def, byProfession: new Map() }));
    for (const id of ids) {
      const list = city.byProfession.get(id);
      if (list) list.push(job);
      else city.byProfession.set(id, [job]);
    }
  }
  return out;
}

/**
 * Per-(city, profession) count of the openings that expired in the last
 * `withinDays` — the bridge half of the city floor: a pair that may have been
 * published before the url-first-seen ledger caught up must not vanish.
 *
 * `data/expired-jobs.json` is assembled by every build from the expired slices
 * of all cantons, newest first and capped at 5000 rows, so a recent window is
 * the part the cap never cuts first. `null` when it cannot be read.
 */
export function countRecentlyExpiredProfessionJobsByCity(
  rootDir: string,
  withinDays: number,
  now: number = Date.now(),
): Record<string, Partial<Record<ProfessionCityId, number>>> | null {
  const rows = readExpiredJobs(rootDir);
  if (!rows) return null;
  const cutoff = now - withinDays * DAY_MS;
  const recent = rows.filter((job) => Date.parse(job?.expiredAt ?? '') >= cutoff);

  const out: Record<string, Partial<Record<ProfessionCityId, number>>> = {};
  for (const [key, city] of groupByMunicipality(recent)) {
    out[key] = Object.fromEntries([...city.byProfession].map(([id, list]) => [id, list.length]));
  }
  return out;
}

/**
 * Per-(city, profession) snapshots for the profession × city landings: every
 * municipality with a listing, every profession of the city family.
 * Not cached: one plugin reads it, and the build is short of memory after it.
 */
export function aggregateProfessionJobsByCity(
  rootDir: string,
  now: number = Date.now(),
): ProfessionCitySnapshots {
  const out: ProfessionCitySnapshots = {};
  const cantonTally = new Map<string, number>();
  for (const [key, city] of groupByMunicipality(selectLiveListingInventory(loadJobs(rootDir)), cantonTally)) {
    const perProfession: Partial<Record<ProfessionCityId, ProfessionJobsSnapshot>> = {};
    for (const [id, matches] of city.byProfession) {
      // `includeAllJobs`: the city landing names its real offers
      // (professionCityInsights.ts, #11678); the renderer caps what it shows.
      const outside = matches.filter((job) => jobCantonUrlKey(job) !== city.def.cantonUrlKey).length;
      perProfession[id] = {
        ...buildSnapshotForProfession(matches, CITY_MATCHERS[id], now, true),
        ...(outside > 0 ? { outsideCantonCount: outside } : {}),
        ...(isCityOnlyProfessionId(id) ? { cantonLiveCount: cantonTally.get(`${city.def.cantonUrlKey} ${id}`) ?? 0 } : {}),
      };
    }
    out[key] = perProfession;
  }

  return out;
}

/** Test/CI helper — clear the module-level cache. */
export function _resetProfessionJobsAggregateCache(): void {
  _snapshotCache = null;
  _cacheRootDir = null;
  _cantonSnapshotCache = null;
  _cantonCacheRootDir = null;
}

// ── Job-board URL builder ────────────────────────────────────────────────────

const JOB_BOARD_BASE_PATH: Record<ProfessionLocale, string> = SECTION_LEGACY_TI_ROOT;

/**
 * Build the canonical detail-page URL for a featured job in the target locale.
 * Falls back to the master slug when the locale-specific slug is missing or blank.
 */
export function buildFeaturedJobUrl(job: FeaturedJob, locale: ProfessionLocale): string {
  const slug = activeJobPersistedSlugForLocale(job, locale);
  return `${JOB_BOARD_BASE_PATH[locale]}/${slug}/`;
}

/** Job-board hub URL for the given locale (used by the "view all" CTA). */
export function buildJobBoardUrl(locale: ProfessionLocale): string {
  return `${JOB_BOARD_BASE_PATH[locale]}/`;
}

/** Test-only export — exposes the internal projector for unit tests. */
export { toFeatured as toFeaturedForTest };
