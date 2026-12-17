/**
 * The memory of the candidate's own free-text answers (piano 22, owner rule «non chiedere ciò che si sa»).
 *
 * When the candidate saves a short answer to an open question on the review page, the answer is kept in
 * their own profile (`user_cv_profiles/{uid}.freeAnswerMemory`) with the fingerprint of the question and its
 * language. On a later application, a compatible question gets it back already filled in and editable, with
 * its origin («Tua risposta del …»): a proposal, never a new question and never an answer on its own.
 *
 * What it never does, and when in doubt it does not:
 * - reuse across candidates: the entry lives in the candidate's own profile and carries their id;
 * - reuse for a question that names a company or a place, or asks about this posting, or is about a fact the
 *   platform already knows (platformQuestionTopic), a qualification, a salary, a sensitive matter or a
 *   document: the question must be a general one;
 * - keep more than MAX_CHARS characters (a longer answer is not cut, it is not kept);
 * - outlive the profile (the document goes with the profile and the account) or the order it was confirmed on
 *   (purgeAnswerMemoryForOrder, with the order's retention).
 *
 * Compatible = the same key as candidateQuestionAnswerKey (the normalised wording, type, context and options
 * the whole answer ledger uses) in the same language. A reworded question is another question.
 *
 * Remote Config switch ASSISTED_APPLICATION_ANSWER_MEMORY (`off` | `on`, default off), read by the server only.
 */
import { candidateQuestionAnswerKey } from './assistedApplicationCandidateEdits.js';
import { platformQuestionTopic } from './assistedApplicationPlatformDefaults.js';
import { appliedPositionQuestion, candidateOnlyCategory, experienceQuestionKind } from './assistedApplicationDecisionAnswers.js';
import { JOB_SCOPE_MARKERS } from './assistedApplicationAnswerEvidence.js';
import { APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION } from './applicationIntentPrivacy.js';
import { validateAnswer } from './lib/answerRules.js';
import { isUnknownAnswer } from './lib/unknownAnswer.js';

export const ANSWER_MEMORY_RC_KEY = 'ASSISTED_APPLICATION_ANSWER_MEMORY';
export const ANSWER_MEMORY_VERSION = 'free-answer-memory-v1';
export const ANSWER_MEMORY_MAX_CHARS = 600;
export const ANSWER_MEMORY_MAX_ENTRIES = 30;
const LOCALES = new Set(['it', 'en', 'de', 'fr']);

/** `on` only when the value says so: absent, malformed or any other word keeps the memory off. */
export function answerMemoryMode(value) {
  return String(value ?? '').trim().toLowerCase() === 'on' ? 'on' : 'off';
}

/** Fail-closed read of the switch: an unreadable Remote Config is «off». */
export async function answerMemoryEnabled(getValue) {
  if (typeof getValue !== 'function') return false;
  try {
    return answerMemoryMode(await getValue(ANSWER_MEMORY_RC_KEY)) === 'on';
  } catch {
    return false;
  }
}

const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const fold = (value) => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, ' ').trim();

// A question about this posting or this employer: its answer is about them, not a fact of the candidate.
const POSTING_SCOPE = /\b(?:posting|job ad\w*|vacancy|annuncio|offerta di lavoro|inserat\w*|stellenanzeige\w*|stellenausschreibung\w*|stellenangebot\w*|annonce|offre d emploi|motivation\w*|motivazion\w*|motivier\w*|cover letter|lettera di presentazione|lettre de motivation|anschreiben|why (?:do you want|are you interested|did you apply)|perche (?:vuoi|desideri|ti interessa|ti sei candidat\w*)|warum (?:moechten|wollen|interessier\w*|haben sie sich)|pourquoi (?:voulez|souhaitez|vous interess\w*|avez vous postul\w*))\b/;
// Money, notice and dates change with every posting; the platform's own rules answer them.
const POSTING_FACTS = /\b(?:salary|salar\w*|gehalt\w*|lohn\w*|verdienst\w*|stipendio|retribuzione|compenso|ral|pretese|pretention\w*|remuneration|notice period|preavvis\w*|kundigungsfrist|preavis|availability|disponibilit\w*|verfugbar\w*|disponibilite|start date|data di inizio|eintritt\w*|date d entree|workload|pensum|percentuale lavorativa)\b/;
const SENSITIVE_CONTEXT = /\b(?:salute|gesundheit\w*|sante|health|disabil\w*|behinder\w*|handicap\w*|religi\w*|konfession\w*|ethni\w*|etni\w*|politic\w*|politisch\w*|gewerkschaft\w*|sindacat\w*|syndicat\w*|union membership|sexual\w*|sessual\w*|pregnan\w*|schwanger\w*|gravidanz\w*|grossesse|criminal\w*|vorstraf\w*|casellario|casier|condann\w*|verurteil\w*|permesso|work permit|bewilligung\w*|permis de travail|nazionalita|nationality|staatsangehorigkeit|nationalite|passaporto|passport|reisepass|passeport)\b/;
// The candidate's own contact and identity data: the typed ledger and the profile hold them, a free-text memory does not.
const PERSONAL_DATA = /\b(?:telefon\w*|phone|handy|mobile|cellulare|e mail|email|mail|indirizz\w*|address|adresse|strasse|via|cap|postal|plz|citta|city|stadt|ville|nome|cognome|name|vorname|nachname|prenom|nascita|birth\w*|geburt\w*|naissance|iban|linkedin|sito web|website|url|link)\b/;
// A place or a country: an answer about «Lugano» does not fit another posting. Swiss and border places the
// postings of the platform are about; a name not on this list is caught by the other checks.
const PLACE_NAMES = /\b(?:ticino|tessin|lugano|bellinzona|locarno|mendrisio|chiasso|biasca|zurich|zurigo|zuerich|basel|basilea|bale|bern|berna|berne|geneve|geneva|ginevra|genf|lausanne|losanna|lucerne|lucerna|luzern|neuchatel|neuenburg|fribourg|friborgo|freiburg|sion|sitten|winterthur|st gallen|san gallo|saint gall|vaud|vallese|valais|wallis|uri|grigioni|graubunden|grisons|aargau|argovia|argovie|thurgau|turgovia|thurgovie|schwyz|svitto|zug|zugo|liechtenstein|lichtenstein|svizzera|schweiz|suisse|switzerland|italia|italy|italien|italie|germania|deutschland|allemagne|francia|frankreich|france|milano|milan|mailand|como|varese|lecco|torino|turin|bergamo|brescia|novara|verbania|domodossola|sondrio|aosta)\b/;
const LEGAL_FORM_AFTER_NAME = /\p{Lu}[\p{L}&.-]+\s+(?:AG|GmbH|SA|Sàrl|Sarl|Sagl|S\.p\.A\.|SpA|Srl|S\.r\.l\.|Ltd|Inc|LLC|KG|SE|NV|BV)(?![\p{L}])/u;

function questionTexts(question) {
  return [question?.question, question?.applicationQuestion, question?.context, question?.section]
    .filter((value) => typeof value === 'string' && value.trim());
}

/** The names of this order's employer and posting place: a question that names them is about them. */
function ownNames(order, draft) {
  const raw = [order?.companyName, order?.companyId, draft?.job?.company, draft?.job?.companyName, order?.location, draft?.job?.location,
    order?.jobLocation].filter((value) => typeof value === 'string');
  return [...new Set(raw.flatMap((value) => [value, ...value.split(/[,;/|]/)]).map(fold).filter((value) => value.length >= 3))];
}

// A capitalised word inside a sentence names something (a company, a product, a place) in Italian, English
// and French; in German every noun is capitalised, so the check does not apply there.
function namesSomething(text, locale) {
  if (LEGAL_FORM_AFTER_NAME.test(text)) return true;
  if (locale === 'de') return false;
  for (const sentence of text.split(/[.!?\n]+/)) {
    const words = sentence.trim().split(/\s+/).slice(1);
    if (words.some((word) => /^\p{Lu}\p{Ll}{2,}/u.test(word.replace(/^[("'«“]+/u, '')) && word.replace(/[^\p{L}]/gu, '') !== 'I')) return true;
  }
  return false;
}

/**
 * The key of a question whose answer may be remembered, or '' when it may not: a general free-text question,
 * with no options, that does not name an employer or a place and is not about a fact, a posting or anything
 * sensitive. The same key in the same language is «the same question».
 */
export function answerMemoryKey(question, { locale, order = null, draft = null } = {}) {
  const language = String(locale || '').toLowerCase();
  if (!LOCALES.has(language) || !question || typeof question !== 'object') return '';
  if (question.type !== 'text' || (Array.isArray(question.options) && question.options.length)
    || question.source === 'policy_default' || question.requiresAffirmativeConsent === true) return '';
  const base = candidateQuestionAnswerKey(question);
  // `fact_…`, `language_…` and the workload key belong to the typed ledger; only an open question has a plain key.
  if (!/^question_[a-z0-9]+$/.test(base)) return '';
  if (platformQuestionTopic(question)) return '';
  if (candidateOnlyCategory(question) || experienceQuestionKind(question) || appliedPositionQuestion(question)) return '';
  const texts = questionTexts(question);
  const folded = fold(texts.join(' '));
  if (!folded || JOB_SCOPE_MARKERS.test(folded) || POSTING_SCOPE.test(folded) || POSTING_FACTS.test(folded)
    || SENSITIVE_CONTEXT.test(folded) || PERSONAL_DATA.test(folded) || PLACE_NAMES.test(folded)) return '';
  if (ownNames(order, draft).some((name) => ` ${folded} `.includes(` ${name} `))) return '';
  if (texts.some((text) => namesSomething(text, language))) return '';
  return `${language}_${base}`;
}

function validEntries(memory, userId) {
  const stored = object(memory);
  if (stored.version !== ANSWER_MEMORY_VERSION || !userId || stored.userId !== userId) return {};
  return Object.fromEntries(Object.entries(object(stored.entries)).filter(([key, entry]) => /^(?:it|en|de|fr)_question_[a-z0-9]+$/.test(key)
    && typeof entry?.answer === 'string' && entry.answer.trim() && entry.answer.length <= ANSWER_MEMORY_MAX_CHARS
    && Number.isFinite(entry.savedAt) && entry.locale === key.slice(0, 2)));
}

/**
 * The proposals for the questions of a review page: `{ [questionId]: { answer, savedAt } }`. Only the
 * candidate's own entries, in the page's language, for a question that is eligible, that the candidate has not
 * answered differently and that the answer fits (the same rule the page checks while they type).
 */
export function answerMemoryProposals({ memory, userId, questions, locale, order = null, draft = null, answers = {}, nowMs = Date.now() } = {}) {
  const entries = validEntries(memory, String(userId || '').trim());
  if (!Object.keys(entries).length) return {};
  const out = {};
  for (const question of Array.isArray(questions) ? questions : []) {
    const id = String(question?.id ?? '');
    if (!id) continue;
    const key = answerMemoryKey(question, { locale, order, draft });
    const entry = key && entries[key];
    // A question the candidate has answered differently is theirs now; the same answer, saved, keeps its origin.
    const given = String(answers?.[id] ?? '').trim();
    if (given && given !== entry?.answer) continue;
    if (!entry || entry.savedAt > nowMs || !validateAnswer(entry.answer, { ...question, required: false }).ok) continue;
    out[id] = { answer: entry.answer, savedAt: entry.savedAt };
  }
  return out;
}

/**
 * The memory after the candidate saved `answers` for `questions`, or null when nothing changes. A kept answer
 * is written (or refreshed); an emptied, unknown or too long one removes what was kept for that question;
 * two questions of one key answered differently keep nothing.
 */
export function updateAnswerMemory({ memory, userId, orderId, questions, answers, locale, order = null, draft = null, nowMs = Date.now() } = {}) {
  const owner = String(userId || '').trim();
  const language = String(locale || '').toLowerCase();
  if (!owner || !orderId || !LOCALES.has(language)) return null;
  const entries = validEntries(memory, owner);
  const before = JSON.stringify(entries);
  const given = new Map();
  for (const question of Array.isArray(questions) ? questions : []) {
    const id = String(question?.id ?? '');
    if (!id || !Object.hasOwn(object(answers), id)) continue;
    const key = answerMemoryKey(question, { locale: language, order, draft });
    if (!key) continue;
    const text = typeof answers[id] === 'string' ? answers[id].trim() : '';
    const keep = text && !isUnknownAnswer(text) && text.length <= ANSWER_MEMORY_MAX_CHARS;
    const value = keep ? text : '';
    given.set(key, given.has(key) && given.get(key) !== value ? null : value);
  }
  for (const [key, value] of given) {
    if (value) entries[key] = { answer: value, locale: language, savedAt: nowMs, orderId: String(orderId) };
    else delete entries[key];
  }
  const kept = Object.fromEntries(Object.entries(entries).sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, ANSWER_MEMORY_MAX_ENTRIES));
  if (JSON.stringify(kept) === before) return null;
  return { version: ANSWER_MEMORY_VERSION, userId: owner, entries: kept };
}

const profileRefFor = (db, userId) => db.collection('user_cv_profiles').doc(userId);
const orderIsRetained = (order) => Boolean(order) && order.retentionPurgingAt == null && order.retentionPurgedAt == null
  && order.retentionPayloadPurgedAt == null;
const profileIsLive = (profile, userId) => profile.profileDeletedAt == null && profile.profileDeletionPending !== true
  && (profile.userId == null || profile.userId === userId);

/** The candidate's memory, or null (no profile, a profile being deleted, a read that fails). */
export async function loadAnswerMemory({ db, userId }) {
  const owner = String(userId || '').trim();
  if (!db || !owner || owner.includes('/')) return null;
  try {
    const profile = (await profileRefFor(db, owner).get()).data() || {};
    return profileIsLive(profile, owner) ? profile.freeAnswerMemory ?? null : null;
  } catch {
    return null;
  }
}

/**
 * Keep what the candidate has just saved. One transaction on the profile, which must exist and not be (being)
 * deleted: a missing profile may be a deleted account and is never recreated here.
 */
export async function rememberFreeAnswers({ db, orderId, order, questions, answers, locale, draft = null, nowMs = Date.now() }) {
  const userId = String(order?.userId || '').trim();
  if (!db || !userId || userId.includes('/') || !orderId || !orderIsRetained(order)) return { saved: false };
  const ref = profileRefFor(db, userId);
  const deletedAccount = db.collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(userId);
  return db.runTransaction(async (tx) => {
    const [snapshot, deleted] = await Promise.all([tx.get(ref), tx.get(deletedAccount)]);
    if (!snapshot.exists || deleted.exists) return { saved: false };
    const profile = snapshot.data() || {};
    if (!profileIsLive(profile, userId)) return { saved: false };
    const next = updateAnswerMemory({ memory: profile.freeAnswerMemory, userId, orderId, questions, answers, locale, order, draft, nowMs });
    if (!next) return { saved: false };
    tx.set(ref, { freeAnswerMemory: next }, { mergeFields: ['freeAnswerMemory'] });
    return { saved: true };
  });
}

/** The order's retention purge: what was confirmed on that order goes with it, never what a newer order confirmed. */
export async function purgeAnswerMemoryForOrder({ db, userId, orderId }) {
  const owner = String(userId || '').trim();
  if (!db || !owner || owner.includes('/') || !orderId) return { purged: 0 };
  const ref = profileRefFor(db, owner);
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) return { purged: 0 };
    const memory = object(snapshot.data()?.freeAnswerMemory);
    const entries = object(memory.entries);
    const kept = Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry?.orderId !== orderId));
    const purged = Object.keys(entries).length - Object.keys(kept).length;
    if (!purged) return { purged: 0 };
    tx.set(ref, { freeAnswerMemory: { ...memory, entries: kept } }, { mergeFields: ['freeAnswerMemory'] });
    return { purged };
  });
}
