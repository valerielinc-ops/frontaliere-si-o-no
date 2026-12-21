// functions/src/assistedApplicationHoldCauses.js: one table from every motive an order can be held for to a label and
// the action the owner panel offers. The codes below are read from the code that writes them, so a motive that is
// born without a label fails here instead of showing up as a blank cell in the owner's queue.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PORTAL_STOP_CODES } from '../functions/src/lib/portalStopCodes.js';
import { REGION_UNSUPPORTED_HOLD, SWISS_RUNNER_OFFLINE_REASON } from '../functions/src/assistedApplicationSwissRunner.js';
import {
  HOLD_CAUSE_CODES, causeByKey, groupStuckByCause, holdCause, stuckCauseFor, stuckSinceMs,
} from '../functions/src/assistedApplicationHoldCauses.js';
import { nextStepFor } from '../services/assistedApplicationNextStep';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1]);

// Event names that appear on the same lines as the codes but are not codes.
const NOT_EVENT_NAMES = new Set(['submit_failed', 'draft_failed', 'submit_succeeded', 'submit_handoff', 'submit_needs_candidate']);

function writtenHolds(): string[] {
  const flow = source('functions/src/assistedApplicationFlow.js');
  const runnerFiles = [
    'scripts/assisted-application/lib/submit.mjs',
    'scripts/assisted-application/lib/portal/portal.mjs',
    'scripts/assisted-application/agent.mjs',
    'scripts/assisted-application/report-runner-failure.mjs',
  ].map(source);
  const codes = new Set<string>();
  const add = (values: string[]) => values.forEach((value) => codes.add(value));

  // The flow: its own holds, the owner red flags and the sends of unknown outcome.
  add(all(flow, /heldBy\s*[:=]\s*\[\s*'([a-z_]+)'/g));
  add(all(flow, /\bowner\.push\('([a-z_]+)'\)/g));
  for (const set of all(flow, /AMBIGUOUS_SUBMIT_HOLDS = new Set\(\[([^\]]+)\]\)/g)) add(all(set, /'([a-z_]+)'/g));
  // Portal stops: the public vocabulary and the recovery contract's namespaced holds.
  add(Object.keys(PORTAL_STOP_CODES));
  add(all(source('functions/src/lib/portalStopCodes.js'), /'(?:portal|transport):([a-z_]+)'/g));
  add([REGION_UNSUPPORTED_HOLD, `portal:${SWISS_RUNNER_OFFLINE_REASON}`]);
  for (const text of runnerFiles) {
    // Every code on the line that reports a failed submit: `error: 'x'`, ternaries of codes included.
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      const at = line.search(/type: (?:mode === 'draft' \? 'draft_failed' : )?'submit_failed'/);
      if (at < 0) return;
      // Only what follows the event type (a `claim.status === 'in_flight'` before it is no code). A ternary that
      // runs on to the next line (report-runner-failure.mjs) has no closing brace yet.
      const tail = line.slice(at);
      const window = tail.includes('}') ? tail : `${tail}\n${lines[index + 1] || ''}`;
      add(all(window, /'([a-z]+(?:_[a-z]+)+(?::[a-z_]+)?)'/g).filter((code) => !NOT_EVENT_NAMES.has(code)));
    });
    add(all(text, /\bhandoff\(\s*'([a-z_]+)'/g));
    add(all(text, /type: 'submit_handoff', reason: '([a-z_]+)'/g));
  }
  add(all(runnerFiles[0], /throw new Error\('([a-z_]+)'\)/g));
  add(all(source('functions/src/assistedApplicationSubmissionGuard.js'), /throw new Error\('(submission_receipt_invalid)'\)/g));
  add(all(source('scripts/assisted-application/reconcile-portal-code.mjs'), /heldBy = \['(?:portal:)?([a-z_]+)'\]/g));
  // Namespaced and bare codes both resolve; the namespace is not part of the motive.
  return [...codes].map((code) => code.replace(/^(?:portal|transport):/, '')).sort();
}

describe('every motive an order can be held for has a label', () => {
  const codes = writtenHolds();

  it('reads the motives from the code that writes them', () => {
    // A scan that found nothing would make the test below vacuous.
    expect(codes.length).toBeGreaterThan(60);
    expect(codes).toEqual(expect.arrayContaining([
      'unpredicted_ats_field', 'portal_ambiguous', 'email_ambiguous', 'submission_receipt_invalid', 'portal_antibot_ambiguous',
      'captcha', 'account', 'swiss_runner_offline', 'draft_failed', 'max_rounds', 'email_provider_unavailable',
    ]));
  });

  it.each(codes)('%s is labelled', (code) => {
    const cause = holdCause(code);
    expect(cause.known, `${code} has no entry in assistedApplicationHoldCauses.js`).toBe(true);
    expect(cause.label.length).toBeGreaterThan(3);
    expect(cause.action.length).toBeGreaterThan(3);
  });

  it('labels the namespaced forms the flow persists the same way', () => {
    expect(holdCause('portal:captcha')).toMatchObject({ key: 'captcha', known: true });
    expect(holdCause('transport:codex_usage_limit')).toMatchObject({ key: 'codex_usage_limit', known: true });
    expect(holdCause('Portal: Captcha').key).toBe('captcha');
  });

  it('labels every entry of the table with a non-empty text', () => {
    for (const code of HOLD_CAUSE_CODES) {
      const cause = causeByKey(code);
      expect(cause.known).toBe(true);
      expect(cause.label.trim()).not.toBe('');
      expect(cause.action.trim()).not.toBe('');
    }
  });

  it('labels what can go wrong with the charge of a send-then-pay order', () => {
    expect(causeByKey('charge_held')).toMatchObject({ known: true, label: 'Addebito da decidere' });
    expect(causeByKey('charge_unknown')).toMatchObject({ known: true, label: 'Esito dell’addebito incerto' });
  });

  it('says why a charge is held, in the words of the reason the charge writes', () => {
    const held = (reason: string) => stuckCauseFor(orderOf({ state: 'submitted' }, { submissionStatus: 'submitted', paymentOption: 'on_submission', paymentStatus: 'authorized', submissionCharge: { status: 'held', reason } }));
    expect(held('submitted_via_postal')).toMatchObject({ known: true, label: 'Addebito trattenuto: spedita per posta' });
    expect(held('authorization_missing')).toMatchObject({ known: true, label: 'Addebito trattenuto: consenso all’importo mancante' });
    expect(held('provider_rejected_422')).toMatchObject({ known: true });
    expect(held('closed_withdrawn')?.key).toBe('charge_held');
    expect(held('a_motive_nobody_labelled')?.key).toBe('charge_held');
    expect(held('submitted_via_postal')?.action.trim()).not.toBe('');
  });

  it('reads the held charge the payment PR will produce', () => {
    expect(holdCause('charge_failed')).toMatchObject({ known: true, label: 'Addebito rifiutato' });
  });

  it('keeps a free tail under its cause and every account flavour under the account', () => {
    expect(holdCause('cv_unavailable:cv_type_unknown').key).toBe('cv_unavailable');
    expect(holdCause('requirement_context_changed:prepared_photo_not_persisted').key).toBe('requirement_context_changed');
    expect(holdCause('portal:account_something_new').key).toBe('account');
    expect(holdCause('question:school_grades').key).toBe('candidate_answers');
    expect(holdCause('document:passport_photo').key).toBe('candidate_documents');
  });

  it('labels a document stop with the instructions for the owner', () => {
    expect(holdCause('apply_url_is_document')).toMatchObject({
      known: true,
      label: "L'indirizzo di candidatura è un file da scaricare (PDF, Word o simile), non un modulo: verificare nel bando come candidarsi",
    });
  });

  it('never leaves an unknown motive empty', () => {
    const unknown = holdCause('portal:brand_new_stop');
    expect(unknown).toMatchObject({ known: false, label: 'Causa non riconosciuta: portal:brand_new_stop', key: 'unknown:portal:brand_new_stop' });
    expect(holdCause('').label).toBe('Causa non riconosciuta: vuoto');
    expect(holdCause(undefined).known).toBe(false);
    expect(holdCause('a'.repeat(200)).label.length).toBeLessThan(90);
  });
});

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
const HOUR = 60 * 60 * 1000;
let counter = 0;
const orderOf = (flow: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => ({
  orderId: `ord-${counter += 1}`,
  submissionStatus: 'in_progress',
  hasCv: true,
  paidAt: new Date(NOW - 72 * HOUR).toISOString(),
  automation: flow ? { flow: { heldBy: [], deadlineAt: null, history: [], ...flow } } : null,
  ...extra,
});

describe('the stuck cause of an order', () => {
  it('names the reason an order waits, and is null where nobody has to act', () => {
    expect(stuckCauseFor(orderOf({ state: 'owner_takeover', heldBy: ['portal_ambiguous'] }))?.key).toBe('portal_ambiguous');
    expect(stuckCauseFor(orderOf({ state: 'owner_takeover', heldBy: ['portal:captcha'] }))?.key).toBe('captcha');
    expect(stuckCauseFor(orderOf({ state: 'owner_takeover', heldBy: ['unpredicted_ats_field'] }))?.key).toBe('unpredicted_ats_field');
    expect(stuckCauseFor(orderOf({ state: 'operator_expedited_review', heldBy: ['unpredicted_ats_field'] }))?.key).toBe('unpredicted_ats_field');
    expect(stuckCauseFor(orderOf({ state: 'owner_takeover', heldBy: [] }))?.key).toBe('retry_or_complete');
    expect(stuckCauseFor(orderOf({ state: 'owner_takeover', heldBy: ['charge_failed'] }))?.label).toBe('Addebito rifiutato');
    expect(stuckCauseFor(orderOf({ state: 'candidate_review', heldBy: ['question:a'] }))?.key).toBe('candidate_answers');
    expect(stuckCauseFor(orderOf({ state: 'candidate_review', heldBy: ['document:cv'] }))?.key).toBe('candidate_documents');
    expect(stuckCauseFor(orderOf(null, { hasCv: false }))?.key).toBe('waiting_cv');
    expect(stuckCauseFor(orderOf(null, { hasCv: false, candidateStaleArchivedAt: '2026-11-01T00:00:00Z' }))?.key).toBe('archived_waiting_cv');
    expect(stuckCauseFor(orderOf(null))?.key).toBe('not_started');
    expect(stuckCauseFor(orderOf({ state: 'submitting' }))).toBeNull();
    expect(stuckCauseFor(orderOf({ state: 'submitted' }, { submissionStatus: 'submitted' }))).toBeNull();
    expect(stuckCauseFor(orderOf({ state: 'wholly_new_state' }))).toMatchObject({ known: false, label: 'Causa non riconosciuta: stato wholly_new_state' });
  });

  it('keeps a held, unknown or failed charge in the queue, also after the application left', () => {
    const charged = (status: string, extra: Record<string, unknown> = {}) => orderOf(
      { state: 'submitted' }, { submissionStatus: 'submitted', paymentOption: 'on_submission', paymentStatus: 'charge_failed', submissionCharge: { status }, ...extra },
    );
    expect(stuckCauseFor(charged('held'))?.label).toBe('Addebito da decidere');
    expect(stuckCauseFor(charged('unknown'))?.label).toBe('Esito dell’addebito incerto');
    expect(stuckCauseFor(charged('failed'))?.label).toBe('Addebito rifiutato');
    expect(stuckCauseFor(orderOf({ state: 'submitted' }, { submissionStatus: 'submitted', submissionCharge: { status: 'held' } }))?.key).toBe('charge_held');
    for (const status of ['not_due', 'scheduled', 'charging', 'retry_wait', 'succeeded']) {
      expect(stuckCauseFor(orderOf({ state: 'submitted' }, { submissionStatus: 'submitted', paymentStatus: 'paid', submissionCharge: { status } })), status).toBeNull();
    }
    // A refunded order is closed whatever its charge said.
    expect(stuckCauseFor(orderOf(null, { submissionStatus: 'refunded', paymentStatus: 'refunded', submissionCharge: { status: 'held' } }))).toBeNull();
    const groups = groupStuckByCause([charged('held'), charged('held'), charged('unknown')], NOW);
    expect(groups.map((group) => [group.label, group.count])).toEqual([['Addebito da decidere', 2], ['Esito dell’addebito incerto', 1]]);
  });

  it('agrees with the next-step groups: stuck unless the order is done or the robot is on it', () => {
    const retryAt = NOW + HOUR;
    const cases: Array<[string, Record<string, unknown> | null, Record<string, unknown>?]> = [
      ['takeover ambiguous', { state: 'owner_takeover', heldBy: ['email_ambiguous'] }],
      ['takeover account', { state: 'owner_takeover', heldBy: ['portal:account_create_unanswered'] }],
      ['takeover page', { state: 'owner_takeover', heldBy: ['portal:next_disabled'] }],
      ['takeover auto retry', { state: 'owner_takeover', heldBy: ['portal:portal_needs_candidate'], portalAutoRetryAt: retryAt }],
      ['takeover facts', { state: 'owner_takeover', heldBy: ['fact_check_not_acknowledged'] }],
      ['takeover posting closed', { state: 'owner_takeover', heldBy: ['posting_closed'] }],
      ['takeover draft failed', { state: 'owner_takeover', heldBy: ['draft_failed'] }],
      ['owner review facts', { state: 'owner_review', heldBy: ['fact_check'] }],
      ['owner review held', { state: 'owner_review', heldBy: ['legitimacy'] }],
      ['owner review', { state: 'owner_review', heldBy: [] }],
      ['candidate approval', { state: 'candidate_review', heldBy: [] }],
      ['candidate portal', { state: 'needs_candidate_action', heldBy: ['question:x'] }],
      ['candidate handoff', { state: 'candidate_handoff', heldBy: ['owner_handoff'] }],
      ['drafting', { state: 'drafting' }],
      ['submitting', { state: 'submitting' }],
      ['failed', { state: 'failed' }],
      ['submitted', { state: 'submitted' }, { submissionStatus: 'submitted' }],
      ['withdrawn', { state: 'withdrawn' }],
      ['blocked', null, { submissionStatus: 'blocked' }],
      ['refunded', null, { submissionStatus: 'refunded' }],
      ['no cv', null, { hasCv: false }],
      ['not started', null],
    ];
    for (const [name, flow, extra] of cases) {
      const order = orderOf(flow, extra);
      const group = nextStepFor(order as any, NOW).group;
      const cause = stuckCauseFor(order);
      expect(Boolean(cause), `${name}: group ${group}`).toBe(group !== 'done' && group !== 'robot');
    }
  });

  it('groups the stuck orders by cause with a count, the oldest wait and the action, biggest first', () => {
    const orders = [
      orderOf({ state: 'owner_takeover', heldBy: ['portal:captcha'], heldSince: NOW - 5 * HOUR }),
      orderOf({ state: 'owner_takeover', heldBy: ['portal:captcha'], heldSince: NOW - 50 * HOUR }),
      orderOf({ state: 'owner_takeover', heldBy: ['portal_ambiguous'], heldSince: NOW - 2 * HOUR }),
      orderOf({ state: 'owner_takeover', heldBy: ['portal:brand_new_stop'], heldSince: NOW - HOUR }),
      orderOf({ state: 'submitting' }),
      orderOf({ state: 'submitted' }, { submissionStatus: 'submitted' }),
    ];
    const groups = groupStuckByCause(orders, NOW);
    expect(groups.map((group) => [group.key, group.count])).toEqual([
      ['captcha', 2], ['portal_ambiguous', 1], ['unknown:portal:brand_new_stop', 1],
    ]);
    expect(groups[0]).toMatchObject({ label: 'CAPTCHA sul portale', oldestAgeMs: 50 * HOUR });
    expect(groups[0].action).toContain('Compila con l’estensione');
    expect(groups[0].orderIds).toHaveLength(2);
    expect(groups[2].label).toBe('Causa non riconosciuta: portal:brand_new_stop');
  });

  it('dates the wait from the hold, the state change, or the payment', () => {
    expect(stuckSinceMs(orderOf({ state: 'owner_takeover', heldSince: NOW - HOUR }))).toBe(NOW - HOUR);
    expect(stuckSinceMs(orderOf({ state: 'owner_takeover', history: [{ at: NOW - 9 * HOUR, event: 'x', state: 'submitting' }, { at: NOW - 8 * HOUR, event: 'y', state: 'owner_takeover' }] }))).toBe(NOW - 8 * HOUR);
    expect(stuckSinceMs(orderOf(null))).toBe(NOW - 72 * HOUR);
  });
});
