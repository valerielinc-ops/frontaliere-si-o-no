import { describe, expect, it } from 'vitest';
import { recognizeAts } from '../scripts/assisted-application/lib/portal/ats-recognize.mjs';
import {
  formProviderOf,
  providerFinalButton,
  refineRecognition,
  providerPostingKey,
  providerReceiptCopy,
  providerSamePosting,
  standardFieldRole,
  withStandardFields,
} from '../scripts/assisted-application/lib/portal/ats-form-rules.mjs';
import { applicationReceipt } from '../scripts/assisted-application/lib/portal/stages.mjs';
import { NO_PORTAL_KNOWLEDGE } from '../scripts/assisted-application/lib/portal/knowledge.mjs';
import { pageControls } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { candidateAnswerForField, questionTopic } from '../scripts/assisted-application/lib/portal/plan.mjs';

const ASHBY = 'https://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-000000000001/application';

describe('recognition gaps of the eight providers', () => {
  it('reads the board of an embedded Greenhouse form from `for`, never «embed»', () => {
    for (const host of ['boards.greenhouse.io', 'job-boards.greenhouse.io']) {
      expect(recognizeAts({ pageUrl: `https://${host}/embed/job_app?for=exampleco&token=1` })).toMatchObject({ provider: 'greenhouse', boardHint: 'exampleco' });
    }
  });

  it('names the provider of an employer page by gh_jid / ashby_jid, and only for a well-formed value', () => {
    expect(recognizeAts({ pageUrl: 'https://www.example.test/careers/opening?gh_jid=1234567' })).toMatchObject({ provider: 'greenhouse', source: 'page_param', boardHint: '' });
    expect(recognizeAts({ pageUrl: 'https://www.example.test/careers/opening?ashby_jid=0b1c2d3e-0000-4000-8000-000000000001' })).toMatchObject({ provider: 'ashby' });
    expect(recognizeAts({ pageUrl: 'https://www.example.test/careers/opening?gh_jid=abc' }).provider).toBe('');
    expect(recognizeAts({ pageUrl: 'https://www.example.test/careers/opening?ashby_jid=x' }).provider).toBe('');
  });

  it('reads the company of a SmartRecruiters one-click address and the legacy Workable host', () => {
    expect(recognizeAts({ pageUrl: 'https://jobs.smartrecruiters.com/oneclick-ui/company/ExampleCo/publication/aaa' })).toMatchObject({ provider: 'smartrecruiters', boardHint: 'ExampleCo' });
    expect(recognizeAts({ pageUrl: 'https://exampleco.workable.com/j/ABC123' })).toMatchObject({ provider: 'workable', boardHint: 'exampleco' });
    expect(recognizeAts({ pageUrl: 'https://www.workable.com/j/ABC123' }).provider).not.toBe('workable');
  });

  it('a malformed escape in a SmartRecruiters slug throws nothing and corrects nothing', () => {
    expect(() => recognizeAts({ pageUrl: 'https://jobs.smartrecruiters.com/oneclick-ui/company/%E0%A4%A/publication/aaa' })).not.toThrow();
    const result = recognizeAts({ pageUrl: 'https://jobs.smartrecruiters.com/oneclick-ui/company/%E0%A4%A/publication/aaa' });
    expect(result.boardHint).not.toBe('%E0%A4%A');
    expect(refineRecognition({}, 'https://jobs.smartrecruiters.com/oneclick-ui/company/%E0%A4%A/publication/aaa')).toBeNull();
  });

  it('does not take the assets host of Recruitee for a board', () => {
    expect(recognizeAts({ pageUrl: 'https://cdn.recruitee.com/x.js' })).toMatchObject({ provider: 'recruitee', boardHint: '' });
    expect(recognizeAts({ pageUrl: 'https://exampleco.recruitee.com/o/role' })).toMatchObject({ provider: 'recruitee', boardHint: 'exampleco' });
  });

  it('keeps the results it already gave (Lever, Personio, Teamtailor, an unknown employer)', () => {
    expect(recognizeAts({ pageUrl: 'https://jobs.lever.co/acme/aaaa-bbbb/apply' })).toMatchObject({ provider: 'lever', boardHint: 'acme' });
    expect(recognizeAts({ pageUrl: 'https://acme.jobs.personio.de/job/123' })).toMatchObject({ provider: 'personio', boardHint: 'acme' });
    expect(recognizeAts({ pageUrl: 'https://acme.teamtailor.com/jobs/1-role' }).provider).toBe('teamtailor');
    expect(recognizeAts({ pageUrl: 'https://www.example.test/careers' }).provider).toBe('');
  });

  it('formProviderOf answers only for the eight', () => {
    expect(formProviderOf(ASHBY)).toBe('ashby');
    expect(formProviderOf('https://acme.bamboohr.com/careers/1')).toBe('');
    expect(formProviderOf('https://www.example.test/')).toBe('');
    expect(formProviderOf('not a url')).toBe('');
  });
});

describe('standard fields', () => {
  const field = (extra: object) => ({ id: 'f', kind: 'text', inputType: 'text', label: '', required: false, value: '', ...extra });

  it('tells the role of a field by its whole caption, in the four languages', () => {
    const role = (provider: string, label: string, extra: object = {}) => standardFieldRole(provider, field({ label, ...extra }));
    expect(role('greenhouse', 'First Name *')).toBe('first_name');
    expect(role('personio', 'Vorname')).toBe('first_name');
    expect(role('teamtailor', 'Nom de famille')).toBe('last_name');
    expect(role('workable', 'E-Mail-Adresse', { inputType: 'email' })).toBe('email');
    expect(role('personio', 'Telefonnummer', { inputType: 'tel' })).toBe('phone');
    expect(role('lever', 'Current location')).toBe('location');
    expect(role('lever', 'Resume/CV', { kind: 'file', inputType: 'file' })).toBe('resume');
    expect(role('personio', 'Anschreiben', { kind: 'file', inputType: 'file' })).toBe('cover_letter');
  });

  it('a bare «Name» is the full name only on the providers whose form has one name field', () => {
    expect(standardFieldRole('ashby', field({ label: 'Name' }))).toBe('full_name');
    expect(standardFieldRole('recruitee', field({ label: 'Full name' }))).toBe('full_name');
    expect(standardFieldRole('greenhouse', field({ label: 'Name' }))).toBe('');
    expect(standardFieldRole('personio', field({ label: 'Name' }))).toBe('');
  });

  it('never reads a fragment: another person, a company, a bare City', () => {
    for (const label of ['Referee name', 'Current company', 'Emergency contact phone', 'City', 'Location', 'Job location', 'Phone country code', 'Email of your manager']) {
      expect(standardFieldRole('greenhouse', field({ label })), label).toBe('');
    }
    expect(standardFieldRole('greenhouse', field({ label: 'Resume', kind: 'select' }))).toBe('');
    expect(standardFieldRole('employer', field({ label: 'First name' }))).toBe('');
  });

  it('a «Name» of somebody else or of a company never takes the candidate\'s name, in the four languages', () => {
    const cases: Array<[string, object]> = [
      ['Name', { section: 'Emergency contact' }],
      ['Name', { name: 'emergency_contact_name' }],
      ['Name', { context: 'Reference 1' }],
      ['Name of your current employer', {}],
      ['Name', { section: 'Referee' }],
      ['Name des Vorgesetzten', {}],
      ['Name', { section: 'Notfallkontakt' }],
      ['Name', { name: 'arbeitgeber_name' }],
      ['Nom complet', { section: 'Personne de contact' }],
      ['Nom', { name: 'responsable_nom' }],
      ['Nome completo', { section: 'Contatto di emergenza' }],
      ['Nome', { section: 'Persona di contatto' }],
      ['Nome completo', { name: 'datore_di_lavoro' }],
    ];
    for (const [label, extra] of cases) {
      for (const provider of ['ashby', 'recruitee', 'lever']) expect(standardFieldRole(provider, field({ label, ...extra })), `${provider}: ${label} ${JSON.stringify(extra)}`).toBe('');
    }
    // The same for the other roles: a referee's e-mail, an emergency contact's phone and first name.
    expect(standardFieldRole('greenhouse', field({ label: 'Email', inputType: 'email', section: 'Reference' }))).toBe('');
    expect(standardFieldRole('personio', field({ label: 'Telefonnummer', inputType: 'tel', section: 'Notfallkontakt' }))).toBe('');
    expect(standardFieldRole('teamtailor', field({ label: 'First name', section: 'Emergency contact' }))).toBe('');
    // The candidate's own «Family name» / «Nom de famille» stay.
    expect(standardFieldRole('greenhouse', field({ label: 'Family name' }))).toBe('last_name');
    expect(standardFieldRole('teamtailor', field({ label: 'Nom de famille' }))).toBe('last_name');
    expect(standardFieldRole('ashby', field({ label: 'Name', section: 'Your details' }))).toBe('full_name');
  });

  it('knows the German compound phone captions the shared topic used to miss', () => {
    for (const label of ['Telefonnummer', 'Handynummer', 'Mobiltelefonnummer']) expect(questionTopic(label, '', { kind: 'text', inputType: 'tel', label }), label).toBe('phone');
    expect(questionTopic('How handy are you with tools?')).not.toBe('phone');
  });

  const candidate = {
    identity: { fullName: 'Ada Rossi', firstName: 'Ada', lastName: 'Rossi', email: 'ada.rossi@example.test', phone: '+41 79 000 00 00', address: { city: 'Lugano' } },
    documents: { cv: true, cover_letter: true, extra: [] },
  };
  const snapshot = (url: string, fields: object[]) => ({ url, fields });
  const answerFor = candidateAnswerForField;

  it('adds what the model left alone, with the model\'s own action format', () => {
    const fields = [
      field({ id: 'f1', label: 'Name' }),
      field({ id: 'f2', label: 'Email', inputType: 'email' }),
      field({ id: 'f3', label: 'Phone number', inputType: 'tel' }),
      field({ id: 'f4', label: 'Resume', kind: 'file', inputType: 'file', required: true }),
    ];
    const plan = withStandardFields({ actions: [], missingRequired: [{ fieldId: 'f4', question: 'Resume' }] }, { snapshot: snapshot(ASHBY, fields), candidate, answerFor });
    expect(plan.actions).toEqual([
      expect.objectContaining({ fieldId: 'f1', action: 'fill', value: 'Ada Rossi', source: 'identity' }),
      expect.objectContaining({ fieldId: 'f2', action: 'fill', value: 'ada.rossi@example.test' }),
      expect.objectContaining({ fieldId: 'f3', action: 'fill', value: '+41 79 000 00 00' }),
      expect.objectContaining({ fieldId: 'f4', action: 'upload', document: 'cv', source: 'documents' }),
    ]);
    expect(plan.missingRequired).toEqual([]);
  });

  it('leaves alone a field the model acted on, a prefilled one, an unknown provider and a refused document', () => {
    const modelAction = { fieldId: 'f1', action: 'fill', value: 'Someone Else', document: 'none', source: 'identity', evidence: '' };
    const fields = [field({ id: 'f1', label: 'Name' }), field({ id: 'f2', label: 'Email', inputType: 'email', value: 'kept@example.test' }), field({ id: 'f3', label: 'Cover letter', kind: 'file', inputType: 'file' })];
    const plan = withStandardFields({ actions: [modelAction], missingRequired: [] }, { snapshot: snapshot(ASHBY, fields), candidate: { ...candidate, documents: { cv: true, cover_letter: false } }, answerFor });
    expect(plan.actions).toEqual([modelAction]);
    const raw = { actions: [], missingRequired: [] };
    expect(withStandardFields(raw, { snapshot: snapshot('https://www.example.test/apply', fields), candidate, answerFor })).toBe(raw);
  });

  it('adds nothing for a value the candidate does not have', () => {
    const plan = withStandardFields({ actions: [], missingRequired: [] }, { snapshot: snapshot(ASHBY, [field({ id: 'f1', label: 'Phone', inputType: 'tel' })]), candidate: { identity: {} }, answerFor });
    expect(plan.actions).toEqual([]);
  });
});

describe('the control that sends the form', () => {
  const button = (text: string, extra: object = {}) => ({ text, disabled: false, ...extra });

  it('takes the one send control the shared pattern does not know, on a recognized provider only', () => {
    expect(providerFinalButton(ASHBY, [button('Back'), button('Send my application')])).toMatchObject({ text: 'Send my application' });
    expect(providerFinalButton('https://www.example.test/apply', [button('Send my application')])).toBeNull();
  });

  it('reads the French verb first, and only that order', () => {
    for (const text of ['Envoyer ma candidature', 'envoyer votre candidature', 'Soumettre ta candidature', 'Envoyer candidature']) {
      expect(providerFinalButton(ASHBY, [button(text)]), text).toMatchObject({ text });
    }
    for (const text of ['Candidature envoyer', 'Ma candidature envoyer', 'Votre candidature soumettre']) expect(providerFinalButton(ASHBY, [button(text)]), text).toBeNull();
  });

  it('never a social sign-in, a draft, a disabled control, or one of two candidates', () => {
    expect(providerFinalButton(ASHBY, [button('Apply with LinkedIn')])).toBeNull();
    expect(providerFinalButton(ASHBY, [button('Save draft'), button('Submit application', { disabled: true })])).toBeNull();
    expect(providerFinalButton(ASHBY, [button('Send my application'), button('Submit')])).toBeNull();
  });

  it('pageControls uses it only when the page has neither a usual send nor a step button', () => {
    const lever = 'https://jobs.lever.co/acme/aaaa-bbbb/apply';
    expect(pageControls([button('Send my application')], NO_PORTAL_KNOWLEDGE, lever).submit).toMatchObject({ text: 'Send my application' });
    expect(pageControls([button('Send my application'), button('Next')], NO_PORTAL_KNOWLEDGE, lever).submit).toBeNull();
    expect(pageControls([button('Send my application')], NO_PORTAL_KNOWLEDGE, 'https://www.example.test/apply').submit).toBeNull();
    expect(pageControls([button('Submit application')], NO_PORTAL_KNOWLEDGE, lever).submit).toMatchObject({ text: 'Submit application' });
  });
});

describe('the page that says the application was sent', () => {
  const URLS: Record<string, string> = {
    greenhouse: 'https://boards.greenhouse.io/acme/jobs/1234567/confirmation',
    lever: 'https://jobs.lever.co/acme/0b1c2d3e-0000-4000-8000-000000000001/thanks',
    ashby: ASHBY,
    workable: 'https://apply.workable.com/acme/j/ABC123/apply/',
    smartrecruiters: 'https://jobs.smartrecruiters.com/Acme/1234567-role',
    personio: 'https://acme.jobs.personio.de/job/1234567',
    teamtailor: 'https://acme.teamtailor.com/jobs/1234567-role/applications/new',
    recruitee: 'https://acme.recruitee.com/o/role/c/new',
  };
  const SENT = [
    'Your application was successfully submitted. We will be in touch.',
    'Your application has been successfully submitted.',
    'We\'ve received your application and will be in touch.',
    'Thanks, we\'ve received your application.',
    'Thanks Anna, your application was submitted.',
    'Home Jobs Your application has been received.',
    'Danke für deine Bewerbung! Wir melden uns.',
    'Deine Bewerbung ist bei uns eingegangen.',
    'Merci pour votre candidature. Nous revenons vers vous.',
    'Nous avons bien reçu votre candidature.',
    'Grazie per la tua candidatura.',
    '✓ Your application has been submitted',
    // A promise of what comes next is what a real confirmation says; it does not cancel the statement.
    'Thank you for applying, we will contact you soon',
    'We\'ve received your application and will contact you soon.',
    'Danke für deine Bewerbung, wir melden uns bald bei dir.',
    'Merci pour votre candidature, nous vous contacterons bientôt.',
    'Grazie per la tua candidatura, ti contatteremo presto.',
  ];
  // The same words in other mouths: doubt, negation, future, a question, somebody else's, only interest.
  const NOT_SENT = [
    'La candidatura non è stata ancora inviata',
    'Vielen Dank für Ihr Interesse',
    'Vielen Dank für Ihr Interesse an dieser Stelle',
    'Thank you for your interest in this role',
    'Your application has not been submitted yet',
    'Your application was not successfully submitted. Please try again.',
    'Please check whether your application has been submitted',
    'Once your application has been submitted you will get an email.',
    'Is your application submitted?',
    'Probably, your application was submitted',
    'Maybe your application was received',
    'If your application was submitted, we will write to you.',
    'Your application is submitted when you press Send.',
    'We\'ve received your application, but it is not complete.',
    'Danke für Ihre Bewerbung, aber sie ist noch nicht vollständig',
    'Wir prüfen, ob deine Bewerbung eingegangen ist',
    'Review your application before it is submitted',
    'Nous n\'avons pas encore reçu votre candidature',
    'Non abbiamo ancora ricevuto la tua candidatura',
    'Grazie per la tua candidatura? Non è stata inviata.',
    'Submit your application',
    // A condition anywhere up to the end of the sentence (not the first comma) takes the statement back.
    'Your application has been submitted if all the required fields are valid.',
    'Your application was successfully submitted, unless you see an error below.',
    'We\'ve received your application, in case of problems we will write to you.',
    'Thank you for applying, once we have reviewed it we will contact you.',
    'Thanks for applying, but until you confirm your e-mail address it is not final.',
    'Application submitted when the payment is confirmed.',
    'Deine Bewerbung ist bei uns eingegangen, falls alle Pflichtfelder gültig sind.',
    'Danke für deine Bewerbung, sobald wir sie geprüft haben, melden wir uns.',
    'Danke für Ihre Bewerbung, wenn Sie den Link in der E-Mail bestätigen.',
    'Merci pour votre candidature, quand nous l\'aurons examinée nous vous écrirons.',
    'Nous avons bien reçu votre candidature, à moins que le formulaire soit incomplet.',
    'Merci pour votre candidature, lorsque vous aurez confirmé votre e-mail.',
    'Votre candidature a été envoyée, après validation de votre e-mail.',
    'Grazie per la tua candidatura, dopo averla esaminata ti scriveremo.',
    'Grazie per la tua candidatura, qualora fosse completa.',
    'Grazie per la tua candidatura, se i dati sono corretti.',
    'Grazie per la tua candidatura, finché non confermi l\'e-mail non è definitiva.',
  ];

  for (const [provider, url] of Object.entries(URLS)) {
    it(`${provider}: reads a statement and refuses the deceptive phrases`, () => {
      for (const text of SENT) expect(providerReceiptCopy(url, text), text).not.toBe('');
      for (const text of NOT_SENT) expect(providerReceiptCopy(url, text), text).toBe('');
    });
  }

  it('an address that is not one of the eight proves nothing, whatever the text says', () => {
    for (const text of SENT) expect(providerReceiptCopy('https://www.example.test/apply/thanks', text), text).toBe('');
  });

  it('a conditional sentence and a plain one on the same page: the plain one counts, alone', () => {
    const page = 'If your application has been submitted you will get an e-mail.\nApplication submitted\nOnce reviewed we will write.';
    expect(providerReceiptCopy(ASHBY, page)).toBe('Application submitted');
    expect(providerReceiptCopy(ASHBY, 'Falls Ihre Bewerbung eingereicht wurde, erhalten Sie eine E-Mail. Danke für deine Bewerbung!')).toBe('Danke für deine Bewerbung');
    expect(providerReceiptCopy(ASHBY, 'If your application has been submitted you will get an e-mail.')).toBe('');
  });

  it('a statement in the middle of a longer sentence of another subject is no statement', () => {
    expect(providerReceiptCopy(ASHBY, 'Our team reviews every application; your application was submitted to the wrong list.')).toBe('');
    expect(providerReceiptCopy(ASHBY, 'Wir können nicht garantieren, dass danke für deine Bewerbung')).toBe('');
  });

  it('the posting of an address, per provider: the form and its confirmation are the same posting, another id or tenant is not', () => {
    const same: Array<[string, string]> = [
      ['https://boards.greenhouse.io/acme/jobs/1234567', 'https://boards.greenhouse.io/acme/jobs/1234567/confirmation?token=x'],
      ['https://boards.greenhouse.io/acme/jobs/1234567', 'https://job-boards.greenhouse.io/acme/jobs/1234567'],
      ['https://boards.greenhouse.io/embed/job_app?for=acme&token=1234567', 'https://boards.greenhouse.io/acme/jobs/1234567'],
      ['https://jobs.lever.co/acme/0b1c2d3e-0000-4000-8000-000000000001', 'https://jobs.lever.co/acme/0B1C2D3E-0000-4000-8000-000000000001/thanks'],
      [ASHBY, 'https://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-000000000001'],
      ['https://apply.workable.com/acme/j/ABC123/', 'https://apply.workable.com/acme/j/ABC123/apply/'],
      ['https://jobs.smartrecruiters.com/Acme/1234567-role', 'https://jobs.smartrecruiters.com/acme/1234567-role-renamed'],
      ['https://acme.jobs.personio.de/job/1234567?display=de', 'https://acme.jobs.personio.de/job/1234567/apply'],
      ['https://acme.teamtailor.com/jobs/1234567-role', 'https://acme.teamtailor.com/en/jobs/1234567-role/applications/new'],
      ['https://acme.recruitee.com/o/role', 'https://acme.recruitee.com/o/role/c/new'],
    ];
    for (const [left, right] of same) expect(providerSamePosting(left, right), `${left} ~ ${right}`).toBe(true);
    const different: Array<[string, string]> = [
      ['https://boards.greenhouse.io/acme/jobs/1234567', 'https://boards.greenhouse.io/acme/jobs/7654321'],
      ['https://boards.greenhouse.io/acme/jobs/1234567', 'https://boards.greenhouse.io/other/jobs/1234567'],
      ['https://jobs.lever.co/acme/0b1c2d3e-0000-4000-8000-000000000001', 'https://jobs.lever.co/acme/0b1c2d3e-0000-4000-8000-000000000002'],
      ['https://apply.workable.com/acme/j/ABC123/', 'https://apply.workable.com/acme/j/ABC124/'],
      ['https://acme.jobs.personio.de/job/1', 'https://other.jobs.personio.de/job/1'],
      ['https://acme.teamtailor.com/jobs/1234567-role', 'https://acme.teamtailor.com/jobs/1234568-role'],
      ['https://acme.recruitee.com/o/role', 'https://acme.recruitee.com/o/other-role'],
      ['https://acme.teamtailor.com/jobs', 'https://acme.teamtailor.com/jobs'],
      ['http://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-000000000001', 'http://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-000000000001'],
      ['https://user@jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-000000000001', 'https://user@jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-000000000001'],
      ['https://www.example.test/jobs/1234567', 'https://www.example.test/jobs/1234567'],
    ];
    for (const [left, right] of different) expect(providerSamePosting(left, right), `${left} ~ ${right}`).toBe(false);
    expect(providerPostingKey('')).toBe('');
  });

  describe('applicationReceipt: the same gates as for every other portal', () => {
    const snap = (url: string, text: string, extra: object = {}) => ({ url, text, fields: [], buttons: [], errors: [], ...extra });
    const receipt = (url: string, text: string, extra: object = {}, options: object = {}) => applicationReceipt(snap(url, text, extra), { applyUrl: url, submissionUrl: url, job: { title: 'Example role' }, ...options });

    for (const [provider, url] of Object.entries(URLS)) {
      it(`${provider}: a statement on the posting's own route with no form left is a receipt, a deceptive phrase is not`, () => {
        expect(receipt(url, 'Your application was successfully submitted. Back to jobs'), 'provider statement').toBe(true);
        expect(receipt(url, 'Thank you for applying.'), 'shared statement').toBe(true);
        for (const text of NOT_SENT) expect(receipt(url, text), text).toBe(false);
      });
    }

    it('does not confirm a form still on the page, an error, a refusal or another origin', () => {
      expect(receipt(ASHBY, 'Your application was successfully submitted.', { buttons: [{ text: 'Submit application' }] })).toBe(false);
      expect(receipt(ASHBY, 'Your application was successfully submitted.', { errors: ['Required'] })).toBe(false);
      expect(receipt(ASHBY, 'Your application was successfully submitted. Your application could not be submitted.')).toBe(false);
      const evil = 'https://jobs.ashbyhq.com.evil.example/acme/0b1c2d3e-0000-4000-8000-000000000001/application';
      expect(receipt(evil, 'Your application was successfully submitted.')).toBe(false);
      expect(applicationReceipt(snap(evil, 'Your application was successfully submitted.'), { applyUrl: ASHBY, submissionUrl: ASHBY, job: {} })).toBe(false);
    });

    it('a statement at another posting\'s address is not this posting\'s receipt', () => {
      const other = 'https://jobs.ashbyhq.com/acme/0b1c2d3e-0000-4000-8000-000000000002/application';
      expect(applicationReceipt(snap(other, 'Your application was successfully submitted.'), { applyUrl: ASHBY, submissionUrl: ASHBY, job: {} })).toBe(false);
      const otherTenant = 'https://other.jobs.personio.de/job/1234567';
      expect(applicationReceipt(snap(otherTenant, 'Danke für deine Bewerbung!'), { applyUrl: URLS.personio, submissionUrl: URLS.personio, job: {} })).toBe(false);
    });

    it('an employer page outside the eight keeps needing what it needed before', () => {
      const employer = 'https://www.example.test/careers/role/apply';
      expect(receipt(employer, 'Your application was successfully submitted.')).toBe(false);
    });
  });
});
