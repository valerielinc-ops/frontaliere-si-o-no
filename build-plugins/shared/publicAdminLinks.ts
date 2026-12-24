/**
 * Links from the canton and employer pages to the canton «public administration»
 * page. Empty unless the page exists, so nothing else changes on those pages.
 */

import { COMPANY_ROUTE_PREFIX, type CantonLocale } from './cantonSection';
import { PUBLIC_ADMIN_COPY, publicAdminCantonPhrase } from './publicAdminCopy';
import { buildPublicAdminPath } from './publicAdminPaths';
import type { PublicAdminCanton } from './publicAdminCantons';
import { escHtml } from './htmlEscape';

/** Last segment of an employer page: `azienda-{slug}` and its siblings. */
export function companyHubSegment(locale: CantonLocale, hubSlug: string): string {
  return `${COMPANY_ROUTE_PREFIX[locale]}-${hubSlug}`;
}

function anchor(data: PublicAdminCanton, locale: CantonLocale, className: string): string {
  const text = PUBLIC_ADMIN_COPY[locale].linkText(publicAdminCantonPhrase(locale, data.canton), data.total);
  return `<a class="${className}" data-public-admin-link href="${buildPublicAdminPath(locale, data.canton)}">${escHtml(text)}</a>`;
}

export function publicAdminCantonLink(
  plan: ReadonlyMap<string, PublicAdminCanton>,
  locale: CantonLocale,
  canton: string,
  className: string,
): string {
  const data = plan.get(canton);
  return data?.hasPage ? anchor(data, locale, className) : '';
}

/** Only from the employers the canton page lists. */
export function publicAdminEmployerLink(
  plan: ReadonlyMap<string, PublicAdminCanton>,
  locale: CantonLocale,
  canton: string,
  hubSlug: string,
): string {
  const data = plan.get(canton);
  if (!data?.hasPage || !data.employers.some((e) => e.hubSlug === hubSlug)) return '';
  return `<p class="company-hub-more">${anchor(data, locale, 'company-hub-secondary-action')}</p>`;
}
