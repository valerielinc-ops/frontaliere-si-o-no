import { describe, expect, it } from 'vitest';
import { localizePortalQuestions, portalRequirementsForCandidate, portalRequirementsFromMissingRequired } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { portalAnswerForApplication } from '../scripts/assisted-application/lib/portal/question-key.mjs';
import { validateAnswer } from '../functions/src/lib/answerRules.js';
import { permitOptions } from '../functions/src/lib/permitStatus.js';

const planned = { fieldId: 'source', question: 'Come hai trovato questo lavoro?', type: 'text', options: [], why: '' };
const field = { id: 'source', kind: 'select', label: 'Wie haben Sie uns gefunden?', required: true, options: [{ label: 'Homepage' }, { label: 'Empfehlung' }] };

// The issue preserves field labels, not the live option values; these country labels are representative.
const yellowsharkSurface = {
  buttons: ['JETZT BEWERBEN', 'Italien +39', 'WEITER', 'Manage consent'],
  fields: [
    ['Vorname', 'text'], ['Nachname', 'text'], ['E-Mail', 'text'], ['Strasse', 'text'],
    ['Hausnummer', 'text'], ['PLZ', 'text'], ['Ort', 'text'], ['Land', 'select'],
    ['Nationalität', 'select'], ['Mobile', 'text'], ['Telefon (optional)', 'text'],
    ['Geburtstag', 'select'], ['Monat', 'select'], ['Jahr', 'select'],
    ['Ich akzeptiere die Datenschutzerklärung', 'checkbox'], ['Anrede', 'radio'],
  ].map(([label, kind], index) => ({
    id: `yellowshark-${index}`,
    label,
    kind,
    required: true,
    options: {
      Land: ['Schweiz', 'Italien', 'Deutschland'].map((option) => ({ label: option })),
      Nationalität: ['Schweiz', 'Italien', 'Deutschland'].map((option) => ({ label: option })),
      Geburtstag: [{ label: '1' }, { label: '2' }],
      Monat: [{ label: 'Januar' }, { label: 'Februar' }],
      Jahr: [{ label: '1990' }, { label: '1991' }],
      Anrede: [{ label: 'Frau' }, { label: 'Herr' }],
    }[label] || [],
  })),
};

const richemontEmploymentQuestion = 'Have you ever been employed by Richemont or any of our Maisons (A. Lange & Söhne, Alaïa, Buccellati, Cartier, Chloé, Delvaux, Dunhill)?*';
const richemontWorkdaySurface = {
  buttons: ['Rifiuta', 'Accetta cookie', '[dato del candidato]', 'Scopri di più sul nostro Gruppo', 'Home page candidato', 'Avvisi di offerte di lavoro', 'Torna a offerta di lavoro', 'Salva e continua'],
  fields: [
    ['source', 'Come ci hai conosciuto?*', 'text', true],
    ['first-name', 'Nome*', 'text', true],
    ['last-name', 'Cognome*', 'text', true],
    ['preferred-name', 'Ho un nome preferito', 'checkbox', false],
    ['address-1', 'Riga indirizzo 1', 'text', false],
    ['address-2', 'Riga indirizzo 2', 'text', false],
    ['city', 'Città', 'text', false],
    ['postal-code', 'Codice postale', 'text', false],
    ['phone-prefix', 'Prefisso internazionale*', 'text', true],
    ['phone', 'N. telefono*', 'text', true],
    ['phone-extension', 'Interno', 'text', false],
    ['richemont-employment', richemontEmploymentQuestion, 'radio', true],
    ['country', 'Paese*', 'listbox', true],
    ['state', 'Stato', 'listbox', false],
    ['phone-device', 'Tipo dispositivo telefonico*', 'listbox', true],
  ].map(([id, label, kind, required]) => ({ id, label, kind, required })),
};

describe('portal candidate question contract', () => {
  it('keeps the Yellowshark standard form candidate-readable during a localization outage', async () => {
    expect(yellowsharkSurface.buttons).toEqual(['JETZT BEWERBEN', 'Italien +39', 'WEITER', 'Manage consent']);
    expect(yellowsharkSurface.fields.map((item) => item.label)).toEqual([
      'Vorname', 'Nachname', 'E-Mail', 'Strasse', 'Hausnummer', 'PLZ', 'Ort', 'Land',
      'Nationalität', 'Mobile', 'Telefon (optional)', 'Geburtstag', 'Monat', 'Jahr',
      'Ich akzeptiere die Datenschutzerklärung', 'Anrede',
    ]);
    const questions = yellowsharkSurface.fields.map((item) => ({
      id: item.id,
      type: item.kind === 'select' || item.kind === 'radio' ? 'choice' : item.kind === 'checkbox' ? 'yes_no' : 'text',
      required: true,
      question: item.label,
      applicationQuestion: item.label,
      options: item.options.map((option) => option.label),
      applicationOptions: item.options.map((option) => option.label),
      why: '',
    }));
    const request = await portalRequirementsForCandidate({ questions, documents: [] }, {
      candidateLocale: 'it',
      applicationLocale: 'de',
      codex: async () => { throw new Error('provider unavailable'); },
    });

    expect(request.questions).toHaveLength(yellowsharkSurface.fields.length);
    expect(request.questions.every((question) => question.localizationStatus !== 'fallback')).toBe(true);
    expect(request.questions.find((question) => question.applicationQuestion === 'Anrede')).toMatchObject({
      question: 'Come preferisci essere indicato/a?',
      options: ['Signora', 'Signor'],
      applicationOptions: ['Frau', 'Herr'],
      optionMap: [
        { candidate: 'Signora', application: 'Frau' },
        { candidate: 'Signor', application: 'Herr' },
      ],
      applicationQuestionLocale: 'de',
      localizationStatus: 'translated',
    });
    for (const applicationQuestion of ['Land', 'Nationalität']) {
      expect(request.questions.find((question) => question.applicationQuestion === applicationQuestion)).toMatchObject({
        options: ['Svizzera', 'Italia', 'Germania'],
        applicationOptions: ['Schweiz', 'Italien', 'Deutschland'],
        optionMap: [
          { candidate: 'Svizzera', application: 'Schweiz' },
          { candidate: 'Italia', application: 'Italien' },
          { candidate: 'Germania', application: 'Deutschland' },
        ],
        applicationQuestionLocale: 'de',
        localizationStatus: 'translated',
      });
    }
    expect(request.questions.find((question) => question.applicationQuestion === 'Vorname')?.question).toBe('Nome');
    expect(request.questions.find((question) => question.applicationQuestion === 'Land')).toMatchObject({
      question: 'Paese',
      options: ['Svizzera', 'Italia', 'Germania'],
      applicationOptions: ['Schweiz', 'Italien', 'Deutschland'],
      localizationStatus: 'translated',
    });
    expect(request.questions.find((question) => question.applicationQuestion === 'Nationalität')).toMatchObject({
      question: 'Nazionalità',
      options: ['Svizzera', 'Italia', 'Germania'],
      applicationOptions: ['Schweiz', 'Italien', 'Deutschland'],
      localizationStatus: 'translated',
    });
    expect(request.questions.find((question) => question.applicationQuestion === 'Monat')).toMatchObject({
      options: ['Gennaio', 'Febbraio'],
      applicationOptions: ['Januar', 'Februar'],
      localizationStatus: 'translated',
    });
  });

  it('localizes a verified German nationality adjective without a provider', async () => {
    const [question] = await localizePortalQuestions([{
      id: 'nationality',
      question: 'Nationalität',
      applicationQuestion: 'Nationalität',
      options: ['Italienisch'],
      applicationOptions: ['Italienisch'],
      why: '',
    }], {
      candidateLocale: 'it',
      applicationLocale: 'de',
      codex: async () => { throw new Error('provider unavailable'); },
    });

    expect(question).toMatchObject({
      options: ['italiana'],
      applicationOptions: ['Italienisch'],
      optionMap: [{ candidate: 'italiana', application: 'Italienisch' }],
      localizationStatus: 'translated',
    });
  });

  it('localizes canonical country codes and rejects a retired alias', async () => {
    const [canonical] = await localizePortalQuestions([{
      id: 'country-code',
      question: 'Land',
      applicationQuestion: 'Land',
      options: ['DE'],
      applicationOptions: ['DE'],
      why: '',
    }], {
      candidateLocale: 'it',
      applicationLocale: 'de',
      codex: async () => { throw new Error('provider unavailable'); },
    });
    expect(canonical).toMatchObject({
      options: ['Germania'],
      applicationOptions: ['DE'],
      optionMap: [{ candidate: 'Germania', application: 'DE' }],
      localizationStatus: 'translated',
    });

    await expect(portalRequirementsForCandidate({
      questions: [{
        id: 'retired-country-code',
        type: 'choice',
        required: true,
        question: 'Land',
        applicationQuestion: 'Land',
        options: ['DD'],
        applicationOptions: ['DD'],
        why: '',
      }],
      documents: [],
    }, {
      candidateLocale: 'it',
      applicationLocale: 'de',
      codex: async () => { throw new Error('provider unavailable'); },
    })).rejects.toMatchObject({ code: 'portal_question_localization_unavailable' });
  });

  it('fails closed on an unrecognized German country option during a localization outage', async () => {
    await expect(portalRequirementsForCandidate({
      questions: [{
        id: 'country',
        type: 'choice',
        required: true,
        question: 'Land',
        applicationQuestion: 'Land',
        options: ['Unbekanntes Gebiet'],
        applicationOptions: ['Unbekanntes Gebiet'],
        why: '',
      }],
      documents: [],
    }, {
      candidateLocale: 'it',
      applicationLocale: 'de',
      codex: async () => { throw new Error('provider unavailable'); },
    })).rejects.toMatchObject({ code: 'portal_question_localization_unavailable' });
  });

  it('uses a required live select and its full catalogue even when the planner describes text', () => {
    const options = Array.from({ length: 25 }, (_, index) => ({ label: `Source ${index + 1}` }));
    const { questions } = portalRequirementsFromMissingRequired([{ ...field, options }], [{ ...planned, options: ['Invented'] }]);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ type: 'choice', required: true, options: options.map(option => option.label), applicationOptions: options.map(option => option.label) });
    expect(questions[0].optionMap).toHaveLength(25);
    expect(portalAnswerForApplication(questions[0], 'Source 25')).toBe('Source 25');
    expect(validateAnswer('Invented', questions[0])).toMatchObject({ ok: false, reason: 'not_an_option' });
  });

  it('localizes Yellowshark empty-valued placeholders and dotted date options without a provider', async () => {
    const fields = [
      {
        id: 'country', kind: 'select', label: 'Land', required: true,
        options: [{ value: '', label: 'Land', placeholder: true }, { value: 'CH', label: 'Schweiz' }, { value: 'IT', label: 'Italien' }, { value: 'AF', label: 'Afghanistan' }],
      },
      {
        id: 'nationality', kind: 'select', label: 'Nationalität', required: true,
        options: [{ value: '', label: 'Nationalität', placeholder: true }, { value: 'CH', label: 'Schweiz' }, { value: 'IT', label: 'Italien' }, { value: 'EG', label: 'Ägypten' }],
      },
      {
        id: 'birth-day', kind: 'select', label: 'Geburtstag', required: true,
        options: [{ value: '', label: 'Tag', placeholder: true }, { value: '01.', label: '1.' }, { value: '02.', label: '2.' }],
      },
      {
        id: 'birth-month', kind: 'select', label: 'Monat', required: true,
        options: [{ value: '', label: 'Monat', placeholder: true }, { value: '01.', label: '1.' }, { value: '02.', label: '2.' }],
      },
      {
        id: 'birth-year', kind: 'select', label: 'Jahr', required: true,
        options: [{ value: '', label: 'Jahr', placeholder: true }, { value: '1990', label: '1990' }, { value: '1991', label: '1991' }],
      },
    ];
    const requirements = portalRequirementsFromMissingRequired(fields, fields.map((item) => ({
      fieldId: item.id, question: item.label, applicationQuestion: item.label, type: 'choice', options: [], why: '',
    })));
    expect(requirements.unreadableFields).toBeUndefined();
    expect(requirements.questions.map((question) => question.applicationQuestion)).toEqual([
      'Land', 'Nationalität', 'Geburtstag', 'Monat', 'Jahr',
    ]);

    const localized = await localizePortalQuestions(requirements.questions, {
      candidateLocale: 'it', applicationLocale: 'de',
      codex: async () => { throw new Error('provider unavailable'); },
    });
    expect(localized.every((question) => question.localizationStatus !== 'fallback')).toBe(true);
    expect(localized.find((question) => question.applicationQuestion === 'Land')).toMatchObject({
      options: ['Svizzera', 'Italia', 'Afghanistan'], applicationOptions: ['Schweiz', 'Italien', 'Afghanistan'],
    });
    expect(localized.find((question) => question.applicationQuestion === 'Nationalität')).toMatchObject({
      options: ['svizzera', 'italiana', 'Egitto'], applicationOptions: ['Schweiz', 'Italien', 'Ägypten'],
    });
    expect(localized.find((question) => question.applicationQuestion === 'Monat')).toMatchObject({
      options: ['1.', '2.'], applicationOptions: ['1.', '2.'],
    });
  });

  it('excludes a proven native placeholder without deleting legitimate empty-value or similarly labelled options', () => {
    const options = [
      { value: '', label: 'Bitte auswählen', placeholder: true },
      { value: 'site', label: 'Homepage' },
      { value: 'real', label: 'Please select recruitment network' },
      { value: '', label: 'Legitimate blank value', placeholder: false },
    ];
    const question = portalRequirementsFromMissingRequired([{ ...field, options }], [planned]).questions[0];
    expect(question.options).toEqual(['Homepage', 'Please select recruitment network', 'Legitimate blank value']);
    expect(validateAnswer('Bitte auswählen', question)).toMatchObject({ ok: false, reason: 'not_an_option' });
    for (const option of question.options) expect(validateAnswer(option, question)).toEqual({ ok: true });
  });

  it('keeps a native choice with no usable catalogue as a technical hold instead of free text', () => {
    for (const options of [[], [{ value: '', label: 'Bitte auswählen', placeholder: true }]]) {
      const result = portalRequirementsFromMissingRequired([{ ...field, options }], [planned]);
      expect(result).toEqual({ questions: [], documents: [], unreadableFields: [field.id] });
    }
  });

  it('asks for current permit status on a readable text field without native options', () => {
    const field = { id: 'authorization', kind: 'text', label: 'Which work authorization do you hold?', required: true, value: 'No', options: [] };
    const result = portalRequirementsFromMissingRequired([field], [], {
      candidate: { profile: { workPermit: 'Permesso G' }, answers: {} },
      candidateLocale: 'en',
    });

    expect(result.unreadableFields).toBeUndefined();
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]).toMatchObject({
      id: 'work_permit',
      type: 'choice',
      options: permitOptions('en'),
    });
    expect(result.questions[0].applicationOptions).toBeUndefined();
    expect(portalAnswerForApplication(result.questions[0], permitOptions('en')[2])).toBe(permitOptions('en')[2]);
  });

  it('does not treat an ATS-prefilled value as a candidate answer when the planner asks for it', () => {
    const field = { id: 'certification', kind: 'text', label: 'Which professional certification do you hold?', required: true, value: 'Autofilled by the application' };
    const result = portalRequirementsFromMissingRequired([field], [{
      fieldId: field.id,
      question: field.label,
      type: 'text',
      options: [],
      why: '',
    }], { candidate: { profile: {}, answers: {} }, candidateLocale: 'en' });

    expect(result.unreadableFields).toBeUndefined();
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]).toMatchObject({ applicationQuestion: field.label, type: 'text' });
  });

  it('keeps an editable combobox as free text beside an unloaded select-like combobox', () => {
    const combo = { ...field, kind: 'combobox', inputType: 'text', options: [] };
    const validation = { minLength: 3 };
    const editable = portalRequirementsFromMissingRequired([{ ...combo, selectLike: false }], [{ ...planned, validation }]);
    expect(editable.questions).toEqual([expect.objectContaining({ type: 'text', options: [] })]);
    expect(validateAnswer('Some employer', editable.questions[0])).toEqual({ ok: true });
    expect(validateAnswer('AB', editable.questions[0])).toMatchObject({ ok: false, reason: 'too_short' });
    const picklist = portalRequirementsFromMissingRequired([{ ...combo, selectLike: true }], [planned]);
    expect(picklist).toEqual({ questions: [], documents: [], unreadableFields: [field.id] });
  });

  it('does not apply stale free-text rules to native choices while preserving free-text validation', () => {
    const validation = { minLength: 30, maxLength: 40, pattern: '^\\d+$' };
    const question = portalRequirementsFromMissingRequired([field], [{ ...planned, validation }]).questions[0];
    for (const option of question.options) expect(validateAnswer(option, question)).toEqual({ ok: true });
    const text = portalRequirementsFromMissingRequired([{ ...field, kind: 'text', options: [] }], [{ ...planned, validation }]).questions[0];
    expect(validateAnswer('123', text)).toMatchObject({ ok: false, reason: 'too_short' });
    expect(text.validation.pattern).not.toBe('');
  });

  it('does not carry text validation across native date or number types', () => {
    const validation = { minLength: 30, maxLength: 40, pattern: '^letters+$', min: 10 };
    const date = portalRequirementsFromMissingRequired([{ ...field, kind: 'text', inputType: 'date', options: [] }], [{ ...planned, validation }]).questions[0];
    const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(date.type).toBe('date');
    expect(validateAnswer(futureDate, date)).toEqual({ ok: true });
    const numberField = { ...field, kind: 'text', inputType: 'number', options: [] };
    const number = portalRequirementsFromMissingRequired([numberField], [{ ...planned, validation }]).questions[0];
    expect(number.type).toBe('number');
    expect(validateAnswer('3', number)).toEqual({ ok: true });
    const sameType = portalRequirementsFromMissingRequired([numberField], [{ ...planned, type: 'number', validation: { min: 10 } }]).questions[0];
    expect(validateAnswer('3', sameType)).toMatchObject({ ok: false, reason: 'too_small' });
  });

  it('does not ask the candidate for a proven optional field wrongly called missing by the planner', () => {
    expect(portalRequirementsFromMissingRequired([{ ...field, required: false }], [planned])).toEqual({
      questions: [], documents: [], reduction: { kind: 'empty' },
    });
  });

  it('retains a live rejected field without a mandatory marker', () => {
    const { questions } = portalRequirementsFromMissingRequired([{ ...field, required: false, invalid: true }], [planned]);
    expect(questions).toEqual([expect.objectContaining({ type: 'choice', required: true, applicationQuestion: field.label, options: ['Homepage', 'Empfehlung'] })]);
  });

  it('retains rejected or unknown file requirements as uploads while excluding the core documents', () => {
    for (const metadata of [{ required: false, invalid: true }, { required: undefined }]) {
      const files = [
        { id: 'certificate', kind: 'file', label: 'Arbeitszeugnisse', ...metadata },
        { id: 'cv', kind: 'file', label: 'Resume / CV', ...metadata },
        { id: 'letter', kind: 'file', label: 'Cover letter', ...metadata },
      ];
      const result = portalRequirementsFromMissingRequired(files, files.map(file => ({ fieldId: file.id, question: file.label, type: 'text', options: [] })));
      expect(result.questions).toEqual([]);
      expect(result.documents).toEqual([expect.objectContaining({ label: 'Arbeitszeugnisse', required: true })]);
    }
  });

  it('preserves requests when mandatory status or the live control is unknown', () => {
    const { required: _required, ...unknown } = field;
    expect(portalRequirementsFromMissingRequired([unknown], [planned]).questions).toEqual([expect.objectContaining({ required: true, type: 'choice' })]);
    expect(portalRequirementsFromMissingRequired([], [planned]).questions).toEqual([expect.objectContaining({ required: true, type: 'text', question: planned.question })]);
  });

  it('does not borrow optionality from a neighboring or ambiguous label', () => {
    const optional = { ...field, required: false, label: 'Recruitment source' };
    const request = { ...planned, fieldId: 'not-extracted', question: 'Recruitment source details' };
    expect(portalRequirementsFromMissingRequired([optional], [request]).questions).toHaveLength(1);
    const ambiguous = [{ ...optional, id: 'first' }, { ...optional, id: 'second', required: true }];
    expect(portalRequirementsFromMissingRequired(ambiguous, [{ ...request, question: optional.label }]).questions).toHaveLength(1);
  });

  it('does not use a duplicate frame-local field ID as proof of optionality', () => {
    const native = [
      { ...field, frame: 0, label: 'Required main field', required: true },
      { ...field, frame: 1, label: 'Optional iframe field', required: false },
    ];
    const required = portalRequirementsFromMissingRequired(native, [{ ...planned, question: 'Required main field' }]);
    expect(required.questions).toEqual([expect.objectContaining({ required: true, applicationQuestion: 'Required main field' })]);
    expect(portalRequirementsFromMissingRequired(native, [planned]).questions).toHaveLength(1);
  });

  it('does not retain model choices for a live free text field', () => {
    const { questions } = portalRequirementsFromMissingRequired([{ ...field, kind: 'text', options: [] }], [{ ...planned, type: 'choice', options: ['Invented'], applicationOptions: ['Invented'] }]);
    expect(questions[0]).toMatchObject({ type: 'text', options: [] });
    expect(questions[0].applicationOptions).toBeUndefined();
  });

  it('keeps candidate copy Italian when the ATS and posting language hints are German or English', async () => {
    const { questions } = portalRequirementsFromMissingRequired([field], [planned]);
    for (const applicationLocale of ['de', 'en']) {
      let prompt = '';
      const localized = await localizePortalQuestions(questions, {
        candidateLocale: 'it', applicationLocale,
        codex: async (request: any) => {
          prompt = request.prompt;
          return { questions: [{ id: questions[0].id, sourceLocale: 'de', question: planned.question, options: ['Sito aziendale', 'Raccomandazione'], optionMap: [{ candidate: 'Sito aziendale', application: 'Homepage' }, { candidate: 'Raccomandazione', application: 'Empfehlung' }] }] };
        },
      });
      expect(prompt).toContain('candidate language is Italian');
      expect(localized[0]).toMatchObject({ type: 'choice', required: true, question: planned.question, options: ['Sito aziendale', 'Raccomandazione'], applicationOptions: ['Homepage', 'Empfehlung'] });
      expect(portalAnswerForApplication(localized[0], 'Raccomandazione')).toBe('Empfehlung');
    }
  });

  it('keeps readable fallback copy for diagnostics when a translation is partial or unmapped', async () => {
    const { questions } = portalRequirementsFromMissingRequired([field], [planned]);
    for (const copy of [
      { options: ['Sito aziendale'], optionMap: [{ candidate: 'Sito aziendale', application: 'Homepage' }] },
      { options: ['Sito aziendale', 'Raccomandazione'], optionMap: [] },
    ]) {
      const localized = await localizePortalQuestions(questions, {
        candidateLocale: 'it', applicationLocale: 'de',
        codex: async () => ({ questions: [{ id: questions[0].id, sourceLocale: 'de', question: planned.question, ...copy }] }),
      });
      expect(localized[0]).toMatchObject({ localizationStatus: 'fallback', applicationQuestion: field.label });
      expect(localized[0].options).toEqual(['Homepage', 'Empfehlung']);
    }
  });

  it('keeps readable fallback copy when localization is unavailable', async () => {
    const { questions } = portalRequirementsFromMissingRequired([field], [planned]);
    const localized = await localizePortalQuestions(questions, {
      candidateLocale: 'it', applicationLocale: 'de',
      codex: async () => { throw new Error('unavailable'); },
    });
    expect(localized[0]).toMatchObject({ localizationStatus: 'fallback', applicationQuestion: field.label });
  });

  it('fails closed only at the candidate-facing request boundary when localization is unavailable', async () => {
    const { questions } = portalRequirementsFromMissingRequired([field], [planned]);
    await expect(portalRequirementsForCandidate({ questions, documents: [] }, {
      candidateLocale: 'it', applicationLocale: 'de',
      codex: async () => { throw new Error('unavailable'); },
    })).rejects.toMatchObject({ code: 'portal_question_localization_unavailable' });
  });

  it('keeps an unconfirmed optional historical permit prefill in candidate review', () => {
    const historical = {
      id: 'permit-history',
      kind: 'select',
      label: 'Have you ever held a work permit?',
      required: false,
      value: 'no',
      options: [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }],
    };
    const result = portalRequirementsFromMissingRequired([historical], [{
      fieldId: historical.id,
      applicationQuestion: historical.label,
      question: historical.label,
      required: true,
    }], { candidate: { profile: { permitStatus: 'none' }, answers: {} } });

    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]).toMatchObject({
      applicationQuestion: historical.label,
      options: ['Yes', 'No'],
      required: true,
    });
  });

  it('does not replace a historical permit field with the current-status backstop', () => {
    const historical = {
      id: 'permit-history',
      kind: 'select',
      label: 'Have you ever held a work permit?',
      required: true,
      options: [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }],
    };
    const result = portalRequirementsFromMissingRequired([historical], [{
      fieldId: historical.id,
      applicationQuestion: historical.label,
      question: historical.label,
      required: true,
    }], { candidate: { profile: {}, answers: {} } });

    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]).toMatchObject({
      applicationQuestion: historical.label,
      question: historical.label,
      options: ['Yes', 'No'],
    });
  });

  it('deterministically localizes Italian Workday contact, country, phone-device, and referral fields to English even when codex is unavailable', async () => {
    const fields = [
      { id: 'referral', kind: 'text', label: 'Come ci hai conosciuto?*', required: true },
      { id: 'first', kind: 'text', label: 'Nome*', required: true },
      { id: 'country', kind: 'select', label: 'Paese*', required: true, options: [{ value: 'IT', label: 'Italia' }, { value: 'CH', label: 'Svizzera' }] },
      { id: 'device', kind: 'select', label: 'Tipo dispositivo telefonico*', required: true, options: [{ value: 'mob', label: 'Cellulare' }, { value: 'land', label: 'Telefono fisso' }] },
      { id: 'phone', kind: 'text', label: 'N. telefono*', required: true },
    ];
    const missing = fields.map((item) => ({ fieldId: item.id, applicationQuestion: item.label, question: item.label, required: true }));
    const requirements = portalRequirementsFromMissingRequired(fields, missing, { candidateLocale: 'en' });
    const localized = await localizePortalQuestions(requirements.questions, {
      candidateLocale: 'en',
      applicationLocale: 'it',
      codex: async () => { throw new Error('provider_down'); },
    });

    expect(localized.map((item) => ({ q: item.question, status: item.localizationStatus, src: item.applicationQuestionLocale }))).toEqual([
      { q: 'How did you hear about us?', status: 'translated', src: 'it' },
      { q: 'First name', status: 'translated', src: 'it' },
      { q: 'Country', status: 'translated', src: 'it' },
      { q: 'Phone device type', status: 'translated', src: 'it' },
      { q: 'Phone number', status: 'translated', src: 'it' },
    ]);
    expect(localized[2].options).toEqual(['Italy', 'Switzerland']);
    expect(localized[2].optionMap).toEqual([
      { candidate: 'Italy', application: 'Italia' },
      { candidate: 'Switzerland', application: 'Svizzera' },
    ]);
    expect(localized[3].options).toEqual(['Mobile', 'Landline']);
  });

  it('localizes the Richemont Workday manual-application page during a provider outage without guessing its employment answer', async () => {
    expect(richemontWorkdaySurface.buttons).toEqual([
      'Rifiuta', 'Accetta cookie', '[dato del candidato]', 'Scopri di più sul nostro Gruppo',
      'Home page candidato', 'Avvisi di offerte di lavoro', 'Torna a offerta di lavoro', 'Salva e continua',
    ]);
    expect(richemontWorkdaySurface.fields.map(({ label, kind, required }) => [label, kind, required])).toEqual([
      ['Come ci hai conosciuto?*', 'text', true], ['Nome*', 'text', true], ['Cognome*', 'text', true],
      ['Ho un nome preferito', 'checkbox', false], ['Riga indirizzo 1', 'text', false], ['Riga indirizzo 2', 'text', false],
      ['Città', 'text', false], ['Codice postale', 'text', false], ['Prefisso internazionale*', 'text', true],
      ['N. telefono*', 'text', true], ['Interno', 'text', false], [richemontEmploymentQuestion, 'radio', true],
      ['Paese*', 'listbox', true], ['Stato', 'listbox', false], ['Tipo dispositivo telefonico*', 'listbox', true],
    ]);

    const questions = richemontWorkdaySurface.fields.filter((field) => field.required).map((field) => ({
      id: field.id,
      type: field.kind === 'radio' || field.kind === 'listbox' ? 'choice' : 'text',
      required: true,
      question: field.label,
      applicationQuestion: field.label,
      options: [],
      applicationOptions: [],
      why: '',
    }));
    let providerCalled = false;
    const request = await portalRequirementsForCandidate({ questions, documents: [] }, {
      candidateLocale: 'it',
      applicationLocale: 'it',
      codex: async () => { providerCalled = true; throw new Error('provider unavailable'); },
    });

    expect(providerCalled).toBe(false);
    expect(request.questions.every((question) => question.localizationStatus !== 'fallback')).toBe(true);
    expect(request.questions.find((question) => question.id === 'richemont-employment')).toMatchObject({
      question: 'Hai mai lavorato per Richemont o per una delle nostre Maison (A. Lange & Söhne, Alaïa, Buccellati, Cartier, Chloé, Delvaux, Dunhill)?',
      applicationQuestion: richemontEmploymentQuestion,
      applicationQuestionLocale: 'en',
      localizationStatus: 'translated',
    });
    expect(request.questions.find((question) => question.id === 'richemont-employment')).not.toHaveProperty('answer');
    expect(request.questions.find((question) => question.id === 'richemont-employment')).not.toHaveProperty('value');
  });

  it('keeps clipped and generic Richemont employment labels fail-closed when the provider is unavailable', async () => {
    const incompleteOrUnknown = [
      richemontEmploymentQuestion.slice(0, 120),
      'Have you ever been employed by Richemont or any of our teams (A. Lange & Söhne, Alaïa, Buccellati, Cartier, Chloé, Delvaux, Dunhill)?',
    ];
    for (const [index, applicationQuestion] of incompleteOrUnknown.entries()) {
      await expect(portalRequirementsForCandidate({
        questions: [{
          id: `unrecognized-employment-${index}`,
          type: 'choice',
          required: true,
          question: applicationQuestion,
          applicationQuestion,
          options: [],
          applicationOptions: [],
          why: '',
        }],
        documents: [],
      }, {
        candidateLocale: 'it',
        applicationLocale: 'it',
        codex: async () => { throw new Error('provider unavailable'); },
      })).rejects.toMatchObject({ code: 'portal_question_localization_unavailable' });
    }
  });
});
