import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';

const extension = resolve(fileURLToPath(new URL('..', import.meta.url)), 'scripts/assisted-application/extension');
const source = (file: string) => readFileSync(resolve(extension, file), 'utf8');
const applyControlSource = source('apply-control.js');
const fillerSource = source('filler.js');
const contentSource = source('content.js');
const backgroundSource = source('background.js');
const bridgeSource = source('bridge.js');

const ALIAS = 'mario.rossi.ab12@candidature.frontaliereticino.ch';

function load(html: string, url: string) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url, runScripts: 'outside-only' });
  const { window } = dom;
  (window as any).Element.prototype.scrollIntoView = () => {};
  window.eval(applyControlSource);
  window.eval(fillerSource);
  const F = (window as any).CompilaCandidatura;
  F.config.waitMs = 200;
  F.config.stepMs = 5;
  return { window, document: window.document, F };
}

/** The content script on a page, with the queue answering the account requests as the owner's panel would. */
async function runContent(html: string, entry: Record<string, any>, answers: Record<string, any> = {}, url = 'https://career5.successfactors.eu/portalcareer?company=hirslanden', hook: (window: any) => void = () => {}) {
  const { window, document } = load(html, url);
  hook(window);
  const messages: Array<Record<string, any>> = [];
  (window as any).setInterval = () => 1;
  (window as any).clearInterval = () => {};
  (window as any).chrome = { runtime: { sendMessage: async (message: Record<string, any>) => {
    messages.push(message);
    if (message.type === 'get-kit') return { entry };
    if (message.type === 'queue-request') return answers[message.action] ?? { ok: false, error: 'not_mocked' };
    return { ok: true };
  } } };
  window.eval(contentSource);
  await new Promise((done) => setTimeout(done, 1200));
  return { messages, window, document };
}

const kit = { orderId: 'hirslanden', identity: { email: ALIAS, firstName: 'Mario', lastName: 'Rossi', fullName: 'Mario Rossi' }, answers: [], profile: {}, job: { title: 'Infermiere', company: 'Hirslanden AG' } };
const entry = (extra: Record<string, any> = {}) => ({ kit, state: 'filling', sawForm: false, sawFinal: false, ...extra });
const account = { host: 'career5.successfactors.eu', email: ALIAS, password: 'Zq81xKd2LmPa9Aa7!', status: 'pending', created: true, createdAt: 1, verifiedAt: null };

const registration = `<form id="signup">
  <label for="mail">E-Mail-Adresse *</label><input id="mail" type="email" required>
  <label for="pw1">Passwort *</label><input id="pw1" type="password" required>
  <label for="pw2">Passwort bestätigen *</label><input id="pw2" type="password" required>
  <div class="g-recaptcha" data-sitekey="k"></div>
  <button type="submit" id="go">Konto erstellen</button>
</form>`;

describe('fill extension: portal account pages (SuccessFactors, Hirslanden)', () => {
  it('recognizes a registration, a sign-in, a one-time-code page, and not an application form with an upload', () => {
    const create = load(registration, 'https://career5.successfactors.eu/x');
    expect(create.F.accountPage(create.document)).toMatchObject({ kind: 'create', captcha: true });
    const signIn = load('<form><label for="u">Email</label><input id="u" type="email"><label for="p">Password</label><input id="p" type="password"><button type="submit">Sign in</button></form>', 'https://career5.successfactors.eu/x');
    expect(signIn.F.accountPage(signIn.document)).toMatchObject({ kind: 'sign_in', captcha: false });
    const otp = load('<p>Verify your email address</p><form><label for="c">Code</label><input id="c"><button type="submit">Verify</button><button type="button">Resend code</button></form>', 'https://career5.successfactors.eu/x');
    const otpPage = otp.F.accountPage(otp.document);
    expect(otpPage).toMatchObject({ kind: 'code' });
    expect(otp.F.textOf(otpPage.submit)).toBe('Verify');
    const application = load('<form><input type="email"><input type="password"><input type="file"><button>Weiter</button></form>', 'https://career5.successfactors.eu/x');
    expect(application.F.accountPage(application.document)).toBeNull();
    const postal = load('<form><label for="z">Postal code</label><input id="z"><button>Continue</button></form>', 'https://career5.successfactors.eu/x');
    expect(postal.F.accountPage(postal.document)).toBeNull();
    for (const item of [create, signIn, otp, application, postal]) item.window.close();
  });

  it('types the alias and the stored password on the registration page, highlights the button, never presses it', async () => {
    const { messages, window, document } = await (async () => {
      const result = await runContent(registration, entry(), { automationPortalAccount: { ok: true, data: account } });
      return result;
    })();
    expect(messages).toContainEqual(expect.objectContaining({ type: 'queue-request', action: 'automationPortalAccount', host: 'career5.successfactors.eu' }));
    expect((document.getElementById('mail') as HTMLInputElement).value).toBe(ALIAS);
    expect((document.getElementById('pw1') as HTMLInputElement).value).toBe(account.password);
    expect((document.getElementById('pw2') as HTMLInputElement).value).toBe(account.password);
    expect((document.getElementById('go') as HTMLElement).style.outline).toContain('solid');
    // The password never travels back: nothing the content script sent contains it.
    expect(JSON.stringify(messages)).not.toContain(account.password);
    window.close();
  });

  it('explains instead of typing when an account with an unknown password already exists', async () => {
    const { messages, document, window } = await runContent(registration, entry(), { automationPortalAccount: { ok: false, error: 'account_exists_unknown_password' } });
    expect((document.getElementById('pw1') as HTMLInputElement).value).toBe('');
    expect(messages).toContainEqual(expect.objectContaining({ type: 'status', status: 'needs', detail: 'account del portale' }));
    window.close();
  });

  it('types the one-time code the alias received and presses the portal’s own confirm button', async () => {
    let clicked = 0;
    const html = '<p>Verify your email address</p><form><label for="c">Code</label><input id="c"><button type="submit" id="ok">Verify</button><button type="button" id="again">Resend code</button></form>';
    let resent = 0;
    const { messages, document, window } = await runContent(html, entry(), { automationAccountVerification: { ok: true, data: { known: true, verified: false, url: '', code: '482913', messageId: 'm1', receivedAt: 5 } } },
      undefined, (win) => {
        win.document.getElementById('ok').addEventListener('click', (event: Event) => { clicked += 1; event.preventDefault(); });
        win.document.getElementById('again').addEventListener('click', () => { resent += 1; });
      });
    expect((document.getElementById('c') as HTMLInputElement).value).toBe('482913');
    expect(messages).toContainEqual(expect.objectContaining({ type: 'mark', accountStep: 'code_typed', accountHost: 'career5.successfactors.eu' }));
    expect(clicked).toBe(1);
    expect(resent).toBe(0);
    window.close();
  });

  it('opens the verification link the alias received, after pressing «create account»', async () => {
    const html = '<main><h1>Check your email</h1><p>Please verify your email address to continue.</p></main>';
    const { messages, window } = await runContent(html, entry({ accountStep: 'created', accountHost: 'career5.successfactors.eu' }), {
      automationAccountVerification: { ok: true, data: { known: true, verified: false, url: 'https://career5.successfactors.eu/verify?t=1', code: '', messageId: 'm2', receivedAt: 5 } },
    });
    expect(messages).toContainEqual(expect.objectContaining({ type: 'open-verification', orderId: 'hirslanden', url: 'https://career5.successfactors.eu/verify?t=1', accountHost: 'career5.successfactors.eu' }));
    expect(messages).not.toContainEqual(expect.objectContaining({ type: 'status', status: 'verify-email' }));
    window.close();
  });

  it('keeps the robot’s own verification path (JOIN) when the order has no pending account on that host', async () => {
    const html = '<main><h1>Completare la domanda</h1><p>Verificare l’indirizzo e-mail</p></main>';
    const { messages, window } = await runContent(html, entry(), { automationAccountVerification: { ok: true, data: { known: false, verified: false, url: '', code: '' } } });
    expect(messages).toContainEqual(expect.objectContaining({ type: 'status', status: 'verify-email' }));
    window.close();
    const verifiedByRobot = await runContent(html, entry(), { automationAccountVerification: { ok: true, data: { known: true, verified: true, url: '', code: '' } } });
    expect(verifiedByRobot.messages).toContainEqual(expect.objectContaining({ type: 'status', status: 'verify-email' }));
    verifiedByRobot.window.close();
  });

  it('marks the account verified on the page the link led to, once', async () => {
    const { messages, window } = await runContent('<main><h1>Benvenuto</h1></main>', entry({ accountStep: 'link_opened', accountHost: 'career5.successfactors.eu', verification: true }), {
      automationPortalAccountVerified: { ok: true, data: { ok: true, verifiedAt: 9 } },
    }, 'https://career5.successfactors.eu/activated');
    expect(messages.filter((message) => message.action === 'automationPortalAccountVerified')).toHaveLength(1);
    expect(messages).toContainEqual(expect.objectContaining({ type: 'mark', accountStep: 'done' }));
    window.close();
  });
});

describe('fill extension: account requests cross only through the three allowed actions', () => {
  it('the service worker relays only the account actions, for the portal the page is on', () => {
    expect(backgroundSource).toContain("const QUEUE_ACTIONS = new Set(['automationPortalAccount', 'automationAccountVerification', 'automationPortalAccountVerified'])");
    expect(backgroundSource).toContain("return { ok: false, error: 'action_not_allowed' }");
    expect(backgroundSource).toContain("error: 'host_mismatch'");
  });

  it('the bridge answers a queue request only from this page with the request id', async () => {
    const { window } = load('<main>Coda</main>', 'https://frontaliereticino.ch/gestione-contenuti-xk9mp2q/');
    let listener: ((message: any, sender: any, respond: (value: any) => void) => boolean | void) | undefined;
    (window as any).chrome = { runtime: { getManifest: () => ({ version: '1.4.0' }), onMessage: { addListener: (handler: typeof listener) => { listener = handler; } } } };
    window.eval(bridgeSource);
    const posted: any[] = [];
    window.addEventListener('message', (event: any) => posted.push(event.data));
    const answer = new Promise((done) => {
      expect(listener!({ type: 'queue-request', orderId: 'o1', requestId: 'r1', action: 'automationPortalAccount', params: { host: 'a.b.ch' } }, {}, done)).toBe(true);
    });
    await new Promise((done) => setTimeout(done, 20));
    expect(posted).toContainEqual(expect.objectContaining({ source: 'compila-candidatura', type: 'queue-request', requestId: 'r1', action: 'automationPortalAccount' }));
    const wrong = new window.MessageEvent('message', { data: { source: 'frontaliere-queue', type: 'queue-response', orderId: 'o1', requestId: 'other', ok: true, data: {} }, origin: window.location.origin });
    Object.defineProperty(wrong, 'source', { value: window });
    window.dispatchEvent(wrong);
    const right = new window.MessageEvent('message', { data: { source: 'frontaliere-queue', type: 'queue-response', orderId: 'o1', requestId: 'r1', ok: true, data: { email: 'x' } }, origin: window.location.origin });
    Object.defineProperty(right, 'source', { value: window });
    window.dispatchEvent(right);
    await expect(answer).resolves.toEqual({ ok: true, data: { email: 'x' } });
    window.close();
  });
});
