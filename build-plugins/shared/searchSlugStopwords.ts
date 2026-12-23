// searchSlugStopwords.ts
//
// P1 noindex plan (2026-10-24): lead tokens that disqualify a search landing
// slug (related-search clusters, GSC keyword landings) from the index.
//
// Lead tokens that never name a job, a sector or a place. A cluster slug is
// harvested from query/title n-grams, so the first token is sometimes a
// pronoun, an auxiliary or a marketing word lifted from an ad
// (`/de/jobs-in-schweiz/suche-auch-sion/`, `/en/find-jobs-switzerland/
// search-member-chur/`, `/fr/trouver-emploi-suisse/recherche-etes-basel/`).
// Measured on the 80 926 URLs of sitemap-search-clusters-* (2026-10-23):
// 1 197 URLs open with one of these tokens; 10 had an impression in 90 days,
// 4 a click (4 clicks in total).
//
// Listed per language for review, matched against the UNION: the slug carries
// the source ad's language, not the URL locale (`fr:projektleiter` × 45).
// Tokens are slug-normalised (lowercase, diacritics stripped: `für` → `fur`).
// Ambiguous words that do open real queries stay OUT of the list (`part` →
// "part-time", `stage`, `offerte`, `lavoro`, `travail`, `arbeit`).
export const CLUSTER_SLUG_LEAD_STOPWORDS_BY_LANG: Readonly<Record<'it' | 'en' | 'de' | 'fr', readonly string[]>> = {
  it: ['il', 'lo', 'la', 'le', 'gli', 'un', 'una', 'di', 'da', 'del', 'della', 'per', 'con', 'e', 'o', 'oppure', 'nel', 'alla', 'che', 'chi', 'sono', 'siamo', 'essere', 'anche', 'ogni', 'nuovo', 'nuova', 'tutti', 'settimane', 'giorno'],
  en: ['the', 'a', 'an', 'and', 'or', 'of', 'for', 'with', 'to', 'in', 'on', 'at', 'by', 'our', 'we', 'you', 'your', 'are', 'is', 'be', 'will', 'can', 'have', 'has', 'all', 'more', 'other', 'this', 'that', 'join', 'looking', 'seeking', 'member', 'future', 'station', 'offer', 'good', 'new'],
  de: ['auch', 'und', 'oder', 'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einer', 'mit', 'fur', 'von', 'bei', 'zu', 'im', 'am', 'an', 'auf', 'aus', 'ab', 'als', 'bist', 'bin', 'ist', 'sind', 'hast', 'hat', 'kann', 'dich', 'dir', 'du', 'sie', 'wir', 'ihr', 'ihre', 'unser', 'unsere', 'unserer', 'unseren', 'dein', 'deine', 'uber', 'sowie', 'bzw', 'inkl', 'ca', 'wo', 'was', 'wie', 'wenn', 'mehr', 'suchen', 'sucht', 'gesucht'],
  fr: ['le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'et', 'ou', 'pour', 'avec', 'vous', 'nous', 'notre', 'votre', 'vos', 'nos', 'avez', 'etes', 'sont', 'est', 'qui', 'que', 'tout', 'tous', 'on', 'jour'],
};
const CLUSTER_SLUG_LEAD_STOPWORDS: ReadonlySet<string> = new Set(
  Object.values(CLUSTER_SLUG_LEAD_STOPWORDS_BY_LANG).flat(),
);
const CLUSTER_SEARCH_SLUG_PREFIX_RX = /^(?:ricerca|search|suche|recherche)-/;

/** First token of a cluster slug, search-route prefix removed. */
export function clusterSlugLeadToken(slug: string): string {
  return String(slug || '').toLowerCase().replace(CLUSTER_SEARCH_SLUG_PREFIX_RX, '').split('-')[0] || '';
}

/** True when the cluster slug opens with a token that never names a job. */
export function hasClusterStopwordLead(slug: string): boolean {
  return CLUSTER_SLUG_LEAD_STOPWORDS.has(clusterSlugLeadToken(slug));
}

// ── Search-index labels ───────────────────────────────────────────────────
//
// The index of saved searches (`/cerca-lavoro-ticino/ricerca/`) listed «Essi»,
// «Attraverso», «Sito», «Sull», «Anno»: words taken from the text of the ads.
// These lists only decide what the index LINKS. The pages themselves keep their
// URL, status and robots, so nothing here belongs in the lists above, which
// take a page out of Google.

/**
 * Never open a job search, whatever follows. Words that also open real ones stay
 * out: `it`, `ai`, `sous` (chef), `car`, `sa`.
 */
const FUNCTION_WORDS: Readonly<Record<'it' | 'en' | 'de' | 'fr', readonly string[]>> = {
  it: ['essi', 'esse', 'egli', 'ella', 'noi', 'voi', 'loro', 'suo', 'sua', 'suoi', 'sue', 'tuo', 'tua', 'tuoi', 'tue', 'nostro', 'nostra', 'nostri', 'nostre', 'vostro', 'vostra', 'vostri', 'vostre', 'questo', 'questa', 'questi', 'queste', 'quello', 'quella', 'quelli', 'quelle', 'altro', 'altra', 'altri', 'altre', 'al', 'allo', 'all', 'agli', 'alle', 'dal', 'dall', 'dallo', 'dalla', 'dai', 'dagli', 'dalle', 'dei', 'dell', 'dello', 'degli', 'delle', 'nel', 'nell', 'nello', 'nella', 'negli', 'nelle', 'sul', 'sull', 'sullo', 'sulla', 'sui', 'sugli', 'sulle', 'tra', 'fra', 'verso', 'entro', 'fino', 'attraverso', 'durante', 'nonche', 'cosi', 'come', 'dove', 'quando', 'mentre', 'perche', 'poiche', 'ma', 'gia', 'piu', 'molto', 'ecco', 'grazie', 'allora', 'almeno', 'direttamente', 'attivamente', 'indipendentemente', 'professionalmente', 'puoi', 'avete', 'hai', 'abbiamo', 'hanno', 'siete', 'sara', 'siano', 'viene', 'vengono', 'stiamo', 'facciamo', 'offre', 'piace', 'comprende', 'avere', 'fare', 'conoscere', 'eseguire', 'garantire', 'sviluppare', 'gestire', 'contribuire', 'sostenere', 'mantenere', 'fornire', 'assicurare', 'cercando'],
  en: ['they', 'them', 'their', 'he', 'she', 'its', 'his', 'her', 'these', 'those', 'such', 'each', 'every', 'very', 'until', 'through', 'during', 'within', 'without', 'across', 'around', 'according', 'always', 'together', 'actively', 'independently', 'professionally', 'sometimes', 'further', 'like', 'want', 'know', 'take', 'bring', 'make', 'find', 'create', 'develop', 'carry', 'enjoy', 'contribute', 'perform', 'maintain', 'provide', 'please', 'everything', 'about', 'from', 'into', 'as', 'if', 'but', 'when', 'where', 'which', 'who', 'while'],
  de: ['ihrer', 'ihrem', 'ihren', 'unserem', 'unseres', 'deiner', 'deinem', 'deinen', 'dieser', 'diese', 'dieses', 'dass', 'innen', 'hier', 'dabei', 'dafur', 'wahrend', 'innerhalb', 'zwischen', 'seit', 'vor', 'durch', 'gegen', 'ohne', 'gerne', 'taglich', 'gemeinsam', 'zusammen', 'indem', 'bitte', 'weiter', 'idealerweise', 'vorzugsweise', 'mindestens', 'lich', 'einschlie', 'kannst', 'konnen', 'mochtest', 'mochten', 'bringst', 'bringen', 'bietet', 'gibt', 'steht', 'stehen', 'wirst', 'wollen', 'erhalten', 'freuen', 'arbeitest', 'beherrschst', 'beratst', 'ubernimmst', 'verfugst', 'verfugen', 'fuhrst', 'stellst', 'sorgst', 'umfasst', 'gewahrleisten', 'durchfuhren', 'ubernehmen', 'unterstutzen', 'unterstutzt', 'entwickeln', 'begeistern', 'setzen', 'finden'],
  fr: ['il', 'ils', 'elle', 'elles', 'je', 'tu', 'ce', 'cet', 'cette', 'ces', 'cela', 'ses', 'son', 'leur', 'leurs', 'aux', 'par', 'sur', 'dans', 'chez', 'sans', 'vers', 'entre', 'jusqu', 'depuis', 'pendant', 'selon', 'afin', 'ainsi', 'comme', 'mais', 'donc', 'quand', 'egalement', 'tant', 'moins', 'environ', 'beaucoup', 'activement', 'independamment', 'pouvez', 'aimez', 'souhaitez', 'voulez', 'beneficiez', 'travaillez', 'assurez', 'apportez', 'veillez', 'faites', 'offrons', 'recherchons', 'proposons', 'soient', 'compris', 'assurer', 'effectuer', 'developper', 'gerer', 'participer', 'soutenir', 'uvre'],
};

/** Empty on their own, not in a phrase: «tempo Lugano» against «tempo parziale Lugano». */
const GENERIC_WORDS: Readonly<Record<'it' | 'en' | 'de' | 'fr', readonly string[]>> = {
  it: ['anno', 'anni', 'giorni', 'settimana', 'volte', 'tempo', 'fine', 'inizio', 'sito', 'parte', 'parti', 'punti', 'caso', 'senso', 'base', 'campo', 'livello', 'esempio', 'durata', 'mondo', 'regione', 'successo', 'impegno', 'interesse', 'interessanti', 'importante', 'opportunita', 'possibilita', 'condizioni', 'situazioni', 'problemi', 'processo', 'processi', 'prodotto', 'prodotti', 'profilo', 'contatto', 'feedback', 'sconto', 'sconti', 'riduzioni', 'vantaggio', 'vantaggi', 'bonus', 'abbonamento', 'acquisto', 'vacanza', 'ferie', 'congedo', 'piacere', 'passione', 'personalita', 'benessere', 'disponibilita', 'partecipazione', 'collaborazione', 'forte', 'alta', 'alto', 'bassa', 'buono', 'buona', 'buone', 'grande', 'nuovi', 'nuove', 'vari', 'varie', 'vario', 'diversi', 'diverse', 'ulteriore', 'ulteriori', 'insieme', 'solo', 'affidabile', 'amichevole', 'versatile', 'dinamico', 'preciso', 'flessibile', 'flessibili', 'indipendente'],
  en: ['year', 'years', 'day', 'days', 'week', 'weeks', 'time', 'term', 'site', 'field', 'base', 'level', 'world', 'region', 'place', 'sense', 'success', 'commitment', 'interest', 'interesting', 'important', 'exciting', 'opportunity', 'opportunities', 'conditions', 'situations', 'process', 'processes', 'product', 'products', 'profile', 'contact', 'feedback', 'discount', 'discounts', 'benefit', 'benefits', 'bonus', 'subscription', 'holiday', 'vacation', 'leave', 'duration', 'passion', 'personality', 'participation', 'high', 'best', 'great', 'good', 'attractive', 'varied', 'different', 'possible', 'friendly', 'flexible', 'independent', 'reliable', 'versatile', 'dynamic', 'motivated', 'people', 'paid'],
  de: ['jahr', 'jahre', 'jahren', 'wochen', 'teil', 'ende', 'beginn', 'dauer', 'welt', 'region', 'interesse', 'freude', 'leidenschaft', 'engagement', 'zusammenarbeit', 'verantwortung', 'vereinbarung', 'moglichkeit', 'moglichkeiten', 'fahigkeit', 'fahigkeiten', 'tatigkeit', 'tatigkeiten', 'anforderungen', 'situationen', 'losungen', 'produkt', 'produkte', 'vorteil', 'vorteile', 'vergunstigung', 'vergunstigungen', 'rabatt', 'ruckmeldung', 'kontakt', 'ferien', 'ferientage', 'personlichkeit', 'menschen', 'umgang', 'einsatz', 'gute', 'hohe', 'neue', 'neuen', 'viel', 'rund', 'sicher', 'aktiv', 'flexible', 'spannende', 'attraktive', 'attraktives', 'vielseitige', 'abwechslungsreiche', 'abwechslungsreichen', 'verschiedene', 'verschiedenen', 'selbststandig', 'selbststandige', 'moderne', 'modernen', 'prazise'],
  fr: ['annee', 'annees', 'jours', 'semaines', 'mois', 'heures', 'temps', 'partie', 'debut', 'duree', 'monde', 'region', 'lieu', 'place', 'sens', 'base', 'niveau', 'avenir', 'site', 'succes', 'engagement', 'interet', 'plaisir', 'passion', 'maniere', 'situations', 'conditions', 'exigences', 'processus', 'produit', 'produits', 'activite', 'activites', 'demande', 'demandes', 'offre', 'contact', 'reduction', 'reductions', 'rabais', 'remise', 'avantage', 'avantages', 'bonus', 'abonnement', 'achat', 'conge', 'vacances', 'capacite', 'personnalite', 'participation', 'collaboration', 'personnes', 'gens', 'bonne', 'bonnes', 'grande', 'nouveaux', 'nouvelles', 'haute', 'differents', 'divers', 'diverses', 'flexibles', 'fiable', 'dynamique', 'independant', 'independante', 'moderne', 'modernes', 'ensemble', 'paye', 'mise'],
};
const FUNCTION_WORD_SET: ReadonlySet<string> = new Set([...CLUSTER_SLUG_LEAD_STOPWORDS, ...Object.values(FUNCTION_WORDS).flat()]);
const GENERIC_WORD_SET: ReadonlySet<string> = new Set(Object.values(GENERIC_WORDS).flat());

/**
 * True when the label of a saved search names no job, field, employer or place.
 * `isTown` recognises a town by its slug («abbonamento Muttenz»).
 */
export function isEmptySearchLabel(keyword: string, isTown: (slug: string) => boolean): boolean {
  const words = keyword.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length === 0 || FUNCTION_WORD_SET.has(words[0])) return true;
  const rest = words.filter((word) => !GENERIC_WORD_SET.has(word));
  return rest.length === 0 || (rest.length < words.length && GENERIC_WORD_SET.has(words[0]) && isTown(rest.join('-')));
}
