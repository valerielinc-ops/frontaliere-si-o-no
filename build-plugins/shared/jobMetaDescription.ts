import { cleanRole, fittingRole, META_DESCRIPTION_MAX_CHARS, META_DESCRIPTION_MIN_CHARS, clampMetaDescription, shortEmployerName } from './titleSuffix';
import { decodeHtmlText } from '../../packages/articles/engine/shared/htmlEntities';
import { SALARY_ESTIMATE_SUFFIX } from './salaryEstimateSuffix';

type JobLocale = 'it' | 'en' | 'de' | 'fr';

const EMPLOYER_WORD: Record<JobLocale, string> = { it: 'presso', en: 'at', de: 'bei', fr: 'chez' };
const PLACE_WORD: Record<JobLocale, string> = { it: 'a', en: 'in', de: 'in', fr: 'à' };
const SALARY_WORD: Record<JobLocale, string> = { it: 'Salario', en: 'Salary', de: 'Gehalt', fr: 'Salaire' };
const APPLY: Record<JobLocale, string> = {
 it: 'Candidati ora su Frontaliere Ticino.',
 en: 'Apply now on Frontaliere Ticino.',
 de: 'Jetzt auf Frontaliere Ticino bewerben.',
 fr: 'Postulez sur Frontaliere Ticino.',
};
/**
 * True of every listing. At most 30 characters each: with the space that joins
 * it, none can jump over the 120-150 window.
 */
const CLOSING_SENTENCES: Record<JobLocale, readonly string[]> = {
 it: ['Leggi mansioni e requisiti.', 'Nuovi annunci ogni giorno.', 'Offerte in tutta la Svizzera.'],
 en: ['Read duties and requirements.', 'New listings every day.', 'Jobs all over Switzerland.'],
 de: ['Aufgaben und Anforderungen.', 'Täglich neue Inserate.', 'Stellen in der ganzen Schweiz.'],
 fr: ['Missions et profil recherché.', 'Nouvelles offres chaque jour.', 'Emplois dans toute la Suisse.'],
};

/** Longest opening that leaves room for a sentence about the job after it. */
const INTRO_MAX_CHARS = 110;

/**
 * «Role presso Company a City». When that is longer than `maxChars` the legal
 * form of the employer goes first, then the end of the role, then the employer.
 * The short wording ends on a word, never on an ellipsis.
 */
export function jobMetaIntro({ locale, title, company, place, joiner, maxChars }: {
 locale: string;
 title: string;
 company: string;
 /** With its preposition: « a Lugano (Ticino)», or ''. */
 place: string;
 /** Between role and employer: « presso », « — ». */
 joiner: string;
 maxChars: number;
}): string {
 const role = cleanRole(title);
 if (!role) return `${company.trim() || title.trim()}${place}`.slice(0, maxChars);
 const withEmployer = (name: string): string => `${name ? `${joiner}${name}` : ''}${place}`;
 const whole = `${role}${withEmployer(company.trim())}`;
 if (whole.length <= maxChars) return whole;
 for (const tail of [withEmployer(shortEmployerName(company)), place, '']) {
  const name = fittingRole(role, locale, (candidate) => candidate.length + tail.length <= maxChars);
  if (name) return `${name}${tail}`;
 }
 return role.slice(0, maxChars);
}

/**
 * The sentences at the start of `text` that fit, whole. A full stop after a
 * short word («ca.», «Dipl.») does not end a sentence.
 */
function openingSentences(text: string, maxChars: number): string {
 if (!text) return '';
 const whole = /[.!?…]$/.test(text) ? text : `${text}.`;
 if (whole.length <= maxChars) return whole;
 let end = 0;
 for (const match of text.slice(0, maxChars).matchAll(/[\p{L}\p{N})»"”]{5,}[.!?](?=\s+[\p{Lu}\p{N}«"“])/gu)) {
  end = match.index + match[0].length;
 }
 return text.slice(0, end);
}

/**
 * Compose the meta description for an active job page, 120-150 characters made
 * of whole sentences: opening with role, employer and town, the fact that sets
 * the job apart from its twins, pay, first sentences of the listing, call to
 * action. What does not fit is left out, never cut.
 *
 * Every source fragment is decoded EXACTLY ONCE. `title`, `company`, `location`
 * and `cleanDescription` are source text and are decoded here;
 * `decodedDescription` is text the caller already decoded (the job emitter's
 * `cleanMetaDescription` decodes, then strips markdown and emoji) and is never
 * decoded again. Decoding the assembled string instead decoded that description
 * a second time: a source `&amp;eacute;` — the literal text "&eacute;" —
 * reached the SERP as "é" (tests/html-entity-publication-boundaries.test.ts).
 */
export function buildJobMetaDescription(input: {
 locale: JobLocale;
 title: string;
 company: string;
 location: string;
 /** What the <title> adds to tell this job from its twins: «80%», «12 dic 2026». */
 distinction?: string;
 cleanDescription?: string;
 decodedDescription?: string;
 salaryMin?: unknown;
 salaryMax?: unknown;
 currency?: string;
 /** 'estimated' when the pipeline computed the pay: the sentence says so. */
 salarySource?: string | null;
}): string {
 const { locale } = input;
 const location = decodeHtmlText(String(input.location || '')).trim();
 const intro = jobMetaIntro({
  locale,
  title: decodeHtmlText(String(input.title || '')),
  company: decodeHtmlText(String(input.company || '')),
  place: location ? ` ${PLACE_WORD[locale]} ${location}` : '',
  joiner: ` ${EMPLOYER_WORD[locale]} `,
  maxChars: INTRO_MAX_CHARS,
 });
 const distinction = String(input.distinction || '').split(' · ').filter((fact) => !intro.includes(fact)).join(' · ');
 const salaryMin = Number(input.salaryMin);
 const salaryMax = Number(input.salaryMax);
 const amount = (value: number): string => Math.round(value).toLocaleString('de-CH');
 const pay = Number.isFinite(salaryMin) && salaryMin > 0
  ? `${String(input.currency || 'CHF')} ${amount(salaryMin)}${Number.isFinite(salaryMax) && salaryMax > salaryMin ? `-${amount(salaryMax)}` : ''}`
  : '';
 const estimate = input.salarySource === 'estimated' ? ` ${SALARY_ESTIMATE_SUFFIX[locale]}` : '';
 const body = (input.decodedDescription !== undefined
  ? String(input.decodedDescription)
  : decodeHtmlText(String(input.cleanDescription || ''))).replace(/\s+/g, ' ').trim();

 let description = `${intro}${distinction ? ` · ${distinction}` : ''}.`;
 const room = (): number => META_DESCRIPTION_MAX_CHARS - description.length - 1;
 const add = (sentence: string): void => {
  if (sentence && sentence.length <= room()) description += ` ${sentence}`;
 };
 if (pay) {
  const labelled = `${SALARY_WORD[locale]}: ${pay}${estimate}.`;
  // An estimate without room for the label keeps the pay and says it is one.
  add(estimate && labelled.length > room() ? `${pay}${estimate}.` : labelled);
 }
 add(openingSentences(body, room()));
 add(APPLY[locale]);
 for (const sentence of CLOSING_SENTENCES[locale]) {
  if (description.length >= META_DESCRIPTION_MIN_CHARS) break;
  add(sentence);
 }
 return clampMetaDescription(description, undefined, locale);
}
