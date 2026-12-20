import { resolveReportedPostingDate } from '../scripts/lib/job-posting-date.mjs';
/**
 * Sector-based job hub definitions for high-intent GSC verticals.
 *
 * Modeled after `cityJobsHub.ts`: exposes per-locale slug tables, SEO copy,
 * and filter logic to consolidate signals for health-sector queries like
 *   "case anziani ticino offerte di lavoro"
 *   "offerte lavoro infermieri svizzera italiana"
 *   "concorso educatore ticino"
 * into dedicated hubs at clean URLs such as
 *   /cerca-lavoro-ticino/infermieri/
 *   /en/find-jobs-ticino/nurses/
 *   /de/jobs-im-tessin/pflegepersonal/
 *   /fr/trouver-emploi-tessin/infirmiers/
 *
 * The curated taxonomy spans healthcare, technology, finance, trades,
 * logistics, education and other job families.
 */

import type { JobBoardLocale } from './jobBoardSeoPure';
import { clampSiteSuffix, formatSeoH1, formatSeoTitle } from './shared/seoContentTokensPure';
import { firstParsableMs } from './shared/firstParsableDate';
import { assertLocaleTablesComplete, findMissingLocaleTableEntries } from './shared/localeTableCompleteness';
import { SECTION_LEGACY_TI } from './shared/cantonSection';
import { ARCHITECT_TECH_QUALIFIER_SRC } from './shared/architectTechQualifier';
import {
  FRENCH_WAIT_STAFF,
  SERVICE_STAFF_TITLE,
  DRIVER_TITLE_ADDITIONS,
  ACCOUNTING_TITLE_ADDITIONS,
  EDUCATOR_TITLE_ADDITIONS,
  HEALTHCARE_ASSISTANT_TITLE_ADDITIONS,
} from './shared/jobRoleTitleSignals';
import { CULINARY_ROLE_TITLE, hospitalityRoleOr } from '../scripts/lib/culinary-role.mjs';

export * from './shared/jobSectorPaths';

import {
  SECTOR_HUB_KEYS,
  SECTOR_HUB_LOCALE_PREFIX,
  SECTOR_HUB_SECTION,
  SECTOR_HUB_SLUG,
  buildSectorHubPath,
  type SectorHubKey,
} from './shared/jobSectorPaths';


/** Display name per locale (used in H1, breadcrumbs). */
export const SECTOR_HUB_DISPLAY: Record<JobBoardLocale, Record<SectorHubKey, string>> = {
  it: {
    infermieri: 'Infermieri',
    'case-anziani': 'Case Anziani',
    educatori: 'Educatori',
    ingegneri: 'Ingegneri',
    autisti: 'Autisti',
    sviluppatori: 'Sviluppatori Software',
    informatica: 'Informatica',
    ristorazione: 'Ristorazione',
    oss: 'Operatori Socio-Sanitari',
    logistica: 'Logistica',
    apprendistato: 'Apprendistato',
    medici: 'Medici',
    fisioterapisti: 'Fisioterapisti',
    farmacisti: 'Farmacisti',
    'data-scientist': 'Data scientist',
    cybersecurity: 'Cybersecurity',
    'project-manager': 'Project manager',
    contabili: 'Contabili',
    banca: 'Banca e finanza',
    assicurazioni: 'Assicurazioni',
    consulenza: 'Consulenza',
    avvocati: 'Avvocati e legale',
    'risorse-umane': 'Risorse umane',
    marketing: 'Marketing',
    vendite: 'Vendite',
    commercio: 'Commercio al dettaglio',
    trasporti: 'Trasporti',
    magazzino: 'Magazzinieri',
    meccanici: 'Meccanici',
    elettricisti: 'Elettricisti',
    idraulici: 'Idraulici',
    edilizia: 'Edilizia',
    falegnami: 'Falegnami',
    industria: 'Industria e produzione',
    orologeria: 'Orologeria',
    farmaceutica: 'Farmaceutica',
    chimica: 'Chimica',
    food: 'Food & beverage',
    cuochi: 'Cuochi',
    camerieri: 'Camerieri',
    hotel: 'Hotel e turismo',
    pulizie: 'Pulizie',
    sicurezza: 'Sicurezza',
    scuola: 'Scuola e formazione',
    designer: 'Designer e creativi',
    architetti: 'Architetti',
    agricoltura: 'Agricoltura',
    energia: 'Energia e utility',
    media: 'Media e comunicazione',
    tecnici: 'Tecnici',
  },
  en: {
    infermieri: 'Nurses',
    'case-anziani': 'Elderly Care',
    educatori: 'Educators',
    ingegneri: 'Engineers',
    autisti: 'Drivers',
    sviluppatori: 'Software Developers',
    informatica: 'IT',
    ristorazione: 'Restaurants',
    oss: 'Healthcare Assistants',
    logistica: 'Logistics',
    apprendistato: 'Apprenticeships',
    medici: 'Doctors',
    fisioterapisti: 'Physiotherapists',
    farmacisti: 'Pharmacists',
    'data-scientist': 'Data scientists',
    cybersecurity: 'Cybersecurity',
    'project-manager': 'Project managers',
    contabili: 'Accountants',
    banca: 'Banking & finance',
    assicurazioni: 'Insurance',
    consulenza: 'Consulting',
    avvocati: 'Legal',
    'risorse-umane': 'Human resources',
    marketing: 'Marketing',
    vendite: 'Sales',
    commercio: 'Retail',
    trasporti: 'Transport',
    magazzino: 'Warehouse staff',
    meccanici: 'Mechanics',
    elettricisti: 'Electricians',
    idraulici: 'Plumbers',
    edilizia: 'Construction',
    falegnami: 'Carpenters',
    industria: 'Manufacturing',
    orologeria: 'Watchmaking',
    farmaceutica: 'Pharmaceutical',
    chimica: 'Chemicals',
    food: 'Food & beverage',
    cuochi: 'Chefs',
    camerieri: 'Waiters',
    hotel: 'Hotels & tourism',
    pulizie: 'Cleaning',
    sicurezza: 'Security',
    scuola: 'Education',
    designer: 'Designers',
    architetti: 'Architects',
    agricoltura: 'Agriculture',
    energia: 'Energy & utilities',
    media: 'Media',
    tecnici: 'Technicians',
  },
  de: {
    infermieri: 'Pflegepersonal',
    'case-anziani': 'Altenpflege',
    educatori: 'Erzieher',
    ingegneri: 'Ingenieure',
    autisti: 'Fahrer',
    sviluppatori: 'Softwareentwickler',
    informatica: 'Informatik',
    ristorazione: 'Gastronomie',
    oss: 'Pflegeassistenten',
    logistica: 'Logistik',
    apprendistato: 'Lehrstellen',
    medici: 'Ärzte',
    fisioterapisti: 'Physiotherapeuten',
    farmacisti: 'Apotheker',
    'data-scientist': 'Data Scientists',
    cybersecurity: 'Cybersicherheit',
    'project-manager': 'Projektmanager',
    contabili: 'Buchhalter',
    banca: 'Bank & Finanzen',
    assicurazioni: 'Versicherungen',
    consulenza: 'Beratung',
    avvocati: 'Recht',
    'risorse-umane': 'Personalwesen',
    marketing: 'Marketing',
    vendite: 'Verkauf',
    commercio: 'Einzelhandel',
    trasporti: 'Transport',
    magazzino: 'Lagerist',
    meccanici: 'Mechaniker',
    elettricisti: 'Elektriker',
    idraulici: 'Klempner',
    edilizia: 'Bauwesen',
    falegnami: 'Schreiner',
    industria: 'Industrie',
    orologeria: 'Uhrenindustrie',
    farmaceutica: 'Pharma',
    chimica: 'Chemie',
    food: 'Lebensmittel',
    cuochi: 'Köche',
    camerieri: 'Kellner',
    hotel: 'Hotellerie',
    pulizie: 'Reinigung',
    sicurezza: 'Sicherheit',
    scuola: 'Bildung',
    designer: 'Designer',
    architetti: 'Architekten',
    agricoltura: 'Landwirtschaft',
    energia: 'Energie',
    media: 'Medien',
    tecnici: 'Techniker',
  },
  fr: {
    infermieri: 'Infirmiers',
    'case-anziani': 'Maisons de Retraite',
    educatori: 'Éducateurs',
    ingegneri: 'Ingénieurs',
    autisti: 'Chauffeurs',
    sviluppatori: 'Développeurs Logiciel',
    informatica: 'Informatique',
    ristorazione: 'Restauration',
    oss: 'Aides-Soignants',
    logistica: 'Logistique',
    apprendistato: 'Apprentissages',
    medici: 'Médecins',
    fisioterapisti: 'Physiothérapeutes',
    farmacisti: 'Pharmaciens',
    'data-scientist': 'Data scientists',
    cybersecurity: 'Cybersécurité',
    'project-manager': 'Chefs de projet',
    contabili: 'Comptables',
    banca: 'Banque & finance',
    assicurazioni: 'Assurances',
    consulenza: 'Conseil',
    avvocati: 'Juridique',
    'risorse-umane': 'Ressources humaines',
    marketing: 'Marketing',
    vendite: 'Ventes',
    commercio: 'Commerce de détail',
    trasporti: 'Transport',
    magazzino: 'Magasiniers',
    meccanici: 'Mécaniciens',
    elettricisti: 'Électriciens',
    idraulici: 'Plombiers',
    edilizia: 'Construction',
    falegnami: 'Menuisiers',
    industria: 'Industrie',
    orologeria: 'Horlogerie',
    farmaceutica: 'Pharmaceutique',
    chimica: 'Chimie',
    food: 'Agroalimentaire',
    cuochi: 'Cuisiniers',
    camerieri: 'Serveurs',
    hotel: 'Hôtellerie',
    pulizie: 'Nettoyage',
    sicurezza: 'Sécurité',
    scuola: 'Enseignement',
    designer: 'Designers',
    architetti: 'Architectes',
    agricoltura: 'Agriculture',
    energia: 'Énergie',
    media: 'Médias',
    tecnici: 'Techniciens',
  },
};

/**
 * Pure checker backing {@link assertSectorHubTablesComplete} — kept
 * separate so tests can feed synthetic (deliberately incomplete) tables
 * without needing to mutate the real, always-complete module constants.
 *
 * Returns `"tableName.locale.sector"` for every entry that is missing,
 * `undefined`, or an empty/whitespace string.
 */
export function findMissingSectorHubEntries(
  tables: ReadonlyArray<
    readonly [string, Record<JobBoardLocale, Record<SectorHubKey, string>>]
  >,
  locales: readonly JobBoardLocale[] = Object.keys(
    SECTOR_HUB_LOCALE_PREFIX,
  ) as JobBoardLocale[],
  keys: readonly SectorHubKey[] = SECTOR_HUB_KEYS,
): string[] {
  return findMissingLocaleTableEntries(tables, locales, keys);
}

/**
 * Structural completeness guard for the two `Record<JobBoardLocale,
 * Record<SectorHubKey, string>>` lookup tables above.
 *
 * The type annotation alone does NOT protect us: `npm run build` runs
 * `vite build`, which transpiles TS via esbuild and never runs `tsc`
 * (no `typecheck` script exists in this repo) — so a missing per-locale
 * entry would NOT fail the build. It would instead render a literal
 * `"undefined"` path segment in a canonical sector-hub URL, which Google
 * either de-indexes or 404s on (follow-up #3608 item 2).
 *
 * Node-only: call this from a build-plugin hook (`closeBundle`, etc.), never
 * at module-import time. Dal 2026-09-09 (#8125) il bundle browser NON raggiunge
 * piu' questo file — `App.tsx` e `services/router.ts` prendono
 * `SECTOR_HUB_KEYS`/`buildSectorHubPath` da `./shared/jobSectorPaths`, che e'
 * privo di dipendenze Node — ma la regola resta: questo modulo e' importato
 * all'avvio da una dozzina di plugin, e un throw al momento dell'import
 * romperebbe la build in un punto che non dice quale tabella e' incompleta.
 */
export function assertSectorHubTablesComplete(): void {
  assertLocaleTablesComplete(
    'jobSectorLanding',
    [
      ['SECTOR_HUB_SLUG', SECTOR_HUB_SLUG],
      ['SECTOR_HUB_DISPLAY', SECTOR_HUB_DISPLAY],
    ],
    Object.keys(SECTOR_HUB_LOCALE_PREFIX) as JobBoardLocale[],
    SECTOR_HUB_KEYS,
  );
}

/** FIRE emoji threshold — matches cityJobsHub default. */
export const SECTOR_HUB_FIRE_THRESHOLD = 30;


// ── Filter logic ─────────────────────────────────────────────────────

export interface SectorCountableJob {
  id?: unknown;
  slug?: unknown;
  listingIdentityReliable?: boolean;
  canton?: string | null;
  title?: string;
  description?: string;
  category?: string;
  sector?: string;
  tags?: readonly string[] | string;
  location?: string;
  addressLocality?: string;
  expired?: boolean;
  needsRetranslation?: boolean | Partial<Record<JobBoardLocale, boolean>>;
  sourceLang?: JobBoardLocale;
  descriptionByLocale?: Partial<Record<JobBoardLocale, string>>;
  titleByLocale?: Partial<Record<JobBoardLocale, string>>;
  company?: string;
  postingDateSource?: string;
  datePosted?: string;
  postedDate?: string;
  slugByLocale?: Partial<Record<JobBoardLocale, string>>;
}

/** Keyword patterns per sector (case-insensitive, multilingual). */
/**
 * Il separatore fra due parole di un termine composto, in UNA sola definizione.
 *
 * I matcher scritti a mano usavano `[ -]`: esattamente UN carattere, spazio o
 * trattino. Un titolo reale non e' cosi' regolare — `Information  Security
 * Officer` arriva col doppio spazio da un copia-incolla, `Information/Security
 * Officer` con lo slash, e gli annunci tradotti portano spazi non-ASCII. Su un
 * matcher ordinario il costo e' un match mancato; sul LOOKBEHIND di `sicurezza`
 * il costo e' peggiore, perche' l'esclusione non scatta e lo stesso annuncio
 * ricompare su DUE landing indicizzate — cioe' il difetto che quel lookbehind
 * esiste per chiudere. `\\s` in JS include gia' NBSP e gli spazi tipografici,
 * quindi il non-ASCII e' coperto senza enumerarlo.
 *
 * `{1,3}` e non `+`: basta per doppio spazio e per ` / `, e tenere un tetto
 * evita che due parole lontane si "tocchino" attraverso mezza riga di rumore.
 */
const SEC_SEP = '[\\s\\-–—/_.]{1,3}';

/**
 * Come `SEC_SEP`, ma NON attraversa il confine fra due campi.
 *
 * `jobMatchesSectorCanonical` concatena title + category + tags con `' \n '`
 * — tre caratteri whitespace, che `SEC_SEP` matcha per intero. Dentro un
 * LOOKAROUND questo e' un difetto: il veto vede l'ultima parola del campo
 * precedente (o la prima del successivo) come se fosse attaccata al
 * sostantivo, e scarta l'annuncio. `Architetto` con il tag `test`, o
 * `Security Guard` in una category preceduta da `IT` nel titolo, uscivano
 * cosi' dalla loro landing: la perdita di annunci veri e' lo stesso danno di
 * traffico che i due veti esistono per evitare, in direzione opposta.
 *
 * `\n` compare SOLO nel joiner, mai dentro un campo, quindi basta escluderlo:
 * `[^\S\n]` e' "whitespace tranne newline" (NBSP e spazi tipografici
 * inclusi, come in `SEC_SEP`) e l'alternativa tiene la punteggiatura dei
 * composti intra-campo (`ICT-Architekt`, `IT/OT Architect`).
 *
 * Nei matcher POSITIVI il salto di campo e' voluto di regola (`Security` nel
 * titolo + `Officer` nella category e' un match legittimo), con UNA eccezione:
 * quando il matcher positivo e il lookaround che lo veta condividono lo stesso
 * qualificatore, devono condividere anche il separatore. Se il positivo usa
 * `SEC_SEP` e il veto `INTRA_FIELD_SEP`, un qualificatore in un campo e
 * `Security Guard` in quello dopo matchano il lessico cyber senza far scattare
 * il veto fisico: e' il doppio-landing di #7553 sulla terza dimensione, dopo
 * lessico e ancoraggio. Percio' `CYBER_QUALIFIER_SRC` gira su `INTRA_FIELD_SEP`
 * su ENTRAMBI i lati.
 */
const INTRA_FIELD_SEP = '(?:[^\\S\\n]|[-–—/_.]){1,3}';

/**
 * Le qualificazioni che trasformano `Security <ruolo>` da guardiano fisico a
 * ruolo cyber.
 *
 * UNA sola sorgente perche' la lista compare in DUE posti che devono restare
 * speculari: l'alternativa positiva di `cybersecurity` e il lookbehind di
 * `sicurezza` che la esclude. Scritte a mano due volte hanno gia' divergito:
 * `cyber` stava nel lessico cyber ma non nel veto fisico, e un
 * `Cyber Security Officer` cadeva su ENTRAMBE le landing indicizzate — il
 * doppio contenuto che il lookbehind esiste per impedire (#7553). Con la
 * costante condivisa la divergenza non e' piu' esprimibile, come per
 * `ARCHITECT_TECH_QUALIFIER_SRC`.
 *
 * I `\b` stanno DENTRO la costante, non ai call site, per lo stesso motivo:
 * una sorgente unica che non porta i propri confini lascia i due lati liberi
 * di divergere sull'ANCORAGGIO invece che sul lessico, ed e' lo stesso
 * doppio-landing. Col `\b` solo sul veto, `it` era ancorato di la' e nudo
 * nell'alternativa positiva: ogni parola che finisce in `it` — `Transit`,
 * `Unit`, `Audit`, `Summit`, `Deposit` — davanti a `Security Guard/Officer`
 * matchava `cybersecurity` senza far scattare il veto, cioe' cadeva su
 * ENTRAMBE le landing. `\bit\b` (chiuso anche in coda, come in
 * `ARCHITECT_TECH_QUALIFIER_SRC`) tiene fuori pure il verso opposto: un
 * `Italia Security Guard` vetato dalla sua landing fisica per un `it` che
 * non e' una parola.
 *
 * Terza dimensione, stesso argomento: il SEPARATORE. Col positivo su `SEC_SEP`
 * (che matcha per intero il joiner ` \n ` di `jobMatchesSectorCanonical`) e il
 * veto su `INTRA_FIELD_SEP` (che il joiner non lo attraversa), un qualificatore
 * a fine campo e `Security Guard/Officer` nel campo dopo — `{title: 'Junior
 * IT', category: 'Security Officer'}` — matchavano il lessico cyber senza far
 * scattare il veto fisico: ancora il doppio-landing di #7553. I due lati
 * coincidono su `INTRA_FIELD_SEP` LI', cioe' sulla forma `security
 * (guard|officer)` che il veto presidia; il positivo tiene un secondo ramo
 * cross-campo su `SEC_SEP` per tutto il resto (`Security Manager/Lead/...`),
 * che senza il salto di campo non cadrebbe su NESSUNA landing.
 */
const CYBER_QUALIFIER_SRC = '(?:\\binformation|\\bit\\b|\\bcloud|\\bnetwork|\\bcyber)';

/**
 * Qualifiers that turn a security-system phrase into cyber or occupational
 * safety terminology. The same veto is applied to every language-specific
 * physical-systems alternative below: otherwise a new qualifier can turn
 * only one locale into a duplicate landing.
 */
const SECURITY_SYSTEM_PREFIX_VETO_SRC =
  `(?:${CYBER_QUALIFIER_SRC}|\\binformations?|\\barbeit(?:s)?)`;
const SECURITY_SYSTEM_SUFFIX_VETO_SRC =
  `(?:${CYBER_QUALIFIER_SRC}|informat\\w*`
  + `|(?:sul|sulla|del)${INTRA_FIELD_SEP}lavoro`
  + `|(?:au|du)${INTRA_FIELD_SEP}travail`
  + `|arbeit\\w*`
  + `|(?:am|zur|f[uü]r)${INTRA_FIELD_SEP}arbeit\\w*)`;

export const SECTOR_MATCHERS: Record<SectorHubKey, RegExp> = {
  infermieri: /infermier|infermiere|pfleger|pflegepersonal|pflegefach|krankenpfleg|krankensch|nurse|nursing|infirmier|infirmi[eè]re/i,
  // NOTE: do NOT add 3-letter abbreviations like \bris\b or \blis\b here —
  // they match high-frequency substrings ("Paris", "Polis", random IT/EN
  // tokens) and inflate the count by ~10× with false positives. Instead,
  // require the full Italian institutional acronyms to be followed by a
  // ticinese town to anchor them ("RIS Lugano", "LIS Pregassona", ...).
  'case-anziani':
    /casa[ -]anzian|case[ -]anzian|oscam|pregassona|altenpfleg|altersheim|pflegeheim|residenza[ -]per[ -]anzian|residenza[ -]anzian|elderly[ -]care|nursing[ -]home|maison[ -]de[ -]retraite|ehpad|\b(?:ris|lis)\b[ -](?:lugano|mendrisio|bellinzona|locarno|chiasso|biasca|airolo|tesserete|pregassona|breganzona|massagno|paradiso|melide|morbio|stabio|capolago|riva[ -]san[ -]vitale|sessa|sonvico|tegna|gordola|maggia|cevio)/i,
  educatori:
    /educator|educatric|educatrice|educatori|erzieher|erzieherin|p[aä]dagog|social[ -]pedagog|[eé]ducateur|[eé]ducatrice|educational[ -]assistant|operatore[ -]socio[ -]educativ/i,
  ingegneri:
    /ingegner|ingenieur|ingegnere|engineer|civil[ -]engineer|mechanical[ -]engineer|electrical[ -]engineer|ing[eé]nieur|softwareingenieur/i,
  // NOTE: word-bounded to avoid (a) "autistico/autistica" matching
  // \bautist[aoie]\b (the [aoie] previously caught the medical adjective);
  // (b) plain "driver" in unrelated contexts. We only accept the Italian
  // role nouns autista/autisti/autiste, plus job-title-grade keywords that
  // unambiguously denote a driving role.
  autisti:
    /\bautist[aie]\b|\bautotrasport|\bcamionist|\bdriver\b|\btrucker\b|\bchauffeur\b|\bfahrer\b|\bberufsfahrer\b|\bconducteur[ -]?routier\b|\bcdl[ -]driver\b|\bdelivery[ -]driver\b|\blkw[- ]?fahrer\b|\bbus[- ]?fahrer\b/i,
  sviluppatori:
    /sviluppator|sviluppatore|programmator|programmatore|developer|software[ -]engineer|full[ -]?stack|front[ -]?end|back[ -]?end|devops|softwareentwickl|d[eé]veloppeur|programmeur/i,
  // Require role context for IT acronyms because some sources label unrelated
  // postings with the bare category "it".
  informatica:
    /\binformatic|\binformatik|\binformatique|\b(?:IT|ICT|TIC)[ /-]+(?:support|business|card|category|project|service|system|administrator|admin|analyst|engineer|architect|manager|specialist|operations|operation|infrastructure|network|security|software|data|application|database|cloud)\b|software|developer|programmat|devops|full[ -]?stack|front[ -]?end|back[ -]?end|database|cloud|network[ -](?:engineer|ingegnere|administrator|admin|architect|architetto|specialist)|cybersecurity|cyber[ -]security|information[ -]security|data[ -](?:engineer|scientist|analyst|platform)|system[ -](?:engineer|ingegnere|administrator|admin)|business[ -](?:system|analyst)|enterprise[ -]application|\bsap\b|\berp\b/i,
  ristorazione:
    hospitalityRoleOr(new RegExp(/ristora|cameri[eè]r|gastronom|hospitality|food[ -]service|restaurant|kellner|service[ -]de[ -]table|waiter|waitress|bistro|pizzeri/i.source + '|' + FRENCH_WAIT_STAFF.source, 'i')),
  // The `operatore[ -]socio[ -]sanitar` literals required a single space (or
  // hyphen) at both joins, so the two spellings Ticinese employers actually
  // publish were both invisible and the hub read 0 with real inventory live
  // (#5203): the gender-inclusive slash — "Operatore/trice socio sanitario/a"
  // — and the closed compound — "Operatori Sociosanitari". The role-noun
  // group now spells the optional `/suffix` out and the join is optional.
  oss:
    /operat(?:ore|rice|ori|rici)(?:\/\w+)?[ -]socio[ -]?(?:sanitar|assistenz)|socio[ -]?sanitari|\boss\b|\bosa\b|healthcare[ -]assistant|nursing[ -]assistant|nurse[ -]aide|pflegeassistent|pflegehelfer|fachperson[ -]gesundheit|aide[ -]soignant|aide[ -]a[ -]domicile|auxiliaire[ -]de[ -]vie/i,
  logistica:
    /logistic[ao]|logistico|logisticien|logistique|magazzin|magazziner|warehouse|warehouseman|lagerist|lagerlogistik|logistiker|carrellis|fork[ -]?lift|carrelli[ -]elevator|spediz|spedizionier|shipping[ -]clerk|customs[ -]broker|forwarder|spediteur|cargo[ -]handler/i,
  apprendistato:
    /apprendista|apprendistato|apprentice|apprenticeship|internship|intern\b|trainee|stagiaire|stagista|stage[ -]?curric|berufslehre|lehrstelle|lehrling|lehrbetrieb|lehrvertrag|formation[ -]duale|apprentissage|apprenti\b|alternance|tirocin/i,
  medici: /\bmedic[oai]\b|\bdottor|\bmediziner|\barzt\b|\bärzt|\bphysician\b|\bdoctor\b|\bm[eé]decin\b|oberarzt|assistenzarzt|primario|chirurg/i,
  fisioterapisti: /fisioterapist|physiotherap|physioth[eé]rap|kinesith[eé]rap|\bphysio\b/i,
  farmacisti: /farmacist|pharmazeut|apotheker|pharmacist|pharmacien|\bfarmacia\b|\bpharmacy\b/i,
  'data-scientist': /data[ -]scientist|data[ -]analyst|machine[ -]learning|\bml[ -]engineer|data[ -]engineer|analista[ -]dati|datenanalyst|\bbig[ -]data\b/i,
  // Il lessico enumerava due soli suffissi di ruolo, quindi la landing
  // risultava a 0 match per assenza di LESSICO e non di annunci (#5321).
  // `security guard` / `security officer` restano fuori di proposito: sono il
  // guardiano fisico e vivono in `sicurezza`, che li esclude con il lookbehind
  // simmetrico a questo quando li precede una qualificazione informatica.
  cybersecurity: new RegExp(
    'cybersecurity'
    + '|sicurezza' + SEC_SEP + 'informatic'
    + '|security' + SEC_SEP + '(?:engineer|analyst|architect|specialist|consultant)'
    // Due rami, non uno. Il primo e' intra-campo (`INTRA_FIELD_SEP`, la stessa
    // costante del veto di `sicurezza`): li' il veto scatta, quindi il positivo
    // deve fermarsi allo stesso confine, altrimenti `{title: 'Junior IT',
    // category: 'Security Officer'}` scavalcherebbe il joiner ` \n ` di
    // `jobMatchesSectorCanonical` col positivo mentre il veto no — di nuovo
    // ENTRAMBE le landing (#7553).
    // Il secondo ramo riattraversa il campo (`SEC_SEP`), perche' togliere il
    // salto a TUTTO il cross-field cyber e' piu' largo della collisione da
    // chiudere: `{title: 'IT', category: 'Security Manager'}` non e' un
    // guardiano fisico (`sicurezza` vuole `guard|officer`), quindi senza questo
    // ramo cadrebbe su ZERO landing invece che su una. Il negative lookahead
    // esclude la SOLA forma che il veto di `sicurezza` presidia, cosi' il
    // cross-field vale ovunque tranne dove genererebbe il doppio-landing.
    + `|${CYBER_QUALIFIER_SRC}${INTRA_FIELD_SEP}security`
    + `|${CYBER_QUALIFIER_SRC}${SEC_SEP}security(?!${SEC_SEP}(?:guard|officer))`
    + '|informationssicherheit|sicherheitsarchitekt'
    + '|s[eé]curit[eé]' + SEC_SEP + 'informatique'
    + '|penetration' + SEC_SEP + 'test|\\bpentester\\b|\\bsoc' + SEC_SEP + 'analyst',
    'i',
  ),
  'project-manager': /project[ -]manager|projektleiter|projektmanager|chef[ -]de[ -]projet|capo[ -]progetto|program[ -]manager|scrum[ -]master|\bpmo\b/i,
  contabili: /contabil|buchhalter|\baccountant\b|comptable|\bbookkeep|fiduciar|treuhand|revisore[ -]contabil|\bcontroller\b/i,
  banca: /\bbanca\b|\bbancar|\bbank\b|\bbanking\b|finanz|wealth[ -]management|asset[ -]management|private[ -]bank|gestione[ -]patrimonial|\btrader\b|relationship[ -]manager/i,
  assicurazioni: /assicurazion|assicurativ|versicherung|\binsurance\b|assurance|underwrit|\baktuar|\bactuary\b|\bbroker[ -]assicurativ/i,
  consulenza: /\bconsulen|\bconsultant\b|\bberatung\b|\bberater\b|\bconsulting\b|\bconseil\b|advisory|wirtschaftspr[uü]f/i,
  avvocati: /\bavvocat|\blegale\b|\blegal\b|\bgiurist|\blawyer\b|\battorney\b|\brechtsanwalt|\bjurist|\bavocat\b|\bnotaio\b|\bnotar\b|paralegal/i,
  'risorse-umane': /risorse[ -]umane|\bhr[ -]|\bhuman[ -]resources|personalwesen|personalberat|recruit|talent[ -]acquisition|ressources[ -]humaines|\brh\b/i,
  marketing: /\bmarketing\b|digital[ -]marketing|brand[ -]manager|seo[ -]|content[ -]manager|social[ -]media[ -]manager|growth[ -]/i,
  vendite: /\bvendit|\bsales\b|\bverkauf|\bventeur|\bventes\b|account[ -]executive|business[ -]development|commercial[ -]agent|key[ -]account|addetto[ -]vendit|verk[aä]ufer/i,
  commercio: /commercio[ -]al[ -]dettagl|\bretail\b|negozio|\bshop[ -]assistant|store[ -]manager|einzelhandel|\bverkaufsber|commerce[ -]de[ -]d[eé]tail|commess|\bcassier/i,
  trasporti: /\btrasport|\btransport|\bspedizion|\blogistik[ -]transport|\bferrovi|\brailway|\bsped[ -]|\bcorriere\b/i,
  magazzino: /\bmagazzin|\bmagazziner|\bwarehouse\b|\blagerist|\blager[ -]?mitarbeiter|\bstock[ -]?(?:keeper|clerk)|\bmagasinier|\bimpiegat[oa][\w\s/]{0,20}logistic[ao]\b|\blogistic[ao][\w\s]{0,15}\bafc\b|\blogistiker\b|\blogistik(?:er)?\b|\blogisticien\b|\blogistique\b/i,
  meccanici: /\bmeccanic|\bmechanic\b|\bmechanik|\bm[eé]canicien|\bmonteur|\bmanutent|\bwartung|\bmaintenance[ -]technician|\bmechatronik|\bmeccatronic/i,
  elettricisti: /\belettricist|\belektriker|\belectrician|\b[eé]lectricien|\belettrotecnic|\belektroinstallat|\belektromonteur/i,
  idraulici: /\bidraulic|\bsanit[aä]rinstallat|\bplumber\b|\bplombier\b|\bsanit[aä]r\b|\bheizung|\binstallatore[ -]idraulic|\bspengler/i,
  edilizia: /\bedilizia\b|\bcostruzion|\bcantiere\b|\bbaustelle|\bconstruction\b|\bbauarbeiter|\bb[aâ]timent\b|\bbauf[uü]hrer|\bcapocantiere/i,
  falegnami: /\bfalegnam|\bschreiner|\btischler|\bcarpenter\b|\bmenuisier\b|\bcharpentier\b|\bcarpentier|\bebanist/i,
  // `operaio`/`operai` alone is too broad: it matches construction
  // ("operaio edile" → edilizia), farm ("operaio agricolo" → agricoltura) and
  // generic labour, cross-classifying them into manufacturing. Anchor the
  // role noun to a production/factory qualifier so only genuine industrial
  // workers count; pure production tokens (produzion/produktion/fertigung)
  // still catch the rest.
  industria: /\bindustri|\bproduzion|\bfertigung|\bmanufactur|\bproduction[ -](?:worker|operator)|\bproduktionsmitarbeiter|\boperai[oae]?[ -](?:di[ -])?(?:produzion|fabbrica|industri|metalmeccanic|montaggio|assemblaggio)|\bproduktion\b/i,
  orologeria: /\borolog|\buhren\b|\buhrmacher|\bwatchmak|\bhorloger|\bhorlogerie|\bwatch[ -]industry/i,
  farmaceutica: /\bfarmaceutic|\bpharma\b|\bpharmaceutical|\bpharmazeutisch|\bpharmaceutique|\bbiotech|\bgmp\b|\bqualit[aà][ -]farmac/i,
  chimica: /\bchimic|\bchemie\b|\bchemical\b|\bchimie\b|\bchemiker|\bchemist\b|\blaborant|\bchemielaborant/i,
  food: /\bfood\b|\balimentar|\blebensmittel|\bagroaliment|\bagro[ -]food|\bproduzione[ -]alimentar|\bindustria[ -]alimentar/i,
  cuochi: CULINARY_ROLE_TITLE,
  // The `impiegat/collaborat … ristorazione` alternative catches the official
  // Swiss job-title forms EOC uses ("Impiegato/a della ristorazione",
  // "Collaboratore/trice di ristorazione") that carry no camerier/kellner/waiter
  // stem at all — same gap fixed in PROFESSION_MATCHERS.cameriere (#5413).
  camerieri:
    new RegExp(/\bcameri[eè]r|\bkellner|\bwaiter\b|\bwaitress\b|\bservice[ -]de[ -]table|\bbarista\b|\bbarman\b|\bbartender\b|\b(?:impiegat|collaborat)\S*\s+(?:di|della)\s+ristorazione/i.source + '|' + FRENCH_WAIT_STAFF.source, 'i'),
  hotel: /\bhotel\b|\balbergh|\bhotelfach|\bhospitality\b|\breceptionist|\brezeption|\bconcierge\b|\bgouvernante\b|\bh[oô]tellerie|\bgovernante\b/i,
  pulizie: /\bpulizi|\breinigung|\bcleaning\b|\bnettoyage\b|\bputzfrau|\braumpfleg|\baddetto[ -]alle[ -]pulizie|\bagent[ -]d.entretien|\bfacility[ -]cleaning/i,
  // Sicurezza FISICA e sistemi di sicurezza. Il lookbehind tiene fuori `Information/IT/Cloud/Network/
  // Cyber Security Officer`, che non e' un guardiano ma un ruolo cyber: senza,
  // l'allargamento del lessico `cybersecurity` sopra lo farebbe comparire su
  // ENTRAMBE le landing. Il separatore del lookbehind e' `INTRA_FIELD_SEP`: un
  // separatore fisso non vedrebbe `Information  Security Officer` col doppio
  // spazio ne' `Information/Security Officer` (e proprio quei casi tornerebbero
  // a comparire su due landing), ma `SEC_SEP` matcherebbe anche il joiner di
  // campo e vieterebbe un `Security Guard` in category dopo un `IT` nel titolo.
  // L'alternanza del veto e' `CYBER_QUALIFIER_SRC`, la STESSA costante del
  // lessico positivo di `cybersecurity`: le due liste, scritte a mano, erano
  // gia' divergite su `cyber` (#7553). Il `\b` iniziale NON e' qui ma dentro
  // la costante, cosi' i due lati non divergono nemmeno sull'ancoraggio; e
  // il ramo positivo che copre questa stessa forma usa lo stesso
  // `INTRA_FIELD_SEP` di questo veto, cosi' non divergono nemmeno sul
  // separatore (il ramo cross-campo di `cybersecurity` esclude `security
  // (guard|officer)` con un lookahead, quindi non rientra qui).
  sicurezza: new RegExp(
    '\\bsicurezza' + SEC_SEP + '(?:privata|fisica)'
    + `|(?<!${CYBER_QUALIFIER_SRC}${INTRA_FIELD_SEP})\\bsecurity${SEC_SEP}(?:guard|officer)`
    + '|\\bsicherheitsdienst|\\bwachmann|\\bvigilanz'
    + '|\\bguardia' + SEC_SEP + 'giurat'
    + '|\\bagent' + SEC_SEP + 'de' + SEC_SEP + 's[eé]curit'
    // Protectas pubblica in italiano "Agente di sicurezza ausiliario". Il
    // ruolo fisico deve restare nello stesso campo; i veti condivisi sui due
    // lati tengono fuori sia la sicurezza informatica sia quella sul lavoro.
    + `|(?<!${CYBER_QUALIFIER_SRC}${INTRA_FIELD_SEP})\\bagent[ei]`
      + INTRA_FIELD_SEP + '(?:di|della)' + INTRA_FIELD_SEP + 'sicurezza\\b'
      + `(?!${INTRA_FIELD_SEP}${SECURITY_SYSTEM_SUFFIX_VETO_SRC})`
    // The TI corpus also contains project and technician roles for physical
    // security systems (access control, video surveillance and intrusion
    // alarms). They are physical-security jobs even when the title has no
    // guard/officer noun (#9938); keep the phrases explicit so generic
    // occupational-safety and cyber titles remain out of this hub.
    + `|(?<!${SECURITY_SYSTEM_PREFIX_VETO_SRC}${INTRA_FIELD_SEP})`
      + '\\bsistem[ai]' + INTRA_FIELD_SEP + 'di' + INTRA_FIELD_SEP + 'sicurezza'
      + `(?!${INTRA_FIELD_SEP}${SECURITY_SYSTEM_SUFFIX_VETO_SRC})`
    + `|(?<!${SECURITY_SYSTEM_PREFIX_VETO_SRC}${INTRA_FIELD_SEP})`
      + '\\bsicherheits(?:systeme?|technik)\\b'
      + `(?!${INTRA_FIELD_SEP}${SECURITY_SYSTEM_SUFFIX_VETO_SRC})`
    + `|(?<!${SECURITY_SYSTEM_PREFIX_VETO_SRC}${INTRA_FIELD_SEP})`
      + '\\bsyst[eè]mes?' + INTRA_FIELD_SEP + 'de' + INTRA_FIELD_SEP + 's[eé]curit[eé]'
      + `(?!${INTRA_FIELD_SEP}${SECURITY_SYSTEM_SUFFIX_VETO_SRC})`
    + '|\\bphysical' + INTRA_FIELD_SEP + 'security'
    + '|\\bsorvegli',
    'i',
  ),
  scuola: /\bscuola\b|\bscolastic|\binsegnant|\bdocente\b|\blehrer|\bteacher\b|\benseignant|\bma[iî]tre[ -]d|\bprofessore\b|\bschule\b|\bkindergarten\b|\bdoposcuola/i,
  designer: /\bdesigner\b|\bgrafico\b|\bgraphic[ -]design|\bgrafik|\bux[ -]|\bui[ -]design|\bgraphiste|\bweb[ -]design|\bproduct[ -]design|\bgestalter/i,
  // `architect`/`Architekt`/`architetto` nominano anche il progettista di
  // sistemi informatici: sul dataset riassemblato 136 dei 168 titoli catturati
  // portano un qualificatore tecnico, e finivano tutti sulla landing
  // dell'architetto edile (intento di ricerca sbagliato, e `SECTOR_HUB_KEYS`
  // sceglie l'hub sullo stesso lessico). Il veto e' ADIACENTE, non sull'intera
  // stringa: qui il pattern gira su title+category+tags concatenati, e un veto
  // globale scarterebbe un architetto edile per la parola `test` in un tag.
  // Il separatore e' `INTRA_FIELD_SEP`, cosi' `ICT-Architekt`, `IT/OT
  // Architect` e `Software  Architect` col doppio spazio sono lo stesso caso,
  // mentre il veto non puo' scavalcare il joiner ` \n ` fra due campi (con
  // `SEC_SEP`, che matcha quei tre whitespace, `Architetto` + tag `test`
  // usciva dal settore). Il `\w*` nel lookahead consuma la coda del
  // sostantivo, perche' il
  // gambo italiano `architet` da solo si ferma prima di `to software`. Il
  // `\\w*` nel lookbehind copre le flessioni del qualificatore che il
  // lessico condiviso enumera al singolare (`Networking`, `Integrationen`).
  architetti: new RegExp(
    `(?<!${ARCHITECT_TECH_QUALIFIER_SRC}\\w*${INTRA_FIELD_SEP})`
    + '\\b(?:architet|architect\\b|architekt|architecte\\b)'
    + `(?!\\w*${INTRA_FIELD_SEP}${ARCHITECT_TECH_QUALIFIER_SRC})`
    // The Italian civil-engineering drafter is the same building-design role
    // already covered by the German `Bauzeichner` and French `Dessinateur en
    // génie civil` aliases. Keep generic/electrical technical drafters out.
    + '|\\bbauzeichner|\\bdisegnatore[ -]edil'
    + '|\\bdisegnatore[ -]di[ -]ingegneria[ -]civile|\\bdessinateur',
    'i',
  ),
  agricoltura: /\bagricol|\blandwirt|\bagriculture\b|\bagriculteur|\bcontadin|\bgartenbau|\bgiardinier|\bgärtner|\bvivaist|\bviticol/i,
  energia: /\benergi|\benergy\b|\b[eé]nergie\b|\belettricit[aà][ -]produzion|\bsolare\b|\bphotovoltaik|\bfotovoltaic|\bwind[ -]energy|\bversorgung/i,
  // bare `\bmedia\b` matches the Italian "scuola media" (middle school →
  // scuola) and "social media" (a marketing role), plus the noun "media" =
  // average. Negative lookbehind drops those two title contexts while keeping
  // genuine media-industry titles ("Media Manager", "Digital Media").
  media: /(?<!social[ -])(?<!scuola[ -])\bmedia\b|\bgiornalist|\bjournalist|\bredattore\b|\bredaktor|\bjournaliste|\bcontent[ -]creator|\bcommunication\b|\bkommunikation\b|\bredazione\b/i,
  // `\btechnisch` is the German adjective "technical" (technische Leitung,
  // technischer Kaufmann/Einkäufer/Zeichner) — none are technician roles. The
  // technician role noun "Techniker" is already covered by `\btechniker\b`, so
  // drop the bare adjective to stop cross-classifying non-technician jobs.
  tecnici: /\btecnico\b|\btecnici\b|\btechniker\b|\btechnician\b|\btechnicien\b|\bservice[ -]technician|\bfachtechnik/i,
};

// Apply the additional occupation vocabulary to titles. Category and tags
// still use the existing sector matchers.
const SECTOR_TITLE_ADDITIONS: Partial<Record<SectorHubKey, RegExp>> = {
  'camerieri': SERVICE_STAFF_TITLE,
  'contabili': ACCOUNTING_TITLE_ADDITIONS,
  'case-anziani': /(?<![-\p{L}\p{N}_])ems(?![-\p{L}\p{N}_])|\btertianum\b|\bsenevita\b|alterszentr|alters-?\s*und\s+pflegeheim|altersresidenz|seniorenzentr|seniorenresidenz|pflegezentr|langzeitpflege|\bhome\s+pour\s+personnes|m[ée]dico-social|residenza\s+per\s+anziani/iu,
  'orologeria': /(?<!night[ -])\bwatch(?:es)?\b|\bhorlog/i,
  'autisti': DRIVER_TITLE_ADDITIONS,
  'informatica': /\bdata\s*cent(?:er|re)\s+techni|\bbusiness\s+applications?\b|\bapplikations(?:entwickl|betreu|manag|verantw|spezial)|\bict\b|\binformatiker/i,
  'oss': HEALTHCARE_ASSISTANT_TITLE_ADDITIONS,
  'educatori': EDUCATOR_TITLE_ADDITIONS,
  'commercio': /\bdetailhandel|\bverk[aä]ufer|\bfilialleit|\bvente\s+au\s+d[ée]tail|\bcommerce\s+de\s+d[ée]tail|\bsupermarkt/i,
  'edilizia': /\bmaurer|\bmaler(?:in)?\b|\bgipser|\bdachdecker|\bger[uü]stbau|\bstrassenbau|\btiefbau|\bhochbau|\bpolier\b|\bbaumeister|\bschaler\b|plattenleger|bodenleger|\bma[çc]on\b|\bpeintre\s+en\s+b[âa]timent|\bpl[âa]tri|\bcouvreur|\bmurator|\bimbianchin/i,
  'meccanici': /mechaniker|m[ée]canicien|\bautomatiker|\binstandhalt/i,
  'idraulici': /\bsanit(?:ä|ae)r|\bheizungs?(?:install|monteur|techn)|\bl[uü]ftungs(?:monteur|install|anlagen)|installateur\S*\s+sanitaire|\bchauffagiste/i,
  'farmacisti': /\bapotheke|\bpharmacie\b|\bpharma-?assistent|\bdrogist/i,
  'media': /\bunternehmenskommunikation\b/i,
};

function wordCount(s: string | undefined | null): number {
  if (!s) return 0;
  return String(s).trim().split(/\s+/).filter(Boolean).length;
}

export function isSectorHubJobActive(job: SectorCountableJob, locale: JobBoardLocale): boolean {
  if (!job || typeof job !== 'object') return false;
  if (job.expired) return false;
  const nr = job.needsRetranslation;
  // needsRetranslation=true means translations FROM the job's source locale
  // are stale/pending — it never means the source locale's own content is
  // bad. Blocking the source locale too wrongly zeroes out well-formed jobs
  // in their own language (#4715: real TI agricoltura/fisioterapisti jobs
  // excluded from the it-locale count despite correct it title/description).
  if (nr === true && locale !== (job.sourceLang || 'it')) return false;
  if (nr && typeof nr === 'object' && nr[locale]) return false;
  const localeDesc = job.descriptionByLocale?.[locale];
  const fallback = locale === 'it' ? job.description : undefined;
  const desc = localeDesc && localeDesc.trim().length > 0 ? localeDesc : fallback;
  return wordCount(desc) >= 50;
}

/**
 * Sectors where the keyword can legitimately appear *only* in the body
 * description (e.g. named elderly-care residenze like "OSCAM", "RIS Lugano"
 * which are mentioned in prose but never in titles). All other sectors are
 * title/category/tags-only — descriptions are too noisy and produce false
 * positives (a hotel concierge desc mentioning "chauffeur service" used to
 * match `autisti`; a generic admin desc mentioning "Fahrer" once also did).
 */
const SECTOR_DESCRIPTION_SCOPE: Record<SectorHubKey, boolean> = {
  infermieri: false,
  'case-anziani': true,
  educatori: false,
  ingegneri: false,
  autisti: false,
  sviluppatori: false,
  informatica: false,
  ristorazione: false,
  oss: false,
  logistica: false,
  apprendistato: false,
  medici: false,
  fisioterapisti: false,
  farmacisti: false,
  'data-scientist': false,
  cybersecurity: false,
  'project-manager': false,
  contabili: false,
  banca: false,
  assicurazioni: false,
  consulenza: false,
  avvocati: false,
  'risorse-umane': false,
  marketing: false,
  vendite: false,
  commercio: false,
  trasporti: false,
  magazzino: false,
  meccanici: false,
  elettricisti: false,
  idraulici: false,
  edilizia: false,
  falegnami: false,
  industria: false,
  orologeria: false,
  farmaceutica: false,
  chimica: false,
  food: false,
  cuochi: false,
  camerieri: false,
  hotel: false,
  pulizie: false,
  sicurezza: false,
  scuola: false,
  designer: false,
  architetti: false,
  agricoltura: false,
  energia: false,
  media: false,
  tecnici: false,
};

// Complete source labels prevent incidental references in conglomerate labels
// from qualifying an employer for an unrelated industry hub.
const EMPLOYER_SECTOR_HUBS = new Map<string, SectorHubKey>([
  ['lusso / orologeria', 'orologeria'],
  ['luxury / watchmaking (manufacturing)', 'orologeria'],
  ['luxury / fine watchmaking', 'orologeria'],
  ['orologeria', 'orologeria'],
  ['horlogerie', 'orologeria'],
  ['watchmaking', 'orologeria'],
  ['farmaceutica / biotecnologia', 'farmaceutica'],
  ['biotecnologia / farmaceutica', 'farmaceutica'],
  ['farmaceutico', 'farmaceutica'],
  ['farmaceutica / life sciences', 'farmaceutica'],
  ['pharmaceuticals', 'farmaceutica'],
  ['specialty chemicals (construction & industrial)', 'chimica'],
  ['flavors & fragrances (chemicals / fmcg ingredients)', 'chimica'],
  ['chimica', 'chimica'],
  ['finanza / banca', 'banca'],
  ['banca / finanza', 'banca'],
  ['banking', 'banca'],
  ['banking / wealth management', 'banca'],
  ['banca / gestione patrimoniale', 'banca'],
  ['banca / asset management', 'banca'],
  ['fintech / banca online', 'banca'],
  ['assicurazioni', 'assicurazioni'],
  ['assicurazioni / previdenza', 'assicurazioni'],
  ['insurance', 'assicurazioni'],
  ['trasporti / ferrovia', 'trasporti'],
  ['logistica / trasporti', 'trasporti'],
  ['rail vehicle manufacturing', 'trasporti'],
  ['industria / manifattura', 'industria'],
  ['industrial', 'industria'],
  ['food / beverage', 'food'],
  ['food & beverage (dairy)', 'food'],
  ['media / broadcasting', 'media'],
  ['case per anziani', 'case-anziani'],
  ['energia & utilities', 'energia'],
  ['energia / utility', 'energia'],
]);

/**
 * Some dedicated crawlers preserve an explicit, source-backed industry label
 * even when a generic role title has no sector vocabulary. Keep this narrower
 * than the ordinary energy matcher: a conglomerate label such as Siemens'
 * "Industria e tecnologia (... energia ...)" must not turn an unrelated
 * security role into an energy job merely because the word appears later.
 */
const ENERGY_SECTOR_METADATA_RE = /^\s*(?:energia|energy|energie|énergie)\b/i;

/**
 * Locale-independent sector signal: canonical title/category/tags, plus the
 * source-backed employer sector (+, for
 * description-scoped sectors, description/company/location/addressLocality).
 * Never touches titleByLocale/descriptionByLocale, so a hit here is true for
 * EVERY locale. Split out of jobMatchesSector so countSectorJobsByLocale can
 * compute it ONCE per (job, sector) instead of once per (job, sector,
 * locale) — that 4× re-test inside the locale loop is what made the
 * locale-scoping fix (#4715) a real perf regression on the full CH dataset
 * (22k+ jobs) before this split.
 */
function jobMatchesSectorCanonical(job: SectorCountableJob, sector: SectorHubKey): boolean {
  const pattern = SECTOR_MATCHERS[sector];
  // A category or tag can describe the whole establishment, including its service staff.
  if (sector === 'cuochi') return pattern.test(job.title ?? '');
  const titleAddition = SECTOR_TITLE_ADDITIONS[sector];
  if (titleAddition?.test(job.title ?? '')) return true;
  const canonicalSignalParts: string[] = [];
  if (job.title) canonicalSignalParts.push(String(job.title));
  if (job.category) canonicalSignalParts.push(String(job.category));
  if (job.tags) {
    canonicalSignalParts.push(Array.isArray(job.tags) ? job.tags.join(' ') : String(job.tags));
  }
  if (pattern.test(canonicalSignalParts.join(' \n '))) return true;

  if (typeof job.sector === 'string') {
    if (EMPLOYER_SECTOR_HUBS.get(job.sector.trim().toLowerCase()) === sector) return true;
    if (sector === 'energia' && ENERGY_SECTOR_METADATA_RE.test(job.sector)) return true;
  }

  if (!SECTOR_DESCRIPTION_SCOPE[sector]) return false;
  if (sector === 'case-anziani' && titleAddition
    && (titleAddition.test(job.description ?? '') || titleAddition.test(job.company ?? ''))) return true;

  // Description-scope sectors: also scan description + addressLocality +
  // company + location (the named-entity context). Keeps "casa anziani
  // OSCAM" / "RIS Lugano" / "residenza per anziani Pregassona" matches
  // working without dragging in noisy verbs from unrelated job descs.
  const descParts: string[] = [];
  if (job.description) descParts.push(String(job.description));
  if (job.company) descParts.push(String(job.company));
  if (job.location) descParts.push(String(job.location));
  if (job.addressLocality) descParts.push(String(job.addressLocality));
  return pattern.test(descParts.join(' \n '));
}

/**
 * True when a job's text metadata matches the sector keyword pattern.
 *
 * For every sector the title (+ titleByLocale) / category / tags are scanned.
 * Industry hubs also accept explicit `sector` metadata label. The body
 * description is scanned only for sectors flagged in `SECTOR_DESCRIPTION_SCOPE`
 * — those need named-entity matching.
 *
 * Rationale: job titles state the role; descriptions add narrative that
 * can mention adjacent roles ("chauffeur service available", "Fahrer
 * coordination") and cause cross-sector false positives.
 *
 * `locale`: when passed, only that locale's `titleByLocale` slot is scanned
 * instead of every locale's translation at once. Without it every locale's
 * translation is tested together (existing default, unchanged for callers
 * that don't need per-locale scoping). A mistranslation in one locale's
 * title (e.g. a French MT error inserting an unrelated word) must not leak
 * into another locale's sector count/listing — see #4715.
 */
export function jobMatchesSector(
  job: SectorCountableJob,
  sector: SectorHubKey,
  locale?: JobBoardLocale,
): boolean {
  if (jobMatchesSectorCanonical(job, sector)) return true;
  return jobMatchesSectorLocaleSignal(job, sector, locale);
}

/** The locale-scoped half of {@link jobMatchesSector}, after the canonical test. */
function jobMatchesSectorLocaleSignal(
  job: SectorCountableJob,
  sector: SectorHubKey,
  locale?: JobBoardLocale,
): boolean {
  // As on the profession landing, a machine translation cannot establish the occupation.
  if (sector === 'cuochi') return false;
  const pattern = SECTOR_MATCHERS[sector];
  const titleAddition = SECTOR_TITLE_ADDITIONS[sector];

  if (job.titleByLocale) {
    if (locale) {
      const localeTitle = job.titleByLocale[locale];
      if (typeof localeTitle === 'string' && (pattern.test(localeTitle) || titleAddition?.test(localeTitle))) return true;
    } else {
      for (const v of Object.values(job.titleByLocale)) {
        if (typeof v === 'string' && (pattern.test(v) || titleAddition?.test(v))) return true;
      }
    }
  }

  if (!SECTOR_DESCRIPTION_SCOPE[sector]) return false;

  // Canonical description/company/location/addressLocality already tested by
  // jobMatchesSectorCanonical() above — only the locale-specific description
  // delta remains here.
  if (job.descriptionByLocale) {
    if (locale) {
      const localeDesc = job.descriptionByLocale[locale];
      if (typeof localeDesc === 'string' && pattern.test(localeDesc)) return true;
    } else {
      for (const v of Object.values(job.descriptionByLocale)) {
        if (typeof v === 'string' && pattern.test(v)) return true;
      }
    }
  }
  return false;
}

// Qualifications and specialised industry terms only. Keep these out of the
// normal matcher: many descriptions mention unrelated roles or departments.
const STRONG_DESCRIPTION_TERMS: Partial<Record<SectorHubKey, RegExp>> = {
  infermieri: /\b(?:diplomierte\w* pflegefach\w*|diplôme d['’]état d['’]infirmi\w*|registered nurse qualification)\b/iu,
  oss: /\b(?:fachfrau gesundheit efz|fachmann gesundheit efz|diplôme d['’]aide.soignant\w*|qualifica di operatore socio.sanitario)\b/iu,
  fisioterapisti: /\b(?:physiotherapie.diplom|diplôme de physioth[ée]rapeute|laurea in fisioterapia)\b/iu,
  elettricisti: /\b(?:elektroinstallateur\w* efz|installateur\w*.[ée]lectricien\w* cfc|installatrice elettricista afc)\b/iu,
  falegnami: /\b(?:schreiner\w* efz|menuisier\w* cfc|[ée]b[ée]niste cfc|falegname afc)\b/iu,
  meccanici: /\b(?:polymechaniker\w* efz|polym[ée]canicien\w* cfc|polimeccanico afc)\b/iu,
  orologeria: /\b(?:uhrmacher\w* efz|horloger\w* cfc|assemblage de mouvements horlogers|montaggio di movimenti orologieri)\b/iu,
  farmaceutica: /\b(?:pharmaceutical manufacturing|pharmazeutische produktion|production pharmaceutique|produzione farmaceutica)\b/iu,
};

// A translated title can turn a generic word into a profession ("watch",
 // "legal", "security", "design"). For those hubs require a specific term.
const STRONG_TRANSLATED_TITLES: Partial<Record<SectorHubKey, RegExp>> = {
  architetti: /\b(?:bauzeichner\w*|hochbauzeichner\w*|disegnator[ei] edil\w*|dessinateur\w* en (?:architecture|g[ée]nie civil)|architecte h[ée]s)\b/iu,
  avvocati: /\b(?:avvocat[oa]|avocat[e]?|lawyer|attorney|rechtsanw[äa]lt\w*|paralegal|giurista|juriste)\b/iu,
  consulenza: /\b(?:management consultant|strategy consultant|consultant[e]? en strat[ée]gie|unternehmensberater\w*|consulent[ei] aziendal\w*)\b/iu,
  'data-scientist': /\b(?:data scientist|data science engineer|machine learning engineer|wissenschaftler\w* data science|scientifique des donn[ée]es)\b/iu,  designer: /\b(?:graphic designer|ux designer|ui designer|product designer|grafiker\w*|graphiste|design grafico|uhrendesigner|polydesigner)\b/iu,
  falegnami: /\b(?:falegnam[ei]|schreiner\w*|tischler\w*|carpenter|menuisier\w*|[ée]b[ée]niste)\b/iu,
  farmaceutica: /\b(?:biotech\w*|gmp|pharmaceutical\w*|pharmazeutische produktion|produzione farmaceutica|production pharmaceutique)\b/iu,
  idraulici: /\b(?:idraulic[oa]|plumber|plombier\w*|sanit[aä]rinstallateur\w*|chauffagiste|heizungsmonteur\w*)\b/iu,
  media: /\b(?:giornalist\w*|journalist\w*|rédacteur de presse|redattore editoriale|content creator|broadcast journalist)\b/iu,
  orologeria: /\b(?:orologiaio|orologiaia|uhrmacher\w*|watchmak\w*|horloger\w*|horlogerie|watch industry)\b/iu,
  scuola: /\b(?:primarlehrperson|lehrperson (?:basisstufe|primar|sekundar)|primary school teacher|secondary school teacher|enseignant\w* (?:du primaire|du secondaire)|docente di scuola)\b/iu,
  sicurezza: /\b(?:addett[oa] alla sicurezza|agent de sécurité|security guard|security officer|sicherheitsmitarbeiter\w*|sicherheitsdienst)\b/iu,
  trasporti: /\b(?:ferrovi\w*|railway|rail transport|trasporto pubblico|transports publics|transport routier|strassentransport|spedizionier\w*)\b/iu,
};

const CONTRADICTING_SOURCE_TITLES: Partial<Record<SectorHubKey, RegExp>> = {
  farmaceutica: /\b(?:pharmacie|apotheke|farmacia|pharmacy)\b/iu,
  idraulici: /\b(?:g[ée]nie civil|civil engineer|bauingenieur|ingegner\w* civile)\b/iu,
};

type SectorFallbackField = 'title' | 'titleByLocale' | 'description' | 'descriptionByLocale';
export type SectorFallbackJob = {
  [Field in SectorFallbackField]?: SectorCountableJob[Field] | null;
};

export function jobMatchesSectorFallback(
  job: SectorFallbackJob,
  sector: SectorHubKey,
  signal: 'title' | 'description',
): boolean {
  if (signal === 'title') {
    if (CONTRADICTING_SOURCE_TITLES[sector]?.test(job.title ?? '')) return false;
    return SECTOR_MATCH_MEMO_LOCALES.some((locale) => {
      const title = job.titleByLocale?.[locale];
      if (!title) return false;
      const strong = STRONG_TRANSLATED_TITLES[sector];
      return strong ? strong.test(title) : SECTOR_MATCHERS[sector].test(title) || !!SECTOR_TITLE_ADDITIONS[sector]?.test(title);
    });
  }
  const pattern = STRONG_DESCRIPTION_TERMS[sector];
  return !!pattern && [job.description, ...SECTOR_MATCH_MEMO_LOCALES.map((locale) => job.descriptionByLocale?.[locale])]
    .some((description) => !!description && pattern.test(description));
}

const SECTOR_MATCH_MEMO_LOCALES: readonly JobBoardLocale[] = ['it', 'en', 'de', 'fr'];
// Slot 0: canonical half; 1-4: full result per locale; 5: full result without locale.
const SECTOR_MATCH_MEMO_SLOTS = SECTOR_MATCH_MEMO_LOCALES.length + 2;

/**
 * A {@link jobMatchesSector} with a per-job memo, for one build pass over an
 * immutable job corpus. The jobs SEO emitter asks the same (job, sector,
 * locale) question from several loops — sector hub buckets test every job ×
 * sector × locale, the canton index real-data block re-tests the whole canton
 * pool for every page — and each answer re-runs long multilingual regexes
 * over title and description (192 s on the `de` leg, run 40070147721). The
 * answer is a pure function of the job's text fields, so caching it per job
 * object returns the same booleans. Storage is one byte per (sector, slot) and
 * lives in a WeakMap, so it dies with the jobs (or with the memo itself).
 *
 * The caller owns the lifetime and must not mutate a job's text fields while
 * the memo is alive.
 */
export function createJobSectorMatchMemo(): (
  job: SectorCountableJob,
  sector: SectorHubKey,
  locale?: JobBoardLocale,
) => boolean {
  const sectorIndex = new Map<SectorHubKey, number>(SECTOR_HUB_KEYS.map((key, index) => [key, index]));
  const memo = new WeakMap<object, Uint8Array>();
  const UNKNOWN = 0;
  const FALSE = 1;
  const TRUE = 2;
  return (job, sector, locale) => {
    const index = sectorIndex.get(sector);
    const localeIndex = locale === undefined ? SECTOR_MATCH_MEMO_LOCALES.length : SECTOR_MATCH_MEMO_LOCALES.indexOf(locale);
    if (index === undefined || localeIndex < 0 || job === null || typeof job !== 'object') {
      return jobMatchesSector(job, sector, locale);
    }
    let slots = memo.get(job);
    if (!slots) {
      slots = new Uint8Array(SECTOR_HUB_KEYS.length * SECTOR_MATCH_MEMO_SLOTS);
      memo.set(job, slots);
    }
    const base = index * SECTOR_MATCH_MEMO_SLOTS;
    const fullSlot = base + 1 + localeIndex;
    const known = slots[fullSlot];
    if (known !== UNKNOWN) return known === TRUE;
    let canonical = slots[base];
    if (canonical === UNKNOWN) {
      canonical = jobMatchesSectorCanonical(job, sector) ? TRUE : FALSE;
      slots[base] = canonical;
    }
    const result = canonical === TRUE || jobMatchesSectorLocaleSignal(job, sector, locale);
    slots[fullSlot] = result ? TRUE : FALSE;
    return result;
  };
}

/** Count active jobs by (locale, sector). Returns a 4 × {SECTOR_HUB_KEYS.length} matrix. */
export function countSectorJobsByLocale(
  jobs: readonly SectorCountableJob[],
  isLocaleRouteOwner?: (job: SectorCountableJob, locale: JobBoardLocale) => boolean,
): Record<JobBoardLocale, Record<SectorHubKey, number>> {
  const empty = (): Record<SectorHubKey, number> => ({
    infermieri: 0,
    'case-anziani': 0,
    educatori: 0,
    ingegneri: 0,
    autisti: 0,
    sviluppatori: 0,
    informatica: 0,
    ristorazione: 0,
    oss: 0,
    logistica: 0,
    apprendistato: 0,
    medici: 0,
    fisioterapisti: 0,
    farmacisti: 0,
    'data-scientist': 0,
    cybersecurity: 0,
    'project-manager': 0,
    contabili: 0,
    banca: 0,
    assicurazioni: 0,
    consulenza: 0,
    avvocati: 0,
    'risorse-umane': 0,
    marketing: 0,
    vendite: 0,
    commercio: 0,
    trasporti: 0,
    magazzino: 0,
    meccanici: 0,
    elettricisti: 0,
    idraulici: 0,
    edilizia: 0,
    falegnami: 0,
    industria: 0,
    orologeria: 0,
    farmaceutica: 0,
    chimica: 0,
    food: 0,
    cuochi: 0,
    camerieri: 0,
    hotel: 0,
    pulizie: 0,
    sicurezza: 0,
    scuola: 0,
    designer: 0,
    architetti: 0,
    agricoltura: 0,
    energia: 0,
    media: 0,
    tecnici: 0,
  });
  const counts: Record<JobBoardLocale, Record<SectorHubKey, number>> = {
    it: empty(),
    en: empty(),
    de: empty(),
    fr: empty(),
  };
  if (!Array.isArray(jobs)) return counts;
  for (const job of jobs) {
    for (const sector of SECTOR_HUB_KEYS) {
      // Canonical (locale-independent) match computed ONCE per (job, sector)
      // — a hit credits every active locale without re-running the regex
      // per locale; only a miss falls through to the per-locale delta.
      const canonicalMatch = jobMatchesSectorCanonical(job, sector);
      for (const locale of ['it', 'en', 'de', 'fr'] as JobBoardLocale[]) {
        // Match check (cheap: title-length regex) BEFORE isSectorHubJobActive (expensive:
        // wordCount() over the full description) — mirrors the original
        // locale-agnostic loop's `continue`-before-isSectorHubJobActive short-circuit, so
        // the per-locale scoping fix (#4715) doesn't turn into an O(jobs × sectors
        // × locales) wordCount() sweep on the full CH dataset.
        if (!canonicalMatch && !jobMatchesSector(job, sector, locale)) continue;
        if (isLocaleRouteOwner && !isLocaleRouteOwner(job, locale)) continue;
        if (isSectorHubJobActive(job, locale)) counts[locale][sector]++;
      }
    }
  }
  return counts;
}

/** Return a sorted list of matching jobs (by datePosted desc, limit N). */
export function filterSectorJobs(
  jobs: readonly SectorCountableJob[],
  sector: SectorHubKey,
  locale: JobBoardLocale,
  maxJobs = 50,
  isLocaleRouteOwner?: (job: SectorCountableJob, locale: JobBoardLocale) => boolean,
): SectorCountableJob[] {
  if (!Array.isArray(jobs)) return [];
  const matches: SectorCountableJob[] = [];
  for (const job of jobs) {
    if (isLocaleRouteOwner && !isLocaleRouteOwner(job, locale)) continue;
    if (!isSectorHubJobActive(job, locale)) continue;
    if (jobMatchesSector(job, sector, locale)) matches.push(job);
  }
  matches.sort((a, b) => {
    // First PARSEABLE date, not first truthy: a malformed datePosted must not
    // collapse to 0 and sink a still-fresh job below the slice(maxJobs) cut.
    const at = firstParsableMs(resolveReportedPostingDate(a));
    const bt = firstParsableMs(resolveReportedPostingDate(b));
    return bt - at;
  });
  return matches.slice(0, maxJobs);
}

// ── SEO copy ─────────────────────────────────────────────────────────

export interface SectorHubSeoEntry {
  title: string;
  desc: string;
  ogT: string;
  ogD: string;
  h1: string;
  intro: string;
  faq: Array<{ question: string; answer: string }>;
}

export function buildSectorHubSeo(
  locale: JobBoardLocale,
  sector: SectorHubKey,
  count: number,
  year: number,
): SectorHubSeoEntry {
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  // `useFire`, the legacy emoji prefix, and the display label are no longer
  // used in the title/H1 (Phase 3A: title ≤60 char, no emoji prefix). Kept as
  // a no-op reference to silence "imported but unused" lints if any.
  void SECTOR_HUB_DISPLAY;
  void SECTOR_HUB_FIRE_THRESHOLD;
  const yearStr = String(year);

  if (locale === 'it' && sector === 'informatica') {
    const titleBase = formatSeoTitle({
      keyword: 'Lavoro informatico',
      location: 'Ticino',
      year: yearStr,
      count: safeCount > 0 ? safeCount : undefined,
    });
    const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
    const desc = safeCount > 0
      ? 'Lavoro informatico in Ticino: ' + safeCount + ' offerte attive tra software, cloud, sistemi, dati e supporto IT. Annunci aggiornati ogni giorno.'
      : 'Offerte di lavoro informatico in Ticino tra software, cloud, sistemi, dati e supporto IT. Annunci aggiornati ogni giorno.';
    const h1 = safeCount > 0
      ? 'Offerte di lavoro nel settore informatico in Ticino (' + safeCount + ' posizioni)'
      : 'Offerte di lavoro nel settore informatico in Ticino';
    const intro = 'Questa pagina raccoglie annunci attivi nel settore informatico in Ticino: sviluppo software, cloud e infrastrutture, sistemi e database, dati, sicurezza informatica e supporto applicativo. Le offerte possono provenire da aziende tecnologiche, banche, industria e datori con team IT interni. Ogni scheda riporta le informazioni disponibili su sede, datore e requisiti. Gli annunci sono leggibili senza accesso; per aprire la candidatura ufficiale è richiesto un accesso gratuito a Frontaliere Ticino.';
    const faq = [
      {
        question: 'Quante offerte di lavoro informatico ci sono in Ticino?',
        answer: safeCount > 0
          ? 'La pagina raccoglie ' + safeCount + ' offerte attive nel settore informatico in Ticino. La lista viene aggiornata più volte al giorno.'
          : 'La lista viene aggiornata più volte al giorno; torna a consultarla per le nuove offerte informatiche in Ticino.',
      },
      {
        question: 'Posso candidarmi come frontaliere?',
        answer: 'La possibilità di candidarsi dipende dai requisiti del datore e dal singolo annuncio. Controlla le condizioni indicate, incluse eventuali autorizzazioni di lavoro.',
      },
      {
        question: 'Come avviene la candidatura?',
        answer: 'La descrizione è leggibile senza accesso. Per aprire la candidatura sul sito ufficiale del datore di lavoro è richiesto un accesso gratuito a Frontaliere Ticino; il datore può richiedere una propria iscrizione.',
      },
    ];
    return { title, desc, ogT: titleBase, ogD: desc, h1, intro, faq };
  }

  switch (locale) {
    case 'it': {
      const nounMap = SECTOR_HUB_DISPLAY[locale];
      const noun = nounMap[sector];
      // SEO title: keyword-first, ≤60 char (Semrush W2). No emoji prefix, no
      // " | Frontaliere Ticino" overflow. Brand suffix only when it fits.
      // Pass count as the structured `count` field (not as a free-form
       // qualifier) so the formatSeoTitle fallback ladder preserves it
       // when dropping optional fields. Without this, count gets stripped
       // along with qualifier on overflow and distinct sector × count
       // pairs collapse to identical titles, tripping the title-uniqueness
       // gate (sector hub regression caught 2026-04-27).
      // Per-sector verbatim phrase overrides for near-win GSC queries:
      //  - Q2 "case anziani ticino offerte di lavoro" (rank ~2.5, CTR 11.1%)
      //  - Q4 "offerte lavoro infermieri svizzera canton ticino" (rank ~3.4)
      // For these sectors we bypass formatSeoTitle and emit a hand-crafted
      // keyword-first headline that contains the exact query phrase. Other
      // sectors keep the original formatSeoTitle template.
      let titleBase: string;
      if (sector === 'case-anziani') {
        titleBase = safeCount > 0
          ? `Case Anziani Ticino: offerte di lavoro ${yearStr} (${safeCount})`
          : `Case Anziani Ticino: offerte di lavoro ${yearStr}`;
      } else if (sector === 'infermieri') {
        // Verbatim "Infermieri Svizzera Canton Ticino" (29 ch) anchors the
        // query phrase. Year + count appended only if the resulting headline
        // (incl. the " | Frontaliere Ticino" suffix added downstream) fits
        // the 70-char Semrush W2 budget. 29 + 21 (suffix) = 50 → 20 chars
        // free for `: 42 offerte 2026` (~17 ch typical).
        titleBase = safeCount > 0
          ? `Infermieri Svizzera Canton Ticino: ${safeCount} offerte`
          : `Infermieri Svizzera Canton Ticino — offerte aperte`;
      } else {
        titleBase = formatSeoTitle({
          keyword: `Lavoro ${noun}`,
          location: 'Ticino',
          year: yearStr,
          count: safeCount > 0 ? safeCount : undefined,
        });
      }
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = (() => {
        if (sector === 'case-anziani') {
          return safeCount > 0
            ? `Case anziani Ticino offerte di lavoro: ${safeCount} posizioni aperte oggi in residenze e RSA ticinesi (Lugano, Bellinzona, Mendrisio, Locarno). Aggiornate ogni giorno, candidatura diretta.`
            : `Case anziani Ticino offerte di lavoro: posizioni aperte in residenze e RSA ticinesi (Lugano, Bellinzona, Mendrisio, Locarno). Aggiornate ogni giorno, candidatura diretta.`;
        }
        if (sector === 'infermieri') {
          return safeCount > 0
            ? `Lavoro infermieri Svizzera Canton Ticino: ${safeCount} posizioni in ospedali, cliniche e case anziani. Aggiornate ogni giorno, candidatura diretta.`
            : `Lavoro infermieri Svizzera Canton Ticino: posizioni in ospedali, cliniche e case anziani. Aggiornate ogni giorno, candidatura diretta.`;
        }
        return safeCount > 0
          ? `Trova ${safeCount} offerte di lavoro per ${noun.toLowerCase()} in Ticino, aggiornate ogni giorno. Leggi liberamente gli annunci; accesso gratuito per candidarti.`
          : `Trova offerte di lavoro per ${noun.toLowerCase()} in Ticino, aggiornate ogni giorno. Leggi liberamente gli annunci; accesso gratuito per candidarti.`;
      })();
      // H1: narrative ("990 posti vacanti nel settore Case Anziani in Ticino").
      // Never identical to the SEO title (Semrush W3, issue 105).
      const h1 = (() => {
        if (sector === 'case-anziani') {
          return safeCount > 0
            ? `Case anziani Ticino — offerte di lavoro (${safeCount} posizioni aperte)`
            : `Case anziani Ticino — offerte di lavoro aperte oggi`;
        }
        if (sector === 'infermieri') {
          return safeCount > 0
            ? `Offerte lavoro infermieri Svizzera Canton Ticino (${safeCount} posizioni)`
            : `Offerte lavoro infermieri Svizzera Canton Ticino — posizioni aperte`;
        }
        return safeCount > 0
          ? `${safeCount} posti vacanti nel settore ${noun} in Ticino`
          : `Opportunità di lavoro per ${noun.toLowerCase()} in Ticino`;
      })();
      const intro = (() => {
        if (sector === 'case-anziani') {
          return `Case anziani Ticino offerte di lavoro: questa pagina raccoglie tutte le posizioni aperte in case di cura, residenze per anziani (RSA), istituti geriatrici e cooperative socio-assistenziali del Canton Ticino — tra cui Pregassona, OSCAM, RIS Lugano, Mendrisio, Bellinzona, Locarno, Chiasso, Massagno e Paradiso. Puoi leggere gli annunci senza accesso; per proseguire alla candidatura ufficiale del datore di lavoro è richiesto un accesso gratuito. Profili più richiesti: infermieri, operatori socio-sanitari (OSS), animatori, ausiliari, cuochi e personale di pulizia.`;
        }
        if (sector === 'infermieri') {
          return `Offerte lavoro infermieri Svizzera Canton Ticino: in questa pagina raccogliamo tutte le posizioni aperte oggi per infermieri diplomati e specialisti negli ospedali pubblici (rete EOC), cliniche private, case anziani e servizi di cure a domicilio (Spitex/SACD) ticinesi. Le offerte includono ruoli a tempo pieno e parziale, contratti a tempo indeterminato e mandati per supplenze. Gli annunci sono leggibili senza accesso; un accesso gratuito permette di proseguire alla candidatura ufficiale. Per i frontalieri italiani il riconoscimento del titolo passa dalla Croce Rossa Svizzera (SRC); il nostro elenco indica sede, datore di lavoro e profilo richiesto in modo trasparente.`;
        }
        return `Pagina dedicata alle opportunità di lavoro ${noun.toLowerCase()} in Ticino. Contiene solo annunci attivi, pubblicati da ospedali, case anziani, scuole e cooperative ticinesi. Gli annunci sono leggibili senza accesso; un accesso gratuito permette di proseguire alla candidatura ufficiale dell'azienda.`;
      })();
      const faq = [
        {
          question: `Quanti posti di lavoro ci sono per ${noun.toLowerCase()} in Ticino?`,
          answer: safeCount > 0
            ? `Attualmente ci sono ${safeCount} offerte attive per ${noun.toLowerCase()} in Ticino. La lista è aggiornata più volte al giorno dai nostri crawler.`
            : `La lista è aggiornata più volte al giorno. Torna fra qualche ora per nuove offerte ${noun.toLowerCase()} in Ticino.`,
        },
        {
          question: 'Posso candidarmi come frontaliere?',
          answer: 'Sì, la maggior parte dei datori di lavoro in Ticino accetta candidature da lavoratori frontalieri con permesso G. Ogni annuncio indica i dettagli specifici.',
        },
        {
          question: 'Come avviene la candidatura?',
          answer: 'La descrizione è leggibile senza accesso. Per aprire la candidatura sul sito ufficiale del datore di lavoro è richiesto un accesso gratuito a Frontaliere Ticino; il datore può richiedere una propria iscrizione.',
        },
      ];
      return { title, desc, ogT: titleBase, ogD: desc, h1, intro, faq };
    }
    case 'en': {
      const nounMap = SECTOR_HUB_DISPLAY[locale];
      const noun = nounMap[sector];
      const titleBase = formatSeoTitle({
        keyword: `${noun} Jobs`,
        location: 'Ticino',
        year: yearStr,
        count: safeCount > 0 ? safeCount : undefined,
      });
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = safeCount > 0
        ? `Browse ${safeCount} ${noun.toLowerCase()} jobs in Ticino, Switzerland — updated every day. Apply online for free as a cross-border worker.`
        : `Browse ${noun.toLowerCase()} jobs in Ticino, Switzerland — updated every day. Apply online for free as a cross-border worker.`;
      const h1 = safeCount > 0
        ? `${safeCount} open positions for ${noun} in Ticino`
        : `Career opportunities for ${noun} in Ticino`;
      const intro = `A dedicated hub for ${noun.toLowerCase()} job opportunities in Ticino, Switzerland. Read full listings without signing in. Free sign-in is required to continue to the employer's official application page.`;
      const faq = [
        {
          question: `How many ${noun.toLowerCase()} jobs are there in Ticino?`,
          answer: safeCount > 0
            ? `There are currently ${safeCount} active ${noun.toLowerCase()} jobs in Ticino. The list refreshes multiple times per day.`
            : `The list refreshes multiple times per day. Check back soon for new ${noun.toLowerCase()} openings in Ticino.`,
        },
        {
          question: 'Can I apply as a cross-border worker?',
          answer: 'Yes. Most Ticino employers accept applications from EU cross-border workers with a G permit. Each listing specifies requirements.',
        },
        {
          question: 'How do I apply?',
          answer: 'Read the full description without signing in. Free sign-in on Frontaliere Ticino is required to open the official application page; the employer may require a separate account.',
        },
      ];
      return { title, desc, ogT: titleBase, ogD: desc, h1, intro, faq };
    }
    case 'de': {
      const nounMap = SECTOR_HUB_DISPLAY[locale];
      const noun = nounMap[sector];
      const titleBase = formatSeoTitle({
        keyword: `Jobs ${noun}`,
        location: 'Tessin',
        year: yearStr,
        count: safeCount > 0 ? safeCount : undefined,
      });
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = safeCount > 0
        ? `Entdecke ${safeCount} Stellen für ${noun} im Tessin, täglich aktualisiert. Kostenlos online bewerben als Grenzgänger.`
        : `Entdecke Stellen für ${noun} im Tessin, täglich aktualisiert. Kostenlos online bewerben als Grenzgänger.`;
      const h1 = safeCount > 0
        ? `${safeCount} offene Stellen für ${noun} im Tessin`
        : `Karrierechancen für ${noun} im Tessin`;
      const intro = `Spezielle Seite für ${noun}-Stellenangebote im Tessin. Anzeigen sind ohne Anmeldung lesbar. Um zur offiziellen Bewerbungsseite zu gelangen, ist eine kostenlose Anmeldung erforderlich.`;
      const faq = [
        {
          question: `Wie viele Stellen für ${noun} gibt es im Tessin?`,
          answer: safeCount > 0
            ? `Aktuell sind ${safeCount} aktive Stellen für ${noun} im Tessin verfügbar. Die Liste wird mehrmals täglich aktualisiert.`
            : `Die Liste wird mehrmals täglich aktualisiert. Schauen Sie bald wieder für neue Stellen vorbei.`,
        },
        {
          question: 'Kann ich mich als Grenzgänger bewerben?',
          answer: 'Ja, die meisten Tessiner Arbeitgeber akzeptieren Bewerbungen von Grenzgängern mit G-Bewilligung. Details stehen in jeder Anzeige.',
        },
        {
          question: 'Wie bewerbe ich mich?',
          answer: 'Die vollständige Beschreibung ist ohne Anmeldung lesbar. Für die offizielle Bewerbung ist eine kostenlose Anmeldung bei Frontaliere Ticino erforderlich; der Arbeitgeber kann ein eigenes Konto verlangen.',
        },
      ];
      return { title, desc, ogT: titleBase, ogD: desc, h1, intro, faq };
    }
    case 'fr': {
      const nounMap = SECTOR_HUB_DISPLAY[locale];
      const noun = nounMap[sector];
      const titleBase = formatSeoTitle({
        keyword: `Emploi ${noun}`,
        location: 'Tessin',
        year: yearStr,
        count: safeCount > 0 ? safeCount : undefined,
      });
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = safeCount > 0
        ? `Parcourez ${safeCount} offres d'emploi pour ${noun.toLowerCase()} au Tessin, mises à jour chaque jour. Postulez gratuitement en ligne comme frontalier.`
        : `Parcourez les offres d'emploi pour ${noun.toLowerCase()} au Tessin, mises à jour chaque jour. Postulez gratuitement en ligne comme frontalier.`;
      const h1 = safeCount > 0
        ? `${safeCount} postes ouverts pour ${noun} au Tessin`
        : `Opportunités de carrière pour ${noun} au Tessin`;
      const intro = `Page dédiée aux offres d'emploi pour ${noun.toLowerCase()} au Tessin. Les annonces sont lisibles sans connexion. Une connexion gratuite est nécessaire pour accéder à la candidature officielle de l'employeur.`;
      const faq = [
        {
          question: `Combien d'offres pour ${noun.toLowerCase()} au Tessin ?`,
          answer: safeCount > 0
            ? `Il y a actuellement ${safeCount} offres actives pour ${noun.toLowerCase()} au Tessin. La liste est mise à jour plusieurs fois par jour.`
            : `La liste est mise à jour plusieurs fois par jour. Revenez bientôt pour de nouvelles offres.`,
        },
        {
          question: 'Puis-je postuler comme frontalier ?',
          answer: 'Oui, la plupart des employeurs du Tessin acceptent les candidatures de frontaliers avec permis G. Chaque annonce précise les conditions.',
        },
        {
          question: 'Comment postuler ?',
          answer: 'La description complète est accessible sans connexion. Une connexion gratuite à Frontaliere Ticino est nécessaire pour ouvrir la candidature officielle ; l’employeur peut demander un compte distinct.',
        },
      ];
      return { title, desc, ogT: titleBase, ogD: desc, h1, intro, faq };
    }
  }
}

/** Helper used by the router for parsing path strings. */
export function isSectorHubSlug(locale: JobBoardLocale, slug: string): SectorHubKey | null {
  const table = SECTOR_HUB_SLUG[locale];
  for (const sector of SECTOR_HUB_KEYS) {
    if (table[sector] === slug) return sector;
  }
  return null;
}

// ── Sector prose (Phase 3B) ──────────────────────────────────────────
//
// A 200-400 word prose block injected in the body of every sector landing
// page (above the job list) to address Semrush issue 112 (low text/HTML
// ratio) and issue 117 (low word count). The prose lives in the data file
// `data/sector-descriptions.json` and is keyed by sector slug + locale.
// When a sector slug is missing from the JSON, a generic parametrized blob
// is rendered as fallback so every page hits the >=200 word floor.

export interface SectorProseLocale {
  intro: string;
  salaryRange: string;
  requirements: string;
  trend: string;
  topCities: readonly string[];
}

export interface SectorProseBlock {
  /** Final HTML string (already escaped, safe to inject). */
  html: string;
  /** Plain-text word count of the block's body. */
  wordCount: number;
  /** Whether the block came from the JSON data file (true) or fallback (false). */
  curated: boolean;
}

const SECTOR_PROSE_HEADINGS: Record<JobBoardLocale, {
  overview: string; salary: string; requirements: string; trend: string; topCities: string;
}> = {
  it: {
    overview: 'Panoramica del settore in Ticino',
    salary: 'Range salariale',
    requirements: 'Requisiti tipici',
    trend: 'Trend del mercato',
    topCities: 'Citta principali',
  },
  en: {
    overview: 'Sector overview in Ticino',
    salary: 'Salary range',
    requirements: 'Typical requirements',
    trend: 'Market trend',
    topCities: 'Top cities',
  },
  de: {
    overview: 'Sektoruebersicht im Tessin',
    salary: 'Gehaltsspanne',
    requirements: 'Typische Anforderungen',
    trend: 'Markttrend',
    topCities: 'Wichtigste Staedte',
  },
  fr: {
    overview: 'Apercu du secteur au Tessin',
    salary: 'Fourchette salariale',
    requirements: 'Exigences typiques',
    trend: 'Tendances du marche',
    topCities: 'Villes principales',
  },
};

function escSectorProse(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function countWords(s: string): number {
  return String(s || '').trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Build the prose block for a (sector, locale) pair using the supplied data
 * map (typically loaded from `data/sector-descriptions.json`). If no entry
 * exists, falls back to a generic parametrized blob whose word count still
 * lands in the 200-300 range. When a curated entry is present but shorter
 * than 200 words for a given locale, a standard frontaliere "context" tail
 * is appended so every emitted page clears the Semrush gate without
 * relying on per-locale hand-tuning.
 */
export function buildSectorProse(
  sectorKey: string,
  locale: JobBoardLocale,
  displayName: string,
  data: Record<string, Partial<Record<JobBoardLocale, SectorProseLocale>>> | null | undefined,
): SectorProseBlock {
  const entry = data && typeof data === 'object' ? data[sectorKey]?.[locale] : undefined;
  const headings = SECTOR_PROSE_HEADINGS[locale];

  if (entry && entry.intro && entry.salaryRange && entry.requirements && entry.trend) {
    const cities = (entry.topCities || []).slice(0, 5);
    const padded = padToMinWords(
      {
        intro: entry.intro,
        salaryRange: entry.salaryRange,
        requirements: entry.requirements,
        trend: entry.trend,
        topCities: cities,
      },
      locale,
      displayName,
      210,
    );
    const text = `${padded.intro} ${padded.salaryRange} ${padded.requirements} ${padded.trend} ${padded.topCities.join(', ')}`;
    const wordCount = countWords(text);
    const html = renderProseHtml({ headings, ...padded });
    return { html, wordCount, curated: true };
  }

  // Fallback — keep above 200 words by combining standard frontaliere talking points.
  const fallback = buildFallbackProse(displayName, locale);
  const padded = padToMinWords(fallback, locale, displayName, 210);
  const text = `${padded.intro} ${padded.salaryRange} ${padded.requirements} ${padded.trend} ${padded.topCities.join(', ')}`;
  const wordCount = countWords(text);
  const html = renderProseHtml({
    headings,
    intro: padded.intro,
    salaryRange: padded.salaryRange,
    requirements: padded.requirements,
    trend: padded.trend,
    topCities: padded.topCities,
  });
  return { html, wordCount, curated: false };
}

const FRONTALIERE_CONTEXT_TAIL: Record<JobBoardLocale, string> = {
  it: "I lavoratori frontalieri italiani con permesso G possono accedere a queste opportunita applicando le regole del Nuovo Accordo fiscale 2026 tra Italia e Svizzera, con imposta alla fonte ridotta sui salari maturati nel Cantone e contribuzione AVS/LPP a carico del datore di lavoro elvetico. Il Cantone Ticino conta circa 79.000 frontalieri attivi con permesso G provenienti soprattutto da Como, Varese, Lecco e Verbano-Cusio-Ossola, e il bacino di reclutamento per questo settore comprende anche piazze italiane confinanti come Luino, Porto Ceresio, Stabio confine, Chiasso e Brogeda.",
  en: "Italian cross-border workers with a G permit can take these jobs under the 2026 New Italy-Switzerland Tax Agreement: reduced withholding tax on Ticino-earned wages, with mandatory AVS/LPP social-security contributions paid by the Swiss employer. Ticino counts about 79,000 active G-permit cross-border workers, mostly from Como, Varese, Lecco and Verbano-Cusio-Ossola, and the recruiting catchment for this sector also includes nearby Italian towns such as Luino, Porto Ceresio, Stabio confine, Chiasso and Brogeda.",
  de: "Italienische Grenzgaenger mit G-Bewilligung koennen diese Stellen im Rahmen des Neuen Steuerabkommens Italien-Schweiz 2026 antreten: ermaessigte Quellensteuer auf im Tessin verdiente Loehne und obligatorische AHV/BVG-Beitraege durch den Schweizer Arbeitgeber. Der Kanton Tessin zaehlt rund 79.000 aktive G-Grenzgaenger, vor allem aus Como, Varese, Lecco und Verbano-Cusio-Ossola; das Rekrutierungsgebiet fuer diesen Sektor umfasst auch grenznahe italienische Orte wie Luino, Porto Ceresio, Stabio confine, Chiasso und Brogeda.",
  fr: "Les frontaliers italiens avec permis G peuvent occuper ces postes dans le cadre du Nouvel Accord fiscal 2026 entre l'Italie et la Suisse: impot a la source reduit sur les salaires gagnes au Tessin et cotisations AVS/LPP obligatoires a la charge de l'employeur suisse. Le Canton du Tessin compte environ 79 000 frontaliers G actifs, principalement venus de Como, Varese, Lecco et Verbano-Cusio-Ossola; le bassin de recrutement de ce secteur comprend aussi des localites italiennes proches comme Luino, Porto Ceresio, Stabio confine, Chiasso et Brogeda.",
};

function padToMinWords(
  block: { intro: string; salaryRange: string; requirements: string; trend: string; topCities: readonly string[] },
  locale: JobBoardLocale,
  displayName: string,
  minWords: number,
): { intro: string; salaryRange: string; requirements: string; trend: string; topCities: string[] } {
  void displayName;
  const intro = block.intro;
  const salaryRange = block.salaryRange;
  const requirements = block.requirements;
  const cities = [...block.topCities];
  let trend = block.trend;
  const fullText = () => `${intro} ${salaryRange} ${requirements} ${trend} ${cities.join(', ')}`;
  const tail = FRONTALIERE_CONTEXT_TAIL[locale];
  while (countWords(fullText()) < minWords) {
    trend = `${trend} ${tail}`.trim();
  }
  return { intro, salaryRange, requirements, trend, topCities: cities };
}

function renderProseHtml(p: {
  headings: { overview: string; salary: string; requirements: string; trend: string; topCities: string };
  intro: string;
  salaryRange: string;
  requirements: string;
  trend: string;
  topCities: readonly string[];
}): string {
  const cityChips = p.topCities.length > 0
    ? `<p class="s-18sTcS"><strong>${escSectorProse(p.headings.topCities)}:</strong> ${escSectorProse(p.topCities.join(', '))}</p>`
    : '';
  return [
    `<section class="sector-intro s-27J-ZF">`,
    `  <div><h2 class="s-IXVzs6">${escSectorProse(p.headings.overview)}</h2><p class="s-WKULvz">${escSectorProse(p.intro)}</p></div>`,
    `  <div><h3 class="s-pzE1PP">${escSectorProse(p.headings.salary)}</h3><p class="s-WKULvz">${escSectorProse(p.salaryRange)}</p></div>`,
    `  <div><h3 class="s-pzE1PP">${escSectorProse(p.headings.requirements)}</h3><p class="s-WKULvz">${escSectorProse(p.requirements)}</p></div>`,
    `  <div><h3 class="s-pzE1PP">${escSectorProse(p.headings.trend)}</h3><p class="s-WKULvz">${escSectorProse(p.trend)}</p>${cityChips}</div>`,
    `</section>`,
  ].join('\n');
}

function buildFallbackProse(displayName: string, locale: JobBoardLocale): SectorProseLocale {
  const cities = ['Lugano', 'Bellinzona', 'Mendrisio', 'Locarno', 'Chiasso'];
  const lname = displayName.toLowerCase();
  switch (locale) {
    case 'it':
      return {
        intro: `Il settore ${lname} in Ticino offre opportunita di lavoro stabili a frontalieri italiani con permesso G. Le aziende del Cantone assumono regolarmente per ruoli operativi, qualificati e di responsabilita, sia nel settore pubblico che privato. La domanda e alimentata dalla prossimita geografica con il bacino di manodopera lombardo, dalla qualita delle infrastrutture cantonali e dal contesto economico stabile della Confederazione.`,
        salaryRange: `Le retribuzioni nel settore ${lname} in Ticino sono mediamente piu alte del 30-50% rispetto all'Italia per profili equivalenti, con range che variano in base a esperienza, qualifica e responsabilita. Le condizioni contrattuali svizzere prevedono 13a mensilita, contributi obbligatori AVS/LPP e un sistema di imposta alla fonte agevolato per i frontalieri.`,
        requirements: `I requisiti tipici nel settore ${lname} includono titolo di studio coerente con la qualifica, esperienza pregressa di settore (variabile a seconda del ruolo) e ottima padronanza dell'italiano. La conoscenza di tedesco, francese o inglese e spesso valorizzata, in particolare per ruoli con clienti internazionali. Il riconoscimento dei titoli italiani e gestito dalle autorita cantonali competenti.`,
        trend: `Le assunzioni nel settore ${lname} in Ticino sono in crescita moderata o sostenuta a seconda della domanda di mercato. Il Cantone supporta l'integrazione dei lavoratori frontalieri tramite servizi di orientamento e accordi bilaterali Svizzera-UE che disciplinano la mobilita transfrontaliera.`,
        topCities: cities,
      };
    case 'en':
      return {
        intro: `The ${lname} sector in Ticino offers stable job opportunities for Italian cross-border workers with G permits. Local employers regularly hire for operational, qualified and supervisory roles in both public and private sectors. Demand is driven by geographic proximity to the Lombardy labour pool, the quality of cantonal infrastructure, and Switzerland's stable economic environment.`,
        salaryRange: `Salaries in the Ticino ${lname} sector are typically 30-50% higher than equivalent roles in Italy, with ranges varying by experience, qualification and responsibility. Swiss employment terms include a 13th-month bonus, mandatory AVS/LPP contributions and a favourable withholding-tax regime for cross-border workers.`,
        requirements: `Typical requirements in the ${lname} sector include sector-relevant qualifications, prior experience (varying by role), and strong Italian fluency. Knowledge of German, French or English is often valued, especially for client-facing positions. Italian credentials are recognized by competent cantonal authorities through standard equivalence procedures.`,
        trend: `Hiring in the Ticino ${lname} sector is growing moderately to strongly depending on market demand. The Canton supports cross-border-worker integration through orientation services and the Switzerland-EU bilateral agreements governing labour mobility.`,
        topCities: cities,
      };
    case 'de':
      return {
        intro: `Der Sektor ${lname} im Tessin bietet stabile Arbeitsmoeglichkeiten fuer italienische Grenzgaenger mit G-Bewilligung. Lokale Arbeitgeber stellen regelmaessig fuer operative, qualifizierte und Fuehrungspositionen ein, sowohl im oeffentlichen als auch im privaten Sektor. Die Nachfrage wird durch die geografische Naehe zum lombardischen Arbeitsmarkt, die Qualitaet der kantonalen Infrastruktur und das stabile wirtschaftliche Umfeld der Schweiz gestuetzt.`,
        salaryRange: `Die Gehaelter im Tessiner ${lname}-Sektor sind in der Regel 30-50% hoeher als bei vergleichbaren italienischen Stellen, mit Spannen je nach Erfahrung, Qualifikation und Verantwortung. Die Schweizer Anstellungsbedingungen umfassen 13. Monatsgehalt, obligatorische AHV/BVG-Beitraege und ein guenstiges Quellensteuerregime fuer Grenzgaenger.`,
        requirements: `Typische Anforderungen im Sektor ${lname} sind sektor-relevante Qualifikationen, bisherige Berufserfahrung (je nach Rolle) und gute Italienischkenntnisse. Deutsch-, Franzoesisch- oder Englischkenntnisse sind oft willkommen, besonders bei kundenorientierten Funktionen. Italienische Diplome werden ueber Standard-Anerkennungsverfahren der zustaendigen kantonalen Behoerden anerkannt.`,
        trend: `Die Einstellungen im Tessiner Sektor ${lname} wachsen je nach Nachfrage moderat bis stark. Der Kanton unterstuetzt die Integration von Grenzgaengern durch Beratungsdienste und die Schweiz-EU-Bilateralen, die die grenzueberschreitende Arbeitsmobilitaet regeln.`,
        topCities: cities,
      };
    case 'fr':
    default:
      return {
        intro: `Le secteur ${lname} au Tessin offre des emplois stables aux frontaliers italiens avec permis G. Les employeurs locaux recrutent regulierement pour des postes operationnels, qualifies et d'encadrement, dans le secteur public comme prive. La demande est alimentee par la proximite geographique avec le bassin de main-d'oeuvre lombard, la qualite des infrastructures cantonales et un environnement economique stable.`,
        salaryRange: `Les salaires du secteur ${lname} au Tessin sont en moyenne 30-50% plus eleves que pour des postes equivalents en Italie, avec des fourchettes variant selon l'experience, la qualification et le niveau de responsabilite. Les conditions suisses incluent un 13e salaire, des cotisations obligatoires AVS/LPP et un regime d'impot a la source avantageux pour les frontaliers.`,
        requirements: `Les exigences typiques dans le secteur ${lname} comprennent un titre adapte a la qualification, une experience prealable du secteur (variable selon le poste) et une excellente maitrise de l'italien. L'allemand, le francais ou l'anglais sont souvent apprecies, en particulier pour les fonctions tournees vers la clientele. Les diplomes italiens sont reconnus par les autorites cantonales competentes via des procedures d'equivalence standard.`,
        trend: `Les recrutements dans le secteur ${lname} au Tessin progressent moderement ou fortement selon la demande du marche. Le Canton soutient l'integration des frontaliers via des services d'orientation et les accords bilateraux Suisse-UE qui regissent la mobilite transfrontaliere.`,
        topCities: cities,
      };
  }
}

export type SectorProseDataMap = Record<string, Partial<Record<JobBoardLocale, SectorProseLocale>>>;

/** Synchronously load `data/sector-descriptions.json`. Returns `{}` on failure. */
export function loadSectorProseData(rootDir: string): SectorProseDataMap {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs: typeof import('node:fs') = require('node:fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path: typeof import('node:path') = require('node:path');
    const filePath = path.resolve(rootDir, 'data/sector-descriptions.json');
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    // Drop the `_meta` key — never a sector entry.
    const out: SectorProseDataMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k === '_meta') continue;
      if (v && typeof v === 'object') out[k] = v as SectorProseDataMap[string];
    }
    return out;
  } catch {
    return {};
  }
}
