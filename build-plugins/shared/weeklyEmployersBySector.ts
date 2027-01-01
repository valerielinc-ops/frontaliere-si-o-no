import { SECTOR_HUB_DISPLAY, buildSectorHubPath, jobMatchesSector, type SectorHubKey } from '../jobSectorLanding';
import { escHtml } from './htmlEscape';

/** The sectors shown on the Ticino page, in reading order. One with too few employers is left out below. */
const SECTORS = [
  'industria', 'edilizia', 'trasporti', 'farmaceutica', 'impiegati', 'stage',
  'operai', 'giardinieri', 'apprendistato', 'idraulici', 'commercio',
] as const satisfies readonly SectorHubKey[];
/** A sector with fewer employers than this is left out: it would not be a list. */
const MIN_EMPLOYERS = 3;
const MAX_EMPLOYERS = 8;

type Locale = 'it' | 'en' | 'de' | 'fr';
type SectorJob = Parameters<typeof jobMatchesSector>[0] & {
  company?: string;
  companyKey?: string;
  companyLogoKey?: string;
};

export interface SectorEmployers {
  sector: SectorHubKey;
  employersCount: number;
  employers: Array<{ employer: string; employerKey: string; active: number }>;
}

/** Employers with an active vacancy in each sector, most vacancies first. */
export function employersBySector(
  jobs: readonly SectorJob[],
  locale: Locale,
  employerKeyOf: (job: SectorJob) => string,
): SectorEmployers[] {
  return SECTORS.flatMap((sector) => {
    const byKey = new Map<string, SectorEmployers['employers'][number]>();
    for (const job of jobs) {
      const employer = String(job.company || '').trim();
      if (!employer || !jobMatchesSector(job, sector, locale)) continue;
      const key = employerKeyOf(job);
      const row = byKey.get(key);
      if (row) row.active += 1;
      else byKey.set(key, { employer, employerKey: job.companyKey || key, active: 1 });
    }
    if (byKey.size < MIN_EMPLOYERS) return [];
    const employers = [...byKey.values()]
      .sort((a, b) => b.active - a.active || a.employer.localeCompare(b.employer, 'it'))
      .slice(0, MAX_EMPLOYERS);
    return [{ sector, employersCount: byKey.size, employers }];
  });
}

const COPY: Record<Locale, { heading: string; count: (n: number) => string; all: (sector: string) => string }> = {
  it: {
    heading: 'Chi assume in Ticino, settore per settore',
    count: (n) => `${n} datori con annunci aperti in questo settore.`,
    all: (sector) => `Tutti gli annunci: ${sector}`,
  },
  en: {
    heading: 'Who is hiring in Ticino, sector by sector',
    count: (n) => `${n} employers with open ads in this sector.`,
    all: (sector) => `All ads: ${sector}`,
  },
  de: {
    heading: 'Wer im Tessin einstellt, nach Branche',
    count: (n) => `${n} Arbeitgeber mit offenen Stellen in dieser Branche.`,
    all: (sector) => `Alle Stellen: ${sector}`,
  },
  fr: {
    heading: 'Qui recrute au Tessin, secteur par secteur',
    count: (n) => `${n} employeurs avec des offres ouvertes dans ce secteur.`,
    all: (sector) => `Toutes les offres : ${sector}`,
  },
};

export function renderEmployersBySector(
  sectors: readonly SectorEmployers[],
  opts: {
    locale: Locale;
    headingStyle: string;
    employerHref: (employerKey: string, employer: string) => string;
    jobsCountLabel: (n: number) => string;
  },
): string {
  if (sectors.length === 0) return '';
  const copy = COPY[opts.locale];
  const blocks = sectors.map(({ sector, employersCount, employers }) => {
    const name = SECTOR_HUB_DISPLAY[opts.locale][sector];
    const rows = employers.map(({ employer, employerKey, active }) => (
      `<li><a class="s-QTUjw9" href="${escHtml(opts.employerHref(employerKey, employer))}">${escHtml(employer)}</a> — ${escHtml(opts.jobsCountLabel(active))}</li>`
    )).join('');
    return `<h3 class="text-lg font-bold text-heading mt-4 mb-1">${escHtml(name)}</h3>
    <p class="s-R4vH2z">${escHtml(copy.count(employersCount))}</p>
    <ul class="s-1K12ix">${rows}</ul>
    <p class="s-R4vH2z"><a class="s-QTUjw9" href="${escHtml(buildSectorHubPath(opts.locale, sector))}">${escHtml(copy.all(name))}</a></p>`;
  }).join('\n    ');
  return `<section class="s-KZc0LQ" aria-labelledby="employersBySector">
    <h2 id="employersBySector" style="${opts.headingStyle}">${escHtml(copy.heading)}</h2>
    ${blocks}
  </section>`;
}
