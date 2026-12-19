/**
 * The structure of the form pages the runner goes through, kept in the run's encrypted report (`run-*.json.enc`, 90 days)
 * so the form bench (form-bench.mjs, `from-report`) can be fed with real forms:
 *   - `evidence.formStructures`: every distinct page that has at least one field, in the order the runner saw them (a page
 *     seen again with the same signature replaces its entry); `evidence.formStructuresDropped` counts the pages left out
 *     because of FORM_STRUCTURE_LIMITS (each page once, however often it is seen again). A page the runner could not keep
 *     (`too_large`, `not_anonymous`) is not in the array and takes none of its places: `evidence.formStructuresSkipped`
 *     counts them by reason, once for each page that has no good entry;
 *   - `evidence.formStructure`: the LAST page with fields (kept for what already reads it);
 *   - `evidence.formStructureLastButtons`: the buttons of the last page seen that had buttons, without its fields (which one is the final button).
 * A page with buttons only (login, review, confirmation) never overwrites a page with fields, and a page that is not kept never
 * overwrites a structure that is: a `{ skipped }` marker is written only where there was nothing.
 *
 * What is kept is what a form-bench case keeps: fields (kind, caption, required, section, context, `search`, options),
 * the buttons and the shape of the address, after `anonymizeSnapshot` and the `assertAnonymous` check. Never a value,
 * an answer or anything of the candidate: the employer, the role and the candidate's own words are struck out first,
 * and a page that still shows one of them afterwards is not kept (`{ skipped: reason }`, the reason alone).
 *
 * Diagnostics only: nothing here can stop an application, and nothing is written but a key of a report that exists.
 */
import { createHash } from 'node:crypto';
import { anonymizeSnapshot, assertAnonymous } from './form-bench.mjs';

/**
 * `maxBytes` is for one page. `maxPages` and `maxTotalBytes` bound `evidence.formStructures`; the report also holds the copy
 * in `formStructure` (at most `maxBytes`) and the buttons in `formStructureLastButtons` (40 short texts), so this part of a
 * report stays under about 310 KiB. Nothing in the code caps the report itself (storeEvidence in secure-run.mjs writes it
 * as it is; 512 KiB, MAX_RUNNER_EVENT_BYTES, is the cap of the event the runner sends, not of the report).
 */
export const FORM_STRUCTURE_LIMITS = Object.freeze({ maxFields: 150, maxOptions: 60, maxButtons: 40, maxBytes: 60 * 1024, maxPages: 8, maxTotalBytes: 240 * 1024 });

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
 * The signature of a page: its fields' kinds and captions, in order. Letters only, so it can sit in a case that
 * assertAnonymous reads (no run of digits). A page seen again has the same signature.
 */
export function formSignature(structure) {
  const shape = (Array.isArray(structure?.fields) ? structure.fields : []).map((field) => [field?.kind ?? '', field?.label ?? '']);
  const hex = createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 12);
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

/**
 * What the page is: its anonymous structure within the limits, or the reason it is not kept, with its signature and the
 * number of fields it shows.
 * @returns {{fieldCount: number, signature: string, structure?: object, skipped?: string, problems?: number}}
 */
export function inspectPage(snapshot, { candidate = null, job = null, limits = FORM_STRUCTURE_LIMITS } = {}) {
  const redact = redactTermsOf({ candidate, job });
  let structure;
  let first = null;
  for (const maxOptions of [limits.maxOptions, 20, 0]) {
    structure = anonymizeSnapshot(snapshot, { id: 'runner-page', source: 'runner snapshot', redact, maxFields: limits.maxFields, maxOptions, maxButtons: limits.maxButtons });
    first ||= structure;
    if (bytesOf(structure) <= limits.maxBytes) break;
    structure = null;
  }
  const fieldCount = first.fields.length;
  const signature = formSignature(first);
  if (!structure) return { fieldCount, signature, skipped: 'too_large' };
  const problems = assertAnonymous(structure, { redact });
  if (problems.length) return { fieldCount, signature, skipped: 'not_anonymous', problems: problems.length };
  return { fieldCount, signature, structure };
}

/**
 * The anonymous structure of a page snapshot, within the limits, or the reason it is not kept.
 * @returns {{structure: object} | {skipped: string, problems?: number}}
 */
export function formStructureOf(snapshot, options = {}) {
  const { structure, skipped, problems } = inspectPage(snapshot, options);
  return structure ? { structure } : { skipped, ...(problems ? { problems } : {}) };
}

// What was already counted for each run's evidence (pages that did not fit, pages not kept), so a page seen again at every step is counted once.
const COUNTED = new WeakMap();
const once = (evidence, kind) => {
  const kinds = COUNTED.get(evidence) || {};
  COUNTED.set(evidence, kinds);
  return (kinds[kind] ||= new Set());
};
const markerOf = (page) => (page.structure || { skipped: page.skipped, ...(page.problems ? { problems: page.problems } : {}) });

/**
 * Keeps the pages the runner goes through in the run's evidence (see the header). A page with nothing on it (a challenge,
 * a blank frame) changes nothing; a page with buttons only changes `formStructureLastButtons` and nothing else. Never throws.
 */
export function recordFormStructure(evidence, snapshot, ctx = {}) {
  try {
    if (!evidence || !snapshot) return;
    if (!(snapshot.fields || []).length && !(snapshot.buttons || []).length) return;
    const limits = FORM_STRUCTURE_LIMITS;
    const page = inspectPage(snapshot, { candidate: ctx?.candidate, job: ctx?.job });
    // The buttons of this page alone, whatever else it shows: they say which one is the last.
    const buttons = inspectPage({ ...snapshot, fields: [] }, { candidate: ctx?.candidate, job: ctx?.job });
    if (buttons.structure) {
      if (buttons.structure.buttons.length) evidence.formStructureLastButtons = { pageUrl: buttons.structure.pageUrl, buttons: buttons.structure.buttons };
    } else if (!evidence.formStructureLastButtons) evidence.formStructureLastButtons = { skipped: buttons.skipped, ...(buttons.problems ? { problems: buttons.problems } : {}) };
    if (!page.fieldCount) return;
    const pages = Array.isArray(evidence.formStructures) ? evidence.formStructures : [];
    const at = pages.findIndex((kept) => kept?.signature === page.signature);
    if (!page.structure) {
      // A page the runner could not keep (too large, not anonymous) never takes a place in `formStructures`, never replaces a
      // good structure of the same page, and never replaces the good `formStructure`: it is only counted, once for each page.
      if (!evidence.formStructure) evidence.formStructure = markerOf(page);
      if (at < 0) {
        const seen = once(evidence, 'skipped');
        const key = `${page.skipped}:${page.signature}`;
        if (!seen.has(key)) {
          seen.add(key);
          const counts = evidence.formStructuresSkipped && typeof evidence.formStructuresSkipped === 'object' ? evidence.formStructuresSkipped : {};
          evidence.formStructuresSkipped = { ...counts, [page.skipped]: (Number(counts[page.skipped]) || 0) + 1 };
        }
      }
      return;
    }
    evidence.formStructure = page.structure;
    const entry = { ...page.structure, signature: page.signature };
    const next = at >= 0 ? pages.map((kept, index) => (index === at ? entry : kept)) : [...pages, entry];
    if (at < 0 && pages.length >= limits.maxPages) next.pop();
    if (bytesOf(next) > limits.maxTotalBytes) next.splice(0, next.length, ...pages);
    if (at < 0 && next.length === pages.length) {
      const dropped = once(evidence, 'dropped');
      if (!dropped.has(page.signature)) {
        dropped.add(page.signature);
        evidence.formStructuresDropped = (Number(evidence.formStructuresDropped) || 0) + 1;
      }
    }
    evidence.formStructures = next;
  } catch {
    try { if (evidence && !evidence.formStructure) evidence.formStructure = { skipped: 'error' }; } catch { /* the evidence stands without it */ }
  }
}
