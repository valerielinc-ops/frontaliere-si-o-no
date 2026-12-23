import { formatUpdatedDate } from '../shared/humanDate';

export type ComparisonLocale = 'it' | 'en' | 'de' | 'fr';

/** Giorno in cui le fonti dei confronti sono state rilette sulle pagine ufficiali. */
export const SOURCES_CHECKED_AT = '2026-12-23';

export interface ComparisonSource {
  readonly label: string;
  readonly url: string;
}

/** Confronta il percorso italiano sorgente senza prendere anche le pagine figlie. */
export const isComparisonPath = (italianPath: string, target: string): boolean =>
  italianPath.replace(/\/+$/, '') === target;

export const comparisonHeading = (text: string): string => `<h2 class="s-o3IET6">${text}</h2>`;

export const comparisonParagraph = (html: string): string => `<p class="s-F2hp6o">${html}</p>`;

/** Tabella accessibile: didascalia, intestazioni di riga e colonna, scorrimento da tastiera a 320 px. */
export function renderComparisonTable(input: {
  readonly id: string;
  readonly caption: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}): string {
  const { id, caption, columns, rows } = input;
  for (const row of rows) {
    if (row.length !== columns.length) throw new Error(`${id}: riga «${row[0]}» con ${row.length} celle su ${columns.length}`);
  }
  const captionId = `${id}-caption`;
  const head = columns.map((label) => `<th scope="col" class="p-2 align-top">${label}</th>`).join('');
  const body = rows
    .map(([label, ...cells]) =>
      `<tr class="border-t"><th scope="row" class="p-2 align-top">${label}</th>${cells.map((cell) => `<td class="p-2 align-top">${cell}</td>`).join('')}</tr>`)
    .join('');
  return `<div class="my-4 max-w-full overflow-x-auto focus-visible:outline" role="region" tabindex="0" aria-labelledby="${captionId}"><table id="${id}" class="w-full text-left text-sm"><caption id="${captionId}" class="p-2 text-left font-semibold">${caption}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

const SOURCES_LABEL: Record<ComparisonLocale, (date: string) => string> = {
  it: (date) => `Fonti, consultate il ${date}:`,
  en: (date) => `Sources, checked on ${date}:`,
  de: (date) => `Quellen, geprüft am ${date}:`,
  fr: (date) => `Sources, consultées le ${date} :`,
};

export function renderComparisonSources(locale: ComparisonLocale, sources: readonly ComparisonSource[]): string {
  const links = sources.map(({ label, url }) => `<a class="s-OsohZU" href="${url}" rel="noopener">${label}</a>`).join(' · ');
  return `<p class="s-tTvoK-">${SOURCES_LABEL[locale](formatUpdatedDate(SOURCES_CHECKED_AT, locale))} ${links}</p>`;
}
