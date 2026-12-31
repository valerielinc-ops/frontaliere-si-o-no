import { beforeEach, describe, expect, it, vi } from 'vitest';

const recoveryState = vi.hoisted(() => ({
  snapshot: null as any,
  afterForgot: null as any,
  events: [] as string[],
  domCookieProof: false,
}));

vi.mock('../scripts/assisted-application/lib/portal/fields.mjs', async importOriginal => ({
  ...await importOriginal<any>(),
  extractFields: vi.fn(async () => recoveryState.snapshot),
}));

vi.mock('../scripts/assisted-application/lib/portal/fill.mjs', async importOriginal => ({
  ...await importOriginal<any>(),
  applyActions: vi.fn(async (_page: unknown, _fields: unknown[], actions: any[]) => {
    for (const action of actions) {
      const field = recoveryState.snapshot.fields.find((candidate: any) => candidate.id === action.fieldId);
      if (field && action.action === 'fill') field.value = action.value;
      recoveryState.events.push(`fill:${action.fieldId}`);
    }
    return actions.map((action: any) => ({ fieldId: action.fieldId, ok: true }));
  }),
}));

import { accountApplicationDuplicate, dismissCookieBanner, handleAuth, hasRenderedApplicationHistorySurface, inspectRecoveredApplicationHistory, passwordResetRequestSurface, stopReportFrom } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { SUBMIT_RE } from '../scripts/assisted-application/lib/portal/fill.mjs';
import { portalStopRecoveryKey, redactStopReport, stopIssue } from '../scripts/assisted-application/lib/portal/stop-report.mjs';

const host = 'swarovski.wd3.myworkdayjobs.com';
const url = `https://${host}/fr-FR/swarovski/job/Mendrisio-Outlet/Seasonal-Sales-Consultant_R-12345-1/apply/applyManually`;
const alias = 'c-abcdefghij@candidature.frontaliereticino.ch';
const loginError = "L'adresse e-mail ou le mot de passe saisi est erroné ou votre compte est verrouillé.";

const login = () => ({
  url,
  title: 'Connexion',
  heading: 'Connexion',
  text: `Connexion Adresse e-mail Mot de passe ${loginError}`,
  fields: [
    { id: 'email', kind: 'text', inputType: 'text', label: 'Adresse e-mail*', required: true, frame: 0 },
    { id: 'password', kind: 'text', inputType: 'password', label: 'Mot de passe*', required: true, frame: 0 },
  ],
  buttons: [
    { id: 'privacy', frame: 0, text: 'Lire tout le message sur la confidentialité', chrome: true },
    { id: 'reject', frame: 0, text: 'Refuser les cookies', chrome: true },
    { id: 'accept', frame: 0, text: 'Accepter les cookies', chrome: true },
    { id: 'sign-in', frame: 0, text: 'Connexion', chrome: true },
    { id: 'visit', frame: 0, text: 'Visite Swarovski.com', chrome: true },
    { id: 'jobs', frame: 0, text: 'Rechercher des emplois', chrome: true },
    { id: 'introduce', frame: 0, text: 'Présentez-vous', chrome: true },
    { id: 'back', frame: 0, text: "Retour à l'offre d'emploi", chrome: true },
    { id: 'create', frame: 0, text: 'Créer un compte' },
    { id: 'forgot', frame: 0, text: '', labelledBy: 'Vous avez oublié votre mot de passe ?' },
  ],
  links: [], dialogs: [], errors: [loginError], captcha: false, passwordVisible: true,
});

const resetRequest = () => ({
  url,
  title: 'Mot de passe oublié',
  heading: 'Réinitialiser le mot de passe',
  text: 'Saisissez votre adresse e-mail pour réinitialiser le mot de passe.',
  fields: [
    { id: 'reset-email', kind: 'text', inputType: 'text', label: 'Adresse e-mail*', required: true, frame: 0, formId: 'reset-form', value: '' },
  ],
  buttons: [
    { id: 'reset-send', frame: 0, formId: 'reset-form', text: 'Réinitialiser le mot de passe', disabled: false },
  ],
  links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
});

const accessibleNameResetRequest = () => {
  const snapshot = resetRequest();
  return {
    ...snapshot,
    title: 'Reset\npassword',
    heading: '',
    text: '',
    buttons: [{
      ...snapshot.buttons[0],
      text: '',
      label: '',
      ariaLabel: 'Send reset link',
    }],
  };
};

const unrelatedEmailSurface = () => ({
  url,
  title: 'Alertes emploi',
  heading: 'Recevez nos alertes',
  text: 'Recevez les nouvelles offres par e-mail.',
  fields: [{ id: 'alert-email', kind: 'text', inputType: 'email', label: 'Adresse e-mail', frame: 0, formId: 'alerts', value: '' }],
  buttons: [{ id: 'continue', frame: 0, formId: 'alerts', text: 'Continuer', disabled: false }],
  links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
});

function harness(afterForgot: any) {
  recoveryState.snapshot = login();
  recoveryState.afterForgot = afterForgot;
  recoveryState.events = [];
  recoveryState.domCookieProof = false;
  const forgotClick = vi.fn(async () => {
    recoveryState.events.push('click:forgot');
    if (recoveryState.afterForgot) recoveryState.snapshot = recoveryState.afterForgot;
  });
  const sendClick = vi.fn(async () => { recoveryState.events.push('click:reset-send'); });
  const frame: any = {
    url: () => url,
    evaluate: vi.fn(async (fn: Function) => {
      const source = String(fn);
      if (recoveryState.domCookieProof && source.includes('document.body?.innerText')) {
        return 'Cette page utilise des cookies sur ce site web.';
      }
      if (recoveryState.domCookieProof && source.includes('const controlFor')) return true;
      return recoveryState.snapshot;
    }),
    locator: vi.fn((selector: string) => {
      const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
      const locator: any = {
        first: () => locator,
        isVisible: vi.fn(async () => id === 'forgot'
          || (recoveryState.domCookieProof && ['reject', 'accept'].includes(id))),
        evaluate: vi.fn(async () => ({
          tagName: 'BUTTON', role: '', href: null,
          text: 'Vous avez oublié votre mot de passe ?', ariaLabel: '', title: '', labelledBy: '',
          dataAutomationId: '', formId: '', formIdentityFields: [], formHasPassword: false,
        })),
        click: id === 'forgot' ? forgotClick : id === 'reset-send' ? sendClick
          : ['reject', 'accept'].includes(id) ? vi.fn(async () => {
            recoveryState.events.push(`click:cookie:${id}`);
            recoveryState.snapshot = {
              ...recoveryState.snapshot,
              buttons: recoveryState.snapshot.buttons.filter((button: any) => !['reject', 'accept'].includes(button.id)),
            };
          }) : vi.fn(async () => {}),
      };
      return locator;
    }),
  };
  const page: any = {
    url: () => url,
    frames: () => [frame],
    mainFrame: () => frame,
    waitForLoadState: vi.fn(async () => {}),
    waitForTimeout: vi.fn(async () => {}),
  };
  const beginRecovery = vi.fn(async () => {
    recoveryState.events.push('beginRecovery');
    return { status: 'started', requestedAt: 1_700_000_000_000 };
  });
  const accounts = {
    load: vi.fn(async () => ({ email: alias, status: 'exists_unknown_password', verifiedAt: null })),
    beginRecovery,
    abortRecovery: vi.fn(async () => {}),
    waitForPasswordReset: vi.fn(async () => null),
  };
  const run = () => handleAuth({
    page,
    snapshot: recoveryState.snapshot as any,
    ctx: { candidate: { identity: { email: alias } }, accounts } as any,
  });
  return { run, accounts, beginRecovery, forgotClick, sendClick, page };
}

function harnessWithUnmarkedFrenchCookieControls(afterForgot: any) {
  const fixture = harness(afterForgot);
  const snapshot = recoveryState.snapshot;
  recoveryState.snapshot = {
    ...snapshot,
    buttons: snapshot.buttons.map((button: any) => (
      ['reject', 'accept'].includes(button.id)
        ? { ...button, cookieSurface: undefined }
        : button
    )),
  };
  recoveryState.domCookieProof = true;
  return fixture;
}

function harnessWithUnmarkedFrenchAcceptOnly(afterForgot: any) {
  const fixture = harnessWithUnmarkedFrenchCookieControls(afterForgot);
  recoveryState.snapshot = {
    ...recoveryState.snapshot,
    buttons: recoveryState.snapshot.buttons.map((button: any) => (
      button.id === 'reject' ? { ...button, text: 'Fermer' } : button
    )),
  };
  return fixture;
}

beforeEach(() => vi.clearAllMocks());

describe('password recovery stop reports', () => {
  it.each(['account_recovery_timeout', 'account_recovery_rejected'])('%s gets the canonical account report reason with its failure detail', reason => {
    const report = stopReportFrom({
      url: 'https://apply.deloitte.ch/CHCareers/ResetPassword',
      reason,
      step: 2,
      seen: { buttons: [{ text: 'Customise Cookies' }], fields: [], errors: [] },
      accountFailure: { code: reason, stage: 'login' },
    });

    expect(report).toMatchObject({
      path: '/CHCareers/ResetPassword',
      reason: 'account',
      accountFailure: { code: reason, stage: 'login' },
    });
    const recoveryKey = portalStopRecoveryKey(report);
    const issue = stopIssue({ ...redactStopReport(report), recoveryReady: Boolean(recoveryKey) });
    expect(issue.recoveryKey).toBe(recoveryKey);
    expect(issue.title).toMatch(/^\[portal-stop\] \[recovery-key:/u);
    expect(issue.description).toContain('**Motivo:** `account`');
    expect(issue.description).toContain(`**Sottocausa account:** \`${reason}\` (fase \`login\`)`);
  });

  it.each([
    { code: 'account_recovery_rejected', stage: 'login' },
    { code: 'account_recovery_timeout', stage: 'application' },
  ])('does not normalize a recovery reason without matching login failure evidence: %o', accountFailure => {
    const report = stopReportFrom({
      url: 'https://apply.deloitte.ch/CHCareers/ResetPassword',
      reason: 'account_recovery_timeout',
      step: 2,
      seen: { buttons: [], fields: [], errors: [] },
      accountFailure,
    });

    expect(report.reason).toBe('account_recovery_timeout');
  });
});

describe('bounded Workday password-reset request surface', () => {
  it('uses the normalized accessible name for a multiline reset surface', () => {
    const surface = passwordResetRequestSurface(accessibleNameResetRequest());

    expect(surface).toMatchObject({
      email: { id: 'reset-email', formId: 'reset-form' },
      request: { id: 'reset-send', ariaLabel: 'Send reset link', formId: 'reset-form' },
    });
  });

  it('recognizes the Swarovski reset surface before recovery begins', async () => {
    const fixture = harness(resetRequest());

    const result = await fixture.run();

    expect(result).toMatchObject({ handoff: 'account_recovery_timeout', accountFailure: { code: 'account_recovery_timeout' } });
    expect(result).not.toMatchObject({ handoff: 'account_recovery_rejected' });
    expect(recoveryState.events).toEqual([
      'click:forgot',
      'fill:reset-email',
      'beginRecovery',
      'click:reset-send',
    ]);
    expect(fixture.beginRecovery).toHaveBeenCalledOnce();
    expect(fixture.sendClick).toHaveBeenCalledOnce();
  });

  it('keeps unmarked French chrome cookie controls eligible after DOM context proof', async () => {
    const fixture = harnessWithUnmarkedFrenchCookieControls(resetRequest());

    const result = await fixture.run();

    expect(result).toMatchObject({ handoff: 'account_recovery_timeout', accountFailure: { code: 'account_recovery_timeout' } });
    expect(result).not.toMatchObject({ handoff: 'account_recovery_rejected' });
    expect(recoveryState.events).toEqual([
      'click:cookie:reject',
      'click:forgot',
      'fill:reset-email',
      'beginRecovery',
      'click:reset-send',
    ]);
    expect(fixture.beginRecovery).toHaveBeenCalledOnce();
    expect(fixture.sendClick).toHaveBeenCalledOnce();
  });

  it('accepts the exact French cookie choice when reject is not offered', async () => {
    const fixture = harnessWithUnmarkedFrenchAcceptOnly(resetRequest());

    const result = await fixture.run();

    expect(result).toMatchObject({ handoff: 'account_recovery_timeout', accountFailure: { code: 'account_recovery_timeout' } });
    expect(result).not.toMatchObject({ handoff: 'account_recovery_rejected' });
    expect(recoveryState.events).toEqual([
      'click:cookie:accept',
      'click:forgot',
      'fill:reset-email',
      'beginRecovery',
      'click:reset-send',
    ]);
    expect(fixture.beginRecovery).toHaveBeenCalledOnce();
    expect(fixture.sendClick).toHaveBeenCalledOnce();
  });

  it.each([
    ['the login form never changes', null],
    ['the click lands on an unrelated e-mail surface', unrelatedEmailSurface()],
  ])('fails closed when %s', async (_label, afterForgot) => {
    const fixture = harness(afterForgot);

    const result = await fixture.run();

    expect(result).toMatchObject({ handoff: 'account_recovery_timeout', accountFailure: { code: 'account_recovery_timeout' } });
    expect(fixture.beginRecovery).not.toHaveBeenCalled();
    expect(fixture.sendClick).not.toHaveBeenCalled();
    expect(fixture.accounts.abortRecovery).not.toHaveBeenCalled();
    expect(fixture.page.waitForTimeout).toHaveBeenCalledTimes(16);
  });

  it('accepts a dialog-scoped French Workday password reset surface', () => {
    const surface = passwordResetRequestSurface({
      url: 'https://swarovski.wd3.myworkdayjobs.com/fr-FR/swarovski/job/Mendrisio/Role_R-1/apply/applyManually',
      title: 'Workday',
      dialogs: [{ text: 'Mot de passe oublié ?' }],
      fields: [{ id: 'reset-email', kind: 'text', inputType: 'email', label: 'Adresse e-mail*', formId: 'dlg-form', dialog: true }],
      buttons: [{ id: 'reset-send', text: 'Envoyer', formId: 'dlg-form', dialog: true, disabled: false }],
      text: 'Mot de passe oublié ? Saisissez votre adresse e-mail.',
    } as any);
    expect(surface).toMatchObject({
      email: { id: 'reset-email', dialog: true },
      request: { id: 'reset-send', text: 'Envoyer', dialog: true },
    });
  });

  it('accepts French cookie Refuser + Accepter les cookies without English/prose consent keywords', async () => {
    const clicked: string[] = [];
    const { resolveCookieConsent } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    let snapshot: any = {
      url: 'https://swarovski.wd3.myworkdayjobs.com/fr-FR/swarovski/job/Mendrisio/Role_R-1/apply/applyManually',
      text: 'Vos choix de cookies : Refuser / Accepter les cookies',
      fields: [],
      buttons: [
        { id: 'f2', frame: 0, text: 'Refuser', dialog: false },
        { id: 'f3', frame: 0, text: 'Accepter les cookies', dialog: false },
      ],
    };
    const makeLocator = (id: string) => ({
      first: () => ({
        isVisible: async () => snapshot.buttons.some((b: any) => b.id === id),
        click: async () => {
          clicked.push(id);
          snapshot = { ...snapshot, buttons: [] };
        },
        evaluate: async () => ({ tagName: 'BUTTON', role: '', href: null, text: id === 'f2' ? 'Refuser' : 'Accepter les cookies', ariaLabel: '', title: '', labelledBy: '', dataAutomationId: '', formId: '', formIdentityFields: [], formHasPassword: false }),
      }),
    });
    const frame: any = {
      url: () => snapshot.url,
      evaluate: vi.fn(async (fn: Function) => {
        const src = String(fn);
        if (src.includes('document.body?.innerText')) return snapshot.text;
        if (src.includes('const controlFor')) return true;
        return snapshot;
      }),
      locator: (sel: string) => {
        const m = /data-aa-id="([^"]+)"/.exec(sel);
        return makeLocator(m?.[1] || '');
      },
    };
    const page: any = {
      url: () => snapshot.url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: async () => {},
    };
    await resolveCookieConsent(page, snapshot);
    expect(clicked).toEqual(['f2']);
  });

  it('uses cookie-word evidence in the snapshot fallback for a bounded cookie pair', async () => {
    const clicked: string[] = [];
    let snapshot: any = {
      url: 'https://swarovski.wd3.myworkdayjobs.com/fr-FR/swarovski/job/Mendrisio/Role_R-1/apply/applyManually',
      text: 'cookies',
      fields: [],
      buttons: [
        { id: 'f2', frame: 0, text: 'Refuser', cookieContainerId: 'cmp', cookieContainerText: 'cookies' },
        { id: 'f3', frame: 0, text: 'Accepter les cookies', cookieContainerId: 'cmp', cookieContainerText: 'cookies' },
      ],
      links: [], dialogs: [],
    };
    recoveryState.snapshot = snapshot;
    const frame: any = {
      locator: (selector: string) => ({
        first: () => ({
          click: async () => {
            clicked.push(/data-aa-id="([^"]+)"/.exec(selector)?.[1] || '');
            snapshot = { ...snapshot, buttons: [] };
            recoveryState.snapshot = snapshot;
          },
        }),
      }),
    };
    const page: any = {
      url: () => snapshot.url,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: async () => {},
    };

    const result = await dismissCookieBanner(page, snapshot);

    expect(result.status).toBe('dismissed');
    expect(clicked).toEqual(['f2']);
  });

  it('recognizes Umantis Benutzername password reset surface and signs in with an emailed temporary password', async () => {
    const umantisHost = 'recruitingapp-2800.umantis.com';
    const umantisLoginUrl = `https://${umantisHost}/Vacancies/6604/Application/Login/1`;
    const umantisForgotUrl = `https://${umantisHost}/Password/PWForgotten`;
    const umantisAppUrl = `https://${umantisHost}/Vacancies/6604/Application/New/1`;
    const umantisSurface = passwordResetRequestSurface({
      url: umantisForgotUrl,
      title: 'Neues Passwort | eRecruiting Kanton St.Gallen',
      heading: 'Neues Passwort',
      text: 'Bitte geben Sie Ihren Loginnamen ein. Durch einen Klick auf Senden wird Ihr Passwort zurückgesetzt und Sie erhalten in Kürze eine E-Mail mit dem neuen Passwort.',
      fields: [
        { id: 'f1', kind: 'text', inputType: 'text', label: 'Benutzername', name: 'form_data1', formId: 'pw-form', value: '' },
      ],
      buttons: [
        { id: 'b1', text: 'Neues Passwort senden', formId: 'pw-form', disabled: false },
      ],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    } as any);
    expect(umantisSurface).toMatchObject({
      email: { id: 'f1', label: 'Benutzername' },
      request: { id: 'b1', text: 'Neues Passwort senden' },
    });

    const events: string[] = [];
    let currentUrl = umantisLoginUrl;
    const loginSnap = (err = '') => ({
      url: currentUrl,
      title: 'Login | eRecruiting Kanton St.Gallen',
      heading: 'Login',
      text: `Ich bin bereits Benutzer ${err}`.trim(),
      fields: [
        { id: 'user', kind: 'text', inputType: 'text', label: 'Benutzername', frame: 0, formId: 'login-form', value: '' },
        { id: 'pass', kind: 'text', inputType: 'password', label: 'Passwort', frame: 0, formId: 'login-form', value: '' },
      ],
      buttons: [
        { id: 'login-btn', frame: 0, formId: 'login-form', text: 'Login', disabled: false },
      ],
      links: [
        { id: 'forgot-link', frame: 0, text: 'Ich habe mein Passwort vergessen', href: umantisForgotUrl },
      ],
      dialogs: [], errors: err ? [err] : [], captcha: false, passwordVisible: true,
    });
    const forgotSnap = () => ({
      url: umantisForgotUrl,
      title: 'Neues Passwort | eRecruiting Kanton St.Gallen',
      heading: 'Neues Passwort',
      text: 'Bitte geben Sie Ihren Loginnamen ein. Ihr Passwort wird zurückgesetzt.',
      fields: [
        { id: 'reset-user', kind: 'text', inputType: 'text', label: 'Benutzername', frame: 0, formId: 'pw-form', value: '' },
      ],
      buttons: [
        { id: 'reset-submit', frame: 0, formId: 'pw-form', text: 'Neues Passwort senden', disabled: false },
      ],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    });
    const signedInSnap = () => ({
      url: umantisAppUrl,
      title: 'Bewerbung',
      text: 'Willkommen',
      fields: [{ id: 'q1', kind: 'text', inputType: 'text', label: 'Erfahrung', frame: 0 }],
      buttons: [{ id: 'next', frame: 0, text: 'Weiter', disabled: false }],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    });

    recoveryState.snapshot = loginSnap();
    let storedPassword = 'Stale-Password-1!';
    let status = 'pending';
    const { extractFields } = await import('../scripts/assisted-application/lib/portal/fields.mjs');
    const { applyActions } = await import('../scripts/assisted-application/lib/portal/fill.mjs');
    vi.mocked(extractFields).mockImplementation(async () => recoveryState.snapshot);
    vi.mocked(applyActions).mockImplementation(async (_page: any, _fields: any[], actions: any[]) => {
      for (const action of actions) {
        const target = recoveryState.snapshot.fields.find((f: any) => f.id === action.fieldId);
        if (target && action.action === 'fill') target.value = action.value;
        events.push(`fill:${action.fieldId}:${target?.inputType === 'password' ? (action.value === 'Temp-Synthetic-9!' ? 'temp' : 'stale') : 'user'}`);
      }
      return actions.map((action: any) => ({ fieldId: action.fieldId, ok: true }));
    });
    const frame: any = {
      url: () => currentUrl,
      goto: vi.fn(async (href: string) => {
        events.push(`goto:${new URL(href).pathname}`);
        currentUrl = href;
        recoveryState.snapshot = href.includes('PWForgotten') ? forgotSnap() : loginSnap();
      }),
      evaluate: vi.fn(async () => recoveryState.snapshot),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const loc: any = {
          first: () => loc,
          isVisible: vi.fn(async () => true),
          evaluate: vi.fn(async () => ({
            tagName: id === 'forgot-link' ? 'A' : 'BUTTON',
            role: '',
            href: id === 'forgot-link' ? umantisForgotUrl : null,
            text: id === 'forgot-link' ? 'Ich habe mein Passwort vergessen' : id === 'reset-submit' ? 'Neues Passwort senden' : 'Login',
            ariaLabel: '', title: '', labelledBy: '', dataAutomationId: '',
            formId: id === 'reset-submit' ? 'pw-form' : id === 'login-btn' ? 'login-form' : '',
            formIdentityFields: [], formHasPassword: false,
          })),
          click: vi.fn(async () => {
            events.push(`click:${id}`);
            if (id === 'login-btn') {
              const typedPass = recoveryState.snapshot.fields.find((f: any) => f.id === 'pass')?.value;
              if (typedPass === 'Temp-Synthetic-9!') {
                currentUrl = umantisAppUrl;
                recoveryState.snapshot = signedInSnap();
              } else {
                recoveryState.snapshot = loginSnap('Benutzername oder Passwort nicht korrekt');
              }
            } else if (id === 'reset-submit') {
              events.push('submitted:pw-forgotten');
            }
          }),
        };
        return loc;
      }),
    };
    const page: any = {
      url: () => currentUrl,
      goto: frame.goto,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
    };
    const accounts: any = {
      load: vi.fn(async () => ({ email: alias, password: storedPassword, status, verifiedAt: null })),
      beginRecovery: vi.fn(async (_host: string, next: any) => {
        status = 'recovering';
        storedPassword = next.password;
        return { status: 'started', requestedAt: 1_700_000_000_000 };
      }),
      waitForPasswordReset: vi.fn(async () => ({ temporaryPassword: 'Temp-Synthetic-9!', messageId: 'm1', receivedAt: 1_700_000_001_000 })),
      completeRecovery: vi.fn(async (_host: string, opts?: any) => {
        if (opts?.password) storedPassword = opts.password;
        status = 'pending';
        return true;
      }),
      abortRecovery: vi.fn(async () => true),
      mark: vi.fn(async () => {}),
    };
    const result = await handleAuth({
      page,
      snapshot: recoveryState.snapshot as any,
      ctx: { candidate: { identity: { email: alias } }, accounts } as any,
    });
    expect(result).toMatchObject({ snapshot: { url: umantisAppUrl }, accountRecovered: true });
    expect(accounts.completeRecovery).toHaveBeenCalledWith(umantisHost, { password: 'Temp-Synthetic-9!' });
    expect(events).toContain('click:reset-submit');
    expect(events).toContain('fill:pass:temp');
  });

  it.each([
    {
      label: 'Umantis PasswordResetToken page',
      tokenPath: '/?PasswordResetToken=Tok_Abc123&customer=2800&lang=ger',
      tokenTitle: 'Passwort setzen',
      tokenHeading: 'Neues Passwort setzen',
      tokenText: 'Bitte geben Sie Ihr neues Passwort ein.',
      newName: 'new-pw',
      newLabel: 'Passwort',
      repName: 'rep-pw',
      repLabel: 'Passwort wiederholen',
      submitText: 'Passwort setzen',
    },
    {
      label: 'neutral landing page identified only by ?reset_token=abc',
      tokenPath: '/auth?reset_token=abc',
      tokenTitle: 'Portal',
      tokenHeading: 'Account',
      tokenText: 'Choose a value below.',
      newName: 'new_value',
      newLabel: 'Secret',
      repName: 'confirm_value',
      repLabel: 'Confirm secret',
      submitText: 'Confirm',
    },
  ])('sets a new password on a $label and falls back to resolvedSignInUrl when confirmation leaves login fields absent', async ({
    tokenPath,
    tokenTitle,
    tokenHeading,
    tokenText,
    newName,
    newLabel,
    repName,
    repLabel,
    submitText,
  }) => {
    const umantisHost = 'recruitingapp-2800.umantis.com';
    const umantisLoginUrl = `https://${umantisHost}/Vacancies/6604/Application/Login/1`;
    const umantisForgotUrl = `https://${umantisHost}/Password/PWForgotten`;
    const umantisTokenUrl = `https://${umantisHost}${tokenPath}`;
    const umantisAppUrl = `https://${umantisHost}/Vacancies/6604/Application/New/1`;
    let currentUrl = umantisLoginUrl;
    let stagedPassword = '';
    let status = 'pending';
    const loginSnap = (err = '') => ({
      url: currentUrl,
      title: 'Login',
      heading: 'Login',
      text: `Login ${err}`.trim(),
      fields: [
        { id: 'user', kind: 'text', inputType: 'text', label: 'Benutzername', frame: 0, formId: 'login-form', value: '' },
        { id: 'pass', kind: 'text', inputType: 'password', label: 'Passwort', frame: 0, formId: 'login-form', value: '' },
      ],
      buttons: [{ id: 'login-btn', frame: 0, formId: 'login-form', text: 'Login', disabled: false }],
      links: [{ id: 'forgot-link', frame: 0, text: 'Ich habe mein Passwort vergessen', href: umantisForgotUrl }],
      dialogs: [], errors: err ? [err] : [], captcha: false, passwordVisible: true,
    });
    const forgotSnap = () => ({
      url: umantisForgotUrl,
      title: 'Neues Passwort',
      heading: 'Neues Passwort',
      text: 'Neues Passwort',
      fields: [{ id: 'reset-user', kind: 'text', inputType: 'text', label: 'Benutzername', frame: 0, formId: 'pw-form', value: '' }],
      buttons: [{ id: 'reset-submit', frame: 0, formId: 'pw-form', text: 'Neues Passwort senden', disabled: false }],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    });
    const setPwSnap = () => ({
      url: umantisTokenUrl,
      title: tokenTitle,
      heading: tokenHeading,
      text: tokenText,
      fields: [
        { id: 'new-pw', kind: 'text', inputType: 'password', name: newName, label: newLabel, frame: 0, formId: 'set-form', value: '' },
        { id: 'rep-pw', kind: 'text', inputType: 'password', name: repName, label: repLabel, frame: 0, formId: 'set-form', value: '' },
      ],
      buttons: [{ id: 'set-submit', frame: 0, formId: 'set-form', text: submitText, disabled: false }],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: true,
    });
    const setDoneSnap = () => ({
      url: umantisTokenUrl,
      title: 'Saved',
      heading: 'Saved',
      text: 'Done.',
      fields: [], buttons: [], links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    });
    const signedInSnap = () => ({
      url: umantisAppUrl,
      title: 'Bewerbung',
      text: 'Willkommen',
      fields: [{ id: 'q1', kind: 'text', inputType: 'text', label: 'Erfahrung', frame: 0 }],
      buttons: [{ id: 'next', frame: 0, text: 'Weiter', disabled: false }],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    });

    recoveryState.snapshot = loginSnap();
    const { extractFields } = await import('../scripts/assisted-application/lib/portal/fields.mjs');
    const { applyActions } = await import('../scripts/assisted-application/lib/portal/fill.mjs');
    vi.mocked(extractFields).mockImplementation(async () => recoveryState.snapshot);
    vi.mocked(applyActions).mockImplementation(async (_page: any, _fields: any[], actions: any[]) => {
      for (const action of actions) {
        const target = recoveryState.snapshot.fields.find((f: any) => f.id === action.fieldId);
        if (target && action.action === 'fill') target.value = action.value;
      }
      return actions.map((action: any) => ({ fieldId: action.fieldId, ok: true }));
    });
    const frame: any = {
      url: () => currentUrl,
      goto: vi.fn(async (href: string) => {
        currentUrl = href;
        recoveryState.snapshot = href.includes('PWForgotten')
          ? forgotSnap()
          : href === umantisTokenUrl
            ? setPwSnap()
            : loginSnap();
      }),
      evaluate: vi.fn(async () => recoveryState.snapshot),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        const loc: any = {
          first: () => loc,
          isVisible: vi.fn(async () => true),
          evaluate: vi.fn(async () => ({
            tagName: id === 'forgot-link' ? 'A' : 'BUTTON',
            role: '',
            href: id === 'forgot-link' ? umantisForgotUrl : null,
            text: id === 'forgot-link' ? 'Ich habe mein Passwort vergessen' : id === 'reset-submit' ? 'Neues Passwort senden' : id === 'set-submit' ? submitText : 'Login',
            ariaLabel: '', title: '', labelledBy: '', dataAutomationId: '',
            formId: id === 'reset-submit' ? 'pw-form' : id === 'set-submit' ? 'set-form' : id === 'login-btn' ? 'login-form' : '',
            formIdentityFields: [], formHasPassword: false,
          })),
          click: vi.fn(async () => {
            if (id === 'login-btn') {
              const typedPass = recoveryState.snapshot.fields.find((f: any) => f.id === 'pass')?.value;
              if (stagedPassword && typedPass === stagedPassword) {
                currentUrl = umantisAppUrl;
                recoveryState.snapshot = signedInSnap();
              } else {
                recoveryState.snapshot = loginSnap('Benutzername oder Passwort nicht korrekt');
              }
            } else if (id === 'set-submit') {
              recoveryState.snapshot = setDoneSnap();
            }
          }),
        };
        return loc;
      }),
    };
    const page: any = {
      url: () => currentUrl,
      goto: frame.goto,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
    };
    const accounts: any = {
      load: vi.fn(async () => ({ email: alias, password: stagedPassword || 'Stale-1!', status, verifiedAt: null })),
      beginRecovery: vi.fn(async (_host: string, next: any) => {
        status = 'recovering';
        stagedPassword = next.password;
        return { status: 'started', requestedAt: 1_700_000_000_000 };
      }),
      waitForPasswordReset: vi.fn(async () => ({ url: umantisTokenUrl, messageId: 'm-link', receivedAt: 1_700_000_001_000 })),
      completeRecovery: vi.fn(async () => {
        status = 'pending';
        return true;
      }),
      abortRecovery: vi.fn(async () => true),
      mark: vi.fn(async () => {}),
    };
    const result = await handleAuth({
      page,
      snapshot: recoveryState.snapshot as any,
      ctx: { candidate: { identity: { email: alias } }, accounts } as any,
    });
    expect(result).toMatchObject({ snapshot: { url: umantisAppUrl }, accountRecovered: true });
    expect(accounts.completeRecovery).toHaveBeenCalledWith(umantisHost);
    expect(accounts.abortRecovery).not.toHaveBeenCalled();
  }, 20_000);

  it('recovers a Workday Italian account across scoped forgot-password and Verifica nuova password reset fields', async () => {
    const itHost = 'acme.wd3.myworkdayjobs.com';
    const loginUrl = `https://${itHost}/it-IT/acme/login`;
    const resetLinkUrl = `https://${itHost}/it-IT/acme/password-reset?token=reset-tok-it-1`;
    const appUrl = `https://${itHost}/it-IT/acme/job/Lugano/Role_JR1/apply/applyManually`;
    let currentUrl = loginUrl;
    let stagedPassword = '';
    let status = 'exists_unknown_password';
    const loginSnap = (error?: string) => ({
      url: loginUrl,
      title: 'Accedi',
      heading: 'Accedi',
      text: `Accedi Indirizzo e-mail* Password* ${error || ''}`,
      fields: [
        { id: 'email', kind: 'text', inputType: 'text', label: 'Indirizzo e-mail*', required: true, frame: 0, formId: 'f2', applicationScopeId: 'scope-1' },
        { id: 'password', kind: 'text', inputType: 'password', label: 'Password*', required: true, frame: 0, formId: 'f2', applicationScopeId: 'scope-1' },
      ],
      buttons: [
        { id: 'sign-in-submit', frame: 0, formId: 'f2', text: 'Accedi', disabled: false },
        { id: 'create', frame: 0, formId: '', text: 'Crea account', dataAutomationId: 'createAccountLink', applicationScopeId: 'scope-1' },
        { id: 'forgot', frame: 0, formId: '', text: 'Password dimenticata', dataAutomationId: 'forgotPasswordLink', applicationScopeId: 'scope-1' },
      ],
      links: [], dialogs: [], errors: error ? [error] : [], captcha: false, passwordVisible: true,
    });
    const resetRequestSnap = () => ({
      url: loginUrl,
      title: 'Password dimenticata',
      heading: 'Reimposta password',
      text: 'Inserisci il tuo indirizzo e-mail per reimpostare la password.',
      fields: [
        { id: 'reset-email', kind: 'text', inputType: 'text', label: 'Indirizzo e-mail*', required: true, frame: 0, formId: 'f2', autocomplete: 'email', value: '' },
      ],
      buttons: [
        { id: 'reset-send', frame: 0, formId: 'f2', text: 'Reimposta password', disabled: false },
      ],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    });
    const resetSetSnap = () => ({
      url: resetLinkUrl,
      title: 'Reimposta password',
      heading: 'Reimposta password',
      text: 'Nuova password Verifica nuova password Reimposta password',
      fields: [
        { id: 'new-pw', kind: 'text', inputType: 'password', label: 'Password*', formId: 'set-form', required: true, frame: 0, value: '' },
        { id: 'verify-pw', kind: 'text', inputType: 'password', label: 'Verifica nuova password*', formId: 'set-form', required: true, frame: 0, value: '' },
      ],
      buttons: [
        { id: 'set-submit', frame: 0, formId: 'set-form', text: 'Inoltra', disabled: false },
      ],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: true,
    });
    const signedInSnap = () => ({
      url: appUrl,
      title: 'La mia candidatura',
      heading: 'Informazioni personali',
      text: 'Nome Cognome',
      fields: [{ id: 'first-name', kind: 'text', label: 'Nome*', required: true, frame: 0 }],
      buttons: [{ id: 'next', frame: 0, text: 'Salva e continua', disabled: false }],
      links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false,
    });

    recoveryState.snapshot = loginSnap('Sono stati immessi un indirizzo e-mail o una password errati.');
    const frame: any = {
      url: () => currentUrl,
      goto: vi.fn(async (target: string) => {
        currentUrl = target;
        if (target === resetLinkUrl) recoveryState.snapshot = resetSetSnap();
        else if (target === loginUrl) recoveryState.snapshot = loginSnap();
      }),
      evaluate: vi.fn(async () => recoveryState.snapshot),
      locator: vi.fn((selector: string) => {
        const id = /data-aa-id="([^"]+)"/.exec(selector)?.[1] || '';
        return {
          first() { return this; },
          isVisible: vi.fn(async () => true),
          evaluate: vi.fn(async (fn: Function, arg: unknown) => {
            const src = String(fn);
            if (src.includes('element.value === value')) {
              const typed = recoveryState.snapshot.fields.find((f: any) => f.id === id)?.value;
              return typed === arg;
            }
            const btn = recoveryState.snapshot.buttons.find((b: any) => b.id === id);
            return {
              tagName: 'BUTTON', role: 'button', text: btn?.text || '', ariaLabel: '', title: '', labelledBy: '',
              dataAutomationId: btn?.dataAutomationId || '', disabled: false, formId: btn?.formId || '',
              formIdentityFields: [], formHasPassword: Boolean(btn?.formId), inChrome: false,
            };
          }),
          click: vi.fn(async () => {
            if (id === 'forgot') recoveryState.snapshot = resetRequestSnap();
            else if (id === 'set-submit') {
              currentUrl = appUrl;
              recoveryState.snapshot = signedInSnap();
            } else if (id === 'sign-in-submit') {
              const typedPass = recoveryState.snapshot.fields.find((f: any) => f.id === 'password')?.value;
              if (stagedPassword && typedPass === stagedPassword) {
                currentUrl = appUrl;
                recoveryState.snapshot = signedInSnap();
              }
            }
          }),
        };
      }),
    };
    const page: any = {
      url: () => currentUrl,
      goto: frame.goto,
      frames: () => [frame],
      mainFrame: () => frame,
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
    };
    const accounts: any = {
      load: vi.fn(async () => ({ email: alias, password: stagedPassword || 'Stale-1!', status, verifiedAt: null })),
      beginRecovery: vi.fn(async (_host: string, next: any) => {
        status = 'recovering';
        stagedPassword = next.password;
        return { status: 'started', requestedAt: 1_700_000_000_000 };
      }),
      waitForPasswordReset: vi.fn(async () => ({ url: resetLinkUrl, messageId: 'm-it-1', receivedAt: 1_700_000_001_000 })),
      completeRecovery: vi.fn(async () => {
        status = 'created';
        return true;
      }),
      abortRecovery: vi.fn(async () => true),
      mark: vi.fn(async () => {}),
    };
    const result = await handleAuth({
      page,
      snapshot: recoveryState.snapshot as any,
      ctx: { candidate: { identity: { email: alias } }, accounts } as any,
    });
    expect(result).toMatchObject({ snapshot: { url: appUrl }, accountRecovered: true });
    expect(accounts.beginRecovery).toHaveBeenCalledTimes(1);
    expect(accounts.completeRecovery).toHaveBeenCalledWith(itHost);
    expect(accounts.abortRecovery).not.toHaveBeenCalled();
    expect(SUBMIT_RE.test('Inoltra')).toBe(true);
    expect(SUBMIT_RE.test('Inoltra la candidatura')).toBe(true);
  }, 20_000);

  it('classifies Italian Workday Candidate Home empty and draft-only application history fail-closed', () => {
    expect(accountApplicationDuplicate({
      title: 'Le mie informazioni',
      heading: 'Le mie informazioni',
      text: 'Home page candidato Avvisi di offerte di lavoro Come ci hai conosciuto? Salva e continua',
      buttons: [{ text: 'Home page candidato' }, { text: 'Salva e continua' }],
    })).toBeNull();

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      heading: 'Home page candidato',
      text: 'Le mie candidature\nAttive (0)\nInattive (0)\nNon hai inviato alcuna candidatura.',
    }, { allowCandidateHome: true })).toEqual({ status: 'no_application_found', matchedBy: 'empty_application_list' });

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      heading: 'Le mie candidature',
      text: 'Le mie candidature\nAttive (1)\nInattive (0)\nIncisore JR134420 Stato della candidatura: Non inviata',
      buttons: [{ text: 'Continua candidatura' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'no_application_found', matchedBy: 'workday_draft_only' });

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      heading: 'Le mie candidature',
      text: 'Le mie candidature\nAttive (1)\nInattive (0)\nIncisore JR134420 Stato della candidatura: In valutazione',
      buttons: [{ text: 'Ritira' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      heading: 'Le mie candidature',
      text: 'Le mie candidature\nAttive (1)\nInattive (1)\nIncisore JR134420 Stato della candidatura: Non inviata',
      buttons: [{ text: 'Continua candidatura' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    const shortDraftRepeated = 'Home page candidato Le mie candidature Attive (1) Inattive (0) Incisore Stato della candidatura: Non inviata Continua candidatura';
    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: `${shortDraftRepeated} ${shortDraftRepeated}`,
      buttons: [{ text: 'Continua candidatura' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'no_application_found', matchedBy: 'workday_draft_only' });

    const shortSubmittedRepeated = 'Home page candidato Le mie candidature Attive (1) Inattive (0) Incisore Stato della candidatura: Inviata Ritira';
    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: `${shortSubmittedRepeated} ${shortSubmittedRepeated}`,
      buttons: [{ text: 'Ritira' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    expect(accountApplicationDuplicate({
      title: 'Candidate Home',
      text: 'Active (2) Inactive (0) Not submitted In Process Continue Application',
      buttons: [{ text: 'Continue Application' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    expect(accountApplicationDuplicate({
      title: 'Candidate Home',
      text: 'Active (2) Inactive (0) Not submitted In Process Continue Application',
      buttons: [{ text: 'Continue Application' }, { text: 'Continue Application' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    const shortMixedRepeated = 'Active (2) Inactive (0) Not submitted In Process Continue Application';
    expect(accountApplicationDuplicate({
      title: 'Candidate Home',
      text: `${shortMixedRepeated} ${shortMixedRepeated}`,
      buttons: [{ text: 'Continue Application' }],
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    expect(hasRenderedApplicationHistorySurface({
      title: 'Home page candidato',
      text: 'Rifiuta Accetta cookie Scopri di più sul nostro Gruppo Home page candidato Avvisi di offerte di lavoro',
      buttons: [
        { text: 'Rifiuta' },
        { text: 'Accetta cookie' },
        { text: 'Scopri di più sul nostro Gruppo' },
        { text: 'Home page candidato' },
        { text: 'Avvisi di offerte di lavoro' },
      ],
      links: [],
    })).toBe(false);

    expect(hasRenderedApplicationHistorySurface({
      title: 'Home page candidato',
      text: 'Le mie candidature Attive (0) Inattive (0) Non hai inviato candidature.',
      buttons: [{ text: 'Home page candidato' }],
      links: [],
    })).toBe(true);

    expect(hasRenderedApplicationHistorySurface({
      title: 'Home page candidato',
      text: 'Le mie candidature Attive (0) Inattive (0)',
      buttons: [{ text: 'Home page candidato' }],
      links: [],
    })).toBe(false);

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: 'Le mie candidature\nAttive (0)\nInattive (0)',
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: 'Le mie candidature\nAttive (1)\nInattive (0)\nIncisore JR134420 — Stato della candidatura: Pending\nNon inviata solo nel footer',
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: 'Le mie candidature\nAttive (1)\nInattive (0)\nIncisore JR134420 — Stato della candidatura: Pending\nFooter: Stato della candidatura: Non inviata',
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });
  });

  it('waits past zero-counter skeleton and follows a Le mie candidature link before classifying', async () => {
    let elapsedMs = 0;
    const delayedZeroShell = {
      title: 'Home page candidato',
      text: 'Le mie candidature\nAttive (0)\nInattive (0)',
      buttons: [{ text: 'Home page candidato' }],
      links: [],
    };
    const delayedSubmitted = {
      title: 'Home page candidato',
      text: 'Le mie candidature\nAttive (1)\nInattive (0)\nIncisore JR134420 Stato della candidatura: Inviata',
      buttons: [{ text: 'Ritira' }],
      links: [],
    };
    const delayedResult = await inspectRecoveredApplicationHistory({
      view: delayedZeroShell,
      current: new URL('https://acme.wd3.myworkdayjobs.com/it-IT/acme/userHome'),
      readSnapshot: async () => (elapsedMs >= 800 ? delayedSubmitted : delayedZeroShell),
      clickCandidateHome: async () => {},
      gotoHistory: async () => {
        throw new Error('should not navigate away from /userHome without historyLink');
      },
      currentOrigin: () => 'https://acme.wd3.myworkdayjobs.com',
      wait: async (ms: number) => { elapsedMs += ms; },
    });
    expect(elapsedMs).toBeGreaterThanOrEqual(800);
    expect(delayedResult.finding).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    const visited: string[] = [];
    const linkOnlyUserHome = {
      title: 'Home page candidato',
      text: 'Le mie candidature',
      buttons: [],
      links: [{ id: 'f1', frame: 0, text: 'Le mie candidature', href: '/it-IT/acme/my-applications' }],
    };
    const emptyTarget = {
      title: 'Le mie candidature',
      text: 'Le mie candidature\nNon hai inviato alcuna candidatura.',
      buttons: [],
      links: [],
    };
    const linkResult = await inspectRecoveredApplicationHistory({
      view: linkOnlyUserHome,
      current: new URL('https://acme.wd3.myworkdayjobs.com/it-IT/acme/userHome'),
      readSnapshot: async () => emptyTarget,
      clickCandidateHome: async () => {
        throw new Error('should follow historyLink directly');
      },
      gotoHistory: async (href: string) => { visited.push(href); },
      currentOrigin: () => 'https://acme.wd3.myworkdayjobs.com',
      wait: async () => {},
    });
    expect(visited).toEqual(['https://acme.wd3.myworkdayjobs.com/it-IT/acme/my-applications']);
    expect(linkResult.finding).toEqual({ status: 'no_application_found', matchedBy: 'empty_application_list' });

    // Official Workday cxs_candidate_home it-IT & multi-locale strings (extracted from candidate-home bundle).
    expect(hasRenderedApplicationHistorySurface({
      title: 'Home page candidato',
      text: 'Mie candidature\nNon sono presenti candidature.',
      buttons: [],
      links: [],
    })).toBe(true);
    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: 'Mie candidature\nNon sono presenti candidature.',
    }, { allowCandidateHome: true })).toEqual({ status: 'no_application_found', matchedBy: 'empty_application_list' });

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: 'Mie candidature\nAttive (1)\nInattive (0)\nTitolo impiego\nStato mia candidatura\nData inoltro\nIncisore\nJR134420\nNon inoltrato\nProsegui con la candidatura',
    }, { allowCandidateHome: true })).toEqual({ status: 'no_application_found', matchedBy: 'workday_draft_only' });

    expect(accountApplicationDuplicate({
      title: 'Kandidat - Home',
      text: 'Meine Bewerbungen\nAktiv (1)\nInaktiv (0)\nTätigkeitsbezeichnung\nMein Bewerbungsstatus\nÜbermittelt am\nGraveur\nNicht übermittelt',
    }, { allowCandidateHome: true })).toEqual({ status: 'no_application_found', matchedBy: 'workday_draft_only' });

    expect(accountApplicationDuplicate({
      title: 'Home page candidato',
      text: 'Mie candidature\nAttive (1)\nInattive (0)\nIncisore\nPending\nMie attività\nNon inoltrato',
    }, { allowCandidateHome: true })).toEqual({ status: 'uncertain_application_history', matchedBy: 'application_list' });

    expect(accountApplicationDuplicate({
      title: 'Richemont Careers',
      text: 'Candidatura presentata per questo impiego il 15/12/2026.',
    })).toEqual({ status: 'already_applied', matchedBy: 'portal_confirmation' });

    expect(accountApplicationDuplicate({
      title: 'Richemont Careers',
      text: 'La candidatura presentata per questo impiego sarà valutata.',
    })).toBeNull();

    for (const confirmed of [
      'You applied for this job',
      'Vous avez postulé à cet emploi',
      'La candidatura è già presentata',
    ]) {
      expect(accountApplicationDuplicate({ title: 'Portal', text: confirmed })).toEqual({
        status: 'already_applied',
        matchedBy: 'portal_confirmation',
      });
    }

    expect(accountApplicationDuplicate({
      title: 'Candidature - Richemont',
      heading: 'Le mie informazioni',
      text: 'Candidature\nNome\nCognome\nLa candidatura presentata sarà valutata.\nSalva e continua',
      buttons: [{ text: 'Home page candidato' }, { text: 'Salva e continua' }],
    })).toBeNull();
  });
});
