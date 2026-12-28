import fs from 'node:fs';
import path from 'node:path';

import { listSliceFilePaths } from './crawler-slice-files.mjs';
import { addPreviousSlugForLocale } from './dedicated-crawler-common.mjs';
import { moveActiveLocaleSlug, removePreviousSlugRoutes } from './slug-history-journal.mjs';

/**
 * Competitions an employer reopens every year keep one address. The new edition
 * takes the address of the previous one, the one readers and search engines
 * know, and its own fresh address becomes an alias that redirects to it.
 *
 * A row is added by hand, with the addresses of the archived edition.
 */
export const ANNUAL_RECURRING_JOB_ROUTES = [
  {
    companyKey: 'amministrazione-cantonale-ti',
    titlePattern: /^concorso generale \d{4} collaboratori\/trici amministrativi\/e\b/i,
    slugs: {
      it: 'concorso-generale-2026-collaboratori-trici-amministrativi-e-addetti-e-al-servizio-accoglienza-addetti-e-agli-assicurati-iii-consulenti-telef-213zbv',
      en: 'general-competition-2026-employees-administrative-staff-reception-staff-insured-persons-iii-telephone-advisors-telephone',
      de: 'allgemeine-konkurrenz-2026-verwaltungshelfer-innen-empfangspersonal-versicherungs-iii-personal-telefonberater-innen',
      fr: 'concours-general-2026-salaries-personnel-administratif-personnel-d-accueil-assures-iii-conseillers-telephoniques',
    },
  },
];

const list = (value) => (Array.isArray(value) ? value : []);

/** Whether another vacancy of the slice serves or redirects one of these addresses. */
function isTaken(slugs, job, jobs) {
  return jobs.some((other) => other !== job && Object.entries(slugs).some(([locale, slug]) => (
    other.slug === slug
    || other.slugByLocale?.[locale] === slug
    || list(other.previousSlugsByLocale?.[locale]).includes(slug)
    || list(other.previousSlugs).includes(slug)
  )));
}

/**
 * Whether the slice of another crawler names one of these addresses, live or
 * redirected. It reads the text of every other slice, so ask only when an
 * address is about to move. A slice that cannot be read counts as an owner.
 */
export function slugsNamedByOtherSlices(slicesDir, crawlerKey, slugs) {
  const own = path.join(slicesDir, `${crawlerKey}.json`);
  const quoted = slugs.map((slug) => JSON.stringify(slug));
  return listSliceFilePaths(slicesDir).some((file) => {
    if (file === own) return false;
    try {
      const text = fs.readFileSync(file, 'utf8');
      return quoted.some((slug) => text.includes(slug));
    } catch {
      return true;
    }
  });
}

/**
 * Give the current edition of each recurring competition its yearly address, in
 * place. Nothing changes when no vacancy or more than one matches, or when the
 * address belongs to another vacancy, of this slice or, as `takenElsewhere`
 * reports, of another crawler. Returns how many vacancies changed.
 */
export function applyAnnualRecurringJobRoutes(jobs, { takenElsewhere, table = ANNUAL_RECURRING_JOB_ROUTES }) {
  let changed = 0;
  for (const { companyKey, titlePattern, slugs } of table) {
    const editions = jobs.filter((job) => job.companyKey === companyKey && titlePattern.test(job.title || ''));
    if (editions.length !== 1) continue;
    const [job] = editions;
    const moves = Object.entries(slugs)
      .filter(([locale, slug]) => job.slugByLocale?.[locale] && job.slugByLocale[locale] !== slug);
    if (moves.length === 0) continue;
    if (isTaken(slugs, job, jobs) || takenElsewhere(Object.values(slugs))) {
      console.warn(`  ⚠️ Yearly address not applied, another vacancy uses it: ${slugs.it}`);
      continue;
    }
    for (const [locale, slug] of moves) {
      addPreviousSlugForLocale(job, locale, job.slugByLocale[locale], undefined, 'applyAnnualRecurringJobRoutes');
      moveActiveLocaleSlug(job, locale, slug, {
        source: 'applyAnnualRecurringJobRoutes', reason: 'a yearly competition keeps one address',
      });
    }
    // The address in use never redirects to itself.
    removePreviousSlugRoutes(job, Object.values(slugs), {
      source: 'applyAnnualRecurringJobRoutes', reason: 'the yearly address is live again',
    });
    changed += 1;
  }
  return changed;
}
