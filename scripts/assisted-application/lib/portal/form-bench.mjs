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
import { recognizeAts, SUCCESS_FACTORS_HOST_RE } from './ats-recognize.mjs';

export const CASE_SCHEMA = 1;
const MAX_TEXT = 200;
const MAX_OPTIONS = 300;
const PATH_WORDS = new Set(['apply', 'application', 'applications', 'confirmation', 'thanks', 'thank-you', 'job', 'jobs', 'j', 'o', 'c', 'new', 'embed', 'job_app', 'oneclick-ui', 'publication', 'company', 'postings', 'positions']);

const EMAIL_RE = /[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/giu;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']*[^\s<>"'.,;:)!?]/giu;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const PHONE_RE = /(?<![\p{L}\p{N}])\+?\d[\d\s().\-/]{7,}\d(?![\p{L}\p{N}])/gu;
const LONG_DIGITS_RE = /\d{5,}/gu;
// A file name (a CV the page lists, an upload's caption) names its owner: «cv_mario_rossi.pdf» → «file.pdf». A name with
// spaces is cut at its last word; the `--redact` terms and assertAnonymous cover the rest.
const FILE_NAME_RE = /[^\s/\\"|:*?,;]+\.(pdf|docx?|odt|rtf|txt|png|jpe?g|gif|webp|heic|bmp|tiff?|svg)(?![\p{L}\p{N}])/giu;

const escapeRe = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Text of a case: personal-looking shapes and the redacted terms (employer, role, person) replaced by placeholders. */
export function scrubText(value, { redact = [] } = {}) {
  let text = String(value ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
  for (const term of redact.map((item) => String(item || '').trim()).filter((item) => item.length >= 2).sort((a, b) => b.length - a.length)) {
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'giu'), '<redacted>');
  }
  return text.replace(EMAIL_RE, '<email>').replace(URL_RE, '<url>').replace(UUID_RE, '<id>')
    .replace(PHONE_RE, '<phone>').replace(LONG_DIGITS_RE, '<n>')
    .replace(FILE_NAME_RE, (_match, extension) => `file.${extension.toLowerCase()}`).slice(0, MAX_TEXT);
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

// Labels of a provider's host that name a region, a role or a shared service, never one employer.
const GENERIC_HOST_LABEL_RE = /^(?:www|apply|jobs?|boards?|job-boards?|careers?|career\d*|recruit(?:ing)?|portal|app|eu\d*|us\d*|wd\d+|en|de|fr|it)$/u;

/**
 * The host of an ATS page without its tenant: «acme-sa.wd3.myworkdayjobs.com» → «tenant.wd3.myworkdayjobs.com». The provider's
 * own domain stays (the shortest tail of the host that still recognizes the same provider), every other label becomes `tenant`.
 * A host the recognizer knows only from the path, or not at all, is the employer's own: `employer.example`.
 */
export function scrubHost(url) {
  const labels = url.hostname.toLowerCase().split('.');
  // The tenant label(s) that come before the provider's own domain: generic ones stay, any other becomes one `tenant`.
  const withoutTenant = (tailLength) => {
    const head = [];
    for (const label of labels.slice(0, labels.length - tailLength)) {
      if (GENERIC_HOST_LABEL_RE.test(label)) head.push(label);
      else if (head.at(-1) !== 'tenant') head.push('tenant');
    }
    return [...head, ...labels.slice(labels.length - tailLength)].join('.');
  };
  // SuccessFactors is not in the recognizer's host rules; its own pattern names the provider's domain.
  const successFactors = SUCCESS_FACTORS_HOST_RE.exec(url.hostname);
  if (successFactors) return withoutTenant(successFactors[0].replace(/^\./u, '').split('.').length);
  const provider = recognizeAts({ pageUrl: url.href }).provider;
  if (!provider) return 'employer.example';
  // Recognized by the path alone (the same route on any host): the host is the employer's.
  if (recognizeAts({ pageUrl: `https://employer.example${url.pathname}${url.search}` }).provider === provider) return 'employer.example';
  for (let keep = 2; keep <= labels.length; keep += 1) {
    const tail = labels.slice(-keep).join('.');
    const known = [tail, `tenant.${tail}`].some((host) => recognizeAts({ pageUrl: `https://${host}${url.pathname}${url.search}` }).provider === provider);
    if (known) return withoutTenant(keep);
  }
  return 'employer.example';
}

/** The address of the page reduced to its shape: an ATS host keeps its provider domain, never the tenant; every slug goes. */
export function scrubUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return ''; }
  const path = url.pathname.split('/').filter(Boolean).map(pathSegment).join('/');
  return `https://${scrubHost(url)}/${path}`;
}

const KINDS = new Set(['text', 'textarea', 'select', 'radio', 'checkbox', 'file', 'listbox', 'date', 'number']);

function anonymousField(field, options) {
  const kind = KINDS.has(field?.kind) ? field.kind : 'text';
  const optionLabels = Array.isArray(field?.options)
    ? field.options.map((option) => scrubText(typeof option === 'string' ? option : option?.label, options)).filter(Boolean).slice(0, options.maxOptions ?? MAX_OPTIONS)
    : [];
  const name = scrubName(field?.name);
  const context = scrubText(field?.context || field?.description, options);
  const section = scrubText(field?.section, options);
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
    ...(section ? { section } : {}),
    ...(field?.search === true ? { search: true } : {}),
  };
}

/**
 * @param {object} snapshot what the runner saved of one form page ({url, fields, buttons})
 * @param {{id: string, provider?: string, redact?: string[], source?: string}} meta
 * @returns {object} a case, without any expectation: whoever reviews it adds `expect` to the fields
 */
export function anonymizeSnapshot(snapshot, { id, provider = '', redact = [], source = 'anonymized snapshot', maxFields = Infinity, maxOptions = MAX_OPTIONS, maxButtons = Infinity } = {}) {
  const options = { redact, maxOptions };
  const recognized = recognizeAts({ pageUrl: snapshot?.url || '' }).provider;
  return {
    schema: CASE_SCHEMA,
    id: String(id || '').replace(/[^a-z0-9-]/giu, '-').toLowerCase(),
    provider: provider || recognized || 'unknown',
    source: scrubText(source, options),
    pageUrl: scrubUrl(snapshot?.url),
    fields: (snapshot?.fields || []).filter((field) => field?.inputType !== 'hidden' && field?.chrome !== true && field?.disabled !== true)
      .slice(0, maxFields).map((field) => anonymousField(field, options)),
    buttons: (snapshot?.buttons || []).filter((button) => button?.chrome !== true)
      .map((button) => ({ text: scrubText(button?.text, options), ...(button?.disabled ? { disabled: true } : {}) })).filter((button) => button.text).slice(0, maxButtons),
  };
}

// A text as letters and digits only, lower case, no accents: «Acme-SA», «ACME S.A.» and «acmesa» are the same word.
const fold = (value) => String(value ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const foldedTokens = (value) => String(value ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// Under four characters a folded term would sit inside half the words («sa», «ag»): it must be a whole word instead.
const MIN_SUBSTRING_TERM = 4;

/**
 * What stays in a case that must be anonymous. `redact` are the terms the case was cleaned of (employer, role, person): none
 * of them may be left anywhere, the address and the paths included, in any spelling that only differs in case, accents or separators.
 * @returns {string[]} one line per problem; empty when the case is clean (a redact term is named by its number, never printed)
 */
export function assertAnonymous(caseObject, { blocklist = [], redact = [] } = {}) {
  const problems = [];
  const terms = redact.map((term) => String(term || '').trim()).map((term) => ({ folded: fold(term), whole: term.length < MIN_SUBSTRING_TERM }))
    .map((term, index) => ({ ...term, index, whole: term.whole || term.folded.length < MIN_SUBSTRING_TERM }))
    .filter((term) => term.folded.length >= 2);
  const walk = (value, where) => {
    if (typeof value === 'string') {
      terms.forEach((term) => {
        const found = term.whole ? foldedTokens(value).includes(term.folded) : fold(value).includes(term.folded);
        if (found) problems.push(`${where}: redact term #${term.index + 1}`);
      });
    }
    if (where.endsWith('.pageUrl')) {
      // The one address a case keeps is its shape (scrubUrl is idempotent on it); anything else is a real address.
      if (typeof value === 'string' && scrubUrl(value) !== value) problems.push(`${where}: url`);
    } else if (typeof value === 'string') {
      const checks = [['email', EMAIL_RE], ['uuid', UUID_RE], ['phone', PHONE_RE], ['digits', LONG_DIGITS_RE], ['url', URL_RE]];
      for (const [name, pattern] of checks) {
        if (new RegExp(pattern.source, pattern.flags.replace('g', '')).test(value)) problems.push(`${where}: ${name}`);
      }
      // The only file name a case may hold is the placeholder scrubText leaves.
      if ([...value.matchAll(FILE_NAME_RE)].some((found) => !/^file\.[a-z0-9]+$/u.test(found[0]))) problems.push(`${where}: file name`);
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
      ...(field.section ? { section: field.section } : {}),
      ...(field.search ? { search: true } : {}),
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
    return { field: id, label: field.label, outcome, blocked, rewritten, asked: asked && !action, ...(action ? { action: action.action, value: action.action === 'upload' ? action.document : String(action.value ?? '').slice(0, 60) } : {}) };
  });
  const count = (outcome) => rows.filter((row) => row.outcome === outcome).length;
  // Whatever the expectations, who answered what: the rules filled it, the rules put it to the candidate, or it is left to the model.
  const filled = rows.filter((row) => row.action).length;
  const asking = rows.filter((row) => row.asked).length;
  return { id: caseObject.id, provider: caseObject.provider, rules: { filled, asked: asking, left: rows.length - filled - asking }, right: count('right'), empty: count('empty'), wrong: count('wrong'), unjudged: count('unjudged'), blocked: rows.filter((row) => row.blocked).length, rewritten: rows.filter((row) => row.rewritten).length, fields: rows };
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
  return { ...judgePlan(caseObject, raw, final, candidate), finalButton: await finalButtonOf(snapshot) };
}

/** What the runner's own button reading makes of the case's buttons: `submit` (final), `next` (a step) or `none`; `error` when the reading itself failed (not the same as no button). */
export async function finalButtonOf(snapshot) {
  try {
    const { pageControls } = await import('./portal.mjs');
    const controls = pageControls(snapshot.buttons, null, snapshot.url, { snapshot });
    return controls?.submit ? 'submit' : controls?.next ? 'next' : 'none';
  } catch {
    return 'error';
  }
}

/** Every case, in the order given; the totals add up the fields judged. */
export async function runBench(cases, options) {
  const candidate = options.candidate || await inventedCandidate();
  const results = [];
  for (const caseObject of cases) results.push(await runCase(caseObject, { ...options, candidate }));
  const total = (key) => results.reduce((sum, result) => sum + result[key], 0);
  const rule = (key) => results.reduce((sum, result) => sum + result.rules[key], 0);
  const buttons = (kind) => results.filter((result) => result.finalButton === kind).length;
  return {
    cases: results,
    totals: {
      right: total('right'), empty: total('empty'), wrong: total('wrong'), blocked: total('blocked'), rewritten: total('rewritten'), unjudged: total('unjudged'),
      rules: { filled: rule('filled'), asked: rule('asked'), left: rule('left') },
      finalButton: { submit: buttons('submit'), next: buttons('next'), none: buttons('none'), error: buttons('error') },
    },
  };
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
    lines.push(`  rules: filled ${result.rules.filled} · asked ${result.rules.asked} · left to the model ${result.rules.left} · final button ${result.finalButton}`);
    for (const row of result.fields.filter((item) => item.outcome === 'empty' || item.outcome === 'wrong' || item.blocked || item.rewritten)) {
      lines.push(`  ${row.outcome}${row.blocked ? '+blocked' : ''}${row.rewritten ? '+rewritten' : ''}: ${row.label}${row.value ? ` → ${row.value}` : ''}`);
    }
  }
  const t = report.totals;
  lines.push(`TOTAL right ${t.right} · empty ${t.empty} · wrong ${t.wrong} · blocked ${t.blocked} · rewritten ${t.rewritten} · unjudged ${t.unjudged}`);
  lines.push(`RULES filled ${t.rules.filled} · asked ${t.rules.asked} · left to the model ${t.rules.left} · final button: submit ${t.finalButton.submit} · next ${t.finalButton.next} · none ${t.finalButton.none}${t.finalButton.error ? ` · error ${t.finalButton.error}` : ''}`);
  return lines.join('\n');
}
