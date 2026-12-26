/**
 * Fiscal pointers shown next to a job's data: whether the old cross-border
 * regime covers it, and the offer comparator prefilled with its salary.
 */
import type { Locale } from '@/services/i18n';
import { buildPath } from '@/services/router';

/**
 * Swiss cantons outside the frontier region of the 2020 Italy–Switzerland
 * agreement, which is Graubünden, Ticino and Valais (art. 2 lett. b).
 */
const OUTSIDE_FRONTIER_CANTONS: ReadonlySet<string> = new Set([
  'AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'FR', 'GE', 'GL', 'JU', 'LU', 'NE',
  'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'UR', 'VD', 'ZG', 'ZH',
]);

export const OLD_REGIME_GUIDE_PATHS: Record<Locale, string> = {
  it: '/guida-frontaliere/nuovo-vs-vecchio-frontaliere-differenze-fiscali/',
  en: '/en/cross-border-guide/new-vs-old-crossborder-worker-tax-differences/',
  de: '/de/grenzgaenger-ratgeber/neuer-vs-alter-grenzgaenger-steuerliche-unterschiede/',
  fr: '/fr/guide-frontalier/nouveau-vs-ancien-frontalier-differences-fiscales/',
};

export function isOutsideOldRegimeCantons(canton: string | undefined): boolean {
  return OUTSIDE_FRONTIER_CANTONS.has(String(canton || '').toUpperCase());
}

/**
 * Comparator link with this job's yearly gross (middle of the band), or null.
 * Ticino only: the comparator computes the net there and nowhere else.
 */
export function jobComparatorHref(job: {
  readonly canton?: string;
  readonly company?: string;
  readonly currency?: string;
  readonly salaryMin?: number;
  readonly salaryMax?: number;
}, locale: Locale): string | null {
  if (String(job.canton || '').toUpperCase() !== 'TI' || job.currency === 'EUR') return null;
  const min = Number(job.salaryMin) || 0;
  const salary = Math.round((min + (Number(job.salaryMax) || min)) / 2);
  // Below this it is an hourly or monthly figure, not a yearly gross.
  if (min < 10_000 || salary < 10_000) return null;
  const params = new URLSearchParams({ salary: String(salary), canton: 'TI' });
  const company = String(job.company || '').trim().slice(0, 120);
  if (company) params.set('company', company);
  return `${buildPath({ activeTab: 'confronti', confrontiSubTab: 'jobs' }, locale)}?${params}`;
}
