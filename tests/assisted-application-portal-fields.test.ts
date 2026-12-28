import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { LIST_PROMPT_RE, extractFields, extractFieldsInPage, registerPortalChannelType, unresolvedTurnstileFrame } from '../scripts/assisted-application/lib/portal/fields.mjs';
import { findButton } from '../scripts/assisted-application/lib/portal/fill.mjs';
import { candidateAnswerForField, guardPlan, holdsValue, ownConsent, planUserText, questionTopic } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { applicationEntryControls, umantisBirthDateRejected, COOKIE_ACCEPT_RE, COOKIE_CUSTOMIZE_RE, COOKIE_MANAGE_CONSENT_RE, COOKIE_REJECT_RE, candidateForForm, dismissCookieBanner, openFormSections, portalRequirementsForCandidate, portalRequirementsFromMissingRequired, requiredEmptyFields, uploadButtonCandidatesFor, uploadButtonFor } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { operationalDefaultAnswer, operationalQuestionTopic } from '../functions/src/assistedApplicationOperationalAnswers.js';
import { mergeLivePortalQuestions } from '../scripts/assisted-application/lib/portal/merge-live-requirements.mjs';

const yellowsharkDocument = 'yellowshark-document';
const yellowsharkControl = (controlInstance: string) => ({ documentInstance: yellowsharkDocument, controlInstance });

/** Runs the in-page extractor on `html` as Playwright would, with every element laid out (data-size: its side in px, default 20). */
function extract(html: string, url = 'https://jobs.example/apply', context: Record<string, unknown> = {}, title = '') {
  const head = title ? `<head><title>${title}</title></head>` : '';
  const { window } = new JSDOM(`<!doctype html><html>${head}<body>${html}</body></html>`, { url });
  // JSDOM does not implement the browser's rendered-text `innerText`; the
  // extractor uses it to keep an icon glyph separate from its aria label.
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return this.textContent || '';
    },
  });
  window.Element.prototype.getBoundingClientRect = function rect(this: Element) {
    const size = Number(this.getAttribute('data-size') || 20);
    return { width: size, height: size, top: 0, left: 0, right: size, bottom: size, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('location', window.location);
  vi.stubGlobal('CSS', { escape: (value: string) => String(value).replace(/["\\\]]/g, '\\$&') });
  return extractFieldsInPage(context);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('portal field extraction', () => {
  it('reads the Umantis date only when its native submitted parts are committed', () => {
    const url = 'https://recruiting.example.umantis.com/Vacancies/1/Application/New/4';
    const render = (year = '', month = '', day = '') => extract(`<form><div class="form_content_row">
      <div class="form_content_left_boundary"><div class="form_content_left">Data di nascita<span class="form_content_label_mustsign">*</span></div></div>
      <fieldset class="date singular-input" data-picker-enabled="true">
        <label>Data di nascita <input data-picker-enabled="true" data-picker-type="date" data-group-id="date" data-picker-trigger="#calendar" value="13.12.1990">
          <input type="hidden" name="field" id="date_year" value="${year}">
          <input type="hidden" name="field" id="date_month" value="${month}">
          <input type="hidden" name="field" id="date_day" value="${day}">
        </label><button type="button" id="calendar">Calendario</button>
      </fieldset></div></form>`, url);
    const uncommitted = render();
    expect(uncommitted.fields[0]).toMatchObject({ widget: 'umantis-date', inputType: 'date', required: true, value: '' });
    expect(render('1990', '12', '13').fields[0].value).toBe('1990-12-13');
    expect(render('2026', '0', '0').fields[0].value).toBe('');
    expect(render('2026', '2', '29').fields[0].value).toBe('');
    const rejected = { ...uncommitted, url, text: 'Compilare questa sezione. Data di nascita\nDati personali' };
    expect(umantisBirthDateRejected(rejected, url)).toBe(true);
    expect(umantisBirthDateRejected({ ...rejected, fields: render('2026', '0', '0').fields }, url)).toBe(true);
    expect(umantisBirthDateRejected({ ...rejected, fields: render('1990', '12', '13').fields }, url)).toBe(false);
    expect(umantisBirthDateRejected(rejected, url.replace('/1/', '/2/'))).toBe(false);
  });

  it('reads the required question above Umantis residence status radio options', () => {
    const snapshot = extract(`<form>
      <div class="form_content_row">
        <div class="form_content_left_boundary">
          <div class="form_content_left">Statuto di soggiorno<span class="form_content_label_mustsign">*</span><span class="form_content_label_colon">:</span></div>
        </div>
        <div class="form_content_right_boundary">
          <label for="residence-c"><input id="residence-c" name="residence" type="radio" value="c">Permesso C</label>
          <label for="residence-b"><input id="residence-b" name="residence" type="radio" value="b">Permesso B</label>
        </div>
      </div>
    </form>`, 'https://recruiting.example/Vacancies/1/Application/New/4');
    const field = snapshot.fields.find((entry: any) => entry.name === 'residence');
    expect(field).toMatchObject({
      kind: 'radio',
      label: expect.stringContaining('Statuto di soggiorno'),
      required: true,
      options: [expect.objectContaining({ label: 'Permesso C' }), expect.objectContaining({ label: 'Permesso B' })],
    });
    expect(candidateAnswerForField({ profile: { permitStatus: 'permit_c' } }, field)?.value).toBe('Permesso C');
    expect(candidateAnswerForField({ profile: { workPermit: 'Permesso C' } }, field)?.value).toBeUndefined();
  });

  it('binds an Umantis standalone required marker to its own policy checkbox', () => {
    const consent = "Dichiaro di aver letto e compreso la Dichiarazione sulla protezione dei dati dell'EOC. Acconsento che i miei dati personali vengano trattati e conservati in conformità con tale Dichiarazione.";
    const snapshot = extract(`<form>
      <div class="form_content_row">
        <div class="form_content_left_boundary">
          <div class="form_content_left"><span class="form_content_label_mustsign">*</span><span class="form_content_label_colon">:</span></div>
        </div>
        <div class="form_content_right_boundary">
          <input type="checkbox" name="consent" id="consent"><label for="consent">${consent}</label>
        </div>
      </div>
      <div class="form_content_row">
        <input type="checkbox" name="marketing" id="marketing"><label for="marketing">Acconsento a ricevere offerte promozionali</label>
      </div>
    </form>`);
    const [checkbox, marketing] = snapshot.fields;
    expect(checkbox).toMatchObject({ label: consent, required: true });
    expect(marketing.required).toBe(false);
    const plan = guardPlan({ actions: [], missingRequired: [] }, snapshot.fields, { identity: {}, profile: {}, answers: {} });
    expect(plan.actions).toContainEqual(expect.objectContaining({ fieldId: checkbox.id, action: 'check', source: 'consent' }));
    expect(plan.actions).not.toContainEqual(expect.objectContaining({ fieldId: marketing.id, action: 'check' }));
  });

  it('keeps repeated Workday profile names out of planner field identity', () => {
    const rows = Array.from({ length: 5 }, (_, index) => `<fieldset><legend>Work Experience ${index + 1}</legend>
      <label for="job-${index}">Job Title*</label><input id="job-${index}" name="name" required>
      <label for="company-${index}">Company*</label><input id="company-${index}" name="name" required>
      <label for="location-${index}">Location</label><input id="location-${index}" name="location">
      <label><input type="checkbox" name="current-${index}">I currently work here</label>
      <label for="description-${index}">Role Description</label><textarea id="description-${index}" name="description"></textarea>
    </fieldset>`).join('');
    const snapshot = extract(`<form><button type="button">Add Another</button><button type="button">Add</button>${rows}
      <label for="skills">Type to Add Skills</label><input id="skills" name="skills">
      <label for="cv">Resume/CV</label><input id="cv" type="file" name="cv">
      <button type="button">Back</button><button type="submit">Save and Continue</button></form>`);

    expect(snapshot.buttons.map((button: any) => button.text)).toEqual(expect.arrayContaining(['Add Another', 'Add', 'Back', 'Save and Continue']));
    expect(snapshot.fields.filter((field: any) => field.label === 'Job Title*')).toHaveLength(5);
    expect(snapshot.fields.filter((field: any) => field.label === 'Company*')).toHaveLength(5);
    expect(snapshot.fields.filter((field: any) => field.name === 'name')).toHaveLength(10);

    const plannerFields = JSON.parse(planUserText({ snapshot, candidate: { profile: {} } })).form.fields;
    expect(plannerFields.filter((field: any) => field.label === 'Job Title*').every((field: any) => !('name' in field))).toBe(true);
    expect(plannerFields.find((field: any) => field.label === 'Type to Add Skills')).toMatchObject({ name: 'skills' });
  });

  it('keeps Workday date-wrapper ownership metadata when its label is redrawn', () => {
    const snapshot = extract(`<form><fieldset><legend>Work Experience 2</legend>
      <div data-automation-id="dateInputWrapper"><div data-automation-id="formField-startDate">
        <input role="spinbutton" aria-label="Month" value="3">
        <input role="spinbutton" aria-label="Year" value="2024">
      </div></div>
    </fieldset></form>`);
    const field = snapshot.fields.find((item: any) => item.widget === 'workday-date');
    expect(field).toMatchObject({
      label: 'From*',
      section: 'Work Experience 2',
      dataAutomationId: 'formField-startDate',
      value: '03/2024',
    });
  });

  it('binds the complete Pinpoint applicant address cluster and preserves its form controls', () => {
    const form = `<form>
      <button type="button">Remove</button>
      <button type="button">Save application for later</button>
      <button type="submit">SUBMIT APPLICATION</button>
      <button type="button">COOKIES</button>
      <label for="first">First Name</label><input id="first" name="first_name" required>
      <label for="middle">Middle Name</label><input id="middle" name="middle_name">
      <label for="last">Last Name</label><input id="last" name="last_name" required>
      <label for="email">Email Address</label><input id="email" name="email" type="email" required>
      <label for="phone">Phone</label><input id="phone" name="phone" type="tel" required>
      <label for="country">application_form[application][country]</label>
      <input id="country" name="application_form[application][country]" role="combobox" required>
      <label for="street">Address Line 1</label><input id="street" name="address_line_1" required>
      <label for="street2">Address Line 2</label><input id="street2" name="address_line_2">
      <label for="town">Town</label><input id="town" name="town" required>
      <label for="postcode">Postcode</label><input id="postcode" name="postcode" required>
      <label for="day">Day</label><select id="day" name="application_form[application][date_of_birth(3i)]"><option value="">Day</option><option value="1">1</option></select>
      <label for="month">Month</label><select id="month" name="application_form[application][date_of_birth(2i)]"><option value="">Month</option><option value="1">January</option></select>
      <label for="year">Year</label><select id="year" name="application_form[application][date_of_birth(1i)]"><option value="">Year</option><option value="1990">1990</option></select>
      <label for="summary">Personal Summary Use it to tell us a little more about yourself.</label>
      <textarea id="summary" required></textarea>
      <label for="german">What is your level of German?</label><input id="german" role="combobox" required>
      <label for="consent">(Required) Allow us to process your personal information. *</label>
      <input id="consent" type="checkbox" required>
      <fieldset><legend>Candidate data</legend>
        <label><input type="radio" name="candidate-data" value="yes">Yes</label>
        <label><input type="radio" name="candidate-data" value="no">No</label>
      </fieldset>
    </form>`;
    const snapshot = extract(form, 'https://kempinski.pinpointhq.com/en/postings/9d8a7c6b-5e4f-4321-9abc-0123456789de/applications/new');

    expect(snapshot.buttons.map((button: any) => button.text)).toEqual(expect.arrayContaining([
      'Remove', 'Save application for later', 'SUBMIT APPLICATION', 'COOKIES',
    ]));
    expect(snapshot.pinpointApplicationBinding).toMatchObject({
      form: 0,
      postingId: '9d8a7c6b-5e4f-4321-9abc-0123456789de',
      fieldIds: expect.arrayContaining([expect.any(String)]),
      addressFieldIds: expect.arrayContaining([expect.any(String)]),
    });
    expect(snapshot.buttons.find((button: any) => button.text === 'Remove')).toMatchObject({ chrome: true });
    expect(snapshot.buttons.find((button: any) => button.text === 'Save application for later')).toMatchObject({ chrome: true });
    expect(snapshot.buttons.find((button: any) => button.text === 'COOKIES')).toMatchObject({ chrome: true });
    expect(snapshot.buttons.find((button: any) => button.text === 'SUBMIT APPLICATION')).not.toHaveProperty('chrome');
    expect(snapshot.fields.map((field: any) => field.label)).toEqual(expect.arrayContaining([
      'First Name', 'Middle Name', 'Last Name', 'Email Address', 'Phone',
      'Address Line 1', 'Address Line 2', 'Town', 'Postcode',
      'Personal Summary Use it to tell us a little more about yourself.',
      'What is your level of German?',
    ]));
    expect(snapshot.fields.map((field: any) => field.name)).toEqual(expect.arrayContaining([
      'application_form[application][country]',
      'application_form[application][date_of_birth(3i)]',
      'application_form[application][date_of_birth(2i)]',
      'application_form[application][date_of_birth(1i)]',
    ]));
    expect(snapshot.fields.filter((field: any) => field.kind === 'radio')).toHaveLength(1);

    const owner = { section: 'Personal information', owners: ['Personal information'], unknown: false };
    const country = snapshot.fields.find((field: any) => field.name === 'application_form[application][country]');
    const street = snapshot.fields.find((field: any) => field.label === 'Address Line 1');
    const town = snapshot.fields.find((field: any) => field.label === 'Town');
    const postcode = snapshot.fields.find((field: any) => field.label === 'Postcode');
    for (const field of [country, street, town, postcode]) {
      expect(field).toMatchObject({ required: true, addressContext: owner });
    }
    expect(questionTopic(country.label, country.context, country)).toBe('residence_country');
    expect(questionTopic(town.label, town.context, town)).toBe('residence_city');
    expect(questionTopic(postcode.label, postcode.context, postcode)).toBe('residence_postal_code');
    expect(questionTopic(street.label, street.context, street)).toBe('address_street');

    const candidate = candidateForForm({
      identity: { name: 'Test Candidate', email: 'candidate@example.test', phone: '+41 79 000 00 00' },
      profile: { address: { street: 'Via Example 1', postalCode: '6900', city: 'Lugano', country: 'Switzerland' } },
    });
    const addressFields = [country, street, town, postcode];
    const addressAnswers = addressFields.map(field => candidateAnswerForField(candidate, field));
    expect(addressAnswers.every(answer => answer?.value && answer.source === 'identity')).toBe(true);

    const guarded = guardPlan({
      actions: addressFields.map((field, index) => ({
        fieldId: field.id,
        action: index === 0 ? 'select' : 'fill',
        value: addressAnswers[index]!.value,
        document: 'none',
        source: 'identity',
        evidence: '',
      })),
      missingRequired: [],
    }, snapshot.fields, candidate);
    expect(guarded.missingRequired.map((item: any) => item.fieldId)).not.toEqual(expect.arrayContaining(addressFields.map(field => field.id)));

    const unrelatedHost = extract(form, 'https://jobs.example/apply');
    expect(unrelatedHost.fields.find((field: any) => field.label === 'Town')).toMatchObject({
      addressContext: { section: '', owners: [], unknown: false },
    });
  });

  it('binds a Pinpoint country from the unique native select behind its proxy', () => {
    const snapshot = extract(`<form>
      <label for="first">First Name</label><input id="first" name="first_name" required>
      <label for="last">Last Name</label><input id="last" name="last_name" required>
      <label for="email">Email Address</label><input id="email" name="email" type="email" required>
      <label for="country">Country</label>
      <select id="country" name="application_form[application][country]" style="display:none"><option value="">Select</option><option value="CH">Switzerland</option></select>
      <span id="country-button" class="ui-selectmenu-button" role="combobox" aria-owns="country-menu" aria-label="Country">Select</span>
      <ul id="country-menu"><li>Switzerland</li></ul>
      <label for="street">Address Line 1</label><input id="street" name="address_line_1" required>
      <label for="town">Town</label><input id="town" name="town" required>
      <label for="postcode">Postcode</label><input id="postcode" name="postcode" required>
    </form>`, 'https://kempinski.pinpointhq.com/en/postings/9d8a7c6b-5e4f-4321-9abc-0123456789de/applications/new');

    const country = snapshot.fields.find((field: any) => field.nativeSelectId === 'country');
    expect(country).toMatchObject({ name: '', nativeSelectId: 'country' });
    expect(country.addressContext).toEqual({ section: 'Personal information', owners: ['Personal information'], unknown: false });
    expect(snapshot.pinpointApplicationBinding).toMatchObject({ form: 0 });
    expect(snapshot.pinpointApplicationBinding.addressFieldIds).toContain(country.id);
  });

  it('keeps unrelated native forms out of a uniquely bound Pinpoint applicant snapshot', () => {
    const snapshot = extract(`<form id="search">
      <label for="search-term">Search</label><input id="search-term" name="query" required>
    </form>
    <form id="application">
      <label for="first">First Name</label><input id="first" name="first_name" required>
      <label for="last">Last Name</label><input id="last" name="last_name" required>
      <label for="email">Email Address</label><input id="email" name="email" type="email" required>
      <label for="street">Address Line 1</label><input id="street" name="address_line_1" required>
      <label for="town">Town</label><input id="town" name="town" required>
      <label for="postcode">Postcode</label><input id="postcode" name="postcode" required>
      <label for="country">Country</label><input id="country" name="application_form[application][country]" required>
    </form>`, 'https://kempinski.pinpointhq.com/en/postings/9d8a7c6b-5e4f-4321-9abc-0123456789de/applications');

    expect(snapshot.pinpointApplicationBinding).toMatchObject({ form: 1 });
    expect(snapshot.fields.find((field: any) => field.domId === 'search-term')).toBeUndefined();
    expect(snapshot.fields.map((field: any) => field.domId)).toEqual(expect.arrayContaining([
      'first', 'last', 'email', 'street', 'town', 'postcode', 'country',
    ]));
  });

  it('fails closed when one Pinpoint form contains complete address clusters with different spans', () => {
    const snapshot = extract(`<form>
      <label for="first">First Name</label><input id="first" name="first_name">
      <label for="last">Last Name</label><input id="last" name="last_name">
      <label for="email">Email Address</label><input id="email" name="email" type="email">
      <label for="primary-street">Address Line 1</label><input id="primary-street" name="address_line_1">
      <label for="primary-town">Town</label><input id="primary-town" name="town">
      <label for="primary-postcode">Postcode</label><input id="primary-postcode" name="postcode">
      <label for="primary-country">application_form[application][country]</label>
      <input id="primary-country" name="application_form[application][country]">
      <label for="emergency-name">Emergency contact name</label><input id="emergency-name">
      <label for="emergency-phone">Emergency contact phone</label><input id="emergency-phone">
      <label for="emergency-relation">Emergency contact relation</label><input id="emergency-relation">
      <label for="reference-name">Reference name</label><input id="reference-name">
      <label for="reference-phone">Reference phone</label><input id="reference-phone">
      <label for="additional-note">Additional note</label><input id="additional-note">
      <label for="preferred-contact">Preferred contact</label><input id="preferred-contact">
      <label for="alternate-street">Address Line 1</label><input id="alternate-street" name="alternate_address_line_1">
      <label for="alternate-note">Alternate address note</label><input id="alternate-note">
      <label for="alternate-contact">Alternate address contact</label><input id="alternate-contact">
      <label for="alternate-town">Town</label><input id="alternate-town" name="alternate_town">
      <label for="alternate-postcode">Postcode</label><input id="alternate-postcode" name="alternate_postcode">
      <label for="alternate-relation">Alternate address relation</label><input id="alternate-relation">
      <label for="alternate-country">application_form[application][country]</label>
      <input id="alternate-country" name="application_form[application][country]">
    </form>`, 'https://kempinski.pinpointhq.com/en/postings/9d8a7c6b-5e4f-4321-9abc-0123456789de/applications/new');

    const addressFields = snapshot.fields.filter((field: any) =>
      ['Address Line 1', 'Town', 'Postcode'].includes(field.label)
      || field.label === 'application_form[application][country]');
    expect(addressFields).toHaveLength(8);
    expect(snapshot.pinpointApplicationBinding).toBeUndefined();
    expect(addressFields.every((field: any) => field.addressContext?.owners?.includes('Personal information') !== true)).toBe(true);
  });

  it.each(['CV', 'Resume/CV', 'Lebenslauf', 'Curriculum'])('uses a Workday section title for a hidden unlabelled upload input: %s', (title) => {
    const snapshot = extract(`<form><section><h2>${title}</h2>
      <input id="file-upload-input-ref" data-automation-id="file-upload-input-ref" type="file" style="display:none">
    </section></form>`, 'https://acme.wd3.myworkdayjobs.com/en-US/AcmeCareers/job/Mendrisio-Outlet/Consultant_R-12345-1/apply/applyManually');

    expect(snapshot.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'file', label: title, section: title, domId: 'file-upload-input-ref' }),
    ]));
  });

  it('marks Workday posting actions behind a visible popup and keeps the popup entry', () => {
    const postingUrl = 'https://acme.wd3.myworkdayjobs.com/en-US/AcmeCareers/job/Mendrisio-Outlet/Consultant_R-12345-1';
    const snapshot = extract(`<a role="button" href="${postingUrl}/apply">Postuler</a>
      <div role="dialog" data-automation-id="wd-popup-frame">
        <a href="${postingUrl}/apply/applyManually">Postuler manuellement</a>
      </div>`, postingUrl);

    expect(snapshot.buttons).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Postuler', behindDialog: true }),
    ]));
    expect(snapshot.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Postuler manuellement', dialog: true, behindDialog: false }),
    ]));
  });

  it('exposes the DOM group shared by split SuccessFactors job questions and their Apply action', () => {
    const snapshot = extract(`<main>
      <section><h2>Profilinformationen</h2><form>
        <label for="email">E-Mail</label><input id="email" type="email">
      </form></section>
      <section><h2>Stellenspezifische Informationen</h2>
        <form><label for="motivation">Was hat dich motiviert, dich auf diese Stelle zu bewerben?</label><textarea id="motivation"></textarea></form>
        <form id="apply"><button type="button">Bewerben</button></form>
      </section>
    </main>`);
    const profile = snapshot.fields.find((field: any) => field.domId === 'email');
    const question = snapshot.fields.find((field: any) => field.domId === 'motivation');
    const apply = snapshot.buttons.find((button: any) => button.text === 'Bewerben');

    expect(profile).toMatchObject({ sectionGroup: 'Profilinformationen', applicationScopeId: expect.any(String) });
    expect(question).toMatchObject({ sectionGroup: 'Stellenspezifische Informationen' });
    expect(apply).toMatchObject({ sectionGroup: 'Stellenspezifische Informationen' });
    expect(question.sectionGroupId).toBe(apply.sectionGroupId);
    expect(question.applicationScopeId).toBe(apply.applicationScopeId);
    expect(profile.applicationScopeId).toBe(question.applicationScopeId);
    expect(question.formId).not.toBe(apply.formId);
    expect(profile.sectionGroupId).not.toBe(question.sectionGroupId);
  });

  it('reads the title of a SuccessFactors group named by a heading with one disclosure button', () => {
    const snapshot = extract(`<main><form><div class="rcmFormSection">
      <h2 id="profile-title"><button type="button">Informazioni profilo</button></h2>
      <div role="group" aria-labelledby="profile-title">
        <label for="street">* Via e numero civico</label><input id="street" required aria-invalid="true">
      </div>
    </div></form></main>`, 'https://career2.successfactors.eu/portalcareer');
    const street = snapshot.fields.find((field: any) => field.domId === 'street');
    expect(street.addressContext).toMatchObject({ owners: ['Informazioni profilo'], unknown: false });
    const requirement = { fieldId: street.id, question: street.label, type: 'text', options: [] };
    const result = portalRequirementsFromMissingRequired(snapshot.fields, [requirement]);
    expect(result.unreadableFields).toBeUndefined();
    expect(result.questions).toEqual([expect.objectContaining({ applicationQuestion: street.label })]);
  });

  it('binds SuccessFactors address fields to an aria-controlled profile panel', () => {
    const snapshot = extract(`<main>
      <button type="button" aria-expanded="true" aria-controls="all-sections">Esplodi tutte le sezioni</button>
      <div id="all-sections">
        <button type="button" aria-expanded="true" aria-controls="profile-panel">Informazioni profilo</button>
        <div id="profile-panel"><form>
          <label for="city">* Località</label><input id="city" required>
          <label for="country">* Paese</label><input id="country" role="combobox" aria-required="true" aria-owns="country-list">
          <ul id="country-list" role="listbox"><li role="option">Italia</li></ul>
        </form></div>
      </div>
    </main>`, 'https://career2.successfactors.eu/portalcareer');
    const city = snapshot.fields.find((field: any) => field.domId === 'city');
    const country = snapshot.fields.find((field: any) => field.domId === 'country');
    country.options = [{ value: 'IT', label: 'Italia' }];

    expect(city).toMatchObject({ addressContext: { owners: ['Informazioni profilo'], unknown: false } });
    expect(country).toMatchObject({ addressContext: { owners: ['Informazioni profilo'], unknown: false } });
    const requirements = portalRequirementsFromMissingRequired(snapshot.fields, [
      { fieldId: city.id, question: city.label, applicationQuestion: city.label, type: 'text', options: [] },
      { fieldId: country.id, question: country.label, applicationQuestion: country.label, type: 'choice', options: [] },
    ]);
    expect(requirements.unreadableFields).toBeUndefined();
    expect(requirements.questions.map((question: any) => question.applicationQuestion)).toEqual([city.label, country.label]);
  });

  it('keeps a native Umantis application opener in the action snapshot', () => {
    const snapshot = extract(`<main>
      <h1>Assistente sociale (80-100%)</h1>
      <form id="f2"><input id="click-open" type="button" value="cliccando qui"></form>
    </main>`, 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Description/4');

    expect(snapshot.fields).toHaveLength(0);
    expect(snapshot.buttons).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'cliccando qui', domId: 'click-open', formId: expect.any(String) }),
    ]));
  });

  it('preserves accessible field metadata through question reduction and live refresh', () => {
    const prompt = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const snapshot = extract(`<form>
      <label for="privacy-ack">${prompt}</label>
      <input id="privacy-ack" name="privacy-ack" type="checkbox" aria-label="Email" aria-describedby="privacy-hint" required>
      <small id="privacy-hint">Use your email address.</small>
    </form>`);
    const field = snapshot.fields.find((entry: any) => entry.domId === 'privacy-ack');
    expect(field).toBeTruthy();
    expect(field).toMatchObject({
      ariaLabel: 'Email', description: 'Use your email address.',
      labels: expect.arrayContaining([prompt, 'Email', 'Use your email address.']),
    });
    const reduced = portalRequirementsFromMissingRequired(snapshot.fields, [{
      fieldId: field.id, question: prompt, applicationQuestion: prompt, type: 'yes_no', required: true,
    }]).questions[0];
    expect(reduced).toMatchObject({ ariaLabel: 'Email', labels: expect.arrayContaining(['Email']) });
    expect(operationalQuestionTopic(reduced)).toBeNull();

    const old = { ...reduced };
    delete old.ariaLabel;
    delete old.ariaDescription;
    delete old.title;
    delete old.placeholder;
    delete old.description;
    delete old.labels;
    const refreshed = mergeLivePortalQuestions([old], [reduced]);
    expect(refreshed.ambiguous).toBe(false);
    expect(refreshed.questions[0]).toMatchObject({ ariaLabel: 'Email', description: 'Use your email address.' });
    expect(operationalQuestionTopic(refreshed.questions[0])).toBeNull();
  });

  it('marks an empty first option as a placeholder when required is expressed through aria', () => {
    const required = extract('<form>'
      + '<label for="country">Land</label>'
      + '<select id="country" aria-required="true">'
      + '<option value="">Land</option><option value="CH">Schweiz</option>'
      + '</select>'
      + '</form>').fields.find((field: any) => field.label === 'Land');
    expect(required).toMatchObject({
      kind: 'select', required: true,
      options: [
        { value: '', label: 'Land', placeholder: true },
        { value: 'CH', label: 'Schweiz' },
      ],
    });

    const optional = extract('<form>'
      + '<label for="choice">Optional</label>'
      + '<select id="choice">'
      + '<option value="">Blank is valid</option><option value="one">One</option>'
      + '</select>'
      + '</form>').fields.find((field: any) => field.label === 'Optional');
    expect(optional?.options?.[0]).toEqual({ value: '', label: 'Blank is valid' });
  });

  it('fails closed when accessible metadata exceeds extraction limits', () => {
    const prompt = 'Select this checkbox to confirm that you have read the Privacy Notice for Candidates.';
    const longEmailLabel = 'x'.repeat(296) + ' Email';
    const snapshot = extract('<form><label for="privacy-ack">' + prompt
      + '</label><input id="privacy-ack" name="privacy-ack" type="checkbox" aria-label="'
      + longEmailLabel + '" required></form>');
    const field = snapshot.fields.find((entry: any) => entry.domId === 'privacy-ack');
    expect(field).toMatchObject({ ariaLabel: 'x'.repeat(296) + ' Ema', privacyMetadataIncomplete: true });
    const question = portalRequirementsFromMissingRequired(snapshot.fields, [{
      fieldId: field.id, question: prompt, applicationQuestion: prompt, type: 'yes_no', required: true,
    }]).questions[0];
    expect(question.privacyMetadataIncomplete).toBe(true);
    expect(operationalQuestionTopic(question)).toBeNull();

    const hintIds = Array.from({ length: 13 }, (_value, index) => 'privacy-hint-' + index);
    const hintElements = hintIds.map((id, index) => '<span id="' + id + '">' + (index === 12 ? 'Email' : 'Hint ' + index) + '</span>').join('');
    const manyLabels = extract('<form><label for="privacy-ack">' + prompt + '</label>'
      + '<input id="privacy-ack" type="checkbox" aria-labelledby="' + hintIds.join(' ') + '" required>'
      + hintElements + '</form>');
    const manyLabelsField = manyLabels.fields.find((entry: any) => entry.domId === 'privacy-ack');
    expect(manyLabelsField.privacyMetadataIncomplete).toBe(true);
    const manyLabelsQuestion = portalRequirementsFromMissingRequired(manyLabels.fields, [{
      fieldId: manyLabelsField.id, question: prompt, applicationQuestion: prompt, type: 'yes_no', required: true,
    }]).questions[0];
    expect(manyLabelsQuestion.privacyMetadataIncomplete).toBe(true);
    expect(operationalQuestionTopic(manyLabelsQuestion)).toBeNull();
    const descriptionParts = ['x'.repeat(297), 'x'.repeat(297), 'Email'];
    const descriptionSnapshot = extract('<form><label for="privacy-ack">' + prompt + '</label>'
      + '<input id="privacy-ack" type="checkbox" aria-describedby="privacy-hint-1 privacy-hint-2 privacy-hint-3" required>'
      + descriptionParts.map((part, index) => '<span id="privacy-hint-' + (index + 1) + '">' + part + '</span>').join('')
      + '</form>');
    const descriptionField = descriptionSnapshot.fields.find((entry: any) => entry.domId === 'privacy-ack');
    expect(descriptionField.description).toHaveLength(600);
    expect(descriptionField.privacyMetadataIncomplete).toBe(true);
    const descriptionQuestion = portalRequirementsFromMissingRequired(descriptionSnapshot.fields, [{
      fieldId: descriptionField.id, question: prompt, applicationQuestion: prompt, type: 'yes_no', required: true,
    }]).questions[0];
    expect(descriptionQuestion.privacyMetadataIncomplete).toBe(true);
    expect(operationalQuestionTopic(descriptionQuestion)).toBeNull();
    // Isolate the fail-closed marker from the full Email label preserved by extraction.
    const markerOnlyDescriptionQuestion = { ...descriptionQuestion, labels: [prompt] };
    expect(operationalQuestionTopic(markerOnlyDescriptionQuestion)).toBeNull();
    expect(operationalQuestionTopic({ ...markerOnlyDescriptionQuestion, privacyMetadataIncomplete: false }))
      .toBe('privacy_review_ack');

    const missingReference = extract('<form><label for="privacy-ack">' + prompt
      + '</label><input id="privacy-ack" type="checkbox" aria-labelledby="missing-dob-label" required></form>');
    const missingReferenceField = missingReference.fields.find((entry: any) => entry.domId === 'privacy-ack');
    expect(missingReferenceField.privacyMetadataIncomplete).toBe(true);
    const missingReferenceQuestion = portalRequirementsFromMissingRequired(missingReference.fields, [{
      fieldId: missingReferenceField.id, question: prompt, applicationQuestion: prompt, type: 'yes_no', required: true,
    }]).questions[0];
    expect(missingReferenceQuestion.privacyMetadataIncomplete).toBe(true);
    expect(operationalQuestionTopic(missingReferenceQuestion)).toBeNull();

    for (const target of [
      '<span id="missing-dob-label"></span>',
      '<span id="missing-dob-label" aria-label="Email address"></span>',
    ]) {
      const emptyReference = extract('<form><label for="privacy-ack">' + prompt
        + '</label><input id="privacy-ack" type="checkbox" aria-labelledby="missing-dob-label" required>'
        + target + '</form>');
      const emptyReferenceField = emptyReference.fields.find((entry: any) => entry.domId === 'privacy-ack');
      expect(emptyReferenceField).toMatchObject({ privacyMetadataIncomplete: true });
    }
  });

  it('recognizes the Deloitte login fields and optional-cookie controls', () => {
    const snapshot = extract(`
      <form aria-label="Deloitte login">
        <label for="username">Username (private email address)</label>
        <input id="username" name="username" type="email" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" required>
        <button type="submit">Login</button>
      </form>
      <div role="dialog" aria-label="Cookie preferences">
        <button type="button">Customise Cookies</button>
        <button type="button">Decline optional cookies</button>
        <button type="button">Accept optional cookies</button>
      </div>`, 'https://apply.deloitte.ch/CHCareers/Login');

    expect(snapshot.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Username (private email address)', kind: 'text', inputType: 'email', required: true }),
      expect.objectContaining({ label: 'Password', kind: 'text', inputType: 'password', required: true }),
    ]));
    expect(snapshot.buttons.map((button: any) => button.text)).toEqual(expect.arrayContaining([
      'Login', 'Customise Cookies', 'Decline optional cookies', 'Accept optional cookies',
    ]));
    expect(findButton(snapshot.buttons, COOKIE_REJECT_RE)?.text).toBe('Decline optional cookies');
    expect(findButton(snapshot.buttons, COOKIE_ACCEPT_RE)?.text).toBe('Accept optional cookies');
  });

  it('keeps Umantis EOC technical attachment slots out of candidate questions', () => {
    const fields = [
      ['Foto', 'file', 'photo', false],
      ['Titolo accademico', 'text', 'academic-title', false],
      ['Nome', 'text', 'first-name', true],
      ['Cognome', 'text', 'last-name', true],
      ['Data di nascita', 'text', 'birth-date', false],
      ['Indirizzo e-mail/login', 'email', 'email', true],
      ['Password', 'password', 'password', true],
      ['Via', 'textarea', 'street', true],
      ['NAP', 'text', 'postal-code', true],
      ['Località', 'text', 'city', true],
      ['Paese', 'select', 'country', true],
      ['Telefono', 'text', 'phone', false],
      ['Cellulare', 'text', 'mobile', false],
      ['Profilo LinkedIn', 'text', 'linkedin', false],
      ['Profilo XING', 'text', 'xing', false],
      ['Nazionalità', 'select', 'nationality', true],
      ['Diploma', 'text', 'degree', false],
      ['Annotazioni sulla formazione', 'textarea', 'education-notes', false],
      ['Il suo diploma di riferimento è stato ottenuto', 'text', 'degree-location', false],
      ['Lettera di presentazione', 'file', 'cover-letter', true],
      ['Curriculum', 'file', 'curriculum', true],
      ['Altri documenti', 'file', 'other-documents', false],
      ['form_data41', 'file', 'form_data41', false],
      ['form_data42', 'file', 'form_data42', false],
      ['form_data43', 'file', 'form_data43', false],
      ['form_data44', 'file', 'form_data44', false],
      ['form_data45', 'file', 'form_data45', false],
      ['Come è venuto a conoscenza della nostra organizzazione?', 'select', 'referral', false],
      ["Attualmente ho un contratto con l'EOC", 'checkbox', 'current-eoc', false],
      ["In passato ho già lavorato per l'EOC", 'checkbox', 'former-eoc', false],
    ].map(([label, type, name, required]) => {
      const requiredAttribute = required ? ' required' : '';
      const labelMarkup = label.startsWith('form_data') ? '' : `<label for="${name}">${label}</label>`;
      if (type === 'select') {
        return `${labelMarkup}<select id="${name}" name="${name}"${requiredAttribute}><option value="">Seleziona</option><option value="one">Opzione</option></select>`;
      }
      if (type === 'textarea') return `${labelMarkup}<textarea id="${name}" name="${name}"${requiredAttribute}></textarea>`;
      return `${labelMarkup}<input id="${name}" name="${name}" type="${type}"${requiredAttribute}>`;
    }).join('');
    const snapshot = extract(`<form>${fields}<button type="submit">Invia candidatura definitiva</button></form>`);

    expect(snapshot.buttons.map((button: any) => button.text)).toContain('Invia candidatura definitiva');
    expect(snapshot.fields.map((field: any) => field.label)).toEqual([
      'Foto', 'Titolo accademico', 'Nome', 'Cognome', 'Data di nascita', 'Indirizzo e-mail/login', 'Password',
      'Via', 'NAP', 'Località', 'Paese', 'Telefono', 'Cellulare', 'Profilo LinkedIn', 'Profilo XING',
      'Nazionalità', 'Diploma', 'Annotazioni sulla formazione', 'Il suo diploma di riferimento è stato ottenuto',
      'Lettera di presentazione', 'Curriculum', 'Altri documenti', 'form_data41', 'form_data42', 'form_data43',
      'form_data44', 'form_data45', 'Come è venuto a conoscenza della nostra organizzazione?',
      "Attualmente ho un contratto con l'EOC", "In passato ho già lavorato per l'EOC",
    ]);
    const technicalSlots = snapshot.fields.filter((field: any) => /^form_data4[1-5]$/.test(field.label));
    expect(technicalSlots).toHaveLength(5);
    expect(technicalSlots.every((field: any) => field.kind === 'file' && field.required === false)).toBe(true);

    const requirements = portalRequirementsFromMissingRequired(snapshot.fields, technicalSlots.map((field: any) => ({
      fieldId: field.name,
      question: '',
      type: 'text',
      options: [],
    })));
    expect(requirements).toEqual({ questions: [], documents: [] });
  });

  it('keeps an ambiguous planner alias unresolved even when one live label matches', () => {
    const requirements = portalRequirementsFromMissingRequired([
      { id: 'first-field', domId: 'shared-control', label: 'Other question', kind: 'text', required: true },
      { id: 'second-field', name: 'shared-control', label: 'Requested question', kind: 'text', required: true },
    ], [{
      fieldId: 'shared-control', applicationQuestion: 'Requested question', question: 'Candidate copy', type: 'text', options: [],
    }]);

    expect(requirements).toEqual({ questions: [], documents: [], unreadableFields: ['shared-control'] });
  });

  it('recognizes cookie preference entry points used across portal locales', () => {
    for (const label of [
      'Customise Cookies',
      'Cookie settings',
      'Cookie-Einstellungen ändern',
      'Impostazioni cookie',
      'Paramètres des cookies',
      'Cookie-instellingen',
    ]) expect(COOKIE_CUSTOMIZE_RE.test(label)).toBe(true);
    expect(COOKIE_CUSTOMIZE_RE.test('Manage consent')).toBe(false);
    expect(COOKIE_MANAGE_CONSENT_RE.test('Manage consent')).toBe(true);
  });

  it('keeps a concrete action identity across snapshots', () => {
    const first = extract('<form><button type="button">Choose region</button><button type="button">Choose language</button></form>');
    const second = extractFieldsInPage();
    expect(first.buttons[0]).toMatchObject({
      documentInstance: expect.any(String),
      controlInstance: expect.any(String),
      formInstance: expect.any(String),
    });
    expect(second.buttons[0].documentInstance).toBe(first.buttons[0].documentInstance);
    expect(second.buttons[0].controlInstance).toBe(first.buttons[0].controlInstance);
    expect(first.buttons[0].formInstance).toBe(first.buttons[1].formInstance);
    expect(second.buttons[0].formInstance).toBe(first.buttons[0].formInstance);
    expect(second.buttons[1].formInstance).toBe(first.buttons[1].formInstance);
    expect(second.buttons[0].formId).toBe(first.buttons[0].formId);
  });

  it('binds each action snapshot to its selected frame URL, separate from the top-level page URL', async () => {
    const pageUrl = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/job/Zurich/Role_R-42/apply/applyManually';
    const frameUrl = 'https://wd3.myworkdayjobs.com/en-US/Tenant/application?step=1';
    const inFrame = extract('<form><button type="button">Continue</button></form>', frameUrl, { channelType: 'workday' });
    const frame = {
      url: () => frameUrl,
      evaluate: async (fn: Function) => fn === extractFieldsInPage ? inFrame : null,
    };
    const page = { url: () => pageUrl, frames: () => [frame], context: () => null };

    const snapshot = await extractFields(page as any, { listboxOptions: false, channelType: 'workday' });

    expect(snapshot.url).toBe(pageUrl);
    expect(snapshot.frames).toEqual(expect.arrayContaining([expect.objectContaining({ index: 0, url: frameUrl })]));
    expect(snapshot.buttons.find((button: any) => button.text === 'Continue')).toMatchObject({ frame: 0, pageUrl, frameUrl });
  });

  it('opens Yellowshark’s Manage consent surface before its apply control', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    let stage = 0;
    const currentSnapshot = () => stage === 0
      ? {
        url, fields: [],
        buttons: [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false },
          { id: 'manage-consent', text: 'Manage consent', dialog: true, dialogId: 'd1', disabled: false },
        ],
        dialogs: [{ dialogId: 'd1' }], errors: [], captcha: false, passwordVisible: false,
        text: 'This website uses cookies. Manage consent',
      }
      : stage === 1
        ? {
          url, fields: [],
          buttons: [{ id: 'reject', text: 'Reject all cookies', dialog: true, dialogId: 'd1', disabled: false }],
          dialogs: [{ dialogId: 'd1' }], errors: [], captcha: false, passwordVisible: false,
          text: 'Cookie preferences',
        }
        : {
          url, fields: [], buttons: [{ id: 'apply', text: 'JETZT BEWERBEN', disabled: false }],
          dialogs: [], errors: [], captcha: false, passwordVisible: false, text: 'Job posting',
        };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? true : currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        innerText: vi.fn(async () => stage < 2 ? 'Cookie preferences and cookies' : ''),
        first: () => ({
          click: vi.fn(async () => {
            expect(selector).toBe(stage === 0 ? '[data-aa-id="manage-consent"]' : '[data-aa-id="reject"]');
            stage += 1;
          }),
        }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('dismissed');
    expect(stage).toBe(2);
  });

  it('opens Yellowshark Manage consent on a job page without a cookie-manager landmark', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    let stage = 0;
    const currentSnapshot = () => stage === 0
      ? {
        url, fields: [],
        buttons: [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false },
          { id: 'manage-consent', text: 'Manage consent', disabled: false },
        ],
        dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
      }
      : stage === 1
        ? {
          url, fields: [],
          buttons: [{ id: 'reject', text: 'Reject all cookies', context: 'Cookie preferences', cookieSurface: 'banner', disabled: false }],
          dialogs: [], errors: [], captcha: false, passwordVisible: false, text: 'Cookie preferences',
        }
        : {
          url, fields: [], buttons: [{ id: 'apply', text: 'JETZT BEWERBEN', disabled: false }],
          dialogs: [], errors: [], captcha: false, passwordVisible: false, text: 'Job posting',
        };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => {
          expect(selector).toBe(stage === 0 ? '[data-aa-id="manage-consent"]' : '[data-aa-id="reject"]');
          stage += 1;
        }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('dismissed');
    expect(stage).toBe(2);
  });

  it('uses an explicit shadow-root cookie choice after Yellowshark Manage consent', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const { window } = new JSDOM('<!doctype html><html><body><cmp-controls></cmp-controls></body></html>', { url });
    Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
      configurable: true,
      get() { return this.textContent || ''; },
    });
    window.Element.prototype.getBoundingClientRect = function rect() {
      return { width: 20, height: 20, top: 0, left: 0, right: 20, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };
    const shadow = window.document.querySelector('cmp-controls')!.attachShadow({ mode: 'open' });
    const showShadow = (label: string) => {
      shadow.innerHTML = label ? `<p>This website uses cookies.</p><button>${label}</button>` : '<p>Cookies handled.</p>';
    };
    showShadow('');
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('location', window.location);

    let stage = 0;
    const currentSnapshot = () => ({
      url, fields: [],
      buttons: stage < 2
        ? [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
          { ...yellowsharkControl('opener-a'), id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
        ]
        : [{ id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 }],
      dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
    });
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        first: () => ({
          click: vi.fn(async () => {
            expect(selector).toBe('[data-aa-id="manage-consent"]');
            stage = 1;
            showShadow('Reject all cookies');
          }),
        }),
      })),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      evaluate: vi.fn(async (evaluateInPage: Function, args: unknown) => evaluateInPage(args)),
      locator: vi.fn((selector: string) => ({
        first: () => ({
          click: vi.fn(async () => {
            expect(selector).toBe('[data-aa-cookie="1"]');
            expect(shadow.querySelector('button')?.textContent).toBe('Reject all cookies');
            stage = 2;
            showShadow('');
          }),
          evaluate: vi.fn(async (clear: (element: Element) => void) => {
            const button = shadow.querySelector('[data-aa-cookie="1"]');
            if (button) clear(button);
          }),
        }),
      })),
      waitForTimeout: vi.fn(async () => {}),
    };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('dismissed');
    expect(stage).toBe(2);
    window.close();
  });

  it('keeps Yellowshark consent unresolved if a different Manage consent remains after a cookie choice', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    let stage = 0;
    const currentSnapshot = () => stage === 0
      ? {
        url, fields: [],
        buttons: [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
          { id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
          { id: 'reject', text: 'Reject all cookies', context: 'Cookie preferences', cookieSurface: 'banner', disabled: false, frame: 0 },
        ],
        dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
      }
      : {
        url, fields: [],
        buttons: [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
          { id: 'different-manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
        ],
        dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
      };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => {
          expect(selector).toBe('[data-aa-id="reject"]');
          stage = 1;
        }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('unresolved');
    expect(stage).toBe(1);
  });

  it('keeps Yellowshark consent unresolved if a distinct same-ID Manage consent remains', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    let stage = 0;
    const currentSnapshot = () => stage === 0
      ? {
        url, fields: [],
        buttons: [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
          { ...yellowsharkControl('opener-a'), id: 'manage-consent', domId: 'consent-opener', text: 'Manage consent', disabled: false, frame: 0 },
        ],
        dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
      }
      : {
        url, fields: [],
        buttons: [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
          ...(stage === 1 ? [
            { ...yellowsharkControl('opener-a'), id: 'manage-consent', domId: 'consent-opener', text: 'Manage consent', disabled: false, frame: 0 },
            { id: 'reject', text: 'Reject all cookies', context: 'Cookie preferences', cookieSurface: 'banner', disabled: false, frame: 0 },
          ] : [
            { ...yellowsharkControl('opener-b'), id: 'manage-consent', domId: 'consent-opener', text: 'Manage consent', disabled: false, frame: 0 },
          ]),
        ],
        dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
      };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => {
          if (stage === 0) {
            expect(selector).toBe('[data-aa-id="manage-consent"]');
            stage = 1;
          } else {
            expect(selector).toBe('[data-aa-id="reject"]');
            stage = 2;
          }
        }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('unresolved');
    expect(stage).toBe(2);
  });

  it('keeps Yellowshark consent unresolved if a distinct preference control follows the opener', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    let stage = 0;
    const currentSnapshot = () => stage === 0
      ? {
        url, fields: [],
        buttons: [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
          { id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
        ],
        dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
      }
      : stage === 1
        ? {
          url, fields: [],
          buttons: [
            { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
            { id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
            { id: 'reject', text: 'Reject all cookies', context: 'Cookie preferences', cookieSurface: 'banner', disabled: false, frame: 0 },
          ],
          dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
        }
        : {
          url, fields: [],
          buttons: [
            { id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
            { id: 'cookie-preferences', text: 'Cookie preferences', context: 'Cookie preferences', cookieSurface: 'banner', disabled: false, frame: 0 },
          ],
          dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
        };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => {
          if (stage === 0) {
            expect(selector).toBe('[data-aa-id="manage-consent"]');
            stage = 1;
          } else {
            expect(selector).toBe('[data-aa-id="reject"]');
            stage = 2;
          }
        }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('unresolved');
    expect(stage).toBe(2);
  });

  it('resolves Yellowshark consent when the same Manage consent opener remains after a choice', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    let stage = 0;
    const currentSnapshot = () => {
      const buttons = stage === 0
        ? [
          { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
          { ...yellowsharkControl('opener-a'), id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
        ]
        : stage === 1
          ? [
            { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
            { ...yellowsharkControl('opener-a'), id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
            { id: 'reject', text: 'Reject all cookies', context: 'Cookie preferences', cookieSurface: 'banner', disabled: false, frame: 0 },
          ]
          : [
            { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
            { ...yellowsharkControl('opener-a'), id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
          ];
      return { url, fields: [], buttons, dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '' };
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => {
          if (stage === 0) {
            expect(selector).toBe('[data-aa-id="manage-consent"]');
            stage = 1;
          } else {
            expect(selector).toBe('[data-aa-id="reject"]');
            stage = 2;
          }
        }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('dismissed');
    expect(stage).toBe(2);
  });

  it('does not borrow Yellowshark Apply evidence from another frame', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const snapshot = {
      url, fields: [],
      buttons: [
        { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 1 },
        { id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
      ],
      dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : snapshot),
    };
    const otherFrame = { url: () => 'https://ats.example.test/apply' };
    const page = { url: () => url, frames: () => [frame, otherFrame] };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('none');
  });

  it('does not apply the Yellowshark fallback inside an embedded frame', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const snapshot = {
      url, fields: [],
      buttons: [
        { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 1 },
        { id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 1 },
      ],
      dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : snapshot),
    };
    const embeddedFrame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : snapshot),
    };
    const page = { url: () => url, frames: () => [frame, embeddedFrame] };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('none');
  });

  it('does not use the Yellowshark fallback when the snapshot contains application fields', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const snapshot = {
      url,
      fields: [{ id: 'first-name', kind: 'text', label: 'First name', formId: 'application', frame: 0 }],
      buttons: [
        { id: 'apply', text: 'JETZT BEWERBEN', disabled: false, frame: 0 },
        { id: 'manage-consent', text: 'Manage consent', disabled: false, frame: 0 },
      ],
      dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '',
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_evaluateInPage: Function, args: any) => args?.surfacePattern ? false : snapshot),
    };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('none');
  });

  it('does not open an application privacy action labelled Manage consent', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const privacy = extract('<section class="cookie-consent"><span>This website uses cookies.</span><button type="button">Manage consent</button></section>', url);
    const manageConsent = privacy.buttons.find((button: any) => button.text === 'Manage consent');
    expect(manageConsent).toMatchObject({ formId: '' });
    expect(manageConsent).not.toHaveProperty('cookieSurface');
    const frame = { url: () => url, evaluate: vi.fn(async () => privacy) };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, privacy as any);

    expect(result.status).toBe('none');
  });

  it('does not open a role-form privacy action labelled Manage consent', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const privacy = extract('<div id="application-form" role="form" class="consent"><button type="button">Manage consent</button></div>', url);
    const manageConsent = privacy.buttons.find((button: any) => button.text === 'Manage consent');
    expect(manageConsent).toMatchObject({ roleFormId: expect.any(String) });
    expect(manageConsent).not.toHaveProperty('cookieSurface');
    const frame = { url: () => url, evaluate: vi.fn(async () => privacy) };

    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, privacy as any);

    expect(result.status).toBe('none');
  });

  it('recognizes Manage consent when the cookie-manager marker is on body', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const { window } = new JSDOM('<!doctype html><html><body><form id="application"><input name="first-name"><input name="last-name"><input name="email" type="email"></form><button data-aa-id="f1">Manage consent</button><p>Manage your cookies</p></body></html>', { url });
    vi.stubGlobal('document', window.document);
    const snapshot = {
      url,
      fields: [
        { id: 'first-name', kind: 'text', label: 'First name', formId: 'application', frame: 0 },
        { id: 'last-name', kind: 'text', label: 'Last name', formId: 'application', frame: 0 },
        { id: 'email', kind: 'text', inputType: 'email', label: 'Email', formId: 'application', frame: 0 },
      ],
      buttons: [{ id: 'f1', text: 'Manage consent', context: 'Manage your cookies', formId: '', disabled: false, frame: 0 }],
      dialogs: [], errors: [], captcha: false, passwordVisible: false, text: 'Manage your cookies',
    };
    // The manager marker can appear after the extraction; the live check must
    // use it even though this snapshot has no cookieSurface annotation.
    window.document.body.id = 'cookie-manager';
    const preferenceSnapshot = {
      ...snapshot,
      buttons: [{ id: 'reject', text: 'Reject all cookies', context: 'Manage your cookies', cookieSurface: 'banner', disabled: false, frame: 0 }],
      text: 'Cookie preferences',
    };
    const afterClick = { ...preferenceSnapshot, buttons: [], text: 'Job posting' };
    let stage = 0;
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function, args: any) => {
        if (args?.surfacePattern) return evaluateInPage(args);
        return stage === 0 ? snapshot : stage === 1 ? preferenceSnapshot : afterClick;
      }),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => {
          expect(selector).toBe(stage === 0 ? '[data-aa-id="f1"]' : '[data-aa-id="reject"]');
          stage += 1;
        }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('dismissed');
    expect(stage).toBe(2);
    window.close();
  });

  it('does not trust a stale banner marker for Manage consent without a live active surface', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const extracted = extract('<section class="cookie-consent"><span>This website uses cookies.</span><button type="button">Manage consent</button></section>', url);
    const privacy = { ...extracted, buttons: extracted.buttons.map((button: any) => ({ ...button, cookieSurface: 'banner' })) };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function) => evaluateInPage === extractFieldsInPage ? privacy : false),
    };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, privacy as any);

    expect(result.status).toBe('none');
  });

  it('does not open Manage consent from a generic live banner marker', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const extracted = extract('<section class="banner"><span>This website uses cookies.</span><button type="button">Manage consent</button></section>', url);
    expect(extracted.buttons.find((button: any) => button.text === 'Manage consent')).not.toHaveProperty('cookieSurface');
    const privacy = { ...extracted, buttons: extracted.buttons.map((button: any) => ({ ...button, cookieSurface: 'banner' })) };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function, args: any) => args?.surfacePattern ? false : privacy),
    };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, privacy as any);

    expect(result.status).toBe('none');
  });

  it('does not trust a generic shadow surface for Manage consent', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const { window } = new JSDOM('<!doctype html><html><body><div id="application-surface" class="modal"></div></body></html>', { url });
    const host = window.document.getElementById('application-surface')!;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<span>This website uses cookies.</span><button type="button">Manage consent</button>';
    const manageConsent = shadow.querySelector('button')!;
    manageConsent.getBoundingClientRect = () => ({ width: 20, height: 20 } as DOMRect);
    vi.stubGlobal('document', window.document);
    const snapshot = { url, fields: [], buttons: [], dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '' };
    const page = { evaluate: vi.fn(async (evaluateInPage: Function, args: unknown) => evaluateInPage(args)) };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('none');
  });

  it('does not open SuccessFactors cookie settings from the registration dialog', async () => {
    const url = 'https://career5.successfactors.eu/career';
    const registration = extract(`<div role="dialog" aria-modal="true">
      <form id="registration">
        <label>E-Mail-Adresse: *<input type="text" required></label>
        <label>E-Mail-Adresse erneut eingeben: *<input type="text" required></label>
        <label>Wähle ein Kennwort: *<input type="password" required></label>
        <label>Kennwort erneut eingeben: *<input type="password" required></label>
        <label>Vorname: *<input type="text" required></label>
        <label>Nachname: *<input type="text" required></label>
        <label>Land/Region des Wohnorts:*<select required></select></label>
        <label>Benachrichtigung: <input type="checkbox"></label>
        <label>Mehr über Karrierechancen erfahren <input type="checkbox"></label>
        <button type="button">Cookie-Einstellungen</button>
        <button type="button">Lese und akzeptiere die Datenschutzerklärung.</button>
        <button type="submit">Konto anlegen</button>
      </form>
    </div>`, url);
    expect(registration.buttons.map((button: any) => button.text)).toEqual(expect.arrayContaining([
      'Cookie-Einstellungen',
      'Lese und akzeptiere die Datenschutzerklärung.',
      'Konto anlegen',
    ]));
    expect(registration.fields.map((field: any) => field.label)).toEqual(expect.arrayContaining([
      'E-Mail-Adresse: *',
      'E-Mail-Adresse erneut eingeben: *',
      'Wähle ein Kennwort: *',
      'Kennwort erneut eingeben: *',
      'Vorname: *',
      'Nachname: *',
      'Land/Region des Wohnorts:*',
      'Benachrichtigung:',
      'Mehr über Karrierechancen erfahren',
    ]));
    const preferences = registration.buttons.find((button: any) => button.text === 'Cookie-Einstellungen');
    expect(preferences).toMatchObject({ dialog: true, formId: expect.any(String) });

    const frame = { url: () => url, evaluate: vi.fn(async () => registration) };
    const page = { url: () => url, frames: () => [frame] };
    const result = await dismissCookieBanner(page as any, registration as any);

    expect(result.status).toBe('none');
    expect(frame.evaluate).not.toHaveBeenCalled();
  });

  it('marks only an active cookie surface, not a persistent preferences section', () => {
    const active = extract('<div id="cookie-banner"><button type="button">Customise Cookies</button></div>');
    expect(active.buttons.find((button: any) => button.text === 'Customise Cookies')).toMatchObject({ cookieSurface: 'banner' });
    const successFactors = extract('<div role="region" class="cookiePolicy cookiemanager"><button type="button">Alle Cookies ablehnen</button></div>');
    expect(successFactors.buttons.find((button: any) => button.text === 'Alle Cookies ablehnen')).toMatchObject({ cookieSurface: 'banner' });
    const persistent = extract('<main><div class="cookie-preferences"><button type="button">Customise Cookies</button></div></main>');
    expect(persistent.buttons.find((button: any) => button.text === 'Customise Cookies')).not.toHaveProperty('cookieSurface');
  });

  it('dismisses Helsana’s generic consent controls before reading the root receipt', async () => {
    const url = 'https://careers.helsana.ch/';
    const { window } = new JSDOM(`<!doctype html><html><body><div>
      <p>Mit der weiteren Nutzung dieser Website stimmen Sie der Verwendung von Cookies zu.</p>
      <button data-aa-id="accept">Akzeptieren</button>
      <button data-aa-id="close" aria-label="Schließen"></button>
    </div></body></html>`, { url });
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    let dismissed = false;
    const banner = {
      url,
      text: 'Mit der weiteren Nutzung dieser\nWebsite und der Navigation auf dieser Website stimmen Sie der Verwendung von Cookies zu. Vielen Dank. Wir haben deine Unterlagen erhalten.',
      fields: [],
      buttons: [
        { id: 'accept', text: 'Akzeptieren', disabled: false },
        { id: 'close', text: '', ariaLabel: 'Schließen', disabled: false },
      ],
      dialogs: [],
      errors: [],
    };
    const receipt = { ...banner, buttons: [], text: 'Vielen Dank. Wir haben deine Unterlagen erhalten.' };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function, args: unknown) => evaluateInPage === extractFieldsInPage
        ? (dismissed ? receipt : banner) : evaluateInPage(args)),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => { expect(selector).toBe('[data-aa-id="accept"]'); dismissed = true; }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, banner as any);

    expect(result.status).toBe('dismissed');
    expect(dismissed).toBe(true);
    expect(result.snapshot).toMatchObject({ text: receipt.text, buttons: [] });
  });

  it('does not discard an active consent banner merely because its role is site chrome', async () => {
    const url = 'https://careers.helsana.ch/';
    const snapshot = extract(`<div id="cookie-banner" role="banner">
      <p>Mit der weiteren Nutzung dieser Website stimmen Sie der Verwendung von Cookies zu.</p>
      <button type="button">Akzeptieren</button>
      <button type="button" aria-label="Schließen"></button>
    </div>`, url);
    const accept = snapshot.buttons.find((button: any) => button.text === 'Akzeptieren');
    const close = snapshot.buttons.find((button: any) => button.ariaLabel === 'Schließen');
    expect(accept).toMatchObject({ cookieSurface: 'banner', chrome: true });
    expect(close).toMatchObject({ cookieSurface: 'banner', chrome: true });
    let dismissed = false;
    const frame = {
      evaluate: vi.fn(async (evaluateInPage: Function, args: unknown) => evaluateInPage === extractFieldsInPage
        ? { ...snapshot, buttons: dismissed ? [] : snapshot.buttons }
        : evaluateInPage(args)),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => {
          expect(selector).toBe(`[data-aa-id="${accept.id}"]`);
          dismissed = true;
        }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('dismissed');
    expect(dismissed).toBe(true);
  });

  it('reads generic consent copy from the frame that owns its controls', async () => {
    const url = 'https://careers.helsana.ch/';
    let dismissed = false;
    const main = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function) => evaluateInPage === extractFieldsInPage
        ? { url, fields: [], buttons: [], links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false, text: 'Helsana careers' }
        : 'Helsana careers'),
    };
    const bannerSnapshot = {
      url,
      fields: [],
      buttons: [
        { id: 'accept', text: 'Akzeptieren', disabled: false, frame: 1 },
        { id: 'close', text: '', ariaLabel: 'Schließen', disabled: false, frame: 1 },
      ],
      links: [],
      dialogs: [],
      errors: [],
      captcha: false,
      passwordVisible: false,
      text: 'Mit der weiteren Nutzung dieser Website stimmen Sie der Verwendung von Cookies zu.',
    };
    const banner = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function, args: unknown) => {
        if (evaluateInPage === extractFieldsInPage) return { ...bannerSnapshot, buttons: dismissed ? [] : bannerSnapshot.buttons };
        if (args && typeof args === 'object' && 'copyPattern' in args) return true;
        return bannerSnapshot.text;
      }),
      locator: vi.fn((selector: string) => ({
        first: () => ({ click: vi.fn(async () => { expect(selector).toBe('[data-aa-id="accept"]'); dismissed = true; }) }),
      })),
    };
    const page = { url: () => url, frames: () => [main, banner], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, { ...bannerSnapshot, text: 'Helsana careers' } as any);

    expect(result.status).toBe('dismissed');
    expect(dismissed).toBe(true);
  });

  it('does not pair generic consent copy with controls from another container', async () => {
    const url = 'https://careers.example/apply';
    const { window } = new JSDOM(`<!doctype html><html><body>
      <div><p>Mit der weiteren Nutzung dieser Website stimmen Sie der Verwendung von Cookies zu.</p></div>
      <div><button data-aa-id="accept">Akzeptieren</button><button data-aa-id="close" aria-label="Schließen"></button></div>
    </body></html>`, { url });
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    const snapshot = {
      url,
      text: 'Mit der weiteren Nutzung dieser Website stimmen Sie der Verwendung von Cookies zu.',
      fields: [],
      buttons: [
        { id: 'accept', text: 'Akzeptieren', disabled: false },
        { id: 'close', text: '', ariaLabel: 'Schließen', disabled: false },
      ],
      dialogs: [],
      errors: [],
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function, args: unknown) => evaluateInPage === extractFieldsInPage
        ? snapshot : evaluateInPage(args)),
    };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('none');
  });

  it('does not treat two generic OK controls as a cookie choice', async () => {
    const url = 'https://careers.example/apply';
    const cookieContext = {
      cookieContainerId: 'banner',
      cookieContainerText: 'This website uses cookies.',
      disabled: false,
    };
    const snapshot = {
      url,
      fields: [],
      buttons: [
        { ...cookieContext, text: 'OK' },
        { ...cookieContext, text: 'OK' },
      ],
      dialogs: [],
      errors: [],
      text: 'This website uses cookies.',
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async () => snapshot.text),
    };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('none');
  });

  it('chooses Refuser when id-less cookie controls offer Refuser and Accepter', async () => {
    const url = 'https://careers.example/apply';
    let dismissed = false;
    let clicked = '';
    const cookieContext = {
      cookieContainerId: 'banner',
      cookieContainerText: 'This website uses cookies.',
      disabled: false,
      frame: 0,
    };
    const snapshot = {
      url,
      fields: [],
      buttons: [
        { ...cookieContext, text: 'Refuser' },
        { ...cookieContext, text: 'Accepter' },
      ],
      dialogs: [],
      errors: [],
      text: 'This website uses cookies.',
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (evaluateInPage: Function) => evaluateInPage === extractFieldsInPage
        ? { ...snapshot, buttons: dismissed ? [] : snapshot.buttons }
        : snapshot.text),
      locator: vi.fn((selector: string) => ({
        first: () => ({
          click: vi.fn(async () => {
            expect(selector).toBe('[data-aa-id="undefined"]');
            clicked = 'Refuser';
            dismissed = true;
          }),
        }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('dismissed');
    expect(clicked).toBe('Refuser');
  });

  it('opens an active preference center, then applies only its explicit cookie choice', async () => {
    const url = 'https://careers.example/apply';
    let stage = 0;
    const clicks: string[] = [];
    const currentSnapshot = () => stage === 0
      ? { url, fields: [], buttons: [{ id: 'customize', text: '', label: 'Cookie-Einstellungen ändern', ariaLabel: '', dialog: true, dialogId: 'd1', disabled: false }], links: [], dialogs: [{ dialogId: 'd1' }], errors: [], captcha: false, passwordVisible: false }
      : stage === 1
        ? { url, fields: [], buttons: [{ id: 'reject', text: 'Alle Cookies ablehnen', dialog: true, dialogId: 'd1', disabled: false }], links: [], dialogs: [{ dialogId: 'd1' }], errors: [], captcha: false, passwordVisible: false }
        : { url, fields: [], buttons: [{ id: 'login', text: 'Anmelden', disabled: false }], links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async () => currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        innerText: vi.fn(async () => 'Cookie-Einstellungen'),
        first: () => ({
          click: vi.fn(async () => {
            clicks.push(selector);
            stage += 1;
          }),
        }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('dismissed');
    expect(clicks).toEqual(['[data-aa-id="customize"]', '[data-aa-id="reject"]']);
  });

  it('does not treat application-owned cookie settings as a preference center', async () => {
    const url = 'https://career5.successfactors.eu/career';
    const clicks: string[] = [];
    const snapshot = {
      url,
      text: 'Cookie-Einstellungen E-Mail-Adresse: * E-Mail-Adresse erneut eingeben: * Wähle ein Kennwort: * Kennwort erneut eingeben: * Konto anlegen',
      fields: [
        { id: 'email', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse: *', formId: 'registration', dialogId: 'd1', frame: 0 },
        { id: 'email-repeat', kind: 'text', inputType: 'email', label: 'E-Mail-Adresse erneut eingeben: *', formId: 'registration', dialogId: 'd1', frame: 0 },
        { id: 'password', kind: 'text', inputType: 'password', label: 'Wähle ein Kennwort: *', formId: 'registration', dialogId: 'd1', frame: 0 },
        { id: 'password-repeat', kind: 'text', inputType: 'password', label: 'Kennwort erneut eingeben: *', formId: 'registration', dialogId: 'd1', frame: 0 },
      ],
      buttons: [
        { id: 'cookie-settings', text: 'Cookie-Einstellungen', dialog: true, dialogId: 'd1', disabled: false, frame: 0 },
        { id: 'privacy', text: 'Lese und akzeptiere die Datenschutzerklärung.', dialog: true, dialogId: 'd1', disabled: false, frame: 0 },
        { id: 'register', text: 'Konto anlegen', dialog: true, dialogId: 'd1', disabled: false, frame: 0 },
      ],
      links: [],
      dialogs: [{ dialogId: 'd1' }],
      errors: [],
      captcha: false,
      passwordVisible: true,
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async () => snapshot),
      locator: vi.fn((selector: string) => ({
        innerText: vi.fn(async () => snapshot.text),
        first: () => ({ click: vi.fn(async () => { clicks.push(selector); }) }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('none');
    expect(clicks).toEqual([]);
  });

  it('hands off when preferences reveal no explicit cookie decision', async () => {
    const url = 'https://careers.example/apply';
    let stage = 0;
    const clicks: string[] = [];
    const currentSnapshot = () => stage === 0
        ? { url, fields: [], buttons: [{ id: 'customize', text: 'Customise Cookies', cookieSurface: 'banner', disabled: false }], links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false }
      : { url, fields: [], buttons: [{ id: 'save', text: 'Save preferences', disabled: false }], links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async () => currentSnapshot()),
      locator: vi.fn((selector: string) => ({
        first: () => ({
          click: vi.fn(async () => {
            clicks.push(selector);
            stage += 1;
          }),
        }),
      })),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };

    const result = await dismissCookieBanner(page as any, currentSnapshot() as any);

    expect(result.status).toBe('unresolved');
    expect(clicks).toEqual(['[data-aa-id="customize"]']);
  });

  it('dismisses Manage consent from a shadow host beneath a cookie-manager-marked body', async () => {
    const url = 'https://jobs.yellowshark.com/job/example/';
    const { window } = new JSDOM('<!doctype html><html><body><form id="application"><input name="first-name"></form><p>This website uses cookies.</p><cmp-controls></cmp-controls></body></html>', { url });
    Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
      configurable: true,
      get() { return this.textContent || ''; },
    });
    window.Element.prototype.getBoundingClientRect = function rect() {
      return { width: 20, height: 20, top: 0, left: 0, right: 20, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };
    window.document.body.id = 'cookie-manager';
    const host = window.document.querySelector('cmp-controls')!;
    const shadow = host.attachShadow({ mode: 'open' });
    const show = (label: string) => {
      shadow.innerHTML = label ? `<p>This website uses cookies.</p><button>${label}</button>` : '<p>Cookies handled.</p>';
    };
    show('Manage consent');
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('location', window.location);

    const snapshot = { url, fields: [], buttons: [], links: [], dialogs: [], errors: [], captcha: false, passwordVisible: false, text: '' };
    let stage = 0;
    const frame = {
      url: () => url,
      evaluate: vi.fn(async () => snapshot),
    };
    const page = {
      url: () => url,
      frames: () => [frame],
      evaluate: vi.fn(async (evaluateInPage: Function, args: unknown) => evaluateInPage(args)),
      locator: vi.fn(() => ({
        first: () => ({
          click: vi.fn(async () => {
            const button = shadow.querySelector('[data-aa-cookie="1"]') as HTMLButtonElement | null;
            expect(button).toBeTruthy();
            if (stage === 0) {
              stage = 1;
              show('Reject all cookies');
            } else {
              stage = 2;
              show('');
            }
          }),
          evaluate: vi.fn(async (clear: (element: Element) => void) => {
            const button = shadow.querySelector('[data-aa-cookie="1"]');
            if (button) clear(button);
          }),
        }),
      })),
      waitForTimeout: vi.fn(async () => {}),
    };

    const result = await dismissCookieBanner(page as any, snapshot as any);

    expect(result.status).toBe('dismissed');
    expect(stage).toBe(2);
  });

  it('does not open site chrome preferences or accept an unrelated privacy dialog', async () => {
    const url = 'https://careers.example/apply';
    const privacy = {
      url,
      buttons: [
        { id: 'site', text: 'Cookie settings', chrome: true, disabled: false },
        { id: 'accept', text: 'Accept', dialog: true, dialogId: 'd1', context: 'Data privacy notice', disabled: false },
      ],
      dialogs: [{ dialogId: 'd1' }],
    };
    const frame = {
      url: () => url,
      evaluate: vi.fn(async () => privacy),
      locator: vi.fn(() => ({ innerText: vi.fn(async () => 'Data privacy notice') })),
    };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, privacy as any);

    expect(result.status).toBe('none');
  });

  it('does not click a footer cookie-preferences link without an active banner', async () => {
    const url = 'https://careers.example/apply';
    const footer = {
      url,
      buttons: [{ id: 'footer-cookie', text: 'Cookie Preferences', label: 'Cookie Preferences', context: 'Cookie banner', section: 'Footer', disabled: false }],
      dialogs: [],
    };
    const frame = { url: () => url, evaluate: vi.fn(async () => footer) };
    const page = { url: () => url, frames: () => [frame] };

    const result = await dismissCookieBanner(page as any, footer as any);

    expect(result.status).toBe('none');
  });

  it('uses the extracted SuccessFactors marker when a private-use upload button has only a generated snapshot id', async () => {
    let uploaded = false;
    const snapshot = extract(`
      <form>
        <label>Email address<input type="email" required></label>
        <label>Choose password<input type="password" required></label>
        <label>Repeat password<input type="password" required></label>
        <label>Do you hold a valid work permit for Switzerland?<input required></label>
        <button type="button" id="cv-upload-control" data-automation-id="action"></button>
        <button type="submit">Submit application</button>
      </form>`, 'https://career5.successfactors.eu/careers') as any;
    const icon = snapshot.buttons.find((button: any) => button.text === '');
    expect(icon).toMatchObject({ domId: 'cv-upload-control', dataAutomationId: 'action' });
    expect(icon.id).toMatch(/^f\d+$/);
    expect(snapshot.passwordVisible).toBe(true);

    const frame = {
      url: () => snapshot.url,
      evaluate: vi.fn(async () => uploaded
        ? { ...snapshot, fields: [...snapshot.fields, { id: 'f99', kind: 'file', label: 'CV' }] }
        : snapshot),
      locator: vi.fn((selector: string) => {
        expect(selector).toBe(`[data-aa-id="${icon.id}"]`);
        return { first: () => ({ click: vi.fn(async () => { uploaded = true; }) }) };
      }),
    };
    const fileInput = {
      waitFor: vi.fn(async () => {}),
      setInputFiles: vi.fn(async () => {}),
    };
    const page = {
      url: () => snapshot.url,
      frames: () => [frame],
      mainFrame: () => frame,
      locator: vi.fn((selector: string) => selector === '.group_head'
        ? { count: vi.fn(async () => 0) }
        : { first: () => fileInput }),
      waitForLoadState: vi.fn(async () => {}),
    };

    const result = await openFormSections(page as any, snapshot, { files: { cv: '/tmp/candidate-cv.pdf' } });

    expect(result.cv).toBe('uploaded');
    expect(uploaded).toBe(true);
    expect(result.snapshot.fields.some((field: any) => field.kind === 'file')).toBe(true);
  });

  it('keeps a document-specific SuccessFactors upload id when nearby field text polluted the context', () => {
    const page = extract(`
      <form>
        <label>Email address<input type="email" required></label>
        <label>Choose password<input type="password" required></label>
        <label>Repeat password<input type="password" required></label>
        <label>Do you hold a valid work permit for Switzerland?<input required></label>
        <button type="button" id="cv-upload-control" data-automation-id="action"></button>
        <button type="submit">Submit application</button>
      </form>`, 'https://career5.successfactors.eu/careers');

    expect(uploadButtonFor(page, 'cv')).toMatchObject({ domId: 'cv-upload-control', text: '' });
    expect(uploadButtonFor({
      ...page,
      buttons: [{ ...page.buttons.find((button: any) => button.domId === 'cv-upload-control'), domId: 'cv-preview-control' }],
    }, 'cv')).toBeNull();
  });

  it('rejects an icon identity that names a document download action', () => {
    expect(uploadButtonCandidatesFor({
      buttons: [{ text: '', domId: 'cv-scarica', context: 'required question' }],
    }, 'cv')).toEqual([]);
  });

  it.each([
    ['https://www.google.com/recaptcha/api2/anchor?size=normal', 'g-recaptcha-response'],
    ['https://newassets.hcaptcha.com/captcha/v1/test?frame=checkbox', 'h-captcha-response'],
    ['https://challenges.cloudflare.com/turnstile/test', 'cf-turnstile-response'],
  ])('recognizes an answered %s challenge while keeping unresolved widgets pending', (src, name) => {
    const iframe = `<iframe src="${src}" data-size="200"></iframe>`;
    expect(extract(`${iframe}<textarea name="${name}"></textarea>`).captcha).toBe(true);
    expect(extract(`${iframe}<textarea name="${name}">solved-token</textarea>`).captcha).toBe(false);
    expect(extract(`${iframe}<textarea name="${name}">solved-token</textarea><textarea name="${name}"></textarea>`).captcha).toBe(true);
  });

  it('recognizes a page-level Cloudflare verification interstitial without a widget iframe', () => {
    const page = extract(`
      <main>
        <h1>Verifica di sicurezza</h1>
        <p>Perché questa verifica richiede più tempo?</p>
        <p>La verifica può richiedere più tempo a causa di un computer datato o di una connessione internet lenta.</p>
      </main>`, 'https://www.alten.ch/de/jobs/879-google-cloud-platform/apply');

    expect(page.fields).toEqual([]);
    expect(page.buttons).toEqual([]);
    expect(page.captcha).toBe(true);
  });

  it('recognizes a silent Cloudflare challenge bootstrap without rendered copy', () => {
    const page = extract(
      '<script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1?ray=test"></script>',
      'https://www.alten.ch/jobs/879-google-cloud-platform/apply/',
    );

    expect(page.fields).toEqual([]);
    expect(page.buttons).toEqual([]);
    expect(page.captcha).toBe(true);
  });

  it('recognizes the visible challenge spinner and ignores ordinary JS detection', () => {
    expect(extract('<div id="challenge-spinner"></div>').captcha).toBe(true);
    expect(extract('<form><label>Name<input name="name" required></label><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></form>').captcha).toBe(false);
  });

  it.each([
    ['a hidden challenge template', '<form><label>Name<input name="name" required></label><div id="challenge-stage" hidden></div></form>'],
    ['ordinary application copy', '<form><label>Name<input name="name" required></label><p>Our help text says checking your browser can take a moment.</p></form>'],
  ])('does not treat %s as an active Cloudflare interstitial', (_label, html) => {
    expect(extract(html).captcha).toBe(false);
  });

  // Giro di prova 2026-10-01 on JOIN: the CV drop zone had no label, only "file:_r_3_:input",
  // so the planner skipped it and the run handed the application over.
  it('names an unlabelled drop zone by its heading and zone text, not by a generated id', () => {
    const page = extract(`
      <h1>Carica il tuo CV</h1>
      <div class="dropzone"><div><span>Carica file</span><p>Fare clic per sfogliare o trascinare qui un file.</p>
        <input type="file" id="file:_r_3_:input" accept=".pdf"></div></div>
      <label for="city">Località</label><input id="city" name="city">
      <input name="nickname">`);
    const file = page.fields.find((field: any) => field.kind === 'file');
    // The heading names the step; the zone adds the text nearest before the input.
    expect(file.label).toBe('Carica il tuo CV · Fare clic per sfogliare o trascinare qui un file.');
    // A real label or a meaningful name is kept as before.
    expect(page.fields.find((field: any) => field.name === 'city').label).toBe('Località');
    expect(page.fields.find((field: any) => field.name === 'nickname').label).toBe('nickname');
  });

  it('keeps the surrounding section for a bare CAP label', () => {
    const page = extract(`
      <section aria-label="Indirizzo di residenza"><label for="home-cap">CAP</label><input id="home-cap" required></section>
      <section aria-label="Employer address"><label for="work-cap">CAP</label><input id="work-cap" required></section>`);
    expect(page.fields.find((field: any) => field.context?.includes('Indirizzo di residenza'))).toMatchObject({ label: 'CAP' });
    expect(page.fields.find((field: any) => field.context?.includes('Employer address'))).toMatchObject({ label: 'CAP' });
  });

  it('keeps sibling address labels under a generic fieldset legend', () => {
    const page = extract(`
      <fieldset><legend>Dati anagrafici</legend>
        <label for="street">Indirizzo *</label><input id="street">
        <label for="cap">CAP *</label><input id="cap" required>
      </fieldset>`);
    expect(page.fields.find((field: any) => field.label === 'CAP *')).toMatchObject({ context: expect.stringContaining('Indirizzo') });
  });

  it('reads a legacy checkbox sentence next to a technical input name', () => {
    const page = extract(`
      <table><tr><td><input type="checkbox" name="agbs_check" data-size="1"> Accetto la memorizzazione elettronica dei miei dati ai sensi delle disposizioni in materia di protezione dei dati.</td></tr></table>`);
    expect(page.fields.find((field: any) => field.name === 'agbs_check')).toMatchObject({
      kind: 'checkbox',
      label: expect.stringContaining('Accetto la memorizzazione elettronica dei miei dati'),
    });
  });

  // Giro di prova 2026-10-01 on JOIN: option cards are ARIA radios with no native input.
  it('reads an ARIA radio group as one question with its options, and the chosen one', () => {
    const card = (letter: string, title: string, text: string, checked = false) => `
      <div><div role="radio" aria-checked="${checked}" tabindex="0"><div><p>${letter}</p></div>
        <div><p>${title}</p><p>${text}</p></div></div></div>`;
    const page = extract(`
      <div><h2>Qual è il suo stato di autorizzazione al lavoro per Svizzera?</h2><div><div>
        ${card('a', 'Posso lavorare qui senza alcuna restrizione', 'Ho la cittadinanza.')}
        ${card('b', 'Posso lavorare qui, ma solo per un periodo limitato', 'Fino alla scadenza.', true)}
        ${card('d', 'Non posso ancora lavorare qui', 'Serve un permesso.')}
      </div></div></div>`);
    expect(page.fields).toHaveLength(1);
    const [field] = page.fields;
    expect(field).toMatchObject({ kind: 'radio', label: 'Qual è il suo stato di autorizzazione al lavoro per Svizzera?' });
    expect(field.options.map((option: any) => option.label)).toEqual([
      'Posso lavorare qui senza alcuna restrizione — Ho la cittadinanza.',
      'Posso lavorare qui, ma solo per un periodo limitato — Fino alla scadenza.',
      'Non posso ancora lavorare qui — Serve un permesso.',
    ]);
    expect(field.value).toBe('Posso lavorare qui, ma solo per un periodo limitato — Fino alla scadenza.');
    expect(field.options.every((option: any) => /^f\d+$/.test(option.aaId))).toBe(true);
  });

  // JOIN's date question is one widget: the two generated comboboxes choose
  // year/month and the day buttons choose the value.
  it('reads a JOIN date picker as one required date field', () => {
    const page = extract(`
      <h2>Quando sei nato?</h2>
      <div data-scope="date-picker" data-part="root" data-empty="">
        <button type="button" data-part="prev-trigger" aria-label="Switch to previous month"></button>
        <input role="combobox" id="select-input-_r_n_" value="">
        <input role="combobox" id="select-input-_r_o_" value="">
        <button type="button" data-part="next-trigger" aria-label="Switch to next month"></button>
        <table data-part="table"><tbody><tr>
          <td role="gridcell"><div data-part="table-cell-trigger" role="button" data-value="1990-05-11">11</div></td>
          <td role="gridcell"><div data-part="table-cell-trigger" role="button" data-value="1990-05-12">12</div></td>
        </tr></tbody></table>
      </div>`);
    expect(page.fields).toHaveLength(1);
    expect(page.fields[0]).toMatchObject({ kind: 'date', inputType: 'date', label: 'Quando sei nato?', required: true, value: '' });
    // JSDOM does not expose innerText for the role=button day cells, but the
    // month controls are reported exactly as they are by the browser.
    expect(page.buttons.map((button: any) => button.text)).toEqual(expect.arrayContaining(['Switch to previous month', 'Switch to next month']));

    const selected = extract(`
      <h2>Quando sei nato?</h2>
      <div data-scope="date-picker" data-part="root">
        <table data-part="table"><tbody><tr><td><div data-part="table-cell-trigger" role="button" data-value="1990-05-12" data-selected="">12</div></td></tr></tbody></table>
      </div>`);
    expect(selected.fields[0]).toMatchObject({ kind: 'date', value: '1990-05-12' });
  });

  // Review of #10698.
  it('prefers a meaningful id to a generated name, skips hidden headings and never reads a label from inside a control', () => {
    expect(extract('<input name="input-7" id="email-address">').fields[0].label).toBe('email-address');
    const steps = extract('<h2>Current step</h2><h2 hidden>Inactive step</h2><div><input id="input-7"></div>');
    expect(steps.fields[0].label).toContain('Current step');
    expect(steps.fields[0].label).not.toContain('Inactive step');
    const country = extract('<h2>Paese</h2><div><select id="input-7"><option>Italia</option><option>Svizzera</option></select></div>');
    expect(country.fields[0].label).toBe('Paese');
    // Second round: another section's heading, and a sibling field's question, name nothing here.
    expect(extract('<section><h2>Inactive step</h2></section><section><div><input id="input-7"></div></section>').fields[0].label).not.toContain('Inactive step');
    const pair = extract('<div><span>First question</span><input id="input-7"><span>Second question</span><input id="input-8"></div>');
    expect(pair.fields.map((field: any) => field.label)).toEqual(['First question', 'Second question']);
    const unlabelledPair = extract('<div><span>First question</span><input id="input-7"><input id="input-8"></div>');
    expect(unlabelledPair.fields.map((field: any) => field.label)).toEqual(['First question', 'input-8']);
    const pageCopy = extract('<main><p>Welcome to our careers page.</p><form><div><input id="input-9"></div></form></main>');
    expect(pageCopy.fields[0].label).toBe('input-9');
    const formQuestion = extract('<form><span>Form question</span><input id="input-10"></form>');
    expect(formQuestion.fields[0].label).toBe('Form question');
    const formCopy = extract('<form><p>Complete all sections before applying.</p><input id="input-11"></form>');
    expect(formCopy.fields[0].label).toBe('input-11');
    const formInstruction = extract('<form><span>Complete all sections before applying.</span><input id="input-12"></form>');
    expect(formInstruction.fields[0].label).toBe('input-12');
    const formInstructionWithoutPeriod = extract('<form><span>Complete all sections before applying</span><input id="input-13"></form>');
    expect(formInstructionWithoutPeriod.fields[0].label).toBe('input-13');
    const completeFormInstruction = extract('<form><span>Complete this form</span><input id="input-34"></form>');
    expect(completeFormInstruction.fields[0].label).toBe('input-34');
    for (const [instruction, id] of [
      ['Complete the form', 'input-35'],
      ['Compila il modulo', 'input-36'],
      ['Füllen Sie das Formular aus', 'input-37'],
      ['Veuillez remplir le formulaire', 'input-38'],
    ]) {
      const genericFormInstruction = extract(`<form><span>${instruction}</span><input id="${id}"></form>`);
      expect(genericFormInstruction.fields[0].label).toBe(id);
    }
    const genericHeading = extract('<form><h2>Complete the form</h2><div><input id="input-39"></div></form>');
    expect(genericHeading.fields[0].label).toBe('input-39');
    for (const [instruction, id] of [
      ['Complete this form', '_r_1_'],
      ['Complete the form', '_r_2_'],
      ['Completa il modulo', '_r_3_'],
      ['Vervollständigen Sie das Formular', '_r_4_'],
      ['Veuillez remplir le formulaire', '_r_5_'],
      ['Bitte das Formular ausfüllen', '_r_6_'],
    ]) {
      const genericFormInstruction = extract(`<div><span>${instruction}</span><input id="${id}"></div>`);
      expect(genericFormInstruction.fields[0].label).toBe(id);
    }
    const nearbyFormQuestion = extract('<form><span>What should I complete on this form?</span><input id="_r_6_"></form>');
    expect(nearbyFormQuestion.fields[0].label).toBe('What should I complete on this form?');
    const longerFormQuestion = extract('<div><span>Complete this form? What should I enter?</span><input id="_r_1_"></div>');
    expect(longerFormQuestion.fields[0].label).toBe('Complete this form? What should I enter?');
    for (const [instruction, id] of [
      ['Completa tutti i campi prima di inviare la candidatura', 'input-15'],
      ['Completa il modulo prima dell’invio', 'input-19'],
      ['Si prega di compilare tutti i campi', 'input-21'],
      ['Bitte füllen Sie alle Felder aus, bevor Sie sich bewerben', 'input-16'],
      ['Bitte füllen Sie alle Felder aus bevor Sie sich bewerben', '_r_7_'],
      ['Bitte füllen Sie sämtliche Felder aus', 'input-20'],
      ['Veuillez remplir tous les champs avant de soumettre votre candidature', 'input-17'],
      ['Merci de compléter tous les champs', 'input-22'],
    ]) {
      const genericInstruction = extract(`<form><span>${instruction}</span><input id="${id}"></form>`);
      expect(genericInstruction.fields[0].label).toBe(id);
    }
    for (const [parts, id] of [
      [['Completa tutti i', 'campi prima di inviare la candidatura'], 'input-31'],
      [['Bitte füllen Sie alle', 'Felder aus, bevor Sie sich bewerben'], 'input-32'],
      [['Veuillez remplir tous les', 'champs avant de soumettre votre candidature'], 'input-33'],
    ]) {
      const splitInstruction = extract(`<form><span>${parts[0]}</span><span>${parts[1]}</span><input id="${id}"></form>`);
      expect(splitInstruction.fields[0].label).toBe(id);
    }
    const formPromptDiv = extract('<form><div class="question">Do you have a permit?</div><input id="input-14"></form>');
    expect(formPromptDiv.fields[0].label).toBe('Do you have a permit?');
    const ancestorQuestion = extract('<form><div><span>Wrapped question</span><div><input id="input-23"></div></div></form>');
    expect(ancestorQuestion.fields[0].label).toBe('Wrapped question');
    const ancestorPair = extract('<form><div><span>First wrapped question</span><div><input id="input-24"></div><span>Second wrapped question</span><div><input id="input-25"></div></div></form>');
    expect(ancestorPair.fields.map((field: any) => field.label)).toEqual(['First wrapped question', 'Second wrapped question']);
    const orientedAncestorLabel = extract('<form><div><input id="input-27"></div><span>Second wrapped question</span><div><input id="input-28"></div></form>');
    expect(orientedAncestorLabel.fields.map((field: any) => field.label)).toEqual(['input-27', 'Second wrapped question']);
    const nestedSiblingQuestion = extract('<form><span>First <span>nested</span> question?</span><input id="input-26"></form>');
    expect(nestedSiblingQuestion.fields[0].label).toBe('First nested question?');
    const pageParentCopy = extract('<main><span>Careers at Example</span><input id="input-29"></main>');
    expect(pageParentCopy.fields[0].label).toBe('input-29');
    const optionNotLabel = extract('<form><div role="group"><input id="input-30" role="combobox" aria-controls="choices"><div id="choices" role="listbox"><div role="option">Open vacancy</div></div></div></form>');
    expect(optionNotLabel.fields[0].label).toBe('input-30');
    const privacyPrompt = extract('<form><span class="question">Seleziona questa casella per confermare di aver letto l’<span>Informativa sulla privacy</span> per i candidati.</span><input id="input-18" type="checkbox" required></form>');
    const fullPrivacyLabel = 'Seleziona questa casella per confermare di aver letto l’Informativa sulla privacy per i candidati.';
    expect(privacyPrompt.fields[0].label).toBe(fullPrivacyLabel);
    const privacyField = {
      ...privacyPrompt.fields[0],
      question: fullPrivacyLabel,
      applicationQuestion: fullPrivacyLabel,
      type: 'checkbox',
      required: true,
    };
    expect(operationalDefaultAnswer(privacyField)).toMatchObject({ value: 'true', topic: 'privacy_review_ack', source: 'policy_default' });
    const privacyPlan = guardPlan({
      actions: [],
      missingRequired: [{ fieldId: privacyField.id, question: fullPrivacyLabel, why: '', type: 'checkbox', options: [] }],
    }, [privacyField], { answers: {}, profile: {}, portalQuestionsAnswered: [] });
    expect(privacyPlan.actions).toContainEqual(expect.objectContaining({
      fieldId: privacyField.id,
      action: 'check',
      value: 'true',
      source: 'policy_default',
    }));
    const optionalConsent = {
      id: 'optional-marketing',
      kind: 'checkbox',
      type: 'checkbox',
      label: 'Accetto di ricevere comunicazioni promozionali e newsletter.',
      question: 'Accetto di ricevere comunicazioni promozionali e newsletter.',
      applicationQuestion: 'Accetto di ricevere comunicazioni promozionali e newsletter.',
      required: false,
    };
    expect(operationalDefaultAnswer(optionalConsent)).toBeNull();
    expect(guardPlan({ actions: [], missingRequired: [] }, [optionalConsent], { answers: {}, profile: {}, portalQuestionsAnswered: [] }).actions).toEqual([]);
  });

  it('reads a radio group required only by its label as required, and asks the candidate for it', () => {
    const page = extract(`
      <fieldset>
        <legend>Geschlecht* (erforderlich)</legend>
        <label><input type="radio" name="gender" value="f"> Weiblich</label>
        <label><input type="radio" name="gender" value="m"> Männlich</label>
      </fieldset>
      <fieldset>
        <legend>Newsletter</legend>
        <label><input type="radio" name="news" value="y"> Ja</label>
        <label><input type="radio" name="news" value="n"> Nein</label>
      </fieldset>`);
    const gender = page.fields.find((field: any) => field.name === 'gender');
    const news = page.fields.find((field: any) => field.name === 'news');
    expect(gender).toMatchObject({ kind: 'radio', label: 'Geschlecht* (erforderlich)', required: true });
    expect(gender.options.map((option: any) => option.label)).toEqual(['Weiblich', 'Männlich']);
    expect(news).toMatchObject({ kind: 'radio', required: false });

    // No gender in the candidate's data: an invented answer is dropped and the question goes to the candidate.
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const guarded = guardPlan({ actions: [{ fieldId: gender.id, action: 'select', source: 'rule', value: 'Weiblich' }], missingRequired: [] }, page.fields, candidate);
    expect(guarded.actions).toEqual([]);
    expect(guarded.missingRequired).toEqual([expect.objectContaining({ fieldId: gender.id, question: 'Geschlecht', type: 'choice', options: ['Weiblich', 'Männlich'] })]);
  });

  it('keeps a city name in a SuccessFactors radio option out of address-owner unreadable handoff', () => {
    const page = extract(`
      <form>
        <label><input type="radio" name="recruiter-visibility" value="yes" required>Alle Recruiter*innen der Stadt Zürich (mehrere Hundert Personen in allen Organisationseinheiten; erforderlich, damit Ihr Profil gefunden und berücksichtigt werden kann)</label>
        <label><input type="radio" name="recruiter-visibility" value="no">Nein</label>
      </form>`, 'https://career2.successfactors.eu/career');
    const field = page.fields.find((entry: any) => entry.name === 'recruiter-visibility');
    const candidate = { answers: {}, profile: {}, portalQuestionsAnswered: [] };
    const guarded = guardPlan({
      actions: [{ fieldId: field.id, action: 'select', source: 'rule', value: field.options[0].label }],
      missingRequired: [],
    }, page.fields, candidate);

    expect(guarded.actions).toEqual([]);
    expect(guarded.missingRequired).toEqual([expect.objectContaining({ fieldId: field.id, type: 'choice' })]);
    const requirements = portalRequirementsFromMissingRequired(page.fields, guarded.missingRequired, { candidate, candidateLocale: 'it' });
    expect(requirements.unreadableFields).toBeUndefined();
    expect(requirements.questions).toEqual([expect.objectContaining({
      applicationQuestion: field.label,
      type: 'choice',
      applicationOptions: [field.options[0].label, 'Nein'],
    })]);
  });

  // Giro di prova 2026-10-01 on JOIN: every step reported the page title as a form error.
  it('reads the form’s own messages, not a route announcer only screen readers get', () => {
    const page = extract(`
      <p id="__next-route-announcer__" role="alert" aria-live="assertive" data-size="1">Frontaliere Ticino (Stabio): Infermiere/a</p>
      <label for="mail">E-Mail</label><input id="mail" type="email">
      <div role="alert">Inserisci un indirizzo e-mail valido</div>`);
    expect(page.errors).toEqual(['Inserisci un indirizzo e-mail valido']);
    // Review of #10707: a visually hidden validation message is still the form's own.
    const hidden = extract('<label for="m">E-Mail</label><input id="m" type="email"><div role="alert" data-size="1">Invalid email</div>');
    expect(hidden.errors).toEqual(['Invalid email']);
    // Second review: no size at all (0 px) is still a message; a hidden template is not.
    const zero = extract('<input id="m" type="email"><div role="alert" data-size="0">Invalid email</div><div class="error" style="display:none">Old message</div>');
    expect(zero.errors).toEqual(['Invalid email']);
  });

  // career-ops counts the final answer: a limit stated in words or by a counter is a limit too.
  it('reads a length limit the form states only in words or with a counter', () => {
    const page = extract(`
      <div><label for="a">Motivazione</label><div><textarea id="a" aria-describedby="a-help"></textarea><small id="a-help">Massimo 500 caratteri</small></div></div>
      <div><label for="b">Anschreiben</label><div><textarea id="b" aria-describedby="b-count"></textarea><span id="b-count">0 / 1000</span></div></div>
      <div><p>Schritt 1 / 12</p><label for="c">Bemerkungen</label><div><textarea id="c"></textarea></div></div>
      <div><label for="d">Telefono</label><input id="d" maxlength="20"></div>`);
    const limit = (id: string) => page.fields.find((field: any) => field.name === '' && field.label && field.id && document.querySelector(`[data-aa-id="${field.id}"]`)?.id === id)?.maxLength;
    expect(limit('a')).toBe(500);
    expect(limit('b')).toBe(1000);
    expect(limit('c')).toBeNull();
    expect(limit('d')).toBe(20);
  });

  it('says which <form> a control is sent with', () => {
    const page = extract('<form><label for="p">Password</label><input id="p" type="password"><label for="cv">Resume</label><input id="cv" type="file"></form>'
      // Both forms hold an upload, so both are the application's (a form without one beside it is left out of the snapshot).
      + '<form><label for="q">Suche</label><input id="q"><label for="att">Anhang</label><input id="att" type="file"></form><label for="alone">Notiz</label><input id="alone">');
    expect(page.fields.map((field: any) => [field.label, field.form])).toEqual([['Password', 0], ['Resume', 0], ['Suche', 1], ['Anhang', 1], ['Notiz', -1]]);
  });

  // Coop's SuccessFactors form, mapped on 2026-10-03.
  it('reads SuccessFactors’ picklists as selects and its UI5 birth date as a date field', () => {
    const page = extract(`
      <input aria-label="Anrede" type="text" placeholder="Bitte auswählen" role="combobox" aria-owns="63:_listSelect" aria-required="true" class="rcmpaginatedselectinput">
      <input aria-label="Nationalité" type="text" value="Aucune sélection" role="combobox" aria-owns="64:_listSelect" aria-required="true">
      <input aria-label="Suche" type="text" role="combobox" aria-controls="results">
      <div id="97:_datepicker" class="datePicker"><ui5-date-picker-xweb-calendar-widget ui5-date-picker="" title="Geburtsdatum" accessible-name="Geburtsdatum" format-pattern="dd.MM.yyyy" required="" placeholder="TT.MM.JJJJ"></ui5-date-picker-xweb-calendar-widget></div>`);
    const anrede = page.fields.find((field: any) => field.label === 'Anrede');
    expect(anrede).toMatchObject({ kind: 'combobox', required: true, selectLike: true, ownedList: '63:_listSelect' });
    expect(page.fields.find((field: any) => field.label === 'Nationalité')).toMatchObject({ selectLike: true, ownedList: '64:_listSelect' });
    // A search box is no select, even with a list of its own.
    expect(page.fields.find((field: any) => field.label === 'Suche')).toMatchObject({ kind: 'combobox', selectLike: false });
    expect(page.fields.find((field: any) => field.label === 'Geburtsdatum')).toMatchObject({ kind: 'text', inputType: 'date', widget: 'ui5-date', datePattern: 'dd.MM.yyyy', required: true });
  });

  it('recognizes required lazy SuccessFactors lists without prompt decoration', () => {
    const page = extract(`
      <form>
        <label for="permit">Do you hold a valid work permit for Switzerland?</label>
        <input id="permit" type="text" role="combobox" aria-controls="permit-list" aria-required="true">
        <ul id="permit-list" role="listbox"></ul>
        <label for="source">How did you hear about this position?</label>
        <input id="source" type="text" role="combobox" aria-owns="source-list" required>
        <ul id="source-list" role="listbox"></ul>
        <button type="button"></button>
        <button type="button">Read and accept the data privacy statement.</button>
        <button type="submit">Apply</button>
      </form>`, 'https://career5.successfactors.eu/careers');

    expect(page.fields.filter((field: any) => ['Do you hold a valid work permit for Switzerland?', 'How did you hear about this position?'].includes(field.label))).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'combobox', required: true, selectLike: true, ownedList: 'permit-list' }),
      expect.objectContaining({ kind: 'combobox', required: true, selectLike: true, ownedList: 'source-list' }),
    ]));
    expect(page.buttons.map((button: any) => button.text)).toEqual(expect.arrayContaining([
      '',
      'Read and accept the data privacy statement.',
      'Apply',
    ]));
  });

  it('binds a listbox control to its sole popup list and rejects an ambiguous popup', () => {
    const bound = extract(`
      <button type="button" aria-haspopup="listbox" aria-controls="choice-popup">Question 1</button>
      <div id="choice-popup"><ul id="choice-list" role="listbox"><li role="option">First pet?</li></ul></div>`);
    expect(bound.fields.find((field: any) => field.kind === 'listbox')).toMatchObject({ ownedList: 'choice-list' });

    const ambiguous = extract(`
      <button type="button" aria-haspopup="listbox" aria-controls="choice-popup">Question 1</button>
      <div id="choice-popup"><ul id="choice-a" role="listbox"><li role="option">First pet?</li></ul>
        <ul id="choice-b" role="listbox"><li role="option">Favorite city?</li></ul></div>`);
    expect(ambiguous.fields.find((field: any) => field.kind === 'listbox')).toMatchObject({ ownedListAmbiguous: true });
    expect(ambiguous.fields.find((field: any) => field.kind === 'listbox')).not.toHaveProperty('ownedList');
  });

  it('recognizes a branded SuccessFactors tenant from its application route', () => {
    const page = extract(`
      <form>
        <label for="permit">Do you hold a valid work permit for Switzerland? (erforderlich)</label>
        <input id="permit" type="text" role="combobox" aria-controls="popup" aria-owns="popup permit-list">
        <div id="popup"></div><ul id="permit-list" role="listbox"></ul>
        <label for="optional">Optional source</label>
        <input id="optional" type="text" role="combobox" aria-controls="optional-list">
        <ul id="optional-list" role="listbox"></ul>
      </form>`, 'https://careers.example.ch/talentcommunity/apply/1448418433/?locale=en_US');

    expect(page.fields.find((field: any) => /^Do you hold a valid work permit for Switzerland\?/.test(field.label))).toMatchObject({
      kind: 'combobox',
      required: true,
      selectLike: true,
      ownedList: 'permit-list',
    });
    expect(page.fields.find((field: any) => field.label === 'Optional source')).toMatchObject({
      kind: 'combobox',
      required: false,
      selectLike: false,
      ownedList: 'optional-list',
    });
  });

  it('forwards the validated ATS context to every portal frame', async () => {
    const url = 'https://careers.example.ch/careers';
    const html = `<form>
      <label for="permit" data-required>Do you hold a valid work permit for Switzerland?</label>
      <input id="permit" type="text" role="combobox" aria-controls="popup" aria-owns="popup permit-list">
      <div id="popup"></div><ul id="permit-list" role="listbox"></ul>
    </form>`;
    extract(html, url);
    const context = {};
    const frame = {
      url: () => url,
      evaluate: vi.fn(async (_fn: unknown, args: Record<string, string>) => extractFieldsInPage(args)),
    };
    const page = { url: () => url, frames: () => [frame], context: () => context };
    registerPortalChannelType(context, 'successfactors');

    const snapshot = await extractFields(page as any, { listboxOptions: false });
    expect(snapshot.fields.find((field: any) => field.label === 'Do you hold a valid work permit for Switzerland?'))
      .toMatchObject({ selectLike: true, ownedList: 'permit-list' });
    expect(frame.evaluate).toHaveBeenCalledWith(extractFieldsInPage, { channelType: 'successfactors' });
  });

  it('keeps a required non-SuccessFactors ARIA autocomplete as a text combobox', () => {
    const page = extract(`
      <form>
        <label for="city">City</label>
        <input id="city" type="text" role="combobox" class="rcmpaginatedselectinput" aria-controls="city-options" aria-required="true">
        <ul id="city-options" role="listbox"></ul>
      </form>`, 'https://jobs.example.ch/apply');

    expect(page.fields.find((field: any) => field.label === 'City')).toMatchObject({
      kind: 'combobox',
      required: true,
      selectLike: false,
      ownedList: 'city-options',
    });
  });

  it('can read mounted later-step fields only for an explicit pre-read pass', () => {
    const html = `
      <form>
        <label for="first">First question *</label><input id="first" required>
        <div data-size="0"><label data-size="0" for="later">Later question *</label><input data-size="0" id="later" required></div>
        <input id="hidden-native" type="hidden" value="trap">
      </form>`;
    expect(extract(html).fields.map((field: any) => field.label)).toEqual(['First question *']);
    expect(extract(html, 'https://live.solique.ch/apply', { includeHidden: true }).fields.map((field: any) => field.label))
      .toEqual(['First question *', 'Later question *']);
    const conditional = `<form>
      <label for="first">First question *</label><input id="first" required>
      <div aria-hidden="true"><label for="conditional">Conditional question *</label><input id="conditional" required></div>
    </form>`;
    expect(extract(conditional, 'https://live.solique.ch/apply', { includeHidden: true }).fields.map((field: any) => field.label))
      .toEqual(['First question *']);
    const cssConditional = `<form>
      <label for="first">First question *</label><input id="first" required>
      <div style="display:none"><label for="css-conditional">CSS-hidden question *</label><input id="css-conditional" required></div>
    </form>`;
    expect(extract(cssConditional, 'https://live.solique.ch/apply', { includeHidden: true }).fields.map((field: any) => field.label))
      .toEqual(['First question *']);
  });

  it('answers «Vermittlungsbüro?» with its No, whatever the plan said, and never asks the candidate', () => {
    const agency = { id: 'f27', kind: 'combobox', selectLike: true, label: '* Stammt diese Bewerbung von einem Vermittlungsbüro? (Falls ja: Mit Einreichen des Dossiers werden die AGB der Coop Genossenschaft für die Personalvermittlung auf Erfolgsbasis akzeptiert.)', required: true, value: '', options: [{ value: 'Ja', label: 'Ja' }, { value: 'Nein', label: 'Nein' }] };
    const yes = guardPlan({ actions: [{ fieldId: 'f27', action: 'select', value: 'Ja', document: 'none', source: 'rule', evidence: '' }], missingRequired: [] }, [agency]);
    expect(yes.actions).toEqual([{ fieldId: 'f27', action: 'select', value: 'Nein', document: 'none', source: 'rule', evidence: '' }]);
    expect(yes.missingRequired).toEqual([]);
    const asked = guardPlan({ actions: [], missingRequired: [{ fieldId: 'f27', question: 'Agenzia?', why: '', type: 'choice', options: ['Ja', 'Nein'] }] }, [agency]);
    expect(asked.actions.map((action: any) => action.value)).toEqual(['Nein']);
    expect(asked.missingRequired).toEqual([]);
    // Review of #11036: options not read, no "No" to choose: the plan's "Ja" is dropped, the field stays open.
    const unread = guardPlan({ actions: [{ fieldId: 'a', action: 'select', value: 'Ja', document: 'none', source: 'rule', evidence: '' }], missingRequired: [] }, [{ id: 'a', kind: 'combobox', label: 'Vermittlungsbüro', required: true, value: '', options: [] }]);
    expect(unread.actions.some((action: any) => action.fieldId === 'a')).toBe(false);
    expect(unread.missingRequired.map((item: any) => item.fieldId)).toEqual(['a']);
    // Any other Ja/Nein question is left to the plan.
    const employee = { ...agency, id: 'f26', label: '* Ich bin bereits Mitarbeiter/in bei der Coop Gruppe' };
    expect(guardPlan({ actions: [{ fieldId: 'f26', action: 'select', value: 'Nein', document: 'none', source: 'rule', evidence: '' }], missingRequired: [] }, [employee]).actions.map((action: any) => action.value)).toEqual(['Nein']);
  });

  // A real order of 2026-10-07 (Workday): the «Create Account» page as its own code draws it.
  it('never reads a honeypot as a field of the form, nor the submit Workday hides under its click filter as one to press', () => {
    const account = extract(`
      <form>
        <label for="e">Email Address*</label><input id="e" type="text" autocomplete="email" required>
        <label for="p1">Password*</label><input id="p1" type="password" required>
        <label for="p2">Verify New Password*</label><input id="p2" type="password" required>
        <div><label for="hp">Enter website. This input is for robots only, do not enter if you're human.</label>
          <input id="hp" name="website" type="text" data-automation-id="beecatcher" data-size="1"></div>
        <div><div role="button" tabindex="0" aria-label="Create Account" data-automation-id="click_filter"></div>
          <button type="submit" tabindex="-2" aria-hidden="true" aria-label="Create Account">Create Account</button></div>
        <button type="button" aria-label="Sign In">Sign In</button>
      </form>`);
    expect(account.fields.map((field: any) => field.label)).toEqual(['Email Address*', 'Password*', 'Verify New Password*']);
    // The overlay people click is the one «Create Account»; the real submit next to it is hidden from them
    // and out of the tab order. (jsdom has no innerText: the buttons of this file are read by their aria-label.)
    expect(account.buttons.map((button: any) => button.text)).toEqual(['Create Account', 'Sign In']);
    // A trap is one by what its label says or by its size alone, whichever it shows.
    const traps = extract(`
      <label for="a">Leave this field for robots only</label><input id="a" name="trap_a">
      <label for="b">Company</label><input id="b" name="company_fax" data-size="1">
      <label for="c">Only fill this in if you are human? No: if you're human, skip it</label><input id="c" name="trap_c">
      <label for="d">Website</label><input id="d" name="website">
      <label for="t">Notes</label><textarea id="t" name="notes" data-size="1"></textarea>`);
    expect(traps.fields.map((field: any) => field.name)).toEqual(['website']);
    // What is hidden on purpose behind a widget of its own keeps the rule it had: a native checkbox with a
    // visible label, a file input behind its button.
    const widgets = extract(`
      <label for="k"><input id="k" type="checkbox" name="privacy" data-size="1"> I accept</label>
      <label for="f">CV</label><input id="f" type="file" name="cv" data-size="1">`);
    expect(widgets.fields.map((field: any) => field.name)).toEqual(['privacy', 'cv']);
  });

  // Ticino Rexx (IAS, 2026-10-09): action links are plain anchors inside
  // .css_button, so treating only buttons/role=button as controls made the
  // runner report no_form_controls on the job detail page.
  it('recognizes classic portal action links without promoting content links', () => {
    const page = extract(
      '<main><h1>Consulenti IAS</h1>'
      + '<div class="css_button" id="btn_online_application"><a href="forma-di-lavoro.html?yid=4288" title="candidatura online »">candidatura online »</a></div>'
      + '<p><a href="/documenti/bando.pdf">Scarica il bando</a></p></main>'
    );
    expect(page.buttons).toHaveLength(1);
    expect(page.buttons[0]).toMatchObject({ text: 'candidatura online »', href: 'https://jobs.example/forma-di-lavoro.html?yid=4288' });

    const schemes = extract(
      '<main>'
      + '<div class="css_button"><a href="javascript:void(0)">Applica JS</a></div>'
      + '<div class="css_button"><a href="mailto:apply@example.test">Applica mail</a></div>'
      + '<div class="css_button"><a href="/forma-di-lavoro.html">Applica HTTP</a></div>'
      + '</main>'
    );
    expect(schemes.buttons).toMatchObject([
      { text: 'Applica JS', href: '' },
      { text: 'Applica mail', href: '' },
      { text: 'Applica HTTP', href: 'https://jobs.example/forma-di-lavoro.html' },
    ]);
  });

  it('keeps the target of a plain application link for posting ownership checks', () => {
    const page = extract(
      '<main><h1>Acme Careers</h1><article><h2>Application Manager</h2><p>Acme AG</p>'
      + '<a href="https://apply.example.test/jobs/42">Apply</a></article></main>'
    );
    expect(page.links).toContainEqual(expect.objectContaining({
      text: 'Apply',
      href: 'https://apply.example.test/jobs/42',
      vacancyContext: expect.stringMatching(/Application Manager.*Acme AG/),
    }));
  });

  it('does not collect card context from an ancestor that contains an application form', () => {
    const page = extract(
      '<article><h2>Application Manager</h2><p>Acme AG</p>'
      + '<a href="https://apply.example.test/jobs/42">Apply</a>'
      + '<form><label>Candidate email</label><input value="private@example.test"></form></article>'
    );
    const apply = page.links.find((link: any) => link.text === 'Apply');
    expect(apply).toBeDefined();
    expect(apply).not.toHaveProperty('vacancyContext');
  });

  it('skips button-only list wrappers on single-vacancy detail pages so sidebar Apply links resolve', () => {
    const postingUrl = 'https://www.musterwerk.example/stellen/baumaschinenfuehrer-123/';
    const page = extract(
      '<header><form role="search"><input name="q" placeholder="Suche"></form></header>'
      + '<main><section class="detail-page">'
      + '<h1>Baumaschinenführer/in</h1>'
      + '<aside><ul class="actions"><li><a href="https://www.musterwerk.example/bewerbung-handwerk/?job-id=9001" class="btn"><span>Jetzt bewerben!</span></a></li></ul></aside>'
      + '</section></main>'
      + '<footer><a href="https://www.musterwerk.example/bewerbung-handwerk/">Jetzt bewerben</a></footer>',
      postingUrl,
      {},
      'Baumaschinenführer/in - musterwerk.example',
    );
    const apply = [...(page.buttons || []), ...(page.links || [])].find((control: any) => control.text === 'Jetzt bewerben!');
    expect(apply).toMatchObject({
      text: 'Jetzt bewerben!',
      href: 'https://www.musterwerk.example/bewerbung-handwerk/?job-id=9001',
      vacancyContext: 'Baumaschinenführer/in - musterwerk.example · Jetzt bewerben!',
    });
    expect(applicationEntryControls(page, {
      postingUrl,
      applyUrl: postingUrl,
      pageTitle: page.title,
      job: { title: 'Baumaschinenführer/in', company: 'Musterwerk AG' },
      allowSingleExternalApplicationEntry: true,
    })).toEqual([apply]);
  });

  it('refuses single-vacancy fallback context when multiple CTAs or an interactive main form are present', () => {
    const listing = extract(
      '<main><h1>Offene Stellen</h1>'
      + '<div class="row"><a href="https://www.musterwerk.example/apply/1">Apply</a></div>'
      + '<div class="row"><a href="https://www.musterwerk.example/apply/2">Apply</a></div>'
      + '</main>',
      'https://www.musterwerk.example/stellen/',
      {},
      'Offene Stellen - musterwerk.example',
    );
    expect(listing.links.every((link: any) => !link.vacancyContext)).toBe(true);

    const inlineForm = extract(
      '<main><h1>Baumaschinenführer/in</h1>'
      + '<ul><li><a href="https://www.musterwerk.example/bewerbung/?job-id=1">Jetzt bewerben!</a></li></ul>'
      + '<form><label>Vorname</label><input name="firstName"></form>'
      + '</main>',
      'https://www.musterwerk.example/stellen/baumaschinenfuehrer-123/',
      {},
      'Baumaschinenführer/in - musterwerk.example',
    );
    const apply = inlineForm.links.find((link: any) => link.text === 'Jetzt bewerben!');
    expect(apply).toBeDefined();
    expect(apply).not.toHaveProperty('vacancyContext');
  });

  it('does not let a same-label content link hide a real submit control', () => {
    const page = extract(
      '<div><button type="submit" tabindex="-1" aria-hidden="true">Submit</button>'
      + '<a href="/article">Submit</a></div>'
    );
    expect(page.buttons).toMatchObject([{ text: 'Submit', href: '' }]);
  });

  it('keeps the document context of a SuccessFactors icon-only CV trigger', () => {
    const page = extract(`
      <form>
        <label for="email">Email Address: *</label><input id="email" required>
        <label for="password">Choose Password: *</label><input id="password" type="password" required>
        <section aria-label="Application documents">
          <label for="resume-upload">Resume / CV (PDF preferred):</label>
          <button id="resume-upload" type="button" aria-haspopup="dialog"></button>
        </section>
        <button type="button">Read and accept the data privacy statement.</button>
        <button type="submit">Apply</button>
      </form>`);
    expect(page.buttons.map((button: any) => button.text)).toEqual([
      '',
      'Read and accept the data privacy statement.',
      'Apply',
    ]);
    expect(page.buttons[0]).toMatchObject({
      text: '',
      context: expect.stringMatching(/Resume \/ CV \(PDF preferred\)/),
    });
  });

  it('keeps an icon-only button accessible label in its document context', () => {
    const page = extract('<form><button type="button" aria-label="Upload CV"></button></form>');
    expect(page.buttons).toContainEqual(expect.objectContaining({
      context: expect.stringContaining('Upload CV'),
    }));
  });

  it('resolves every aria-labelledby reference for an icon-only CV trigger', () => {
    const page = extract(`
      <span id="upload-label">Upload</span><span id="cv-label">CV</span>
      <button type="button" aria-label="Upload" aria-labelledby="upload-label cv-label"></button>`);
    const icon = page.buttons.find((button: any) => button.text === '');
    expect(icon).toMatchObject({
      label: 'Upload CV',
      context: expect.stringContaining('Upload CV'),
    });
    expect(uploadButtonFor(page, 'cv')).toEqual(icon);
  });

  // Review of #12255: aria-hidden is a flag of the accessibility tree, not a sign that nothing is drawn.
  it('keeps a drawn button that is only aria-hidden, and leaves out what lies under an open modal dialog', () => {
    // A submit some portal marks aria-hidden with no overlay next to it is still the one to press: alone, out
    // of the tab order or not, and next to a control of another name.
    const drawn = extract(`
      <form>
        <button type="submit" aria-hidden="true" aria-label="Send application">Send application</button>
        <div><button type="button" tabindex="-1" aria-hidden="true" aria-label="Next">Next</button><div role="button" tabindex="0" aria-label="Back">Back</div></div>
        <div aria-hidden="true"><button type="button" aria-label="Save draft">Save draft</button></div>
      </form>`);
    expect(drawn.buttons.map((button: any) => button.text)).toEqual(['Send application', 'Next', 'Back', 'Save draft']);
    // Workday's pair: the same name on a visible overlay next to the hidden, unfocusable submit.
    const filtered = extract(`
      <div><div role="button" tabindex="0" aria-label="Sign In" data-automation-id="click_filter"></div>
        <button type="submit" tabindex="-2" aria-hidden="true" aria-label="Sign In">Sign In</button></div>`);
    expect(filtered.buttons).toHaveLength(1);
    expect(filtered.buttons[0].text).toBe('Sign In');
    // What a page hides while its modal dialog is open is under that dialog; the dialog's own buttons count.
    const modal = extract(`
      <div aria-hidden="true"><header><button type="button" aria-label="Sign In">Sign In</button></header>
        <main><button type="button" aria-label="Create Account">Create Account</button></main></div>
      <div role="dialog" aria-modal="true"><button type="button" aria-label="Close">Close</button><button type="button" aria-label="Sign In">Sign In</button></div>`);
    expect(modal.buttons.map((button: any) => `${button.text}${button.dialog ? ' (dialog)' : ''}`)).toEqual(['Close (dialog)', 'Sign In (dialog)']);
  });

  // Dry run of 2026-10-07 (Workday): two «Sign In» on the account page, the site header's first in the
  // document (it opens a dialog over the page) and the form's own link.
  it('tells a control of the site’s header, navigation or footer from one of the page', () => {
    const page = extract(`
      <header><div><button type="button" aria-label="Sign In">Sign In</button></div></header>
      <nav><a role="button" aria-label="Jobs">Jobs</a></nav>
      <main>
        <form>
          <label for="e">Email Address*</label><input id="e" type="text" required>
          <label for="p1">Password*</label><input id="p1" type="password" required>
          <button type="button" aria-label="Sign In">Sign In</button>
          <footer><button type="submit" aria-label="Create Account">Create Account</button></footer>
        </form>
        <section><header><button type="button" aria-label="Edit">Edit</button></header></section>
      </main>
      <div role="dialog"><footer><button type="button" aria-label="Accept">Accept</button></footer></div>
      <footer><button type="button" aria-label="Cookie settings">Cookie settings</button></footer>
      <div role="contentinfo"><button type="button" aria-label="Imprint">Imprint</button></div>`);
    // A <footer> or a <header> inside the form, a section or a dialog belongs to the page, not to the site.
    expect(page.buttons.map((button: any) => `${button.text}${button.chrome ? ' (site)' : ''}`)).toEqual([
      'Sign In (site)', 'Jobs (site)', 'Sign In', 'Create Account', 'Edit', 'Accept', 'Cookie settings (site)', 'Imprint (site)',
    ]);
    // Of the two «Sign In» the form's is the one to press; the header's only where it is the only one.
    expect(findButton(page.buttons, /^sign in$/i).chrome).toBeUndefined();
    expect(findButton(page.buttons, /^jobs$/i).text).toBe('Jobs');
  });

  // Workday's «settingsSelectorButton» (the language of the site, in its header) was read as a field of
  // every page of the form (2026-10-07): a menu of the site is no question of the application.
  it('leaves the menus of the site’s header out of the fields, and keeps the form’s own', () => {
    const page = extract(`
      <header><button type="button" aria-haspopup="listbox" aria-label="settingsSelectorButton">English</button></header>
      <main><form>
        <label id="c">Country*</label><button type="button" aria-haspopup="listbox" aria-labelledby="c" aria-label="Country*">Switzerland</button>
      </form></main>`);
    expect(page.fields.map((field: any) => `${field.label} (${field.kind})`)).toEqual(['Country* (listbox)']);
  });

  // Cippà Trasporti (Altamira, 2026-11-03): the header's native language
  // selector was the only reported field, so the portal was stopped as if it
  // needed a candidate answer. A header form must not change its ownership.
  it('leaves a native language selector in a site header out of the fields, and keeps the form’s own select', () => {
    const page = extract(`
      <header><form>
        <label for="site-language">Lingua</label>
        <select id="site-language" name="language"><option value="it">Italiano</option><option value="de">Deutsch</option></select>
      </form></header>
      <main><form>
        <label for="country">Country*</label>
        <select id="country" required><option value="">Choose one</option><option value="CH">Switzerland</option></select>
      </form></main>`);
    expect(page.buttons).toEqual([]);
    expect(page.fields.map((field: any) => `${field.label} (${field.kind})`)).toEqual(['Country* (select)']);
  });

  it('keeps an employer-shell languageDropdown and moon theme toggle out of the application surface', () => {
    const page = extract(`
      <main>
        <select id="languageDropdown" name="languageDropdown">
          <option value="it">Italiano</option><option value="de">Deutsch</option>
        </select>
        <button type="button">🌙</button>
      </main>`, 'https://www.ecam.swiss/lavora-con-noi/opportunita-dimpiego');

    expect(page.fields).toEqual([]);
    expect(page.buttons).toEqual([expect.objectContaining({ text: '🌙', chrome: true })]);
  });

  it('keeps a languageDropdown inside an application form candidate-owned', () => {
    const page = extract(`<main><form>
      <label for="languageDropdown">Application language</label>
      <select id="languageDropdown"><option value="">Choose</option><option>Italiano</option></select>
    </form></main>`);

    expect(page.fields).toEqual([expect.objectContaining({ domId: 'languageDropdown', label: 'Application language' })]);
    expect(page.fields[0]).not.toHaveProperty('chrome');
  });

  it('keeps a required marketing input in a site header candidate-owned', () => {
    const page = extract('<header><form><input name="newsletter" required></form></header>');

    expect(page.fields).toEqual([expect.objectContaining({ name: 'newsletter', required: true })]);
    expect(page.fields[0]).not.toHaveProperty('chrome');
  });

  it.each(['notizie', 'jobbenachrichtigung'])('uses the shared marketing vocabulary for %s', (name) => {
    const page = extract(`<header><input name="${name}"></header>`);

    expect(page.fields).toEqual([expect.objectContaining({ name, chrome: true })]);
  });

  it('keeps language and theme controls inside a role-form candidate-owned', () => {
    const page = extract(`<div role="form">
      <select id="languageDropdown"><option value="en">English</option></select>
      <button type="button">🌙</button>
    </div>`);

    expect(page.fields).toEqual([expect.objectContaining({ domId: 'languageDropdown' })]);
    expect(page.fields[0]).not.toHaveProperty('chrome');
    expect(page.buttons).toEqual([expect.objectContaining({ text: '🌙' })]);
    expect(page.buttons[0]).not.toHaveProperty('chrome');
  });

  it('keeps a theme-labelled application button candidate-owned', () => {
    const page = extract('<main><form><button type="button" aria-label="Tema">🌙</button></form></main>');

    expect(page.buttons).toEqual([expect.objectContaining({ text: '🌙', formId: expect.any(String) })]);
    expect(page.buttons[0]).not.toHaveProperty('chrome');
  });

  it('marks an unwrapped Stadt Zürich language button as site chrome', () => {
    const page = extract(
      '<main><button type="button">Sprache</button></main>',
      'https://jobs.stadt-zuerich.ch/job/Application-Manager/1373719857/',
      { channelType: 'successfactors' },
    );

    expect(page.fields).toEqual([]);
    expect(page.buttons).toEqual([expect.objectContaining({ text: 'Sprache', formId: '', chrome: true })]);
  });

  it('keeps a language-labelled button in an application form candidate-owned', () => {
    const page = extract(
      '<main><form><button type="button">Sprache</button></form></main>',
      'https://jobs.stadt-zuerich.ch/job/Application-Manager/1373719857/',
      { channelType: 'successfactors' },
    );

    expect(page.buttons).toEqual([expect.objectContaining({ text: 'Sprache', formId: expect.any(String) })]);
    expect(page.buttons[0]).not.toHaveProperty('chrome');
  });

  it('keeps a form-associated language button candidate-owned outside the form subtree', () => {
    const page = extract(
      '<form id="application"></form><main><button type="button" form="application">Sprache</button></main>',
      'https://jobs.stadt-zuerich.ch/job/Application-Manager/1373719857/',
      { channelType: 'successfactors' },
    );

    expect(page.buttons).toEqual([expect.objectContaining({ text: 'Sprache', formId: expect.any(String) })]);
    expect(page.buttons[0]).not.toHaveProperty('chrome');
  });

  it('keeps a required language-labeled select in site chrome when the label carries the marker', () => {
    const page = extract('<header><form><label for="language">Lingua*</label><select id="language"></select></form></header>');

    expect(page.fields).toEqual([expect.objectContaining({ kind: 'select', label: 'Lingua*', required: true })]);
  });

  it('keeps an ARIA-required application select in site chrome when the token is uppercase', () => {
    const page = extract('<header><form><select aria-label="Lingua" aria-required="TRUE"></select></form></header>');

    expect(page.fields).toEqual([expect.objectContaining({ kind: 'select', label: 'Lingua', required: true })]);
  });

  it.each([
    ['data-required', '<header><select aria-label="Sprache" data-required></select></header>'],
    ['an adjacent required marker', '<header><label for="language">Sprache</label><span>*</span><select id="language"></select></header>'],
  ])('retains a required language select in site chrome without a form (%s)', (_case, html) => {
    const page = extract(html);

    expect(page.fields).toEqual([expect.objectContaining({ kind: 'select', label: 'Sprache', required: true })]);
  });

  // «Select One» was offered to the candidate as a marital status (dry run of 2026-10-07).
  it('knows a list’s prompt from its options', () => {
    for (const prompt of ['Select One', 'Select one', 'Please select', 'Bitte auswählen', 'Bitte wählen', 'Seleziona', 'Sélectionnez', 'Choisir']) expect(LIST_PROMPT_RE.test(prompt)).toBe(true);
    for (const option of ['Single (Switzerland)', 'Married (Switzerland)', 'Switzerland', 'Mobile', 'Selbständig']) expect(LIST_PROMPT_RE.test(option)).toBe(false);
  });

  it('keeps Workday’s select-input search boxes and leaves the site’s own search out', () => {
    const page = extract(`
      <form role="search"><input type="search" name="q" aria-label="Jobs durchsuchen"></form>
      <header><form><label for="global-query">Finden</label><input id="global-query" name="as_q"></form></header>
      <footer><form><label for="footer-query">Suche</label><input id="footer-query" name="as_q"></form></footer>
      <div class="field">
        <label for="country">Land*</label>
        <input id="country" type="search" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="country">
      </div>`);
    const searchFields = page.fields.filter((field: any) => field.inputType === 'search');
    expect(searchFields).toHaveLength(1);
    expect(searchFields[0]).toMatchObject({ label: 'Land*', search: true, required: true });
    expect(page.fields.some((field: any) => ['Finden', 'Suche'].includes(field.label))).toBe(false);
  });

  it('marks an optional newsletter field in site chrome as non-application', () => {
    const page = extract(`
      <footer><form id="newsletter-signup" aria-label="Newsletter">
        <label for="newsletter-email">Email</label><input id="newsletter-email" type="email" name="email">
      </form></footer>`);

    expect(page.fields).toEqual([expect.objectContaining({ label: 'Email', inputType: 'email', chrome: true })]);
  });

  it('keeps required application fields and submit controls nested in site chrome', () => {
    const page = extract(`
      <header>
        <form><label for="global-query">Suche</label><input id="global-query" name="as_q"></form>
        <form>
          <label for="app-email">Email address*</label>
          <input id="app-email" name="email" type="email" required>
          <button type="submit">Apply</button>
        </form>
      </header>`);

    expect(page.fields.some((field: any) => field.label === 'Suche')).toBe(false);
    expect(page.fields.find((field: any) => field.label === 'Email address*')).toMatchObject({
      inputType: 'email',
      required: true,
    });
    const applyButton = page.buttons.find((button: any) => button.text === 'Apply');
    expect(applyButton).toMatchObject({ text: 'Apply' });
    expect(applyButton).not.toHaveProperty('chrome');
  });

  it('marks a site newsletter field and submit control as chrome', () => {
    const page = extract(`
      <header>
        <form id="newsletter-signup">
          <label for="newsletter-email">Email</label>
          <input id="newsletter-email" name="email" type="email">
          <button type="submit">Subscribe</button>
        </form>
      </header>
      <main><form><label for="first">First name*</label><input id="first" required></form></main>`);

    expect(page.fields.find((field: any) => field.domId === 'newsletter-email')).toMatchObject({ chrome: true });
    expect(page.buttons.find((button: any) => button.text === 'Subscribe')).toMatchObject({ chrome: true });
    expect(page.fields.find((field: any) => field.domId === 'first')).not.toHaveProperty('chrome');
  });
});


describe('a send control that is not a button', () => {
  const employerPage = (submit: string, newsletter = `<form id="newsletter"><input type="email" name="nl_email"><div class="btn btn-secondary">Iscriviti</div></form>`) => `
    <main><form id="send-candidatura">
      <label for="n">Nome *</label><input id="n" name="candidature_nome" required>
      <label for="c">Cognome *</label><input id="c" name="candidature_cognome" required>
      <label for="p">Posizione *</label><input id="p" name="candidature_posizione" required>
      <label for="f">Carica il tuo CV *</label><input id="f" type="file" name="candidature_file">
      <div class="custom-control custom-checkbox"><input id="k" type="checkbox" class="custom-control-input" name="candidature_privacy"><label for="k">Accetto la privacy</label></div>
      ${submit}
    </form></main>${newsletter}`;

  it('reads the div that sends the application inside its form as the form submit', () => {
    const page = extract(employerPage(`<div class='send-candidatura-submit btn btn-primary'> Invia candidatura <i class="fas fa-spinner fa-spin"></i> </div>`), 'https://employer.example/it/lavora-con-noi/');
    const submit = findButton(page.buttons, /invia( la)? candidatura/i);
    expect(submit).toMatchObject({ text: 'Invia candidatura' });
    expect(submit.formId).toBeTruthy();
    // the newsletter form is not the application's: its control is out of the snapshot, whatever it says
    expect(page.buttons.some((button: any) => /iscriviti/i.test(button.text))).toBe(false);
  });

  it('reads a span with a click handler and a German or English label, and a bare label only next to the CV upload', () => {
    expect(findButton(extract(employerPage(`<span onclick="send()">Bewerbung senden</span>`, '')).buttons, /bewerbung senden/i)).toBeTruthy();
    expect(findButton(extract(employerPage(`<div class="btn">Submit application</div>`, '')).buttons, /submit application/i)).toBeTruthy();
    expect(findButton(extract(employerPage(`<div class="btn">Envoyer</div>`, '')).buttons, /envoyer/i)).toBeTruthy();
    // a bare «Invia» in a form with no CV upload (search, booking, contact) is not an application send
    const contact = extract(`<form><input name="q"><div class="btn">Invia</div></form>`);
    expect(contact.buttons).toEqual([]);
  });

  it('never picks a control that does not say it sends the application, or one outside a form', () => {
    const page = extract(employerPage(`<div class="btn btn-primary">Iscriviti</div><div class="btn">Prenota</div><div class="btn">Cerca</div>`, ''));
    expect(page.buttons).toEqual([]);
    const outside = extract(`<div class="btn">Invia candidatura</div><form><input name="q"></form>`);
    expect(outside.buttons).toEqual([]);
    // plain text in a form, with no control look, is no control either
    expect(extract(employerPage(`<p>Invia candidatura</p>`, '')).buttons).toEqual([]);
  });

  it('keeps real buttons as they were and does not double a wrapper around one', () => {
    const page = extract(employerPage(`<div class="btn"><button type="submit">Invia candidatura</button></div>`, ''));
    expect(page.buttons.filter((button: any) => /invia candidatura/i.test(button.text))).toHaveLength(1);
    expect(page.buttons[0]).toMatchObject({ text: 'Invia candidatura' });
  });
});


describe('Turnstile in closed shadow roots', () => {
  function widget({ answered = false, hidden = false, otherAnswered = false } = {}) {
    const { window } = new JSDOM('<div class="cf-turnstile"><div id="mount"></div><input name="cf-turnstile-response"></div><div class="cf-turnstile"><input name="cf-turnstile-response"></div>');
    const document = window.document;
    const host = document.getElementById('mount')!;
    const root = host.attachShadow({ mode: 'closed' });
    const iframe = document.createElement('iframe');
    iframe.src = 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile/if/ov2/av0/test';
    iframe.getBoundingClientRect = () => ({ width: 300, height: 65 } as DOMRect);
    if (hidden) iframe.style.display = 'none';
    root.appendChild(iframe);
    const inputs = document.querySelectorAll('input');
    inputs[0].value = answered ? 'answered-token' : '';
    inputs[1].value = otherAnswered ? 'other-token' : '';
    return { document, iframe };
  }

  it('detects a visible unsolved challenge missing from the document iframe census', () => {
    const { document, iframe } = widget();
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
    expect(unresolvedTurnstileFrame(iframe)).toBe(true);
    expect(unresolvedTurnstileFrame(widget({ answered: true }).iframe)).toBe(false);
    expect(unresolvedTurnstileFrame(widget({ hidden: true }).iframe)).toBe(false);
    expect(unresolvedTurnstileFrame(widget({ otherAnswered: true }).iframe)).toBe(true);
  });

  it('routes a browser-reported challenge frame through the existing CAPTCHA wait', async () => {
    const main = { url: () => 'https://jobs.example/apply', evaluate: vi.fn(async () => ({ url: 'https://jobs.example/apply', fields: [], buttons: [], captcha: false, errors: [], text: '' })) };
    const child = { url: () => 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile/if/ov2/test',
      frameElement: vi.fn(async () => ({ evaluate: (read: (element: HTMLIFrameElement) => boolean) => read(widget().iframe) })) };
    const snapshot = await extractFields({ frames: () => [main, child], url: main.url } as any);
    expect(snapshot.captcha).toBe(true);
    expect(child.frameElement).toHaveBeenCalledOnce();
  });
});

describe('Zoho Recruit checkboxes, Consent Preference, and CAPTCHA question guards', () => {
  it('extracts Zoho crc-form-row consent labels and tooltips without false incomplete metadata', () => {
    const html = `
      <form>
        <div class="crc-form-row crc-form-sec" role="region" aria-label="Basic Info">
          <h2 class="cw-section-title">Basic Info</h2>
          <div class="crc-form-row crc-rec-form_96667000000554043">
            <label class="crm-from-label"><span class="crc-label-text"><span>Privacy Consent Current Application</span> <span class="crc-form-mandatory" aria-hidden="true">*</span> <rec-form-tooltip><i role="button" aria-label="I consent to Delvitech SA processing my personal data only as necessary to assess my suitability for the position I am applying for (art. 328b CO, art. 6 FADP)."></i></rec-form-tooltip></span></label>
            <div class="crc-form-field"><crux-boolean-component><lyte-checkbox class="lyteCheckboxEmptyLabel mandatoryField" random-id="lyte-checkbox-label-1"><label><input aria-labelledby="lyte-checkbox-label-1" name="rec-form_96667000000554043" type="checkbox"><span id="lyte-checkbox-label-1" lyte-label="">   </span></label></lyte-checkbox></crux-boolean-component></div>
          </div>
          <div class="crc-form-row crc-rec-form_96667000000554041">
            <label class="crm-from-label"><span class="crc-label-text"><span>Privacy Consent Talent Pool 12 Months</span> <rec-form-tooltip><i role="button" aria-label="Optional. I consent to Delvitech SA keeping my CV and cover letter for 12 months from this application, only to consider me for future positions matching my profile. Refusing has no effect on my current application. After 12 months my data will be deleted or anonymized unless I renew my consent."></i></rec-form-tooltip></span></label>
            <div class="crc-form-field"><crux-boolean-component><lyte-checkbox class="lyteCheckboxEmptyLabel" random-id="lyte-checkbox-label-3"><label><input aria-labelledby="lyte-checkbox-label-3" name="rec-form_96667000000554041" type="checkbox"><span id="lyte-checkbox-label-3" lyte-label="">   </span></label></lyte-checkbox></crux-boolean-component></div>
          </div>
          <div class="crc-form-row crc-rec-form_96667000000554045">
            <label class="crm-from-label"><span class="crc-label-text"><span>Privacy Rights and Withdrawal Acknowledged</span> <span class="crc-form-mandatory" aria-hidden="true">*</span> <rec-form-tooltip><i role="button" aria-label="I have read the Privacy Notice. I know I can request access, correction or deletion of my data and withdraw my consent at any time by writing to hr@delvi.tech."></i></rec-form-tooltip></span></label>
            <div class="crc-form-field"><crux-boolean-component><lyte-checkbox class="lyteCheckboxEmptyLabel mandatoryField" random-id="lyte-checkbox-label-2"><label><input aria-labelledby="lyte-checkbox-label-2" name="rec-form_96667000000554045" type="checkbox"><span id="lyte-checkbox-label-2" lyte-label="">   </span></label></lyte-checkbox></crux-boolean-component></div>
          </div>
        </div>
      </form>`;
    const snapshot = extract(html);
    const currentApp = snapshot.fields.find((f: any) => f.name === 'rec-form_96667000000554043');
    const talentPool = snapshot.fields.find((f: any) => f.name === 'rec-form_96667000000554041');
    const rightsAck = snapshot.fields.find((f: any) => f.name === 'rec-form_96667000000554045');
    expect(currentApp).toMatchObject({
      label: 'Privacy Consent Current Application *',
      required: true,
    });
    expect(currentApp.privacyMetadataIncomplete).toBeUndefined();
    expect(rightsAck).toMatchObject({
      label: 'Privacy Rights and Withdrawal Acknowledged *',
      required: true,
      description: 'I have read the Privacy Notice. I know I can request access, correction or deletion of my data and withdraw my consent at any time by writing to hr@delvi.tech.',
    });
    expect(rightsAck.privacyMetadataIncomplete).toBeUndefined();
    expect(ownConsent(currentApp)).toBe(true);
    expect(ownConsent(rightsAck)).toBe(true);
    expect(ownConsent(talentPool)).toBe(false);
  });

  it('flags Zoho image CAPTCHA inputs as captcha and never routes them to candidate questions', async () => {
    const html = `
      <form>
        <div class="crc-form-row crc-form-sec" role="region" aria-label="CAPTCHA">
          <h2 class="cw-section-title">CAPTCHA</h2>
          <div class="crc-form-row crc-rec-form_444333222111">
            <label class="crm-from-label"><span class="crc-label-text"><span>CAPTCHA</span> <span class="crc-form-mandatory">*</span></span></label>
            <div class="crc-form-field">
              <rec-captcha-component id="rec-form_444333222111" data-zcqa="rec_$Captcha">
                <input type="text" placeholder="Type below image text">
                <img src="/recruit/GenerateCAPTCHA?cipher=abc" alt="CAPTCHA">
              </rec-captcha-component>
            </div>
          </div>
        </div>
      </form>`;
    const snapshot = extract(html);
    expect(snapshot.captcha).toBe(true);
    expect(extract('<form><input type="text" placeholder="Type below image text"></form>').captcha).toBe(true);
    expect(extract('<form><label for="cap_exp">Have you implemented reCAPTCHA before?</label><input id="cap_exp" type="text"></form>').captcha).toBe(false);

    const req = portalRequirementsFromMissingRequired(snapshot.fields, [{
      fieldId: snapshot.fields[0].id,
      question: 'Digita il testo mostrato nell’immagine',
      applicationQuestion: 'Type below image text',
      context: 'CAPTCHA',
      type: 'text',
      required: true,
    }]);
    expect(req.captchaDetected).toBe(true);
    expect(req.questions).toEqual([]);
    expect(req.unreadableFields).toBeUndefined();
    await expect(portalRequirementsForCandidate(req)).resolves.toEqual({ handoff: 'captcha' });
  });

  it('extracts 3-spinbutton Workday dateInputWrapper as workday-full-date without dropping Day', () => {
    const html = `
      <form>
        <div data-automation-id="formField-dob">
          <label for="dob">Data di nascita<abbr title="required">*</abbr></label>
          <div id="dob" data-automation-id="dateInputWrapper">
            <input role="spinbutton" data-automation-id="dateSectionDay-input" aria-label="Giorno" value="">
            <input role="spinbutton" data-automation-id="dateSectionMonth-input" aria-label="Mese" value="01">
            <input role="spinbutton" data-automation-id="dateSectionYear-input" aria-label="Anno" value="2005">
          </div>
        </div>
        <div data-automation-id="formField-dob-filled">
          <label for="dob-filled">Date of Birth*</label>
          <div id="dob-filled" data-automation-id="dateInputWrapper">
            <input role="spinbutton" data-automation-id="dateSectionDay-input" aria-label="Day" value="12">
            <input role="spinbutton" data-automation-id="dateSectionMonth-input" aria-label="Month" value="05">
            <input role="spinbutton" data-automation-id="dateSectionYear-input" aria-label="Year" value="1990">
          </div>
        </div>
        <div data-automation-id="formField-startDate">
          <label for="start">From*</label>
          <div id="start" data-automation-id="dateInputWrapper">
            <input role="spinbutton" data-automation-id="dateSectionMonth-input" aria-label="Month" value="03">
            <input role="spinbutton" data-automation-id="dateSectionYear-input" aria-label="Year" value="2024">
          </div>
        </div>
      </form>`;
    const snapshot = extract(html, 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role/apply/applyManually');
    const dobBlankDay = snapshot.fields.find((field: any) => field.dataAutomationId === 'formField-dob');
    const dobFilled = snapshot.fields.find((field: any) => field.dataAutomationId === 'formField-dob-filled');
    const monthYearOnly = snapshot.fields.find((field: any) => field.dataAutomationId === 'formField-startDate');
    expect(dobBlankDay).toMatchObject({ widget: 'workday-full-date', required: true, value: '' });
    expect(dobFilled).toMatchObject({ widget: 'workday-full-date', required: true, value: '1990-05-12' });
    expect(monthYearOnly).toMatchObject({ widget: 'workday-date', required: true, value: '03/2024' });
  });

  it('matches chevron-prefixed sign-in buttons and resolves repeated script Apply CTAs beside unowned job-search bars', async () => {
    const { SIGN_IN_RE } = await import('../scripts/assisted-application/lib/portal/account.mjs');
    const { applicationEntryControlMatchesSelectedPosting } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    expect(SIGN_IN_RE.test('>> LOGIN')).toBe(true);
    expect(SIGN_IN_RE.test('» Sign In')).toBe(true);
    expect(SIGN_IN_RE.test('Log in →')).toBe(true);
    expect(SIGN_IN_RE.test('Sign in to manage alerts')).toBe(false);

    const postingUrl = 'https://www.adecco.com/de-ch/jobsuche/operaia-o-assemblaggio-manuale-locarno-ti/de34044e-5952-47e4-bd79-55818a50eb04';
    const topApply = { id: 'b2', text: 'AUF DEN JOB BEWERBEN', frame: 0, disabled: false };
    const bottomApply = { id: 'b4', text: 'AUF DEN JOB BEWERBEN', frame: 0, disabled: false };
    const snapshot = {
      url: postingUrl,
      fields: [
        { id: 'f1', kind: 'text', inputType: 'text', label: 'Jobs suchen', name: 'jobsearch-title', formId: '', required: false },
        { id: 'f2', kind: 'combobox', inputType: 'text', label: 'Standort', formId: '', required: false },
      ],
      buttons: [
        { id: 'b1', text: 'JOBSUCHE', frame: 0, disabled: false },
        topApply,
        { id: 'b3', text: 'JOB SPEICHERN', frame: 0, disabled: false },
        bottomApply,
      ],
      links: [],
      dialogs: [],
    };
    const context = {
      applyUrl: postingUrl,
      postingUrl,
      allowSingleExternalApplicationEntry: true,
      selectedPostingIsApplicationUrl: true,
      postingEntry: true,
      job: { company: 'Adecco', title: 'Operaio a addetto a all\'assemblaggio manuale' },
    };
    const entries = applicationEntryControls(snapshot as any, context as any);
    expect(entries).toEqual([topApply]);
    expect(applicationEntryControlMatchesSelectedPosting({ name: 'Auf den Job bewerben' }, entries, snapshot as any, context as any)).toBe(true);

    expect(applicationEntryControls({
      ...snapshot,
      fields: [{ id: 'f9', kind: 'text', inputType: 'email', label: 'E-Mail', formId: 'apply-form', required: true }],
    } as any, context as any)).toEqual([]);
  });

  it('extracts DocuWare formControl groups, single-control asterisk checkboxes, autocomplete combos, and out-of-form submit controls', async () => {
    const html = `
      <div class="dw-form-container">
        <div class="formControl">
          <div><label class="fieldLabel">Nome:*</label></div>
          <input id="Nome$1$0" type="text">
        </div>
        <div class="formControl">
          <div><label class="fieldLabel">Tipo di candidatura*</label></div>
          <input id="Tipo$2$0" type="text" class="autocomplete">
          <button type="button" class="ac-button"></button>
        </div>
        <div class="formControl">
          <div><label class="fieldLabel">Curriculum vitae:*</label></div>
          <input id="Cv$4$0" type="file">
        </div>
        <div class="formControl">
          <div><label class="fieldLabel label-tooltip" ui-role="tooltip">*</label></div>
          <div class="checkbox">
            <input id="Accettoprivacy$3$0" type="checkbox">
            <label for="Accettoprivacy$3$0">Accetto l'informativa sulla privacy</label>
          </div>
        </div>
      </div>
      <div class="formFooter">
        <span id="submit" class="default ui-button ui-state-default formSubmit ui-state-disabled">Submit</span>
      </div>`;
    const snapshot = extract(html, 'https://dms.ecam.swiss/DocuWare/Forms/candidatura-online?orgID=1');
    const name = snapshot.fields.find((field: any) => field.domId === 'Nome$1$0');
    const combo = snapshot.fields.find((field: any) => field.domId === 'Tipo$2$0');
    const privacy = snapshot.fields.find((field: any) => field.domId === 'Accettoprivacy$3$0');
    const submitBtn = snapshot.buttons.find((button: any) => button.text === 'Submit');
    expect(name).toMatchObject({ label: 'Nome:*', required: true, kind: 'text' });
    expect(combo).toMatchObject({ label: 'Tipo di candidatura*', required: true, kind: 'combobox', widget: 'docuware-autocomplete', selectLike: true });
    expect(privacy).toMatchObject({ label: "Accetto l'informativa sulla privacy", required: true, kind: 'checkbox' });
    expect(ownConsent(privacy)).toBe(true);
    expect(submitBtn).toMatchObject({ text: 'Submit', disabled: true });

    const enabled = extract(html.replace('ui-state-disabled', ''), 'https://dms.ecam.swiss/DocuWare/Forms/candidatura-online?orgID=1');
    expect(enabled.buttons.find((button: any) => button.text === 'Submit')).toMatchObject({ text: 'Submit', disabled: false });

    // `extractFields` opens the `.formControl` trigger (`button.ac-button`) to read `.dw-autocomplete ul.select-list > li`.
    const click = vi.fn(async () => {});
    const press = vi.fn(async () => {});
    const triggerLocator = { first: () => triggerLocator, click, press };
    const optionItems = {
      count: async () => 2,
      first: () => ({ waitFor: async () => {} }),
      allInnerTexts: async () => ['Candidatura concorso', 'Candidatura spontanea / concorso permanente'],
    };
    const dwList = {
      last: () => dwList,
      waitFor: async () => {},
      isVisible: async () => false,
      locator: (sel: string) => sel.includes('li') ? optionItems : dwList,
    };
    const frame: any = {
      url: () => 'https://dms.ecam.swiss/DocuWare/Forms/candidatura-online?orgID=1',
      evaluate: async () => snapshot,
      locator: (sel: string) => {
        if (sel.includes('data-aa-id')) return { first: () => ({ locator: () => triggerLocator }) };
        if (sel.includes('.dw-autocomplete')) return dwList;
        return { count: async () => 0 };
      },
    };
    const full = await extractFields({
      url: () => frame.url(),
      frames: () => [frame],
    } as any);
    const fullCombo = full.fields.find((field: any) => field.widget === 'docuware-autocomplete');
    expect(click).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith('Escape');
    expect(fullCombo?.options).toEqual([
      { value: 'Candidatura concorso', label: 'Candidatura concorso' },
      { value: 'Candidatura spontanea / concorso permanente', label: 'Candidatura spontanea / concorso permanente' },
    ]);
  });

  it('extracts cookieContainerText for a banner OK control and dismisses it without matching non-banner generic OK buttons', async () => {
    const url = 'https://jobs.example-bank.test/o/customer-advisor';
    const extracted = extract(
      '<div class="cookie-banner"><p>We use cookies to improve your browsing experience. See our Cookie Policy.</p><button id="cookie-ok">OK</button></div>'
      + '<main><h1>Customer Advisor</h1><button type="button">Apply</button></main>',
      url,
    );
    const okButton = extracted.buttons.find((button: any) => button.domId === 'cookie-ok');
    expect(okButton).toMatchObject({ cookieSurface: 'banner', text: 'OK' });
    expect(okButton.cookieContainerText).toContain('Cookie Policy');

    let clickedId = '';
    let dismissed = false;
    const locator = {
      first: () => locator,
      click: vi.fn(async () => { clickedId = okButton.id; dismissed = true; }),
    };
    const frame = {
      url: () => url,
      locator: (sel: string) => sel.includes(okButton.id) ? locator : { first: () => ({ click: vi.fn(async () => {}) }) },
      evaluate: vi.fn(async (fn: Function) => fn === extractFieldsInPage
        ? { ...extracted, buttons: dismissed ? extracted.buttons.filter((b: any) => b.domId !== 'cookie-ok') : extracted.buttons }
        : ''),
    };
    const page = { url: () => url, frames: () => [frame], waitForTimeout: vi.fn(async () => {}) };
    const result = await dismissCookieBanner(page as any, extracted as any);
    expect(result.status).toBe('dismissed');
    expect(clickedId).toBe(okButton.id);
  });

  it('treats shared-name required checkbox groups as satisfied when at least one option is ticked or planned', async () => {
    const fields = [
      { id: 'c1', frame: 0, formId: 'f0', kind: 'checkbox', inputType: 'checkbox', name: 'candidate.openQuestionAnswers.7893973.multiContent', required: true, label: 'Country of residence · Switzerland', checked: false },
      { id: 'c2', frame: 0, formId: 'f0', kind: 'checkbox', inputType: 'checkbox', name: 'candidate.openQuestionAnswers.7893973.multiContent', required: true, label: 'Country of residence · Abroad', checked: false },
    ];
    const guarded = guardPlan({
      actions: [{ fieldId: 'c1', action: 'check', value: '', document: 'none', source: 'planner', evidence: '' }],
      missingRequired: [],
    }, fields, { identity: {}, profile: {}, answers: {} });
    expect(guarded.missingRequired).toEqual([]);

    const url = 'https://jobs.example-bank.test/o/role/c/new';
    const checkedSnapshot = {
      url,
      fields: [{ ...fields[0], checked: true }, fields[1]],
      buttons: [],
      errors: [],
    };
    const frame = { url: () => url, evaluate: vi.fn(async () => checkedSnapshot) };
    const empty = await requiredEmptyFields({ url: () => url, frames: () => [frame] } as any);
    expect(empty).toEqual([]);
  });

  it('treats bare country dial-code phone prefills (e.g. +41) as unfilled', () => {
    expect(holdsValue({ kind: 'text', inputType: 'tel', label: 'Phone number *', value: '+41' })).toBe(false);
    expect(holdsValue({ kind: 'text', inputType: 'tel', label: 'Phone number *', value: '+41 79 000 00 00' })).toBe(true);
  });
});
