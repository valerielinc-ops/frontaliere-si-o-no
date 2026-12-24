/**
 * Professions that exist only as profession × city landings (S14, step 3): no
 * canton page, no Ticino landing, no salary page. Build-only, never imported by
 * browser code; the router knows their slugs from
 * scripts/lib/professionCityShape.mjs (same ids, same order).
 *
 * Matching rule: the title has to name the person, not only the field. So the
 * trades ask for «Schreiner», not «Schreinerei», and «Metallbauer», not
 * «Metallbau»: a project manager or a shop assistant of that field is not one.
 *
 * Names are what a reader sees; `search` is what the job-board search and the
 * alert are asked for (one plain word or two, never «/in»).
 */
import {
  ALL_CANTON_PROFESSION_IDS,
  professionRoleKeywordAny,
  type AnyProfessionId,
  type ProfessionLocale,
} from './professionLandingsData';

export const CITY_ONLY_PROFESSION_IDS = [
  'venditore',
  'medico',
  'capoprogetto',
  'consulente-clientela',
  'informatico',
  'metalcostruttore',
  'falegname',
  'tecnico-di-servizio',
  'responsabile-negozio',
  'magazziniere',
  'giardiniere',
  'assistente-medico',
  'docente',
  'idraulico',
  'meccatronico',
  'consulente-vendita',
  'installatore-riscaldamento',
  'pittore',
  'carpentiere',
  'operatore-di-impianti',
  'capocantiere',
  'assistente-in-farmacia',
  'lattoniere',
  'tso-strumentista',
  'giurista',
  'ricercatore',
  'segretaria-medica',
  'gruista',
  'progettista',
  'gessatore',
  'panettiere',
  'custode',
  'risorse-umane',
  'laboratorista',
  'acquisitore',
  'disegnatore',
  'aiuto-cucina',
  'economia-domestica',
  'controller',
  'ergoterapista',
  'carrozziere',
] as const;
export type CityOnlyProfessionId = (typeof CITY_ONLY_PROFESSION_IDS)[number];

/** Every profession the city family covers: the canton family's, then these. */
export type ProfessionCityId = AnyProfessionId | CityOnlyProfessionId;
export const ALL_PROFESSION_CITY_IDS: readonly ProfessionCityId[] = [
  ...ALL_CANTON_PROFESSION_IDS,
  ...CITY_ONLY_PROFESSION_IDS,
];

const CITY_ONLY_SET: ReadonlySet<string> = new Set(CITY_ONLY_PROFESSION_IDS);
export function isCityOnlyProfessionId(id: ProfessionCityId): id is CityOnlyProfessionId {
  return CITY_ONLY_SET.has(id);
}

type PerLocale = Readonly<Record<ProfessionLocale, string>>;

export interface CityOnlyRole {
  readonly slugs: PerLocale;
  readonly names: PerLocale;
  readonly search: PerLocale;
  readonly title: RegExp;
  readonly exclude?: RegExp;
  /** Cut out of the title before `title` reads it. */
  readonly ignore?: RegExp;
}

const per = (it: string, en: string, de: string, fr: string): PerLocale => ({ it, en, de, fr });

/** «Schreiner/in als Personalberater/in» is a recruiting job, whatever trade it asks for. */
const RECRUITING_PITCH = /als\s+personalberat/iu;

function role(
  slugs: PerLocale,
  names: PerLocale,
  search: PerLocale,
  title: RegExp,
  exclude?: RegExp,
  ignore?: RegExp,
): CityOnlyRole {
  const source = exclude ? `${exclude.source}|${RECRUITING_PITCH.source}` : RECRUITING_PITCH.source;
  return { slugs, names, search, title, exclude: new RegExp(source, 'iu'), ...(ignore ? { ignore } : {}) };
}

/**
 * «mit Projektleitung» is one duty of another job: the noun counts only when no
 * such preposition introduces it. A lookbehind would say this, but the module
 * ships to the browser and older Safari cannot parse one.
 */
const asDutyOfAnotherJob = (noun: string): RegExp =>
  new RegExp(`(?:für|mit|inkl\\.?|und|&)\\s+(?:\\S+\\s+)?${noun}`, 'giu');

/** The recruiting job itself keeps those titles. */
function recruitingRole(slugs: PerLocale, names: PerLocale, search: PerLocale, title: RegExp): CityOnlyRole {
  return { slugs, names, search, title };
}

export const CITY_ONLY_ROLES: Readonly<Record<CityOnlyProfessionId, CityOnlyRole>> = {
  venditore: role(
    per('addetto-vendita', 'sales-assistant', 'verkaeufer', 'vendeur'),
    per('Addetto alle vendite', 'Sales assistant', 'Verkäufer', 'Vendeur'),
    per('venditore', 'sales', 'verkäufer', 'vendeur'),
    /(verkäufer|verkaeufer)|(?:^|[^\p{L}])(venditor[ei]|venditric|commess[oaie](?!\p{L})|vendeu[rs]|sales assistant|shop assistant|retail assistant|kassier|cassier[aei](?!\p{L})|caissi[eè]r)|detailhandels?(?:fach|assist|profi)|detailhandel e(?:ba|fz)|commerce de d[ée]tail|commercio al dettaglio|verkaufs(?:mitarbeit|personal|aushilfe|assistent)|mitarbeit\S*\s+(?:im\s+)?(?:verkauf|kasse)(?!\p{L})|addett[oaie](?:\/\p{L}+)?\s+(?:alla\s+|alle\s+)?vendit|allrounder\S*\s+supermarkt|mitarbeit\S*\s+(?:backwaren|food(?![a-z])|non[- ]?food)|fachleit\S*\s+(?:food|non[- ]?food)|gestionnaire de vente|(?:lernende\S*|lehrstelle|lehre|vorlehre)\s+(?:\S+\s+){0,2}detailhandel/iu,
    /aussendienst|verkaufsinnendienst|lehrperson|lehrer|enseignant|(?:^|[^\p{L}])(filialleit|store manager|leiter(?:in)?(?!\p{L}))/iu,
  ),
  medico: role(
    per('medico', 'doctor', 'arzt', 'medecin'),
    per('Medico', 'Doctor', 'Arzt', 'Médecin'),
    per('medico', 'doctor', 'arzt', 'médecin'),
    // «médecine» is the department, not the doctor.
    /assistenzarzt|assistenzärzt|oberarzt|oberärzt|facharzt|fachärzt|chefarzt|chefärzt|kaderarzt|kaderärzt|(?:^|[^\p{L}])(arzt|ärztin)(?!\p{L})|leitende[rn]? (?:ärzt|arzt)|spitalarzt|hausarzt|hausärzt|stationsarzt|médecin(?!e)|chef\S* (?:ou cheffe )?de clinique|(?:^|[^\p{L}])physician(?!\p{L})|psychiatre|(?:^|[^\p{L}])(?:medico|medica)(?:\/\p{L}+)?\s+(?:assistente|capoclinica|aggiunt|quadro|specialista|chirurg|di\s+(?:famiglia|reparto|base))|capoclinica|(?:^|[^\p{L}])primario(?!\p{L})|^\s*medico(?!\p{L})/iu,
    /praxisassistent|sekretär|secrétaire|segretari|tierärzt|tierarzt|zahnarzt|zahnärzt|unterassistent|studierende|dentiste|medico dentista|v[ée]t[ée]rinaire|veterinari/iu,
  ),
  capoprogetto: role(
    per('capoprogetto', 'project-manager', 'projektleiter', 'chef-de-projet'),
    per('Capoprogetto', 'Project manager', 'Projektleiter', 'Chef de projet'),
    per('project manager', 'project manager', 'projektleiter', 'chef de projet'),
    // «mit Projektleitung» is one duty of another job: the noun «Projektleitung»
    // counts only when no such preposition introduces it.
    /projektleite|projektleiter|projektleitung(?!s)|(?:^|[^\p{L}])project manager|chef(?:fe)?(?:\s*\/\s*\p{L}+)? de projet|capo ?progetto|responsabile (?:di |del )?progett/iu,
    undefined,
    asDutyOfAnotherJob('projektleitung(?!s)'),
  ),
  'consulente-clientela': role(
    per('consulente-clientela', 'client-advisor', 'kundenberater', 'conseiller-clientele'),
    per('Consulente alla clientela', 'Client advisor', 'Kundenberater', 'Conseiller clientèle'),
    per('consulente clientela', 'client advisor', 'kundenberater', 'conseiller clientèle'),
    /kunden?\S{0,3}berat(?:er|end)|kund(?:en|inn)\S*berater|versicherungsberat|finanzberat|vorsorge- und finanz|vorsorgeberat|conseiller\S* (?:à la |en )?(?:clientèle|assurance|prévoyance|financier)|consulente (?:alla |per la )?(?:clientela|assicurativ|previdenz|finanziar)|client advisor|client adviser|relationship manager|customer advisor/iu,
  ),
  informatico: role(
    per('informatico', 'it-specialist', 'informatiker', 'informaticien'),
    per('Informatico', 'IT specialist', 'Informatiker', 'Informaticien'),
    per('informatico', 'software', 'informatiker', 'informatique'),
    /informatiker|informaticien|informatico|(?:^|[^\p{L}])(?:software[- ]?(?:entwickler|engineer|developer)|(?:java|web|full[- ]?stack|back[- ]?end|front[- ]?end|\.net|c\+\+)[- ]?(?:entwickler|developer)|developer(?!\p{L})|développeu[rs]|sviluppator|IT[- ](?:mitarbeit|support|supporter|spezialist|specialist|consultant|techniker|system|administrator|engineer)|ICT[- ](?:fach|system|berater|spezialist|specialist|supporter|engineer)|cloud (?:engineer|consultant|architect)|data (?:engineer|architect|scientist))|(?:web|applikations|application)[- ]?(?:entwickler|developer)|systemadministrator|system(?:s)?[- ]?(?:administrator|engineer)|linux[- ]system|system[- ]?spezialist\S*\s+ict|devops|cyber[- ]?security (?:engineer|analyst|specialist|architect|consultant)|technischer support|data ?center technician|fullstack|full[- ]stack/iu,
    /(?:product|business|people|real[- ]estate|market|talent|apparel|organi[sz]ational|key account)\s+develop|developer publications|développeu\S+ (?:commercial|d.affaires)|sales|business develop/iu,
  ),
  metalcostruttore: role(
    per('metalcostruttore', 'metalworker', 'metallbauer', 'constructeur-metallique'),
    per('Metalcostruttore', 'Metalworker', 'Metallbauer', 'Constructeur métallique'),
    per('metalcostruttore', 'metalworker', 'metallbauer', 'constructeur métallique'),
    /metallbau(?:er|praktik|monteur|meister|schlosser)|metalcostruttor|costruttore metallic|carpentiere metallic|constructeu?r(?:\S*\s*\/\s*constructrice)? métallique|constructrice métallique|apparatebauer|serrurier|schlosser|metal ?worker/iu,
    /zeichner|dessinateur|disegnator/iu,
  ),
  falegname: role(
    per('falegname', 'joiner', 'schreiner', 'menuisier'),
    per('Falegname', 'Joiner', 'Schreiner', 'Menuisier'),
    per('falegname', 'joiner', 'schreiner', 'menuisier'),
    // «Schreinerei», «falegnameria» and «menuiserie» are workshops.
    /schreiner(?!ei)|tischler(?!ei)|falegname(?!ria)|menuisier|[ée]b[ée]niste|(?:^|[^\p{L}])joiner(?!\p{L})|cabinet ?maker/iu,
    /educator|sozialpädagog|arbeitsagog|erzieher|éducat/iu,
  ),
  'tecnico-di-servizio': role(
    per('tecnico-di-servizio', 'service-technician', 'servicetechniker', 'technicien-de-service'),
    per('Tecnico di servizio', 'Service technician', 'Servicetechniker', 'Technicien de service'),
    per('tecnico servizio', 'service technician', 'servicetechniker', 'technicien de service'),
    /service-?\s?techniker|servicetechnik|service[- ]?monteur|service technician|field service (?:engineer|technician)|technicien\S* (?:de |d[eu] )?(?:maintenance|service|sav)|tecnic[oi](?:\/\p{L}+)?\s+(?:di\s+|del\s+|addett\S+\s+(?:al)?l?a?\s*)?(?:assistenza|servizio|manutenzion)|instandhaltungs?[- ]?(?:fach|mechanik|techniker|mitarbeit|spezialist)|maintenance technician|wartungstechnik/iu,
  ),
  'responsabile-negozio': role(
    per('responsabile-di-filiale', 'store-manager', 'filialleiter', 'gerant-de-magasin'),
    per('Responsabile di filiale', 'Store manager', 'Filialleiter', 'Gérant de magasin'),
    per('responsabile filiale', 'store manager', 'filialleiter', 'gérant de magasin'),
    /ladenleit|filialleit|filialführ|marktleit|rayonleit|(?:^|[^\p{L}])(store|shop) ?(manager|leiter)|gérante? de (?:magasin|boutique)|responsable (?:de |du )?(?:magasin|boutique|rayon|succursale|point de vente)|responsabile (?:di |del )?(?:negozio|filiale|punto vendita|reparto vendita)|gerente di (?:negozio|filiale)|boutique manager/iu,
    /generalagentur/iu,
  ),
  magazziniere: role(
    per('magazziniere', 'warehouse-operative', 'logistiker', 'logisticien'),
    per('Magazziniere', 'Warehouse operative', 'Logistiker', 'Logisticien'),
    per('magazziniere', 'warehouse', 'logistiker', 'logisticien'),
    /magaziner|magazzinier|logistik(?:er|assistent|praktiker|mitarbeit|fachfrau|fachmann)|logisticien|lagerist|lagermitarbeit|mitarbeit\S*\s+(?:in\s+der\s+)?(?:transport)?logistik(?!\p{L})|kommissionier|warehouse (?:operative|operator|associate|worker|clerk|employee)|magasinier|addett[oaie](?:\/\p{L}+)?\s+(?:al(?:la)?\s+)?(?:logistica|magazzino)|ausiliari\S+ (?:di )?logistic|préparateur de commandes|staplerfahrer|carrellista/iu,
  ),
  giardiniere: role(
    per('giardiniere', 'gardener', 'gaertner', 'jardinier'),
    per('Giardiniere', 'Gardener', 'Gärtner', 'Jardinier'),
    per('giardiniere', 'gardener', 'gärtner', 'jardinier'),
    /g(?:ä|ae)rtner(?!ei)|giardinier|jardinier|paysagiste|(?:^|[^\p{L}])gardener|florovivaist/iu,
  ),
  'assistente-medico': role(
    per('assistente-medico', 'medical-practice-assistant', 'praxisassistentin', 'assistant-medical'),
    per('Assistente di studio medico', 'Medical practice assistant', 'MPA', 'Assistant médical'),
    per('assistente medico', 'medical practice assistant', 'praxisassistent', 'assistant médical'),
    /praxisassistent|praxiskoordinator|praxisassistenz|(?:^|[^\p{L}])mpa(?!\p{L})|assistente? (?:di|dello|in) studio medico|assistant\S{0,4} médical|medical (?:practice )?assistant/iu,
    /dental|zahn|tierarzt|tiermed|tierklinik|kleintier|v[ée]t[ée]rinaire|veterin/iu,
  ),
  docente: role(
    per('docente', 'teacher', 'lehrperson', 'enseignant'),
    per('Docente', 'Teacher', 'Lehrperson', 'Enseignant'),
    per('docente', 'teacher', 'lehrperson', 'enseignant'),
    /lehrperson|lehrkraft|(?:^|[^\p{L}])lehrer(?:in)?(?!\p{L})|(?:fach|klassen|primar|sekundar|berufsschul)lehr(?:er|person)|enseignant|(?:^|[^\p{L}])docent[ei](?!\p{L})|insegnant|(?:^|[^\p{L}])teacher|heilpädagog/iu,
  ),
  idraulico: role(
    per('idraulico', 'plumber', 'sanitaerinstallateur', 'installateur-sanitaire'),
    per('Idraulico', 'Plumber', 'Sanitärinstallateur', 'Installateur sanitaire'),
    per('idraulico', 'plumber', 'sanitärinstallateur', 'installateur sanitaire'),
    /sanitär[- ]?(?:service[- ]?)?(?:installat|monteur|techniker)|sanitärfach(?!berat|handel)|idraulic[oi](?!\p{L})|installator[ei](?:\/\p{L}+)?\s+(?:di\s+impianti\s+)?sanitar|plombier|installat(?:eur|rice)\S*(?:\s*\/\s*\S+)?\s+(?:en )?sanitaire|monteur sanitaire|(?:^|[^\p{L}])plumber|haustechnikpraktiker\S*\s*\(?\s*sanitär/iu,
    /planer|zeichner|dessinateur|ingenieur|ingegner|verkauf|(?:meccanico|oleodinamico)(?:\s+ed?)?\s+idraulic/iu,
  ),
  meccatronico: role(
    per('meccatronico-auto', 'car-mechatronics-technician', 'automobil-mechatroniker', 'mecatronicien-automobile'),
    per('Meccatronico d’auto', 'Car mechatronics technician', 'Automobil-Mechatroniker', 'Mécatronicien d’automobiles'),
    per('meccatronico', 'mechatronics', 'automobil-mechatroniker', 'mécatronicien'),
    /auto(?:mobil)?[- ]?(?:mechatronik|mechaniker)|automobil[- ]?(?:fachm|fachfrau|fach\/|assistent)|fahrzeugmechan|kfz[- ]?mechatronik|mécatronicien\S* (?:d.|en )automobiles?|mécanicien\S* (?:en maintenance )?(?:d.)?automobiles?|meccatronic[oi] (?:d.)?(?:auto|di auto|di veicoli)|meccanico (?:d.)?auto(?!ma)|automotive technician/iu,
    /luftfahr|schienenfahr/iu,
  ),
  'consulente-vendita': role(
    per('consulente-di-vendita', 'sales-consultant', 'verkaufsberater', 'conseiller-de-vente'),
    per('Consulente di vendita', 'Sales consultant', 'Verkaufsberater', 'Conseiller de vente'),
    per('consulente vendita', 'sales consultant', 'verkaufsberater', 'conseiller de vente'),
    /verkaufsberat|verkauf\S*[^,;]{0,20}aussendienst|aussendienst[^,;]{0,12}verkauf|conseill(?:er|ère)\S*(?:\s*\/\s*\S+)? (?:de |en )?vente|consulente (?:di |alle )?vendit|sales (?:representative|consultant|advisor|adviser|executive)|rappresentante (?:di )?(?:vendit|commercio)|commercial terrain/iu,
    /(?:^|[^\p{L}])leiter(?:in)?(?!\p{L})|verkaufsleit|sales manager/iu,
  ),
  'installatore-riscaldamento': role(
    per('installatore-riscaldamento', 'heating-technician', 'heizungsinstallateur', 'chauffagiste'),
    per('Installatore di riscaldamenti', 'Heating technician', 'Heizungsinstallateur', 'Chauffagiste'),
    per('riscaldamento', 'heating', 'heizungsinstallateur', 'chauffagiste'),
    /heizungs?[- ]?(?:installat|monteur|techniker)|chauffagiste|installat(?:eur|rice)\S*(?:\s*\/\s*\S+)?\s+(?:en )?chauffage|installator[ei] (?:di )?(?:impianti )?(?:di )?riscaldament|heating (?:technician|installer|engineer)/iu,
    /planer|zeichner|ingenieur/iu,
  ),
  pittore: role(
    per('imbianchino', 'painter', 'maler', 'peintre'),
    per('Imbianchino', 'Painter', 'Maler', 'Peintre'),
    per('pittore', 'painter', 'maler', 'peintre'),
    /(?:(?:^|[^\p{L}])|flach|bau|industrie|spritz)maler(?!ei|betrieb|geschäft|firma|unternehm)|imbianchin|pittor[ei](?!\p{L})|peintre|(?:^|[^\p{L}])painter/iu,
    /kunstmaler|carross|carrozz|industrielackier/iu,
  ),
  carpentiere: role(
    per('carpentiere-in-legno', 'carpenter', 'zimmermann', 'charpentier'),
    per('Carpentiere in legno', 'Carpenter', 'Zimmermann', 'Charpentier'),
    per('carpentiere', 'carpenter', 'zimmermann', 'charpentier'),
    /zimmermann|zimmerin(?![a-z])|zimmerinnen|zimmerleute|zimmerer|holzbau(?:er|[- ]?vorarbeiter|[- ]?monteur|[- ]?polier|bearbeiter)|charpentier|(?:^|[^\p{L}])carpenter|(?:^|[^\p{L}])carpentier[ei](?!\p{L})/iu,
    // In Italian «carpentiere» alone is also the metal and the formwork trade.
    /metallic|(?:^|[^\p{L}])in ferro(?!\p{L})|casser/iu,
  ),
  'operatore-di-impianti': role(
    per('operatore-di-impianti', 'machine-operator', 'anlagenfuehrer', 'conducteur-de-machines'),
    per('Operatore di impianti', 'Machine operator', 'Anlagenführer', 'Conducteur de machines'),
    per('operatore impianti', 'machine operator', 'anlagenführer', 'conducteur'),
    /anlagen?führer|anlagenoperator|maschinenführer|conducteur\S*(?:\s*\/\s*\S+)? (?:de ligne|de machine|d.installation)|conduttore (?:di )?(?:impianti|macchine|linea)|machine operator/iu,
    /baumaschinen/iu,
  ),
  capocantiere: role(
    per('capocantiere', 'site-manager', 'bauleiter', 'conducteur-de-travaux'),
    per('Capocantiere', 'Site manager', 'Bauleiter', 'Conducteur de travaux'),
    per('capocantiere', 'site manager', 'bauleiter', 'conducteur de travaux'),
    // «bauleitender Monteur» is a lead fitter and «für Bauleitung» a duty.
    /bauleite(?!nd)|bauleitung|bauführer|baupolier|(?:^|[^\p{L}])polier(?!\p{L})|holzbau-?polier|capocantiere|capo cantiere|direttore (?:dei )?lavori|conducteur\S*(?:\s*\/\s*\S+)? de travaux|chef de chantier|site manager/iu,
    undefined,
    asDutyOfAnotherJob('bauleitung'),
  ),
  'assistente-in-farmacia': role(
    per('assistente-di-farmacia', 'pharmacy-assistant', 'fachperson-apotheke', 'assistant-en-pharmacie'),
    per('Assistente di farmacia', 'Pharmacy assistant', 'Fachperson Apotheke', 'Assistant en pharmacie'),
    per('assistente farmacia', 'pharmacy assistant', 'apotheke', 'assistant en pharmacie'),
    /assistente? (?:in |di )?farmacia|assistant\S*(?:\s*\/\s*\S+)? en pharmacie|fach(?:frau|mann|person)(?:\s*[\/:*_]\s*-?\s*(?:frau|mann))?\s+apotheke|apothekenfach|pharma[- ]?assistent/iu,
  ),
  lattoniere: role(
    per('lattoniere', 'sheet-metal-worker', 'spengler', 'ferblantier'),
    per('Lattoniere', 'Sheet metal worker', 'Spengler', 'Ferblantier'),
    per('lattoniere', 'sheet metal', 'spengler', 'ferblantier'),
    /spengler(?!ei|arbeit)|lattonier|ferblantier/iu,
    /carross|carrozz/iu,
  ),
  'tso-strumentista': role(
    per('tecnico-di-sala-operatoria', 'operating-theatre-technician', 'operationstechnik', 'technicien-salle-operation'),
    per('Tecnico di sala operatoria', 'Operating theatre technician', 'Fachperson Operationstechnik', 'Technicien au bloc opératoire'),
    per('sala operatoria', 'operating theatre', 'operationstechnik', 'salle d’opération'),
    /operationstechnik|technicien\S*(?:\s*\/\s*\S+)? en salle d.opération|tecnic[oi](?:\/\p{L}+)? di sala operatoria|(?:^|[^\p{L}])tsoa?(?!\p{L})/iu,
  ),
  giurista: role(
    per('giurista', 'lawyer', 'jurist', 'juriste'),
    per('Giurista', 'Lawyer', 'Jurist', 'Juriste'),
    per('giurista', 'legal', 'jurist', 'juriste'),
    /jurist|rechtsanw|legal counsel|avvocat|avocat(?!\p{L})|(?:^|[^\p{L}])notar(?!\p{L})|gerichtsschreib|(?:^|[^\p{L}])lawyer/iu,
    /paralegal/iu,
  ),
  ricercatore: role(
    per('ricercatore', 'researcher', 'forscher', 'chercheur'),
    per('Ricercatore', 'Researcher', 'Forscher', 'Chercheur'),
    per('ricercatore', 'research', 'forschung', 'chercheur'),
    // A «wissenschaftlicher Mitarbeiter» of an office is not a researcher.
    /postdoc|post-doc|(?:^|[^\p{L}])phd(?!\p{L})|doktorand|doctoral (?:position|student|researcher|candidate|fellow)|ricercator|ricercatric|chercheu[rs]|researcher|research (?:scientist|associate|fellow|assistant)|(?:^|[^\p{L}])forscher/iu,
  ),
  'segretaria-medica': role(
    per('segretaria-medica', 'medical-secretary', 'arztsekretaerin', 'secretaire-medicale'),
    per('Segretaria medica', 'Medical secretary', 'Arztsekretärin', 'Secrétaire médicale'),
    per('segretaria medica', 'medical secretary', 'arztsekretär', 'secrétaire médicale'),
    /arztsekret|arzt- und spitalsekret|spitalsekret|secrétaire\S* médical|segretari[oa](?:\/\p{L}+)? medic|medical secretary/iu,
  ),
  gruista: role(
    per('gruista', 'crane-operator', 'kranfuehrer', 'grutier'),
    per('Gruista e macchinista', 'Crane and plant operator', 'Kran- und Baumaschinenführer', 'Grutier et machiniste'),
    per('gruista', 'crane operator', 'kranführer', 'grutier'),
    /kranführer|pneukranfahrer|camion[- ]grue(?!\p{L})|baumaschinenführer|baumaschinist|maschinist(?:(?!maschinist).)*(?:\bM[1-7]\b|bagger|belag|walze|tiefbau|kran)|grutier|gruista|(?:^|[^\p{L}])machiniste|operatore (?:di )?macchine (?:da cantiere|edili)|crane operator/iu,
    /schreiner|menuisier|falegnam|offset|imprim|th[ée][âa]tre/iu,
  ),
  progettista: role(
    per('progettista', 'design-draughtsperson', 'konstrukteur', 'dessinateur-constructeur'),
    per('Progettista', 'Design draughtsperson', 'Konstrukteur', 'Dessinateur-constructeur'),
    per('progettista', 'design engineer', 'konstrukteur', 'dessinateur'),
    /konstrukteur|progettist|design engineer|dessinateu\S*[- ]constructeur/iu,
    /lehrperson|enseignant/iu,
  ),
  gessatore: role(
    per('gessatore', 'plasterer', 'gipser', 'platrier'),
    per('Gessatore', 'Plasterer', 'Gipser', 'Plâtrier'),
    per('gessatore', 'plasterer', 'gipser', 'plâtrier'),
    /gipser(?!ei|geschäft)|gessator|pl[âa]trier|stuccator|trockenbau(?:er|[- ]?monteur)/iu,
  ),
  panettiere: role(
    per('panettiere', 'baker', 'baecker', 'boulanger'),
    per('Panettiere', 'Baker', 'Bäcker', 'Boulanger'),
    per('panettiere', 'baker', 'bäcker', 'boulanger'),
    // «Bäckerei» and «boulangerie» are shops and departments.
    /b(?:ä|ae)cker(?!ei)|konditor(?!ei)|confiseur|boulanger(?!ie)|boulangère|p[âa]tissi(?:er(?!\p{L}*ie)|ère)|panettier|pasticcier|(?:^|[^\p{L}])baker(?!\p{L})/iu,
    /vente|vendeu|verkäufer|verkauf|detailhandel|chauffeur|livraison|responsable de rayon/iu,
  ),
  custode: role(
    per('custode', 'caretaker', 'hauswart', 'concierge'),
    per('Custode', 'Caretaker', 'Hauswart', 'Concierge'),
    per('custode', 'caretaker', 'hauswart', 'concierge'),
    /(?:fach(?:frau|mann|person)\S*(?:\s+(?:in\s+)?|\s*-?\s*))betriebsunterhalt|unterhaltspraktik|hauswart(?!ung)|mitarbeit\S*\s+(?:in\s+der\s+)?hauswartung|hausmeister|(?:^|[^\p{L}])concierge(?!\p{L})|custode|portinai|agente?\S* d.exploitation|facility (?:worker|caretaker)|caretaker/iu,
    // A hotel concierge looks after guests, not after the building.
    /automatiker|polymechaniker|night|notturno|nuit|h[ôo]tel|albergo|guest|r[ée]ception|œnologue|experience|backoffice|palace/iu,
  ),
  'risorse-umane': recruitingRole(
    per('specialista-risorse-umane', 'hr-specialist', 'hr-fachperson', 'specialiste-rh'),
    per('Specialista risorse umane', 'HR specialist', 'HR-Fachperson', 'Spécialiste RH'),
    per('risorse umane', 'human resources', 'personal', 'ressources humaines'),
    /(?:^|[^\p{L}])hr[- ](?:manager|business|fach|generalist|assistant|assistent|berat|specialist)|recruit(?:er|ing|ment)|personal(?:berat|fach|assistent)|human resources|risorse umane|ressources humaines|talent acquisition/iu,
  ),
  laboratorista: role(
    per('laboratorista', 'laboratory-technician', 'laborant', 'laborantin'),
    per('Laboratorista', 'Laboratory technician', 'Laborant', 'Laborantin'),
    per('laboratorista', 'laboratory technician', 'laborant', 'laborantin'),
    /(?:^|[^\p{L}])(?:laborant|laboratorist|lab technician|laboratory technician|technicien\S*(?:\s*\/\s*\S+)? de laboratoire|biomedizinische\S* analytik|BMA(?!\p{L}))/iu,
  ),
  acquisitore: role(
    per('addetto-acquisti', 'buyer', 'einkaeufer', 'acheteur'),
    per('Addetto acquisti', 'Buyer', 'Einkäufer', 'Acheteur'),
    per('acquisti', 'buyer', 'einkäufer', 'acheteur'),
    /einkäufer|(?:^|[^\p{L}])(?:buyer|acheteu|acquisitor|approvisionneu|responsabile acquisti|addett\S+ acquisti|procurement (?:manager|specialist|officer|lead|coordinator|consultant|category manager))|(?:strateg|operativ)\S* einkauf/iu,
    /media buyer|legal counsel|controller|analyst|auditor/iu,
  ),
  disegnatore: role(
    per('disegnatore', 'draughtsperson', 'zeichner', 'dessinateur'),
    per('Disegnatore', 'Draughtsperson', 'Zeichner', 'Dessinateur'),
    per('disegnatore', 'drafter', 'zeichner', 'dessinateur'),
    /zeichner|dessinateu|dessinatrice|disegnator|draughts|draftsman/iu,
    /lehrperson|lehrer|enseignant/iu,
  ),
  'aiuto-cucina': role(
    per('aiuto-cucina', 'kitchen-assistant', 'kuechenhilfe', 'aide-de-cuisine'),
    per('Aiuto cucina', 'Kitchen assistant', 'Küchenhilfe', 'Aide de cuisine'),
    per('aiuto cucina', 'kitchen assistant', 'küche', 'aide de cuisine'),
    /(?:^|[^\p{L}])(?:aiuto[- ]cuoc|aiuto[- ]cucina|addett\S+ (?:alla |di )?cucina|lavapiatti|plongeu|küchenangestellt|küchenhilfe|küchenmitarbeit|mitarbeit\S*\s+(?:in\s+(?:der\s+)?)?küche(?!\p{L})|kitchen (?:assistant|helper|porter)|commis de cuisine|aide[- ]de cuisine|collaborat\S+ (?:de )?cuisine|abwasch)/iu,
  ),
  'economia-domestica': role(
    per('addetto-economia-domestica', 'housekeeping-assistant', 'hauswirtschaft', 'gestionnaire-en-intendance'),
    per('Addetto all’economia domestica', 'Housekeeping assistant', 'Fachperson Hauswirtschaft', 'Gestionnaire en intendance'),
    per('economia domestica', 'housekeeping', 'hauswirtschaft', 'intendance'),
    /(?:^|[^\p{L}])(?:hotellerie[- ]?hauswirtschaft|mitarbeit\S*\s+(?:in\s+der\s+)?hauswirtschaft|fach\S+ hauswirtschaft|intendance|économie (?:domestique|familiale)|economia domestica|lingerie|wäscherei|lavanderia|blanchisserie|housekeep|gouvernante)/iu,
  ),
  controller: role(
    per('controller', 'financial-controller', 'controlling-fachperson', 'controleur-de-gestion'),
    per('Controller', 'Financial controller', 'Controller', 'Contrôleur de gestion'),
    per('controller', 'controller', 'controller', 'controller'),
    // «Leiter Controlling» names the department, not a controller.
    /(?:^|[^\p{L}])(?:(?:bereichs|produktions)?controller(?!\p{L})|contrôleu\S*(?:\s*\/\s*\S+)? de gestion|controllore di gestione|controlling[- ]?(?:fach(?:person|mann|frau)|spezialist|specialist|expert))/iu,
    /domain controller|document|qualit|quality|software|hardware|firmware|engineer|entwickler|developer|flight|traffic/iu,
  ),
  ergoterapista: role(
    per('ergoterapista', 'occupational-therapist', 'ergotherapeut', 'ergotherapeute'),
    per('Ergoterapista', 'Occupational therapist', 'Ergotherapeut', 'Ergothérapeute'),
    per('ergoterapista', 'occupational therapist', 'ergotherapeut', 'ergothérapeute'),
    /ergotherap|ergoterap|ergothérap|occupational therap/iu,
  ),
  carrozziere: role(
    per('carrozziere', 'car-body-repairer', 'carrosseriefachmann', 'carrossier'),
    per('Carrozziere', 'Car body repairer', 'Carrosseriefachmann', 'Carrossier'),
    per('carrozziere', 'car body', 'carrosserie', 'carrossier'),
    /carrosserie|carrossier|carrozzier|carrozzeria/iu,
  ),
};

/** Role segment of a city page URL. */
export function professionCityRoleSlug(locale: ProfessionLocale, id: ProfessionCityId): string {
  return isCityOnlyProfessionId(id) ? CITY_ONLY_ROLES[id].slugs[locale] : professionRoleKeywordAny(locale, id);
}
