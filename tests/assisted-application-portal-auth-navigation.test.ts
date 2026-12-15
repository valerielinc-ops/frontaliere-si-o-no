import { describe, expect, it, vi } from 'vitest';
import { handleAuth, passwordControlMatches } from '../scripts/assisted-application/lib/portal/portal.mjs';

const URL = 'https://career74.sapsf.eu/career';

describe('assisted portal account navigation', () => {
  it('checks the current password input even when the snapshot redacts its value', async () => {
    const field = { id: 'password', frame: 0, inputType: 'password', value: '' };
    const control = { value: 'test-password' };
    const evaluate = vi.fn(async (read: (element: typeof control, expected: string) => boolean, expected: string) => read(control, expected));
    const locator = vi.fn(() => ({ first: () => ({ evaluate }) }));
    const page = { frames: () => [{ locator }] };

    expect(await passwordControlMatches(page, field, 'test-password')).toBe(true);
    expect(await passwordControlMatches(page, field, 'other-password')).toBe(false);
    expect(locator).toHaveBeenCalledWith('[data-aa-id="password"]');
    control.value = '';
    expect(await passwordControlMatches(page, field, 'test-password')).toBe(false);
    expect(field.value).toBe('');
  });

  it('hands off an existing-account registration page without creating another account', async () => {
    const save = vi.fn(async () => {});
    const page = { url: () => URL };
    const result = await handleAuth({
      page: page as any,
      snapshot: {
        url: URL,
        text: 'Sie haben bereits ein Bewerbungskonto bei der Bundesverwaltung. Dann loggen Sie sich hier ein.',
        fields: [
          { id: 'password', kind: 'text', inputType: 'password', label: 'Passwort', required: true },
          { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Passwort wiederholen', required: true },
        ],
        buttons: [{ id: 'create', text: 'Bewerbungskonto erstellen' }],
        links: [{ id: 'sign-in', text: 'Dann loggen Sie sich hier ein', href: '/career?login_ns=login' }],
        errors: [],
      } as any,
      ctx: { accounts: { load: vi.fn(async () => null), save } } as any,
    });

    expect(result).toMatchObject({ handoff: 'account', accountFailure: { code: 'login_unobserved', stage: 'login' } });
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps a complete SuccessFactors registration form out of the existing-account handoff', async () => {
    const result = await handleAuth({
      page: { url: () => URL } as any,
      snapshot: {
        url: URL,
        text: 'Sie haben bereits ein Bewerbungskonto bei der Bundesverwaltung. Dann loggen Sie sich hier ein.',
        fields: [
          { id: 'email', kind: 'text', inputType: 'text', label: 'E-Mail-Adresse: *', required: true },
          { id: 'email-repeat', kind: 'text', inputType: 'text', label: 'E-Mail-Adresse wiederholen: *', required: true },
          { id: 'password', kind: 'text', inputType: 'password', label: 'Passwort *', required: true },
          { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Passwort wiederholen: *', required: true },
          { id: 'first-name', kind: 'text', inputType: 'text', label: 'Vorname: *', required: true },
          { id: 'last-name', kind: 'text', inputType: 'text', label: 'Nachname: *', required: true },
          { id: 'country', kind: 'select', label: 'Land des Wohnorts:*', required: true, options: [{ value: 'CH', label: 'Schweiz' }] },
        ],
        buttons: [
          { id: 'privacy', text: 'Lesen und akzeptieren Sie die Datenschutzerklärung', disabled: false },
          { id: 'create', text: 'Bewerbungskonto erstellen', disabled: true },
        ],
        links: [], dialogs: [], errors: [], passwordVisible: true,
      } as any,
      ctx: { dryRun: true, accounts: { load: vi.fn(async () => null) } } as any,
    });

    expect(result).toEqual({ dryRun: true });
  });

  it('opens a SuccessFactors create-account link in the form frame when the page exposes only Login as a button', async () => {
    let pageKind: 'sign_in' | 'create' = 'sign_in';
    const click = vi.fn(async () => { pageKind = 'create'; });
    const linkLocator = {
      first: () => linkLocator,
      filter: () => linkLocator,
      waitFor: vi.fn(async () => {}),
      getAttribute: vi.fn(async () => '/career?login_ns=register'),
      click,
    };
    const loginFields = [
      { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', required: true, formId: 'login-form' },
      { id: 'password', kind: 'text', inputType: 'password', label: 'Passwort:*', required: true, formId: 'login-form' },
    ];
    const registrationFields = [
      ...loginFields,
      { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Passwort bestätigen:*', required: true },
    ];
    const formFrame = {
      url: () => URL,
      locator: vi.fn((selector: string) => {
        expect(selector).toBe('[data-aa-id="create-account"]');
        return linkLocator;
      }),
      evaluate: vi.fn(async () => ({
        url: URL,
        fields: pageKind === 'sign_in' ? loginFields : registrationFields,
        buttons: pageKind === 'sign_in' ? [{ id: 'login', text: 'Login', formId: 'login-form' }] : [],
        links: pageKind === 'sign_in' ? [{ id: 'create-account', text: 'Create an account' }] : [],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      })),
    };
    const hostFrame = {
      url: () => URL,
      evaluate: vi.fn(async () => ({
        url: URL,
        fields: [],
        buttons: [],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: false,
        errors: [],
        text: '',
      })),
    };
    const page = {
      url: () => URL,
      frames: () => [hostFrame, formFrame],
      mainFrame: () => hostFrame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({
        first: () => ({ waitFor: vi.fn(async () => { throw new Error('main-frame link not found'); }) }),
      })),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: {
        url: URL,
        fields: loginFields.map((field) => ({ ...field, frame: 1 })),
        buttons: [{ id: 'login', text: 'Login', frame: 1, formId: 'login-form' }],
        links: [{ id: 'create-account', text: 'Create an account', frame: 1 }],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      } as any,
      ctx: { accounts: { load: vi.fn(async () => null) } } as any,
    });

    expect(click).toHaveBeenCalledOnce();
    expect(page.getByRole).not.toHaveBeenCalled();
    expect(result.snapshot.fields.map((field: any) => field.label)).toEqual([
      'E-Mail-Adresse:*', 'Passwort:*', 'Passwort bestätigen:*',
    ]);
  });

  it('opens the explicit job-bound SuccessFactors registration view when sign-in has no create link', async () => {
    let currentUrl = 'https://career5.successfactors.eu/career?career_job_req_id=20604&career_ns=job_application&company=tenant1&lang=de_CH';
    let pageKind: 'sign_in' | 'create' = 'sign_in';
    const loginFields = [
      { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', required: true, frame: 0, formId: 'login-form' },
      { id: 'password', kind: 'text', inputType: 'password', label: 'Kennwort:*', required: true, frame: 0, formId: 'login-form' },
    ];
    const registrationFields = [
      ...loginFields,
      { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Kennwort bestätigen:*', required: true, frame: 0, formId: 'registration-form' },
    ];
    const frame = {
      url: () => currentUrl,
      goto: vi.fn(async (target: string) => { currentUrl = target; pageKind = 'create'; }),
      getByRole: vi.fn(() => ({
        filter: () => ({ first: () => ({ waitFor: vi.fn(async () => { throw new Error('create link not found'); }) }) }),
      })),
      evaluate: vi.fn(async () => ({
        url: currentUrl,
        fields: pageKind === 'sign_in' ? loginFields : registrationFields,
        buttons: pageKind === 'sign_in' ? [{ id: 'login', text: 'Anmelden', frame: 0, formId: 'login-form' }] : [],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      })),
    };
    const page = {
      url: () => currentUrl,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({
        filter: () => ({ first: () => ({ waitFor: vi.fn(async () => { throw new Error('page-level create link not found'); }) }) }),
      })),
    };
    const snapshot = {
      url: currentUrl,
      fields: loginFields,
      buttons: [{ id: 'login', text: 'Anmelden', frame: 0, formId: 'login-form' }],
      links: [],
      dialogs: [],
      captcha: false,
      passwordVisible: true,
      errors: [],
      text: '',
    };

    const result = await handleAuth({ page: page as any, snapshot: snapshot as any, ctx: { accounts: { load: vi.fn(async () => null) } } as any });

    expect(frame.goto).toHaveBeenCalledWith(
      'https://career5.successfactors.eu/career?career_job_req_id=20604&career_ns=job_application&company=tenant1&lang=de_CH&login_ns=register',
      { waitUntil: 'domcontentloaded', timeout: 60_000 },
    );
    expect(result.snapshot.fields.map((field: any) => field.label)).toEqual([
      'E-Mail-Adresse:*', 'Kennwort:*', 'Kennwort bestätigen:*',
    ]);
  });

  it('opens registration for a career5 legacy job route when sign-in exposes only Anmelden', async () => {
    let currentUrl = 'https://career5.successfactors.eu/career?company=hornbach&job=148901';
    let pageKind: 'sign_in' | 'create' = 'sign_in';
    const loginFields = [
      { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', required: true, frame: 0, formId: 'login-form' },
      { id: 'password', kind: 'text', inputType: 'password', label: 'Kennwort:*', required: true, frame: 0, formId: 'login-form' },
    ];
    const registrationFields = [
      ...loginFields,
      { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Kennwort bestätigen:*', required: true, frame: 0, formId: 'registration-form' },
    ];
    const frame = {
      url: () => currentUrl,
      goto: vi.fn(async (target: string) => { currentUrl = target; pageKind = 'create'; }),
      evaluate: vi.fn(async () => ({
        url: currentUrl,
        fields: pageKind === 'sign_in' ? loginFields : registrationFields,
        buttons: pageKind === 'sign_in' ? [{ id: 'login', text: 'Anmelden', frame: 0, formId: 'login-form' }] : [],
        links: [], dialogs: [], captcha: false, passwordVisible: true, errors: [], text: '',
      })),
    };
    const page = {
      url: () => currentUrl,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({
        filter: () => ({
          first: () => ({
            waitFor: vi.fn(async () => { throw new Error('late registration control not found'); }),
          }),
        }),
      })),
    };

    const result = await handleAuth({
      page: page as any,
      snapshot: {
        url: currentUrl,
        fields: loginFields,
        buttons: [{ id: 'login', text: 'Anmelden', frame: 0, formId: 'login-form' }],
        links: [], dialogs: [], captcha: false, passwordVisible: true, errors: [], text: '',
      } as any,
      ctx: { accounts: { load: vi.fn(async () => null) } } as any,
    });

    expect(frame.goto).toHaveBeenCalledWith(
      'https://career5.successfactors.eu/career?company=hornbach&job=148901&login_ns=register',
      { waitUntil: 'domcontentloaded', timeout: 60_000 },
    );
    expect(result.snapshot.fields.map((field: any) => field.label)).toEqual([
      'E-Mail-Adresse:*', 'Kennwort:*', 'Kennwort bestätigen:*',
    ]);
  });

  it('finds a late account link in the login form frame when the snapshot contains only Login', async () => {
    let pageKind: 'sign_in' | 'create' = 'sign_in';
    const click = vi.fn(async () => { pageKind = 'create'; });
    const unrelatedClick = vi.fn(async () => {});
    const linkLocator = {
      first: () => linkLocator,
      filter: () => linkLocator,
      waitFor: vi.fn(async () => {}),
      getAttribute: vi.fn(async () => '/career?login_ns=register'),
      click,
    };
    const loginFields = [
      { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', required: true, formId: 'login-form' },
      { id: 'password', kind: 'text', inputType: 'password', label: 'Passwort:*', required: true, formId: 'login-form' },
    ];
    const registrationFields = [
      ...loginFields,
      { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Passwort bestätigen:*', required: true },
    ];
    const formFrame = {
      url: () => URL,
      getByRole: vi.fn(() => linkLocator),
      evaluate: vi.fn(async () => ({
        url: URL,
        fields: pageKind === 'sign_in' ? loginFields : registrationFields,
        buttons: pageKind === 'sign_in' ? [{ id: 'login', text: 'Login', formId: 'login-form' }] : [],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      })),
    };
    const hostFrame = {
      url: () => URL,
      evaluate: vi.fn(async () => ({
        url: URL,
        fields: [],
        buttons: [],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: false,
        errors: [],
        text: '',
      })),
    };
    const unrelatedLink = {
      first: () => unrelatedLink,
      filter: () => unrelatedLink,
      waitFor: vi.fn(async () => {}),
      getAttribute: vi.fn(async () => '/career?login_ns=register'),
      click: unrelatedClick,
    };
    const unrelatedFrame = {
      url: () => URL,
      getByRole: vi.fn(() => unrelatedLink),
    };
    const page = {
      url: () => URL,
      frames: () => [hostFrame, formFrame, unrelatedFrame],
      mainFrame: () => hostFrame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({
        first: () => ({ waitFor: vi.fn(async () => { throw new Error('main-frame link not found'); }) }),
      })),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: {
        url: URL,
        fields: [
          { id: 'unrelated-field', kind: 'text', inputType: 'text', label: 'Unrelated field', frame: 2, formId: 'other-form' },
          ...loginFields.map((field) => ({ ...field, frame: 1 })),
        ],
        buttons: [
          { id: 'unrelated-button', text: 'Help', frame: 2, formId: 'other-form' },
          { id: 'login', text: 'Login', frame: 1, formId: 'login-form' },
        ],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      } as any,
      ctx: { accounts: { load: vi.fn(async () => null) } } as any,
    });

    expect(click).toHaveBeenCalledOnce();
    expect(unrelatedFrame.getByRole).not.toHaveBeenCalled();
    expect(unrelatedClick).not.toHaveBeenCalled();
    expect(formFrame.getByRole).toHaveBeenCalledWith('link', { name: expect.any(RegExp) });
    expect(page.getByRole).not.toHaveBeenCalled();
    expect(result.snapshot.fields.map((field: any) => field.label)).toEqual([
      'E-Mail-Adresse:*', 'Passwort:*', 'Passwort bestätigen:*',
    ]);
  });

  it('finds the visible late create-account button when a hidden duplicate comes first', async () => {
    let pageKind: 'sign_in' | 'create' = 'sign_in';
    const click = vi.fn(async () => { pageKind = 'create'; });
    const hiddenAccountButton = {
      waitFor: vi.fn(async () => { throw new Error('hidden account button selected'); }),
    };
    const visibleAccountButton = {
      waitFor: vi.fn(async () => {}),
      getAttribute: vi.fn(async () => null),
      click,
    };
    const accountButtons = {
      first: () => hiddenAccountButton,
      filter: vi.fn((options: { visible: boolean }) => {
        expect(options).toEqual({ visible: true });
        return { first: () => visibleAccountButton };
      }),
    };
    const missingLink = {
      first: () => missingLink,
      filter: () => missingLink,
      waitFor: vi.fn(async () => { throw new Error('form link not found'); }),
    };
    const loginFields = [
      { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', required: true, formId: 'login-form' },
      { id: 'password', kind: 'text', inputType: 'password', label: 'Passwort:*', required: true, formId: 'login-form' },
    ];
    const registrationFields = [
      ...loginFields,
      { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Passwort bestätigen:*', required: true },
    ];
    const formFrame = {
      url: () => URL,
      getByRole: vi.fn((role: string) => role === 'button' ? accountButtons : missingLink),
      evaluate: vi.fn(async () => ({
        url: URL,
        fields: pageKind === 'sign_in' ? loginFields : registrationFields,
        buttons: pageKind === 'sign_in' ? [{ id: 'login', text: 'Login', formId: 'login-form' }] : [],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      })),
    };
    const hostFrame = {
      url: () => URL,
      evaluate: vi.fn(async () => ({
        url: URL,
        fields: [],
        buttons: [],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: false,
        errors: [],
        text: '',
      })),
    };
    const page = {
      url: () => URL,
      frames: () => [hostFrame, formFrame],
      mainFrame: () => hostFrame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => ({
        first: () => ({ waitFor: vi.fn(async () => { throw new Error('main-frame control not found'); }) }),
      })),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: {
        url: URL,
        fields: loginFields.map((field) => ({ ...field, frame: 1 })),
        buttons: [{ id: 'login', text: 'Login', frame: 1, formId: 'login-form' }],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      } as any,
      ctx: { accounts: { load: vi.fn(async () => null) } } as any,
    });

    expect(click).toHaveBeenCalledOnce();
    expect(accountButtons.filter).toHaveBeenCalledOnce();
    expect(formFrame.getByRole).toHaveBeenCalledWith('button', { name: expect.any(RegExp) });
    expect(page.getByRole).not.toHaveBeenCalled();
    expect(result.snapshot.fields.map((field: any) => field.label)).toEqual([
      'E-Mail-Adresse:*', 'Passwort:*', 'Passwort bestätigen:*',
    ]);
  });

  it('does not click a matching main-frame account button when auth fields are in a child frame', async () => {
    const mainClick = vi.fn(async () => {});
    const mainButton = {
      getAttribute: vi.fn(async () => null),
      waitFor: vi.fn(async () => {}),
      click: mainClick,
    };
    const mainButtons = {
      first: () => mainButton,
      filter: vi.fn(() => ({ first: () => mainButton })),
    };
    const missingControl = {
      first: () => missingControl,
      filter: () => missingControl,
      waitFor: vi.fn(async () => { throw new Error('auth-frame control not found'); }),
    };
    const formFrame = {
      url: () => URL,
      getByRole: vi.fn(() => missingControl),
    };
    const hostFrame = { url: () => URL };
    const page = {
      url: () => URL,
      frames: () => [hostFrame, formFrame],
      mainFrame: () => hostFrame,
      getByRole: vi.fn(() => mainButtons),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: {
        url: URL,
        fields: [
          { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', frame: 1, formId: 'login-form' },
          { id: 'password', kind: 'text', inputType: 'password', label: 'Passwort:*', frame: 1, formId: 'login-form' },
        ],
        buttons: [{ id: 'login', text: 'Login', frame: 1, formId: 'login-form' }],
        links: [],
        dialogs: [],
        captcha: false,
        passwordVisible: true,
        errors: [],
        text: '',
      } as any,
      ctx: { accounts: { load: vi.fn(async () => null) } } as any,
    });

    expect(result).toMatchObject({ handoff: 'account', accountFailure: { code: 'no_create_button', stage: 'login' } });
    expect(page.getByRole).not.toHaveBeenCalled();
    expect(mainClick).not.toHaveBeenCalled();
  });

  it('does not use a matching account link from an unrelated frame', async () => {
    const unrelatedClick = vi.fn(async () => {});
    const unrelatedLink = {
      first: () => unrelatedLink,
      waitFor: vi.fn(async () => {}),
      getAttribute: vi.fn(async () => '/career?login_ns=register'),
      click: unrelatedClick,
    };
    const formFrame = {
      getByRole: vi.fn(() => ({
        filter: () => ({ first: () => ({ waitFor: vi.fn(async () => { throw new Error('form link not found'); }) }) }),
        first: () => ({ waitFor: vi.fn(async () => { throw new Error('form link not found'); }) }),
      })),
    };
    const unrelatedFrame = {
      getByRole: vi.fn(() => unrelatedLink),
    };
    const page = {
      url: () => URL,
      frames: () => [{}, formFrame, unrelatedFrame],
      mainFrame: () => ({}),
      getByRole: vi.fn(() => ({
        first: () => ({ waitFor: vi.fn(async () => { throw new Error('main-frame link not found'); }) }),
      })),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: {
        url: URL,
        fields: [
          { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', required: true, frame: 1, formId: 'login-form' },
          { id: 'password', kind: 'text', inputType: 'password', label: 'Passwort:*', required: true, frame: 1, formId: 'login-form' },
        ],
        buttons: [{ id: 'login', text: 'Login', frame: 1, formId: 'login-form' }],
        links: [],
        dialogs: [],
        passwordVisible: true,
      } as any,
      ctx: { accounts: { load: vi.fn(async () => null) } } as any,
    });

    expect(result).toMatchObject({ handoff: 'account', accountFailure: { code: 'no_create_button', stage: 'login' } });
    expect(unrelatedFrame.getByRole).not.toHaveBeenCalled();
    expect(unrelatedClick).not.toHaveBeenCalled();
  });

  it('retries a saved unverified SuccessFactors account when the job URL opens registration directly', async () => {
    const url = 'https://career5.successfactors.eu/career';
    const result = await handleAuth({
      page: { url: () => url } as any,
      snapshot: {
        url,
        fields: [
          { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse: *', required: true },
          { id: 'email-repeat', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse erneut eingeben: *', required: true },
          { id: 'password', kind: 'text', inputType: 'password', label: 'Wähle ein Kennwort: *', required: true },
          { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Kennwort erneut eingeben: *', required: true },
        ],
        buttons: [{ id: 'create', text: 'Konto anlegen', disabled: false }],
        links: [],
        dialogs: [],
        errors: [],
        text: '',
        passwordVisible: true,
      },
      ctx: {
        dryRun: true,
        accounts: { load: vi.fn(async () => ({ email: 'runner@example.test', password: 'synthetic-password', status: 'pending', verifiedAt: null })) },
      },
    });

    expect(result).toEqual({ dryRun: true });
  });

  it('uses a saved unverified SuccessFactors account when /career exposes only Anmelden', async () => {
    const url = 'https://career5.successfactors.eu/career';
    const values = new Map<string, string>();
    let signedIn = false;
    let showRegistration = false;
    const registrationClick = vi.fn(async () => {});
    const account = {
      email: 'runner@example.test',
      password: 'synthetic-password',
      status: 'pending',
      verifiedAt: null as number | null,
    };
    const accountMark = vi.fn(async (_host: string, patch: Record<string, unknown>) => {
      Object.assign(account, patch);
    });
    const loginFields = [
      { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse:*', required: true, formId: 'login-form', frame: 0 },
      { id: 'password', kind: 'text', inputType: 'password', label: 'Kennwort:*', required: true, formId: 'login-form', frame: 0 },
    ];
    const currentSnapshot = () => signedIn
      ? {
        url,
        fields: [{ id: 'first-name', kind: 'text', inputType: 'text', label: 'Vorname', frame: 0 }],
        buttons: [], links: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: 'Bewerbung',
      }
      : {
        url,
        fields: loginFields.map((field) => ({ ...field, value: field.inputType === 'password' ? '' : values.get(field.id) || '' })),
        buttons: [
          { id: 'login', text: 'Anmelden', disabled: false, frame: 0, formId: 'login-form' },
          ...(showRegistration ? [{ id: 'register', text: 'Registrieren', disabled: false, frame: 0, formId: 'login-form' }] : []),
        ],
        links: [], dialogs: [], captcha: false, passwordVisible: true, errors: [], text: '',
      };
    const unavailableRole = {
      filter: () => unavailableRole,
      first: () => unavailableRole,
      waitFor: vi.fn(async () => { throw new Error('registration-control-not-found'); }),
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => args ? currentSnapshot() : null),
      getByRole: vi.fn(() => unavailableRole),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const locator: any = {
          first: () => locator,
          click: vi.fn(async () => {
            if (id === 'login') signedIn = true;
            if (id === 'register') await registrationClick();
          }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected: string) => boolean, expected: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 0),
        };
        return locator;
      }),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => unavailableRole),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: currentSnapshot() as any,
      ctx: {
        accounts: {
          load: vi.fn(async () => account),
          mark: accountMark,
        },
      },
    });

    expect(values).toEqual(new Map([
      ['email', 'runner@example.test'],
      ['password', 'synthetic-password'],
    ]));
    expect(result).toMatchObject({ snapshot: { text: 'Bewerbung' }, reopen: true, pressed: 'id' });
    expect(accountMark).toHaveBeenCalledWith('career5.successfactors.eu', expect.objectContaining({
      status: 'created',
      verifiedAt: expect.any(Number),
    }));

    signedIn = false;
    showRegistration = true;
    const secondRun = await handleAuth({
      page: page as any,
      snapshot: currentSnapshot() as any,
      ctx: {
        accounts: {
          load: vi.fn(async () => account),
          mark: accountMark,
        },
      },
    });

    expect(secondRun).toMatchObject({ snapshot: { text: 'Bewerbung' }, reopen: true, pressed: 'id' });
    expect(registrationClick).not.toHaveBeenCalled();
  });

  it('exits handleAuth as created when Workday registration transitions directly to the application form even with field validation hints', async () => {
    const wdUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR134420/apply/applyManually';
    let created = false;
    const values = new Map<string, string>();
    const unavailableRole: any = {
      filter: () => unavailableRole,
      first: () => unavailableRole,
      waitFor: vi.fn(async () => { throw new Error('not-visible'); }),
    };
    const createSnapshot = () => ({
      url: wdUrl,
      fields: [
        { id: 'email', kind: 'text', inputType: 'email', label: 'Indirizzo e-mail', required: true, frame: 0, value: values.get('email') || '' },
        { id: 'pwd', kind: 'text', inputType: 'password', label: 'Password', required: true, frame: 0, value: values.get('pwd') || '' },
        { id: 'pwd2', kind: 'text', inputType: 'password', label: 'Verifica nuova password', required: true, frame: 0, value: values.get('pwd2') || '' },
      ],
      buttons: [{ id: 'create-btn', text: 'Crea account', disabled: false, frame: 0 }],
      links: [],
      dialogs: [],
      errors: [],
      passwordVisible: true,
      text: 'Crea account',
    });
    const personalInfoSnapshot = () => ({
      url: wdUrl,
      fields: [
        { id: 'source', kind: 'text', label: 'Come ci hai conosciuto?*', required: true, frame: 0, value: '' },
        { id: 'first', kind: 'text', label: 'Nome*', required: true, frame: 0, value: '' },
        { id: 'last', kind: 'text', label: 'Cognome*', required: true, frame: 0, value: '' },
        { id: 'country', kind: 'select', label: 'Paese*', required: true, frame: 0, value: '', options: [{ value: 'IT', label: 'Italia' }] },
      ],
      buttons: [{ id: 'next-btn', text: 'Salva e continua', disabled: false, frame: 0 }],
      links: [],
      dialogs: [],
      errors: ['Compilare i campi obbligatori'],
      passwordVisible: false,
      text: 'Le mie informazioni Salva e continua',
    });
    const currentSnapshot = () => (created ? personalInfoSnapshot() : createSnapshot());
    const frame = {
      url: () => wdUrl,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => (args ? currentSnapshot() : null)),
      getByRole: vi.fn(() => unavailableRole),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const loc: any = {
          first: () => loc,
          click: vi.fn(async () => { if (id === 'create-btn') created = true; }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected: string) => boolean, expected: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 0),
        };
        return loc;
      }),
    };
    const page = {
      url: () => wdUrl,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => unavailableRole),
    };
    const save = vi.fn(async () => {});
    const mark = vi.fn(async () => {});
    const discard = vi.fn(async () => {});
    const result = await handleAuth({
      page: page as any,
      snapshot: createSnapshot() as any,
      ctx: {
        candidateLocale: 'en',
        candidate: { identity: { firstName: 'Alex', lastName: 'Rossi', email: 'runner@example.test' } },
        accounts: { load: vi.fn(async () => null), save, mark, discard },
        codex: vi.fn(async () => ({
          actions: [{ fieldId: 'email', action: 'fill', value: 'runner@example.test' }],
          missingRequired: [],
        })),
      } as any,
    });

    expect(created).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith('tenant.wd3.myworkdayjobs.com', { status: 'created' });
    expect(discard).not.toHaveBeenCalled();
    expect(result).toMatchObject({ snapshot: { url: wdUrl, passwordVisible: false }, reopen: true });
  });

  it('re-applies create-account fields and checks consent when Workday redraws the form before clicking Crea account', async () => {
    const wdUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR134420/apply/applyManually';
    let redrawn = false;
    let created = false;
    const values = new Map<string, string>();
    const checked = new Map<string, boolean>();
    const unavailableRole: any = {
      filter: () => unavailableRole,
      first: () => unavailableRole,
      waitFor: vi.fn(async () => { throw new Error('not-visible'); }),
    };
    const buildSnapshot = () => {
      if (created) {
        return {
          url: wdUrl,
          fields: [
            { id: 'source', kind: 'text', label: 'Come ci hai conosciuto?*', required: true, frame: 0, value: '' },
            { id: 'first', kind: 'text', label: 'Nome*', required: true, frame: 0, value: '' },
          ],
          buttons: [{ id: 'next-btn', text: 'Salva e continua', disabled: false, frame: 0 }],
          links: [],
          dialogs: [],
          errors: [],
          passwordVisible: false,
          text: 'Le mie informazioni Salva e continua',
        };
      }
      const prefix = redrawn ? 'r-' : '';
      return {
        url: wdUrl,
        fields: [
          { id: `${prefix}email`, kind: 'text', inputType: 'text', autocomplete: 'email', label: 'Indirizzo e-mail*', required: true, frame: 0, value: values.get(`${prefix}email`) || '' },
          { id: `${prefix}pwd`, kind: 'text', inputType: 'password', label: 'Password*', required: true, frame: 0, value: values.get(`${prefix}pwd`) || '' },
          { id: `${prefix}pwd2`, kind: 'text', inputType: 'password', label: 'Verifica nuova password*', required: true, frame: 0, value: values.get(`${prefix}pwd2`) || '' },
          { id: `${prefix}privacy`, kind: 'checkbox', inputType: 'checkbox', label: "Acconsento all'Informativa sulla privacy dei talenti fornita.", required: false, checked: checked.get(`${prefix}privacy`) === true, frame: 0 },
        ],
        buttons: [{ id: `${prefix}create-btn`, text: 'Crea account', disabled: false, frame: 0 }],
        links: [],
        dialogs: [],
        errors: [],
        passwordVisible: true,
        text: 'Crea account',
      };
    };
    const frame = {
      url: () => wdUrl,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => (args ? buildSnapshot() : null)),
      getByRole: vi.fn(() => unavailableRole),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const liveInDom = () => created || (redrawn ? id.startsWith('r-') : !id.startsWith('r-'));
        const loc: any = {
          first: () => loc,
          click: vi.fn(async () => {
            if (id === 'r-create-btn' && values.get('r-email') && values.get('r-pwd') && values.get('r-pwd2') && checked.get('r-privacy')) {
              created = true;
            }
          }),
          fill: vi.fn(async (value: string) => {
            if (!liveInDom()) throw new Error('detached');
            values.set(id, value);
          }),
          setChecked: vi.fn(async (val: boolean) => {
            if (!liveInDom()) throw new Error('detached');
            checked.set(id, Boolean(val));
            if (id === 'privacy') redrawn = true;
          }),
          isChecked: vi.fn(async () => checked.get(id) === true),
          inputValue: vi.fn(async () => values.get(id) || ''),
          allInnerTexts: vi.fn(async () => []),
          evaluate: vi.fn(async (read: (element: { value: string }, expected?: string) => boolean, expected?: string) =>
            read({ value: liveInDom() ? (values.get(id) || '') : '' }, expected)),
          count: vi.fn(async () => (liveInDom() ? 1 : 0)),
        };
        return loc;
      }),
    };
    const page = {
      url: () => wdUrl,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => unavailableRole),
    };
    const save = vi.fn(async () => {});
    const mark = vi.fn(async () => {});
    const discard = vi.fn(async () => {});
    const result = await handleAuth({
      page: page as any,
      snapshot: buildSnapshot() as any,
      ctx: {
        candidateLocale: 'it',
        candidate: { identity: { firstName: 'Alex', lastName: 'Rossi', email: 'alex.rossi.ab23@candidature.frontaliereticino.ch' } },
        accounts: { load: vi.fn(async () => null), save, mark, discard },
        codex: vi.fn(async () => ({ actions: [], missingRequired: [] })),
      } as any,
    });

    expect(created).toBe(true);
    expect(checked.get('r-privacy')).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith('tenant.wd3.myworkdayjobs.com', { status: 'created' });
    expect(discard).not.toHaveBeenCalled();
    expect(result).toMatchObject({ snapshot: { url: wdUrl, passwordVisible: false }, reopen: true });
  });

  it('treats an errorless Workday redirect to /login with regenerated ids as unanswered instead of create_refused', async () => {
    const applyUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR134420/apply/applyManually';
    const loginUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/login';
    let redirected = false;
    const values = new Map<string, string>();
    const checked = new Map<string, boolean>();
    const unavailableRole: any = {
      filter: () => unavailableRole,
      first: () => unavailableRole,
      waitFor: vi.fn(async () => { throw new Error('not-visible'); }),
    };
    const buildSnapshot = () => {
      const prefix = redirected ? 'login-' : '';
      return {
        url: redirected ? loginUrl : applyUrl,
        fields: [
          { id: `${prefix}email`, kind: 'text', inputType: 'text', autocomplete: 'email', label: 'Indirizzo e-mail*', required: true, frame: 0, value: values.get(`${prefix}email`) || '' },
          { id: `${prefix}pwd`, kind: 'text', inputType: 'password', label: 'Password*', required: true, frame: 0, value: values.get(`${prefix}pwd`) || '' },
          { id: `${prefix}pwd2`, kind: 'text', inputType: 'password', label: 'Verifica nuova password*', required: true, frame: 0, value: values.get(`${prefix}pwd2`) || '' },
          { id: `${prefix}privacy`, kind: 'checkbox', inputType: 'checkbox', label: "Acconsento all'Informativa sulla privacy dei talenti fornita.", required: false, checked: checked.get(`${prefix}privacy`) === true, frame: 0 },
        ],
        buttons: [
          { id: `${prefix}create-btn`, text: 'Crea account', disabled: false, frame: 0 },
          { id: `${prefix}signin-link`, text: 'Accedi', disabled: false, frame: 0 },
          { id: `${prefix}forgot-link`, text: 'Password dimenticata', disabled: false, frame: 0 },
        ],
        links: [],
        dialogs: [],
        errors: [],
        passwordVisible: true,
        text: 'Crea account',
      };
    };
    const frame = {
      url: () => (redirected ? loginUrl : applyUrl),
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => (args ? buildSnapshot() : null)),
      getByRole: vi.fn(() => unavailableRole),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const loc: any = {
          first: () => loc,
          click: vi.fn(async () => { if (id === 'create-btn') redirected = true; }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          setChecked: vi.fn(async (val: boolean) => { checked.set(id, Boolean(val)); }),
          isChecked: vi.fn(async () => checked.get(id) === true),
          inputValue: vi.fn(async () => values.get(id) || ''),
          allInnerTexts: vi.fn(async () => []),
          evaluate: vi.fn(async (read: (element: { value: string }, expected?: string) => boolean, expected?: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 1),
        };
        return loc;
      }),
    };
    const page = {
      url: () => (redirected ? loginUrl : applyUrl),
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => unavailableRole),
    };
    const save = vi.fn(async () => {});
    const mark = vi.fn(async () => {});
    const discard = vi.fn(async () => {});
    const codex = vi.fn(async () => ({ actions: [], missingRequired: [] }));
    const result = await handleAuth({
      page: page as any,
      snapshot: buildSnapshot() as any,
      ctx: {
        candidateLocale: 'it',
        candidate: { identity: { firstName: 'Alex', lastName: 'Rossi', email: 'alex.rossi.ab23@candidature.frontaliereticino.ch' } },
        accounts: { load: vi.fn(async () => null), save, mark, discard },
        codex,
      } as any,
    });

    expect(result).toMatchObject({
      handoff: 'account_create_unanswered',
      accountFailure: { code: 'create_unanswered', stage: 'registration' },
    });
    expect(redirected).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith('tenant.wd3.myworkdayjobs.com', { status: 'unanswered' });
    expect(discard).not.toHaveBeenCalled();
  });

  it('recovers password when a recreated registration still redirects silently to /login on an order alias', async () => {
    const applyUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR134420/apply/applyManually';
    const loginUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/login';
    const resetUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/reset?password_reset_token=synth';
    let mode: 'apply_create' | 'login_create' | 'sign_in' | 'reset_request' | 'reset_form' | 'signed_in' = 'apply_create';
    const values = new Map<string, string>();
    const checked = new Map<string, boolean>();
    const unavailableRole: any = {
      filter: () => unavailableRole,
      first: () => unavailableRole,
      waitFor: vi.fn(async () => { throw new Error('not-visible'); }),
    };
    const currentUrl = () => {
      if (mode === 'apply_create') return applyUrl;
      if (mode === 'reset_form') return resetUrl;
      if (mode === 'signed_in') return applyUrl;
      return loginUrl;
    };
    const buildSnapshot = () => {
      if (mode === 'signed_in') {
        return {
          url: applyUrl,
          fields: [{ id: 'source', kind: 'text', label: 'Come ci hai conosciuto?*', required: true, frame: 0, value: '' }],
          buttons: [{ id: 'next-btn', text: 'Salva e continua', disabled: false, frame: 0 }],
          links: [],
          dialogs: [],
          errors: [],
          passwordVisible: false,
          text: 'Le mie informazioni Salva e continua',
        };
      }
      if (mode === 'sign_in') {
        return {
          url: loginUrl,
          fields: [
            { id: 'si-email', kind: 'text', inputType: 'text', autocomplete: 'email', label: 'Indirizzo e-mail*', required: true, frame: 0, value: values.get('si-email') || '' },
            { id: 'si-pwd', kind: 'text', inputType: 'password', label: 'Password*', required: true, frame: 0, value: values.get('si-pwd') || '' },
          ],
          buttons: [
            { id: 'si-submit', text: 'Accedi', disabled: false, frame: 0 },
            { id: 'forgot-btn', text: 'Password dimenticata', dataAutomationId: 'forgotPasswordLink', disabled: false, frame: 0 },
          ],
          links: [],
          dialogs: [],
          errors: [],
          passwordVisible: true,
          text: 'Accedi Password dimenticata',
        };
      }
      if (mode === 'reset_request') {
        return {
          url: loginUrl,
          fields: [{ id: 'rr-email', kind: 'text', inputType: 'text', autocomplete: 'email', label: 'Indirizzo e-mail*', required: true, formId: 'rr-form', frame: 0, value: values.get('rr-email') || '' }],
          buttons: [{ id: 'rr-submit', text: 'Invia', disabled: false, formId: 'rr-form', frame: 0 }],
          links: [],
          dialogs: [],
          errors: [],
          passwordVisible: false,
          text: 'Password dimenticata',
        };
      }
      if (mode === 'reset_form') {
        return {
          url: resetUrl,
          fields: [
            { id: 'new-pwd', kind: 'text', inputType: 'password', label: 'Nuova password*', required: true, formId: 'rf-form', frame: 0, value: values.get('new-pwd') || '' },
            { id: 'conf-pwd', kind: 'text', inputType: 'password', label: 'Ripeti password*', required: true, formId: 'rf-form', frame: 0, value: values.get('conf-pwd') || '' },
          ],
          buttons: [{ id: 'rf-submit', text: 'Reimposta password', disabled: false, formId: 'rf-form', frame: 0 }],
          links: [],
          dialogs: [],
          errors: [],
          passwordVisible: true,
          text: 'Reimposta password',
        };
      }
      const prefix = mode === 'login_create' ? 'lc-' : '';
      return {
        url: currentUrl(),
        fields: [
          { id: `${prefix}email`, kind: 'text', inputType: 'text', autocomplete: 'email', label: 'Indirizzo e-mail*', required: true, formId: 'cr-form', frame: 0, value: values.get(`${prefix}email`) || '' },
          { id: `${prefix}pwd`, kind: 'text', inputType: 'password', label: 'Password*', required: true, formId: 'cr-form', frame: 0, value: values.get(`${prefix}pwd`) || '' },
          { id: `${prefix}pwd2`, kind: 'text', inputType: 'password', label: 'Verifica nuova password*', required: true, formId: 'cr-form', frame: 0, value: values.get(`${prefix}pwd2`) || '' },
          { id: `${prefix}privacy`, kind: 'checkbox', inputType: 'checkbox', label: "Acconsento all'Informativa sulla privacy dei talenti fornita.", required: false, formId: 'cr-form', checked: checked.get(`${prefix}privacy`) === true, frame: 0 },
        ],
        buttons: [
          { id: `${prefix}create-btn`, text: 'Crea account', disabled: false, formId: 'cr-form', frame: 0 },
          { id: `${prefix}signin-link`, text: 'Accedi', dataAutomationId: 'signInLink', disabled: false, frame: 0 },
          { id: `${prefix}forgot-link`, text: 'Password dimenticata', dataAutomationId: 'forgotPasswordLink', disabled: false, frame: 0 },
        ],
        links: [],
        dialogs: [],
        errors: [],
        passwordVisible: true,
        text: 'Crea account',
      };
    };
    const buttonElement = (id: string) => ({
      tagName: 'BUTTON',
      form: null,
      disabled: false,
      innerText: id.includes('forgot') ? 'Password dimenticata' : 'Accedi',
      textContent: id.includes('forgot') ? 'Password dimenticata' : 'Accedi',
      ownerDocument: { getElementById: () => null },
      closest: () => null,
      getAttribute: (name: string) => {
        if (name === 'data-automation-id') return id.includes('forgot') ? 'forgotPasswordLink' : 'signInLink';
        return null;
      },
      value: values.get(id) || '',
    });
    const frame = {
      url: () => currentUrl(),
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => (args ? buildSnapshot() : null)),
      getByRole: vi.fn(() => unavailableRole),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const loc: any = {
          first: () => loc,
          isVisible: vi.fn(async () => true),
          click: vi.fn(async () => {
            if (id === 'create-btn') mode = 'login_create';
            else if (id === 'lc-signin-link') mode = 'sign_in';
            else if (id === 'forgot-btn') mode = 'reset_request';
            else if (id === 'rr-submit') { /* email reset requested */ }
            else if (id === 'rf-submit') mode = 'sign_in';
            else if (id === 'si-submit') mode = 'signed_in';
          }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          setChecked: vi.fn(async (val: boolean) => { checked.set(id, Boolean(val)); }),
          isChecked: vi.fn(async () => checked.get(id) === true),
          inputValue: vi.fn(async () => values.get(id) || ''),
          allInnerTexts: vi.fn(async () => []),
          evaluate: vi.fn(async (read: (element: any, expected?: string) => unknown, expected?: string) =>
            read(buttonElement(id), expected)),
          count: vi.fn(async () => 1),
        };
        return loc;
      }),
    };
    const page = {
      url: () => currentUrl(),
      goto: vi.fn(async (target: string) => {
        if (target === resetUrl) mode = 'reset_form';
      }),
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => unavailableRole),
    };
    let stored: any = null;
    const accounts = {
      load: vi.fn(async () => stored),
      save: vi.fn(async (_host: string, payload: any) => { stored = { ...payload, status: 'pending' }; }),
      mark: vi.fn(async (_host: string, patch: any) => { stored = { ...(stored || {}), ...patch }; }),
      discard: vi.fn(async () => { stored = null; }),
      recordExistingUnknownPassword: vi.fn(async () => {
        stored = { email: null, password: null, status: 'exists_unknown_password', verifiedAt: null };
      }),
      beginRecovery: vi.fn(async (_host: string, { email, password }: any) => {
        stored = { ...(stored || {}), email, password, status: 'recovering', recoveryRequestedAt: Date.now() };
        return { status: 'started', requestedAt: stored.recoveryRequestedAt };
      }),
      waitForPasswordReset: vi.fn(async () => ({ messageId: 'm1', url: resetUrl })),
      claimPasswordReset: vi.fn(async () => ({ status: 'claimed' })),
      settlePasswordReset: vi.fn(async () => {}),
      completeRecovery: vi.fn(async () => {
        stored = { ...(stored || {}), status: 'created', recoveryApplicationCheckRequired: true };
        return true;
      }),
    };
    const result = await handleAuth({
      page: page as any,
      snapshot: buildSnapshot() as any,
      recreated: true,
      ctx: {
        candidateLocale: 'it',
        candidate: { identity: { firstName: 'Alex', lastName: 'Rossi', email: 'alex.rossi.ab23@candidature.frontaliereticino.ch' } },
        accounts,
        codex: vi.fn(async () => ({ actions: [], missingRequired: [] })),
      } as any,
    });

    expect(accounts.recordExistingUnknownPassword).toHaveBeenCalledWith('tenant.wd3.myworkdayjobs.com');
    expect(accounts.beginRecovery).toHaveBeenCalledTimes(1);
    expect(accounts.completeRecovery).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ snapshot: { url: applyUrl, passwordVisible: false }, reopen: true, accountRecovered: true });
  });

  it('blocks the create click when a password locator lookup rejects on pre-submit verification', async () => {
    const wdUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR134420/apply/applyManually';
    let createClicks = 0;
    const values = new Map<string, string>();
    const unavailableRole: any = {
      filter: () => unavailableRole,
      first: () => unavailableRole,
      waitFor: vi.fn(async () => { throw new Error('not-visible'); }),
    };
    const buildSnapshot = () => ({
      url: wdUrl,
      fields: [
        { id: 'email', kind: 'text', inputType: 'email', label: 'Indirizzo e-mail*', required: true, frame: 0, value: values.get('email') || '' },
        { id: 'pwd', kind: 'text', inputType: 'password', label: 'Password*', required: true, frame: 0, value: '' },
        { id: 'pwd2', kind: 'text', inputType: 'password', label: 'Verifica nuova password*', required: true, frame: 0, value: '' },
      ],
      buttons: [{ id: 'create-btn', text: 'Crea account', disabled: false, frame: 0 }],
      links: [],
      dialogs: [],
      errors: [],
      passwordVisible: true,
      text: 'Crea account',
    });
    const frame = {
      url: () => wdUrl,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => (args ? buildSnapshot() : null)),
      getByRole: vi.fn(() => unavailableRole),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const loc: any = {
          first: () => loc,
          click: vi.fn(async () => { if (id === 'create-btn') createClicks += 1; }),
          fill: vi.fn(async (value: string) => { values.set(id, value); }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected?: string) => boolean, expected?: string) => {
            if (id === 'pwd') throw new Error('locator.evaluate: Element is not attached to the DOM');
            return read({ value: values.get(id) || '' }, expected);
          }),
          count: vi.fn(async () => 0),
        };
        return loc;
      }),
    };
    const page = {
      url: () => wdUrl,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => unavailableRole),
    };
    const save = vi.fn(async () => {});
    const discard = vi.fn(async () => {});
    const result = await handleAuth({
      page: page as any,
      snapshot: buildSnapshot() as any,
      ctx: {
        candidateLocale: 'it',
        candidate: { identity: { firstName: 'Alex', lastName: 'Rossi', email: 'alex.rossi.ab23@candidature.frontaliereticino.ch' } },
        accounts: { load: vi.fn(async () => null), save, mark: vi.fn(async () => {}), discard },
        codex: vi.fn(async () => ({
          actions: [{ fieldId: 'email', action: 'fill', value: 'alex.rossi.ab23@candidature.frontaliereticino.ch' }],
          missingRequired: [],
        })),
      } as any,
    });

    expect(createClicks).toBe(0);
    expect(save).not.toHaveBeenCalled();
    expect(result).toEqual({ handoff: 'portal_needs_candidate', authStop: 'registration_answer_unconfirmed' });
  });

  it('blocks the create click when a fresh registration snapshot loses all password controls', async () => {
    const wdUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR134420/apply/applyManually';
    let createClicks = 0;
    let stripPasswords = false;
    const values = new Map<string, string>();
    const unavailableRole: any = {
      filter: () => unavailableRole,
      first: () => unavailableRole,
      waitFor: vi.fn(async () => { throw new Error('not-visible'); }),
    };
    const buildSnapshot = () => ({
      url: wdUrl,
      fields: stripPasswords
        ? []
        : [
            { id: 'email', kind: 'text', inputType: 'email', label: 'Indirizzo e-mail*', required: true, frame: 0, value: values.get('email') || '' },
            { id: 'pwd', kind: 'text', inputType: 'password', label: 'Password*', required: true, frame: 0, value: '' },
            { id: 'pwd2', kind: 'text', inputType: 'password', label: 'Verifica nuova password*', required: true, frame: 0, value: '' },
          ],
      buttons: [{ id: 'create-btn', text: 'Crea account', disabled: false, frame: 0 }],
      links: [],
      dialogs: [],
      errors: [],
      passwordVisible: !stripPasswords,
      text: 'Crea account',
    });
    const frame = {
      url: () => wdUrl,
      evaluate: vi.fn(async (_fn: unknown, args?: unknown) => (args ? buildSnapshot() : null)),
      getByRole: vi.fn(() => unavailableRole),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const loc: any = {
          first: () => loc,
          click: vi.fn(async () => { if (id === 'create-btn') createClicks += 1; }),
          fill: vi.fn(async (value: string) => {
            values.set(id, value);
            if (id === 'pwd2') stripPasswords = true;
          }),
          inputValue: vi.fn(async () => values.get(id) || ''),
          evaluate: vi.fn(async (read: (element: { value: string }, expected?: string) => boolean, expected?: string) =>
            read({ value: values.get(id) || '' }, expected)),
          count: vi.fn(async () => 0),
        };
        return loc;
      }),
    };
    const page = {
      url: () => wdUrl,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      getByRole: vi.fn(() => unavailableRole),
    };
    const save = vi.fn(async () => {});
    const result = await handleAuth({
      page: page as any,
      snapshot: buildSnapshot() as any,
      ctx: {
        candidateLocale: 'it',
        candidate: { identity: { firstName: 'Alex', lastName: 'Rossi', email: 'alex.rossi.ab23@candidature.frontaliereticino.ch' } },
        accounts: { load: vi.fn(async () => null), save, mark: vi.fn(async () => {}), discard: vi.fn(async () => {}) },
        codex: vi.fn(async () => ({
          actions: [{ fieldId: 'email', action: 'fill', value: 'alex.rossi.ab23@candidature.frontaliereticino.ch' }],
          missingRequired: [],
        })),
      } as any,
    });

    expect(createClicks).toBe(0);
    expect(save).not.toHaveBeenCalled();
    expect(result).toEqual({ handoff: 'portal_needs_candidate', authStop: 'registration_answer_unconfirmed' });
  });
});
