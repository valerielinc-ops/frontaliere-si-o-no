/**
 * The fix issue for a portal the runner could not get through
 * (self-correction, level 3, owner decision 2026-10-01): the way a person
 * fixed JOIN's «Conferma e applica» (#10725), as an issue queued for the
 * repository's Codex fixer (`agent:fix-queued` → the drainer's `agent:fix`),
 * which opens the PR that review and auto-merge take from there.
 *
 * The repository is PUBLIC: the issue carries the portal's host, the page
 * with the employer and the posting left out (anonymizePath), the buttons,
 * the fields' labels and kinds and the form's messages. Every value of the
 * candidate (name and its parts, e-mail, alias, phone, birth date in its
 * usual formats, address, answers) is struck out first, and e-mail
 * addresses and phone numbers in any text too.
 *
 * Each field also carries the shape of its value, never the value
 * (value-shape.mjs, closed vocabulary): «Vorname» holding an e-mail shows up
 * as `mismatch:name`, a value the portal cut at its maxlength as `truncated`.
 */

import { createHash } from 'node:crypto';
import { isoDateOf } from '../../../../functions/src/lib/cvPeriod.js';
import { publicValueShape } from './value-shape.mjs';
import { PORTAL_STOP_CODES, PORTAL_STOP_REASONS } from '../../../../functions/src/lib/portalStopCodes.js';
import { serializeAccountFailure } from '../../../../functions/src/assistedApplicationSubmissionGuard.js';

const STRUCK = '[dato del candidato]';
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /\+?\d[\d ()./-]{7,}\d/g;
const URL_RE = /\bhttps?:\/\/[^\s<>'"`]+/giu;
const NAMED_PATH_SEGMENT_AFTER = /^(companies|company|jobs|job|careers|career|positions|position|stellen|stelle|offerte|offres|vacancies|postings|o|j)$/i;
const RECEIPT_FINGERPRINT_RE = /^(?:sha256:)?[a-f0-9]{64}$/i;
const PORTAL_STOP_KEY_RE = /^[a-f0-9]{64}$/i;
const PORTAL_STOP_HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;
const RECEIPT_BINDING = new Set(['bound', 'unbound', 'unknown']);
const RECEIPT_EVIDENCE = new Set([
  'application_entry',
  'form_content',
  'form_posting_match',
  'job_identity',
  'posting_data',
  'posting_page',
  'posting_route',
  'posting_url',
  'route_binding',
  'successfactors_requisition',
]);
const PORTAL_STOP_DIAGNOSTIC_ENUMS = Object.freeze({
  pageClass: new Set(['form', 'account', 'posting', 'search', 'receipt', 'unknown']),
  routeClass: new Set(['application', 'account', 'posting', 'search', 'other', 'unknown']),
  postingOwnership: new Set(['bound', 'unbound', 'mismatch', 'unknown']),
  ctaBinding: new Set(['bound', 'unbound', 'ambiguous', 'not_evaluated', 'unknown']),
  ctaPhase: new Set(['cookie_check', 'entry_selection', 'after_click', 'direct_route', 'unknown']),
  postClickTarget: new Set(['selected_posting', 'bound_application', 'mismatch', 'unknown']),
});
const PORTAL_STOP_DIAGNOSTIC_BOOLEANS = [
  'applicationSurface',
  'postingEntryProven',
  'applicationEntryProven',
  'finalClickAttempted',
  'selectedActionMatchesOwnedEntry',
  'postClickObserved',
];
const PORTAL_STOP_DIAGNOSTIC_COUNTS = [
  'fieldCount',
  'buttonCount',
  'errorCount',
  'ctaCandidateCount',
  'ctaOwnedCount',
  'ctaConflictCount',
  'ctaAmbiguousCount',
  'ctaHop',
];
const PORTAL_STOP_DIAGNOSTIC_COUNT_CAP = 30;
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Copy only the versioned, candidate-free diagnostic vocabulary into a public stop report. */
export function sanitizePortalStopDiagnostics(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const clean = {};
  for (const [key, allowed] of Object.entries(PORTAL_STOP_DIAGNOSTIC_ENUMS)) {
    const candidate = Object.hasOwn(value, key) ? value[key] : undefined;
    clean[key] = typeof candidate === 'string' && allowed.has(candidate) ? candidate : 'unknown';
  }
  for (const key of PORTAL_STOP_DIAGNOSTIC_BOOLEANS) {
    if (Object.hasOwn(value, key) && typeof value[key] === 'boolean') clean[key] = value[key];
  }
  for (const key of PORTAL_STOP_DIAGNOSTIC_COUNTS) {
    const candidate = Object.hasOwn(value, key) ? value[key] : undefined;
    if (Number.isSafeInteger(candidate) && candidate >= 0) {
      clean[key] = Math.min(PORTAL_STOP_DIAGNOSTIC_COUNT_CAP, candidate);
    }
  }
  return clean;
}

const allowlisted = (value, allowed) => {
  const normalized = String(value || '').trim().toLowerCase();
  return allowed.has(normalized) ? normalized : '';
};

export function isPortalStopHost(value) {
  return PORTAL_STOP_HOST_RE.test(String(value || '').trim().toLowerCase());
}

/** Keep only the anonymous path; never serialize an origin, query or hash. */
function receiptPath(value, strike) {
  let path = String(value || '').trim();
  if (!path) return '';
  try {
    path = new URL(path).pathname;
  } catch {
    if (!path.startsWith('/')) return '';
    path = path.split(/[?#]/u, 1)[0];
  }
  try { path = decodeURIComponent(path); } catch { /* redact the encoded path below */ }
  const segments = strike(path).split('/').filter(Boolean);
  return `/${segments.map((segment, index) => {
    const named = index > 0 && NAMED_PATH_SEGMENT_AFTER.test(segments[index - 1]);
    const unsafe = named || segment.includes(STRUCK) || segment.includes('[email]') || segment.includes('[telefono]')
      || /\d/u.test(segment) || segment.length > 24 || !/^[\p{L}._~*-]+$/u.test(segment);
    return unsafe ? '*' : segment;
  }).join('/')}`;
}

/** Stable, one-way issue identity; callers publish only the digest. */
export function portalStopRecoveryKey({ host, path, reason } = {}) {
  const normalizedHost = String(host || '').trim().toLowerCase();
  const normalizedPath = receiptPath(path || '/', (value) => value);
  const normalizedReason = String(reason || '').normalize('NFC').trim().toLowerCase();
  if (!isPortalStopHost(normalizedHost)
    || !normalizedPath
    || !Object.hasOwn(PORTAL_STOP_CODES, normalizedReason)) return '';
  return createHash('sha256')
    .update(`portal-stop-recovery-v1\n${normalizedHost}\n${normalizedPath}\n${normalizedReason}`)
    .digest('hex');
}

/**
 * Match a persisted stop digest only to the current selected application route.
 * The reason remains inside the digest; malformed or round-mismatched records
 * cannot be used to resolve an issue.
 */
export function portalStopRecoveryKeyForRoute({ applyUrl, pendingRecovery, round } = {}) {
  if (!pendingRecovery || typeof pendingRecovery !== 'object' || Array.isArray(pendingRecovery)
    || Object.keys(pendingRecovery).sort().join(',') !== 'key,round'
    || typeof pendingRecovery.key !== 'string' || !PORTAL_STOP_KEY_RE.test(pendingRecovery.key)
    || !Number.isSafeInteger(pendingRecovery.round) || pendingRecovery.round < 1
    || !Number.isSafeInteger(round) || round !== pendingRecovery.round) return '';
  let route;
  try {
    route = new URL(String(applyUrl || ''));
  } catch {
    return '';
  }
  if (route.protocol !== 'https:' || route.username || route.password || route.hash || !route.hostname) return '';
  const persisted = pendingRecovery.key.toLowerCase();
  let matched = '';
  for (const reason of Object.keys(PORTAL_STOP_CODES)) {
    const key = portalStopRecoveryKey({ host: route.hostname, path: route.pathname, reason });
    if (key === persisted) {
      if (matched) return '';
      matched = key;
    }
  }
  return matched;
}

/** Persist one anonymous stop identity per submission; a different pending stop is never overwritten. */
export async function persistPortalStopRecovery({ db, submissionRef, key, round } = {}) {
  if (!PORTAL_STOP_KEY_RE.test(String(key || '')) || !Number.isSafeInteger(round) || round < 1
    || !db?.runTransaction || !submissionRef) return false;
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(submissionRef);
    const current = snapshot?.exists ? snapshot.data()?.portalStopRecovery : null;
    if (current != null) {
      if (typeof current !== 'object' || Array.isArray(current)
        || Object.keys(current).sort().join(',') !== 'key,round'
        || typeof current.key !== 'string' || !PORTAL_STOP_KEY_RE.test(current.key)
        || !Number.isSafeInteger(current.round) || current.round < 1) return false;
      if (current.key.toLowerCase() !== key.toLowerCase()) return false;
      if (current.round === round) return true;
      if (round < current.round) return false;
      transaction.set(submissionRef, { portalStopRecovery: { key: key.toLowerCase(), round } }, { merge: true });
      return true;
    }
    transaction.set(submissionRef, { portalStopRecovery: { key: key.toLowerCase(), round } }, { merge: true });
    return true;
  });
}

/** Consume a pending stop only when the exact digest and submission round still match. */
export async function consumePortalStopRecovery({ db, submissionRef, key, round } = {}) {
  if (!PORTAL_STOP_KEY_RE.test(String(key || '')) || !Number.isSafeInteger(round) || round < 1
    || !db?.runTransaction || !submissionRef) return false;
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(submissionRef);
    const current = snapshot?.data()?.portalStopRecovery;
    if (current == null) return true;
    if (typeof current !== 'object' || Array.isArray(current)
      || Object.keys(current || {}).sort().join(',') !== 'key,round'
      || current.key !== key.toLowerCase() || current.round !== round) return false;
    transaction.set(submissionRef, { portalStopRecovery: null }, { merge: true });
    return true;
  });
}

export function portalStopRecoveryKeyFromTitle(title) {
  const value = String(title || '');
  const matches = [...value.matchAll(/\[recovery-key:([a-f0-9]{64})\]/giu)];
  if (matches.length !== 1 || !value.startsWith(`[portal-stop] [recovery-key:${matches[0][1]}] `)) return '';
  return matches[0][1].toLowerCase();
}

/** Dry runs may report a keyed stop for the same order's later submit retry; they never emit a closable pass. */
export function canPersistPortalStopRecovery({ mode, key, round, submissionRef } = {}) {
  return (mode === 'submit' || mode === 'dry_run')
    && Boolean(submissionRef)
    && PORTAL_STOP_KEY_RE.test(String(key || ''))
    && Number.isSafeInteger(round) && round >= 1;
}

/**
 * Durable, candidate-free proof for a posting mismatch. Every factual field
 * must be supplied by the runner; this serializer never derives a match from
 * the stop reason.
 */
function postingMismatchReceipt(report, strike) {
  if (report?.reason !== 'posting_mismatch' || !report?.receipt || typeof report.receipt !== 'object') return null;
  const raw = report.receipt;
  const path = receiptPath(raw.path || raw.url || report.path, strike);
  const label = strike(String(raw.cta?.label || '').replace(URL_RE, '[url]')).slice(0, 120);
  const fingerprint = String(raw.cta?.fingerprint || '').trim().toLowerCase();
  const binding = allowlisted(raw.binding?.status, RECEIPT_BINDING);
  const bindingVia = allowlisted(raw.binding?.via, RECEIPT_EVIDENCE);
  const decision = String(raw.decision?.result || '').trim().toLowerCase() === 'mismatch' ? 'mismatch' : '';
  const decisionVia = allowlisted(raw.decision?.via, RECEIPT_EVIDENCE);
  if (!path || !label || !RECEIPT_FINGERPRINT_RE.test(fingerprint)
    || !binding || !bindingVia || !decision || !decisionVia) return null;
  return {
    path,
    cta: { label, fingerprint },
    binding: { status: binding, via: bindingVia },
    decision: { result: decision, via: decisionVia },
  };
}

/** The values to strike: each one, a name's words, a birth date's other formats. */
export function candidateValues(values = []) {
  const out = new Set();
  for (const raw of values.flat()) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const value = String(raw).trim();
    if (value.length < 3) continue;
    out.add(value);
    // "Luigi Prova" → "Luigi", "Prova".
    for (const word of value.split(/\s+/)) if (word.length >= 3 && /^\p{L}+$/u.test(word)) out.add(word);
    // 1986-09-12 ↔ 12.09.1986 ↔ 12/09/1986, whichever form the value is written in («14. März 2010» too).
    const iso = isoDateOf(value);
    if (iso) {
      out.add(iso);
      const [year, month, day] = iso.split('-');
      for (const separator of ['.', '/', '-']) out.add([day, month, year].join(separator));
    }
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** The report with every candidate value struck out, ready to be published. */
export function redactStopReport(report, values = []) {
  const strike = (text) => {
    let out = String(text ?? '');
    for (const value of values) out = out.replace(new RegExp(escape(value), 'gi'), STRUCK);
    return out.replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[telefono]');
  };
  const receipt = postingMismatchReceipt(report, strike);
  const accountFailure = serializeAccountFailure(report.accountFailure);
  const diagnostics = sanitizePortalStopDiagnostics(report.diagnostics);
  return {
    host: String(report.host || ''),
    path: receiptPath(report.path || report.receipt?.url || '', strike),
    reason: String(report.reason || ''),
    channel: String(report.channel || ''),
    step: Number(report.step) || 0,
    buttons: (report.buttons || []).map(strike).slice(0, 30),
    fields: (report.fields || []).slice(0, 30).map((field) => {
      const valueShape = publicValueShape(field.valueShape);
      return { label: strike(field.label), kind: String(field.kind || ''), required: Boolean(field.required), ...(valueShape ? { valueShape } : {}) };
    }),
    errors: (report.errors || []).map(strike).slice(0, 8),
    agent: (report.agent || []).map((item) => ({ hint: String(item.hint || ''), status: String(item.status || '') })),
    // The stable name of the binding guard that decided a posting stop: never a text of the page.
    ...(/^[a-z][a-z_]{2,47}$/.test(String(report.bindingGuard || '')) ? { bindingGuard: String(report.bindingGuard) } : {}),
    ...(typeof report.recoveryReady === 'boolean' ? { recoveryReady: report.recoveryReady } : {}),
    ...(accountFailure ? { accountFailure } : {}),
    ...(diagnostics ? { diagnostics } : {}),
    ...(receipt ? { receipt } : {}),
  };
}

/**
 * Candidate-free proof that the portal runner reached its reliable success
 * boundary: confirmed after submit, or final review before a dry-run click.
 */
export function portalPassFrom({ applyUrl, channel, event, evidence, dryRun, pendingRecovery = null, round = null }) {
  const stage = event?.type === 'submit_succeeded' && !dryRun
    ? 'submitted'
    : event?.type === 'dry_run_ready' && dryRun && evidence?.finalButton
      ? 'final_review'
      : '';
  if (!stage) return null;
  if (event.type === 'submit_succeeded' && !evidence?.finalUrl) return null;
  let host = '';
  try {
    host = new URL(String(applyUrl || '')).hostname;
  } catch {
    return null;
  }
  if (!host) return null;
  const step = Number(evidence?.steps?.length);
  const portalStopKey = stage === 'submitted'
    ? portalStopRecoveryKeyForRoute({ applyUrl, pendingRecovery, round }) : '';
  return {
    host,
    channel: String(channel || '').slice(0, 80),
    step: Number.isSafeInteger(step) && step >= 1 ? step : 0,
    stage,
    ...(Number.isSafeInteger(round) && round >= 1 ? { round } : {}),
    ...(portalStopKey ? { portalStopKey } : {}),
  };
}

/** Serialize the only fields the workflow may use to reconcile portal issues. */
export function portalPassRecord(pass, mode) {
  return {
    host: String(pass?.host || ''),
    channel: String(pass?.channel || ''),
    mode: String(mode || ''),
    step: Number(pass?.step) || 0,
    stage: String(pass?.stage || ''),
    ...(Number.isSafeInteger(pass?.round) && pass.round >= 1 ? { round: pass.round } : {}),
    ...(PORTAL_STOP_KEY_RE.test(String(pass?.portalStopKey || '').trim())
      ? { portalStopKey: String(pass.portalStopKey).trim().toLowerCase() } : {}),
  };
}

export const REASONS = PORTAL_STOP_REASONS;

const code = (value) => `\`${String(value).replace(/`/g, "'")}\``;

/** «, contiene: email» for a field's value shape; nothing for a field without one. */
const valueShapeText = (shape) => {
  const safe = publicValueShape(shape);
  if (!safe) return '';
  const note = safe === 'truncated' ? ' (troncato dal portale al maxlength)'
    : safe === 'changed' ? ' (il portale ha tenuto un valore diverso da quello scritto)'
      : safe.startsWith('mismatch:') ? ` (incoerente: il campo chiede ${safe.slice('mismatch:'.length)})` : '';
  return `, contiene: ${safe}${note}`;
};

/** Title, body and de-duplication key of the issue (one issue per host, reason and page). */
export function stopIssue(report, runUrl = '') {
  const normalizedReason = String(report.reason || '').normalize('NFC').trim().toLowerCase();
  const knownReason = Object.hasOwn(PORTAL_STOP_CODES, normalizedReason);
  const reasonCode = knownReason ? normalizedReason : 'unclassified';
  const reason = knownReason ? (REASONS[normalizedReason] || normalizedReason) : 'motivo non classificato';
  const accountFailure = serializeAccountFailure(report.accountFailure);
  const diagnostics = sanitizePortalStopDiagnostics(report.diagnostics);
  const yesNo = (value) => value === true ? 'sì' : value === false ? 'no' : 'unknown';
  const host = String(report.host || '').trim().toLowerCase();
  const safeHost = isPortalStopHost(host) ? host : 'host-non-classificato';
  const safePath = receiptPath(report.path || '/', (value) => value) || '/';
  const recoveryKey = report.recoveryReady === true
    ? portalStopRecoveryKey({ host, path: safePath, reason: normalizedReason })
    : '';
  const titlePrefix = recoveryKey
    ? `[portal-stop] [recovery-key:${recoveryKey}] `
    : `[portal-stop-unclassified] [source-key:${createHash('sha256')
      .update(`portal-stop-unclassified-v1\n${safeHost}\n${safePath}`)
      .digest('hex')}] `;
  const title = `${titlePrefix}${safeHost}: ${reason} su ${safePath}`.slice(0, 200);
  const lines = [
    '## Il runner del portale si è fermato',
    '',
    ...(recoveryKey ? [`<!-- portal-stop-recovery-key:v1:${recoveryKey} -->`, ''] : []),
    `- **Portale:** ${code(safeHost)}${report.channel ? ` (canale ${code(report.channel)})` : ''}`,
    `- **Pagina:** ${code(safePath)} (passo ${report.step})`,
    `- **Motivo:** ${code(reasonCode)}`,
    ...(!recoveryKey ? [
      '- **Triage:** classificazione automatica non disponibile.',
      '- **Prossimo passo:** verificare manualmente l’evidenza del run e aggiungere un reason code canonico solo dopo averne validato il contratto.',
    ] : []),
    ...(accountFailure ? [`- **Sottocausa account:** ${code(accountFailure.code)} (fase ${code(accountFailure.stage)})`] : []),
    ...(report.bindingGuard ? [`- **Guardia del binding:** ${code(report.bindingGuard)}`] : []),
    `- **Ripiego agentico:** ${report.agent.length ? report.agent.map((item) => `${item.hint} → ${item.status}`).join('; ') : 'non usato'}`,
    ...(runUrl ? [`- **Run:** ${runUrl}`] : []),
    '',
    '### Cosa vedeva il runner',
    '',
    `**Pulsanti:** ${report.buttons.length ? report.buttons.map(code).join(', ') : '—'}`,
    '',
    '**Campi:**',
    ...(report.fields.length ? report.fields.map((field) => `- ${code(field.label || '(senza etichetta)')} — ${field.kind}${field.required ? ', obbligatorio' : ''}${valueShapeText(field.valueShape)}`) : ['- —']),
    '',
    `**Messaggi del modulo:** ${report.errors.length ? report.errors.map(code).join(', ') : '—'}`,
    ...(diagnostics ? [
      '',
      '### Diagnostica tecnica candidate-free',
      '',
      `- **Pagina:** ${code(diagnostics.pageClass)} · **Route:** ${code(diagnostics.routeClass)}`,
      `- **Posting ownership:** ${code(diagnostics.postingOwnership)} · **CTA binding:** ${code(diagnostics.ctaBinding)} · hop/fase: ${Number.isSafeInteger(diagnostics.ctaHop) ? diagnostics.ctaHop : 'unknown'}/${code(diagnostics.ctaPhase)}`,
      `- **Target dopo click:** ${code(diagnostics.postClickTarget)} · osservato: ${yesNo(diagnostics.postClickObserved)}`,
      `- **Superficie applicativa:** ${yesNo(diagnostics.applicationSurface)} · entry posting provata: ${yesNo(diagnostics.postingEntryProven)} · application entry provata: ${yesNo(diagnostics.applicationEntryProven)} · click finale tentato: ${yesNo(diagnostics.finalClickAttempted)}`,
      `- **CTA selezionata:** corrisponde all’entry owned: ${yesNo(diagnostics.selectedActionMatchesOwnedEntry)}`,
      `- **Conteggi:** ${[
        ['campi', diagnostics.fieldCount], ['pulsanti', diagnostics.buttonCount], ['errori', diagnostics.errorCount],
        ['CTA candidate', diagnostics.ctaCandidateCount], ['CTA owned', diagnostics.ctaOwnedCount],
        ['CTA in conflitto', diagnostics.ctaConflictCount], ['CTA ambigue', diagnostics.ctaAmbiguousCount],
      ].filter(([, value]) => Number.isSafeInteger(value)).map(([label, value]) => `${label}=${value}`).join(' · ') || 'non disponibili'}`,
    ] : []),
    ...(report.receipt ? [
      '',
      '### Receipt candidate-free',
      '',
      `- **Path:** ${code(report.receipt.path)}`,
      `- **CTA:** ${code(report.receipt.cta.label)} (${code(report.receipt.cta.fingerprint)})`,
      `- **Job binding:** ${code(report.receipt.binding.status)} via ${code(report.receipt.binding.via)}`,
      `- **Decisione match:** ${code(report.receipt.decision.result)} via ${code(report.receipt.decision.via)}`,
    ] : []),
    '',
    '### Cosa fare',
    '',
    'Insegna al runner (`scripts/assisted-application/lib/portal/`) a superare questa pagina, con un test in `tests/assisted-application-portal*.test.ts` che riproduce i pulsanti e i campi qui sopra.',
    '- L’invio finale resta del runner, dietro la guardia anti-doppio invio (`onBeforeSubmit`): l’agente non lo preme mai.',
    '- Mai inventare una risposta del candidato: ciò che i dati non dicono diventa una domanda per lui.',
    '- Nessun dato personale nei test: i valori del candidato sono stati tolti da questa issue prima della pubblicazione.',
    '',
    recoveryKey
      ? 'Dopo la pubblicazione, il recupero automatico verifica la guardia di invio e riprende i blocchi tecnici certamente non inviati; nessun nuovo invio se il risultato precedente è ambiguo.'
      : 'Questa issue non è collegata al recupero automatico: serve una classificazione umana prima di un’eventuale correzione o riapertura.',
  ];
  return {
    title,
    description: lines.join('\n'),
    dedupKey: titlePrefix,
    ...(recoveryKey ? { recoveryKey } : {}),
  };
}
