import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  CREATE_ACCOUNT_RE,
  RESEND_VERIFICATION_RE,
  authPageKind,
  asksExistingPassword,
  codeField,
  hostKey,
  hasExistingAccountPrompt,
  isAccountVerificationResponse,
  isExplicitSignInNavigationLabel,
  inlineAccountForm,
  loginFields,
  newPortalPassword,
  portalAccountStore,
  portalPasswordLength,
  registrationOutcome,
  sameSite,
  successFactorsRegistrationTarget,
  successFactorsSignInTarget,
  usesOtpAccountCreation,
  verificationOutcome,
  verifiedSignInTarget,
} from '../scripts/assisted-application/lib/portal/account.mjs';
import { handleAutomationAdminAction, loadAutomationForAdmin } from '../functions/src/assistedApplicationAutomationAdmin.js';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import { encryptJson } from '../scripts/assisted-application/lib/secure-run.mjs';

const ORDER = 'order-1';
const ACCOUNTS = `assisted_applications/${ORDER}/automation/accounts`;
const RAW_KEY = randomBytes(32).toString('base64');
const KEY = Buffer.from(RAW_KEY, 'base64');
const HOST = 'sunrise.wd3.myworkdayjobs.com';
const ALIAS = 'c-abcdefghjk@candidature.frontaliereticino.ch';

const field = (id: string, inputType: string, label: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'text', inputType, label, name: '', autocomplete: '', ...extra });

describe('portal account pages', () => {
  it.each([
    'Sie haben bereits ein Bewerbungskonto bei der Bundesverwaltung.',
    'An account already exists for this email address.',
    'Vous avez déjà un compte.',
    'Hai già un account.',
    'Diese E-Mail-Adresse existiert bereits.',
    'Dieser Benutzer ist bereits registriert.',
    'Dieser Login ist bereits im System vorhanden.',
    'Cette adresse e-mail est déjà utilisée.',
    'Questo indirizzo e-mail è già in uso.',
    'This email is already used.',
  ])('recognizes an existing account prompt: %s', (text) => {
    expect(hasExistingAccountPrompt({ text })).toBe(true);
  });

  it.each([
    'Create a new account to continue.',
    'Sie haben noch kein Bewerbungskonto.',
    'Sign in to continue.',
    'Already have an account? Sign in to continue.',
    'Already registered? Sign in to continue.',
    'Sei già registrato/a come utente? Effettua il login qui.',
    'Opportunità professionali: Crea un account Sei già registrato/a come utente? Effettua il login qui.',
    'Vous avez déjà un compte ? Se connecter pour continuer.',
  ])('does not mistake a registration or sign-in prompt for an existing account: %s', (text) => {
    expect(hasExistingAccountPrompt({ text })).toBe(false);
  });

  it('still recognizes a specific email-in-use error beside a sign-in navigation prompt', () => {
    expect(hasExistingAccountPrompt({ text: 'Already have an account? Sign in to continue. This email is already in use.' })).toBe(true);
    expect(hasExistingAccountPrompt({
      text: 'Opportunità professionali: Crea un account Sei già registrato/a come utente? Effettua il login qui.',
      errors: ['Questo indirizzo e-mail è già in uso.'],
    })).toBe(true);
  });

  it('recognizes a concrete existing-email error phrased as a question', () => {
    expect(hasExistingAccountPrompt({ text: 'This email is already registered?' })).toBe(true);
  });

  it('recognizes Umantis duplicate value errors on email+password forms without falsely matching unrelated fields', () => {
    expect(hasExistingAccountPrompt({
      errors: ['Der eingegebene Wert ist bereits im System vorhanden. E-Mail-Adresse/Login'],
    })).toBe(true);
    expect(hasExistingAccountPrompt({
      errors: ['Der eingegebene Wert ist bereits im System vorhanden.'],
      fields: [
        { id: 'f4', kind: 'text', inputType: 'text', label: 'E-Mail-Adresse/Login', name: 'form_data11', autocomplete: '' },
        { id: 'f5', kind: 'text', inputType: 'password', label: 'Passwort', name: 'form_data14', autocomplete: '' },
      ],
    })).toBe(true);
    expect(hasExistingAccountPrompt({
      errors: ['Der eingegebene Wert ist bereits im System vorhanden.'],
      fields: [
        { id: 'f1', kind: 'text', inputType: 'text', label: 'Referenznummer', name: 'ref_no', autocomplete: '' },
      ],
    })).toBe(false);
  });

  it('distinguishes the Coop registration heading from a duplicate account error', () => {
    const fields = [
      { label: 'E-Mail-Adresse: *', inputType: 'email' },
      { inputType: 'password' },
      { inputType: 'password' },
    ];
    const text = 'Karrierechancen: Konto anlegen Bereits registriert? Melde dich hier an. E-Mail-Adresse: *';
    expect(hasExistingAccountPrompt({ fields, text })).toBe(false);
    expect(hasExistingAccountPrompt({ fields, text, errors: ['Diese E-Mail-Adresse ist bereits registriert.'] })).toBe(true);
  });

  it.each([
    'Already have an account? Sign in to continue',
    'Jetzt anmelden',
    'Melde dich hier an.',
    'Accedi al tuo account',
    'Vous avez déjà un compte ? Se connecter',
    'Vous avez déjà un compte ? Connectez-vous',
  ])('recognizes a composed sign-in navigation label: %s', (label) => {
    expect(isExplicitSignInNavigationLabel(label)).toBe(true);
  });

  it.each([
    'Create account or Sign in',
    'Create account — already registered? Sign in',
    'Continue',
    'Register now',
    'Konto erstellen oder anmelden',
    'Konto erstellen oder melde dich hier an.',
    'Créer un compte ou se connecter',
  ])('does not treat a generic or account-creation control as a sign-in route: %s', (label) => {
    expect(isExplicitSignInNavigationLabel(label)).toBe(false);
  });

  it('resolves only HTTPS links on the same portal or a verified ATS family', () => {
    expect(verifiedSignInTarget('/de/login', `https://${HOST}/de/register`, HOST))
      .toBe(`https://${HOST}/de/login`);
    expect(verifiedSignInTarget('https://wd3.myworkday.com/sunrise/login', `https://${HOST}/de/register`, HOST))
      .toBe('https://wd3.myworkday.com/sunrise/login');
    for (const href of [
      'https://evil.example/login',
      'http://sunrise.wd3.myworkdayjobs.com/login',
      'javascript:submitForm()',
      'mailto:signin@example.com',
      'https://user:pass@sunrise.wd3.myworkdayjobs.com/login',
    ]) {
      expect(verifiedSignInTarget(href, `https://${HOST}/de/register`, HOST), href).toBeNull();
    }
  });

  it('tells a create-account page (password + repeat) from a sign-in page', () => {
    const create = { fields: [field('f1', 'email', 'E-Mail-Adresse'), field('f2', 'password', 'Kennwort'), field('f3', 'password', 'Kennwort bestätigen')] };
    const signIn = { fields: [field('f1', 'email', 'E-Mail-Adresse'), field('f2', 'password', 'Kennwort')] };
    expect(authPageKind(create)).toBe('create');
    expect(authPageKind(signIn)).toBe('sign_in');
    expect(authPageKind({ fields: [field('f1', 'text', 'Vorname')] })).toBe('none');
    expect(loginFields(signIn)).toEqual({ email: signIn.fields[0], password: signIn.fields[1] });
    expect(codeField({ fields: [field('f1', 'text', 'Bestätigungscode')] })?.id).toBe('f1');
    expect(codeField({ fields: [field('f1', 'password', 'One-time password')] })?.id).toBe('f1');
    expect(codeField({ fields: [field('f1', 'password', 'Code confidentiel')] })?.id).toBe('f1');
    expect(codeField({ fields: [field('f1', 'password', 'Verification code')] })?.id).toBe('f1');
    // A bare «Code» password next to the login's e-mail is that form's secret;
    // alone on its page it is the masked e-mailed code (federal SuccessFactors, 2026-11-10).
    expect(codeField({ fields: [field('f0', 'email', 'E-Mail-Adresse'), field('f1', 'password', 'Code')] })).toBeNull();
    expect(authPageKind({ fields: [field('f0', 'email', 'E-Mail-Adresse'), field('f1', 'password', 'Code')] })).toBe('sign_in');
    expect(codeField({ fields: [field('f1', 'password', '*Code:')] })?.id).toBe('f1');
    expect(authPageKind({ fields: [field('f1', 'password', '*Code:')] })).toBe('none');
    // The code of an address, a phone or a discount is no verification code: Workday's first page of the form
    // («Postal Code», name postalCode; «Country Phone Code») was taken for a verification page (2026-10-07).
    for (const label of ['Postal Code', 'ZIP code', 'Zip-Code', 'Country Phone Code*', 'Area code', 'Code postal', 'Codice fiscale', 'Ländercode', 'Promo code', 'Gutscheincode', 'Referral code', 'Employee code']) {
      expect(codeField({ fields: [field('f1', 'text', label)] })).toBeNull();
    }
    expect(codeField({ fields: [{ ...field('f1', 'text', 'Postal Code'), name: 'postalCode' }, { ...field('f2', 'text', 'Country Phone Code*'), name: 'countryPhoneCode' }] })).toBeNull();
    // «Shipping address», «Opinion» and «Hotpoint» hold no PIN, token or OTP.
    for (const label of ['Shipping address', 'Your opinion', 'Hotpoint reference']) expect(codeField({ fields: [field('f1', 'text', label)] })).toBeNull();
    // A verification code stays one, next to an address code, on a phone, as a PIN.
    for (const label of ['Verification code', 'Code', 'Enter the code sent to your phone', 'Codice di verifica', 'PIN', 'PIN-Code', 'Security token', 'OTP']) {
      expect(codeField({ fields: [field('f0', 'text', 'Postal Code'), field('f1', 'text', label)] })?.id).toBe('f1');
    }
    for (const label of ['Resend verification code', 'Neuen Code senden', 'Renvoyer un nouveau code', 'Inviare un nuovo codice']) {
      expect(RESEND_VERIFICATION_RE.test(label), label).toBe(true);
    }
    for (const label of ['Erstellen Sie ein Konto,', 'Erstellen Sie ein Konto', 'Legen Sie sich ein Konto an', 'Registrieren Sie sich hier', 'Konto anlegen']) {
      expect(CREATE_ACCOUNT_RE.test(label), label).toBe(true);
    }
  });

  it('tells an application form that asks for its own password from a login or a registration page', () => {
    const file = (id: string, label: string, extra: Record<string, unknown> = {}) => field(id, 'file', label, { kind: 'file', ...extra });
    // umantis, 2026-10-03: one password among the applicant's data and the uploads, all in one <form>.
    const own = { fields: [field('f1', 'text', 'First name', { form: 0 }), field('f2', 'text', 'Email address/login', { form: 0 }), field('f3', 'password', 'Password', { form: 0 }), file('f4', 'Resume', { form: 0 })] };
    expect(inlineAccountForm(own)).toBe(true);
    // Still a login page by its one password: the file field is what tells them apart.
    expect(authPageKind(own)).toBe('sign_in');
    // A sign-in or a registration page never asks for a CV.
    expect(inlineAccountForm({ fields: [field('f1', 'email', 'E-Mail', { form: 0 }), field('f2', 'password', 'Kennwort', { form: 0 })] })).toBe(false);
    // A login box in a <form> of its own, next to a guest application form, stays a login.
    expect(inlineAccountForm({ fields: [field('f1', 'password', 'Kennwort', { form: 0 }), file('f2', 'Lebenslauf', { form: 1 })] })).toBe(false);
    // The same form number in another frame is another form.
    expect(inlineAccountForm({ fields: [field('f1', 'password', 'Kennwort', { form: 0, frame: 0 }), file('f2', 'Lebenslauf', { form: 0, frame: 1 })] })).toBe(false);
    // A page without any <form> (script-driven): the page is the form.
    expect(inlineAccountForm({ fields: [field('f1', 'password', 'Password'), file('f2', 'CV')] })).toBe(true);
    expect(inlineAccountForm({ fields: [file('f2', 'CV')] })).toBe(false);
    // Review of #11033: a password the account already has, inside the application's form, is a login.
    expect(inlineAccountForm({ fields: [field('f1', 'password', 'Login password', { form: 0, name: 'current-password' }), file('f2', 'Resume', { form: 0 })] })).toBe(false);
    expect(inlineAccountForm({ fields: [field('f1', 'password', 'Password', { form: 0, autocomplete: 'current-password' }), file('f2', 'Resume', { form: 0 })] })).toBe(false);
    expect(inlineAccountForm({ fields: [field('f1', 'password', 'Passwort (Anmeldung)', { form: 0 }), file('f2', 'Lebenslauf', { form: 0 })] })).toBe(false);
    // umantis' own: «Password», autocomplete "new-password", next to «Email address/login».
    expect(asksExistingPassword(field('f3', 'password', 'Password', { autocomplete: 'new-password', name: 'form_data12' }))).toBe(false);
    expect(asksExistingPassword(field('f3', 'password', 'Mot de passe actuel'))).toBe(true);
  });

  it('makes a password every usual policy accepts: 20 characters, 16 on SuccessFactors', () => {
    const password = newPortalPassword({ portal: 'workday' });
    expect(password).toHaveLength(20);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[0-9]/);
    expect(password).toMatch(/[^A-Za-z0-9]/);
    expect(newPortalPassword({ portal: 'workday' })).not.toBe(password);
    expect(newPortalPassword({ portal: HOST })).toHaveLength(20);
    expect(newPortalPassword()).toHaveLength(20);
    // Coop's SuccessFactors (2026-10-02): at least 8 and at most 18 characters.
    const short = newPortalPassword({ portal: 'career2.successfactors.eu' });
    expect(short).toHaveLength(16);
    expect(short).toMatch(/[A-Z]/);
    expect(short).toMatch(/[^A-Za-z0-9]/);
    expect(portalPasswordLength('career5.sapsf.eu')).toBe(16);
    expect(portalPasswordLength('successfactors')).toBe(16);
    expect(portalPasswordLength('workday')).toBe(20);
    expect(() => newPortalPassword({ bytes: Buffer.alloc(24, 0xff) })).toThrow('password_entropy');
    expect(() => newPortalPassword({ portal: 'career2.successfactors.eu', bytes: Buffer.alloc(24, 0xff) })).toThrow('password_entropy');
  });

  it('limits the unverified-account registration recovery to SuccessFactors portals', () => {
    expect(usesOtpAccountCreation('career5.successfactors.eu')).toBe(true);
    expect(usesOtpAccountCreation('career5.sapsf.eu')).toBe(true);
    expect(usesOtpAccountCreation('jobs.sap.com')).toBe(true);
    expect(usesOtpAccountCreation('sunrise.wd3.myworkdayjobs.com')).toBe(false);
  });

  it('finds the create-account link and button of SuccessFactors in the four languages', () => {
    // Coop's career site, 2026-10-02: the link is a question and its answer.
    for (const label of [
      'Konto erstellen', 'Jetzt registrieren', 'Konto anlegen', 'Bewerbungskonto erstellen', 'Noch kein Profil? Hier registrieren',
      'Sie haben noch kein Bewerbungskonto? Melden Sie sich jetzt an.',
      'Crea account', 'Non hai ancora un profilo? Registrati qui', 'Registrati',
      'Create profile', 'Create a profile', 'Profil erstellen', 'Crea un profilo', 'Créer un profil',
      'Créer un compte', "Vous n'avez pas encore de compte? Créez-en un", 'Create an account', 'Sign up',
    ]) expect(CREATE_ACCOUNT_RE.test(label), label).toBe(true);
    for (const label of ['Edit profile', 'View profile', 'Create profile alert', 'Create job alert', 'Kennwort vergessen?', 'Mit bestehendem Profil anmelden und bewerben', 'Job-Abo hier anlegen', 'Melde dich hier an.', 'Melden Sie sich jetzt an.', 'Anmelden']) {
      expect(CREATE_ACCOUNT_RE.test(label), label).toBe(false);
    }
  });

  it('switches only a job-bound SuccessFactors registration route to its sign-in view', () => {
    expect(successFactorsSignInTarget('https://career5.successfactors.eu/career?company=C0007256361P&career_ns=job_application&career_job_req_id=103967&login_ns=register&jobPipeline=sbbinternet'))
      .toBe('https://career5.successfactors.eu/career?company=C0007256361P&career_ns=job_application&career_job_req_id=103967&login_ns=login&jobPipeline=sbbinternet');
    expect(successFactorsSignInTarget('https://career74.sapsf.eu/career?company=bundesamtf&career_ns=job_application&career_job_req_id=20604&login_ns=register&jobPipeline=bundinternetde&lang=de_DE'))
      .toBe('https://career74.sapsf.eu/career?company=bundesamtf&career_ns=job_application&career_job_req_id=20604&login_ns=login&jobPipeline=bundinternetde&lang=de_DE');
  });

  it('opens registration only from a job-bound SuccessFactors sign-in route', () => {
    expect(successFactorsRegistrationTarget('https://career5.successfactors.eu/career?career_job_req_id=20604&career_ns=job_application&company=tenant1&lang=de_CH'))
      .toBe('https://career5.successfactors.eu/career?career_job_req_id=20604&career_ns=job_application&company=tenant1&lang=de_CH&login_ns=register');
    expect(successFactorsRegistrationTarget('https://career5.successfactors.eu/career?career_job_req_id=20604&career_ns=job_application&company=tenant1&lang=de_CH&login_ns=login'))
      .toBe('https://career5.successfactors.eu/career?career_job_req_id=20604&career_ns=job_application&company=tenant1&lang=de_CH&login_ns=register');
    expect(successFactorsRegistrationTarget('https://career5.successfactors.eu/career?company=hornbach&job=148901'))
      .toBe('https://career5.successfactors.eu/career?company=hornbach&job=148901&login_ns=register');
    expect(successFactorsRegistrationTarget('https://career5.successfactors.eu/career?company=kantonsspi&career_job_req_id=1601'))
      .toBe('https://career5.successfactors.eu/career?company=kantonsspi&career_job_req_id=1601&login_ns=register');
  });

  it.each([
    'https://career5.successfactors.eu/career?company=company&login_ns=login',
    'https://career5.successfactors.eu/career?company=company&career_ns=job_application&login_ns=login',
    'https://career5.successfactors.eu/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=register',
    'https://career5.successfactors.eu/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=login&token=opaque',
    'https://career5.successfactors.eu/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=login&login_ns=login',
    'https://career5.successfactors.eu/career?company=company&job=1&career_ns=job_listing',
    'https://career5.successfactors.eu/career?company=Coop&career_ns=&job=123&jobid=&login_ns=',
    'https://career5.successfactors.eu/career?company=Coop&career_ns=job_application&job=123&jobid=',
    'https://career5.successfactors.eu/career?company=Coop&career_ns=job_application&job=123&login_ns=',
    'https://career74.sapsf.eu/career?company=company&job=1',
    'https://evil.example/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=login',
    'http://career5.successfactors.eu/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=login',
  ])('does not derive a registration route from an incomplete or unsafe SuccessFactors URL: %s', (url) => {
    expect(successFactorsRegistrationTarget(url)).toBe('');
  });

  it.each([
    'https://career5.successfactors.eu/career?company=company&login_ns=register',
    'https://career5.successfactors.eu/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=register&token=opaque',
    'https://career5.successfactors.eu/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=register&login_ns=register',
    'https://evil.example/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=register',
    'http://career5.successfactors.eu/career?company=company&career_ns=job_application&career_job_req_id=1&login_ns=register',
  ])('does not derive a sign-in route from an incomplete or unsafe SuccessFactors URL: %s', (url) => {
    expect(successFactorsSignInTarget(url)).toBe('');
  });

  it('opens a verification link only on the portal’s own site or its ATS family, over https', () => {
    expect(sameSite(`https://${HOST}/de-CH/Sunrise/activate/abc`, HOST)).toBe(true);
    expect(sameSite('https://wd3.myworkday.com/sunrise/verify?t=1', HOST)).toBe(true);
    expect(sameSite('https://career5.sapsf.eu/career?verify=1', 'career5.successfactors.eu')).toBe(true);
    expect(sameSite('https://evil.example/verify', HOST)).toBe(false);
    expect(sameSite(`http://${HOST}/verify`, HOST)).toBe(false);
    expect(sameSite('not a url', HOST)).toBe(false);
    expect(hostKey(HOST)).toBe('sunrise_wd3_myworkdayjobs_com');
  });
});

describe('what the portal answers', () => {
  const page = (text: string, fields: any[] = [], errors: string[] = []) => ({ text, fields, errors, buttons: [] });

  it('does not build an account-verification phrase across separate response messages', () => {
    const after = {
      fields: [field('password', 'password', 'Password')],
      text: 'Please verify',
      errors: ['Account could not be found'],
      buttons: [],
    };
    expect(isAccountVerificationResponse(after)).toBe(false);
    expect(isAccountVerificationResponse({ ...after, text: 'Please verify your account' })).toBe(true);
  });

  it('reads the page after the registration click: refused, verify, or created', () => {
    const createForm = [field('e', 'email', 'E-Mail'), field('p1', 'password', 'Kennwort'), field('p2', 'password', 'Kennwort bestätigen')];
    expect(registrationOutcome(page('Registrieren', createForm))).toBe('refused');
    expect(registrationOutcome(page('Registrieren', [], ['Ungültig']))).toBe('refused');
    expect(registrationOutcome(page('Wir haben Ihnen eine E-Mail gesendet. Bitte bestätigen Sie Ihre E-Mail-Adresse.'))).toBe('verify');
    expect(registrationOutcome(page('Enter the code', [field('c', 'text', 'Bestätigungscode')]))).toBe('verify');
    expect(registrationOutcome(page('Bewerbung', [field('v', 'text', 'Vorname'), field('n', 'text', 'Nachname'), field('m', 'email', 'E-Mail')]))).toBe('created');
    // Workday (2026-10-07) sends a new account to its sign-in form, under a notice of its own: the notice is no
    // refusal, the sign-in that follows says whether the account is there. The same form asking to confirm the
    // address is still a verification, and the registration form with a message is still a refusal.
    const signIn = [field('e', 'text', 'Email Address'), field('p', 'password', 'Password')];
    expect(registrationOutcome(page('Sign In Your account has been created.', signIn, ['Your account has been created.']))).toBe('created');
    expect(registrationOutcome(page('Sign In Please verify your email address to activate your account.', signIn, ['Please verify your email address.']))).toBe('verify');
    expect(registrationOutcome(page('Sign In', signIn, ['An email has been sent to you. Please verify your account.']))).toBe('verify');
    expect(registrationOutcome(page('E-mail d’activation envoyé. Vous avez créé votre compte avec succès, mais il n’a pas encore été activé. Un lien d’activation de votre compte a été envoyé à alias@candidature.example.'))).toBe('verify');
    expect(registrationOutcome(page('Create Account', createForm, ['An account already exists for this email address.']))).toBe('refused');
    expect(registrationOutcome({
      text: "Il existe déjà un compte associé à l'e-mail runner@example.test. Cliquez sur Connexion pour vous connecter à ce compte.",
      fields: [],
      errors: [],
      buttons: [{ text: 'Connexion', disabled: false }],
    })).toBe('refused');
  });

  it('records a verification only on a positive answer of the portal', () => {
    expect(verificationOutcome(page('Ihre E-Mail-Adresse wurde bestätigt.'))).toBe('accepted');
    expect(verificationOutcome({
      text: 'Votre compte a été vérifié.',
      fields: [],
      errors: [],
      buttons: [{ text: 'Continuer à postuler', disabled: false }],
    })).toBe('accepted');
    expect(verificationOutcome(page('Votre compte a été confirmé.'))).toBe('accepted');
    expect(verificationOutcome(page('Votre compte a été activé.'))).toBe('accepted');
    expect(verificationOutcome(page('Votre compte a e\u0301te\u0301 ve\u0301rifie\u0301.'))).toBe('accepted');
    expect(verificationOutcome(page('Anmelden', [field('e', 'email', 'E-Mail'), field('p', 'password', 'Kennwort')]))).toBe('accepted');
    expect(verificationOutcome({ text: '', fields: [], errors: [], buttons: [{ text: 'Connexion', disabled: false }] })).toBe('accepted');
    expect(verificationOutcome({ text: '', fields: [], errors: [], buttons: [{ text: 'Connexion', disabled: true }] })).toBe('unconfirmed');
    expect(verificationOutcome({ text: '', fields: [field('c', 'text', 'Bestätigungscode')], errors: [], buttons: [{ text: 'Connexion', disabled: false }] })).toBe('rejected');
    expect(verificationOutcome({ text: 'Check your email to verify your account', fields: [], errors: [], buttons: [{ text: 'Connexion', disabled: false }] })).toBe('unconfirmed');
    expect(verificationOutcome({ text: '', fields: [], errors: [], buttons: [{ text: ' ', label: 'Connexion', disabled: false }] })).toBe('accepted');
    expect(verificationOutcome({ text: '', fields: [field('e', 'email', 'E-Mail'), field('p1', 'password', 'Kennwort'), field('p2', 'password', 'Kennwort bestätigen')], errors: [], buttons: [{ text: 'Connexion', disabled: false }] })).toBe('unconfirmed');
    expect(verificationOutcome(page('Bewerbung', [field('v', 'text', 'Vorname'), { ...field('cv', 'file', 'Lebenslauf'), kind: 'file' }]))).toBe('accepted');
    expect(verificationOutcome(page('Fehler: Ungültiger Link'))).toBe('rejected');
    expect(verificationOutcome(page('This link has expired. Request a new one.'))).toBe('rejected');
    expect(verificationOutcome(page('Code', [field('c', 'text', 'Bestätigungscode')], ['Der Code ist falsch']))).toBe('rejected');
    expect(verificationOutcome(page('Bitte bestätigen Sie Ihre E-Mail-Adresse.'))).toBe('unconfirmed');
    expect(verificationOutcome(page('Willkommen'))).toBe('unconfirmed');
  });

});

describe('portal account store', () => {
  it('keeps only the encrypted password in Firestore and masks it on every read and write', async () => {
    const store = createMemoryFirestore();
    const mask = vi.fn();
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, mask, nowMs: () => 1000 });
    await accounts.save(HOST, { email: ALIAS, password: 'Secret123Aa7!' });
    expect(JSON.stringify(store.read(ACCOUNTS))).not.toContain('Secret123Aa7!');
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({ host: HOST, email: ALIAS, createdAt: 1000, verifiedAt: null });
    expect(await accounts.load(HOST)).toMatchObject({ email: ALIAS, password: 'Secret123Aa7!', createdAt: 1000 });
    expect(mask).toHaveBeenCalledWith('Secret123Aa7!');
    await accounts.mark(HOST, { verifiedAt: 2000 });
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({ verifiedAt: 2000, createdAt: 1000 });
    // A registration the portal never answered keeps its password and says so: the next run signs in with
    // it, and creates the account again only if that fails (portal.mjs).
    await accounts.mark(HOST, { status: 'unanswered' });
    expect(await accounts.load(HOST)).toMatchObject({ password: 'Secret123Aa7!', status: 'unanswered' });
    expect(await accounts.load('other.example')).toBeNull();
    // A dry run's password is typed and never stored: masked in the log all the same.
    accounts.mask('DryRunOnlyAa7!');
    expect(mask).toHaveBeenCalledWith('DryRunOnlyAa7!');
    expect(JSON.stringify(store.read(ACCOUNTS))).not.toContain('DryRunOnlyAa7!');
  });

  it('keeps a credential pending until the portal confirms the registration, and forgets a refused one', async () => {
    const store = createMemoryFirestore();
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => 1000 });
    await accounts.save(HOST, { email: ALIAS, password: 'Secret123Aa7!' });
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({ status: 'pending' });
    // Refused (validation error): no account exists, so the next run creates it again.
    await accounts.discard(HOST, 'registration_refused');
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({ status: 'discarded', passwordEnc: null, discardReason: 'registration_refused' });
    expect(await accounts.load(HOST)).toBeNull();
    await accounts.save(HOST, { email: ALIAS, password: 'Other123Aa7!' });
    await accounts.mark(HOST, { status: 'created' });
    expect(await accounts.load(HOST)).toMatchObject({ password: 'Other123Aa7!' });
  });

  it('records an existing account without retaining the generated password', async () => {
    const store = createMemoryFirestore();
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => 1234 });
    await accounts.save(HOST, { email: ALIAS, password: 'Synthetic-Only-42!' });

    await accounts.recordExistingUnknownPassword(HOST);

    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toEqual({
      host: HOST,
      email: null,
      passwordEnc: null,
      status: 'exists_unknown_password',
      at: 1234,
      createdAt: null,
      verifiedAt: null,
      lastSignInAt: null,
    });
    expect(JSON.stringify(store.read(ACCOUNTS))).not.toContain('Synthetic-Only-42!');
    expect(JSON.stringify(store.read(ACCOUNTS))).not.toContain(ALIAS);
    expect(await accounts.load(HOST)).toMatchObject({
      email: null,
      password: null,
      createdAt: 1234,
      status: 'exists_unknown_password',
    });
  });

  it('stages one alias password reset before the request and accepts only its encrypted exact-host reply', async () => {
    const store = createMemoryFirestore();
    let now = 2000;
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => now });
    await accounts.recordExistingUnknownPassword(HOST);

    const begun = await accounts.beginRecovery(HOST, { email: ALIAS, password: 'Reset-Synthetic-42!' });
    expect(begun).toMatchObject({ status: 'started', requestedAt: now, attempt: 1 });
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({
      status: 'recovering', email: ALIAS, verifiedAt: null, recoveryRequestedAt: now,
      recoveryRequestId: begun.requestId,
    });
    expect(JSON.stringify(store.read(ACCOUNTS))).not.toContain('Reset-Synthetic-42!');
    expect(await accounts.load(HOST)).toMatchObject({
      password: 'Reset-Synthetic-42!', status: 'recovering', recoveryApplicationCheckRequired: true,
    });
    await expect(accounts.beginRecovery(HOST, { email: ALIAS, password: 'Other-Synthetic-43!' }))
      .resolves.toMatchObject({ status: 'in_progress' });

    const inbox = store.db.collection('assisted_applications').doc(ORDER).collection('inbox');
    await inbox.doc('reset-wrong-tenant').set({
      receivedAt: now + 1, passwordResetHost: HOST, passwordResetRequestId: begun.requestId,
      passwordResetLinkEnc: encryptJson({ url: 'https://other.wd3.myworkdayjobs.com/reset?token=fake' }, KEY),
    });
    await inbox.doc('reset-wrong-request').set({
      receivedAt: now + 2, passwordResetHost: HOST, passwordResetRequestId: 'different-request',
      passwordResetLinkEnc: encryptJson({ url: `https://${HOST}/reset?token=wrong` }, KEY),
    });
    await inbox.doc('reset-valid').set({
      receivedAt: now + 3, passwordResetHost: HOST, passwordResetRequestId: begun.requestId,
      passwordResetLinkEnc: encryptJson({ url: `https://${HOST}/reset?token=synthetic` }, KEY),
    });
    await expect(accounts.waitForPasswordReset({ host: HOST, sinceMs: now, timeoutMs: 50 }))
      .resolves.toMatchObject({ url: `https://${HOST}/reset?token=synthetic`, messageId: 'reset-valid' });

    await expect(accounts.completeRecovery(HOST)).resolves.toBe(true);
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({
      status: 'pending', verifiedAt: null, recoveryApplicationCheckRequired: true,
    });
    expect(await accounts.load(HOST)).toMatchObject({
      password: 'Reset-Synthetic-42!', status: 'pending', recoveryApplicationCheckRequired: true,
    });
  });

  it('recovers with an encrypted temporary portal password when no reset link exists', async () => {
    const store = createMemoryFirestore();
    const now = 2500;
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => now });
    await accounts.save('recruitingapp-2800.umantis.com', { email: ALIAS, password: 'Old-Synthetic-1!' });

    const begun = await accounts.beginRecovery('recruitingapp-2800.umantis.com', { email: ALIAS, password: 'Staged-Synthetic-2!' });
    expect(begun).toMatchObject({ status: 'started', requestedAt: now });

    const inbox = store.db.collection('assisted_applications').doc(ORDER).collection('inbox');
    await inbox.doc('reset-temp-password').set({
      receivedAt: now + 5,
      passwordResetHost: 'recruitingapp-2800.umantis.com',
      passwordResetRequestId: begun.requestId,
      passwordResetLinkEnc: encryptJson({ temporaryPassword: 'Temp-Synthetic-99!' }, KEY),
    });

    await expect(accounts.waitForPasswordReset({ host: 'recruitingapp-2800.umantis.com', sinceMs: now, timeoutMs: 50 }))
      .resolves.toMatchObject({ temporaryPassword: 'Temp-Synthetic-99!', messageId: 'reset-temp-password' });
    await expect(accounts.completeRecovery('recruitingapp-2800.umantis.com', { password: 'Temp-Synthetic-99!' }))
      .resolves.toBe(true);
    expect(await accounts.load('recruitingapp-2800.umantis.com')).toMatchObject({
      password: 'Temp-Synthetic-99!',
      status: 'pending',
    });
  });

  it('does not spend a recovery attempt when the reset request was never clicked', async () => {
    const store = createMemoryFirestore();
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => 3000 });
    await accounts.recordExistingUnknownPassword(HOST);
    const begun = await accounts.beginRecovery(HOST, { email: ALIAS, password: 'Reset-Synthetic-44!' });
    await expect(accounts.abortRecovery(HOST, { requestSubmitted: false })).resolves.toBe(true);
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({
      status: 'exists_unknown_password', passwordEnc: null, recoveryRequestTimes: [], recoveryApplicationCheckRequired: false,
    });
    await expect(accounts.beginRecovery(HOST, { email: ALIAS, password: 'Reset-Synthetic-45!' }))
      .resolves.toMatchObject({ status: 'started', attempt: 1 });
    expect(begun.status).toBe('started');
  });

  it('waits for the verification message received after the account was created, on the portal’s site', async () => {
    const store = createMemoryFirestore({
      [ACCOUNTS]: { [hostKey(HOST)]: { host: HOST, passwordEnc: { v: 1 }, verifiedAt: null } },
      [`assisted_applications/${ORDER}/inbox/old`]: { receivedAt: 100, category: 'verification', verificationUrl: `https://${HOST}/old`, verificationCode: '' },
      [`assisted_applications/${ORDER}/inbox/phish`]: { receivedAt: 600, category: 'verification', verificationUrl: 'https://evil.example/verify', verificationCode: '' },
      [`assisted_applications/${ORDER}/inbox/ack`]: { receivedAt: 700, category: 'auto_acknowledgement', verificationUrl: '', verificationCode: '' },
    });
    let now = 500;
    const sleep = vi.fn(async (ms: number) => {
      now += ms;
      if (now >= 20_500) {
        await store.db.collection('assisted_applications').doc(ORDER).collection('inbox').doc('real')
          .set({ receivedAt: now, category: 'verification', portalVerificationHost: HOST, verificationUrl: `https://${HOST}/de-CH/Sunrise/activate/xyz`, verificationCode: '' });
      }
    });
    const mask = vi.fn();
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, mask, nowMs: () => now, sleep });
    const verification = await accounts.waitForVerification({ host: HOST, sinceMs: 500 });
    expect(verification).toMatchObject({ url: `https://${HOST}/de-CH/Sunrise/activate/xyz`, messageId: 'real' });
    expect(mask).toHaveBeenCalledWith(`https://${HOST}/de-CH/Sunrise/activate/xyz`);

    now = 0;
    const empty = portalAccountStore({ db: createMemoryFirestore().db, orderId: ORDER, key: KEY, nowMs: () => now, sleep: async (ms: number) => { now += ms; } });
    expect(await empty.waitForVerification({ host: HOST, sinceMs: 0, timeoutMs: 30_000 })).toBeNull();
  });

  it('migrates only a proven legacy URL for the same fresh pending account', async () => {
    const legacyPath = `assisted_applications/${ORDER}/inbox/legacy`;
    const account = { [hostKey(HOST)]: { host: HOST, passwordEnc: { v: 1 }, verifiedAt: null } };
    const waitFor = async (patch: Record<string, unknown>, orderId = ORDER, accounts = account) => {
      const store = createMemoryFirestore({
        [`assisted_applications/${orderId}/automation/accounts`]: accounts,
        [legacyPath.replace(ORDER, orderId)]: {
          receivedAt: 600,
          category: 'verification',
          host: HOST,
          verificationUrl: `https://${HOST}/verify/123`,
          verificationCode: '',
          schemaVersion: 1,
          tenant: orderId,
          ...patch,
        },
      });
      let now = 500;
      const portal = portalAccountStore({ db: store.db, orderId, key: KEY, nowMs: () => now, sleep: async (ms: number) => { now += ms; } });
      return portal.waitForVerification({ host: HOST, sinceMs: 500, timeoutMs: 10 });
    };

    await expect(waitFor({})).resolves.toMatchObject({ url: `https://${HOST}/verify/123`, messageId: 'legacy' });
    await expect(waitFor({ verificationUrl: 'https://evil.example/verify/123' })).resolves.toBeNull();
    await expect(waitFor({ host: `${HOST}.evil.example` })).resolves.toBeNull();
    await expect(waitFor({ receivedAt: 499 })).resolves.toBeNull();
    await expect(waitFor({ senderAuthenticated: false })).resolves.toBeNull();
    // A new marker, even a bad one, is authoritative and never falls back to
    // the old host field.
    await expect(waitFor({ portalVerificationHost: 'other.example' })).resolves.toBeNull();
    // Another tenant's host cannot claim this order's pending account.
    await expect(waitFor({ host: 'other.portal.example', verificationUrl: 'https://other.portal.example/verify' })).resolves.toBeNull();
    // A verified or missing current target prevents any in-memory migration.
    await expect(waitFor({}, ORDER, { [hostKey(HOST)]: { host: HOST, passwordEnc: { v: 1 }, verifiedAt: 700 } })).resolves.toBeNull();
    await expect(waitFor({}, ORDER, { [hostKey(HOST)]: { host: 'lookalike.example', passwordEnc: { v: 1 }, verifiedAt: null } })).resolves.toBeNull();
    await expect(waitFor({}, ORDER, { [hostKey(HOST)]: { host: HOST, passwordEnc: { v: 1 }, createdAt: 700, verifiedAt: null } })).resolves.toBeNull();

    const crossOrder = createMemoryFirestore({
      [`assisted_applications/${ORDER}/automation/accounts`]: account,
      [`assisted_applications/other-order/inbox/legacy`]: {
        receivedAt: 600, category: 'verification', host: HOST, verificationUrl: `https://${HOST}/verify/123`, verificationCode: '',
      },
    });
    let now = 500;
    const currentOrder = portalAccountStore({ db: crossOrder.db, orderId: ORDER, key: KEY, nowMs: () => now, sleep: async (ms: number) => { now += ms; } });
    await expect(currentOrder.waitForVerification({ host: HOST, sinceMs: 500, timeoutMs: 10 })).resolves.toBeNull();
  });

  it('requires one exact pending account record across canonical and legacy keys', async () => {
    const markerPath = `assisted_applications/${ORDER}/inbox/marker`;
    const marker = {
      receivedAt: 600,
      category: 'verification',
      portalVerificationHost: HOST,
      verificationUrl: `https://${HOST}/verify/marker`,
      verificationCode: '',
    };
    const waitFor = async (accounts: Record<string, unknown>) => {
      const store = createMemoryFirestore({ [ACCOUNTS]: accounts, [markerPath]: marker });
      let now = 500;
      const portal = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => now, sleep: async (ms: number) => { now += ms; } });
      return portal.waitForVerification({ host: HOST, sinceMs: 500, timeoutMs: 10 });
    };
    const pending = { host: HOST, passwordEnc: { v: 1 }, verifiedAt: null };

    await expect(waitFor({ portal: pending })).resolves.toMatchObject({ url: `https://${HOST}/verify/marker`, messageId: 'marker' });
    await expect(waitFor({ portal: { ...pending, host: 'other.example' } })).resolves.toBeNull();
    await expect(waitFor({ portal: { ...pending, verifiedAt: 700 } })).resolves.toBeNull();
    await expect(waitFor({ portal: { ...pending, passwordEnc: null } })).resolves.toBeNull();
    await expect(waitFor({ portal: pending, [hostKey(HOST)]: { ...pending } })).resolves.toBeNull();
  });

  it('excludes verification messages that existed before a resend, even when their receipt timestamp is delayed', async () => {
    const store = createMemoryFirestore({
      [ACCOUNTS]: { [hostKey(HOST)]: { host: HOST, passwordEnc: { v: 1 }, verifiedAt: null } },
      [`assisted_applications/${ORDER}/inbox/old`]: { receivedAt: 1000, category: 'verification', verificationUrl: '', verificationCode: '111111' },
    });
    let now = 5000;
    const accounts = portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => now, sleep: async () => {} });
    const beforeResend = await accounts.verificationMessageIds();
    expect(beforeResend).toEqual(['old']);
    await store.db.collection('assisted_applications').doc(ORDER).collection('inbox').doc('old')
      .set({ receivedAt: 6000 }, { merge: true });
    await store.db.collection('assisted_applications').doc(ORDER).collection('inbox').doc('new')
      .set({ receivedAt: 7000, category: 'verification', portalVerificationHost: HOST, verificationUrl: '', verificationCode: '222222' });
    now = 7000;
    expect(await accounts.waitForVerification({ host: HOST, sinceMs: 5000, excludeMessageIds: beforeResend })).toMatchObject({ messageId: 'new', code: '222222' });
  });
});

describe('owner queue: portal accounts', () => {
  it('lists the accounts without their password and reveals one on request, recording who looked', async () => {
    const store = createMemoryFirestore({ [`assisted_applications/${ORDER}`]: { status: 'in_progress' } });
    await portalAccountStore({ db: store.db, orderId: ORDER, key: KEY, nowMs: () => 1000 }).save(HOST, { email: ALIAS, password: 'Secret123Aa7!' });

    const view = await loadAutomationForAdmin(store.db, ORDER);
    expect(view?.accounts).toEqual([{ host: HOST, email: ALIAS, createdAt: 1000, verifiedAt: null, lastSignInAt: null, revealedAt: null }]);
    expect(JSON.stringify(view)).not.toContain('passwordEnc');

    const deps = { runEffect: vi.fn(), nowMs: 5000, runKey: async () => RAW_KEY };
    const body = await handleAutomationAdminAction(store.db, { action: 'automationRevealAccount', orderId: ORDER, host: HOST }, 'owner@example.com', deps);
    expect(body).toEqual({ ok: true, host: HOST, email: ALIAS, password: 'Secret123Aa7!' });
    expect(store.read(ACCOUNTS)?.[hostKey(HOST)]).toMatchObject({ revealedAt: 5000, revealedBy: 'owner@example.com' });

    await expect(handleAutomationAdminAction(store.db, { action: 'automationRevealAccount', orderId: ORDER, host: 'other.example' }, 'owner@example.com', deps))
      .rejects.toMatchObject({ code: 'no_account', status: 404 });
    await expect(handleAutomationAdminAction(store.db, { action: 'automationRevealAccount', orderId: ORDER, host: HOST }, 'owner@example.com', { ...deps, runKey: async () => '' }))
      .rejects.toMatchObject({ code: 'run_key_missing' });
  });
});

describe('owner queue: account of an order completed with the fill extension', () => {
  const SF = 'career5.successfactors.eu';
  const seed = () => createMemoryFirestore({
    [`assisted_applications/${ORDER}`]: { status: 'in_progress', candidateAlias: { address: ALIAS } },
    [`assisted_applications/${ORDER}/automation/flow`]: { state: 'owner_takeover', round: 1 },
  });
  const deps = { runEffect: vi.fn(), nowMs: 5000, runKey: async () => RAW_KEY };
  const call = (store: ReturnType<typeof seed>, action: string, extra: Record<string, unknown> = {}, nowMs = 5000) =>
    handleAutomationAdminAction(store.db, { action, orderId: ORDER, host: SF, ...extra }, 'owner@example.com', { ...deps, nowMs });

  it('stores a pending account on the alias before the form is typed, and returns the same one again', async () => {
    const store = seed();
    const first = await call(store, 'automationPortalAccount');
    expect(first).toMatchObject({ ok: true, host: SF, email: ALIAS, status: 'pending', created: true, createdAt: 5000, verifiedAt: null });
    expect(first.password).toHaveLength(16);
    const stored = store.read(ACCOUNTS)?.[hostKey(SF)];
    expect(stored).toMatchObject({ host: SF, email: ALIAS, status: 'pending', createdAt: 5000, verifiedAt: null });
    expect(JSON.stringify(stored)).not.toContain(first.password);
    const again = await call(store, 'automationPortalAccount', {}, 9000);
    expect(again).toMatchObject({ created: false, password: first.password, createdAt: 5000 });
  });

  it('refuses a bad host, a missing alias, an unknown-password account, and an order the robot still owns', async () => {
    const store = seed();
    await expect(call(store, 'automationPortalAccount', { host: 'https://x/y' })).rejects.toMatchObject({ code: 'invalid_host' });
    await store.db.collection('assisted_applications').doc(ORDER).set({ status: 'in_progress' });
    await expect(call(store, 'automationPortalAccount')).rejects.toMatchObject({ code: 'no_alias' });
    await store.db.collection('assisted_applications').doc(ORDER).set({ candidateAlias: { address: ALIAS } });
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ [hostKey(SF)]: { host: SF, email: null, passwordEnc: null, status: 'exists_unknown_password' } });
    await expect(call(store, 'automationPortalAccount')).rejects.toMatchObject({ code: 'account_exists_unknown_password', status: 409 });
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({ state: 'submitting', round: 1 });
    await expect(call(store, 'automationPortalAccount')).rejects.toMatchObject({ code: 'not_taken_over', status: 409 });
  });

  it('hands over the newest link or code bound to this account, then marks it verified', async () => {
    const store = seed();
    await call(store, 'automationPortalAccount');
    const inbox = store.db.collection('assisted_applications').doc(ORDER).collection('inbox');
    expect(await call(store, 'automationAccountVerification')).toMatchObject({ known: true, verified: false, url: '', code: '' });
    await inbox.doc('old').set({ category: 'verification', portalVerificationHost: SF, verificationCode: '111111', receivedAt: 4000 });
    await inbox.doc('other').set({ category: 'verification', portalVerificationHost: 'else.example.com', verificationCode: '222222', receivedAt: 6000 });
    await inbox.doc('plain').set({ category: 'verification', portalVerificationHost: SF, verificationUrl: `http://${SF}/v?t=1`, receivedAt: 6500 });
    expect(await call(store, 'automationAccountVerification')).toMatchObject({ url: '', code: '' });
    await inbox.doc('code').set({ category: 'verification', portalVerificationHost: SF, verificationCode: '482913', receivedAt: 7000 });
    expect(await call(store, 'automationAccountVerification')).toMatchObject({ code: '482913', messageId: 'code', receivedAt: 7000 });
    await inbox.doc('link').set({ category: 'verification', portalVerificationHost: SF, verificationUrl: `https://${SF}/verify?t=9`, receivedAt: 8000 });
    expect(await call(store, 'automationAccountVerification')).toMatchObject({ url: `https://${SF}/verify?t=9`, messageId: 'link' });
    expect(await call(store, 'automationPortalAccountVerified', {}, 9000)).toEqual({ ok: true, verifiedAt: 9000 });
    expect(store.read(ACCOUNTS)?.[hostKey(SF)]).toMatchObject({ status: 'created', verifiedAt: 9000 });
    expect(await call(store, 'automationAccountVerification')).toMatchObject({ known: true, verified: true });
    expect(await call(store, 'automationPortalAccountVerified', {}, 9500)).toEqual({ ok: true, verifiedAt: 9000 });
    await expect(call(store, 'automationPortalAccountVerified', { host: 'none.example.com' })).rejects.toMatchObject({ code: 'no_account', status: 404 });
  });
});
