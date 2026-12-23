/**
 * Links and figures of the llms.txt family, filled in at generation time from
 * the sources the pages use. Hand-written copies went stale without a signal:
 * on 23 December 2026, 62 of the 200 page links in the translated files
 * answered 404, and the Swiss unemployment rate was a year old.
 */
import { hasTicinoTariffCode, ticinoTariffRate } from '../../services/withholdingTariffTi.ts';

const BASE_URL = 'https://frontaliereticino.ch';
const LOCALES = ['en', 'de', 'fr'];

/**
 * A page named by its Italian path, in any file of the family:
 * `{{page:/calcola-stipendio/}}` prints a link, `{{url:/calcola-stipendio/}}`
 * the bare address, for a link that has its own text.
 */
const PAGE_MARKER_RX = /\{\{(page|url):(\/[^}\s]*)\}\}/g;

/** Italian paths the given texts link to. */
export function linkedPages(contents) {
  return new Set(contents.flatMap((content) => [...content.matchAll(PAGE_MARKER_RX)].map((match) => match[2])));
}

/**
 * Italian path → its published versions, read from the hreflang alternates of
 * the sitemaps: only pages the build emits and wants indexed are in there.
 * @param {Iterable<string>} sitemaps contents of the sitemap files, the final ones last
 * @param {Set<string>} wanted Italian paths to look up, out of 300,000 URLs
 * @returns {Map<string, Record<string, string>>}
 */
export function publishedPages(sitemaps, wanted) {
  const pages = new Map();
  for (const xml of sitemaps) {
    for (const [entry] of xml.matchAll(/<url>[\s\S]*?<\/url>/g)) {
      const loc = entry.match(/<loc>([^<]+)<\/loc>/)?.[1];
      if (!loc?.startsWith(BASE_URL)) continue;
      const path = loc.slice(BASE_URL.length) || '/';
      if (!wanted.has(path)) continue;
      const versions = { it: path };
      for (const [, locale, href] of entry.matchAll(/hreflang="([a-z]{2})"\s+href="([^"]+)"/g)) {
        if (LOCALES.includes(locale) && href.startsWith(BASE_URL)) versions[locale] = href.slice(BASE_URL.length);
      }
      pages.set(path, versions);
    }
  }
  return pages;
}

/**
 * Replace the page markers with the address in the language of the file. A line
 * whose page is not published in that language is left out: a missing tool is
 * better than a dead link.
 * @returns {{ content: string; missing: string[] }}
 */
export function resolvePageLinks(content, locale, pages) {
  const missing = [];
  const lines = content.split('\n').filter((line) => {
    const absent = [...line.matchAll(PAGE_MARKER_RX)].map((match) => match[2]).filter((path) => !pages.get(path)?.[locale]);
    missing.push(...absent);
    return absent.length === 0;
  });
  return {
    content: lines.join('\n').replace(PAGE_MARKER_RX, (_marker, form, path) => {
      const target = pages.get(path)[locale];
      return form === 'url' ? `${BASE_URL}${target}` : `[${target}](${BASE_URL}${target})`;
    }),
    missing,
  };
}

const UNEMPLOYMENT = {
  it: (rate, period) => `${rate}% (${period}, SECO)`,
  en: (rate, period) => `${rate}% (${period}, SECO)`,
  de: (rate, period) => `${rate} % (${period}, SECO)`,
  fr: (rate, period) => `${rate} % (${period}, SECO)`,
};

/** Registered unemployment in Switzerland with its month; lines without data are left out. */
export function replaceUnemploymentEvidence(content, snapshot, locale = 'en') {
  const valid = Number.isFinite(snapshot?.rate) && /^\d{4}-\d{2}$/.test(snapshot?.period ?? '');
  if (!valid) return content.split('\n').filter((line) => !line.includes('{{CH_UNEMPLOYMENT}}')).join('\n');
  const rate = snapshot.rate.toLocaleString(locale === 'en' ? 'en-GB' : `${locale}-CH`, { minimumFractionDigits: 1 });
  return content.replaceAll('{{CH_UNEMPLOYMENT}}', UNEMPLOYMENT[locale](rate, snapshot.period));
}

const SAMPLE_GROSS_CHF = [50_000, 60_000, 80_000, 100_000, 120_000, 150_000];
const TARIFF_COLUMNS = ['A0', 'B0', 'C0', 'R0', 'S0', 'T0'];

const TARIFF_YEARS = [2027, 2026];

/** Official Ticino tariff rows for a few gross salaries, from the data the calculator uses. */
export function withholdingRateTable(currentYear) {
  const year = TARIFF_YEARS.find((candidate) => candidate <= currentYear && hasTicinoTariffCode('A0', candidate))
    ?? TARIFF_YEARS.at(-1);
  const rows = SAMPLE_GROSS_CHF.map((gross) => {
    const rates = TARIFF_COLUMNS.map((code) => `${(ticinoTariffRate(code, gross, year) * 100).toFixed(2)}%`);
    return `| ${gross.toLocaleString('en-US')} | ${rates.join(' | ')} |`;
  });
  return [
    `| Gross annual CHF (${year}) | ${TARIFF_COLUMNS.join(' | ')} |`,
    `|---|${TARIFF_COLUMNS.map(() => '---').join('|')}|`,
    ...rows,
  ].join('\n');
}

export const WITHHOLDING_TABLE_MARKER = '{{TI_WITHHOLDING_RATES}}';
