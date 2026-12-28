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
 * Give the current edition of each recurring competition its yearly address, in
 * place. Nothing changes when no vacancy or more than one matches, or when the
 * address belongs to another vacancy. Returns how many vacancies changed.
 */
export function applyAnnualRecurringJobRoutes(jobs, table = ANNUAL_RECURRING_JOB_ROUTES) {
  let changed = 0;
  for (const { companyKey, titlePattern, slugs } of table) {
    const editions = jobs.filter((job) => job.companyKey === companyKey && titlePattern.test(job.title || ''));
    if (editions.length !== 1 || isTaken(slugs, editions[0], jobs)) continue;
    const [job] = editions;
    const current = { ...(job.slug ? { it: job.slug } : {}), ...job.slugByLocale };
    const yearly = new Set(Object.values(slugs));
    const byLocale = { ...job.previousSlugsByLocale };
    const replaced = [];
    for (const [locale, slug] of Object.entries(slugs)) {
      const fresh = current[locale];
      if (!fresh) continue;
      if (fresh !== slug) replaced.push(fresh);
      // The address in use never redirects to itself.
      byLocale[locale] = [...new Set([...list(byLocale[locale]), fresh])].filter((alias) => alias !== slug);
      current[locale] = slug;
    }
    if (replaced.length === 0) continue;
    job.slug = current.it || job.slug;
    job.slugByLocale = current;
    job.previousSlugsByLocale = byLocale;
    job.previousSlugs = [...new Set([...list(job.previousSlugs), ...replaced])].filter((alias) => !yearly.has(alias));
    changed += 1;
  }
  return changed;
}
