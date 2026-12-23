/**
 * Recognises a profession × city landing by the SHAPE of its address:
 * `/lavoro-{city}-{role}/`, `/en/jobs-…`, `/de/arbeit-…`, `/fr/travail-…`.
 *
 * The family covers every Swiss municipality, so nothing that runs in a browser
 * may carry the list of cities: the role slugs below are the only data. Plain
 * ESM because the router bundle and the plain-`node` audits both read it.
 *
 * The shape also matches the canton family (`/lavoro-{canton}-{role}/`) and the
 * legacy Ticino one: callers that must tell them apart check those first.
 */

/**
 * Role slugs per locale, same ids and order as ALL_CANTON_PROFESSION_IDS
 * (build-plugins/professionLandingsData.ts);
 * tests/profession-city-routes.test.ts keeps the two equal.
 * @type {Readonly<Record<'it'|'en'|'de'|'fr', readonly string[]>>}
 */
export const PROFESSION_CITY_ROLE_SLUGS = Object.freeze({
  it: ['infermiere', 'operaio', 'impiegato', 'ingegnere', 'educatore', 'autista', 'muratore', 'cuoco', 'cameriere', 'elettricista', 'psicologo', 'fisioterapista', 'logopedista', 'farmacista', 'ostetrica', 'assistente-dentale', 'tecnico-radiologia', 'oss', 'ottico-optometrista', 'contabile', 'assistente-sociale', 'macellaio', 'saldatore', 'architetto', 'dietista', 'meccanico', 'tecnico-automazione', 'montatore', 'addetto-pulizie'],
  en: ['nurse', 'worker', 'clerk', 'engineer', 'educator', 'driver', 'mason', 'cook', 'waiter', 'electrician', 'psychologist', 'physiotherapist', 'speech-therapist', 'pharmacist', 'midwife', 'dental-assistant', 'radiographer', 'healthcare-assistant', 'optician-optometrist', 'accountant', 'social-worker', 'butcher', 'welder', 'architect', 'dietitian', 'mechanic', 'automation-technician', 'fitter', 'cleaner'],
  de: ['krankenpfleger', 'arbeiter', 'sachbearbeiter', 'ingenieur', 'erzieher', 'fahrer', 'maurer', 'koch', 'kellner', 'elektriker', 'psychologe', 'physiotherapeut', 'logopaede', 'apotheker', 'hebamme', 'dentalassistent', 'radiologiefachmann', 'fage', 'optiker-optometrist', 'buchhalter', 'sozialarbeiter', 'metzger', 'schweisser', 'architekt', 'ernaehrungsberater', 'mechaniker', 'automatiker', 'monteur', 'reinigungskraft'],
  fr: ['infirmier', 'ouvrier', 'employe', 'ingenieur', 'educateur', 'chauffeur', 'macon', 'cuisinier', 'serveur', 'electricien', 'psychologue', 'physiotherapeute', 'logopede', 'pharmacien', 'sage-femme', 'assistant-dentaire', 'technicien-radiologie', 'assistant-soins', 'opticien-optometriste', 'comptable', 'assistant-social', 'boucher', 'soudeur', 'architecte', 'dieteticien', 'mecanicien', 'technicien-en-automatisation', 'monteur', 'agent-de-nettoyage'],
});

/** Path head of each locale, up to the city segment. */
const HEADS = Object.freeze({ it: '/lavoro-', en: '/en/jobs-', de: '/de/arbeit-', fr: '/fr/travail-' });

// Lazy city part: the shortest city, so the longest role («social-worker»
// before «worker»).
const CITY = '[a-z0-9][a-z0-9-]*?';

const localeSource = (locale) => `${HEADS[locale]}(${CITY})-(${PROFESSION_CITY_ROLE_SLUGS[locale].join('|')})`;

/**
 * Regex source of the four shapes, without anchors: the heads carry their
 * slash, so prefix it with `^` for a whole pathname.
 */
export const PROFESSION_CITY_SHAPE_SOURCE = `(?:${Object.keys(HEADS)
  .map((locale) => `${HEADS[locale]}${CITY}-(?:${PROFESSION_CITY_ROLE_SLUGS[locale].join('|')})`)
  .join('|')})`;

const LOCALE_RX = Object.keys(HEADS).map((locale) => [locale, new RegExp(`^${localeSource(locale)}/$`)]);

/**
 * @param {string} urlPath pathname, with or without trailing slash, query or hash.
 * @returns {{locale: 'it'|'en'|'de'|'fr', citySlug: string, role: string} | null}
 */
export function matchProfessionCityShape(urlPath) {
  const raw = String(urlPath || '').split('?')[0].split('#')[0];
  const path = raw.endsWith('/') ? raw : `${raw}/`;
  for (const [locale, rx] of LOCALE_RX) {
    const m = rx.exec(path);
    if (m) return { locale: /** @type {'it'|'en'|'de'|'fr'} */ (locale), citySlug: m[1], role: m[2] };
  }
  return null;
}
