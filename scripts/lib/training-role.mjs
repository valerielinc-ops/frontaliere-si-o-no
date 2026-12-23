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
  String.raw`\blernende[rn]?\b`,
  String.raw`\blehrlinge?\b`,
  String.raw`\bapprenti(?:e|s|es)?\b`,
  String.raw`\bapprentissages?\b`,
  String.raw`\bapprentice(?:s|ship|ships)?\b`,
  String.raw`\bapprendist(?:a|i|e|ato|ati)\b`,
  // In Ticino "tirocinio" is the apprenticeship itself when it leads to an AFC/CFP.
  String.raw`\btirocini\w*\b(?=.*\b(?:afc|cfp)\b)`,
].join('|'));

const INTERNSHIP_RE = new RegExp([
  String.raw`\b\w*praktik(?:um|a|ant|antin|anten|antinnen|umsstellen?|umsplatz)\b`,
  String.raw`\bstages?\b`,
  String.raw`\bstagiaires?\b`,
  String.raw`\bstagist[aei]\b`,
  String.raw`\binterns?\b`,
  String.raw`\binternships?\b`,
  String.raw`\bwerkstudent\w*`,
  String.raw`\bworking students?\b`,
  String.raw`\btirocin(?:io|i|ante|anti)\b`,
].join('|'));

const ORIENTATION_RE = /\bschnupper\w*|\bstages? (?:d )?(?:orientation|decouverte|observation|orientamento|osservazione)\b|\bjob shadow/;

// Employees who look after trainees, and people who already finished training.
const TRAINER_RE = new RegExp([
  String.raw`\b(?:lernenden?|lehrlings?|praktikanten|praktikums) ?(?:betreu|verantwort|ausbild|begleit|coach|koordin|wesen)`,
  String.raw`\b(?:betreuung|ausbildung|begleitung|verantwortung)\b.{0,12}\b(?:lernende|lehrling|praktikant)`,
  String.raw`\b(?:mit|fur|und|von) (?:\w+ )?(?:lernende|lehrling)`,
  String.raw`\b(?:lehrperson|lehrkraft|dozent\w*|professor\w*|ausbild(?:er|ner)\w*|berufsbildner\w*|formateur|formatrice|formatore|koordinator\w*|projektkoordinator\w*|wissenschaftlich\w*)\b`,
  String.raw`\b(?:internships?|interns?|apprentices?|apprenticeships?|stagiaires|apprentis|stage) (?:\w+ )?(?:coordinator|recruiter|manager)\b`,
  String.raw`\b(?:responsable|responsabile|verantwortliche?r?)\b.{0,20}\b(?:apprenti|apprendist|stagi|lernende|praktik)`,
  String.raw`\b(?:nach|mit|abgeschlossene\w*) (?:der |deiner |abgeschlossener )?(?:berufs)?lehre\b`,
  String.raw`\b(?:apres|dopo) (?:un |l |ton |votre |il |lo )?(?:apprentissage|apprendistato|stage)\b`,
].join('|'));

const NOT_TRAINING_RE = new RegExp([
  String.raw`\bapprentissage (?:automatique|profond|machine|en ligne|des langues|tout au long)`,
  // English and technical "stage", which is not a placement.
  String.raw`\b(?:early|late|mid|multi|on|back|main|gate|single|two|three|clinical) stage\b`,
  String.raw`\bstage (?:manager|technician|hand|design\w*|gate|crew|director|engineer|lighting|operator)\b`,
  // German "intern" = in-house.
  String.raw`\w*(?:mitarbeiter|berater|techniker|bearbeiter|spezialist|leiter|verkauf|dienst|logistiker|revisor)\w*(?: in)?(?: \w+)? intern\b`,
].join('|'));

/**
 * @typedef {'apprenticeship' | 'internship' | 'orientation'} TrainingKind
 * @param {string | null | undefined} title Original job title.
 * @returns {TrainingKind | null}
 */
export function classifyTrainingRole(title) {
  const text = normalizeTrainingTitle(title);
  if (!text || TRAINER_RE.test(text) || NOT_TRAINING_RE.test(text)) return null;
  if (ORIENTATION_RE.test(text)) return 'orientation';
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
  apprenticeship: Object.freeze({ min: 9000, max: 17900 }),
  orientation: Object.freeze({ min: 9000, max: 17900 }),
  internship: Object.freeze({ min: 34500, max: 54000 }),
});
