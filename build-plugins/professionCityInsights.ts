/**
 * professionCityInsights.ts — the page-specific blocks of the profession × city
 * landings (`/lavoro-{city}-{role}/` + en/de/fr), issue #11678.
 *
 * Perché esiste. La pagina è una cella di una griglia (una professione in una
 * città) e senza questi blocchi tutto ciò che la distingue dalle sorelle è
 * NUMERICO: la maschera n. 1 di `scripts/lib/informationGain.mjs` riduce ogni
 * cifra a `#`, e i nomi dei datori stavano solo in pillole sotto i 25
 * caratteri di `MIN_SEGMENT_CHARS`.
 *
 * Cosa aggiunge, tutto letto dal corpus di annunci del build e niente scritto
 * a mano (stesso movimento di `shared/nearestMunicipalityComparison.ts`):
 *
 *   1. `renderProfessionCityOffers` — le offerte di QUESTA coppia, l'unico
 *      contenuto che per costruzione nessuna sorella ha. Vengono prima di ogni
 *      testo. Righe compatte e non `renderJobCardHtml`: con la scheda condivisa
 *      il markup pesa venti volte il testo e l'intera famiglia finisce sotto
 *      la soglia di `audit:text-html-ratio`;
 *   2. `renderProfessionCityInsights` — la stessa professione nelle altre città
 *      della famiglia e le altre professioni con offerte nella stessa città, in
 *      ordine di offerte attive.
 *
 * Un dato che l'annuncio non ha non si scrive e non si sostituisce: la data è
 * solo quella di pubblicazione dichiarata (mai `firstSeenAt`), lo stipendio
 * solo quello riportato dalla fonte.
 *
 * Le frasi sono testo semplice dentro un solo elemento: l'auditor spezza il
 * testo ai confini dei tag, quindi un nome dentro un `<a>` in mezzo alla frase
 * la frantumerebbe in pezzi sotto la soglia. I link stanno in un elenco a
 * parte, e puntano solo a coppie sopra il floor, cioè a pagine vere e mai a un
 * bridge `noindex`.
 *
 * Fail-closed: una parte senza dati non viene emessa, e senza nessuna parte il
 * blocco è la stringa vuota — un titolo «altre città» senza città sarebbe una
 * promessa che la pagina non mantiene, e conterebbe come prosa template.
 *
 * Ordinamenti deterministici (pareggi rotti sulla chiave): il blocco emette
 * link interni, e un ordine instabile rimescolerebbe il grafo dei link a ogni
 * build.
 */
import type { CityHubKey } from './cityJobsHub';
import type { FeaturedJob, ProfessionJobsSnapshot } from './professionJobsAggregate';
import { PROFESSION_IDS, type ProfessionId, type ProfessionLocale } from './professionLandingsData';
import { PROFESSION_CITY_DEFS, buildProfessionCityPath } from './professionCityData';
import { professionCityName, professionCityRoleInSentence, professionCityRoleName } from './professionCityNames';
import { localizedContract, titleCaseLocalityIfLowercase } from './shared/jobCardHtml';
import { buildCanonicalJobDetailPath } from './shared/jobDetailPath';
import { renderPostedDateTime } from './shared/jobPostedDate';
import { sanitizeJobTitleForDisplay, stripLiteralMarkdown } from './shared/stripLiteralMarkdown';
import { isReportedAnnualChfSalary } from './shared/realSalaryMedian';
import { infeedAdListItemHtml } from './lib/adSlotHtml';
import { isInfeedAdExperimentActiveFromEnv, shouldSuppressManualInfeedAd } from '../services/adExperiment';
import { activeJobPersistedSlugForLocale } from '../scripts/lib/active-job-route-slug.mjs';
import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
import { localizedJobDisplayTitle } from '../scripts/lib/job-title-identity.mjs';

/** Offers listed per page; the link below them opens every offer. */
export const MAX_OFFER_ROWS = 30;
/**
 * In-feed ads of a list longer than INFEED_AD_ABOVE_ROWS: after the 3rd, 12th
 * and 21st row. Wider than `shouldPlaceInfeedAd` because these rows are compact.
 */
const INFEED_AD_ABOVE_ROWS = 4;
const INFEED_AD_ROWS = [3, 12, 21] as const;
/** Other professions named per page. */
export const MAX_OTHER_PROFESSIONS = 8;

export type ProfessionCitySnapshots = Partial<Record<CityHubKey, Partial<Record<ProfessionId, ProfessionJobsSnapshot>>>>;

interface InsightsCopy {
  relatedHeading: string;
  otherCities: (role: string, list: string) => string;
  otherProfessions: (city: string, list: string) => string;
  and: string;
}

const COPY: Record<ProfessionLocale, InsightsCopy> = {
  it: {
    relatedHeading: 'Altre città, altre professioni',
    otherCities: (r, list) => `Offerte attive per ${r} nelle altre città: ${list}.`,
    otherProfessions: (c, list) => `Altre professioni con offerte attive a ${c}: ${list}.`,
    and: ' e ',
  },
  en: {
    relatedHeading: 'Other cities, other professions',
    otherCities: (r, list) => `Active ${r} openings in the other cities: ${list}.`,
    otherProfessions: (c, list) => `Other professions with active openings in ${c}: ${list}.`,
    and: ' and ',
  },
  de: {
    relatedHeading: 'Andere Städte, andere Berufe',
    otherCities: (r, list) => `Aktive Stellen als ${r} in den anderen Städten: ${list}.`,
    otherProfessions: (c, list) => `Weitere Berufe mit aktiven Stellen in ${c}: ${list}.`,
    and: ' und ',
  },
  fr: {
    relatedHeading: 'Autres villes, autres professions',
    otherCities: (r, list) => `Offres actives pour ${r} dans les autres villes : ${list}.`,
    otherProfessions: (c, list) => `Autres professions avec des offres actives à ${c} : ${list}.`,
    and: ' et ',
  },
};

export const PROFESSION_CITY_INSIGHTS_COPY = COPY;

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const clean = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim();

const fold = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function joinNames(names: readonly string[], and: string): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')}${and}${names[names.length - 1]}`;
}

/**
 * The offers to show, in the given order. The same role reposted by the same
 * employer in the same place (agencies do this) appears once.
 */
export function distinctOffers(
  jobs: readonly FeaturedJob[],
  locale: ProfessionLocale,
  max: number = MAX_OFFER_ROWS,
): FeaturedJob[] {
  const out: FeaturedJob[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    const title = clean(job.titleByLocale?.[locale] || job.title);
    if (!title) continue;
    const key = fold([title, clean(job.company), clean(job.addressLocality || job.location || job.city)].join('|'));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(job);
    if (out.length >= max) break;
  }
  return out;
}

/** A contract the row can name; anything else would read as «Altro». */
function contractLabel(raw: string | null, locale: ProfessionLocale): string {
  let key = clean(raw).toLowerCase().replace(/[_ ]+/g, '-');
  if (key === 'intern') key = 'internship';
  return ['full-time', 'part-time', 'temporary', 'internship'].includes(key) ? localizedContract(key, locale) : '';
}

/** Annual CHF range, only when the source reported it. */
function salaryLabel(job: FeaturedJob): string {
  const range = { salaryMin: job.salaryMin, salaryMax: job.salaryMax, salarySource: job.salarySource, currency: job.currency };
  if (!isReportedAnnualChfSalary(range)) return '';
  return `CHF ${Math.round(range.salaryMin / 1000)}k – ${Math.round(range.salaryMax / 1000)}k`;
}

function offerRow(job: FeaturedJob, locale: ProfessionLocale): string {
  const href = buildCanonicalJobDetailPath(
    locale,
    { canton: job.canton ?? undefined, location: job.location ?? job.addressLocality ?? undefined },
    activeJobPersistedSlugForLocale(job, locale),
  );
  const title = sanitizeJobTitleForDisplay(clean(localizedJobDisplayTitle(job, locale)));
  // Employer publication date only: never `firstSeenAt`, never the crawl date.
  const published = resolveReportedPostingDate(job);
  const meta = [
    esc(stripLiteralMarkdown(clean(job.company))),
    esc(titleCaseLocalityIfLowercase(stripLiteralMarkdown(clean(job.addressLocality || job.location || job.city)))),
    esc(contractLabel(job.contract, locale)),
    published ? renderPostedDateTime(published, locale, { sentence: true }) : '',
    salaryLabel(job),
  ].filter(Boolean).join(' · ');
  return `<li class="border-b border-edge"><a class="block py-3" href="${esc(href)}"><span class="block font-semibold text-heading">${esc(title)}</span><span class="block text-sm text-muted">${meta}</span></a></li>`;
}

/**
 * The offers of one (city, profession) pair, with the in-feed ads of a long
 * list: never after the last row, and suppressed on the same canton surfaces as
 * every other job list.
 */
export function renderProfessionCityOffers(
  locale: ProfessionLocale,
  jobs: readonly FeaturedJob[],
  canton: string,
): string {
  const rows = distinctOffers(jobs, locale).map((job) => offerRow(job, locale));
  if (rows.length === 0) return '';
  const adsAllowed = rows.length > INFEED_AD_ABOVE_ROWS
    && !shouldSuppressManualInfeedAd(canton, { active: isInfeedAdExperimentActiveFromEnv(process.env) });
  const positions = adsAllowed ? INFEED_AD_ROWS.filter((row) => row < rows.length) : [];
  // Last position first, so the earlier ones keep their row index.
  for (const row of [...positions].reverse()) rows.splice(row, 0, infeedAdListItemHtml());
  return `<section data-profession-city-offers="1" class="mt-4"><ul role="list" class="list-none p-0 m-0">${rows.join('')}</ul></section>`;
}

interface Ranked {
  key: string;
  name: string;
  href: string;
  count: number;
}

const byCountThenKey = (a: Ranked, b: Ranked): number => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function renderRankedLinks(rows: readonly Ranked[]): string {
  return `<ul class="flex flex-wrap gap-2 my-2">${rows
    .map((r) => `<li><a href="${esc(r.href)}" class="inline-block rounded-full bg-surface-alt px-3 py-1 text-sm text-accent hover:underline">${esc(r.name)} <span class="text-subtle">(${r.count})</span></a></li>`)
    .join('')}</ul>`;
}

export function renderProfessionCityInsights(opts: {
  locale: ProfessionLocale;
  cityKey: CityHubKey;
  id: ProfessionId;
  /** Every (city, profession) snapshot of the build: the two peer axes. */
  byCity?: ProfessionCitySnapshots;
  /** Job floor a pair needs to be linked (the emitter's MIN_JOBS). */
  minJobs: number;
}): string {
  const { locale, cityKey, id, byCity, minJobs } = opts;
  if (!byCity) return '';
  const c = COPY[locale];
  const def = PROFESSION_CITY_DEFS.find((d) => d.key === cityKey);
  const cityDisplay = professionCityName(locale, cityKey, def?.display ?? cityKey);
  const related: string[] = [];

  const otherCities: Ranked[] = PROFESSION_CITY_DEFS.flatMap((d) => {
    if (d.key === cityKey) return [];
    const n = byCity[d.key]?.[id]?.liveCount ?? 0;
    if (n < minJobs) return [];
    return [{ key: d.key, name: professionCityName(locale, d.key, d.display), href: buildProfessionCityPath(locale, d.key, id), count: n }];
  }).sort(byCountThenKey);
  if (otherCities.length > 0) {
    const list = joinNames(otherCities.map((r) => `${r.name} (${r.count})`), c.and);
    related.push(`<p class="mt-2 text-sm text-body">${esc(c.otherCities(professionCityRoleInSentence(locale, id), list))}</p>
${renderRankedLinks(otherCities)}`);
  }

  const cityProfessions = byCity[cityKey] ?? {};
  const otherProfessions: Ranked[] = PROFESSION_IDS.flatMap((other) => {
    if (other === id) return [];
    const n = cityProfessions[other]?.liveCount ?? 0;
    if (n < minJobs) return [];
    return [{ key: other, name: professionCityRoleName(locale, other), href: buildProfessionCityPath(locale, cityKey, other), count: n }];
  }).sort(byCountThenKey).slice(0, MAX_OTHER_PROFESSIONS);
  if (otherProfessions.length > 0) {
    const list = joinNames(otherProfessions.map((r) => `${r.name} (${r.count})`), c.and);
    related.push(`<p class="mt-2 text-sm text-body">${esc(c.otherProfessions(cityDisplay, list))}</p>
${renderRankedLinks(otherProfessions)}`);
  }

  if (related.length === 0) return '';
  return `<section data-profession-city-insights="1" class="mt-6 rounded-md border border-edge bg-surface p-5">
<h2 class="text-xl font-bold text-heading">${esc(c.relatedHeading)}</h2>
${related.join('\n')}
</section>`;
}
