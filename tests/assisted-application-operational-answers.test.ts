import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { operationalDefaultAnswer, operationalQuestionTopic, withOperationalQuestionAnswers, operationalEmailBody } from '../functions/src/assistedApplicationOperationalAnswers.js';
import { evaluateRedFlags, transition } from '../functions/src/assistedApplicationFlow.js';
import { candidateWithEdits } from '../functions/src/assistedApplicationCandidateEdits.js';
import { candidateAnswerForField, guardPlan, addressQuestionTopic, isAddressLikeQuestion, ownConsent } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { applyActions } from '../scripts/assisted-application/lib/portal/fill.mjs';
import { autoAnswersForPortalQuestions, candidateForForm, portalRequirementsFromMissingRequired } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import { runAutomationSweep } from '../functions/src/assistedApplicationAutomation.js';
import { reconcileOperationalAnswers } from '../scripts/assisted-application/reconcile-operational-answers.mjs';
import { openRequiredQuestions } from '../scripts/assisted-application/lib/submit.mjs';
import { provenOptionalOperationalPortalQuestion } from '../functions/src/lib/portalNativeContract.js';
import { mergeLivePortalQuestions } from '../scripts/assisted-application/lib/portal/merge-live-requirements.mjs';
import { extractFieldsInPage } from '../scripts/assisted-application/lib/portal/fields.mjs';
import { installNativeGroupIdentityInPage, nativeControlEvidenceInPage, snapshotWithNativeControlEvidence } from '../scripts/assisted-application/lib/portal/native-control-contract.mjs';

const questions = [
  { id: 'notice', question: 'Qual è il tuo attuale periodo di preavviso?', applicationQuestion: 'Attuale periodo di preavviso *', type: 'choice', options: [], required: true, source: 'portal' },
  { id: 'whatsapp', question: 'Accetti la comunicazione tramite WhatsApp?', applicationQuestion: 'Comunicazione via WhatsApp *', type: 'yes_no', options: [], required: true, source: 'portal' },
  { id: 'workload', question: 'Qual è il grado di occupazione desiderato?', type: 'choice', options: [], required: true, source: 'portal' },
];
const draft = { status: 'ready', round: 1, job: { source: 'job_detail' }, channel: { type: 'portal' }, questions };
const approved = { state: 'needs_candidate_action', round: 1, heldBy: questions.map(q => `question:${q.id}`), dispatch: { mode: 'submit', round: 1, attempts: 1 } };
const REAL_ENGLISH_PRIVACY_ACK = 'Please check this box to acknowledge that you have read the Applicant Privacy Notice.';

function serializedNativePrivacyField({ label = REAL_ENGLISH_PRIVACY_ACK, controlId = '', semanticId = '' } = {}) {
  const identifiers = [
    controlId ? `data-control-id="${controlId}"` : '',
    semanticId ? `data-semantic-id="${semanticId}"` : '',
  ].filter(Boolean).join(' ');
  const dom = new JSDOM(`<!doctype html><div data-control-id="country-of-residence" data-semantic-id="workPermit"><form><label for="privacyAck">${label}</label><input id="privacyAck" type="checkbox" required ${identifiers}></form></div>`, {
    url: 'https://jobs.example.test/apply', runScripts: 'outside-only',
  });
  try {
    Object.defineProperty(dom.window.HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true, value: () => ({ width: 100, height: 24, top: 0, left: 0, right: 100, bottom: 24 }),
    });
    Object.defineProperty(dom.window, 'CSS', { configurable: true, value: { escape: value => String(value) } });
    const readFields = dom.window.eval(`(${extractFieldsInPage.toString()})`);
    const raw = readFields({});
    const fields = raw.fields.map(field => ({ ...field, frame: 0 }));
    dom.window.eval(`(${installNativeGroupIdentityInPage.toString()})`)();
    const readEvidence = dom.window.eval(`(${nativeControlEvidenceInPage.toString()})`);
    const markers = JSON.parse(JSON.stringify(readEvidence(fields)));
    const snapshot = snapshotWithNativeControlEvidence({ ...raw, fields }, markers);
    return { field: snapshot.fields.find(field => field.kind === 'checkbox'), marker: markers[0] };
  } finally {
    dom.window.close();
  }
}

describe('operational preferences at every required-answer gate', () => {
  it('projects defaults without recording candidate facts', () => {
    const result = withOperationalQuestionAnswers(questions, {});
    expect(result.answers).toEqual({ notice: '3 mesi', whatsapp: 'Sì', workload: '100%' });
    expect(Object.values(result.defaults).every(item => item.source === 'policy_default')).toBe(true);
    expect(evaluateRedFlags(draft).candidate).toEqual([]);
    expect(openRequiredQuestions(draft)).toEqual([]);
    const actual = candidateWithEdits({ order: {}, draft, flow: {} });
    expect(actual.answers).toEqual({});
    expect(actual.profile.availability || '').toBe('');
  });

  it('preserves explicit answers and keeps genuinely hard questions open', () => {
    expect(withOperationalQuestionAnswers(questions, { notice: '1 mese', whatsapp: false, workload: 80 }).answers)
      .toEqual({ notice: '1 mese', whatsapp: false, workload: 80 });
    const mixed = { ...draft, questions: [...questions, { id: 'license', question: 'Hai la certificazione richiesta?', type: 'yes_no', required: true }] };
    expect(evaluateRedFlags(mixed).candidate).toEqual(['license']);
    expect(openRequiredQuestions(mixed).map(q => q.id)).toEqual(['license']);
    expect(transition(approved, { type: 'tick' }, { draft: mixed }).flow.state).toBe('needs_candidate_action');
  });

  it('resumes only an approved round with completely resolved, identified holds', () => {
    expect(transition(approved, { type: 'tick' }, { draft }).effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'resolved_candidate_answers' }]);
    for (const blocked of [
      { ...approved, dispatch: { mode: 'draft', round: 1 } },
      { ...approved, heldBy: ['question:unknown'] },
      { ...approved, heldBy: ['document:degree'] },
      { ...approved, postingExpiredAt: Date.now() },
    ]) expect(transition(blocked, { type: 'tick' }, { draft }).flow.state).toBe('needs_candidate_action');
    expect(transition(approved, { type: 'tick' }, { draft: { ...draft, factCheck: { unsupported: [{ field: 'letter', kind: 'skill', token: 'unknown' }] } } }).flow.state).toBe('needs_candidate_action');
  });

  it('keeps only unanswered questions in a portal wait', () => {
    const hard = { id: 'hard', question: 'Hai un permesso di lavoro?', type: 'text', required: true };
    const result = transition({ ...approved, state: 'submitting' }, { type: 'submit_needs_candidate', questions: [...questions, hard] }, { draft: { ...draft, questions: [...questions, hard] } });
    expect(result.flow.heldBy).toEqual(['question:hard']);
  });
});

describe('scope, languages and actual field options', () => {
  it.each([
    ['Notice period', '3 months'], ['Kündigungsfrist', '3 Monate'], ['Délai de préavis', '3 mois'], ['Periodo di preavviso', '3 mesi'],
  ])('uses the language of %s', (label, value) => expect(operationalDefaultAnswer({ label })?.value).toBe(value));

  it.each([
    ['it', 'Grado di occupazione'], ['de', 'Beschäftigungsgrad'], ['de', 'Pensum'], ['fr', "Taux d’activité"], ['en', 'Workload'],
  ])('defaults a neutral workload label to 100%% in %s', (_locale, label) => {
    const question = { label, type: 'choice', options: ['80%', '100%'], required: true };
    expect(operationalQuestionTopic(question)).toBe('preferred_workload');
    expect(operationalDefaultAnswer(question)).toMatchObject({ value: '100%', topic: 'preferred_workload' });
  });

  it('rejects a neutral workload label when another prompt representation or option adds a hard constraint', () => {
    for (const question of [
      { label: 'Pensum', applicationQuestion: 'Required workload', options: ['80%', '100%'] },
      { label: 'Grado di occupazione', context: 'night shifts', options: ['80%', '100%'] },
      { label: 'Taux d’activité', options: ['100% on shifts', '80%'] },
      { label: 'Grado di occupazione', options: ['Fino all’80%', '100%'] },
      { label: 'Workload', context: 'What workload are you available for?', options: ['80%', '100%'] },
      { label: 'Workload', options: ['Available 80%', '100%'] },
    ]) {
      expect(operationalQuestionTopic(question)).toBeNull();
      expect(operationalDefaultAnswer(question)).toBeNull();
    }
  });

  it.each([
    'Grado di occupazione attuale', 'Current workload', 'Aktueller Beschäftigungsgrad', 'Taux d’activité actuel',
    'Grado di occupazione richiesto', 'Required workload', 'Erforderlicher Beschäftigungsgrad', 'Taux d’activité requis',
    'Employer requires a 100% workload', 'Il datore richiede un grado di occupazione del 100%',
    'Der Arbeitgeber verlangt ein Pensum von 100%', 'Le poste exige un taux d’activité de 100%',
    'Workload max 80%', 'Workload up to 80%', 'Grado di occupazione max 80%', 'Grado di occupazione fino a 80%',
    'Grado di occupazione fino al 80%', 'Grado di occupazione fino all’80%',
    'Pensum max. 80%', 'Pensum bis zu 80%', 'Taux d’activité max 80%', 'Taux d’activité jusqu’à 80%',
    'Grado di occupazione in ore', 'Workload in hours', 'Beschäftigungsgrad in Stunden', 'Taux d’activité en heures',
    'Grado di occupazione su turni', 'Workload in shifts', 'Pensum im Schichtdienst', 'Taux d’activité en horaires postés',
    'Workload must be at least 80%', 'At least 80% workload', 'Grado di occupazione almeno 80%',
    'Pensum muss mindestens 80%', 'Taux d’activité d’au moins 80%',
    'What workload are you available for?', 'What workload availability do you have?', 'What workload are you unavailable for?',
  ])('does not default workload with a hard constraint: %s', label => {
    expect(operationalQuestionTopic({ label })).toBeNull();
    expect(operationalDefaultAnswer({ label })).toBeNull();
  });

  it.each([
    'Can you start within 1 month?', 'Can you confirm a notice period of 1 month?',
    'Earliest start date', 'Notice period maximum 1 month', 'Do you have WhatsApp?',
    'Your WhatsApp number', 'WhatsApp privacy conditions',
    'Hai esperienza nella comunicazione via WhatsApp?', 'Can you work 100% shifts?',
    'Hai un diploma?', 'Confermi disponibilità al 100% richiesta?',
    'What is your notice period and earliest possible start date?',
    'Qual è il preavviso e la data di inizio?', 'Kündigungsfrist und frühester Eintrittstermin',
    'Délai de préavis et date de début', 'Your notice period and desired workload',
    'What is your notice period and salary expectation?',
    'Do you consent to be contacted via WhatsApp?', 'Consenso al contatto via WhatsApp',
    'Einwilligung zur Kommunikation per WhatsApp', 'Consentement au contact par WhatsApp',
    'WhatsApp contact and data processing',
  ])('does not invent facts or consent: %s', label => expect(operationalDefaultAnswer({ label, type: 'yes_no' })).toBeNull());

  it.each([
    ['it', 'Seleziona questa casella per confermare di aver letto l’Informativa sulla privacy per i candidati.'],
    ['de', 'Aktivieren Sie dieses Kontrollkästchen, um zu bestätigen, dass Sie die Datenschutzerklärung für Bewerber gelesen haben.'],
    ['en', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.'],
    ['fr', 'Veuillez cocher cette case pour confirmer que vous avez pris connaissance de l’avis de confidentialité destiné aux candidats.'],
    ['real-en', REAL_ENGLISH_PRIVACY_ACK],
  ])('defaults only the sole privacy-reading checkbox in %s', (_locale, label) => {
    const question = { id: 'privacy', label, type: 'checkbox', required: true };
    expect(operationalQuestionTopic(question)).toBe('privacy_review_ack');
    expect(operationalDefaultAnswer(question)).toMatchObject({ value: 'true', topic: 'privacy_review_ack' });
    expect(candidateAnswerForField({ identity: {}, profile: {}, answers: {} }, { ...question, kind: 'checkbox' }))
      .toMatchObject({ value: 'true', source: 'policy_default' });
  });

  it.each([
    ['en', 'I have read and accept the Privacy Policy. *'],
    ['it', 'Ho letto e accetto l’informativa sulla privacy. *'],
    ['de', 'Ich habe die Datenschutzerklärung gelesen und akzeptiert. *'],
    ['fr', 'J’ai lu et j’accepte la politique de confidentialité. *'],
  ])('defaults an accepted application privacy notice in %s', (_locale, label) => {
    const question = { id: `privacy_notice_${_locale}`, question: label, label, applicationQuestion: label, type: 'checkbox', required: true };
    expect(operationalQuestionTopic(question)).toBe('application_privacy_notice');
    expect(operationalDefaultAnswer(question)).toMatchObject({ value: 'true', topic: 'application_privacy_notice' });
  });

  it('selects the only affirmative yes/no option and leaves other privacy controls unanswered', () => {
    const binary = {
      question: 'I have read and accept the Privacy Policy.', type: 'choice',
      options: ['Yes, I accept', 'No, I do not accept'],
    };
    expect(operationalDefaultAnswer(binary)).toMatchObject({ value: 'Yes, I accept', topic: 'application_privacy_notice' });
    expect(operationalQuestionTopic({ ...binary, options: ['Yes, I accept', 'No, I do not accept', 'Ask me later'] })).toBeNull();
    expect(operationalQuestionTopic({ ...binary, type: 'yes_no', options: ['Yes, I accept', 'No, I do not accept', 'Ask me later'] })).toBeNull();
    expect(operationalDefaultAnswer({ ...binary, type: 'text', options: [] })).toBeNull();
  });

  it('automatically accepts current-application privacy text fields in the candidate language', () => {
    const questions = [
      {
        id: 'processing',
        question: 'Acconsento al trattamento dei miei dati personali da parte di Delvitech SA esclusivamente nella misura necessaria per valutare la mia idoneità alla posizione per la quale mi candido (art. 328b CO, art. 6 FADP).',
        applicationQuestion: 'I consent to Delvitech SA processing my personal data solely to the extent necessary to assess my suitability for the position for which I am applying (Art. 328b CO, Art. 6 FADP).',
        type: 'text', required: true, context: 'Privacy Consent Current Application', source: 'portal',
      },
      {
        id: 'rights',
        question: 'Ho letto l’Informativa sulla privacy. So di poter richiedere l’accesso, la rettifica o la cancellazione dei miei dati e revocare il mio consenso in qualsiasi momento scrivendo a hr@delvi.tech.',
        applicationQuestion: 'I have read the Privacy Notice. I know that I can request access to, correction or deletion of my data and withdraw my consent at any time by writing to hr@delvi.tech.',
        type: 'text', required: true, context: 'Privacy Rights and Withdrawal Acknowledged', source: 'portal',
      },
    ];

    expect(questions.map(question => operationalQuestionTopic(question))).toEqual([
      'application_data_processing_consent', 'privacy_review_ack',
    ]);
    expect(operationalDefaultAnswer(questions[0], { locale: 'it' })).toMatchObject({
      value: 'Acconsento', topic: 'application_data_processing_consent', source: 'policy_default',
    });
    expect(operationalDefaultAnswer(questions[1], { locale: 'it' })).toMatchObject({
      value: 'Acconsento', topic: 'privacy_review_ack', source: 'policy_default',
    });
    expect(withOperationalQuestionAnswers(questions, {}, { locale: 'it' }).answers).toEqual({
      processing: 'Acconsento', rights: 'Acconsento',
    });
    expect(evaluateRedFlags({ questions }).candidate).toEqual([]);
    const retry = transition(
      { state: 'submitting', round: 1, heldBy: [], dispatch: { mode: 'submit', round: 1, attempts: 1 } },
      { type: 'submit_needs_candidate', round: 1, questions: questions.map(question => question.id) },
      { draft: { questions }, answers: {}, nowMs: 1 },
    );
    expect(retry.flow.state).toBe('submitting');
    expect(retry.effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'existing_candidate_answers', attempts: 2 }]);
  });

  it('does not auto-accept optional privacy purposes in a text field', () => {
    const question = {
      question: 'Acconsento al trattamento dei miei dati personali per marketing e newsletter.',
      type: 'text', required: true, source: 'portal',
    };
    expect(operationalQuestionTopic(question)).toBeNull();
    expect(operationalDefaultAnswer(question)).toBeNull();
  });

  it('does not turn combined marketing or candidate-fact statements into an application privacy default', () => {
    const marketing = {
      question: 'I have read and accept the Privacy Policy for marketing and newsletters.',
      type: 'checkbox', required: true,
    };
    const workPermit = {
      question: 'I have read and accept the Privacy Policy and confirm I have a work permit.',
      type: 'checkbox', required: true,
    };
    expect(operationalQuestionTopic(marketing)).not.toBe('application_privacy_notice');
    expect(operationalDefaultAnswer(marketing)).toBeNull();
    expect(operationalQuestionTopic(workPermit)).toBeNull();
    expect(operationalDefaultAnswer(workPermit)).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Do you consent to receive our marketing newsletter?', type: 'yes_no', options: ['Yes', 'No'],
    })).toMatchObject({ value: 'No', topic: 'platform:marketing_opt_in' });
  });

  it('does not infer a privacy label from unreadable question context', () => {
    const question = {
      id: 'privacy_context_only', question: '', label: '', applicationQuestion: '',
      context: 'I have read and accept the Privacy Policy.', type: 'checkbox', required: true,
    };
    expect(operationalQuestionTopic(question)).toBeNull();
    expect(operationalDefaultAnswer(question)).toBeNull();
  });

  it.each([
    ['it', 'Seleziona questa casella per confermare di aver letto l’Informativa sulla privacy per i candidati.'],
    ['de', 'Aktivieren Sie dieses Kontrollkästchen, um zu bestätigen, dass Sie die Datenschutzerklärung für Bewerber gelesen haben.'],
    ['en', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.'],
    ['fr', 'Veuillez cocher cette case pour confirmer que vous avez pris connaissance de l’avis de confidentialité destiné aux candidats.'],
  ])('carries the real DOM privacy checkbox through native snapshot, question reduction and default in %s', (_locale, label) => {
    const { field, marker } = serializedNativePrivacyField({ label });
    expect(marker).toMatchObject({ nativeControlOwned: true, controlId: '', semanticId: '' });
    expect(field).toMatchObject({ kind: 'checkbox', controlId: '', semanticId: '' });
    expect(ownConsent(field)).toBe(true);
    const reduced = mergeLivePortalQuestions(
      [{ id: 'legacy_privacy_ack', source: 'portal', question: label, applicationQuestion: label, type: 'text', options: [], required: true }],
      [{ id: 'live_privacy_ack', source: 'portal', question: label, applicationQuestion: label, type: 'text', options: [], required: true,
        controlId: field.controlId, semanticId: field.semanticId }],
    );
    expect(reduced.ambiguous).toBe(false);
    expect(reduced.questions[0]).toMatchObject({ controlId: '', semanticId: '' });
    expect(operationalQuestionTopic(reduced.questions[0])).toBe('privacy_review_ack');
    const expectedAnswer = _locale === 'fr' ? 'Oui' : 'Yes';
    expect(operationalDefaultAnswer(reduced.questions[0])).toMatchObject({ value: expectedAnswer, topic: 'privacy_review_ack' });
    const plan = guardPlan({ actions: [], missingRequired: [] }, [field], { identity: {}, profile: {}, answers: {} });
    expect(plan.actions).toContainEqual(expect.objectContaining({ fieldId: field.id, action: 'check' }));
    expect(plan.missingRequired).toEqual([]);
  });

  it.each([
    ['country control', { controlId: 'country-of-residence' }],
    ['work permit semantic', { semanticId: 'workPermit' }],
    ['qualification semantic', { semanticId: 'qualification' }],
  ])('keeps a factual native identifier as a required hold through the real DOM reader in %s', (_name, identifiers) => {
    const { field, marker } = serializedNativePrivacyField(identifiers);
    expect(marker).toMatchObject({ nativeControlOwned: true, ...identifiers });
    expect(field).toMatchObject({ kind: 'checkbox', ...identifiers });
    expect(ownConsent(field)).toBe(false);
    const question = { id: field.id, source: 'portal', question: field.label, applicationQuestion: field.label, type: 'text', options: [], required: true, ...identifiers };
    expect(operationalQuestionTopic(question)).toBeNull();
    expect(operationalDefaultAnswer(question)).toBeNull();
    const plan = guardPlan({ actions: [], missingRequired: [] }, [field], { identity: {}, profile: {}, answers: {} });
    expect(plan.actions).toEqual([]);
    expect(plan.missingRequired).toContainEqual(expect.objectContaining({ fieldId: field.id }));
  });

  it('keeps an explicit No on a real privacy checkbox as an uncheck and candidate hold', () => {
    const { field } = serializedNativePrivacyField();
    const plan = guardPlan({ actions: [], missingRequired: [] }, [field], {
      identity: {}, profile: {}, answers: {},
      portalQuestionsAnswered: [{ question: field.label, answer: 'No', source: 'candidate' }],
    });
    expect(plan.actions).toContainEqual(expect.objectContaining({ fieldId: field.id, action: 'uncheck' }));
    expect(plan.missingRequired).toContainEqual(expect.objectContaining({ fieldId: field.id }));
  });

  it('defaults the legacy text descriptor without an original native contract', () => {
    const question = {
      id: 'portal_privacy_ack', question: 'Seleziona questa casella per confermare di aver letto l\'Informativa sulla privacy per i candidati.',
      applicationQuestion: REAL_ENGLISH_PRIVACY_ACK, type: 'text', options: [], required: true, source: 'portal',
    };
    expect(question.originalNativeContract).toBeUndefined();
    expect(operationalQuestionTopic(question)).toBe('privacy_review_ack');
    expect(operationalDefaultAnswer(question)).toMatchObject({ value: 'Yes', topic: 'privacy_review_ack' });
  });

  it.each([
    ['factual sibling', 'Country of residence'],
    ['optional-purpose sibling', 'Privacy notice for marketing'],
  ])('keeps a privacy default closed when another question representation is a %s', (_name, sibling) => {
    const italianPrompt = 'Seleziona questa casella per confermare di aver letto l\'Informativa sulla privacy per i candidati.';
    const question = {
      id: 'q1', kind: 'checkbox', question: italianPrompt, applicationQuestion: sibling,
      type: 'text', options: [], required: true, source: 'portal',
    };
    expect(operationalQuestionTopic(question)).toBeNull();
    expect(operationalDefaultAnswer(question)).toBeNull();

    const field = {
      id: 'q1', kind: 'checkbox', inputType: 'checkbox', type: 'text', label: italianPrompt,
      question: italianPrompt, applicationQuestion: sibling, required: true, checked: false, options: [],
    };
    const plan = guardPlan({ actions: [], missingRequired: [] }, [field], { identity: {}, profile: {}, answers: {} });
    expect(plan.actions).not.toContainEqual(expect.objectContaining({ fieldId: field.id, action: 'check' }));
    expect(plan.missingRequired).toContainEqual(expect.objectContaining({ fieldId: field.id }));
  });

  it.each([
    ['country control', { controlId: 'country-of-residence' }],
    ['work permit semantic', { semanticId: 'workpermit' }],
  ])('does not default the legacy text descriptor when its native identifier is factual: %s', (_name, identifiers) => {
    const question = {
      id: 'portal_privacy_ack', question: REAL_ENGLISH_PRIVACY_ACK, applicationQuestion: REAL_ENGLISH_PRIVACY_ACK,
      type: 'text', options: [], required: true, source: 'portal', ...identifiers,
    };
    expect(operationalQuestionTopic(question)).toBeNull();
    expect(operationalDefaultAnswer(question)).toBeNull();
  });

  it.each([
    ['country control', { controlId: 'country-of-residence' }],
    ['work permit semantic', { semanticId: 'workpermit' }],
  ])('keeps a factual native checkbox on the candidate path: %s', (_name, identifiers) => {
    const field = {
      id: 'privacy_ack', kind: 'checkbox', inputType: 'checkbox', type: 'text', label: REAL_ENGLISH_PRIVACY_ACK,
      required: true, checked: false, options: [], ...identifiers,
    };
    expect(ownConsent(field)).toBe(false);
    const plan = guardPlan({ actions: [], missingRequired: [] }, [field], { identity: {}, profile: {}, answers: {} });
    expect(plan.actions).toEqual([]);
    expect(plan.missingRequired).toContainEqual(expect.objectContaining({ fieldId: field.id }));
  });

  it('ignores object-valued metadata instead of coercing it into a contradictory identifier', () => {
    const question = { label: REAL_ENGLISH_PRIVACY_ACK, type: 'checkbox', controlId: { value: 'country' } };
    expect(operationalQuestionTopic(question)).toBe('privacy_review_ack');
    expect(operationalDefaultAnswer(question)).toMatchObject({ topic: 'privacy_review_ack' });
  });

  it('retains native privacy identifiers while merging a live portal descriptor', () => {
    const label = REAL_ENGLISH_PRIVACY_ACK;
    const merged = mergeLivePortalQuestions(
      [{ id: 'privacy_ack', source: 'portal', applicationQuestion: label, required: true }],
      [{ id: 'live_privacy_ack', source: 'portal', question: label, applicationQuestion: label, required: true,
        controlId: 'country-of-residence', semanticId: 'workpermit' }],
    );
    expect(merged.ambiguous).toBe(false);
    expect(merged.questions[0]).toMatchObject({ controlId: 'country-of-residence', semanticId: 'workpermit' });
  });

  it.each([['default', {}, true], ['false', { answer: false }, false], ['No', { answer: 'No' }, false]])
    ('projects a privacy checkbox through guardPlan and applyActions without a model action: %s', async (_name, answerPatch, expected) => {
      const field = { id: 'privacy_ack', kind: 'checkbox', inputType: 'checkbox', type: 'text', label: REAL_ENGLISH_PRIVACY_ACK, required: true, checked: false, options: [] };
      const candidate = {
        identity: {}, profile: {}, answers: {},
        portalQuestionsAnswered: answerPatch.answer === undefined ? [] : [{ question: REAL_ENGLISH_PRIVACY_ACK, answer: answerPatch.answer, source: 'answers' }],
      };
      const guarded = guardPlan({ actions: [], missingRequired: [] }, [field], candidate);
      expect(guarded.actions).toContainEqual(expect.objectContaining({ fieldId: field.id, action: expected ? 'check' : 'uncheck' }));
      const dom = new JSDOM('<!doctype html><input data-aa-id="privacy_ack" type="checkbox">', { url: 'https://jobs.example.test/apply' });
      const element = dom.window.document.querySelector('input');
      const locator = {
        first: () => locator,
        elementHandle: async () => ({ dispose: async () => {} }),
        evaluate: async (fn: any, arg?: any) => fn(element, arg),
        setChecked: async (checked: boolean) => { element.checked = checked; },
        isChecked: async () => element.checked,
      };
      const frame = { locator: () => locator };
      const result = await applyActions({ frames: () => [frame], mainFrame: () => frame } as any, [field], guarded.actions, {}, { pause: async () => {} });
      expect(result).toEqual([expect.objectContaining({ fieldId: field.id, ok: true })]);
      expect(element.checked).toBe(expected);
      dom.window.close();
    });

  it('keeps an existing native tick answered, while an explicit refusal can remove it', () => {
    const field = { id: 'privacy_ack', kind: 'checkbox', inputType: 'checkbox', type: 'text', label: REAL_ENGLISH_PRIVACY_ACK, required: true, checked: true, options: [] };
    const defaultPlan = guardPlan({ actions: [], missingRequired: [] }, [field], { identity: {}, profile: {}, answers: {} });
    expect(defaultPlan).toEqual({ actions: [], missingRequired: [] });
    const refusalPlan = guardPlan({ actions: [], missingRequired: [] }, [field], {
      identity: {}, profile: {}, answers: {},
      portalQuestionsAnswered: [{ question: REAL_ENGLISH_PRIVACY_ACK, answer: 'No', source: 'answers' }],
    });
    expect(refusalPlan.actions).toContainEqual(expect.objectContaining({ fieldId: field.id, action: 'uncheck' }));
    expect(refusalPlan.missingRequired).toContainEqual(expect.objectContaining({ fieldId: field.id }));
  });

  it('lets explicit false win over the privacy soft default and rejects contradictions', () => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const question = { id: 'privacy', label, type: 'checkbox', required: true };
    expect(withOperationalQuestionAnswers([question], { privacy: false }).answers).toEqual({ privacy: false });
    for (const answer of [false, 'No']) {
      const formCandidate = candidateForForm({
        identity: { name: 'Test Candidate', email: 'candidate@example.test', phone: '' }, profile: {},
        answers: { privacy: answer }, draft: { questions: [{ ...question, applicationQuestion: label }] },
        portalQuestions: [{ ...question, applicationQuestion: label }],
      });
      expect(formCandidate.portalQuestionsAnswered).toContainEqual(expect.objectContaining({ answer: String(answer) }));
    }
    for (const answer of [false, 'No']) {
      expect(candidateAnswerForField({ identity: {}, profile: {}, answers: {}, portalQuestionsAnswered: [{ question: label, answer, source: 'candidate' }] }, { ...question, kind: 'checkbox' }))
        .toMatchObject({ value: String(answer), source: 'answers' });
    }
    for (const variant of [
      `${label} and agree to the terms`,
      `${label} and have 5 years of experience`,
      `${label} for marketing`,
      `${label} for the talent pool`,
      `${label} and share data with third parties`,
      `${label} and agree to the subscription`,
      { label, name: 'country' },
      { label, id: 'experienceYears' },
    ]) {
      const candidateQuestion = typeof variant === 'string' ? { label: variant, type: 'checkbox' } : { ...variant, type: 'checkbox' };
      expect(operationalDefaultAnswer(candidateQuestion)).toBeNull();
    }
    for (const metadata of [
      { ariaLabel: 'Email' },
      { semanticId: 'candidate_phone' },
      { semanticId: 'cellulare' },
      { name: 'residence_address' },
      { semanticId: 'PLZ' },
      { ariaDescription: 'Candidate data disclosed to our partners' },
    ]) expect(operationalDefaultAnswer({ ...question, ...metadata })).toBeNull();
  });

  it('keeps the native optional contract on the same privacy-review topic', () => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const question = {
      source: 'portal', required: false, applicationQuestion: label,
      portalNativeContract: {
        version: 'native-contract-v1', round: 1, url: 'https://join.com/apply', observedAt: 1,
        required: false, requiredEvidence: 'aria-required:false', topic: 'privacy_review_ack',
        frame: 0, form: 0, fieldId: 'privacy', label,
      },
    };
    expect(provenOptionalOperationalPortalQuestion(question, {
      round: 1, channel: { applyUrl: 'https://join.com/apply' },
    })).toBe(true);
  });

  it.each(['application_data_processing_consent', 'application_data_retention'])('accepts a proven optional %s field', topic => {
    const label = topic === 'application_data_processing_consent'
      ? 'I consent to processing my personal data for this application.'
      : 'How long should we retain your personal data?';
    const question = {
      source: 'portal', required: false, applicationQuestion: label,
      portalNativeContract: {
        version: 'native-contract-v1', round: 1, url: 'https://join.com/apply', observedAt: 1,
        required: false, requiredEvidence: 'aria-required:false', topic,
        frame: 0, form: 0, fieldId: topic, label,
      },
    };
    expect(provenOptionalOperationalPortalQuestion(question, {
      round: 1, channel: { applyUrl: 'https://join.com/apply' },
    })).toBe(true);
  });

  it('rejects an optional data-processing contract that adds a third-party purpose', () => {
    const label = 'I consent to processing my personal data and sharing it with marketing partners.';
    const question = {
      source: 'portal', required: false, applicationQuestion: label,
      portalNativeContract: {
        version: 'native-contract-v1', round: 1, url: 'https://join.com/apply', observedAt: 1,
        required: false, requiredEvidence: 'aria-required:false', topic: 'application_data_processing_consent',
        frame: 0, form: 0, fieldId: 'consent', label,
      },
    };
    expect(provenOptionalOperationalPortalQuestion(question, {
      round: 1, channel: { applyUrl: 'https://join.com/apply' },
    })).toBe(false);
  });

  it.each([
    ['country control', { controlId: 'country-of-residence' }],
    ['work permit semantic', { semanticId: 'workpermit' }],
    ['email aria label', { ariaLabel: 'Email' }],
    ['supplemental email label', { labels: ['Email'] }],
    ['incomplete accessible metadata', { privacyMetadataIncomplete: true }],
    ['Italian mobile semantic', { semanticId: 'cellulare' }],
    ['postal address name', { name: 'residence_address' }],
  ])('rejects a native optional privacy contract with a factual identifier: %s', (_name, identifiers) => {
    const label = REAL_ENGLISH_PRIVACY_ACK;
    const question = {
      source: 'portal', required: false, applicationQuestion: label, ...identifiers,
      portalNativeContract: {
        version: 'native-contract-v1', round: 1, url: 'https://join.com/apply', observedAt: 1,
        required: false, requiredEvidence: 'aria-required:false', topic: 'privacy_review_ack',
        frame: 0, form: 0, fieldId: 'privacy', label, ...identifiers,
      },
    };
    expect(provenOptionalOperationalPortalQuestion(question, {
      round: 1, channel: { applyUrl: 'https://join.com/apply' },
    })).toBe(false);
  });

  it('rejects compound text prompts independently of their input type', () => {
    for (const question of [
      'What is your notice period and earliest possible start date?',
      'Qual è il preavviso e la data di inizio?',
      'What is your notice period and salary expectation?',
      'Your notice period and desired workload',
    ]) expect(operationalDefaultAnswer({ question, type: 'text' })).toBeNull();
    expect(operationalDefaultAnswer({ question: 'Do you consent to be contacted via WhatsApp?', type: 'yes_no' })).toBeNull();
  });

  it('requires an available preference and respects validation bounds', () => {
    expect(operationalDefaultAnswer({ label: 'Notice period', options: [{ label: '3 months', value: 'notice_3' }] })?.value).toBe('3 months');
    expect(operationalDefaultAnswer({ label: 'Notice period', options: ['1 month', '6 months'] })).toBeNull();
    expect(operationalDefaultAnswer({ label: 'Notice period (months)', type: 'number', validation: { max: 2 } })).toBeNull();
    expect(operationalDefaultAnswer({ label: 'Notice period', type: 'date' })).toBeNull();
  });

  it('fills the portal without promoting defaults into confirmed CV facts', () => {
    const candidate = { identity: {}, profile: { availability: 'Immediately' }, answers: {} };
    const field = { id: 'notice', label: 'Notice period', kind: 'text', required: true, options: [] };
    expect(candidateAnswerForField(candidate, field)).toMatchObject({ value: '3 months', source: 'policy_default' });
    const guarded = guardPlan({ actions: [{ fieldId: 'notice', action: 'fill', value: '1 month', source: 'rule' }], missingRequired: [] }, [field], candidate);
    expect(guarded.actions).toEqual([expect.objectContaining({ value: '3 months', source: 'policy_default' })]);
    expect(guarded.missingRequired).toEqual([]);
    expect(autoAnswersForPortalQuestions({ questions, candidate })).toEqual({});
    expect(candidate.answers).toEqual({});
  });

  it.each([
    ['Comunicazione via WhatsApp', 'Sì'], ['Contatto via WhatsApp', 'Sì'], ['Communication via WhatsApp', 'Yes'],
    ['Kommunikation per WhatsApp', 'Ja'], ['Communication par WhatsApp', 'Oui'], ['Communication sur WhatsApp', 'Oui'],
  ])('recognizes an unconditional contact preference even when the ATS reports text: %s', (label, value) => {
    const field = { id: 'contact', label, kind: 'text', type: 'text', required: true, options: [] };
    expect(addressQuestionTopic(label)).toBe('');
    expect(isAddressLikeQuestion(label)).toBe(false);
    const candidate = { identity: { address: { street: 'Example Street 12' } }, profile: {}, answers: {} };
    expect(candidateAnswerForField(candidate, field)).toMatchObject({ value, source: 'policy_default' });
    const question = { ...field, question: label };
    const result = transition({ ...approved, state: 'submitting', dispatch: { ...approved.dispatch, attempts: 2 } }, {
      type: 'submit_needs_candidate', questions: ['contact'], questionDetails: [question],
    }, { draft: { ...draft, questions: [question] } });
    expect(result.flow.state).toBe('owner_takeover');
    expect(result.flow.heldBy).toEqual(['portal:portal_needs_candidate']);
    expect(result.effects).not.toContainEqual(expect.objectContaining({ kind: 'candidate_action_needed' }));
  });

  it('uses the explicit locale when a contact label is shared by French and English', () => {
    expect(operationalDefaultAnswer({ label: 'Communication via WhatsApp', type: 'text' }, { locale: 'fr' })?.value).toBe('Oui');
  });

  it.each(['Via', 'Via / Piazza', 'Nome della via', 'Qual è la tua via e il numero civico?', 'Via e numero'])('retains real street fields: %s', label => {
    expect(addressQuestionTopic(label)).toMatch(/^address/);
    expect(isAddressLikeQuestion(label)).toBe(true);
  });

  it.each(['Accetti marketing tramite WhatsApp?', 'Communication via WhatsApp for marketing'])('declines a pure marketing request (owner decision 2026-11-09): %s', question => {
    expect(operationalDefaultAnswer({ question, type: 'yes_no' })).toMatchObject({ value: 'No', source: 'policy_default' });
    expect(operationalDefaultAnswer({ question: `${question} e trattamento dei dati personali`, type: 'yes_no' })).toBeNull();
  });

  it.each(['Comunicazione via WhatsApp e consenso privacy', 'Explain communication via WhatsApp', 'Your WhatsApp number'])('keeps other text questions unresolved: %s', question => {
    expect(operationalDefaultAnswer({ question, type: 'text' })).toBeNull();
    expect(addressQuestionTopic(question)).toBe('');
  });

  it('includes required defaults in an email without editing its stored draft', () => {
    const emailDraft = { ...draft, language: 'it', applicationEmail: { body: 'Buongiorno' } };
    expect(operationalEmailBody(emailDraft)).toContain('3 mesi');
    expect(operationalEmailBody(emailDraft)).toContain('100%');
    expect(emailDraft.applicationEmail.body).toBe('Buongiorno');
  });
});

describe('application consent and minimum retention defaults', () => {
  const processingConsent = 'Dichiaro di aver letto e compreso la Dichiarazione sulla protezione dei dati dell’EOC. Acconsento che i miei dati personali vengano trattati e conservati in conformità con tale Dichiarazione e con le normative vigenti in materia di protezione dei dati in Svizzera.';
  const retentionQuestion = 'Per quanto tempo autorizzi l’EOC a conservare i tuoi dati personali?';
  const retentionOptions = [
    'Do il mio consenso affinché i miei dati vengano memorizzati anche successivamente a una concreta richiesta di occupazione e dopo essere stato informato di offerte di lavoro interessanti.',
    'Desidero che i miei dati vengano eliminati dopo la procedura di candidatura corrente.',
  ];

  it('defaults to the application data-processing consent without opting into other purposes', () => {
    const question = { id: 'privacy', question: processingConsent, applicationQuestion: processingConsent, type: 'checkbox', required: false };
    expect(operationalQuestionTopic(question)).toBe('application_data_processing_consent');
    expect(operationalDefaultAnswer(question)).toMatchObject({ value: 'true', topic: 'application_data_processing_consent', source: 'policy_default' });
    const frenchAuthorization = "J'autorise le traitement de mes données personnelles";
    const frenchQuestion = { id: 'privacy_fr', question: frenchAuthorization, applicationQuestion: frenchAuthorization, type: 'checkbox', required: true };
    expect(operationalQuestionTopic(frenchQuestion)).toBe('application_data_processing_consent');
    expect(operationalDefaultAnswer(frenchQuestion)).toMatchObject({ value: 'true', topic: 'application_data_processing_consent', source: 'policy_default' });
    const native = { id: 'privacy', kind: 'checkbox', type: 'checkbox', label: processingConsent, required: false };
    expect(ownConsent(native)).toBe(true);
    expect(guardPlan({ actions: [], missingRequired: [] }, [native], { identity: {}, profile: {}, answers: {} }).actions)
      .toContainEqual(expect.objectContaining({ fieldId: 'privacy', action: 'check', source: 'consent' }));
    expect(operationalDefaultAnswer({
      ...question,
      applicationQuestion: `${processingConsent} Accetto inoltre di ricevere offerte e comunicazioni promozionali.`,
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'I consent to the processing of my personal data for marketing and future job offers.', type: 'checkbox', required: true,
    })).toBeNull();
    expect(operationalDefaultAnswer({ ...question, question: `${processingConsent} Do you confirm your date of birth?` })).toBeNull();
    expect(operationalDefaultAnswer({
      ...question, type: 'choice', options: ['I agree to the processing of my personal data', 'No'],
    })?.value).toBe('I agree to the processing of my personal data');
    expect(operationalDefaultAnswer({
      ...question, type: 'choice', options: ['I agree to share my personal data with marketing partners', 'No'],
    })).toBeNull();
  });

  it('selects the shortest native retention option and leaves an ambiguous catalogue open', () => {
    const question = {
      id: 'retention', question: retentionQuestion, applicationQuestion: retentionQuestion,
      type: 'choice', required: true, options: retentionOptions,
    };
    expect(operationalQuestionTopic(question)).toBe('application_data_retention');
    expect(operationalDefaultAnswer(question)).toMatchObject({
      value: retentionOptions[1], topic: 'application_data_retention', source: 'policy_default',
    });
    expect(withOperationalQuestionAnswers([question], {}).answers.retention).toBe(retentionOptions[1]);
    expect(operationalDefaultAnswer({
      question: 'How long should we retain your personal data?', type: 'choice',
      options: ['Keep the data in the future talent pool', 'Retain it as required by law'],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'How long should we retain your personal data?', type: 'choice',
      options: ['Retain the data for 2 years', 'Retain the data for 6 months'],
    })?.value).toBe('Retain the data for 6 months');
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I consent to my data being stored, including after a specific job has been filled, and to being advised of any interesting job offers.',
        'I would like my data to be deleted once the present application process is complete.',
      ],
    })?.value).toBe('I would like my data to be deleted once the present application process is complete.');
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I consent to my data being stored, including after a specific job has been filled, and to being advised of any interesting job offers.',
        'I would like my data to be deleted once this application process is complete.',
      ],
    })?.value).toBe('I would like my data to be deleted once this application process is complete.');
    const unrelatedNegation = 'I would like my data to be deleted once this application process is complete. This answer is not conditional.';
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I consent to my data being stored for future job offers.',
        unrelatedNegation,
      ],
    })?.value).toBe(unrelatedNegation);
    const unicodeWording = 'I would like my data to be deleted once the\u200B “present” application process is complete — thank you.';
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I consent to my data being stored, including after a specific job has been filled, and to being advised of any interesting job offers.',
        unicodeWording,
      ],
    })?.value).toBe(unicodeWording);
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I would like my data deleted once an application process has ended.',
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I do not want my data to be deleted once the present application process is complete.',
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'without deleting data after this application',
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'do not under any circumstances for any reason whatsoever delete after this application',
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        "I wouldn't want my data to be deleted once this application process is complete.",
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        "I needn't delete my data once this application process is complete.",
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I do not want my data deleted; keep it only for this application.',
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'How long may we retain your personal data for this application?', type: 'choice',
      options: [
        'I do not consent to my data being deleted once this application process is complete.',
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Data release *', type: 'choice',
      options: [
        'I would like my data to be deleted once the present application process is rejected.',
        'Retain the data for 6 months',
      ],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'How long may we retain my personal data?', type: 'choice',
      options: [
        { label: 'Keep my data for 6 months', value: '6_months' },
        { label: 'Keep my data for future opportunities', value: 'future' },
      ],
    })?.value).toBe('Keep my data for 6 months');
    expect(operationalDefaultAnswer({
      question: 'How long may we retain my personal data?', type: 'choice',
      options: [
        { label: 'Available for future opportunities for 2 years', value: 'future_2_years' },
        { label: 'Keep my data for 6 months', value: '6_months' },
      ],
    })?.value).toBe('Keep my data for 6 months');
    expect(operationalDefaultAnswer({
      question: 'How long may we retain my personal data?', type: 'choice',
      options: [{ label: 'Available for future opportunities for 2 years', value: 'future_2_years' }],
    })).toBeNull();
    expect(operationalDefaultAnswer({
      question: 'Per quanto tempo conservare i dati personali?', type: 'choice',
      options: ['Conserva i dati per 1 anno', 'Conserva i dati per 1 mese'],
    })?.value).toBe('Conserva i dati per 1 mese');
    expect(operationalDefaultAnswer({
      question: 'How long may we retain my personal data?', type: 'choice',
      options: [
        { label: 'Keep my data for six months', value: '6_months' },
        { label: 'Keep my data for one year', value: '1_year' },
      ],
    })?.value).toBe('Keep my data for six months');
    expect(operationalDefaultAnswer({
      question: 'How long may we retain my personal data?', type: 'choice',
      options: [
        { label: 'Choose', value: '' },
        { label: 'Retain the data for 2 years', value: 'retention_2_years' },
        { label: 'Retain the data for 6 months', value: 'retention_6_months' },
      ],
    })?.value).toBe('Retain the data for 6 months');
    expect(operationalDefaultAnswer({
      question: 'How long may we retain my personal data?', type: 'choice',
      options: ['Delete my data after 2 years', 'Keep my data for 6 months'],
    })?.value).toBe('Keep my data for 6 months');
    expect(operationalDefaultAnswer({ question: retentionQuestion, type: 'choice', options: [] })).toBeNull();
  });

  it.each([
    'Choose', 'Please choose one', 'Choose an answer', 'Select a retention period',
    'Scegli una risposta', 'Scegliere un valore', 'Selezionare una durata', 'Seleziona una voce',
    'Bitte wählen Sie', 'Bitte wählen Sie aus', 'Bitte wählen Sie aus der Liste', 'Veuillez sélectionner', 'Veuillez choisir',
  ])(
    'ignores the localized empty-choice prompt %s when ranking retention options', prompt => {
      expect(operationalDefaultAnswer({
        question: retentionQuestion, type: 'choice',
        options: [
          { label: prompt, value: '' },
          { label: 'Retain the data for 2 years', value: 'retention_2_years' },
          { label: 'Retain the data for 6 months', value: 'retention_6_months' },
        ],
      })?.value).toBe('Retain the data for 6 months');
    });

  it('fills optional native consent and retention controls from policy defaults', () => {
    const consent = { id: 'consent', kind: 'checkbox', type: 'checkbox', label: processingConsent, required: false, checked: false };
    const retention = {
      id: 'retention', kind: 'radio', label: retentionQuestion, required: false,
      options: retentionOptions.map(label => ({ label })),
    };
    const guarded = guardPlan({ actions: [], missingRequired: [] }, [consent, retention], { identity: {}, profile: {}, answers: {} });
    expect(guarded.actions).toContainEqual(expect.objectContaining({ fieldId: 'consent', action: 'check', source: 'consent' }));
    expect(guarded.actions).toContainEqual(expect.objectContaining({ fieldId: 'retention', action: 'select', value: retentionOptions[1], source: 'policy_default' }));
    expect(guarded.missingRequired).toEqual([]);

    const alreadyShortest = guardPlan({ actions: [], missingRequired: [] }, [{
      ...retention,
      value: retentionOptions[1],
      options: retentionOptions.map((label, index) => ({ label, value: label, selected: index === 1 })),
    }], { identity: {}, profile: {}, answers: {} });
    expect(alreadyShortest.actions).toEqual([]);
  });

  it('does not turn safely auto-answered application defaults back into candidate questions', () => {
    const fields = [
      { id: 'consent', kind: 'checkbox', label: processingConsent, required: true, options: [] },
      { id: 'retention', kind: 'radio', label: retentionQuestion, required: true,
        options: retentionOptions.map(label => ({ label, value: label })) },
    ];
    const requirements = portalRequirementsFromMissingRequired(fields, [], {
      candidate: { identity: { address: {} }, profile: {}, answers: {} },
    });
    expect(requirements.questions).toEqual([]);
    expect(requirements.documents).toEqual([]);
  });

  it.each([
    'Without deleting data after this application',
    'Do not under any circumstances for any reason whatsoever delete after this application',
    'My data will be retained without ever being deleted after this application process',
    'Without my data getting deleted after this application',
    'Senza che i dati siano cancellati dopo questa candidatura',
    'Ohne die Daten nach diesem Bewerbungsverfahren zu löschen',
    'Sans que les données soient supprimées après la candidature',
    'Delete my data — not after this application process',
    'Deleting data after this application process is not permitted',
    'Deletion is prohibited after this application process',
    'Deletion is not permitted after this application process',
    'Deletion is not permitted once the current application process is complete',
    'Deletion is prohibited once the current application process is complete',
    'Deleting data once the current application process is complete is not permitted',
  ])('does not rank a negated deletion as the minimum: %s', negatedDeletion => {
    expect(operationalDefaultAnswer({
      question: 'How long may we retain your personal data?', type: 'choice',
      options: [negatedDeletion, 'Retain the data for 6 months'],
    })).toBeNull();
  });

  it('keeps a separate affirmative deletion clause distinct from an unrelated negation', () => {
    for (const affirmativeDeletion of [
      'No additional storage is needed. Delete my data after this application process.',
      'No additional storage is needed — delete my data after this application process.',
      'No additional storage is needed - delete my data after this application process.',
      'No additional storage is permitted. Delete my data after this application process.',
      'Mes données seront supprimées après la candidature.',
    ]) {
      expect(operationalDefaultAnswer({
        question: 'How long may we retain your personal data?', type: 'choice',
        options: [affirmativeDeletion, 'Retain the data for 6 months'],
      })?.value).toBe(affirmativeDeletion);
    }
  });

  it.each([
    'Delete my data after this application process without delay.',
    'Without delay, delete my data after this application process.',
    'Without further delay, delete my data after this application process.',
    'Without any further delay, delete my data after this application process.',
    'Without hesitation, delete my data after this application process.',
    'Sans délai, delete my data after this application process.',
    'Ohne Verzögerung, delete my data after this application process.',
    'Senza indugio, delete my data after this application process.',
  ])('does not treat a “without delay” qualifier as a negated deletion: %s', affirmativeDeletion => {
    expect(operationalDefaultAnswer({
      question: 'How long may we retain your personal data?', type: 'choice',
      options: [affirmativeDeletion, 'Retain the data for 6 months'],
    })?.value).toBe(affirmativeDeletion);
  });

  it.each([
    'Your personal data will be deleted after this application process if you are not selected.',
    'If you are not selected, your personal data will be deleted after this application process.',
    'If you aren’t selected, your personal data will be deleted after this application process.',
  ])('does not treat an outcome condition as negation of deletion: %s', conditionalDeletion => {
    expect(operationalDefaultAnswer({
      question: 'How long may we retain your personal data?', type: 'choice',
      options: [conditionalDeletion, 'Retain the data for 6 months'],
    })?.value).toBe(conditionalDeletion);
  });
});


describe('operational wait recovery after deployment', () => {
  it('runs the real MemoryFirestore sweep and dispatches only after the privacy default resolves the question hold', async () => {
    const base = 'assisted_applications/privacy_ack_sweep';
    const question = {
      id: 'portal_privacy_ack',
      question: 'Seleziona questa casella per confermare di aver letto l\'Informativa sulla privacy per i candidati.',
      applicationQuestion: REAL_ENGLISH_PRIVACY_ACK,
      type: 'text', options: [], required: true, source: 'portal',
    };
    const now = 1793449764000;
    const store = createMemoryFirestore({
      [base]: { paymentStatus: 'paid', submissionStatus: 'awaiting_upload', automationState: 'needs_candidate_action', automationDueAt: now },
      [`${base}/automation/flow`]: {
        state: 'needs_candidate_action', round: 1, heldBy: [`question:${question.id}`],
        dispatch: { mode: 'submit', round: 1, attempts: 1 }, heldSince: now - 1000,
      },
      [`${base}/ai_drafts/current`]: {
        status: 'ready', round: 1, questions: [question], factCheck: { ok: true, unsupported: [] },
        job: { source: 'job_detail' }, channel: { type: 'portal', applyUrl: 'https://jobs.example.test/apply' },
      },
    });
    const effects: any[] = [];
    const result = await runAutomationSweep({
      db: store.db,
      nowMs: now,
      runEffect: async ({ effect }: any) => { effects.push(effect); return { ok: true }; },
    });
    expect(result).toMatchObject({ ticks: 1, failed: 0 });
    expect(store.read(`${base}/automation/flow`)).toMatchObject({ state: 'submitting', heldBy: [], dispatch: { reason: 'resolved_candidate_answers' } });
    expect(effects).toEqual([{ type: 'dispatch', mode: 'submit', reason: 'resolved_candidate_answers' }]);
  });

  it('deduplicates one wait while recovering a later step on the same order and policy', async () => {
    const base = 'assisted_applications/operational_test';
    const flowPath = `${base}/automation/flow`;
    const store = createMemoryFirestore({
      [base]: { paymentStatus: 'paid', automationState: 'needs_candidate_action', operationalAnswerReconciledVersion: 'operational-preferences-v1' },
      [flowPath]: { ...approved, heldSince: 1000, dispatch: { ...approved.dispatch, requestedAt: 500 } },
      [`${base}/ai_drafts/current`]: draft,
    });
    const context = { db: store.db, apply: true, nowMs: 2000 };
    expect(await reconcileOperationalAnswers(context)).toMatchObject({ eligible: 1, queued: 1 });
    const firstKey = store.read(base).operationalAnswerReconciledKey;
    expect(await reconcileOperationalAnswers(context)).toMatchObject({ eligible: 0, alreadyQueued: 1 });
    store.docs.set(flowPath, { ...store.read(flowPath), heldBy: ['question:whatsapp'], heldSince: 3000, dispatch: { ...approved.dispatch, requestedAt: 2500 } });
    expect(await reconcileOperationalAnswers({ ...context, nowMs: 4000 })).toMatchObject({ eligible: 1, queued: 1 });
    expect(store.read(base).operationalAnswerReconciledKey).not.toBe(firstKey);
    store.docs.set(flowPath, { ...store.read(flowPath), heldBy: ['question:unknown_fact'] });
    expect(await reconcileOperationalAnswers(context)).toMatchObject({ eligible: 0, queued: 0 });
  });

  it('auto-accepts bare Privacy Rights and Withdrawal Acknowledged and Zoho Consent Preference prompts', () => {
    const bareRights = {
      id: 'portal_privacy_rights_and_withdrawal_acknowledged_16m331w',
      question: 'Diritti sulla privacy e revoca riconosciuti',
      applicationQuestion: 'Privacy Rights and Withdrawal Acknowledged',
      context: 'Basic Info',
      type: 'text',
      required: true,
      source: 'portal',
    };
    expect(operationalQuestionTopic(bareRights)).toBe('privacy_review_ack');
    expect(operationalDefaultAnswer(bareRights, { locale: 'it' })).toMatchObject({
      value: 'Acconsento',
      topic: 'privacy_review_ack',
      source: 'policy_default',
    });

    const consentPrefPrompt = {
      id: 'portal_please_provide_your_consent_1a3ko7q',
      question: 'Esprimi il tuo consenso*',
      applicationQuestion: 'Please provide your Consent*',
      context: 'Consent Preference',
      type: 'yes_no',
      required: true,
      source: 'portal',
    };
    expect(operationalQuestionTopic(consentPrefPrompt)).toBe('application_data_processing_consent');
    expect(operationalDefaultAnswer(consentPrefPrompt, { locale: 'it' })).toMatchObject({
      value: 'Sì',
      topic: 'application_data_processing_consent',
      source: 'policy_default',
    });

    const gdprCheckbox = {
      id: 'zoho_gdpr_consent',
      kind: 'checkbox',
      type: 'checkbox',
      domId: '$Consent_Preference_Submit',
      label: 'Please provide your Consent*',
      context: 'Consent Preference',
      description: 'Delvitech SA processes the personal data you submit to assess your application. If your application is unsuccessful, we delete your data within 3 months, unless you agree that we keep it for future positions.',
      required: true,
    };
    expect(operationalQuestionTopic(gdprCheckbox)).toBe('application_data_processing_consent');
    expect(operationalDefaultAnswer(gdprCheckbox, { locale: 'it' })).toMatchObject({
      value: 'true',
      topic: 'application_data_processing_consent',
    });
    expect(ownConsent(gdprCheckbox)).toBe(true);

    // Optional marketing or talent-pool boxes must remain excluded even with deletion wording.
    expect(operationalQuestionTopic({
      question: 'Please provide your Consent*',
      applicationQuestion: 'Please provide your Consent*',
      context: 'Marketing Consent Preference',
      type: 'yes_no',
      required: true,
    })).toBeNull();
  });
});
