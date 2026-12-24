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
 * Role slugs per locale, same ids and order as ALL_PROFESSION_CITY_IDS
 * (build-plugins/professionCityRoles.ts): the canton family's, then, on the
 * second line, the city-only ones. tests/profession-city-routes.test.ts keeps
 * the two equal.
 * @type {Readonly<Record<'it'|'en'|'de'|'fr', readonly string[]>>}
 */
export const PROFESSION_CITY_ROLE_SLUGS = Object.freeze({
  it: ['infermiere', 'operaio', 'impiegato', 'ingegnere', 'educatore', 'autista', 'muratore', 'cuoco', 'cameriere', 'elettricista', 'psicologo', 'fisioterapista', 'logopedista', 'farmacista', 'ostetrica', 'assistente-dentale', 'tecnico-radiologia', 'oss', 'ottico-optometrista', 'contabile', 'assistente-sociale', 'macellaio', 'saldatore', 'architetto', 'dietista', 'meccanico', 'tecnico-automazione', 'montatore', 'addetto-pulizie',
    'addetto-vendita', 'medico', 'capoprogetto', 'consulente-clientela', 'informatico', 'metalcostruttore', 'falegname', 'tecnico-di-servizio', 'responsabile-di-filiale', 'magazziniere', 'giardiniere', 'assistente-medico', 'docente', 'idraulico', 'meccatronico-auto', 'consulente-di-vendita', 'installatore-riscaldamento', 'imbianchino', 'carpentiere-in-legno', 'operatore-di-impianti', 'capocantiere', 'assistente-di-farmacia', 'lattoniere', 'tecnico-di-sala-operatoria', 'giurista', 'ricercatore', 'segretaria-medica', 'gruista', 'progettista', 'gessatore', 'panettiere', 'custode', 'specialista-risorse-umane', 'laboratorista', 'addetto-acquisti', 'disegnatore', 'aiuto-cucina', 'addetto-economia-domestica', 'controller', 'ergoterapista', 'carrozziere'],
  en: ['nurse', 'worker', 'clerk', 'engineer', 'educator', 'driver', 'mason', 'cook', 'waiter', 'electrician', 'psychologist', 'physiotherapist', 'speech-therapist', 'pharmacist', 'midwife', 'dental-assistant', 'radiographer', 'healthcare-assistant', 'optician-optometrist', 'accountant', 'social-worker', 'butcher', 'welder', 'architect', 'dietitian', 'mechanic', 'automation-technician', 'fitter', 'cleaner',
    'sales-assistant', 'doctor', 'project-manager', 'client-advisor', 'it-specialist', 'metalworker', 'joiner', 'service-technician', 'store-manager', 'warehouse-operative', 'gardener', 'medical-practice-assistant', 'teacher', 'plumber', 'car-mechatronics-technician', 'sales-consultant', 'heating-technician', 'painter', 'carpenter', 'machine-operator', 'site-manager', 'pharmacy-assistant', 'sheet-metal-worker', 'operating-theatre-technician', 'lawyer', 'researcher', 'medical-secretary', 'crane-operator', 'design-draughtsperson', 'plasterer', 'baker', 'caretaker', 'hr-specialist', 'laboratory-technician', 'buyer', 'draughtsperson', 'kitchen-assistant', 'housekeeping-assistant', 'financial-controller', 'occupational-therapist', 'car-body-repairer'],
  de: ['krankenpfleger', 'arbeiter', 'sachbearbeiter', 'ingenieur', 'erzieher', 'fahrer', 'maurer', 'koch', 'kellner', 'elektriker', 'psychologe', 'physiotherapeut', 'logopaede', 'apotheker', 'hebamme', 'dentalassistent', 'radiologiefachmann', 'fage', 'optiker-optometrist', 'buchhalter', 'sozialarbeiter', 'metzger', 'schweisser', 'architekt', 'ernaehrungsberater', 'mechaniker', 'automatiker', 'monteur', 'reinigungskraft',
    'verkaeufer', 'arzt', 'projektleiter', 'kundenberater', 'informatiker', 'metallbauer', 'schreiner', 'servicetechniker', 'filialleiter', 'logistiker', 'gaertner', 'praxisassistentin', 'lehrperson', 'sanitaerinstallateur', 'automobil-mechatroniker', 'verkaufsberater', 'heizungsinstallateur', 'maler', 'zimmermann', 'anlagenfuehrer', 'bauleiter', 'fachperson-apotheke', 'spengler', 'operationstechnik', 'jurist', 'forscher', 'arztsekretaerin', 'kranfuehrer', 'konstrukteur', 'gipser', 'baecker', 'hauswart', 'hr-fachperson', 'laborant', 'einkaeufer', 'zeichner', 'kuechenhilfe', 'hauswirtschaft', 'controlling-fachperson', 'ergotherapeut', 'carrosseriefachmann'],
  fr: ['infirmier', 'ouvrier', 'employe', 'ingenieur', 'educateur', 'chauffeur', 'macon', 'cuisinier', 'serveur', 'electricien', 'psychologue', 'physiotherapeute', 'logopede', 'pharmacien', 'sage-femme', 'assistant-dentaire', 'technicien-radiologie', 'assistant-soins', 'opticien-optometriste', 'comptable', 'assistant-social', 'boucher', 'soudeur', 'architecte', 'dieteticien', 'mecanicien', 'technicien-en-automatisation', 'monteur', 'agent-de-nettoyage',
    'vendeur', 'medecin', 'chef-de-projet', 'conseiller-clientele', 'informaticien', 'constructeur-metallique', 'menuisier', 'technicien-de-service', 'gerant-de-magasin', 'logisticien', 'jardinier', 'assistant-medical', 'enseignant', 'installateur-sanitaire', 'mecatronicien-automobile', 'conseiller-de-vente', 'chauffagiste', 'peintre', 'charpentier', 'conducteur-de-machines', 'conducteur-de-travaux', 'assistant-en-pharmacie', 'ferblantier', 'technicien-salle-operation', 'juriste', 'chercheur', 'secretaire-medicale', 'grutier', 'dessinateur-constructeur', 'platrier', 'boulanger', 'concierge', 'specialiste-rh', 'laborantin', 'acheteur', 'dessinateur', 'aide-de-cuisine', 'gestionnaire-en-intendance', 'controleur-de-gestion', 'ergotherapeute', 'carrossier'],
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
