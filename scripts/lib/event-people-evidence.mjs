/**
 * What an event record may say about people.
 *
 * Organizer: a name, never the contact details some agendas type into the
 * organizer field. Performer: the crawlers guess names from prose, where every
 * German noun is capitalized and biographies name people who are not on stage,
 * so a guessed name needs evidence before it is published.
 */

const CONTACT_DETAILS_RE = /[^\s@]+@[^\s@]+\.\p{L}{2,}|(?:\+|\b00)\s?\d[\d\s()./-]{7,}|\b0\d{1,2}[\s/.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}\b/u;

/** True when a people field carries an email address or a phone number. */
export function hasContactDetails(name) {
  return typeof name === 'string' && CONTACT_DETAILS_RE.test(name);
}

const entityName = (entry) => (typeof entry === 'string' ? entry : entry?.name);

function filterEntries(event, field, keep) {
  const value = event?.[field];
  if (value === undefined || value === null) return event;
  const entries = Array.isArray(value) ? value : [value];
  const kept = entries.filter(keep);
  if (kept.length === entries.length) return event;
  const { [field]: _dropped, ...rest } = event;
  return kept.length ? { ...rest, [field]: Array.isArray(value) ? kept : kept[0] } : rest;
}

/**
 * Drop the whole entry, not only the address or number: the text around it is
 * usually the name of the contact person.
 */
export function withoutContactPeople(event) {
  const keep = (entry) => !hasContactDetails(entityName(entry));
  return filterEntries(filterEntries(event, 'organizer', keep), 'performer', keep);
}

const fold = (value) => (String(value ?? '')
  .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');

/** Types only a source writes; `PerformingGroup` is also our own guess. */
const SOURCE_PERFORMER_TYPE_RE = /^(?:https?:\/\/schema\.org\/)?(?:Person|MusicGroup|TheaterGroup|DanceGroup)$/;
const GROUP_WORD_RE = /^(?:trio|quartett?|quartetto|quintett?|sextett?|ensemble|orchestr?a|orchester|orchestre|band|duo|choir|chor|coro|choeur|ballett?|philharmonic|philharmonie|sinfonietta)$/;
/** A name made only of these is a line-up, not an act: "Big Band", "Jazz Trio". */
const LINEUP_WORDS = new Set((
  'acoustic akustik all alphorn als amici amis and big blaser blues brass chamber classic concert das der die ein eine festival '
  + 'folk freunde friends grand guest guests haus house il im jam jazz kammer klavier la latin le live members musik my old our pianist piano pop '
  + 'professor rock sinfonie special star stars streich string swing symphony the trad und violin vocal vokal'
).split(' '));
/** Words that name an event, a product or an activity instead of who performs. */
const EVENT_COMPOUND = String.raw`[\p{L}\p{N}]*(?:konzerte?|ausstellung|vernissage|fuhrung|rundgang|erlebnis|borse|werkstatt|kampf|festival|lesung|workshop|abend|markt|musical|yoga`
  + String.raw`|veranstaltung|seminar|lehrgang|anlass|vormittag|nachmittag|turnier|meisterschaft|spezialitat(?:en)?|(?<!sch)lager)`;
const EVENT_COMPOUND_RE = new RegExp(`^${EVENT_COMPOUND}$`, 'u');
const EVENT_WORD_RE = new RegExp(`^(?:${[
  EVENT_COMPOUND,
  'abo|aperitif|apero|awards?|bingo|blues|boogie|brunch|cabaret|camp|carnaval|carnevale|christmas|classic|comedy|concert[io]?|corso|course|cours',
  'dance|day|dinner|disco|evento?|exhibition|exposition|feiertage|fest|fiera|foire|gala|guided|halloween|intermediate|jazz|jam|kinder|kulinarik|kurs',
  'light|market|marche|meets|menu|mercato|messe|mostra|music|musica|musik|musique|nacht|natale|night|noel|notte|nuit|opera|oper|package|party|plays',
  'pop|preis|presents|prize|rabatt|reception|rock|saga|section|sektion|serata|sezione|show|silvester|soiree|stage|tag|tanz|teatro|theater|theatre|tour|tribute|trophy',
  'aperol|app|bar|benedi[ck]tion|benedizione|blessing|challenger|championships?|cup|delight|fondation|fondazione|fondue|foundation|mobile',
  'quiz|raclette|sauerkraut|segen|sensual|stiftung|torneo|tournoi|update',
  'weihnachten|weihnacht|wellness|wines?|winter|sommer|woche|week|weekend|welt|woogie|zirkus|circus|\\d+er|\\d+s',
].join('|')})$`, 'u');
const HOMAGE_BEFORE = String.raw`(?:hommage|homage|omaggio|tribute?o?|plays|spielt|spielen|joue|suona|celebrating|nach|von und uber|uber|about|su)(?: (?:an|a|ad|al|alla|to|the|den|die|der|dem))* `;
/**
 * Not on stage, whatever the other languages of the title say: a partner of the organizer
 * ("In Kooperation mit Jazzclub Musterstadt"), the cast of the film on show ("starring"),
 * half of a group name ("Trio con Brio Musterstadt").
 */
const OFF_STAGE_BEFORE = String.raw`(?:(?:kooperation|zusammenarbeit|partnerschaft|collaboration|collaborazione|cooperation|cooperazione|partnership|partenariat) (?:mit|avec|con|with)(?: (?:dem|der|den|die|the|le|la|les|il|lo|gli|i|l))?|starring|film concert featuring|(?:trio|duo|quartett?o?|quintett?o?|ensemble) con(?= (?:anima|brio|fuoco|grazia|moto|passione|spirito)(?: |$))) `;
const PRESENTS_BEFORE = String.raw`(?:präsentiert|presentiert|presents|presented|presenta|présente)\s*:\s*`;
/** "Title – Das Musical", "Title — La compagnie Muster": the name before the dash is the work. */
const WORK_AFTER = String.raw` (?:(?:das|the|il|le) musical|(?:(?:la|the|die) )?(?:compagni[ae]|cie|company))(?: |$)`;
/** The feast of the evening: "San Valentino No Limits". */
const FEAST_HEAD_RE = /^(?:san valentino|saint valentin|valentinstag|valentine s|capodanno|pasqua|ostern) /u;
const QUESTION_HEAD_RE = /^(?:how|what|when|why|wie|was|wann|warum|come|quando|perche|comment|quand|pourquoi) /u;
const PERFORMANCE_CATEGORY_RE = /music|musi[ck]|musique|\bpop\b|jazz|rock|\brap\b|hip.?hop|cantautor|liedermacher|chanson|canzone|con[cz]ert|cabaret|kabarett|metal|hardcore|soul|funk|blues|folk|country|wave|electro|techno|trance|reggae|punk|\bindie/iu;
const TITLE_HEAD_SPLIT_RE = /\s[–—-]\s|[|:(«“„"]/u;
const TITLE_ACTS_SPLIT_RE = /\s*(?:[&+,/]|\s(?:und|and|et|ed?|feat\.?|x)\s)\s*/iu;

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The title goes on where the name stops: "Neustädter Lach- & Singgesellschaft",
 * "Anna B. Muster". Half a name is a wrong name.
 */
function isCutInTitle(name, title) {
  const at = String.raw`(?<![\p{L}\p{N}])${escapeRe(name)}`;
  return new RegExp(String.raw`${at}(?:[-‐‑]\s*(?:&|(?:und|and|et|e)\s)|#)`, 'iu').test(title)
    || (/(?:^|\s)\p{Lu}$/u.test(name) && new RegExp(String.raw`${at}\.\s?\p{Lu}`, 'iu').test(title));
}

/**
 * "Nora Muster – The Long Way Tour", "Nora Muster – Songs of Rain": after the act that
 * opens the title comes the name of the programme, unless a word introduces another act.
 */
function isProgrammeAfterAct(name, title, performers) {
  const [head, ...rest] = String(title).split(/\s[–—-]\s|:\s/u);
  if (!rest.length) return false;
  const [foldedName, foldedHead, foldedRest] = [name, head, rest.join(' ')].map(fold);
  if (` ${foldedHead} `.includes(` ${foldedName} `)) return false;
  if (new RegExp(`(?:^| )(?:the|die|der|la|le) ${escapeRe(foldedName)} (?:tour|tournee)(?: |$)`, 'u').test(foldedRest)) return true;
  return performers.some((other) => other && other !== foldedName && ` ${foldedHead} `.includes(` ${other} `))
    && !new RegExp(`(?:^| )(?:mit|with|con|avec|feat|featuring|guests?|support|und|and|et|e) (?:\\S+ ){0,3}${escapeRe(foldedName)}(?: |$)`, 'u').test(foldedRest);
}

function namedInTitle(name, folded, title, category, performers = []) {
  const foldedTitle = fold(title);
  if (!` ${foldedTitle} `.includes(` ${folded} `)) return false;
  if (new RegExp(`${HOMAGE_BEFORE}${escapeRe(folded)}(?: |$)`, 'u').test(foldedTitle)) return false;
  if (new RegExp(`^${escapeRe(folded)}${WORK_AFTER}`, 'u').test(foldedTitle) && /\s[–—-]\s/u.test(title)) return false;
  if (isCutInTitle(name, title) || isProgrammeAfterAct(name, title, performers)) return false;
  // "Theatre X presents: …" announces a talk or a play, unless the event is music or comedy.
  if (!PERFORMANCE_CATEGORY_RE.test(String(category || ''))
    && (QUESTION_HEAD_RE.test(folded) || new RegExp(`${PRESENTS_BEFORE}${escapeRe(name)}`, 'iu').test(title))) return false;
  if (folded.includes(' ')) {
    // «Name» in quotes is the title of the work: "Lo & Leduc – «Krise als Chanson»".
    return !new RegExp(`[«“„"‹]\\s*${escapeRe(name)}\\s*[»”“"›]`, 'iu').test(title);
  }
  // One word is an act only when a music title is made of it: "Garou", "Loredana & Kilian – …".
  if (!PERFORMANCE_CATEGORY_RE.test(String(category || ''))) return false;
  const head = String(title).split(TITLE_HEAD_SPLIT_RE)[0];
  return head.split(TITLE_ACTS_SPLIT_RE).some((act) => fold(act) === folded);
}

/** Credits whose line breaks were lost: "LeitungCollegium Muster", "Violine; Nora Quellmann", "Nora QuellmannKlavier". */
const GLUED_CREDIT_RE = /;|\p{Ll}{3}\p{Lu}\p{Ll}/u;

/**
 * True when the record itself supports the performer: a typed entry of the
 * source, a name the source introduces with a label ("Interpreti: …",
 * `credited`), or a name the event title announces.
 */
export function hasPerformerEvidence(entry, event) {
  const name = entityName(entry);
  const folded = fold(name);
  if (!folded) return false;
  if (typeof entry === 'object' && SOURCE_PERFORMER_TYPE_RE.test(String(entry['@type'] || ''))) return true;
  // "Work - The Someone Story", "Basel) Memory Room": a title or a fragment, not a name.
  if (/\s[–—-]\s|:/u.test(name) || (name.match(/\(/g) || []).length !== (name.match(/\)/g) || []).length) return false;
  if (FEAST_HEAD_RE.test(folded)) return false;
  const words = folded.split(' ');
  const isGroup = words.some((word) => GROUP_WORD_RE.test(word));
  const place = new Set(fold(event?.comune).split(' '));
  if (words.every((word) => GROUP_WORD_RE.test(word) || LINEUP_WORDS.has(word) || place.has(word))) return false;
  if (words.some((word) => (isGroup ? EVENT_COMPOUND_RE : EVENT_WORD_RE).test(word))) return false;
  const titles = [event?.title, ...Object.values(event?.titleByLocale || {})].filter((title) => typeof title === 'string');
  if (GLUED_CREDIT_RE.test(name) && !titles.some((title) => title.toLowerCase().includes(name.toLowerCase()))) return false;
  if (typeof entry === 'object' && entry.credited === true) return words.length > 1;
  const offStage = new RegExp(`${OFF_STAGE_BEFORE}${escapeRe(folded)}(?: |$)`, 'u');
  if (titles.some((title) => offStage.test(fold(title)))) return false;
  const performers = [event?.performer].flat().map((other) => fold(entityName(other)));
  return titles.some((title) => namedInTitle(name, folded, title, event?.category, performers));
}

/** Remove the guessed performers the record does not support. */
export function withoutUnsupportedPerformers(event) {
  return filterEntries(event, 'performer', (entry) => hasPerformerEvidence(entry, event));
}
