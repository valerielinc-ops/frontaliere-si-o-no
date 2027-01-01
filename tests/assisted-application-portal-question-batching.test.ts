import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { handleAuth, mergePortalChoiceOptions, portalRequirementsFromMissingRequired, registrationQuestionSurfaceSignature, signInEmailValue, submitViaPortal, waitForStableSuccessFactorsPicklist } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { extractFields } from '../scripts/assisted-application/lib/portal/fields.mjs';
import { guardPlan, planPage } from '../scripts/assisted-application/lib/portal/plan.mjs';

const realNow = Date.now;
afterEach(() => { Date.now = realNow; });

function inWindow<T>(window: any, run: () => T): T {
  const names = ['window', 'document', 'location', 'CSS', 'getComputedStyle'];
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const values = [window, window.document, window.location, { escape: (value: string) => value }, window.getComputedStyle.bind(window)];
  names.forEach((name, index) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[index] }));
  try {
    return run();
  } finally {
    names.forEach((name, index) => {
      const descriptor = saved[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as any)[name];
    });
  }
}

function sameLanguageLocalization(prompt: unknown) {
  const text = String(prompt || '');
  const start = text.lastIndexOf('\n\n{');
  const end = text.indexOf('\n\nReturn exactly one JSON object', start);
  const input = JSON.parse(text.slice(start + 2, end)) as { questions?: Array<Record<string, any>> };
  return { questions: (input.questions || []).map((question) => {
    const options = Array.isArray(question.applicationOptions) ? question.applicationOptions : [];
    return {
      id: question.id,
      sourceLocale: 'en',
      question: question.applicationQuestion,
      why: question.why || 'The portal requires this information.',
      options,
      optionMap: options.map((option: string) => ({ candidate: option, application: option })),
      validationMessage: question.validationMessage || 'Enter a valid answer.',
    };
  }) };
}

function fakePage({ multiStep = false, conditional = true, registration = false, privacyRevealsUnknown = false, privacyRevealsRequiredFile = false, privacyRevealsKnownAnswer = false, privacyRevealsConsentOnly = false, uploadRevealsUnknown = false, workdayUploadUnconfirmed = false, passwordRevealsUnknown = false, asyncRevealsUnknown = false, asyncDescriptionChanges = false, asyncValueChanges = false, successFactorsPicklist = false, onWait = undefined as (() => void) | undefined } = {}) {
  const privacyReveals = privacyRevealsUnknown || privacyRevealsRequiredFile || privacyRevealsKnownAnswer || privacyRevealsConsentOnly;
  const url = workdayUploadUnconfirmed
    ? 'https://acme.wd1.myworkdayjobs.com/apply'
    : successFactorsPicklist ? 'https://career5.successfactors.eu/portalcareer' : 'https://careers.example.test/apply';
  const uploadedReceipts = new Set<string>();
  let uploadQuestionRevealed = false;
  const credentials = registration
    ? '<label for="password">Password *</label><input id="password" type="password" name="password" required><label for="password-confirm">Confirm password *</label><input id="password-confirm" type="password" name="password-confirm" required>'
    : '';
  const form = multiStep
    ? `<form action="/apply" aria-label="Personal information" data-page="1">
        <label for="country">Country of residence *</label>
        <select id="country" name="country" required><option value="">Choose one</option><option value="IT">Italy</option><option value="CH">Switzerland</option></select>
        <button id="next" type="button">Next</button>
      </form>`
    : `<form action="/apply" aria-label="Personal information">${credentials}
        ${uploadRevealsUnknown ? '<label for="resume">Upload your CV *</label><input id="resume" type="file" name="resume" required>' : ''}
        <label for="country">Country of residence *</label>
        <select id="country" name="country" required><option value="">Choose one</option><option value="IT">Italy</option><option value="CH">Switzerland</option></select>
        ${successFactorsPicklist ? `<label for="onboarding-session">What onboarding session would you choose? *</label>
        <input id="onboarding-session" name="onboarding-session" type="text" role="combobox" aria-owns="onboarding-session-list" aria-required="true" placeholder="Please select">
        <div id="onboarding-session-list" role="listbox"><div role="option">Morning session</div><div role="option">Afternoon session</div></div>` : ''}
        <label for="motivation">Why are you interested in this role? *</label><textarea id="motivation" name="motivation" required></textarea>
        ${privacyReveals ? '<a id="privacy" href="#">Read and accept the privacy policy</a>' : ''}
        ${registration ? `<button id="create" type="button">Create account</button>${privacyReveals ? '<button id="submit" type="button">Submit application</button>' : ''}` : '<button id="next" type="button">Next</button>'}
      </form>`;
  const dom = new JSDOM(`<!doctype html><html><body>${form}</body></html>`, { url, runScripts: 'outside-only' });
  const { window } = dom;
  if (privacyReveals && !(window as any).CSS?.escape) {
    Object.defineProperty(window, 'CSS', { configurable: true, value: { escape: (value: string) => value } });
  }
  const extractionTrace: any[] = [];
  const ctaClicks: string[] = [];
  let currentUrl = url;
  let frameReadFailures = 0;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent || ''; } });
  window.Element.prototype.getBoundingClientRect = function box(this: any) {
    const size = this.closest('[hidden]') ? 0 : 60;
    return { width: size, height: size } as DOMRect;
  };

  let skew = 0;
  const timers: Array<{ at: number; run: () => void }> = [];
  const element = (selector: string) => window.document.querySelector(selector) as any;
  if (privacyReveals) {
    element('#country').value = 'IT';
    element('#motivation').value = 'Synthetic interest';
  }
  const locator = (selector: string) => {
    const target = () => {
      const found = element(selector);
      if (!found) throw new Error(`locator: ${selector} is gone`);
      return found;
    };
    const handle: any = {
      first: () => handle,
      count: async () => window.document.querySelectorAll(selector).length,
      click: async () => target().click(),
      fill: async (value: string) => {
        target().value = value;
        target().dispatchEvent(new window.Event('input', { bubbles: true }));
        target().dispatchEvent(new window.Event('change', { bubbles: true }));
      },
      inputValue: async () => target().value,
      selectOption: async ({ label, value }: { label?: string; value?: string }) => {
        const select = target();
        const option = [...select.options].find((item: any) => (label && item.label === label) || (value && item.value === value));
        if (!option) throw new Error('option not found');
        select.value = option.value;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
        return [option.value];
      },
      setChecked: async (wanted: boolean) => { const box = target(); if (box.checked !== wanted) box.click(); },
      isChecked: async () => target().checked,
      setInputFiles: async (files: string | string[]) => {
        const names = (Array.isArray(files) ? files : [files]).map((file) => file.split('/').at(-1) || file);
        for (const name of names) uploadedReceipts.add(name);
        if (uploadRevealsUnknown && !uploadQuestionRevealed) {
          uploadQuestionRevealed = true;
          element('form')?.insertAdjacentHTML('beforeend', '<label for="certification">Which professional certification do you hold? *</label><input id="certification" name="certification" required>');
        }
      },
      evaluate: async (run: any, argument: any) => inWindow(window, () => run(target(), argument)),
      ...(successFactorsPicklist ? {
        locator: (nested: string) => locator(`${selector} ${nested}`),
        press: async () => {},
        waitFor: async () => {},
      } : {}),
      allInnerTexts: async () => [...window.document.querySelectorAll(selector)].map((item: any) => item.textContent || ''),
    };
    return handle;
  };
  const frame: any = {
    url: () => currentUrl,
    evaluate: async (run: any, argument: any) => inWindow(window, () => {
      const result = run(argument);
      if (result && Array.isArray(result.fields) && Array.isArray(result.buttons)) {
        const snapshot = {
          fields: result.fields.map(({ id, kind, label, required, value, options, context }: any) => ({
            id, kind, label, required, value, context,
            options: Array.isArray(options) ? options.map((option: any) => typeof option === 'string' ? option : option.label) : undefined,
          })),
          buttons: result.buttons.map(({ id, text }: any) => ({ id, text })),
        };
        if (JSON.stringify(extractionTrace.at(-1)) !== JSON.stringify(snapshot)) extractionTrace.push(snapshot);
      }
      return result;
    }),
    locator,
  };
  const page: any = {
    frames: () => {
      if (frameReadFailures > 0) {
        frameReadFailures -= 1;
        throw new Error('synthetic frame read failure');
      }
      return [frame];
    },
    mainFrame: () => frame,
    url: () => currentUrl,
    evaluate: frame.evaluate,
    locator,
    waitForLoadState: async () => {},
    waitForTimeout: async (ms: number) => {
      skew += ms;
      while (true) {
        const index = timers.findIndex((timer) => timer.at <= skew);
        if (index < 0) break;
        timers.splice(index, 1)[0].run();
      }
      onWait?.();
    },
    getByRole: () => {
      const handle: any = { first: () => handle, filter: () => handle, waitFor: async () => { throw new Error('not found'); }, isVisible: async () => false };
      return handle;
    },
    getByText: (text: string) => ({ first: () => ({ isVisible: async () => uploadedReceipts.has(String(text)), waitFor: async () => { throw new Error('not found'); } }) }),
    after: (ms: number, run: () => void) => timers.push({ at: skew + ms, run }),
    goto: async (target: string) => { currentUrl = target; return { status: () => 200 }; },
    setUrl: (target: string) => { currentUrl = target; },
    failFrameReads: (count: number) => { frameReadFailures = count; },
    title: async () => '',
    on: () => {},
    off: () => {},
    screenshot: async () => Buffer.from(''),
  };

  if (multiStep) {
    let pageNumber = 1;
    let cityAdded = false;
    let postalAdded = false;
    let availabilityAdded = false;
    const formElement = element('form');
    formElement.addEventListener('change', (event: any) => {
      if (event.target.id !== 'country' || event.target.value !== 'IT') return;
      if (pageNumber === 1 && !cityAdded) {
        cityAdded = true;
        formElement.insertAdjacentHTML('beforeend', '<label for="city">City of residence *</label><input id="city" name="city" required>');
      } else if (pageNumber === 2 && !availabilityAdded) {
        availabilityAdded = true;
        formElement.insertAdjacentHTML('beforeend', '<label for="availability">When could you start? *</label><input id="availability" name="availability" required>');
      }
    });
    formElement.addEventListener('input', (event: any) => {
      if (pageNumber !== 1 || event.target.id !== 'city' || postalAdded) return;
      postalAdded = true;
      formElement.insertAdjacentHTML('beforeend', '<label for="postal">Postal code *</label><input id="postal" name="postal" required>');
    });
    formElement.addEventListener('click', (event: any) => {
      if (event.target.id !== 'next' || pageNumber !== 1) return;
      pageNumber = 2;
      formElement.dataset.page = '2';
      formElement.innerHTML = `<label for="country">Country of residence *</label>
        <select id="country" name="country" required><option value="">Choose one</option><option value="IT">Italy</option><option value="CH">Switzerland</option></select>
        <button id="next" type="button">Next</button>`;
    });
  } else {
    if (registration) {
      element('#create').addEventListener('click', () => { element('#create').dataset.clicked = 'true'; ctaClicks.push('create'); });
      element('#submit')?.addEventListener('click', () => { element('#submit').dataset.clicked = 'true'; ctaClicks.push('submit'); });
      if (passwordRevealsUnknown) {
        element('#password-confirm').addEventListener('change', () => {
          if (!element('#password-question')) {
            element('form')?.insertAdjacentHTML('beforeend', '<label for="password-question">Which security clearance do you hold? *</label><input id="password-question" name="password-question" required>');
          }
        });
      }
    }
    else element('#next').addEventListener('click', () => { element('#next').dataset.clicked = 'true'; });
    if (privacyReveals) {
      element('#privacy').addEventListener('click', (event: any) => {
        event.preventDefault();
        const formElement = element('form');
        formElement.insertAdjacentHTML('beforeend', `<div id="privacy-dialog" role="dialog" aria-modal="true" aria-label="Privacy Policy">
          <h2>Privacy Policy</h2>
          <label for="privacy-reviewed">I have read and accept the privacy policy</label>
          <input id="privacy-reviewed" name="privacy-reviewed" type="checkbox" required>
          <button id="privacy-accept" type="button" disabled>Accept</button>
        </div>`);
        const review = element('#privacy-reviewed');
        const accept = element('#privacy-accept');
        review.addEventListener('change', () => { accept.disabled = !review.checked; });
        accept.addEventListener('click', () => {
          element('#privacy-dialog').remove();
          element('#privacy')?.remove();
          formElement.insertAdjacentHTML('beforeend', privacyRevealsRequiredFile
            ? '<label for="required-cv">Curriculum Vitae *</label><input id="required-cv" name="required-cv" type="file" required>'
            : privacyRevealsKnownAnswer
              ? '<label for="origin-region">Region of origin *</label><select id="origin-region" name="origin-region" required><option value="">Choose one</option><option value="TI">Ticino</option><option value="LO">Lombardy</option></select>'
            : privacyRevealsConsentOnly
              ? ''
              : '<label for="unknown-requirement">Which professional certification do you hold? *</label><input id="unknown-requirement" name="unknown-requirement" required>');
          if (privacyRevealsKnownAnswer) {
            element('#origin-region').addEventListener('change', () => {
              if (element('#origin-region').value === 'LO' && !element('#origin-question')) {
                formElement.insertAdjacentHTML('beforeend', '<label for="origin-question">Which certification is recognized in Lombardy? *</label><input id="origin-question" name="origin-question" required>');
              }
            });
          }
        });
      });
    }
    if (conditional) {
      let revealedAuthorization = false;
      let scheduledAvailability = false;
      element('#country').addEventListener('change', () => {
        if (element('#country').value !== 'IT' || revealedAuthorization) return;
        revealedAuthorization = true;
        const formElement = element('form');
        formElement.insertAdjacentHTML('beforeend', '<label for="authorization">Which work authorization do you hold? *</label><input id="authorization" name="authorization" required>');
        if (!scheduledAvailability) {
          scheduledAvailability = true;
          page.after(4500, () => formElement.insertAdjacentHTML('beforeend', '<label for="availability">When could you start? *</label><input id="availability" name="availability" required>'));
        }
      });
    }
  }
  if (asyncRevealsUnknown) {
    page.after(3500, () => element('form')?.insertAdjacentHTML('beforeend', '<label for="late-question">Which professional certification do you hold? *</label><input id="late-question" name="late-question" required>'));
  }
  if (asyncDescriptionChanges) {
    // Use the generated machine label so the question must come from the
    // updated live description, not from planner-authored replacement text.
    element('label[for="motivation"]').textContent = 'textarea_123';
    page.after(3500, () => element('#motivation')?.setAttribute('aria-description', 'Describe your experience leading regional teams.'));
  }
  if (asyncValueChanges) {
    page.after(3500, () => {
      const field = element('#motivation');
      if (!field) return;
      field.value = 'Autofilled by the application';
      field.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }
  return { page, window, extractionTrace, ctaClicks };
}

it('gives a replaced file input a new control identity even when its data-aa-id is reused', async () => {
  const fixture = fakePage({ conditional: false });
  const { page, window } = fixture;
  const form = window.document.querySelector('form')!;
  form.insertAdjacentHTML('beforeend', '<label for="cv">CV *</label><input id="cv" data-aa-id="reused-cv" type="file" required>');

  const first = await extractFields(page, { listboxOptions: false });
  const firstFile = first.fields.find((field: any) => field.inputType === 'file')!;
  const replacement = window.document.createElement('input');
  replacement.id = 'cv';
  replacement.setAttribute('data-aa-id', 'reused-cv');
  replacement.type = 'file';
  replacement.required = true;
  window.document.getElementById('cv')!.replaceWith(replacement);

  const second = await extractFields(page, { listboxOptions: false });
  const secondFile = second.fields.find((field: any) => field.inputType === 'file')!;
  expect(secondFile.id).toBe(firstFile.id);
  expect(secondFile.controlInstance).not.toBe(firstFile.controlInstance);
});

function portalRunSummary(result: any, plannerTrace: any[] = [], extractionTrace: any[] = []) {
  const steps = result.evidence.steps.map(({ step, fields, actions, redrawn, url, errors }: any) => ({
    step, fields, actions, redrawn, url, errors,
  }));
  const report = result.evidence.stopReport;
  const stopReport = report ? {
    reason: report.reason,
    step: report.step,
    buttons: report.buttons,
    fields: report.fields?.map(({ label, kind, required }: any) => ({ label, kind, required })),
    errors: report.errors,
    agent: report.agent,
  } : undefined;
  return JSON.stringify({ event: result.event, steps, stopReport, plannerTrace, extractionTrace });
}

describe('assisted portal question batching', () => {
  it('keeps generated password control ids distinct when native identities are absent', () => {
    const field = {
      kind: 'text', inputType: 'password', label: 'Password *', name: 'password',
      domId: '', controlId: '', semanticId: '', required: true, value: 'secret',
    };
    const oldSnapshot = { fields: [{ ...field, id: 'generated-password-old' }] };
    const newSnapshot = { fields: [{ ...field, id: 'generated-password-new' }] };

    expect(registrationQuestionSurfaceSignature(oldSnapshot)).not.toBe(registrationQuestionSurfaceSignature(newSnapshot));
  });

  it('keeps a SuccessFactors registration with a password visibility control and a required recruiter radio as a candidate question', async () => {
    let fixture!: ReturnType<typeof fakePage>;
    fixture = fakePage({
      registration: true,
      conditional: false,
      privacyRevealsConsentOnly: true,
      onWait: () => {
        for (const id of ['password', 'password-confirm']) {
          const current = fixture.window.document.getElementById(id) as HTMLInputElement | null;
          if (!current?.value) continue;
          const replacement = current.cloneNode(true) as HTMLInputElement;
          replacement.value = current.value;
          replacement.removeAttribute('data-aa-id');
          current.replaceWith(replacement);
        }
      },
    });
    const { page, window } = fixture;
    const recruiterOption = 'Alle Recruiter*innen der Stadt Zürich (mehrere Hundert Personen in allen Organisationseinheiten; erforderlich, damit Ihr Profil gefunden und berücksichtigt werden kann)';
    window.document.getElementById('privacy')!.textContent = 'Lesen und akzeptieren Sie die Datenschutzerklärung.';
    window.document.querySelector('label[for="motivation"]')?.remove();
    window.document.getElementById('motivation')?.remove();
    window.document.querySelector('form')?.insertAdjacentHTML('afterbegin', `<button type="button">Anzeigen</button>
      <label for="email">E-Mail-Adresse: *</label><input id="email" name="email" type="email" required>
      <label for="email-confirm">E-Mail-Adresse erneut eingeben: *</label><input id="email-confirm" name="email-confirm" type="email" required>
      <label for="first-name">Vorname: *</label><input id="first-name" name="first-name" required>
      <label for="last-name">Nachname: *</label><input id="last-name" name="last-name" required>
      <label><input id="jobs-news" name="jobs-news" type="checkbox">Jobs-News Stadt Zürich</label>
      <label><input type="radio" name="recruiter-visibility" value="yes" required>${recruiterOption}</label>
      <label><input type="radio" name="recruiter-visibility" value="no">Nein</label>`);
    const fieldId = (id: string) => window.document.querySelector(`[name="${id}"]`)?.getAttribute('data-aa-id') || '';
    const recruiterField = () => [...window.document.querySelectorAll('input[name="recruiter-visibility"]')][0]?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (String(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      const missingRequired = [{ fieldId: recruiterField(), question: recruiterOption, why: '', type: 'choice', options: [recruiterOption, 'Nein'] }];
      return {
        actions: [
          { fieldId: fieldId('email'), action: 'fill', value: 'candidate@example.test' },
          { fieldId: fieldId('email-confirm'), action: 'fill', value: 'candidate@example.test' },
          { fieldId: fieldId('first-name'), action: 'fill', value: 'Test' },
          { fieldId: fieldId('last-name'), action: 'fill', value: 'Candidate' },
          { fieldId: fieldId('country'), action: 'select', value: 'Italia' },
        ],
        missingRequired,
      };
    };
    const accountEvents: string[] = [];
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test', firstName: 'Test', lastName: 'Candidate' }, profile: { address: { country: 'Italia' } }, answers: {} },
        candidateLocale: 'en', language: 'en', files: {}, codex,
        accounts: {
          load: async () => null,
          save: async () => { accountEvents.push('save'); },
          mark: async () => { accountEvents.push('mark'); },
          discard: async () => { accountEvents.push('discard'); },
        },
      },
    });

    expect(plannerCalls).toBeGreaterThan(0);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([recruiterOption]);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
    expect(accountEvents).toEqual([]);
  });

  it('copies lazy options only when the page, frame URL, frame index, and field id match', () => {
    const current: any = {
      url: 'https://careers.example.test/apply',
      frames: [{ index: 0, url: 'https://careers.example.test/apply' }],
      fields: [{ id: 'country', frame: 0, kind: 'select', options: [] }],
    };
    const options = [{ label: 'Switzerland', value: 'CH' }];

    expect(mergePortalChoiceOptions(current, {
      ...current,
      frames: [...current.frames, { index: 1, url: 'https://careers.example.test/apply' }],
      fields: [{ id: 'country', frame: 1, kind: 'select', options }],
    })).toBe(current);
    expect(mergePortalChoiceOptions(current, {
      ...current,
      url: 'https://careers.example.test/another-page',
      fields: [{ id: 'country', frame: 0, kind: 'select', options }],
    })).toBe(current);
    expect(mergePortalChoiceOptions(current, {
      ...current,
      frames: [{ index: 0, url: 'https://careers.example.test/apply/embedded' }],
      fields: [{ id: 'country', frame: 0, kind: 'select', options }],
    })).toBe(current);
    expect(mergePortalChoiceOptions(current, {
      ...current,
      fields: [{ id: 'residence-country', frame: 0, kind: 'select', options }],
    })).toBe(current);
    expect(mergePortalChoiceOptions(current, {
      ...current,
      fields: [
        { id: 'country', frame: 0, kind: 'select', options },
        { id: 'country', frame: 0, kind: 'select', options: [{ label: 'Italy', value: 'IT' }] },
      ],
    })).toBe(current);
    expect(mergePortalChoiceOptions(current, {
      ...current,
      fields: [{ id: 'country', frame: 0, kind: 'select', options }],
    }).fields[0].options).toEqual(options);
  });

  it('keeps the SuccessFactors choices that did load when another required picklist never does', async () => {
    const url = 'https://career5.successfactors.eu/portalcareer';
    const session = { id: 'session', frame: 0, kind: 'select', inputType: 'select', required: true, label: 'Session *', context: 'Job application', options: [] };
    const shift = { ...session, id: 'shift', label: 'Shift *' };
    const loaded = [{ label: 'Morning', value: 'AM' }, { label: 'Afternoon', value: 'PM' }];
    const snapshot = { url, frames: [{ index: 0, url }], fields: [session, shift] };
    const page = { url: () => url, waitForTimeout: async () => {} };
    const wait = (answers: any[][]) => {
      let read = 0;
      return waitForStableSuccessFactorsPicklist(page, snapshot, {
        readFields: async () => {
          const [sessionOptions, shiftOptions] = answers[Math.min(read++, answers.length - 1)];
          return { ...snapshot, fields: [{ ...session, options: sessionOptions }, { ...shift, options: shiftOptions }] };
        },
      });
    };

    const partial = await wait([[[], []], [loaded, []]]);
    expect(partial.status).toBe('timeout');
    expect(partial.snapshot.fields.map((field: any) => field.options)).toEqual([loaded, []]);

    // Confirmed in two reads, then the list box is redrawn empty or shows something else once.
    const other = [{ label: 'Night', value: 'NI' }];
    for (const later of [[], other]) {
      const redrawn = await wait([[loaded, []], [loaded, []], [later, []], [[], []]]);
      expect(redrawn.status).toBe('timeout');
      expect(redrawn.snapshot.fields.map((field: any) => field.options)).toEqual([loaded, []]);
    }

    // A catalogue that keeps changing was never stable: nothing is carried over.
    const halves = loaded.map((option) => [option]);
    let turn = 0;
    const changing = await waitForStableSuccessFactorsPicklist(page, snapshot, {
      readFields: async () => ({ ...snapshot, fields: [{ ...session, options: halves[turn++ % 2] }, shift] }),
    });
    expect(changing).toEqual({ status: 'timeout', snapshot });

    const ready = await wait([[loaded, []], [loaded, loaded]]);
    expect(ready.status).toBe('ready');
    expect(ready.snapshot.fields.map((field: any) => field.options)).toEqual([loaded, loaded]);
  });

  it('asks for a current permit in a text field while keeping native picklists fail-closed', () => {
    const candidate = { identity: {}, profile: {}, answers: {} };
    const textField = {
      id: 'permit-text', kind: 'text', inputType: 'text',
      label: 'Which work authorization do you hold? *', required: true, value: '',
    };
    const textRequirement = portalRequirementsFromMissingRequired([textField], [], {
      candidate, candidateLocale: 'en',
    });

    expect(textRequirement.unreadableFields).toBeUndefined();
    expect(textRequirement.questions).toHaveLength(1);
    expect(textRequirement.questions[0]).toMatchObject({
      applicationQuestion: textField.label,
      type: 'choice',
      options: expect.arrayContaining([expect.any(String)]),
    });

    const nativeRequirement = portalRequirementsFromMissingRequired([{
      ...textField, id: 'permit-select', kind: 'select', inputType: 'select',
    }], [], { candidate, candidateLocale: 'en' });
    expect(nativeRequirement.unreadableFields).toEqual(['permit-select']);
  });

  it('does not promote a prefilled current permit into agent portal answers', async () => {
    const fixture = fakePage({ conditional: false });
    const { page, window } = fixture;
    (page as any).ariaSnapshot = async () => '- textbox "Which work authorization do you hold?" [ref=e1]';
    window.document.querySelector('form')?.insertAdjacentHTML('beforeend', '<label for="permit">Which work authorization do you hold?</label><input id="permit" value="Permesso G">');
    window.document.querySelector('label[for="country"]')?.remove();
    window.document.getElementById('country')?.remove();
    window.document.querySelector('label[for="motivation"]')?.remove();
    window.document.getElementById('motivation')?.remove();
    window.document.getElementById('next')?.remove();
    window.document.getElementById('submit')?.remove();
    const candidate = {
      identity: { email: 'candidate@example.test', address: { country: 'Italia' } },
      profile: { workPermit: 'Permesso G' },
      answers: {},
      portalQuestionsAnswered: [],
    };
    let agentCandidate: any = null;
    const codex = async ({ prompt, schema }: any) => {
      if (schema?.properties?.status) {
        const text = String(prompt);
        const start = text.indexOf('{"agentPage":');
        const end = text.indexOf('\n\nPage snapshot:', start);
        agentCandidate = JSON.parse(text.slice(start, end)).candidate;
        return { status: 'stuck', reason: 'synthetic handoff', actions: [], advanceRef: '', submitRef: '', questions: [] };
      }
      return { actions: [], missingRequired: [] };
    };
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };

    await submitViaPortal({
      applyUrl: page.url(), job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en', candidate,
      files: {}, skipPostingCheck: true, maxSteps: 1, codex, launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(agentCandidate).not.toBeNull();
    expect(agentCandidate.answers).not.toHaveProperty('work_permit');
    expect(agentCandidate.portalQuestionsAnswered).toEqual([]);
  });

  it('replans after privacy acceptance and does not create an account when it reveals an unknown required answer', async () => {
    const fixture = fakePage({ registration: true, privacyRevealsUnknown: true });
    const { page, window, ctaClicks } = fixture;
    const candidate = { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {} };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      return {
        actions: [],
        missingRequired: plannerCalls > 1
          ? [{ fieldId: fieldId('unknown-requirement'), question: 'Which professional certification do you hold?', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const accountEvents: string[] = [];
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate,
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => { accountEvents.push('save'); },
          mark: async () => { accountEvents.push('mark'); },
          discard: async () => { accountEvents.push('discard'); },
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Which professional certification do you hold? *',
    ]);
    expect(window.document.getElementById('privacy-dialog')).toBeNull();
    expect(window.document.getElementById('unknown-requirement')).not.toBeNull();
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
    expect(window.document.getElementById('submit')?.getAttribute('data-clicked')).not.toBe('true');
    expect(ctaClicks).toEqual([]);
    // A candidate-question handoff happens before credentials are persisted.
    expect(accountEvents).toEqual([]);
  });

  it('batches already visible hard questions with hard questions revealed by privacy acceptance', async () => {
    const fixture = fakePage({ registration: true, privacyRevealsUnknown: true });
    const { page, window } = fixture;
    const candidate = { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {} };
    const form = window.document.querySelector('form')!;
    form.insertAdjacentHTML('beforeend', '<label for="initial-requirement">When could you start?</label><input id="initial-requirement" name="initial-requirement" required>');
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      const missingRequired = [
        { fieldId: fieldId('initial-requirement'), question: 'When could you start?', why: '', type: 'text', options: [] },
      ];
      if (plannerCalls > 1) missingRequired.push({
        fieldId: fieldId('unknown-requirement'), question: 'Which professional certification do you hold?', why: '', type: 'text', options: [],
      });
      return { actions: [], missingRequired };
    };
    const accountEvents: string[] = [];
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate,
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => { accountEvents.push('save'); },
          mark: async () => { accountEvents.push('mark'); },
          discard: async () => { accountEvents.push('discard'); },
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'When could you start?',
      'Which professional certification do you hold? *',
    ]);
    expect(window.document.getElementById('privacy-dialog')).toBeNull();
    expect(window.document.getElementById('unknown-requirement')).not.toBeNull();
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
    expect(window.document.getElementById('submit')?.getAttribute('data-clicked')).not.toBe('true');
    expect(accountEvents).toEqual([]);
  });

  it('hands off a required CV revealed by privacy when no verified upload is available', async () => {
    const fixture = fakePage({ registration: true, privacyRevealsRequiredFile: true });
    const { page, window, ctaClicks } = fixture;
    const candidate = { identity: { email: 'candidate@example.test' }, profile: {} };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      return {
        actions: [],
        missingRequired: plannerCalls > 1
          ? [{ fieldId: fieldId('required-cv'), question: 'Curriculum Vitae', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const accountEvents: string[] = [];
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate,
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => { accountEvents.push('save'); },
          mark: async () => { accountEvents.push('mark'); },
          discard: async () => { accountEvents.push('discard'); },
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(result.handoff).toBe('portal_required_file_unhandled');
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
    expect(window.document.getElementById('submit')?.getAttribute('data-clicked')).not.toBe('true');
    expect(ctaClicks).toEqual([]);
    expect(accountEvents).toEqual([]);
  });

  it('replans a registration after known answers reveal conditional questions before asking the candidate', async () => {
    const fixture = fakePage({ registration: true });
    const { page, window } = fixture;
    const candidate = { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {} };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      const missingRequired = [
        { fieldId: fieldId('motivation'), question: 'Why are you interested in this role?', why: '', type: 'text', options: [] },
      ];
      if (plannerCalls > 1) {
        missingRequired.push(
          { fieldId: fieldId('authorization'), question: 'Which work authorization do you hold?', why: '', type: 'text', options: [] },
          { fieldId: fieldId('availability'), question: 'When could you start?', why: '', type: 'text', options: [] },
        );
      }
      return {
        actions: plannerCalls === 1
          ? [{ fieldId: fieldId('country'), action: 'select', value: 'Italia', document: 'none', source: 'identity', evidence: '' }]
          : [],
        missingRequired,
      };
    };
    const accountEvents: string[] = [];
    const snapshot = await extractFields(page, { listboxOptions: false });
    const result = await handleAuth({
      page,
      snapshot,
      ctx: {
        candidate,
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => { accountEvents.push('save'); },
          mark: async () => { accountEvents.push('mark'); },
          discard: async () => { accountEvents.push('discard'); },
        },
      },
    });

    expect(plannerCalls).toBe(3);
    expect(elementValue(window, '#country')).toBe('IT');
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Why are you interested in this role? *',
      'Which work authorization do you hold? *',
      'When could you start? *',
    ]);
    expect(result.questions[1].question).toBe('Are you a Swiss citizen, or do you hold a Swiss permit valid today?');
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
    expect(accountEvents).toEqual([]);
  });

  // Value-shape invariant (SuccessFactors #17094/#17181): a value the control
  // cut at its maxlength is a named finding, not a silent mismatch, and the
  // same cut value is not retyped until the replan budget runs out.
  it('names a registration answer the control cut at its maxlength and stops retyping it', async () => {
    const { page, window } = fakePage({ registration: true });
    window.document.querySelector('form')!.insertAdjacentHTML('afterbegin',
      '<label for="last-name">Last name *</label><input id="last-name" name="last-name" type="text" maxlength="5" required>');
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      return {
        actions: [{ fieldId: fieldId('last-name'), action: 'fill', value: 'Provalunga', document: 'none', source: 'identity', evidence: '' }],
        missingRequired: [],
      };
    };
    const diagnostics: any = { data: {}, beforeClick: () => {}, afterClick: () => {} };
    const accountEvents: string[] = [];
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test', lastName: 'Provalunga' }, profile: {} },
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => { accountEvents.push('save'); },
          mark: async () => { accountEvents.push('mark'); },
          discard: async () => { accountEvents.push('discard'); },
        },
      },
      diagnostics,
    });

    const finding = { fieldId: fieldId('last-name'), label: 'Last name *', expected: 'name', shape: 'truncated', maxLength: 5 };
    expect(result).toEqual({ handoff: 'portal_needs_candidate', valueShapes: [finding] });
    expect(plannerCalls).toBe(2);
    expect(diagnostics.data.valueShape).toEqual([{ phase: 'registration', ...finding }]);
    expect(JSON.stringify({ result, diagnostics: diagnostics.data })).not.toContain('Provalunga');
    expect(accountEvents).toEqual([]);
  });

  it('replans after a successful CV upload reveals a hard required question', async () => {
    const fixture = fakePage({ registration: true, uploadRevealsUnknown: true });
    const { page, window } = fixture;
    (window.document.getElementById('country') as HTMLSelectElement).value = 'IT';
    (window.document.getElementById('motivation') as HTMLTextAreaElement).value = 'I want this role.';
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      return {
        actions: plannerCalls === 1
          ? [{ fieldId: fieldId('resume'), action: 'upload', document: 'cv', source: 'candidate_document', evidence: '' }]
          : [],
        missingRequired: plannerCalls > 1
          ? [{ fieldId: fieldId('certification'), question: 'Which professional certification do you hold?', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {} },
        candidateLocale: 'en',
        language: 'en',
        files: { cv: '/tmp/cv.pdf' },
        codex,
        accounts: {
          load: async () => null,
          save: async () => {},
          mark: async () => {},
          discard: async () => {},
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Which professional certification do you hold? *',
    ]);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('does not treat a Workday file selection without an upload receipt as complete', async () => {
    const fixture = fakePage({ registration: true, uploadRevealsUnknown: true, workdayUploadUnconfirmed: true });
    const { page, window, ctaClicks } = fixture;
    let clock = realNow();
    Date.now = () => clock;
    const waitForTimeout = page.waitForTimeout;
    page.waitForTimeout = async (ms: number) => {
      clock += ms;
      await waitForTimeout(ms);
    };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      return {
        actions: [{ fieldId: fieldId('resume'), action: 'upload', document: 'cv', source: 'candidate_document', evidence: '' }],
        missingRequired: [],
      };
    };
    const accountEvents: string[] = [];
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
        candidateLocale: 'en',
        language: 'en',
        files: { cv: '/tmp/cv.pdf' },
        codex,
        accounts: {
          load: async () => null,
          save: async () => { accountEvents.push('save'); },
          mark: async () => { accountEvents.push('mark'); },
          discard: async () => { accountEvents.push('discard'); },
        },
      },
    });

    expect(result.handoff).toBe('portal_required_file_unhandled');
    expect(ctaClicks).toEqual([]);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
    expect(accountEvents).toEqual([]);
  });

  it('replans after a privacy-revealed known answer exposes another hard question', async () => {
    const fixture = fakePage({ registration: true, privacyRevealsKnownAnswer: true });
    const { page, window } = fixture;
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      return {
        actions: plannerCalls === 2
          ? [{ fieldId: fieldId('origin-region'), action: 'select', value: 'Lombardy', source: 'candidate_profile', evidence: 'profile region' }]
          : [],
        missingRequired: plannerCalls > 2
          ? [{ fieldId: fieldId('origin-question'), question: 'Which certification is recognized in Lombardy?', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test', address: { country: 'Svizzera' } }, profile: { region: 'Lombardy' } },
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => {},
          mark: async () => {},
          discard: async () => {},
        },
      },
    });

    expect(plannerCalls).toBe(3);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Which certification is recognized in Lombardy? *',
    ]);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('replans after password entry reveals a hard required question', async () => {
    const fixture = fakePage({ registration: true, passwordRevealsUnknown: true });
    const { page, window } = fixture;
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      return {
        actions: [],
        missingRequired: plannerCalls > 1
          ? [{ fieldId: fieldId('password-question'), question: 'Which security clearance do you hold?', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => {},
          mark: async () => {},
          discard: async () => {},
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Country of residence *',
      'Why are you interested in this role? *',
      'Which security clearance do you hold? *',
    ]);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('replans when a hard question appears asynchronously without a planned answer action', async () => {
    const fixture = fakePage({ registration: true, asyncRevealsUnknown: true });
    const { page, window } = fixture;
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      return {
        actions: [],
        missingRequired: plannerCalls > 1
          ? [{ fieldId: fieldId('late-question'), question: 'Which professional certification do you hold?', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => {},
          mark: async () => {},
          discard: async () => {},
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Country of residence *',
      'Why are you interested in this role? *',
      'Which professional certification do you hold? *',
    ]);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('replans when a field description changes without adding a control', async () => {
    const fixture = fakePage({ registration: true, asyncDescriptionChanges: true });
    const { page, window } = fixture;
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const plannerInputs: string[] = [];
    const codex = async ({ prompt }: any) => {
      const serializedPrompt = JSON.stringify(prompt);
      if (serializedPrompt.includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      plannerInputs.push(serializedPrompt);
      return {
        actions: [],
        missingRequired: plannerCalls > 1
          ? [{ fieldId: fieldId('motivation'), question: 'Describe your experience leading regional teams.', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => {},
          mark: async () => {},
          discard: async () => {},
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Country of residence *',
      'Describe your experience leading regional teams.',
    ]);
    expect(plannerInputs.some((input) => input.includes('Describe your experience leading regional teams.'))).toBe(true);
    expect(plannerInputs.some((input) => input.includes('textarea_123'))).toBe(true);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('replans when autofill changes only a field value without adding markup', async () => {
    const fixture = fakePage({ registration: true, asyncValueChanges: true });
    const { page, window } = fixture;
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    const initialControlCount = window.document.querySelectorAll('input, textarea, select').length;
    let plannerCalls = 0;
    const plannerInputs: string[] = [];
    const codex = async ({ prompt }: any) => {
      if (JSON.stringify(prompt).includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      plannerCalls += 1;
      plannerInputs.push(JSON.stringify(prompt));
      return {
        actions: [],
        missingRequired: plannerCalls > 1
          ? [{ fieldId: fieldId('motivation'), question: 'Describe the autofilled answer before applying.', why: '', type: 'text', options: [] }]
          : [],
      };
    };
    const result = await handleAuth({
      page,
      snapshot: await extractFields(page, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
        candidateLocale: 'en',
        language: 'en',
        files: {},
        codex,
        accounts: {
          load: async () => null,
          save: async () => {},
          mark: async () => {},
          discard: async () => {},
        },
      },
    });

    expect(plannerCalls).toBe(2);
    expect(window.document.querySelectorAll('input, textarea, select')).toHaveLength(initialControlCount);
    expect(elementValue(window, '#motivation')).toBe('Autofilled by the application');
    expect(result.questions.map((question: any) => question.applicationQuestion)).toEqual([
      'Country of residence *',
      'Why are you interested in this role? *',
    ]);
    expect(plannerInputs.some((input) => input.includes('Autofilled by the application'))).toBe(true);
    expect(window.document.getElementById('create')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('applies known answers, waits for conditional fields, and sends one stable question batch', async () => {
    const fixture = fakePage();
    const { page, window, extractionTrace } = fixture;
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const plannerCalls: string[][] = [];
    const plannerTrace: any[] = [];
    const candidate = { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {} };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    const codex = async ({ prompt }: any) => {
      if (String(prompt).includes('You localize questions from an online job application')) {
        return sameLanguageLocalization(prompt);
      }
      plannerCalls.push([...window.document.querySelectorAll('input,textarea,select')].map((field: any) => field.id));
      const missingRequired = [
        { fieldId: fieldId('motivation'), question: 'Why are you interested in this role?', why: '', type: 'text', options: [] },
      ];
      if (window.document.getElementById('authorization')) {
        missingRequired.push({ fieldId: fieldId('authorization'), question: 'Which work authorization do you hold?', why: '', type: 'text', options: [] });
      }
      if (window.document.getElementById('availability')) {
        missingRequired.push({ fieldId: fieldId('availability'), question: 'When could you start?', why: '', type: 'text', options: [] });
      }
      const actions = plannerCalls.length === 1
        ? [{ fieldId: fieldId('country'), action: 'select', value: 'Italia', document: 'none', source: 'identity', evidence: '' }]
        : [];
      const extracted = await extractFields(page, { listboxOptions: false });
      const guarded = guardPlan({ actions, missingRequired }, extracted.fields, candidate);
      const mapped = portalRequirementsFromMissingRequired(extracted.fields, guarded.missingRequired);
      plannerTrace.push({
        visibleFields: [...window.document.querySelectorAll('input,textarea,select')].map((field: any) => ({
          id: field.id, aaId: field.getAttribute('data-aa-id'),
        })),
        actions: actions.map(({ fieldId, action }) => ({ fieldId, action })),
        missingRequired: missingRequired.map((item: any) => ({
          fieldId: item.fieldId, question: item.question,
          applicationQuestion: item.applicationQuestion, portalQuestion: item.portalQuestion,
        })),
        guardedActions: guarded.actions.map(({ fieldId, action, value }: any) => ({ fieldId, action, value })),
        guardedMissingRequired: guarded.missingRequired.map(({ fieldId, question, portalQuestion }: any) => ({ fieldId, question, portalQuestion })),
        mapped: { unreadableFields: mapped.unreadableFields || [], questions: mapped.questions.map(({ applicationQuestion, question }: any) => ({ applicationQuestion, question })) },
      });
      return { actions, missingRequired };
    };

    const result = await submitViaPortal({
      applyUrl: page.url(),
      job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en',
      candidate,
      files: {}, skipPostingCheck: true, maxSteps: 5,
      codex, launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(result.event.type, portalRunSummary(result, plannerTrace, extractionTrace)).toBe('submit_needs_candidate');
    expect(elementValue(window, '#country')).toBe('IT');
    expect(result.event.questions.map((question: any) => question.question)).toEqual([
      'Why are you interested in this role? *',
      'Are you a Swiss citizen, or do you hold a Swiss permit valid today?',
      'When could you start? *',
    ]);
    expect(plannerCalls.some((fields) => fields.includes('availability'))).toBe(true);
    expect(window.document.getElementById('next')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('waits for delayed SuccessFactors options and matches them to the same field and frame', async () => {
    const applyUrl = 'https://career5.successfactors.eu/career?company=examplep1&career_ns=job_application&career_job_req_id=4723';
    const portalCareerUrl = 'https://career5.successfactors.eu/portalcareer';
    const postingUrl = 'https://jobs.example.test/job/synthetic-role/4723/';
    const postingRouteProof = { via: 'successfactors', applyUrl, postingUrl };
    // Use a choice the planner cannot infer from candidate facts or referral rules.
    const fixture = fakePage({ conditional: false, successFactorsPicklist: true });
    const { page, window, extractionTrace } = fixture;
    const list = window.document.getElementById('onboarding-session-list')!;
    list.innerHTML = '';
    // The verified posting navigates to the mounted SuccessFactors form.
    const goto = page.goto.bind(page);
    page.goto = async (target: string) => {
      const response = await goto(target);
      if (target === postingUrl) {
        page.setUrl(portalCareerUrl);
        page.after(7500, () => {
          list.innerHTML = '<div role="option">Morning session</div><div role="option">Afternoon session</div>';
        });
      }
      return response;
    };
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    const candidate = {
      identity: { email: 'candidate@example.test', address: { country: 'Italia' } },
      profile: {},
    };
    let plannerSawLoadedOptions = false;
    const codex = async ({ prompt }: any) => {
      const text = String(prompt);
      if (text.includes('Morning session') && text.includes('Afternoon session')) plannerSawLoadedOptions = true;
      if (text.includes('You localize questions from an online job application')) return sameLanguageLocalization(prompt);
      if (text.includes('Some required fields have no readable label')) {
        return {
          status: 'needs_candidate', actions: [], questions: [{
            question: 'What onboarding session would you choose?', applicationQuestion: 'What onboarding session would you choose? *',
            why: '', type: 'choice', options: [], applicationOptions: [], optionMap: [], validation: {},
          }],
        };
      }
      return {
        actions: [],
        missingRequired: [{ fieldId: fieldId('onboarding-session'), question: 'What onboarding session would you choose?', why: '', type: 'choice', options: [] }],
      };
    };

    const result = await submitViaPortal({
      applyUrl, postingUrl, postingRouteProof,
      job: { title: 'Synthetic role', company: 'Example AG', url: postingUrl },
      channelType: 'successfactors', language: 'en', candidateLocale: 'en', candidate,
      files: {}, skipPostingCheck: true, maxSteps: 3, codex, launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(result.event.type, portalRunSummary(result, [], extractionTrace)).toBe('submit_needs_candidate');
    expect(plannerSawLoadedOptions).toBe(true);
    expect(result.event.questions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        applicationQuestion: 'What onboarding session would you choose? *',
        applicationOptions: ['Morning session', 'Afternoon session'],
        options: ['Morning session', 'Afternoon session'],
      }),
    ]));
    expect(result.event.questions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ applicationQuestion: 'Country of residence *' }),
    ]));
    expect(result.event.reason).not.toBe('question_label_unreadable');
    expect(window.document.getElementById('next')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('resets the bounded redraw budget after a new SPA step that reuses the same URL', async () => {
    const fixture = fakePage({ multiStep: true });
    const { page, window, extractionTrace } = fixture;
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    const plannerTrace: any[] = [];
    const candidate = { identity: { email: 'candidate@example.test', address: { country: 'Italia', city: 'Como', postalCode: '22100' } }, profile: {} };
    const codex = async ({ prompt }: any) => {
      if (String(prompt).includes('You localize questions from an online job application')) {
        return sameLanguageLocalization(prompt);
      }
      const pageNumber = Number(window.document.querySelector('form')?.getAttribute('data-page') || '1');
      const fields = new Set([...window.document.querySelectorAll('input,textarea,select')].map((field: any) => field.id));
      if (pageNumber === 1 && !fields.has('city')) {
        const plan = { actions: [{ fieldId: fieldId('country'), action: 'select', value: 'Italia', document: 'none', source: 'identity', evidence: '' }], missingRequired: [] };
        const extracted = await extractFields(page, { listboxOptions: false });
        const guarded = guardPlan(plan, extracted.fields, candidate);
        plannerTrace.push({ pageNumber, fields: [...fields], actions: plan.actions.map(({ fieldId, action }) => ({ fieldId, action })), guardedActions: guarded.actions, guardedMissingRequired: guarded.missingRequired, missingRequired: [] });
        return plan;
      }
      if (pageNumber === 1 && !fields.has('postal')) {
        const plan = { actions: [{ fieldId: fieldId('city'), action: 'fill', value: 'Como', document: 'none', source: 'identity', evidence: '' }], missingRequired: [] };
        const extracted = await extractFields(page, { listboxOptions: false });
        const guarded = guardPlan(plan, extracted.fields, candidate);
        plannerTrace.push({ pageNumber, fields: [...fields], actions: plan.actions.map(({ fieldId, action }) => ({ fieldId, action })), guardedActions: guarded.actions, guardedMissingRequired: guarded.missingRequired, missingRequired: [] });
        return plan;
      }
      if (pageNumber === 1) {
        const plan = { actions: [{ fieldId: fieldId('postal'), action: 'fill', value: '22100', document: 'none', source: 'identity', evidence: '' }], missingRequired: [] };
        const extracted = await extractFields(page, { listboxOptions: false });
        const guarded = guardPlan(plan, extracted.fields, candidate);
        plannerTrace.push({ pageNumber, fields: [...fields], actions: plan.actions.map(({ fieldId, action }) => ({ fieldId, action })), guardedActions: guarded.actions, guardedMissingRequired: guarded.missingRequired, missingRequired: [] });
        return plan;
      }
      if (!fields.has('availability')) {
        const plan = { actions: [{ fieldId: fieldId('country'), action: 'select', value: 'Italia', document: 'none', source: 'identity', evidence: '' }], missingRequired: [] };
        plannerTrace.push({ pageNumber, fields: [...fields], actions: plan.actions.map(({ fieldId, action }) => ({ fieldId, action })), missingRequired: [] });
        return plan;
      }
      const plan = {
        actions: [],
        missingRequired: [{ fieldId: fieldId('availability'), question: 'When could you start?', why: '', type: 'text', options: [] }],
      };
      const extracted = await extractFields(page, { listboxOptions: false });
      const guarded = guardPlan(plan, extracted.fields, candidate);
      const mapped = portalRequirementsFromMissingRequired(extracted.fields, guarded.missingRequired);
      plannerTrace.push({ pageNumber, fields: [...fields], actions: [], guardedActions: guarded.actions, guardedMissingRequired: guarded.missingRequired, mapped: { unreadableFields: mapped.unreadableFields || [], questions: mapped.questions }, missingRequired: plan.missingRequired.map(({ fieldId, question }) => ({ fieldId, question })) });
      return plan;
    };

    const result = await submitViaPortal({
      applyUrl: page.url(), job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en',
      candidate,
      files: {}, skipPostingCheck: true, maxSteps: 8, codex, launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(window.document.querySelector('form')?.getAttribute('data-page'), portalRunSummary(result, plannerTrace, extractionTrace)).toBe('2');
    expect(result.event.type).toBe('submit_needs_candidate');
    expect(result.event.questions.map((question: any) => question.question)).toEqual(['When could you start? *']);
  });

  it('does not ask stale questions when the page moves while its DOM cannot be read', async () => {
    const fixture = fakePage();
    const { page, window } = fixture;
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plans = 0;
    page.after(1000, () => {
      page.setUrl(`${page.url()}/step-2`);
      page.failFrameReads(10);
    });

    const result = await submitViaPortal({
      applyUrl: page.url(), job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en', candidate: { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {} },
      files: {}, skipPostingCheck: true, maxSteps: 5,
      codex: async () => {
        plans += 1;
        return {
          actions: plans === 1
            ? [{ fieldId: fieldId('country'), action: 'select', value: 'Italia', document: 'none', source: 'identity', evidence: '' }]
            : [],
          missingRequired: [{
            fieldId: fieldId('motivation'), question: 'Why are you interested in this role?', why: '', type: 'text', options: [],
          }],
        };
      },
      launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(page.url()).toContain('/step-2');
    expect(result.event.type).not.toBe('submit_needs_candidate');
  });

  it('keeps the native question for candidate review when localization is unavailable', async () => {
    const fixture = fakePage();
    const { page, window } = fixture;
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const fieldId = window.document.getElementById('motivation')?.getAttribute('data-aa-id') || '';
    const codex = async ({ prompt }: any) => {
      if (String(prompt).includes('You localize questions from an online job application')) throw new Error('provider unavailable');
      return { actions: [], missingRequired: [{
        fieldId, question: 'Warum interessierst du dich für diese Stelle?', why: '', type: 'text', options: [],
      }] };
    };

    const result = await submitViaPortal({
      applyUrl: page.url(), job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'de', candidateLocale: 'it',
      candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
      files: {}, skipPostingCheck: true, maxSteps: 3, codex, launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(result.event.type).toBe('submit_needs_candidate');
    const fallbackQuestion = result.event.questions.find((question: any) => question.localizationStatus === 'fallback');
    expect(fallbackQuestion).toBeDefined();
    expect(fallbackQuestion.applicationQuestion).toBeTruthy();
    expect(window.document.querySelector('#next')?.getAttribute('data-clicked')).not.toBe('true');
  });

  it('decides what the engine can before any translation: a failed translation does not stop a decided page', async () => {
    // Damiani rg82P9MP (2026-11-10): the translation for the candidate failed and the run handed off with
    // question_localization_unavailable; the decision engine, which ran only after the translation, never ran.
    const fixture = fakePage({ conditional: false });
    const { page, window } = fixture;
    window.document.querySelector('form')!.insertAdjacentHTML('afterbegin',
      '<label for="cash">Are you willing to handle cash register duties? *</label><select id="cash" name="cash" required><option value="">Choose one</option><option value="Y">Yes</option><option value="N">No</option></select>');
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    const calls = { plan: 0, decide: 0, localize: 0 };
    const codex = async ({ prompt, schema }: any) => {
      if (String(prompt).includes('You localize questions from an online job application')) {
        calls.localize += 1;
        throw new Error('provider unavailable');
      }
      if (schema?.properties?.decisions) {
        calls.decide += 1;
        const ids: string[] = schema.properties.decisions.items.properties.id.enum;
        return { decisions: ids.map((id) => ({ id, decision: 'answer', value: 'Yes', principle: 'application_success', category: '', reason: 'Suitability.' })) };
      }
      calls.plan += 1;
      return {
        actions: [{ fieldId: fieldId('motivation'), action: 'fill', value: 'Synthetic interest', document: 'none', source: 'draft', evidence: '' }],
        missingRequired: [{ fieldId: fieldId('cash'), question: 'Are you willing to handle cash register duties?', why: '', type: 'choice', options: ['Yes', 'No'] }],
      };
    };

    const result = await submitViaPortal({
      applyUrl: page.url(), job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'it',
      candidate: { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {}, platformFacts: {} },
      files: {}, skipPostingCheck: true, maxSteps: 3, codex, launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(calls.decide).toBe(1);
    expect(calls.localize).toBe(0);
    expect(calls.plan).toBeGreaterThanOrEqual(2);
    expect((window.document.getElementById('cash') as any).value).toBe('Y');
    expect(result.event.reason).not.toBe('question_localization_unavailable');
    expect(result.event.type).not.toBe('submit_needs_candidate');
  });

  it('does not send a partial batch when the required-field surface never settles', async () => {
    const fixture = fakePage({ conditional: false });
    const { page } = fixture;
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const fieldId = (id: string) => fixture.window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    for (let index = 1; index <= 48; index += 1) {
      page.after(index * 250, () => {
        const form = fixture.window.document.querySelector('form');
        form?.insertAdjacentHTML('beforeend', `<label for="volatile-${index}">Additional required field ${index} *</label><input id="volatile-${index}" required>`);
      });
    }

    const result = await submitViaPortal({
      applyUrl: page.url(), job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en', candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
      files: {}, skipPostingCheck: true, maxSteps: 3,
      codex: async () => ({
        actions: [],
        missingRequired: [{
          fieldId: fieldId('motivation'),
          question: 'Why are you interested in this role?', why: '', type: 'text', options: [],
        }],
      }),
      launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(result.event.type).not.toBe('submit_needs_candidate');
  });

  it('does not trigger a redraw replan on static forms after the runner fills choices and text fields', async () => {
    const fixture = fakePage({ conditional: false });
    const { page, window } = fixture;
    window.document.getElementById('next')!.textContent = 'Send application';
    const context: any = {
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    };
    page.context = () => context;
    const browser = { newContext: async () => context, close: async () => {}, version: () => '130.0.0.0' };
    const fieldId = (id: string) => window.document.getElementById(id)?.getAttribute('data-aa-id') || '';
    let plannerCalls = 0;
    const codex = async () => {
      plannerCalls += 1;
      return {
        actions: [
          { fieldId: fieldId('country'), action: 'select', value: 'Italia', document: 'none', source: 'identity', evidence: '' },
          { fieldId: fieldId('motivation'), action: 'fill', value: 'Experienced candidate', document: 'none', source: 'draft', evidence: '' },
        ],
        missingRequired: [],
      };
    };

    const result = await submitViaPortal({
      applyUrl: page.url(),
      job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en',
      candidate: { identity: { email: 'candidate@example.test', address: { country: 'Italia' } }, profile: {} },
      files: {}, dryRun: true, skipPostingCheck: true, maxSteps: 3, codex, launch: async () => browser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(result.event.type).toBe('submit_handoff');
    expect(['dry_run', 'posting_unbound']).toContain(result.event.reason);
    expect(plannerCalls).toBe(1);
    expect(result.evidence.steps).toHaveLength(1);
    expect(result.evidence.steps.some((step: any) => step.redrawn)).toBe(false);
  });

  it('reports portal_needs_candidate only once portalRunDeadline expires and propagates early transportFault errors unchanged', async () => {
    const context = (page: any) => ({
      on: () => {}, off: () => {}, pages: () => [page], newPage: async () => page,
      close: async () => {}, waitForEvent: async () => null,
    });
    const expiredFixture = fakePage({ conditional: false });
    const expiredContext = context(expiredFixture.page);
    expiredFixture.page.context = () => expiredContext;
    const expiredBrowser = { newContext: async () => expiredContext, close: async () => {}, version: () => '130.0.0.0' };
    const expiredResult = await submitViaPortal({
      applyUrl: expiredFixture.page.url(),
      job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en',
      candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
      files: {}, skipPostingCheck: true, maxSteps: 3, maxRuntimeMs: 400,
      codex: async (request: any) => {
        await new Promise((resolve) => setTimeout(resolve, Number(request?.timeoutMs || 0) + 25));
        throw Object.assign(new Error('Codex auth broker rejected the request: Codex CLI timed out after 300ms'), { transportFault: true });
      },
      launch: async () => expiredBrowser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    });

    expect(expiredResult.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_needs_candidate' });
    expect(expiredResult.evidence.runtimeBudget).toBeTruthy();

    const earlyFixture = fakePage({ conditional: false });
    const earlyContext = context(earlyFixture.page);
    earlyFixture.page.context = () => earlyContext;
    const earlyBrowser = { newContext: async () => earlyContext, close: async () => {}, version: () => '130.0.0.0' };
    await expect(submitViaPortal({
      applyUrl: earlyFixture.page.url(),
      job: { title: 'Synthetic role', company: 'Example AG' },
      language: 'en', candidateLocale: 'en',
      candidate: { identity: { email: 'candidate@example.test' }, profile: {} },
      files: {}, skipPostingCheck: true, maxSteps: 3, maxRuntimeMs: 60_000,
      codex: async () => {
        throw Object.assign(new Error('Codex auth broker temporarily unavailable'), { transportFault: true });
      },
      launch: async () => earlyBrowser,
      accounts: { load: async () => null, save: async () => {}, mark: async () => {}, discard: async () => {} },
    })).rejects.toThrow('Codex auth broker temporarily unavailable');
  });

  it('never emits fill actions on checkboxes or file controls and extracts Umantis error banners', async () => {
    const consentField = {
      id: 'f18', kind: 'checkbox', inputType: 'checkbox',
      label: 'Ich bin mit der Datenschutzerklärung einverstanden', required: true, checked: false,
      context: 'Bewerbung', section: 'Datenschutzerklärung',
    };
    const fileField = { id: 'f1', kind: 'file', inputType: 'file', label: 'Foto', required: true };
    const plan = await planPage({
      snapshot: {
        url: 'https://recruitingapp-2800.umantis.com/Vacancies/6604/Application/New/1',
        fields: [fileField, consentField],
        buttons: [],
      },
      candidate: {
        identity: {}, profile: {}, answers: {},
        portalQuestionsAnswered: [
          { question: consentField.label, answer: '✓', source: 'rule', context: consentField.context, section: consentField.section },
          { question: fileField.label, answer: '[documento: Foto]', source: 'documents' },
        ],
      },
      candidateLocale: 'it',
      codex: async () => ({
        actions: [
          { fieldId: 'f1', action: 'upload', value: '', document: 'photo', source: 'documents', evidence: '' },
          { fieldId: 'f18', action: 'skip', value: '', document: 'none', source: 'consent', evidence: '' },
        ],
      }),
    });
    expect(plan.actions.filter((a: any) => a.fieldId === 'f18').map((a: any) => a.action)).toContain('check');
    expect(plan.actions.some((a: any) => a.action === 'fill')).toBe(false);

    const dom = new JSDOM(`<!doctype html><html><body>
      <div class="form_messagetext_errortext">Serverseitige Fehlermeldung</div>
      <div class="form_content_right">
        <span class="check_form_error_message">Dieser Login ist bereits im System vorhanden.</span>
        <input id="email" type="text" value="candidate@example.test">
      </div>
    </body></html>`, { url: 'https://recruitingapp-2800.umantis.com/Vacancies/6604/Application/New/1' });
    const fakeFrame = {
      url: () => 'https://recruitingapp-2800.umantis.com/Vacancies/6604/Application/New/1',
      evaluate: async (fn: any, arg: any) => inWindow(dom.window, () => fn(arg)),
      childFrames: () => [],
    };
    const fakeEvalPage: any = { url: () => fakeFrame.url(), frames: () => [fakeFrame], mainFrame: () => fakeFrame };
    const extracted = await extractFields(fakeEvalPage, { wait: false });
    expect(extracted.errors).toEqual([
      'Serverseitige Fehlermeldung',
      'Dieser Login ist bereits im System vorhanden.',
    ]);
  });

  it('drops unavailable extra upload actions on optional file fields and asks only when required', async () => {
    const optionalExtra = { id: 'f15', kind: 'file', label: 'form_data25', required: false };
    const requiredExtra = { id: 'f16', kind: 'file', label: 'Arbeitszeugnisse', required: true };
    const plan = await planPage({
      snapshot: { url: 'https://recruitingapp-2800.umantis.com/Vacancies/6604/Application/New/1', fields: [optionalExtra, requiredExtra], buttons: [] },
      candidate: {
        identity: {}, profile: {}, answers: {},
        documents: { cv: true, cover_letter: true, extra: [{ slot: 'photo', label: 'Foto' }] },
      },
      candidateLocale: 'it',
      codex: async () => ({
        actions: [
          { fieldId: 'f15', action: 'upload', value: '', document: 'extra_1', source: 'documents', evidence: '' },
          { fieldId: 'f16', action: 'upload', value: '', document: 'extra_2', source: 'documents', evidence: '' },
        ],
        missingRequired: [],
      }),
    });
    expect(plan.actions.some((a: any) => a.action === 'upload')).toBe(false);
    expect(plan.missingRequired.map((q: any) => q.fieldId)).toEqual(['f16']);
  });

  it.each([
    { label: 'preserves full 51-char email when login input sets maxlength="50"', acceptedValueLen: 51, expectedSubmits: 1, inputLabel: 'Benutzername:' },
    { label: 'preserves full 51-char email when login input is labeled "Phone or email" with maxlength="50"', acceptedValueLen: 51, expectedSubmits: 1, inputLabel: 'Phone or email' },
    { label: 'falls back to maxlength-truncated prefix when backend stored truncated email', acceptedValueLen: 50, expectedSubmits: 2, inputLabel: 'Benutzername:' },
  ])('$label', async ({ acceptedValueLen, expectedSubmits, inputLabel }) => {
    const alias50 = 'candidato.rossi12@candidature.frontaliereticino.ch';
    expect(alias50).toHaveLength(50);
    const overLimit = 'candidato.rossi123@candidature.frontaliereticino.ch';
    expect(overLimit).toHaveLength(51);
    expect(signInEmailValue({ maxLength: 50 }, overLimit)).toBe(overLimit.slice(0, 50));
    expect(signInEmailValue({ maxLength: 10 }, overLimit)).toBe(overLimit);

    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://recruitingapp-2800.umantis.com/Vacancies/6604/Application/Login/1',
    });
    const { window } = dom;
    Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent || ''; } });
    window.Element.prototype.getBoundingClientRect = () => ({ width: 80, height: 24 }) as DOMRect;
    const submittedEmails: string[] = [];
    const expectedEmail = overLimit.slice(0, acceptedValueLen);
    const renderLoginForm = (err = '') => {
      window.document.body.innerHTML = `${err ? `<div class="error">${err}</div>` : ''}
      <form id="login-form">
        <label for="input_UserName">${inputLabel}</label>
        <input id="input_UserName" type="text" name="UserName" maxlength="50">
        <label for="input_password">Passwort:</label>
        <input id="input_password" type="password" name="PassWord" maxlength="50">
        <button type="submit" name="Login">Login</button>
      </form>`;
      window.document.querySelector('button[name="Login"]')?.addEventListener('click', (event: any) => {
        event.preventDefault();
        const submitted = String((window.document.querySelector('#input_UserName') as any)?.value || '');
        submittedEmails.push(submitted);
        if (submitted === expectedEmail) {
          window.document.body.innerHTML = '<main><h1>Bewerbung</h1><label for="cv">Lebenslauf *</label><input id="cv" type="file" required><button type="submit">Absenden</button></main>';
        } else {
          renderLoginForm('Benutzername oder Passwort nicht korrekt');
        }
      });
    };
    renderLoginForm();
    const resolve = (selector: string) => {
      const m = /data-aa-id="([^"]+)"/.exec(selector);
      return m ? window.document.querySelector(`[data-aa-id="${m[1]}"]`) : window.document.querySelector(selector);
    };
    const makeLocator = (selector: string): any => ({
      first: () => makeLocator(selector),
      count: async () => (resolve(selector) ? 1 : 0),
      evaluate: async (fn: any, arg: any) => {
        const el = resolve(selector);
        if (!el) throw new Error(`missing ${selector}`);
        return fn(el, arg);
      },
      inputValue: async () => String((resolve(selector) as any)?.value || ''),
      fill: async (val: string) => {
        const el: any = resolve(selector);
        if (!el) throw new Error(`missing ${selector}`);
        const max = Number(el.getAttribute('maxlength'));
        el.value = Number.isFinite(max) && max > 0 ? String(val).slice(0, max) : String(val);
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
        el.dispatchEvent(new window.Event('change', { bubbles: true }));
      },
      click: async () => {
        const el: any = resolve(selector);
        if (!el) throw new Error(`missing ${selector}`);
        el.click();
      },
      waitFor: async () => {},
    });
    const fakeFrame: any = {
      url: () => 'https://recruitingapp-2800.umantis.com/Vacancies/6604/Application/Login/1',
      evaluate: async (fn: any, arg: any) => inWindow(window, () => fn(arg)),
      locator: (sel: string) => makeLocator(sel),
      childFrames: () => [],
    };
    const fakePage: any = {
      url: () => fakeFrame.url(),
      frames: () => [fakeFrame],
      mainFrame: () => fakeFrame,
      evaluate: fakeFrame.evaluate,
      locator: (sel: string) => makeLocator(sel),
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
    };
    const marked: any[] = [];
    const result = await handleAuth({
      page: fakePage,
      snapshot: await extractFields(fakePage, { listboxOptions: false }),
      ctx: {
        candidate: { identity: { email: overLimit }, profile: {} },
        candidateLocale: 'it',
        language: 'de',
        files: {},
        accounts: {
          load: async () => ({ email: overLimit, password: 'SecretPassword123!', status: 'pending', verifiedAt: null }),
          mark: async (_h: string, patch: any) => marked.push(patch),
          discard: async () => {},
        },
      },
    });
    expect(submittedEmails).toHaveLength(expectedSubmits);
    expect(submittedEmails[0]).toBe(overLimit);
    expect(submittedEmails[submittedEmails.length - 1]).toBe(expectedEmail);
    expect(result.handoff).toBeUndefined();
    expect(marked.some((m) => m.status === 'created')).toBe(true);
  });
});

function elementValue(window: any, selector: string) {
  return window.document.querySelector(selector)?.value;
}
