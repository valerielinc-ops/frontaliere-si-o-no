/**
 * Hand-curated canonical addresses for explicitly recurring public postings.
 * A row is deliberately opt-in: ambiguous and inactive rows keep their fresh
 * crawler slug. The archived 2026 records are the source for every address.
 */
const PREVIOUS_EDITION_SLUGS = {"lis-lugano-istituti-sociali\ncapireparto":{"it":"capireparto-lis-lugano-istituti-sociali-pregassona","en":"department-heads-lis-lugano-istituti-sociali-pregassona","de":"fachbereichsleiter-lis-lugano-istituti-sociali-pregassona","fr":"chapitre-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\ninfermieri":{"it":"infermieri-lis-lugano-istituti-sociali-pregassona","en":"nurses-lis-lugano-istituti-sociali-pregassona","de":"krankenschwestern-lis-lugano-istituti-sociali-pregassona","fr":"infirmieres-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\nassistenti-di-cura":{"it":"assistenti-di-cura","en":"care-assistants-lis-lugano-istituti-sociali-pregassona","de":"pflegehelfer-lis-lugano-istituti-sociali-pregassona","fr":"aides-soignants-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\ncollaboratori-sanitari":{"it":"collaboratori-sanitari-lis-lugano-istituti-sociali-pregassona","en":"health-workers-lis-lugano-istituti-sociali-pregassona","de":"arbeitnehmer-lis-lugano-istituti-sociali-pregassona","fr":"agents-de-sante-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\nfisioterapisti-ergoterapisti":{"it":"fisioterapisti-ergoterapisti-lis-lugano-istituti-sociali-pregassona","en":"physiotherapists-occupational-therapists-lis-lugano-istituti-sociali-pregassona","de":"physiotherapeuten-ergotherapeuten-lis-lugano-istituti-sociali-pregassona","fr":"kinesitherapeutes-ergotherapeutes-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\noperatori-settore-animazione":{"it":"operatori-settore-animazione-lis-lugano-istituti-sociali-pregassona","en":"animation-sector-operators-lis-lugano-istituti-sociali-pregassona","de":"betreiber-im-unterhaltungssektor-lis-lugano-istituti-sociali-pregassona","fr":"operateurs-du-secteur-de-l-animation-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\noperatori-sociosanitari":{"it":"operatori-sociosanitari-lis-lugano-istituti-sociali-pregassona","en":"corporate-operators-lis-lugano-istituti-sociali-pregassona","de":"unternehmen-lis-lugano-istituti-sociali-pregassona","fr":"entreprises-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\ncapisquadra-chef-di-cucina":{"it":"capisquadra-chef-di-cucina-lis-lugano-istituti-sociali-pregassona","en":"team-leaders-kitchen-chef-lis-lugano-istituti-sociali-pregassona","de":"teamleiter-kuchenkoch-lis-lugano-istituti-sociali-pregassona","fr":"chefs-d-equipe-chef-de-cuisine-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\ncuochi":{"it":"cuochi-lis-lugano-istituti-sociali-pregassona","en":"chef-lis-lugano-istituti-sociali-pregassona","de":"koch-lis-lugano-istituti-sociali-pregassona","fr":"chef-de-cuisine-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\neducatori-infanzia":{"it":"educatori-dell-infanzia-lis-lugano-istituti-sociali-pregassona","en":"early-childhood-educators-lis-lugano-istituti-sociali-pregassona","de":"fruhkindliche-padagogen-lis-lugano-istituti-sociali-pregassona","fr":"educateurs-de-la-petite-enfance-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\neducatori-sociali":{"it":"educatori-sociali-lis-lugano-istituti-sociali-pregassona","en":"social-educators-lis-lugano-istituti-sociali-pregassona","de":"sozialpadagogen-lis-lugano-istituti-sociali-pregassona","fr":"educateurs-sociaux-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\noperatori-socioassistenziali-infanzia":{"it":"operatori-socioassistenziali-infanza","en":"operatori-socioassistenziali-infanza-lis-lugano-istituti-sociali-pregassona","de":"operatori-socioassistenziali-infanza-lis-lugano-istituti-sociali-pregassona","fr":"operatori-socioassistenziali-infanza-lis-lugano-istituti-sociali-pregassona"},"lis-lugano-istituti-sociali\naddetti-servizi-alla-casa":{"it":"addetti-servizi-alla-casa","en":"additions-to-the-house-lis-lugano-istituti-sociali-pregassona","de":"erganzungen-zum-haus-lis-lugano-istituti-sociali-pregassona","fr":"ajouts-a-la-maison-lis-lugano-istituti-sociali-pregassona"},"citta-di-lugano\neducatori-infanzia-extrascolastici":{"it":"educatori-trici-dell-infanzia-presso-i-servizi-extrascolastici-della-divisione-socialita-valido-per-l-anno-2026-citta-di","en":"educatori-trici-dell-infanzia-presso-i-servizi-extrascolastici-della-divisione-socialita-valido-per-l-anno-2026-citta-di-lugano-lugano-g7myji","de":"educatori-trici-dell-infanzia-presso-i-servizi-extrascolastici-della-divisione-socialita-valido-per-l-anno-2026-citta-di-lugano-lugano-g7myji","fr":"educatori-trici-dell-infanzia-presso-i-servizi-extrascolastici-della-divisione-socialita-valido-per-l-anno-2026-ville-de-lugano"},"citta-di-lugano\noperatori-pausa-meridiana-si":{"it":"operatori-trici-pausa-meridiana-si-a-tempo-parziale-presso-l-istituto-scolastico-valido-per-l-anno-2026-citta-di-lugano","en":"operatori-trici-pausa-meridiana-si-a-tempo-parziale-presso-l-istituto-scolastico-valido-per-l-anno-2026-city-of-lugano","de":"operatori-trici-pausa-meridiana-si-a-tempo-parziale-presso-l-istituto-scolastico-valido-per-l-anno-2026-stadt-lugano","fr":"operatori-trici-pausa-meridiana-si-a-tempo-parziale-presso-l-istituto-scolastico-valido-per-l-anno-2026-ville-de-lugano"},"citta-di-lugano\nautisti-veicoli-leggeri-speciali":{"it":"autisti-e-veicoli-leggeri-o-speciali-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano","en":"autisti-e-veicoli-leggeri-o-speciali-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-l","de":"autisti-e-veicoli-leggeri-o-speciali-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-l","fr":"autisti-e-veicoli-leggeri-o-speciali-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-l"},"citta-di-lugano\ncassieri":{"it":"cassieri-e-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano","en":"cassieri-e-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","de":"cassieri-e-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","fr":"cassieri-e-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano"},"citta-di-lugano\noperai-generici":{"it":"operai-e-generici-che-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano","en":"operai-e-generici-che-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","de":"operai-e-generici-che-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","fr":"operai-e-generici-che-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano"},"citta-di-lugano\naddetti-pulizia-urbana":{"it":"addetti-e-pulizia-urbana-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano","en":"addetti-e-pulizia-urbana-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","de":"addetti-e-pulizia-urbana-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","fr":"addetti-e-pulizia-urbana-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano"},"citta-di-lugano\ninservienti-refezione-scolastica":{"it":"inservienti-refezione-scolastica-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano","en":"inservienti-refezione-scolastica-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugan","de":"inservienti-refezione-scolastica-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugan","fr":"inservienti-refezione-scolastica-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugan"},"citta-di-lugano\naddetti-pulizie":{"it":"addetti-e-pulizie-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano","en":"addetti-e-pulizie-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","de":"addetti-e-pulizie-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano","fr":"addetti-e-pulizie-presso-l-amministrazione-comunale-concorso-valido-per-l-anno-2026-citta-di-lugano-lugano"}};

export const ANNUAL_RECURRING_JOB_ROUTES = [
  {
    companyKey: 'amministrazione-cantonale-ti',
    role: 'concorso generale collaboratori amministrativi',
    titlePattern: /^concorso generale \d{4} collaboratori\/trici amministrativi\/e\b/i,
    active: true,
    oldSlugs: {
      it: 'concorso-generale-2026-collaboratori-trici-amministrativi-e-addetti-e-al-servizio-accoglienza-addetti-e-agli-assicurati-iii-consulenti-telef-213zbv',
      en: 'general-competition-2026-employees-administrative-staff-reception-staff-insured-persons-iii-telephone-advisors-telephone',
      de: 'allgemeine-konkurrenz-2026-verwaltungshelfer-innen-empfangspersonal-versicherungs-iii-personal-telefonberater-innen',
      fr: 'concours-general-2026-salaries-personnel-administratif-personnel-d-accueil-assures-iii-conseillers-telephoniques',
    },
  },
  ...[
    ['capireparto', 'Capireparto'], ['infermieri', 'Infermieri'],
    ['assistenti-di-cura', 'Assistenti di cura'], ['collaboratori-sanitari', 'Collaboratori sanitari'],
    ['fisioterapisti-ergoterapisti', 'Fisioterapisti / Ergoterapisti'],
    ['operatori-settore-animazione', 'Operatori settore animazione'],
    ['operatori-sociosanitari', 'Operatori Sociosanitari'],
    ['capisquadra-chef-di-cucina', 'Capisquadra - chef di cucina'], ['cuochi', 'Cuochi'],
    ['educatori-infanzia', "Educatori dell'infanzia"], ['educatori-sociali', 'Educatori sociali'],
    ['operatori-socioassistenziali-infanzia', 'Operatori socioassistenziali (infanza)'],
    ['addetti-servizi-alla-casa', 'Addetti servizi alla casa'],
  ].map(([role, sourceTitle]) => ({
    companyKey: 'lis-lugano-istituti-sociali', role, sourceTitle, oldSlugs: PREVIOUS_EDITION_SLUGS[`lis-lugano-istituti-sociali\n${role}`], active: false,
    reason: 'si attiva se la prova riesce, lettura dopo 3 settimane',
  })),
  ...[
    ['educatori-infanzia-extrascolastici', "educatori/trici dell'infanzia presso i Servizi extrascolastici"],
    ['operatori-pausa-meridiana-si', 'operatori/trici pausa meridiana SI'],
    ['autisti-veicoli-leggeri-speciali', 'autisti/e veicoli leggeri o speciali'],
    ['cassieri', 'cassieri/e'], ['operai-generici', 'operai/e generici/che'],
    ['addetti-pulizia-urbana', 'addetti/e pulizia urbana'],
    ['inservienti-refezione-scolastica', 'inservienti refezione scolastica'],
    ['addetti-pulizie', 'addetti/e pulizie'],
  ].map(([role, sourceTitle]) => ({
    companyKey: 'citta-di-lugano', role, sourceTitle, oldSlugs: PREVIOUS_EDITION_SLUGS[`citta-di-lugano\n${role}`], active: false,
    reason: 'si attiva se la prova riesce, lettura dopo 3 settimane',
  })),
];

const LOCALES = ['it', 'en', 'de', 'fr'];
const list = (value) => Array.isArray(value) ? value : [];

/** Apply one unambiguous active row to the supplied in-memory crawler slice. */
export function applyAnnualRecurringJobRoutes(jobs, table = ANNUAL_RECURRING_JOB_ROUTES) {
  if (!Array.isArray(jobs)) return { changed: 0, reason: 'invalid-jobs' };
  let changed = 0;
  for (const row of table) {
    if (!row?.active || !row.oldSlugs) continue;
    const matches = jobs.filter((job) => job?.companyKey === row.companyKey
      && typeof job.title === 'string' && (row.titlePattern ? row.titlePattern.test(job.title)
        : typeof row.sourceTitle === 'string' && job.title.replace(/\b20\d{2}\b/g, '2026') === row.sourceTitle));
    if (matches.length !== 1) continue;
    const job = matches[0];
    const targets = Object.fromEntries(LOCALES
      .filter((locale) => typeof row.oldSlugs[locale] === 'string' && row.oldSlugs[locale])
      .map((locale) => [locale, row.oldSlugs[locale]]));
    if (Object.keys(targets).length === 0) continue;

    // Never claim an address already used by another active advertisement.
    const conflict = jobs.some((other) => other !== job && LOCALES.some((locale) => {
      const target = targets[locale];
      return target && (other.slugByLocale?.[locale] === target
        || list(other.previousSlugsByLocale?.[locale]).includes(target)
        || list(other.previousSlugs).includes(target));
    }));
    if (conflict) continue;

    const nextByLocale = { ...(job.slugByLocale || {}) };
    const nextByLocaleHistory = Object.fromEntries(Object.entries(job.previousSlugsByLocale || {})
      .map(([locale, slugs]) => [locale, [...list(slugs)]]));
    const flat = [...list(job.previousSlugs)];
    let rowChanged = false;
    const targetSlugs = new Set(Object.values(targets));
    const cleanFlat = flat.filter((slug) => !targetSlugs.has(slug));
    if (cleanFlat.length !== flat.length) {
      flat.splice(0, flat.length, ...cleanFlat);
      rowChanged = true;
    }
    for (const [locale, target] of Object.entries(targets)) {
      const current = nextByLocale[locale] || (locale === 'it' ? job.slug : '');
      let history = nextByLocaleHistory[locale] ||= [];
      const cleanHistory = history.filter((slug) => slug !== target);
      if (cleanHistory.length !== history.length) {
        history = nextByLocaleHistory[locale] = cleanHistory;
        rowChanged = true;
      }
      if (current === target || typeof current !== 'string' || !current) continue;
      nextByLocale[locale] = target;
      if (current !== target && !history.includes(current)) history.push(current);
      if (!flat.includes(current)) flat.push(current);
      rowChanged = true;
    }
    if (!rowChanged) continue;

    // Keep the Italian master aligned and remove any accidental target alias,
    // so the canonical route cannot also redirect to itself.
    if (nextByLocale.it) job.slug = nextByLocale.it;
    job.slugByLocale = nextByLocale;
    job.previousSlugsByLocale = nextByLocaleHistory;
    job.previousSlugs = [...new Set(flat)];
    changed += 1;
  }
  return { changed, reason: changed ? 'applied' : 'no-match-or-safe-noop' };
}
