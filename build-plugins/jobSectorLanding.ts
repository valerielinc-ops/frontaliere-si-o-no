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

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { JobBoardLocale } from './jobBoardSeoPure';
import { clampSiteSuffix, formatSeoH1, formatSeoTitle } from './shared/seoContentTokensPure';
import { firstParsableMs } from './shared/firstParsableDate';
import { assertLocaleTablesComplete, findMissingLocaleTableEntries } from './shared/localeTableCompleteness';
import { SECTION_LEGACY_TI } from './shared/cantonSection';
import { ARCHITECT_TECH_QUALIFIER_RE, ARCHITECT_TECH_QUALIFIER_SRC } from './shared/architectTechQualifier';
import { HEALTH_SECTOR_TITLE_MATCHERS } from './shared/healthSectorTitleMatchers';
import {
  FRENCH_WAIT_STAFF,
  SERVICE_STAFF_TITLE,
  DRIVER_TITLE_ADDITIONS,
  ACCOUNTING_TITLE_ADDITIONS,
  EDUCATOR_TITLE_ADDITIONS,
  HEALTHCARE_ASSISTANT_TITLE_ADDITIONS,
} from './shared/jobRoleTitleSignals';
import {
  APPRENTICESHIP_WORD,
  FACTORY_WORKER_TITLE,
  GARDENER_TITLE,
  INTERNSHIP_WORD,
  OFFICE_STAFF_TITLE,
  PLUMBING_HEATING_TITLE,
  SECTORS_WITHOUT_TRAINEES,
  SECTOR_TITLE_VETO,
  SHOP_STAFF_TITLE,
  SOURCE_TITLE_SECTORS,
  TRAINING_SECTOR_KIND,
} from './shared/sectorRoleTitles';
import { CULINARY_ROLE_TITLE, hospitalityRoleOr } from '../scripts/lib/culinary-role.mjs';
import { classifyTrainingRole, isTrainingJob, originalJobTitle } from '../scripts/lib/training-role.mjs';

export * from './shared/jobSectorPaths';

import {
  SECTOR_HUB_KEYS,
  SECTOR_HUB_LOCALE_PREFIX,
  SECTOR_HUB_SECTION,
  SECTOR_HUB_SLUG,
  buildSectorHubPath,
  type SectorHubKey,
} from './shared/jobSectorPaths';
import { sectorEvidenceSentence, type SectorHubEvidence } from './shared/sectorHubEvidence';
import { buildSectorHubCopy } from './shared/sectorHubCopy';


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
    impiegati: 'Impiegati d’ufficio',
    stage: 'Stage',
    operai: 'Operai',
    giardinieri: 'Giardinieri',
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
    impiegati: 'Office Staff',
    stage: 'Internships',
    operai: 'Factory Workers',
    giardinieri: 'Gardeners',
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
    impiegati: 'Büroangestellte',
    stage: 'Praktika',
    operai: 'Produktionsmitarbeiter',
    giardinieri: 'Gärtner',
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
    impiegati: 'Employés de bureau',
    stage: 'Stages',
    operai: 'Ouvriers de production',
    giardinieri: 'Jardiniers',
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
 * `jobMatchesSectorCanonical` concatena title + tags con `' \n '`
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
 * IT', tags: ['Security Officer']}` — matchavano il lessico cyber senza far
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

// Source feeds use hyphens and horizontal Unicode spacing in this role name.
const PHARMA_ASSISTANT_SEP_SRC = String.raw`[\p{Pd}\p{Zs}\t]*`;

/** A home for the elderly named in full, wherever the ad says it. */
const NAMED_CARE_HOME = /(?:cas[ae]|centr[oi]|istitut[oi]|residenz[ae])[ -](?:per[ -])?anzian|oscam|\b(?:ris|lis)\b[ -](?:lugano|mendrisio|bellinzona|locarno|chiasso|biasca|airolo|tesserete|pregassona|breganzona|massagno|paradiso|melide|morbio|stabio|capolago|riva[ -]san[ -]vitale|sessa|sonvico|tegna|gordola|maggia|cevio)/i;

export const SECTOR_MATCHERS: Record<SectorHubKey, RegExp> = {
  infermieri: HEALTH_SECTOR_TITLE_MATCHERS.infermieri,
  // NOTE: do NOT add 3-letter abbreviations like \bris\b or \blis\b here —
  // they match high-frequency substrings ("Paris", "Polis", random IT/EN
  // tokens) and inflate the count by ~10× with false positives. Instead,
  // require the full Italian institutional acronyms to be followed by a
  // ticinese town to anchor them ("RIS Lugano", "LIS Pregassona", ...).
  'case-anziani': new RegExp(`${NAMED_CARE_HOME.source}|altenpfleg|altersheim|pflegeheim|elderly[ -]care|nursing[ -]home|maison[ -]de[ -]retraite|ehpad`, 'i'),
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
    HEALTH_SECTOR_TITLE_MATCHERS.oss,
  logistica:
    /logistic[ao]|logistico|logisticien|logistique|magazzin|magazziner|warehouse|warehouseman|lagerist|lagerlogistik|logistiker|carrellis|fork[ -]?lift|carrelli[ -]elevator|spediz|spedizionier|shipping[ -]clerk|customs[ -]broker|forwarder|spediteur|cargo[ -]handler/i,
  // Only a word filter: `classifyTrainingRole` decides (TRAINING_SECTOR_KIND).
  apprendistato: APPRENTICESHIP_WORD,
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
    // tags: ['Security Officer']}` scavalcherebbe il joiner ` \n ` di
    // `jobMatchesSectorCanonical` col positivo mentre il veto no — di nuovo
    // ENTRAMBE le landing (#7553).
    // Il secondo ramo riattraversa il campo (`SEC_SEP`), perche' togliere il
    // salto a TUTTO il cross-field cyber e' piu' largo della collisione da
    // chiudere: `{title: 'IT', tags: ['Security Manager']}` non e' un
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
  // Bare "retail" and "commess-" are left out: they also name head-office and project roles.
  commercio: /commercio[ -](?:al[ -])?dettagl|negozio|\bshop[ -]assistant|store[ -]manager|einzelhandel|\bverkaufsber|commerce[ -]de[ -]d[eé]tail/i,
  trasporti: /\btrasport|\btransport|\bspedizion|\blogistik[ -]transport|\bferrovi|\brailway|\bsped[ -]|\bcorriere\b/i,
  magazzino: /\bmagazzin|\bmagazziner|\bwarehouse\b|\blagerist|\blager[ -]?mitarbeiter|\bstock[ -]?(?:keeper|clerk)|\bmagasinier|\bimpiegat[oa][\w\s/]{0,20}logistic[ao]\b|\blogistic[ao][\w\s]{0,15}\bafc\b|\blogistiker\b|\blogistik(?:er)?\b|\blogisticien\b|\blogistique\b/i,
  meccanici: /\bmeccanic|\bmechanic\b|\bmechanik|\bm[eé]canicien|\bmonteur|\bmanutent|\bwartung|\bmaintenance[ -]technician|\bmechatronik|\bmeccatronic/i,
  elettricisti: /\belettricist|\belektriker|\belectrician|\b[eé]lectricien|\belettrotecnic|\belektroinstallat|\belektromonteur/i,
  idraulici: /\bidraulic|\bsanit[aä]rinstallat|\bplumber\b|\bplombier\b|\bsanit[aä]r\b|\bheizung|\bspengler/i,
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
  farmaceutica: new RegExp(
    String.raw`\bfarmaceutic|\bpharma\b(?!${PHARMA_ASSISTANT_SEP_SRC}assist)|\bpharmaceutical|\bpharmazeutisch|\bpharmaceutique|\bbiotech|\bgmp\b|\bqualit[aà][ -]farmac`,
    'iu',
  ),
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
  // The qualifier can be several words away from the role in the same title.
  architetti: new RegExp(
    `^(?![\\s\\S]*${ARCHITECT_TECH_QUALIFIER_SRC})[\\s\\S]*`
    + '\\b(?:architett[oaie]\\b|architect(?:e|s)?\\b|architekt(?!ur)\\w*|bauzeichner\\w*'
    + '|disegnatore[ -]edil\\w*|disegnatore[ -]di[ -]ingegneria[ -]civile'
    + '|dessinateur\\w* en (?:architecture|g[ée]nie civil))',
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
  impiegati: OFFICE_STAFF_TITLE,
  stage: INTERNSHIP_WORD,
  operai: FACTORY_WORKER_TITLE,
  giardinieri: GARDENER_TITLE,
};

// Apply the additional occupation vocabulary to titles only.
const SECTOR_TITLE_ADDITIONS: Partial<Record<SectorHubKey, RegExp>> = {
  'camerieri': SERVICE_STAFF_TITLE,
  'contabili': ACCOUNTING_TITLE_ADDITIONS,
  'case-anziani': /(?<![-\p{L}\p{N}_])ems(?![-\p{L}\p{N}_])|\btertianum\b|\bsenevita\b|alterszentr|alters-?\s*und\s+pflegeheim|altersresidenz|senioren(?:zentr|residenz|park)|pflegezentr|langzeit(?:pflege|bereich)|\bhome\s+pour\s+personnes|m[ée]dico-social|residenza\s+per\s+anziani/iu,
  'orologeria': /(?<!night[ -])\bwatch(?:es)?\b|\bhorlog/i,
  'autisti': DRIVER_TITLE_ADDITIONS,
  'informatica': /\bdata\s*cent(?:er|re)\s+techni|\bbusiness\s+applications?\b|\bapplikations(?:entwickl|betreu|manag|verantw|spezial)|\bict\b|\binformatiker/i,
  'oss': HEALTHCARE_ASSISTANT_TITLE_ADDITIONS,
  'educatori': EDUCATOR_TITLE_ADDITIONS,
  'commercio': new RegExp(`${SHOP_STAFF_TITLE.source}|\\bverk[aä]ufer|\\bfilialleit|\\bvente\\s+au\\s+d[ée]tail|\\bsupermarkt`, 'iu'),
  'edilizia': /\bmaurer|\bmaler(?:in)?\b|\bgipser|\bdachdecker|\bger[uü]stbau|\bstrassenbau|\btiefbau|\bhochbau|\bpolier\b|\bbaumeister|\bschaler\b|plattenleger|bodenleger|\bma[çc]on\b|\bpeintre\s+en\s+b[âa]timent|\bpl[âa]tri|\bcouvreur|\bmurator|\bimbianchin/i,
  'meccanici': /mechaniker|m[ée]canicien|\bautomatiker|\binstandhalt/i,
  'idraulici': PLUMBING_HEATING_TITLE,
  // Gardeners have their own hub and stay here too, in every language.
  'agricoltura': /(?<!\p{L})(?:jardini(?:er|ère)|gardener)|landschaftsgärtner/iu,
  'farmacisti': new RegExp(
    String.raw`\bapotheke|\bpharmacie\b|\bpharma${PHARMA_ASSISTANT_SEP_SRC}assistent|\bdrogist`,
    'iu',
  ),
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
 * title/tags-only — descriptions are too noisy and produce false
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
  impiegati: false,
  stage: false,
  operai: false,
  giardinieri: false,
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

// Exact role or industry labels. Broad labels such as engineering, HR and
// marketing also describe departments and recruiters in the source feeds.
const CATEGORY_SECTOR_HUBS = new Map<string, SectorHubKey>([
  ['educatori sociali', 'educatori'],
  ['industria alimentare', 'food'],
  ['media / giornalismo', 'media'],
  ['autisti / chauffeur', 'autisti'],
]);

// Elderly-care words also turn up in ads of hospitals, home-care services and
// suppliers, next to "we also run" or "you will visit".
const CARE_HOME_RESIDENTS = /bewohn(?:er|end)|(?<!\p{L})(?:r[ée]sident[·.-]?e?[·.-]?s|residenti)(?!\p{L})/iu;
const HOSPITAL_EMPLOYER = /spit[aä]l(?!ity)|hospital(?!ity)|h[ôo]pita|ospedal|klinik|clini(?:que|c)|psychiatr|\bchuv\b|\bswiss medical network\b/i;
// The employer's own home needs no residents: "notre maison de retraite", "in
// unserem modernen Pflegeheim". Case-sensitive, so that a German noun between
// the two ("unseren Kunden im Altersheim") does not count as an adjective.
const OWN_CARE_HOME = new RegExp([
  /(?<!\p{L})[Nn]otre\s+(?:\p{Ll}+\s+)?(?:maison[ -]de[ -]retraite|EHPAD)(?!\p{L})/u,
  /(?<!\p{L})[Oo]ur\s+(?:\p{Ll}+\s+)?(?:nursing|care)[ -]home(?!\p{L}|\s+(?:clients?|customers?|partners?))/u,
  /(?<!\p{L})[Uu]nser(?:e[mrs])?\s+(?:\p{Ll}+\s+){0,2}(?:Alters-?\s*und\s+Pflege(?:heim|zentrum)|Altersheim|Alterszentrum|Altersresidenz|Pflegeheim|Pflegezentrum)/u,
].map(({ source }) => source).join('|'), 'u');
// "EMS" is a care home in French only: elsewhere it is an electronics
// manufacturer, an energy management system, a chemical company or a village.
// So the French text must name the residents, either in the sentence of the
// acronym or next to a workplace written as "notre EMS", "en EMS", "l'EMS".
const FRENCH_RESIDENTS = /(?<!\p{L})résident[·.-]?e?[·.-]?s(?!\p{L})/iu;
const SENTENCE = /[^.!?;\n]+(?:[.!?;\n]+|$)/g;
const EMS_ACRONYM = /(?<![-\p{L}\p{N}_])ems(?![-\p{L}\p{N}_])/giu;
const EMS_NOT_A_WORKPLACE = /(?<![-\p{L}\p{N}_])(?<!(?<!\p{L})(?:(?:notre|nos|cet|en|dans un)\s+|l['’]\s*))ems(?![-\p{L}\p{N}_])/giu;

/**
 * True when the text of an ad places the job in a home for the elderly.
 *
 * The word alone is not enough: hospitals list their nursing ward among the
 * sites, home-care services name the foundation behind them, agencies mention
 * a client, physiotherapists and family doctors visit one. The text must also
 * speak of the residents, or of "our" home, and the employer must not be a
 * hospital, whose residents live at another site. An ad for such a home says
 * so in its title or in the employer name, which are read first.
 */
function describesCareHome(text: string, company: string): boolean {
  if (NAMED_CARE_HOME.test(text)) return true;
  if (HOSPITAL_EMPLOYER.test(company)) return false;
  if (OWN_CARE_HOME.test(text)) return true;
  if (!CARE_HOME_RESIDENTS.test(text)) return false;
  const words = FRENCH_RESIDENTS.test(text)
    ? text.replace(SENTENCE, (sentence) => (FRENCH_RESIDENTS.test(sentence) ? sentence : sentence.replace(EMS_NOT_A_WORKPLACE, ' ')))
    : text.replace(EMS_ACRONYM, ' ');
  return SECTOR_MATCHERS['case-anziani'].test(words) || SECTOR_TITLE_ADDITIONS['case-anziani']!.test(words);
}

/**
 * Locale-independent sector signal: canonical title/tags, plus the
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
  if (SECTOR_TITLE_VETO[sector]?.test(job.title ?? '')) return false;
  const trainingKind = TRAINING_SECTOR_KIND[sector];
  if (trainingKind) {
    const title = originalJobTitle(job);
    return pattern.test(title) && classifyTrainingRole(title) === trainingKind;
  }
  if (SOURCE_TITLE_SECTORS.has(sector)) {
    return pattern.test(job.title ?? '') && !(SECTORS_WITHOUT_TRAINEES.has(sector) && isTrainingJob(job));
  }
  // A tag may describe the establishment or the tools used, rather than the role.
  if (sector === 'cuochi' || sector === 'architetti') return pattern.test(job.title ?? '');
  const titleAddition = SECTOR_TITLE_ADDITIONS[sector];
  if (titleAddition?.test(job.title ?? '')) return true;
  const canonicalSignalParts: string[] = [];
  if (job.title) canonicalSignalParts.push(String(job.title));
  if (job.tags) {
    canonicalSignalParts.push(Array.isArray(job.tags) ? job.tags.join(' ') : String(job.tags));
  }
  if (pattern.test(canonicalSignalParts.join(' \n '))) return true;
  if (typeof job.category === 'string' && CATEGORY_SECTOR_HUBS.get(job.category.trim().toLowerCase()) === sector) return true;

  if (typeof job.sector === 'string') {
    if (EMPLOYER_SECTOR_HUBS.get(job.sector.trim().toLowerCase()) === sector) return true;
    if (sector === 'energia' && ENERGY_SECTOR_METADATA_RE.test(job.sector)) return true;
  }

  if (!SECTOR_DESCRIPTION_SCOPE[sector]) return false;

  // `case-anziani` is the only description-scoped sector: the employer and the
  // place are named entities ("RIS Lugano"), the description needs more context.
  const company = job.company ?? '';
  return pattern.test([company, job.location, job.addressLocality].filter(Boolean).join(' \n '))
    || titleAddition?.test(company) === true
    || describesCareHome(job.description ?? '', company);
}

/**
 * True when a job's text metadata matches the sector keyword pattern.
 *
 * The job title is the primary signal. Exact category labels and tags
 * supplement the title where the sector allows them.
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
  // A translation cannot override a contradictory source title.
  if (sector === 'cuochi' || SOURCE_TITLE_SECTORS.has(sector)) return false;
  if (SECTOR_TITLE_VETO[sector]?.test(job.title ?? '')) return false;
  if ((sector === 'architetti' || sector === 'farmaceutica')
    && CONTRADICTING_SOURCE_TITLES[sector]?.test(job.title ?? '')) return false;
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
  const company = job.company ?? '';
  if (job.descriptionByLocale) {
    if (locale) {
      const localeDesc = job.descriptionByLocale[locale];
      if (typeof localeDesc === 'string' && describesCareHome(localeDesc, company)) return true;
    } else {
      for (const v of Object.values(job.descriptionByLocale)) {
        if (typeof v === 'string' && describesCareHome(v, company)) return true;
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
  idraulici: /\b(?:idraulic[oa]|plumber|plombier\w*|sanit[aä]rinstallateur\w*|chauffagiste|heizungsmonteur\w*|lattonier[ei]|ferblantier\w*|installator\w* (?:di )?(?:impianti )?(?:sanitari|di riscaldamento))\b/iu,
  media: /\b(?:giornalist\w*|journalist\w*|rédacteur de presse|redattore editoriale|content creator|broadcast journalist)\b/iu,
  orologeria: /\b(?:orologiaio|orologiaia|uhrmacher\w*|watchmak\w*|horloger\w*|horlogerie|watch industry)\b/iu,
  scuola: /\b(?:primarlehrperson|lehrperson (?:basisstufe|primar|sekundar)|primary school teacher|secondary school teacher|enseignant\w* (?:du primaire|du secondaire)|docente di scuola)\b/iu,
  sicurezza: /\b(?:addett[oa] alla sicurezza|agent de sécurité|security guard|security officer|sicherheitsmitarbeiter\w*|sicherheitsdienst)\b/iu,
  trasporti: /\b(?:ferrovi\w*|railway|rail transport|trasporto pubblico|transports publics|transport routier|strassentransport|spedizionier\w*)\b/iu,
};

const CONTRADICTING_SOURCE_TITLES: Partial<Record<SectorHubKey, RegExp>> = {
  architetti: ARCHITECT_TECH_QUALIFIER_RE,
  farmaceutica: new RegExp(
    String.raw`\b(?:pharmacie|apotheke|farmacia|pharmacy|pharma${PHARMA_ASSISTANT_SEP_SRC}assistent\w*)\b`,
    'iu',
  ),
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
    if (SOURCE_TITLE_SECTORS.has(sector) || SECTOR_TITLE_VETO[sector]?.test(job.title ?? '')) return false;
    if (CONTRADICTING_SOURCE_TITLES[sector]?.test(job.title ?? '')) return false;
    return SECTOR_MATCH_MEMO_LOCALES.some((locale) => {
      const title = job.titleByLocale?.[locale];
      if (!title) return false;
      const strong = STRONG_TRANSLATED_TITLES[sector];
      return strong
        ? strong.test(title) && (sector !== 'architetti' || !ARCHITECT_TECH_QUALIFIER_RE.test(title))
        : SECTOR_MATCHERS[sector].test(title) || !!SECTOR_TITLE_ADDITIONS[sector]?.test(title);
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
    impiegati: 0,
    stage: 0,
    operai: 0,
    giardinieri: 0,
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

/** Questions that every Ticino sector hub answers in the same way. */
const COMMON_SECTOR_FAQ: Record<JobBoardLocale, SectorHubSeoEntry['faq']> = {
  it: [
    {
      question: 'Posso candidarmi come frontaliere?',
      answer: 'La possibilità di candidarsi dipende dai requisiti del datore e dal singolo annuncio. Controlla le condizioni indicate, incluse eventuali autorizzazioni di lavoro.',
    },
    {
      question: 'Come avviene la candidatura?',
      answer: 'La descrizione è leggibile senza accesso. Per aprire la candidatura sul sito ufficiale del datore di lavoro è richiesto un accesso gratuito a Frontaliere Ticino; il datore può richiedere una propria iscrizione.',
    },
  ],
  en: [
    {
      question: 'Can I apply as a cross-border worker?',
      answer: 'It depends on the employer and on the single ad. Check the conditions stated in the listing, including any work-permit requirement.',
    },
    {
      question: 'How do I apply?',
      answer: 'Read the full description without signing in. Free sign-in on Frontaliere Ticino is required to open the official application page; the employer may require a separate account.',
    },
  ],
  de: [
    {
      question: 'Kann ich mich als Grenzgänger bewerben?',
      answer: 'Das hängt vom Arbeitgeber und vom einzelnen Inserat ab. Prüfen Sie die genannten Bedingungen, auch eine allfällige Arbeitsbewilligung.',
    },
    {
      question: 'Wie bewerbe ich mich?',
      answer: 'Die vollständige Beschreibung ist ohne Anmeldung lesbar. Für die offizielle Bewerbung ist eine kostenlose Anmeldung bei Frontaliere Ticino erforderlich; der Arbeitgeber kann ein eigenes Konto verlangen.',
    },
  ],
  fr: [
    {
      question: 'Puis-je postuler comme frontalier ?',
      answer: 'Cela dépend de l’employeur et de chaque annonce. Vérifiez les conditions indiquées, y compris une éventuelle autorisation de travail.',
    },
    {
      question: 'Comment postuler ?',
      answer: 'La description complète est accessible sans connexion. Une connexion gratuite à Frontaliere Ticino est nécessaire pour ouvrir la candidature officielle ; l’employeur peut demander un compte distinct.',
    },
  ],
};

export function buildSectorHubSeo(
  locale: JobBoardLocale,
  sector: SectorHubKey,
  count: number,
  year: number,
  /** Computed from the listing (`sectorHubEvidence`); omitted only where no listing exists. */
  evidence?: SectorHubEvidence,
): SectorHubSeoEntry {
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  // `useFire`, the legacy emoji prefix, and the display label are no longer
  // used in the title/H1 (Phase 3A: title ≤60 char, no emoji prefix). Kept as
  // a no-op reference to silence "imported but unused" lints if any.
  void SECTOR_HUB_DISPLAY;
  void SECTOR_HUB_FIRE_THRESHOLD;
  const yearStr = String(year);
  // "9 offerte" used to appear in the English, German and French titles too.
  const countNoun = {
    it: safeCount === 1 ? 'offerta' : 'offerte',
    en: safeCount === 1 ? 'opening' : 'openings',
    de: safeCount === 1 ? 'Stelle' : 'Stellen',
    fr: safeCount === 1 ? 'offre' : 'offres',
  }[locale];
  const live = evidence ? sectorEvidenceSentence(evidence, locale) : {
    it: 'Contiene solo annunci attivi.',
    en: 'It lists active ads only.',
    de: 'Sie enthält nur aktive Inserate.',
    fr: 'Elle contient uniquement des annonces actives.',
  }[locale];

  const copy = buildSectorHubCopy(locale, sector, {
    count: safeCount, year: yearStr, startYear: evidence?.startYear, live, countNoun,
  });
  if (copy) {
    const { question, answer, ...entry } = copy;
    return { ...entry, ogD: entry.desc, faq: [{ question, answer }, ...COMMON_SECTOR_FAQ[locale]] };
  }

  if (locale === 'it' && sector === 'informatica') {
    const titleBase = formatSeoTitle({
      keyword: 'Lavoro informatico',
      location: 'Ticino',
      year: yearStr,
      count: safeCount > 0 ? safeCount : undefined,
      countNoun,
    });
    const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
    const desc = safeCount > 0
      ? 'Lavoro informatico in Ticino: ' + safeCount + ' offerte attive tra software, cloud, sistemi, dati e supporto IT. Annunci aggiornati ogni giorno.'
      : 'Offerte di lavoro informatico in Ticino tra software, cloud, sistemi, dati e supporto IT. Annunci aggiornati ogni giorno.';
    const h1 = safeCount > 0
      ? 'Offerte di lavoro nel settore informatico in Ticino (' + safeCount + ' posizioni)'
      : 'Offerte di lavoro nel settore informatico in Ticino';
    const intro = 'Questa pagina raccoglie annunci attivi nel settore informatico in Ticino: sviluppo software, cloud e infrastrutture, sistemi e database, dati, sicurezza informatica e supporto applicativo. ' + live + ' Ogni scheda riporta le informazioni disponibili su sede, datore e requisiti. Gli annunci sono leggibili senza accesso; per aprire la candidatura ufficiale è richiesto un accesso gratuito a Frontaliere Ticino.';
    const faq = [
      {
        question: 'Quante offerte di lavoro informatico ci sono in Ticino?',
        answer: safeCount > 0
          ? 'La pagina raccoglie ' + safeCount + ' offerte attive nel settore informatico in Ticino. La lista viene aggiornata ogni giorno.'
          : 'La lista viene aggiornata ogni giorno; torna a consultarla per le nuove offerte informatiche in Ticino.',
      },
      ...COMMON_SECTOR_FAQ[locale],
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
          countNoun,
        });
      }
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = (() => {
        if (sector === 'case-anziani') {
          return safeCount > 0
            ? `Case anziani Ticino offerte di lavoro: ${safeCount} posizioni aperte oggi in case di cura e residenze per anziani. Aggiornate ogni giorno, candidatura diretta.`
            : `Case anziani Ticino offerte di lavoro: posizioni aperte in case di cura e residenze per anziani. Aggiornate ogni giorno, candidatura diretta.`;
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
          return `Case anziani Ticino offerte di lavoro: questa pagina raccoglie le posizioni aperte in case di cura e residenze per anziani del Canton Ticino. ${live} Puoi leggere gli annunci senza accesso; per proseguire alla candidatura ufficiale del datore di lavoro è richiesto un accesso gratuito. Fra i profili del settore: infermieri, operatori socio-sanitari (OSS), animatori, ausiliari, cuochi e personale di pulizia.`;
        }
        if (sector === 'infermieri') {
          return `Offerte lavoro infermieri Svizzera Canton Ticino: in questa pagina raccogliamo tutte le posizioni aperte oggi per infermieri diplomati e specialisti in ospedali, cliniche, case anziani e servizi di cure a domicilio (Spitex/SACD) ticinesi. ${live} Gli annunci sono leggibili senza accesso; un accesso gratuito permette di proseguire alla candidatura ufficiale. Per i frontalieri italiani il riconoscimento del titolo passa dalla Croce Rossa Svizzera (CRS); il nostro elenco indica sede, datore di lavoro e profilo richiesto in modo trasparente.`;
        }
        return `Pagina dedicata alle offerte di lavoro in Ticino nel settore ${noun.toLowerCase()}. ${live} Gli annunci sono leggibili senza accesso; un accesso gratuito permette di proseguire alla candidatura ufficiale dell'azienda.`;
      })();
      const faq = [
        {
          question: `Quanti posti di lavoro ci sono per ${noun.toLowerCase()} in Ticino?`,
          answer: safeCount > 0
            ? `Attualmente ci sono ${safeCount} offerte attive per ${noun.toLowerCase()} in Ticino. La lista è aggiornata ogni giorno dai nostri crawler.`
            : `La lista è aggiornata ogni giorno. Torna domani per nuove offerte ${noun.toLowerCase()} in Ticino.`,
        },
        ...COMMON_SECTOR_FAQ[locale],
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
        countNoun,
      });
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = safeCount > 0
        ? `Browse ${safeCount} ${noun.toLowerCase()} jobs in Ticino, Switzerland — updated every day. Apply online for free as a cross-border worker.`
        : `Browse ${noun.toLowerCase()} jobs in Ticino, Switzerland — updated every day. Apply online for free as a cross-border worker.`;
      const h1 = safeCount > 0
        ? `${safeCount} open positions for ${noun} in Ticino`
        : `Career opportunities for ${noun} in Ticino`;
      const intro = `A dedicated hub for ${noun.toLowerCase()} job opportunities in Ticino, Switzerland. ${live} Read full listings without signing in. Free sign-in is required to continue to the employer's official application page.`;
      const faq = [
        {
          question: `How many ${noun.toLowerCase()} jobs are there in Ticino?`,
          answer: safeCount > 0
            ? `There are currently ${safeCount} active ${noun.toLowerCase()} jobs in Ticino. The list is updated every day.`
            : `The list is updated every day. Check back tomorrow for new ${noun.toLowerCase()} openings in Ticino.`,
        },
        ...COMMON_SECTOR_FAQ[locale],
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
        countNoun,
      });
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = safeCount > 0
        ? `Entdecke ${safeCount} Stellen für ${noun} im Tessin, täglich aktualisiert. Kostenlos online bewerben als Grenzgänger.`
        : `Entdecke Stellen für ${noun} im Tessin, täglich aktualisiert. Kostenlos online bewerben als Grenzgänger.`;
      const h1 = safeCount > 0
        ? `${safeCount} offene Stellen für ${noun} im Tessin`
        : `Karrierechancen für ${noun} im Tessin`;
      const intro = `Spezielle Seite für ${noun}-Stellenangebote im Tessin. ${live} Anzeigen sind ohne Anmeldung lesbar. Um zur offiziellen Bewerbungsseite zu gelangen, ist eine kostenlose Anmeldung erforderlich.`;
      const faq = [
        {
          question: `Wie viele Stellen für ${noun} gibt es im Tessin?`,
          answer: safeCount > 0
            ? `Aktuell sind ${safeCount} aktive Stellen für ${noun} im Tessin verfügbar. Die Liste wird täglich aktualisiert.`
            : `Die Liste wird täglich aktualisiert. Schauen Sie morgen wieder für neue Stellen vorbei.`,
        },
        ...COMMON_SECTOR_FAQ[locale],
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
        countNoun,
      });
      const title = clampSiteSuffix(titleBase, 'Frontaliere Ticino', 60);
      const desc = safeCount > 0
        ? `Parcourez ${safeCount} offres d'emploi pour ${noun.toLowerCase()} au Tessin, mises à jour chaque jour. Postulez gratuitement en ligne comme frontalier.`
        : `Parcourez les offres d'emploi pour ${noun.toLowerCase()} au Tessin, mises à jour chaque jour. Postulez gratuitement en ligne comme frontalier.`;
      const h1 = safeCount > 0
        ? `${safeCount} postes ouverts pour ${noun} au Tessin`
        : `Opportunités de carrière pour ${noun} au Tessin`;
      const intro = `Page dédiée aux offres d'emploi pour ${noun.toLowerCase()} au Tessin. ${live} Les annonces sont lisibles sans connexion. Une connexion gratuite est nécessaire pour accéder à la candidature officielle de l'employeur.`;
      const faq = [
        {
          question: `Combien d'offres pour ${noun.toLowerCase()} au Tessin ?`,
          answer: safeCount > 0
            ? `Il y a actuellement ${safeCount} offres actives pour ${noun.toLowerCase()} au Tessin. La liste est mise à jour chaque jour.`
            : `La liste est mise à jour chaque jour. Revenez demain pour de nouvelles offres.`,
        },
        ...COMMON_SECTOR_FAQ[locale],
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
  overview: string; salary: string; requirements: string; updates: string; topCities: string; crossBorder: string;
}> = {
  it: {
    overview: 'Panoramica del settore in Ticino',
    salary: 'Stipendi',
    requirements: 'Requisiti tipici',
    updates: 'Come si aggiorna la lista',
    topCities: 'Località più frequenti',
    crossBorder: 'Se abiti in Italia',
  },
  en: {
    overview: 'Sector overview in Ticino',
    salary: 'Salary range',
    requirements: 'Typical requirements',
    updates: 'How the list is updated',
    topCities: 'Most frequent locations',
    crossBorder: 'If you live in Italy',
  },
  de: {
    overview: 'Sektorübersicht im Tessin',
    salary: 'Löhne',
    requirements: 'Typische Anforderungen',
    updates: 'So wird die Liste aktualisiert',
    topCities: 'Häufigste Arbeitsorte',
    crossBorder: 'Wenn Sie in Italien wohnen',
  },
  fr: {
    overview: 'Aperçu du secteur au Tessin',
    salary: 'Salaires',
    requirements: 'Exigences typiques',
    updates: 'Comment la liste est mise à jour',
    topCities: 'Lieux les plus fréquents',
    crossBorder: 'Si vous habitez en Italie',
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
 * exists, falls back to a generic parametrized blob. The cross-border context
 * closes every block once and keeps it above the 200-word floor asserted by
 * `tests/sector-landing-content.test.ts`; it is never repeated as padding.
 */
export function buildSectorProse(
  sectorKey: string,
  locale: JobBoardLocale,
  displayName: string,
  data: SectorProseDataMap | null | undefined,
  /** Today's listing of this sector: it gives the most frequent locations. */
  evidence?: SectorHubEvidence,
): SectorProseBlock {
  const entry = data && typeof data === 'object' ? data[sectorKey]?.[locale] : undefined;
  const curated = entry && entry.intro && entry.salaryRange && entry.requirements ? entry : null;
  const { intro, salaryRange, requirements } = curated ?? buildFallbackProse(displayName, locale);
  const updates = LIST_UPDATES[locale];
  const topCities = evidence?.topCities ?? [];
  const crossBorder = FRONTALIERE_CONTEXT_TAIL[locale];
  return {
    html: renderProseHtml({
      headings: SECTOR_PROSE_HEADINGS[locale], intro, salaryRange, requirements, updates, topCities, crossBorder,
    }),
    wordCount: countWords([intro, salaryRange, requirements, updates, topCities.join(', '), crossBorder].join(' ')),
    curated: curated !== null,
  };
}

/**
 * Closing context of every sector block. Permit and tax statements restate
 * `services/crossBorderEmploymentFacts.ts` (SPOP and ESTV sources); no head
 * counts or pay gaps that the page cannot source.
 */
const FRONTALIERE_CONTEXT_TAIL: Record<JobBoardLocale, string> = {
  it: "Chi abita in Italia e lavora in Ticino mantenendo la residenza principale all'estero ha bisogno del permesso G e rientra almeno una volta alla settimana. Il Cantone trattiene l'imposta alla fonte sul salario: per i nuovi frontalieri fiscali la trattenuta è l'80% dell'aliquota ordinaria e lo stesso reddito si dichiara anche in Italia, con il credito per l'imposta già pagata in Svizzera. Prima di accettare un'offerta confronta il netto stimato, la percentuale di lavoro, le mensilità previste dal contratto, il luogo di lavoro effettivo e il tempo di viaggio da casa.",
  en: "People who live in Italy and work in Ticino while keeping their main residence abroad need a G permit and return home at least once a week. The canton withholds tax at source from the salary: for new fiscal cross-border workers the withholding is 80% of the ordinary rate, and the same income is also declared in Italy with a credit for the tax already paid in Switzerland. Before accepting an offer, compare the estimated net pay, the working percentage, the number of salary instalments in the contract, the actual workplace and the travel time from home.",
  de: "Wer in Italien wohnt und im Tessin arbeitet und den Hauptwohnsitz im Ausland behält, braucht eine G-Bewilligung und kehrt mindestens einmal pro Woche zurück. Der Kanton zieht die Quellensteuer vom Lohn ab: Für neue steuerliche Grenzgänger beträgt sie 80% des ordentlichen Tarifs, und dasselbe Einkommen wird auch in Italien deklariert, mit Anrechnung der in der Schweiz bezahlten Steuer. Vergleichen Sie vor der Zusage den geschätzten Nettolohn, das Pensum, die Anzahl Monatslöhne im Vertrag, den tatsächlichen Arbeitsort und die Fahrzeit von zu Hause.",
  fr: "Les personnes qui habitent en Italie et travaillent au Tessin en gardant leur résidence principale à l'étranger ont besoin d'un permis G et rentrent au moins une fois par semaine. Le canton prélève l'impôt à la source sur le salaire : pour les nouveaux frontaliers fiscaux, il correspond à 80% du taux ordinaire, et le même revenu est aussi déclaré en Italie avec un crédit pour l'impôt déjà payé en Suisse. Avant d'accepter une offre, comparez le net estimé, le taux d'activité, le nombre de salaires mensuels prévus au contrat, le lieu de travail effectif et le temps de trajet depuis votre domicile.",
};

/** How the listing changes. Its size and its employers are said once, in the intro (`sectorEvidenceSentence`). */
const LIST_UPDATES: Record<JobBoardLocale, string> = {
  it: 'Questa pagina riguarda solo il Canton Ticino. La lista si aggiorna ogni giorno: gli annunci ritirati dal datore di lavoro escono, quelli nuovi entrano con la loro data di pubblicazione.',
  en: 'This page covers the canton of Ticino only. The list is updated every day: ads withdrawn by the employer leave it, new ones enter with their publication date.',
  de: 'Diese Seite betrifft nur den Kanton Tessin. Die Liste wird täglich aktualisiert: Vom Arbeitgeber zurückgezogene Inserate verschwinden, neue kommen mit ihrem Publikationsdatum hinzu.',
  fr: "Cette page concerne uniquement le canton du Tessin. La liste est mise à jour chaque jour : les annonces retirées par l'employeur en sortent, les nouvelles y entrent avec leur date de publication.",
};

function renderProseHtml(p: {
  headings: (typeof SECTOR_PROSE_HEADINGS)[JobBoardLocale];
  intro: string;
  salaryRange: string;
  requirements: string;
  updates: string;
  topCities: readonly string[];
  crossBorder: string;
}): string {
  const cityChips = p.topCities.length > 0
    ? `<p class="s-18sTcS"><strong>${escSectorProse(p.headings.topCities)}:</strong> ${escSectorProse(p.topCities.join(', '))}</p>`
    : '';
  return [
    `<section class="sector-intro s-27J-ZF">`,
    `  <div><h2 class="s-IXVzs6">${escSectorProse(p.headings.overview)}</h2><p class="s-WKULvz">${escSectorProse(p.intro)}</p></div>`,
    `  <div><h3 class="s-pzE1PP">${escSectorProse(p.headings.salary)}</h3><p class="s-WKULvz">${escSectorProse(p.salaryRange)}</p></div>`,
    `  <div><h3 class="s-pzE1PP">${escSectorProse(p.headings.requirements)}</h3><p class="s-WKULvz">${escSectorProse(p.requirements)}</p></div>`,
    `  <div><h3 class="s-pzE1PP">${escSectorProse(p.headings.updates)}</h3><p class="s-WKULvz">${escSectorProse(p.updates)}</p>${cityChips}</div>`,
    `  <div><h3 class="s-pzE1PP">${escSectorProse(p.headings.crossBorder)}</h3><p class="s-WKULvz">${escSectorProse(p.crossBorder)}</p></div>`,
    `</section>`,
  ].join('\n');
}

/**
 * Sectors without curated copy. The previous text promised "30-50% higher"
 * pay, growing demand and a statutory 13th salary, none of which had a source;
 * this one says what the page contains and what to check in each ad.
 */
function buildFallbackProse(
  displayName: string,
  locale: JobBoardLocale,
): SectorProseLocale {
  const lname = displayName.toLowerCase();
  switch (locale) {
    case 'it':
      return {
        intro: `Questa pagina raccoglie gli annunci attivi in Ticino per il settore ${lname}, letti ogni giorno dalle pagine lavoro dei datori e dai portali che seguiamo. Ogni scheda riporta datore di lavoro, sede, mansioni e requisiti come sono indicati nella fonte, con il collegamento all'annuncio originale.`,
        salaryRange: `Nel settore ${lname} lo stipendio dipende da mansione, esperienza, percentuale di lavoro ed eventuale contratto collettivo. Quando l'annuncio indica una fascia la riportiamo nella scheda; quando manca mostriamo una stima e la segnaliamo come tale. Per passare dal lordo al netto usa il calcolatore, che applica le tariffe dell'imposta alla fonte del Cantone.`,
        requirements: `I requisiti cambiano da un annuncio all'altro: controlla il titolo di studio, gli anni di esperienza, le lingue e la disponibilità richiesta per turni o fine settimana. Per le professioni regolamentate il titolo italiano va riconosciuto in Svizzera: l'annuncio o il datore di lavoro indicano l'autorità competente.`,
      };
    case 'en':
      return {
        intro: `This page collects the active ads in Ticino for the ${lname} sector, read every day from employers' careers pages and from the job portals we follow. Each ad shows employer, workplace, duties and requirements as stated by the source, with the link to the original listing.`,
        salaryRange: `Pay in the ${lname} sector depends on the role, experience, working percentage and any collective labour agreement. When an ad states a salary range we show it; when it does not, we show an estimate and label it as such. To move from gross to net pay use the calculator, which applies the canton's tax-at-source rates.`,
        requirements: `Requirements change from one ad to the next: check the qualification, years of experience, languages and availability for shifts or weekends. For regulated professions the Italian qualification must be recognised in Switzerland: the ad or the employer names the competent authority.`,
      };
    case 'de':
      return {
        intro: `Diese Seite sammelt die aktiven Inserate im Tessin für den Bereich ${displayName}, täglich eingelesen von den Karriereseiten der Arbeitgeber und den Stellenportalen, die wir verfolgen. Jedes Inserat zeigt Arbeitgeber, Arbeitsort, Aufgaben und Anforderungen gemäss Quelle, mit dem Link zur Originalanzeige.`,
        salaryRange: `Der Lohn im Bereich ${displayName} hängt von Funktion, Erfahrung, Pensum und einem allfälligen Gesamtarbeitsvertrag ab. Nennt das Inserat eine Lohnspanne, zeigen wir sie; fehlt sie, zeigen wir eine Schätzung und kennzeichnen sie als solche. Für den Schritt vom Brutto- zum Nettolohn nutzen Sie den Rechner, der die Quellensteuertarife des Kantons anwendet.`,
        requirements: `Die Anforderungen unterscheiden sich von Inserat zu Inserat: Prüfen Sie Abschluss, Berufserfahrung, Sprachen und die verlangte Verfügbarkeit für Schichten oder Wochenenden. Bei reglementierten Berufen muss der italienische Abschluss in der Schweiz anerkannt werden: Das Inserat oder der Arbeitgeber nennt die zuständige Behörde.`,
      };
    case 'fr':
    default:
      return {
        intro: `Cette page rassemble les annonces actives au Tessin pour le secteur ${lname}, lues chaque jour sur les pages carrières des employeurs et sur les portails d'emploi que nous suivons. Chaque annonce indique l'employeur, le lieu, les missions et les exigences tels qu'ils figurent dans la source, avec le lien vers l'annonce originale.`,
        salaryRange: `Dans le secteur ${lname}, le salaire dépend de la fonction, de l'expérience, du taux d'activité et d'une éventuelle convention collective. Lorsque l'annonce indique une fourchette, nous l'affichons ; sinon, nous affichons une estimation signalée comme telle. Pour passer du brut au net, utilisez le calculateur, qui applique les barèmes de l'impôt à la source du canton.`,
        requirements: `Les exigences varient d'une annonce à l'autre : vérifiez le diplôme, les années d'expérience, les langues et la disponibilité demandée pour le travail en équipe ou le week-end. Pour les professions réglementées, le diplôme italien doit être reconnu en Suisse : l'annonce ou l'employeur indique l'autorité compétente.`,
      };
  }
}

export type SectorProseDataMap = Record<string, Partial<Record<JobBoardLocale, SectorProseLocale>>>;

/**
 * Load `data/sector-descriptions.json`. A sparse checkout without the file gets
 * `{}` (generic prose); a file that cannot be parsed fails the build. The old
 * version called `require` inside this ES module and swallowed the error, so
 * production never showed the per-sector prose while the tests did.
 */
export function loadSectorProseData(rootDir: string): SectorProseDataMap {
  const filePath = resolve(rootDir, 'data/sector-descriptions.json');
  if (!existsSync(filePath)) return {};
  const sectors = JSON.parse(readFileSync(filePath, 'utf-8')) as SectorProseDataMap;
  delete sectors._meta;
  return sectors;
}
