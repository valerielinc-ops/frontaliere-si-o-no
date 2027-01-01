/**
 * Questions whose answer is health, belief, criminal record, nationality or permit, or a number that identifies a
 * person or an account. Shared by the server and the browser: pure, no import, no lookbehind
 * (scripts/ci/check-client-lookbehind.mjs).
 */

/** Matched against the folded text (foldQuestion). */
export const SENSITIVE_CONTEXT = /\b(?:salute|gesundheit\w*|sante|health|disabil\w*|behinder\w*|handicap\w*|religi\w*|konfession\w*|ethni\w*|etni\w*|politic\w*|politisch\w*|gewerkschaft\w*|sindacat\w*|syndicat\w*|union membership|sexual\w*|sessual\w*|pregnan\w*|schwanger\w*|gravidanz\w*|grossesse|criminal\w*|vorstraf\w*|casellario|casier|condann\w*|verurteil\w*|permesso|work permit|bewilligung\w*|permis de travail|nazionalita|nationality|staatsangehorigkeit|nationalite|passaporto|passport|reisepass|passeport)\b/;
// In the words a form asks for them.
const IDENTITY_NUMBER = /\b(?:ahv\w*|avs|iban|codice fiscale|tax (?:id|number)|steuernummer|numero fiscal|social security|sozialversicherung\w*|carta d identita|identity card|ausweis\w*|carte d identite|geburtsdatum|data di nascita|date of birth|date de naissance)\b/;

const fold = (value) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The answer must not rest in the browser: the pages keep it in memory only, never in the local draft of what is
 * being written (services/textDrafts.ts).
 * @param {{question?:string, applicationQuestion?:string, context?:string, section?:string}} question
 */
export function asksForSensitiveData(question) {
  const folded = fold([question?.question, question?.applicationQuestion, question?.context, question?.section]
    .filter((value) => typeof value === 'string').join(' '));
  return SENSITIVE_CONTEXT.test(folded) || IDENTITY_NUMBER.test(folded);
}
