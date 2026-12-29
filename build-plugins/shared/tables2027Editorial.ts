import { tables2027Notice } from '../../services/fisco/tables2027Notice';
import {
  homepageTax2027Copy,
  s2WithholdingComparison,
} from '../../services/fisco/tables2027Examples';
import type { WithholdingTableLocale } from '../../services/fisco/officialWithholdingTaxTables';
import type { TicinoWithholdingTaxYear } from '../../services/ticinoTariffYear';
import { BUILD_TARIFF_YEAR } from './buildTariffYear';
import { NEW_FRONTIER_TAX_SIM_HREF } from './pillarGuideHrefs';
import { esc } from './seoContentTokens';

const SIMULATION_PATH = NEW_FRONTIER_TAX_SIM_HREF.it.slice(0, -1);

export function tables2027NoticeHtml(locale: WithholdingTableLocale, calculatorYear?: TicinoWithholdingTaxYear): string {
  const notice = tables2027Notice(locale, calculatorYear);
  const transition = notice.transition ? ` ${esc(notice.transition)}` : '';
  return `<p class="text-sm text-body" data-tables-2027-notice>${esc(notice.effective)} <a class="font-semibold text-link underline" href="${notice.href}">${esc(notice.label)}</a>${transition}</p>`;
}

export function homepageTax2027Html(locale: WithholdingTableLocale, calculatorYear = BUILD_TARIFF_YEAR): string {
  const copy = homepageTax2027Copy(locale);
  const notice = tables2027Notice(locale, calculatorYear);
  const transition = notice.transition ? ` ${esc(notice.transition)}` : '';
  return `<section id="hp-tax-2027" class="mx-auto max-w-5xl px-5 py-6" aria-labelledby="hp-tax-2027-title"><h2 id="hp-tax-2027-title" class="font-display text-xl font-bold text-heading">${esc(copy.title)}</h2><p class="mt-3 text-body" data-tables-2027-notice>${esc(notice.effective)} ${esc(copy.example)}${transition}</p><p class="mt-3"><a class="font-semibold text-link underline" href="${notice.href}">${esc(notice.label)}</a> · <a class="font-semibold text-link underline" href="${NEW_FRONTIER_TAX_SIM_HREF[locale]}">${esc(copy.simulation)}</a></p></section>`;
}

function s2WithholdingComparisonHtml(locale: WithholdingTableLocale): string {
  const { title, profile, gross, rows, source } = s2WithholdingComparison(locale);
  const body = rows.map(row =>
    `<tr class="border-t border-edge"><th scope="row" class="p-2 text-left">${esc(row.gross)}</th><td class="p-2 text-center">${esc(row.rate2026)}</td><td class="p-2 text-center">${esc(row.rate2027)}</td></tr>`,
  ).join('');
  return `<section class="space-y-3"><h2>${esc(title)}</h2><p>${esc(profile)}</p><div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr><th scope="col" class="p-2 text-left">${esc(gross)}</th><th scope="col" class="p-2">2026</th><th scope="col" class="p-2">2027</th></tr></thead><tbody>${body}</tbody></table></div><a class="font-semibold text-link underline" href="${esc(source.url)}">${esc(source.label)}</a></section>`;
}

export function fiscalTables2027Editorial(
  italianPath: string,
  locale: WithholdingTableLocale,
): string[] {
  const path = italianPath.replace(/\/+$/, '');
  if (path === '/tasse-e-pensione') return [tables2027NoticeHtml(locale)];
  if (path === SIMULATION_PATH) return [tables2027NoticeHtml(locale), s2WithholdingComparisonHtml(locale)];
  return [];
}
