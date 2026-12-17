/**
 * Form test bench: anonymous snapshots of an application form as test cases, and a run of the page planner
 * over all of them with an invented candidate.
 *
 * A case keeps the STRUCTURE of a form (fields, kinds, labels, options, which are required, the order, the buttons)
 * and nothing else: no value a person typed, no field id, no address with a posting, employer or person in it.
 * `anonymizeSnapshot` turns a snapshot the runner saved into a case; `assertAnonymous` is the check every committed
 * case passes (tests/assisted-application-form-bench.test.ts). The extraction from real data is run by whoever owns
 * that data; this module only ever sees one snapshot at a time and writes nothing.
 *
 * `runCase`/`runBench` feed each case to `planPage` (the real planner, the real guards) and report, per field,
 * whether the final plan is right, left empty, wrong, or whether a guard dropped what the model had proposed.
 * The model is whatever `codexFor` returns: a fake in the tests, nothing (deterministic layer alone) by default.
 *
 * Pure apart from the lazy import of the planner; no network, no files.
 */
import { recognizeAts } from './ats-recognize.mjs';

export const CASE_SCHEMA = 1;
const MAX_TEXT = 200;
const MAX_OPTIONS = 300;
const PATH_WORDS = new Set(['apply', 'application', 'applications', 'confirmation', 'thanks', 'thank-you', 'job', 'jobs', 'j', 'o', 'c', 'new', 'embed', 'job_app', 'oneclick-ui', 'publication', 'company', 'postings', 'positions']);

const EMAIL_RE = /[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/giu;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']*[^\s<>"'.,;:)!?]/giu;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const PHONE_RE = /(?<![\p{L}\p{N}])\+?\d[\d\s().\-/]{7,}\d(?![\p{L}\p{N}])/gu;
const LONG_DIGITS_RE = /\d{5,}/gu;

const escapeRe = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Text of a case: personal-looking shapes and the redacted terms (employer, role, person) replaced by placeholders. */
export function scrubText(value, { redact = [] } = {}) {
  let text = String(value ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
  for (const term of redact.map((item) => String(item || '').trim()).filter((item) => item.length >= 2).sort((a, b) => b.length - a.length)) {
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'giu'), '<redacted>');
  }
  return text.replace(EMAIL_RE, '<email>').replace(URL_RE, '<url>').replace(UUID_RE, '<id>')
    .replace(PHONE_RE, '<phone>').replace(LONG_DIGITS_RE, '<n>').slice(0, MAX_TEXT);
}

/** `job_application[answers_attributes][0][question_8123456]` → `job_application[answers_attributes][#][question_#]`. */
export function scrubName(value) {
  const name = String(value ?? '').trim().replace(UUID_RE, '#').replace(/\d+/gu, '#');
  return /^[\w.[\]#:-]{1,80}$/u.test(name) ? name : '';
}

const pathSegment = (raw) => {
  let segment = raw;
  try { segment = decodeURIComponent(raw); } catch { /* keep as written */ }
  if (PATH_WORDS.has(segment.toLowerCase())) return segment.toLowerCase();
  if (/^(?:<id>|<slug>)(?:-(?:<id>|<slug>))*$/u.test(segment)) return segment;
  return /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/iu.test(segment) ? '<id>' : '<slug>';
};

/** The address of the page reduced to its shape: an ATS host stays, an employer's host and every slug go. */
export function scrubUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return ''; }
  const known = recognizeAts({ pageUrl: url.href }).provider ? url.hostname.replace(/^(?!apply\.)[^.]+\.(?=(?:jobs\.)?(?:personio|recruitee|teamtailor|workable)\.)/u, 'tenant.') : 'employer.example';
  const path = url.pathname.split('/').filter(Boolean).map(pathSegment).join('/');
  return `https://${known}/${path}`;
}

const KINDS = new Set(['text', 'textarea', 'select', 'radio', 'checkbox', 'file', 'listbox', 'date', 'number']);

function anonymousField(field, options) {
  const kind = KINDS.has(field?.kind) ? field.kind : 'text';
  const optionLabels = Array.isArray(field?.options)
    ? field.options.map((option) => scrubText(typeof option === 'string' ? option : option?.label, options)).filter(Boolean).slice(0, MAX_OPTIONS)
    : [];
  const name = scrubName(field?.name);
  const context = scrubText(field?.context || field?.description, options);
  return {
    kind,
    ...(field?.inputType && /^[a-z]{2,12}$/u.test(String(field.inputType)) ? { inputType: field.inputType } : {}),
    label: scrubText(field?.label, options),
    ...(name ? { name } : {}),
    required: field?.required === true,
    ...(optionLabels.length ? { options: optionLabels } : {}),
    ...(kind === 'file' && field?.accept ? { accept: scrubText(field.accept, options) } : {}),
    ...(Number.isInteger(field?.maxLength) && field.maxLength > 0 ? { maxLength: field.maxLength } : {}),
    ...(context ? { context } : {}),
  };
}

/**
 * @param {object} snapshot what the runner saved of one form page ({url, fields, buttons})
 * @param {{id: string, provider?: string, redact?: string[], source?: string}} meta
 * @returns {object} a case, without any expectation: whoever reviews it adds `expect` to the fields
 */
export function anonymizeSnapshot(snapshot, { id, provider = '', redact = [], source = 'anonymized snapshot' } = {}) {
  const options = { redact };
  const recognized = recognizeAts({ pageUrl: snapshot?.url || '' }).provider;
  return {
    schema: CASE_SCHEMA,
    id: String(id || '').replace(/[^a-z0-9-]/giu, '-').toLowerCase(),
    provider: provider || recognized || 'unknown',
    source: scrubText(source, options),
    pageUrl: scrubUrl(snapshot?.url),
    fields: (snapshot?.fields || []).filter((field) => field?.inputType !== 'hidden' && field?.chrome !== true && field?.disabled !== true)
      .map((field) => anonymousField(field, options)),
    buttons: (snapshot?.buttons || []).filter((button) => button?.chrome !== true)
      .map((button) => ({ text: scrubText(button?.text, options), ...(button?.disabled ? { disabled: true } : {}) })).filter((button) => button.text),
  };
}

/**
 * What stays in a case that must be anonymous. `blocklist` are RegExps (the clone's PII blocklist lines).
 * @returns {string[]} one line per problem; empty when the case is clean
 */
export function assertAnonymous(caseObject, { blocklist = [] } = {}) {
  const problems = [];
  const walk = (value, where) => {
    if (where.endsWith('.pageUrl')) {
      // The one address a case keeps is its shape (scrubUrl is idempotent on it); anything else is a real address.
      if (typeof value === 'string' && scrubUrl(value) !== value) problems.push(`${where}: url`);
    } else if (typeof value === 'string') {
      const checks = [['email', EMAIL_RE], ['uuid', UUID_RE], ['phone', PHONE_RE], ['digits', LONG_DIGITS_RE], ['url', URL_RE]];
      for (const [name, pattern] of checks) {
        if (new RegExp(pattern.source, pattern.flags.replace('g', '')).test(value)) problems.push(`${where}: ${name}`);
      }
      if (/\/Users\/|\/home\//u.test(value)) problems.push(`${where}: local path`);
      for (const pattern of blocklist) if (pattern.test(value)) problems.push(`${where}: blocklist`);
    } else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${where}[${index}]`));
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) walk(item, `${where}.${key}`);
  };
  walk(caseObject, caseObject?.id || 'case');
  return problems;
}

/** The planner's snapshot for a case: ids `f1…`, no value in any field. */
export function caseToSnapshot(caseObject) {
  return {
    url: caseObject.pageUrl || '',
    title: '',
    errors: [],
    fields: caseObject.fields.map((field, index) => ({
      id: `f${index + 1}`,
      kind: field.kind,
      inputType: field.inputType || (field.kind === 'file' ? 'file' : field.kind === 'checkbox' ? 'checkbox' : field.kind === 'radio' ? 'radio' : 'text'),
      label: field.label,
      ...(field.name ? { name: field.name } : {}),
      ...(field.context ? { context: field.context } : {}),
      required: field.required === true,
      value: '',
      ...(field.kind === 'checkbox' ? { checked: false } : {}),
      ...(field.options ? { options: field.options.map((label) => ({ label, value: label })) } : {}),
      ...(field.accept ? { accept: field.accept } : {}),
      ...(field.maxLength ? { maxLength: field.maxLength } : {}),
      formId: 'form-1',
      frame: 0,
    })),
    buttons: (caseObject.buttons || []).map((button) => ({ text: button.text, disabled: button.disabled === true, formId: 'form-1', frame: 0 })),
    text: '',
  };
}

/** The candidate the bench plans for: invented, with the shape the runner builds (candidateForForm). */
export async function inventedCandidate() {
  const { candidateForForm } = await import('./portal.mjs');
  const address = { street: 'Via Esempio 1', postalCode: '6900', city: 'Lugano', country: 'Svizzera' };
  return candidateForForm({
    identity: { name: 'Ada Rossi', email: 'ada.rossi@example.test', phone: '+41 79 000 00 00', address },
    profile: { location: 'Lugano', address, languages: [{ language: 'Italiano', level: 'madrelingua' }, { language: 'Inglese', level: 'B2' }], cvLanguage: 'it' },
    answers: {},
    language: 'en',
    job: { title: 'Example role', company: 'Example Company' },
  });
}

const norm = (value) => String(value ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The value a field is expected to receive, or a marker: `{ kind: 'value'|'upload'|'check'|'empty'|'ask', ... }`. */
export function expectation(expect, candidate) {
  if (typeof expect !== 'string' || !expect) return null;
  if (expect === 'empty' || expect === 'ask' || expect === 'check') return { kind: expect };
  const [type, ...rest] = expect.split(':');
  const argument = rest.join(':');
  if (type === 'upload' && argument) return { kind: 'upload', document: argument };
  if (type === 'identity' && argument) {
    const value = candidate?.identity?.[argument];
    return value ? { kind: 'value', value: String(value) } : null;
  }
  if ((type === 'answer' || type === 'option') && argument) return { kind: 'value', value: argument };
  return null;
}

/**
 * Judge one final plan against the case's expectations.
 * @param {object} caseObject
 * @param {{actions: object[], missingRequired: object[]}} raw what the model proposed
 * @param {{actions: object[], missingRequired: object[]}} final what is left after the guards
 */
export function judgePlan(caseObject, raw, final, candidate) {
  const rows = caseObject.fields.map((field, index) => {
    const id = `f${index + 1}`;
    const action = (final.actions || []).find((item) => item.fieldId === id && item.action !== 'skip') || null;
    const asked = (final.missingRequired || []).some((item) => item.fieldId === id);
    const proposed = (raw.actions || []).find((item) => item.fieldId === id && item.action !== 'skip') || null;
    const blocked = Boolean(proposed) && !action;
    // The guards kept the field but changed the answer (the model's value is replaced by the candidate's own).
    const rewritten = Boolean(proposed) && Boolean(action) && (action.action !== proposed.action || norm(action.value) !== norm(proposed.value));
    const expected = expectation(field.expect, candidate);
    let outcome;
    if (!expected) outcome = 'unjudged';
    else if (expected.kind === 'empty') outcome = action || asked ? 'wrong' : 'right';
    else if (expected.kind === 'ask') outcome = asked && !action ? 'right' : action ? 'wrong' : 'empty';
    else if (!action) outcome = 'empty';
    else if (expected.kind === 'upload') outcome = action.action === 'upload' && action.document === expected.document ? 'right' : 'wrong';
    else if (expected.kind === 'check') outcome = action.action === 'check' ? 'right' : 'wrong';
    else outcome = norm(action.value) === norm(expected.value) ? 'right' : 'wrong';
    return { field: id, label: field.label, outcome, blocked, rewritten, ...(action ? { action: action.action, value: action.action === 'upload' ? action.document : String(action.value ?? '').slice(0, 60) } : {}) };
  });
  const count = (outcome) => rows.filter((row) => row.outcome === outcome).length;
  return { id: caseObject.id, provider: caseObject.provider, right: count('right'), empty: count('empty'), wrong: count('wrong'), unjudged: count('unjudged'), blocked: rows.filter((row) => row.blocked).length, rewritten: rows.filter((row) => row.rewritten).length, fields: rows };
}

/**
 * Run the planner on one case.
 * @param {{codexFor: (caseObject: object, snapshot: object) => Function}} options
 */
export async function runCase(caseObject, { candidate, codexFor, candidateLocale = 'en' }) {
  const { planPage } = await import('./plan.mjs');
  const snapshot = caseToSnapshot(caseObject);
  let raw = { actions: [], missingRequired: [] };
  const inner = codexFor(caseObject, snapshot);
  const codex = async (request) => { raw = await inner(request); return raw; };
  const final = await planPage({ snapshot, candidate, candidateLocale, codex });
  return judgePlan(caseObject, raw, final, candidate);
}

/** Every case, in the order given; the totals add up the fields judged. */
export async function runBench(cases, options) {
  const candidate = options.candidate || await inventedCandidate();
  const results = [];
  for (const caseObject of cases) results.push(await runCase(caseObject, { ...options, candidate }));
  const total = (key) => results.reduce((sum, result) => sum + result[key], 0);
  return { cases: results, totals: { right: total('right'), empty: total('empty'), wrong: total('wrong'), blocked: total('blocked'), rewritten: total('rewritten'), unjudged: total('unjudged') } };
}

/** No model: what the code answers alone (identity, consents, own facts) and what it asks. */
export const noModel = () => async () => ({ actions: [], missingRequired: [] });

/** A model that answers with the plans given per case id (tests); a case without one proposes nothing. */
export const fakeModel = (plans = {}) => (caseObject) => async () => plans[caseObject.id] || { actions: [], missingRequired: [] };

/** The real model, through the broker the runner uses. Only ever called by hand: it needs a live broker socket. */
export const realModel = () => {
  if (!process.env.CODEX_AUTH_BROKER_SOCKET) throw new Error('real model needs CODEX_AUTH_BROKER_SOCKET (the Codex broker of the local runner)');
  return () => async (request) => {
    const { requestCodexBrokerJson } = await import('../../../lib/ai-models.mjs');
    return requestCodexBrokerJson(request);
  };
};

/** A text report, one line per case and the fields that are not right. */
export function formatReport(report) {
  const lines = [];
  for (const result of report.cases) {
    lines.push(`${result.id} [${result.provider}] right ${result.right} · empty ${result.empty} · wrong ${result.wrong} · blocked ${result.blocked} · rewritten ${result.rewritten}${result.unjudged ? ` · unjudged ${result.unjudged}` : ''}`);
    for (const row of result.fields.filter((item) => item.outcome === 'empty' || item.outcome === 'wrong' || item.blocked || item.rewritten)) {
      lines.push(`  ${row.outcome}${row.blocked ? '+blocked' : ''}${row.rewritten ? '+rewritten' : ''}: ${row.label}${row.value ? ` → ${row.value}` : ''}`);
    }
  }
  const t = report.totals;
  lines.push(`TOTAL right ${t.right} · empty ${t.empty} · wrong ${t.wrong} · blocked ${t.blocked} · rewritten ${t.rewritten} · unjudged ${t.unjudged}`);
  return lines.join('\n');
}
