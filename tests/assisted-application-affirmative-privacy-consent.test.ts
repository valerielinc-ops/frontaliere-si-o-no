import { describe, expect, it } from 'vitest';
import { operationalDefaultAnswer, operationalQuestionTopic } from '../functions/src/assistedApplicationOperationalAnswers.js';
import { candidateAnswerForField, guardPlan, ownConsent, planUserText } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { portalRequirementsFromMissingRequired } from '../scripts/assisted-application/lib/portal/portal.mjs';

// Synthetic. A notice acknowledgement plus the consent to process the data FOR THIS APPLICATION is covered by the
// mandate and answered by the platform, whether the portal shows it as a box or as a Sì/No control; an optional
// purpose (talent pool, marketing, newsletter, retention beyond the application) never is.
const CAPTION = 'Dichiaro di aver letto l’informativa sulla privacy e acconsento al trattamento dei miei dati. *';
const candidate = { profile: {}, answers: {}, identity: {}, portalQuestionsAnswered: [] };
const control = (kind: string, extra = {}) => ({ id: 'f13', kind, label: CAPTION, required: true, section: 'Lavora con noi', ...extra });
const asked = (field: any) => portalRequirementsFromMissingRequired([field], [], { candidate }).questions.map((q: any) => q.id);

describe('mandate-covered privacy acknowledgement is never put to the candidate', () => {
  it.each([
    ['radio', { options: ['Sì', 'No'] }],
    ['select', { options: ['Seleziona', 'Sì', 'No'] }],
    ['select', { options: ['Please select', 'Yes', 'No'] }],
  ])('answers the %s yes/no form of the notice with Sì and applies it to the control', (kind, extra) => {
    const field = control(kind, extra);
    expect(asked(field)).toEqual([]);
    expect(candidateAnswerForField(candidate, field)).toMatchObject({ topic: 'application_privacy_notice', source: 'policy_default' });
    const plan = guardPlan({ actions: [], missingRequired: [] }, [field], candidate);
    expect(plan.actions).toEqual([expect.objectContaining({ fieldId: 'f13', action: 'select', source: 'policy_default' })]);
    expect(plan.missingRequired).toEqual([]);
  });

  it('keeps the box form ticked by the consent path and never asked', () => {
    const field = control('checkbox');
    expect(ownConsent(field)).toBe(true);
    expect(operationalQuestionTopic({ ...field, question: CAPTION })).toBe('application_privacy_notice');
    expect(asked(field)).toEqual([]);
  });

  it('deterministically checks Workday Italian privacy consent even when required is false', () => {
    const field = {
      id: 'f19',
      kind: 'checkbox',
      inputType: 'checkbox',
      label: "Acconsento all'Informativa sulla privacy dei talenti fornita.",
      required: false,
      checked: false,
      section: 'Crea account',
    };
    expect(ownConsent(field)).toBe(true);
    const plan = guardPlan({ actions: [], missingRequired: [] }, [field], candidate);
    expect(plan.actions).toEqual([expect.objectContaining({ fieldId: 'f19', action: 'check', source: 'consent' })]);
    expect(plan.missingRequired).toEqual([]);

    for (const staleAction of ['uncheck', 'skip']) {
      const uncheckedPlan = guardPlan(
        { actions: [{ fieldId: 'f19', action: staleAction, value: '', document: 'none', source: 'rule', evidence: '' }], missingRequired: [] },
        [field],
        candidate,
      );
      expect(uncheckedPlan.actions).toEqual([expect.objectContaining({ fieldId: 'f19', action: 'check', source: 'consent' })]);

      const settledPlan = guardPlan(
        { actions: [{ fieldId: 'f19', action: staleAction, value: '', document: 'none', source: 'rule', evidence: '' }], missingRequired: [] },
        [{ ...field, checked: true }],
        candidate,
      );
      expect(settledPlan.actions).toEqual([]);
    }

    const plannerPayload = JSON.parse(planUserText({ snapshot: { url: 'https://portal.example/apply', fields: [field, { ...field, id: 'f20', checked: true }] }, candidate }));
    expect(plannerPayload.form.fields.find((item: any) => item.id === 'f19')).toMatchObject({ checked: false });
    expect(plannerPayload.form.fields.find((item: any) => item.id === 'f20')).toMatchObject({ checked: true });
  });

  it('answers the consent «per la candidatura» also when the caption names the personal data', () => {
    const caption = 'Dichiaro di aver letto l’informativa sulla privacy e acconsento al trattamento dei miei dati personali ai fini della candidatura.';
    expect(operationalDefaultAnswer({ id: 'p', type: 'yes_no', question: caption, applicationQuestion: caption, options: ['Sì', 'No'] })?.value).toBe('Sì');
  });
});

describe('optional purposes stay unanswered and never block', () => {
  it.each([
    'Acconsento al trattamento dei miei dati per essere inserito nel talent pool e contattato per future offerte, informativa sulla privacy',
    'Acconsento a ricevere newsletter e offerte; accetto il trattamento dei dati personali per il marketing',
  ])('does not answer «%s»', (label) => {
    const field = { id: 'g', kind: 'radio', label, required: true, options: ['Sì', 'No'] };
    expect(candidateAnswerForField(candidate, field)).toBeNull();
    expect(operationalDefaultAnswer({ ...field, question: label, applicationQuestion: label })).toBeNull();
    // Optional (not required) is never asked at all.
    expect(asked({ ...field, required: false })).toEqual([]);
  });

  it('keeps asking the required consent that goes beyond the application', () => {
    const field = { id: 'g', kind: 'radio', required: true, options: ['Sì', 'No'],
      label: 'Acconsento al trattamento dei miei dati per essere inserito nel talent pool, informativa sulla privacy' };
    expect(asked(field)).toEqual(['portal_privacy_consent']);
  });
});

describe('placeholders are a closed multilingual list', () => {
  it('answers Yes past dash, German and French placeholders', () => {
    expect(operationalDefaultAnswer({ question: 'I have read the privacy notice', type: 'select', options: ['-', 'Bitte auswählen', 'Sélectionner', 'Yes', 'No'] })?.value).toBe('Yes');
    for (const placeholder of ['Bitte wählen', 'Auswählen', 'Veuillez sélectionner', 'Choisir', '—', '...']) {
      expect(operationalDefaultAnswer({ question: 'I have read the privacy notice', type: 'select', options: [placeholder, 'Yes', 'No'] })?.value).toBe('Yes');
    }
  });

  it('a real option other than Yes/No still blocks the default', () => {
    expect(operationalDefaultAnswer({ question: 'I have read the privacy notice', type: 'select', options: ['Bitte auswählen', 'Yes', 'No', 'Only the short version'] })).toBeNull();
    expect(operationalDefaultAnswer({ question: 'I have read the privacy notice', type: 'select', options: ['Selection of documents', 'Yes', 'No'] })).toBeNull();
  });

  it('covers German AGB consent checkboxes while keeping staffing-agency success-fee AGB refused', () => {
    expect(ownConsent({
      id: 'f15', kind: 'checkbox', required: true,
      label: '*Ich habe die allgemeinen Geschäftsbedingungen gelesen und akzeptiert',
    })).toBe(true);
    expect(ownConsent({
      id: 'f15', kind: 'checkbox', required: true,
      label: 'Ich akzeptiere die AGB für die Personalvermittlung auf Erfolgsbasis',
    })).toBe(false);
    expect(operationalDefaultAnswer({
      id: 'f9', question: 'preferredLanguage', applicationQuestion: 'preferredLanguage', type: 'select',
      options: ['Keine', 'Englisch', 'Französisch', 'Italienisch', 'Deutsch'],
    }, { facts: { language: 'fr', languages: [{ code: 'fr', level: 'native' }] } })).toMatchObject({
      topic: 'platform:correspondence_language',
      value: 'Französisch',
      source: 'policy_default',
    });
  });

  it('plans preferredLanguage deterministically and recovers React/MUI validation-required controls without DOM required', () => {
    const preferredField = {
      id: 'f9', name: 'preferredLanguage', label: 'preferredLanguage', kind: 'select', required: false,
      options: ['Keine', 'Englisch', 'Französisch', 'Italienisch', 'Deutsch'],
    };
    const cand = {
      profile: {}, answers: {}, identity: {}, portalQuestionsAnswered: [],
      platformFacts: { language: 'fr', languages: [{ code: 'fr', level: 'native' }] },
    };
    expect(guardPlan({ actions: [], missingRequired: [] }, [preferredField], cand).actions).toEqual([
      expect.objectContaining({ fieldId: 'f9', action: 'select', value: 'Französisch', source: 'policy_default' }),
    ]);

    const muiUnansweredField = {
      id: 'f99', name: 'customAvailabilityNote', label: 'Verfügbare Schicht', kind: 'select', required: false,
      options: ['Bitte wählen', 'Frühschicht', 'Spätschicht'],
    };
    const retryPlan = guardPlan(
      { actions: [], missingRequired: [] },
      [muiUnansweredField],
      cand,
      { errors: ['*Verfügbare Schicht Bitte wählen Frühschicht Spätschicht Erforderlich'] },
    );
    expect(retryPlan.missingRequired).toEqual([
      expect.objectContaining({ fieldId: 'f99' }),
    ]);
  });
});
