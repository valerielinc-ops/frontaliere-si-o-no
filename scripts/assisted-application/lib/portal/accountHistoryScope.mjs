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
 * Pure. Conservative on every doubt: no title to compare (fewer than two significant words in any known title), a
 * text cut short, a paginated list («show more»), or a page that is not the list leave the finding as the page produced it.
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
// A list that does not show every row: its text proves nothing about the missing ones.
const PAGINATED_RE = /(?:show\s+more|load\s+more|view\s+more|see\s+more|mehr\s+(?:anzeigen|laden)|weitere\s+(?:anzeigen|laden|ergebnisse)|(?:n[äa]chste|vorherige)\s+seite|afficher\s+plus|voir\s+plus|charger\s+plus|page\s+suivante|mostra\s+(?:altro|altre|di\s+pi[uù])|carica\s+(?:altro|altre|di\s+pi[uù])|vedi\s+(?:altro|altre|di\s+pi[uù])|pagina\s+(?:successiva|seguente)|\bpage\s+\d+\s+(?:of|de|di|von)\s+\d+|\bpagina\s+\d+\s+di\s+\d+|\bseite\s+\d+\s+von\s+\d+|\b\d+\s*[-–]\s*\d+\s+(?:of|de|di|von)\s+\d+)/iu;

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

/**
 * @param {{status:string, matchedBy?:string}|null} finding what accountApplicationDuplicate found on the page
 * @param {{listPage:boolean, text:string, controls?:string[], job:object|null}} context `listPage`: the page is the
 *   account's list of applications (not the posting's own page); `controls`: the texts of its buttons and links
 *   («show more»); `job`: the order's posting, only for a shared account
 */
export function scopeHistoryFindingToJob(finding, { listPage = false, text = '', controls = [], job = null } = {}) {
  if (!finding || !job || !listPage) return finding;
  if (finding.status !== 'already_applied' && finding.status !== 'uncertain_application_history') return finding;
  const body = String(text || '');
  if (body.length >= TEXT_CAP) return finding;
  if (PAGINATED_RE.test(`${body}\n${(controls || []).join('\n')}`)) return finding;
  // Every known title needs enough words to be told from another: with fewer than two, nothing is compared.
  const sets = titleWordSets(job);
  if (!sets.length || sets.some((words) => words.length < 2)) return finding;
  if (historyNamesPosting(body, job)) return finding;
  return { status: 'no_application_found', matchedBy: 'other_postings_only' };
}
