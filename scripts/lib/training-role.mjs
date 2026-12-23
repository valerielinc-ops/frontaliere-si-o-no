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

const APPRENTICESHIP_RE = new RegExp([
  String.raw`\blehrstellen?\b`,
  String.raw`\b(?:berufs|zusatz|zweit|bank|vor|it )lehre\b`,
  String.raw`^(?:\d{4} )?lehre\b`,
  String.raw`\blehre (?:als|zum|zur|im)\b`,
  String.raw`\b(?:lernende|auszubildende)[rn]?\b`,
  String.raw`\blehrlinge?\b`,
  String.raw`\bapprenti(?:e|s|es)?\b`,
  String.raw`\bapprentissages?\b`,
  String.raw`\bapprentice(?:s|ship|ships)?\b`,
  String.raw`\bapprendist(?:a|i|e|o|ato|ati)\b`,
  // In Ticino "tirocinio" is the apprenticeship itself when it leads to an AFC/CFP.
  String.raw`\btirocini\w*\b(?=.*\b(?:afc|cfp)\b)`,
].join('|'));

const INTERNSHIP_RE = new RegExp([
  String.raw`\b\w*praktik(?:um|a|ant|antin|anten|antinnen|antenstellen?|umsstellen?|umsplatz\w*)\b`,
  String.raw`\bstages?\b`,
  String.raw`\bstagiaires?\b`,
  String.raw`\bstagist[aei]\b`,
  String.raw`\binterns?\b`,
  String.raw`\binternships?\b`,
  String.raw`\bwerkstudent\w*`,
  String.raw`\bworking students?\b`,
  String.raw`\btirocin(?:io|i|ante|anti)\b`,
].join('|'));

const ORIENTATION_RE = /\b\w*schnupper\w*|\bberufswahlprakti\w*|\bstages? (?:d )?(?:orientation|decouverte|observation|orientamento|osservazione)\b|\bjob shadow/;

/** The title opens with the training role: "Lernende/r ...", "2 Stagiaires ...", "KV-Praktikant/in ...". */
const OPENS_WITH_ROLE_RE = new RegExp(String.raw`^(?:(?:\d+|eine?|une?|un e|un o una|deux|deine|posto d|places? d|kv|hr|it|hms|wms|title) )*(?:${[
  String.raw`lehrstellen?`, String.raw`\w*lehre`, String.raw`(?:lernende|auszubildende)[rn]?`, String.raw`lehrlinge?`,
  String.raw`apprenti(?:e|s|es)?`, String.raw`apprentissages?`, String.raw`apprentice(?:s|ship|ships)?`, String.raw`apprendist\w+`,
  String.raw`\w*praktik(?:um|a|ant|antin|anten|antinnen)`, String.raw`stages?`, String.raw`stagiaires?`, String.raw`stagist[aei]`,
  String.raw`interns?`, String.raw`internships?`, String.raw`werkstudent\w*`, String.raw`working students?`, String.raw`tirocin\w+`,
].join('|')})\b`);

const EN_TRAINEES = '(?:apprenticeships?|apprentices?|internships?|interns?|trainees?)';
const EN_COORDINATOR = '(?:coordinator|recruiter|manager|trainer|lead|leader|officer|specialist|advis[eo]r|supervisor|mentor|director|administrator|instructor|teacher|partner)';
const FR_TRAINEES = String.raw`(?:apprentissages?|apprenti(?:e|s|es)?|stages?|stagiaires?)\b`;

// The training word is the subject somebody else works on, even when it comes
// first: "Apprenticeship Trainer", "Lernendenbetreuung", "Stage Manager".
const TRAINING_AS_SUBJECT_RE = new RegExp([
  String.raw`\b(?:lernenden?|auszubildenden?|lehrlings?|praktikanten|praktikums) ?(?:betreu|verantwort|ausbild|begleit|coach|koordin|wesen)`,
  String.raw`\b(?:internships?|interns|apprentices?|apprenticeships?|trainees|stagiaires|apprentis) (?:program(?:me)?s? |proposition |training )?${EN_COORDINATOR}\b`,
].join('|'));

/** "Fachperson Betreuung" is a trade with its own diploma, not somebody who looks after trainees. */
const CARE_TRADE_RE = /\bfach(?:person|frau|mann)(?: (?:fach)?(?:person|frau|mann))* betreuung\b/g;

// Employees who look after trainees, and people who already finished training.
const TRAINER_RE = new RegExp([
  String.raw`\b(?:betreuung|ausbildung|begleitung|verantwortung)\b.{0,12}\b(?:lernende|auszubildende|lehrling|praktikant)`,
  String.raw`\b(?:mit|fur|und|von) (?:\w+ )?(?:lernende|auszubildende|lehrling)`,
  String.raw`\b(?:trainer|coach|mentor|referent|(?:team)?leiter|(?:team)?leitung|chef)(?:in| in)? (?:\w+ )?(?:lernende|auszubildende|lehrling|praktik(?:a|um|ant))`,
  String.raw`\b(?:lehrperson|lehrkraft|dozent\w*|professor\w*|ausbild(?:er|ner)\w*|berufsbildner\w*|formateur|formatrice|formatore|koordinator\w*|projektkoordinator\w*|hilfsassist\w*)\b`,
  String.raw`\bwissenschaftlich\w*\b(?!.*praktik)`,
  String.raw`\b(?:responsable|responsabile|verantwortliche?r?)\b.{0,20}\b(?:apprenti|apprendist|stagi|lernende|auszubildende|praktik)`,
  // "Head of Apprenticeship Program", "Program Manager Apprenticeships": of/for or the plural. "Project Coordinator (Internship)" is the intern.
  String.raw`\bhead (?:of )?(?:\w+ ){0,2}${EN_TRAINEES}\b`,
  String.raw`\b${EN_COORDINATOR} (?:of|for) (?:the |our )?(?:\w+ )?${EN_TRAINEES}\b`,
  String.raw`\b${EN_COORDINATOR} (?:\w+ )?(?:apprenticeships|apprentices|internships|interns|trainees)\b`,
  String.raw`\bprogram(?:me)? ${EN_COORDINATOR} apprenticeship\b`,
  String.raw`\b(?:coordinat|coordonnat)(?:eur|rice|ion)(?: trice| rice)? (?:des? |du |d |de l )?${FR_TRAINEES}`,
  String.raw`\b(?:chef(?:fe)?(?: fe)?|gestionnaire|charge(?: e|e)?|responsable|maitre(?:sse)?(?: sse)?|referent(?: e|e)?|tuteur|tutrice) (?:des? |du |d |de l )${FR_TRAINEES}`,
  String.raw`\b(?:encadrement(?: des| d| de l)?|(?:surveillance|suivi|formation) (?:des|d|de l)) (?:apprenti|stagiaire)`,
  String.raw`\b(?:referente|coordinat(?:ore|rice)|tutor|formator[ei]) (?:\w+ ){0,3}(?:apprendist|stagist|stage|tirocin)`,
  String.raw`\b(?:nach|mit|abgeschlossene\w*) (?:der |deiner |abgeschlossener )?(?:berufs)?lehre\b`,
  String.raw`\b(?:apres|dopo) (?:un |l |ton |votre |il |lo )?(?:apprentissage|apprendistato|stage)\b`,
  String.raw`\bdiplomes? (?:de l |d |en )apprentissage\b`,
].join('|'));

const NOT_TRAINING_RE = new RegExp([
  // "Apprentissage" and "apprenticeship" as a field: machine learning, courses, training policy.
  String.raw`\bapprentissage (?:automatique|profond|machine|statistique|supervise|par (?:renforcement|transfert|imitation)|en ligne|des langues|de langues|tout au long|et (?:le )?developpement)`,
  String.raw`\b(?:plateformes?|technologies?|experiences?|solutions?|outils?|algorithmes?|modeles?) d apprentissage\b`,
  String.raw`\bapprenticeship (?:and |amp )?vocational\b`,
  String.raw`\blernende organisation`,
  // English and technical "stage", which is not a placement.
  String.raw`\b(?:early|late|mid|multi|on|back|main|gate|single|two|three|clinical|your|the|our|growth|final|next) stages?\b`,
  String.raw`\bstage (?:manager|coordinator|technician|hand|design\w*|gate|crew|director|engineer|lighting|operator)\b`,
  // At the federal railways a "Stage" is a temporary post for trained staff: "Stage Teamleiter:in", "Stage 18 Monate".
  String.raw`\bstage (?:als|(?:de )?18 ?(?:monate|mois|mesi)|\w+ in|capo|specialista|responsabile|(?!assistant|junior)(?:\w+ ){1,3}manager)\b`,
  // German "intern" = in-house: "Buchhalter/in (intern)", "Mitarbeiter Verkauf intern", "intern/extern".
  String.raw`\b\w+(?:er|ent|ant|ist|or|eur) in intern\b`,
  String.raw`\w*(?:mitarbeiter|berater|techniker|bearbeiter|spezialist|leiter|leitung|verkauf|verkaufer|dienst|logistiker|revisor|buchhalter|buchhaltung|entwickler|disponent|planer|monteur|mechaniker|mechatroniker|einkaufer|einkauf|betreuer|ingenieur|informatiker|elektriker|fachmann|fachfrau|fachkraft|fachperson|kaufmann|kauffrau|prufer|sekretar|verwalter|jurist|architekt|redaktor|schreiber|zeichner|fahrer|magaziner|lagerist|treuhander|pfleger|hauswart|projektmanager)\w*(?: in)?(?: \w+)? intern\b`,
  String.raw`\bintern (?:und |oder |bzw )?(?:extern|onkolog|medizin)`,
  String.raw`\bmedecine intern\b`,
].join('|'));

/** The in-house sense again, where the role is not a German compound: "Controller (intern)". */
const PARENTHESISED_INTERN_RE = /\w[^(]*\(\s*intern\s*\)/i;

/**
 * @typedef {'apprenticeship' | 'internship' | 'orientation'} TrainingKind
 * @param {string | null | undefined} title Original job title.
 * @returns {TrainingKind | null}
 */
export function classifyTrainingRole(title) {
  const text = normalizeTrainingTitle(title);
  if (!text || NOT_TRAINING_RE.test(text) || PARENTHESISED_INTERN_RE.test(title)) return null;
  if (ORIENTATION_RE.test(text)) return 'orientation';
  if (OPENS_WITH_ROLE_RE.test(text) ? TRAINING_AS_SUBJECT_RE.exec(text)?.index === 0 : TRAINING_AS_SUBJECT_RE.test(text) || TRAINER_RE.test(text.replace(CARE_TRADE_RE, ''))) return null;
  const apprenticeship = text.search(APPRENTICESHIP_RE);
  const internship = text.search(INTERNSHIP_RE);
  if (apprenticeship === -1 && internship === -1) return null;
  if (internship === -1) return 'apprenticeship';
  if (apprenticeship === -1) return 'internship';
  // "Stagiaire 3+1 ... Support Apprentissage": the first word names the role.
  // Same word for both: "Tirocinio ... AFC" matched the stricter apprenticeship rule.
  return apprenticeship <= internship ? 'apprenticeship' : 'internship';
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
