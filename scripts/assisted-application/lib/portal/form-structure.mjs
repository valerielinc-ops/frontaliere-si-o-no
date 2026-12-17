/**
 * The structure of the form page the runner is on, kept in the run's encrypted report (`evidence.formStructure`,
 * `run-*.json.enc`, 90 days) so the form bench (form-bench.mjs) can be fed with real forms.
 *
 * What is kept is what a form-bench case keeps: fields (kind, caption, required, section, context, `search`, options),
 * the buttons and the shape of the address, after `anonymizeSnapshot` and the `assertAnonymous` check. Never a value,
 * an answer or anything of the candidate: the employer, the role and the candidate's own words are struck out first,
 * and a page that still shows one of them afterwards is not kept (`{ skipped: reason }`, the reason alone).
 *
 * Diagnostics only: nothing here can stop an application, and nothing is written but a key of a report that exists.
 */
import { anonymizeSnapshot, assertAnonymous } from './form-bench.mjs';

export const FORM_STRUCTURE_LIMITS = Object.freeze({ maxFields: 150, maxOptions: 60, maxButtons: 40, maxBytes: 60 * 1024 });

const NAME_KEYS = ['name', 'fullName', 'firstName', 'lastName', 'givenName', 'familyName', 'applicantName'];
const WHOLE_KEYS = ['email', 'phone', 'mobile', 'dateOfBirth', 'linkedin', 'github', 'website'];

const text = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/gu, ' ').trim() : '');

/** The words and values the page's structure must not carry: the employer, the role, the candidate's name, e-mail, phone, street. */
export function redactTermsOf({ candidate = null, job = null } = {}) {
  const terms = new Set();
  const add = (value, { words = false } = {}) => {
    const whole = text(value);
    if (whole.length < 3) return;
    terms.add(whole);
    if (words) for (const word of whole.split(/[\s,;|/()]+/u)) if (word.length >= 3 && /^\p{L}[\p{L}'’.-]*$/u.test(word)) terms.add(word);
  };
  for (const source of [candidate?.identity, candidate?.profile]) {
    if (!source || typeof source !== 'object') continue;
    for (const key of NAME_KEYS) add(source[key], { words: true });
    for (const key of WHOLE_KEYS) add(source[key]);
    add(source.address?.street);
  }
  add(job?.company, { words: false });
  for (const word of text(job?.company).split(/[\s,;|/()]+/u)) if (word.length >= 5 && /^\p{L}+$/u.test(word)) terms.add(word);
  add(job?.title);
  return [...terms].sort((a, b) => b.length - a.length);
}

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * The anonymous structure of a page snapshot, within the limits, or the reason it is not kept.
 * @returns {{structure: object} | {skipped: string, problems?: number}}
 */
export function formStructureOf(snapshot, { candidate = null, job = null, limits = FORM_STRUCTURE_LIMITS } = {}) {
  const redact = redactTermsOf({ candidate, job });
  let structure;
  for (const maxOptions of [limits.maxOptions, 20, 0]) {
    structure = anonymizeSnapshot(snapshot, { id: 'runner-page', source: 'runner snapshot', redact, maxFields: limits.maxFields, maxOptions, maxButtons: limits.maxButtons });
    if (bytesOf(structure) <= limits.maxBytes) break;
    structure = null;
  }
  if (!structure) return { skipped: 'too_large' };
  const problems = assertAnonymous(structure, { redact });
  if (problems.length) return { skipped: 'not_anonymous', problems: problems.length };
  return { structure };
}

/**
 * Keeps the structure of the current page in the run's evidence. A page with nothing on it (a challenge, a blank frame)
 * leaves the last page's structure in place. Never throws.
 */
export function recordFormStructure(evidence, snapshot, ctx = {}) {
  try {
    if (!evidence || !snapshot) return;
    if (!(snapshot.fields || []).length && !(snapshot.buttons || []).length) return;
    const kept = formStructureOf(snapshot, { candidate: ctx?.candidate, job: ctx?.job });
    evidence.formStructure = kept.structure || { skipped: kept.skipped, ...(kept.problems ? { problems: kept.problems } : {}) };
  } catch {
    try { if (evidence) evidence.formStructure = { skipped: 'error' }; } catch { /* the evidence stands without it */ }
  }
}
