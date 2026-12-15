import { describe, expect, it, vi } from 'vitest';
import { openVerifiedPasswordResetNavigation, openVerifiedSignInNavigation } from '../scripts/assisted-application/lib/portal/portal.mjs';

const HOST = 'sunrise.wd3.myworkdayjobs.com';
const CURRENT_URL = `https://${HOST}/de/registration`;

function pageWithLink({ href, label, finalUrl, currentUrl = CURRENT_URL, visible = true, tagName = 'A', dataAutomationId = '', formId = '', formIdentityFields = [], formHasPassword = false, cookieOverlay = false, cookieText = 'We use cookies.' }: {
  href?: string; label: string; finalUrl?: string; currentUrl?: string; visible?: boolean; tagName?: string;
  dataAutomationId?: string; formId?: string; formIdentityFields?: Array<Record<string, string>>; formHasPassword?: boolean; cookieOverlay?: boolean; cookieText?: string;
}) {
  let url = currentUrl;
  let cookieVisible = cookieOverlay;
  const goto = vi.fn(async (target: string) => { url = finalUrl || target; });
  const linkLocator = {
    first() { return this; },
    isVisible: vi.fn(async () => visible),
    click: vi.fn(async () => {}),
    innerText: vi.fn(async () => label),
    evaluate: vi.fn(async () => ({
      tagName,
      text: label,
      ariaLabel: '',
      title: '',
      labelledBy: '',
      href: href ?? null,
      dataAutomationId,
      formId,
      formIdentityFields,
      formHasPassword,
    })),
    getAttribute: vi.fn(async (name: string) => {
      if (name === 'href') return href ?? null;
      if (name === 'aria-label' || name === 'title') return '';
      return null;
    }),
  };
  const cookieLocator = {
    first() { return this; },
    isVisible: vi.fn(async () => cookieVisible),
    click: vi.fn(async () => { cookieVisible = false; }),
    innerText: vi.fn(async () => cookieText),
    evaluate: vi.fn(async () => 'BUTTON'),
    getAttribute: vi.fn(async (name: string) => name === 'href' ? null : ''),
  };
  const frame = {
    url: () => url,
    locator: vi.fn((selector: string) => selector.includes('cookie-reject') || selector.includes('data-aa-dialog-id="d1"')
      ? cookieLocator : linkLocator),
    goto,
    evaluate: vi.fn(async () => ({
      url,
      fields: [],
      buttons: cookieVisible ? [{ id: 'cookie-reject', text: 'Reject all cookies', dialog: true, frame: 0 }] : [],
      links: [{ id: 'auth-link', text: label, label: '', title: '', ariaLabel: '', frame: 0 }],
      dialogs: cookieVisible ? [{ dialog: true, dialogId: 'd1', frame: 0 }] : [],
      captcha: false,
      passwordVisible: false,
      errors: [],
      text: '',
    })),
  };
  const page = {
    url: () => url,
    frames: () => [frame],
    mainFrame: () => frame,
    waitForTimeout: vi.fn(async () => {}),
    request: { post: vi.fn() },
    evaluate: vi.fn(async () => false),
  };
  return { page, frame, locator: linkLocator, cookieLocator };
}

describe('verified sign-in navigation from an existing-account registration page', () => {
  it('follows the Coop registration link to the verified SuccessFactors sign-in page', async () => {
    const currentUrl = 'https://career2.successfactors.eu/career?company=Coop&login_ns=register';
    const href = '/career?company=Coop&login_ns=login';
    const label = 'Melde dich hier an.';
    const { page, frame, locator } = pageWithLink({ currentUrl, href, label });
    const snapshot = { dialogs: [], links: [{ id: 'auth-link', frame: 0, text: label }] };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(true);
    expect(frame.goto).toHaveBeenCalledWith(new URL(href, currentUrl).href, {
      waitUntil: 'domcontentloaded', timeout: 60_000,
    });
    expect(locator.click).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it.each([
    ['Already have an account? Sign in to continue', '/de/login'],
    ['Jetzt anmelden', '/de/login'],
    ['Accedi al tuo account', '/it/login'],
    ['Vous avez déjà un compte ? Se connecter', '/fr/login'],
  ])('follows an explicit same-site login link without clicking or submitting a form: %s', async (label, href) => {
    const { page, frame, locator } = pageWithLink({ label, href });
    const snapshot = { dialogs: [], links: [{ id: 'auth-link', frame: 0, text: label }] };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(true);

    expect(frame.goto).toHaveBeenCalledOnce();
    expect(frame.goto).toHaveBeenCalledWith(`https://${HOST}${href}`, {
      waitUntil: 'domcontentloaded', timeout: 60_000,
    });
    expect(locator.click).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it.each([
    'Create account or Sign in',
    'Create account — already registered? Sign in',
    'Accedi / Registrati',
    'Anmelden / Neues Konto',
    'Se connecter / Créez-en un',
    'Continue',
    'Register now',
  ])('rejects ambiguous, creation, or generic controls: %s', async (label) => {
    const { page, frame, locator } = pageWithLink({ label, href: '/de/login' });
    const snapshot = { dialogs: [], links: [{ id: 'auth-link', frame: 0, text: label }] };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(false);

    expect(frame.goto).not.toHaveBeenCalled();
    expect(locator.click).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('rejects an external destination and a non-anchor control that only carries a fake href', async () => {
    const external = pageWithLink({ label: 'Sign in', href: 'https://evil.example/login' });
    await expect(openVerifiedSignInNavigation(external.page as any, {
      dialogs: [], links: [{ id: 'auth-link', frame: 0, text: 'Sign in' }],
    } as any)).resolves.toBe(false);
    expect(external.frame.goto).not.toHaveBeenCalled();
    expect(external.locator.click).not.toHaveBeenCalled();

    const button = pageWithLink({ label: 'Log in', href: '/de/login', tagName: 'BUTTON' });
    await expect(openVerifiedSignInNavigation(button.page as any, {
      dialogs: [], buttons: [{ id: 'auth-link', frame: 0, text: 'Log in', href: '/de/login' }],
    } as any)).resolves.toBe(false);
    expect(button.frame.goto).not.toHaveBeenCalled();
    expect(button.locator.click).not.toHaveBeenCalled();
    expect(button.page.request.post).not.toHaveBeenCalled();
  });

  it('uses the Workday signInLink button with a labelled text email inside the same password form', async () => {
    const currentUrl = `https://${HOST}/en-US/AcmeCareers/job/Switzerland/Consultant_R-12345-1/apply/applyManually`;
    const workday = pageWithLink({
      label: 'Connexion', currentUrl, tagName: 'BUTTON', dataAutomationId: 'signInLink',
      formId: 'auth-form', formIdentityFields: [
        { inputType: 'text', kind: 'text', label: 'Email Address', name: '', autocomplete: '' },
        { inputType: 'password', kind: 'password', label: '', name: '', autocomplete: '' },
      ], formHasPassword: true,
    });
    const snapshot = {
      dialogs: [],
      fields: [
        { id: 'email', inputType: 'email', frame: 0, formId: 'auth-form' },
        { id: 'password', inputType: 'password', frame: 0, formId: 'auth-form' },
      ],
      buttons: [{ id: 'auth-link', frame: 0, text: 'Connexion', formId: 'auth-form', dataAutomationId: 'signInLink' }],
      links: [],
    };

    await expect(openVerifiedSignInNavigation(workday.page as any, snapshot as any)).resolves.toBe(true);

    expect(workday.locator.click).toHaveBeenCalledOnce();
    expect(workday.frame.goto).not.toHaveBeenCalled();
    expect(workday.page.request.post).not.toHaveBeenCalled();

    const header = pageWithLink({
      label: 'Sign In', currentUrl, tagName: 'BUTTON', dataAutomationId: 'utilityButtonSignIn',
    });
    await expect(openVerifiedSignInNavigation(header.page as any, {
      dialogs: [], fields: snapshot.fields,
      buttons: [{ id: 'auth-link', frame: 0, text: 'Sign In', dataAutomationId: 'utilityButtonSignIn' }],
      links: [],
    } as any)).resolves.toBe(false);
    expect(header.locator.click).not.toHaveBeenCalled();
    expect(header.frame.goto).not.toHaveBeenCalled();
  });

  it('uses the Workday signInLink button outside a form on a create-account page while still rejecting utilityButtonSignIn', async () => {
    const currentUrl = `https://${HOST}/fr-FR/Sunrise/job/Role_R-123/apply/applyManually`;
    const workday = pageWithLink({
      label: 'Connexion', currentUrl, tagName: 'BUTTON', dataAutomationId: 'signInLink',
      formId: '', formIdentityFields: [], formHasPassword: false,
    });
    const snapshot = {
      dialogs: [],
      fields: [
        { id: 'email', inputType: 'text', kind: 'text', label: 'Adresse e-mail*', frame: 0 },
        { id: 'password', inputType: 'password', label: 'Mot de passe*', frame: 0 },
        { id: 'password-repeat', inputType: 'password', label: 'Confirmer le nouveau mot de passe*', frame: 0 },
      ],
      buttons: [
        { id: 'hdr-signin', frame: 0, text: 'Connexion', formId: '', dataAutomationId: 'utilityButtonSignIn' },
        { id: 'auth-link', frame: 0, text: 'Connexion', formId: '', dataAutomationId: 'signInLink' },
      ],
      links: [],
    };
    await expect(openVerifiedSignInNavigation(workday.page as any, snapshot as any)).resolves.toBe(true);
    expect(workday.locator.click).toHaveBeenCalledOnce();

    const detached = pageWithLink({
      label: 'Sign In', currentUrl, tagName: 'BUTTON', dataAutomationId: 'signInLink', formId: 'f1',
    });
    detached.locator.evaluate.mockResolvedValueOnce(null as any);
    await expect(openVerifiedSignInNavigation(detached.page as any, {
      dialogs: [],
      fields: snapshot.fields,
      buttons: [{ id: 'auth-link', frame: 0, text: 'Sign In', formId: 'f1', dataAutomationId: 'signInLink' }],
      links: [],
    } as any)).resolves.toBe(false);
    expect(detached.locator.click).not.toHaveBeenCalled();
  });

  it('opens forgot-password only from the same live email and password form', async () => {
    const currentUrl = `https://${HOST}/en-US/AcmeCareers/job/Switzerland/Consultant_R-12345-1/apply/applyManually`;
    const forgot = pageWithLink({
      label: 'Forgot Password?', currentUrl, tagName: 'BUTTON', dataAutomationId: 'forgotPasswordLink',
      formId: 'auth-form', formIdentityFields: [
        { inputType: 'text', kind: 'text', label: 'Email Address', name: '', autocomplete: '' },
        { inputType: 'password', kind: 'password', label: '', name: '', autocomplete: '' },
      ], formHasPassword: true,
    });
    const snapshot = {
      dialogs: [],
      fields: [
        { id: 'email', inputType: 'email', frame: 0, formId: 'auth-form' },
        { id: 'password', inputType: 'password', frame: 0, formId: 'auth-form' },
      ],
      buttons: [{ id: 'auth-link', frame: 0, text: 'Forgot Password?', formId: 'auth-form', dataAutomationId: 'forgotPasswordLink' }],
      links: [],
    };

    await expect(openVerifiedPasswordResetNavigation(forgot.page as any, snapshot as any)).resolves.toBe(true);
    expect(forgot.locator.click).toHaveBeenCalledOnce();
    expect(forgot.frame.goto).not.toHaveBeenCalled();

    const header = pageWithLink({ label: 'Forgot Password?', currentUrl, tagName: 'BUTTON', dataAutomationId: 'forgotPasswordLink' });
    await expect(openVerifiedPasswordResetNavigation(header.page as any, {
      dialogs: [], fields: snapshot.fields,
      buttons: [{ id: 'auth-link', frame: 0, text: 'Forgot Password?', dataAutomationId: 'forgotPasswordLink' }],
      links: [],
    } as any)).resolves.toBe(false);
    expect(header.locator.click).not.toHaveBeenCalled();
    expect(header.frame.goto).not.toHaveBeenCalled();

    const pageLevelForgot = pageWithLink({
      label: 'Vous avez oublié votre mot de passe ?', currentUrl, tagName: 'BUTTON', dataAutomationId: 'forgotPasswordLink',
      formId: '', formIdentityFields: [], formHasPassword: false,
    });
    await expect(openVerifiedPasswordResetNavigation(pageLevelForgot.page as any, {
      dialogs: [],
      fields: [
        { id: 'email', inputType: 'text', kind: 'text', label: 'Adresse e-mail*', frame: 0 },
        { id: 'password', inputType: 'password', label: 'Mot de passe*', frame: 0 },
      ],
      buttons: [{ id: 'auth-link', frame: 0, text: 'Vous avez oublié votre mot de passe ?', formId: '', dataAutomationId: 'forgotPasswordLink' }],
      links: [],
    } as any)).resolves.toBe(true);
    expect(pageLevelForgot.locator.click).toHaveBeenCalledOnce();

    const frenchFormForgot = pageWithLink({
      label: 'Vous avez oublié votre mot de passe ?', currentUrl, tagName: 'BUTTON', dataAutomationId: '',
      formId: 'auth-form', formIdentityFields: [
        { inputType: 'text', kind: 'text', label: 'Adresse e-mail', name: '', autocomplete: '' },
        { inputType: 'password', kind: 'password', label: '', name: '', autocomplete: '' },
      ], formHasPassword: true,
    });
    await expect(openVerifiedPasswordResetNavigation(frenchFormForgot.page as any, {
      dialogs: [],
      fields: [
        { id: 'email', inputType: 'email', frame: 0, formId: 'auth-form' },
        { id: 'password', inputType: 'password', frame: 0, formId: 'auth-form' },
      ],
      buttons: [{ id: 'auth-link', frame: 0, text: 'Vous avez oublié votre mot de passe ?', formId: 'auth-form', dataAutomationId: '' }],
      links: [],
    } as any)).resolves.toBe(true);
    expect(frenchFormForgot.locator.click).toHaveBeenCalledOnce();

    const scopedWorkdayForgot = pageWithLink({
      label: 'Password dimenticata', currentUrl, tagName: 'BUTTON', dataAutomationId: 'forgotPasswordLink',
      formId: '', formIdentityFields: [], formHasPassword: false,
    });
    await expect(openVerifiedPasswordResetNavigation(scopedWorkdayForgot.page as any, {
      dialogs: [],
      fields: [
        { id: 'email', inputType: 'text', kind: 'text', label: 'Indirizzo e-mail*', frame: 0, formId: 'f2', applicationScopeId: 'scope-1' },
        { id: 'password', inputType: 'password', label: 'Password*', frame: 0, formId: 'f2', applicationScopeId: 'scope-1' },
      ],
      buttons: [{ id: 'auth-link', frame: 0, text: 'Password dimenticata', formId: '', dataAutomationId: 'forgotPasswordLink', applicationScopeId: 'scope-1' }],
      links: [],
    } as any)).resolves.toBe(true);
    expect(scopedWorkdayForgot.locator.click).toHaveBeenCalledOnce();
  });

  it('rejects an insecure HTTP destination even when it uses the same host', async () => {
    const insecure = pageWithLink({ label: 'Sign in', href: `http://${HOST}/de/login` });
    await expect(openVerifiedSignInNavigation(insecure.page as any, {
      dialogs: [], links: [{ id: 'auth-link', frame: 0, text: 'Sign in' }],
    } as any)).resolves.toBe(false);

    expect(insecure.frame.goto).not.toHaveBeenCalled();
    expect(insecure.locator.click).not.toHaveBeenCalled();
    expect(insecure.page.request.post).not.toHaveBeenCalled();
  });

  it.each([
    ['HTTP', `http://${HOST}/de/login`],
    ['userinfo', `https://candidate@${HOST}/de/login`],
  ])('rejects a same-host redirect with %s after following the verified link', async (_kind, finalUrl) => {
    const redirected = pageWithLink({ label: 'Sign in', href: '/de/login', finalUrl });
    await expect(openVerifiedSignInNavigation(redirected.page as any, {
      dialogs: [], links: [{ id: 'auth-link', frame: 0, text: 'Sign in' }],
    } as any)).resolves.toBe(false);

    expect(redirected.frame.goto).toHaveBeenCalledOnce();
    expect(redirected.locator.click).not.toHaveBeenCalled();
    expect(redirected.page.request.post).not.toHaveBeenCalled();
  });

  it('refuses an unknown overlay and leaves its sign-in-looking link untouched', async () => {
    const { page, frame, locator } = pageWithLink({ label: 'Sign in', href: '/de/login' });
    const snapshot = {
      dialogs: [{ dialog: true, dialogId: 'd2', frame: 0 }],
      buttons: [{ id: 'auth-link', frame: 0, text: 'Accept', dialog: true, dialogId: 'd2' }],
      links: [{ id: 'auth-link', frame: 0, text: 'Sign in' }],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(false);

    expect(frame.goto).not.toHaveBeenCalled();
    expect(locator.isVisible).not.toHaveBeenCalled();
    expect(locator.click).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('dismisses a known cookie banner, then uses the verified login link', async () => {
    const { page, frame, locator, cookieLocator } = pageWithLink({
      label: 'Already registered? Log in', href: '/de/login', cookieOverlay: true,
    });
    const snapshot = {
      dialogs: [{ dialog: true, dialogId: 'd1', frame: 0 }],
      buttons: [{ id: 'cookie-reject', frame: 0, text: 'Reject all cookies', dialog: true, dialogId: 'd1' }],
      links: [],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(true);

    expect(cookieLocator.click).toHaveBeenCalledOnce();
    expect(frame.goto).toHaveBeenCalledOnce();
    expect(locator.click).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('does not treat a generic OK as cookie consent, even inside cookie copy', async () => {
    const { page, frame, cookieLocator } = pageWithLink({
      label: 'Sign in', href: '/de/login', cookieOverlay: true, cookieText: 'We use cookies to improve this site.',
    });
    const snapshot = {
      dialogs: [{ dialog: true, dialogId: 'd1', frame: 0 }],
      buttons: [{ id: 'cookie-reject', frame: 0, text: 'OK', dialog: true, dialogId: 'd1' }],
      links: [{ id: 'auth-link', frame: 0, text: 'Sign in' }],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(false);

    expect(cookieLocator.click).not.toHaveBeenCalled();
    expect(frame.goto).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('validates the visible button text instead of trusting a more explicit aria label', async () => {
    const { page, frame, cookieLocator } = pageWithLink({
      label: 'Sign in', href: '/de/login', cookieOverlay: true, cookieText: 'We use cookies to improve this site.',
    });
    const snapshot = {
      dialogs: [{ dialog: true, dialogId: 'd1', frame: 0 }],
      buttons: [{
        id: 'cookie-reject', frame: 0, text: 'Accept', label: 'Accept all cookies',
        ariaLabel: 'Accept all cookies', dialog: true, dialogId: 'd1',
      }],
      links: [{ id: 'auth-link', frame: 0, text: 'Sign in' }],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(false);

    expect(cookieLocator.click).not.toHaveBeenCalled();
    expect(frame.goto).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('allows an explicit Accept all choice only inside a verified cookie dialog', async () => {
    const { page, frame, locator, cookieLocator } = pageWithLink({
      label: 'Sign in', href: '/de/login', cookieOverlay: true, cookieText: 'We use cookies to improve this site.',
    });
    const snapshot = {
      dialogs: [{ dialog: true, dialogId: 'd1', frame: 0 }],
      buttons: [{ id: 'cookie-reject', frame: 0, text: 'Accept all', dialog: true, dialogId: 'd1' }],
      links: [{ id: 'auth-link', frame: 0, text: 'Sign in' }],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(true);

    expect(cookieLocator.click).toHaveBeenCalledOnce();
    expect(frame.goto).toHaveBeenCalledOnce();
    expect(locator.click).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('stops if a same-site auth route redirects outside the verified portal family', async () => {
    const { page, frame } = pageWithLink({ label: 'Anmelden', href: '/de/login', finalUrl: 'https://evil.example/login' });
    const snapshot = { dialogs: [], links: [{ id: 'auth-link', frame: 0, text: 'Anmelden' }] };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(false);

    expect(frame.goto).toHaveBeenCalledOnce();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('uses the job-bound SuccessFactors sign-in view when registration has no sign-in link', async () => {
    const currentUrl = 'https://career5.successfactors.eu/career?company=C0007256361P&career_ns=job_application&career_job_req_id=103967&login_ns=register&jobPipeline=sbbinternet';
    const { page, frame, locator } = pageWithLink({ label: 'Konto anlegen', currentUrl });
    const snapshot = {
      url: currentUrl,
      fields: [
        { id: 'password', inputType: 'password', frame: 0, formId: 'registration-form' },
        { id: 'password-repeat', inputType: 'password', frame: 0, formId: 'registration-form' },
      ],
      buttons: [{ id: 'create', frame: 0, text: 'Konto anlegen', formId: 'registration-form' }],
      links: [],
      dialogs: [],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(true);

    expect(frame.goto).toHaveBeenCalledOnce();
    expect(frame.goto).toHaveBeenCalledWith(
      'https://career5.successfactors.eu/career?company=C0007256361P&career_ns=job_application&career_job_req_id=103967&login_ns=login&jobPipeline=sbbinternet',
      { waitUntil: 'domcontentloaded', timeout: 60_000 },
    );
    expect(frame.locator).not.toHaveBeenCalled();
    expect(locator.click).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('stops if the derived SuccessFactors sign-in route redirects outside the ATS family', async () => {
    const currentUrl = 'https://career5.successfactors.eu/career?company=C0007256361P&career_ns=job_application&career_job_req_id=103967&login_ns=register&jobPipeline=sbbinternet';
    const { page, frame } = pageWithLink({ label: 'Konto anlegen', currentUrl, finalUrl: 'https://evil.example/login' });
    const snapshot = {
      url: currentUrl,
      fields: [
        { id: 'password', inputType: 'password', frame: 0, formId: 'registration-form' },
        { id: 'password-repeat', inputType: 'password', frame: 0, formId: 'registration-form' },
      ],
      buttons: [{ id: 'create', frame: 0, text: 'Konto anlegen', formId: 'registration-form' }],
      links: [],
      dialogs: [],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(false);

    expect(frame.goto).toHaveBeenCalledOnce();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('does not derive a sign-in route from a generic SuccessFactors registration URL', async () => {
    const currentUrl = 'https://career5.successfactors.eu/career?company=C0007256361P&login_ns=register';
    const { page, frame } = pageWithLink({ label: 'Konto anlegen', currentUrl });
    const snapshot = {
      url: currentUrl,
      fields: [
        { id: 'password', inputType: 'password', frame: 0, formId: 'registration-form' },
        { id: 'password-repeat', inputType: 'password', frame: 0, formId: 'registration-form' },
      ],
      buttons: [{ id: 'create', frame: 0, text: 'Konto anlegen', formId: 'registration-form' }],
      links: [],
      dialogs: [],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(false);

    expect(frame.goto).not.toHaveBeenCalled();
    expect(page.request.post).not.toHaveBeenCalled();
  });

  it('clicks an explicit Connexion button on a fieldless existing-account prompt page', async () => {
    const currentUrl = 'https://career55.sapsf.eu/career?_s.crb=test';
    const { page, frame, locator } = pageWithLink({
      label: 'Connexion',
      currentUrl,
      tagName: 'BUTTON',
    });
    const snapshot = {
      url: currentUrl,
      text: "Il existe déjà un compte associé à l'e-mail runner@example.test. Cliquez sur Connexion pour vous connecter à ce compte.",
      fields: [],
      buttons: [{ id: 'auth-link', frame: 0, text: 'Connexion', disabled: false }],
      links: [],
      dialogs: [],
    };

    await expect(openVerifiedSignInNavigation(page as any, snapshot as any)).resolves.toBe(true);

    expect(locator.click).toHaveBeenCalledOnce();
    expect(frame.goto).not.toHaveBeenCalled();
  });
});
