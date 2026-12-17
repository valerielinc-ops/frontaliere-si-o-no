/**
 * «Already applied» only for the same posting. A candidate's portal account is shared by their orders (accountDeposit.mjs),
 * so its application history legitimately lists applications to OTHER postings of the same portal. After a password
 * recovery the runner reads that history (portal.mjs holdRecoveredDuplicateApplication); a list that names other
 * postings only must neither prove this one was sent nor hold the order as «history uncertain».
 *
 * The risk is the opposite one: a portal writes the posting's title differently in its list («Infermiere diplomato» for
 * «Infermiere/a diplomato/a 80-100% (m/f)»), and a list that does name this posting would be read as «other postings
 * only» and the application sent twice. So the verdict is `no_application_found` only when NO row of the list resembles
 * the posting: a row that shares at least half of the title's significant words (percentages, numbers, gender tags,
 * articles and prepositions left out, gender suffixes cut), in any language the draft knows the title in, or its
 * reference number, keeps the page's own verdict.
 *
 * Pure. Conservative on every doubt: the list counts as complete only on proof (see `historyIsComplete`): at least one
 * recognised row, no page command among the controls («Next», «›», «1 2 3», «show more»…), no count above the rows seen.
 * No title to compare (fewer than two significant words in any known title), a text cut short or a page that is not the
 * list leave the finding as the page produced it.
 */

// accountApplicationDuplicate's own text is capped at 60 000 characters (applicationHistoryText): beyond that a row may be missing.
const TEXT_CAP = 59_000;
const MIN_REFERENCE = 4;

const STOPWORDS = new Set([
  // it
  'il', 'lo', 'la', 'le', 'gli', 'uno', 'una', 'un', 'di', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'da', 'dal', 'dalla',
  'in', 'con', 'per', 'su', 'tra', 'fra', 'ed', 'al', 'alla', 'ai', 'alle', 'nel', 'nella',
  // de
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einer', 'einen', 'einem', 'und', 'oder', 'fur', 'von', 'mit', 'im', 'am',
  'zum', 'zur', 'bei', 'an', 'auf', 'als', 'innen',
  // fr
  'les', 'des', 'du', 'et', 'ou', 'pour', 'au', 'aux', 'avec', 'sur', 'dans', 'chez',
  // en
  'the', 'an', 'of', 'and', 'or', 'for', 'to', 'at', 'with', 'on',
  // gender forms written as separate words
  'ere', 'iere', 'rice', 'trice', 'euse', 'esse', 'frau', 'mann', 'fh', 'hf',
]);
// The one rule for «there is more of this list»: a command that pages or unfolds it, alone or with a page word («Next», «Next page», «Weiter», «Mehr anzeigen», «Mostra altro»), and the page counters («page 1 of 3», «1-10 of 23»). Applied to the controls and, line by line, to the text.
const PAGE_COMMAND_RE = /(?:^|\b)(?:next|more|older|forward|avanti|successiv\w*|prossim\w*|altro|altre|altri|weiter\w*|mehr|n[aä]chste\w*|vorherige\s+seite|suivant\w*|plus|siguiente|seguente|(?:load|view|see|show)\s+(?:more|all|older|next)|(?:mostra|vedi|carica)\s+(?:altro|altre|tutt\w*|di\s+pi[uù])|(?:alle|alles)\s+anzeigen|voir\s+tout|tout\s+afficher|(?:page|pagina|seite)\s+\d+\s+(?:of|de|di|von)\s+\d+|\d+\s*[-–]\s*\d+\s+(?:of|de|di|von)\s+\d+)(?:\b|$)/iu;
// A text line this short is the label of a control, not a row of the list.
const COMMAND_LINE_WORDS = 6;
const ARROW_ONLY_RE = /^[\s›»>→▸▶❯⟩⟫»…⋯.]+$/u;
// «1–10 of 23», «10 von 23», «sur 23», «23 applications», «total: 23»: the number the portal says exist.
const COUNT_PHRASES = [
  /\b(?:of|von|di|de|sur|su)\s+(\d{1,6})\b/giu,
  /\b(\d{1,6})\s+(?:applications?|candidatur[ae]s?|bewerbungen|candidatures?|results?|risultati|ergebnisse|r[eé]sultats?|entries|righe|eintr[aä]ge|postings?|annunci|stellen)\b/giu,
  /\b(?:total(?:e)?|gesamt|insgesamt)\s*:?\s*(\d{1,6})\b/giu,
];
// Lines that title the list or count its pages, not one of its rows.
const LIST_HEADING_RE = /^(?:le\s+mie\s+candidature|candidature|my\s+applications?|applications?|meine\s+bewerbungen|bewerbungen|mes\s+candidatures|candidatures?|storico|history|verlauf|historique)\b/iu;

const fold = (value) => String(value ?? '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** A word cut to its stem: German gender forms («Pflegefachfrau», «Lehrerin»), then one Romance ending. */
function stem(word) {
  let value = word;
  const german = /^(.{5,}?)(?:innen|frau|mann|in)$/.exec(value);
  if (german) value = german[1];
  const cut = value.replace(/[aeiou]+$/, '');
  if (cut.length >= 4) value = cut;
  return value;
}

/** The significant words of a title as stems: no numbers, percentages, one- or two-letter tags, articles or prepositions. */
export function significantWords(text) {
  const words = fold(text).split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !/\d/.test(word) && !STOPWORDS.has(word))
    .map(stem)
    .filter((word) => word.length > 2);
  return [...new Set(words)];
}

/** The titles the posting goes by (every language the draft knows), each as its set of significant words. */
export function titleWordSets(job = {}) {
  const titles = [job.title, job.sourceTitle, job.postingTitle,
    ...Object.values(job.titleByLocale && typeof job.titleByLocale === 'object' ? job.titleByLocale : {})];
  const seen = new Set();
  const sets = [];
  for (const title of titles) {
    const words = significantWords(title);
    if (!words.length) continue;
    const key = [...words].sort().join(' ');
    if (!seen.has(key)) { seen.add(key); sets.push(words); }
  }
  return sets;
}

const referencesOf = (job = {}) => [...new Set([job.requisitionId, job.reqId, job.referenceId, job.jobId, job.reference]
  .map((value) => fold(value).replace(/[^a-z0-9]+/g, ' ').trim()).filter((value) => value.length >= MIN_REFERENCE))];

/** Whether some row of the history text resembles the posting (≥ half of a title's significant words), or carries its reference. */
export function historyNamesPosting(text, job) {
  const references = referencesOf(job);
  const flat = ` ${fold(text).replace(/[^a-z0-9]+/g, ' ').trim()} `;
  if (references.some((reference) => flat.includes(` ${reference} `))) return true;
  const rows = String(text ?? '').split(/\n+/).map((row) => new Set(significantWords(row))).filter((row) => row.size);
  return titleWordSets(job).some((words) => {
    const needed = Math.ceil(words.length / 2);
    return rows.some((row) => words.filter((word) => row.has(word)).length >= needed);
  });
}

/** The rows of the history text: its lines with something of a title, not the list's own heading. */
function historyRows(text) {
  return String(text ?? '').split(/\n+/).map((row) => row.trim())
    .filter((row) => row && !LIST_HEADING_RE.test(fold(row)) && significantWords(row).length);
}

/** Whether a control (its text, label or aria-label) is a page command, or the controls a numbered page sequence. */
export function hasPageCommand(controls = []) {
  const texts = (controls || []).map((control) => String(control ?? '').trim()).filter(Boolean);
  if (texts.some((text) => ARROW_ONLY_RE.test(text) || PAGE_COMMAND_RE.test(fold(text)))) return true;
  const numbered = new Set(texts.filter((text) => /^\d{1,3}$/.test(text)));
  return numbered.size >= 2 || [...numbered].some((number) => Number(number) > 1);
}

/** The largest number of entries the page says there are, 0 when it says nothing. */
function declaredCount(text) {
  let largest = 0;
  for (const pattern of COUNT_PHRASES) {
    for (const match of String(text ?? '').matchAll(pattern)) largest = Math.max(largest, Number(match[1]) || 0);
  }
  return largest;
}

/**
 * The list is shown whole only on proof: at least one recognised row, no page command, no count above the rows seen,
 * no «page 1 of 3» or «show more» in the text. Anything else is a list that may go on past what was read.
 */
export function historyIsComplete({ text = '', controls = [] } = {}) {
  const body = String(text || '');
  const rows = historyRows(body);
  if (!rows.length) return false;
  if (hasPageCommand(controls)) return false;
  // A command written into the text: a short line, or a page counter (which may sit in a longer one).
  const lines = body.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (lines.some((line) => (line.split(/\s+/).length <= COMMAND_LINE_WORDS || /\d+\s*(?:[-–]\s*\d+\s+)?(?:of|de|di|von)\s+\d+/iu.test(line)) && PAGE_COMMAND_RE.test(fold(line)))) return false;
  return declaredCount(body) <= rows.length;
}

/**
 * @param {{status:string, matchedBy?:string}|null} finding what accountApplicationDuplicate found on the page
 * @param {{listPage:boolean, text:string, controls?:string[], job:object|null}} context `listPage`: the page is the
 *   account's list of applications (not the posting's own page); `controls`: the texts, labels and aria-labels of its
 *   buttons and links («Next»); `job`: the order's posting, only for a shared account
 */
export function scopeHistoryFindingToJob(finding, { listPage = false, text = '', controls = [], job = null } = {}) {
  if (!finding || !job || !listPage) return finding;
  if (finding.status !== 'already_applied' && finding.status !== 'uncertain_application_history') return finding;
  const body = String(text || '');
  if (body.length >= TEXT_CAP) return finding;
  if (!historyIsComplete({ text: body, controls })) return finding;
  // Every known title needs enough words to be told from another: with fewer than two, nothing is compared.
  const sets = titleWordSets(job);
  if (!sets.length || sets.some((words) => words.length < 2)) return finding;
  if (historyNamesPosting(body, job)) return finding;
  return { status: 'no_application_found', matchedBy: 'other_postings_only' };
}
