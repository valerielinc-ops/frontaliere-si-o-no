import { describe, expect, it, vi } from 'vitest';
import { addressQuestionTopic, ageAt, SENSITIVE, answeredByCandidate, candidateAnswerForField, candidateAnswerForQuestion, currentEmploymentOption, guardPlan, holdsValue, inferredNativeLanguageCodes, isDateField, knownValuesOf, nativeLanguageOption, normalizeDateAnswer, ownConsent, planSystemPrompt, PLAN_SCHEMA, questionFromLabel, questionTopic, targetEmployerNoOption } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { permitStatement } from '../functions/src/lib/permitStatus.js';
import { isIdentityEmailConfirmation } from '../functions/src/lib/identityEmail.js';
import { CONFIRM_RE, NEXT_RE, SUBMIT_RE, VALIDATION_RE, applyActions, chooseFiles, findButton, nationalityOptionLabel, phoneCountryOptionLabel, residenceCountryOptionLabel, searchHolds, separatePhonePrefixMetadata, uniqueNormalizedOptionIndex, uploadReceipt } from '../scripts/assisted-application/lib/portal/fill.mjs';
import { verificationIsPending, verificationOutcome } from '../scripts/assisted-application/lib/portal/account.mjs';
import { applicationStage } from '../scripts/assisted-application/lib/portal/stages.mjs';
import { navigationHandoffFor } from '../scripts/assisted-application/lib/submit.mjs';
import { navigationInfrastructureFailure } from '../functions/src/assistedApplicationTransportRetryPolicy.js';
import { autoAnswersForPortalQuestions, candidateForForm, clickPortalLink, COVER_LETTER_UPLOAD_RE, CV_UPLOAD_RE, dedupePortalQuestions, dialogFileInput, failedConsentRequiresHandoff, formPostingMatch, handleAuth, hasApplicationSurface, hasNewValidationText, isOtpVerificationPage, isWorkdayBareLocaleSearchShell, needsPortalOptionRead, openFormSections, portalQuestionId, portalQuestionKey, portalRequirementsFromMissingRequired, postingMatch, PREREAD_CHANNELS, profileDateQuestionsCanUseProfile, profileEntriesForSection, profileEntryAnswer, removalsOf, shouldReopenAfterAuth, slugId, submitViaPortal, uploadButtonCandidatesFor, uploadButtonFor, uploadTriggerKey, waitForFileRemoval, waitForNonBlankPage, WAVE1_CHANNELS, workdayProfileControl } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { addressQuestionAnswer, residenceCountryCode, resolveResidenceAddress } from '../scripts/assisted-application/lib/portal/residence-address.mjs';
import { personalValuesOf } from '../scripts/assisted-application/lib/secure-run.mjs';
import { markOptionalAutofillDeclineInPage } from '../scripts/assisted-application/lib/portal/optional-autofill.mjs';

const fileControlRead = (files: () => string[] = () => []) => vi.fn(async (read: Function) =>
  read({ type: 'file', closest: () => null, files: files().map(name => ({ name })) }));

const fields = [
  { id: 'f1', kind: 'text', label: 'First name', required: true },
  { id: 'f2', kind: 'select', label: 'Work permit *', required: true, options: [{ label: 'G' }, { label: 'B' }] },
  { id: 'f3', kind: 'text', label: 'Salary expectation', required: false },
  { id: 'f4', kind: 'select', label: 'Country', required: true, options: [{ label: 'Switzerland' }, { label: 'Italy' }] },
  { id: 'f5', kind: 'file', label: 'Resume/CV', required: true },
];

describe('application-surface detection', () => {
  it('does not treat employer-site chrome as an application form', () => {
    expect(hasApplicationSurface({
      fields: [],
      buttons: [{ text: 'Menu', chrome: true }, { text: 'Finden', chrome: true }],
    })).toBe(false);
    expect(hasApplicationSurface({
      fields: [],
      buttons: [{ text: 'Weiter', chrome: false }],
    })).toBe(true);
    expect(hasApplicationSurface({
      fields: [{ id: 'f1', kind: 'text' }],
      buttons: [{ text: 'Menu', chrome: true }],
    })).toBe(true);
  });

  it('keeps endeso embedded German job forms usable and fills Mobile Nummer from identity', () => {
    const formUrl = 'https://endeso.ch/jobs/job-28143-projektleiter-in-elektroinstallation/';
    const formId = 'endeso-application';
    const fields = [
      { id: 'first', kind: 'text', inputType: 'text', label: 'Vorname', formId, required: true, frame: 0 },
      { id: 'last', kind: 'text', inputType: 'text', label: 'Nachname', formId, required: true, frame: 0 },
      { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail', formId, required: true, frame: 0 },
      { id: 'mobile', kind: 'text', inputType: 'text', label: 'Mobile Nummer', formId, required: true, frame: 0 },
      { id: 'cv', kind: 'file', inputType: 'file', label: 'Datei hochladen', formId, required: true, frame: 0 },
      { id: 'privacy', kind: 'checkbox', inputType: 'checkbox', label: 'Ich stimme den Datenschutzbestimmungen zu.', formId, required: true, frame: 0 },
    ];
    const snapshot = {
      url: formUrl,
      text: 'Projektleiter/in Elektroinstallation endeso GmbH',
      buttons: [
        { id: 'back', text: 'ZURÜCK', formId: '', frame: 0, disabled: false },
        { id: 'apply', text: 'Jetzt Bewerben', formId, frame: 0, disabled: false },
      ],
      fields,
    };
    expect(applicationStage(snapshot, {
      url: formUrl,
      applyUrl: formUrl,
      job: { title: 'Projektleiter/in Elektroinstallation' },
    })).toMatchObject({ kind: 'form' });
    expect(formPostingMatch([
      'Projektleiter/in Elektroinstallation, Frauenfeld | endeso',
      'Vorname', 'Nachname', 'E-Mail', 'Mobile Nummer', 'Datei hochladen',
      'Ich stimme den Datenschutzbestimmungen zu.', 'Jetzt Bewerben', 'endeso GmbH',
    ].join('\n'), { company: 'endeso GmbH', title: 'Projektleiter/in Elektroinstallation', location: 'Frauenfeld' }, {
      pageUrl: formUrl,
      postingUrl: formUrl,
      applyUrl: formUrl,
      postingMatched: true,
      pageHeading: 'Projektleiter/in Elektroinstallation',
      pageHeadings: ['Projektleiter/in Elektroinstallation'],
    })).toBe('match');
    expect(formPostingMatch([
      'Projektleiter/in Elektroinstallation, Frauenfeld | Other Employer',
      'Vorname', 'Nachname', 'E-Mail', 'Mobile Nummer', 'Datei hochladen',
      'Ich stimme den Datenschutzbestimmungen zu.', 'Jetzt Bewerben', 'Other Employer GmbH',
    ].join('\n'), { company: 'endeso GmbH', title: 'Projektleiter/in Elektroinstallation', location: 'Frauenfeld' }, {
      pageUrl: formUrl,
      postingUrl: formUrl,
      applyUrl: formUrl,
      postingMatched: true,
      pageHeading: 'Projektleiter/in Elektroinstallation',
      pageHeadings: ['Projektleiter/in Elektroinstallation'],
    })).toBe('mismatch');
    expect(questionTopic('Mobile Nummer')).toBe('phone');
    expect(candidateAnswerForField({ identity: { phone: '+41 00 000 00 00' } }, fields[3]))
      .toEqual({ value: '+41 00 000 00 00', source: 'identity' });
  });

  it('keeps English handy questions out of phone identity mapping', () => {
    const candidate = { identity: { phone: '+41 00 000 00 00' } };
    const skills = { kind: 'text', inputType: 'text', label: 'How handy are you with tools?' };
    expect(questionTopic(skills.label)).not.toBe('phone');
    expect(candidateAnswerForField(candidate, skills)).toBeNull();
    expect(questionTopic('Handy', 'Telefonnummer')).toBe('phone');
  });

  it('does not map mobility questions to phone identity', () => {
    const candidate = { identity: { phone: '+41 00 000 00 00' } };
    for (const label of ['Are you mobile, willing to travel?', 'Sind Sie mobil, bereit zu reisen?']) {
      expect(questionTopic(label)).not.toBe('phone');
      expect(candidateAnswerForField(candidate, { kind: 'text', inputType: 'text', label })).toBeNull();
    }
  });
});

describe('account verification recovery', () => {
  it('resends Workday verification when sign-in reveals the explicit unverified-account page', async () => {
    const url = 'https://capri.wd1.myworkdayjobs.com/en-US/Michael_Kors/job/role/apply/applyManually';
    const verificationMessage = 'Verify your account before you sign in or request a verification email.';
    const fields = [
      { id: 'email', kind: 'text', inputType: 'email', form: 0, label: 'Email Address*', required: true, value: '' },
      { id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Password*', required: true, value: '' },
    ];
    const buttons = [
      { id: 'sign-in', text: 'Sign In', disabled: false, frame: 0 },
      { id: 'search', text: 'Search for Jobs', disabled: false, frame: 0 },
      { id: 'back', text: 'Back to Job Posting', disabled: false, frame: 0 },
      { id: 'resend', text: 'Resend Account Verification', disabled: false, frame: 0 },
      { id: 'create', text: 'Create Account', disabled: false, frame: 0 },
      { id: 'forgot', text: 'Forgot your password?', disabled: false, frame: 0 },
    ];
    const initial = { url, fields, buttons, errors: [], text: 'Sign In', passwordVisible: true };
    const afterSignIn = { url, fields, buttons, errors: [verificationMessage], text: verificationMessage, passwordVisible: true };
    let afterClick = false;
    let resendClicked = false;
    const values = new Map<string, string>();
    const current = () => ({
      ...(afterClick ? afterSignIn : initial),
      fields: fields.map((field) => ({ ...field, value: values.get(field.id) || '' })),
    });
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => args ? current() : null),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const locator: any = {
          first: () => locator,
          click: vi.fn(async () => {
            if (id === 'sign-in') afterClick = true;
            if (id === 'resend') resendClicked = true;
          }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected: string) => boolean, expected: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 0),
        };
        return locator;
      }),
      getByText: vi.fn(() => ({ first: () => ({ click: vi.fn(async () => {}) }) })),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({ first: () => ({ waitFor: vi.fn(async () => { throw new Error('not-visible'); }) }) })),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: initial,
      ctx: {
        accounts: {
          load: vi.fn(async () => ({ email: 'runner@example.test', password: 'synthetic-password', createdAt: 1, verifiedAt: 2 })),
          verificationMessageIds: vi.fn(async () => []),
          waitForVerification: vi.fn(async () => null),
        },
      },
    });

    expect(result).toMatchObject({
      handoff: 'account_verification_timeout',
      accountFailure: { code: 'verification_timeout', stage: 'verification' },
      pressed: 'id',
    });
    expect(resendClicked).toBe(true);
  });

  it('waits for Workday verification when the login message is only a form error', async () => {
    const url = 'https://capri.wd1.myworkdayjobs.com/en-US/Michael_Kors/login';
    const verificationMessage = 'An email has been sent to you. Please verify your account.';
    const fields = [
      { id: 'email', kind: 'text', inputType: 'email', form: 0, label: 'Email Address*', required: true, value: '' },
      { id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Password*', required: true, value: '' },
    ];
    const buttons = [
      { id: 'sign-in', text: 'Sign In', disabled: false, frame: 0 },
      { id: 'search', text: 'Search for Jobs', disabled: false, frame: 0 },
      { id: 'create', text: 'Create Account', disabled: false, frame: 0 },
      { id: 'forgot', text: 'Forgot your password?', disabled: false, frame: 0 },
    ];
    const initial = { url, fields, buttons, errors: [], text: 'Sign In', passwordVisible: true };
    const afterSignIn = { url, fields, buttons, errors: [verificationMessage], text: 'Sign In', passwordVisible: true };
    let afterClick = false;
    const values = new Map<string, string>();
    const current = () => ({
      ...(afterClick ? afterSignIn : initial),
      fields: fields.map((field) => ({ ...field, value: values.get(field.id) || '' })),
    });
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => args ? current() : null),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const locator: any = {
          first: () => locator,
          click: vi.fn(async () => { if (id === 'sign-in') afterClick = true; }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected: string) => boolean, expected: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 0),
        };
        return locator;
      }),
      getByText: vi.fn(() => ({ first: () => ({ click: vi.fn(async () => {}) }) })),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({ first: () => ({ waitFor: vi.fn(async () => { throw new Error('not-visible'); }) }) })),
    };
    const waitForVerification = vi.fn(async () => null);
    const result = await handleAuth({
      page: page as any,
      snapshot: initial,
      ctx: {
        accounts: {
          // A stale verifiedAt must not suppress a fresh Workday verification
          // notice emitted by the sign-in response.
          load: vi.fn(async () => ({ email: 'synthetic-alias', password: 'synthetic-password', createdAt: 1, verifiedAt: 2 })),
          verificationMessageIds: vi.fn(async () => []),
          waitForVerification,
        },
      },
    });

    expect(result).toMatchObject({
      handoff: 'account_verification_timeout',
      accountFailure: { code: 'verification_timeout', stage: 'verification' },
      pressed: 'id',
    });
    expect(waitForVerification).toHaveBeenCalledWith(expect.objectContaining({ host: 'capri.wd1.myworkdayjobs.com' }));
  });

  it('keeps a non-account email OTP response in the login flow', async () => {
    const url = 'https://portal.example/login';
    const fields = [
      { id: 'email', kind: 'text', inputType: 'email', form: 0, label: 'Email Address', required: true, value: '' },
      { id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Password', required: true, value: '' },
    ];
    const initial = { url, fields, buttons: [{ id: 'sign-in', text: 'Sign In', disabled: false, frame: 0 }], errors: [], text: 'Sign In', passwordVisible: true };
    const afterSignIn = {
      url,
      fields: [{ id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Password', required: true, value: '' }],
      text: 'Check your email for the one-time passcode.',
      errors: [],
      buttons: [],
      passwordVisible: true,
    };
    let afterClick = false;
    const values = new Map<string, string>();
    const current = () => ({
      ...(afterClick ? afterSignIn : initial),
      fields: (afterClick ? afterSignIn.fields : fields).map((field) => ({ ...field, value: values.get(field.id) || '' })),
    });
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => args ? current() : null),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const locator: any = {
          first: () => locator,
          click: vi.fn(async () => { if (id === 'sign-in') afterClick = true; }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected: string) => boolean, expected: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 0),
        };
        return locator;
      }),
      getByText: vi.fn(() => ({ first: () => ({ click: vi.fn(async () => {}) }) })),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({ first: () => ({ waitFor: vi.fn(async () => { throw new Error('not-visible'); }) }) })),
    };
    const waitForVerification = vi.fn(async () => null);
    const result = await handleAuth({
      page: page as any,
      snapshot: initial,
      ctx: {
        accounts: {
          load: vi.fn(async () => ({ email: 'synthetic-alias', password: 'synthetic-password', createdAt: 1, verifiedAt: 2, status: 'created' })),
          verificationMessageIds: vi.fn(async () => []),
          waitForVerification,
        },
      },
    });

    expect(result).toMatchObject({
      handoff: 'account_sign_in_failed',
      accountFailure: { code: 'login_unobserved', stage: 'login' },
      pressed: 'id',
    });
    expect(waitForVerification).not.toHaveBeenCalled();
  });

  it('does not start account verification when separate login messages only resemble that phrase', async () => {
    const url = 'https://portal.example/login';
    const fields = [
      { id: 'email', kind: 'text', inputType: 'email', form: 0, label: 'Email Address', required: true, value: '' },
      { id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Password', required: true, value: '' },
    ];
    const initial = { url, fields, buttons: [{ id: 'sign-in', text: 'Sign In', disabled: false, frame: 0 }], errors: [], text: 'Sign In', passwordVisible: true };
    const afterSignIn = {
      url,
      fields: [{ id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Password', required: true, value: '' }],
      text: 'Please verify',
      errors: ['Account could not be found'],
      buttons: [],
      passwordVisible: true,
    };
    let afterClick = false;
    const values = new Map<string, string>();
    const current = () => ({
      ...(afterClick ? afterSignIn : initial),
      fields: (afterClick ? afterSignIn.fields : fields).map((field) => ({ ...field, value: values.get(field.id) || '' })),
    });
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => args ? current() : null),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const locator: any = {
          first: () => locator,
          click: vi.fn(async () => { if (id === 'sign-in') afterClick = true; }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected: string) => boolean, expected: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 0),
        };
        return locator;
      }),
      getByText: vi.fn(() => ({ first: () => ({ click: vi.fn(async () => {}) }) })),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({ first: () => ({ waitFor: vi.fn(async () => { throw new Error('not-visible'); }) }) })),
    };
    const waitForVerification = vi.fn(async () => null);
    const result = await handleAuth({
      page: page as any,
      snapshot: initial,
      ctx: {
        accounts: {
          load: vi.fn(async () => ({ email: 'synthetic-alias', password: 'synthetic-password', createdAt: 1, verifiedAt: 2, status: 'created' })),
          verificationMessageIds: vi.fn(async () => []),
          waitForVerification,
        },
      },
    });

    expect(result).toMatchObject({
      handoff: 'account_sign_in_failed',
      accountFailure: { code: 'login_unobserved', stage: 'login' },
      pressed: 'id',
    });
    expect(waitForVerification).not.toHaveBeenCalled();
  });
});

describe('assisted application profile history and file replacement', () => {
  it('matches an icon-only removal control through its nearby uploaded-file context', () => {
    const remove = { id: 'remove-cv', text: 'Delete', fileContext: 'CV_Luca_Bianchi.pdf successfully uploaded', disabled: false };
    expect(removalsOf([remove], ['CV_Luca_Bianchi.pdf'])).toEqual([remove]);
    expect(removalsOf([{ ...remove, fileContext: 'Cover_Letter.pdf successfully uploaded' }], ['CV_Luca_Bianchi.pdf'])).toEqual([]);
  });

  it('waits boundedly for an asynchronously removed prior filename to disappear', async () => {
    let visible = true;
    const waitFor = vi.fn(async ({ state, timeout }: { state: string; timeout: number }) => {
      expect(state).toBe('hidden');
      expect(timeout).toBe(1500);
      await new Promise((resolve) => setTimeout(() => { visible = false; resolve(undefined); }, 350));
      if (visible) throw new Error('still visible');
    });
    const page = { getByText: () => ({ first: () => ({ waitFor }) }) };
    expect(await waitForFileRemoval(page as any, 'CV.pdf')).toBe(true);
    expect(visible).toBe(false);

    const timeoutPage = { getByText: () => ({ first: () => ({ waitFor: vi.fn().mockRejectedValue(new Error('still visible')) }) }) };
    expect(await waitForFileRemoval(timeoutPage as any, 'CV.pdf')).toBe(false);
  });

  it('keeps profile entries in source order and skips entries without explicit month-level start and end dates', () => {
    const candidate = { profile: { experience: [
      { role: 'First', employer: 'A', start: '03/2020', end: '2022-04' },
      { role: 'Undated', employer: 'B', start: '2021', end: '' },
      { role: 'Second', employer: 'C', start: 'May 2022', end: 'Oktober 2024' },
      { role: '', employer: 'D', start: '2020-01', end: '2021-01' },
    ] } };
    expect(profileEntriesForSection(candidate, 'experience').map((entry) => entry.role)).toEqual(['First', 'Second']);
    expect(profileEntriesForSection(candidate, 'education')).toEqual([]);
  });

  it('uses exact education-row labels to recover only the corresponding profile fact', () => {
    const entry = { degree: 'Vocational Diploma', institution: 'Scuola Cantonale', start: '2015-09', end: '2018-06' };
    expect(profileEntryAnswer(entry, 'education', { label: 'Degree *' })).toEqual({ value: 'Vocational Diploma', source: 'profile' });
    expect(profileEntryAnswer(entry, 'education', { label: 'End Date *' })).toEqual({ value: '2018-06', source: 'profile' });
    expect(profileEntryAnswer(entry, 'education', { label: 'Do you have a degree?' })).toBeNull();
  });

  it('maps Workday experience rows that call the employer field Company', () => {
    const entry = { role: 'Retail Assistant', employer: 'Mendrisio Market', start: '2020-03', end: '2022-04' };
    expect(profileEntryAnswer(entry, 'experience', { label: 'Job Title*' })).toEqual({ value: 'Retail Assistant', source: 'profile' });
    expect(profileEntryAnswer(entry, 'experience', { label: 'Company*' })).toEqual({ value: 'Mendrisio Market', source: 'profile' });
  });

  it('retires a profile date question only for the matching row and endpoint', () => {
    const candidate = { profile: { experience: [
      { role: 'Complete role', employer: 'Complete employer', start: '2020-01', end: '2022-01' },
      { role: 'Incomplete role', employer: 'Incomplete employer', start: '2022-02', end: '' },
    ] } };
    expect(profileDateQuestionsCanUseProfile(candidate, [{
      type: 'date', applicationQuestion: 'To*', section: 'Work Experience', context: 'Incomplete role · Incomplete employer · To*',
    }])).toBe(false);
    expect(profileDateQuestionsCanUseProfile(candidate, [{
      type: 'date', applicationQuestion: 'To*', section: 'Work Experience', context: 'Complete role · Complete employer · To*',
    }])).toBe(true);
    expect(profileDateQuestionsCanUseProfile(candidate, [{
      type: 'date', applicationQuestion: 'To*', context: 'To*', addressContext: { section: 'To*', owners: ['Complete role', 'Work Experience'] },
    }])).toBe(true);
    expect(profileDateQuestionsCanUseProfile(candidate, [{ type: 'date', applicationQuestion: 'To*' }])).toBe(false);
  });

  it('keeps an unowned profile date question with multiple complete rows candidate-owned', () => {
    const candidate = { profile: { experience: [
      { role: 'First role', employer: 'First employer', start: '2020-01', end: '2022-01' },
      { role: 'Second role', employer: 'Second employer', start: '2022-02', end: '2024-03' },
    ] } };
    expect(profileDateQuestionsCanUseProfile(candidate, [{
      type: 'date', applicationQuestion: 'To*', section: 'Work Experience', context: 'Work Experience · To*',
    }])).toBe(false);
  });

  it('does not treat a profile row token as owned through a substring match', () => {
    const candidate = { profile: { experience: [
      { role: 'Art', employer: 'Foo', start: '2020-01', end: '2022-01' },
    ] } };
    expect(profileDateQuestionsCanUseProfile(candidate, [{
      type: 'date', applicationQuestion: 'To*', section: 'Work Experience', context: 'work experience marketing',
    }])).toBe(false);
  });

  it('reuses dynamic Workday endpoint and owner proof for profile date questions', () => {
    const candidate = { profile: { experience: [
      { role: 'First role', employer: 'First employer', start: '2020-01', end: '2022-01' },
      { role: 'Second role', employer: 'Second employer', start: '2022-02', end: '2024-03' },
    ] } };
    const question = {
      type: 'date',
      label: '',
      section: 'Work Experience',
      dataAutomationId: 'formField-endDate',
      addressContext: { owners: ['Second role'] },
    };
    expect(workdayProfileControl(question)).toMatchObject({
      kind: 'experience', endpoint: 'end', owners: expect.arrayContaining(['second role']),
    });
    expect(profileDateQuestionsCanUseProfile(candidate, [question])).toBe(true);
    expect(profileEntryAnswer(candidate.profile.experience[1], 'experience', question))
      .toEqual({ value: '2024-03', source: 'profile' });
    expect(profileDateQuestionsCanUseProfile(candidate, [{
      type: 'date', label: '', section: 'Work Experience 2', dataAutomationId: 'formField-endDate',
    }])).toBe(true);
  });

  it('does not treat a camel-case Workday date endpoint as a profile row owner', () => {
    const candidate = { profile: { experience: [
      { role: 'First role', employer: 'First employer', start: '2020-01', end: '2022-01' },
    ] } };
    const question = {
      type: 'date', applicationQuestion: 'Start Date', section: 'Work Experience 1', name: 'startDate',
    };
    expect(workdayProfileControl(question)).toMatchObject({
      kind: 'experience', ordinal: 1, endpoint: 'start', owners: [],
    });
    expect(profileDateQuestionsCanUseProfile(candidate, [question])).toBe(true);
  });

  it('does not mistake a selected Workday filename for a successful upload receipt', async () => {
    const locator = { evaluate: fileControlRead(() => ['CV.pdf']) };
    const page = {
      url: () => 'https://acme.wd1.myworkdayjobs.com/apply',
      locator: () => ({ allInnerTexts: async () => [] }),
      getByText: () => ({ first: () => ({ isVisible: async () => false }) }),
      waitForTimeout: async () => {},
    };
    expect(await uploadReceipt(page as any, locator as any, ['/tmp/CV.pdf'], { timeoutMs: 0 })).toBe(false);
    expect(await uploadReceipt(page as any, locator as any, ['/tmp/CV.pdf'], { acceptedResponse: true, timeoutMs: 0 })).toBe(true);
    const visibleWorkdayName = { ...page, getByText: () => ({ first: () => ({ isVisible: async () => true }) }) };
    expect(await uploadReceipt(visibleWorkdayName as any, locator as any, ['/tmp/CV.pdf'], { timeoutMs: 0 })).toBe(false);
    const visibleNonWorkdayReceipt = { ...visibleWorkdayName, url: () => 'https://jobs.example/apply' };
    expect(await uploadReceipt(visibleNonWorkdayReceipt as any, locator as any, ['/tmp/CV.pdf'], { timeoutMs: 0 })).toBe(true);
  });

  it('accepts a confirmed generic upload after the portal replaces the file input', async () => {
    const locator = { evaluate: fileControlRead() };
    const page = {
      url: () => 'https://jobs.example/apply',
      locator: () => ({ allInnerTexts: async () => [] }),
      getByText: () => ({ first: () => ({ isVisible: async () => false }) }),
      waitForTimeout: async () => {},
    };

    expect(await uploadReceipt(page as any, locator as any, ['/tmp/CV.pdf'], {
      acceptedResponse: true,
      timeoutMs: 0,
    })).toBe(true);

    const partialLocator = { evaluate: fileControlRead(() => ['CV-a.pdf']) };
    expect(await uploadReceipt(page as any, partialLocator as any, ['/tmp/CV-a.pdf', '/tmp/CV-b.pdf'], {
      acceptedResponse: true,
      timeoutMs: 0,
    })).toBe(false);

    const detachedLocator = { evaluate: vi.fn(async () => { throw new Error('detached'); }) };
    expect(await uploadReceipt(page as any, detachedLocator as any, ['/tmp/CV.pdf'], {
      acceptedResponse: true,
      timeoutMs: 0,
    })).toBe(false);

    const failedPage = {
      ...page,
      locator: () => ({ allInnerTexts: async () => ['Upload failed'] }),
    };
    expect(await uploadReceipt(failedPage as any, locator as any, ['/tmp/CV.pdf'], {
      acceptedResponse: true,
      timeoutMs: 0,
    })).toBe(false);

    let alertReads = 0;
    const lateFailedPage = {
      ...page,
      locator: () => ({ allInnerTexts: async () => alertReads++ === 0 ? [] : ['Upload failed'] }),
    };
    expect(await uploadReceipt(lateFailedPage as any, locator as any, ['/tmp/CV.pdf'], {
      acceptedResponse: true,
      timeoutMs: 0,
    })).toBe(false);

    let unreadableAlertReads = 0;
    const unreadableFinalAlertPage = {
      ...page,
      locator: () => ({
        allInnerTexts: async () => {
          unreadableAlertReads += 1;
          if (unreadableAlertReads === 2) throw new Error('alert-detached');
          return [];
        },
      }),
    };
    expect(await uploadReceipt(unreadableFinalAlertPage as any, locator as any, ['/tmp/CV.pdf'], {
      acceptedResponse: true,
      timeoutMs: 0,
    })).toBe(false);
  });
});

describe('upload dialog frame safety', () => {
  it.each([
    ['unknown dialog count', null, []],
    ['unknown dialog handles', 1, null],
  ])('fails closed when a new frame is unreadable alongside a candidate (%s)', async (_label, unknownCount, unknownHandles) => {
    const candidate = {};
    const candidateFrame = {
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        elementHandles: vi.fn(async () => [candidate]),
      })),
    };
    const unreadableFrame = {
      locator: vi.fn(() => ({
        count: vi.fn(async () => unknownCount),
        elementHandles: vi.fn(async () => unknownHandles),
      })),
    };
    const page = {
      frames: () => [candidateFrame, unreadableFrame],
      mainFrame: () => candidateFrame,
      waitForTimeout: vi.fn(async () => {}),
    };

    expect(await dialogFileInput(page as any, candidateFrame as any, new Map(), new Map(), 20)).toBeNull();
  });

  it('ignores an unreadable known vendor frame while keeping the application dialog unique', async () => {
    const candidate = {};
    const candidateFrame = {
      url: () => 'https://career5.successfactors.eu/careers?company=sixgroupse',
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        elementHandles: vi.fn(async () => [candidate]),
      })),
    };
    const googleProxyFrame = {
      url: () => 'https://content.googleapis.com/static/proxy.html?usegapi=1',
      locator: vi.fn(() => ({
        count: vi.fn(async () => { throw new Error('frame is still loading'); }),
        elementHandles: vi.fn(async () => { throw new Error('frame is still loading'); }),
      })),
    };
    const page = {
      frames: () => [candidateFrame, googleProxyFrame],
      mainFrame: () => candidateFrame,
      waitForTimeout: vi.fn(async () => {}),
    };

    expect(await dialogFileInput(page as any, candidateFrame as any, new Map(), new Map(), 20)).toBe(candidate);
  });

  it('does not treat a matching word in an application URL as a vendor frame', async () => {
    const candidate = {};
    const candidateFrame = {
      url: () => 'https://career5.successfactors.eu/careers?company=sixgroupse',
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        elementHandles: vi.fn(async () => [candidate]),
      })),
    };
    const applicationFrame = {
      url: () => 'https://jobs.example/forms/youtube-upload',
      locator: vi.fn(() => ({
        count: vi.fn(async () => { throw new Error('frame is still loading'); }),
        elementHandles: vi.fn(async () => { throw new Error('frame is still loading'); }),
      })),
    };
    const page = {
      frames: () => [candidateFrame, applicationFrame],
      mainFrame: () => candidateFrame,
      waitForTimeout: vi.fn(async () => {}),
    };

    expect(await dialogFileInput(page as any, candidateFrame as any, new Map(), new Map(), 20)).toBeNull();
  });

  it('does not trust a known vendor frame when it is passed as the preferred frame', async () => {
    const candidate = {};
    const candidateFrame = {
      url: () => 'https://career5.successfactors.eu/careers?company=sixgroupse',
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        elementHandles: vi.fn(async () => [candidate]),
      })),
    };
    const googleProxyFrame = {
      url: () => 'https://content.googleapis.com/static/proxy.html?usegapi=1',
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        elementHandles: vi.fn(async () => [{}]),
      })),
    };
    const page = {
      frames: () => [candidateFrame, googleProxyFrame],
      mainFrame: () => candidateFrame,
      waitForTimeout: vi.fn(async () => {}),
    };

    expect(await dialogFileInput(page as any, googleProxyFrame as any, new Map(), new Map(), 20)).toBe(candidate);
  });
});

describe('portal link clicks', () => {
  it('uses a locator with a bounded timeout', async () => {
    const link = { getAttribute: vi.fn().mockResolvedValue('/apply'), click: vi.fn().mockResolvedValue(undefined) };
    const page = { url: () => 'https://jobs.example/careers', goto: vi.fn() };

    await clickPortalLink(page, link);

    expect(link.click).toHaveBeenCalledWith({ timeout: 6_000 });
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('navigates to a stable href when the live link cannot be clicked', async () => {
    const link = { getAttribute: vi.fn().mockResolvedValue('/apply'), click: vi.fn().mockRejectedValue(new Error('element detached')) };
    const page = { url: () => 'https://jobs.example/careers', goto: vi.fn().mockResolvedValue(undefined) };

    await clickPortalLink(page, link);

    expect(page.goto).toHaveBeenCalledWith('https://jobs.example/apply', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  });

  it('starts the popup watcher before resolving a re-rendering apply locator', async () => {
    const order: string[] = [];
    const popup = { url: () => 'https://jobs.example/apply' };
    const context = { waitForEvent: vi.fn(() => { order.push('watch'); return Promise.resolve(popup); }) };
    const link = {
      getAttribute: vi.fn(async () => { order.push('href'); return '/apply'; }),
      click: vi.fn(async () => { order.push('click'); }),
    };
    const page = { url: () => 'https://jobs.example/careers', goto: vi.fn() };

    expect(await clickPortalLink(page, link, { context })).toBe(popup);
    expect(order).toEqual(['watch', 'href', 'click']);
    expect(context.waitForEvent).toHaveBeenCalledWith('page', { timeout: 60_000 });
  });

  // ECAM, CVRDEqJ3 run 42990206160 (2026-11-11): «Inviate la vostra candidatura» opens the DocuWare form in a
  // new window; that host accepts no connection from the GitHub runner's country, so no window ever arrived and
  // the runner read the career page again as the form (posting_mismatch). Rebuilt without the employer's pages.
  describe('a link that opens another window and leaves none', () => {
    const CAREER = 'https://www.ente-esempio.ch/lavora-con-noi/';
    const FORM = 'https://forms.ente-esempio.ch/Forms/candidatura-online?orgID=1';
    const blankLink = (attributes: Record<string, string | null>) => ({
      getAttribute: vi.fn(async (name: string) => attributes[name] ?? null),
      click: vi.fn(async () => {}),
    });
    const neverOpens = () => ({ waitForEvent: vi.fn(() => new Promise(() => {})) });

    it('opens its address in the page, where an address that does not answer fails as a navigation', async () => {
      vi.useFakeTimers();
      try {
        const link = blankLink({ href: FORM, target: '_blank' });
        const timeout = new Error('page.goto: Timeout 60000ms exceeded.');
        const page = { url: () => CAREER, goto: vi.fn(async () => { throw timeout; }) };
        const clicked = clickPortalLink(page, link, { context: neverOpens() });
        const outcome = expect(clicked).rejects.toBe(timeout);
        await vi.advanceTimersByTimeAsync(6_000);
        await outcome;
        expect(page.goto).toHaveBeenCalledWith(FORM, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        // The run's stop is then the transport hold, not a posting mismatch (submit.mjs navigationHandoffFor).
        expect(navigationInfrastructureFailure(timeout)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('loads a slow address in the page when its window is late', async () => {
      vi.useFakeTimers();
      try {
        let current = CAREER;
        const link = blankLink({ href: '/Forms/apply', target: 'applicationWindow' });
        const page = { url: () => current, goto: vi.fn(async (url: string) => { current = url; }) };
        const clicked = clickPortalLink(page, link, { context: neverOpens() });
        await vi.advanceTimersByTimeAsync(6_000);
        expect(await clicked).toBeNull();
        expect(page.goto).toHaveBeenCalledWith('https://www.ente-esempio.ch/Forms/apply', { waitUntil: 'domcontentloaded', timeout: 60_000 });
        expect(page.url()).toBe('https://www.ente-esempio.ch/Forms/apply');
      } finally {
        vi.useRealTimers();
      }
    });

    it('leaves a same-window link, a page that moved and a link without an address where they are', async () => {
      vi.useFakeTimers();
      try {
        const cases = [
          // A same-window link that opened a dialog: nothing to reopen.
          { link: blankLink({ href: FORM, target: null }), page: { url: () => CAREER, goto: vi.fn() } },
          { link: blankLink({ href: FORM, target: '_self' }), page: { url: () => CAREER, goto: vi.fn() } },
          { link: blankLink({ href: FORM, target: '_top' }), page: { url: () => CAREER, goto: vi.fn() } },
          // A script, a fragment, mail: no address to open.
          { link: blankLink({ href: 'javascript:void(0)', target: '_blank' }), page: { url: () => CAREER, goto: vi.fn() } },
          { link: blankLink({ href: '#apply', target: '_blank' }), page: { url: () => CAREER, goto: vi.fn() } },
          { link: blankLink({ href: 'mailto:jobs@example.org', target: '_blank' }), page: { url: () => CAREER, goto: vi.fn() } },
        ];
        for (const { link, page } of cases) {
          const clicked = clickPortalLink(page, link, { context: neverOpens() });
          await vi.advanceTimersByTimeAsync(6_000);
          expect(await clicked).toBeNull();
          expect(page.goto).not.toHaveBeenCalled();
        }
        // The page itself moved after the click (the portal navigated it): it is not opened again.
        let current = CAREER;
        const moving = blankLink({ href: FORM, target: '_blank' });
        moving.click.mockImplementation(async () => { current = FORM; });
        const page = { url: () => current, goto: vi.fn() };
        const clicked = clickPortalLink(page, moving, { context: neverOpens() });
        await vi.advanceTimersByTimeAsync(6_000);
        expect(await clicked).toBeNull();
        expect(page.goto).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns the window when it arrives, without opening the address again', async () => {
      const popup = { url: () => FORM };
      const link = blankLink({ href: FORM, target: '_blank' });
      const page = { url: () => CAREER, goto: vi.fn() };
      expect(await clickPortalLink(page, link, { context: { waitForEvent: vi.fn(async () => popup) } })).toBe(popup);
      expect(page.goto).not.toHaveBeenCalled();
    });
  });
});

describe('portal popup navigation', () => {
  it('waits for a newly opened application tab to leave about:blank', async () => {
    let current = 'about:blank';
    const page = {
      url: () => current,
      waitForURL: vi.fn(async (predicate: (url: URL) => boolean, options: any) => {
        expect(options).toEqual({ waitUntil: 'domcontentloaded', timeout: 60_000 });
        expect(predicate(new URL('about:blank#resume'))).toBe(false);
        const destination = new URL('https://ats.example/apply/');
        expect(predicate(destination)).toBe(true);
        current = destination.href;
      }),
    };

    await expect(waitForNonBlankPage(page as any)).resolves.toBe(true);
    expect(page.url()).toBe('https://ats.example/apply/');
    expect(page.waitForURL).toHaveBeenCalledOnce();
  });

  it('does not wait when the application page already has a destination', async () => {
    const page = { url: () => 'https://ats.example/apply/', waitForURL: vi.fn() };

    await expect(waitForNonBlankPage(page as any)).resolves.toBe(true);
    expect(page.waitForURL).not.toHaveBeenCalled();
  });
});

describe('portal entry navigation', () => {
  const applyUrl = 'https://careers.example.test/apply/42';

  function runEntry({ navigateOnWait = false, initialUrl = 'about:blank' } = {}) {
    let currentUrl = initialUrl;
    const onBeforeSubmit = vi.fn();
    const inspectedUrls: string[] = [];
    const goto = vi.fn(async () => ({ status: () => 410 }));
    const waitForURL = vi.fn(async (predicate: (url: URL) => boolean) => {
      if (!navigateOnWait) throw new Error('URL wait timed out');
      if (predicate(new URL(applyUrl))) currentUrl = applyUrl;
    });
    const page = {
      url: () => currentUrl,
      goto,
      waitForURL,
      waitForLoadState: vi.fn(async () => {}),
      evaluate: vi.fn(async () => 'Chrome'),
      frames: () => {
        inspectedUrls.push(currentUrl);
        return [];
      },
      on: () => {},
      off: () => {},
    };
    const closeContext = vi.fn(async () => {});
    const context = {
      newPage: async () => page,
      pages: () => [page],
      close: closeContext,
      on: () => {},
      off: () => {},
    };
    const browser = { newContext: async () => context, close: async () => {}, version: () => '151' };
    const run = () => submitViaPortal({
      applyUrl,
      language: 'en',
      job: { title: 'Synthetic role' },
      candidate: { identity: {}, profile: {} },
      files: {},
      launch: async () => browser,
      onBeforeSubmit,
    });

    return { run, goto, waitForURL, inspectedUrls, onBeforeSubmit, closeContext };
  }

  it.each(['about:blank', 'about:blank#resume'])('routes a main page stuck on %s to the pre-submit navigation retry', async (initialUrl) => {
    const { run, goto, waitForURL, inspectedUrls, onBeforeSubmit, closeContext } = runEntry({ initialUrl });
    const error = await run().catch(caught => caught);

    expect(error).toMatchObject({ code: 'popup_never_navigated' });
    expect(navigationHandoffFor(error)).toEqual({ type: 'submit_handoff', reason: 'navigation_unavailable' });
    expect(goto).toHaveBeenCalledWith(applyUrl, expect.objectContaining({ waitUntil: 'domcontentloaded' }));
    expect(waitForURL).toHaveBeenCalledOnce();
    expect(inspectedUrls).toEqual([]);
    expect(onBeforeSubmit).not.toHaveBeenCalled();
    expect(closeContext).toHaveBeenCalledOnce();
  });

  it('classifies the destination once a late main page navigation resolves', async () => {
    const { run, waitForURL, inspectedUrls, onBeforeSubmit } = runEntry({ navigateOnWait: true });
    const result = await run();

    expect(result.event).toMatchObject({ type: 'posting_closed' });
    expect(waitForURL).toHaveBeenCalledOnce();
    expect(inspectedUrls.length).toBeGreaterThan(0);
    expect(new Set(inspectedUrls)).toEqual(new Set([applyUrl]));
    expect(onBeforeSubmit).not.toHaveBeenCalled();
  });
});

describe('legacy portal sections', () => {
  it('opens closed Rexx/Portal7 accordion groups before planning the page', async () => {
    const groups = [{ id: 'group_head_personal', open: false }, { id: 'group_head_language', open: false }];
    const fields = () => [
      { id: 'first', kind: 'text', label: 'First group', required: false },
      ...groups.filter((group) => group.open).map((group) => ({ id: group.id, kind: 'select', label: group.id, required: true })),
    ];
    const frame = {
      url: () => 'https://www.concorsi.ti.ch/forma-di-lavoro.html?yid=4304',
      evaluate: vi.fn(async () => ({
        url: 'https://www.concorsi.ti.ch/forma-di-lavoro.html?yid=4304',
        title: 'Application',
        fields: fields(),
        buttons: [],
        captcha: false,
        passwordVisible: false,
        errors: [],
        text: '',
      })),
    };
    const headers = groups.map((group) => ({
      getAttribute: vi.fn(async (name: string) => name === 'id' ? group.id : null),
      evaluate: vi.fn(async (read: (element: any) => boolean) => read({
        getAttribute: () => null,
        classList: { contains: (name: string) => name === 'group_extended' && group.open },
        nextElementSibling: { open: group.open, getBoundingClientRect: () => ({ height: group.open ? 100 : 0 }) },
      })),
      click: vi.fn(async () => { group.open = true; }),
    }));
    const page = {
      url: () => 'https://www.concorsi.ti.ch/forma-di-lavoro.html?yid=4304',
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      locator: vi.fn((selector: string) => selector === '.group_head'
        ? { count: vi.fn(async () => headers.length), nth: (index: number) => headers[index] }
        : { count: vi.fn(async () => 0) }),
    };
    const before = { url: page.url(), fields: [{ id: 'first', kind: 'text', label: 'First group', required: false }], buttons: [] };
    const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const previousWindow = (globalThis as any).window;
    (globalThis as any).window = { getComputedStyle: (group: any) => ({ display: group.open ? 'block' : 'none' }) };
    let result;
    try {
      result = await openFormSections(page as any, before as any);
    } finally {
      if (hadWindow) (globalThis as any).window = previousWindow;
      else delete (globalThis as any).window;
    }

    expect(headers.every((header) => header.click.mock.calls.length === 1)).toBe(true);
    expect(result.snapshot.fields.map((field: any) => field.id)).toEqual(['first', 'group_head_personal', 'group_head_language']);
  });

  it('uses a lone SuccessFactors icon as the CV upload trigger on a mixed account/application page', async () => {
    let uploaded = false;
    const base = {
      url: 'https://career5.successfactors.eu/careers',
      title: 'Career Opportunities',
      fields: [
        { id: 'email', kind: 'text', inputType: 'email', form: 0, label: 'Email Address: *', required: true },
        { id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Choose Password: *', required: true },
        { id: 'password-repeat', kind: 'text', inputType: 'password', form: 0, label: 'Retype Password: *', required: true },
        { id: 'permit', kind: 'combobox', form: 0, label: 'Do you hold a valid work permit for Switzerland?', required: true },
        { id: 'cover-letter', name: 'cv-upload', kind: 'file', inputType: 'file', form: 0, label: 'Cover letter', context: 'CV · Cover letter', required: false },
      ],
      buttons: [{ id: 'f5', domId: 'upload-control', dataAutomationId: 'cv-upload', text: '\uE1EF', disabled: false }, { id: 'f6', text: 'Apply', disabled: false }],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };
    const frame = {
      url: () => base.url,
      evaluate: vi.fn(async () => ({
        ...base,
        fields: uploaded ? [...base.fields, { id: 'cv', kind: 'file', inputType: 'file', form: 0, label: 'Resume / CV (PDF preferred):', required: true }] : base.fields,
      })),
      locator: vi.fn((selector: string) => selector.includes('data-aa-id="f5"')
        ? { first: () => ({ click: vi.fn(async () => { uploaded = true; }) }) }
        : { first: () => ({ click: vi.fn() }) }),
    };
    const fileInput = {
      waitFor: vi.fn(async () => {}),
      setInputFiles: vi.fn(async () => {}),
    };
    const page = {
      url: () => base.url,
      frames: () => [frame],
      mainFrame: () => frame,
      getByRole: vi.fn(() => ({ first: () => ({ isVisible: vi.fn(async () => false) }) })),
      locator: vi.fn((selector: string) => selector.includes('input[type="file"]')
        ? { first: () => fileInput }
        : { count: vi.fn(async () => 0) }),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, base as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    // The visible cover-letter field must not block the CV trigger that opens
    // the SuccessFactors upload dialog.
    expect(result.cv).toBe('uploaded');
    expect(uploaded).toBe(true);
    expect(fileInput.setInputFiles).toHaveBeenCalledWith('/tmp/candidate-cv.pdf');
    expect(result.snapshot.fields.some((field: any) => field.kind === 'file')).toBe(true);
  });

  it('uses SuccessFactors’ native file chooser for the English Resume/CV dialog', async () => {
    const snapshot = {
      url: 'https://career5.successfactors.eu/careers',
      title: 'Career Opportunities',
      fields: [
        { id: 'language', kind: 'combobox', label: 'English US ‎(English US)‎', required: false },
        { id: 'email', kind: 'text', inputType: 'email', label: 'Email Address: *', required: true },
        { id: 'email-repeat', kind: 'text', inputType: 'email', label: 'Retype Email Address: *', required: true },
        { id: 'password', kind: 'text', inputType: 'password', label: 'Choose Password: *', required: true },
        { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Retype Password: *', required: true },
        { id: 'first-name', kind: 'text', label: 'First Name: *', required: true },
        { id: 'last-name', kind: 'text', label: 'Last Name: *', required: true },
        { id: 'salutation', kind: 'combobox', label: 'Salutation', required: false },
        { id: 'phone', kind: 'text', label: 'Primary Phone (incl Prefix)*', required: true },
        { id: 'address-1', kind: 'text', label: 'Address line 1:', required: false },
        { id: 'address-2', kind: 'text', label: 'Address line 2:', required: false },
        { id: 'city', kind: 'text', label: 'City:*', required: true },
        { id: 'postal', kind: 'text', label: 'Zip/Postal Code:', required: false },
        { id: 'country', kind: 'combobox', label: 'Country:', required: true },
        { id: 'correspondence', kind: 'combobox', label: 'Correspondence [dato del candidato]', required: false },
        { id: 'notice', kind: 'text', label: 'What is your notice period?', required: false },
        { id: 'permit', kind: 'combobox', label: 'Do you hold a valid work [dato del candidato] for Switzerland?', required: true },
        { id: 'source', kind: 'combobox', label: 'How did you hear about [dato del candidato] position?', required: true },
        { id: 'source-detail', kind: 'text', label: 'Please specify source', required: false },
        { id: 'workload', kind: 'textarea', label: 'What is your preferred workload?', required: true },
        { id: 'salary', kind: 'textarea', label: 'What is your salary expectation? ([dato del candidato]% / Total comp. p.a. in CHF)', required: true },
        { id: 'start-date', kind: 'textarea', label: 'When would be your next possible starting date?', required: true },
        { id: 'residence', kind: 'select', label: 'Country/Region of Residence:*', required: true },
        { id: 'notification', kind: 'checkbox', label: 'Notification:', required: false },
        { id: 'criminal-record', kind: 'radio', label: 'Could you provide a clean criminal register record?', required: true },
        { id: 'german', kind: 'radio', label: 'Do you [dato del candidato] German? If so, how would you describe your proficiency level?', required: true },
      ],
      buttons: [
        { id: 'resume-trigger', text: 'Resume / CV (PDF preferred): Upload a Resume Opens a dialog', disabled: false },
        { id: 'cover-trigger', text: 'Cover Letter (PDF preferred): Attach a Cover Letter Opens a dialog', disabled: false },
        { id: 'icon', text: '', disabled: false },
        { id: 'privacy', text: 'Read and accept the data privacy statement.', disabled: false },
        { id: 'apply', text: 'Apply', disabled: false },
      ],
      captcha: false,
      passwordVisible: true,
      errors: ['Country is required', 'Do you hold a valid work [dato del candidato] for Switzerland? is required', 'How did you hear about [dato del candidato] position? is required'],
      text: '',
    };
    const trigger = { click: vi.fn(async () => {}), isVisible: vi.fn(async () => true) };
    let selected = false;
    const input = { evaluate: fileControlRead(() => selected ? ['candidate-cv.pdf'] : []) };
    const chooser = {
      isMultiple: vi.fn(() => false),
      setFiles: vi.fn(async () => { selected = true; }),
      // The tenant redraws the native input after handling the chooser event.
      element: vi.fn(() => (selected ? null : input)),
    };
    const frame = {
      url: () => snapshot.url,
      evaluate: vi.fn(async (read: unknown) => read === markOptionalAutofillDeclineInPage ? false : snapshot),
      locator: vi.fn((selector: string) => selector === '[data-aa-id="resume-trigger"]'
        ? { first: () => trigger }
        : { count: vi.fn(async () => 0) }),
    };
    const page = {
      url: () => snapshot.url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForEvent: vi.fn(async () => chooser),
      locator: vi.fn((selector: string) => selector === '.group_head'
        ? { count: vi.fn(async () => 0) }
        : { allInnerTexts: vi.fn(async () => []) }),
      getByText: vi.fn(() => ({ first: () => ({ isVisible: vi.fn(async () => false) }) })),
      on: vi.fn(),
      off: vi.fn(),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async (ms: number) => { await new Promise((resolve) => setTimeout(resolve, ms)); }),
    };

    const result = await openFormSections(page as any, snapshot as any, { files: { cv: '/fixtures/candidate-cv.pdf' } });

    expect(result.cv).toBe('uploaded');
    expect(page.waitForEvent).toHaveBeenCalledWith('filechooser', { timeout: 8_000 });
    expect(chooser.setFiles).toHaveBeenCalledWith('/fixtures/candidate-cv.pdf');
    expect(chooser.element).toHaveBeenCalled();
    expect(trigger.click).toHaveBeenCalledOnce();
  });

  it('retries a SuccessFactors upload control with a DOM click when the trusted click opens no target', async () => {
    let domClicked = false;
    let uploaded = false;
    const snapshot = {
      url: 'https://career5.successfactors.eu/careers',
      title: 'Career Opportunities',
      fields: [
        { id: 'email', kind: 'text', label: 'Email Address: *', required: true },
        { id: 'password', kind: 'text', inputType: 'password', label: 'Choose Password: *', required: true },
      ],
      buttons: [{ id: 'resume-trigger', text: 'Resume / CV (PDF preferred): Upload a Resume Opens a dialog', disabled: false }, { id: 'apply', text: 'Apply', disabled: false }],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };
    const fileInput = {
      setInputFiles: vi.fn(async () => { uploaded = true; }),
      waitFor: vi.fn(async () => {}),
      elementHandles: vi.fn(async () => []),
    };
    const trigger = {
      click: vi.fn(async () => {}),
      evaluateHandle: vi.fn(async () => ({ dispose: vi.fn(async () => {}) })),
      evaluate: vi.fn(async (run: (element: unknown) => void) => { run({ click: () => { domClicked = true; } }); }),
      isVisible: vi.fn(async () => true),
    };
    const frame = {
      url: () => snapshot.url,
      evaluate: vi.fn(async () => ({
        ...snapshot,
        fields: uploaded ? [...snapshot.fields, { id: 'cv', kind: 'file', inputType: 'file', label: 'Resume / CV', required: true }] : snapshot.fields,
      })),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-aa-id="resume-trigger"]') return { first: () => trigger };
        if (selector === 'input[type="file"]') return {};
        if (selector.includes('input[type="file"]')) return {
          count: vi.fn(async () => domClicked ? 1 : 0),
          elementHandles: vi.fn(async () => domClicked ? [fileInput] : []),
        };
        return { count: vi.fn(async () => 0), elementHandles: vi.fn(async () => []) };
      }),
    };
    const page = {
      url: () => snapshot.url,
      frames: vi.fn(() => domClicked ? [frame] : []),
      mainFrame: () => frame,
      locator: vi.fn((selector: string) => selector === '.group_head'
        ? { count: vi.fn(async () => 0) }
        : { allInnerTexts: vi.fn(async () => []) }),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, snapshot as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBe('uploaded');
    expect(trigger.click).toHaveBeenCalledOnce();
    expect(trigger.evaluateHandle).toHaveBeenCalledTimes(2);
    expect(trigger.evaluate).toHaveBeenCalledOnce();
    expect(fileInput.setInputFiles).toHaveBeenCalledWith('/tmp/candidate-cv.pdf');
  });

  it('catches a native chooser opened synchronously by the DOM fallback click', async () => {
    let domClicked = false;
    let chooserEventEmitted = false;
    let chooserCalls = 0;
    let selected = false;
    const chooserWaiters: Array<(value: unknown) => void> = [];
    const request = {
      method: () => 'POST',
      headers: () => ({ 'content-type': 'multipart/form-data' }),
    };
    const eventListeners = new Map<string, (value: any) => void>();
    const chooser = {
      isMultiple: vi.fn(() => false),
      setFiles: vi.fn(async () => {
        selected = true;
        eventListeners.get('request')?.(request);
        eventListeners.get('response')?.({ request: () => request, status: () => 200 });
        eventListeners.get('requestfinished')?.(request);
      }),
      element: vi.fn(() => ({ evaluate: fileControlRead() })),
    };
    const snapshot = {
      url: 'https://career5.successfactors.eu/careers',
      title: 'Career Opportunities',
      fields: [
        { id: 'email', kind: 'text', label: 'Email Address: *', required: true },
        { id: 'password', kind: 'text', inputType: 'password', label: 'Choose Password: *', required: true },
      ],
      buttons: [{ id: 'resume-trigger', text: 'Resume / CV (PDF preferred): Upload a Resume Opens a dialog', disabled: false }, { id: 'apply', text: 'Apply', disabled: false }],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };
    const trigger = {
      click: vi.fn(async () => {}),
      evaluateHandle: vi.fn(async () => ({ dispose: vi.fn(async () => {}) })),
      evaluate: vi.fn(async (run: (element: unknown) => void) => {
        run({ click: () => {
          domClicked = true;
          chooserEventEmitted = true;
          for (const resolve of chooserWaiters.splice(0)) resolve(chooser);
        } });
      }),
      isVisible: vi.fn(async () => true),
    };
    const frame = {
      url: () => snapshot.url,
      evaluate: vi.fn(async () => ({
        ...snapshot,
        fields: selected ? [...snapshot.fields, { id: 'cv', kind: 'file', inputType: 'file', label: 'Resume / CV', required: true }] : snapshot.fields,
      })),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-aa-id="resume-trigger"]') return { first: () => trigger };
        if (selector === 'input[type="file"]') return {};
        if (selector.includes('input[type="file"]')) return {
          count: vi.fn(async () => 0),
          elementHandles: vi.fn(async () => []),
        };
        return { count: vi.fn(async () => 0), elementHandles: vi.fn(async () => []) };
      }),
    };
    const page = {
      url: () => snapshot.url,
      frames: vi.fn(() => domClicked ? [frame] : []),
      mainFrame: () => frame,
      waitForEvent: vi.fn(async () => {
        chooserCalls += 1;
        if (chooserCalls === 1) return null;
        if (chooserEventEmitted) return null;
        return await new Promise((resolve) => chooserWaiters.push(resolve));
      }),
      on: vi.fn((event: string, listener: (value: any) => void) => eventListeners.set(event, listener)),
      off: vi.fn((event: string) => eventListeners.delete(event)),
      locator: vi.fn((selector: string) => selector === '.group_head'
        ? { count: vi.fn(async () => 0) }
        : { allInnerTexts: vi.fn(async () => []) }),
      getByText: vi.fn(() => ({ first: () => ({ isVisible: vi.fn(async () => false) }) })),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 1)); }),
    };

    const result = await openFormSections(page as any, snapshot as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBe('uploaded');
    expect(trigger.click).toHaveBeenCalledOnce();
    expect(trigger.evaluate).toHaveBeenCalledOnce();
    expect(page.waitForEvent).toHaveBeenCalledTimes(2);
    expect(chooser.setFiles).toHaveBeenCalledWith('/tmp/candidate-cv.pdf');
    expect(domClicked).toBe(true);
  });

  it('re-resolves queued upload controls from the post-redraw snapshot', async () => {
    const url = 'https://jobs.example.test/apply';
    const snapshots = [
      {
        url,
        fields: [{ id: 'email', kind: 'text', label: 'Email', required: true }],
        buttons: [
          { id: 'cv-a-old', text: 'Upload a Resume', section: 'Resume / CV', disabled: false },
          { id: 'cv-b-old', text: 'Upload a Resume', section: 'Resume / CV', disabled: false },
        ],
        captcha: false,
        passwordVisible: false,
        errors: [],
        text: '',
      },
      {
        url,
        fields: [{ id: 'email', kind: 'text', label: 'Email', required: true }],
        buttons: [{ id: 'cv-b-live', text: 'Upload a Resume', section: 'Resume / CV', disabled: false }],
        captcha: false,
        passwordVisible: false,
        errors: [],
        text: '',
      },
    ];
    let snapshotIndex = 0;
    let activeTrigger = '';
    const clicked: string[] = [];
    const uploadedInput = {
      evaluate: fileControlRead(() => ['candidate-cv.pdf']),
    };
    const chooser = {
      element: vi.fn(() => activeTrigger === 'cv-b-live' ? uploadedInput : { evaluate: fileControlRead() }),
      setFiles: vi.fn(async () => {
        if (activeTrigger === 'cv-a-old') {
          snapshotIndex = 1;
          throw new Error('first upload trigger failed');
        }
      }),
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (read: unknown) => read === markOptionalAutofillDeclineInPage ? false : snapshots[snapshotIndex]),
      locator: vi.fn((selector: string) => {
        if (selector === '[role="dialog"]:visible input[type="file"]'
          || selector === '[aria-modal="true"]:visible input[type="file"]'
          || selector === 'dialog[open]:visible input[type="file"]'
          || selector === 'input[type="file"]') return {};
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        return {
          first: () => ({
            click: vi.fn(async () => {
              clicked.push(id);
              activeTrigger = id;
              if (id === 'cv-a-old') snapshotIndex = 1;
            }),
            isVisible: vi.fn(async () => true),
          }),
        };
      }),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForEvent: vi.fn(async () => chooser),
      locator: vi.fn((selector: string) => selector === '[role="alert"]:visible'
        ? { allInnerTexts: vi.fn(async () => []) }
        : selector === '.group_head'
          ? { count: vi.fn(async () => 0) }
          : {}),
      getByText: vi.fn(() => ({ first: () => ({ isVisible: vi.fn(async () => true) }) })),
      on: vi.fn(),
      off: vi.fn(),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, snapshots[0] as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBe('uploaded');
    expect(clicked).toEqual(['cv-a-old', 'cv-b-live']);
    expect(clicked).not.toContain('cv-b-old');
  });

  it('uses a newly mounted hidden file input when the upload control opens no dialog role', async () => {
    const snapshot = {
      url: 'https://career5.successfactors.eu/careers',
      title: 'Career Opportunities',
      fields: [
        { id: 'email', kind: 'text', inputType: 'email', label: 'Email Address: *', required: true },
        { id: 'password', kind: 'text', inputType: 'password', label: 'Choose Password: *', required: true },
        { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Retype Password: *', required: true },
        { id: 'permit', kind: 'combobox', label: 'Do you hold a valid work permit for Switzerland?', required: true },
      ],
      buttons: [{ id: 'resume-trigger', text: 'Resume / CV (PDF preferred): Upload a Resume Opens a dialog', disabled: false }, { id: 'apply', text: 'Apply', disabled: false }],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };
    const makeScenario = (associated: boolean) => {
      let mounted = false;
      // Model the explicit trigger/input association required for a global
      // mount: the trigger names the target and the input points back to it.
      const uploadContext = {
        trigger: {
          identity: 'resume-trigger',
          target: associated ? 'new-cv-input' : undefined,
          isConnected: true,
          contains: () => false,
        },
        context: { isConnected: true, contains: () => false },
      };
      const trigger = {
        click: vi.fn(async () => { mounted = true; }),
        isVisible: vi.fn(async () => true),
        evaluateHandle: vi.fn(async () => uploadContext),
      };
      const handle = (identity: string, triggerReference?: string) => ({
        identity,
        triggerId: triggerReference,
        isConnected: true,
        evaluate: vi.fn(async (_read: unknown, other: {
          identity?: string;
          isConnected?: boolean;
          contains?: (element: { identity?: string }) => boolean;
          trigger?: { identity?: string; target?: string };
        }) => (
          other?.identity === identity
          || Boolean(other?.contains?.({ identity }))
          || (other?.trigger?.target === identity
            || triggerReference === other.trigger?.identity)
        )),
      });
      const existingCv = handle('existing-cv');
      const existingLetter = handle('existing-letter');
      const fileInput = {
        ...handle('new-cv-input', associated ? 'resume-trigger' : undefined),
        setInputFiles: vi.fn(async () => {}),
        waitFor: vi.fn(async () => {}),
      };
      const frame = {
        url: () => snapshot.url,
        evaluate: vi.fn(async (read: unknown) => read === markOptionalAutofillDeclineInPage ? false : snapshot),
        locator: vi.fn((selector: string) => {
          if (selector === '[data-aa-id="resume-trigger"]') return { first: () => trigger };
          if (selector === 'input[type="file"]') return {
            count: vi.fn(async () => mounted ? 1 : 0),
            elementHandles: vi.fn(async () => mounted ? [fileInput, existingCv, existingLetter] : [existingCv, existingLetter]),
            nth: () => fileInput,
          };
          return { count: vi.fn(async () => 0), elementHandles: vi.fn(async () => []) };
        }),
      };
      const page = {
        url: () => snapshot.url,
        frames: () => [frame],
        mainFrame: () => frame,
        locator: vi.fn((selector: string) => selector === '.group_head'
          ? { count: vi.fn(async () => 0) }
          : { allInnerTexts: vi.fn(async () => []) }),
        keyboard: { press: vi.fn(async () => {}) },
        waitForLoadState: vi.fn(async () => {}),
        waitForTimeout: vi.fn(async (ms: number) => {
          await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 1)));
        }),
      };
      return { page, trigger, fileInput };
    };

    const accepted = makeScenario(true);
    const result = await openFormSections(accepted.page as any, snapshot as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBe('uploaded');
    expect(accepted.trigger.click).toHaveBeenCalledOnce();
    expect(accepted.fileInput.triggerId).toBe('resume-trigger');
    expect(accepted.fileInput.setInputFiles).toHaveBeenCalledWith('/tmp/candidate-cv.pdf');

    const rejected = makeScenario(false);
    const rejectedResult = await openFormSections(rejected.page as any, snapshot as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(rejectedResult.cv).toBe('unavailable');
    expect(rejected.fileInput.triggerId).toBeUndefined();
    expect(rejected.fileInput.setInputFiles).not.toHaveBeenCalled();
  }, 45_000);

  it('matches separate generic SuccessFactors upload icons to their document association', async () => {
    const clicked: string[] = [];
    const base = {
      url: 'https://career5.successfactors.eu/careers',
      title: 'Career Opportunities',
      fields: [
        { id: 'email', kind: 'text', inputType: 'email', form: 0, label: 'Email Address: *', required: true },
        { id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Choose Password: *', required: true },
        { id: 'password-repeat', kind: 'text', inputType: 'password', form: 0, label: 'Retype Password: *', required: true },
        { id: 'permit', kind: 'combobox', form: 0, label: 'Do you hold a valid work permit for Switzerland?', required: true },
      ],
      buttons: [
        { id: 'f5', name: 'cv upload', dataAutomationId: 'action', text: '\uE1EF', disabled: false, ariaLabel: 'Upload' },
        { id: 'f6', name: 'cover letter upload', dataAutomationId: 'action', text: '\uE1EF', disabled: false, ariaLabel: 'Upload' },
        { id: 'f7', text: 'Apply', disabled: false },
      ],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };
    const frame = {
      url: () => base.url,
      evaluate: vi.fn(async () => base),
      locator: vi.fn((selector: string) => ({
        first: () => ({
          click: vi.fn(async () => {
            const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1];
            if (id) clicked.push(id);
          }),
        }),
      })),
    };
    const fileInput = {
      waitFor: vi.fn(async () => {}),
      setInputFiles: vi.fn(async () => {}),
    };
    const page = {
      url: () => base.url,
      frames: () => [frame],
      mainFrame: () => frame,
      locator: vi.fn((selector: string) => selector === '.group_head'
        ? { count: vi.fn(async () => 0) }
        : { first: () => fileInput }),
      waitForLoadState: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, base as any, {
      files: { cv: '/tmp/candidate-cv.pdf', cover_letter: '/tmp/candidate-letter.pdf' },
    });

    expect(result.cv).toBe('uploaded');
    expect(result.coverLetter).toBe('uploaded');
    expect(clicked).toEqual(['f5', 'f6']);
  });

  it('does not use a SuccessFactors upload marker on an account page without an application form', async () => {
    let clicked = false;
    const base = {
      url: 'https://career5.successfactors.eu/careers',
      fields: [
        { id: 'f1', kind: 'text', inputType: 'email', label: 'Email address', required: true },
        { id: 'f2', kind: 'text', inputType: 'password', label: 'Create password', required: true },
      ],
      buttons: [
        { id: 'f3', domId: 'upload-control', dataAutomationId: 'cv-upload', text: '\uE1EF', disabled: false },
        { id: 'f4', text: 'Create account', disabled: false },
      ],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };
    const frame = {
      url: () => base.url,
      evaluate: vi.fn(async () => base),
      locator: vi.fn(() => ({ first: () => ({ click: vi.fn(async () => { clicked = true; }) }) })),
    };
    const page = {
      url: () => base.url,
      frames: () => [frame],
      mainFrame: () => frame,
      locator: vi.fn(() => ({ count: vi.fn(async () => 0) })),
      waitForLoadState: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, base as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBeUndefined();
    expect(clicked).toBe(false);
  });

  it('does not treat an unrelated private-use button as a CV trigger outside SuccessFactors', async () => {
    let clicked = false;
    const base = {
      url: 'https://jobs.example.test/careers',
      title: 'Career Opportunities',
      fields: [
        { id: 'password', kind: 'text', inputType: 'password', form: 0, label: 'Choose Password: *', required: true },
        { id: 'permit', kind: 'combobox', form: 0, label: 'Do you hold a valid work permit for Switzerland?', required: true },
      ],
      buttons: [{ id: 'toolbar-help', text: '\uE1EF', disabled: false }, { id: 'apply', text: 'Apply', disabled: false }],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };
    const frame = {
      url: () => base.url,
      evaluate: vi.fn(async () => base),
      locator: vi.fn(() => ({ first: () => ({ click: vi.fn(async () => { clicked = true; }) }) })),
    };
    const page = {
      url: () => base.url,
      frames: () => [frame],
      mainFrame: () => frame,
      getByRole: vi.fn(() => ({ first: () => ({ isVisible: vi.fn(async () => false) }) })),
      locator: vi.fn((selector: string) => selector === '.group_head'
        ? { count: vi.fn(async () => 0) }
        : { first: () => ({ waitFor: vi.fn(), setInputFiles: vi.fn() }) }),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, base as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBeUndefined();
    expect(clicked).toBe(false);
  });
});

describe('Workday anonymous file picker', () => {
  it('uploads Swarovski’s already-mounted anonymous file field behind the French picker', async () => {
    let selected = false;
    const listeners = new Map<string, (value: any) => void>();
    const request = {
      method: () => 'POST',
      headers: () => ({ 'content-type': 'application/json' }),
      url: () => 'https://swarovski.wd3.myworkdayjobs.com/wday/cxs/swarovski/swarovski/apply',
      postData: () => JSON.stringify({ name: 'candidate-cv.pdf' }),
    };
    const fileInput = {
      evaluate: fileControlRead(() => selected ? ['candidate-cv.pdf'] : []),
      setInputFiles: vi.fn(async () => {
        selected = true;
        listeners.get('request')?.(request);
        listeners.get('response')?.({ request: () => request, status: () => 200 });
        listeners.get('requestfinished')?.(request);
      }),
    };
    const picker = {
      isVisible: vi.fn(async () => true),
      click: vi.fn(async () => {}),
    };
    const snapshot = {
      url: 'https://swarovski.wd3.myworkdayjobs.com/fr-FR/swarovski/introduceYourself',
      fields: [
        { id: 'first-name', kind: 'text', inputType: 'text', label: 'Prénom(s)*', required: true },
        { id: 'file-input', kind: 'file', inputType: 'file', label: '(senza etichetta)' },
      ],
      buttons: [{ id: 'file-picker', text: 'sélectionner un fichier', disabled: false }],
      captcha: false,
      passwordVisible: false,
      errors: [],
      text: 'La page Présentez-vous est chargée',
    };
    const frame = {
      url: () => snapshot.url,
      evaluate: vi.fn(async (read: unknown) => read === markOptionalAutofillDeclineInPage ? false : snapshot),
      locator: vi.fn((selector: string) => {
        if (selector === '[data-aa-id="file-input"]') return { first: () => fileInput };
        if (selector === '[data-aa-id="file-picker"]') return { first: () => picker };
        return { count: vi.fn(async () => 0), first: () => ({}) };
      }),
    };
    const page = {
      url: () => snapshot.url,
      frames: () => [frame],
      mainFrame: () => frame,
      on: vi.fn((event: string, listener: (value: any) => void) => listeners.set(event, listener)),
      off: vi.fn((event: string) => listeners.delete(event)),
      locator: vi.fn((selector: string) => {
        if (selector === '.group_head') return { count: vi.fn(async () => 0) };
        if (selector === '[role="alert"]:visible') return { allInnerTexts: vi.fn(async () => []) };
        return { count: vi.fn(async () => 0) };
      }),
      getByText: vi.fn(() => ({ first: () => ({ isVisible: vi.fn(async () => false) }) })),
      waitForTimeout: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, snapshot as any, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBe('uploaded');
    expect(picker.click).not.toHaveBeenCalled();
    expect(fileInput.setInputFiles).toHaveBeenCalledWith('/tmp/candidate-cv.pdf', { timeout: 30_000 });
  });
});

describe('portal plan guard (career-ops apply rules in code)', () => {
  it('recognises French ATS upload controls and maps nationality aliases to the portal catalogue', () => {
    expect(CV_UPLOAD_RE.test('Charger un CV')).toBe(true);
    expect(COVER_LETTER_UPLOAD_RE.test('Joindre une lettre de motivation')).toBe(true);
    expect(nationalityOptionLabel('italiana', ['allemande', 'italienne', 'suisse'])).toBe('italienne');
    expect(nationalityOptionLabel('italiana', ['Italie', 'Italia'])).toBe('');
    expect(nationalityOptionLabel('italiana', ['Italie', 'italienne'], 'fr')).toBe('italienne');
    expect(residenceCountryOptionLabel('Italia', ['Switzerland', 'Italy'])).toBe('Italy');
    expect(residenceCountryOptionLabel('Svizzera', ['Germany (DE)', 'Switzerland (CH)'])).toBe('Switzerland (CH)');
    expect(residenceCountryOptionLabel('Svizzera', ['Switzerland CH'])).toBe('Switzerland CH');
    expect(residenceCountryOptionLabel('Italia', ['IT manager'])).toBe('');
    expect(residenceCountryCode('IT / CH')).toBe('');
    expect(residenceCountryCode('CH - Switzerland')).toBe('CH');
  });

  it('keeps the Personio application page actionable when identity and availability labels are abbreviated', () => {
    const page = {
      buttons: [
        { text: 'English' },
        { text: '×' },
        { text: 'Add file' },
        { text: 'Submit Application' },
      ],
      fields: [
        { id: 'first', kind: 'text', label: 'First', required: true },
        { id: 'last', kind: 'text', label: 'Last', required: true },
        { id: 'email', kind: 'text', label: 'Email* (required)', required: true },
        { id: 'phone', kind: 'text', label: 'Phone* (required)', required: true },
        { id: 'birthday', kind: 'text', label: 'Birthday* (required)', required: true },
        { id: 'salary', kind: 'text', label: 'Expected salary* (required)', required: true },
        { id: 'available-from', kind: 'text', label: 'Available from* (required)', required: true },
        { id: 'workload', kind: 'text', label: 'What is your desired workload (in %)?* (required)', required: true },
        { id: 'english', kind: 'select', label: 'English Fluency?* (required)', required: true },
        { id: 'german', kind: 'select', label: 'German fluency?* (required)', required: true },
        { id: 'referral', kind: 'select', label: 'Where did you hear about this job?* (required)', required: true },
        { id: 'permit', kind: 'select', label: 'Do you currently hold a valid Swiss work permit or Swiss passport that allows you to work in Switzerland without restrictions?* (required)', required: true },
        { id: 'other-permit', kind: 'text', label: 'For non-EU/EFTA citizens, what kind of work permit do you currently hold for Switzerland?', required: false },
        { id: 'cv', kind: 'file', label: 'Upload CV', required: false },
        { id: 'other', kind: 'file', label: 'Upload Other', required: false },
      ],
    };
    expect(hasApplicationSurface(page)).toBe(true);
    expect(findButton(page.buttons, SUBMIT_RE)).toMatchObject({ text: 'Submit Application' });
    expect(page.fields.map((field) => field.label)).toEqual([
      'First',
      'Last',
      'Email* (required)',
      'Phone* (required)',
      'Birthday* (required)',
      'Expected salary* (required)',
      'Available from* (required)',
      'What is your desired workload (in %)?* (required)',
      'English Fluency?* (required)',
      'German fluency?* (required)',
      'Where did you hear about this job?* (required)',
      'Do you currently hold a valid Swiss work permit or Swiss passport that allows you to work in Switzerland without restrictions?* (required)',
      'For non-EU/EFTA citizens, what kind of work permit do you currently hold for Switzerland?',
      'Upload CV',
      'Upload Other',
    ]);

    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'candidate@example.test', phone: '+41 79 000 00 00' },
      profile: { availability: '2026-11-15' },
    });
    expect(questionTopic('Available from* (required)')).toBe('start_date');
    expect(questionTopic('Available from')).toBe('start_date');
    expect(questionTopic('Available from Monday to Friday')).not.toBe('start_date');
    expect(candidateAnswerForField(
      { answers: { availability: '2026-11-03' } },
      { label: 'Available from Monday to Friday', kind: 'text' },
    )).toBeNull();
    expect(candidateAnswerForField(candidate, page.fields[0])).toEqual({ value: 'Test', source: 'identity' });
    expect(candidateAnswerForField(candidate, page.fields[1])).toEqual({ value: 'Candidate', source: 'identity' });
    expect(candidateAnswerForField(candidate, page.fields[6])).toEqual({ value: '2026-11-15', source: 'profile' });
    expect(candidateAnswerForField(candidate, { id: 'other-name', kind: 'text', label: 'First name of manager', required: true })).toBeNull();

    const guarded = guardPlan({ actions: [], missingRequired: [] }, [page.fields[0], page.fields[1], page.fields[6]], candidate);
    expect(guarded.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldId: 'first', action: 'fill', value: 'Test', source: 'identity' }),
      expect.objectContaining({ fieldId: 'last', action: 'fill', value: 'Candidate', source: 'identity' }),
      expect.objectContaining({ fieldId: 'available-from', action: 'fill', value: '2026-11-15', source: 'profile' }),
    ]));
    expect(guarded.missingRequired).toEqual([]);
  });

  it('binds a SuccessFactors icon-only CV trigger only to explicit document context', () => {
    const page = {
      fields: [
        { label: 'Email Address: *', kind: 'text', required: true },
        { label: 'Choose Password: *', kind: 'text', required: true },
        { label: 'Do you hold a valid work permit for Switzerland?', kind: 'combobox', required: true },
        { label: 'How did you hear about this position?', kind: 'text', required: true },
      ],
      buttons: [
        { id: 'resume-upload', text: '', section: 'Resume / CV (PDF preferred):', context: 'Resume / CV (PDF preferred):', disabled: false },
        { id: 'privacy', text: 'Read and accept the data privacy statement.', section: '', context: 'Data privacy', disabled: false },
        { id: 'apply', text: 'Apply', section: '', context: '', disabled: false },
      ],
    };
    expect(page.fields.map((field) => field.label)).toEqual([
      'Email Address: *',
      'Choose Password: *',
      'Do you hold a valid work permit for Switzerland?',
      'How did you hear about this position?',
    ]);
    expect(uploadButtonFor(page, 'cv')).toMatchObject({ id: 'resume-upload', text: '' });
    expect(uploadButtonCandidatesFor({
      buttons: [
        { id: 'resume-card', text: 'Resume / CV (PDF preferred): Upload a Resume Opens a dialog', disabled: false },
        ...page.buttons,
      ],
    }, 'cv').map((button) => button.id)).toEqual(['resume-card', 'resume-upload']);
    expect(uploadButtonCandidatesFor({
      buttons: [
        { id: 'resume-card', text: 'Resume / CV (PDF preferred): Upload a Resume Opens a dialog', disabled: false },
        { id: 'resume-upload', text: '', section: 'Resume / CV (PDF preferred):', context: 'Resume / CV (PDF preferred): Upload', disabled: false },
        { id: 'resume-remove', text: '', section: 'Resume / CV (PDF preferred):', context: 'Resume / CV (PDF preferred): Remove', disabled: false },
      ],
    }, 'cv').map((button) => button.id)).toEqual(['resume-card', 'resume-upload']);
    expect(uploadButtonCandidatesFor({
      buttons: [{ id: 'resume-upload-remove', text: '', section: 'Resume / CV (PDF preferred):', context: 'Resume / CV (PDF preferred): Upload and Remove', disabled: false }],
    }, 'cv')).toEqual([]);
    expect(uploadButtonFor({ buttons: [{ id: 'aria-label-upload', text: '', section: '', context: 'Upload CV', disabled: false }] }, 'cv'))
      .toMatchObject({ id: 'aria-label-upload', text: '' });
    expect(uploadButtonFor({ buttons: [{ id: 'french-upload', text: '', section: '', context: 'Résumé', disabled: false }] }, 'cv'))
      .toMatchObject({ id: 'french-upload', text: '' });
    expect(uploadButtonFor({ buttons: [{ id: 'filename-upload', text: '', section: '', context: 'my_resume.pdf', disabled: false }] }, 'cv'))
      .toMatchObject({ id: 'filename-upload', text: '' });
    expect(uploadButtonFor({ buttons: [{ ...page.buttons[0], section: 'Correspondence', context: 'Correspondence' }] }, 'cv')).toBeNull();
    expect(uploadButtonFor({ buttons: [page.buttons[0], { ...page.buttons[0], id: 'other-icon', context: 'Resume / CV (PDF preferred):' }] }, 'cv')).toBeNull();
    expect(uploadButtonFor({ buttons: [
      { text: '', section: 'Resume / CV (PDF preferred):', context: 'Resume / CV (PDF preferred):', disabled: false },
      { text: '', section: 'Resume / CV (PDF preferred):', context: 'Resume / CV (PDF preferred):', disabled: false },
    ] }, 'cv')).toBeNull();
  });

  it('binds a French Workday file picker to its sole anonymous file field', () => {
    const page = {
      url: 'https://swarovski.wd3.myworkdayjobs.com/fr-FR/swarovski/introduceYourself',
      fields: [
        { id: 'first-name', kind: 'text', label: 'Prénom(s)*', inputType: 'text', required: true },
        { id: 'last-name', kind: 'text', label: 'Nom de famille*', inputType: 'text', required: true },
        { id: 'email', kind: 'text', label: 'E-mail', inputType: 'email' },
        { id: 'phone', kind: 'text', label: 'No de téléphone', inputType: 'tel' },
        { id: 'file-input', kind: 'file', inputType: 'file', label: '(senza etichetta)' },
        { id: 'terms', kind: 'checkbox', label: "Oui, j'ai lu et j'accepte les termes et conditions*", required: true },
        { id: 'country', kind: 'listbox', label: 'Pays*', required: true },
        { id: 'phone-type', kind: 'listbox', label: 'Type d’appareil téléphonique' },
        { id: 'phone-code', kind: 'listbox', label: 'Indicatif de pays' },
      ],
      buttons: [
        { id: 'privacy-read', text: 'Lire tout le message sur la confidentialité', disabled: false },
        { id: 'reject', text: 'Refuser', disabled: false },
        { id: 'accept', text: 'Accepter les cookies', disabled: false },
        { id: 'sign-in', text: 'Connexion', disabled: false },
        { id: 'employer', text: 'Visite Swarovski.com', disabled: false },
        { id: 'search', text: 'Rechercher des emplois', disabled: false },
        { id: 'heading', text: 'Présentez-vous', disabled: false },
        { id: 'file-picker', text: 'sélectionner un fichier', disabled: false },
        { id: 'cancel', text: 'Annuler', disabled: false },
        { id: 'submit', text: 'Soumettre', disabled: false },
      ],
    };

    expect(uploadButtonCandidatesFor({
      ...page,
      buttons: [
        { id: 'cv-specific', text: 'Télécharger le CV', disabled: false },
        ...page.buttons,
      ],
    }, 'cv').map((button) => button.id)).toEqual(['cv-specific']);
    expect(uploadButtonFor(page, 'cv')).toMatchObject({ id: 'file-picker', text: 'sélectionner un fichier' });
    expect(uploadButtonCandidatesFor(page, 'cv').map((button) => button.id)).toEqual(['file-picker']);
    expect(uploadButtonCandidatesFor({
      ...page,
      fields: [...page.fields, { id: 'second-file-input', kind: 'file', inputType: 'file', label: '(senza etichetta)' }],
    }, 'cv')).toEqual([]);
  });

  it('requires one anonymous Workday picker in the anonymous field frame', () => {
    const page = {
      fields: [{ id: 'file-input', kind: 'file', inputType: 'file', label: '(senza etichetta)', frame: 1 }],
      buttons: [],
    };
    const picker = (id: string, frame: number) => ({ id, text: 'sélectionner un fichier', disabled: false, frame });

    expect(uploadButtonCandidatesFor({ ...page, buttons: [picker('first-picker', 1), picker('second-picker', 1)] }, 'cv')).toEqual([]);
    expect(uploadButtonCandidatesFor({ ...page, buttons: [picker('other-frame-picker', 0)] }, 'cv')).toEqual([]);
    expect(uploadButtonCandidatesFor({ ...page, buttons: [picker('same-frame-picker', 1)] }, 'cv'))
      .toMatchObject([{ id: 'same-frame-picker', frame: 1 }]);
  });

  it('keeps a generic Workday file picker bound to its own document section', () => {
    const picker = { id: 'select-files', text: 'Select file', section: 'CV', context: 'CV · Cover Letter', frame: 0 };
    const snapshot = {
      fields: [
        { id: 'cv', kind: 'file', inputType: 'file', label: 'CV', name: 'cv' },
        { id: 'letter', kind: 'file', inputType: 'file', label: 'Cover Letter', name: 'letter' },
      ],
      buttons: [picker],
    };

    expect(uploadButtonCandidatesFor(snapshot, 'cv')).toEqual([picker]);
    expect(uploadButtonCandidatesFor(snapshot, 'cover_letter')).toEqual([]);
  });

  it('keeps upload retry keys stable across redraws and shared automation ids', () => {
    const cv = {
      frame: 0,
      dataAutomationId: 'attachment-action',
      text: 'Upload a Resume',
      context: 'Resume / CV',
    };
    const coverLetter = {
      ...cv,
      text: 'Attach a Cover Letter',
      context: 'Cover Letter',
    };
    expect(uploadTriggerKey({ ...cv, id: 'f1' })).toBe(uploadTriggerKey({ ...cv, id: 'f9' }));
    expect(uploadTriggerKey(cv)).not.toBe(uploadTriggerKey(coverLetter));
  });

  it('disambiguates duplicate semantic upload controls with their DOM ids', () => {
    const duplicate = (id: string) => ({
      id,
      frame: 0,
      text: 'Upload a Resume',
      label: 'Upload a Resume',
      dataAutomationId: 'attachment-action',
      section: 'Resume / CV',
      disabled: false,
    });
    const candidates = uploadButtonCandidatesFor({ buttons: [duplicate('f1'), duplicate('f2')] }, 'cv');
    expect(candidates).toHaveLength(2);
    expect(uploadTriggerKey(candidates[0])).not.toBe(uploadTriggerKey(candidates[1]));
  });

  it('keeps case-distinct upload identities distinct across a redraw', () => {
    const duplicate = (id: string) => ({
      id,
      frame: 0,
      text: 'Upload a Resume',
      label: 'Upload a Resume',
      dataAutomationId: 'attachment-action',
      section: 'Resume / CV',
      disabled: false,
    });
    const first = uploadButtonCandidatesFor({ buttons: [duplicate('A'), duplicate('a')] }, 'cv');
    const redrawn = uploadButtonCandidatesFor({ buttons: [duplicate('a'), duplicate('A')] }, 'cv');
    expect(uploadTriggerKey(first[0])).not.toBe(uploadTriggerKey(first[1]));
    expect(uploadTriggerKey(first[0])).toBe(uploadTriggerKey(redrawn[1]));
    expect(uploadTriggerKey(first[1])).toBe(uploadTriggerKey(redrawn[0]));
  });

  it('fails closed for duplicate upload controls without stable DOM identities', () => {
    const duplicate = () => ({
      frame: 0,
      text: 'Upload a Resume',
      label: 'Upload a Resume',
      title: 'Upload a Resume',
      ariaLabel: 'Upload a Resume',
      dataAutomationId: 'attachment-action',
      name: 'attachment',
      section: 'Resume / CV',
      href: 'https://example.test/upload',
      disabled: false,
    });
    const candidates = uploadButtonCandidatesFor({ buttons: [duplicate(), duplicate()] }, 'cv');
    // Without a DOM-stable identity there is no safe way to match a control
    // after a redraw; choosing by array position could upload the CV into the
    // wrong duplicate, so the candidate group is intentionally rejected.
    expect(candidates).toEqual([]);
  });

  it('does not skip SuccessFactors picklist options on the initial application snapshot', () => {
    const snapshot = {
      buttons: [
        { text: '' },
        { text: 'Read and accept the data privacy statement.' },
        { text: 'Apply' },
      ],
      fields: [
        { id: 'language', kind: 'combobox', label: 'English US ‎(English US)‎' },
        { id: 'email', kind: 'text', label: 'Email Address: *', required: true },
        { id: 'password', kind: 'text', label: 'Choose Password: *', required: true },
        { id: 'first-name', kind: 'text', label: 'First Name: *', required: true },
        { id: 'last-name', kind: 'text', label: 'Last Name: *', required: true },
        { id: 'country', kind: 'combobox', label: 'Country:', required: true },
        { id: 'permit', kind: 'combobox', label: 'Do you hold a valid work permit for Switzerland?', required: true, selectLike: true },
        { id: 'source', kind: 'combobox', label: 'How did you hear about this position?', required: true, selectLike: true },
        { id: 'workload', kind: 'textarea', label: 'What is your preferred workload?', required: true },
        { id: 'salary', kind: 'textarea', label: 'What is your salary expectation?', required: true },
        { id: 'start-date', kind: 'textarea', label: 'When would be your next possible starting date?', required: true },
        { id: 'residence', kind: 'select', label: 'Country/Region of Residence:*', required: true },
        { id: 'criminal-record', kind: 'radio', label: 'Could you provide a clean criminal register record?', required: true },
        { id: 'german', kind: 'radio', label: 'Do you speak German?', required: true },
      ],
    };

    expect(needsPortalOptionRead(snapshot)).toBe(true);
    expect(needsPortalOptionRead({
      ...snapshot,
      fields: snapshot.fields.map((field) => field.selectLike ? { ...field, options: [{ label: 'Website' }] } : field),
    })).toBe(true);
    expect(needsPortalOptionRead({ ...snapshot, fields: snapshot.fields.filter((field) => !field.selectLike) })).toBe(true);

    const nativeSelect = {
      id: 'native-permit',
      kind: 'select',
      selectLike: false,
      nativeSelectId: 's',
      label: 'Do you hold a valid work permit for Switzerland?',
      required: true,
      options: [],
    };
    expect(needsPortalOptionRead({ fields: [nativeSelect] })).toBe(true);
    expect(needsPortalOptionRead({ fields: [{ ...nativeSelect, options: ['yes'] }] })).toBe(false);
    const restoredRequirements = portalRequirementsFromMissingRequired(
      [{ ...nativeSelect, options: ['yes'] }],
      [],
      { candidate: { identity: {}, profile: {}, answers: {} }, candidateLocale: 'en' },
    );
    expect(restoredRequirements.unreadableFields || []).toEqual([]);

    const lazyCombobox = {
      id: 'lazy-combobox',
      kind: 'combobox',
      selectLike: false,
      nativeSelectId: '',
      label: 'Current permit status',
      required: true,
      options: [],
    };
    expect(needsPortalOptionRead({ fields: [lazyCombobox] })).toBe(true);
    expect(needsPortalOptionRead({ fields: [{ ...lazyCombobox, options: ['yes'] }] })).toBe(false);
    const restoredComboboxRequirements = portalRequirementsFromMissingRequired(
      [{ ...lazyCombobox, options: ['yes'] }],
      [{ fieldId: lazyCombobox.id, question: lazyCombobox.label, type: 'choice', options: [] }],
    );
    expect(restoredComboboxRequirements.unreadableFields || []).toEqual([]);

    const placeholderOnly = { id: 'placeholder-only', kind: 'select', options: [{ label: 'Choose', placeholder: true }] };
    const disabledOnly = { id: 'disabled-only', kind: 'listbox', options: [{ label: 'Unavailable', disabled: true }] };
    expect(needsPortalOptionRead({ fields: [placeholderOnly] })).toBe(true);
    expect(needsPortalOptionRead({ fields: [disabledOnly] })).toBe(true);
    const restoredPlaceholderRequirements = portalRequirementsFromMissingRequired(
      [{ ...placeholderOnly, label: 'Permit', options: [{ label: 'Yes', value: 'yes' }] }],
      [{ fieldId: placeholderOnly.id, question: 'Permit', type: 'choice', options: [] }],
    );
    expect(restoredPlaceholderRequirements.unreadableFields || []).toEqual([]);
  });

  it('chooses the canonical French label when a native nationality select has equivalent options', async () => {
    let selected = '';
    const control = {
      selectOption: vi.fn(async ({ label }: { label: string }) => { selected = label; }),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const frame = { locator: vi.fn(() => ({ first: () => control })) };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'select',
      label: '* Nationalité',
      options: [{ label: 'Italie' }, { label: 'italienne' }],
    }], [{ fieldId: 'nationality', action: 'select', value: 'italiana' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'nationality', ok: true }]);
    expect(control.selectOption).toHaveBeenCalledWith({ label: 'italienne' }, { timeout: 6000 });
  });

  it('chooses a localized residence country option from the deterministic country answer', async () => {
    let selected = '';
    const control = {
      selectOption: vi.fn(async ({ label }: { label: string }) => { selected = label; }),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const frame = { locator: vi.fn(() => ({ first: () => control })) };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{
      id: 'residence-country',
      kind: 'select',
      label: 'Country of residence',
      options: [{ label: 'Italy' }, { label: 'Switzerland' }],
    }], [{ fieldId: 'residence-country', action: 'select', value: 'Italia' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'residence-country', ok: true }]);
    expect(control.selectOption).toHaveBeenCalledWith({ label: 'Italy' }, { timeout: 6000 });
  });

  it('chooses a localized residence country option from a Workday listbox', async () => {
    let selected = '';
    const optionClick = vi.fn(async () => { selected = 'Switzerland'; });
    const control = {
      click: vi.fn(async () => {}),
      press: vi.fn(async () => {}),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const options = { allInnerTexts: vi.fn(async () => ['Switzerland', 'Italy']) };
    const frame = {
      locator: vi.fn((selector: string) => selector.includes('[role="option"]') ? options : { first: () => control }),
      getByRole: vi.fn((_role: string, query: { name: string }) => ({ first: () => ({ click: optionClick, query }) })),
    };
    const page = { frames: () => [frame], mainFrame: () => frame, waitForTimeout: vi.fn(async () => {}) };
    const result = await applyActions(page as any, [{
      id: 'residence-country', kind: 'listbox', label: 'Country of residence',
    }], [{ fieldId: 'residence-country', action: 'select', value: 'Svizzera' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'residence-country', ok: true }]);
    expect(optionClick).toHaveBeenCalledOnce();
    expect((frame.getByRole as any).mock.calls[0][1]).toEqual({ name: 'Switzerland', exact: true });
  });

  it('does not confirm a search value from the parent frame when an iframe reuses the same control id', async () => {
    const pageUrl = 'https://workday.localhost/form';
    const originalDateNow = Date.now;
    let clock = originalDateNow();
    Date.now = () => clock;
    const makeFrame = (shown: string, { initialInput = '', onTarget = false } = {}) => {
      let input = initialInput;
      let expanded = 'true';
      const field = { id: 'shared-search', kind: 'text', inputType: 'text', label: 'Phone country code', value: shown, search: true, options: [] };
      const snapshot = { url: pageUrl, title: '', fields: [field], buttons: [], links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '' };
      const control = {
        fill: vi.fn(async (value: string) => { if (onTarget) input = value; }),
        inputValue: vi.fn(async () => input),
        getAttribute: vi.fn(async (name: string) => name === 'aria-expanded' ? expanded : null),
        click: vi.fn(async () => {}),
        press: vi.fn(async () => { expanded = 'false'; }),
        pressSequentially: vi.fn(async () => {}),
      };
      return {
        url: () => pageUrl,
        evaluate: async () => snapshot,
        locator: (selector: string) => selector.includes('[role="option"]')
          ? { allInnerTexts: async () => [], nth: () => ({ click: async () => {} }) }
          : { first: () => control },
        control,
      };
    };
    // The parent has an old committed match; the application iframe still
    // shows a different option. Only the target frame may confirm the answer.
    const parentFrame = makeFrame('Switzerland (+41)', { initialInput: '+41' });
    const applicationFrame = makeFrame('Italy (+39)', { initialInput: '+4', onTarget: true });
    const page = {
      url: () => pageUrl,
      title: async () => '',
      frames: () => [parentFrame, applicationFrame],
      mainFrame: () => parentFrame,
      waitForTimeout: vi.fn(async (ms: number) => { clock += ms; }),
    };

    try {
      const result = await applyActions(page as any, [{
        id: 'shared-search', kind: 'text', inputType: 'text', label: 'Phone country code', frame: 1, search: true, value: '',
      }], [{ fieldId: 'shared-search', action: 'fill', value: '+41' }], {}, { pause: async () => {} });

      expect(result).toEqual([{ fieldId: 'shared-search', ok: false, error: 'suggestion_not_chosen' }]);
    } finally {
      Date.now = originalDateNow;
    }
  });

  it('passes split-phone metadata to the text boundary while keeping single inputs international', async () => {
    let entered = '';
    const control = {
      fill: vi.fn(async (value: string) => { entered = value; }),
      inputValue: vi.fn(async () => entered),
    };
    const options = { allInnerTexts: vi.fn(async () => []) };
    const frame = { locator: vi.fn((selector: string) => selector.includes('[role="option"]') ? options : { first: () => control }) };
    const page = { frames: () => [frame], mainFrame: () => frame, waitForTimeout: vi.fn(async () => {}) };
    const phoneCountry = { id: 'phone-country', kind: 'select', label: 'Land', context: 'Phone · Mobile', form: 0, section: 'Contact', options: [] };
    const phone = { id: 'phone', kind: 'text', inputType: 'tel', label: 'Phone', context: 'Phone · Mobile', form: 0, section: 'Contact', options: [] };
    const split = await applyActions(page as any, [phoneCountry, phone], [{ fieldId: 'phone', action: 'fill', value: '+39 324 0753275' }], {}, { pause: async () => {} });
    expect(split).toEqual([{ fieldId: 'phone', ok: true }]);
    expect(entered).toBe('324 0753275');

    entered = '';
    const single = await applyActions(page as any, [phone], [{ fieldId: 'phone', action: 'fill', value: '+39 324 0753275' }], {}, { pause: async () => {} });
    expect(single).toEqual([{ fieldId: 'phone', ok: true }]);
    expect(entered).toBe('+39 324 0753275');
  });

  it('waits for a search suggestion to replace the raw phone-code query', async () => {
    let shown = '';
    let raw = '';
    let expanded = 'false';
    const option = {
      click: vi.fn(async () => { shown = 'Switzerland (+41)'; raw = ''; expanded = 'false'; }),
    };
    const options = {
      allInnerTexts: vi.fn(async () => ['Switzerland (+41)', 'Italy (+39)']),
      nth: vi.fn(() => option),
    };
    const control = {
      fill: vi.fn(async (value: string) => { raw = value; shown = value; expanded = 'true'; }),
      inputValue: vi.fn(async () => raw),
      press: vi.fn(async () => { expanded = 'true'; }),
      getAttribute: vi.fn(async (name: string) => name === 'aria-expanded' ? expanded : null),
    };
    const frame = {
      url: () => 'https://workday.localhost/form',
      evaluate: vi.fn(async () => ({ url: 'https://workday.localhost/form', pageMarker: '', fields: [{ id: 'phone-code', kind: 'text', inputType: 'text', label: 'Country Phone Code*', value: shown, search: true }], buttons: [], links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [] })),
      locator: vi.fn((selector: string) => selector.includes('[role="option"]') ? options : { first: () => control }),
    };
    const page = { url: () => 'https://workday.localhost/form', frames: () => [frame], mainFrame: () => frame, waitForTimeout: vi.fn(async () => {}) };
    const result = await applyActions(page as any, [{ id: 'phone-code', kind: 'text', inputType: 'text', label: 'Country Phone Code*', search: true, value: '' }], [
      { fieldId: 'phone-code', action: 'fill', value: '+41' },
    ], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'phone-code', ok: true }]);
    expect(option.click).toHaveBeenCalledOnce();
    expect(shown).toBe('Switzerland (+41)');
    expect(raw).toBe('');
  });

  it('matches a custom picklist label by normalized exact text', async () => {
    let selected = '';
    const option = (label: string) => ({
      waitFor: vi.fn(async () => {}),
      click: vi.fn(async () => { selected = label; }),
    });
    const options = {
      allInnerTexts: vi.fn(async () => ['G Permit', 'Online Job Board']),
      nth: vi.fn((index: number) => option(['G Permit', 'Online Job Board'][index])),
    };
    const control = {
      click: vi.fn(),
      pressSequentially: vi.fn(),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const frame = {
      locator: vi.fn((selector: string) => selector.includes(':visible') ? options : { first: () => control }),
      getByRole: vi.fn((_role: string, roleOptions?: { name?: string; exact?: boolean }) => ({
        first: () => ({ waitFor: vi.fn(async () => { throw new Error(`missing ${roleOptions?.name || ''}`); }) }),
      })),
    };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{ id: 'permit', kind: 'combobox', label: 'Do you hold a valid work permit for Switzerland?', selectLike: false }], [
      { fieldId: 'permit', action: 'select', value: 'g permit' },
    ], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'permit', ok: true }]);
    expect(selected).toBe('G Permit');
  });

  it('fails closed when a normalized fallback label is ambiguous', async () => {
    expect(uniqueNormalizedOptionIndex(['Côte d’Ivoire', 'Cote d’Ivoire'], 'Cote d’Ivoire')).toBe(-1);

    let selected = '';
    const labels = ['française', 'francaise'];
    const fallbackOptions = {
      allInnerTexts: vi.fn(async () => labels),
      nth: vi.fn((index: number) => ({
        waitFor: vi.fn(async () => {}),
        click: vi.fn(async () => { selected = labels[index]; }),
      })),
    };
    const control = {
      click: vi.fn(async () => {}),
      press: vi.fn(async () => {}),
      pressSequentially: vi.fn(async () => {}),
      evaluate: vi.fn(async () => Boolean(selected)),
    };
    const missingOption = {
      first: () => ({ waitFor: vi.fn(async () => { throw new Error('not found'); }) }),
    };
    const frame = {
      locator: vi.fn((selector: string) => selector.includes('data-aa-id')
        ? { first: () => control }
        : fallbackOptions),
      getByRole: vi.fn((_role: string, options?: { name?: string; exact?: boolean }) => options?.name
        ? missingOption
        : fallbackOptions),
    };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'combobox',
      label: '* Nationalité',
      selectLike: false,
    }], [{ fieldId: 'nationality', action: 'select', value: 'francese' }], {}, { pause: async () => {} });

    // Every option_* failure reports the field's own option list (this one has none read) next to the error.
    expect(result).toEqual([{
      fieldId: 'nationality',
      ok: false,
      error: 'option_not_found',
      optionDiagnostics: { label: '* Nationalité', kind: 'combobox', optionCount: 0, offered: [] },
    }]);
    expect(fallbackOptions.nth).not.toHaveBeenCalled();
    expect(selected).toBe('');
  });

  it('reports a checkbox that did not commit instead of treating the click as done', async () => {
    const control = {
      setChecked: vi.fn(async () => {}),
      isChecked: vi.fn(async () => false),
    };
    const frame = { locator: vi.fn(() => ({ first: () => control })) };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{ id: 'privacy', kind: 'checkbox', label: 'Privacy', required: true }], [{ fieldId: 'privacy', action: 'check', value: '' }], {}, { pause: async () => {} });
    expect(result).toEqual([expect.objectContaining({ fieldId: 'privacy', ok: false, error: 'choice_not_registered' })]);
  });

  it('clicks the visible label when a custom Workday consent input is visually hidden', async () => {
    let checked = false;
    let labelClicks = 0;
    const control: any = {
      setChecked: vi.fn(async (_wanted: boolean, options: { force?: boolean } = {}) => {
        if (!options.force) throw new Error('input is not visible');
        checked = true;
      }),
      isChecked: vi.fn(async () => checked),
      evaluate: vi.fn(async (run: (element: unknown) => unknown) => {
        const source = String(run);
        if (source.includes('getBoundingClientRect') || source.includes('data-aa-label')) return true;
        return null;
      }),
      locator: vi.fn(() => ({
        first: () => ({
          click: vi.fn(async () => { labelClicks += 1; checked = true; }),
          evaluate: vi.fn(async () => null),
        }),
      })),
    };
    const frame = { locator: vi.fn(() => ({ first: () => control })) };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{
      id: 'terms', kind: 'checkbox', inputType: 'checkbox', label: "J'ai lu et j'accepte les conditions générales", required: false,
    }], [{ fieldId: 'terms', action: 'check', value: '' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'terms', ok: true }]);
    expect(labelClicks).toBe(1);
    expect(control.setChecked).not.toHaveBeenCalled();
  });

  it('falls back to the native radio check when a custom label click does not commit', async () => {
    let checked = false;
    let labelClicks = 0;
    const label = {
      click: vi.fn(async () => { labelClicks += 1; }),
      evaluate: vi.fn(async () => null),
    };
    const control: any = {
      count: vi.fn(async () => 1),
      setChecked: vi.fn(async (_wanted: boolean, options: { force?: boolean } = {}) => {
        if (!options.force) throw new Error('input is not visible');
        checked = true;
      }),
      isChecked: vi.fn(async () => checked),
      evaluate: vi.fn(async (run: (element: unknown) => unknown) => {
        const source = String(run);
        return source.includes('getBoundingClientRect') || source.includes('data-aa-label');
      }),
      locator: vi.fn(() => ({ first: () => label })),
    };
    const frame = { locator: vi.fn(() => ({ first: () => control })) };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{
      id: 'workday-radio', kind: 'radio', inputType: 'radio', label: 'No', required: true,
      options: [{ label: 'No', value: 'no' }],
    }], [{ fieldId: 'workday-radio', action: 'select', value: 'No' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'workday-radio', ok: true }]);
    expect(labelClicks).toBe(1);
    expect(control.setChecked).toHaveBeenCalledWith(true, { force: true, timeout: 6000 });
    expect(checked).toBe(true);
  });

  it('resolves a localized nationality in a generic combobox when the raw label is absent', async () => {
    let selected = '';
    const localizedOption = {
      waitFor: vi.fn(async () => {}),
      click: vi.fn(async () => { selected = 'italienne'; }),
    };
    const rawOption = { first: () => ({ waitFor: vi.fn(async () => { throw new Error('not found'); }) }) };
    const control = {
      click: vi.fn(),
      pressSequentially: vi.fn(),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected === data.wanted),
    };
    const frame = {
      locator: vi.fn(() => ({ first: () => control })),
      getByRole: vi.fn((_role: string, options?: { name?: string; exact?: boolean }) => options?.name === 'italiana'
        ? rawOption
        : options?.name === 'italienne'
          ? { first: () => localizedOption }
          : { allInnerTexts: vi.fn(async () => ['Italie', 'italienne']) }),
    };
    const page = { frames: () => [frame], mainFrame: () => frame };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'combobox',
      label: '* Nationalité',
      selectLike: false,
    }], [{ fieldId: 'nationality', action: 'select', value: 'italiana' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'nationality', ok: true }]);
    expect(localizedOption.click).toHaveBeenCalledWith({ timeout: 6000 });
  });

  it('retries a generic nationality combobox with the form-language prefix', async () => {
    let typed = '';
    let selected = '';
    const localizedOption = {
      waitFor: vi.fn(async () => {}),
      click: vi.fn(async () => { selected = 'Italien'; }),
    };
    const rawOption = { first: () => ({ waitFor: vi.fn(async () => { throw new Error('not found'); }) }) };
    const control = {
      click: vi.fn(),
      press: vi.fn(async () => {}),
      pressSequentially: vi.fn(async (value: string) => { typed = value; }),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const frame = {
      locator: vi.fn(() => ({ first: () => control })),
      getByRole: vi.fn((_role: string, options?: { name?: string; exact?: boolean }) => options?.name === 'italiana'
        ? rawOption
        : options?.name === 'Italien'
          ? { first: () => localizedOption }
          : { allInnerTexts: vi.fn(async () => typed === 'ital' ? ['Italien'] : []) }),
    };
    const page = { frames: () => [frame], mainFrame: () => frame, waitForTimeout: vi.fn(async () => {}) };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'combobox',
      label: '* Nationalité',
      selectLike: false,
    }], [{ fieldId: 'nationality', action: 'select', value: 'italiana' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'nationality', ok: true }]);
    expect(control.pressSequentially).toHaveBeenNthCalledWith(2, 'ital', expect.objectContaining({ timeout: 6000 }));
    expect(localizedOption.click).toHaveBeenCalledWith({ timeout: 6000 });
  });

  it('keeps the original DOM index when a SuccessFactors picklist has a blank option', async () => {
    let selected = '';
    const clicked: number[] = [];
    const control = {
      click: vi.fn(),
      press: vi.fn(),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const options = {
      first: () => ({ waitFor: vi.fn(async () => {}) }),
      allInnerTexts: vi.fn(async () => ['', 'italienne']),
      nth: (index: number) => ({ click: vi.fn(async () => { clicked.push(index); selected = 'italienne'; }) }),
    };
    const list = { getByRole: vi.fn(() => options) };
    const frame = {
      locator: vi.fn((selector: string) => selector.includes('data-aa-id') ? { first: () => control } : list),
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: vi.fn(async () => {}),
    };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'combobox',
      label: '* Nationalité',
      selectLike: true,
      ownedList: 'nationality_list',
    }], [{ fieldId: 'nationality', action: 'select', value: 'italiana' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'nationality', ok: true }]);
    expect(clicked).toEqual([1]);
  });

  it('filters a SuccessFactors nationality list when the first page lacks the localized label', async () => {
    let typed = '';
    let selected = '';
    const clicked: number[] = [];
    const control = {
      click: vi.fn(),
      press: vi.fn().mockResolvedValue(undefined),
      pressSequentially: vi.fn(async (value: string) => { typed = value; }),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const options = {
      first: () => ({ waitFor: vi.fn(async () => {}) }),
      allInnerTexts: vi.fn(async () => typed ? ['', 'italienne'] : ['', 'allemande']),
      nth: (index: number) => ({ click: vi.fn(async () => { clicked.push(index); selected = 'italienne'; }) }),
    };
    const list = { getByRole: vi.fn(() => options) };
    const frame = {
      locator: vi.fn((selector: string) => selector.includes('data-aa-id') ? { first: () => control } : list),
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: vi.fn(async () => {}),
    };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'combobox',
      label: '* Nationalité',
      selectLike: true,
      ownedList: 'nationality_list',
    }], [{ fieldId: 'nationality', action: 'select', value: 'italiana' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'nationality', ok: true }]);
    expect(typed).toBe('ital');
    expect(clicked).toEqual([1]);
  });

  it('types the nationality prefix when the SuccessFactors list starts empty', async () => {
    let typed = '';
    let selected = '';
    const clicked: number[] = [];
    const control = {
      click: vi.fn(),
      press: vi.fn().mockResolvedValue(undefined),
      pressSequentially: vi.fn(async (value: string) => { typed = value; }),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const options = {
      first: () => ({ waitFor: vi.fn(async () => { if (!typed) throw new Error('list_empty_until_search'); }) }),
      allInnerTexts: vi.fn(async () => typed === 'ital' ? ['', 'Italien'] : []),
      nth: (index: number) => ({ click: vi.fn(async () => { clicked.push(index); selected = 'Italien'; }) }),
    };
    const list = { getByRole: vi.fn(() => options) };
    const frame = {
      locator: vi.fn((selector: string) => selector.includes('data-aa-id') ? { first: () => control } : list),
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: vi.fn(async () => {}),
    };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'combobox',
      label: '* Nationalité',
      selectLike: true,
      ownedList: 'nationality_list',
    }], [{ fieldId: 'nationality', action: 'select', value: 'italiana' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'nationality', ok: true }]);
    expect(typed).toBe('ital');
    expect(clicked).toEqual([1]);
  });

  it('uses the canonical localized catalogue label and waits for an async filtered page', async () => {
    let typed = '';
    let filteredReads = 0;
    let selected = '';
    const clicked: number[] = [];
    const control = {
      click: vi.fn(),
      press: vi.fn().mockResolvedValue(undefined),
      pressSequentially: vi.fn(async (value: string) => { typed = value; }),
      evaluate: vi.fn(async (_read: unknown, data: { wanted: string }) => selected.toLowerCase() === data.wanted),
    };
    const options = {
      first: () => ({ waitFor: vi.fn(async () => {}) }),
      allInnerTexts: vi.fn(async () => {
        if (!typed) return ['autrichienne'];
        filteredReads += 1;
        return filteredReads < 3 ? ['autrichienne'] : ['', 'allemande'];
      }),
      nth: (index: number) => ({ click: vi.fn(async () => { clicked.push(index); selected = 'allemande'; }) }),
    };
    const list = { getByRole: vi.fn(() => options) };
    const frame = {
      locator: vi.fn((selector: string) => selector.includes('data-aa-id') ? { first: () => control } : list),
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: vi.fn(async () => {}),
    };
    const result = await applyActions(page as any, [{
      id: 'nationality',
      kind: 'combobox',
      label: '* Nationalité',
      selectLike: true,
      ownedList: 'nationality_list',
    }], [{ fieldId: 'nationality', action: 'select', value: 'tedesca' }], {}, { pause: async () => {} });

    expect(result).toEqual([{ fieldId: 'nationality', ok: true }]);
    expect(typed).toBe('alle');
    expect(filteredReads).toBeGreaterThanOrEqual(3);
    expect(clicked).toEqual([1]);
  });

  it('drops invented sensitive answers and turns the required ones into questions', () => {
    const guarded = guardPlan({
      actions: [
        { fieldId: 'f1', action: 'fill', value: 'Luca', document: 'none', source: 'identity' },
        { fieldId: 'f2', action: 'select', value: 'G', document: 'none', source: 'rule' },
        { fieldId: 'f3', action: 'fill', value: 'CHF 90k', document: 'none', source: 'rule' },
        { fieldId: 'f4', action: 'select', value: 'Germany', document: 'none', source: 'profile' },
        { fieldId: 'f5', action: 'upload', value: '', document: 'cv', source: 'documents' },
        { fieldId: 'ghost', action: 'fill', value: 'x', document: 'none', source: 'identity' },
      ],
      missingRequired: [],
    }, fields);
    expect(guarded.actions.map((action) => action.fieldId)).toEqual(['f1', 'f5']);
    // The country the plan got wrong is not left blank either: it is asked too.
    expect(guarded.missingRequired).toEqual([
      expect.objectContaining({ fieldId: 'f2', type: 'choice', options: ['G', 'B'] }),
      expect.objectContaining({ fieldId: 'f4', question: 'Country', type: 'choice', options: ['Switzerland', 'Italy'] }),
    ]);
  });

  it('keeps sensitive answers that come from the candidate', () => {
    const guarded = guardPlan({ actions: [{ fieldId: 'f2', action: 'select', value: 'G', document: 'none', source: 'answers' }], missingRequired: [] }, fields);
    expect(guarded.actions).toHaveLength(1);
    // Only the required fields this partial plan leaves out are asked.
    expect(guarded.missingRequired.map((item) => item.fieldId)).toEqual(['f1', 'f4', 'f5']);
  });

  it('lets a required demographic question be declined, and checks values against the candidate data', () => {
    const gender = { id: 'g1', kind: 'select', label: 'Geschlecht* (erforderlich)', required: true, options: [{ label: 'Männlich' }, { label: 'Weiblich' }, { label: 'Keine Angabe' }] };
    const declined = guardPlan({ actions: [{ fieldId: 'g1', action: 'select', value: 'Keine Angabe', document: 'none', source: 'rule' }], missingRequired: [] }, [gender]);
    expect(declined).toEqual({ actions: [expect.objectContaining({ value: 'Keine Angabe' })], missingRequired: [] });
    // "profile" claimed as the source, but the value is nowhere in the candidate's data.
    const invented = guardPlan(
      { actions: [{ fieldId: 'g1', action: 'select', value: 'Weiblich', document: 'none', source: 'profile' }], missingRequired: [] },
      [gender],
      { answers: {}, profile: { headline: 'Infermiera' }, portalQuestionsAnswered: [] },
    );
    expect(invented.actions).toEqual([]);
    expect(invented.missingRequired).toEqual([expect.objectContaining({ fieldId: 'g1', question: 'Geschlecht', options: ['Männlich', 'Weiblich', 'Keine Angabe'] })]);
    expect(questionFromLabel('Do you have a working permit?*')).toBe('Do you have a working permit?');
  });

  // Giro di prova 2026-10-01: JOIN asks "Che sesso sei?" with an "N/A" option.
  it('reads "sesso" as a demographic question that only "N/A" may answer by rule', () => {
    const sex = { id: 's1', kind: 'select', label: 'Che sesso sei?', required: true, options: [{ label: 'Maschio' }, { label: 'Femmina' }, { label: 'N/A' }] };
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const declined = guardPlan({ actions: [{ fieldId: 's1', action: 'select', value: 'N/A', document: 'none', source: 'rule' }], missingRequired: [] }, [sex], candidate);
    expect(declined.actions).toHaveLength(1);
    const guessed = guardPlan({ actions: [{ fieldId: 's1', action: 'select', value: 'Maschio', document: 'none', source: 'rule' }], missingRequired: [] }, [sex], candidate);
    expect(guessed.actions).toEqual([]);
    expect(guessed.missingRequired.map((item: any) => item.fieldId)).toEqual(['s1']);
  });

  it('never takes an empty answer as the candidate’s: a required field stays a question', () => {
    const fields = [
      { id: 'f1', kind: 'text', label: 'Nationality', required: true },
      { id: 'f2', kind: 'text', label: 'Stadt', required: true },
      { id: 'f3', kind: 'text', label: 'Zweiter Vorname', required: false },
    ];
    const candidate = { answers: {}, profile: { nationality: '', city: '' }, portalQuestionsAnswered: [] };
    const plan = {
      actions: [
        { fieldId: 'f1', action: 'fill', source: 'profile', value: '' },
        { fieldId: 'f2', action: 'fill', source: 'profile', value: '  ' },
        { fieldId: 'f3', action: 'fill', source: 'rule', value: '' },
      ],
      missingRequired: [],
    };
    const guarded = guardPlan(plan, fields, candidate);
    expect(guarded.actions).toEqual([]);
    expect(guarded.missingRequired.map((item: any) => item.fieldId)).toEqual(['f1', 'f2']);
    expect(guarded.missingRequired[0]).toMatchObject({ question: 'Nationality', type: 'text' });
  });

  it('turns a required field the plan skips or omits into a question, unless the page already holds a value', () => {
    const fields = [
      { id: 'f1', kind: 'text', label: 'Nationality', required: true, value: '' },
      { id: 'f2', kind: 'text', label: 'Telefon', required: true, value: '' },
      { id: 'f3', kind: 'text', label: 'E-Mail', required: true, value: 'c-abcdefghjk@candidature.frontaliereticino.ch' },
      { id: 'f4', kind: 'listbox', label: 'Land', required: true, value: 'Select One' },
      { id: 'f5', kind: 'select', label: 'Anrede', required: true, value: '-1', options: [{ value: '-1', label: 'Bitte wählen' }, { value: 'f', label: 'Frau' }] },
      { id: 'f6', kind: 'checkbox', label: 'Datenschutz', required: true, checked: false },
      { id: 'f7', kind: 'text', label: 'Zweiter Vorname', required: false, value: '' },
    ];
    const plan = {
      actions: [
        { fieldId: 'f1', action: 'skip', source: 'rule', value: '' },
        { fieldId: 'f3', action: 'skip', source: 'rule', value: '' },
        { fieldId: 'f4', action: 'skip', source: 'rule', value: '' },
        { fieldId: 'f6', action: 'check', source: 'consent', value: '' },
      ],
      missingRequired: [],
    };
    const guarded = guardPlan(plan, fields, { answers: {}, profile: {}, portalQuestionsAnswered: [] });
    expect(guarded.missingRequired.map((item: any) => item.fieldId)).toEqual(['f1', 'f2', 'f4', 'f5']);
    expect(guarded.actions).toEqual([
      { fieldId: 'f3', action: 'skip', source: 'rule', value: '' },
      { fieldId: 'f6', action: 'check', value: 'true', document: 'none', source: 'consent', evidence: '' },
    ]);
    // A policy-defaultable privacy notice stays checked despite an opposing plan action; a prompt value stays blank and an optional newsletter may be cleared.
    const projected = guardPlan({
      actions: [
        { fieldId: 'p1', action: 'select', source: 'profile', value: 'Select One' },
        { fieldId: 'p2', action: 'uncheck', source: 'consent', value: '' },
        { fieldId: 'p3', action: 'uncheck', source: 'consent', value: '' },
      ],
      missingRequired: [],
    }, [
      { id: 'p1', kind: 'select', label: 'Country', required: true, value: '', options: [{ value: '', label: 'Select One' }, { value: 'ch', label: 'Switzerland' }] },
      { id: 'p2', kind: 'checkbox', label: 'Datenschutz', required: true, checked: true },
      { id: 'p3', kind: 'checkbox', label: 'Newsletter', required: false, checked: true },
    ], { answers: {}, profile: {}, portalQuestionsAnswered: [] });
    expect(projected.actions).toEqual([{ fieldId: 'p3', action: 'uncheck', source: 'consent', value: '' }]);
    expect(projected.missingRequired.map((item: any) => item.fieldId)).toEqual(['p1']);
    expect(holdsValue({ kind: 'select', value: 'f', options: [{ value: 'f', label: 'Frau' }] })).toBe(true);
    expect(holdsValue({ kind: 'listbox', value: 'Italien' })).toBe(true);
    expect(holdsValue({ kind: 'text', value: '-- Seleziona --' })).toBe(false);
    expect(holdsValue({ kind: 'combobox', value: 'Aucune sélection' })).toBe(false);
    expect(holdsValue({ kind: 'file', value: '' })).toBe(false);
  });

  it('keeps consent provenance for application acknowledgments and policy defaults for review statements', () => {
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const fields = [
      { id: 'c1', kind: 'checkbox', label: 'I agree to the Privacy Policy Statement', required: true, checked: false },
      { id: 'c2', kind: 'checkbox', label: 'Newsletter gemäss Datenschutzerklärung abonnieren', required: true, checked: false },
      { id: 'c3', kind: 'checkbox', label: 'I hold a valid work permit and accept the privacy policy', required: true, checked: false },
      { id: 'c4', kind: 'checkbox', label: 'Datenschutzerklärung gelesen', required: false, checked: false },
      { id: 'c5', kind: 'checkbox', label: 'Ho letto l’informativa privacy e acconsento al trattamento dei dati', required: true, checked: false },
      // Ticino Rexx omits the HTML `required` attribute even though its
      // server rejects the application until this agreement is checked.
      { id: 'c6', kind: 'checkbox', label: 'Accetto la memorizzazione elettronica dei miei dati ai sensi delle disposizioni in materia di protezione dei dati.', required: false, checked: false },
    ];
    // umantis, 2026-10-03: the planner skipped the application privacy box; code must answer it without asking the candidate.
    const guarded = guardPlan({
      actions: [{ fieldId: 'c1', action: 'skip', source: 'rule', value: '' }, { fieldId: 'c5', action: 'uncheck', source: 'rule', value: '' }],
      missingRequired: [{ fieldId: 'c1', question: 'Accetti l’informativa?', why: '', type: 'yes_no', options: [] }],
    }, fields, candidate);
    expect(guarded.actions.filter((action: any) => action.action === 'check').map((action: any) => [action.fieldId, action.source])).toEqual([
      ['c1', 'consent'], ['c4', 'policy_default'], ['c5', 'consent'], ['c6', 'consent'],
    ]);
    // Marketing and a checkbox that also declares a candidate fact remain questions.
    expect(guarded.missingRequired.map((item: any) => item.fieldId).sort()).toEqual(['c2', 'c3']);
    expect(ownConsent(fields[3])).toBe(false);
    expect(ownConsent({ kind: 'text', label: 'Privacy', required: true })).toBe(false);
    expect(ownConsent({ kind: 'checkbox', label: 'I do not accept the privacy policy', required: false, checked: false })).toBe(false);
    expect(ownConsent({ kind: 'checkbox', label: 'I cannot accept the privacy policy', required: false, checked: false })).toBe(false);
    expect(ownConsent({ kind: 'checkbox', label: 'I will not accept the privacy policy', required: false, checked: false })).toBe(false);
    // The choice on what happens to the data afterwards is the planner's, by rule: never kept for other openings.
    expect(planSystemPrompt('it')).toContain('select the option that deletes it');
    expect(ownConsent({ kind: 'checkbox', name: 'agbs_check', label: '', required: false })).toBe(true);
    expect(ownConsent({ kind: 'checkbox', name: 'privacy_marketing', label: '', required: false })).toBe(false);
  });

  it('checks Adecco Quick Apply terms while leaving marketing opt-in and unknown Titolo for the candidate', () => {
    const fields = [
      { id: 'first-name', kind: 'text', inputType: 'text', name: 'firstName', label: 'firstName', required: false, value: '' },
      { id: 'last-name', kind: 'text', inputType: 'text', name: 'lastName', label: 'lastName', required: false, value: '' },
      { id: 'email', kind: 'text', inputType: 'email', name: 'email', label: 'email', required: false, value: '' },
      { id: 'phone-prefix', kind: 'select', name: 'phonePrefix', label: 'phonePrefix', required: false, value: '' },
      { id: 'phone', kind: 'text', inputType: 'tel', name: 'phone', label: 'phone', required: false, value: '' },
      { id: 'language', kind: 'select', name: 'preferredLanguage', label: 'preferredLanguage', required: false, value: '' },
      { id: 'cv', kind: 'file', inputType: 'file', name: 'cv', label: 'cv', required: false },
      { id: 'references', kind: 'file', inputType: 'file', name: 'workReferences', label: 'workReferences', required: false },
      { id: 'certificates', kind: 'file', inputType: 'file', name: 'diplomasAndCertificates', label: 'diplomasAndCertificates', required: false },
      { id: 'marketing', kind: 'checkbox', name: 'marketingConsent', label: 'marketingConsent', required: false, checked: false },
      { id: 'privacy', kind: 'checkbox', label: "*Ho preso visione dell'informativa sulla privacy", required: true, checked: false },
      { id: 'terms', kind: 'checkbox', label: '*Ho letto e accetto i termini e le condizioni generali di contratto', required: true, checked: false },
      { id: 'title', kind: 'radio', name: 'title', label: 'Titolo', required: true, value: '', options: [{ value: 'mr', label: 'Signor' }, { value: 'ms', label: 'Signora' }] },
    ];
    const guarded = guardPlan({ actions: [], missingRequired: [] }, fields, {
      identity: {}, profile: {}, answers: {}, portalQuestionsAnswered: [],
    });

    expect(guarded.actions.map(({ fieldId, action, source }: any) => ({ fieldId, action, source }))).toEqual([
      { fieldId: 'privacy', action: 'check', source: 'consent' },
      { fieldId: 'terms', action: 'check', source: 'consent' },
    ]);
    expect(guarded.missingRequired.map(({ fieldId }: any) => fieldId)).toEqual(['title']);
    expect(ownConsent({ kind: 'checkbox', label: '*Non accetto i termini e le condizioni generali di contratto', required: true })).toBe(false);
    expect(ownConsent({ kind: 'checkbox', label: '*Ho letto e accetto i termini e le condizioni generali di contratto e dichiaro di avere un permesso di lavoro', required: true })).toBe(false);
  });

  it('requires explicit language context before treating a CEFR token in consent metadata as a fact', () => {
    const privacyConsent = { kind: 'checkbox', label: 'I agree to the Privacy Policy Statement', required: true };
    expect(ownConsent({ ...privacyConsent, id: 'c1' })).toBe(true);
    expect(ownConsent({ ...privacyConsent, id: 'c1', label: 'I agree to the English language Privacy Policy Statement' })).toBe(true);
    expect(ownConsent({ ...privacyConsent, id: 'language_level_c1' })).toBe(false);
    expect(ownConsent({ ...privacyConsent, id: 'german-c1' })).toBe(false);
    expect(ownConsent({ ...privacyConsent, label: 'I agree to the Privacy Policy Statement and Arabic C1' })).toBe(false);
  });

  it('never sends an ongoing or partial CV period to a calendar field', () => {
    const dateField = { id: 'past-end', kind: 'text', label: 'al (GG.MM.AAAA)', required: true };
    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: { experience: [{ start: '2015', end: 'ad oggi' }] },
    });
    expect(candidate.profile.experience[0].end).toBe('ad oggi');
    const invalid = guardPlan({ actions: [{ fieldId: 'past-end', action: 'fill', value: 'ad oggi', source: 'profile' }], missingRequired: [] }, [dateField], candidate);
    expect(invalid.actions).toEqual([]);
    expect(invalid.missingRequired.map((item: any) => item.fieldId)).toEqual(['past-end']);
    const corrected = guardPlan({ actions: [{ fieldId: 'past-end', action: 'fill', value: '2024-08-31', source: 'profile' }], missingRequired: [] }, [dateField], candidate);
    expect(corrected.actions[0]).toMatchObject({ fieldId: 'past-end', value: '31.08.2024' });
    expect(corrected.missingRequired).toEqual([]);
  });

  it('preserves the advertised date separator and ignores section-only date labels', () => {
    expect(normalizeDateAnswer({ kind: 'text', datePattern: 'dd/mm/yyyy' }, '15/03/2020')).toBe('15/03/2020');
    expect(normalizeDateAnswer({ kind: 'text', datePattern: 'mm-dd-yyyy' }, '15/03/2020')).toBe('03-15-2020');
    expect(isDateField({ kind: 'text', label: 'First name', context: 'First name · Date of birth' })).toBe(false);
    expect(isDateField({ kind: 'text', label: 'Data source' })).toBe(false);
    expect(isDateField({ kind: 'text', label: 'Data' })).toBe(true);
  });

  it('fails closed when a legacy consent check is reported as a rule action', () => {
    expect(failedConsentRequiresHandoff(
      { ok: false, error: 'choice_not_registered' },
      { action: 'check', source: 'rule' },
      { kind: 'checkbox', name: 'agbs_check', label: '', required: false },
    )).toBe(true);
    expect(failedConsentRequiresHandoff(
      { ok: false, error: 'choice_not_registered' },
      { action: 'check', source: 'rule' },
      { kind: 'checkbox', name: 'privacy_marketing', label: '', required: false },
    )).toBe(false);
  });

  it('maps an explicitly ongoing CV experience to the current employment option', () => {
    const field = {
      id: 'employment',
      kind: 'select',
      label: 'Situazione lavorativa attuale *',
      required: true,
      options: [{ label: 'Disoccupato' }, { label: 'Occupato' }],
    };
    const candidate = { answers: {}, profile: { experience: [{ role: 'Impiegata', employer: 'Comune', end: 'ad oggi' }] }, portalQuestionsAnswered: [] };
    expect(currentEmploymentOption(field, candidate)).toEqual({ label: 'Occupato' });
    expect(currentEmploymentOption({ ...field, label: 'Situazione occupazionale' }, candidate)).toEqual({ label: 'Occupato' });
    expect(guardPlan({ actions: [], missingRequired: [{ fieldId: 'employment', question: 'Situazione lavorativa attuale', why: '', type: 'choice', options: ['Disoccupato', 'Occupato'] }] }, [field], candidate)).toEqual({
      actions: [{ fieldId: 'employment', action: 'select', value: 'Occupato', document: 'none', source: 'profile', evidence: '' }],
      missingRequired: [],
    });
    // A past or undated last job does not justify choosing "employed".
    const ended = { answers: {}, profile: { experience: [{ role: 'Impiegata', employer: 'Comune', end: '31/12/2024' }] }, portalQuestionsAnswered: [] };
    expect(currentEmploymentOption(field, ended)).toBeNull();
    expect(guardPlan({ actions: [], missingRequired: [] }, [field], ended).missingRequired.map((item: any) => item.fieldId)).toEqual(['employment']);
  });

  it('answers a target-employer employee field only when the employer is known and absent', () => {
    const field = {
      id: 'target-employer',
      kind: 'select',
      label: 'Ich bin bereits Mitarbeiter/in',
      required: true,
      options: [{ label: 'Bitte wählen' }, { label: 'Nein' }, { label: 'Ja' }],
    };
    const otherEmployer = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: { experience: [{ employer: 'Andere GmbH' }] },
      job: { company: 'Planzer' },
    });
    expect(targetEmployerNoOption(field, otherEmployer)).toEqual({ label: 'Nein' });
    expect(guardPlan({ actions: [], missingRequired: [{ fieldId: field.id, question: field.label, why: '', type: 'choice', options: ['Bitte wählen', 'Nein', 'Ja'] }] }, [field], otherEmployer)).toMatchObject({
      actions: [{ fieldId: field.id, action: 'select', value: 'Nein', source: 'rule' }],
      missingRequired: [],
    });
    const targetEmployer = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: { experience: [{ employer: 'Planzer Transport AG' }] },
      job: { company: 'Planzer' },
    });
    expect(targetEmployerNoOption(field, targetEmployer)).toBeNull();
    expect(targetEmployerNoOption(field, candidateForForm({ identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' } }))).toBeNull();
    const explicitAnswer = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: { experience: [{ employer: 'Andere GmbH' }] },
      answers: { [field.id]: 'Ja' },
      portalQuestions: [{ id: field.id, question: field.label, required: true, source: 'portal', type: 'choice', options: ['Nein', 'Ja'] }],
      job: { company: 'Planzer' },
    });
    expect(targetEmployerNoOption(field, explicitAnswer)).toBeNull();
    expect(autoAnswersForPortalQuestions({
      questions: [{ id: field.id, source: 'portal', question: field.label, required: true, type: 'choice', options: field.options.map((option) => option.label) }],
      candidate: otherEmployer,
      answers: {},
    })).toEqual({ [field.id]: 'Nein' });
    const genericQuestion = { ...field, id: 'target-employer-generic', label: 'Do you work / have you worked for us?' };
    expect(targetEmployerNoOption(genericQuestion, otherEmployer)).toEqual({ label: 'Nein' });
    expect(targetEmployerNoOption({ ...genericQuestion, label: 'Are you already employed?' }, otherEmployer)).toBeNull();
    expect(targetEmployerNoOption({ ...genericQuestion, label: 'Sind Sie bereits Mitarbeiter/in?' }, otherEmployer)).toBeNull();
    expect(targetEmployerNoOption({ ...genericQuestion, label: 'Ich bin bereits Mitarbeiter/in' }, otherEmployer)).toEqual({ label: 'Nein' });
    const ambiguousEmployer = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: { employers: ['Acme Consulting'] },
      job: { company: 'Acme' },
    });
    expect(targetEmployerNoOption(genericQuestion, ambiguousEmployer)).toBeNull();
    const shortEmployer = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: { employers: ['HP SA'] },
      job: { company: 'HP SA' },
    });
    expect(targetEmployerNoOption(genericQuestion, shortEmployer)).toBeNull();
  });

  it('requires language-specific evidence for ability and proficiency answers', () => {
    const candidate = {
      answers: {},
      profile: { residenceCity: 'Berlin', cvText: 'German C1 / English C2' },
      portalQuestionsAnswered: [],
    };
    const ability = {
      id: 'german-speaking', kind: 'select', label: 'Do you speak?', context: 'German', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const genericEvidence = guardPlan({
      actions: [{ fieldId: ability.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'Berlin' }],
      missingRequired: [],
    }, [ability], candidate);
    expect(genericEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: ability.id })]);

    const proficiency = {
      id: 'german-c2', kind: 'select', label: 'C2?', context: 'German language proficiency', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const mixedEvidence = guardPlan({
      actions: [{ fieldId: proficiency.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'German C1 / English C2' }],
      missingRequired: [],
    }, [proficiency], candidate);
    expect(mixedEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: proficiency.id })]);

    const connectors = ['and', 'or', 'nor', 'und', 'oder', 'et', 'ou', 'e', 'o', 'y', 'en', 'of', 'och', 'og', 'si', 'și', 's\u0326i', 'sau', 'sowie', 'samt', 'plus', 'ni', 'né', 'noch', 'nem', '&', ';', ',', '/', '+', '-', '–', '—', 'as well as', 'along with', 'together with', 'in addition to', 'ainsi que', 'de même que', 'oltre a', 'così come', 'insieme a', 'así como', 'bem como'];
    for (const connector of connectors) {
      for (const language of ['Xhosa', 'xhosa']) {
        const multipleLanguages = {
          id: 'two-languages', kind: 'select', label: `Do you speak German ${connector} ${language} at C2?`, required: true,
          options: [{ label: 'Yes' }, { label: 'No' }],
        };
        const partialEvidence = guardPlan({
          actions: [{ fieldId: multipleLanguages.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'German C2' }],
          missingRequired: [],
        }, [multipleLanguages], { ...candidate, profile: { cvText: 'German C2' } });
        expect(partialEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: multipleLanguages.id })]);
      }
    }

    const pairedLanguage = {
      id: 'paired-languages', kind: 'select', label: 'Sprichst du sowohl Deutsch als auch xhosa auf C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const pairedPartialEvidence = guardPlan({
      actions: [{ fieldId: pairedLanguage.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'Deutsch C2' }],
      missingRequired: [],
    }, [pairedLanguage], { ...candidate, profile: { cvText: 'Deutsch C2' } });
    expect(pairedPartialEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: pairedLanguage.id })]);

    const neitherNorLanguage = {
      id: 'neither-nor-languages', kind: 'select', label: 'Do you speak neither German nor xhosa at C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const partialNeitherNorEvidence = guardPlan({
      actions: [{ fieldId: neitherNorLanguage.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [neitherNorLanguage], { ...candidate, profile: { cvText: 'German C2' } });
    expect(partialNeitherNorEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: neitherNorLanguage.id })]);

    const explicitSingleLanguage = {
      ...candidate,
      profile: { languagesExplicitList: true, languages: [{ language: 'German', level: 'C2' }] },
    };
    const explicitMultiLanguage = {
      id: 'explicit-two-languages', kind: 'select', label: 'Do you speak German and Xhosa at C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const partialExplicitList = guardPlan({
      actions: [{ fieldId: explicitMultiLanguage.id, action: 'select', value: 'Yes', source: 'profile' }],
      missingRequired: [],
    }, [explicitMultiLanguage], explicitSingleLanguage);
    expect(partialExplicitList.missingRequired).toEqual([expect.objectContaining({ fieldId: explicitMultiLanguage.id })]);

    const pairedEnglish = {
      id: 'paired-english-languages', kind: 'select', label: 'Do you speak not only German but also xhosa at C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const englishPairPartialEvidence = guardPlan({
      actions: [{ fieldId: pairedEnglish.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [pairedEnglish], { ...candidate, profile: { cvText: 'German C2' } });
    expect(englishPairPartialEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: pairedEnglish.id })]);

    const reversedLanguageOrder = {
      id: 'reversed-two-languages', kind: 'select', label: 'Parlez-vous xhosa et allemand au niveau C2 ?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const reversedPartialEvidence = guardPlan({
      actions: [{ fieldId: reversedLanguageOrder.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'allemand C2' }],
      missingRequired: [],
    }, [reversedLanguageOrder], { ...candidate, profile: { cvText: 'allemand C2' } });
    expect(reversedPartialEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: reversedLanguageOrder.id })]);

    const emDashReverseOrder = {
      id: 'em-dash-reversed-two-languages', kind: 'select', label: 'Parlez-vous xhosa — allemand au niveau C2 ?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const partialEmDashEvidence = guardPlan({
      actions: [{ fieldId: emDashReverseOrder.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'allemand C2' }],
      missingRequired: [],
    }, [emDashReverseOrder], { ...candidate, profile: { cvText: 'allemand C2' } });
    expect(partialEmDashEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: emDashReverseOrder.id })]);

    const singleLanguageQuestions = [
      { question: 'What is your knowledge of German at C2?', evidence: 'German C2' },
      { question: 'Level of German at C2?', evidence: 'German C2' },
      { question: 'Level of German at C2 or higher?', evidence: 'German C2' },
      { question: 'What is your German level, particularly in writing?', evidence: 'German C2' },
      { question: 'What is your German level: C2 or at least B2?', evidence: 'German C2' },
      { question: 'Can you speak English and use it?', evidence: 'English C2' },
      { question: 'Can you read English and write it at C2 level?', evidence: 'English C2' },
      { question: 'Can you read English and do it at C2 level?', evidence: 'English C2' },
      { question: 'Quel est votre niveau d’anglais et de compétence orale ?', evidence: 'English C2' },
      { question: 'Quel est votre niveau en allemand au C2?', evidence: 'German C2' },
      { question: 'Niveau en allemand C2', evidence: 'German C2' },
      { question: 'Qual è il livello di tedesco?', evidence: 'German C2' },
    ];
    for (const { question, evidence } of singleLanguageQuestions) {
      const singleLanguage = {
        id: 'single-language', kind: 'select', label: question, required: true,
        options: [{ label: 'C2' }],
      };
      const supportedEvidence = guardPlan({
        actions: [{ fieldId: singleLanguage.id, action: 'select', value: 'C2', source: 'profile', evidence }],
        missingRequired: [],
      }, [singleLanguage], { ...candidate, profile: { cvText: evidence } });
      expect(supportedEvidence.actions).toEqual([expect.objectContaining({ fieldId: singleLanguage.id, value: 'C2' })]);
      expect(supportedEvidence.missingRequired).toEqual([]);
    }

    const spokenOrWrittenItalian = {
      id: 'italian-spoken-or-written', kind: 'select',
      label: 'Qual è il livello di italiano parlato o scritto?', required: true,
      options: [{ label: 'C2' }],
    };
    const supportedModeEvidence = guardPlan({
      actions: [{ fieldId: spokenOrWrittenItalian.id, action: 'select', value: 'C2', source: 'profile', evidence: 'Italian C2' }],
      missingRequired: [],
    }, [spokenOrWrittenItalian], { ...candidate, profile: { cvText: 'Italian C2' } });
    expect(supportedModeEvidence.actions).toEqual([expect.objectContaining({ fieldId: spokenOrWrittenItalian.id, value: 'C2' })]);
    expect(supportedModeEvidence.missingRequired).toEqual([]);

    const advancedUnknownLanguage = {
      id: 'advanced-unknown-language', kind: 'select', label: 'Do you speak German and advanced xhosa at C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const partialAdvancedEvidence = guardPlan({
      actions: [{ fieldId: advancedUnknownLanguage.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [advancedUnknownLanguage], { ...candidate, profile: { cvText: 'German C2' } });
    expect(partialAdvancedEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: advancedUnknownLanguage.id })]);

    const alsoUnknownLanguage = {
      id: 'also-unknown-language', kind: 'select', label: 'Do you speak German and also Xhosa at C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const partialAlsoEvidence = guardPlan({
      actions: [{ fieldId: alsoUnknownLanguage.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [alsoUnknownLanguage], { ...candidate, profile: { cvText: 'German C2' } });
    expect(partialAlsoEvidence.missingRequired).toEqual([expect.objectContaining({ fieldId: alsoUnknownLanguage.id })]);

    const proficiencyWithContext = {
      id: 'proficiency-context-unknown-language', kind: 'select',
      label: 'What is your German level and your proficiency in Xhosa?', required: true,
      options: [{ label: 'C2' }],
    };
    const partialProficiencyContext = guardPlan({
      actions: [{ fieldId: proficiencyWithContext.id, action: 'select', value: 'C2', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [proficiencyWithContext], { ...candidate, profile: { cvText: 'German C2' } });
    expect(partialProficiencyContext.missingRequired).toEqual([expect.objectContaining({ fieldId: proficiencyWithContext.id })]);

    const shortLanguageCode = {
      id: 'short-language-code-target', kind: 'select',
      label: 'Do you speak German and zh at C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const partialShortLanguageCode = guardPlan({
      actions: [{ fieldId: shortLanguageCode.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [shortLanguageCode], { ...candidate, profile: { cvText: 'German C2' } });
    expect(partialShortLanguageCode.missingRequired).toEqual([expect.objectContaining({ fieldId: shortLanguageCode.id })]);

    const ambiguousLanguageCode = {
      id: 'ambiguous-language-code-target', kind: 'select',
      label: 'Do you speak English and de at C2?', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const partialAmbiguousLanguageCode = guardPlan({
      actions: [{ fieldId: ambiguousLanguageCode.id, action: 'select', value: 'Yes', source: 'profile', evidence: 'English C2' }],
      missingRequired: [],
    }, [ambiguousLanguageCode], { ...candidate, profile: { cvText: 'English C2' } });
    expect(partialAmbiguousLanguageCode.missingRequired).toEqual([expect.objectContaining({ fieldId: ambiguousLanguageCode.id })]);

    const frenchDePreposition = {
      id: 'french-de-preposition', kind: 'select',
      label: 'Quel est votre niveau d’anglais et de compétence orale ?', required: true,
      options: [{ label: 'C2' }],
    };
    const supportedFrenchDePreposition = guardPlan({
      actions: [{ fieldId: frenchDePreposition.id, action: 'select', value: 'C2', source: 'profile', evidence: 'English C2' }],
      missingRequired: [],
    }, [frenchDePreposition], { ...candidate, profile: { cvText: 'English C2' } });
    expect(supportedFrenchDePreposition.actions).toEqual([expect.objectContaining({ fieldId: frenchDePreposition.id, value: 'C2' })]);
    expect(supportedFrenchDePreposition.missingRequired).toEqual([]);

    const atLeastUnknownLanguage = {
      id: 'at-least-unknown-language', kind: 'select',
      label: 'What is your German level and at least Xhosa?', required: true,
      options: [{ label: 'C2' }],
    };
    const partialAtLeastUnknownLanguage = guardPlan({
      actions: [{ fieldId: atLeastUnknownLanguage.id, action: 'select', value: 'C2', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [atLeastUnknownLanguage], { ...candidate, profile: { cvText: 'German C2' } });
    expect(partialAtLeastUnknownLanguage.missingRequired).toEqual([expect.objectContaining({ fieldId: atLeastUnknownLanguage.id })]);

    const singleLanguageModifiers = {
      id: 'single-language-modifiers', kind: 'select',
      label: 'What is your German level: conversational or professional?', required: true,
      options: [{ label: 'C2' }],
    };
    const supportedModifierEvidence = guardPlan({
      actions: [{ fieldId: singleLanguageModifiers.id, action: 'select', value: 'C2', source: 'profile', evidence: 'German C2' }],
      missingRequired: [],
    }, [singleLanguageModifiers], { ...candidate, profile: { cvText: 'German C2' } });
    expect(supportedModifierEvidence.actions).toEqual([expect.objectContaining({ fieldId: singleLanguageModifiers.id, value: 'C2' })]);
    expect(supportedModifierEvidence.missingRequired).toEqual([]);
  });

  it('derives a native language from the CV language only with contrasting language evidence', () => {
    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com' },
      profile: {
        cvLanguage: 'it',
        languages: [
          { language: 'Inglese', level: 'Buona conoscenza' },
          { language: 'Francese', level: 'Buona conoscenza' },
        ],
      },
    });
    const field = {
      id: 'italian-spoken', kind: 'select', label: 'Qual è il livello di italiano parlato *', required: true,
      options: [{ label: '---' }, { label: 'Lingua madre' }, { label: 'Fluente' }, { label: 'Avanzato' }],
    };
    expect(candidate.profile.cvLanguage).toBe('it');
    expect([...inferredNativeLanguageCodes(candidate)]).toEqual(['it']);
    expect(nativeLanguageOption(field, candidate)).toEqual({ label: 'Lingua madre' });
    expect(candidateAnswerForField(candidate, field)).toEqual({ value: 'Lingua madre', source: 'profile' });
    // A model answer that undershoots the supported fact is replaced by the deterministic guard.
    expect(guardPlan({ actions: [{ fieldId: field.id, action: 'select', value: 'Fluente', source: 'rule' }], missingRequired: [] }, [field], candidate)).toEqual({
      actions: [{ fieldId: field.id, action: 'select', value: 'Lingua madre', document: 'none', source: 'profile', evidence: '' }],
      missingRequired: [],
    });

    const noContrastingEvidence = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com' },
      profile: { cvLanguage: 'en', languages: [] },
    });
    expect(nativeLanguageOption({ ...field, label: 'What is your level of English?', options: [{ label: 'Mother tongue' }] }, noContrastingEvidence)).toBeNull();

    const conflictingLevel = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com' },
      profile: { cvLanguage: 'it', languages: [{ language: 'Italiano', level: 'C1' }, { language: 'English', level: 'B2' }] },
    });
    expect(nativeLanguageOption(field, conflictingLevel)).toBeNull();
    expect(planSystemPrompt('it')).toContain('profile.cvLanguage');
  });

  // umantis, 2026-10-03: the letter was still at 15% when the CV went in and the send button was reached.
  it('waits for upload requests, fails on an HTTP error, and removes its listeners', async () => {
    const run = async (requests: Array<{ at: number; until: number; method?: string; status?: number; upload?: boolean; failAfterResponse?: boolean; pageUrl?: string; url?: string; postData?: string }>) => {
      let clock = 0;
      const handlers: Record<string, Set<(request: any) => void>> = { request: new Set(), requestfinished: new Set(), requestfailed: new Set(), response: new Set() };
      const pageUrl = requests.find((item) => item.pageUrl)?.pageUrl || 'https://jobs.example.test/apply';
      const pageOrigin = new URL(pageUrl).origin;
      const live = requests.map((item) => ({ ...item, method: () => item.method || 'POST', headers: () => ({ 'content-type': item.upload === false ? 'application/json' : 'multipart/form-data; boundary=test' }), url: () => item.url || `${pageOrigin}/other`, postData: () => item.postData || '', started: false, ended: false }));
      const page = {
        on: (event: string, handler: any) => handlers[event].add(handler),
        off: (event: string, handler: any) => handlers[event].delete(handler),
        url: () => pageUrl,
        waitForTimeout: async (ms: number) => {
          clock += ms;
          for (const request of live) {
            if (!request.started && clock >= request.at) {
              request.started = true;
              handlers.request.forEach((handler) => handler(request));
              if (request.status) handlers.response.forEach((handler) => handler({ request: () => request, status: () => request.status }));
              if (request.failAfterResponse) handlers.requestfailed.forEach((handler) => handler(request));
            }
            if (request.started && !request.ended && clock >= request.until) { request.ended = true; handlers.requestfinished.forEach((handler) => handler(request)); }
          }
        },
      };
      const chosen: any[] = [];
      let inputTimeout = 0;
      const receipt = await chooseFiles(page as any, { evaluate: fileControlRead(), setInputFiles: async (paths: any, options: any) => { chosen.push(paths); inputTimeout = options.timeout; } } as any, '/tmp/cv.pdf', { now: () => clock });
      return { clock, chosen, inputTimeout, accepted: receipt.accepted, listeners: Object.values(handlers).reduce((sum, set) => sum + set.size, 0) };
    };
    // Nothing leaves on the choice (the file goes with the submit): the quiet moment only, and no listener left.
    const plain = await run([]);
    expect(plain.chosen).toEqual(['/tmp/cv.pdf']);
    expect(plain.inputTimeout).toBe(30_000);
    expect(plain.accepted).toBe(false);
    expect(plain.clock).toBeGreaterThanOrEqual(700);
    expect(plain.clock).toBeLessThan(1200);
    expect(plain.listeners).toBe(0);
    // An upload that starts at once and takes 5 s is waited for.
    const upload = await run([{ at: 150, until: 5000 }]);
    expect(upload.clock).toBeGreaterThanOrEqual(5700);
    expect(upload.clock).toBeLessThan(6500);
    expect((await run([{ at: 150, until: 500, status: 204 }])).accepted).toBe(true);
    expect((await run([{ at: 150, until: 500, status: 204, failAfterResponse: true }])).accepted).toBe(true);
    expect((await run([{
      at: 150,
      until: 500,
      status: 204,
      upload: false,
      pageUrl: 'https://acme.wd3.myworkdayjobs.com/en-US/acme/apply',
      url: 'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/acme/apply',
      postData: JSON.stringify({ name: 'cv.pdf' }),
    }])).accepted).toBe(true);
    expect((await run([{
      at: 150,
      until: 500,
      status: 204,
      upload: false,
      pageUrl: 'https://acme.wd3.myworkdayjobs.com/en-US/acme/apply',
      url: 'https://uploads.example.test/wday/cxs/acme/acme/apply',
      postData: JSON.stringify({ name: 'cv.pdf' }),
    }])).accepted).toBe(false);
    // Sent in two pieces with a short gap: both.
    expect((await run([{ at: 150, until: 2000 }, { at: 2300, until: 4000 }])).clock).toBeGreaterThanOrEqual(4600);
    // A plain GET (an image, a script) is nobody's upload; a request that never ends is not waited for ever.
    expect((await run([{ at: 150, until: 9000, method: 'GET' }])).clock).toBeLessThan(1200);
    const stuck = await run([{ at: 150, until: Infinity }]);
    expect(stuck.clock).toBeGreaterThanOrEqual(45_000);
    expect(stuck.clock).toBeLessThan(47_000);
    const failed = await run([{ at: 150, until: 500, status: 500 }]).then(() => false, (error) => error.message === 'upload_http_failed');
    expect(failed).toBe(true);
    expect((await run([{ at: 150, until: 500, status: 500, upload: false }])).accepted).toBe(false);
  });

  // The record of what left (submit.mjs `sent`) names the files a form's field received.
  it('says how many files of a requested document an upload set: all of them in a multiple input, else the first', async () => {
    const chosen: unknown[] = [];
    const selectedByField = new Map<string, string[]>();
    const page = (multiple: boolean) => {
      const input = {
        first: () => input,
        evaluate: async (read: (element: { multiple: boolean; type: string; closest: () => null }) => boolean) => read({ multiple, type: 'file', closest: () => null }),
        setInputFiles: async (paths: unknown) => { chosen.push(paths); },
      };
      const frame = { locator: () => input };
      return { frames: () => [frame], mainFrame: () => frame, on: () => {}, off: () => {}, waitForTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) };
    };
    const fields = [{ id: 'f9', kind: 'file', label: 'Zeugnisse', required: false }];
    const files = { cv: '/tmp/cv.pdf', cover_letter: '/tmp/letter.pdf', extra_1: ['/tmp/zeugnis-1.pdf', '/tmp/zeugnis-2.jpg'] };
    const upload = (document: string) => [{ fieldId: 'f9', action: 'upload', value: '', document }];
    const pause = async () => {};
    expect(await applyActions(page(true) as any, fields, upload('extra_1'), files, { pause, onUploadSelection: (fieldId, paths) => selectedByField.set(fieldId, paths) })).toEqual([{ fieldId: 'f9', ok: true, files: 2 }]);
    expect(chosen.at(-1)).toEqual(['/tmp/zeugnis-1.pdf', '/tmp/zeugnis-2.jpg']);
    expect(selectedByField.get('f9')).toEqual(['/tmp/zeugnis-1.pdf', '/tmp/zeugnis-2.jpg']);
    expect(await applyActions(page(false) as any, fields, upload('extra_1'), files, { pause, onUploadSelection: (fieldId, paths) => selectedByField.set(fieldId, paths) })).toEqual([{ fieldId: 'f9', ok: true, files: 1 }]);
    expect(chosen.at(-1)).toBe('/tmp/zeugnis-1.pdf');
    expect(selectedByField.get('f9')).toEqual(['/tmp/zeugnis-1.pdf']);
    const inputWithOneAcceptedFile = { evaluate: fileControlRead(() => ['zeugnis-1.pdf']) };
    const workday = {
      url: () => 'https://acme.wd1.myworkdayjobs.com/apply',
      locator: () => ({ allInnerTexts: async () => [] }),
      getByText: () => ({ first: () => ({ isVisible: async () => false }) }),
      waitForTimeout: async () => {},
    };
    expect(await uploadReceipt(workday as any, inputWithOneAcceptedFile as any, selectedByField.get('f9')!, { acceptedResponse: true, timeoutMs: 0 })).toBe(true);
    expect(await uploadReceipt(workday as any, inputWithOneAcceptedFile as any, files.extra_1, { acceptedResponse: true, timeoutMs: 0 })).toBe(false);
    expect(await applyActions(page(false) as any, fields, upload('cv'), files, { pause })).toEqual([{ fieldId: 'f9', ok: true, files: 1 }]);
    // A document that is not there sets nothing.
    expect(await applyActions(page(true) as any, fields, upload('extra_2'), files, { pause })).toEqual([{ fieldId: 'f9', ok: false, error: 'document_unavailable' }]);
  }, 15_000);

  it('plans a JOIN date picker from the candidate date and asks when it is absent', () => {
    const date = { id: 'dob', kind: 'date', label: 'Quando sei nato?', required: true, value: '' };
    const candidate = { answers: {}, profile: { dateOfBirth: '12.05.1990' }, portalQuestionsAnswered: [] };
    const filled = guardPlan({ actions: [{ fieldId: 'dob', action: 'fill', value: '1990-05-12', source: 'profile' }], missingRequired: [] }, [date], candidate);
    expect(filled).toEqual({ actions: [expect.objectContaining({ fieldId: 'dob', action: 'fill', value: '1990-05-12' })], missingRequired: [] });
    expect(holdsValue({ ...date, value: '1990-05-12' })).toBe(true);

    const missing = guardPlan({ actions: [], missingRequired: [] }, [date], { answers: {}, profile: {}, portalQuestionsAnswered: [] });
    expect(missing.missingRequired).toEqual([expect.objectContaining({ fieldId: 'dob', type: 'date', question: 'Quando sei nato?' })]);
  });

  it('asks each missing field once and never a field the plan already answers', () => {
    const guarded = guardPlan({
      actions: [{ fieldId: 'f1', action: 'fill', value: 'Luca', document: 'none', source: 'identity' }],
      missingRequired: [
        { fieldId: 'f2', question: 'Permesso?', why: '', type: 'choice', options: ['G', 'B'] },
        { fieldId: 'f2', question: 'Permesso di lavoro?', why: '', type: 'choice', options: ['G', 'B'] },
        { fieldId: 'f1', question: 'Nome?', why: '', type: 'text', options: [] },
      ],
    }, fields);
    expect(guarded.missingRequired.map((item) => item.fieldId)).toEqual(['f2', 'f4', 'f5']);
    expect(guarded.missingRequired[0].question).toBe('Permesso?');
    // A field the plan skips and also lists as missing is still asked, with the plan's question.
    const skipped = guardPlan({
      actions: [{ fieldId: 'f4', action: 'skip', value: '', document: 'none', source: 'identity' }],
      missingRequired: [{ fieldId: 'f4', question: 'In quale Paese vivi?', why: '', type: 'choice', options: ['Switzerland', 'Italy'] }],
    }, fields);
    expect(skipped.missingRequired.filter((item) => item.fieldId === 'f4')).toEqual([expect.objectContaining({ question: 'In quale Paese vivi?' })]);
    expect(skipped.actions).toEqual([]);
  });

  it('asks the questions in the candidate’s language and uses a strict schema', () => {
    expect(planSystemPrompt('de')).toContain('written in German for the candidate');
    expect(PLAN_SCHEMA.additionalProperties).toBe(false);
    expect(PLAN_SCHEMA.required).toEqual(['actions', 'missingRequired']);
  });
});

describe('portal runner helpers', () => {
  it('reuses renamed portal answers and maps a known current institution to Other', () => {
    const candidate = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      profile: { currentEducation: { institution: 'UNIVERSITÉ ECAMPUS' } },
      answers: { portal_qual_e_la_tua_via_e_il_numero_civico: 'Via Test 1' },
      portalQuestions: [
        { id: 'portal_qual_e_la_tua_via_e_il_numero_civico', question: 'Qual è la tua via e il numero civico?' },
        { id: 'portal_qual_e_la_via_e_il_numero_civico', question: 'Qual è la via e il numero civico?' },
      ],
    });
    const address = { id: 'address', kind: 'text', label: 'Qual è la via e il numero civico?', required: true };
    const school = { id: 'school', kind: 'select', label: 'In quale scuola sei attualmente?', required: true, options: [{ label: 'Ecole de Commerce' }, { label: 'Autre' }] };
    expect(questionTopic('Qual è la tua via e il numero civico?')).toBe('address');
    expect(questionTopic('Qual è il tuo CAP di residenza?')).toBe('residence_postal_code');
    expect(questionTopic('CAP')).toBe('');
    expect(questionTopic('CAP (obbligatorio)')).toBe('');
    expect(questionTopic('CAP', 'Indirizzo di residenza')).toBe('residence_postal_code');
    expect(questionTopic('CAP (obbligatorio)', 'Domicilio')).toBe('residence_postal_code');
    expect(questionTopic('CAP', 'Dati anagrafici · Indirizzo · CAP')).toBe('residence_postal_code');
    expect(questionTopic('CAP', 'Dati anagrafici · Data di nascita · Indirizzo · CAP · Nazione (di residenza)')).toBe('residence_postal_code');
    expect(questionTopic('CAP', 'Employer address')).toBe('');
    expect(questionTopic('CAP', 'Datore di lavoro · CAP')).toBe('');
    expect(questionTopic('CAP', 'Residenza / azienda · CAP')).toBe('');
    expect(questionTopic('Employer CAP')).toBe('');
    expect(questionTopic('Qual è il tuo codice postale?')).toBe('');
    expect(questionTopic('Qual è la tua nazione di residenza?')).toBe('residence_country');
    expect(questionTopic('Employer country')).toBe('');
    expect(questionTopic('Work city')).toBe('');
    expect(addressQuestionTopic('Country of birth')).toBe('');
    expect(addressQuestionTopic('City of birth')).toBe('');
    expect(addressQuestionTopic('Adresse du contact d’urgence')).toBe('');
    expect(addressQuestionTopic('Emergency contact address', 'Candidate contact address · Emergency contact address')).toBe('');
    expect(addressQuestionTopic('Candidate contact address', 'Personal details · Candidate contact address')).toBe('address_street');
    expect(addressQuestionTopic('Country of residence')).toBe('residence_country');
    expect(addressQuestionTopic('Postal Code', '', { section: 'Contact address' })).toBe('');
    expect(questionTopic('Street address')).toBe('address_street');
    expect(questionTopic('E-Mail-Adresse')).toBe('');
    expect(questionTopic('Email address')).toBe('');
    expect(questionTopic('Hausnummer')).toBe('address_house_number');
    expect(candidateAnswerForQuestion({ portalQuestionsAnswered: [{ question: 'Street address', answer: 'Via Roma' }] }, 'Hausnummer')).toBe('');
    expect(questionTopic('Which Swiss work permit do you hold?')).toBe('permit');
    expect(questionTopic('Statuto di soggiorno')).toBe('permit');
    expect(questionTopic('Will you need a work permit?')).toBe('');
    expect(questionTopic('In quale scuola sei attualmente?')).toBe('current_school');
    expect(questionTopic('What did you study?')).toBe('');
    expect(answeredByCandidate(candidate, address.label, 'Via Test 1')).toBe(true);
    expect(candidateAnswerForField(candidate, address)).toEqual({ value: 'Via Test 1', source: 'answers' });
    expect(candidateAnswerForField(candidate, school)).toEqual({ value: 'Autre', source: 'profile' });
    const savedSchool = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      profile: {},
      answers: { portal_in_quale_scuola_studi_attualmente: 'UNIVERSITÉ ECAMPUS' },
      portalQuestions: [{ id: 'portal_in_quale_scuola_studi_attualmente', question: 'In quale scuola studi attualmente?' }],
    });
    expect(candidateAnswerForField(savedSchool, school)).toEqual({ value: 'Autre', source: 'answers' });
    const guarded = guardPlan({ actions: [], missingRequired: [
      { fieldId: address.id, question: address.label, why: '', type: 'text', options: [] },
      { fieldId: school.id, question: school.label, why: '', type: 'choice', options: ['Ecole de Commerce', 'Autre'] },
    ] }, [address, school], candidate);
    expect(guarded.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldId: address.id, action: 'fill', value: 'Via Test 1', source: 'answers' }),
      expect.objectContaining({ fieldId: school.id, action: 'select', value: 'Autre', source: 'profile' }),
    ]));
    expect(guarded.missingRequired).toEqual([]);
  });

  it('resolves a locality and province into residence CAP and country answers', () => {
    const candidate = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      profile: {
        location: 'Salsomaggiore T. (PR)',
        address: { street: 'Via Test 1', postalCode: '', city: 'Salsomaggiore T. (PR)', country: 'Svizzera' },
      },
    });
    expect(candidate.identity.address).toMatchObject({ postalCode: '43039', country: 'Italia' });
    const cap = { id: 'cap', kind: 'text', label: 'Qual è il tuo CAP di residenza?', required: true, options: [] };
    const bareCap = { id: 'bare-cap', kind: 'text', label: 'CAP', context: 'Dati anagrafici · Indirizzo · CAP', required: true, options: [] };
    const workCap = { id: 'work-cap', kind: 'text', label: 'CAP', context: 'Employer address', required: true, options: [] };
    const country = { id: 'country', kind: 'select', label: 'Qual è la tua nazione di residenza?', required: true, options: [{ label: 'Italia' }, { label: 'Svizzera' }] };
    expect(candidateAnswerForField(candidate, cap)).toEqual({ value: '43039', source: 'identity' });
    expect(candidateAnswerForField(candidate, bareCap)).toEqual({ value: '43039', source: 'identity' });
    expect(autoAnswersForPortalQuestions({
      questions: [{ id: bareCap.id, source: 'portal', question: bareCap.label, context: bareCap.context, required: true, type: 'text', options: [] }],
      candidate,
      answers: {},
    })).toEqual({ 'bare-cap': '43039' });
    expect(candidateAnswerForField(candidate, workCap)).toBeNull();
    expect(candidateAnswerForField(candidate, country)).toEqual({ value: 'Italia', source: 'identity' });
    const guarded = guardPlan({ actions: [
      { fieldId: 'cap', action: 'fill', value: '00000', document: 'none', source: 'rule', evidence: '' },
      { fieldId: 'country', action: 'select', value: 'Svizzera', document: 'none', source: 'rule', evidence: '' },
    ], missingRequired: [] }, [cap, country], candidate);
    expect(guarded.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldId: 'cap', value: '43039', source: 'identity' }),
      expect.objectContaining({ fieldId: 'country', value: 'Italia', source: 'identity' }),
    ]));
    expect(guarded.missingRequired).toEqual([]);

    const unresolvedCap = { id: 'unresolved-cap', kind: 'text', label: 'CAP', context: 'Dati anagrafici · Data di nascita · Indirizzo · CAP · Nazione (di residenza)', required: true, options: [] };
    expect(guardPlan({ actions: [], missingRequired: [] }, [unresolvedCap], { answers: {}, profile: {}, portalQuestionsAnswered: [] }).missingRequired)
      .toEqual([expect.objectContaining({ fieldId: 'unresolved-cap', context: unresolvedCap.context })]);
  });

  it('keeps a locality out of street and house-number answers', () => {
    const addressContext = 'Dati anagrafici · Indirizzo di residenza · Località · CAP';
    const candidate = candidateForForm({
      identity: {
        name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '',
        location: 'Luino (VA), Italia',
        address: { street: 'Luino (VA), Italia', postalCode: '', city: 'Luino (VA), Italia', country: 'Italia' },
      },
      profile: {
        location: 'Luino (VA), Italia',
        address: { street: 'Luino (VA), Italia', postalCode: '', city: 'Luino (VA), Italia', country: 'Italia' },
      },
      answers: {},
      portalQuestionsAnswered: [],
    });
    const street = { id: 'residence-street', kind: 'text', label: 'Indirizzo', context: addressContext, required: true, options: [] };
    const combined = { id: 'combined-address', kind: 'text', label: 'Via e numero civico', context: addressContext, required: true, options: [] };
    const city = { id: 'residence-city', kind: 'text', label: 'Località', context: addressContext, required: true, options: [] };
    const houseNumber = { id: 'house-number', kind: 'text', label: 'Numero civico', context: addressContext, required: true, options: [] };

    expect(candidate.identity.address.street).toBe('');
    expect(candidateAnswerForField(candidate, street)).toBeNull();
    expect(candidateAnswerForField(candidate, combined)).toBeNull();
    expect(candidateAnswerForField(candidate, city)).toEqual({ value: 'Luino (VA), Italia', source: 'identity' });
    expect(candidateAnswerForField(candidate, houseNumber)).toBeNull();
    for (const locality of ['Località Luino', 'Localité Luino', 'Ville de Luino', 'Wohnort in Luino']) {
      const labelledLocality = {
        ...candidate,
        identity: { ...candidate.identity, address: { ...candidate.identity.address, street: locality } },
      };
      expect(candidateAnswerForField(labelledLocality, street)).toBeNull();
    }
    for (const postalCode of ['CAP 21016', 'Code postal 21016', 'PLZ 21016', 'NPA 21016']) {
      const labelledPostalCode = {
        ...candidate,
        identity: { ...candidate.identity, address: { ...candidate.identity.address, street: postalCode } },
      };
      expect(candidateAnswerForField(labelledPostalCode, street)).toBeNull();
      expect(candidateAnswerForField(labelledPostalCode, houseNumber)).toBeNull();
    }
    const postalLabelWithoutOtherLocation = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '', location: '' },
      profile: { location: '', address: { street: 'CAP 21016', postalCode: '', city: '', country: '' } },
      answers: {},
      portalQuestionsAnswered: [],
    });
    expect(candidateAnswerForField(postalLabelWithoutOtherLocation, street)).toBeNull();
    expect(candidateAnswerForField(postalLabelWithoutOtherLocation, houseNumber)).toBeNull();
    const bareSwissPostalCode = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '', location: 'Lugano, Svizzera' },
      profile: { location: 'Lugano, Svizzera', address: { street: '6900', postalCode: '', city: 'Lugano', country: 'Svizzera' } },
      answers: {},
      portalQuestionsAnswered: [],
    });
    expect(candidateAnswerForField(bareSwissPostalCode, street)).toBeNull();
    expect(candidateAnswerForField(bareSwissPostalCode, houseNumber)).toBeNull();
    const streetNameContainingNumber = {
      ...candidate,
      identity: { ...candidate.identity, address: { ...candidate.identity.address, street: 'Piazza 4 Novembre' } },
    };
    expect(candidateAnswerForField(streetNameContainingNumber, houseNumber)).toBeNull();
    const numberedStreetName = {
      ...candidate,
      identity: { ...candidate.identity, address: { ...candidate.identity.address, street: '4 Novembre' } },
    };
    expect(candidateAnswerForField(numberedStreetName, houseNumber)).toBeNull();
    const numberedRoadName = {
      ...candidate,
      identity: { ...candidate.identity, address: { ...candidate.identity.address, street: 'Route 66' } },
    };
    expect(candidateAnswerForField(numberedRoadName, houseNumber)).toBeNull();
    for (const streetName of ['City Road 12', 'Town Street 12']) {
      const plausibleRoad = {
        ...candidate,
        identity: { ...candidate.identity, address: { ...candidate.identity.address, street: streetName } },
      };
      expect(candidateAnswerForField(plausibleRoad, houseNumber)).toEqual({ value: '12', source: 'identity' });
    }
    const explicitLongHouseNumber = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '', location: 'Roma, Italia' },
      profile: { location: 'Roma, Italia', address: { street: 'Via Roma 1234', postalCode: '20100', city: 'Roma', country: 'Italia' } },
      answers: {},
      portalQuestionsAnswered: [],
    });
    expect(candidateAnswerForField(explicitLongHouseNumber, houseNumber)).toEqual({ value: '1234', source: 'identity' });
    expect(candidateAnswerForField(explicitLongHouseNumber, combined)).toEqual({ value: 'Via Roma 1234', source: 'identity' });
    const germanCompoundStreet = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '', location: 'Zürich, Schweiz' },
      profile: { location: 'Zürich, Schweiz', address: { street: '12 Bahnhofstrasse', postalCode: '8001', city: 'Zürich', country: 'Schweiz' } },
      answers: {},
      portalQuestionsAnswered: [],
    });
    expect(addressQuestionAnswer(germanCompoundStreet, 'address_house_number')).toBe('12');
    const labelledSwissPostal = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '', location: 'Lugano, Svizzera' },
      profile: { location: 'Lugano, Svizzera', address: { street: '6900 Via Roma', postalCode: 'CAP 6900', city: 'Lugano', country: 'Svizzera' } },
      answers: {},
      portalQuestionsAnswered: [],
    });
    expect(addressQuestionAnswer(labelledSwissPostal, 'address')).toBe('');
    const localityWithNumericSuffix = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '', location: 'Lugano, Svizzera' },
      profile: { location: 'Lugano, Svizzera', address: { street: 'Lugano 12', postalCode: '6900', city: 'Lugano', country: 'Svizzera' } },
      answers: {},
      portalQuestionsAnswered: [],
    });
    expect(addressQuestionAnswer(localityWithNumericSuffix, 'address')).toBe('');
    const bareHouseNumber = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '', location: 'Roma, Italia' },
      profile: { location: 'Roma, Italia', address: { street: '1234', postalCode: '20100', city: 'Roma', country: 'Italia' } },
      answers: {},
      portalQuestionsAnswered: [],
    });
    expect(candidateAnswerForField(bareHouseNumber, houseNumber)).toEqual({ value: '1234', source: 'identity' });
    expect(candidateAnswerForField(bareHouseNumber, combined)).toBeNull();
    expect(addressQuestionAnswer(bareHouseNumber, 'address_street')).toBe('');
    expect(addressQuestionAnswer(bareHouseNumber, 'address_house_number')).toBe('1234');
    expect(candidateAnswerForField(bareHouseNumber, { ...street, label: 'Street Name' })).toBeNull();
    expect(candidateAnswerForField({
      ...candidate,
      identity: { ...candidate.identity, address: { ...candidate.identity.address, street: 'Via Roma' } },
    }, combined)).toBeNull();
    const savedLocality = {
      ...candidate,
      answers: { [street.id]: 'Luino (VA), Italia', [houseNumber.id]: '21016' },
      portalQuestions: [street, houseNumber],
      portalQuestionsAnswered: [
        { id: street.id, question: street.label, context: addressContext, answer: 'Luino (VA), Italia', source: 'answers' },
        { id: houseNumber.id, question: houseNumber.label, context: addressContext, answer: '21016', source: 'answers' },
      ],
    };
    expect(candidateAnswerForQuestion(savedLocality, street.label, addressContext, street)).toBe('');
    expect(candidateAnswerForField(savedLocality, street)).toBeNull();
    expect(candidateAnswerForQuestion(savedLocality, houseNumber.label, addressContext, houseNumber)).toBe('');
    expect(candidateAnswerForField(savedLocality, houseNumber)).toBeNull();

    const guarded = guardPlan({
      actions: [{ fieldId: street.id, action: 'fill', value: 'Via Roma 1', document: 'none', source: 'rule', evidence: '' }],
      missingRequired: [],
    }, [street], candidate);
    expect(guarded.actions).toEqual([]);
    expect(guarded.missingRequired).toEqual([expect.objectContaining({ fieldId: street.id })]);
  });

  it('keeps name fields on the name when the section context lists the repeated e-mail (#17094)', () => {
    // SuccessFactors account registration: every field's section context holds all
    // sibling labels, «E-Mail-Adresse wiederholen» included. The name fields got the
    // e-mail, the portal truncated it and the registration never converged.
    const context = 'E-Mail-Adresse: * · E-Mail-Adresse wiederholen: * · Passwort * · Passwort wiederholen: * · Vorname: * · Nachname: * · Land des Wohnorts:*';
    const candidate = {
      identity: { firstName: 'Mario', lastName: 'Rossi', fullName: 'Mario Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch' },
      profile: {},
      answers: {},
    };
    const field = (label: string) => ({ id: label, kind: 'text', inputType: 'text', label, context, required: true, options: [] });
    expect(candidateAnswerForField(candidate, field('Vorname: *'))).toEqual({ value: 'Mario', source: 'identity' });
    expect(candidateAnswerForField(candidate, field('Nachname: *'))).toEqual({ value: 'Rossi', source: 'identity' });
    expect(candidateAnswerForField(candidate, field('E-Mail-Adresse: *'))?.value).toBe(candidate.identity.email);
    expect(candidateAnswerForField(candidate, field('E-Mail-Adresse wiederholen: *'))?.value).toBe(candidate.identity.email);
    // A bare «Bestätigen» label still takes the e-mail meaning from its context.
    expect(candidateAnswerForField(candidate, { ...field('Bestätigen: *'), context: 'E-Mail-Adresse' })?.value).toBe(candidate.identity.email);
    expect(candidateAnswerForField(candidate, { ...field('Bestätigen: *'), context: 'Passwort' })).toBeNull();
    // The primary e-mail field is not a confirmation because a sibling is.
    expect(isIdentityEmailConfirmation({ label: 'E-Mail-Adresse', context: 'E-Mail-Adresse wiederholen' })).toBe(false);
    expect(isIdentityEmailConfirmation({ label: 'E-Mail-Adresse wiederholen', context })).toBe(true);
  });

  it('keeps legacy profile address data and repeated e-mail fields answerable', () => {
    const candidate = {
      identity: { email: 'c-abcdefghjk@candidature.frontaliereticino.ch' },
      profile: {
        location: 'Lugano',
        address: { street: 'Via Esempio 1', postalCode: '6830', city: 'Lugano', country: 'Svizzera' },
      },
      answers: {},
      portalQuestionsAnswered: [],
    };
    const repeatEmail = { id: 'email-again', kind: 'text', label: 'E-Mail-Adresse erneut eingeben: *', required: true, options: [] };
    const email = { id: 'email', kind: 'text', label: 'E-Mail-Adresse', required: true, options: [] };
    const emailConfirmationCheckbox = {
      id: 'email-confirmation-checkbox', kind: 'checkbox', label: 'Confirm email notifications', required: true, options: [],
    };
    const emailConfirmationSelect = {
      id: 'email-confirmation-select', kind: 'select', label: 'Please confirm email address', required: true,
      options: [{ label: 'Yes' }, { label: 'No' }],
    };
    const street = { id: 'street-name', kind: 'text', label: 'Street Name', context: 'My Information', required: true, options: [] };
    const postcode = { id: 'postcode', kind: 'text', label: 'Postcode', context: 'My Information', required: true, options: [] };
    const country = { id: 'residence-country', kind: 'select', label: 'Land/Region des Wohnorts:*', required: true, options: [{ label: '- Bitte auswählen -' }, { label: 'Schweiz' }, { label: 'Italien' }] };
    expect(questionTopic('Postcode', 'My Information')).toBe('residence_postal_code');
    expect(questionTopic('Country', 'My Information / Country of birth')).toBe('');
    expect(questionTopic('Country Phone Code*', 'My Information')).toBe('phone_country');
    expect(questionTopic('Country code', 'My Information / Phone')).toBe('phone_country');
    expect(questionTopic('Country code', 'Phone, Address, CAP, Country')).toBe('');
    const flattenedPersonalContext = 'Dati anagrafici · Telefono fisso / Telefono privato · Telefono mobile / Cellulare * · Indirizzo * · CAP * · Località * · Nazione (di residenza) *';
    expect(questionTopic('Indirizzo', flattenedPersonalContext)).toBe('address_street');
    expect(questionTopic('CAP', flattenedPersonalContext)).toBe('residence_postal_code');
    expect(questionTopic('Nazione (di residenza)', flattenedPersonalContext)).toBe('residence_country');
    expect(candidateAnswerForField(candidate, { label: 'Indirizzo', context: flattenedPersonalContext, options: [] }))
      .toEqual({ value: 'Via Esempio 1', source: 'identity' });
    expect(candidateAnswerForField(candidate, { label: 'CAP', context: flattenedPersonalContext, options: [] }))
      .toEqual({ value: '6830', source: 'identity' });
    expect(candidateAnswerForField(candidate, { label: 'Nazione (di residenza)', context: flattenedPersonalContext, options: [{ label: 'Svizzera' }, { label: 'Italia' }] }))
      .toEqual({ value: 'Svizzera', source: 'identity' });
    expect(candidateAnswerForField(candidate, email)).toEqual({ value: candidate.identity.email, source: 'identity' });
    expect(candidateAnswerForField(candidate, repeatEmail)).toEqual({ value: candidate.identity.email, source: 'identity' });
    expect(candidateAnswerForField(candidate, emailConfirmationCheckbox)).toBeNull();
    expect(candidateAnswerForField(candidate, emailConfirmationSelect)).toBeNull();
    expect(candidateAnswerForField(candidate, street)).toEqual({ value: 'Via Esempio', source: 'identity' });
    expect(candidateAnswerForField(candidate, postcode)).toEqual({ value: '6830', source: 'identity' });
    expect(candidateAnswerForField(candidate, country)).toEqual({ value: 'Schweiz', source: 'identity' });
    expect(candidateAnswerForField({ ...candidate, identity: { ...candidate.identity, address: { street: '', postalCode: '', city: '', country: '' } } }, postcode))
      .toEqual({ value: '6830', source: 'identity' });
    expect(candidateAnswerForField({ ...candidate, profile: { ...candidate.profile, address: { ...candidate.profile.address, street: '12 Via Roma' } } }, { ...street, label: 'Street Name' }))
      .toEqual({ value: 'Via Roma', source: 'identity' });
    const guarded = guardPlan({ actions: [
      { fieldId: repeatEmail.id, action: 'fill', value: candidate.identity.email, document: 'none', source: 'identity', evidence: '' },
      { fieldId: street.id, action: 'fill', value: 'Via Esempio', document: 'none', source: 'identity', evidence: '' },
      { fieldId: postcode.id, action: 'fill', value: '6830', document: 'none', source: 'identity', evidence: '' },
      { fieldId: country.id, action: 'select', value: 'Italien', document: 'none', source: 'profile', evidence: '' },
    ], missingRequired: [] }, [repeatEmail, street, postcode, country], candidate);
    expect(guarded.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldId: repeatEmail.id, action: 'fill', value: candidate.identity.email }),
      expect.objectContaining({ fieldId: street.id, action: 'fill', value: 'Via Esempio' }),
      expect.objectContaining({ fieldId: postcode.id, action: 'fill', value: '6830' }),
      expect.objectContaining({ fieldId: country.id, action: 'select', value: 'Schweiz' }),
    ]));
    expect(guarded.missingRequired).toEqual([]);
  });

  it('keeps canonical phone and residence country ahead of stale portal answers', () => {
    const candidate = {
      identity: {
        phone: '+39 324 0753275',
        location: 'Brescia, Italia',
        address: { city: 'Brescia', country: 'Italia' },
      },
      profile: { location: 'Brescia, Italia', address: { city: 'Brescia', country: 'Italia' } },
      answers: {},
      portalQuestionsAnswered: [
        { question: 'Country Phone Code*', answer: 'Schweiz', source: 'answers' },
        { question: 'Telefon', answer: '+41 79 000 00 00', source: 'answers' },
        { question: 'Land/Region des Wohnorts', answer: 'Schweiz', source: 'answers' },
      ],
    };
    const phoneCountry = { kind: 'select', label: 'Country Phone Code*', options: [{ label: 'Schweiz' }, { label: 'Italien' }] };
    const phone = { kind: 'text', label: 'Telefon', options: [] };
    const residenceCountry = { kind: 'select', label: 'Land/Region des Wohnorts', options: [{ label: 'Schweiz' }, { label: 'Italien' }] };
    expect(candidateAnswerForQuestion(candidate, 'Country Phone Code*')).toBe('Italia');
    expect(candidateAnswerForQuestion(candidate, 'Telefon')).toBe('+39 324 0753275');
    expect(candidateAnswerForQuestion(candidate, 'Land/Region des Wohnorts')).toBe('Italia');
    expect(candidateAnswerForField(candidate, phoneCountry)).toEqual({ value: 'Italien', source: 'identity' });
    expect(candidateAnswerForField(candidate, phone)).toEqual({ value: '+39 324 0753275', source: 'identity' });
    expect(candidateAnswerForField(candidate, residenceCountry)).toEqual({ value: 'Italien', source: 'identity' });
  });

  it('resolves localized phone-country labels and formats split phone controls nationally', () => {
    expect(phoneCountryOptionLabel('Italia', ['Schweiz', 'Italia'])).toBe('Italia');
    expect(phoneCountryOptionLabel('+39 324 0753275', ['Schweiz', 'Italia'])).toBe('Italia');
    const phoneCountry = { id: 'phone-country', kind: 'select', label: 'Land', context: 'Phone · Mobile', form: 0, section: 'Contact', options: [] };
    const phone = { id: 'phone', kind: 'text', label: 'Phone', context: 'Phone · Mobile', form: 0, section: 'Contact', options: [] };
    expect(separatePhonePrefixMetadata(phone, [phoneCountry, phone], '+39 324 0753275'))
      .toEqual({ countryPrefix: '39', separateCountryCode: true });
    expect(separatePhonePrefixMetadata(phone, [phone], '+39 324 0753275')).toEqual({});
  });

  it('does not infer a country from an unrecognised province code alone', () => {
    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'test@example.com', phone: '' },
      profile: {
        location: 'San Juan (PR)',
        address: { street: 'Via Test 1', postalCode: '', city: 'San Juan (PR)', country: '' },
      },
    });
    expect(candidate.identity.address).toMatchObject({ postalCode: '', country: '' });
  });

  it('does not take a CAP from an employer address line in the CV', () => {
    expect(resolveResidenceAddress({}, '', 'Employer address: Via Roma 1, 43039').postalCode).toBe('');
  });

  it('deduces Germania from German postal/locality and unambiguous CV datelines without network lookup', () => {
    expect(resolveResidenceAddress({ street: 'Musterstrasse 10', postalCode: '72127', city: 'Kusterdingen', country: '' }, 'Kusterdingen'))
      .toMatchObject({ postalCode: '72127', city: 'Kusterdingen', country: 'Germania' });
    expect(resolveResidenceAddress({}, '', 'Sehr geehrte Damen und Herren,\nKusterdingen, 15. November 2026\nMax Mustermann'))
      .toMatchObject({ postalCode: '72127', city: 'Kusterdingen', country: 'Germania' });
    expect(residenceCountryCode('AT - Österreich')).toBe('AT');
    expect(residenceCountryCode('Fürstentum Liechtenstein')).toBe('LI');
  });

  it('deduplicates a portal question after an ATS changes its wording', () => {
    const questions = [
      { id: 'portal_old_address', source: 'portal', question: 'Qual è la tua via e il numero civico?' },
      { id: 'portal_new_address', source: 'portal', question: 'Rue et numéro' },
      { id: 'school', source: 'portal', question: 'In quale scuola sei attualmente?' },
      { id: 'rule', source: 'rule', question: 'Qual è la tua via e il numero civico?' },
    ];
    expect(dedupePortalQuestions(questions).map((question) => question.id)).toEqual(['portal_old_address', 'school', 'rule']);
  });

  it('keeps same-label portal questions and answers independent by fieldset context', () => {
    const residence = { id: portalQuestionId('CAP', 'Dati anagrafici · Indirizzo · CAP'), source: 'portal', question: 'CAP', context: 'Dati anagrafici · Indirizzo · CAP', required: true, type: 'text', options: [] };
    const employer = { id: portalQuestionId('CAP', 'Esperienza professionale · Datore di lavoro · Indirizzo · CAP'), source: 'portal', question: 'CAP', context: 'Esperienza professionale · Datore di lavoro · Indirizzo · CAP', required: true, type: 'text', options: [] };
    expect(portalQuestionId('CAP', ' Residence ')).toBe(portalQuestionId('cap', 'residence'));
    expect(portalQuestionKey('CAP', 'Residence')).toBe(portalQuestionKey('CAP (obbligatorio)', ' residence '));
    expect(portalQuestionKey('CAP', residence.context)).not.toBe(portalQuestionKey('CAP', employer.context));
    expect(portalQuestionKey('Country code', 'Phone · Mobile')).not.toBe(portalQuestionKey('Country code', 'Phone · Home'));
    expect(residence.id).not.toBe(employer.id);
    expect(dedupePortalQuestions([residence, employer])).toEqual([residence, employer]);

    const candidate = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      profile: { address: { street: '', postalCode: '', city: '', country: '' } },
      answers: { [residence.id]: '43039', [employer.id]: '9999' },
      portalQuestions: [residence, employer],
    });
    expect(candidate.portalQuestionsAnswered).toEqual(expect.arrayContaining([
      expect.objectContaining({ question: 'CAP', context: residence.context, answer: '43039' }),
      expect.objectContaining({ question: 'CAP', context: employer.context, answer: '9999' }),
    ]));
    expect(candidateAnswerForField(candidate, { label: 'CAP', context: residence.context, options: [] })).toEqual({ value: '43039', source: 'answers' });
    expect(candidateAnswerForField(candidate, { label: 'CAP', context: employer.context, options: [] })).toEqual({ value: '9999', source: 'answers' });
  });

  it('derives an age threshold only from the explicit date of birth', () => {
    const question = 'Hai meno di 26 anni?';
    const field = { id: 'age', kind: 'select', label: question, required: true, options: [{ label: 'Sì' }, { label: 'No' }] };
    const candidate = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      profile: { dateOfBirth: '2002-01-01' },
    });
    expect(ageAt('13/11/2001', new Date('2026-10-07T00:00:00Z'))).toBe(24);
    expect(ageAt('07.10.2000', new Date('2026-10-07T00:00:00Z'))).toBe(26);
    expect(questionTopic(question)).toBe('age_under_26');
    expect(questionTopic('Hai meno di 26 anni di esperienza?')).toBe('');
    expect(candidateAnswerForField(candidate, field)).toEqual({ value: 'Sì', source: 'profile' });
    expect(autoAnswersForPortalQuestions({
      questions: [{ id: 'age', source: 'portal', question, required: true, type: 'choice', options: ['Sì', 'No'] }],
      candidate,
      answers: {},
    })).toEqual({ age: 'Sì' });
    const oldAddress = { id: 'portal_qual_e_la_tua_via_e_il_numero_civico', source: 'portal', question: 'Qual è la tua via e il numero civico?', required: true, type: 'text', options: [] };
    const renamedAddress = { id: 'portal_qual_e_la_via_e_il_numero_civico', source: 'portal', question: 'Qual è la via e il numero civico?', required: true, type: 'text', options: [] };
    const addressCandidate = candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      answers: { [oldAddress.id]: 'Via Test 1' },
      portalQuestions: [oldAddress, renamedAddress],
    });
    expect(autoAnswersForPortalQuestions({
      questions: [oldAddress, renamedAddress],
      candidate: addressCandidate,
      answers: { [oldAddress.id]: 'Via Test 1' },
    })).toEqual({ [renamedAddress.id]: 'Via Test 1' });
    expect(candidateAnswerForField(candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      profile: { dateOfBirth: '1990-01-01' },
    }), field)).toEqual({ value: 'No', source: 'profile' });
    expect(candidateAnswerForField(candidateForForm({
      identity: { name: 'Maria Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '' },
      profile: {},
    }), field)).toBeNull();

    const guarded = guardPlan({ actions: [], missingRequired: [] }, [field], candidate);
    expect(guarded.actions).toEqual([expect.objectContaining({ fieldId: 'age', value: 'Sì', source: 'profile' })]);
    expect(guarded.missingRequired).toEqual([]);
  });

  it('reuses a saved semantic answer when the portal changes the question id', () => {
    const out = autoAnswersForPortalQuestions({
      questions: [{ id: 'new-age', source: 'portal', required: true, type: 'yes_no', question: 'Meno di 26 anni?', options: ['Sì', 'No'] }],
      candidate: { profile: {}, portalQuestionsAnswered: [{ question: 'Are you under 26?', answer: 'Yes' }] },
      answers: {},
    });
    expect(out).toEqual({ 'new-age': 'Sì' });

    const field = { id: 'new-address', kind: 'text', label: 'Qual è la via e il numero civico?', required: true, options: [] };
    expect(candidateAnswerForField({
      profile: {},
      portalQuestionsAnswered: [{ question: 'Qual è la tua via e il numero civico?', answer: 'Via Test 1' }],
    }, field)).toEqual({ value: 'Via Test 1', source: 'answers' });

    expect(candidateAnswerForField({
      profile: {},
      answers: { portal_qual_e_la_via_e_il_numero_civico: 'Via Test 1' },
    }, { ...field, id: 'portal_qual_e_la_tua_via_e_il_tuo_numero_civico', label: 'Qual è la tua via e il tuo numero civico?' }))
      .toEqual({ value: 'Via Test 1', source: 'answers' });
    expect(answeredByCandidate({
      answers: { portal_qual_e_la_tua_via_e_il_tuo_numero_civico: 'Via Test 1' },
      portalQuestionsAnswered: [],
    }, 'Qual è la tua via e il numero civico?', 'Via Test 1')).toBe(true);

    // Rolex/SuccessFactors exposes the same combined field in French as
    // «Rue et numéro»; it must reuse the saved Italian portal answer.
    expect(questionTopic('Rue et numéro')).toBe('address');
    expect(candidateAnswerForField({
      answers: { portal_qual_e_la_tua_via_e_il_numero_civico: 'Via Test 1' },
      portalQuestionsAnswered: [],
    }, { id: 'street-number', kind: 'text', label: 'Rue et numéro', required: true, options: [] }))
      .toEqual({ value: 'Via Test 1', source: 'answers' });
  });

  it('uses the alias as the e-mail and keeps sensitive data only from the candidate', () => {
    const candidate = candidateForForm({
      identity: { name: 'Maria Anna Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '+41 79 000 00 00' },
      profile: {
        location: 'Como', workPermit: '', experience: [{ role: 'Infermiera', employer: 'Clinica' }],
        address: { street: 'Via Roma 1', postalCode: '22100', city: 'Como', country: 'Italia' }, nationality: 'italiana',
      },
      answers: { work_permit: 'G', portal_start_date: '1.12.2026' },
      draft: { formAnswers: [{ key: 'motivationShort', value: 'Motivo' }], coverLetter: { text: 'Lettera' } },
      portalQuestions: [{ id: 'portal_start_date', question: 'Start date?' }],
    });
    expect(candidate.identity).toMatchObject({ firstName: 'Maria Anna', lastName: 'Rossi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch' });
    // A surname keeps the particles that open it (a real order of 2026-10-07 typed the particle as a given
    // name); the split the candidate chose on the review page wins.
    const named = (identity: any) => candidateForForm({ identity: { email: 'a@example.com', phone: '', ...identity } }).identity;
    expect(named({ name: 'Amina El Amrani' })).toMatchObject({ fullName: 'Amina El Amrani', firstName: 'Amina', lastName: 'El Amrani' });
    expect(named({ name: 'Maria De Luca' })).toMatchObject({ firstName: 'Maria', lastName: 'De Luca' });
    expect(named({ name: 'Amina El Amrani', firstName: 'Amina El', lastName: 'Amrani' })).toMatchObject({ firstName: 'Amina El', lastName: 'Amrani' });
    expect(named({ name: 'Maria' })).toMatchObject({ firstName: 'Maria', lastName: '' });
    expect(candidate.identity.address).toEqual({ street: 'Via Roma 1', postalCode: '22100', city: 'Como', country: 'Italia' });
    expect(candidate.profile).toMatchObject({ nationality: 'italiana', dateOfBirth: '' });
    expect(candidate.portalQuestionsAnswered).toEqual([{ question: 'Start date?', answer: '1.12.2026', source: 'answers' }]);
    expect(candidate.texts).toMatchObject({ motivationShort: 'Motivo', coverLetter: 'Lettera' });
  });

  it('masks the address, birth date and nationality read from the CV in the Actions log', () => {
    const profile = { address: { street: 'Via Roma 1', postalCode: '22100', city: 'Como', country: 'Italia' }, dateOfBirth: '01.01.1990', nationality: 'italiana' };
    expect(personalValuesOf({}, profile)).toEqual(expect.arrayContaining(['Via Roma 1', '22100', 'Como', '01.01.1990', 'italiana']));
  });

  it('recognises next, submit, confirmation and validation in four languages', () => {
    for (const text of ['Next', 'Weiter', 'Avanti', 'Suivant', 'Save and continue']) expect(NEXT_RE.test(text)).toBe(true);
    for (const text of ['Submit application', 'Bewerbung absenden', 'Ihre Bewerbung einreichen', 'Invia candidatura', 'Envoyer ma candidature', 'Postuler', 'Postuler à cette offre']) expect(SUBMIT_RE.test(text)).toBe(true);
    // Giro di prova 2026-10-01: JOIN's review page ends with «Conferma e applica».
    for (const text of ['Conferma e applica', 'Confirm and apply', 'Bestätigen und bewerben', 'Confirmer et postuler', 'Candidati', 'Inviare']) expect(SUBMIT_RE.test(text)).toBe(true);
    for (const text of ['Continua', 'Continuer à postuler', 'Indietro', 'Modifica', 'Applica filtro', 'Inviare i documenti']) expect(SUBMIT_RE.test(text)).toBe(false);
    // Review of #10725: the whole label, so a filter control is never the submission.
    for (const text of ['Conferma e applica filtro', 'Confirm and apply filters', 'Bestätigen und bewerben später']) expect(SUBMIT_RE.test(text)).toBe(false);
    for (const text of ['Conferma e applica →', 'Confirm and submit']) expect(SUBMIT_RE.test(text)).toBe(true);
    for (const text of ['Indicare la data nel formato indicato.', 'Inserire la data nel formato corretto.', 'Datum im angegebenen Format']) expect(VALIDATION_RE.test(text)).toBe(true);
    for (const text of ['Thank you for applying!', 'Vielen Dank für Ihre Bewerbung', 'La candidatura è stata inviata', 'Votre candidature a bien été envoyée']) expect(CONFIRM_RE.test(text)).toBe(true);
    // The same thanks in more words (an ATS in English, 2026-10-03).
    for (const text of ['Thank you very much for your application', 'Many thanks for your application!']) expect(CONFIRM_RE.test(text)).toBe(true);
    for (const text of [
      'Ihre Bewerbung auf das Stellenangebot 1234 – Logistiker/in (70%) wurde erfolgreich gesendet.',
      'Deine Bewerbung auf das Stellenangebot TEST-42 – Lagerist wurde übermittelt.',
    ]) expect(CONFIRM_RE.test(text)).toBe(true);
    for (const text of [
      'Ihre persönlichen Angaben wurden gespeichert.',
      'Ihre Bewerbung auf das Stellenangebot 1234 – Logistiker/in wurde nicht gesendet.',
      'Ihre Bewerbung auf das Stellenangebot 1234 wurde nicht gesendet. Eine andere Bewerbung wurde erfolgreich gesendet.',
      'Ihre Bewerbung auf das Stellenangebot 1234 wurde nicht gesendet aber eine andere wurde erfolgreich gesendet.',
      'Seine Bewerbung auf das Stellenangebot 1234 wurde erfolgreich gesendet.',
    ]) expect(CONFIRM_RE.test(text)).toBe(false);
    // JOIN says "du"/"tu".
    for (const text of ['Grazie per esserti candidato!', 'La ringraziamo per la sua candidatura', 'Vielen Dank für deine Bewerbung']) expect(CONFIRM_RE.test(text)).toBe(true);
    expect(VALIDATION_RE.test('Dieses Feld ist ein Pflichtfeld')).toBe(true);
    expect(findButton([{ id: 'b1', text: 'Cancel' }, { id: 'b2', text: 'Weiter' }], NEXT_RE)).toEqual({ id: 'b2', text: 'Weiter' });
    // RhB's exact final label must not depend on a model naming the button.
    for (const text of ['Senden', 'senden', 'SENDEN']) expect(SUBMIT_RE.test(text)).toBe(true);
    expect(SUBMIT_RE.test('Abschicken')).toBe(true);
    for (const text of ['Nicht senden', 'Senden an einen Freund', 'Unterlagen senden']) expect(SUBMIT_RE.test(text)).toBe(false);
    expect(findButton([{ id: 'rhb', text: 'Senden', disabled: false }], SUBMIT_RE)?.id).toBe('rhb');
    const amagForm = {
      fields: ['cv_lebenslauf', 'Appellativo', 'Nome *', 'Cognome *', 'Via', 'NPA', 'Località *', 'Data di nascita (GG.MM.AAAA) *', 'Telefono *', 'E-Mail *', "Ripetere l'E-Mail *", 'Come sono venuto a conoscenza del lavoro?', 'I tuoi 3 motivi', "Cos'altro vorresti dirci...", 'Attuale periodo di preavviso *', 'Comunicazione via WhatsApp *', 'Foto', 'Curriculum vitae *', 'Documenti completi', 'Attestati', 'Diplomi', 'Privacy', 'Website', 'Grado di occupazione desiderato *'].map((label, index) => ({ id: `amag-${index}`, label, required: /\*/.test(label) })),
      buttons: ['CV-Upload', 'Candidarsi con profilo finest jobs', 'Candidarsi con profilo XING', 'Candidarsi con profilo LinkedIn', '« indietro', 'Inviare', 'Impostazioni cookie'].map((text, index) => ({ id: `amag-button-${index}`, text, disabled: false })),
    };
    expect(amagForm.fields).toHaveLength(24);
    expect(findButton(amagForm.buttons, SUBMIT_RE)).toMatchObject({ text: 'Inviare' });
    // A disabled submit (required fields still empty) is not clicked, but the runner can see it.
    const disabled = [{ id: 'b3', text: 'Bewerbung senden', disabled: true }];
    expect(findButton(disabled, SUBMIT_RE)).toBeNull();
    expect(findButton(disabled, SUBMIT_RE, { includeDisabled: true })).toEqual(disabled[0]);
    // Of two controls with the same name the page's own comes before the site header's (fields.mjs `chrome`),
    // which is pressed only when nothing else answers to the name, or the page's one is disabled.
    const signIn = [{ id: 'h1', text: 'Sign In', chrome: true }, { id: 'c1', text: 'Create Account' }, { id: 'c2', text: 'Sign In' }];
    expect(findButton(signIn, /^sign in$/i)).toEqual(signIn[2]);
    expect(findButton(signIn.slice(0, 2), /^sign in$/i)).toEqual(signIn[0]);
    expect(findButton([signIn[0], { ...signIn[2], disabled: true }], /^sign in$/i)).toEqual(signIn[0]);
    // A search box is answered when its chosen value names what would be typed (Workday's phone code: «+41»
    // typed, «Switzerland (+41)» chosen); another country's code, an empty box or an empty answer are not.
    expect(searchHolds('Switzerland (+41)', '+41')).toBe(true);
    expect(searchHolds(' switzerland  (+41) ', 'Switzerland')).toBe(true);
    expect(searchHolds('United States of America (+1)', '+41')).toBe(false);
    expect(searchHolds('', '+41')).toBe(false);
    expect(searchHolds('Switzerland (+41)', '')).toBe(false);
    expect(slugId('Wann können Sie beginnen?')).toBe('wann_konnen_sie_beginnen');
    expect(WAVE1_CHANNELS.has('workday')).toBe(true);
    expect(WAVE1_CHANNELS.has('manatal')).toBe(true);
    expect(PREREAD_CHANNELS.has('manatal')).toBe(true);
    expect(WAVE1_CHANNELS.has('linkedin')).toBe(false);
  });

  it('recognises a resumed SuccessFactors OTP page with its code field and Continue button', () => {
    const otpPage = {
      fields: [{ id: 'otp', kind: 'text', inputType: 'text', label: '*Code confidentiel:', required: true }],
      buttons: [{ id: 'continue', text: 'Continuer' }],
      text: '',
    };
    expect(isOtpVerificationPage(otpPage, 'career5.successfactors.eu', { verifiedAt: null })).toBe(true);
    // Loading must win over the generic "successfully" match while the OTP
    // request is still in flight, even if the transient snapshot has no fields.
    expect(verificationOutcome({
      errors: ['Chargement en cours…'],
      text: 'Code successfully sent',
      fields: [],
    })).toBe('pending');
    expect(isOtpVerificationPage(otpPage, 'career5.successfactors.eu', { verifiedAt: 1 })).toBe(false);
    expect(isOtpVerificationPage(otpPage, 'sunrise.wd3.myworkdayjobs.com', { verifiedAt: null })).toBe(false);
    expect(isOtpVerificationPage({ ...otpPage, buttons: [] }, 'career5.successfactors.eu', { verifiedAt: null })).toBe(false);
  });

  it('keeps a resumed OTP page pending while SuccessFactors reports that it is loading', () => {
    const otpPage = {
      fields: [{ id: 'otp', kind: 'text', inputType: 'text', label: '*Code confidentiel:', required: true }],
      buttons: [{ id: 'continue', text: 'Continuer' }],
      text: 'Chargement en cours…',
    };
    expect(isOtpVerificationPage(otpPage, 'career5.successfactors.eu', { verifiedAt: null })).toBe(true);
    expect(verificationIsPending(otpPage)).toBe(true);
    expect(verificationIsPending({ ...otpPage, text: 'Le code est incorrect' })).toBe(false);
    // During the post-OTP route change SuccessFactors can briefly expose a
    // blank document; it is loading, not evidence that verification failed.
    expect(verificationIsPending({ fields: [], buttons: [], errors: [], text: '' })).toBe(true);
    expect(verificationIsPending({ fields: [], buttons: [], errors: [], text: 'Benvenuto' })).toBe(false);
  });
});

// Owner decisions of 2026-10-03 (P4, decision 9): the planner gets the Swiss status as a sentence, the guard reads
// permit, work-authorisation, nationality and citizenship fields in four languages, and a code rule picks the one
// option that says exactly the candidate's status.
describe('portal: the candidate’s Swiss status and nationality', () => {
  const identity = { name: 'Giulia Verdi', email: 'c-abcdefghjk@candidature.frontaliereticino.ch', phone: '+39 333 000 0000' };
  const candidate = (profile: Record<string, any> = {}, answers: Record<string, string> = {}, portalQuestions: any[] = []) => candidateForForm({ identity, profile, answers, portalQuestions, language: 'de' });
  const select = (fieldId: string, value: string, source = 'rule') => ({ fieldId, action: 'select', value, document: 'none', source, evidence: '' });
  const permitField = (label: string, options: string[]) => ({ id: 'p1', kind: 'select', label, required: true, options: options.map((option) => ({ label: option })) });

  it('reads permit, work-authorisation, nationality and citizenship fields as sensitive, never a licence or a country', () => {
    for (const label of ['Nazionalità', 'Cittadinanza', 'Arbeitserlaubnis', 'Are you legally authorised to work in Switzerland?', 'Do you have the right to work in Switzerland?',
      'Will you require sponsorship?', 'Avez-vous un permis de travail valable en Suisse ?', 'Staatsangehörigkeit', 'Citizenship', 'Qual è il suo stato di autorizzazione al lavoro per Svizzera?']) {
      expect([label, SENSITIVE.test(label)]).toEqual([label, true]);
    }
    for (const label of ['Permis de conduire', 'Country', 'E-Mail-Adresse', 'Email address']) expect([label, SENSITIVE.test(label)]).toEqual([label, false]);
    expect(SENSITIVE.test('email e nazionalità')).toBe(true);
    expect(SENSITIVE.test('E-Mail-Adresse (required)')).toBe(false);
    expect(SENSITIVE.test('Email address (obligatoire)')).toBe(false);
  });

  it('never ticks a consent that also declares a work authorisation or a citizenship', () => {
    const box = (label: string) => ownConsent({ kind: 'checkbox', required: true, label });
    expect(box('Ich habe eine gültige Arbeitserlaubnis und akzeptiere die Datenschutzerklärung')).toBe(false);
    expect(box('I am authorised to work in Switzerland and accept the privacy policy')).toBe(false);
    expect(box('Ho la cittadinanza svizzera e accetto l’informativa privacy')).toBe(false);
    expect(box('Ho letto l’informativa privacy e acconsento al trattamento dei dati')).toBe(true);
    expect(box('Do il permesso al trattamento dei dati')).toBe(true);
  });

  it('picks the one option that says exactly the status the candidate chose, whatever the plan chose', () => {
    const field = permitField('Arbeitsbewilligung *', ['B (Aufenthalter)', 'C (Niedergelassene)', 'G (Grenzgänger)', 'Schweizer/in']);
    const picked = guardPlan({ actions: [select('p1', 'B (Aufenthalter)')], missingRequired: [] }, [field], candidate({ permitStatus: 'permit_g' }));
    expect(picked).toEqual({ actions: [select('p1', 'G (Grenzgänger)')], missingRequired: [] });
    const asked = guardPlan({ actions: [], missingRequired: [{ fieldId: 'p1', question: 'Bewilligung?', why: '', type: 'choice', options: [] }] }, [field], candidate({ permitStatus: 'permit_g' }));
    expect(asked).toEqual({ actions: [select('p1', 'G (Grenzgänger)')], missingRequired: [] });
    // «none» is a status too: the option that says no permit is held.
    const none = guardPlan({ actions: [], missingRequired: [] }, [permitField('Bewilligung', ['Keine', 'B', 'G'])], candidate({ permitStatus: 'none' }));
    expect(none.actions).toEqual([select('p1', 'Keine')]);
    // A field that asks what the candidate needs is never answered by the code, nor two options that say the same.
    expect(guardPlan({ actions: [], missingRequired: [] }, [permitField('Welche Bewilligung benötigen Sie?', ['Keine', 'B', 'G'])], candidate({ permitStatus: 'none' })).actions).toEqual([]);
    expect(guardPlan({ actions: [], missingRequired: [] }, [permitField('Bewilligung', ['G (Grenzgänger)', 'Ausweis G EU/EFTA'])], candidate({ permitStatus: 'permit_g' })).actions).toEqual([]);
  });

  it('does not turn a conditional stored permit into a native held-permit selection', () => {
    const field = permitField('Work permit', ['B', 'C']);
    const guarded = guardPlan({ actions: [select('p1', 'B', 'profile')], missingRequired: [] }, [field], candidate({ workPermit: 'B (will be sponsored by employer)' }));
    expect(guarded.actions).toEqual([]);
    expect(guarded.missingRequired.map((item: any) => item.fieldId)).toEqual(['p1']);
  });

  it('keeps a permit answer only when it names the candidate’s own status, never a «Ja» that occurs in the data', () => {
    const question = 'Haben Sie eine gültige Arbeitsbewilligung?';
    const yesNo = permitField(question, ['Ja', 'Nein']);
    // «Ja» answers another question of the candidate: the substring rule read it as backing this one.
    for (const permitStatus of ['none', 'permit_b']) {
      const guarded = guardPlan({ actions: [select('p1', 'Ja', 'answers')], missingRequired: [] }, [yesNo], candidate({ permitStatus }, { portal_fuehrerschein: 'Ja' }));
      const expected = permitStatus === 'none' ? select('p1', 'Nein') : select('p1', 'Ja');
      expect([permitStatus, guarded.actions, guarded.missingRequired]).toEqual([permitStatus, [expected], []]);
    }
    // The candidate's own answer to this very question.
    const answered = candidate({ permitStatus: 'none' }, { portal_bewilligung: 'Ja' }, [{ id: 'portal_bewilligung', question }]);
    expect(guardPlan({ actions: [select('p1', 'Ja', 'answers')], missingRequired: [] }, [yesNo], answered).actions).toEqual([select('p1', 'Ja', 'answers')]);
    // A CV-only permit is not confirmation of a permit held today.
    const gb = permitField('Work permit', ['G', 'B']);
    const cvOnly = guardPlan({ actions: [select('p1', 'G', 'profile')], missingRequired: [] }, [gb], candidate({ workPermit: 'Permesso G' }));
    expect(cvOnly.actions).toEqual([]);
    expect(cvOnly.missingRequired.map((item: any) => item.fieldId)).toEqual(['p1']);
    expect(guardPlan({ actions: [select('p1', 'G', 'profile')], missingRequired: [] }, [gb], candidate({})).missingRequired.map((item: any) => item.fieldId)).toEqual(['p1']);
    // A text field filled with the candidate's own statement.
    const text = { id: 't1', kind: 'text', label: 'Aufenthaltsstatus', required: true };
    const fill = { fieldId: 't1', action: 'fill', value: permitStatement('permit_b', 'de'), document: 'none', source: 'rule', evidence: '' };
    expect(guardPlan({ actions: [fill], missingRequired: [] }, [text], candidate({ permitStatus: 'permit_b' })).actions).toEqual([fill]);
    expect(candidateAnswerForField({ profile: { permitStatus: 'permit_b' }, answers: {} }, { kind: 'text', label: 'Work permit', options: [] }))
      .toEqual({ value: 'permit_b', source: 'profile' });
    expect(candidateAnswerForField({ profile: {}, answers: { work_permit: 'permit_g' } }, { kind: 'text', label: 'Work permit', options: [] }))
      .toEqual({ value: 'permit_g', source: 'answers' });
    expect(candidateAnswerForField(
      { profile: { workPermit: 'Permesso B' }, answers: {} },
      { kind: 'text', label: 'Work permit', options: [] },
    )).toBeNull();
  });

  it('maps a held permit to the positive answer when an ATS qualifies its negative choices', () => {
    const field = permitField('Do you hold a valid work permit for Switzerland?', [
      'Yes',
      'No, I would have to apply as EU/EFTA citizen',
      'No, I would have to apply as non EU/EFTA citizen',
    ]);
    const held = candidate({ permitStatus: 'permit_g' });
    const fromPlan = guardPlan({ actions: [select('p1', 'G Permit', 'profile')], missingRequired: [] }, [field], held);
    expect(fromPlan.actions).toEqual([select('p1', 'Yes')]);
    expect(fromPlan.missingRequired).toEqual([]);

    const unrecognized = { identity, profile: {}, answers: {}, swissStatus: { code: 'pending', statement: 'Yes' } };
    expect(candidateAnswerForField(unrecognized, field)).toBeNull();
    expect(guardPlan({ actions: [select('p1', 'Yes')], missingRequired: [] }, [field], unrecognized).actions).toEqual([]);

    // SuccessFactors can expose the same combobox before its lazy list has
    // been read.  The status still maps to the localized boolean answer, so
    // the agent never sends «G Permit» to a yes/no control.
    const unread = guardPlan(
      { actions: [select('p1', 'G Permit', 'profile')], missingRequired: [] },
      [{ ...field, options: [] }],
      held,
    );
    expect(unread.actions).toEqual([select('p1', 'Yes')]);
    expect(unread.missingRequired).toEqual([]);

    const italian = permitField('Hai un permesso svizzero valido?', [
      'Sì',
      'No, dovrei fare domanda come cittadino UE/AELS',
    ]);
    expect(guardPlan({ actions: [], missingRequired: [] }, [italian], held).actions).toEqual([select('p1', 'Sì')]);

    const french = permitField('Êtes-vous autorisé à travailler en Suisse ?', ['Oui', 'Non']);
    expect(guardPlan({ actions: [], missingRequired: [] }, [french], held).actions).toEqual([select('p1', 'Oui')]);

    const frenchEstCe = permitField('Est-ce que vous détenez un permis suisse ?', ['Oui', 'Non']);
    expect(guardPlan({ actions: [], missingRequired: [] }, [frenchEstCe], held).actions).toEqual([select('p1', 'Oui')]);

    const germanRelative = permitField('Haben Sie eine Arbeitserlaubnis, die vom Kanton erteilt wurde?', ['Ja', 'Nein']);
    expect(guardPlan({ actions: [], missingRequired: [] }, [germanRelative], held).actions).toEqual([select('p1', 'Ja')]);

    for (const label of ['¿Tienes un permiso de conducir?', '¿Tienes un permiso de conducción?', '¿Tienes un permiso de conduccion?']) {
      const drivingPermit = permitField(label, ['Sí', 'No']);
      expect(guardPlan({ actions: [], missingRequired: [] }, [drivingPermit], held).actions).toEqual([]);
    }

    for (const label of ['Est-ce que tu as un permis suisse ?', 'Est-ce que tu es autorisé à travailler en Suisse ?']) {
      const informalFrench = permitField(label, ['Oui', 'Non']);
      expect(guardPlan({ actions: [], missingRequired: [] }, [informalFrench], held).actions).toEqual([select('p1', 'Oui')]);
    }

    for (const label of ['Avez-vous obtenu une autorisation de travail ?', 'Est-ce que tu as reçu un permis suisse ?']) {
      const historyQuestion = permitField(label, ['Oui', 'Non']);
      const result = guardPlan({ actions: [select('p1', 'Oui', 'profile')], missingRequired: [] }, [historyQuestion], held);
      expect(result.actions).toEqual([]);
      expect(result.missingRequired.map((item: any) => item.fieldId)).toContain('p1');
    }

    for (const label of ['Avez-vous le droit de travailler en Suisse ?', 'Est-ce que tu es en possession d’un permis suisse ?']) {
      const rightToWorkFrench = permitField(label, ['Oui', 'Non']);
      expect(guardPlan({ actions: [], missingRequired: [] }, [rightToWorkFrench], held).actions).toEqual([select('p1', 'Oui')]);
    }

    const italianDeclarative = permitField('Sei autorizzato a lavorare in Svizzera?', ['Sì', 'No']);
    expect(guardPlan({ actions: [], missingRequired: [] }, [italianDeclarative], held).actions).toEqual([select('p1', 'Sì')]);

    for (const label of [
      '¿Tienes permiso de trabajo en Suiza?',
      '¿Tiene permiso de trabajo en Suiza?',
      '¿Tiene usted permiso de trabajo en Suiza?',
      '¿Está usted autorizado para trabajar?',
      '¿Está autorizado para trabajar?',
      'Permiso de trabajo: ¿Está usted autorizado para trabajar?',
    ]) {
      const spanish = permitField(label, ['Sí', 'No']);
      expect(guardPlan({ actions: [], missingRequired: [] }, [spanish], held).actions).toEqual([select('p1', 'Sí')]);
    }

    for (const label of [
      'Currently, do you hold a valid work permit for Switzerland?',
      'Please confirm whether you currently hold a valid work permit for Switzerland.',
      'Work permit: do you currently hold a valid permit?',
      'Do you have a work permit before starting work?',
      'Work authorization — Do you currently have a permit?',
      'Work authorization — Currently, do you hold a valid work permit?',
      'Do you have a work permit before you start work?',
      'Are you legally allowed to work in Switzerland?',
      'Are you legally able to work in Switzerland?',
      'Are you legally authorized to work in Switzerland?',
      'Are you currently permitted to work in Switzerland?',
      'Are you entitled to be employed in Switzerland?',
      'Before starting work, are you legally authorized to work in Switzerland?',
      'Before starting work, do you currently hold a valid work permit?',
      'Do you currently hold a work permit issued by the canton?',
      'Are you eligible to work in Switzerland?',
    ]) {
      const english = permitField(label, ['Yes', 'No']);
      expect(guardPlan({ actions: [], missingRequired: [] }, [english], held).actions).toEqual([select('p1', 'Yes')]);
    }

    const spanishNeed = permitField('¿Necesitas un permiso de trabajo en Suiza?', ['Sí', 'No']);
    expect(guardPlan({ actions: [], missingRequired: [] }, [spanishNeed], held).actions).toEqual([]);

    for (const label of [
      'Est-ce que tu es capable de fournir une preuve de ton autorisation de travail ?',
      'Est-ce que tu es en possession d’une preuve de ton autorisation de travail ?',
      'Have you received proof of your work authorization?',
      'Are you authorized to provide proof of your work authorization?',
      'Êtes-vous autorisé à fournir des documents pour prouver votre autorisation de travail ?',
      'Est-ce que tu es en possession d’une pièce justificative de ton autorisation de travail ?',
      'Sei autorizzato a fornire documentazione del tuo permesso?',
      '¿Estás autorizado a proporcionar documentación sobre tu permiso?',
      '¿Estás autorizado a entregar un justificante de tu permiso de trabajo?',
      'Are you authorized to provide the paperwork for your work permit?',
      'Haben Sie die Unterlagen für Ihre Arbeitserlaubnis?',
      'Haben Sie einen Beleg für Ihre Arbeitserlaubnis?',
      'Sei autorizzato a presentare l’attestato del tuo permesso?',
      '¿Estás autorizado a presentar los papeles de tu permiso?',
    ]) {
      const evidenceQuestion = permitField(label, ['Oui', 'Non']);
      expect(guardPlan({ actions: [select('p1', 'Oui', 'answers')], missingRequired: [] }, [evidenceQuestion], held).actions).toEqual([]);
    }
  });

  it('does not preserve a boolean prefill as the answer to which permit the candidate holds', () => {
    const candidateWithPermit = { identity, profile: {}, answers: { work_permit: 'Permesso G' } };
    const field = {
      id: 'p1', kind: 'text', label: 'Which work authorization do you hold?', required: true, value: 'Yes',
      options: [{ label: 'Permesso G' }, { label: 'Permesso B' }],
    };
    expect(guardPlan({ actions: [], missingRequired: [] }, [field], candidateWithPermit).actions)
      .toEqual([{ fieldId: 'p1', action: 'select', value: 'Permesso G', document: 'none', source: 'answers', evidence: '' }]);

    const yesNo = { ...field, label: 'Do you hold a valid work permit for Switzerland?', options: [{ label: 'Yes' }, { label: 'No' }] };
    expect(guardPlan({ actions: [], missingRequired: [] }, [yesNo], candidateWithPermit).actions).toEqual([]);
  });

  it('does not convert a confirmed permit to Yes/No for a question asking which permit', () => {
    const candidateWithPermit = { identity, profile: {}, answers: { work_permit: 'Permesso G' } };
    const category = permitField('Which work authorization do you hold?', ['Yes', 'No']);
    const rejected = guardPlan({ actions: [select('p1', 'Yes', 'answers')], missingRequired: [] }, [category], candidateWithPermit);
    expect(rejected.actions).toEqual([]);
    expect(rejected.missingRequired.map((item: any) => item.fieldId)).toContain('p1');

    const indirect = permitField('Do you know which work authorization you hold?', ['Yes', 'No']);
    const indirectResult = guardPlan({ actions: [select('p1', 'Yes', 'answers')], missingRequired: [] }, [indirect], candidateWithPermit);
    expect(indirectResult.actions).toEqual([]);
    expect(indirectResult.missingRequired.map((item: any) => item.fieldId)).toContain('p1');

    const application = permitField('Do you have to apply for a work permit?', ['Yes', 'No']);
    const applicationResult = guardPlan({ actions: [select('p1', 'Yes', 'answers')], missingRequired: [] }, [application], candidateWithPermit);
    expect(applicationResult.actions).toEqual([]);
    expect(applicationResult.missingRequired.map((item: any) => item.fieldId)).toContain('p1');

    for (const label of ['Do you have an application for a work permit?', 'Are you able to provide proof of your work authorization?']) {
      const nonStatusQuestion = permitField(label, ['Yes', 'No']);
      const result = guardPlan({ actions: [select('p1', 'Yes', 'answers')], missingRequired: [] }, [nonStatusQuestion], candidateWithPermit);
      expect(result.actions).toEqual([]);
      expect(result.missingRequired.map((item: any) => item.fieldId)).toContain('p1');
    }

    const germanApplication = permitField('Haben Sie einen Antrag auf Arbeitserlaubnis?', ['Ja', 'Nein']);
    const germanResult = guardPlan({ actions: [select('p1', 'Ja', 'answers')], missingRequired: [] }, [germanApplication], candidateWithPermit);
    expect(germanResult.actions).toEqual([]);
    expect(germanResult.missingRequired.map((item: any) => item.fieldId)).toContain('p1');

    const request = permitField('Are you authorized to request a work permit?', ['Yes', 'No']);
    const requestResult = guardPlan({ actions: [select('p1', 'Yes', 'answers')], missingRequired: [] }, [request], candidateWithPermit);
    expect(requestResult.actions).toEqual([]);
    expect(requestResult.missingRequired.map((item: any) => item.fieldId)).toContain('p1');

    for (const label of ['Are you eligible to request a work permit?', 'Are you eligible to apply for a work permit?']) {
      const eligibleToRequest = permitField(label, ['Yes', 'No']);
      const result = guardPlan({ actions: [select('p1', 'Yes', 'answers')], missingRequired: [] }, [eligibleToRequest], candidateWithPermit);
      expect(result.actions).toEqual([]);
      expect(result.missingRequired.map((item: any) => item.fieldId)).toContain('p1');
    }

    const noCurrentPermit = candidate({ permitStatus: 'none' });
    for (const { label, options, negative } of [
      { label: 'Have you ever received a work permit?', options: ['Yes', 'No'], negative: 'No' },
      { label: 'Have you ever possessed a work permit?', options: ['Yes', 'No'], negative: 'No' },
      { label: 'Avez-vous déjà détenu un permis de travail ?', options: ['Oui', 'Non'], negative: 'Non' },
      { label: 'Hai mai avuto un permesso di lavoro?', options: ['Sì', 'No'], negative: 'No' },
      { label: '¿Has tenido alguna vez un permiso de trabajo?', options: ['Sí', 'No'], negative: 'No' },
      { label: 'Have you been issued a work permit?', options: ['Yes', 'No'], negative: 'No' },
      { label: 'Did you hold a work permit in the past?', options: ['Yes', 'No'], negative: 'No' },
      { label: 'Have you ever had a work permit?', options: ['Yes', 'No'], negative: 'No' },
      { label: 'Do you currently hold a work permit, or did you previously hold one?', options: ['Yes', 'No'], negative: 'No' },
      { label: 'Do you hold a work permit that you held before?', options: ['Yes', 'No'], negative: 'No' },
      { label: 'Avez-vous obtenu une autorisation de travail ?', options: ['Oui', 'Non'], negative: 'Non' },
      { label: 'Haben Sie eine Arbeitserlaubnis erhalten?', options: ['Ja', 'Nein'], negative: 'Nein' },
    ]) {
      const historyQuestion = permitField(label, options);
      const result = guardPlan({ actions: [select('p1', negative, 'profile')], missingRequired: [] }, [historyQuestion], noCurrentPermit);
      expect(result.actions).toEqual([]);
      expect(result.missingRequired.map((item: any) => item.fieldId)).toContain('p1');
    }

    const unconfirmedPrefill = { ...permitField('Have you ever held a work permit?', ['Yes', 'No']), value: 'No' };
    const prefilledHistoryResult = guardPlan({ actions: [], missingRequired: [] }, [unconfirmedPrefill], noCurrentPermit);
    expect(prefilledHistoryResult.actions).toEqual([]);
    expect(prefilledHistoryResult.missingRequired.map((item: any) => item.fieldId)).toContain('p1');

    const optionalPrefill = { ...unconfirmedPrefill, required: false };
    const optionalHistoryResult = guardPlan({ actions: [], missingRequired: [] }, [optionalPrefill], noCurrentPermit);
    expect(optionalHistoryResult.actions).toEqual([]);
    expect(optionalHistoryResult.missingRequired.map((item: any) => item.fieldId)).toContain('p1');

    const textHistory = { id: 'h1', kind: 'text', label: 'Have you ever held a work permit?', options: [] };
    expect(candidateAnswerForField(noCurrentPermit, textHistory)).toBeNull();

    const historyQuestion = 'Have you ever held a work permit?';
    const candidateHistory = candidate({ permitStatus: 'none' }, { portal_history: 'Yes' }, [{ id: 'portal_history', question: historyQuestion }]);
    expect(candidateAnswerForField(candidateHistory, { ...permitField(historyQuestion, ['Yes', 'No']), id: 'portal_history' }))
      .toEqual({ value: 'Yes', source: 'answers' });
    const explicitHistoryResult = guardPlan({ actions: [], missingRequired: [] }, [
      { ...permitField(historyQuestion, ['Yes', 'No']), id: 'portal_history', value: 'No' },
    ], candidateHistory);
    expect(explicitHistoryResult.actions).toEqual([select('portal_history', 'Yes', 'answers')]);
    expect(explicitHistoryResult.missingRequired).toEqual([]);
    const staleHistoryPlan = guardPlan({
      actions: [select('portal_history', 'No', 'profile')], missingRequired: [],
    }, [{ ...permitField(historyQuestion, ['Yes', 'No']), id: 'portal_history', value: 'No' }], candidateHistory);
    expect(staleHistoryPlan.actions).toEqual([select('portal_history', 'Yes', 'answers')]);
    expect(staleHistoryPlan.missingRequired).toEqual([]);
    const optionalStaleHistoryPlan = guardPlan({
      actions: [select('portal_history', 'No', 'profile')], missingRequired: [],
    }, [{ ...permitField(historyQuestion, ['Yes', 'No']), id: 'portal_history', required: false, value: 'No' }], candidateHistory);
    expect(optionalStaleHistoryPlan.actions).toEqual([select('portal_history', 'Yes', 'answers')]);
    expect(optionalStaleHistoryPlan.missingRequired).toEqual([]);

    const yesNo = permitField('Do you hold a valid work permit for Switzerland?', ['Yes', 'No']);
    expect(guardPlan({ actions: [select('p1', 'Yes', 'answers')], missingRequired: [] }, [yesNo], candidateWithPermit).actions)
      .toEqual([select('p1', 'Yes', 'answers')]);
  });

  it('keeps a specific work-authorisation question as a permit status, not a yes/no answer', () => {
    const candidateWithPermit = { identity, profile: {}, answers: { work_permit: 'Permesso G' } };
    expect(candidateAnswerForField(candidateWithPermit, {
      id: 't1', kind: 'text', label: 'Which work authorization do you hold?', options: [],
    })).toEqual({ value: 'Permesso G', source: 'answers' });
  });

  it('keeps a nationality only when it names the one the candidate gave, Swiss for the status «swiss»', () => {
    const field = { id: 'n1', kind: 'select', label: 'Nationalität', required: true, options: [{ label: 'Italien' }, { label: 'Deutschland' }, { label: 'Schweiz' }] };
    expect(guardPlan({ actions: [select('n1', 'Italien', 'profile')], missingRequired: [] }, [field], candidate({ nationality: 'italiana' })).actions).toEqual([select('n1', 'Italien', 'profile')]);
    expect(guardPlan({ actions: [select('n1', 'Deutschland', 'profile')], missingRequired: [] }, [field], candidate({ nationality: 'italiana' })))
      .toEqual({ actions: [select('n1', 'Italien', 'profile')], missingRequired: [] });
    expect(guardPlan({ actions: [select('n1', 'Schweiz', 'profile')], missingRequired: [] }, [field], candidate({ permitStatus: 'swiss' })).actions).toEqual([select('n1', 'Schweiz', 'profile')]);
  });

  it('gives the planner the status as a sentence outside the data the substring rule reads, and the birth date as the portals read it', () => {
    const form = candidateForForm({
      identity, profile: { permitStatus: 'permit_b', workPermit: 'Permesso G', dateOfBirth: '14. März 2010' }, answers: { work_permit: 'x', salary_expectation: 'CHF 80k' }, language: 'de',
    });
    expect(form.swissStatus).toEqual({ code: 'permit_b', statement: 'Ich habe eine heute gültige Aufenthaltsbewilligung B.' });
    expect(form.profile).toMatchObject({ workPermit: '', dateOfBirth: '2010-03-14' });
    expect(form.answers).toEqual({ salary_expectation: 'CHF 80k' });
    const known = knownValuesOf(form);
    expect(known).not.toContain('aufenthaltsbewilligung');
    expect(known).not.toContain('permesso g');
    expect(planSystemPrompt('it')).toContain('use only a candidate-confirmed current status in swissStatus.statement, answers.work_permit or profile.permitStatus');
    expect(planSystemPrompt('it')).toContain('profile.workPermit is CV wording, not confirmation of what the candidate holds today');
  });

  it('does not promote an unrecognized profile status into a candidate permit', () => {
    const form = candidateForForm({ identity, profile: { permitStatus: 'pending' }, answers: {}, language: 'it' });
    expect(form.swissStatus).toBeNull();
    const field = permitField('Statuto di soggiorno', ['B', 'G']);
    expect(candidateAnswerForField(form, field)).toBeNull();

    const answered = candidateForForm({ identity, profile: { permitStatus: 'pending' }, answers: { work_permit: 'permit_b' }, language: 'it' });
    expect(answered.swissStatus?.code).toBe('permit_b');
    expect(answered.answers).not.toHaveProperty('work_permit');
  });

  it('matches a Workday tenant brand in postingMatch and translated observedPostingTitle in comma-separated titles', () => {
    const ritualsUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Sion/Conseiller-de-Vente--h-f-_R2420';
    expect(postingMatch('Conseiller de Vente (h/f)\nRituals Careers\nApply', {
      title: 'Consulente commerciale (h/f)',
      observedPostingTitle: 'Conseiller de Vente (h/f)',
      company: 'Rituals Cosmetics Switzerland',
      url: ritualsUrl,
    }, ritualsUrl)).toBe('match');

    const endesoUrl = 'https://endeso.ch/jobs/job-28136-personalberater-in-hr-funktionen/';
    expect(formPostingMatch('Personalberater/in HR-Funktionen, Frauenfeld | endeso\nPersonalberater/in HR-Funktionen\nFrauenfeld\nendeso', {
      title: 'Consulente del personale per funzioni HR',
      observedPostingTitle: 'Personalberater/in HR-Funktionen',
      company: 'endeso GmbH',
      location: 'Frauenfeld',
      url: endesoUrl,
    }, {
      postingMatched: true,
      postingEntry: true,
      pageUrl: endesoUrl,
      postingUrl: endesoUrl,
      paidPostingUrl: endesoUrl,
      pageHeading: 'Personalberater/in HR-Funktionen',
      pageHeadings: ['Personalberater/in HR-Funktionen'],
      applyUrl: endesoUrl,
    })).toBe('match');

    const deWorkdayUrl = 'https://roche.wd3.myworkdayjobs.com/de/roche-ext/job/Rotkreuz/Role_202611-128370-1';
    expect(isWorkdayBareLocaleSearchShell({ url: deWorkdayUrl, fields: [], buttons: [] }, 'Stellen suchen')).toBe(true);
    expect(isWorkdayBareLocaleSearchShell({ url: deWorkdayUrl, fields: [], buttons: [{ text: 'Bewerben' }] }, 'Stellen suchen')).toBe(false);

    const clinicaUrl = 'https://www.clinica-holistica.ch/de/job/hilfskoch-kuechenhilfe-mwd';
    expect(postingMatch('Hilfskoch / Küchenhilfe (m/w/d) | Clinica Holistica\nHilfskoch / Küchenhilfe (m/w/d)', {
      title: 'Hilfskoch / Küchenhilfe (m/w/d)',
      company: 'Clinica Holistica Engiadina',
      url: clinicaUrl,
    }, clinicaUrl)).toBe('match');
    expect(postingMatch('Other page | Clinica Holistica', {
      title: 'Hilfskoch / Küchenhilfe (m/w/d)',
      company: 'Clinica Holistica Engiadina',
      url: clinicaUrl,
    }, clinicaUrl)).toBe('mismatch');
    expect(postingMatch('Clinica Holistica Hilfskoch', {
      title: 'Hilfskoch',
      company: 'Clinica Holistica Foo Engiadina',
      url: 'https://clinica-holistica-foo.ch/',
    }, 'https://clinica-holistica-foo.ch/')).toBe('match');
    expect(postingMatch('Clinica Holistica Hilfskoch', {
      title: 'Hilfskoch',
      company: 'Clinica Holistica Engiadina',
      url: 'https://clinica-holistica.co.uk/',
    }, 'https://clinica-holistica.co.uk/')).toBe('match');
  });

  it('answers unambiguous single-entry Education Degree* and Institution* fields from profile.education', () => {
    const cand = candidateForForm({
      identity,
      profile: {
        education: [{ degree: 'Diploma di Maturità Scientifica', institution: 'Liceo Scientifico Como', start: '', end: '' }],
      },
      answers: {},
      language: 'it',
    });
    expect(candidateAnswerForField(cand, { label: 'Degree*', context: 'Education', kind: 'text', options: [] }))
      .toEqual({ value: 'Diploma di Maturità Scientifica', source: 'profile' });
    expect(candidateAnswerForField(cand, { label: 'School or University*', context: 'Education', kind: 'text', options: [] }))
      .toEqual({ value: 'Liceo Scientifico Como', source: 'profile' });
    // Does not force a free-text degree into an incompatible fixed dropdown.
    expect(candidateAnswerForField(cand, { label: 'Degree*', context: 'Education', kind: 'select', options: [{ label: 'Bachelor' }, { label: 'Master' }] }))
      .toBeNull();
  });

  it('reopens the posting after account verification when landing on a fieldless continuation screen', () => {
    const careerUrl = 'https://career55.sapsf.eu/career?company=ExampleCo';
    expect(shouldReopenAfterAuth(
      { reopen: true, verified: true },
      {
        text: 'Votre compte a été vérifié.',
        fields: [],
        buttons: [
          { text: 'Continuer à postuler', disabled: false },
          { text: 'Retour à la liste des postes', disabled: false },
        ],
      },
      careerUrl,
    )).toBe(true);

    // A regular sign-in (without `verified`) that already exposes a wizard Next button stays on the flow.
    expect(shouldReopenAfterAuth(
      { reopen: true },
      { text: 'Welcome', fields: [], buttons: [{ text: 'Continue', disabled: false }] },
      careerUrl,
    )).toBe(false);

    // An opened application form stays put even after verification.
    expect(shouldReopenAfterAuth(
      { reopen: true, verified: true },
      {
        text: 'Votre compte a été vérifié.',
        fields: [{ id: 'f1', kind: 'text', label: 'Vorname' }],
        buttons: [{ text: 'Continuer', disabled: false }],
      },
      careerUrl,
    )).toBe(false);

    // Workday restoration has its own branch.
    expect(shouldReopenAfterAuth(
      { reopen: true, verified: true },
      { text: 'Verified', fields: [], buttons: [{ text: 'Continue', disabled: false }] },
      'https://example.wd3.myworkdayjobs.com/en-US/Jobs/job/Role/apply',
    )).toBe(false);
  });

  it('ignores unchanged pre-submit required-field legends while catching new validation errors after submit', () => {
    const preSubmitLegend = '* Champ obligatoire\nNom\nPostuler';
    expect(hasNewValidationText(preSubmitLegend, preSubmitLegend)).toBe(false);
    expect(hasNewValidationText('* Champ obligatoire\nLe champ CV est obligatoire\nPostuler', preSubmitLegend)).toBe(true);
    expect(hasNewValidationText('Bitte füllen Sie alle Pflichtfelder aus.', preSubmitLegend)).toBe(true);
    expect(hasNewValidationText(preSubmitLegend, '')).toBe(true);
  });

  it('browses and drills down Workday searchable referral prompts instead of failing on frontaliereticino.ch', async () => {
    const { pickReferralSourceOption, questionTopic } = await import('../scripts/assisted-application/lib/portal/plan.mjs');
    expect(questionTopic('Come ci hai conosciuto?*')).toBe('referral_source');
    expect(questionTopic('Comment nous avez-vous connus ?*')).toBe('referral_source');
    expect(pickReferralSourceOption(['LinkedIn', 'Indeed', 'StepStone'])).toBeNull();
    expect(pickReferralSourceOption(['LinkedIn', 'Job Board (Indeed, LinkedIn, etc)'])?.label).toBe('Job Board (Indeed, LinkedIn, etc)');

    const pageUrl = 'https://workday.localhost/apply';
    let menuLevel = 'closed';
    let input = 'frontaliereticino.ch';
    let pill = '';
    const originalDateNow = Date.now;
    let clock = originalDateNow();
    Date.now = () => clock;

    const currentOptions = () => menuLevel === 'top'
      ? ['Sito web aziendale', 'LinkedIn', 'Portale di lavoro', 'Passaparola']
      : menuLevel === 'sub'
        ? ['Indeed', 'LinkedIn', 'Altro']
        : [];

    const makeOption = (index: number) => ({
      click: vi.fn(async () => {
        const label = currentOptions()[index];
        if (label === 'Portale di lavoro') {
          menuLevel = 'sub';
        } else if (label === 'Altro') {
          pill = 'Altro';
          input = '';
          menuLevel = 'closed';
        }
      }),
    });

    const control = {
      fill: vi.fn(async (value: string) => { input = value; }),
      inputValue: vi.fn(async () => input),
      getAttribute: vi.fn(async () => 'false'),
      click: vi.fn(async () => {}),
      press: vi.fn(async (key: string) => {
        if (key === 'Backspace' || key.endsWith('+A')) return;
        if (key === 'Enter' && input === '') menuLevel = 'top';
      }),
      pressSequentially: vi.fn(async (value: string) => { input = value; }),
    };

    const field = {
      id: 'f1', kind: 'text', inputType: 'text', label: 'Come ci hai conosciuto?*',
      value: '', search: true, options: [], required: true, frame: 0,
    };
    const frame = {
      url: () => pageUrl,
      evaluate: async () => ({
        url: pageUrl, title: '', buttons: [], links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '',
        fields: [{ ...field, value: pill }],
      }),
      locator: (selector: string) => selector.includes('[role="option"]')
        ? { allInnerTexts: async () => currentOptions(), nth: (index: number) => makeOption(index) }
        : selector.includes('promptOption')
          ? { allInnerTexts: async () => [], nth: () => ({ click: async () => {} }) }
          : { first: () => control },
    };
    const page = {
      url: () => pageUrl,
      title: async () => '',
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: vi.fn(async (ms: number) => { clock += ms; }),
    };

    try {
      const result = await applyActions(page as any, [field], [{
        fieldId: 'f1', action: 'fill', value: 'frontaliereticino.ch', source: 'rule',
      }], {}, { pause: async () => {} });
      expect(result).toEqual([{ fieldId: 'f1', ok: true }]);
      expect(pill).toBe('Altro');

      // Already-committed generic pill must not be clobbered on replan.
      const heldResult = await applyActions(page as any, [{ ...field, value: 'Portale di lavoro' }], [{
        fieldId: 'f1', action: 'fill', value: 'frontaliereticino.ch', source: 'rule',
      }], {}, { pause: async () => {} });
      expect(heldResult).toEqual([{ fieldId: 'f1', ok: true }]);
    } finally {
      Date.now = originalDateNow;
    }
  });

  it('fills Workday structured Language section rows (Lingua*, Complessivamente*, fluent) from profile.languages', () => {
    const candidate = {
      profile: {
        languages: [
          { language: 'Spagnolo', level: 'Madrelingua' },
          { language: 'Inglese', level: 'Fluente / Padronanza professionale (Avanzato / C1)' },
          { language: 'Italiano', level: 'Buona conoscenza di base (Intermedio / B1)' },
          { language: 'Tedesco', level: 'Conoscenza di base (Elementare)' },
        ],
      },
      answers: {},
      portalQuestionsAnswered: [],
    };
    const langOptions = ['inglese', 'italiano', 'spagnolo', 'tedesco'].map((label) => ({ value: label, label }));
    const profOptions = ['1 - Basic', '2 - Advanced', '3 - Fluent', '4 - Native'].map((label) => ({ value: label, label }));
    const fields = [
      {
        id: 'lang-1',
        kind: 'listbox',
        label: 'Lingua*',
        context: 'Lingua 1 · Lingua* · Parlo correntemente questa lingua. · Complessivamente* · Lingue',
        addressContext: { section: 'Lingue', owners: ['Lingua 1', 'Lingue'], unknown: false },
        required: true,
        options: langOptions,
      },
      {
        id: 'fluent-1',
        kind: 'checkbox',
        label: 'Parlo correntemente questa lingua.',
        context: 'Lingua 1 · Lingua* · Parlo correntemente questa lingua. · Complessivamente* · Lingue',
        addressContext: { section: 'Lingue', owners: ['Lingua 1', 'Lingue'], unknown: false },
        required: false,
        checked: false,
      },
      {
        id: 'overall-1',
        kind: 'listbox',
        label: 'Complessivamente*',
        context: 'Lingua 1 · Lingua* · Parlo correntemente questa lingua. · Complessivamente* · Lingue',
        addressContext: { section: 'Lingue', owners: ['Lingua 1', 'Lingue'], unknown: false },
        required: true,
        options: profOptions,
      },
    ];

    // When the planner leaves row 1 skipped, guardPlan recovers both Lingua* and Complessivamente* deterministically.
    const emptyPlan = guardPlan({ actions: [], missingRequired: [] }, fields as any, candidate as any);
    expect(emptyPlan.missingRequired).toEqual([]);
    expect(emptyPlan.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldId: 'lang-1', action: 'select', value: 'spagnolo', source: 'profile' }),
      expect.objectContaining({ fieldId: 'overall-1', action: 'select', value: '4 - Native', source: 'profile' }),
    ]));

    // When the planner picks another CV language on row 1 (e.g. italiano), proficiency stays paired with italiano (B1 -> 2 - Advanced).
    const italianPlan = guardPlan({
      actions: [
        { fieldId: 'lang-1', action: 'select', value: 'italiano', document: 'none', source: 'profile', evidence: 'Italiano' },
        { fieldId: 'overall-1', action: 'select', value: '2 - Advanced', document: 'none', source: 'profile', evidence: 'Italiano B1' },
      ],
      missingRequired: [],
    }, fields as any, candidate as any);
    expect(italianPlan.missingRequired).toEqual([]);
    expect(italianPlan.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldId: 'lang-1', value: 'italiano' }),
      expect.objectContaining({ fieldId: 'overall-1', value: '2 - Advanced' }),
    ]));

    // A non-CV language proposed by the planner is still rejected and replaced by the verified CV entry.
    const hallucinatedPlan = guardPlan({
      actions: [
        { fieldId: 'lang-1', action: 'select', value: 'francese', document: 'none', source: 'rule', evidence: 'Francese' },
      ],
      missingRequired: [],
    }, fields as any, candidate as any);
    expect(hallucinatedPlan.actions.find((item: any) => item.fieldId === 'lang-1')?.value).toBe('spagnolo');
    expect(hallucinatedPlan.actions.find((item: any) => item.fieldId === 'overall-1')?.value).toBe('4 - Native');
  });

  it('rejects CV education/work dates in Data di nascita* when dateOfBirth is empty and accepts explicit dateOfBirth', () => {
    const dobField = {
      id: 'f117',
      kind: 'text',
      inputType: 'date',
      widget: 'workday-full-date',
      label: 'Data di nascita*',
      context: "Domande dell'azienda",
      required: true,
      value: '',
    };
    const withoutDob = {
      identity: { firstName: 'Mario', lastName: 'Rossi', email: 'mario@example.test' },
      profile: {
        dateOfBirth: '',
        education: [{ school: 'Academy', start: '2005', end: '2008' }],
        experience: [{ role: 'Artisan', start: '2005-01-01', end: '2010-01-01' }],
      },
      answers: {},
      portalQuestionsAnswered: [],
    };
    for (const badValue of ['2005', '2005-01-01']) {
      const blocked = guardPlan({
        actions: [{ fieldId: 'f117', action: 'fill', value: badValue, document: 'none', source: 'profile', evidence: badValue }],
        missingRequired: [],
      }, [dobField] as any, withoutDob as any);
      expect(blocked.actions).toEqual([]);
      expect(blocked.missingRequired).toEqual([expect.objectContaining({ fieldId: 'f117' })]);
    }

    const withDob = {
      ...withoutDob,
      profile: { ...withoutDob.profile, dateOfBirth: '1988-04-19' },
    };
    const accepted = guardPlan({
      actions: [{ fieldId: 'f117', action: 'fill', value: '1988-04-19', document: 'none', source: 'profile', evidence: '1988-04-19' }],
      missingRequired: [],
    }, [dobField] as any, withDob as any);
    expect(accepted.missingRequired).toEqual([]);
    expect(accepted.actions).toEqual([expect.objectContaining({ fieldId: 'f117', value: '1988-04-19' })]);
  });

  it('autofills camelCase firstName, lastName, and phonePrefix controls (Adecco quick-apply)', async () => {
    const { separatePhonePrefixMetadata } = await import('../scripts/assisted-application/lib/portal/fill.mjs');
    const candidate = {
      identity: { firstName: 'Alessandro', lastName: 'Manuel', email: 'alex@example.test', phone: '+393401234567' },
      profile: {},
      answers: {},
      portalQuestionsAnswered: [],
    };
    const fields = [
      { id: 'f3', kind: 'text', inputType: 'text', label: 'firstName', name: 'firstName', required: false },
      { id: 'f5', kind: 'text', inputType: 'text', label: 'lastName', name: 'lastName', required: false },
      {
        id: 'f7',
        kind: 'select',
        inputType: 'select',
        label: 'phonePrefix',
        name: 'phonePrefix',
        required: false,
        options: [
          { value: '+41', label: 'Switzerland (+41)' },
          { value: '+39', label: 'Italy (+39)' },
        ],
      },
      { id: 'f8', kind: 'text', inputType: 'text', label: 'phone', name: 'phone', required: false },
    ];
    expect(candidateAnswerForField(candidate as any, fields[0] as any)).toEqual({ value: 'Alessandro', source: 'identity' });
    expect(candidateAnswerForField(candidate as any, fields[1] as any)).toEqual({ value: 'Manuel', source: 'identity' });
    expect(candidateAnswerForField(candidate as any, fields[2] as any)).toEqual({ value: 'Italy (+39)', source: 'identity' });
    expect(separatePhonePrefixMetadata(fields[3] as any, fields as any, candidate.identity.phone)).toEqual({
      countryPrefix: '39',
      separateCountryCode: true,
    });
  });
});
