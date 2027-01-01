import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { CONFIRM_RE, NEXT_RE, REFUSED_RE, SUBMIT_RE } from '../scripts/assisted-application/lib/portal/fill.mjs';
import { APPLY_LATER_RE, APPLY_RE, COOKIE_CUSTOMIZE_RE, COOKIE_MANAGE_CONSENT_RE, COOKIE_REJECT_RE, startsApplication } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { NOT_ADVANCE_RE } from '../scripts/assisted-application/lib/portal/agent.mjs';
// Static import on purpose: it puts fields.mjs, optional-autofill.mjs and applicationConsent.js
// in this test's import graph, so the related-tests selector runs the drift check below
// when one of them changes (it was skipped when only a subprocess named the generator).
import { RUNNER_FIELDS_PATH } from '../scripts/assisted-application/extension/build-runner-fields.mjs';

const extension = resolve(fileURLToPath(new URL('..', import.meta.url)), 'scripts/assisted-application/extension');
const applyControlSource = readFileSync(resolve(extension, 'apply-control.js'), 'utf8');
const fillerSource = readFileSync(resolve(extension, 'filler.js'), 'utf8');
const runnerFieldsSource = readFileSync(resolve(extension, 'runner-fields.js'), 'utf8');
const contentSource = readFileSync(resolve(extension, 'content.js'), 'utf8');
const bridgeSource = readFileSync(resolve(extension, 'bridge.js'), 'utf8');

/** The page engine loaded into a page, as the extension injects it. */
function page(html: string, url = 'https://join.com/companies/acme/1/apply/step') {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url, runScripts: 'outside-only' });
  dom.window.eval(applyControlSource);
  dom.window.eval(fillerSource);
  const F = (dom.window as any).CompilaCandidatura;
  F.config.waitMs = 200;
  F.config.stepMs = 5;
  return { window: dom.window, document: dom.window.document, F };
}

function nativeFieldReading(window: JSDOM['window']) {
  // JSDOM has no layout; expose the visible, simple-ID controls in these
  // fixtures to the same native field reader the real extension loads.
  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', { value: () => ({ width: 100, height: 24 }) });
  Object.defineProperty(window, 'CSS', { value: { escape: (value: string) => value } });
  window.eval(runnerFieldsSource);
}

async function runContent(html: string, entry: Record<string, any>, options: { retryAfterFailure?: boolean; onMessage?: (message: Record<string, any>) => Promise<any> } = {}) {
  const { window } = page(html, 'https://careers.example.ch/annunci-lavoro/send-cv-thank-you');
  const messages: Array<Record<string, any>> = [];
  let intervalCallback = () => {};
  let fakeNow = Date.now();
  (window as any).Date.now = () => fakeNow;
  (window as any).setInterval = (callback: () => void) => { intervalCallback = callback; return 1; };
  (window as any).clearInterval = () => {};
  (window as any).chrome = { runtime: { sendMessage: async (message: Record<string, any>) => {
    messages.push(message);
    return message.type === 'get-kit' ? { entry } : await options.onMessage?.(message) || { ok: true };
  } } };
  window.eval(contentSource);
  await new Promise((resolve) => setTimeout(resolve, 800));
  if (options.retryAfterFailure) {
    fakeNow += 11_000;
    intervalCallback();
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  window.close();
  return messages;
}

// The trial order's kit (JOIN, giro di prova 2026-10-01): the runner's own answers, worded as JOIN asks.
const kit = {
  orderId: 'trial',
  identity: { firstName: 'Luigi', lastName: 'Prova', fullName: 'Luigi Prova', email: 'alias@example.test', phone: '+39 333 1234567', location: 'Como, Italia', address: { street: '', postalCode: '', city: 'Como', country: 'Italia' } },
  profile: { dateOfBirth: '' },
  answers: [
    { question: 'Email', answer: 'alias@example.test', source: 'identity' },
    { question: 'Carica il tuo CV · Carica file', answer: '[CV]', source: 'documents' },
    { question: 'Nome *', answer: 'Luigi', source: 'identity' },
    { question: 'Cognome *', answer: 'Prova', source: 'identity' },
    { question: 'Qual è il suo stato di autorizzazione al lavoro per Svizzera?', answer: 'Posso lavorare qui, ma solo per un periodo limitato — Il mio permesso mi consente di lavorare per qualsiasi datore di lavoro, ma solo fino alla scadenza.', source: 'profile' },
    { question: 'Quando può iniziare?', answer: 'Oltre 3 mesi', source: 'answers' },
    { question: 'Quando sei nato?', answer: '1986-09-12', source: 'answers' },
    { question: 'Che sesso sei?', answer: 'N/A', source: 'rule' },
  ],
  texts: { coverLetter: 'Gentili signori' },
  documents: {},
};
const run = (F: any, document: Document) => F.fillPage(document, kit, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });

// Owner rule of 2027-01-01: a file the field did not take is named to the person who fills the form.
it('says how many files of a document are left to attach by hand', async () => {
  const names = ['Diploma_1.pdf', 'Diploma_2.pdf', 'Diploma_3.pdf'];
  const documents = { extra: [{ slot: 'extra_1', label: 'Diplomi', kind: 'diploma', keywords: ['diplomi'], files: names.map((fileName) => ({ url: 'u', fileName })) }] };
  const fill = async (multiple: boolean, downloaded = names) => {
    const { window, document, F } = page(`<form><label for="docs">Diplomi *</label><input id="docs" type="file" required ${multiple ? 'multiple' : ''}></form>`);
    // jsdom has no DataTransfer, and its inputs take only a real FileList: a minimal stand-in for Chrome's.
    (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; };
    Object.defineProperty(document.getElementById('docs'), 'files', { value: null, writable: true });
    const files = downloaded.map((name) => new (window as any).File(['x'], name, { type: 'application/pdf' }));
    const result = await F.fillPage(document, { ...kit, documents }, { getFile: async () => files[0], getFiles: async () => files, attempts: new WeakMap(), uploaded: new Set() });
    window.close();
    return result;
  };
  // Not a missing answer: the form can go on, with the files named until the send.
  expect(await fill(false)).toMatchObject({ missing: [], filesLeft: [expect.stringMatching(/^Diplomi.*: altri 2 file da allegare a mano$/)] });
  expect((await fill(true, names.slice(0, 2))).filesLeft).toEqual([expect.stringMatching(/un altro file da allegare a mano$/)]);
  expect((await fill(true)).filesLeft).toEqual([]);
});

it('keeps styled upload inputs but excludes controls under collapsed future steps', () => {
  const { window, document, F } = page(`<form>
    <label for="active-answer">Current question *</label><input id="active-answer" required>
    <label for="active-cv">Upload CV</label><input id="active-cv" type="file" style="display:none" required>
    <section style="visibility:collapse">
      <label for="future-answer">Later question *</label><input id="future-answer" required>
      <label for="future-cv">Later CV *</label><input id="future-cv" type="file" required>
    </section>
  </form>`);
  nativeFieldReading(window);
  expect(F.collect(document).map((entry: any) => entry.element.id)).toEqual(['active-answer', 'active-cv']);
  window.close();
});

it('keeps the recognized Fincons upload mode but excludes CSS-hidden future-step files', () => {
  const { window, document, F } = page(`<form>
    <section style="display:none"><label for="future-cv">Later CV *</label><input id="future-cv" type="file" required></section>
    <div class="form-group">
      <label for="resumator-resume-value">Resume *</label>
      <div id="resumator-resume-options"><a id="resumator-choose-upload" href="#">Attach resume</a></div>
      <div id="resumator-resume-upload-wrapper" style="display:none"><input id="resumator-resume-value" type="file"></div>
    </div>
  </form>`, 'https://fincons.applytojob.com/apply/example');
  expect(F.collect(document).map((entry: any) => entry.element.id)).toEqual(['resumator-resume-value']);
  window.close();
});

// JOIN's markup, as saved from the trial posting (classes and icons left out).
const continueButtons = '<button type="button"><span>Indietro</span></button><button type="button" disabled=""><span>Continua</span></button>';
const ariaChoices = (question: string, options: string[]) => `<form><h2>${question}</h2><div>${options
  .map((option, index) => `<div><div role="radio" aria-checked="false" tabindex="0"><div><p>${String.fromCharCode(97 + index)}</p></div><p>${option}</p></div></div>`).join('')}</div>${continueButtons}</form>`;

describe('fill extension: scoped saved geography answers', () => {
  const personal = { section: 'Personal information', owners: [], unknown: false };
  const employer = { section: 'Personal information', owners: ['Employer'], unknown: false };
  function addressPage(scope: string, addressContext: unknown, label = 'City', autocomplete = 'address-level2') {
    const result = page(`<form><h2>Personal information</h2><fieldset aria-label="${scope}"><label for="city">${label}</label><input id="city" data-aa-id="a1" autocomplete="${autocomplete}" required></fieldset></form>`);
    Object.defineProperty(result.window.HTMLElement.prototype, 'getBoundingClientRect', { value: () => ({ width: 100, height: 24 }) });
    // Consumer contract: the production source/bundle producer is tested
    // separately. This fixture supplies a native read with an explicit owner.
    (result.window as any).CompilaRunnerFields = () => ({ fields: [{ id: 'a1', label, context: label, section: 'Personal information', autocomplete, addressContext }] });
    return result;
  }

  it.each([
    { section: '', owners: [], unknown: false },
    { section: ' ', owners: [' '], unknown: false },
  ])('keeps a saved geographic statement with no named native owner technical', async (addressContext) => {
    const { window, document, F } = page('<form><label for="city">City</label><input id="city" data-aa-id="f1" autocomplete="address-level2"></form>');
    (window as any).CompilaRunnerFields = () => ({ fields: [{ id: 'f1', label: 'City', context: 'City', section: '', autocomplete: 'address-level2', addressContext }] });
    const result = await F.fillPage(document, { ...kit, answers: [{ question: 'City', answer: 'Lugano', source: 'answers', current: true, context: 'City', section: '', autocomplete: 'address-level2', addressContext }] }, { getFile: async () => null, attempts: new WeakMap() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    expect(result.filled).toEqual([]);
    expect(result.missing).toHaveLength(1);
    expect(result.missing[0].reason).toBe('native_contract_unavailable');
    window.close();
  });

  it.each(['identity', 'profile', 'answers'])('does not use an unbound saved %s city for the employer', async (source) => {
    const { window, document, F } = addressPage('Employer', employer);
    await F.fillPage(document, { ...kit, answers: [{ question: 'City', answer: 'Como', source }] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    window.close();
  });

  it.each(['Via', 'Wohnort', 'Località', 'Postleitzahl', 'Place of birth', 'Birthplace', 'Luogo di nascita', 'Geburtsort', 'Lieu de naissance', 'Nato a', 'Ort der Geburt'])('does not reuse unbound identity, profile or user geography for %s', async (label) => {
    const { window, document, F } = addressPage('Employer', employer, label);
    document.getElementById('city')?.removeAttribute('autocomplete');
    for (const source of ['identity', 'profile', 'answers']) {
      await F.fillPage(document, { ...kit, answers: [{ question: label, answer: 'Como', source }] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
      expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    }
    window.close();
  });

  it('requires a matching valid owner and preserves the same-owner user statement', async () => {
    const { window, document, F } = addressPage('Employer', employer);
    const entry = F.collect(document)[0];
    const statement = { question: 'City', answer: 'Lugano', source: 'answers', context: 'City', section: 'Personal information', autocomplete: 'address-level2', addressContext: employer };
    expect(F.answerFor(entry, { ...kit, answers: [{ ...statement, addressContext: personal }] })).toBeNull();
    expect(F.answerFor(entry, { ...kit, answers: [{ ...statement, source: 'identity' }] })).toBeNull();
    expect(F.answerFor(entry, { ...kit, answers: [{ ...statement, addressContext: { ...employer, unknown: true } }] })).toBeNull();
    expect(F.answerFor(entry, { ...kit, answers: [statement, { ...statement, answer: 'Zurich' }] })).toBeNull();
    await F.fillPage(document, { ...kit, answers: [statement] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('Lugano');
    window.close();
  });

  it.each(['Where would you like to work (City)?', 'In quale città vorresti lavorare?', 'In welcher Stadt möchten Sie arbeiten?', 'Dans quelle ville souhaitez-vous travailler?', 'Which country would you relocate to?'])('keeps residence separate from the candidate preference %s', async (label) => {
    const autocomplete = /country/.test(label) ? 'country-name' : 'address-level2';
    const answer = autocomplete === 'country-name' ? 'France' : 'Lugano';
    const { window, document, F } = addressPage('Personal information', personal, label, autocomplete);
    await F.fillPage(document, { ...kit, answers: [] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    await F.fillPage(document, { ...kit, answers: [{ question: label, answer, source: 'answers', current: true, context: label, section: 'Personal information', autocomplete, addressContext: personal }] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe(answer);
    window.close();
  });

  it.each([['Town', 'Como'], ['Straße', 'Via Roma 1']])('uses the positive %s role before a weak birth-date alias', async (label, expected) => {
    const { window, document, F } = addressPage('Personal information', personal, label, '');
    document.getElementById('city')?.setAttribute('placeholder', 'Date of birth');
    await F.fillPage(document, { ...kit, profile: { dateOfBirth: '1990-01-02' }, identity: { ...kit.identity, address: { ...kit.identity.address, street: 'Via Roma 1' } }, answers: [] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe(expected);
    window.close();
  });

  it('does not turn an unknown geographic preference into a weak birth-date alias', async () => {
    const { window, document, F } = addressPage('Personal information', personal, 'In welcher Stadt möchten Sie arbeiten?', '');
    document.getElementById('city')?.setAttribute('placeholder', 'Date of birth');
    await F.fillPage(document, { ...kit, profile: { dateOfBirth: '1990-01-02' }, answers: [] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    window.close();
  });

  it.each([['Email address', 'text'], ['Email address', 'email'], ['Adresse e-mail', 'text'], ['Adresse e-mail', 'email']])('keeps %s/%s as contact identity rather than postal provenance', async (label, type) => {
    const { window, document, F } = addressPage('Personal information', personal, label, 'email');
    document.getElementById('city')?.setAttribute('type', type);
    await F.fillPage(document, { ...kit, answers: [] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe(kit.identity.email);
    window.close();
  });

  it.each(['<section aria-label="Work preferences">', '<section><h3>Work preferences</h3>', '<section aria-label="Additional questions">'])('does not inherit residence across a closer unknown purpose', async open => {
    const { window, document, F } = page(`<form><section aria-label="Personal details">${open}<label for="city">City</label><input id="city" name="city"></section></section></form>`);
    nativeFieldReading(window);
    await F.fillPage(document, { ...kit, answers: [] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    window.close();
  });

  it.each([['', 'it'], ['<fieldset><legend>Telephone</legend>', 'ch']])('distinguishes a named phone prefix scope from a generic personal country', async (phoneScope, expected) => {
    const { window, document, F } = page(`<form><fieldset><legend>Personal information</legend>${phoneScope}<label for="phone">Phone</label><input id="phone" type="tel"><label for="country">Country</label><select id="country"><option value="">Select</option><option value="it">Italy</option><option value="ch">Switzerland</option></select>${phoneScope ? '</fieldset>' : ''}</fieldset></form>`);
    nativeFieldReading(window);
    await F.fillPage(document, { ...kit, identity: { ...kit.identity, phone: '+41 79 1234567' }, answers: [], language: 'en' }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('country') as HTMLSelectElement).value).toBe(expected);
    window.close();
  });

  it.each([
    '<form aria-label="Work preferences"><h2>Personal information</h2>',
    '<form><section aria-label="Work preferences"><h2>Personal details</h2>',
  ])('requires all names of the same physical scope to agree', async open => {
    const { window, document, F } = page(`${open}<label for="city">City</label><input id="city" name="city"></section></form>`);
    nativeFieldReading(window);
    await F.fillPage(document, { ...kit, answers: [] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    window.close();
  });

  it.each([
    ['Telephone', 'Residence', 'it'], ['Residence', 'Telephone', 'ch'],
    ['Telephone', 'Work preferences', ''],
  ])('keeps the nearest %s/%s purpose authoritative', async (outer, inner, expected) => {
    const { window, document, F } = page(`<form><fieldset aria-label="${outer}"><section aria-label="${inner}"><label for="country">Country</label><select id="country"><option value="">Select</option><option value="it">Italy</option><option value="ch">Switzerland</option></select></section></fieldset></form>`);
    nativeFieldReading(window);
    await F.fillPage(document, { ...kit, identity: { ...kit.identity, phone: '+41 79 1234567' }, answers: [], language: 'en' }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('country') as HTMLSelectElement).value).toBe(expected);
    window.close();
  });

  it('keeps a bare city autocomplete and an unbound saved answer unknown', async () => {
    const { window, document, F } = page('<form><label for="city">City</label><input id="city" role="combobox" aria-required="true"></form>');
    nativeFieldReading(window);
    await F.fillPage(document, { ...kit, answers: [{ question: 'City', answer: 'Como', source: 'answers' }] }, { getFile: async () => null, attempts: new WeakMap() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
    window.close();
  });

  it.each<[string, boolean]>([
    ['<main><h2>My Information</h2><form>FIELD</form></main>', true],
    ['<section><h2>Personal information</h2><form>FIELD</form></section>', true],
    ['<main><h2>My Information</h2><form>FIELD</form><form></form></main>', false],
    ['<h2>My Information</h2><form>FIELD</form>', false],
    ['<main><section><h2>My Information</h2></section><form>FIELD</form></main>', false],
    ['<main aria-label="Work preferences"><h2>My Information</h2><form>FIELD</form></main>', false],
    ['<main><h2>My Information</h2><form><fieldset aria-label="Work preferences">FIELD</fieldset></form></main>', false],
    ['<main><h2>My Information</h2><form><fieldset aria-label="Employer">FIELD</fieldset></form></main>', false],
    ['<main><h2>My Information</h2><form><fieldset aria-label="Place of birth">FIELD</fieldset></form></main>', false],
    ['<main><h2>My Information</h2><form><fieldset aria-label="Telephone">FIELD</fieldset></form></main>', false],
  ])('checks semantic one-form ownership with the legacy reader: %s', async (html, allowed) => {
    const label = html.includes('Telephone') ? 'City' : 'Country*';
    const { window, document, F } = page(html.replace('FIELD', `<label for="city">${label}</label><input id="city" name="city">`));
    nativeFieldReading(window);
    await F.fillPage(document, { ...kit, answers: [] }, { getFile: async () => null, attempts: new WeakMap() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe(allowed ? 'Italia' : '');
    window.close();
  });

  it.each(['Email address/login *', 'E-Mail-Adresse erneut eingeben: *', 'Verify Email Address', 'Please enter your email address', 'Adresse e-mail / identifiant'])('keeps the registration alias %s a contact field', async label => {
    const { window, document, F } = page(`<form><label for="city">${label}</label><input id="city" name="city" type="text" autocomplete="email"></form>`);
    nativeFieldReading(window);
    await F.fillPage(document, { ...kit, answers: [] }, { getFile: async () => null, attempts: new WeakMap() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe(kit.identity.email);
    window.close();
  });

  it('honors an explicit current residence correction above the CV value', async () => {
    const { window, document, F } = addressPage('Personal information', personal);
    await F.fillPage(document, { ...kit, answers: [{ question: 'City', answer: 'Lugano', source: 'answers', current: true, context: 'City', section: 'Personal information', autocomplete: 'address-level2', addressContext: personal }] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('Lugano');
    window.close();
  });

  it('keeps current residence ahead of a stale saved profile projection', async () => {
    const { window, document, F } = addressPage('Personal information', personal);
    await F.fillPage(document, { ...kit, answers: [{ question: 'City', answer: 'Zurich', source: 'identity', addressContext: personal }] }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('Como');
    window.close();
  });
});

describe('fill extension: native checkbox ownership contract', () => {
  it.each([undefined, false, true])('respects consentOwnershipUnknown=%s before required privacy defaults', async (unknown) => {
    const { window, document, F } = page('<label for="privacy">I agree to the required privacy terms</label><input id="privacy" type="checkbox" required data-aa-id="a1">');
    (window as any).CompilaRunnerFields = () => ({ fields: [{ id: 'a1', label: 'I agree to the required privacy terms', ...(unknown === undefined ? {} : { consentOwnershipUnknown: unknown }) }] });
    await F.fillPage(document, kit, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('privacy') as HTMLInputElement).checked).toBe(unknown !== true);
    window.close();
  });
});

describe('fill extension: a preselected marketing box is declined (owner decision 2026-11-09)', () => {
  it('unticks an optional newsletter box the portal shipped ticked when the candidate gave no yes', async () => {
    const html = '<label for="news">Send me the newsletter and marketing offers</label><input id="news" type="checkbox" checked data-aa-id="n1">';
    const declined = page(html);
    (declined.window as any).CompilaRunnerFields = () => ({ fields: [{ id: 'n1', label: 'Send me the newsletter and marketing offers' }] });
    await declined.F.fillPage(declined.document, kit, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((declined.document.getElementById('news') as HTMLInputElement).checked).toBe(false);
    declined.window.close();
  });
});

describe('fill extension: exact native metadata binding', () => {
  const field = { id: 'shared', label: 'City', section: 'Personal information', context: 'City',
    addressContext: { section: 'Personal information', owners: ['Personal information'], unknown: false } };

  it.each([false, true])('rejects duplicate reader or DOM IDs without borrowing another owner (DOM duplicate=%s)', async domDuplicate => {
    const { window, document, F } = page(`<form><section aria-label="Work preferences"><label for="work">City</label><input id="work" data-aa-id="shared"></section>${domDuplicate ? '<section aria-label="Personal information"><label for="home">City</label><input id="home" data-aa-id="shared"></section>' : ''}</form>`);
    (window as any).CompilaRunnerFields = () => ({ fields: domDuplicate ? [field] : [{ ...field, addressContext: { ...field.addressContext, owners: ['Work preferences'] } }, field] });
    const result = await F.fillPage(document, kit, { getFile: async () => null, attempts: new WeakMap() });
    expect((document.getElementById('work') as HTMLInputElement).value).toBe('');
    expect(result.missing).toHaveLength(domDuplicate ? 2 : 1);
    expect(result.missing.every((item: any) => item.reason === 'native_contract_unavailable')).toBe(true);
    expect(F.collect(document).every((entry: any) => entry.labels.length === 0 && entry.label === '')).toBe(true);
    window.close();
  });

  it.each(['', 'existing@example.test'])('keeps duplicate annotated contacts technical when the reader omits them (%s)', async existing => {
    const { window, document, F } = page(`<form><input type="email" value="${existing}" data-aa-id="shared"><input type="email" value="${existing}" data-aa-id="shared"></form>`);
    (window as any).CompilaRunnerFields = () => ({ fields: [] });
    const result = await F.fillPage(document, kit, { getFile: async () => null, attempts: new WeakMap() });
    expect([...document.querySelectorAll('input')].map(input => input.value)).toEqual([existing, existing]);
    expect(result.filled).toEqual([]);
    expect(result.missing).toHaveLength(2);
    expect(result.missing.every((item: any) => item.reason === 'native_contract_unavailable')).toBe(true);
    window.close();
  });

  it.each(['nativeContractUnavailable', 'consentOwnershipUnknown'])('does not bypass %s for an optional prefilled control', async flag => {
    const { window, document, F } = page('<form><label for="contact">Email address</label><input id="contact" type="email" value="existing@example.test" data-aa-id="shared"></form>');
    (window as any).CompilaRunnerFields = () => ({ fields: [{ ...field, label: 'Email address', [flag]: true }] });
    const result = await F.fillPage(document, kit, { getFile: async () => null, attempts: new WeakMap() });
    expect((document.getElementById('contact') as HTMLInputElement).value).toBe('existing@example.test');
    expect(result.failed).toHaveLength(1);
    expect(result.missing[0].reason).toBe('native_contract_unavailable');
    window.close();
  });
});

describe('fill extension: patterns', () => {
  it('shares URL-safe Apply selection with the runner', () => {
    const { F, document } = page('<a href="/wrong">https://jobs.example/?apply=true</a><a href="/email">mailto:apply+foo@example.ch</a><button>Apply now</button>');
    expect(F.APPLY_RE.test('https://jobs.example/?apply=true')).toBe(false);
    expect(F.APPLY_RE.test('mailto:apply+foo@example.ch')).toBe(false);
    expect(F.APPLY_RE.test('Apply now')).toBe(true);
    expect(F.pageState(document).start?.textContent).toBe('Apply now');
  });

  it.each(['Postuler »»', 'Bewerben »»', 'Candidati »»', 'Apply »»', 'Postuler ›'])('recognizes a decorated SuccessFactors Apply control: %s', label => {
    expect(startsApplication(label)).toBe(true);
  });

  it('reads the German and Italian sent pages only at the start of a sentence, like the runner', () => {
    const { F } = page('');
    for (const text of [
      'Pagina iniziale La tua domanda è stata inviata con successo. Grazie.',
      '✓ La tua domanda è stata inviata con successo.',
      'Pagina iniziale\nLa tua domanda è stata inviata.',
      'Zum Hauptinhalt Startseite Deine Bewerbung wurde erfolgreich abgeschickt. Vielen Dank!',
      'Ihre Bewerbung wurde abgeschickt.',
      'Grazie Anna, la tua domanda è stata inviata.',
    ]) expect(F.CONFIRM_RE.test(text), text).toBe(true);
    for (const text of [
      'Non possiamo garantire che la tua domanda è stata inviata.',
      'Riceverai un\'e-mail quando la tua domanda è stata inviata.',
      'Verifica se la tua domanda è stata inviata',
      'Wir informieren Sie, sobald Ihre Bewerbung abgeschickt wurde',
      'Non sappiamo se la tua domanda è stata inviata',
      'La tua domanda non è stata inviata',
      'La tua domanda è stata inviata?',
      'Ihre Bewerbung wurde abgeschickt ?',
      'Nel caso in cui la tua domanda è stata inviata per errore, scrivici.',
      'Falls Ihre Bewerbung wurde abgeschickt, melden Sie sich.',
      'Probabilmente la tua domanda è stata inviata',
      'Forse la tua domanda è stata inviata',
      'Presumibilmente la sua domanda è stata ricevuta',
      'A quanto pare la tua domanda è stata inviata',
      'Grazie, probabilmente la tua domanda è stata inviata',
      'Vielleicht: Ihre Bewerbung wurde abgeschickt',
    ]) expect(F.CONFIRM_RE.test(text), text).toBe(false);
  });

  it('uses the runner’s own patterns', () => {
    const { F, window } = page('');
    const controls = (window as any).AssistedApplyControls;
    for (const [name, pattern] of Object.entries({ NEXT_RE, SUBMIT_RE, CONFIRM_RE, REFUSED_RE, APPLY_RE, APPLY_LATER_RE, NOT_ADVANCE_RE, COOKIE_REJECT_RE, COOKIE_CUSTOMIZE_RE, COOKIE_MANAGE_CONSENT_RE })) {
      expect(`${name}: ${F[name].source}/${F[name].flags}`).toBe(`${name}: ${pattern.source}/${pattern.flags}`);
    }
    expect(F.SUBMIT_RE.test('Abschicken')).toBe(true);
    expect(F.SUBMIT_RE.test('Postuler')).toBe(true);
    expect(F.SUBMIT_RE.test('Postuler à cette offre')).toBe(true);
    expect(F.SUBMIT_RE.test('Continuer à postuler')).toBe(false);
    expect(F.SUBMIT_RE.test('Candidati per questa posizione')).toBe(true);
    expect(F.SUBMIT_RE.test('Candidati per questa offerta')).toBe(true);
    expect(F.SUBMIT_RE.test('Auf diese Stelle bewerben')).toBe(true);
    expect(F.SUBMIT_RE.test('Für diese Stelle bewerben')).toBe(true);
    expect(F.SUBMIT_RE.test('Bewirb dich jetzt für diese Stelle')).toBe(true);
    expect(F.SUBMIT_RE.test('Apply for this position')).toBe(true);
    expect(F.SUBMIT_RE.test('Candidati con Indeed')).toBe(false);
    expect(controls.isNonCvDocumentLabel('workReferences')).toBe(true);
    expect(controls.isNonCvDocumentLabel('diplomasAndCertificates')).toBe(true);
    expect(F.CONFIRM_RE.test('Hai inviato con successo la tua candidatura per questa posizione.')).toBe(true);
    expect(F.CONFIRM_RE.test('You have successfully submitted your application.')).toBe(true);
    expect(F.CONFIRM_RE.test('Du hast deine Bewerbung erfolgreich gesendet.')).toBe(true);
    expect(F.CONFIRM_RE.test('Vous avez envoyé votre candidature avec succès.')).toBe(true);
    expect(F.CONFIRM_RE.test('La candidata ha inviato con successo la candidatura.')).toBe(false);
    expect(F.CONFIRM_RE.test('Nel report si legge: sie haben ihre Bewerbung erfolgreich eingereicht.')).toBe(false);
    expect(F.CONFIRM_RE.test('Candidates who apply may receive confirmation.')).toBe(false);
  });

  it('recognizes a plain Bewerbung einreichen or Inoltra la candidatura final link', () => {
    const { F, document } = page('<a href="https://example.test/apply/">Bewerbung einreichen</a>');
    expect(F.finalButton(document)?.element.textContent?.trim()).toBe('Bewerbung einreichen');
    for (const label of ['Inoltra la candidatura', 'Conferma e inoltra']) {
      const inoltra = page(`<a href="https://example.test/apply/">${label}</a>`);
      expect(inoltra.F.finalButton(inoltra.document)?.element.textContent?.trim()).toBe(label);
      expect(inoltra.F.pageState(inoltra.document).kind).toBe('final');
    }
  });

  it('opens a Deloitte cookie preference center before refusing optional cookies', () => {
    const { F, document } = page('<div id="cookie-banner"><button type="button">Customise Cookies</button></div>');
    expect(F.cookieRefusal(document)?.textContent).toBe('Customise Cookies');
    document.body.innerHTML = '<button type="button">Decline optional cookies</button>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<main><div class="cookie-preferences"><button type="button">Customise Cookies</button></div></main>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<div role="region" class="cookiePolicy cookiemanager"><button type="button">Alle Cookies ablehnen</button></div>';
    expect(F.cookieRefusal(document)?.textContent).toBe('Alle Cookies ablehnen');
    document.body.innerHTML = '<div id="cookie-banner"><button type="button">Decline optional cookies</button></div>';
    expect(F.cookieRefusal(document)?.textContent).toBe('Decline optional cookies');
    document.body.innerHTML = '<form class="consent"><button type="button">Manage consent</button></form>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<form class="cookiePolicy cookiemanager"><button type="button">Cookie-Einstellungen</button></form>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<section class="consent"><span>This website uses cookies.</span><button type="button">Manage consent</button></section>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<section class="banner"><span>This website uses cookies.</span><button type="button">Manage consent</button></section>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<section class="cookie-consent"><span>This website uses cookies.</span><button type="button">Manage consent</button></section>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<div id="cookie-consent" role="dialog"><p>This website uses cookies.</p><button type="button">Manage consent</button></div>';
    expect(F.cookieRefusal(document)).toBeNull();
    document.body.innerHTML = '<div id="cookie-manager" role="dialog" aria-label="Cookie preferences"><p>This website uses cookies.</p><button type="button">Manage consent</button></div>';
    expect(F.cookieRefusal(document)?.textContent).toBe('Manage consent');
    document.body.innerHTML = '<div id="cookie-banner"><p>This website uses cookies.</p><button type="button">Manage consent</button></div>';
    expect(F.cookieRefusal(document)?.textContent).toBe('Manage consent');
  });

  it('recognizes a cookie manager marked on the document body', () => {
    const { F, document } = page('<form><input name="application-email"></form><p>Manage your cookies.</p><button type="button">Manage consent</button>');
    document.body.id = 'cookie-manager';
    expect(F.cookieRefusal(document)?.textContent).toBe('Manage consent');
  });

  it('recognizes the Ticino portal’s classic online-application link', () => {
    expect(APPLY_RE.test('candidatura online »')).toBe(true);
    expect(APPLY_RE.test('candidatura manuale')).toBe(false);
  });

  it('recognizes the EOC formal Italian application link', () => {
    expect(APPLY_RE.test('Invii la sua candidatura')).toBe(true);
  });

  it('does not mistake a plain «Apply» start link for a final send link', () => {
    const posting = page('<form><a href="/apply">Apply</a></form>');
    expect(posting.F.pageState(posting.document, { sawForm: true }).kind).not.toBe('final');
  });

  it('declares only what it needs and opens the queue bridge on the owner page alone', () => {
    const manifest = JSON.parse(readFileSync(resolve(extension, 'manifest.json'), 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    // alarms: the once-a-minute look at its own files on disk (it reloads itself after an update).
    expect(manifest.permissions.sort()).toEqual(['alarms', 'scripting', 'storage', 'tabs']);
    expect(manifest.content_scripts).toEqual([{ matches: ['https://frontaliereticino.ch/*gestione-contenuti-xk9mp2q/*'], js: ['bridge.js'], run_at: 'document_start' }]);
    for (const file of ['background.js', 'bridge.js', 'content.js', 'apply-control.js', 'filler.js']) {
      // The one thing kept across a reload is when the last reload happened (no candidate data).
      const source = readFileSync(resolve(extension, file), 'utf8')
        .replace(/chrome\.storage\.local\.(?:get\('lastReloadAt'\)|set\(\{ lastReloadAt: nowMs \}\))/g, '');
      // No remote code, no eval, no stored candidate data.
      expect(source).not.toMatch(/\beval\(|new Function|importScripts|localStorage|chrome\.storage\.local/);
    }
  });
});

describe('fill extension: JOIN steps', () => {
  it('starts from the posting, never from a send button, and only before any form', () => {
    const posting = page('<main><h1>Infermiere/a</h1><a href="/apply">Candidarsi</a></main>');
    expect(posting.F.pageState(posting.document).kind).toBe('posting');
    expect(posting.F.pageState(posting.document, { sawForm: true }).kind).not.toBe('posting');
    // A review page with no field: «Invia candidatura» is the send button, not a start.
    const review = page('<form><h2>Esamina la tua candidatura</h2><button type="button">Indietro</button><button type="submit">Invia candidatura</button></form>');
    const state = review.F.pageState(review.document);
    expect(state.kind).toBe('final');
    expect(review.F.textOf(state.final)).toBe('Invia candidatura');
  });

  it('recognizes AMAG’s Italian infinitive send button after the application fields', () => {
    const amag = page('<form><label>Nome *<input required></label><label>Curriculum vitae *<input type="file" required></label><button type="submit">Inviare</button></form>', 'https://jobs.amag-group.ch/apply');
    const state = amag.F.pageState(amag.document, { sawForm: true });
    expect(state.kind).toBe('final');
    expect(amag.F.textOf(state.final)).toBe('Inviare');
    expect(amag.F.pageState(amag.document, { sawForm: true }).kind).not.toBe('confirmed');

    const upload = page('<form><button type="submit">Inviare i documenti</button></form>', 'https://jobs.amag-group.ch/apply');
    expect(upload.F.pageState(upload.document, { sawForm: true }).kind).toBe('unknown');
  });

  it('recognizes Cippà’s «Invia CV» final button and its Italian success receipt', () => {
    const form = page('<form><button type="submit">Invia CV</button></form>', 'https://careers.example.ch/annunci-lavoro/apply');
    expect(SUBMIT_RE.test('Invia CV')).toBe(false); // only the human-operated extension treats this as its final button
    let pressed = 0;
    form.document.querySelector('button')!.addEventListener('click', () => { pressed += 1; });
    expect(form.F.pageState(form.document, { sawForm: true }).kind).toBe('final');
    expect(form.F.textOf(form.F.pageState(form.document, { sawForm: true }).final)).toBe('Invia CV');
    expect(pressed).toBe(0);

    const receipt = page('<main><h1>Grazie</h1><p>La tua candidatura è stata correttamente inoltrata.</p><p>Abbiamo ricevuto la tua candidatura.</p></main>', 'https://careers.example.ch/annunci-lavoro/send-cv-thank-you');
    expect(receipt.F.pageState(receipt.document, { sawForm: true }).kind).toBe('confirmed');

    const staleReceipt = page('<form><div style="display:none">Abbiamo ricevuto la tua candidatura.</div><label for="name">Nome</label><input id="name"><button type="submit">Invia CV</button></form>', 'https://careers.example.ch/annunci-lavoro/apply');
    expect(staleReceipt.F.pageState(staleReceipt.document, { sawForm: true }).kind).toBe('final');
    const liveReceiptWithForm = page('<form><p>Abbiamo ricevuto la tua candidatura.</p><label for="name">Nome</label><input id="name"><button type="submit">Invia CV</button></form>', 'https://careers.example.ch/annunci-lavoro/apply');
    expect(liveReceiptWithForm.F.pageState(liveReceiptWithForm.document, { sawForm: true }).kind).toBe('final');
    const receiptWithNewsletter = page('<main><p>Abbiamo ricevuto la tua candidatura.</p></main><form><label for="newsletter">Email newsletter</label><input id="newsletter" type="email" required><button type="submit">Iscriviti</button><input type="file" hidden></form>', 'https://careers.example.ch/annunci-lavoro/send-cv-thank-you');
    expect(receiptWithNewsletter.F.pageState(receiptWithNewsletter.document, { sawForm: true }).kind).toBe('confirmed');
    const receiptWithForeignForm = page('<main><p>Abbiamo ricevuto la tua candidatura.</p></main><form><label for="signup-name">Nome</label><input id="signup-name" required><label for="signup-email">Email</label><input id="signup-email" type="email" required><button type="submit">Submit</button></form>', 'https://careers.example.ch/annunci-lavoro/send-cv-thank-you');
    expect(receiptWithForeignForm.F.pageState(receiptWithForeignForm.document, { sawForm: true }).kind).toBe('confirmed');
    const confirmationRouteWithNewsletter = page('<main><p>Abbiamo ricevuto la tua candidatura.</p></main><form><label for="newsletter-email">Email</label><input id="newsletter-email" type="email" required><button type="submit">Submit</button></form>', 'https://careers.example.ch/application/confirmation');
    expect(confirmationRouteWithNewsletter.F.pageState(confirmationRouteWithNewsletter.document, { sawForm: true }).kind).toBe('confirmed');
    const transparentReceipt = page('<main><p style="opacity:0" aria-hidden="true">Abbiamo ricevuto la tua candidatura.</p></main><form><label for="newsletter-route">Email</label><input id="newsletter-route" type="email" required><button type="submit">Submit</button></form>', 'https://careers.example.ch/apply/thank-you');
    expect(transparentReceipt.F.pageState(transparentReceipt.document, { sawForm: true })).toMatchObject({ kind: 'unknown', suppressFill: true });
    const receiptWithReviewButton = page('<form><p>Abbiamo ricevuto la tua candidatura.</p><button type="submit">Submit application</button></form>', 'https://careers.example.ch/application/confirmation');
    expect(receiptWithReviewButton.F.pageState(receiptWithReviewButton.document, { sawForm: true }).kind).toBe('final');
    const receiptWithReviewLink = page('<form><p>Abbiamo ricevuto la tua candidatura.</p><a href="/submit">Submit application</a></form>', 'https://careers.example.ch/application/confirmation');
    expect(receiptWithReviewLink.F.pageState(receiptWithReviewLink.document, { sawForm: true }).kind).toBe('final');
    const receiptWithHiddenForm = page('<main><p>Abbiamo ricevuto la tua candidatura.</p><form aria-hidden="true"><label for="hidden-education">Titolo di studio *</label><select id="hidden-education" required><option value="">Seleziona</option></select><button type="submit">Submit application</button></form></main>', 'https://careers.example.ch/annunci-lavoro/send-cv-thank-you');
    expect(receiptWithHiddenForm.F.pageState(receiptWithHiddenForm.document, { sawForm: true }).kind).toBe('confirmed');
    const receiptWithOpenApplication = page('<form><p>Abbiamo ricevuto la tua candidatura.</p><label for="email">Email *</label><input id="email" type="email" required><button type="submit">Submit</button></form>', 'https://careers.example.ch/annunci-lavoro/apply');
    expect(receiptWithOpenApplication.F.pageState(receiptWithOpenApplication.document, { sawForm: true }).kind).toBe('final');
  });

  it('does not mark a hidden receipt or fill an unrelated form', async () => {
    const html = '<main><div style="opacity:0" aria-hidden="true">Abbiamo ricevuto la tua candidatura.</div></main><form><label for="newsletter">Email</label><input id="newsletter" type="email" required><button type="submit">Submit</button></form>';
    const { F, document } = page(html, 'https://careers.example.ch/apply/thank-you');
    expect(F.pageState(document, { sawForm: true })).toMatchObject({ kind: 'unknown', suppressFill: true });
    const messages = await runContent(html, {
      kit: { orderId: 'cippa', identity: { email: 'candidate@example.test' }, job: { title: 'Impiegato', company: 'Cippà Trasporti SA' } },
      state: 'filling', sawForm: true, sawFinal: false,
    });
    expect(messages).not.toContainEqual(expect.objectContaining({ type: 'status', status: 'submitted' }));
    expect(messages).not.toContainEqual(expect.objectContaining({ type: 'status', status: 'needs' }));
  });

  it('reports a portal success receipt even when an earlier build missed its final button', async () => {
    const messages = await runContent('<main><h1>Grazie</h1><p>La tua candidatura è stata correttamente inoltrata.</p></main>', {
      kit: { orderId: 'cippa', job: { title: 'Impiegato', company: 'Cippà Trasporti SA' } },
      state: 'filling', sawForm: true, sawFinal: false,
    });
    expect(messages).toContainEqual(expect.objectContaining({ type: 'status', status: 'submitted', detail: '', requestId: expect.any(String) }));
  });

  it('retries the sent status when the owner queue did not acknowledge the first update', async () => {
    let attempts = 0;
    const messages = await runContent('<main><h1>Grazie</h1><p>La tua candidatura è stata correttamente inoltrata.</p></main>', {
      kit: { orderId: 'cippa', job: { title: 'Impiegato', company: 'Cippà Trasporti SA' } },
      state: 'filling', sawForm: true, sawFinal: false,
    }, {
      retryAfterFailure: true,
      onMessage: async (message) => {
        if (message.status !== 'submitted') return { ok: true };
        attempts += 1;
        return attempts === 1 ? { ok: false, error: 'queue_unavailable' } : { ok: true };
      },
    });
    expect(attempts).toBe(2);
    expect(messages.filter((message) => message.type === 'status' && message.status === 'submitted')).toHaveLength(2);
  });

  it('waits for the owner queue to confirm its admin update before acknowledging a sent status', async () => {
    const { window } = page('<main>Coda</main>', 'https://frontaliereticino.ch/gestione-contenuti-xk9mp2q/');
    let listener: ((message: any, sender: any, respond: (value: any) => void) => boolean | void) | undefined;
    (window as any).chrome = { runtime: {
      getManifest: () => ({ version: '1.0.0' }),
      onMessage: { addListener: (handler: typeof listener) => { listener = handler; } },
    } };
    window.eval(bridgeSource);
    let response: any;
    const answer = new Promise((resolve) => {
      const keepOpen = listener!({ type: 'fill-status', status: 'submitted', orderId: 'cippa', requestId: 'receipt-1' }, {}, (value) => {
        response = value;
        resolve(value);
      });
      expect(keepOpen).toBe(true);
    });
    expect(response).toBeUndefined();
    const ack = new window.MessageEvent('message', {
      data: { source: 'frontaliere-queue', type: 'fill-status-ack', orderId: 'cippa', requestId: 'receipt-1', ok: true },
      origin: window.location.origin,
    });
    Object.defineProperty(ack, 'source', { value: window });
    window.dispatchEvent(ack);
    await expect(answer).resolves.toEqual({ ok: true });
    window.close();
  });

  it('surfaces required answers on a page whose final control is not recognized', async () => {
    const messages = await runContent('<form><label for="classification">Inquadramento *</label><select id="classification" required><option value="">Seleziona</option><option>Impiegato</option></select></form>', {
      kit: { orderId: 'cippa', answers: [], profile: {} }, state: 'filling', sawForm: true, sawFinal: false,
    });
    expect(messages).toContainEqual(expect.objectContaining({ type: 'status', status: 'needs', detail: expect.stringContaining('Inquadramento') }));
  });

  it('fills Cippà-style segmented birth dates, letter editor, explicit CV facts, and leaves classification for the candidate', async () => {
    const { window, document, F } = page(`<form>
      <label for="day">Data di nascita - Giorno *</label><select id="day" required><option value="">Giorno</option><option value="14">14</option></select>
      <label for="month">Data di nascita - Mese *</label><select id="month" required><option value="">Mese</option><option value="03">Marzo</option></select>
      <label for="year">Data di nascita - Anno *</label><select id="year" required><option value="">Anno</option><option value="1986">1986</option></select>
      <label for="english">Livello di Inglese *</label><select id="english" required><option value="">Seleziona</option><option>Buono</option><option>Ottimo</option></select>
      <label for="german">Livello di Tedesco *</label><select id="german" required><option value="">Seleziona</option><option>Scolastico</option><option>Buono</option></select>
      <label for="french">Livello di Francese *</label><select id="french" required><option value="">Seleziona</option><option>Scolastico</option><option>Buono</option></select>
      <label for="education">Titolo di studio *</label><select id="education" required><option value="">Seleziona</option><option>Diploma</option><option>Laurea</option></select>
      <label for="position">Ultima posizione *</label><input id="position" required>
      <label for="classification">Inquadramento *</label><select id="classification" required><option value="">Seleziona</option><option>Impiegato</option><option>Dirigente</option></select>
      <label for="letter">Lettera di presentazione *</label><div class="cke" id="cke_letter"><iframe class="cke_wysiwyg_frame" title="Rich Text Editor, letter"></iframe><textarea id="letter" required style="display:none"></textarea></div>
    </form>`);
    const frame = document.querySelector('.cke_wysiwyg_frame') as HTMLIFrameElement;
    frame.contentDocument!.body.setAttribute('contenteditable', 'true');
    const applicationKit = {
      ...kit,
      language: 'it',
      profile: {
        dateOfBirth: '1986-03-14',
        languages: [{ language: 'English', level: 'B2' }, { language: 'Deutsch', level: 'A2' }, { language: 'Français', level: 'A2' }],
        education: [{ degree: 'Diploma di maturità linguistica', institution: 'Scuola linguistica' }],
        latestPosition: 'Consulente HR',
      },
      texts: { coverLetter: 'Gentili responsabili,\n\nmi candido per la posizione.' },
    };
    const result = await F.fillPage(document, applicationKit, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value;
    expect(['day', 'month', 'year', 'english', 'german', 'french', 'education', 'position', 'letter'].map(value)).toEqual([
      '14', '03', '1986', 'Buono', 'Scolastico', 'Scolastico', 'Diploma', 'Consulente HR', 'Gentili responsabili,\n\nmi candido per la posizione.',
    ]);
    expect(result.missing.map((item: any) => item.label)).toContain('Inquadramento *');
    expect(value('classification')).toBe('');
    window.close();
  });

  it('does not treat date-entry instructions as a segmented birth-date control', async () => {
    const { window, document, F } = page('<form><label for="dob">Data di nascita *</label><small id="dob-help">Inserire giorno, mese e anno</small><input id="dob" aria-describedby="dob-help" required></form>');
    await F.fillPage(document, { ...kit, profile: { ...kit.profile, dateOfBirth: '1986-03-14' } }, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('dob') as HTMLInputElement).value).toBe('14.03.1986');
    window.close();
  });

  it('starts Coop’s application with «Jetzt bewerben», never «Später bewerben»', () => {
    // jobs.coopjobs.ch (Prospective.ch), 2026-10-02: the bookmark comes first in the page.
    const coop = page('<header><a role="button" aria-label="Später bewerben">Später bewerben</a></header><main><h1>Bäcker:in</h1><a class="main-btn apply" target="_blank" href="https://ohws.prospective.ch/public/v1/redirect/20d53107-db26-4a35-8f4c-b4d15bb4bb31/ats/">Jetzt bewerben</a></main>', 'https://jobs.coopjobs.ch/offene-stellen/baecker/20d53107-db26-4a35-8f4c-b4d15bb4bb31');
    const state = coop.F.pageState(coop.document);
    expect(state.kind).toBe('posting');
    expect(coop.F.textOf(state.start)).toBe('Jetzt bewerben');
  });

  it('fills GitHub, the site and the publications from the links the candidate gave, and nothing of a company\'s', () => {
    const { F, document } = page(`<form>
      <label for="gh">GitHub profile</label><input id="gh">
      <label for="web">Website</label><input id="web">
      <label for="pf">Il tuo portfolio</label><input id="pf">
      <label for="pub">Publications</label><input id="pub">
      <label for="pubde">Veröffentlichungen</label><input id="pubde">
      <label for="pubae">Veroeffentlichungen</label><input id="pubae">
      <label for="cw">Company website</label><input id="cw">
    </form>`, 'https://careers.example.ch/annunci-lavoro/apply');
    const links = { github: 'https://github.com/maria-rossi', website: 'https://mariarossi.example', publications: 'https://orcid.org/0000-0001' };
    const withLinks = { ...kit, identity: { ...kit.identity, ...links } };
    const value = (id: string, from: any = withLinks) => F.answerFor(F.collect(document).find((entry: any) => entry.element.id === id), from)?.value;
    expect(value('gh')).toBe(links.github);
    expect(value('web')).toBe(links.website);
    expect(value('pf')).toBe(links.website);
    expect(value('pub')).toBe(links.publications);
    expect(value('pubde')).toBe(links.publications);
    expect(value('pubae')).toBe(links.publications);
    expect(value('cw')).toBeFalsy();
    expect(value('gh', kit)).toBeFalsy();
  });

  it('highlights SuccessFactors’ bare «Bewerben» as the send button', () => {
    const form = page('<form><label for="v">Vorname *</label><input id="v" required value="Luigi"><button type="button">Entwurf speichern</button><button type="submit">Bewerben</button></form>', 'https://career2.successfactors.eu/career?company=Coop');
    const state = form.F.pageState(form.document, { sawForm: true });
    expect(state.kind).toBe('final');
    expect(form.F.textOf(state.final)).toBe('Bewerben');
  });

  it('recognizes Fincons’ plain final link and its separate required privacy checkbox', async () => {
    const { F, document } = page(`<form>
      <div class="form-group">
        <label id="privacy-label" for="resumator-questionnaire-q722664">I have read the <a href="/privacy">Candidates Privacy Notice</a> and I agree to the processing of my personal data as part of the recruitment process.<i class="asterisk">*</i></label>
        <input type="hidden" name="resumator-questionnaire[722664]" id="resumator-questionnaire-q722664" value="I agree">
        <label class="checkbox" for="resumator-checkbox-722664-1"><input type="checkbox" id="resumator-checkbox-722664-1" name="resumator-checkbox-722664-1" value="I agree">I agree</label>
        <label class="checkbox"><input type="checkbox" id="marketing">Send me the newsletter</label>
      </div>
      <a href="#" id="submit-application">SUBMIT APPLICATION</a>
    </form>`, 'https://fincons.applytojob.com/apply/O3FNxzBcRn/Senior-Frontend-Engineer-React');
    const consent = F.collect(document).find((entry: any) => entry.element.id === 'resumator-checkbox-722664-1');
    const marketing = F.collect(document).find((entry: any) => entry.element.id === 'marketing');
    expect(consent.required).toBe(true);
    expect(F.answerFor(consent, kit)).toEqual({ check: true });
    expect(F.answerFor(marketing, kit)).toBeNull();
    let pressed = 0;
    document.getElementById('submit-application')!.addEventListener('click', () => { pressed += 1; });
    await F.fillPage(document, kit, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('resumator-checkbox-722664-1') as HTMLInputElement).checked).toBe(true);
    const state = F.pageState(document, { sawForm: true });
    expect(state.kind).toBe('final');
    expect(F.textOf(state.final)).toBe('SUBMIT APPLICATION');
    expect(pressed).toBe(0);
  });

  it('does not apply the privacy-reading default when the native control identifies an email field', async () => {
    const { F, document } = page(`<form>
      <label for="privacy-email">Select this checkbox to confirm that you have read the Privacy Notice for Candidates.</label>
      <input type="checkbox" id="privacy-ack" name="privacy-ack" aria-label="Email" required>
    </form>`, 'https://jobs.example.test/apply');
    const field = F.collect(document).find((entry: any) => entry.element.id === 'privacy-ack');
    expect(field).toBeTruthy();
    expect(F.answerFor(field, kit)).toBeNull();
    await F.fillPage(document, kit, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect((document.getElementById('privacy-ack') as HTMLInputElement).checked).toBe(false);
  });

  // Coop's SuccessFactors form, mapped on 2026-10-03.
  it('chooses in SuccessFactors’ picklists once their options load, and types its UI5 birth date', async () => {
    const sf = page(`<label for="a">* Anrede</label><input id="a" aria-label="Anrede" type="text" role="combobox" placeholder="Bitte auswählen" aria-owns="an:_listSelect" aria-required="true" class="rcmpaginatedselectinput"><ul id="an:_listSelect" role="listbox"></ul>
      <div class="datePicker"><ui5-date-picker-xweb-calendar-widget ui5-date-picker="" accessible-name="Geburtsdatum" format-pattern="dd.MM.yyyy" required=""></ui5-date-picker-xweb-calendar-widget></div>`, 'https://career2.successfactors.eu/portalcareer');
    sf.window.eval(`
      const input = document.getElementById('a');
      const list = document.getElementById('an:_listSelect');
      input.addEventListener('click', () => setTimeout(() => {
        list.innerHTML = '<li role="option">Bitte auswählen</li><li role="option">Frau</li><li role="option">Herr</li>';
        for (const item of list.querySelectorAll('li')) item.addEventListener('click', () => { input.value = item.textContent; list.innerHTML = ''; });
      }, 30));
      customElements.define('ui5-date-picker-xweb-calendar-widget', class extends HTMLElement {
        constructor() {
          super();
          this._value = '';
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML = '<input type="text">';
          const inner = root.querySelector('input');
          inner.addEventListener('change', () => { this._value = inner.value; });
        }
        get value() { return this._value; }
      });`);
    const sfKit = { ...kit, profile: { dateOfBirth: '1990-05-12' }, answers: [{ question: '* Anrede', answer: 'Herr', source: 'answers' }] };
    const result = await sf.F.fillPage(sf.document, sfKit, { getFile: async () => null, attempts: new WeakMap(), uploaded: new Set() });
    expect(result.missing).toEqual([]);
    expect((sf.document.getElementById('a') as HTMLInputElement).value).toBe('Herr');
    expect((sf.document.querySelector('[ui5-date-picker]') as any).value).toBe('12.05.1990');
  });

  it('types the alias and moves on with «Continua», never «Continua con Google»', async () => {
    const { F, document } = page(`<form><div role="group"><label for="email">Email</label><input id="email" type="email" aria-label="Email" name="email" value=""></div>
      <button type="button" data-testid="ContinueButton"><span>Continua</span></button>
      <button type="button" data-testid="GoogleIdentityButton"><span>Continua con Google</span></button></form>`);
    const result = await run(F, document);
    expect((document.getElementById('email') as HTMLInputElement).value).toBe('alias@example.test');
    expect(result.missing).toEqual([]);
    const state = F.pageState(document, { sawForm: true });
    expect(state.kind).toBe('step');
    expect(F.textOf(state.next)).toBe('Continua');
  });

  it('fills the names under their required star and leaves a country already chosen', async () => {
    const { F, document } = page(`<form><h2>Informazioni personali</h2>
      <div role="group"><label for="candidate.firstName" data-required="">Nome<span aria-hidden="true">*</span></label><input id="candidate.firstName" required maxlength="30" value=""></div>
      <div role="group"><label for="candidate.lastName" data-required="">Cognome<span aria-hidden="true">*</span></label><input id="candidate.lastName" required maxlength="30" value=""></div>
      <div role="group" id="position-candidate.countryId"><label for="candidate.countryId">Paese di residenza<span aria-hidden="true">*</span></label>
        <div id="candidate.countryId"><div data-testid="SelectControlContainer"><div><p>Italia</p></div><div><input role="combobox" aria-label="Paese di residenza" aria-required="true" type="text" value=""></div></div></div></div>
      ${continueButtons}</form>`);
    const result = await run(F, document);
    expect((document.getElementById('candidate.firstName') as HTMLInputElement).value).toBe('Luigi');
    expect((document.getElementById('candidate.lastName') as HTMLInputElement).value).toBe('Prova');
    expect(result.filled).toEqual(['Nome', 'Cognome']);
    expect(result.missing).toEqual([]);
  });

  it('picks JOIN’s lettered choices by their text, the long work-permit one included', async () => {
    for (const [question, options, wanted] of [
      ['Quando può iniziare?', ['Da subito', 'Entro 2 settimane', 'Entro 1 mese', 'Entro 2 mesi', 'Entro 3 mesi', 'Oltre 3 mesi'], 5],
      ['Che sesso sei?', ['Maschio', 'Femmina', 'N/A'], 2],
      ['Qual è il suo stato di autorizzazione al lavoro per Svizzera?', [
        'Posso lavorare qui senza alcuna restrizione</p><p>Ho la cittadinanza o il diritto permanente di lavorare qui.',
        'Posso lavorare qui, ma solo per un periodo limitato</p><p>Il mio permesso mi consente di lavorare per qualsiasi datore di lavoro, ma solo fino alla scadenza.',
        'Posso lavorare qui, ma solo per il mio datore di lavoro attuale</p><p>Cambiare datore di lavoro richiederebbe il trasferimento.',
        'Non posso ancora lavorare qui',
      ], 1],
    ] as const) {
      const { F, document } = page(ariaChoices(question, [...options]));
      const radios = [...document.querySelectorAll('[role="radio"]')];
      radios.forEach((radio) => radio.addEventListener('click', () => radio.setAttribute('aria-checked', 'true')));
      const result = await run(F, document);
      expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(radios.map((_, index) => String(index === wanted)));
      expect(result.filled).toEqual([question]);
    }
  });

  it('lists a choice the kit cannot answer instead of guessing', async () => {
    const { F, document } = page(ariaChoices('Hai la patente?', ['Sì', 'No']));
    const result = await run(F, document);
    expect(result.filled).toEqual([]);
    expect(result.missing).toEqual([{ label: 'Hai la patente?', answer: '' }]);
    expect([...document.querySelectorAll('[role="radio"]')].every((radio) => radio.getAttribute('aria-checked') === 'false')).toBe(true);
  });

  it('chooses the birth day on JOIN’s calendar', async () => {
    const { F, document } = page(`<form><h2>Quando sei nato?</h2>
      <div data-scope="date-picker" data-part="root" data-empty="" data-testid="DatePickerInput"><table data-part="table"><tbody><tr>
        <td role="gridcell"><div data-part="table-cell-trigger" role="button" data-value="1986-09-11">11</div></td>
        <td role="gridcell"><div data-part="table-cell-trigger" role="button" data-value="1986-09-12">12</div></td>
      </tr></tbody></table></div>${continueButtons}</form>`);
    const picker = document.querySelector('[data-part="root"]')!;
    const day = document.querySelector('[data-value="1986-09-12"]')!;
    day.addEventListener('click', () => { picker.removeAttribute('data-empty'); day.setAttribute('data-selected', ''); });
    const result = await run(F, document);
    expect(result.filled).toEqual(['Quando sei nato?']);
    expect(picker.hasAttribute('data-empty')).toBe(false);
  });

  it('picks a searched city among the options the portal lists', async () => {
    const { F, document, window } = page(`<form><h2>Dati personali</h2><div role="group"><label for="city">Città</label><div data-testid="CityName"><div><div id="react-select-1-placeholder">Selezionare la città</div>
      <div><input id="city" role="combobox" type="text" value=""></div></div></div></div><div id="menu"></div>${continueButtons}</form>`);
    nativeFieldReading(window);
    const input = document.getElementById('city') as HTMLInputElement;
    const box = document.querySelector('[data-testid="CityName"] > div')!;
    input.addEventListener('input', () => {
      document.getElementById('menu')!.innerHTML = ['Comano', 'Como', 'Comologno'].map((city, index) => `<div role="option" id="react-select-1-option-${index}">${city}</div>`).join('');
      document.querySelectorAll('[role="option"]').forEach((option) => option.addEventListener('click', () => { box.innerHTML = `<div><p>${option.textContent}</p></div>`; }));
    });
    const result = await run(F, document);
    expect(result.filled).toEqual(['Città']);
    expect(box.textContent).toBe('Como');
  });

  it.each(['Informazioni personali', 'Personal information', 'Persönliche Informationen', 'Informations personnelles'])('uses the city control’s own identity meaning under %s', async (heading) => {
    // The label target is broken, as in the observed JOIN-like wizard. It
    // cannot name this control; its own placeholder and personal section can
    // still identify residence without borrowing a neighbouring question.
    const { F, document, window } = page(`<form><h2>${heading}</h2>
      <div role="group"><label for="first">First name</label><input id="first"></div>
      <div role="group"><label for="last">Last name</label><input id="last"></div>
      <div role="group"><label for="nonexistent">Not this control</label><div data-testid="CityName"><div id="city-box"><div id="react-select-1-placeholder">Select a city</div><div><input id="city" role="combobox" placeholder="City"></div></div></div></div>
      <div role="group"><label for="company-city">Company city</label><input id="company-city" autocomplete="address-level2"></div>
      <div role="group"><label for="birthplace">Place of birth</label><input id="birthplace" autocomplete="address-level2"></div>
      <div id="menu"></div></form>`);
    nativeFieldReading(window);
    const input = document.getElementById('city') as HTMLInputElement;
    let chosen = '';
    input.addEventListener('input', () => {
      document.getElementById('menu')!.innerHTML = '<div role="option">Comano</div><div role="option">Como</div><div role="option">Comologno</div>';
      for (const option of document.querySelectorAll('[role="option"]')) option.addEventListener('click', () => {
        chosen = option.textContent || '';
        document.getElementById('city-box')!.innerHTML = `<p>${chosen}</p>`;
        document.getElementById('menu')!.innerHTML = '';
      });
    });
    const city = F.collect(document).find((entry: any) => entry.element === input);
    expect(city.label).not.toBe('Not this control');
    expect(city.section).toBe(heading);
    expect(F.answerFor(city, { ...kit, answers: [] })).toEqual({ value: 'Como', family: 'city' });
    await F.fillPage(document, { ...kit, answers: [] }, { getFile: async () => null, attempts: new WeakMap() });
    expect(chosen).toBe('Como');
    expect((document.getElementById('first') as HTMLInputElement).value).toBe('Luigi');
    expect((document.getElementById('last') as HTMLInputElement).value).toBe('Prova');
    expect((document.getElementById('company-city') as HTMLInputElement).value).toBe('');
    expect((document.getElementById('birthplace') as HTMLInputElement).value).toBe('');
  });

  it.each(['Company information', 'Informazioni professionali', 'Berufliche Informationen', 'Informations professionnelles', 'Details'])('keeps an ownerless city unfilled under %s', (heading) => {
    const { F, document } = page(`<form><h2>${heading}</h2><label for="city">City</label><input id="city" autocomplete="address-level2"></form>`);
    expect(F.answerFor(F.collect(document)[0], { ...kit, answers: [] })).toBeNull();
  });

  it.each(['Luogo di residenza', 'Lieu de résidence', 'Place of residence', 'Wohnort'])('preserves explicit residence autocomplete for %s', (label) => {
    const { F, document, window } = page(`<form><h2>Personal information</h2><label for="city">${label}</label><input id="city" autocomplete="address-level2"></form>`);
    nativeFieldReading(window);
    expect(F.answerFor(F.collect(document)[0], { ...kit, answers: [] })).toEqual({ value: 'Como', family: 'city' });
  });

  it.each(['Luogo di nascita', 'Lieu de naissance', 'Place of birth', 'Geburtsort'])('does not substitute residence for %s despite autocomplete', (label) => {
    const { F, document, window } = page(`<form><h2>Personal information</h2><label for="city">${label}</label><input id="city" autocomplete="address-level2"></form>`);
    nativeFieldReading(window);
    expect(F.answerFor(F.collect(document)[0], { ...kit, answers: [] })).toBeNull();
  });

  it.each([
    '<form><h2>Personal information</h2><input name="first"></form><form><label for="city">City</label><input id="city" autocomplete="address-level2"></form>',
    '<form><fieldset><legend>Personal information</legend><input name="first"></fieldset><fieldset><label for="city">City</label><input id="city" autocomplete="address-level2"></fieldset></form>',
    '<form><h2>Personal information</h2><section><h3>Work history</h3><label for="city">City</label><input id="city" autocomplete="address-level2"></section></form>',
  ])('does not borrow personal context from another form or section', (html) => {
    const { F, document, window } = page(html);
    nativeFieldReading(window);
    const city = F.collect(document).find((entry: any) => entry.element.id === 'city');
    expect(F.answerFor(city, { ...kit, answers: [] })).toBeNull();
  });

  it.each([
    ['<fieldset aria-label="Employer">', '</fieldset>'],
    ['<section aria-labelledby="owner"><span id="owner">Work history</span>', '</section>'],
    ['<fieldset><legend>Company address</legend>', '</fieldset>'],
    ['<div class="field" aria-label="Employer">', '</div>'],
    ['<div class="form-group" aria-label="Employer">', '</div>'],
    ['<div class="application-question" aria-label="Employer">', '</div>'],
    ['<ul><li aria-label="Employer">', '</li></ul>'],
    ['<div aria-labelledby="owner"><span id="owner">Employer</span>', '</div>'],
    ['<fieldset aria-labelledby="owner"><span id="owner" hidden>Employer</span>', '</fieldset>'],
    ['<fieldset aria-labelledby="owner"><span id="owner" style="display:none">Employer</span>', '</fieldset>'],
    ['<fieldset aria-labelledby="missing-owner">', '</fieldset>'],
    ['<fieldset aria-labelledby="owner"><span id="owner">Personal information</span><span id="owner">Employer</span>', '</fieldset>'],
    [`<fieldset aria-label="${'Details '.repeat(50)}Employer">`, '</fieldset>'],
    [`<fieldset aria-labelledby="owner"><span id="owner">${'Details '.repeat(50)}Employer</span>`, '</fieldset>'],
    [`<fieldset><legend>${'Details '.repeat(50)}Employer</legend>`, '</fieldset>'],
  ])('keeps a named professional owner authoritative inside a personal form', (open, close) => {
    const { F, document, window } = page(`<form><h2>Personal information</h2>${open}<label for="city">City</label><input id="city" autocomplete="address-level2">${close}</form>`);
    nativeFieldReading(window);
    const city = F.collect(document).find((entry: any) => entry.element.id === 'city');
    expect(F.answerFor(city, { ...kit, answers: [] })).toBeNull();
  });

  it.each([
    ['<fieldset aria-label="Personal information">', '</fieldset>'],
    ['<section aria-labelledby="owner"><span id="owner">Informazioni personali</span>', '</section>'],
    ['<fieldset><legend>Informations personnelles</legend>', '</fieldset>'],
  ])('retains explicit personal section ownership without a heading', (open, close) => {
    const { F, document, window } = page(`<form>${open}<label for="city">City</label><input id="city" autocomplete="address-level2">${close}</form>`);
    nativeFieldReading(window);
    const city = F.collect(document).find((entry: any) => entry.element.id === 'city');
    expect(F.answerFor(city, { ...kit, answers: [] })).toEqual({ value: 'Como', family: 'city' });
  });

  it.each([
    ['<fieldset aria-label="Luogo di nascita">', '</fieldset>'],
    ['<section aria-labelledby="owner"><span id="owner">Lieu de naissance</span>', '</section>'],
    ['<fieldset><legend>Place of birth</legend>', '</fieldset>'],
    ['<div role="group" aria-label="Geburtsort">', '</div>'],
  ])('does not use residence for a birthplace owned by a named section', (open, close) => {
    const { F, document, window } = page(`<form><h2>Personal information</h2>${open}<label for="city">City</label><input id="city" autocomplete="address-level2">${close}</form>`);
    nativeFieldReading(window);
    const city = F.collect(document).find((entry: any) => entry.element.id === 'city');
    expect(F.answerFor(city, { ...kit, answers: [] })).toBeNull();
  });

  it('stops on the review page with «Conferma e applica» and never presses it', async () => {
    const { F, document } = page(`<form><h2>Esamina la tua candidatura</h2><p>Inviando la candidatura accetto il JOIN Termini.</p>
      <button type="button"><span>Indietro</span></button><button type="submit"><span>Conferma e applica</span></button></form>`);
    let pressed = 0;
    document.querySelector('button[type="submit"]')!.addEventListener('click', () => { pressed += 1; });
    await run(F, document);
    const state = F.pageState(document, { sawForm: true });
    expect(state.kind).toBe('final');
    expect(F.textOf(state.final)).toBe('Conferma e applica');
    expect(pressed).toBe(0);
  });

  it('recognizes RhB Senden without pressing it and confirms the offer-title receipt', async () => {
    const { F, document } = page('<form><button type="submit">Senden</button></form>');
    let pressed = 0;
    document.querySelector('button')!.addEventListener('click', () => { pressed += 1; });
    await run(F, document);
    expect(F.pageState(document, { sawForm: true }).kind).toBe('final');
    expect(pressed).toBe(0);
    const receipt = page('<p role="status">Ihre persönlichen Angaben wurden gespeichert. Ihre Bewerbung auf das Stellenangebot TEST-42 – Pflegefachperson (80%) wurde erfolgreich gesendet.</p><a href="/apply">Auf diese Stelle bewerben</a>');
    expect(receipt.F.pageState(receipt.document, { sawForm: true }).kind).toBe('confirmed');
    const refused = page('<p>Ihre Bewerbung auf das Stellenangebot TEST-42 wurde nicht gesendet.</p>');
    expect(refused.F.pageState(refused.document, { sawForm: true }).kind).not.toBe('confirmed');
  });

  it('knows JOIN’s «verify your e-mail» page after the send, never the e-mail step of the form', () => {
    const waiting = page('<main><p>Completare la domanda</p><h1>Verificare l\'indirizzo e-mail</h1><button type="button">Reinvio della mail di verifica</button></main>');
    expect(waiting.F.pageState(waiting.document, { sawForm: true }).kind).toBe('verify');
    // German puts the verb first (review of #10771).
    const german = page('<main><h1>Fast geschafft</h1><p>Bitte verifizieren Sie Ihre E-Mail-Adresse.</p></main>');
    expect(german.F.pageState(german.document, { sawForm: true }).kind).toBe('verify');
    const form = page(`<form><h2>Verificare l'indirizzo e-mail</h2><div role="group"><label for="email">Email</label><input id="email" type="email" required></div>${continueButtons}</form>`);
    expect(form.F.pageState(form.document, { sawForm: true }).kind).toBe('step');
  });

  it('reads JOIN’s refusal and a confirmation', () => {
    expect(page('<div role="status">Non siamo riusciti a inviare la tua candidatura. Riprova.</div>').F.pageState(page('<div>Non siamo riusciti a inviare la tua candidatura. Riprova.</div>').document).kind).toBe('refused');
    const done = page('<h1>Grazie per la tua candidatura!</h1>');
    expect(done.F.pageState(done.document).kind).toBe('confirmed');
    for (const text of ['Du hast dich erfolgreich auf diese Stelle beworben.', 'Sie haben sich erfolgreich beworben.', 'Deine Bewerbung wurde erfolgreich übermittelt.', 'You have successfully applied for this job.', 'Vous avez postulé avec succès.', 'Ti sei candidato con successo.', 'La ringraziamo per la sua candidatura']) {
      const shown = page(`<p>${text}</p>`);
      expect(shown.F.pageState(shown.document).kind, text).toBe('confirmed');
    }
    const mixed = page('<p>La ringraziamo per la sua candidatura. Non siamo riusciti a inviare la tua candidatura. Riprova.</p>');
    expect(mixed.F.pageState(mixed.document).kind).toBe('refused');
    // Review of #10980: a page's prose about other applicants is no confirmation.
    const prose = 'Es haben sich erfolgreich auf diese Stelle beworben: 12 Personen.';
    expect(CONFIRM_RE.test(prose)).toBe(false);
    const posting = page(`<main><h1>Bäcker:in</h1><p>${prose}</p><a href="https://ohws.prospective.ch/public/v1/redirect/x/ats/">Jetzt bewerben</a></main>`);
    expect(posting.F.pageState(posting.document).kind).toBe('posting');
  });
});

// Coop, 2026-10-02: «Jetzt bewerben» opens SuccessFactors in a new tab (target=_blank).
describe('fill extension: the tab the start link opens', () => {
  const backgroundSource = readFileSync(resolve(extension, 'background.js'), 'utf8');
  const START = 'https://ohws.prospective.ch/public/v1/redirect/20d53107-db26-4a35-8f4c-b4d15bb4bb31/ats/';

  /** background.js on a fake `chrome`: session storage and the listeners it registers. */
  function worker(
    store = new Map<string, any>([['loadedFingerprint', 'loaded']]),
    sendToQueue: (...args: any[]) => Promise<any> = async () => ({ ok: true }),
    queueTabs: Array<{ id: number; url: string }> = [],
  ) {
    const listeners: Record<string, Array<(...args: any[]) => any>> = { created: [], message: [] };
    const on = (name: string) => ({ addListener: (listener: any) => (listeners[name] ||= []).push(listener) });
    const chrome = {
      storage: {
        session: {
          async get(key: string | null) {
            if (key === null) return Object.fromEntries(store);
            return store.has(key) ? { [key]: store.get(key) } : {};
          },
          async set(values: Record<string, any>) { for (const [key, value] of Object.entries(values)) store.set(key, value); },
          async remove(keys: string | string[]) { for (const key of [keys].flat()) store.delete(key); },
        },
        local: { async get() { return {}; }, async set() {} },
      },
      tabs: { onCreated: on('created'), onUpdated: on('updated'), onRemoved: on('removed'), async query() { return queueTabs; }, async get() { return null; }, async create() { return { id: 99 }; }, async update() {}, async sendMessage(tabId: number, message: any) { return sendToQueue(tabId, message); } },
      runtime: { onMessage: on('message'), onStartup: on('startup'), onInstalled: on('installed'), getURL: (file: string) => file, getManifest: () => ({ content_scripts: [{ matches: [], js: [] }] }), reload() {} },
      alarms: { async get() { return {}; }, create() {}, onAlarm: on('alarm') },
      scripting: { async executeScript() { return []; } },
    };
    vm.runInNewContext(backgroundSource, { chrome, URL, Date, Number, String, Promise, setTimeout, console, crypto, TextEncoder, btoa, fetch: async () => ({ ok: false }) });
    const message = (msg: any, tabId: number) => new Promise((done) => listeners.message[0](msg, { tab: { id: tabId } }, done));
    const created = (tab: any) => listeners.created[0](tab);
    const updated = (tabId: number, info: any) => listeners.updated[0](tabId, info, { id: tabId, url: info.url || '' });
    return { store, message, created, updated };
  }

  it('gives the order’s kit to the apply tab only, once per start click', async () => {
    const { store, message, created } = worker();
    store.set('tab:1', { kit: { orderId: 'o', applyUrl: 'https://jobs.coopjobs.ch/offene-stellen/x/20d53107-db26-4a35-8f4c-b4d15bb4bb31' }, state: 'filling', openedAt: Date.now() });
    // A popup before any start click: nothing.
    await created({ id: 2, openerTabId: 1, pendingUrl: START });
    expect(store.has('tab:2')).toBe(false);
    await message({ type: 'mark', startedAt: Date.now(), startUrl: START }, 1);
    // Another link of the posting first (a social page), then the apply tab, then a second popup.
    await created({ id: 3, openerTabId: 1, pendingUrl: 'https://www.instagram.com/coop.jobs/' });
    await created({ id: 4, openerTabId: 1, pendingUrl: START });
    await created({ id: 5, openerTabId: 1, pendingUrl: START });
    expect(store.has('tab:3')).toBe(false);
    expect(store.get('tab:4')).toMatchObject({ kit: { orderId: 'o' }, openedFrom: 1 });
    expect(store.has('tab:5')).toBe(false);
    // Not even a popup whose address Chrome does not know yet, once the start is used up.
    await created({ id: 6, openerTabId: 1, pendingUrl: '' });
    expect(store.has('tab:6')).toBe(false);
  });

  it('waits for the address of a tab Chrome does not know yet, and adopts only the one that is the link', async () => {
    // Review of #10980: an apply tab created with no address, then an unrelated popup.
    const { store, message, created, updated } = worker();
    store.set('tab:1', { kit: { orderId: 'o', applyUrl: 'https://jobs.coopjobs.ch/x' }, state: 'filling' });
    await message({ type: 'mark', startedAt: Date.now(), startUrl: START }, 1);
    await created({ id: 4, openerTabId: 1, pendingUrl: '' });
    await created({ id: 5, openerTabId: 1, pendingUrl: '' });
    expect(store.has('tab:4') || store.has('tab:5')).toBe(false);
    await updated(5, { url: 'https://www.pastahr.com/privacy', status: 'loading' });
    expect(store.has('tab:5')).toBe(false);
    expect(store.get('tab:1').startUrl).toBe(START);
    await updated(4, { url: START, status: 'loading' });
    expect(store.get('tab:4')).toMatchObject({ kit: { orderId: 'o' }, openedFrom: 1 });
    expect(store.has('tab:5')).toBe(false);
    // A start control with no link: no tab is ever adopted.
    const button = worker();
    button.store.set('tab:1', { kit: { orderId: 'o', applyUrl: 'https://jobs.coopjobs.ch/x' }, state: 'filling' });
    await button.message({ type: 'mark', startedAt: Date.now(), startUrl: '' }, 1);
    await button.created({ id: 2, openerTabId: 1, pendingUrl: START });
    expect(button.store.has('tab:2')).toBe(false);
  });

  it('remembers a waiting tab across a service worker restart', async () => {
    // Review of #10980: the opener of a tab with no address yet is not only in memory.
    const first = worker();
    first.store.set('tab:1', { kit: { orderId: 'o', applyUrl: 'https://jobs.coopjobs.ch/x' }, state: 'filling' });
    await first.message({ type: 'mark', startedAt: Date.now(), startUrl: START }, 1);
    await first.created({ id: 4, openerTabId: 1, pendingUrl: '' });
    expect(first.store.has('tab:4')).toBe(false);
    // The worker restarts: a new background.js on the same session storage.
    const restarted = worker(first.store);
    await restarted.updated(4, { url: START, status: 'loading' });
    expect(restarted.store.get('tab:4')).toMatchObject({ kit: { orderId: 'o' }, openedFrom: 1 });
    expect(restarted.store.get('tab:1')).toMatchObject({ kit: { orderId: 'o' }, state: 'filling' });
    expect(restarted.store.has('awaiting:4')).toBe(false);
  });

  it('never takes a start that is not a time', async () => {
    const { store, message, created } = worker();
    store.set('tab:1', { kit: { orderId: 'o', applyUrl: 'https://jobs.coopjobs.ch/x' }, state: 'filling' });
    await message({ type: 'mark', startedAt: 'soon', startUrl: START }, 1);
    await created({ id: 2, openerTabId: 1, pendingUrl: START });
    expect(store.has('tab:2')).toBe(false);
  });

  it('keeps the portal tab retryable until the owner queue acknowledges the sent status', async () => {
    const queued: Array<{ tabId: number; requestId?: string }> = [];
    const replies = [{ ok: false, error: 'admin_action_failed' }, { ok: true }];
    const { store, message } = worker(undefined, async (tabId, payload) => {
      queued.push({ tabId, requestId: payload.requestId });
      return replies.shift();
    });
    store.set('tab:1', {
      kit: { orderId: 'cippa', applyUrl: 'https://careers.example.ch/apply' },
      queueTabId: 9, state: 'filling',
    });
    const failed = await message({ type: 'status', status: 'submitted', requestId: 'receipt-1' }, 1);
    expect(failed).toMatchObject({ ok: false, error: 'admin_action_failed' });
    expect(store.get('tab:1').state).toBe('filling');

    const retried = await message({ type: 'status', status: 'submitted', requestId: 'receipt-2' }, 1);
    expect(retried).toMatchObject({ ok: true });
    expect(store.get('tab:1').state).toBe('submitted');
    expect(queued).toEqual([{ tabId: 9, requestId: 'receipt-1' }, { tabId: 9, requestId: 'receipt-2' }]);
  });

  it('finds a replacement owner queue tab when the original tab was closed', async () => {
    const sent: number[] = [];
    const { store, message } = worker(undefined, async (tabId) => {
      sent.push(tabId);
      if (tabId === 9) throw new Error('No tab with id: 9');
      return { ok: true };
    }, [{ id: 12, url: 'https://frontaliereticino.ch/gestione-contenuti-xk9mp2q/?order=cippa' }]);
    store.set('tab:1', {
      kit: { orderId: 'cippa', applyUrl: 'https://careers.example.ch/apply' },
      queueTabId: 9, state: 'filling',
    });

    const result = await message({ type: 'status', status: 'submitted', requestId: 'receipt-after-reopen' }, 1);

    expect(result).toEqual({ ok: true });
    expect(store.get('tab:1').state).toBe('submitted');
    expect(sent).toEqual([9, 12]);
  });
});

// Owner request 2026-10-01: generic, not per site. The extension reads the
// fields with the runner's own reading (runner-fields.js, generated from
// lib/portal/fields.mjs), so the questions the runner recorded match on any portal.
describe('fill extension: the runner’s reading on any portal', () => {
  it('ships the runner’s field reading as generated from fields.mjs', () => {
    // Plain Node renders it: a test bundler may print the function differently.
    const check = spawnSync(process.execPath, [resolve(extension, 'build-runner-fields.mjs'), '--check'], { encoding: 'utf8' });
    expect(`${check.status} ${check.stdout}${check.stderr}`.trim()).toBe('0 runner-fields.js up to date');
    expect(resolve(RUNNER_FIELDS_PATH)).toBe(resolve(extension, 'runner-fields.js'));
  });

  it('keeps runner ownership aligned for required marketing and role-form shell controls', () => {
    const { window, read } = runnerPage(`<header><form>
      <input name="newsletter" required>
      <input name="notizie">
      <input name="jobbenachrichtigung">
    </form></header>
    <div role="form">
      <select id="languageDropdown"><option value="en">English</option></select>
      <button type="button">🌙</button>
    </div>`, 'https://jobs.example.ch/apply');
    const snapshot = read();
    const newsletter = snapshot.fields.find((field: any) => field.name === 'newsletter');
    const marketing = snapshot.fields.filter((field: any) => ['notizie', 'jobbenachrichtigung'].includes(field.name));
    const language = snapshot.fields.find((field: any) => field.domId === 'languageDropdown');
    const theme = snapshot.buttons.find((button: any) => button.text === '🌙');

    expect(newsletter).toMatchObject({ required: true });
    expect(newsletter).not.toHaveProperty('chrome');
    expect(marketing).toHaveLength(2);
    expect(marketing).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'notizie', chrome: true }),
      expect.objectContaining({ name: 'jobbenachrichtigung', chrome: true }),
    ]));
    expect(language).toBeDefined();
    expect(language).not.toHaveProperty('chrome');
    expect(theme).toBeDefined();
    expect(theme).not.toHaveProperty('chrome');
    window.close();
  });

  it('uses a numeric aria-valuenow when a Workday spinbutton value is nonnumeric', () => {
    const { window, read } = runnerPage(`<div data-automation-id="applyFlowPage">
      <div data-automation-id="dateInputWrapper">
        <div data-automation-id="formField-startDate"><label>From*</label>
          <input role="spinbutton" aria-label="Month" value="March" aria-valuenow="3">
          <input role="spinbutton" aria-label="Year" value="2024" aria-valuenow="2024">
        </div>
      </div>
    </div>`, 'https://jobs.example.ch/apply');
    expect(read().fields.find((field: any) => field.widget === 'workday-date')).toMatchObject({ value: '03/2024' });
    window.close();
  });

  it('keeps an Italian apply link ahead of the field snapshot budget', () => {
    const navigation = Array.from({ length: 60 }, (_, index) => `<button type="button">Action ${index}</button>`).join('');
    const { window, read } = runnerPage(`${navigation}<a class="btn" href="/apply">Applica ora</a>`, 'https://jobs.example.ch/posting/example');
    expect(read().buttons.map((button: any) => button.text)).toContain('Applica ora');
    window.close();

    const ordinary = runnerPage(`${navigation}<a class="btn" href="/apply">Si applica il CCL</a>`, 'https://jobs.example.ch/posting/example');
    expect(ordinary.read().buttons.map((button: any) => button.text)).not.toContain('Si applica il CCL');
    ordinary.window.close();
  });

  it('does not divert ordinary application copy or hidden challenge templates to captcha', () => {
    const { read } = runnerPage('<form><label>Name<input name="name" required></label><p>Our help text says checking your browser can take a moment.</p><div id="challenge-stage" hidden></div></form>', 'https://jobs.example.ch/apply');
    expect(read().captcha).toBe(false);
  });

  it('treats SuccessFactors’ French empty picklist as a select in both extension paths', async () => {
    const { F, document, read } = runnerPage(`<form>
      <label for="nationality">Nationalité *</label>
      <input id="nationality" type="text" role="combobox" value="Aucune sélection" aria-owns="nat:_listSelect" aria-required="true">
      <ul id="nat:_listSelect" role="listbox"></ul>
      <button type="button">Suivant</button>
    </form>`, 'https://career2.successfactors.eu/portalcareer');
    const input = document.getElementById('nationality') as HTMLInputElement;
    const list = document.getElementById('nat:_listSelect')!;
    input.addEventListener('click', () => {
      list.innerHTML = '<li role="option">Aucune sélection</li><li role="option">Italie</li>';
      list.querySelectorAll('[role="option"]').forEach((option) => option.addEventListener('click', () => {
        input.value = option.textContent || '';
        list.innerHTML = '';
      }));
    });
    const field = read().fields.find((item: any) => /Nationalité/.test(item.label));
    expect(field).toMatchObject({ kind: 'combobox', selectLike: true, ownedList: 'nat:_listSelect' });
    const result = await F.fillPage(document, {
      ...kit,
      identity: { ...kit.identity, firstName: '', lastName: '', email: '', phone: '' },
      answers: [{ question: field.label, answer: 'Italie', source: 'answers' }],
    }, { getFile: async () => null, attempts: new WeakMap() });
    expect(input.value).toBe('Italie');
    expect(result.missing).toEqual([]);
  });

  it('treats a required owned SuccessFactors list as a select in both extension paths without prompt decoration', async () => {
    const { F, document, read } = runnerPage(`<form>
      <label for="permit" data-required>Do you hold a valid work permit for Switzerland?</label>
      <input id="permit" type="text" role="combobox" aria-controls="permit-popup permit-list" aria-owns="permit-list">
      <div id="permit-popup"></div>
      <ul id="permit-list" role="listbox"></ul>
    </form>`, 'https://career5.successfactors.eu/careers');
    const field = read().fields.find((item: any) => /^Do you hold a valid work permit for Switzerland\?/.test(item.label));
    expect(field).toMatchObject({
      kind: 'combobox',
      required: true,
      selectLike: true,
      ownedList: 'permit-list',
    });
    const input = document.getElementById('permit') as HTMLInputElement;
    const list = document.getElementById('permit-list')!;
    input.addEventListener('click', () => {
      list.innerHTML = '<li role="option">Yes</li><li role="option">No</li>';
      list.querySelectorAll('[role="option"]').forEach((option) => option.addEventListener('click', () => {
        input.value = option.textContent || '';
        list.innerHTML = '';
      }));
    });
    const result = await F.fillPage(document, {
      ...kit,
      answers: [{ question: field.label, answer: 'Yes', source: 'answers' }],
    }, { getFile: async () => null, attempts: new WeakMap() });
    expect(input.value).toBe('Yes');
    expect(result.missing).toEqual([]);
  });

  it('recognizes a branded SuccessFactors lazy picklist with marker-only requiredness', async () => {
    const { F, document, read } = runnerPage(`<form>
      <label for="permit">Do you hold a valid work permit for Switzerland? (erforderlich)</label>
      <input id="permit" type="text" role="combobox" aria-controls="popup permit-list" aria-owns="permit-list">
      <div id="popup"><li role="option">Wrong popup</li></div><ul id="permit-list" role="listbox"></ul>
      <label for="optional">Optional source</label>
      <input id="optional" type="text" role="combobox" aria-controls="optional-list">
      <ul id="optional-list" role="listbox"></ul>
    </form>`, 'https://careers.example.ch/talentcommunity/apply/1448418433/?locale=en_US');
    const field = read().fields.find((item: any) => /^Do you hold a valid work permit for Switzerland\?/.test(item.label));
    expect(field).toMatchObject({
      kind: 'combobox',
      required: true,
      selectLike: true,
      ownedList: 'permit-list',
    });
    expect(read().fields.find((item: any) => item.label === 'Optional source')).toMatchObject({ selectLike: false, required: false });
    const input = document.getElementById('permit') as HTMLInputElement;
    const list = document.getElementById('permit-list')!;
    input.addEventListener('click', () => {
      list.innerHTML = '<li role="option">Yes</li><li role="option">No</li>';
      list.querySelectorAll('[role="option"]').forEach((option) => option.addEventListener('click', () => {
        input.value = option.textContent || '';
        list.innerHTML = '';
      }));
    });
    const result = await F.fillPage(document, {
      ...kit,
      channelType: 'successfactors',
      answers: [{ question: field.label, answer: 'Yes', source: 'answers' }],
    }, { getFile: async () => null, attempts: new WeakMap() });
    expect(input.value).toBe('Yes');
    expect(result.missing).toEqual([]);
  });

  it('types into a required non-SuccessFactors ARIA autocomplete', async () => {
    const { F, document, read } = runnerPage(`<form><h2>Personal information</h2>
      <label for="city">City</label>
      <div><div><input id="city" type="text" role="combobox" class="rcmpaginatedselectinput" aria-controls="city-options" aria-required="true"></div></div>
      <ul id="city-options" role="listbox"></ul>
    </form>`, 'https://jobs.example.ch/apply');
    const field = read().fields.find((item: any) => item.label === 'City');
    expect(field).toMatchObject({ kind: 'combobox', required: true, selectLike: false, ownedList: 'city-options' });
    const input = document.getElementById('city') as HTMLInputElement;
    const list = document.getElementById('city-options')!;
    input.addEventListener('input', () => {
      list.innerHTML = '<li role="option">Como</li>';
      list.querySelector('[role="option"]')!.addEventListener('click', () => { input.value = 'Como'; list.innerHTML = ''; });
    });
    const result = await F.fillPage(document, {
      ...kit,
      answers: [{ question: field.label, answer: 'Como', source: 'answers' }],
    }, { getFile: async () => null, attempts: new WeakMap() });
    expect(input.value).toBe('Como');
    expect(result.missing).toEqual([]);
  });

  /** A page with the runner's reading and the engine, every element laid out as in a browser. */
  function runnerPage(html: string, url: string) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url, runScripts: 'outside-only' });
    dom.window.Element.prototype.getBoundingClientRect = function rect() {
      return { width: 20, height: 20, top: 0, left: 0, right: 20, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };
    (dom.window as any).CSS = { escape: (value: string) => String(value).replace(/["\\\]]/g, (match) => `\\${match}`) };
    dom.window.eval(runnerFieldsSource);
    dom.window.eval(applyControlSource);
    dom.window.eval(fillerSource);
    return { window: dom.window, document: dom.window.document, F: (dom.window as any).CompilaCandidatura, read: (dom.window as any).CompilaRunnerFields };
  }

  const portals: Array<[string, string, string]> = [
    ['Greenhouse', 'https://boards.greenhouse.io/acme/jobs/1', `<form>
      <div class="field"><label for="first_name">First Name <span class="asterisk">*</span></label><input id="first_name" name="job_application[first_name]" type="text" aria-required="true"></div>
      <div class="field"><label for="last_name">Last Name <span class="asterisk">*</span></label><input id="last_name" name="job_application[last_name]" type="text" aria-required="true"></div>
      <div class="field"><label>Are you legally authorized to work in Switzerland? *
        <select id="q_permit" name="job_application[answers_attributes][0][boolean_value]"><option value="">--</option><option value="1">Yes</option><option value="0">No</option></select></label></div>
      <div class="field"><label for="q_notice">What is your notice period? *</label><textarea id="q_notice" name="job_application[answers_attributes][1][text_value]"></textarea></div>
      <input type="submit" value="Submit Application"></form>`],
    ['Workday', 'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/1/apply', `<div data-automation-id="applyFlowPage">
      <div data-automation-id="formField-legalNameSection_firstName"><label id="lbl-fn" for="input-fn">Given Name(s)<abbr title="required">*</abbr></label><input id="input-fn" data-automation-id="legalNameSection_firstName" aria-required="true"></div>
      <div data-automation-id="formField-legalNameSection_lastName"><label id="lbl-ln" for="input-ln">Family Name<abbr title="required">*</abbr></label><input id="input-ln" data-automation-id="legalNameSection_lastName" aria-required="true"></div>
      <div><span id="q-salary">Desired salary (CHF per year)</span><input id="input-salary" aria-labelledby="q-salary"></div>
      <button data-automation-id="bottom-navigation-next-button">Save and Continue</button></div>`],
    ['Personio', 'https://acme.jobs.personio.de/job/1', `<form>
      <div><span>Gehaltsvorstellung*</span><div><input name="salary_expectations" type="text"></div></div>
      <fieldset><legend>Haben Sie einen Führerschein?*</legend>
        <label><input type="radio" name="driving" value="ja"> Ja</label><label><input type="radio" name="driving" value="nein"> Nein</label></fieldset>
      <button type="submit">Bewerbung absenden</button></form>`],
    ['Lever', 'https://jobs.lever.co/acme/1/apply', `<form><ul>
      <li class="application-question custom-question"><div class="application-label full-width text">Please, add a brief comment on your experience and qualifications<span class="required">✱</span></div>
        <div class="application-field full-width"><textarea name="cards[a][field0]" aria-label="[Default] Comment" required></textarea></div></li>
      <li class="application-question custom-question"><label><div class="application-label full-width">Expected pay rate per session<span class="required">✱</span></div>
        <div class="application-field full-width"><select name="cards[b][field0]" aria-label="[General] Salary" required><option value="">Select...</option><option value="CHF 50">CHF 50</option><option value="CHF 80">CHF 80</option></select></div></label></li>
      </ul><button type="button">Submit application</button></form>`],
  ];

  // Review of #10785: the runner also reads Workday's listbox buttons and «selectinput» search boxes.
  it('fills Workday’s listbox buttons and search-select boxes as the runner reads them', async () => {
    const { F, document, read } = runnerPage(`<div data-automation-id="applyFlowPage">
      <div data-automation-id="formField-source"><label id="lbl-src" for="src">How did you hear about us?<abbr title="required">*</abbr></label>
        <button id="src" type="button" aria-haspopup="listbox" aria-required="true" aria-labelledby="lbl-src">Select One</button></div>
      <section aria-label="Personal information">
        <div data-automation-id="formField-country"><label for="country">Country of residence<abbr title="required">*</abbr></label>
          <input id="country" type="search" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="ms1" aria-required="true"></div>
      </section>
      <div id="pills"></div><div id="popup"></div>
      <input type="search" id="site-search" placeholder="Search jobs">
      <button type="button" data-automation-id="bottom-navigation-next-button">Save and Continue</button></div>`, 'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/1/apply');
    const popup = document.getElementById('popup')!;
    const button = document.getElementById('src')!;
    const country = document.getElementById('country') as HTMLInputElement;
    let countryPresses = 0;
    const open = (labels: string[], choose: (label: string) => void) => {
      popup.innerHTML = '<div role="listbox">' + labels.map((label) => '<div role="option">' + label + '</div>').join('') + '</div>';
      popup.querySelectorAll('[role="option"]').forEach((option) => option.addEventListener('click', () => { choose(option.textContent || ''); popup.innerHTML = ''; }));
    };
    button.addEventListener('click', () => open(['Job board', 'LinkedIn', 'Referral'], (label) => { button.textContent = label; }));
    country.addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key !== 'Enter') return;
      open(['Switzerland', 'Swaziland'].filter((name) => name.toLowerCase().startsWith(country.value.toLowerCase().slice(0, 3))), (label) => {
        // Workday can consume the first synthetic option press while it redraws
        // the popup. The extension must reopen once and verify the committed pill.
        if (countryPresses++ === 0) return;
        document.getElementById('pills')!.innerHTML = '<div data-uxi-widget-type="selectinputlistitem" data-uxi-multiselect-id="ms1">' + label + '</div>';
        country.value = '';
      });
    });
    // The runner's pass: its labels for the two required fields.
    const fields = read().fields.filter((field: any) => field.required);
    expect(fields.map((field: any) => field.kind).sort()).toEqual(['listbox', 'text']);
    const answers = fields.map((field: any) => ({ question: field.label, answer: field.kind === 'listbox' ? 'LinkedIn' : 'Switzerland', source: 'answers' }));
    const entries = F.collect(document);
    // The site's own job search is no question.
    expect(entries.some((entry: any) => entry.element.id === 'site-search')).toBe(false);
    const portalKit = {
      ...kit,
      identity: { ...kit.identity, address: { ...kit.identity.address, country: 'Switzerland' } },
      answers,
    };
    const result = await F.fillPage(document, portalKit, { getFile: async () => null, attempts: new WeakMap() });
    expect(button.textContent).toBe('LinkedIn');
    expect(document.getElementById('pills')!.textContent).toBe('Switzerland');
    expect(result.missing).toEqual([]);
  });

  for (const [portal, url, html] of portals) {
    it(`answers every field the runner answered, on a ${portal}-style form`, async () => {
      const { F, document, read } = runnerPage(html, url);
      const runnerFields = read().fields.filter((field: any) => field.kind !== 'file');
      expect(runnerFields.length).toBeGreaterThan(1);
      // The runner's pass: an answer per field, recorded under the runner's label.
      const sample = (field: any) => {
        const options = (field.options || []).map((option: any) => option.label).filter((label: string) => label && !/^(--|select)/i.test(label));
        return options.length ? options[options.length - 1] : `Antwort ${field.id}`;
      };
      const answers = runnerFields.map((field: any) => ({ question: field.label, answer: sample(field), source: 'answers' }));
      const portalKit = { ...kit, identity: { ...kit.identity, firstName: '', lastName: '', fullName: '' }, answers };
      await F.fillPage(document, portalKit, { getFile: async () => null, attempts: new WeakMap() });
      for (const field of runnerFields) {
        const wanted = sample(field);
        const element = document.querySelector(`[data-aa-id="${field.id}"]`) as HTMLInputElement;
        const value = field.kind === 'radio'
          ? (document.querySelector(`input[name="${element.name}"]:checked`) as HTMLInputElement | null)?.value
          : element.tagName === 'SELECT' ? (element as unknown as HTMLSelectElement).selectedOptions[0]?.text : element.value;
        expect({ field: field.label, value }).toEqual({ field: field.label, value: field.kind === 'radio' ? wanted.toLowerCase() : wanted });
      }
    });
  }
});

describe('fill extension: other portals', () => {
  // TSMG on Lever (ordine reale 2026-10-01): custom questions carry Lever's own names
  // («[Default] Comment»), the runner records the question the candidate reads.
  it('answers Lever’s custom questions by the visible question, not Lever’s internal names', async () => {
    const { F, document } = page(`<form><ul>
      <li class="application-question"><label><div class="application-label">Full name<span class="required">✱</span></div>
        <div class="application-field"><input type="text" name="name" id="name" required></div></label></li>
      <li class="application-question custom-question"><div class="application-label full-width text">Please, add a brief comment on your experience and qualifications<span class="required">✱</span></div>
        <div class="application-field full-width"><textarea id="comment" name="cards[a][field0]" aria-label="[Default] Comment" required></textarea></div></li>
      <li class="application-question custom-question"><label><div class="application-label full-width">By clicking 'I agree,' you are confirming that you have read the Privacy Policy<span class="required">✱</span></div>
        <div class="application-field full-width"><select id="consent" name="cards[b][field0]" aria-label="[Default] Data Processing Consent" required><option value="">Select...</option><option value="I agree">I agree</option></select></div></label></li>
      <li class="application-question custom-question"><label><div class="application-label full-width">I would like to receive information about TSMG Academy<span class="required">✱</span></div>
        <div class="application-field full-width"><select id="academy" name="cards[c][field0]" aria-label="[Default] TSMG Academy" required><option value="">Select...</option><option value="Yes">Yes</option><option value="No">No</option></select></div></label></li>
      </ul><button type="button" id="btn-submit">Submit application</button></form>`, 'https://jobs.lever.co/tsmg/1/apply');
    const leverKit = { ...kit, answers: [
      { question: 'Full name✱', answer: 'Luigi Prova', source: 'identity' },
      { question: 'Please, add a brief comment on your experience and qualifications✱', answer: 'Madrelingua italiana, disponibile per la sessione.', source: 'answers' },
      { question: "By clicking 'I agree,' you are confirming that you have read the Privacy Policy", answer: 'I agree', source: 'consent' },
      { question: 'I would like to receive information about TSMG Academy', answer: 'No', source: 'rule' },
    ] };
    const comment = F.collect(document).find((entry: any) => entry.element.id === 'comment');
    expect(comment.label).toMatch(/^Please, add a brief comment on your experience and qualifications/);
    // A label wrapped around a select is its question, never its options.
    expect(F.collect(document).find((entry: any) => entry.element.id === 'academy').label).toMatch(/^I would like to receive information about TSMG Academy ?✱?$/);
    const result = await F.fillPage(document, leverKit, { getFile: async () => null, attempts: new WeakMap() });
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    expect(['name', 'comment', 'consent', 'academy'].map(value)).toEqual(['Luigi Prova', 'Madrelingua italiana, disponibile per la sessione.', 'I agree', 'No']);
    expect(result.missing).toEqual([]);
    expect(F.textOf(F.pageState(document, { sawForm: true }).final)).toBe('Submit application');
  });


  it('accepts the required terms, never a newsletter, and attaches the CV, never to an avatar', async () => {
    const { F, document } = page(`<form>
      <label><input type="checkbox" id="privacy" required> Ich akzeptiere die Datenschutzerklärung *</label>
      <label><input type="checkbox" id="news"> Newsletter abonnieren</label>
      <label for="cv">Lebenslauf *</label><input type="file" id="cv" accept=".pdf" required>
      <label for="avatar">Foto</label><input type="file" id="avatar" accept="image/png,.png,image/jpeg">
      <button type="button">Weiter</button></form>`, 'https://jobs.example.ch/apply');
    const [privacy, news, cv, avatar] = ['privacy', 'news', 'cv', 'avatar'].map((id) => F.collect(document).find((entry: any) => entry.element.id === id));
    expect(F.answerFor(privacy, kit)).toEqual({ check: true });
    expect(F.answerFor(news, kit)).toBeNull();
    expect(F.answerFor(cv, kit)).toEqual({ document: 'cv' });
    expect(F.answerFor(avatar, kit)).toBeNull();
    await F.fillEntry(privacy, { check: true }, { getFile: async () => null });
    expect((document.getElementById('privacy') as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById('news') as HTMLInputElement).checked).toBe(false);
  });

  it('opens Fincons’ hidden upload mode before assigning the CV', async () => {
    const { F, document, window } = page(`<style>.none{display:none}</style><form>
      <div class="form-group">
        <label for="resumator-resume-value">Resume *</label>
        <div id="resumator-resume-options"><a id="resumator-choose-upload" href="#">Attach resume</a></div>
        <div id="resumator-resume-upload-wrapper" class="none"><input id="resumator-resume-value" type="file"></div>
      </div>
    </form>`, 'https://fincons.applytojob.com/apply/O3FNxzBcRn/Senior-Frontend-Engineer-React');
    const input = document.getElementById('resumator-resume-value') as HTMLInputElement;
    const wrapper = document.getElementById('resumator-resume-upload-wrapper')!;
    Object.defineProperty(input, 'files', { value: null, writable: true, configurable: true });
    (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; };
    let opened = 0;
    document.getElementById('resumator-choose-upload')!.addEventListener('click', () => {
      opened += 1;
      wrapper.classList.remove('none');
    });
    const entry = F.collect(document).find((item: any) => item.element === input);
    const file = new window.File(['%PDF-1.4'], 'CV.pdf', { type: 'application/pdf' });
    const ok = await F.fillEntry(entry, { document: 'cv' }, { getFile: async () => file });
    expect({ ok, opened, fileName: input.files?.[0]?.name, fileCount: input.files?.length }).toEqual({ ok: true, opened: 1, fileName: 'CV.pdf', fileCount: 1 });
  });

  it('maps Fincons availability to its optional notice/start-date field', async () => {
    const { F, document } = page(`<form>
      <label for="resumator-questionnaire-q3021436">Notice Period / Earliest Available Start Date (optional)</label>
      <input id="resumator-questionnaire-q3021436" type="text">
    </form>`, 'https://fincons.applytojob.com/apply/O3FNxzBcRn/Senior-Frontend-Engineer-React');
    const input = document.getElementById('resumator-questionnaire-q3021436') as HTMLInputElement;
    const entry = F.collect(document).find((item: any) => item.element === input);
    const availabilityKit = { ...kit, answers: [], profile: { ...kit.profile, availability: '2026-11-01', salary: "CHF 100'000" } };
    expect(F.answerFor(entry, availabilityKit)).toEqual({ value: '2026-11-01', family: 'availability' });
    await F.fillPage(document, availabilityKit, { getFile: async () => null, attempts: new WeakMap() });
    expect(input.value).toBe('2026-11-01');

    const scheduleKit = { ...availabilityKit, profile: { ...availabilityKit.profile, availability: 'full time' } };
    expect(F.answerFor(entry, scheduleKit)).toBeNull();

    const salaryPage = page('<form><label for="salary">Desired salary (CHF per year)</label><input id="salary"></form>');
    const salaryInput = salaryPage.document.getElementById('salary') as HTMLInputElement;
    const salaryEntry = salaryPage.F.collect(salaryPage.document).find((item: any) => item.element === salaryInput);
    expect(salaryPage.F.answerFor(salaryEntry, availabilityKit)).toEqual({ value: "CHF 100'000", family: 'salary' });
  });

  it('assigns a CV even when the portal keeps the native input hidden', async () => {
    const { F, document, window } = page(`<style>.none{display:none}</style><form>
      <div class="form-group">
        <a id="resumator-choose-upload" href="#">Attach resume</a>
        <div id="resumator-resume-upload-wrapper" class="none"><input id="resumator-resume-value" type="file"></div>
      </div>
    </form>`, 'https://fincons.applytojob.com/apply/O3FNxzBcRn/Senior-Frontend-Engineer-React');
    const input = document.getElementById('resumator-resume-value') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: null, writable: true, configurable: true });
    (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; };
    let opened = 0;
    document.getElementById('resumator-choose-upload')!.addEventListener('click', () => { opened += 1; });
    const entry = F.collect(document).find((item: any) => item.element === input);
    const file = new window.File(['%PDF-1.4'], 'CV.pdf', { type: 'application/pdf' });
    const ok = await F.fillEntry(entry, { document: 'cv' }, { getFile: async () => file });
    expect({ ok, opened, fileName: input.files?.[0]?.name, fileCount: input.files?.length }).toEqual({ ok: true, opened: 1, fileName: 'CV.pdf', fileCount: 1 });
  });

  it('does not press an unrelated Choose jobs link before the upload control', async () => {
    const { F, document, window } = page(`<form><div class="form-group">
      <a id="choose-jobs" href="/jobs">Choose jobs</a>
      <a id="resumator-choose-upload" href="#">Attach resume</a>
      <input id="resumator-resume-value" type="file" style="display:none">
    </div></form>`, 'https://fincons.applytojob.com/apply/O3FNxzBcRn/Senior-Frontend-Engineer-React');
    const input = document.getElementById('resumator-resume-value') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: null, writable: true, configurable: true });
    (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; };
    const pressed: string[] = [];
    document.getElementById('choose-jobs')!.addEventListener('click', () => pressed.push('choose'));
    document.getElementById('resumator-choose-upload')!.addEventListener('click', () => pressed.push('upload'));
    const entry = F.collect(document).find((item: any) => item.element === input);
    const file = new window.File(['%PDF-1.4'], 'CV.pdf', { type: 'application/pdf' });
    const ok = await F.fillEntry(entry, { document: 'cv' }, { getFile: async () => file });
    expect({ ok, pressed, fileName: input.files?.[0]?.name }).toEqual({ ok: true, pressed: ['upload'], fileName: 'CV.pdf' });
  });

  it('uploads the CV and portfolio when the native label points at Workable SVG fallback text', async () => {
    const portfolioPrompt = 'A portfolio demonstrating relevant creative development and hands-on art direction experience across different formats is required.';
    const { F, document, window } = page(`<form>
      <label for="cv"><svg><desc>SVGs not supported by this browser.</desc></svg></label>
      <div id="resume-icon"><svg><text>SVGs not supported by this browser.</text></svg></div>
      <input id="cv" type="file" aria-describedby="resume-icon" name="Resume" required>
      <svg><desc id="upload-icon">SVGs not supported by this browser.</desc></svg>
      <input id="portfolio" type="file" aria-labelledby="upload-icon" aria-label="${portfolioPrompt}" required>
    </form>`, 'https://apply.workable.com/acme/j/example/apply/');
    nativeFieldReading(window);
    const docsKit = { ...kit, documents: { cv: { url: 'cv', fileName: 'CV.pdf' },
      extra: [{ slot: 'extra_1', label: 'Portfolio di direzione artistica', keywords: [] }] } };
    (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => this.files.push(file) }; };
    for (const [id, slot, fileName] of [['cv', 'cv', 'CV.pdf'], ['portfolio', 'extra_1', 'Portfolio.pdf']]) {
      const input = document.getElementById(id) as HTMLInputElement;
      Object.defineProperty(input, 'files', { value: null, writable: true });
      const entry = F.collect(document).find((item: any) => item.element === input);
      const answer = F.answerFor(entry, docsKit);
      expect(entry.label).toBe(id === 'cv' ? 'Resume' : portfolioPrompt);
      expect(answer).toEqual({ document: slot });
      if (id === 'portfolio') {
        const ambiguousKit = { ...docsKit, documents: { ...docsKit.documents, extra: [
          ...docsKit.documents.extra, { slot: 'extra_2', label: 'Portfolio fotografico', keywords: [] },
        ] } };
        expect(F.answerFor(entry, ambiguousKit)).toBeNull();
      }
      const file = new window.File(['%PDF-1.4'], fileName, { type: 'application/pdf' });
      expect(await F.fillEntry(entry, answer, { getFiles: async () => [file] })).toBe(true);
      expect(input.files?.[0]?.name).toBe(fileName);
    }
  });

  // Rolex 2026-10-02: the posting asks for school reports and aptitude test results besides the CV.
  it('attaches the requested documents to their own fields, and all of them to a generic attachments field', async () => {
    const { F, document, window } = page(`<form>
      <label for="cv">Curriculum vitae *</label><input type="file" id="cv" required>
      <label for="reports">Bulletins scolaires des 3 dernières années *</label><input type="file" id="reports" multiple required>
      <label for="eva">Résultats du test EVA</label><input type="file" id="eva">
      <label for="other">Autres documents</label><input type="file" id="other" multiple>
      <label for="photo">Photo</label><input type="file" id="photo">
      <button type="button">Suivant</button></form>`, 'https://jobs.example.ch/apply');
    const docsKit = {
      ...kit,
      documents: {
        cv: { url: 'https://signed/cv', fileName: 'CV.pdf' },
        extra: [
          { slot: 'extra_1', label: 'Bulletins des trois dernières années scolaires', kind: 'school_report', keywords: ['bulletin', 'bulletins'], files: [{ url: 'u1', fileName: 'B1.pdf' }, { url: 'u2', fileName: 'B2.pdf' }] },
          { slot: 'extra_2', label: 'Résultats du test EVA', kind: 'aptitude_test', keywords: ['EVA', 'evatech'], files: [{ url: 'u3', fileName: 'EVA.pdf' }] },
        ],
      },
    };
    const [cv, reports, eva, other, photo] = ['cv', 'reports', 'eva', 'other', 'photo'].map((id) => F.collect(document).find((entry: any) => entry.element.id === id));
    expect(F.answerFor(cv, docsKit)).toEqual({ document: 'cv' });
    expect(F.answerFor(reports, docsKit)).toEqual({ document: 'extra_1' });
    expect(F.answerFor(eva, docsKit)).toEqual({ document: 'extra_2' });
    expect(F.answerFor(other, docsKit)).toEqual({ document: 'extra_all' });
    expect(F.answerFor(photo, docsKit)).toBeNull();
    // Without requested documents nothing changes.
    expect(F.answerFor(reports, kit)).toBeNull();
    // Every file of the document in an input that takes several; the first one otherwise.
    // jsdom has no DataTransfer, and its inputs take only a real FileList: a minimal stand-in for Chrome's.
    (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; };
    for (const id of ['reports', 'eva']) Object.defineProperty(document.getElementById(id), 'files', { value: null, writable: true });
    const files = (names: string[]) => names.map((name) => new window.File(['%PDF-1.4'], name, { type: 'application/pdf' }));
    const getFiles = async (which: string) => (which === 'extra_1' ? files(['B1.pdf', 'B2.pdf']) : which === 'extra_2' ? files(['EVA.pdf']) : []);
    expect(await F.fillEntry(reports, { document: 'extra_1' }, { getFiles })).toBe(true);
    expect([...(document.getElementById('reports') as HTMLInputElement).files!].map((file) => file.name)).toEqual(['B1.pdf', 'B2.pdf']);
    expect(await F.fillEntry(eva, { document: 'extra_1' }, { getFiles })).toBe(true);
    expect([...(document.getElementById('eva') as HTMLInputElement).files!].map((file) => file.name)).toEqual(['B1.pdf']);
  });

  it('types identity fields by their meaning, the number without a prefix the field shows apart', async () => {
    const { F, document } = page(`<form>
      <label for="fn">Vorname</label><input id="fn" required>
      <label for="ln">Nachname</label><input id="ln" required>
      <label for="last">Last name</label><input id="last">
      <label for="company">Name des Unternehmens</label><input id="company">
      <div><div><button type="button" aria-haspopup="dialog">+39</button></div><input id="tel" type="tel" data-value="+39"></div>
      <label for="dob">Geburtsdatum</label><input id="dob" placeholder="TT.MM.JJJJ">
      <label for="plz">Postleitzahl</label><input id="plz">
      <label for="birthplace">Luogo di nascita</label><input id="birthplace">
      <button type="button">Weiter</button></form>`, 'https://jobs.example.ch/apply');
    const identity = { ...kit.identity, address: { ...kit.identity.address, postalCode: '22100' } };
    await F.fillPage(document, { ...kit, identity, answers: [], profile: { dateOfBirth: '1986-09-12' } }, { getFile: async () => null, attempts: new WeakMap() });
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    // German compounds count; a bare postal field has no residence provenance, and a place of birth is no date.
    expect(['fn', 'ln', 'last', 'company', 'tel', 'dob', 'plz', 'birthplace'].map(value)).toEqual(['Luigi', 'Prova', 'Prova', '', '333 1234567', '12.09.1986', '', '']);
    expect(F.parseDate('12/09/1986')).toEqual({ year: 1986, month: 9, day: 12 });
  });

  it('keeps English handy questions out of phone identity mapping', () => {
    const { F, document, window } = page(`<form>
      <label for="handy">Handy</label><input id="handy">
      <label for="skills">How handy are you with tools?</label><input id="skills">
      <label for="mobility-en">Are you mobile, willing to travel?</label><input id="mobility-en">
      <label for="mobility-de">Sind Sie mobil, bereit zu reisen?</label><input id="mobility-de">
    </form>`, 'https://jobs.example.ch/apply');
    const fields = F.collect(document);
    expect(F.answerFor(fields.find((entry: any) => entry.element.id === 'handy'), kit))
      .toEqual({ value: '+39 333 1234567', family: 'phone' });
    expect(F.answerFor(fields.find((entry: any) => entry.element.id === 'skills'), kit)).toBeNull();
    expect(F.answerFor(fields.find((entry: any) => entry.element.id === 'mobility-en'), kit)).toBeNull();
    expect(F.answerFor(fields.find((entry: any) => entry.element.id === 'mobility-de'), kit)).toBeNull();
    window.close();
  });

  it('keeps phone country and residence country separate from stale portal answers', async () => {
    const { F, document, window } = page(`<form><h2>Personal information</h2>
      <div role="group" aria-label="Telephone">
        <label for="phone-country">Land</label>
        <select id="phone-country"><option value="">Bitte wählen</option><option value="CH">Schweiz</option><option value="IT">Italien</option></select>
        <button type="button" aria-haspopup="dialog">+39</button>
        <label for="phone">Telefon</label><input id="phone" type="tel" data-value="+39">
      </div>
      <div role="group">
        <span>Adresse</span>
        <label for="residence-country">Land/Region des Wohnorts</label>
        <select id="residence-country"><option value="">Bitte wählen</option><option value="CH">Schweiz</option><option value="IT">Italien</option></select>
      </div>
      <button type="button">Weiter</button>
    </form>`, 'https://jobs.example.ch/apply');
    nativeFieldReading(window);
    const identity = {
      ...kit.identity,
      phone: '+39 324 0753275',
      location: 'Brescia, Italia',
      address: { ...kit.identity.address, city: 'Brescia', country: 'Italia' },
    };
    const result = await F.fillPage(document, {
      ...kit,
      identity,
      answers: [
        { question: 'Land', answer: 'Schweiz', source: 'answers' },
        { question: 'Telefon', answer: '+41 79 000 00 00', source: 'answers' },
        { question: 'Land/Region des Wohnorts', answer: 'Schweiz', source: 'answers' },
      ],
    }, { getFile: async () => null, attempts: new WeakMap() });
    expect(result.missing).toEqual([]);
    expect((document.getElementById('phone-country') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Italien');
    expect((document.getElementById('residence-country') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Italien');
    expect((document.getElementById('phone') as HTMLInputElement).value).toBe('324 0753275');
  });
});


it('uploads to the mandatory CV attachment instead of an optional profile importer', async () => {
  const { F, document, window } = page(`<form>
    <label for="parser">CV-Upload</label><input id="parser" type="file">
    <label for="cv">Curriculum vitae *</label><input id="cv" type="file" required>
  </form>`);
  for (const input of document.querySelectorAll('input')) Object.defineProperty(input, 'files', { value: null, writable: true, configurable: true });
  (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; };
  const file = new window.File(['%PDF-1.4'], 'CV.pdf', { type: 'application/pdf' });
  const result = await F.fillPage(document, kit, { getFile: async () => file, attempts: new WeakMap(), uploaded: new Set() });
  expect(result.failed).toEqual([]);
  expect((document.getElementById('parser') as HTMLInputElement).files).toBeNull();
  expect((document.getElementById('cv') as HTMLInputElement).files?.[0]?.name).toBe('CV.pdf');
});


it('does not reuse an old CV answer for a specifically labelled degree-certificate field', () => {
  const { F, document } = page('<form><label for="degree">Degree certificates</label><input type="file" id="degree" required></form>');
  const entry = F.collect(document)[0];
  const stale = { ...kit, answers: [{ question: 'CV · Degree certificates', answer: '[CV]', source: 'documents' }], documents: {} };
  expect(F.answerFor(entry, stale)).toBeNull();
});


it.each(['CV / Diploma', 'Resume / Degree certificates', 'Lebenslauf / Arbeitszeugnisse', 'CV / Diplômes'])('does not put a CV into a mixed specific-document field: %s', label => {
  const { F, document } = page(`<form><label for="degree">${label}</label><input type="file" id="degree" required></form>`);
  expect(F.answerFor(F.collect(document)[0], kit)).toBeNull();
});

it.each([true, false])('retries only the failed CV control when labels and names coincide (ids: %s)', async hasIds => {
  const { F, document, window } = page(`<form>
    <label>Curriculum vitae<input ${hasIds ? 'id="cv-one"' : ''} name="document" type="file" required></label>
    <label>Curriculum vitae<input ${hasIds ? 'id="cv-two"' : ''} name="document" type="file" required></label>
  </form>`);
  const inputs = [...document.querySelectorAll('input')];
  for (const input of inputs) Object.defineProperty(input, 'files', { value: null, writable: true, configurable: true });
  (window as any).DataTransfer = class { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; };
  const file = new window.File(['%PDF-1.4'], 'CV.pdf', { type: 'application/pdf' });
  let requests = 0;
  const options = { attempts: new WeakMap(), uploaded: new Set(), getFile: async () => { requests += 1; if (requests === 2) throw new Error('Temporary upload failure'); return file; } };
  const first = await F.fillPage(document, kit, options);
  expect(first.failed).toHaveLength(1);
  // Some widgets clear the original file input after a successful upload.
  (inputs[0] as any).files = [];
  const retry = await F.fillPage(document, kit, options);
  expect(retry.failed).toEqual([]);
  expect(requests).toBe(3);
  expect(options.uploaded.size).toBe(2);
  expect(inputs[1].files?.[0]?.name).toBe('CV.pdf');
});


describe('fill extension: optional purposes share the runner consent guard', () => {
  it.each([
    'I accept privacy and cookies',
    'I accept privacy and data sharing with partners',
    'Ich akzeptiere Datenschutz und Weitergabe an Partnerfirmen',
    'Accetto la privacy e la condivisione con i partner',
    'J accepte la confidentialité et le partage avec nos partenaires',
    'Accetto la privacy e la condivisione con terzi',
    'Ich akzeptiere Datenschutz und Weitergabe an Dritte',
    'J accepte la confidentialité et le partage avec des tiers',
    'I accept privacy and third party marketing',
    'I accept privacy and news\u00adletter',
  ])('leaves a required mixed consent to the candidate: %s', (label) => {
    const { document, F } = page(`<label><input id="mixedConsent" type="checkbox" required> ${label}</label>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'mixedConsent');
    expect(entry.required).toBe(true);
    expect(F.answerFor(entry, kit)).toBe(null);
    expect((document.getElementById('mixedConsent') as HTMLInputElement).checked).toBe(false);
  });
});


describe('fill extension: shared privacy-reading acknowledgement', () => {
  it.each([
    'Seleziona questa casella per confermare di aver letto l’Informativa sulla privacy per i candidati.',
    'Aktivieren Sie dieses Kontrollkästchen, um zu bestätigen, dass Sie die Datenschutzerklärung für Bewerber gelesen haben.',
    'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.',
    'Veuillez cocher cette case pour confirmer que vous avez pris connaissance de l’avis de confidentialité destiné aux candidats.',
    'Please check this box to acknowledge that you have read the Applicant Privacy Notice.',
  ])('checks the sole privacy-reading acknowledgement even without required metadata: %s', label => {
    const { document, F } = page(`<label><input id="privacyAck" type="checkbox"> ${label}</label>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(F.answerFor(entry, kit)).toEqual({ check: true });
  });

  it('keeps a native privacy label unresolved when another question representation is factual', () => {
    const label = 'Please check this box to acknowledge that you have read the Applicant Privacy Notice.';
    const { document, F } = page(`<label><input id="privacyAck" type="checkbox"> ${label}</label>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(F.answerFor({ ...entry, question: label, applicationQuestion: 'Country of residence' }, kit)).toBe(null);
  });

  it('fails closed when the injected field reader truncates contradictory privacy metadata', () => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const longEmailLabel = 'x'.repeat(296) + ' Email';
    const { window, document, F } = page('<label for="privacyAck">' + label
      + '</label><input id="privacyAck" type="checkbox" aria-label="' + longEmailLabel + '" required>');
    nativeFieldReading(window);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(entry.label).toBe(label);
    expect(entry.privacyMetadata).toMatchObject({ ariaLabel: 'x'.repeat(296) + ' Ema', privacyMetadataIncomplete: true });
    const markerOnlyEntry = { ...entry, labels: [label] };
    expect(F.answerFor({ ...markerOnlyEntry, privacyMetadata: { ...entry.privacyMetadata, privacyMetadataIncomplete: false } }, kit)).toEqual({ check: true });
    expect(F.answerFor(markerOnlyEntry, kit)).toBe(null);
    window.close();
  });

  it('fails closed when the native field reader loses an ARIA reference', () => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const { window, document, F } = page('<label for="privacyAck">' + label
      + '</label><input id="privacyAck" type="checkbox" aria-labelledby="missing-dob-label" required>');
    nativeFieldReading(window);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(entry.privacyMetadata).toMatchObject({ privacyMetadataIncomplete: true });
    expect(F.answerFor(entry, kit)).toBe(null);
    window.close();
  });

  it.each([
    '<span id="missing-dob-label"></span>',
    '<span id="missing-dob-label" aria-label="Email address"></span>',
  ])('fails closed when the native field reader sees an empty ARIA reference: %s', (target) => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const { window, document, F } = page('<label for="privacyAck">' + label
      + '</label><input id="privacyAck" type="checkbox" aria-labelledby="missing-dob-label" required>'
      + target);
    nativeFieldReading(window);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(entry.privacyMetadata).toMatchObject({ privacyMetadataIncomplete: true });
    expect(F.answerFor(entry, kit)).toBe(null);
    window.close();
  });

  it('fails closed when the fallback field reader loses an ARIA reference', () => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const { window, document, F } = page('<label for="privacyAck">' + label
      + '</label><input id="privacyAck" type="checkbox" aria-labelledby="missing-dob-label" required>');
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(entry.privacyMetadata).toMatchObject({ privacyMetadataIncomplete: true });
    expect(F.answerFor(entry, kit)).toBe(null);
    window.close();
  });

  it.each([
    '<span id="missing-dob-label"></span>',
    '<span id="missing-dob-label" aria-label="Email address"></span>',
  ])('fails closed when the fallback field reader sees an empty ARIA reference: %s', (target) => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const { window, document, F } = page('<label for="privacyAck">' + label
      + '</label><input id="privacyAck" type="checkbox" aria-labelledby="missing-dob-label" required>'
      + target);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(entry.privacyMetadata).toMatchObject({ privacyMetadataIncomplete: true });
    expect(F.answerFor(entry, kit)).toBe(null);
    window.close();
  });

  it('reads contradictory privacy metadata directly when the injected reader is unavailable', () => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const { window, document, F } = page('<label for="privacyAck">' + label
      + '</label><input id="privacyAck" type="checkbox" aria-description="Email" required>');
    expect((window as any).CompilaRunnerFields).toBeUndefined();
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(entry.privacyMetadata).toMatchObject({ ariaDescription: 'Email' });
    expect(F.answerFor(entry, kit)).toBe(null);
    window.close();
  });

  it.each(['false', 'No'])('does not overwrite an explicit negative privacy answer: %s', answer => {
    const label = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const { document, F } = page(`<label><input id="privacyAck" type="checkbox"> ${label}</label>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(F.answerFor(entry, { ...kit, answers: [...kit.answers, { question: label, answer, source: 'answers' }] })).toBe(null);
  });

  it.each([
    ['extra word', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates and agree to the terms.', {}],
    ['fact', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates and have 5 years of experience.', {}],
    ['visa id', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.', { name: 'visa1' }],
    ['optional purpose', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates for marketing.', {}],
    ['talent pool', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates for the talent pool.', {}],
    ['third party sharing', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates and share data with third parties.', {}],
    ['subscription', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates and agree to the subscription.', {}],
    ['country id', 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.', { name: 'country' }],
  ])('does not check a non-sole acknowledgement: %s', (_name, label, attrs) => {
    const attributeText = Object.entries(attrs).map(([key, value]) => `${key}="${value}"`).join(' ');
    const { document, F } = page(`<label><input id="privacyAck" type="checkbox" ${attributeText}> ${label}</label>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(F.answerFor(entry, kit)).toBe(null);
  });
});

describe('fill extension: owner-approved application defaults', () => {
  const consent = 'Dichiaro di aver letto e compreso la Dichiarazione sulla protezione dei dati dell’ente. Acconsento che i miei dati personali vengano trattati in conformità con tale Dichiarazione.';
  const retentionQuestion = 'Per quanto tempo autorizzi l’ente a conservare i tuoi dati personali?';
  const future = 'Conservazione per future offerte di lavoro';
  const current = 'Desidero che i miei dati vengano eliminati dopo la procedura di candidatura corrente.';

  it('checks application consent, chooses the shortest retention option and infers an unambiguous title', async () => {
    const { document, F } = page(`<form>
      <label><input id="consent" type="checkbox"> ${consent}</label>
      <label for="retention">${retentionQuestion}</label><select id="retention"><option value="">Seleziona</option><option>${future}</option><option>${current}</option></select>
      <fieldset><legend>Titolo</legend><label><input type="radio" name="title" value="Signora">Signora</label><label><input type="radio" name="title" value="Signor">Signor</label></fieldset>
    </form>`);
    const eocKit = {
      ...kit,
      profile: { ...kit.profile, formOfAddress: 'Signora' },
      answers: [
        ...kit.answers,
        { question: consent, answer: 'true', source: 'policy_default' },
        { question: retentionQuestion, answer: current, source: 'policy_default' },
      ],
    };
    const [consentEntry, retentionEntry] = ['consent', 'retention']
      .map(id => F.collect(document).find((entry: any) => entry.element.id === id));
    const radioEntry = F.collect(document).find((entry: any) => entry.kind === 'radio');

    expect(F.answerFor(consentEntry, eocKit)).toEqual({ check: true });
    expect(F.answerFor(retentionEntry, eocKit)).toEqual({ value: current });
    expect(F.answerFor(radioEntry, eocKit)).toMatchObject({ value: 'Signora', family: 'formOfAddress' });
    await F.fillEntry(consentEntry, { check: true }, { getFile: async () => null });
    await F.fillEntry(retentionEntry, { value: current }, { getFile: async () => null });
    await F.fillEntry(radioEntry, { value: 'Signora', family: 'formOfAddress' }, { getFile: async () => null });

    expect((document.getElementById('consent') as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById('retention') as HTMLSelectElement).selectedOptions[0].text).toBe(current);
    expect((document.querySelector('input[name="title"]:checked') as HTMLInputElement).value).toBe('Signora');
  });

  it('recognizes French authorization to process personal data', () => {
    const authorization = "J'autorise le traitement de mes données personnelles";
    const { document, F } = page(`<form><label for="privacy-fr">${authorization}</label><input id="privacy-fr" type="checkbox" required></form>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacy-fr');
    expect(F.answerFor(entry, { ...kit, answers: [] })).toEqual({ check: true });
  });

  it('chooses the shortest finite term over future storage and a later deletion', () => {
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data?</label>
      <select id="retention">
        <option value="">Choose</option>
        <option value="future">Keep my data for future opportunities</option>
        <option value="delete_2_years">Delete my data after 2 years</option>
        <option value="6_months">Keep my data for 6 months</option>
      </select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');
    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toEqual({
      value: 'Keep my data for 6 months', family: 'minimumDataRetention',
    });
  });

  it('does not treat a negated first-person refusal as an active refusal', () => {
    const negatedRefusal = 'The candidate did not refuse the application; retain data for 12 months';
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data?</label>
      <select id="retention"><option value="negated">${negatedRefusal}</option><option value="24_months">Retain data for 24 months</option></select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toMatchObject({
      value: negatedRefusal, family: 'minimumDataRetention',
    });
  });

  it.each([
    'I would like my data to be deleted once the present application process is complete.',
    'I would like my data to be deleted once this application process is complete.',
    'I would like my data to be deleted once the\u200B “present” application process is complete — thank you.',
    'I would like my data to be deleted once this application process is complete. This answer is not conditional.',
  ])('recognizes current application process deletion in the extension bundle: %s', deletion => {
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data?</label>
      <select id="retention">
        <option value="future">Store my data for future job offers</option>
        <option value="current">${deletion}</option>
      </select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toEqual({
      value: deletion, family: 'minimumDataRetention',
    });
  });

  it.each([
    'I do not want my data to be deleted once the present application process is complete.',
    "I wouldn't want my data to be deleted once this application process is complete.",
    "I needn't delete my data once this application process is complete.",
    'I do not want my data deleted; keep it only for this application.',
    'I would like my data to be deleted once the present application process is rejected.',
    'without deleting data after this application',
    'do not under any circumstances for any reason whatsoever delete after this application',
  ])('leaves negated or non-completion deletion wording unresolved in the extension bundle: %s', deletion => {
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data?</label>
      <select id="retention">
        <option value="current">${deletion}</option>
        <option value="6_months">Retain my data for 6 months</option>
      </select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toBe(null);
  });

  it('does not treat a refusal to delete as the minimum when the question names the current application', () => {
    const deletion = 'I do not consent to my data being deleted once this application process is complete.';
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data for this application?</label>
      <select id="retention">
        <option value="refuse-delete">${deletion}</option>
        <option value="6_months">Retain my data for 6 months</option>
      </select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toBe(null);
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
  ])('does not rank a negated deletion as the minimum in the extension: %s', negatedDeletion => {
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data?</label>
      <select id="retention">
        <option value="negated">${negatedDeletion}</option>
        <option value="6_months">Retain the data for 6 months</option>
      </select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toBe(null);
  });

  it('keeps a separate affirmative deletion clause distinct from an unrelated negation in the extension', () => {
    for (const affirmativeDeletion of [
      'No additional storage is needed. Delete my data after this application process.',
      'No additional storage is needed — delete my data after this application process.',
      'No additional storage is needed - delete my data after this application process.',
      'No additional storage is permitted. Delete my data after this application process.',
      'Mes données seront supprimées après la candidature.',
    ]) {
      const { document, F } = page(`<form>
        <label for="retention">How long may we retain your personal data?</label>
        <select id="retention">
          <option value="delete_current">${affirmativeDeletion}</option>
          <option value="6_months">Retain the data for 6 months</option>
        </select>
      </form>`);
      const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

      expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toMatchObject({
        value: affirmativeDeletion, family: 'minimumDataRetention',
      });
    }
  });

  it.each([
    ['after', 'Delete my data after this application process without delay.'],
    ['before', 'Without delay, delete my data after this application process.'],
    ['further delay', 'Without further delay, delete my data after this application process.'],
    ['any further delay', 'Without any further delay, delete my data after this application process.'],
    ['hesitation', 'Without hesitation, delete my data after this application process.'],
    ['French delay', 'Sans délai, delete my data after this application process.'],
    ['German delay', 'Ohne Verzögerung, delete my data after this application process.'],
    ['Italian delay', 'Senza indugio, delete my data after this application process.'],
  ])('does not treat “without delay” before or after deletion as negation in the extension (%s)', (_position, affirmativeDeletion) => {
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data?</label>
      <select id="retention">
        <option value="delete_current">${affirmativeDeletion}</option>
        <option value="6_months">Retain the data for 6 months</option>
      </select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toMatchObject({
      value: affirmativeDeletion, family: 'minimumDataRetention',
    });
  });

  it.each([
    'Your personal data will be deleted after this application process if you are not selected.',
    'If you are not selected, your personal data will be deleted after this application process.',
    'If you aren’t selected, your personal data will be deleted after this application process.',
  ])('does not treat an outcome condition as negation of deletion in the extension: %s', conditionalDeletion => {
    const { document, F } = page(`<form>
      <label for="retention">How long may we retain your personal data?</label>
      <select id="retention">
        <option value="delete_current">${conditionalDeletion}</option>
        <option value="6_months">Retain the data for 6 months</option>
      </select>
    </form>`);
    const retentionEntry = F.collect(document).find((entry: any) => entry.element.id === 'retention');

    expect(F.answerFor(retentionEntry, { ...kit, answers: [] })).toMatchObject({
      value: conditionalDeletion, family: 'minimumDataRetention',
    });
  });
});


describe('fill extension: native fact metadata vetoes a privacy label', () => {
  it.each([
    ['name', 'workPermit'], ['name', 'experienceYears'], ['name', 'experience\u00adYears'],
    ['name', 'ｗｏｒｋＰｅｒｍｉｔ'], ['autocomplete', 'bday'], ['autocomplete', 'sex'],
  ])('leaves %s=%s unchecked', (key, value) => {
    const { document, F } = page(`<label><input id="nativeFact" type="checkbox" required ${key}="${value}"> I agree to the privacy policy</label>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'nativeFact');
    expect(F.answerFor(entry, kit)).toBe(null);
    expect((document.getElementById('nativeFact') as HTMLInputElement).checked).toBe(false);
  });
  it('includes a contradictory native ID in the shared veto', () => {
    const { document, F } = page('<label><input id="workPermitCheckbox" type="checkbox" required> I agree to the privacy policy</label>');
    const entry = F.collect(document).find((item: any) => item.element.id === 'workPermitCheckbox');
    expect(F.answerFor(entry, kit)).toBe(null);
  });
  it.each([
    ['data-control-id', 'country-of-residence'],
    ['data-semantic-id', 'workpermit'],
  ])('propagates the real native %s veto through the extension consumer', (attribute, value) => {
    const label = 'Please check this box to acknowledge that you have read the Applicant Privacy Notice.';
    const { document, F } = page(`<label><input id="privacyAck" type="checkbox" required ${attribute}="${value}"> ${label}</label>`);
    const entry = F.collect(document).find((item: any) => item.element.id === 'privacyAck');
    expect(F.answerFor(entry, kit)).toBe(null);
    expect((document.getElementById('privacyAck') as HTMLInputElement).checked).toBe(false);
  });
});

describe('fill extension: Italian Workday Prefisso internazionale and ITU phone splitting', () => {
  it('maps Prefisso internazionale and formats split phone numbers with extended ITU codes and trunk rules', () => {
    const { document, F } = page(`<form>
      <label for="prefix">Prefisso internazionale *</label>
      <input id="prefix" type="text" required>
      <label for="phone">N. telefono *</label>
      <input id="phone" type="tel" data-value="+34" required>
    </form>`);
    const fields = F.collect(document);
    const prefixEntry = fields.find((item: any) => item.element.id === 'prefix');
    const phoneEntry = fields.find((item: any) => item.element.id === 'phone');
    const spanishKit = { ...kit, identity: { ...kit.identity, phone: '+34617865489', phoneCountry: '' } };
    expect(F.answerFor(prefixEntry, spanishKit)).toMatchObject({ family: 'phoneCountry', value: 'Spagna' });
    const phoneAnswer = F.answerFor(phoneEntry, spanishKit);
    expect(phoneAnswer).toMatchObject({ family: 'phone', value: '+34 617865489' });
    expect(F.phoneFor(phoneEntry.element, phoneAnswer.value)).toBe('617865489');

    const polishKit = { ...kit, identity: { ...kit.identity, phone: '+48 501 234 567', phoneCountry: '' } };
    expect(F.answerFor(prefixEntry, polishKit)).toMatchObject({ family: 'phoneCountry', value: 'Polonia' });
    const swissNationalKit = { ...kit, identity: { ...kit.identity, phone: '079 123 45 67', phoneCountry: '' } };
    const swissPhoneEl = document.createElement('input');
    swissPhoneEl.type = 'tel';
    swissPhoneEl.id = 'ch-phone';
    const group = document.createElement('div');
    group.className = 'field';
    group.innerHTML = '<label for="ch-phone">Telefono</label><button type="button" aria-haspopup="listbox">+41</button>';
    group.appendChild(swissPhoneEl);
    document.querySelector('form')?.appendChild(group);
    const chEntry = F.collect(document).find((item: any) => item.element.id === 'ch-phone');
    const chAnswer = F.answerFor(chEntry, swissNationalKit);
    expect(chAnswer).toMatchObject({ family: 'phone', value: '079 123 45 67' });
    expect(F.phoneFor(chEntry.element, chAnswer.value)).toBe('79 123 45 67');

    const uaeEl = document.createElement('input');
    uaeEl.type = 'tel';
    uaeEl.setAttribute('data-value', '+971');
    expect(F.phoneFor(uaeEl, '+971 0501234567')).toBe('501234567');
  });

  it('associates DocuWare .formControl question labels and separate * markers in the extension filler', () => {
    const { document, F } = page(`<div class="dw-form-container">
      <div class="formControl">
        <div><label class="fieldLabel">Nome:</label><span class="fieldLabel">*</span></div>
        <input id="dw-name" type="text">
      </div>
      <div class="formControl">
        <div><label class="fieldLabel">*</label></div>
        <div class="checkbox">
          <input id="dw-privacy" type="checkbox">
          <label for="dw-privacy">Accetto l'informativa sulla privacy</label>
        </div>
      </div>
    </div>`, 'https://dms.ecam.swiss/DocuWare/Forms/candidatura-online?orgID=1');
    const fields = F.collect(document);
    const nameEntry = fields.find((item: any) => item.element.id === 'dw-name');
    const privacyEntry = fields.find((item: any) => item.element.id === 'dw-privacy');
    expect(nameEntry).toMatchObject({ label: 'Nome:', required: true });
    expect(privacyEntry).toMatchObject({ label: "Accetto l'informativa sulla privacy", required: true });
  });
});
