/** Source-backed correction of known job-title and employer-brand mistranslations.
 * Only known corruptions are rewritten; identities and URLs are never derived here.
 */
const CREW_TITLE = /^crew$/i;
const BAD_CREW = /^(?:United Nations|Nazioni Unite|Vereinte Nationen|Nations Unies|Besatzung)$/i;
const MIGROS_SERVICE_COUNTER_TITLE = /^Verkäufer(?:[*:/]?in)?\s+Metzgerei\s+bedient$/iu;
const MIGROS_KNOWN_BAD_IT_TITLE = 'Assistente vendita servita da macelleria';
const MIGROS_SERVICE_COUNTER_TRANSLATIONS = {
  it: 'Addetto/a alla vendita al banco macelleria',
  en: 'Meat Counter Sales Assistant',
  fr: 'Vendeur·euse au comptoir de boucherie',
};

// Job-Room sometimes tags the entire advertisement as German while the title
// supplied by the employer is Italian. Only these complete, unqualified role
// names have an unambiguous translation. Never infer one from a substring.
const SECO_ITALIAN_ROLES = new Map([
  ['cuoco', {
    titles: { it: 'Cuoco', de: 'Koch', en: 'Cook', fr: 'Cuisinier' },
    corrupt: { it: ['kaley cuoco'], de: ['cuo'], en: ['cuo'], fr: ['cuo', 'cook'] },
  }],
  ['infermiere', {
    titles: { it: 'Infermiere', de: 'Pflegefachperson', en: 'Nurse', fr: 'Infirmier' },
    corrupt: { it: ['inferiore'], en: ['inferred'], fr: ['inféré'] },
  }],
]);

// Validated complete French occupation names. Keep qualifications such as CNC in the key.
const FRENCH_ROLES = new Map([
  ["charpentier", { it: "Carpentiere in legno", en: "Carpenter", de: "Zimmermann" }],
  ["menuisier", { it: "Falegname", en: "Joiner", de: "Schreiner" }],
  ["menuisier poseur", { it: "Falegname posatore", en: "Joinery fitter", de: "Schreiner Montage" }],
  ["contremaître menuisier", { it: "Capo falegname", en: "Joinery foreman", de: "Vorarbeiter Schreinerei" }],
  ["technicien charpente", { it: "Tecnico di carpenteria in legno", en: "Timber construction technician", de: "Holzbautechniker" }],
  ["maçon", { it: "Muratore", en: "Bricklayer", de: "Maurer" }],
  ["aide maçon", { it: "Aiuto muratore", en: "Bricklayer's assistant", de: "Hilfsmaurer" }],
  ["coffreur", { it: "Casseratore", en: "Formwork carpenter", de: "Schaler" }],
  ["monteur en chauffage", { it: "Installatore di riscaldamenti", en: "Heating installer", de: "Heizungsmonteur" }],
  ["installateur en chauffage", { it: "Installatore di riscaldamenti", en: "Heating installer", de: "Heizungsinstallateur" }],
  ["installateur sanitaire", { it: "Installatore di impianti sanitari", en: "Plumber", de: "Sanitärinstallateur" }],
  ["polisseur", { it: "Lucidatore", en: "Polisher", de: "Polierer" }],
  ["cuisinier", { it: "Cuoco", en: "Cook", de: "Koch" }],
  ["aide de cuisine", { it: "Aiuto cucina", en: "Kitchen assistant", de: "Küchenhilfe" }],
  ["plongeur", { it: "Lavapiatti", en: "Dishwasher", de: "Tellerwäscher" }],
  ["serveur", { it: "Cameriere", en: "Waiter", de: "Servicemitarbeiter" }],
  ["ferblantier", { it: "Lattoniere", en: "Sheet metal roofer", de: "Spengler" }],
  ["couvreur", { it: "Copritetto", en: "Roofer", de: "Dachdecker" }],
  ["étancheur", { it: "Impermeabilizzatore", en: "Waterproofing installer", de: "Abdichter" }],
  ["carreleur", { it: "Piastrellista", en: "Tiler", de: "Plattenleger" }],
  ["plâtrier", { it: "Gessatore", en: "Plasterer", de: "Gipser" }],
  ["peintre en bâtiment", { it: "Pittore", en: "Painter", de: "Maler" }],
  ["paysagiste", { it: "Giardiniere paesaggista", en: "Landscape gardener", de: "Landschaftsgärtner" }],
  ["grutier", { it: "Gruista", en: "Crane operator", de: "Kranführer" }],
  ["machiniste de chantier", { it: "Macchinista di cantiere", en: "Construction machine operator", de: "Baumaschinenführer" }],
  ["constructeur métallique", { it: "Metalcostruttore", en: "Metalworker", de: "Metallbauer" }],
  ["serrurier", { it: "Fabbro", en: "Metalworker", de: "Schlosser" }],
  ["soudeur", { it: "Saldatore", en: "Welder", de: "Schweisser" }],
  ["polymécanicien", { it: "Polimeccanico", en: "Precision mechanic", de: "Polymechaniker" }],
  ["décolleteur", { it: "Tornitore su torni automatici", en: "Bar turning operator", de: "Automatendreher" }],
  ["mécanicien régleur cnc", { it: "Meccanico attrezzista CNC", en: "CNC setter", de: "CNC-Einrichter" }],
  ["opérateur-régleur cnc", { it: "Operatore attrezzista CNC", en: "CNC operator and setter", de: "CNC-Bediener und Einrichter" }],
  ["programmeur-régleur cnc", { it: "Programmatore attrezzista CNC", en: "CNC programmer and setter", de: "CNC-Programmierer und Einrichter" }],
  ["mécanicien monteur", { it: "Meccanico montatore", en: "Assembly mechanic", de: "Montagemechaniker" }],
  ["horloger", { it: "Orologiaio", en: "Watchmaker", de: "Uhrmacher" }],
  ["opérateur en horlogerie", { it: "Operatore in orologeria", en: "Watchmaking operator", de: "Mitarbeiter Uhrenproduktion" }],
  ["contrôleur qualité", { it: "Controllore qualità", en: "Quality inspector", de: "Qualitätsprüfer" }],
  ["contrôleur esthétique", { it: "Controllore estetico", en: "Visual quality inspector", de: "Sichtprüfer" }],
  ["électricien", { it: "Elettricista", en: "Electrician", de: "Elektriker" }],
  ["installateur électricien", { it: "Installatore elettricista", en: "Electrician", de: "Elektroinstallateur" }],
  ["installateur-électricien", { it: "Installatore elettricista", en: "Electrician", de: "Elektroinstallateur" }],
  ["monteur électricien", { it: "Montatore elettricista", en: "Electrical fitter", de: "Elektromonteur" }],
  ["aide-électricien", { it: "Aiuto elettricista", en: "Electrician's assistant", de: "Hilfselektriker" }],
  ["planificateur électricien", { it: "Pianificatore elettricista", en: "Electrical planner", de: "Elektroplaner" }],
  ["planificateur-électricien", { it: "Pianificatore elettricista", en: "Electrical planner", de: "Elektroplaner" }],
  ["électricien de réseau", { it: "Elettricista per reti di distribuzione", en: "Power network electrician", de: "Netzelektriker" }],
  ["automaticien", { it: "Operatore in automazione", en: "Automation technician", de: "Automatiker" }],
  ["monteur en photovoltaïque", { it: "Montatore di impianti fotovoltaici", en: "Solar panel installer", de: "Solarmonteur" }],
  ["agent de nettoyage", { it: "Addetto alle pulizie", en: "Cleaner", de: "Reinigungskraft" }],
  ["vendeur", { it: "Addetto alla vendita", en: "Sales assistant", de: "Verkäufer" }],
  ["infirmier", { it: "Infermiere", en: "Nurse", de: "Pflegefachperson" }],
  ["assistante médicale", { it: "Assistente di studio medico", en: "Medical practice assistant", de: "Medizinische Praxisassistentin" }],
  ["assistante dentaire", { it: "Assistente dentale", en: "Dental assistant", de: "Dentalassistentin" }],
  ["hygiéniste dentaire", { it: "Igienista dentale", en: "Dental hygienist", de: "Dentalhygienikerin" }],
  ["médecin-dentiste", { it: "Medico dentista", en: "Dentist", de: "Zahnarzt" }],
  ["courtier immobilier", { it: "Mediatore immobiliare", en: "Real estate agent", de: "Immobilienmakler" }],
  ["conducteur de travaux", { it: "Conduttore di lavori edili", en: "Construction site manager", de: "Bauführer" }],
  ["directeur de travaux", { it: "Direttore dei lavori", en: "Construction manager", de: "Bauleiter" }],
  ["dessinateur en bâtiment", { it: "Disegnatore edile", en: "Building draughtsperson", de: "Hochbauzeichner" }],
  ["magasinier", { it: "Magazziniere", en: "Warehouse worker", de: "Lagerist" }],
  ["logisticien", { it: "Impiegato in logistica", en: "Logistics specialist", de: "Logistiker" }],
  ["décolleteur cnc", { it: "Tornitore su torni automatici CNC", en: "CNC bar turning operator", de: "CNC-Automatendreher" }],
]);

// Map only known feminine spellings and complete forms for both genders. A
// slash between unrelated occupations never becomes a match.
const FRENCH_GENDER_PAIRS = new Map();
for (const [male, female, it, de, compact = [], en] of [
  ['charpentier', 'charpentière', 'Carpentiera in legno', 'Zimmerin', ['ère']],
  ['menuisier', 'menuisière', 'Falegname', 'Schreinerin', ['ère']],
  ['menuisier poseur', 'menuisière poseuse', 'Falegname posatrice', 'Schreinerin Montage'],
  ['contremaître menuisier', 'contremaîtresse menuisière', 'Capo falegname', 'Vorarbeiterin Schreinerei'],
  ['technicien charpente', 'technicienne charpente', 'Tecnica di carpenteria in legno', 'Holzbautechnikerin'],
  ['maçon', 'maçonne', 'Muratrice', 'Maurerin', ['ne']],
  ['aide maçon', 'aide maçonne', 'Aiuto muratrice', 'Hilfsmaurerin'],
  ['coffreur', 'coffreuse', 'Casseratrice', 'Schalerin', ['euse']],
  ['monteur en chauffage', 'monteuse en chauffage', 'Installatrice di riscaldamenti', 'Heizungsmonteurin'],
  ['installateur en chauffage', 'installatrice en chauffage', 'Installatrice di riscaldamenti', 'Heizungsinstallateurin'],
  ['installateur sanitaire', 'installatrice sanitaire', 'Installatrice di impianti sanitari', 'Sanitärinstallateurin'],
  ['polisseur', 'polisseuse', 'Lucidatrice', 'Poliererin', ['euse', 'se']],
  ['cuisinier', 'cuisinière', 'Cuoca', 'Köchin', ['ère', 'ière']],
  ['plongeur', 'plongeuse', 'Lavapiatti', 'Tellerwäscherin', ['euse']],
  ['serveur', 'serveuse', 'Cameriera', 'Servicemitarbeiterin', ['euse', 'se'], 'Waitress'],
  ['ferblantier', 'ferblantière', 'Lattoniera', 'Spenglerin', ['ère']],
  ['couvreur', 'couvreuse', 'Copritetto', 'Dachdeckerin', ['euse']],
  ['étancheur', 'étancheuse', 'Impermeabilizzatrice', 'Abdichterin', ['euse']],
  ['carreleur', 'carreleuse', 'Piastrellista', 'Plattenlegerin', ['euse', 'se']],
  ['plâtrier', 'plâtrière', 'Gessatrice', 'Gipserin', ['ère']],
  ['grutier', 'grutière', 'Gruista', 'Kranführerin', ['ère']],
  ['constructeur métallique', 'constructrice métallique', 'Metalcostruttrice', 'Metallbauerin'],
  ['serrurier', 'serrurière', 'Fabbra', 'Schlosserin', ['ère']],
  ['soudeur', 'soudeuse', 'Saldatrice', 'Schweisserin', ['euse']],
  ['polymécanicien', 'polymécanicienne', 'Polimeccanica', 'Polymechanikerin', ['ne']],
  ['décolleteur', 'décolleteuse', 'Tornitrice su torni automatici', 'Automatendreherin', ['euse']],
  ['décolleteur cnc', 'décolleteuse cnc', 'Tornitrice su torni automatici CNC', 'CNC-Automatendreherin'],
  ['mécanicien régleur cnc', 'mécanicienne régleuse cnc', 'Meccanica attrezzista CNC', 'CNC-Einrichterin'],
  ['opérateur-régleur cnc', 'opératrice-régleuse cnc', 'Operatrice attrezzista CNC', 'CNC-Bedienerin und Einrichterin'],
  ['programmeur-régleur cnc', 'programmeuse-régleuse cnc', 'Programmatrice attrezzista CNC', 'CNC-Programmiererin und Einrichterin'],
  ['mécanicien monteur', 'mécanicienne monteuse', 'Meccanica montatrice', 'Montagemechanikerin'],
  ['horloger', 'horlogère', 'Orologiaia', 'Uhrmacherin', ['ère']],
  ['opérateur en horlogerie', 'opératrice en horlogerie', 'Operatrice in orologeria', 'Mitarbeiterin Uhrenproduktion'],
  ['contrôleur qualité', 'contrôleuse qualité', 'Controllora qualità', 'Qualitätsprüferin'],
  ['contrôleur esthétique', 'contrôleuse esthétique', 'Controllora estetica', 'Sichtprüferin'],
  ['électricien', 'électricienne', 'Elettricista', 'Elektrikerin', ['ne']],
  ['installateur électricien', 'installatrice électricienne', 'Installatrice elettricista', 'Elektroinstallateurin'],
  ['installateur-électricien', 'installatrice-électricienne', 'Installatrice elettricista', 'Elektroinstallateurin'],
  ['monteur électricien', 'monteuse électricienne', 'Montatrice elettricista', 'Elektromonteurin'],
  ['aide-électricien', 'aide-électricienne', 'Aiuto elettricista', 'Hilfselektrikerin', ['ne']],
  ['planificateur électricien', 'planificatrice électricienne', 'Pianificatrice elettricista', 'Elektroplanerin'],
  ['planificateur-électricien', 'planificatrice-électricienne', 'Pianificatrice elettricista', 'Elektroplanerin'],
  ['électricien de réseau', 'électricienne de réseau', 'Elettricista per reti di distribuzione', 'Netzelektrikerin'],
  ['automaticien', 'automaticienne', 'Operatrice in automazione', 'Automatikerin', ['ne']],
  ['monteur en photovoltaïque', 'monteuse en photovoltaïque', 'Montatrice di impianti fotovoltaici', 'Solarmonteurin'],
  ['agent de nettoyage', 'agente de nettoyage', 'Addetta alle pulizie', 'Reinigungskraft'],
  ['vendeur', 'vendeuse', 'Addetta alla vendita', 'Verkäuferin', ['euse']],
  ['infirmier', 'infirmière', 'Infermiera', 'Pflegefachperson', ['ère', 'ière']],
  ['courtier immobilier', 'courtière immobilière', 'Mediatrice immobiliare', 'Immobilienmaklerin'],
  ['conducteur de travaux', 'conductrice de travaux', 'Conduttrice di lavori edili', 'Bauführerin'],
  ['directeur de travaux', 'directrice de travaux', 'Direttrice dei lavori', 'Bauleiterin'],
  ['dessinateur en bâtiment', 'dessinatrice en bâtiment', 'Disegnatrice edile', 'Hochbauzeichnerin'],
  ['magasinier', 'magasinière', 'Magazziniera', 'Lageristin', ['ère']],
  ['logisticien', 'logisticienne', 'Impiegata in logistica', 'Logistikerin', ['ne']],
]) {
  const titles = FRENCH_ROLES.get(male);
  FRENCH_ROLES.set(female, { it, en: en ?? titles.en, de });
  FRENCH_GENDER_PAIRS.set(male + '/' + female, titles);
  FRENCH_GENDER_PAIRS.set(female + '/' + male, titles);
  for (const ending of compact) {
    for (const separator of ['·', '.', ':', '/', '/-', '-']) {
      FRENCH_GENDER_PAIRS.set(male + separator + ending, titles);
    }
    FRENCH_GENDER_PAIRS.set(male + '(' + ending + ')', titles);
  }
}
for (const [alias, role] of [
  ['agent·e de nettoyage', 'agent de nettoyage'],
  ['électricien·ne de réseau', 'électricien de réseau'],
  ['installateur·trice sanitaire', 'installateur sanitaire'],
  ['installateur/-trice sanitaire', 'installateur sanitaire'],
  ['installateur/trice sanitaire', 'installateur sanitaire'],
  ['installateur/-trice-électricien', 'installateur-électricien'],
  ['installateur/trice-électricien', 'installateur-électricien'],
  ['planificateur/-trice-électricien', 'planificateur-électricien'],
  ['planificateur/trice-électricien', 'planificateur-électricien'],
  ['planificateur/trice-électricien/ne', 'planificateur-électricien'],
  ['planificateur/trice-électricien(ne)', 'planificateur-électricien'],
  ['planificateur/trice-electricien/ne', 'planificateur-électricien'],
]) {
  FRENCH_GENDER_PAIRS.set(alias, FRENCH_ROLES.get(role));
}

// Hotel and restaurant ranks keep their French name in every language. The
// correct translation is therefore a copy of the source, which every lane
// rejects as untranslated: on 2026-12-30 only the wrong ones had survived
// («Chef de partie» was «Parteivorsitzender», «Chef de rang» was «Grade Chief»).
// So each reading says where the person works, and never equals the source.
const BRIGADE_ROLES = [
  ['chef de rang', {
    it: 'Chef de rang di sala', de: 'Chef de Rang im Service', en: 'Station waiter (chef de rang)', fr: 'Chef de rang en salle',
  }],
  ['demi[- ]?chef de rang', {
    it: 'Demi-chef de rang di sala', de: 'Demi-Chef de Rang im Service', en: 'Assistant station waiter (demi chef de rang)', fr: 'Demi-chef de rang en salle',
  }],
  ['commis de (?:rang|salle)', {
    it: 'Commis di sala', de: 'Commis de Rang im Service', en: 'Commis waiter', fr: 'Commis de salle',
  }],
  ['chef de partie', {
    it: 'Capo partita in cucina', de: 'Chef de Partie in der Küche', en: 'Section chef (chef de partie)', fr: 'Chef de partie en cuisine',
  }],
  ['demi[- ]?chef de partie', {
    it: 'Demi-chef de partie in cucina', de: 'Demi-Chef de Partie in der Küche', en: 'Junior section chef (demi chef de partie)', fr: 'Demi-chef de partie en cuisine',
  }],
  ['commis de cuisine', {
    it: 'Commis di cucina', de: 'Commis in der Küche', en: 'Commis chef', fr: 'Commis en cuisine',
  }],
  ['sous[- ]?chef(?: de cuisine|(?:[:*/]|/-)in)?', {
    it: 'Vice chef di cucina', de: 'Sous-Chef Küche', en: 'Deputy head chef (sous chef)', fr: 'Sous-chef de cuisine',
  }],
].map(([role, titles]) => [new RegExp(`^(${role})(?![\\p{L}:*/-])(.*)$`, 'iu'), titles]);
const BRIGADE_ROLE_ANYWHERE = /(?<!\p{L})(?:(?:demi[- ]?)?chef de (?:rang|partie)|commis de (?:rang|salle|cuisine)|sous[- ]?chef|garde[- ]manger)(?!\p{L})/iu;
// What may follow the rank without changing the job: a workload and a gender code.
const BRIGADE_WORKLOAD_RE = /\(?\b\d{1,3}\s*%?(?:\s*[-–—]\s*\d{1,3})?\s*%\)?/u;
const BRIGADE_GENDER_RE = /\((?:all genders|a|[a-z](?:\s*\/\s*[a-z]){1,2})\)|(?<!\p{L})[hfm]\/[hfmw](?:\/[dxi])?(?!\p{L})/iu;

export const SECO_JOBROOM_KEY = 'seco-jobroom';

export function originalSecoRoleTitles(title) {
  return SECO_ITALIAN_ROLES.get(normalizeTitleForMatch(title))?.titles;
}

function getOriginalRoleTitle(job) {
  return typeof job.originalTitle === 'string' && job.originalTitle.trim()
    ? job.originalTitle
    : job.title;
}

function repairSecoRoleTitlesInPlace(job) {
  if (job.companyKey !== SECO_JOBROOM_KEY) return 0;
  const roleKey = normalizeTitleForMatch(getOriginalRoleTitle(job));
  const role = SECO_ITALIAN_ROLES.get(roleKey);
  if (!role) return 0;
  const slots = job.titleByLocale ??= {};
  if (typeof slots !== 'object' || Array.isArray(slots)) return 0;
  let changed = 0;
  for (const [locale, translation] of Object.entries(role.titles)) {
    const prior = slots[locale];
    if (prior === translation) continue;
    if (prior != null && typeof prior !== 'string') continue;
    const current = normalizeTitleForMatch(prior);
    if (current && current !== roleKey && !role.corrupt[locale]?.includes(current)) continue;
    slots[locale] = translation;
    changed++;
  }
  return changed;
}

// Keep the source order and meaning of each qualifier. Only peel off known
// suffixes so any unrecognized specialization still blocks the exact lookup.
// Decimal workloads deliberately do not match: without a lossless decimal
// separator rule, leave the complete source title untouched.
const FRENCH_WORKLOAD = '(\\d{1,3}(?:\\s*%?\\s*[-–—]\\s*\\d{1,3})?\\s*%)';
const FRENCH_GENDER_CODE = '((?:h\\s*/\\s*f|f\\s*/\\s*h)(?:\\s*/\\s*[dx])?)';
const FRENCH_QUALIFICATION = '(cfc|afp|cdi|cdd)';
const FRENCH_ROLE_QUALIFIER = '(?:à\\s+)?' + FRENCH_WORKLOAD + '|' + FRENCH_QUALIFICATION + '|' + FRENCH_GENDER_CODE;
const FRENCH_BARE_SUFFIX = new RegExp('[\\s,;:–—-](?:' + FRENCH_ROLE_QUALIFIER + ')$', 'u');
const FRENCH_GROUP_QUALIFIER = new RegExp('^(?:' + FRENCH_ROLE_QUALIFIER + ')$', 'u');
const FRENCH_GENDER_PREFIX = new RegExp(
  '^(?:\\(\\s*' + FRENCH_GENDER_CODE + '\\s*\\)|' + FRENCH_GENDER_CODE + ')[\\s,;:–—-]+',
  'u',
);
const FRENCH_QUALIFIERS = {
  cfc: { it: 'AFC', en: 'CFC', de: 'EFZ' },
  afp: { it: 'CFP', en: 'AFP', de: 'EBA' },
  cdi: { it: 'a tempo indeterminato', en: 'permanent contract', de: 'unbefristet' },
  cdd: { it: 'a tempo determinato', en: 'fixed-term contract', de: 'befristet' },
};

// Valid equivalents seen in existing slots. Keep these when they carry the
// same qualifiers as the source title.
const FRENCH_ROLE_EQUIVALENTS = {
  'Carpentiere in legno': ['Carpentiere'],
  'Joiner': ['Carpenter'],
  'Cook': ['Chef'],
  'Koch': ['Küchenkoch'],
  'Köchin': ['Küchenköchin'],
  'Joinery fitter': ['Installation carpenter'],
  'Schreiner': ['Tischler'],
  'Bricklayer': ['Mason'],
  'Installatore di impianti sanitari': ['Idraulico'],
  'Plumber': ['Plumbing installer'],
  'Landscape gardener': ['Landscaper'],
  'Kitchen assistant': ['Kitchen aid'],
  'Macchinista di cantiere': ['Operatore di macchine da cantiere'],
  'Construction machine operator': ['Construction equipment operator'],
  'Tornitore su torni automatici': ['Tornitore su automatici'],
  'Quality inspector': ['Quality controller'],
  'Qualitätsprüfer': ['Qualitätskontrolleur'],
  'Installatore elettricista': ['Installatore elettrico'],
  'Assistente di studio medico': ['Assistente medica'],
  'Medical practice assistant': ['Medical assistant'],
  'Construction manager': ['Director of works'],
  'Building draughtsperson': ['Building draftsperson'],
};

function formatFrenchRoleGender(gender) {
  const extraGender = gender.slice(3);
  const latinCode = '(M/F' + extraGender.toUpperCase() + ')';
  return { it: latinCode, en: latinCode, de: '(m/w' + extraGender + ')' };
}

function normalizeFrenchRoleTranslation(title) {
  const qualifiers = [];
  const normalized = normalizeTitleForMatch(title)
    .replace(/\(([^()]*)\)/gu, ' $1 ')
    .replace(/\b(m\s*\/\s*f|f\s*\/\s*m|m\s*\/\s*w|w\s*\/\s*m)(\s*\/\s*[dx])?\b/gu,
      (_, gender, extra = '') => {
        const axis = gender.includes('w') ? 'mw' : 'mf';
        qualifiers.push('gender:' + axis + extra.replace(/\s|\//g, ''));
        return ' ';
      })
    .replace(/\b\d{1,3}(?:\s*%?\s*[-–—]\s*\d{1,3})?\s*%/gu, (workload) => {
      const value = workload.replace(/\s/g, '').replace(/%?[-–—]/g, '-').replace(/%/g, '');
      qualifiers.push('workload:' + value + '%');
      return ' ';
    })
    .replace(/\b(?:a tempo indeterminato|permanent contract|unbefristet|a tempo determinato|fixed-term contract|befristet)\b/gu,
      (contract) => {
        qualifiers.push('contract:' + contract);
        return ' ';
      })
    .replace(/\b(?:afc|cfp|cfc|afp|efz|eba)\b/gu, (qualification) => {
      qualifiers.push('qualification:' + qualification);
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return JSON.stringify([normalized, qualifiers.sort()]);
}

// These French names can also refer to divers and computer servers. Use the
// source description and classification because a translated slot may be wrong.
const HAS_FOOD_SERVICE_CONTEXT = /\b(?:restaurants?|restauration collective|cucina|cuisine|küche|kitchen|vaisselle|dishwashing|service\s+(?:en|de)\s+salle)\b/iu;
const HAS_DIVING_CONTEXT = /\b(?:plongées?|subaquatiqu\w*|sous[- ]marin\w*|scaphandri\w*|diving|tauch\w*|subacque\w*)(?!\p{L})/iu;
const HAS_COMPUTING_CONTEXT = /\b(?:informatique|informati[ck][ao]|computer|linux|windows server|devops|datacent(?:er|re)s?|data cent(?:er|re)s?|virtualisation|virtualization|serverraum|salle de serveurs)\b/iu;

function hasFrenchRoleContext(job, role) {
  // Called after the full role has matched the vocabulary.
  const diving = /^(?:plongeur|plongeuse)/u.test(role);
  const computing = /^(?:serveur|serveuse)/u.test(role);
  if (!diving && !computing) return true;
  const { classification, context } = roleContext(job);
  if (computing && classification.includes('it')) return false;
  if ((diving ? HAS_DIVING_CONTEXT : HAS_COMPUTING_CONTEXT).test(context)) return false;
  return hasFoodServiceContext(job);
}

function roleContext(job) {
  const description = String(job.description ?? '').replace(/<[^>]+>/g, ' ');
  const classification = [job.category, job.sector].map(normalizeTitleForMatch);
  return { classification, context: normalizeTitleForMatch([...classification, description].join(' ')) };
}

function hasFoodServiceContext(job) {
  const { classification, context } = roleContext(job);
  return classification.some((value) => /^(?:hospitality|restauration|gastronomie)$/u.test(value))
    || HAS_FOOD_SERVICE_CONTEXT.test(context);
}

// The vocabulary's reading of a French title: one entry per target locale, or
// null when the complete title is not covered.
function frenchRoleTranslations(job) {
  const original = getOriginalRoleTitle(job);
  if (typeof original !== 'string') return null;

  // Trim only boundary punctuation. Keep internal punctuation (including
  // compound-role separators) as part of the title's exact-match key.
  let role = normalizeTitleForMatch(original).replace(/^[\s:;.,!?•]+|[\s:;.,!?•]+$/gu, '');
  const qualifiers = [];
  const prefix = role.match(FRENCH_GENDER_PREFIX);
  if (prefix) role = role.slice(prefix[0].length);
  let sourceGender = Boolean(prefix);
  for (;;) {
    const group = role.match(/\(([^()]*)\)$/u);
    const bare = role.match(FRENCH_BARE_SUFFIX);
    const suffix = group || bare;
    if (!suffix) break;
    const parts = group
      ? group[1].split(/\s*[,;]\s*/u).map((part) => part.trim().match(FRENCH_GROUP_QUALIFIER))
      : [bare];
    if (parts.some((part) => !part)) break;
    const translated = parts.map(([, workload, qualification, gender]) => {
      if (workload) {
        const normalized = workload.replace(/\s/g, '').replace(/%?[-–—]/g, '-').replace('%', ' %');
        return { it: normalized, en: normalized, de: normalized };
      }
      if (qualification) return FRENCH_QUALIFIERS[qualification];
      sourceGender = true;
      return formatFrenchRoleGender(gender.replace(/\s/g, ''));
    });
    qualifiers.unshift(...translated);
    role = role.slice(0, suffix.index).replace(/[\s,;:–—-]+$/u, '');
  }

  role = role.replace(/\s*\/\s*/g, '/');
  const pairedTitles = FRENCH_GENDER_PAIRS.get(role);
  const titles = pairedTitles ?? FRENCH_ROLES.get(role);
  if (!titles || !hasFrenchRoleContext(job, role)) return null;
  if (prefix) qualifiers.unshift(formatFrenchRoleGender((prefix[1] || prefix[2]).replace(/\s/g, '')));
  if (pairedTitles && !sourceGender) qualifiers.push(formatFrenchRoleGender('h/f'));

  return Object.entries(titles).map(([locale, title]) => ({
    locale,
    title,
    suffix: qualifiers.map((qualifier) => qualifier[locale]),
  }));
}

/** Whether the title names a rank of the kitchen or dining-room brigade, alone or with other words. */
export function namesBrigadeRole(title) {
  return BRIGADE_ROLE_ANYWHERE.test(normalizeTitleForMatch(title));
}

// One entry per locale other than the source, or null when the title says more
// than a rank, a workload and a gender code: Codex translates those in context.
function brigadeRoleTranslations(job) {
  const original = getOriginalRoleTitle(job);
  if (typeof original !== 'string') return null;
  const title = original.normalize('NFKC').replace(/\s+/g, ' ').trim();
  for (const [pattern, titles] of BRIGADE_ROLES) {
    const match = title.match(pattern);
    if (!match) continue;
    const workload = match[2].match(BRIGADE_WORKLOAD_RE)?.[0].replace(/[()\s]/g, '').replace(/%?[-–—]/, '-') ?? '';
    const rest = match[2].replace(BRIGADE_WORKLOAD_RE, ' ').replace(BRIGADE_GENDER_RE, ' ');
    if (/[\p{L}\p{N}]/u.test(rest)) return null;
    // «Sous-chef» is also the deputy head of an office or of a railway station.
    if (/^sous/iu.test(match[1]) && !/cuisine$/iu.test(match[1]) && !hasFoodServiceContext(job)) return null;
    // Without a known source language the original title itself would be overwritten.
    const sourceLang = String(job.sourceLang || '').trim().toLowerCase().split(/[-_]/)[0];
    if (!Object.hasOwn(titles, sourceLang)) return null;
    return Object.entries(titles)
      .filter(([locale]) => locale !== sourceLang)
      .map(([locale, translation]) => [locale, workload ? `${translation} ${workload}` : translation]);
  }
  return null;
}

function repairBrigadeRoleTitlesInPlace(job) {
  const translations = brigadeRoleTranslations(job);
  const slots = translations && (job.titleByLocale ??= {});
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return 0;
  let changed = 0;
  for (const [locale, translation] of translations) {
    if (slots[locale] === translation || (slots[locale] != null && typeof slots[locale] !== 'string')) continue;
    slots[locale] = translation;
    changed++;
  }
  return changed;
}

/**
 * Whether the vocabularies in this file own the title. Their translation is
 * rewritten on every pass, so no other lane may choose a different wording.
 */
export function hasVocabularyJobTitle(job) {
  if (!job || typeof job !== 'object') return false;
  return (job.companyKey === SECO_JOBROOM_KEY && Boolean(originalSecoRoleTitles(getOriginalRoleTitle(job))))
    || frenchRoleTranslations(job) !== null
    || brigadeRoleTranslations(job) !== null;
}

function repairFrenchRoleTitlesInPlace(job) {
  const translations = frenchRoleTranslations(job);
  if (!translations) return 0;

  const slots = job.titleByLocale ??= {};
  if (typeof slots !== 'object' || Array.isArray(slots)) return 0;

  let changed = 0;
  for (const { locale, title, suffix } of translations) {
    const current = slots[locale];
    if (current != null && typeof current !== 'string') continue;
    const translation = [title, ...suffix].join(' ');
    const currentKey = normalizeFrenchRoleTranslation(current);
    if (currentKey === normalizeFrenchRoleTranslation(translation)) continue;
    if (FRENCH_ROLE_EQUIVALENTS[title]?.some((equivalent) =>
      currentKey === normalizeFrenchRoleTranslation([equivalent, ...suffix].join(' ')))) continue;
    slots[locale] = translation;
    changed++;
  }
  return changed;
}

export function repairJobTitleSemanticsInPlace(job) {
  if (!job || typeof job !== 'object') return 0;
  let changed = repairMigrosServiceCounterTitleInPlace(job) + repairSecoRoleTitlesInPlace(job)
    + repairFrenchRoleTitlesInPlace(job) + repairBrigadeRoleTitlesInPlace(job);
  // sourceLang describes the body; a borrowed source title may have a different
  // effective language. An original Crew must not be hidden by that locale slot.
  const originalTitle = String(job.title || '').trim();
  const sourceTitle = [originalTitle, ...Object.values(job.titleByLocale || {})]
    .map((value) => String(value || '').trim())
    .find((value) => CREW_TITLE.test(value)) || '';
  if (!CREW_TITLE.test(sourceTitle)) return changed;
  // Require employer evidence, not the translated title itself. A real UN role
  // or an airline's Crew/Besatzung has no restaurant employer anchor.
  if (!isMcDonaldsEmployer(job)) return changed;
  if (BAD_CREW.test(String(job.title || '').trim())) { job.title = sourceTitle; changed++; }
  for (const [locale, title] of Object.entries(job.titleByLocale || {})) {
    if (typeof title !== 'string' || !BAD_CREW.test(title.trim())) continue;
    job.titleByLocale[locale] = sourceTitle;
    changed++;
  }
  return changed;
}

/**
 * "Metzgerei bedient" means a staffed butcher's counter. Require the complete
 * original German title and Migros employer evidence. Fill missing slots,
 * replace source-language copies, and repair the one observed Italian
 * mistranslation; preserve other existing translations, including valid
 * stylistic variants. Qualified source variants (for example "Stv." or a
 * workload suffix) are deliberately left alone so their extra meaning cannot
 * be discarded.
 */
export function repairMigrosServiceCounterTitleInPlace(job) {
  if (!job || typeof job !== 'object') return 0;
  if (!migrosServiceCounterTitleSourceLang(job)) return 0;
  const titleByLocale = job.titleByLocale && typeof job.titleByLocale === 'object'
    ? job.titleByLocale
    : (job.titleByLocale = {});
  const sourceTitle = String(titleByLocale.de ?? job.title ?? '').trim();
  const normalizedSourceTitle = normalizeTitleForMatch(sourceTitle);
  const normalizedKnownBadItTitle = normalizeTitleForMatch(MIGROS_KNOWN_BAD_IT_TITLE);
  let changed = 0;
  for (const [locale, translation] of Object.entries(MIGROS_SERVICE_COUNTER_TRANSLATIONS)) {
    const currentTitle = String(titleByLocale[locale] || '').trim();
    if (currentTitle === translation) continue;
    const normalizedCurrentTitle = normalizeTitleForMatch(currentTitle);
    const isSourceCopy = normalizedCurrentTitle && normalizedCurrentTitle === normalizedSourceTitle;
    const isKnownCorruption = locale === 'it' && normalizedCurrentTitle === normalizedKnownBadItTitle;
    if (normalizedCurrentTitle && !isSourceCopy && !isKnownCorruption) continue;
    titleByLocale[locale] = translation;
    changed++;
  }
  return changed;
}

/**
 * A Migros counter title is German even when `sourceLang` describes a body in
 * another language or is missing. Prefer the populated German locale slot as
 * the source-backed evidence; fall back to the display title only when it is
 * the sole available title field.
 */
export function migrosServiceCounterTitleSourceLang(job) {
  if (!job || typeof job !== 'object') return '';
  // The German slot is the source-backed title even when the display title has
  // already been localized (or otherwise corrupted by a previous pass).
  const sourceTitle = String(job.titleByLocale?.de ?? job.title ?? '').trim();
  if (!sourceTitle || !MIGROS_SERVICE_COUNTER_TITLE.test(sourceTitle)) return '';
  return isMigrosEmployer(job) ? 'de' : '';
}

/** Repair only observed brand corruptions backed by the original employer copy. */
export function repairJobDescriptionBrandsInPlace(job) {
  if (!job || typeof job !== 'object') return 0;
  const source = String(job.descriptionByLocale?.[job.sourceLang] || job.description || '');
  const brand = source.match(/\bMcDonald[’']s\b/i)?.[0];
  const corruptBrand = /\b(?:McDonsons|McDonkey[’']s)\b/gi;
  // If the employer itself wrote this token, it is not translation damage.
  if (!brand || new RegExp(corruptBrand.source, 'i').test(source)) return 0;
  if (!isMcDonaldsEmployer(job)) return 0;
  let changed = 0;
  for (const [locale, text] of Object.entries(job.descriptionByLocale || {})) {
    if (locale === job.sourceLang || typeof text !== 'string') continue;
    const repaired = replaceBrandInProse(text, corruptBrand, brand);
    if (repaired !== text) { job.descriptionByLocale[locale] = repaired; changed++; }
  }
  return changed;
}

export function repairJobTranslationSemanticsInPlace(job) {
  return repairJobTitleSemanticsInPlace(job) + repairJobDescriptionBrandsInPlace(job);
}

function isMcDonaldsEmployer(job) {
  let employerHost = '';
  try { employerHost = new URL(job.url).hostname; } catch {}
  return /\bmcdonald[’']?s\b/i.test(String(job.company || ''))
    || employerHost === 'jobs.mcdonalds.ch';
}

function isMigrosEmployer(job) {
  let employerHost = '';
  try { employerHost = new URL(job.url).hostname; } catch {}
  return /\bmigros\b/i.test(String(job.company || ''))
    || /(?:^|\.)jobs\.migros\.ch$/i.test(employerHost);
}

function normalizeTitleForMatch(value) {
  return String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function replaceBrandInProse(text, pattern, brand) {
  const protectedRanges = [];
  // Quote-aware tags: a > inside an attribute must not expose href/title text.
  for (const match of text.matchAll(/<(?:[^"'<>]|"[^"]*"|'[^']*')*>|https?:\/\/[^\s<>]+/gi)) {
    protectedRanges.push([match.index, match.index + match[0].length]);
  }
  // Markdown destinations may contain balanced parentheses. Protect only the
  // destination, so a visible link label still gets the source-backed repair.
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] !== ']' || text[i + 1] !== '(') continue;
    let depth = 1;
    let end = i + 2;
    for (; end < text.length && depth; end++) {
      if (text[end] === '\\') { end++; continue; }
      if (text[end] === '(') depth++;
      if (text[end] === ')') depth--;
    }
    // An incomplete destination remains protected conservatively to the end.
    protectedRanges.push([i + 1, end]);
    i = end - 1;
  }
  return text.replace(pattern, (match, offset) => protectedRanges.some(
    ([start, end]) => offset < end && offset + match.length > start,
  ) ? match : brand);
}
