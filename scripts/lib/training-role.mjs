/**
 * training-role.mjs — is this listing an apprenticeship, an internship or a
 * short trial placement?
 *
 * The salary estimator used to read an apprenticeship as a junior employee:
 * a logistics apprenticeship was shown at CHF 60'500-91'500 a year, against
 * the CHF 800-1'450 a month the trade recommends. The role is decided from the
 * original job title, because the crawler deliberately does not map
 * apprenticeships to a contract type and machine-translated titles are noisy
 * ("Praktikant" became "Interno").
 *
 * No data and no Node import here: the module also runs in the browser. The
 * amounts per profession live in training-pay.mjs (pipeline and build only).
 */

/** Lowercase, accent-free, words only: "Köchin / Koch:in" -> "kochin koch in". */
export function normalizeTrainingTitle(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/*
 * The rule: a training word counts when it names the role on offer, not when it
 * follows another role. "Lehrstelle Kaufmann", "Logistiker EFZ (Lehrstelle)"
 * and "Marketing Intern" hire a trainee; "Maler mit Betreuung von Lernenden"
 * and "Recruiter Apprenticeship Program" hire somebody who works with them.
 * Position therefore decides, and each family of words has its own reading.
 */

/** @typedef {'apprenticeship' | 'internship' | 'orientation'} TrainingKind */

/**
 * [family, kind, pattern], first match wins on each word.
 * - place: the training place itself, offered wherever it stands.
 * - person: one trainee, the role even after a noun ("Juriste stagiaire").
 * - people: several trainees, more often the object of somebody else's job.
 * - german / english / latin: the activity, by the word order of the language.
 * - schooling: "Ausbildung", any schooling at all, so it needs an apprenticeship trade beside it.
 */
const TRAINING_WORDS = [
  ['german', 'orientation', String.raw`\w*schnupper\w*|berufswahlprakti\w*`],
  ['english', 'orientation', String.raw`job shadow\w*`],
  ['place', 'apprenticeship', String.raw`\w*lehrstellen?|lehrbeginn|lehrstart|lehrfortsetzung|\d lehrjahr`],
  ['person', 'apprenticeship', String.raw`lernender|auszubildender|lehrling|apprentie?|apprentice|apprendist[ao]`],
  ['people', 'apprenticeship', String.raw`lernenden?|auszubildenden?|lehrlinge|apprenti?es|apprentis|apprentices|apprendist[ei]`],
  ['german', 'apprenticeship', String.raw`(?:berufs|zusatz|zweit|erwachsenen|bank|vor|it )lehre`],
  ['teaching', 'apprenticeship', 'lehre'],
  ['english', 'apprenticeship', 'apprenticeships?'],
  ['latin', 'apprenticeship', String.raw`apprentissages?|apprendistat[oi]|pretirocinio`],
  ['person', 'internship', String.raw`\w*praktikan?t(?:in)?|stagiaire|stagista|werkstudent(?:in)?|working student|tirocinante|volontar(?:in)?`],
  ['people', 'internship', String.raw`\w*praktikant(?:en|innen)|stagiaires|stagist[ei]|werkstudenten|working students|tirocinanti`],
  ['german', 'internship', String.raw`\w*praktik(?:a|um|umsstellen?|umspl\w*|antenstellen?)|volontariate?|werkstudenten(?:tatig|stell|job)\w*`],
  ['english', 'internship', 'internships?|interns'],
  ['latin', 'internship', String.raw`stages?|tirocinio?`],
  ['intern', 'internship', 'intern(?:noun|word)'],
  ['schooling', 'apprenticeship', String.raw`(?:berufs|grund)?ausbildung|ausbildungsplatz(?:en?)?|formation|formazione`],
];
const FAMILIES = TRAINING_WORDS.map(([family, kind, pattern]) => ({ family, kind, re: new RegExp(`^(?:${pattern})$`) }));
const TRAINING_WORD_RE = new RegExp(String.raw`\b(?:${TRAINING_WORDS.map(([, , pattern]) => pattern).join('|')})\b`, 'g');

const DIPLOMA_RE = /\b(?:efz|eba|fz|afc|cfp|cfc|afp)\b/;
const ORIENTATION_STAGE_RE = /^(?:d )?(?:orientation|decouverte|observation|orientamento|osservazione)\b/;

/** A job title in the languages of the site, by how such nouns end. */
const ROLE_WORD = String.raw`(?!(?:sommer|summer|winter|center|customer|consumer|power|computer|server|career|peer|cyber|paper|master|transfer|dauer|unter|uber|weiter|\w*(?:ischer|licher|iger|ierter|ember|tober))\b)`
  + String.raw`(?:\w{2,}(?:er|eur|euse|teur|trice|ist|ista|yst|ician|ant|tor|sor|tore|assistent|disponent|referent|dozent|agent|loge|mann|frau|kraft|person|leute|hilfe|leitung|vertretung|assistenz|angestellter?|beauftragter?|verantwortlicher?|mitarbeitender?)(?:in|innen|en|n|s)?`
  + String.raw`|koch|kochin|arzt|arztin|nurse|\w*lead|head|chef|cheffe|capo|maitre|responsable|responsabile|referente|tutor|stv)`;
const ROLE_RE = new RegExp(String.raw`\b${ROLE_WORD}\b`);

/** Words that open an offer: "2 Praktikanten", "Place d'apprentissage", "Deine Lehrstelle", "Sommer 2027". */
const OPENING_RE = new RegExp(String.raw`^(?:(?:[\d ]+|eine?[nr]?|une?|uno?|ou|deux|zwei|drei|des|deine?|jetzt|unsere?|offre|place|places|poste|posto|posti|di|d|de|e|title|kv|hr|it|hms|wms|bms|ab|sommer|start|vor|aka)(?: |$))*$`);
/** The offer continues over the training word: "Koch in Zusatzlehre als ...", "Psychologe im Praktikum". */
const HOLDS_ROLE_RE = /(?:^| )(?:als|as|comme|come|im|in|en|in ausbildung)$/;
/** The training word belongs to somebody else's job: "Betreuung von", "Verantwortung für", "encadrement des". */
const HOLDS_OBJECT_RE = /(?:^| )(?:mit|fur|von|vom|der|den|des|du|de l|aux?|avec|for|of|with|gli|degli|dei|nach|apres|dopo)(?: (?:der|die|den|das|deiner|unserer?|the|our|les?|la|un|ton|votre))?$/;
const QUALIFIER_RE = /(?:^| )(?:(?!\w*verantwort)\w+(?:isch|lich)(?:e|er|en|es)|spontanbewerbung(?:en)?|candidatur\w+(?: spontan\w+)?(?: pour)?)$/;
const LATIN_OFFER_RE = /(?:^| )(?:(?:places?|postes?|offres?|post[oi]|contrat|ans|mois) (?:de|d|di)|(?:pour|per)(?: un[eo]?)?|\w+ischer|second[oe]|candidatur\w+(?: spontan\w+)?|deux|un[eo]?)$/;

/** What follows turns the trainee into the subject: "Internship Coordinator", "Lernenden Betreuung", "Lehrlinge begleiten". */
const STAFF = '(?:coordinator|recruiter|manager|trainer|lead|leader|officer|specialist|advis[eo]r|supervisor|mentor|director|administrator|instructor|teacher)';
const SUBJECT_AFTER_RE = new RegExp(String.raw`^(?:(?:program(?:me)?s?|proposition|training) )?${STAFF}\b|^(?:and |amp )?vocational\b`);
const PEOPLE_AS_OBJECT_RE = /en (?:betreu|verantwort|ausbild|begleit|coach|koordin|unterstutz|forder|administr|wesen)|e (?:betreuen|begleiten|ausbilden|unterstutzen|fordern)\b/;
const TEACHER_RE = /\b\w*(?:lehrperson|lehrkraft|lehrer|dozent|professor|berufsbildner|ausbildn?er|formateur|formatrice|formatore)(?:in|innen|en|s)?\b/;
const STAFF_BEFORE_RE = new RegExp(String.raw`\b${STAFF}$`);

/** Not a placement at all: learning, teaching and the English "stage". */
const OTHER_SENSE = {
  apprentissage: /^(?:automatique|profond|machine|statistique|supervise|par (?:renforcement|transfert|imitation)|en ligne|des langues|de langues|tout au long|et (?:le )?developpement)/,
  lernende: /^organisation/,
  // At the federal railways a "Stage" is a temporary post for trained staff: "Stage Teamleiter:in", "Stage 18 Monate".
  stage: /^(?:(?:manager|coordinator|technician|hand|design\w*|gate|crew|director|engineer|lighting|operator)\b|als |(?:de )?18 ?(?:monate|mois|mesi)|capo |specialista |responsabile |\w*(?:leiter|spezialist|berater) )/,
};

/** A German title: small words, German word parts, trades that no other language shares. */
const GERMAN_WORD_RE = /(?:^| )(?:und|fur|mit|bei|von|zur|zum|der|die|das|koch|kochin|arzt|arztin|\w*(?:mitarbeit|berat|bearbeit|leit|verkauf|dienst|buchhalt|einkauf|betreu|fach|kauf|pruf|pfleg|planung|verwalt|vertret|ung|keit|schaft|entwickl|monteur|meister|schreiner|gartner|fahrer|maler|kellner|helfer|lehrer|teamlead)\w*|\w{3,}(?:iker|wart)(?:in)?)(?= |$)/;

/**
 * "intern" is two words. English: the trainee ("Junior controller intern").
 * German: in-house, for staff who apply from within ("Sachbearbeiter (m/w)
 * intern"), or the medical specialty. The language of the title decides.
 */
function isInternTrainee({ word, before, after, first, german }) {
  if (/^(?:und|oder|bzw|extern|onkolog|medizin)/.test(after)) return false;
  if (!before) return first || !german || (word === 'internnoun' && after !== '');
  if (/medecine$/.test(before)) return false;
  return !GERMAN_WORD_RE.test(before);
}

/** Trades learnt with a federal certificate (EFZ/EBA), for the titles that leave the certificate out. */
const APPRENTICE_TRADE_RE = /\b(?:detailhandel\w*|koch|kochin|(?:industrie)?kauf(?:mann|frau)|mpa|fage|fabe|polydesigner\w*|logistiker\w*|recyclist\w*|wohntextilgestalter\w*|\w*(?:mechan|elektron|informat|mediamat)iker(?:in)?|(?:maschinen und )?anlagenfu\w*|technischen systemplaner|digitales business|fachkraft fu\w*|(?:fachfrau|fachmann|fachperson) (?:gesundheit|betreuung|hotellerie|betriebsunterhalt|reinigungstechnik|textilpflege))\b/;
/** Schools after the apprenticeship: "Ausbildung dipl. Pflegefachperson HF" is a student, not an apprentice. */
const HIGHER_SCHOOL_RE = /\b(?:hf|fh|nds|dipl\w*|eidg\w*|fachausweis|studi\w*|bachelor|master)\b/;

/** "Ausbildung als Koch EFZ", "Koch EFZ in Ausbildung", "Logistiker EBA (Ausbildung)": an apprenticeship. */
function isApprenticeSchooling({ before, after, diploma, text, teacher }) {
  if (teacher || HIGHER_SCHOOL_RE.test(text) || !(diploma || APPRENTICE_TRADE_RE.test(text))) return false;
  if (/^(?:und|von|der|fur|continue|et|des|professionnelle|professionale)\b/.test(after)) return false;
  return OPENING_RE.test(before) || /(?:^| )(?:in|en|\d jahrige|berufliche)$/.test(before);
}

/** Is the training word at this place the role on offer? */
function isOffered(context) {
  const { family, word, before, after, first, diploma, roleEarlier, teacher } = context;
  if (family === 'schooling') return isApprenticeSchooling(context);
  if (family === 'intern') return isInternTrainee(context) && !SUBJECT_AFTER_RE.test(after);
  if (SUBJECT_AFTER_RE.test(after) && family !== 'german') return false;
  if (OTHER_SENSE[word]?.test(`${after} `)) return false;
  const opens = OPENING_RE.test(before);
  const holdsRole = HOLDS_ROLE_RE.test(before);
  if (!opens && !holdsRole && HOLDS_OBJECT_RE.test(before)) return family === 'latin' && LATIN_OFFER_RE.test(before) && !ROLE_RE.test(before);
  if (family === 'place' || family === 'person') return true;
  if (teacher) return false;
  switch (family) {
    case 'people':
      if (PEOPLE_AS_OBJECT_RE.test(`${word} ${after}`)) return false;
      if (opens) return first || diploma || !roleEarlier;
      return QUALIFIER_RE.test(before) || (/\w{4,}s$/.test(before) && word.endsWith('s')) || (diploma && DIPLOMA_RE.test(before.split(' ').pop()));
    case 'teaching':
      return diploma || /^(?:als|zum|zur)\b/.test(after);
    case 'german':
      return opens || holdsRole || diploma || !ROLE_RE.test(before);
    case 'english':
      // "Specialist - Apprentices & Interns", "Recruiter Apprenticeship Program".
      if (word.endsWith('s') && roleEarlier) return false;
      return opens || !(STAFF_BEFORE_RE.test(before) && (word.endsWith('s') || /^(?:program|scheme)/.test(after)));
    default:
      return opens || holdsRole || diploma || LATIN_OFFER_RE.test(before);
  }
}

/** Gender marks belong to the word before them: "Lernende/r" -> "lernender", "Praktikant:in" -> "praktikant". */
const GENDER_TAG_RE = /[([]\s*(?:[mwfhdxiagn]|div|gn|all[ei]?|tous|tutti)\.?(?:\s*[/|,.*\s]\s*(?:[mwfhdxiagn]|div|gn|all)\.?)*\s*[)\]]/g;
const MARK = String.raw`\s?[:*/·•._-]{1,2}\s?|\(-?`;
const GENDER_MARKS = [
  [new RegExp(String.raw`(praktikan?t|werkstudent|stagist|apprendist)(?:en)?(?:${MARK})(?:in|innen)\b\)?`, 'g'), '$1'],
  [new RegExp(String.raw`(\w+?)s?(?:${MARK})(?:e|ne|ere|iere|te)?[.·•-]?s\b\)?`, 'g'), '$1s'],
  [new RegExp(String.raw`(\w{2,}?)r?(?:${MARK})r\b\)?`, 'g'), '$1r'],
  [new RegExp(String.raw`(\w{3,})(?:${MARK})n\b\)?`, 'g'), '$1n'],
  [new RegExp(String.raw`(\w)(?:[:*/·•._-]{1,2}|\(-?)(?:in|innen|e|ne|ere|iere|euse|rice|trice|ve|a|o|mann|frau)\b\)?`, 'g'), '$1'],
];

/** The title cut where a new thought starts: brackets, commas, dashes, colons, " / ". */
function titleSegments(title) {
  let text = String(title ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u200b]/g, '')
    .replace(/<[^>]+>/g, ' ')
    // Capital letter: the English noun. Small letter: maybe the German adjective.
    .replace(/\b(?:Intern|INTERN)\b/g, 'internnoun')
    .replace(/\bintern\b/g, 'internword')
    .toLowerCase()
    .replace(GENDER_TAG_RE, ' ')
    .replace(/_/g, ' ');
  for (const [mark, replacement] of GENDER_MARKS) text = text.replace(mark, replacement);
  return text
    .split(/[()[\]{}|,;:!?"“”„«»•–—]|\s[-/]|[-/]\s(?!und |oder |et |ou |e |o )/)
    .map(normalizeTrainingTitle)
    .filter(Boolean);
}

/**
 * @param {string | null | undefined} title Original job title.
 * @returns {TrainingKind | null}
 */
export function classifyTrainingRole(title) {
  const segments = titleSegments(title);
  const text = segments.join(' ');
  const diploma = DIPLOMA_RE.test(text);
  const german = GERMAN_WORD_RE.test(text);
  const teacher = TEACHER_RE.test(text);
  let offered = null;
  segments.forEach((segment, index) => {
    for (const match of segment.matchAll(TRAINING_WORD_RE)) {
      const { family, kind } = FAMILIES.find(({ re }) => re.test(match[0])) ?? {};
      if (!family) continue;
      const context = {
        family,
        word: match[0],
        before: segment.slice(0, match.index).trim(),
        after: segment.slice(match.index + match[0].length).trim(),
        first: index === 0,
        text,
        diploma,
        german,
        teacher,
        roleEarlier: segments.slice(0, index).some((earlier) => ROLE_RE.test(earlier)),
      };
      if (!isOffered(context)) continue;
      if (kind === 'orientation' || (family === 'latin' && ORIENTATION_STAGE_RE.test(context.after))) {
        offered = 'orientation';
        return;
      }
      // The first word names the role: "Stagiaire 3+1 ... Support Apprentissage".
      // In Ticino a "tirocinio" that leads to an AFC/CFP is the apprenticeship itself.
      offered ??= /^tirocini/.test(match[0]) && /\b(?:afc|cfp)\b/.test(text) ? 'apprenticeship' : kind;
    }
  });
  return offered;
}

/** The title the employer wrote; archived records may only keep translations. */
export function originalJobTitle(job) {
  const translated = job?.titleByLocale ?? {};
  return job?.title || translated.de || translated.fr || translated.it || translated.en || '';
}

const trainingJobs = new WeakMap();

/** Same answer as {@link classifyTrainingRole}, remembered per job record. */
export function isTrainingJob(job) {
  if (!job || typeof job !== 'object') return false;
  if (!trainingJobs.has(job)) trainingJobs.set(job, classifyTrainingRole(originalJobTitle(job)) !== null);
  return trainingJobs.get(job);
}

/**
 * The jobs an average or a range of salaries should count: a trainee's pay
 * would pull it down to a figure no employee gets. A group made only of
 * training roles keeps them, because there the figure is about trainees.
 *
 * @template T
 * @param {ReadonlyArray<T>} jobs
 * @returns {ReadonlyArray<T>}
 */
export function withoutTrainingRoles(jobs) {
  const employees = jobs.filter((job) => !isTrainingJob(job));
  return employees.length > 0 ? employees : jobs;
}

/**
 * Annual gross band for a training role whose profession or tier the title
 * does not name. tests/training-pay.test.ts recomputes both from the tables of
 * training-pay.mjs, so they cannot drift.
 */
export const TRAINING_FALLBACK_BAND = Object.freeze({
  apprenticeship: Object.freeze({ min: 9000, max: 16500 }),
  orientation: Object.freeze({ min: 9000, max: 16500 }),
  internship: Object.freeze({ min: 34500, max: 54000 }),
});
