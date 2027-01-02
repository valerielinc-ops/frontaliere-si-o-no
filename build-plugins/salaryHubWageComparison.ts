import { comparisonHeading, comparisonParagraph, renderComparisonTable } from './comparisons/comparisonTable';
import { buildSalaryStatsPath, SALARY_STATS_CANTON_SLUGS } from './salaryStatsData';
import { escHtml } from './shared/htmlEscape';
import { DIVISION_LABELS, LSE_WAGES, sectorMedians, type LseLocale } from './shared/lseWages';

interface SectorWage {
  code: string;
  annual: number;
  limited: boolean;
}

const TICINO_SECTORS: readonly SectorWage[] = sectorMedians('ticino').map(([code, cell]) => ({
  code,
  annual: cell.chf * 12,
  limited: cell.limited,
}));

export function nearestSectorWages(gross: number, sectors: readonly SectorWage[] = TICINO_SECTORS) {
  const ordered = [...sectors].sort((a, b) =>
    Math.abs(a.annual - gross) - Math.abs(b.annual - gross) || a.code.localeCompare(b.code, 'en'),
  );

  return {
    nearest: ordered.slice(0, 3),
    exact: ordered.find(({ annual }) => annual === gross),
    lower: ordered.find(({ annual }) => annual < gross),
    upper: ordered.find(({ annual }) => annual > gross),
  };
}

const COPY = {
  it: {
    title: 'Quali settori si avvicinano a questa cifra?',
    caption: 'Stipendi lordi annui in Ticino',
    columns: ['Settore', 'Mediana', 'Differenza dal lordo simulato'],
    source: (year: number) => `Fonte: UST, rilevazione della struttura dei salari ${year}. Mediane mensili a tempo pieno, tredicesima inclusa, moltiplicate per dodici. I dati riguardano interi settori.`,
    limited: 'Attendibilità limitata per le cifre tra parentesi.',
    link: 'Tutti i dati sugli stipendi in Ticino',
    between: (low: string, high: string) => `Il lordo simulato è tra la mediana di «${low}» e quella di «${high}».`,
    below: (name: string) => `Il lordo simulato è sotto la mediana più bassa tra i settori riportati, quella di «${name}».`,
    above: (name: string) => `Il lordo simulato è sopra la mediana più alta tra i settori riportati, quella di «${name}».`,
    exact: (name: string) => `Il lordo simulato coincide con la mediana di «${name}».`,
    benchmarks: (ch: string, ti: string) => `Rispetto alla mediana svizzera (${ch}) e a quella ticinese (${ti}), il lordo simulato è rispettivamente `,
    relative: (delta: number, amount: string) => delta === 0 ? 'uguale' : `${amount} ${delta < 0 ? 'sotto' : 'sopra'}`,
    and: ' e ',
  },
  en: {
    title: 'Which industries pay close to this amount?',
    caption: 'Annual gross pay in Ticino',
    columns: ['Industry', 'Median', 'Difference from simulated gross pay'],
    source: (year: number) => `Source: Swiss Federal Statistical Office, Earnings Structure Survey ${year}. Full-time monthly medians include the 13th salary and are multiplied by twelve. The figures cover whole industries.`,
    limited: 'Figures in brackets have limited statistical reliability.',
    link: 'See all Ticino pay figures',
    between: (low: string, high: string) => `The simulated gross pay falls between the medians for “${low}” and “${high}”.`,
    below: (name: string) => `The simulated gross pay is below the lowest industry median shown, for “${name}”.`,
    above: (name: string) => `The simulated gross pay is above the highest industry median shown, for “${name}”.`,
    exact: (name: string) => `The simulated gross pay matches the median for “${name}”.`,
    benchmarks: (ch: string, ti: string) => `Compared with the Swiss median (${ch}) and the Ticino median (${ti}), the simulated gross pay is respectively `,
    relative: (delta: number, amount: string) => delta === 0 ? 'the same' : `${amount} ${delta < 0 ? 'lower' : 'higher'}`,
    and: ' and ',
  },
  de: {
    title: 'In welchen Branchen liegt der Lohn nahe an diesem Betrag?',
    caption: 'Bruttojahreslöhne im Tessin',
    columns: ['Branche', 'Median', 'Abstand zum berechneten Bruttolohn'],
    source: (year: number) => `Quelle: BFS, Lohnstrukturerhebung ${year}. Die Monatsmediane gelten für Vollzeit, enthalten den 13. Monatslohn und werden mit zwölf multipliziert. Die Zahlen gelten für ganze Branchen.`,
    limited: 'Zahlen in Klammern sind statistisch eingeschränkt zuverlässig.',
    link: 'Alle Lohnzahlen für das Tessin',
    between: (low: string, high: string) => `Der berechnete Bruttolohn liegt zwischen den Medianen für «${low}» und «${high}».`,
    below: (name: string) => `Der berechnete Bruttolohn liegt unter dem tiefsten gezeigten Branchenmedian für «${name}».`,
    above: (name: string) => `Der berechnete Bruttolohn liegt über dem höchsten gezeigten Branchenmedian für «${name}».`,
    exact: (name: string) => `Der berechnete Bruttolohn entspricht dem Median für «${name}».`,
    benchmarks: (ch: string, ti: string) => `Verglichen mit dem Schweizer Median (${ch}) und dem Tessiner Median (${ti}) ist der berechnete Bruttolohn `,
    relative: (delta: number, amount: string) => delta === 0 ? 'gleich hoch' : `um ${amount} ${delta < 0 ? 'tiefer' : 'höher'}`,
    and: ' beziehungsweise ',
  },
  fr: {
    title: 'Dans quels secteurs les salaires se rapprochent-ils de ce montant ?',
    caption: 'Salaires bruts annuels au Tessin',
    columns: ['Secteur', 'Médiane', 'Écart avec le brut simulé'],
    source: (year: number) => `Source : OFS, enquête sur la structure des salaires ${year}. Les médianes mensuelles à plein temps incluent le treizième salaire et sont multipliées par douze. Les chiffres portent sur des secteurs entiers.`,
    limited: 'Les chiffres entre parenthèses ont une fiabilité statistique limitée.',
    link: 'Tous les chiffres des salaires au Tessin',
    between: (low: string, high: string) => `Le brut simulé se situe entre les médianes des secteurs « ${low} » et « ${high} ».`,
    below: (name: string) => `Le brut simulé est inférieur à la médiane sectorielle la plus basse présentée, celle du secteur « ${name} ».`,
    above: (name: string) => `Le brut simulé dépasse la médiane sectorielle la plus haute présentée, celle du secteur « ${name} ».`,
    exact: (name: string) => `Le brut simulé correspond à la médiane du secteur « ${name} ».`,
    benchmarks: (ch: string, ti: string) => `Par rapport aux médianes suisse (${ch}) et tessinoise (${ti}), le brut simulé est respectivement `,
    relative: (delta: number, amount: string) => delta === 0 ? 'identique' : `${delta < 0 ? 'inférieur' : 'supérieur'} de ${amount}`,
    and: ' et ',
  },
} satisfies Record<LseLocale, object>;

export function renderSalaryHubWageComparison(gross: number, locale: LseLocale): string {
  const copy = COPY[locale];
  const { nearest, exact, lower, upper } = nearestSectorWages(gross);
  const label = ({ code }: SectorWage) => DIVISION_LABELS[code][locale];
  const format = new Intl.NumberFormat({ it: 'it-CH', en: 'en-GB', de: 'de-CH', fr: 'fr-CH' }[locale]);
  const chf = (amount: number) => `${format.format(amount)} CHF`;
  const position = exact ? copy.exact(label(exact))
    : lower && upper ? copy.between(label(lower), label(upper))
    : lower ? copy.above(label(lower))
    : upper ? copy.below(label(upper)) : '';
  const swiss = LSE_WAGES.regions.switzerland.total * 12;
  const ticino = LSE_WAGES.regions.ticino.total * 12;
  const relative = (median: number) => copy.relative(gross - median, chf(Math.abs(gross - median)));
  const path = buildSalaryStatsPath(locale, SALARY_STATS_CANTON_SLUGS.TI[locale]);

  return [
    comparisonHeading(escHtml(copy.title)),
    renderComparisonTable({
      id: 'salary-hub-sector-wages',
      caption: escHtml(copy.caption),
      columns: copy.columns.map(escHtml),
      rows: nearest.map((sector) => {
        const delta = sector.annual - gross;
        const median = chf(sector.annual);
        const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
        return [
          escHtml(label(sector)),
          escHtml(sector.limited ? `(${median})` : median),
          escHtml(`${sign}${chf(Math.abs(delta))}`),
        ];
      }),
    }),
    comparisonParagraph(escHtml(`${position} ${copy.benchmarks(chf(swiss), chf(ticino))}${relative(swiss)}${copy.and}${relative(ticino)}.`)),
    comparisonParagraph(escHtml([
      copy.source(LSE_WAGES.year),
      nearest.some(({ limited }) => limited) ? copy.limited : '',
    ].filter(Boolean).join(' '))),
    comparisonParagraph(`<a class="text-accent underline" href="${escHtml(path)}">${escHtml(copy.link)}</a>`),
  ].join('\n');
}
