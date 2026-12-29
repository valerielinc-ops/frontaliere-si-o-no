/**
 * What a sector hub can say about itself today, computed from its own listing.
 *
 * Every Italian sector page used to state "published by hospitals, care homes,
 * schools and cooperatives", logistics and IT included. The sentence now names
 * the employers that really published in that sector, with the number of ads,
 * the towns and the date of the newest one.
 */
import { formatLatestPostingSentence, latestReportedPostingDay, showsLaterUndatedDay } from './latestPostingDate';

type EvidenceLocale = 'it' | 'en' | 'de' | 'fr';

interface EvidenceJob {
  readonly company?: string;
  readonly location?: string;
  readonly addressLocality?: string;
}

export interface SectorHubEvidence {
  /** Ads in the listing the page belongs to. */
  readonly jobCount: number;
  /** Distinct employers behind those ads. */
  readonly employerCount: number;
  /** The employers with most ads, best first (at most three). */
  readonly topEmployers: ReadonlyArray<{ readonly name: string; readonly count: number }>;
  /** The most frequent towns, best first (at most five). */
  readonly topCities: readonly string[];
  /** Newest employer-reported publication day (YYYY-MM-DD), or null. */
  readonly latestDay: string | null;
  /** A card shows a later day than `latestDay` (a job without a stated date). */
  readonly newerUndated?: boolean;
  /** Apprenticeships only: the year most dated ads start in (`apprenticeshipStartYear`). */
  readonly startYear?: number;
}

/** Case-insensitive ranking that keeps the most common spelling; ties are alphabetical, never input-ordered. */
function rank(values: ReadonlyArray<string | undefined>): Array<{ name: string; count: number }> {
  const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const value of values) {
    const name = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const group = groups.get(key) ?? { count: 0, spellings: new Map<string, number>() };
    group.count += 1;
    group.spellings.set(name, (group.spellings.get(name) ?? 0) + 1);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({
      name: [...group.spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'it'))[0][0],
      count: group.count,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'it'));
}

export function sectorHubEvidence(jobs: ReadonlyArray<EvidenceJob>): SectorHubEvidence {
  const employers = rank(jobs.map((job) => job.company));
  const latestDay = latestReportedPostingDay(jobs);
  return {
    jobCount: jobs.length,
    employerCount: employers.length,
    topEmployers: employers.slice(0, 3),
    topCities: rank(jobs.map((job) => job.addressLocality || job.location)).slice(0, 5).map((city) => city.name),
    latestDay,
    ...(showsLaterUndatedDay(jobs, latestDay) ? { newerUndated: true } : {}),
  };
}

/** Fewer dated ads than this say nothing about a whole hub. */
const MIN_DATED_ADS = 3;

/**
 * Year in which the advertised apprenticeships start, read from the titles
 * («AFC 2027», «dal 30 agosto 2027 al 29 agosto 2030»: the first year is the
 * start). A Swiss apprenticeship is advertised up to a year ahead, so the
 * calendar year would be wrong from autumn to December. Returns undefined
 * unless more than half of the dated ads agree: the page then shows no year.
 */
export function apprenticeshipStartYear(
  jobs: ReadonlyArray<{ readonly title?: string }>,
  currentYear: number,
): number | undefined {
  const years = new Map<number, number>();
  let dated = 0;
  for (const job of jobs) {
    const year = Number(/(?<!\d)20\d\d(?!\d)/.exec(String(job.title ?? ''))?.[0]);
    // An ad for a past start is stale; a year far ahead is a typo or a code.
    if (!(year >= currentYear && year <= currentYear + 2)) continue;
    dated += 1;
    years.set(year, (years.get(year) ?? 0) + 1);
  }
  if (dated < MIN_DATED_ADS) return undefined;
  return [...years].find(([, count]) => count * 2 > dated)?.[0];
}

function joinNames(names: readonly string[], conjunction: string): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ${conjunction} ${names[names.length - 1]}`;
}

/** One or two sentences, plain text. With no ads it says so instead of naming anyone. */
export function sectorEvidenceSentence(evidence: SectorHubEvidence, locale: EvidenceLocale): string {
  const { jobCount, employerCount, topEmployers, latestDay, newerUndated } = evidence;
  if (jobCount === 0) {
    return {
      it: 'Oggi non ci sono annunci attivi.',
      en: 'There are no active ads today.',
      de: 'Heute gibt es keine aktiven Inserate.',
      fr: "Aucune annonce active aujourd'hui.",
    }[locale];
  }
  const conjunction = { it: 'e', en: 'and', de: 'und', fr: 'et' }[locale];
  const all = employerCount <= topEmployers.length;
  const names = joinNames(
    topEmployers.map(({ name, count }) => (count > 1 && employerCount > 1 ? `${name} (${count})` : name)),
    conjunction,
  );
  const latest = latestDay ? ` ${formatLatestPostingSentence(latestDay, locale, newerUndated)}.` : '';
  const one = jobCount === 1;
  if (locale === 'it') {
    const ads = one ? 'Oggi contiene un annuncio attivo' : `Oggi contiene ${jobCount} annunci attivi`;
    const by = !names ? '' : all ? `, ${one ? 'pubblicato' : 'pubblicati'} da ${names}` : ` di ${employerCount} datori di lavoro: i più presenti sono ${names}`;
    return `${ads}${by}.${latest}`;
  }
  if (locale === 'en') {
    const ads = one ? 'It lists one active ad today' : `It lists ${jobCount} active ads today`;
    const by = !names ? '' : all ? `, published by ${names}` : ` from ${employerCount} employers: the most present are ${names}`;
    return `${ads}${by}.${latest}`;
  }
  if (locale === 'de') {
    const ads = one ? 'Heute enthält sie ein aktives Inserat' : `Heute enthält sie ${jobCount} aktive Inserate`;
    const by = !names ? '' : all ? `, publiziert von ${names}` : ` von ${employerCount} Arbeitgebern: Am häufigsten vertreten sind ${names}`;
    return `${ads}${by}.${latest}`;
  }
  const ads = one ? "Elle contient aujourd'hui une annonce active" : `Elle contient aujourd'hui ${jobCount} annonces actives`;
  const by = !names ? '' : all ? `, ${one ? 'publiée' : 'publiées'} par ${names}` : ` de ${employerCount} employeurs : les plus présents sont ${names}`;
  return `${ads}${by}.${latest}`;
}
