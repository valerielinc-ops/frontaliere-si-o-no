import { describe, expect, it } from 'vitest';
import { applicationEntryControls, formPostingMatch, hasVacancySpecificPostingEvidence, isVerifiedPostingEntry, namesAnotherEmployer } from '../scripts/assisted-application/lib/portal/portal.mjs';

describe('portal form binding identity', () => {
  it('accepts a related group employer in the body of the selected Oerlikon posting', () => {
    const paidPostingUrl = 'https://careers.oerlikon.com/job/Process-Engineer/12345-en_US/';
    const job = {
      title: 'Process Engineer', company: 'Oerlikon Surface Solutions AG', organization: 'Oerlikon Surface Solutions AG',
    };
    const apply = { text: 'Apply now', frame: 0 };
    const buttons = [{ text: 'Job Alerts Link', frame: 0 }, apply];
    const text = 'Process Engineer\nOerlikon Balzers AG\nJob Alerts Link\nApply now';
    const options = { pageUrl: paidPostingUrl, postingUrl: paidPostingUrl, paidPostingUrl, pageHeading: job.title };

    expect(applicationEntryControls({ fields: [], buttons, url: paidPostingUrl }, {
      applyUrl: paidPostingUrl, postingUrl: paidPostingUrl, job, allowSingleExternalApplicationEntry: true,
    })).toEqual([apply]);
    expect(hasVacancySpecificPostingEvidence(text, job, { ...options, pageTitle: job.title })).toBe(true);
    expect(formPostingMatch(text, job, { ...options, publicPostingEntry: true })).toBe('match');
    expect(formPostingMatch(text, job, options)).not.toBe('match');
  });

  it('requires the saved Oerlikon requisition and checks visible identity against the order', () => {
    const paidPostingUrl = 'https://careers.oerlikon.com/job/Process-Engineer/12345-en_US/';
    const job = { title: 'Process Engineer', company: 'Oerlikon Surface Solutions AG' };
    const options = { pageUrl: paidPostingUrl, postingUrl: paidPostingUrl, paidPostingUrl,
      pageHeading: job.title, publicPostingEntry: true };
    const text = 'Process Engineer\nOerlikon Balzers AG\nJob Alerts Link\nApply now';

    expect(formPostingMatch(text, job, {
      ...options, pageUrl: paidPostingUrl.replace('12345', '54321'),
    })).toBe('mismatch');
    expect(formPostingMatch(text, job, { ...options, paidPostingUrl: '' })).toBe('unknown');
    expect(formPostingMatch(text, job, { ...options, pageUrl: `${paidPostingUrl}?jobId=54321` })).toBe('unknown');
    expect(formPostingMatch(text, { ...job, observedPostingTitle: 'Other Role' }, {
      ...options, pageHeading: 'Other Role',
    })).toBe('mismatch');
    expect(formPostingMatch(text, job, { ...options, pageHeadings: ['Other Role'] })).toBe('unknown');
    expect(formPostingMatch(`Other Role\n${text}`, job, options)).toBe('mismatch');
    expect(formPostingMatch(`Process Engineer | Oerlikon Balzers AG\n${text}`, job, options)).toBe('mismatch');
  });

  it.each([
    ['Director - Finance', 'Director - Finance (gn) Job Details | Oerlikon', 'Pfäffikon'],
    ['R&D | Operations', 'R&D | Operations (m/w/d) Job Details | Oerlikon', 'Pfäffikon'],
    ['Field Service Technician', 'Field Service Technician, Pfäffikon | Oerlikon', 'Pfäffikon'],
    ['Field Service Technician', 'Field Service Technician | Winterthur | Oerlikon', 'Winterthur, Canton Zurich'],
  ])('keeps the selected Oerlikon role %s with native title metadata', (title, pageTitle, location) => {
    const paidPostingUrl = 'https://careers.oerlikon.com/job/Selected-role/12345-en_US/';
    const job = { title, company: 'Oerlikon Surface Solutions AG', location };
    const options = { pageUrl: paidPostingUrl, paidPostingUrl, pageHeading: `Job Title: ${title}`, publicPostingEntry: true };
    const body = 'Oerlikon Balzers AG\nOerlikon Metco coating systems\nJob Alerts Link\nApply now';
    expect(formPostingMatch(`${pageTitle}\n${body}`, job, options)).toBe('match');
    expect(hasVacancySpecificPostingEvidence(body, job, { ...options, pageTitle })).toBe(true);
    expect(formPostingMatch(`${pageTitle.replace(' | Oerlikon', ', Geneva | Oerlikon')}\n${body}`, job, options))
      .toBe('mismatch');
  });

  it.each([':', '/', ' - ', '|'])('rejects a second role joined by %s on the selected Oerlikon requisition', (separator) => {
    const paidPostingUrl = 'https://careers.oerlikon.com/job/Senior-Manager/12345-en_US/';
    const job = { title: 'Senior Manager', company: 'Oerlikon Surface Solutions AG' };
    const options = { pageUrl: paidPostingUrl, paidPostingUrl, pageHeading: job.title, publicPostingEntry: true };
    const body = 'Job Alerts Link\nApply now';
    const pageTitle = `Manager${separator}Senior Manager Job Details | Oerlikon`;
    expect(formPostingMatch(`${pageTitle}\n${body}`, job, options)).toBe('mismatch');
    expect(hasVacancySpecificPostingEvidence(body, job, { ...options, pageTitle })).toBe(false);
  });

  it.each([
    'Acme Precision AG',
    'Oerlikon Balzers AG | Acme Precision AG',
    'Employer: Acme Precision',
  ])('rejects a separate employer declaration on the selected Oerlikon posting: %s', (declaration) => {
    const paidPostingUrl = 'https://careers.oerlikon.com/job/Process-Engineer/12345-en_US/';
    const job = { title: 'Process Engineer', company: 'Oerlikon Surface Solutions AG' };
    const options = { pageUrl: paidPostingUrl, paidPostingUrl, pageHeading: job.title, publicPostingEntry: true };
    const pageTitle = 'Process Engineer Job Details | Oerlikon';
    const body = `Oerlikon Balzers AG\n${declaration}\nJob Alerts Link\nApply now`;
    expect(formPostingMatch(`${pageTitle}\n${body}`, job, options)).toBe('mismatch');
    expect(hasVacancySpecificPostingEvidence(body, job, { ...options, pageTitle })).toBe(false);
  });

  it('uses the exact employer-site application entry as the binding discriminator', () => {
    const applicationUrl = 'https://apply.example.test/forms/selected-role';
    const job = { company: 'Example Employer', title: 'Payroll Specialist' };

    expect(formPostingMatch('Application\nFirst name\nE-mail', job, {
      postingMatched: true,
      applicationEntry: true,
      applicationEntryUrl: applicationUrl,
      pageUrl: applicationUrl,
      postingUrl: 'https://careers.example.test/jobs/payroll-specialist',
      applyUrl: applicationUrl,
    })).toBe('match');
    expect(formPostingMatch('Application\nFirst name\nE-mail', job, {
      postingMatched: true,
      applicationEntry: true,
      applicationEntryUrl: applicationUrl,
      pageUrl: 'https://apply.example.test/forms/another-role',
      postingUrl: 'https://careers.example.test/jobs/payroll-specialist',
      applyUrl: applicationUrl,
    })).toBe('unknown');
  });

  it('recognizes the reported mixed-language PEMSA form on its verified job route', () => {
    const applicationUrl = 'https://www.pemsa.ch/it/job/fixture-role';
    const job = { company: 'PEMSA SA', title: 'Operatore edile' };
    const fieldLabels = [
      'Prénom',
      'Nom',
      'Telefono',
      'Email*',
      'Carica il tuo CV*',
      'Voglio inviare altri documenti',
      'Accetto i Termini e condizioni e confermo di aver letto la Privacy Policy.*',
    ];
    const formText = [
      'Operatore edile - PEMSA SA',
      'PEMSA SA per Cliente dimostrativo SA',
      'SVIZZERA +41',
      'Conferma la mia candidatura',
      'Candidarsi',
      'CANDIDARSI PER QUESTO LAVORO',
      'ULTERIORI INFORMAZIONI',
      'INVIA IL MIO CV',
      'GÉRER LE CONSENTEMENT',
      ...fieldLabels,
    ].join('\n');
    const options = {
      postingMatched: true,
      postingEntry: true,
      applicationEntry: true,
      applicationEntryUrl: applicationUrl,
      pageUrl: applicationUrl,
      postingUrl: applicationUrl,
      applyUrl: applicationUrl,
      pageHeading: job.title,
      pageHeadings: [job.title],
      formFieldLabels: fieldLabels,
    };

    expect(namesAnotherEmployer('PEMSA SA per Cliente dimostrativo SA', job)).toBe(true);
    expect(formPostingMatch(formText, job, options)).toBe('match');
  });

  it('keeps the PEMSA exception bounded to the exact verified role, route, and form fields', () => {
    const applicationUrl = 'https://www.pemsa.ch/it/job/fixture-role';
    const job = { company: 'PEMSA SA', title: 'Operatore edile' };
    const fieldLabels = [
      '• PRÉNOM', '* nOM', 'TÉLÉPHONE', 'E-MAIL*', 'Upload your CV*',
      'I accept the terms and conditions and have read the privacy policy.*',
      'NOM',
    ];
    const formText = [
      'Operatore edile - PEMSA SA',
      'PEMSA SA per Cliente dimostrativo SA',
      'CANDIDARSI PER QUESTO LAVORO',
      ...fieldLabels,
    ].join('\n');
    const options = {
      postingMatched: true,
      applicationEntry: true,
      applicationEntryUrl: applicationUrl,
      pageUrl: applicationUrl,
      postingUrl: applicationUrl,
      applyUrl: applicationUrl,
      pageHeading: job.title,
      pageHeadings: [job.title],
      formFieldLabels: fieldLabels,
    };

    expect(formPostingMatch(formText, job, { ...options, pageUrl: 'https://www.pemsa.ch/fr/job/fixture-role' })).toBe('mismatch');
    expect(formPostingMatch(formText, job, { ...options, pageUrl: 'https://careers.pemsa.ch/it/job/fixture-role' })).toBe('mismatch');
    expect(formPostingMatch(formText, job, { ...options, postingMatched: false })).toBe('mismatch');
    expect(formPostingMatch(formText, job, { ...options, formFieldLabels: fieldLabels.slice(0, -2) })).toBe('mismatch');
    expect(formPostingMatch(formText, job, { ...options, pageHeading: 'Cliente dimostrativo SA', pageHeadings: ['Cliente dimostrativo SA'] })).toBe('mismatch');
  });

  it.each([
    ['Pinpoint',
      'https://kempinski.pinpointhq.com/en/postings/9d8a7c6b-5e4f-4321-9abc-0123456789de',
      'https://kempinski.pinpointhq.com/en/postings/9d8a7c6b-5e4f-4321-9abc-0123456789de/applications/new'],
    ['BrassRing',
      'https://jobs.ubs.com/TGNewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=348358&PageType=jobdetails',
      'https://jobs.ubs.com/TGNewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=348358&PageType=jobdetails#application'],
    ['Workday',
      'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033',
      'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033/apply/applyManually'],
  ])('uses the %s route discriminator for a generic ATS form', (_ats, postingUrl, applicationUrl) => {
    expect(formPostingMatch('Application\nFirst name\nE-mail', {
      company: 'Example Employer', title: 'Store Assistant',
    }, {
      postingMatched: true,
      postingEntry: true,
      applicationEntry: true,
      applicationEntryUrl: applicationUrl,
      pageUrl: applicationUrl,
      postingUrl,
      applyUrl: applicationUrl,
    })).toBe('match');
  });

  it('uses a proved Workday account handoff as the route binding', () => {
    const applyUrl = 'https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/job/Mendrisio%2C-Outlet/Consultant_R-12345-1/apply/applyManually';
    const accountUrl = 'https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/createAccount';

    expect(formPostingMatch('Application\nFirst name\nE-mail', {
      company: 'Acme AG', title: 'Consultant',
    }, {
      pageUrl: accountUrl,
      applyUrl,
      applicationEntry: true,
      postingMatched: true,
      applicationEntryUrl: accountUrl,
    })).toBe('match');
  });

  it('keeps a proved SuccessFactors module bound after its auth redirect to /careers', () => {
    const postingUrl = 'https://jobs.example.test/job/selected-role/123456/';
    const moduleUrl = 'https://career55.sapsf.eu/career?company=synthetic&career_ns=job_application&career_job_req_id=55123';
    const authUrl = 'https://career55.sapsf.eu/careers?company=synthetic';
    const proof = { via: 'successfactors', applyUrl: moduleUrl, postingUrl };
    const job = { company: 'Synthetic Employer', title: 'Synthetic Role' };

    expect(isVerifiedPostingEntry({ applyUrl: authUrl, postingUrl, postingRouteProof: proof })).toBe(true);
    expect(formPostingMatch('Connexion\nE-mail :*\nMot de passe :*', job, {
      postingMatched: true,
      postingEntry: true,
      applicationEntry: true,
      applicationEntryUrl: authUrl,
      pageUrl: authUrl,
      postingUrl,
      applyUrl: moduleUrl,
      postingRouteProof: proof,
    })).toBe('match');
    expect(isVerifiedPostingEntry({
      applyUrl: authUrl.replace('company=synthetic', 'company=other'),
      postingUrl,
      postingRouteProof: proof,
    })).toBe(false);
  });

  it('does not treat the selected role after a separator as another employer', () => {
    expect(namesAnotherEmployer('Example Employer - Payroll Specialist', {
      company: 'Example Employer',
      title: 'Payroll Specialist',
    })).toBe(false);
  });

  it('does not carry a stale application entry through a diverted route', () => {
    expect(formPostingMatch('Application\nPayroll Specialist', {
      company: 'Example Employer',
      title: 'Payroll Specialist',
    }, {
      postingMatched: true,
      applicationEntry: true,
      applicationEntryUrl: 'https://paid.example/apply/',
      pageUrl: 'https://other.example/spontaneous/',
      postingUrl: 'https://paid.example/job/123/',
    })).toBe('unknown');
  });

  it('recognizes safe hyphen-separated components of an employer-owned host', () => {
    expect(formPostingMatch('Application', {
      company: 'Example Employer',
      title: 'Payroll Specialist',
    }, {
      postingEntry: true,
      applicationEntry: true,
      applicationEntryUrl: 'https://apply.example-employer.ch/form/',
      pageUrl: 'https://apply.example-employer.ch/form/',
      postingUrl: 'https://jobs.example.ch/job/123/',
    })).toBe('match');
  });

  it('keeps generic application step headings from looking like another employer', () => {
    const job = { company: 'Acme AG', title: 'Senior Engineer' };
    const pageUrl = 'https://careers.acme.example/application';

    for (const heading of [
      'My Information', 'My Experience', 'My Documents', 'Application Questions', 'Voluntary Disclosures', 'My Education',
      'Meine Ausbildung', 'Mes études', 'La mia formazione', 'Review', 'Review and Submit', 'Personal Details',
      'Contact Details', 'Your Profile', 'Work History', 'Candidate Details',
    ]) {
      expect(formPostingMatch(`${heading}\nSenior Engineer`, job, {
        pageUrl,
        postingMatched: true,
        applicationEntry: true,
        pageHeading: heading,
        pageHeadings: [heading],
      })).toBe('unknown');
    }

    expect(formPostingMatch('Review\nSenior Engineer', job, {
      pageUrl,
      postingMatched: true,
      applicationEntry: true,
      pageHeading: 'Review - Other Resort',
      pageHeadings: ['Review - Other Resort'],
    })).toBe('mismatch');
  });

  it('requires exact TalentSoft requisition binding and an unambiguous visible heading set', () => {
    const job = { company: 'Ferrovia Retica (RhB)', title: 'Senior Engineer' };
    const pageUrl = 'https://rhb-career.talent-soft.com/job/fixture_2233.aspx';
    const paidPostingUrl = `${pageUrl}?source=paid-posting`;
    const localizedForm = `My application\nRhätische Bahn - My application\n${job.title}`;

    expect(formPostingMatch(localizedForm, job, {
      pageUrl,
      paidPostingUrl,
      pageHeading: 'Rhätische Bahn - My application',
    })).toBe('match');
    expect(formPostingMatch(localizedForm, job, {
      pageUrl,
      paidPostingUrl: paidPostingUrl.replace('_2233.aspx', '_2234.aspx'),
      postingEntry: true,
      pageHeading: 'Rhätische Bahn - My application',
    })).toBe('mismatch');
    expect(formPostingMatch('My application\nSenior Engineer', job, {
      pageUrl,
      paidPostingUrl,
      pageHeadings: ['Rhätische Bahn - My application', 'Other Resort - My application'],
    })).toBe('mismatch');
    expect(formPostingMatch('My application\nSenior Engineer', job, {
      pageUrl,
      paidPostingUrl,
      pageHeadings: null,
    })).toBe('unknown');
    expect(formPostingMatch('My application\nSenior Engineer', job, {
      pageUrl: 'https://rhb-career.talent-soft.com/application',
      pageHeadings: null,
    })).toBe('unknown');

    const wrongFinalRoute = pageUrl.replace('_2233.aspx', '_2234.aspx');
    expect(formPostingMatch('My application\nSenior Engineer', job, {
      pageUrl: wrongFinalRoute,
      paidPostingUrl,
      postingEntry: true,
      postingMatched: true,
      pageHeadings: [],
    })).toBe('mismatch');
  });

  it('keeps the ambiguous “About You” heading unresolved until the posting link is proved', () => {
    const job = { company: 'Acme AG', title: 'Senior Engineer' };
    const formText = 'About You\nSenior Engineer';
    const pageUrl = 'https://careers.example/application';
    const heading = 'About You';

    expect(formPostingMatch(formText, job, {
      pageUrl,
      pageHeading: heading,
      pageHeadings: [heading],
    })).toBe('unknown');
    expect(formPostingMatch(formText, job, {
      pageUrl,
      postingMatched: true,
      applicationEntry: true,
      pageHeading: heading,
      pageHeadings: [heading],
    })).toBe('unknown');
    expect(formPostingMatch(formText, job, {
      pageUrl,
      postingMatched: true,
      applicationEntry: true,
      pageHeading: 'About You - Other Resort',
      pageHeadings: ['About You - Other Resort'],
    })).toBe('unknown');
    expect(formPostingMatch(formText, { company: 'ABOUT YOU', title: job.title }, {
      pageUrl,
      pageHeading: heading,
      pageHeadings: [heading],
    })).toBe('match');
  });

  it('keeps an unexplained comma-separated employer heading unresolved', () => {
    const job = { company: 'Acme AG', title: 'Senior Engineer' };
    for (const heading of [
      'Acme, other resort', 'Acme, other resort in Lugano', 'Acme, other resort with benefits',
      'Acme, other resort and services', 'Acme, other resort at Lugano',
    ]) {
      expect(formPostingMatch(`${heading}\n${job.title}`, job, {
        pageUrl: 'https://careers.example/application',
        postingMatched: true,
        applicationEntry: true,
        pageHeading: heading,
        pageHeadings: [heading],
      })).toBe('unknown');
    }
  });

  it('keeps a known subsidiary description attached to the selected employer', () => {
    const job = { company: 'Acme AG', title: 'Senior Engineer' };
    const heading = 'Acme, young affiliate of Example Group';
    expect(formPostingMatch(`${heading}\n${job.title}`, job, {
      pageUrl: 'https://careers.example/application',
      postingMatched: true,
      applicationEntry: true,
      pageHeading: heading,
      pageHeadings: [heading],
    })).toBe('match');

    const wrongEmployerHeading = 'Acme, young subsidiary of Other Resort';
    expect(formPostingMatch(`${wrongEmployerHeading}\n${job.title}`, {
      company: 'Other Resort AG', title: job.title,
    }, {
      pageUrl: 'https://careers.example/application',
      postingMatched: true,
      applicationEntry: true,
      pageHeading: wrongEmployerHeading,
      pageHeadings: [wrongEmployerHeading],
    })).toBe('unknown');
  });
});
