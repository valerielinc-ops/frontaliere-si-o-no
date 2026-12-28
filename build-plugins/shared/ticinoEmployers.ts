/**
 * «Aziende della Svizzera italiana» in the four languages: the employers with the
 * most open ads in Ticino, how many businesses the canton has, what they pay.
 */
import { activeJobLivenessExclusionReason, selectLiveListingInventory } from '../../scripts/lib/active-job-liveness.mjs';
import { isKnownSwissMunicipalityInCanton, swissCityFromLocationField } from '../../scripts/lib/target-swiss-locations.mjs';
import { buildEmployerProfilePath } from './companyProfileSlug.mjs';
import { cityLabel, groupJobsByEmployerSlug, topBy } from './employerProfileRecords.mjs';
import { escHtml } from './htmlEscape';
import { DIVISION_LABELS, LSE_WAGES, lseSourceUrl, sectorMedians, type LseLocale } from './lseWages';

export const TICINO_EMPLOYERS_PATH = '/vivere-in-ticino/aziende-svizzera-italiana';
const MAX_EMPLOYERS = 30;

const AD_FIELDS = ['id', 'slug', 'title', 'url', 'applyUrl', 'company', 'companyKey', 'location', 'addressLocality', 'datePosted', 'firstSeenAt'] as const;
export type TicinoEmployerAd = Partial<Record<(typeof AD_FIELDS)[number], string>>;

export interface TicinoEmployer {
  readonly slug: string;
  readonly name: string;
  readonly ads: number;
  readonly cities: readonly string[];
}

/** The few fields the ranking reads, so that the caller need not keep the ad; `null` when it is no longer open. */
export function ticinoEmployerAd(job: Record<string, unknown>): TicinoEmployerAd | null {
  if (activeJobLivenessExclusionReason(job) !== null) return null;
  return Object.fromEntries(AD_FIELDS.filter((field) => job[field]).map((field) => [field, String(job[field])]));
}

/** The Ticino place named by the ad; an ad that names only the canton, or a place elsewhere, has none. */
function ticinoPlace(ad: TicinoEmployerAd): string | null {
  const city = swissCityFromLocationField(cityLabel(ad) ?? '', 'TI');
  return isKnownSwissMunicipalityInCanton(city, 'TI', { allowOfficialLocality: true }) ? city : null;
}

/** Employers by open ads, each employer and each vacancy once, as on the employer profiles. */
export function rankTicinoEmployers(ads: readonly TicinoEmployerAd[], limit = MAX_EMPLOYERS): TicinoEmployer[] {
  return [...groupJobsByEmployerSlug(selectLiveListingInventory(ads))]
    .map(([slug, group]) => ({
      slug,
      name: topBy(group, (ad: TicinoEmployerAd) => ad.company, 1)[0].name,
      ads: group.length,
      cities: topBy(group, ticinoPlace, 2).map((city: { name: string }) => city.name),
    }))
    .sort((a, b) => b.ads - a.ads || a.name.localeCompare(b.name, 'it'))
    .slice(0, limit);
}

/** USTAT, Annuario statistico ticinese 2026: businesses of the three sectors by district, 2023. */
const BUSINESSES = {
  year: 2023,
  url: 'https://www3.ti.ch/DFE/DR/USTAT/allegati/volume/tic_2026.pdf',
  districts: [
    ['Lugano', 264 + 2222 + 16911],
    ['Mendrisio', 177 + 1048 + 5764],
    ['Locarno', 192 + 987 + 5460],
    ['Bellinzona', 163 + 637 + 4061],
    ['Riviera', 45 + 179 + 602],
    ['Leventina', 105 + 145 + 527],
    ['Vallemaggia', 74 + 151 + 408],
    ['Blenio', 121 + 98 + 328],
  ],
} as const;
export const TICINO_BUSINESSES = BUSINESSES.districts.reduce((sum, [, count]) => sum + count, 0);

const JOB_BOARD: Record<LseLocale, string> = {
  it: '/cerca-lavoro-ticino/', en: '/en/find-jobs-ticino/', de: '/de/jobs-im-tessin/', fr: '/fr/trouver-emploi-tessin/',
};
const PERMIT_G: Record<LseLocale, string> = {
  it: 'https://www.sem.admin.ch/it/permesso-g-ue-aels-per-frontalieri',
  en: 'https://www.sem.admin.ch/en/g-eu-efta-permit-cross-border-commuters',
  de: 'https://www.sem.admin.ch/de/ausweis-g-eu-efta-grenzgaengerbewilligung',
  fr: 'https://www.sem.admin.ch/fr/permis-g-ue-aele-autorisation-frontaliere',
};

interface Copy {
  readonly ranking: (count: number) => string;
  readonly employer: string;
  readonly ads: string;
  readonly where: string;
  readonly method: string;
  readonly jobBoard: string;
  readonly businesses: string;
  readonly businessesText: (total: string) => string;
  readonly district: string;
  readonly count: string;
  readonly total: string;
  readonly pay: string;
  readonly payText: (year: number) => string;
  readonly sector: string;
  readonly median: string;
  readonly limited: string;
  readonly apply: string;
  readonly applyText: string;
  readonly permit: string;
  readonly source: string;
}

const COPY: Record<LseLocale, Copy> = {
  it: {
    ranking: (count) => `I ${count} datori di lavoro con più annunci aperti in Ticino`,
    employer: 'Datore', ads: 'Annunci aperti', where: 'Dove',
    method: 'Contiamo gli annunci aperti con sede di lavoro in Ticino, ognuno una volta sola, e rifacciamo il conto a ogni aggiornamento del sito. Il numero dice quante posizioni sono pubblicate, non quante persone vengono assunte. Le agenzie di collocamento compaiono con il loro nome quando l’annuncio non dice per chi cercano.',
    jobBoard: 'Tutti gli annunci in Ticino',
    businesses: 'Quante aziende ci sono in Ticino',
    businessesText: (total) => `In Ticino ci sono ${total} aziende (dato ${BUSINESSES.year}, agricoltura compresa). Quasi la metà è nel distretto di Lugano.`,
    district: 'Distretto', count: 'Aziende', total: 'Ticino',
    pay: 'Quanto pagano, settore per settore',
    payText: (year) => `Stipendio lordo mediano al mese in Ticino nel ${year}, a tempo pieno e con la tredicesima compresa: metà dei posti è pagata di più, metà di meno.`,
    sector: 'Settore', median: 'Mediana al mese', limited: 'Il dato tra parentesi si basa su pochi casi.',
    apply: 'Come candidarsi',
    applyText: 'Apri il datore dalla tabella: trovi i suoi annunci e, in ogni annuncio, il collegamento per candidarti. Chi ha la cittadinanza UE o AELS può lavorare come frontaliere per un datore di qualunque cantone: non esiste una zona di confine da rispettare. Il permesso G vale cinque anni con un contratto a tempo indeterminato o di oltre un anno, altrimenti quanto il contratto.',
    permit: 'Segreteria di Stato della migrazione, permesso G UE/AELS',
    source: 'Fonte',
  },
  en: {
    ranking: (count) => `The ${count} employers with the most open job ads in Ticino`,
    employer: 'Employer', ads: 'Open ads', where: 'Where',
    method: 'We count the open ads for jobs based in Ticino, each one once, and count again at every update of the site. The figure says how many positions are advertised, not how many people are hired. Staffing agencies appear under their own name when the ad does not say who they are hiring for.',
    jobBoard: 'All job ads in Ticino',
    businesses: 'How many companies there are in Ticino',
    businessesText: (total) => `Ticino has ${total} businesses (${BUSINESSES.year} figure, farms included). Almost half are in the district of Lugano.`,
    district: 'District', count: 'Businesses', total: 'Ticino',
    pay: 'What they pay, sector by sector',
    payText: (year) => `Median gross monthly pay in Ticino in ${year}, full time and with the 13th salary included: half of the jobs pay more, half pay less.`,
    sector: 'Sector', median: 'Median per month', limited: 'A figure in brackets rests on few cases.',
    apply: 'How to apply',
    applyText: 'Open an employer from the table: you will find its ads and, in each ad, the link to apply. EU and EFTA citizens can work as cross-border commuters for an employer in any canton: there is no border zone to respect. The G permit is valid for five years with an open-ended contract or one longer than a year, otherwise for as long as the contract.',
    permit: 'State Secretariat for Migration, G EU/EFTA permit',
    source: 'Source',
  },
  de: {
    ranking: (count) => `Die ${count} Arbeitgeber mit den meisten offenen Stellen im Tessin`,
    employer: 'Arbeitgeber', ads: 'Offene Stellen', where: 'Wo',
    method: 'Wir zählen die offenen Inserate mit Arbeitsort im Tessin, jedes nur einmal, und zählen bei jeder Aktualisierung der Website neu. Die Zahl sagt, wie viele Stellen ausgeschrieben sind, nicht wie viele Personen eingestellt werden. Personalvermittler stehen unter ihrem eigenen Namen, wenn das Inserat den Arbeitgeber nicht nennt.',
    jobBoard: 'Alle Stellen im Tessin',
    businesses: 'Wie viele Unternehmen es im Tessin gibt',
    businessesText: (total) => `Im Tessin gibt es ${total} Betriebe (Stand ${BUSINESSES.year}, Landwirtschaft eingeschlossen). Fast die Hälfte liegt im Bezirk Lugano.`,
    district: 'Bezirk', count: 'Betriebe', total: 'Tessin',
    pay: 'Was sie zahlen, Branche für Branche',
    payText: (year) => `Mittlerer Bruttolohn (Median) pro Monat im Tessin ${year}, Vollzeit und mit 13. Monatslohn: Die Hälfte der Stellen ist besser bezahlt, die Hälfte schlechter.`,
    sector: 'Branche', median: 'Median pro Monat', limited: 'Der Wert in Klammern beruht auf wenigen Fällen.',
    apply: 'So bewerben Sie sich',
    applyText: 'Öffnen Sie einen Arbeitgeber in der Tabelle: Dort finden Sie seine Inserate und in jedem Inserat den Link zur Bewerbung. Wer die Staatsangehörigkeit eines EU- oder EFTA-Landes hat, kann als Grenzgänger für Arbeitgeber in jedem Kanton arbeiten: Eine Grenzzone gibt es nicht mehr. Der Ausweis G gilt fünf Jahre bei einem unbefristeten Vertrag oder einem von mehr als einem Jahr, sonst so lange wie der Vertrag.',
    permit: 'Staatssekretariat für Migration, Ausweis G EU/EFTA',
    source: 'Quelle',
  },
  fr: {
    ranking: (count) => `Les ${count} employeurs avec le plus d’offres ouvertes au Tessin`,
    employer: 'Employeur', ads: 'Offres ouvertes', where: 'Où',
    method: 'Nous comptons les offres ouvertes dont le lieu de travail est au Tessin, chacune une seule fois, et refaisons le compte à chaque mise à jour du site. Le chiffre indique combien de postes sont publiés, pas combien de personnes sont engagées. Les agences de placement figurent sous leur propre nom quand l’annonce ne dit pas pour qui elles recrutent.',
    jobBoard: 'Toutes les offres au Tessin',
    businesses: 'Combien d’entreprises compte le Tessin',
    businessesText: (total) => `Le Tessin compte ${total} entreprises (chiffre ${BUSINESSES.year}, agriculture comprise). Près de la moitié se trouvent dans le district de Lugano.`,
    district: 'District', count: 'Entreprises', total: 'Tessin',
    pay: 'Combien elles paient, secteur par secteur',
    payText: (year) => `Salaire brut médian par mois au Tessin en ${year}, à plein temps et 13e salaire compris : la moitié des postes est mieux payée, l’autre moitié moins bien.`,
    sector: 'Secteur', median: 'Médiane par mois', limited: 'Le chiffre entre parenthèses repose sur peu de cas.',
    apply: 'Comment postuler',
    applyText: 'Ouvrez un employeur depuis le tableau : vous y trouvez ses offres et, dans chaque offre, le lien pour postuler. Les ressortissants de l’UE ou de l’AELE peuvent travailler comme frontaliers pour un employeur de n’importe quel canton : il n’y a plus de zone frontière à respecter. Le permis G est valable cinq ans avec un contrat à durée indéterminée ou de plus d’un an, sinon aussi longtemps que le contrat.',
    permit: 'Secrétariat d’État aux migrations, permis G UE/AELE',
    source: 'Source',
  },
};

const NUMBER_LOCALE: Record<LseLocale, string> = { it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' };

function table(head: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const cell = (tag: string, value: string, index: number, scope: string) => (
    `<${tag} class="py-2 pr-4 align-top ${index === 1 ? 'text-right tabular-nums' : 'text-left'}"${scope}>${value}</${tag}>`
  );
  return `<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr>${
    head.map((label, index) => cell('th', label, index, ' scope="col"')).join('')}</tr></thead><tbody>${
    rows.map((row) => `<tr class="border-t border-edge">${
      row.map((value, index) => (index === 0 ? cell('th', value, index, ' scope="row"') : cell('td', value, index, ''))).join('')}</tr>`).join('')
  }</tbody></table></div>`;
}

export function renderTicinoEmployers(
  employers: readonly TicinoEmployer[],
  locale: LseLocale,
  profileSlugs: ReadonlySet<string>,
): string[] {
  const t = COPY[locale];
  const number = (value: number) => value.toLocaleString(NUMBER_LOCALE[locale]);
  const link = (href: string, label: string) => `<a class="underline" href="${href}">${label}</a>`;
  const outside = (href: string, label: string) => `<a class="underline" href="${href}" rel="noopener">${label}</a>`;
  const colon = locale === 'fr' ? ' : ' : ': ';
  const h2 = (text: string) => `<h2 class="s-o3IET6">${text}</h2>`;
  const pay = sectorMedians('ticino');
  return [
    ...(employers.length > 0 ? [
      h2(t.ranking(employers.length)),
      table([t.employer, t.ads, t.where], employers.map((employer) => [
        profileSlugs.has(employer.slug)
          ? link(buildEmployerProfilePath(locale, employer.slug), escHtml(employer.name))
          : escHtml(employer.name),
        number(employer.ads),
        escHtml(employer.cities.join(', ')),
      ])),
      `<p>${t.method} ${link(JOB_BOARD[locale], t.jobBoard)}.</p>`,
    ] : []),
    h2(t.businesses),
    `<p>${t.businessesText(number(TICINO_BUSINESSES))} ${t.source}${colon}${outside(BUSINESSES.url, 'USTAT, Annuario statistico ticinese 2026')}.</p>`,
    table([t.district, t.count], [
      ...BUSINESSES.districts.map(([district, count]) => [district, number(count)]),
      [t.total, number(TICINO_BUSINESSES)],
    ]),
    h2(t.pay),
    `<p>${t.payText(LSE_WAGES.year)} ${t.source}${colon}${outside(lseSourceUrl(locale).sectors, { it: 'UST', en: 'FSO', de: 'BFS', fr: 'OFS' }[locale])}.</p>`,
    table([t.sector, t.median], pay.map(([code, cell]) => [
      DIVISION_LABELS[code][locale],
      cell.limited ? `(${number(cell.chf)} CHF)` : `${number(cell.chf)} CHF`,
    ])),
    ...(pay.some(([, cell]) => cell.limited) ? [`<p>${t.limited}</p>`] : []),
    h2(t.apply),
    `<p>${t.applyText} ${t.source}${colon}${outside(PERMIT_G[locale], t.permit)}.</p>`,
  ];
}
