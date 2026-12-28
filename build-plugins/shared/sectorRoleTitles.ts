/**
 * Title vocabulary of the sector hubs that name one kind of role: office staff,
 * factory workers, gardeners, trainees, shop staff and building-services trades.
 *
 * Every pattern reads the title the employer wrote, in the four languages of the
 * ads. Machine-translated titles are not needed and would add mistakes.
 * Node only: the lookbehinds do not parse in older Safari versions.
 */
import type { TrainingKind } from '../../scripts/lib/training-role.mjs';
import type { SectorHubKey } from './jobSectorPaths';

const anyOf = (...patterns: RegExp[]): RegExp =>
  new RegExp(patterns.map((pattern) => pattern.source).join('|'), 'iu');

/** «Impiegato» alone is any employee in Italian (cleaning, logistics, shops): the office must be named. */
export const OFFICE_STAFF_TITLE = anyOf(
  /impiegat[oaei]\S*(?:\s*\/\s*\S+)*\s+(?:d['’]\s?(?:ufficio|amministrazione)|di\s+(?:ufficio|segretariato|segreteria|back[- ]?office|commercio(?!\s+al\s+dettaglio))|(?:amministrativ|commercial)[oaei])/,
  /(?:collaborat|assistent|addett|ausiliari|aiut)\S*(?:\s*\/\s*\S+)*\s+amministrativ[oaei]/,
  /addett[oaei]\S*\s+(?:al(?:la|l['’])?\s*)?(?:segreteria|segretariato|amministrazione|back[- ]?office)/,
  /(?<!\p{L})segretari[oae]?(?!\p{L})/,
  /assistente\s+di\s+direzione/,

  /sachbearbeit/,
  /(?<!\p{L})kaufm[äa]nnisch(?!\S*\s+(?:leit|direkt|bereichsleit))|(?<!\p{L})kauf(?:mann|frau|leute)(?!\p{L})|(?<!\p{L})kaufm\.\s/,
  /büro-?\s?(?:angestellt|mitarbeit|assisten|allround|kraft|hilfe|kauf)/,
  /sekret[äa]r(?:in(?:nen)?|iat|e)?(?!\p{L})/,
  /(?:direktions|geschäftsleitungs|geschäftsführungs|verwaltungs|administrations)-?\s?(?:assisten|angestellt|mitarbeit)/,
  /assisten\S+\s+(?:(?:in\s+)?der\s+)?(?:geschäftsleitung|geschäftsführung|direktion)/,
  /(?:mitarbeit|fachperson)\S*\s+(?:in\s+der\s+)?(?:empfang\s*(?:\/|&|und)\s*)?(?:administration|back[- ]?office)(?!\p{L})/,

  /employ[ée]\S*(?:\s*(?:\/|ou)\s*\S+)*\s+(?:de\s+(?:bureau|commerce(?!\s+de\s+détail))|d['’]\s?administration|administrati)/,
  /(?<!\p{L})secrétaires?(?!\p{L})|(?<!\p{L})secrétariat(?!\p{L})/,
  /(?:assistant|collaborat|gestionnaire|commis|agent)\S*(?:\s*(?:\/|ou)\s*\S+)*\s+administrati/,
  /assistant\S*\s+(?:de\s+direction|en\s+administration)/,
  /gestionnaire\S*\s+back[- ]?office/,

  /(?<!\p{L})administrati(?:ve|on)\s+(?:&\s+\S+\s+|b2b\s+)?(?:assistant|specialist|clerk|officer|support|employee|coordinator)/,
  /(?<!\p{L})(?:executive|management|personal|office)\s+assistant(?!\p{L})/,
  /(?<!front[ -])(?<!\p{L})office\s+(?:clerk|administrator|coordinator|manager)(?!\p{L})/,
  /back[- ]?office\s+(?:assistant|specialist|clerk|officer|employee)/,
  /(?<!(?:company|corporate)\s)(?<!\p{L})secretary(?!\p{L})/,
);

/**
 * Titles that carry one of the words above without being a clerk: heads of an
 * institution, court assessors, trade-union officials and the recruiters of clerks.
 */
const NOT_OFFICE_STAFF = anyOf(
  /segretari\S*[\s/]+(?:assessor|general|comunal|cantonal|sindacal|di\s+stato)/,
  /(?:staats|general|gewerkschafts|partei|jugend|verbands)sekret/,
  /secrét\S*[\s-]+(?:général|syndical|communal|municipal|cantonal|d['’]\s?[ée]tat)/,
  /secretary[\s-]+general|general\s+secretary/,
  /personalberat|recruiter|lehrperson|enseignant/,
);

/**
 * Factory and general workers. «Mitarbeiter» alone is any employee; «Arbeiter»
 * is read only inside the compounds of the factory.
 */
export const FACTORY_WORKER_TITLE = anyOf(
  /(?<!\p{L})operai[oae]?(?!\p{L})/,
  /operat(?:or[ei]|rici|rice)\S*(?:\s*\/\s*\S+)*\s+(?:(?:di|alla|in)\s+)?(?:line[ae]\s+di\s+)?produzione/,
  /ausiliari[oae]?\S*[\s,]+(?:(?:dell['’]|di|nell['’])\s?)?(?:industria|produzione)/,
  /(?:collaborat|addett)\S*(?:\s*\/\s*\S+)*\s+(?:(?:di|alla|al|in)\s+)?(?:produzione|confezionamento|imballaggio|assemblaggio)/,
  /assemblat(?:or[ei]|rice)/,

  /produktions-?\s?(?:mitarbeit|arbeiter|helfer|angestellt)/,
  /(?:fabrik|industrie)(?:arbeit|mitarbeit)|(?<!\()hilfsarbeiter/,
  /betriebsmitarbeit\S*\s+(?:in\s+der\s+)?(?:produktion|verarbeitung)/,
  /(?<!\p{L})mitarbeit\S*\s+(?:in\s+der\s+|der\s+)?(?:produktion|verpackung|konfektionierung|abpackerei)(?!\p{L})/,
  /(?<!\p{L})abpacker/,

  /(?<!\p{L})ouvri(?:er|ère)/,
  /opérat(?:eur|rice)\S*(?:\s*\/\s*\S+)*\s+(?:de\s+|en\s+)?(?:production|fabrication|assemblage|conditionnement)/,
  /(?:employé|collaborat|agent|aide)\S*(?:\s*\/\s*\S+)*\s+(?:de\s+|en\s+|à\s+la\s+)?(?:production|fabrication|conditionnement)(?!\p{L})/,

  /factory\s+(?:worker|operative|operator)|production\s+(?:worker|operator|operative|employee|assistant)/,
  /(?<!\p{L})assembl(?:er|y\s+(?:worker|operator|operative))(?!\p{L})|general\s+labou?rer|packaging\s+operator/,
);

/** Workers of a building site, a farm, a wood or a road, and the skilled trades that hire helpers. */
const NOT_FACTORY_WORKER = anyOf(
  /edil[ei]|costruzion|cantier|gruist|paviment|(?<!\p{L})posa(?!\p{L})|muratur|stradal|asfalt|demolizion|scav[oi]|ponteggi/,
  /agricol|vitic|forestal|selvicolt|giardin/,
  /(?<!\p{L})bau(?!teil)|baustell|(?:hoch|tief|strassen|garten|holz|gleis)bau|sanitär|heizung|lüftung|dachdeck/,
  /landwirt|forst|gärtner|(?<!\p{L})k[öo]ch(?!\p{L})|küche/,
  /bâtiment|chantier|construction|maçon|viticole|forestier|paysagiste|(?<!\p{L})voirie|agricole/,
  /leiter|leitung|planung|responsabile|responsable|supervisor|manager|engineer|ingegner|ingénieur/,
);

/** «Kindergärtner» teach small children, and «Gärtnerei» is the shop. */
export const GARDENER_TITLE = anyOf(
  /giardin(?:ier|er)[eaio]|florovivaist|sistemazione\s+(?:del\s+)?paesaggio/,
  /(?<!kinder)g(?:ä|ae)rtner(?!ei)|(?<!\p{L})garten(?:bau|pflege|unterhalt)/,
  /jardini(?:er|ère)|paysagiste|aménagement\s+paysager/,
  /(?<!\p{L})gardener|(?<!\p{L})landscaper/,
);
const NOT_GARDENER = anyOf(/archite|ingenieur|ingénieur|ingegner|zivildienst|verkauf|verkäuf|vendit|vendeu|sales/);

/** A «commessa» is also an order: «tecnico di commessa» manages one. */
export const SHOP_STAFF_TITLE = anyOf(
  /(?<!(?:di|su|per|della|delle|gestione|controllo)\s)(?<!\p{L})commess[oaei](?!\p{L})/,
  /(?<!\p{L})venditric[ei]|(?<!\p{L})venditor[ei](?!\p{L})(?!\s*\/?\s*consulente\s+commerciale)|addett[oaei]\S*\s+(?:alla\s+|alle\s+)?vendit[ae](?!\s+intern)/,
  /(?<!\p{L})cassier|(?<!\p{L})kassier|(?<!\p{L})caissi(?:er|ère)|(?<!\p{L})cashier/,
  /detailhandel|verkaufs(?:mitarbeit|personal|aushilfe|assisten)(?!.*aussendienst)|mitarbeit\S*\s+(?:im\s+)?verkauf(?!\p{L}|[-\s]*innendienst)/,
  /(?<!\p{L})vendeu(?:r|se)|gestionnaire\S*\s+(?:de\s+vente|du\s+commerce\s+de\s+détail)|employé\S*\s+de\s+vente/,
  /(?<!\p{L})sales\s+ass(?:istant|ociate)(?!\p{L})|(?<!\p{L})boutique\s+manager/,
  /(?<!\p{L})retail\s+(?:assistant|associate|sales|store|manager|employee|advisor|staff|supervisor|specialist)/,
);

/** Sanitary, heating and sheet-metal fitters next to the plumbers. */
export const PLUMBING_HEATING_TITLE = anyOf(
  /installat\S*(?:\s*\/\s*\S+)*\s+(?:di\s+)?(?:impianti\s+)?(?:di\s+)?(?:termo|idro)?(?:sanitar[io]|riscaldament[oi])(?!\p{L})/,
  /impianti\s+(?:di\s+)?(?:termo|idro)?(?:sanitari|riscaldamento)|(?<!\p{L})termoidraulic|(?<!\p{L})lattonier/,
  /(?<!\p{L})sanit(?:ä|ae)r|(?<!\p{L})heizungs?(?:install|monteur|techn)|(?<!\p{L})l[uü]ftungs(?:monteur|install|anlagen)/,
  /(?:installat|monteu)\S*(?:\s*(?:\/|ou)\s*\S+)*\s+(?:(?:en|de)\s+)?(?:sanitaire|chauffage)|(?<!\p{L})chauffagiste|(?<!\p{L})plombi(?:er|ère)|(?<!\p{L})ferblanti(?:er|ère)/,
  /(?<!\p{L})heating\s+(?:engineer|installer|technician|fitter)|(?<!\p{L})tinsmith|(?<!\p{L})sheet[- ]metal\s+worker/,
);
/** Car-body «lattonieri» and insulation workers. */
const NOT_PLUMBING_HEATING = anyOf(/carroz|carross|autospengler|insulation/);

/** Hubs decided by what the job trains for, with the classifier the salary estimates use. */
export const TRAINING_SECTOR_KIND: Partial<Record<SectorHubKey, TrainingKind>> = {
  apprendistato: 'apprenticeship',
  stage: 'internship',
};

/** Every title a training hub can take; the classifier then reads the word order. */
export const APPRENTICESHIP_WORD = /apprend|apprent|lern|lehr|ausbildung|auszubild|formation|formazione|tirocini/i;
export const INTERNSHIP_WORD = /stag|praktik|intern|tirocin|volont|working\s+student|werkstudent/i;

/** Source titles that never belong to the hub, whatever a tag or a translation says. */
export const SECTOR_TITLE_VETO: Partial<Record<SectorHubKey, RegExp>> = {
  idraulici: NOT_PLUMBING_HEATING,
  impiegati: NOT_OFFICE_STAFF,
  operai: NOT_FACTORY_WORKER,
  giardinieri: NOT_GARDENER,
};

/** Hubs decided by the title the employer wrote: a tag or a translation cannot add a job. */
export const SOURCE_TITLE_SECTORS: ReadonlySet<SectorHubKey> = new Set<SectorHubKey>([
  'apprendistato', 'impiegati', 'stage', 'operai', 'giardinieri',
]);

/**
 * Hubs of qualified or permanent staff. Office and factory apprentices are
 * listed under the apprenticeships, interns under the internships: together
 * they would hide the jobs for people who already have a trade.
 */
export const SECTORS_WITHOUT_TRAINEES: ReadonlySet<SectorHubKey> = new Set<SectorHubKey>(['impiegati', 'operai']);
