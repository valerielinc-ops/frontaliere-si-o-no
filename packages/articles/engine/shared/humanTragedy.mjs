/**
 * humanTragedy.mjs — riconosce i pezzi che raccontano persone morte, ferite o
 * aggredite. Una sola definizione per il motore degli articoli (la descrizione
 * SERP di un lutto non riceve la coda «Scopri guide pratiche…») e per il
 * generatore del corpus (niente inviti a strumenti sotto questi fatti).
 *
 * Deterministico, senza chiamate al modello e senza import: il pacchetto non
 * puo' importare i moduli del sito.
 */

/** Minuscolo, senza accenti, solo lettere e cifre separate da uno spazio. */
function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Non basta la parola: il titolo deve parlare di persone morte, ferite o
// aggredite. Testi normalizzati: minuscolo, senza accenti, solo lettere e cifre.
const anyOf = (list) => new RegExp('\\b(?:' + list.join('|') + ')\\b');

// Esercitazioni, statistiche, convegni, voti, animali: la parola non racconta un
// fatto, nemmeno con una data e un luogo.
const NOT_AN_EVENT_RE = anyOf([
  'mort[ei] fiscal[ei]', 'informatic[oa]', 'cyber[a-z]*', 'hacker', 'diplomatic[oa]',
  'simulat[oaie]', 'esercitazion[ei]', 'convegno', 'conferenza', 'vademecum', 'statistic[a-z]+',
  'rischio(?! la vita)', 'pericolo(?! di vita)', 'campagna (?:di|contro|per)', 'iniziativa', 'votazione', 'referendum',
  'nuove misure', 'strategia', 'roadmap', 'modello', 'ratifica', 'convenzion[ei]', 'consiglio d europa', 'lotta (?:alla|contro)',
  'protesta', 'guida (?:completa|pratica)', 'dagli anni',
  '(?:morti|decessi|vittime|infortuni|incidenti) (?:[a-z]+ ){0,3}(?:l anno|all anno|ogni anno)', '(?:meno|piu) (?:vittime|morti|incidenti|infortuni)',
  'in calo', 'in aumento', '(?:cane|gatto|lupo|orso|cervo|pesci|animal[ei]) (?:[a-z]+ ){0,2}mort[oaei]',
  'ubung', 'exercice', 'drill',
]);

// Previdenza, assicurazione, salario, fisco, diritto, prevenzione, truffe: se
// titolo, attacco o slug ne parlano, e' un lutto solo se il pezzo racconta un
// singolo fatto di cronaca (vedi `tellsOneEvent`). Nel dubbio non si tocca.
const DOMAIN_RE = anyOf([
  'lpp', 'bvg', 'avs', 'ahv', 'lainf', 'uvg', 'laa', 'lamal', 'suva', 'previdenz[a-z]+', 'rendit[ae]', 'pensione', 'pensioni',
  'reversibilita', 'superstiti', 'capitale (?:di|in caso di) (?:decesso|morte)', 'indennit[a-z]*', 'assicurazion[ei]', 'assicurativ[a-z]+',
  'assegno', 'assegni', 'congedo', 'salario', 'salari', 'stipendio', 'stipendi', 'busta paga', 'fisco', 'fiscal[a-z]*', 'impost[ae]',
  'tass[ae]', 'tassazione', 'successione', 'successioni', 'eredit[a-z]*', 'testamento', 'legge', 'leggi', 'diritto', 'diritti',
  'prevenzione', 'truff[a-z]+', 'raggir[a-z]+', 'frod[ei]', 'phishing',
  'pensions?', 'insurance', 'insurer', 'benefits?', 'salary', 'wages?', 'tax(?:es)?', 'inheritance', 'law', 'fraud', 'scams?',
  'prevention', 'bereavement', 'sick pay', 'allowance', 'compensation',
  'renten?', '[a-z]+rente', '[a-z]*versicherung[a-z]*', 'lohnfortzahlung', 'lohn', 'gehalt', '[a-z]*steuer[a-z]*', 'erbschaft[a-z]*',
  'gesetz[a-z]*', 'recht', 'betrug[a-z]*', 'pravention', '[a-z]+kasse', 'anspruch', 'entschadigung', 'sonderurlaub',
  'rentes?', 'assurances?', 'indemnite[a-z]*', 'prevoyance', 'salaires?', 'impots?', 'succession', 'heritage', 'loi', 'droit',
  'escroqueries?', 'arnaques?', 'fraude', 'conge', 'allocations?',
]);
// Titoli da guida: spiegano una regola, anche quando nominano un caso.
const GUIDE_RE = anyOf([
  'come (?:si|funziona|calcolare|richiedere|reagire|difendersi)', 'cosa (?:cambia|spetta|fare|prevede)', 'chi ha diritto', 'quanto spetta',
  'guida', 'how to', 'how much', 'who qualifies', 'wie (?:man|viel|berechnet)', 'was (?:gilt|steht|tun)', 'comment', 'ce que prevoit', 'qui a droit',
]);
// Il singolo fatto: una persona precisa, morta o ferita.
const SOMEONE = '(?:persona|pedone|ciclista|motociclista|automobilista|escursionista|alpinista|sciatore|operaio|lavoratore|frontaliere|frontaliera|uomo|donna|anzian[oa]|pensionat[oa]|ragazz[oa]|giovane|bimb[oa]|bambin[oa]|[0-9]+ ?enne'
  + '|man|woman|child|boy|girl|cyclist|motorcyclist|pedestrian|driver|worker|mann|frau|kind|velofahrer|fussganger|arbeiter|grenzganger|homme|femme|enfant|cycliste|pieton|ouvrier|motard|frontalier)';
const HARM = '(?:mort[oa]|muore|deceduto|deceduta|perde la vita|ha perso la vita|ferit[oa]|uccis[oa]|accoltellat[oa]|travolt[oa]|investit[oa]|annegat[oa]|annega|precipit[a-z]+|folgorat[oa]|aggredit[oa]'
  + '|dies|died|killed|injured|drowns|drowned|stabbed|stirbt|gestorben|verletzt|getotet|ertrinkt|meurt|tuee?|blessee?|decede[a-z]*)';
const EVENT_RE = anyOf([SOMEONE + '(?: [a-z0-9]+){0,4} ' + HARM, HARM + '(?: [a-z0-9]+){0,3} ' + SOMEONE]);
// Dove o quando: sul testo originale, perche' il luogo si riconosce dalla maiuscola.
const PLACE_RE = /(?<!\p{L})(?:[Aa]|[Aa]d|[Ii]n|[Ss]ul|[Ss]ulla|[Ss]ull['’]|[Nn]el|[Nn]ella|[Pp]resso|[Nn]ear|[Aa]t|[Bb]ei|[Ii]m|[Aa]m|à|À|[Aa]u|[Pp]rès de)\s?(?<=[\s'’])\p{Lu}\p{Ll}+|^\p{Lu}\p{Ll}+(?:\s\p{Lu}\p{Ll}+)?,\s/u;
const DATE_RE = /(?<!\p{L})(?:ieri|stamattina|stanotte|questa (?:mattina|notte)|(?:luned|marted|mercoled|gioved|venerd)ì|sabato|domenica|\d{1,2}°? (?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)|yesterday|(?:on )?(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|gestern|(?:Mon|Diens|Donners|Frei|Sams|Sonn)tag|Mittwoch|hier|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?!\p{L})/iu;

function tellsOneEvent(title, lead, head, intro) {
  return !GUIDE_RE.test(head)
    && (EVENT_RE.test(head) || EVENT_RE.test(intro))
    && [title, lead].some((text) => PLACE_RE.test(text) || DATE_RE.test(text));
}

// Persone morte, ferite o aggredite: basta nel titolo.
const HARMED_RE = anyOf([
  'mort[oaei]', 'morti', 'mortale', 'mortali', 'muore', 'muoiono', 'deced[a-z]+', 'decess[oi]', 'vittim[ae]',
  'ha(?:nno)? perso la vita', 'perde la vita', 'senza vita', 'in fin di vita', 'pericolo di vita', 'salma', 'cadavere',
  'uccis[oaie]', 'uccide', 'uccidono', 'uccisione', 'omicid[a-z]+', 'femminicid[a-z]+', 'suicidi[oi]?', 'anneg[a-z]+',
  'strage', 'stragi', 'tragedia', 'tragedie', 'tragic[oa]', 'lutto',
  'ferit[oaie]', 'gravi condizioni', 'ricoverat[oaie]', '(?:finisc[ei]|finit[oaie]|(?:eli)?trasportat[oaie]) (?:in|all) ospedale',
  'investit[oa] da(?:l|ll|lla)?', 'travolt[oaie]', 'folgorat[oaie]', 'intossicat[oaie]', 'ustionat[oaie]', 'dispers[oia]',
  'aggredit[oaie]', 'aggredisc[a-z]+', 'aggression[ei]', 'aggressore', 'attentato a', 'cordoglio', 'codice rosso', 'al pronto soccorso', 'intervento (?:della )?rega', 'accoltell[a-z]+', 'sparatoria', 'sparat[oaie]', 'picchiat[oie]', '(?<!in )picchiata',
  'pestat[oaie]', 'stupr[a-z]+', 'violentat[oaie]', 'violenz[ae]', 'rissa',
  'getotet', 'todesfall', 'todesopfer', 'todlich[a-z]*', 'gestorben', 'stirbt', 'opfer', 'mord', 'totung', 'verletzt[a-z]*', 'vermisst',
  'deces', 'decede[a-z]*', 'tuee?s?', 'victimes?', 'meurtre', 'blessee?s?', 'deuil', 'noyade', 'agression',
  'died', 'dies', 'killed', 'death', 'victims?', 'murder', 'injured', 'stabbed', 'drowned', 'drowns',
  'tote[rn]?', '(?:un|une|deux|trois|[0-9]+) morts?', 'meurt', 'meurent',
]);
// «Grave», «investito», «precipita»: contano solo detti di una persona.
const PERSON = '(?:pedone|ciclista|motociclista|escursionista|operaio|uomo|donna|anzian[oa]|ragazz[oa]|giovane|bimb[oa]|bambin[oa]|famigli[a-z]+|[0-9]+enne)';
const PERSON_HARMED_RE = anyOf([
  PERSON + '(?: [a-z0-9]+){0,4} (?:e )?(?:grave(?! (?:errore|accusa))|gravissim[oa]|investit[oaie]|precipit[a-z]+|cade|caduto|caduta)',
  '(?:grave|gravissim[oa]) (?:un|una|il|la) ' + PERSON, '(?:soccors[oa]|investit[oa]) (?:un|una|il|la) ' + PERSON,
]);
// Un incidente conta se il titolo dice che qualcuno e' stato soccorso.
const ACCIDENT_RE = anyOf(['incidente', 'schianto', 'scontro', 'frontale', 'tamponamento', 'caduta', 'infortunio', 'unfall', 'accident', 'crash']);
const RESCUE_RE = anyOf(['ospedale', 'ambulanza', 'elisoccorso', 'rega', 'spital', 'hopital', 'hospital']);

// Nell'attacco contano solo le forme che raccontano il fatto: «alla morte del
// titolare» o «in caso di incidente» no.
const HARMED_LEAD_RE = anyOf([
  'e (?:morto|morta|deceduto|deceduta)', 'sono (?:morti|morte|deceduti|decedute)', 'ha(?:nno)? perso la vita',
  '(?:la|una) vittima(?! di (?:una )?(?:truff|raggir|frod))', 'ucciso', 'uccisa', 'accoltellat[oa]', 'aggredit[oa]', 'annegat[oa]',
  'rimast[oaie] (?:[a-z]+ )?ferit[oaie]', '(?:e|sono) (?:stat[oaie] )?ferit[oaie]',
  'ist gestorben', 'wurde (?:[a-z]+ )?(?:getotet|verletzt)', 'est (?:mort|decede)', 'a ete (?:tue|blesse)e?', 'was (?:killed|injured)', 'has died',
]);

const LEAD_CHARS = 400;

/**
 * @param {string} title titolo o headline della fonte
 * @param {string} [lead] attacco della fonte o excerpt
 * @param {string} [slug] slug, id o URL della fonte
 * @returns {boolean} true solo se il pezzo racconta persone morte, ferite o aggredite
 */
export function isHumanTragedy(title, lead = '', slug = '') {
  const rawTitle = String(title || '');
  const rawLead = String(lead || '').slice(0, LEAD_CHARS);
  const head = normalizeText(rawTitle);
  if (NOT_AN_EVENT_RE.test(head)) return false;
  const intro = normalizeText(rawLead);
  const harmed = HARMED_RE.test(head) || PERSON_HARMED_RE.test(head)
    || (ACCIDENT_RE.test(head) && RESCUE_RE.test(head)) || HARMED_LEAD_RE.test(intro);
  if (!harmed) return false;
  if (![head, intro, normalizeText(String(slug || ''))].some((text) => DOMAIN_RE.test(text))) return true;
  return tellsOneEvent(rawTitle, rawLead, head, intro);
}

/**
 * La descrizione di una cronaca tragica non si allunga con testo generico: il
 * tetto passato al clamp del sito scende alla lunghezza del testo, cosi' il suo
 * pavimento (`min(120, tetto)`) e' gia' raggiunto. Per ogni altro articolo il
 * tetto resta quello di sempre.
 *
 * @param {string} description
 * @param {number} max tetto SERP del sito
 * @param {boolean} tragic esito di `isHumanTragedy` per l'articolo
 */
export function articleDescriptionBudget(description, max, tragic) {
  if (!tragic) return max;
  const length = String(description || '').replace(/\s+/g, ' ').trim().length;
  return Math.min(max, length);
}
