import { describe, expect, it, vi } from 'vitest';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({ getRemoteConfigValue: vi.fn(async () => '') }));

const {
  CANDIDATE_REMINDER_BEFORE_MS,
  CANDIDATE_REVIEW_MS,
  HELD_OWNER_NOTICE_AFTER_MS,
  HELD_REMINDERS_AFTER_MS,
  MAX_RUN_ATTEMPTS,
  MAX_REVIEW_ROUNDS,
  OWNER_REVIEW_MS,
  PORTAL_AUTO_RETRY_DELAYS_MS,
  URGENT_FIELD_DISPATCH_TIMEOUT_MS,
  canOwnerHandoffToCandidate,
  evaluateRedFlags,
  isTransientRunError,
  transition,
  roundWasSent,
} = await import('../functions/src/assistedApplicationFlow.js');
const { mintReviewToken, verifyReviewToken } = await import('../functions/src/assistedApplicationReviewToken.js');
const { rememberCandidateAnswerHistory } = await import('../functions/src/assistedApplicationCandidateEdits.js');
const { TRANSPORT_AUTO_RETRY_DELAYS_MS, SWISS_EGRESS_NETWORK_RECOVERY_VERSION, portalRetryDueAt } = await import('../functions/src/assistedApplicationPortalRetryPolicy.js');
const { operationalDefaultAnswer } = await import('../functions/src/assistedApplicationOperationalAnswers.js');

const T0 = Date.UTC(2026, 8, 30, 8, 0, 0);
const cleanDraft = {
  verdict: 'good',
  job: { source: 'job_detail' },
  channel: { type: 'lever' },
  factCheck: { ok: true, unsupported: [] },
  questions: [],
};

describe('files of the candidate the form had no field for', () => {
  it('tells the owner once the application has left, and only then', () => {
    const flow = { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, requestedAt: T0, attempts: 1 } };
    const sent = (extra = {}) => transition(flow, { type: 'submit_succeeded', receiptId: 'a'.repeat(40), ...extra }, { draft: cleanDraft, nowMs: T0 });
    expect(sent({ documentsLeft: 2 })).toMatchObject({ flow: { state: 'submitted' }, effects: [{ type: 'mark_submitted' }, { type: 'email', kind: 'owner_documents_left', count: 2 }] });
    expect(sent().effects).toEqual([{ type: 'mark_submitted' }]);
  });

  it('marks a draft stopped by an unreadable CV, and clears the mark with any other failure', () => {
    const drafting = { state: 'drafting', round: 1, dispatch: { mode: 'draft', round: 1, requestedAt: T0, attempts: 1 } };
    const failed = (error: string, flow: any = drafting) => transition(flow, { type: 'draft_failed', error }, { draft: null, nowMs: T0 }).flow;
    expect(failed('cv_unreadable:xlsx')).toMatchObject({ state: 'owner_takeover', draftFailureKind: 'cv_unreadable' });
    expect(failed('cv_unavailable:not_found', { ...drafting, draftFailureKind: 'cv_unreadable' }).draftFailureKind).toBeNull();
  });
});

describe('paper-only applications and unread postings', () => {
  const draft = { ...cleanDraft, round: 1, submissionMethod: { method: 'postal' } };
  const flow = { state: 'candidate_review', round: 1, deadlineAt: T0 };
  const postalSubmission = { enabled: true };

  it.each(['postal', 'in_person'])('holds %s until acknowledged or a postal package is enabled', (method) => {
    const posting = { ...draft, submissionMethod: { method } };
    expect(evaluateRedFlags(posting).owner).toEqual(['postal_submission_missing']);
    expect(evaluateRedFlags({ ...posting, acknowledgedFlags: { paper_only: T0 } }).owner).toEqual([]);
    expect(evaluateRedFlags(posting, {}, {}, {}, { postalSubmission }).owner).toEqual([]);
  });

  it('holds an unread employer page once, unless acknowledged or postal', () => {
    const unread = { ...cleanDraft, channel: { type: 'employer_site' }, portalPreRead: { readerError: 'download' } };
    expect(evaluateRedFlags(unread).owner).toEqual(['channel_unknown']);
    expect(evaluateRedFlags({ ...unread, acknowledgedFlags: { channel_unknown: T0 } }).owner).toEqual([]);
    expect(evaluateRedFlags(unread, {}, {}, {}, { postalSubmission }).owner).toEqual([]);
    expect(evaluateRedFlags({ ...unread, channel: { type: 'unknown' } }).owner).toEqual(['channel_unknown']);
    expect(evaluateRedFlags({ ...unread, portalPreRead: { readerError: 'timeout' } }).owner).toEqual([]);
  });

  it('refuses owner approval, returns candidate approval and expiry to the owner, and hands active packages over', () => {
    expect(transition({ ...flow, state: 'owner_review' }, { type: 'owner_approve' }, { draft, nowMs: T0 }))
      .toMatchObject({ ignored: 'owner_flags_open', effects: [] });
    for (const type of ['tick', 'candidate_approve']) {
      const result = transition(flow, { type }, { draft, nowMs: T0 });
      expect(result.flow).toMatchObject({ state: 'owner_review', heldBy: ['postal_submission_missing'] });
      expect(result.effects.map((effect: any) => effect.type)).toEqual(['email']);
      expect(transition({ ...flow, postalSubmission }, { type }, { draft, nowMs: T0 }).flow.state).toBe('candidate_handoff');
    }
    const acknowledged = { ...draft, acknowledgedFlags: { paper_only: T0 } };
    expect(transition(flow, { type: 'candidate_approve' }, { draft: acknowledged, nowMs: T0 }).flow.state).toBe('submitting');
  });

  it.each(['owner_retry_submit', 'portal_auto_retry'])('refuses %s on a previously approved round', (type) => {
    const stopped = { state: 'owner_takeover', round: 1, dispatch: { mode: 'submit', round: 1 }, heldBy: ['portal:portal_needs_candidate'], portalAutoRetryAt: T0 };
    expect(transition(stopped, { type }, { draft, nowMs: T0 })).toMatchObject({ ignored: 'postal_submission_missing', effects: [] });
    expect(transition({ ...stopped, postalSubmission }, { type }, { draft, nowMs: T0 }))
      .toMatchObject({ ignored: 'postal_submission_requires_candidate', effects: [] });
  });

  it('blocks alias and transient redispatches and resumes requiring candidate answers', () => {
    const dispatch = { mode: 'submit', round: 1, attempts: 1 };
    const submitting = { state: 'submitting', round: 1, aliasReadyAt: T0, dispatch };
    for (const event of [{ type: 'alias_ready' }, { type: 'submit_failed', error: 'ETIMEDOUT' }]) {
      expect(transition(submitting, event, { draft, nowMs: T0 })).toMatchObject({ ignored: 'postal_submission_missing', effects: [] });
    }
    const question = { id: 'legacy_answer', source: 'portal', question: 'Which section?', required: true };
    const waiting = { state: 'needs_candidate_action', round: 1, dispatch, heldBy: ['question:legacy_answer'] };
    const context = { draft: { ...draft, questions: [question] }, answers: { legacy_answer: 'A' }, nowMs: T0 };
    expect(transition(waiting, { type: 'candidate_answers' }, context).flow.state).toBe('owner_review');
    expect(transition(waiting, { type: 'tick' }, context).effects).toEqual([]);
  });

  it.each([
    { id: 'match_experience', source: 'match', question: 'Describe your experience.', type: 'text', required: true },
    { id: 'portal_privacy_notice', source: 'portal', question: 'I have read and accept the Privacy Policy. *',
      applicationQuestion: 'I have read and accept the Privacy Policy. *', type: 'checkbox', required: true },
  ])('blocks an immediate portal replay for $id', (question) => {
    const submitting = { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } };
    expect(transition(submitting, { type: 'submit_needs_candidate', questions: [question] },
      { draft: { ...draft, questions: [question] }, nowMs: T0 }))
      .toMatchObject({ ignored: 'postal_submission_missing', effects: [] });
  });
});

describe('draft failures', () => {
  // Trial run 2026-09-30: round 2 went to the owner on "codex auth broker rejected the request; codex timed out".
  const brokerError = 'codex auth broker rejected the request_ codex timed out after <number>ms';

  it('retries a transient failure, and hands over after the last attempt or on a real error', () => {
    const regenerating = { state: 'regenerating', round: 2, dispatch: { mode: 'draft', round: 2, attempts: 1 } };
    const retry = transition(regenerating, { type: 'draft_failed', error: brokerError }, { draft: cleanDraft, nowMs: T0 });
    expect(retry.flow.state).toBe('regenerating');
    expect(retry.effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'transient_retry', attempts: 2 }]);

    const last = transition({ ...regenerating, dispatch: { ...regenerating.dispatch, attempts: MAX_RUN_ATTEMPTS } }, { type: 'draft_failed', error: brokerError }, { draft: cleanDraft, nowMs: T0 });
    expect(last.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['draft_failed'] });
    expect(last.effects).toEqual([{ type: 'email', kind: 'owner_takeover', reason: brokerError, stage: 'draft', attempts: MAX_RUN_ATTEMPTS }]);

    const real = transition(regenerating, { type: 'draft_failed', error: 'cv_unavailable:not_found' }, { draft: cleanDraft, nowMs: T0 });
    expect(real.flow.state).toBe('owner_takeover');
  });

  it('knows which errors another run can fix', () => {
    for (const error of [brokerError, 'codex_http_503', 'rate_limit', 'ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN', 'model overloaded', 'portal_question_localization_unavailable', 'requirement_context_changed']) {
      expect(isTransientRunError(error)).toBe(true);
    }
    // runner_timeout: the watchdog already re-dispatched the silent run; codex_http_429 routes through usage-limit backoff.
    for (const error of ['cv_unavailable:not_found', 'posting_unreadable', 'invalid_profile', 'runner_timeout', 'codex_http_400', 'codex_http_429', '']) {
      expect(isTransientRunError(error)).toBe(false);
    }
  });

  it('runs a submission again after a transient failure, never after an ambiguous one', () => {
    const submitting = { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } };
    const retry = transition(submitting, { type: 'submit_failed', error: brokerError }, { draft: cleanDraft, nowMs: T0 });
    expect(retry.flow.state).toBe('submitting');
    expect(retry.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'transient_retry', attempts: 2 }]);

    const contextRetry = transition(submitting, { type: 'submit_failed', error: 'requirement_context_changed' }, { draft: cleanDraft, nowMs: T0 });
    expect(contextRetry.flow.state).toBe('submitting');
    expect(contextRetry.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'transient_retry', attempts: 2 }]);
    const contextRetryExhausted = transition({ ...submitting, dispatch: { ...submitting.dispatch, attempts: MAX_RUN_ATTEMPTS } },
      { type: 'submit_failed', error: 'requirement_context_changed' }, { draft: cleanDraft, nowMs: T0 });
    expect(contextRetryExhausted.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['requirement_context_changed'] });

    // A reasoned code: a change that can clear retries (bounded), a deterministic one goes straight to the owner.
    for (const reason of ['flow_changed', 'draft_changed', 'order_changed', 'execution_superseded', 'prepared_photo_not_persisted']) {
      const error = `requirement_context_changed:${reason}`;
      expect(isTransientRunError(error)).toBe(true);
      expect(transition(submitting, { type: 'submit_failed', error }, { draft: cleanDraft, nowMs: T0 }).effects)
        .toEqual([{ type: 'dispatch', mode: 'submit', reason: 'transient_retry', attempts: 2 }]);
      expect(transition({ ...submitting, dispatch: { ...submitting.dispatch, attempts: MAX_RUN_ATTEMPTS } }, { type: 'submit_failed', error }, { draft: cleanDraft, nowMs: T0 }).flow)
        .toMatchObject({ state: 'owner_takeover', heldBy: [error] });
    }
    for (const reason of ['ambiguous_identity', 'order_closed', 'submission_started', 'draft_not_ready', 'flow_not_submitting']) {
      const error = `requirement_context_changed:${reason}`;
      expect(isTransientRunError(error)).toBe(false);
      const direct = transition(submitting, { type: 'submit_failed', error }, { draft: cleanDraft, nowMs: T0 });
      expect(direct.flow).toMatchObject({ state: 'owner_takeover', heldBy: [error] });
      expect(direct.effects).toEqual([expect.objectContaining({ type: 'email', kind: 'owner_takeover', reason: error })]);
    }

    const last = transition({ ...submitting, dispatch: { ...submitting.dispatch, attempts: MAX_RUN_ATTEMPTS } }, { type: 'submit_failed', error: 'Timeout 30000ms exceeded' }, { draft: cleanDraft, nowMs: T0 });
    expect(last.flow.state).toBe('owner_takeover');
    expect(last.effects).toEqual([{ type: 'email', kind: 'owner_takeover', reason: 'Timeout 30000ms exceeded', stage: 'submit', attempts: MAX_RUN_ATTEMPTS }]);

    // The application may have reached the employer: the owner checks first.
    for (const error of ['email_ambiguous', 'portal_ambiguous', 'submission_receipt_invalid', 'email_failed', 'portal_validation', 'runner_timeout']) {
      const step = transition(submitting, { type: 'submit_failed', error }, { draft: cleanDraft, nowMs: T0 });
      expect(step.flow).toMatchObject({ state: 'owner_takeover', heldBy: [error] });
    }
  });
});

describe('red flags', () => {
  it('separates what only Valerie can clear from what only the candidate can answer', () => {
    expect(evaluateRedFlags(cleanDraft)).toEqual({ owner: [], candidate: [], documents: [] });
    const flags = evaluateRedFlags({
      ...cleanDraft,
      verdict: 'poor',
      factCheck: { ok: false, unsupported: [{ kind: 'number', token: '7' }] },
      channel: { type: 'unknown' },
      questions: [
        { id: 'permit', required: true },
        { id: 'salary', required: true },
        { id: 'hobby', required: false },
      ],
    }, { salary: 'CHF 80k' });
    // A verdict «poor» is no owner flag any more: the candidate is told on the review page.
    expect(flags).toEqual({ owner: ['fact_check', 'channel_unknown'], candidate: ['permit'], documents: [] });
  });

  it('applies the owner data-processing consent default while preserving an explicit refusal', () => {
    const draft = {
      ...cleanDraft,
      questions: [{ id: 'portal_privacy_consent', source: 'portal', question: 'Acconsenti al trattamento dei tuoi dati personali?',
        required: true, requiresAffirmativeConsent: true, type: 'yes_no', options: ['Sì', 'No'] }],
    };
    for (const answer of ['No', 'I don’t agree', 'I cannot accept']) {
      expect(evaluateRedFlags(draft, { portal_privacy_consent: answer }).candidate).toEqual(['portal_privacy_consent']);
    }
    expect(evaluateRedFlags(draft).candidate).toEqual([]);
    expect(evaluateRedFlags(draft, { portal_privacy_consent: 'Sì' }).candidate).toEqual([]);
  });

  it('does not ask the candidate to accept an application privacy notice already covered by policy', () => {
    const privacyNotice = {
      id: 'portal_privacy_notice', source: 'portal',
      question: 'I have read and accept the Privacy Policy. *',
      applicationQuestion: 'I have read and accept the Privacy Policy. *',
      type: 'checkbox', required: true,
    };
    const draft = { ...cleanDraft, questions: [privacyNotice] };
    expect(operationalDefaultAnswer(privacyNotice)).toMatchObject({ value: 'true', topic: 'application_privacy_notice' });
    const result = transition(
      { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } },
      { type: 'submit_needs_candidate', questions: [privacyNotice] },
      { draft, nowMs: T0 },
    );
    expect(result.flow.state).toBe('submitting');
    expect(result.flow.heldBy).not.toContain('question:portal_privacy_notice');
    expect(result.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);
  });

  it('clears a known applicant email confirmation while still waiting for an unknown date of birth', () => {
    const order = {
      applicantEmail: 'candidate@example.test',
      candidateAlias: { active: true, address: 'alias@example.test' },
    };
    const draft = {
      ...cleanDraft,
      questions: [
        { id: 'portal_email_confirmation', source: 'portal', question: 'Confirm email address', type: 'text', required: true },
        { id: 'portal_birth_date', source: 'portal', question: 'What is your date of birth?', type: 'date', required: true },
      ],
    };
    expect(evaluateRedFlags(draft, {}, {}, {}, null, order).candidate).toEqual(['portal_birth_date']);

    const waiting = { state: 'needs_candidate_action', round: 1, heldBy: ['question:portal_email_confirmation', 'question:portal_birth_date'] };
    expect(transition(waiting, { type: 'candidate_answers' }, { order, draft, answers: {}, nowMs: T0 }).ignored).toBe('questions_open');
    const resumed = transition(waiting, { type: 'candidate_answers' }, {
      order, draft, answers: { portal_birth_date: '1990-01-01' }, nowMs: T0,
    });
    expect(resumed.flow.state).toBe('submitting');
    expect(resumed.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'candidate_answered' }]);
  });

  it('does not hold a legacy draft on a language question already answered by a complete CV list', () => {
    const draft = {
      ...cleanDraft,
      profile: { languages: [
        { language: 'English', level: 'C1' },
        { language: 'Italian', level: 'C2' },
        { language: 'French', level: 'B2' },
        { language: 'Spanish', level: 'C1' },
      ] },
      factSources: { text: 'Languages\nEnglish C1\nItalian C2\nFrench B2\nSpanish C1' },
      questions: [{ id: 'german_level', question: 'Do you speak German? If so, how would you describe your proficiency level?', required: true }],
    };
    expect(evaluateRedFlags(draft).candidate).toEqual([]);
  });

  it('releases an old candidate review hold when its last required question is now answered by the CV', () => {
    const draft = {
      ...cleanDraft,
      profile: { languages: [
        { language: 'English', level: 'C1' },
        { language: 'Italian', level: 'C2' },
        { language: 'French', level: 'B2' },
        { language: 'Spanish', level: 'C1' },
      ] },
      factSources: { text: 'Languages\nEnglish C1\nItalian C2\nFrench B2\nSpanish C1' },
      questions: [{ id: 'german_level', question: 'Do you speak German? If so, how would you describe your proficiency level?', required: true }],
    };
    const resolved = transition({
      state: 'candidate_review', round: 1, heldBy: ['question:german_level'],
      heldSince: T0, reminderAt: T0 + HELD_REMINDERS_AFTER_MS[0],
    }, { type: 'tick' }, { draft, nowMs: T0 + HELD_REMINDERS_AFTER_MS[0] });
    expect(resolved.flow).toMatchObject({ state: 'candidate_review', heldBy: [], deadlineAt: T0 + HELD_REMINDERS_AFTER_MS[0] + CANDIDATE_REVIEW_MS });
    expect(resolved.effects).toEqual([]);
  });

  // Owner decision 2026-10-03: a profile that is not a full match goes on, the candidate reads why.
  it('a profile that misses a must-have no longer stops at the owner', () => {
    const poor = { ...cleanDraft, verdict: 'poor' };
    expect(evaluateRedFlags(poor).owner).toEqual([]);
    const ready = transition({ state: 'drafting', round: 1 }, { type: 'draft_ready' }, { draft: poor, nowMs: T0 });
    expect(ready.flow).toMatchObject({ state: 'candidate_review', heldBy: [], deadlineAt: T0 + CANDIDATE_REVIEW_MS });
    expect(ready.effects).toEqual([{ type: 'email', kind: 'candidate_review', held: false, round: 1 }]);
    // A clean draft does not spend an hour waiting for the owner before the candidate can review it.
    const passed = transition(ready.flow, { type: 'tick' }, { draft: poor, nowMs: T0 + CANDIDATE_REVIEW_MS });
    expect(passed.flow.state).toBe('submitting');
    // An order the old flag still holds is approved without a tick.
    const held = transition({ state: 'owner_review', round: 1, heldBy: ['knock_out'], deadlineAt: null }, { type: 'owner_approve' }, { draft: poor, nowMs: T0 });
    expect(held.flow.state).toBe('candidate_review');
  });

  it('an acknowledged warning no longer holds the flow', () => {
    expect(evaluateRedFlags({
      ...cleanDraft,
      verdict: 'poor',
      knockOutAcknowledgedAt: T0,
      factCheck: { unsupported: [{ kind: 'number' }] },
      factCheckAcknowledgedAt: T0,
    }).owner).toEqual([]);
  });
});

describe('matcher-only experience questions do not hold portal submission', () => {
  it('resolves known EU passport fields and a complete CV without Big Four experience without requesting candidate action', () => {
    const passportBinary = {
      id: 'portal_passport_family', source: 'portal', question: 'Do you hold a Swiss/EU/EFTA passport?',
      applicationQuestion: 'Do you hold a Swiss/EU/EFTA passport?', type: 'yes_no', options: ['Yes', 'No'], required: true,
    };
    const passportType = {
      id: 'portal_passport_type', source: 'portal', question: 'Type of valid passport (select an option)',
      applicationQuestion: 'Type of valid passport (select an option)', type: 'choice',
      options: ['EU/EFTA passport', 'Swiss passport', 'Other'], required: true,
    };
    const matcherExperience = {
      id: 'matcher_consulting_history', source: 'match', type: 'text', required: true, options: [],
      question: 'Hai maturato esperienza in una società di consulenza Big Four o in un ambiente equivalente? Indica organizzazione, ruolo e periodo.',
    };
    const cvText = [
      'Work Experience', '2018 – 2024 Warehouse Operator, Beta Logistics, Example City',
      'Education', 'Vocational diploma',
    ].join('\n');
    const draft = {
      ...cleanDraft,
      profile: { nationality: 'Italian', experience: [
        { kind: 'job', role: 'Warehouse Operator', employer: 'Beta Logistics', location: 'Example City', start: '2018', end: '2024' },
      ] },
      factSources: { text: cvText },
      questions: [passportBinary, passportType, matcherExperience],
    };
    const event = {
      type: 'submit_needs_candidate',
      questions: [passportBinary, passportType, matcherExperience],
      questionDetails: [passportBinary, passportType],
      documents: [],
    };
    const step = transition(
      { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } },
      event,
      { draft, nowMs: T0 },
    );
    expect(evaluateRedFlags(draft).candidate).toEqual([]);
    expect(step.flow).toMatchObject({ state: 'submitting', heldBy: [] });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);
    expect(step.effects).not.toContainEqual({ type: 'email', kind: 'candidate_action_needed' });
  });

  it('retries one legacy matcher-only stop without asking the candidate', () => {
    const draft = { ...cleanDraft, questions: [{ id: 'match_experience', source: 'match', question: 'Describe your experience.', type: 'text', required: true }] };
    const step = transition(
      { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } },
      { type: 'submit_needs_candidate', questions: [{ id: 'match_experience' }] },
      { draft, nowMs: T0 },
    );
    expect(step.flow).toMatchObject({ state: 'submitting', heldBy: [] });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'non_portal_match_question', attempts: 2 }]);
  });

  it('keeps persisted matcher provenance when a reported descriptor omits source', () => {
    const draft = {
      ...cleanDraft,
      questions: [{ id: 'big_four_history', source: 'match', question: 'Have you worked at a Big Four firm?', type: 'text', required: true }],
    };
    const step = transition(
      { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } },
      {
        type: 'submit_needs_candidate',
        questions: [{ id: 'big_four_history', question: 'Have you worked at a Big Four firm?' }],
      },
      { draft, nowMs: T0 },
    );
    expect(step.flow).toMatchObject({ state: 'submitting', heldBy: [] });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'non_portal_match_question', attempts: 2 }]);
  });
});

describe('approval flow', () => {
  it('runs the ownerless happy path on the 12 h candidate clock', () => {
    let step = transition({ state: 'drafting', round: 1 }, { type: 'draft_ready' }, { draft: cleanDraft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'candidate_review', deadlineAt: T0 + CANDIDATE_REVIEW_MS });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_review', held: false, round: 1 }]);

    expect(transition(step.flow, { type: 'tick' }, { draft: cleanDraft, nowMs: T0 + 1 }).ignored).toBe('nothing_due');
    const candidateStart = T0;
    expect(step.flow).toMatchObject({
      state: 'candidate_review',
      deadlineAt: candidateStart + CANDIDATE_REVIEW_MS,
      reminderAt: candidateStart + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS,
    });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_review', held: false, round: 1 }]);

    step = transition(step.flow, { type: 'tick' }, { draft: cleanDraft, nowMs: candidateStart + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_reminder', deadlineAt: candidateStart + CANDIDATE_REVIEW_MS }]);
    expect(step.flow.deadlineAt).toBe(candidateStart + CANDIDATE_REVIEW_MS);
    expect(transition(step.flow, { type: 'tick' }, { draft: cleanDraft, nowMs: candidateStart + CANDIDATE_REVIEW_MS - 1 }).ignored).toBe('nothing_due');

    step = transition(step.flow, { type: 'tick' }, { draft: cleanDraft, nowMs: candidateStart + CANDIDATE_REVIEW_MS });
    expect(step.flow.state).toBe('submitting');
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'auto_approved_12h' }]);

    step = transition(step.flow, { type: 'submit_succeeded' }, { draft: cleanDraft, nowMs: candidateStart + CANDIDATE_REVIEW_MS + 60_000 });
    expect(step.flow.state).toBe('submitted');
    expect(step.effects).toEqual([{ type: 'mark_submitted' }]);
  });

  it('lets the candidate approve before the autonomous clock runs out', () => {
    let step = transition({ state: 'drafting' }, { type: 'draft_ready' }, { draft: cleanDraft, nowMs: T0 });
    expect(transition(step.flow, { type: 'owner_approve' }, { draft: cleanDraft, nowMs: T0 + 5 * 60_000 }).ignored).toBe('not_owner_review');
    step = transition(step.flow, { type: 'candidate_approve' }, { draft: cleanDraft, nowMs: T0 + 10 * 60_000 });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'candidate_approved' }]);
  });

  it('repairs fact warnings without owner confirmation and rechecks the result before candidate review', () => {
    const flagged = { ...cleanDraft, round: 1, factCheck: { unsupported: [{ kind: 'number', token: '30' }] } };
    let step = transition({ state: 'drafting', shownRounds: [] }, { type: 'draft_ready' }, { draft: flagged, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'regenerating', round: 1, factRepairAttempts: 1, heldBy: [] });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'fact_repair' }]);
    expect(transition(step.flow, { type: 'owner_approve' }, { draft: flagged, nowMs: T0 }).ignored).toBe('not_owner_review');
    step = transition(step.flow, { type: 'draft_ready' }, { draft: cleanDraft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'candidate_review', factRepairAttempts: 1 });
  });

  it('recovers legacy fact holds and requires a fresh review when the old draft was shown', () => {
    const draft = { ...cleanDraft, round: 2 };
    const old = { state: 'owner_takeover', round: 2, shownRounds: [1, 2], heldBy: ['fact_check_not_acknowledged'] };
    const step = transition(old, { type: 'repair_facts' }, { draft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'regenerating', round: 3, factRepairAttempts: 1 });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'fact_repair' }]);
    expect(transition({ ...old, heldBy: ['owner'] }, { type: 'repair_facts' }, { draft, nowMs: T0 }).ignored).toBe('not_fact_held');
    expect(transition({ ...old, factRepairAttempts: MAX_RUN_ATTEMPTS }, { type: 'repair_facts' }, { draft, nowMs: T0 }).flow)
      .toMatchObject({ state: 'owner_takeover', heldBy: ['fact_repair_failed'] });
    expect(transition({ state: 'owner_review', round: 2, shownRounds: [], heldBy: ['fact_check'] }, { type: 'tick' }, { draft, nowMs: T0 }).flow)
      .toMatchObject({ state: 'regenerating', round: 2 });
    expect(transition({ state: 'submitting', round: 2, shownRounds: [2] }, { type: 'submit_failed', error: 'fact_check_not_acknowledged' }, { draft, nowMs: T0 }).flow)
      .toMatchObject({ state: 'regenerating', round: 3 });
  });

  it('needs an acknowledgement for every owner flag, the ones without a dedicated field by name', () => {
    const noPosting = { ...cleanDraft, job: { source: 'none' }, channel: { type: 'unknown' } };
    const review = { state: 'owner_review', round: 1 };
    expect(transition(review, { type: 'owner_approve' }, { draft: noPosting, nowMs: T0 }).ignored).toBe('owner_flags_open');
    expect(transition(review, { type: 'owner_approve' }, { draft: { ...noPosting, acknowledgedFlags: { no_posting: T0 } }, nowMs: T0 }).ignored).toBe('owner_flags_open');
    const approved = transition(review, { type: 'owner_approve' }, { draft: { ...noPosting, acknowledgedFlags: { no_posting: T0, channel_unknown: T0 } }, nowMs: T0 });
    expect(approved.flow.state).toBe('candidate_review');
    expect(evaluateRedFlags({ ...noPosting, acknowledgedFlags: { no_posting: T0, channel_unknown: T0 } }).owner).toEqual([]);
  });

  it('holds on open candidate questions: no 12 h auto-approval until they are answered', () => {
    const withQuestion = { ...cleanDraft, questions: [{ id: 'permit', required: true }] };
    let step = transition({ state: 'owner_review', deadlineAt: T0 }, { type: 'tick' }, { draft: withQuestion, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'candidate_review', deadlineAt: null, heldBy: ['question:permit'] });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_review', held: true, round: 1 }]);
    expect(transition(step.flow, { type: 'candidate_approve' }, { draft: withQuestion, nowMs: T0 + 1 }).ignored).toBe('questions_open');
    expect(transition(step.flow, { type: 'tick' }, { draft: withQuestion, nowMs: T0 + CANDIDATE_REVIEW_MS }).ignored).toBe('nothing_due');
    // A day later only a reminder goes out: nothing leaves without the answers.
    const nudged = transition(step.flow, { type: 'tick' }, { draft: withQuestion, nowMs: T0 + 2 * CANDIDATE_REVIEW_MS });
    expect(nudged.flow).toMatchObject({ state: 'candidate_review', deadlineAt: null, heldBy: ['question:permit'] });
    expect(nudged.effects).toEqual([{ type: 'email', kind: 'candidate_questions_reminder', nudge: 1, since: T0 }]);

    const answeredAt = T0 + 3 * 60 * 60_000;
    step = transition(step.flow, { type: 'candidate_answers' }, { draft: withQuestion, answers: { permit: 'Permesso G' }, nowMs: answeredAt });
    expect(step.flow).toMatchObject({ state: 'candidate_review', deadlineAt: answeredAt + CANDIDATE_REVIEW_MS, heldBy: [] });
    expect(step.effects).toEqual([]);
  });

  // Owner question 2026-10-01: «cosa succede dopo le 12 ore che l'utente non risponde alle domande?»
  it('reminds a candidate who does not answer at 24 h and 72 h, then tells Valerie after 5 days', () => {
    const questions = [{ id: 'permit', required: true }, { id: 'rate', required: true }];
    const draft = { ...cleanDraft, questions };
    let step = transition({ state: 'owner_review', deadlineAt: T0 + OWNER_REVIEW_MS }, { type: 'owner_approve' }, { draft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'candidate_review', heldSince: T0, heldNudges: 0, reminderAt: T0 + HELD_REMINDERS_AFTER_MS[0] });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_review', held: true, round: 1 }]);

    // One answer of two: still waiting, on the same schedule.
    step = transition(step.flow, { type: 'candidate_answers' }, { draft, answers: { permit: 'Permesso G' }, nowMs: T0 + 60_000 });
    expect(step.flow).toMatchObject({ heldBy: ['question:rate'], heldSince: T0, reminderAt: T0 + HELD_REMINDERS_AFTER_MS[0] });
    expect(step.effects).toEqual([]);
    const answers = { permit: 'Permesso G' };

    step = transition(step.flow, { type: 'tick' }, { draft, answers, nowMs: T0 + HELD_REMINDERS_AFTER_MS[0] });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_questions_reminder', nudge: 1, since: T0 }]);
    expect(step.flow).toMatchObject({ state: 'candidate_review', heldNudges: 1, reminderAt: T0 + HELD_REMINDERS_AFTER_MS[1], deadlineAt: null });
    expect(transition(step.flow, { type: 'tick' }, { draft, answers, nowMs: T0 + HELD_REMINDERS_AFTER_MS[0] + 1 }).ignored).toBe('nothing_due');

    step = transition(step.flow, { type: 'tick' }, { draft, answers, nowMs: T0 + HELD_REMINDERS_AFTER_MS[1] });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_questions_reminder', nudge: 2, since: T0 }]);
    expect(step.flow).toMatchObject({ heldNudges: 2, reminderAt: T0 + HELD_OWNER_NOTICE_AFTER_MS });

    step = transition(step.flow, { type: 'tick' }, { draft, answers, nowMs: T0 + HELD_OWNER_NOTICE_AFTER_MS });
    expect(step.effects).toEqual([{ type: 'email', kind: 'owner_candidate_silent', since: T0, days: 5, nudges: 2 }]);
    // The order keeps waiting for the answers; from here on a weekly reminder (owner decision 2026-11-27).
    const day = 24 * 60 * 60_000;
    expect(step.flow).toMatchObject({ state: 'candidate_review', heldBy: ['question:rate'], heldNudges: 3, reminderAt: T0 + 12 * day, deadlineAt: null });
    expect(transition(step.flow, { type: 'tick' }, { draft, answers, nowMs: T0 + 12 * day - 1 }).ignored).toBe('nothing_due');

    // The last answer ends the wait and starts the 12 h clock, with its own reminder.
    const answeredAt = T0 + 6 * 24 * 60 * 60_000;
    step = transition(step.flow, { type: 'candidate_answers' }, { draft, answers: { ...answers, rate: '80 CHF' }, nowMs: answeredAt });
    expect(step.flow).toMatchObject({
      state: 'candidate_review', heldBy: [], heldSince: null, heldNudges: 0,
      deadlineAt: answeredAt + CANDIDATE_REVIEW_MS, reminderAt: answeredAt + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS,
    });
  });

  it('gives the 12 h clock after a wait its own reminder, even when an earlier clock sent one (review of #10803)', () => {
    const draft = { ...cleanDraft, questions: [{ id: 'permit', required: true }] };
    // The earlier 12 h clock already reminded the candidate; at its end a question is open.
    let step = transition({ state: 'candidate_review', deadlineAt: T0, reminderSentAt: T0 - CANDIDATE_REMINDER_BEFORE_MS, heldBy: [] }, { type: 'tick' }, { draft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'candidate_review', heldBy: ['question:permit'], heldSince: T0, reminderSentAt: null });
    const answeredAt = T0 + 60 * 60_000;
    step = transition(step.flow, { type: 'candidate_answers' }, { draft, answers: { permit: 'Permesso G' }, nowMs: answeredAt });
    expect(step.flow.heldBy).toEqual([]);
    expect(step.flow.reminderAt).toBe(answeredAt + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS);
  });

  it('reminds the candidate of the portal\'s questions too, each wait with its own reminders', () => {
    const questions = [{ id: 'screening_1', required: true }];
    let draft = { ...cleanDraft, questions };
    let step = transition({ state: 'submitting' }, { type: 'submit_needs_candidate', questions }, { draft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'needs_candidate_action', heldSince: T0, reminderAt: T0 + HELD_REMINDERS_AFTER_MS[0] });
    step = transition(step.flow, { type: 'tick' }, { draft, nowMs: T0 + HELD_REMINDERS_AFTER_MS[0] });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_questions_reminder', nudge: 1, since: T0 }]);

    // Answered: the submit runs again and the wait is over.
    step = transition(step.flow, { type: 'candidate_answers' }, { draft, answers: { screening_1: 'Sì' }, nowMs: T0 + 2 * HELD_REMINDERS_AFTER_MS[0] });
    expect(step.flow).toMatchObject({ state: 'submitting', heldSince: null, heldNudges: 0, reminderAt: null });
    // The portal asks again: a new wait, with reminders of its own.
    const again = T0 + 3 * HELD_REMINDERS_AFTER_MS[0];
    draft = { ...draft, questions: [...questions, { id: 'screening_2', required: true }] };
    step = transition(step.flow, { type: 'submit_needs_candidate', questions: [{ id: 'screening_2', required: true }] }, { draft, nowMs: again });
    expect(step.flow).toMatchObject({ heldSince: again, heldNudges: 0, reminderAt: again + HELD_REMINDERS_AFTER_MS[0] });
  });

  it('does not retry with a same-id answer rejected by the live portal options', () => {
    const oldQuestion = { id: 'interview_format', question: 'Which interview format do you prefer?', type: 'choice',
      options: ['Video call', 'In person'], required: true, source: 'portal' };
    const liveQuestion = { ...oldQuestion, options: ['Phone call', 'In person'] };
    const candidateAnswerHistory = rememberCandidateAnswerHistory({ questions: [oldQuestion],
      changed: { [oldQuestion.id]: 'Video call' }, round: 1, confirmedAt: T0 - 1, actor: 'candidate' });
    const draft = { ...cleanDraft, round: 1, questions: [oldQuestion] };
    const step = transition({ state: 'submitting', round: 1, answers: { [oldQuestion.id]: 'Video call' },
      candidateAnswerHistory, dispatch: { mode: 'submit', round: 1, attempts: 1 } },
    { type: 'submit_needs_candidate', questions: [{ id: oldQuestion.id }], questionDetails: [liveQuestion] },
    { draft, nowMs: T0 });

    expect(step.flow).toMatchObject({ state: 'operator_expedited_review', heldReason: 'unpredicted_ats_field' });
    expect(step.effects).toEqual([]);
  });

  it('stores only bounded candidate-request telemetry for a newly revealed portal step', () => {
    const draft = { ...cleanDraft, questions: [{ id: 'notice_period', required: true }] };
    const step = transition(
      { state: 'submitting', round: 1 },
      {
        type: 'submit_needs_candidate',
        questions: [{ id: 'notice_period' }],
        candidateRequestTelemetry: { round: 1, questionCount: 1, afterNewlyRevealedPortalFields: true },
      },
      { draft, nowMs: T0 },
    );
    expect(step.flow).toMatchObject({
      state: 'needs_candidate_action',
      candidateRequestTelemetry: {
        rounds: 1,
        newlyRevealedRounds: 1,
        lastRound: 1,
        lastQuestionCount: 1,
        lastAfterNewlyRevealedPortalFields: true,
      },
    });
    const malformed = transition(
      { state: 'submitting', round: 1 },
      { type: 'submit_needs_candidate', questions: [{ id: 'notice_period' }], candidateRequestTelemetry: { round: 1, questionCount: 999, afterNewlyRevealedPortalFields: true } },
      { draft, nowMs: T0 },
    );
    expect(malformed.flow).not.toHaveProperty('candidateRequestTelemetry');
  });

  it('hands an unidentifiable portal question to owner takeover', () => {
    const step = transition(
      { state: 'submitting', round: 1, heldBy: [], dispatch: { mode: 'submit', attempts: 1 } },
      { type: 'submit_needs_candidate', questions: [{ id: undefined }], documents: [] },
      { draft: cleanDraft, nowMs: T0 },
    );
    expect(step.flow).toMatchObject({
      state: 'owner_takeover',
      heldBy: ['portal:portal_needs_candidate'],
      portalAutoRetryCount: 0,
      portalAutoRetryAt: T0 + PORTAL_AUTO_RETRY_DELAYS_MS[0],
    });
    expect(step.effects).toEqual([{
      type: 'email',
      kind: 'owner_takeover',
      reason: 'portal:portal_needs_candidate',
      stage: 'submit',
      attempts: 1,
    }]);
  });

  it('holds an unpredicted ATS question for four hours, then escalates without submitting', () => {
    const step = transition(
      { state: 'submitting', round: 1, heldBy: [], portalAutoRetryAt: T0 + 60_000, dispatch: { mode: 'submit', attempts: 1 } },
      {
        type: 'submit_needs_candidate',
        questions: [{ id: 'stale_portal_question' }],
        questionDetails: [{ id: 'stale_portal_question', question: 'What is your tax identifier?', type: 'text' }],
        documents: [],
      },
      { draft: cleanDraft, nowMs: T0 },
    );
    expect(step.flow).toMatchObject({
      state: 'operator_expedited_review',
      heldBy: ['unpredicted_ats_field'],
      heldReason: 'unpredicted_ats_field',
      pendingFields: [{ id: 'stale_portal_question', question: 'What is your tax identifier?', type: 'text' }],
      portalAutoRetryAt: null,
      deadlineAt: T0 + URGENT_FIELD_DISPATCH_TIMEOUT_MS,
    });
    expect(step.effects).toEqual([]);

    const escalated = transition(step.flow, { type: 'tick' }, {
      draft: cleanDraft,
      nowMs: T0 + URGENT_FIELD_DISPATCH_TIMEOUT_MS,
    });
    expect(escalated.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['unpredicted_ats_field'] });
    expect(escalated.effects).toEqual([{
      type: 'email', kind: 'owner_takeover', reason: 'portal:portal_needs_candidate', stage: 'submit',
    }]);
  });

  it('retries a regional notice from the Swiss runner, because the portal geolocates the runner and not the candidate', () => {
    const step = transition(
      { state: 'submitting', round: 1, heldBy: [], dispatch: { mode: 'submit', attempts: 1 } },
      { type: 'submit_handoff', reason: 'application_region_unsupported' },
      { draft: cleanDraft, nowMs: T0 },
    );

    expect(step.flow).toMatchObject({
      state: 'owner_takeover', heldBy: ['portal:application_region_unsupported'],
      portalAutoRetryAt: T0 + TRANSPORT_AUTO_RETRY_DELAYS_MS[0],
      // Every later run of this order leaves from the Swiss runner (owner decision 2026-11-11).
      egress: { required: 'ch', reason: 'application_region_unsupported', round: 1, at: T0, source: 'portal_handoff' },
    });
    // The infrastructure ladder notifies operations once, after its last short step.
    expect(step.effects).toEqual([]);
    // The persistence adapter preserves dispatch metadata across pure FSM transitions.
    const held = { ...step.flow, dispatch: { mode: 'submit', attempts: 1 } };
    expect(transition(held, { type: 'portal_auto_retry' }, { draft: { ...cleanDraft, round: 1 }, nowMs: T0 + TRANSPORT_AUTO_RETRY_DELAYS_MS[0] }).effects)
      .toEqual([{ type: 'dispatch', mode: 'submit', reason: 'portal_auto_retry' }]);
  });

  it('marks repeated verified network failures only when two distinct dispatches fail at the same form host', () => {
    const hostA = 'forms.example.test';
    const verifiedDraft = {
      ...cleanDraft, status: 'ready', round: 1,
      portalContract: {
        postingMatch: 'match',
        applyUrl: { origin: 'https://jobs.example.test', path: '/role/' },
        currentUrl: { origin: `https://${hostA}`, path: '/apply/' },
        form: { observed: true },
      },
    };
    const networkFailure = (host: string) => ({ type: 'submit_handoff', round: 1, reason: 'navigation_unavailable', portalNetworkFailure: { host, kind: 'navigation_unavailable' } });
    const firstDispatch = { mode: 'submit', round: 1, requestedAt: T0, attempts: 1 };
    const first = transition({ state: 'submitting', round: 1, dispatch: firstDispatch }, networkFailure(hostA), { draft: verifiedDraft, nowMs: T0 });
    expect(first.flow.egress).toBeUndefined();
    expect(first.flow.swissEgressNetworkFailures).toEqual([{ host: hostA, round: 1, requestedAt: T0, kind: 'navigation_unavailable', at: T0 }]);

    const firstRetryAt = T0 + TRANSPORT_AUTO_RETRY_DELAYS_MS[0];
    const retry = transition({ ...first.flow, dispatch: firstDispatch }, { type: 'portal_auto_retry' }, { draft: verifiedDraft, nowMs: firstRetryAt });
    const secondDispatch = { mode: 'submit', round: 1, requestedAt: firstRetryAt, attempts: 2 };
    const second = transition({ ...retry.flow, dispatch: secondDispatch }, networkFailure(hostA), { draft: verifiedDraft, nowMs: firstRetryAt });
    expect(second.flow).toMatchObject({
      state: 'owner_takeover',
      egress: { required: 'ch', reason: 'repeated_network_failure', source: 'repeated_network_failure', round: 1, at: firstRetryAt },
    });
    expect(second.effects).not.toContainEqual(expect.objectContaining({ type: 'dispatch', mode: 'submit' }));
    expect(second.flow.swissEgressNetworkFailures).toHaveLength(2);

    const otherHostDraft = {
      ...verifiedDraft,
      portalContract: { postingMatch: 'match', currentUrl: { origin: 'https://forms.other.test', path: '/apply/' } },
    };
    const differentHostsFirst = transition({ state: 'submitting', round: 1, dispatch: firstDispatch }, networkFailure(hostA), { draft: verifiedDraft, nowMs: T0 });
    const differentHostsRetry = transition({ ...differentHostsFirst.flow, dispatch: firstDispatch }, { type: 'portal_auto_retry' }, { draft: otherHostDraft, nowMs: firstRetryAt });
    const differentHostsSecond = transition({ ...differentHostsRetry.flow, dispatch: secondDispatch }, networkFailure('forms.other.test'), { draft: otherHostDraft, nowMs: firstRetryAt });
    expect(differentHostsSecond.flow.egress).toBeUndefined();
    expect(differentHostsSecond.flow.swissEgressNetworkFailures?.map(record => record.host)).toEqual([hostA, 'forms.other.test']);
  });

  it('does not use an unverified posting or duplicate dispatch as Swiss network evidence', () => {
    const host = 'forms.example.test';
    const draft = {
      ...cleanDraft, status: 'ready', round: 1,
      portalContract: { postingMatch: 'unknown', currentUrl: { origin: `https://${host}`, path: '/apply/' } },
    };
    const dispatch = { mode: 'submit', round: 1, requestedAt: T0, attempts: 1 };
    const event = { type: 'submit_handoff', round: 1, reason: 'navigation_unavailable', portalNetworkFailure: { host, kind: 'navigation_unavailable' } };
    const unverified = transition({ state: 'submitting', round: 1, dispatch }, event, { draft, nowMs: T0 });
    expect(unverified.flow.egress).toBeUndefined();
    expect(unverified.flow.swissEgressNetworkFailures).toBeUndefined();

    const verified = { ...draft, portalContract: { ...draft.portalContract, postingMatch: 'match' } };
    const duplicate = transition({ state: 'submitting', round: 1, dispatch,
      swissEgressNetworkFailures: [{ host, round: 1, requestedAt: T0, kind: 'navigation_unavailable', at: T0 }] },
    event, { draft: verified, nowMs: T0 + 1 });
    expect(duplicate.flow.egress).toBeUndefined();
    expect(duplicate.flow.swissEgressNetworkFailures).toHaveLength(1);
  });

  it('uses one versioned Swiss retry when the ordinary portal retry budget is exhausted', () => {
    const host = 'forms.example.test';
    const draft = {
      ...cleanDraft, status: 'ready', round: 1,
      portalContract: { postingMatch: 'match', currentUrl: { origin: `https://${host}`, path: '/apply/' } },
    };
    const priorAt = T0 - 2_000;
    const dispatch = { mode: 'submit', round: 1, requestedAt: T0, attempts: 3 };
    const held = transition({ state: 'submitting', round: 1, dispatch,
      portalAutoRetryCount: PORTAL_AUTO_RETRY_DELAYS_MS.length,
      swissEgressNetworkFailures: [{ host, round: 1, requestedAt: priorAt, kind: 'connection_failure', at: priorAt }] },
    { type: 'submit_handoff', round: 1, reason: 'posting_mismatch', portalNetworkFailure: { host, kind: 'connection_failure' } },
    { draft, nowMs: T0 });

    expect(held.flow).toMatchObject({
      egress: { required: 'ch', source: 'repeated_network_failure' },
      portalAutoRetryCount: PORTAL_AUTO_RETRY_DELAYS_MS.length,
      portalAutoRetryAt: T0,
      portalRecoveryVersion: SWISS_EGRESS_NETWORK_RECOVERY_VERSION,
      portalExhaustedRecoveryVersion: SWISS_EGRESS_NETWORK_RECOVERY_VERSION,
    });
    expect(portalRetryDueAt(held.flow)).toBe(T0);

    const retry = transition({ ...held.flow, dispatch }, { type: 'portal_auto_retry' }, { draft, nowMs: T0 });
    expect(retry.flow).toMatchObject({ state: 'submitting', portalAutoRetryCount: PORTAL_AUTO_RETRY_DELAYS_MS.length + 1 });
    expect(retry.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'portal_auto_retry' }]);
    const exhaustedAgain = transition({ ...retry.flow, dispatch },
      { type: 'submit_handoff', round: 1, reason: 'posting_mismatch', portalNetworkFailure: { host, kind: 'connection_failure' } },
      { draft, nowMs: T0 + 1 });
    expect(portalRetryDueAt(exhaustedAgain.flow)).toBeNull();
  });

  it('schedules one Swiss retry for an exhausted navigation hold', () => {
    const host = 'forms.example.test';
    const draft = {
      ...cleanDraft, status: 'ready', round: 1,
      portalContract: { postingMatch: 'match', currentUrl: { origin: `https://${host}`, path: '/apply/' } },
    };
    const priorAt = T0 - 2_000;
    const dispatch = { mode: 'submit', round: 1, requestedAt: T0, attempts: 3 };
    const held = transition({ state: 'submitting', round: 1, dispatch,
      portalAutoRetryCount: 0,
      transportAutoRetryCount: 3,
      swissEgressNetworkFailures: [{ host, round: 1, requestedAt: priorAt, kind: 'navigation_unavailable', at: priorAt }] },
    { type: 'submit_handoff', round: 1, reason: 'navigation_unavailable', portalNetworkFailure: { host, kind: 'navigation_unavailable' } },
    { draft, nowMs: T0 });

    expect(held.flow).toMatchObject({
      state: 'owner_takeover', heldBy: ['portal:navigation_unavailable'],
      egress: { required: 'ch', source: 'repeated_network_failure' },
      portalAutoRetryCount: 0,
      portalAutoRetryAt: T0,
      portalRecoveryVersion: SWISS_EGRESS_NETWORK_RECOVERY_VERSION,
      portalExhaustedRecoveryVersion: SWISS_EGRESS_NETWORK_RECOVERY_VERSION,
    });
    expect(portalRetryDueAt(held.flow)).toBe(T0);

    const retry = transition({ ...held.flow, dispatch }, { type: 'portal_auto_retry' }, { draft, nowMs: T0 });
    expect(retry.flow).toMatchObject({ state: 'submitting', transportAutoRetryCount: 4 });
    expect(retry.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'portal_auto_retry' }]);
  });

  it('requires the network failure round to match the active dispatch round', () => {
    const host = 'forms.example.test';
    const draft = {
      ...cleanDraft, status: 'ready', round: 2,
      portalContract: { postingMatch: 'match', currentUrl: { origin: `https://${host}`, path: '/apply/' } },
    };
    const dispatch = { mode: 'submit', round: 2, requestedAt: T0, attempts: 1 };
    const event = { type: 'submit_handoff', round: null, reason: 'navigation_unavailable', portalNetworkFailure: { host, kind: 'navigation_unavailable' } };
    const mismatched = transition({ state: 'submitting', round: 2, dispatch }, event, { draft, nowMs: T0 });
    expect(mismatched.flow.swissEgressNetworkFailures).toBeUndefined();

    const matched = transition({ state: 'submitting', round: 2, dispatch }, { ...event, round: 2 }, { draft, nowMs: T0 });
    expect(matched.flow.swissEgressNetworkFailures).toEqual([{ host, round: 2, requestedAt: T0, kind: 'navigation_unavailable', at: T0 }]);
  });

  it('retries once without a candidate email when the portal repeats questions that already have answers', () => {
    const submitting = { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } };
    const event = { type: 'submit_needs_candidate', questions: ['work_permit'] };
    const draft = { ...cleanDraft, questions: [{ id: 'work_permit', required: true }] };
    const retry = transition(submitting, event, { draft, answers: { work_permit: 'G' }, nowMs: T0 });
    expect(retry.flow).toMatchObject({ state: 'submitting', heldBy: [], heldSince: null });
    expect(retry.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);

    const negativeAnswer = transition(submitting, { ...event, questions: ['can_work_in_switzerland'] }, {
      draft: { ...cleanDraft, questions: [{ id: 'can_work_in_switzerland', required: true }] }, answers: { can_work_in_switzerland: false }, nowMs: T0,
    });
    expect(negativeAnswer.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);

    const repeated = transition({ ...submitting, dispatch: { ...submitting.dispatch, attempts: 2 } }, event, { draft, answers: { work_permit: 'G' }, nowMs: T0 });
    expect(repeated.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['portal:portal_needs_candidate'], portalAutoRetryAt: T0 + PORTAL_AUTO_RETRY_DELAYS_MS[0] });
    expect(repeated.effects).toEqual([{
      type: 'email', kind: 'owner_takeover', reason: 'portal:portal_needs_candidate', stage: 'submit', attempts: 2,
    }]);
  });

  it('still asks the candidate when an existing answer is missing or a document is requested', () => {
    const submitting = { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } };
    const question = { type: 'submit_needs_candidate', questions: ['work_permit'] };
    const questionDraft = { ...cleanDraft, questions: [{ id: 'work_permit', required: true }] };
    const missing = transition(submitting, question, { draft: questionDraft, answers: {}, nowMs: T0 });
    expect(missing.flow).toMatchObject({ state: 'needs_candidate_action', heldBy: ['question:work_permit'] });
    expect(missing.effects).toEqual([{ type: 'email', kind: 'candidate_action_needed' }]);

    const documentDraft = { ...questionDraft, requiredDocuments: [{ id: 'certificate', label: 'Certificate', kind: 'certificate', required: true }] };
    const document = transition(submitting, { ...question, documents: ['certificate'] }, { draft: documentDraft, answers: { work_permit: 'G' }, nowMs: T0 });
    // The required document still blocks; an answer already provided is not asked again.
    expect(document.flow).toMatchObject({ state: 'needs_candidate_action', heldBy: ['document:certificate'] });
  });

  // Rolex 2026-10-02: school reports and the EVA test results go with the application.
  it('holds the send until each required document is uploaded: nothing else lifts the hold', () => {
    const draft = { ...cleanDraft, requiredDocuments: [
      { id: 'reports', label: 'Bulletins scolaires', kind: 'school_report', required: true },
      { id: 'eva', label: 'Test EVA', kind: 'aptitude_test', required: true },
      { id: 'photo_portfolio', label: 'Portfolio', kind: 'portfolio', required: false },
    ] };
    let step = transition({ state: 'owner_review', deadlineAt: T0 + OWNER_REVIEW_MS }, { type: 'owner_approve' }, { draft, nowMs: T0 });
    // An optional document never holds.
    expect(step.flow).toMatchObject({ state: 'candidate_review', heldBy: ['document:reports', 'document:eva'], deadlineAt: null, heldSince: T0 });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_review', held: true, round: 1 }]);
    expect(transition(step.flow, { type: 'candidate_approve' }, { draft, nowMs: T0 + 1 }).ignored).toBe('questions_open');
    // The same reminders as an open question.
    const nudged = transition(step.flow, { type: 'tick' }, { draft, nowMs: T0 + HELD_REMINDERS_AFTER_MS[0] });
    expect(nudged.effects).toEqual([{ type: 'email', kind: 'candidate_questions_reminder', nudge: 1, since: T0 }]);

    // Reports uploaded, the EVA not: still held. A waiver an older flow recorded lifts nothing (owner decision
    // 2026-10-08: what the posting demands is uploaded, or the application waits).
    const partly = { reports: { files: [{ key: 'k', detectedType: 'pdf' }] }, eva: { files: [], waivedAt: T0 + 5 } };
    step = transition(step.flow, { type: 'candidate_answers' }, { draft, documents: partly, nowMs: T0 + 8 });
    expect(step.flow).toMatchObject({ state: 'candidate_review', heldBy: ['document:eva'], heldSince: T0, deadlineAt: null });
    expect(transition(step.flow, { type: 'candidate_approve' }, { draft, documents: partly, nowMs: T0 + 9 }).ignored).toBe('questions_open');
    // The EVA uploaded too: the 12 h clock starts.
    const documents = { reports: { files: [{ key: 'k', detectedType: 'pdf' }] }, eva: { files: [{ key: 'e', detectedType: 'pdf' }] } };
    step = transition(step.flow, { type: 'candidate_answers' }, { draft, documents, nowMs: T0 + 10 });
    expect(step.flow).toMatchObject({ state: 'candidate_review', heldBy: [], heldSince: null, deadlineAt: T0 + 10 + CANDIDATE_REVIEW_MS });
    expect(transition(step.flow, { type: 'candidate_approve' }, { draft, documents, nowMs: T0 + 20 }).effects)
      .toEqual([{ type: 'dispatch', mode: 'submit', reason: 'candidate_approved' }]);
  });

  it('holds a portal send that reached a document only the candidate can give', () => {
    const draft = { ...cleanDraft, questions: [{ id: 'q1', required: true }], requiredDocuments: [{ id: 'reports', label: 'Reports', kind: 'school_report', required: true }] };
    const step = transition({ state: 'submitting' }, { type: 'submit_needs_candidate', questions: [{ id: 'q1' }], documents: ['reports'] }, { draft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'needs_candidate_action', heldBy: ['question:q1', 'document:reports'], heldSince: T0 });
  });

  it('resumes the same approved round when a held photo is now available, without a candidate email', () => {
    const draft = { ...cleanDraft, round: 1, requiredDocuments: [{ id: 'portal_photo', label: 'Foto', required: true }] };
    const flow = {
      state: 'needs_candidate_action', round: 1, heldBy: ['document:portal_photo'], heldSince: T0,
      reminderAt: T0 + HELD_REMINDERS_AFTER_MS[0], dispatch: { mode: 'submit', round: 1, attempts: 1 },
    };
    const documents = { portal_photo: { files: [{ key: 'assisted-application-uploads/order_fixture/doc-portal_photo-0-1234abcd.jpg', detectedType: 'jpg', size: 1234 }] } };

    const step = transition(flow, { type: 'tick' }, { draft, documents, nowMs: T0 + 1 });

    expect(step.flow).toMatchObject({ state: 'submitting', round: 1, heldBy: [], reminderAt: null });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'resolved_candidate_requirements' }]);
    expect(step.effects.some((effect: any) => effect.type === 'email')).toBe(false);
  });

  it('regenerates on rejection and hands over to Valerie after the third one', () => {
    let flow: any = { state: 'candidate_review', round: 1, deadlineAt: T0 + CANDIDATE_REVIEW_MS };
    for (let round = 1; round < MAX_REVIEW_ROUNDS; round += 1) {
      const step = transition(flow, { type: 'candidate_reject', feedback: `troppo formale ${round}` }, { draft: cleanDraft, nowMs: T0 });
      expect(step.flow).toMatchObject({ state: 'regenerating', round: round + 1, deadlineAt: null });
      // The new draft leaves, and the owner reads the words too: some candidates use this field to ask for help.
      expect(step.effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'candidate_feedback' },
        { type: 'email', kind: 'owner_candidate_feedback', feedbackRound: round }]);
      flow = transition(step.flow, { type: 'draft_ready' }, { draft: cleanDraft, nowMs: T0 }).flow;
    }
    const last = transition(flow, { type: 'candidate_reject', feedback: 'no' }, { draft: cleanDraft, nowMs: T0 });
    expect(last.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['max_rounds'] });
    expect(last.flow.feedback.map((item: any) => item.round)).toEqual([1, 2, 3]);
    expect(last.effects).toEqual([{ type: 'email', kind: 'owner_takeover', reason: 'max_rounds' },
      { type: 'email', kind: 'owner_candidate_feedback', feedbackRound: 3 }]);
  });

  it('keeps the whole text of a rejection', () => {
    const long = `Inizio. ${'parola '.repeat(600)}Fine.`;
    const step = transition({ state: 'candidate_review', round: 1 }, { type: 'candidate_reject', feedback: long }, { draft: cleanDraft, nowMs: T0 });
    expect(long.length).toBeGreaterThan(4000);
    expect(step.flow.feedback[0].text).toBe(long);
  });

  it('pauses a submission that needs the candidate and resumes after the answers', () => {
    const questions = [{ id: 'screening_1', required: true }];
    const draft = { ...cleanDraft, questions };
    let step = transition({ state: 'submitting' }, { type: 'submit_needs_candidate', questions }, { draft, nowMs: T0 });
    expect(step.flow.state).toBe('needs_candidate_action');
    expect(transition(step.flow, { type: 'candidate_answers' }, { draft, answers: {}, nowMs: T0 }).ignored).toBe('questions_open');
    step = transition(step.flow, { type: 'candidate_answers' }, { draft, answers: { screening_1: 'Sì' }, nowMs: T0 });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'candidate_answered' }]);
  });

  it('ignores events that do not belong to the current state', () => {
    expect(transition({ state: 'submitted' }, { type: 'candidate_approve' }, { nowMs: T0 }).ignored).toBe('terminal');
    expect(transition({ state: 'owner_review' }, { type: 'candidate_approve' }, { nowMs: T0 }).ignored).toBe('not_candidate_review');
    const kept = transition({ state: 'candidate_review', deadlineAt: T0 + 5, reminderAt: T0 + 1 }, { type: 'owner_approve' }, { nowMs: T0 });
    expect(kept.flow).toMatchObject({ deadlineAt: T0 + 5, reminderAt: T0 + 1 });
  });
});

describe('review link token', () => {
  const secret = 'x'.repeat(40);

  it('round-trips and binds order, round and expiry', () => {
    const token = mintReviewToken({ secret, orderId: 'order_ABC123', round: 2, nowMs: T0 });
    expect(token).toMatch(/^ar1\.order_ABC123\.2\.[0-9a-z]+\.[0-9a-f]{32}$/);
    expect(verifyReviewToken({ secret, token, nowMs: T0 + 1000 })).toMatchObject({ ok: true, orderId: 'order_ABC123', round: 2 });
    expect(verifyReviewToken({ secret, token: token.replace('.2.', '.3.'), nowMs: T0 })).toEqual({ ok: false, error: 'bad_signature' });
    expect(verifyReviewToken({ secret, token: token.replace('order_ABC123', 'order_XYZ999'), nowMs: T0 })).toEqual({ ok: false, error: 'bad_signature' });
    expect(verifyReviewToken({ secret: 'y'.repeat(40), token, nowMs: T0 })).toEqual({ ok: false, error: 'bad_signature' });
    expect(verifyReviewToken({ secret, token, nowMs: T0 + 31 * 24 * 60 * 60_000 })).toEqual({ ok: false, error: 'expired' });
    expect(verifyReviewToken({ secret, token: 'garbage', nowMs: T0 })).toEqual({ ok: false, error: 'malformed' });
  });

  it('refuses to mint without a real secret', () => {
    expect(() => mintReviewToken({ secret: 'short', orderId: 'order_ABC123', round: 1 })).toThrow('review_secret_missing');
  });
});

describe('career-ops handoff, closed ads and owner regeneration', () => {
  // Coop's apprenticeships (2026-10-02): a WhatsApp-only application goes to Valerie, then to the candidate with that reason.
  it('hands a WhatsApp-only application over with its reason', () => {
    const roundDraft = { ...cleanDraft, round: 1 };
    let step = transition({ state: 'submitting', round: 1, dispatch: { mode: 'submit', attempts: 1 } }, { type: 'submit_handoff', reason: 'whatsapp' }, { draft: roundDraft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['portal:whatsapp'] });
    step = transition(step.flow, { type: 'owner_handoff' }, { draft: roundDraft, nowMs: T0 });
    expect(step.effects).toEqual([{ type: 'email', kind: 'candidate_handoff', reason: 'whatsapp' }]);
  });

  it('retries an unsupported portal page twice with backoff, but leaves CAPTCHA for the owner', () => {
    const roundDraft = { ...cleanDraft, round: 1 };
    const submitting = { state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1, attempts: 1 } };
    let step = transition(submitting, { type: 'submit_handoff', reason: 'portal_needs_candidate' }, { draft: roundDraft, nowMs: T0 });
    expect(step.flow).toMatchObject({
      state: 'owner_takeover',
      heldBy: ['portal:portal_needs_candidate'],
      portalAutoRetryCount: 0,
      portalAutoRetryAt: T0 + PORTAL_AUTO_RETRY_DELAYS_MS[0],
    });
    expect(transition(step.flow, { type: 'portal_auto_retry' }, { draft: roundDraft, nowMs: T0 + PORTAL_AUTO_RETRY_DELAYS_MS[0] - 1 }).ignored).toBe('portal_retry_not_due');

    // applyAutomationEvent keeps the existing dispatch when it persists a
    // transition without a new dispatch effect.
    step = transition({ ...step.flow, dispatch: submitting.dispatch }, { type: 'portal_auto_retry' }, { draft: roundDraft, nowMs: T0 + PORTAL_AUTO_RETRY_DELAYS_MS[0] });
    expect(step.flow).toMatchObject({ state: 'submitting', portalAutoRetryCount: 1, portalAutoRetryAt: null });
    expect(step.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'portal_auto_retry' }]);

    const secondHandoffAt = T0 + PORTAL_AUTO_RETRY_DELAYS_MS[0] + 1_000;
    const retryDispatch = { mode: 'submit', round: 1, attempts: 1, reason: 'portal_auto_retry' };
    step = transition({ ...step.flow, dispatch: retryDispatch }, { type: 'submit_handoff', reason: 'portal_needs_candidate' }, { draft: roundDraft, nowMs: secondHandoffAt });
    expect(step.flow.portalAutoRetryAt).toBe(secondHandoffAt + PORTAL_AUTO_RETRY_DELAYS_MS[1]);
    step = transition({ ...step.flow, dispatch: retryDispatch }, { type: 'portal_auto_retry' }, { draft: roundDraft, nowMs: secondHandoffAt + PORTAL_AUTO_RETRY_DELAYS_MS[1] });
    expect(step.flow).toMatchObject({ state: 'submitting', portalAutoRetryCount: 2, portalAutoRetryAt: null });

    step = transition(step.flow, { type: 'submit_handoff', reason: 'portal_needs_candidate' }, { draft: roundDraft, nowMs: secondHandoffAt + PORTAL_AUTO_RETRY_DELAYS_MS[1] + 1_000 });
    expect(step.flow).toMatchObject({ state: 'owner_takeover', portalAutoRetryCount: 2, portalAutoRetryAt: null });

    const repairVersion = 'c'.repeat(64);
    const repair = transition({
      ...step.flow,
      portalAutoRetryAt: secondHandoffAt,
      portalRecoveryVersion: repairVersion,
      portalExhaustedRecoveryVersion: repairVersion,
      dispatch: retryDispatch,
    }, { type: 'portal_auto_retry' }, { draft: roundDraft, nowMs: secondHandoffAt });
    expect(repair.flow).toMatchObject({ state: 'submitting', portalAutoRetryCount: 3, portalAutoRetryAt: null,
      portalExhaustedRecoveryVersion: repairVersion });
    expect(repair.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'portal_auto_retry' }]);
    expect(transition({ ...step.flow, portalAutoRetryAt: secondHandoffAt, dispatch: retryDispatch },
      { type: 'portal_auto_retry' }, { draft: roundDraft, nowMs: secondHandoffAt }).ignored).toBe('portal_retry_not_due');
    const captcha = transition(submitting, { type: 'submit_handoff', reason: 'captcha' }, { draft: roundDraft, nowMs: T0 });
    expect(captcha.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['portal:captcha'], portalAutoRetryAt: null });
  });

  // A real order of 2026-10-07: taken over while in the owner's review, «Riprova l'invio automatico» sent
  // its draft to the employer's portal, never seen by the candidate.
  it('lets the robot send again only a round that reached its sending, never a draft the candidate has not approved', () => {
    const roundDraft = { ...cleanDraft, round: 2 };
    const retry = (flow: Record<string, unknown>) => transition(flow, { type: 'owner_retry_submit' }, { draft: roundDraft, nowMs: T0 });
    // Taken over from the owner's review: the last run asked for was the draft.
    const paused = transition({ state: 'owner_review', round: 2 }, { type: 'owner_takeover' }, { draft: roundDraft, nowMs: T0 });
    expect(paused.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['owner'] });
    const drafted = { mode: 'draft', round: 2, attempts: 1 };
    expect(retry({ ...paused.flow, dispatch: drafted })).toMatchObject({ ignored: 'not_approved', effects: [] });
    // Rejected for the third time, or handed to the candidate from there: still no approval.
    expect(retry({ state: 'owner_takeover', round: 2, heldBy: ['max_rounds'], dispatch: drafted }).ignored).toBe('not_approved');
    expect(retry({ state: 'candidate_handoff', round: 2, heldBy: ['owner_handoff'], dispatch: drafted }).ignored).toBe('not_approved');
    // The sending of an earlier round approves nothing of this one; a flow without any dispatch neither.
    expect(retry({ state: 'owner_takeover', round: 2, heldBy: ['owner'], dispatch: { mode: 'submit', round: 1, attempts: 1 } }).ignored).toBe('not_approved');
    expect(retry({ state: 'owner_takeover', round: 2, heldBy: ['owner'] }).ignored).toBe('not_approved');
    // The round the candidate approved, stopped at the portal: the robot may try again.
    const sent = retry({ state: 'owner_takeover', round: 2, heldBy: ['portal:account'], dispatch: { mode: 'submit', round: 2, attempts: 1 } });
    expect(sent.flow.state).toBe('submitting');
    expect(sent.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'owner_retry' }]);
    // What the queue is told (roundSent): the same rule; a dispatch written before its round was is the current one's.
    expect(roundWasSent({ round: 2, dispatch: { mode: 'submit', round: 2 } })).toBe(true);
    expect(roundWasSent({ round: 2, dispatch: { mode: 'submit' } })).toBe(true);
    expect(roundWasSent({ round: 2, dispatch: drafted })).toBe(false);
    expect(roundWasSent({ round: 2, dispatch: { mode: 'submit', round: 1 } })).toBe(false);
    expect(roundWasSent({ round: 1 })).toBe(false);
    expect(roundWasSent(null)).toBe(false);
    // The way on for a round that was not approved: back to the review, where the clocks and the candidate decide.
    expect(transition({ ...paused.flow, dispatch: drafted }, { type: 'owner_resume' }, { draft: roundDraft, nowMs: T0 }).flow).toMatchObject({ state: 'owner_review', deadlineAt: T0 + 60 * 60_000 });
  });

  // Owner decision 2026-10-01 (giro di prova su JOIN): the candidate paid not to apply by hand.
  it('keeps CAPTCHA takeover with Valerie and rejects a handoff to the candidate', () => {
    const roundDraft = { ...cleanDraft, round: 1 };
    const step = transition({ state: 'submitting', round: 1, dispatch: { mode: 'submit', attempts: 1 } }, { type: 'submit_handoff', reason: 'captcha' }, { draft: roundDraft, nowMs: T0 });
    expect(step.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['portal:captcha'], reminderAt: null });
    expect(step.effects).toEqual([{ type: 'email', kind: 'owner_takeover', reason: 'portal:captcha', stage: 'submit', attempts: 1 }]);

    // The stored flow keeps the dispatch of its sending (assistedApplicationAutomation.js merges every transition
    // into it): that is what says the candidate approved the round.
    const stopped = { ...step.flow, dispatch: { mode: 'submit', attempts: 1 } };
    const retried = transition(stopped, { type: 'owner_retry_submit' }, { draft: roundDraft, nowMs: T0 });
    expect(retried.ignored).toBe('captcha_requires_owner');
    expect(retried.flow.state).toBe('owner_takeover');
    expect(retried.effects).toEqual([]);
    // Never without the approved draft of the round.
    expect(transition(stopped, { type: 'owner_retry_submit' }, { draft: { ...cleanDraft, round: 0 }, nowMs: T0 }).ignored).toBe('no_approved_draft');

    const candidateHandoff = transition(stopped, { type: 'owner_handoff' }, { draft: roundDraft, nowMs: T0 });
    expect(candidateHandoff.ignored).toBe('captcha_requires_owner');
    expect(candidateHandoff.flow.state).toBe('owner_takeover');
    expect(candidateHandoff.effects).toEqual([]);
    expect(transition(stopped, { type: 'owner_retry_submit' }, { draft: roundDraft, nowMs: T0 }).ignored)
      .toBe('captcha_requires_owner');
    expect(canOwnerHandoffToCandidate(stopped)).toBe(false);
    expect(canOwnerHandoffToCandidate({ state: 'owner_takeover', heldBy: ['portal:captcha_provider_unavailable'] })).toBe(false);
    expect(canOwnerHandoffToCandidate({ state: 'owner_takeover', heldBy: ['portal:whatsapp'] })).toBe(true);
    expect(canOwnerHandoffToCandidate({ state: 'owner_takeover', heldBy: ['portal:whatsapp'] }, 'captcha')).toBe(false);
    expect(transition(
      { state: 'owner_takeover', round: 1, heldBy: ['portal:whatsapp'] },
      { type: 'owner_handoff', reason: 'captcha' },
      { draft: roundDraft, nowMs: T0 },
    ).ignored).toBe('captcha_requires_owner');

    // A legacy provider-outage reason is still a CAPTCHA stop and cannot be
    // turned into a candidate handoff even if a stale retry timestamp exists.
    const providerUnavailable = transition(
      { state: 'submitting', round: 1, dispatch: { mode: 'submit', attempts: 1 } },
      { type: 'submit_handoff', reason: 'captcha_provider_unavailable' },
      { draft: roundDraft, nowMs: T0 },
    );
    expect(transition(providerUnavailable.flow, { type: 'owner_handoff' }, { draft: roundDraft, nowMs: T0 }).ignored)
      .toBe('captcha_requires_owner');
    expect(transition(providerUnavailable.flow, { type: 'owner_retry_submit' }, { draft: roundDraft, nowMs: T0 }).ignored)
      .toBe('captcha_requires_owner');

    // Valerie can complete the order through the extension and confirm it as owner.
    const submitted = transition(stopped, { type: 'owner_submitted' }, { draft: roundDraft, nowMs: T0 });
    expect(submitted.flow.state).toBe('submitted');
    expect(submitted.effects).toEqual([{ type: 'mark_submitted', by: 'owner' }]);
  });

  // Owner decision 2026-11-11 («il rimborso non è mai consentito una volta che il processo è stato avviato»): this
  // automatic refund is left only to an order under the older Terms (a mandate v1/v2, or none). The new Terms
  // are in assisted-application-no-refund-after-start.test.ts.
  it('refunds automatically, under the older Terms, when the ad closed before sending', () => {
    for (const state of ['drafting', 'owner_review', 'candidate_review', 'submitting']) {
      const step = transition({ state, round: 1 }, { type: 'posting_closed' }, { order: { consentVersion: 'assisted-application-v2', consentedAt: T0 }, draft: cleanDraft, nowMs: T0 });
      expect(step.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['posting_closed'] });
      // The candidate's refund e-mail is sent by the refund effect, only after the refund went through.
      expect(step.effects.map((effect: any) => (effect.type === 'email' ? effect.kind : effect.type)))
        .toEqual(['refund', 'owner_takeover']);
      expect(step.effects[0]).toMatchObject({ type: 'refund', notify: 'candidate_posting_closed' });
    }
    expect(transition({ state: 'candidate_handoff' }, { type: 'posting_closed' }, { nowMs: T0 }).ignored).toBe('not_open');
  });

  it('lets Valerie regenerate, even after taking the order over', () => {
    for (const state of ['owner_review', 'owner_takeover', 'candidate_review']) {
      const step = transition({ state, round: 2 }, { type: 'owner_regenerate' }, { draft: { ...cleanDraft, round: 2 }, nowMs: T0 });
      expect(step.flow).toMatchObject({ state: 'regenerating', round: 3 });
      expect(step.effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'owner_regenerate' }]);
    }
    expect(transition({ state: 'submitted' }, { type: 'owner_regenerate' }, { nowMs: T0 }).ignored).toBe('not_regenerable');
  });

  // Trial run 2026-09-30: round 2 failed on Codex, and "Rigenera" moved Luigi to his last round.
  it('writes a failed round again as the same round, never costing the candidate a round', () => {
    const failed = { state: 'owner_takeover', round: 2, heldBy: ['draft_failed'] };
    const roundOneDraft = { ...cleanDraft, round: 1 };
    const regenerated = transition(failed, { type: 'owner_regenerate' }, { draft: roundOneDraft, nowMs: T0 });
    expect(regenerated.flow).toMatchObject({ state: 'regenerating', round: 2, heldBy: [] });
    expect(regenerated.effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'owner_regenerate' }]);
    // The very first draft failed: still round 1.
    expect(transition({ ...failed, round: 1 }, { type: 'owner_regenerate' }, { draft: null, nowMs: T0 }).flow.round).toBe(1);

    // "Riprendi automazione" has nothing to review either: the draft is written again.
    const resumed = transition(failed, { type: 'owner_resume' }, { draft: roundOneDraft, nowMs: T0 });
    expect(resumed.flow).toMatchObject({ state: 'regenerating', round: 2 });
    expect(resumed.effects).toEqual([{ type: 'dispatch', mode: 'draft', reason: 'owner_resume' }]);
    // With the round's draft in hand, resuming reviews it as before.
    expect(transition({ ...failed, heldBy: ['submit_failed'] }, { type: 'owner_resume' }, { draft: { ...cleanDraft, round: 2 }, nowMs: T0 }).flow.state).toBe('owner_review');
    // A closed ad is not drafted again by a resume.
    expect(transition({ ...failed, heldBy: ['posting_closed'] }, { type: 'owner_resume' }, { draft: roundOneDraft, nowMs: T0 }).flow.state).toBe('owner_review');
  });
});

describe('employer acknowledgement of a submit of unknown outcome', () => {
  // career-ops apply.md: "sent" on the success page OR the confirmation e-mail.
  it('marks the order submitted from a running submit or one Valerie holds as ambiguous', () => {
    for (const flow of [
      { state: 'submitting', round: 1 },
      { state: 'owner_takeover', round: 1, heldBy: ['portal_ambiguous'] },
      // JOIN 2026-10-01: the same unknown outcome behind an invisible reCAPTCHA.
      { state: 'owner_takeover', round: 1, heldBy: ['portal_antibot_ambiguous'] },
      { state: 'owner_takeover', round: 1, heldBy: ['email_ambiguous'] },
      { state: 'owner_takeover', round: 1, heldBy: ['submission_receipt_invalid'] },
    ]) {
      const step = transition(flow, { type: 'submit_acknowledged' }, { draft: cleanDraft, nowMs: T0 });
      expect(step.flow).toMatchObject({ state: 'submitted', heldBy: [], deadlineAt: null, reminderAt: null });
      expect(step.flow.history.at(-1)).toEqual({ at: T0, event: 'submit_acknowledged', state: 'submitted' });
      expect(step.effects).toEqual([{ type: 'mark_submitted' }]);
    }
  });

  it('never moves a flow that holds anything else, or is past the submit', () => {
    for (const heldBy of [['portal:captcha'], ['owner'], ['runner_timeout'], ['posting_closed'], ['max_rounds']]) {
      expect(transition({ state: 'owner_takeover', heldBy }, { type: 'submit_acknowledged' }, { nowMs: T0 }).ignored).toBe('not_ambiguous_submit');
    }
    for (const state of ['submitted', 'failed', 'candidate_review', 'candidate_handoff', 'drafting']) {
      expect(transition({ state }, { type: 'submit_acknowledged' }, { nowMs: T0 }).ignored).toBe('not_ambiguous_submit');
    }
    // The runner's own success is still accepted only while it submits.
    expect(transition({ state: 'owner_takeover', heldBy: ['portal_ambiguous'] }, { type: 'submit_succeeded' }, { nowMs: T0 }).ignored).toBe('terminal');
  });
});


describe('CAPTCHA provider stops are handed to Valerie', () => {
  it.each([-1, 0, Infinity, NaN])('does not dispatch a retry with invalid clock %s', retryAt => {
    const result = transition({ state: 'owner_takeover', round: 1, heldBy: ['portal:captcha_provider_unavailable'], portalAutoRetryAt: retryAt, dispatch: { mode: 'submit', round: 1 } }, { type: 'portal_auto_retry' }, { draft: { ...cleanDraft, round: 1 }, nowMs: 1 });
    expect(result.ignored).toBe('not_auto_retryable');
    expect(result.effects).toEqual([]);
  });
  it('notifies Valerie immediately and leaves no automatic retry scheduled', () => {
    const now = Date.now();
    const draft = { ...cleanDraft, round: 1 };
    const dispatch = { mode: 'submit', round: 1, attempts: 1 };
    let result = transition({ state: 'submitting', round: 1, dispatch }, { type: 'submit_handoff', reason: 'captcha_provider_unavailable' }, { draft, nowMs: now });
    expect(result.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['portal:captcha_provider_unavailable'], portalAutoRetryAt: null });
    expect(result.effects).toEqual([expect.objectContaining({ type: 'email', kind: 'owner_takeover', reason: 'portal:captcha_provider_unavailable' })]);
  });
  it.each(['portal_antibot_ambiguous', 'portal:portal_antibot_ambiguous'])('keeps legacy invisible CAPTCHA reason %s with Valerie', reason => {
    const draft = { ...cleanDraft, round: 1 };
    const held = { state: 'owner_takeover', round: 1, heldBy: [reason], dispatch: { mode: 'submit', round: 1, attempts: 1 } };
    expect(canOwnerHandoffToCandidate(held)).toBe(false);
    expect(transition(held, { type: 'owner_handoff' }, { draft, nowMs: T0 }).ignored).toBe('captcha_requires_owner');
    expect(transition(held, { type: 'owner_retry_submit' }, { draft, nowMs: T0 }).ignored).toBe('captcha_requires_owner');
  });
  it('does not retry a draft that the candidate has not approved', () => {
    const now = Date.now();
    const result = transition({ state: 'owner_takeover', round: 1, heldBy: ['portal:portal_needs_candidate'], portalAutoRetryAt: now - 1, dispatch: { mode: 'draft', round: 1 } }, { type: 'portal_auto_retry' }, { draft: { ...cleanDraft, round: 1 }, nowMs: now });
    expect(result.ignored).toBe('not_approved');
    expect(result.effects).toEqual([]);
  });

  it('routes submit_needs_candidate containing a CAPTCHA question straight to Valerie without emailing the candidate', () => {
    const now = Date.now();
    const captchaQuestion = {
      id: 'portal_type_below_image_text_1tedlg6',
      question: 'Digita il testo mostrato nell’immagine',
      applicationQuestion: 'Type below image text',
      context: 'CAPTCHA',
      type: 'text',
      required: true,
      source: 'portal',
    };
    const draft = { ...cleanDraft, round: 1, questions: [captchaQuestion] };
    const flags = evaluateRedFlags(draft, {}, {}, {}, null, {});
    expect(flags.candidate).toEqual([]);

    const step = transition(
      { state: 'submitting', round: 1, heldBy: [], dispatch: { mode: 'submit', round: 1, attempts: 1 } },
      { type: 'submit_needs_candidate', round: 1, questions: [captchaQuestion] },
      { draft, answers: {}, nowMs: now },
    );
    expect(step.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['portal:captcha'] });
    expect(step.effects.some((effect: any) => effect.kind === 'candidate_action_needed')).toBe(false);
    expect(step.effects).toEqual([expect.objectContaining({ type: 'email', kind: 'owner_takeover', reason: 'portal:captcha' })]);
  });

  it('releases legacy needs_candidate_action CAPTCHA waits into owner_takeover instead of nudging or re-dispatching', () => {
    const now = Date.now();
    const captchaQuestion = {
      id: 'portal_type_below_image_text_1tedlg6',
      question: 'Digita il testo mostrato nell’immagine',
      applicationQuestion: 'Type below image text',
      context: 'CAPTCHA',
      type: 'text',
      required: true,
      source: 'portal',
    };
    const draft = { ...cleanDraft, round: 1, questions: [captchaQuestion] };
    const step = transition(
      {
        state: 'needs_candidate_action',
        round: 1,
        heldBy: ['question:portal_type_below_image_text_1tedlg6'],
        heldSince: now - 60_000,
        dispatch: { mode: 'submit', round: 1, attempts: 3 },
      },
      { type: 'tick' },
      { draft, answers: {}, nowMs: now },
    );
    expect(step.flow).toMatchObject({ state: 'owner_takeover', heldBy: ['portal:captcha'] });
    expect(step.effects).toEqual([expect.objectContaining({ type: 'email', kind: 'owner_takeover', reason: 'portal:captcha' })]);
  });
});
