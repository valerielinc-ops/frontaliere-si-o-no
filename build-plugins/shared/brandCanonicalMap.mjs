/**
 * Brand canonical map — runtime data + resolvers, in plain .mjs so BOTH the
 * TypeScript build plugins (via `brandCanonicalMap.ts`, which re-exports these
 * with types) AND raw-node scripts (scripts/build-employer-profiles.mjs, via
 * build-plugins/shared/companyProfileSlug.mjs) share ONE source of truth for
 * the alias→canonical dedup. A .ts module cannot be imported by a node script,
 * so the data lives here and the .ts is a typed thin re-export.
 *
 * See brandCanonicalMap.ts for the full rationale (P5 SERP-cannibalisation
 * dedup, issue #1247). Design rules unchanged: aliases lowercase URL-safe,
 * distinct from their canonical, each alias belongs to exactly one brand.
 */

/** @type {Readonly<Record<string, { canonical: string, aliases: readonly string[] }>>} */
export const BRAND_CANONICAL_MAP = {
  'guess-europe-sagl': {
    canonical: 'guess-europe-sagl',
    aliases: ['guess', 'guess-europe', 'guess-sagl', 'guess-europe-switzerland', 'guess-ticino'],
  },
  'medacta-international-sa': {
    canonical: 'medacta-international-sa',
    aliases: ['medacta', 'medacta-international', 'medacta-sa', 'medacta-italia', 'medacta-rancate'],
  },
  'casale-sa': {
    canonical: 'casale-sa',
    aliases: ['casale', 'casale-lugano', 'casale-chemical', 'casale-group'],
  },
  // Migros umbrella canonical — see brandCanonicalMap.ts header for the full
  // #1247 rationale (migros-ticino is the nationwide crawler key, gruppo-migros
  // a cosmetic variation; both bridge to the `migros` umbrella hub).
  migros: {
    canonical: 'migros',
    aliases: ['migros-ticino', 'gruppo-migros'],
  },
  'soh-solothurner-spitaeler': {
    canonical: 'soh-solothurner-spitaeler',
    aliases: ['solothurner-spitaeler'],
  },
  'hoch-health': { canonical: 'hoch-health', aliases: ['kssg'] },
  paraplegie: { canonical: 'paraplegie', aliases: ['spz'] },
  'spital-thurgau': { canonical: 'spital-thurgau', aliases: ['stgag'] },
  tschuggen: { canonical: 'tschuggen', aliases: ['bewerbermanagement-stellen'] },
  'buergenstock-hotels': { canonical: 'buergenstock-hotels', aliases: ['burgenstock-collection'] },
  gkb: { canonical: 'gkb', aliases: ['gkb-jobservice'] },
  'spital-davos': { canonical: 'spital-davos', aliases: ['bewerbungsmanagement-spital-davos'] },
  kzu: { canonical: 'kzu', aliases: ['kzu-recruiting'] },
  'spital-zollikerberg': {
    canonical: 'spital-zollikerberg',
    aliases: ['diakoniewerk-neumuenster'],
  },
  // Capri Holdings: dal 2026-10-01 Versace è nel gruppo Prada e il crawler
  // legge solo Michael Kors. Il proprietario (2026-10-03) ha scelto il nome
  // del marchio; il vecchio nome visualizzato resta un ponte verso l'hub nuovo,
  // e chi seguiva l'azienda col vecchio nome continua a ricevere gli alert.
  'michael-kors': { canonical: 'michael-kors', aliases: ['capri-holdings-michael-kors-versace'] },
  // Stessa continuità per i follower di un'etichetta che il crawler non emette
  // più (misurato su Firestore il 2026-10-05: alert attivi su queste chiavi,
  // zero job corrispondenti). `usi` veniva da un annuncio pubblicato come
  // «USI»; il crawler oggi scrive «USI – Università della Svizzera italiana».
  // L'Ospedale Malcantonese (Fondazione Giuseppe Rossi) è l'OSCAM di
  // Castelrotto: stesso sito oscam.ch, due crawler storici con due etichette.
  // Zurich Insurance (sede Ticino) è l'etichetta precedente dello stesso
  // crawler `zurich-insurance-sede-ticino`, che oggi scrive «Zurich Insurance».
  'usi-universita-della-svizzera-italiana': {
    canonical: 'usi-universita-della-svizzera-italiana',
    aliases: ['usi'],
  },
  'oscam-ospedale-e-casa-anziani-malcantonese': {
    canonical: 'oscam-ospedale-e-casa-anziani-malcantonese',
    aliases: ['ospedale-malcantonese-oscam-fondazione-giuseppe-rossi'],
  },
  // Archived banca-cler record: a scraped description became the company label.
  // companyKey and the original German job slug both identify Banca Cler.
  'banca-cler': {
    canonical: 'banca-cler',
    aliases: ['dein-neuer-job-erfassen-modellieren-und-verarbeiten-von-strukturierten-sowie-unstrukturierten-daten-durchfuhren-von-ad-hoc-analysen-und-a'],
  },
  'zurich-insurance': { canonical: 'zurich-insurance', aliases: ['zurich-insurance-sede-ticino'] },
  // The same employer read twice: by its own crawler and on Job-Room under the
  // legal name. The Job-Room ads open the employer's own vacancy pages
  // (recruitingapp-2761.umantis.com and jobs.corner.ch, checked 2026-12-28).
  'eoc-ente-ospedaliero-cantonale': {
    canonical: 'eoc-ente-ospedaliero-cantonale',
    aliases: ['ente-ospedaliero-cantonale-eoc'],
  },
  'corner-banca': { canonical: 'corner-banca', aliases: ['corner-banca-sa'] },
  // One crawler, two display names for the same cooperative: about half of the
  // ads carry the legal form. Owner decision 2027-01-01: one employer. The other
  // formats (Coop City, Coop Ristorante, Coop Pronto AG, …) stay on their own.
  coop: { canonical: 'coop', aliases: ['coop-genossenschaft'] },
  // The same case, for every employer whose Job-Room ads open the vacancy site
  // its own crawler reads, or name the same company with its legal form
  // (compared on the job slices of 2026-12-29).
  'yellowshark-ag': { canonical: 'yellowshark-ag', aliases: ['yellowshark'] },
  pemsa: { canonical: 'pemsa', aliases: ['pemsa-sa'] },
  lonza: { canonical: 'lonza', aliases: ['lonza-group', 'lonza-ag'] },
  denner: { canonical: 'denner', aliases: ['denner-ag', 'denner-sa'] },
  'ipersonal-ag': { canonical: 'ipersonal-ag', aliases: ['ipersonal'] },
  'die-schweizerische-post': { canonical: 'die-schweizerische-post', aliases: ['die-schweizerische-post-ag', 'post-ch-ag'] },
  raiffeisen: { canonical: 'raiffeisen', aliases: ['raiffeisen-schweiz'] },
  'equans-switzerland': { canonical: 'equans-switzerland', aliases: ['equans-switzerland-ag'] },
  'pwc-switzerland': { canonical: 'pwc-switzerland', aliases: ['pwc-schweiz'] },
  nestle: { canonical: 'nestle', aliases: ['nestle-sa'] },
  'emil-frey': { canonical: 'emil-frey', aliases: ['emil-frey-schweiz'] },
  implenia: { canonical: 'implenia', aliases: ['implenia-schweiz-ag'] },
  emmi: { canonical: 'emmi', aliases: ['emmi-group'] },
  siegfried: { canonical: 'siegfried', aliases: ['siegfried-ag'] },
  'amag-group': { canonical: 'amag-group', aliases: ['amag-group-ag'] },
  'hirslanden-klinik': { canonical: 'hirslanden-klinik', aliases: ['hirslanden-ag'] },
  'swica-gesundheitsorganisation': { canonical: 'swica-gesundheitsorganisation', aliases: ['swica'] },
  'helvetia-versicherungen': { canonical: 'helvetia-versicherungen', aliases: ['helvetia'] },
  'sunrise-communications-ag': { canonical: 'sunrise-communications-ag', aliases: ['sunrise'] },
  'hopital-du-jura-h-ju': { canonical: 'hopital-du-jura-h-ju', aliases: ['hopital-du-jura'] },
  'hopital-riviera-chablais-hrc': { canonical: 'hopital-riviera-chablais-hrc', aliases: ['hopital-riviera-chablais'] },
  'reseau-hospitalier-neuchatelois-rhne': { canonical: 'reseau-hospitalier-neuchatelois-rhne', aliases: ['reseau-hospitalier-neuchatelois'] },
  'etavis-ag': { canonical: 'etavis-ag', aliases: ['etavis'] },
  'tschuggen-collection': { canonical: 'tschuggen-collection', aliases: ['tschuggen-collection-ag'] },
  bucherer: { canonical: 'bucherer', aliases: ['bucherer-sa'] },
  'honegger-ag': { canonical: 'honegger-ag', aliases: ['honegger-sa'] },
};

/** aliasSlug → canonical slug, built once with the same fail-fast validation. */
const ALIAS_TO_CANONICAL = (() => {
  const map = new Map();
  for (const entry of Object.values(BRAND_CANONICAL_MAP)) {
    for (const alias of entry.aliases) {
      if (alias === entry.canonical) {
        throw new Error(
          `[brandCanonicalMap] Alias "${alias}" equals canonical for brand "${entry.canonical}". ` +
            'Aliases must be distinct from the canonical slug.',
        );
      }
      const existing = map.get(alias);
      if (existing && existing !== entry.canonical) {
        throw new Error(
          `[brandCanonicalMap] Alias "${alias}" is already mapped to canonical "${existing}"; ` +
            `cannot remap to "${entry.canonical}". Each alias must belong to exactly one brand.`,
        );
      }
      map.set(alias, entry.canonical);
    }
  }
  return map;
})();

/**
 * If `slug` is a known alias, return the canonical slug. If it is a canonical
 * primary, return it unchanged. Otherwise return null (unmanaged slug).
 * @param {string} slug
 * @returns {string | null}
 */
export function resolveBrandCanonical(slug) {
  if (!slug) return null;
  if (BRAND_CANONICAL_MAP[slug]) return slug;
  return ALIAS_TO_CANONICAL.get(slug) ?? null;
}

/**
 * True when `slug` is a non-canonical alias that needs a bridge page.
 * @param {string} slug
 * @returns {boolean}
 */
export function isBrandAlias(slug) {
  if (!slug) return false;
  return ALIAS_TO_CANONICAL.has(slug);
}

/** @returns {ReadonlyArray<{ alias: string, canonical: string }>} */
export function listAllBrandAliases() {
  const out = [];
  for (const [alias, canonical] of ALIAS_TO_CANONICAL) out.push({ alias, canonical });
  return out;
}

/** @returns {ReadonlyArray<string>} */
export function listAllBrandCanonicals() {
  return Object.keys(BRAND_CANONICAL_MAP);
}
