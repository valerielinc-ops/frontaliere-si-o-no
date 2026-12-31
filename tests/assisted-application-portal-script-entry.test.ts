import { describe, expect, it } from 'vitest';
import { applicationEntryControls, pageControls } from '../scripts/assisted-application/lib/portal/portal.mjs';

// Synthetic URL and control metadata: issue #17253 supplies only the route
// shape, labels and absence of fields, not the actual CTA href or job id.
const url = 'https://careers.helsana.ch/job/Synthetic-role/123/';
const buttons = ['Mehr Optionen anzeigen', 'Stellen suchen', 'Löschen', 'Jetzt bewerben']
  .map(text => ({ text }));
const snapshot = { url, buttons, fields: [] };
const context = {
  postingUrl: url,
  applyUrl: url,
  allowSingleExternalApplicationEntry: true,
  selectedPostingIsApplicationUrl: true,
};

describe('verified posting script entry (#17253)', () => {
  it('opens the unique script CTA on the verified fieldless job detail', () => {
    expect(applicationEntryControls(snapshot, context)).toEqual([buttons[3]]);
    // This exception belongs to entry navigation, never to final submission.
    expect(pageControls(buttons, { nextButtons: [], finalButtons: [] }, url,
      { snapshot, applyUrl: url }).submit).toBeNull();
  });

  it('opens Migros’ sole script CTA on its nested fieldless job detail route', () => {
    const migrosUrl = 'https://jobs.migros.ch/de/unsere-unternehmen/job/synthetic-company/synthetic-role/00000000-0000-0000-0000-000000000000';
    const migrosButtons = [
      { text: 'DE Deutsch', chrome: true },
      { text: 'Teilen' },
      { text: 'Jetzt bewerben' },
      { text: 'Cookie-Einstellungen', chrome: true },
    ];
    const migrosContext = {
      postingUrl: migrosUrl,
      applyUrl: migrosUrl,
      allowSingleExternalApplicationEntry: true,
      selectedPostingIsApplicationUrl: true,
    };

    expect(applicationEntryControls({ url: migrosUrl, buttons: migrosButtons, fields: [] }, migrosContext))
      .toEqual([migrosButtons[2]]);
    const otherUrl = migrosUrl.replace('jobs.migros.ch', 'jobs.example.test');
    expect(applicationEntryControls({ url: otherUrl, buttons: migrosButtons, fields: [] }, {
      ...migrosContext, postingUrl: otherUrl, applyUrl: otherUrl,
    })).toEqual([]);
  });

  it('accepts a unique script Apply control on the exact selected posting route without vendor identity', () => {
    const postingUrl = 'https://jobs.example.test/job/synthetic-role/42/';
    const apply = { text: 'Apply now', frame: 0 };
    const context = {
      applyUrl: postingUrl,
      postingUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    };

    expect(applicationEntryControls({ url: postingUrl, fields: [], buttons: [apply] }, context)).toEqual([apply]);
    expect(applicationEntryControls({ url: postingUrl, fields: [], buttons: [apply] }, {
      ...context,
      allowSingleExternalApplicationEntry: false,
    })).toEqual([]);
    expect(applicationEntryControls({ url: postingUrl, fields: [{ inputType: 'email' }], buttons: [apply] }, context)).toEqual([]);
    expect(applicationEntryControls({ url: postingUrl, fields: [], buttons: [apply, { text: 'Apply to a talent pool', frame: 0 }] }, context)).toEqual([]);
    expect(applicationEntryControls({ url: `${postingUrl}different/`, fields: [], buttons: [apply] }, context)).toEqual([]);
  });

  it('opens the sole BrassRing Apply now control on UBS HomeWithPreLoad', () => {
    const ubsUrl = 'https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=348358&PageType=jobdetails';
    const renderedUrl = ubsUrl.replace('/TGnewUI/', '/TGNewUI/');
    const apply = { text: 'Apply now', frame: 0 };
    const snapshot = {
      url: renderedUrl,
      fields: [],
      buttons: [
        { text: 'Share', frame: 0 },
        apply,
        { text: 'Save', frame: 0 },
      ],
    };
    const context = {
      applyUrl: ubsUrl,
      postingUrl: ubsUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    };

    expect(applicationEntryControls(snapshot, context)).toEqual([apply]);
    expect(pageControls(snapshot.buttons, { nextButtons: [], finalButtons: [] }, renderedUrl, {
      snapshot,
      applyUrl: ubsUrl,
    })).toMatchObject({ submit: null, next: null });
  });

  it('binds the fieldless UBS opener to its active popup and rejects another vacancy identity', () => {
    const ubsUrl = 'https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=348358&PageType=jobdetails';
    const apply = { text: 'Apply now', frame: 0, dialogId: 'active-popup', applicationScopeId: 'application' };
    const staleField = { id: 'old-question', kind: 'listbox', inputType: 'listbox', frame: 0, dialogId: 'old-popup', applicationScopeId: 'old-application' };
    const context = {
      applyUrl: ubsUrl,
      postingUrl: ubsUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    };

    expect(applicationEntryControls({ url: ubsUrl, fields: [staleField], buttons: [apply] }, context)).toEqual([apply]);
    expect(applicationEntryControls({ url: ubsUrl, fields: [], buttons: [{ ...apply, postingId: '999999' }] }, context)).toEqual([]);
  });

  it('rejects a BrassRing fieldless Apply now control from an unknown frame', () => {
    const ubsUrl = 'https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=348358&PageType=jobdetails';
    const apply = { text: 'Apply now', frame: 'unknown' };

    expect(applicationEntryControls({ url: ubsUrl, fields: [], buttons: [apply] }, {
      applyUrl: ubsUrl,
      postingUrl: ubsUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    })).toEqual([]);
  });

  it('keeps the sole BrassRing entry when the selected route changes only its fragment', () => {
    const baseUrl = 'https://jobs.ubs.com/TGNewUI/Search/Home/HomeWithPreLoad?jobid=123';
    const postingUrl = `${baseUrl}#posting`;
    const applyUrl = `${baseUrl}#apply`;
    const apply = { text: 'Apply now', frame: 0 };

    expect(applicationEntryControls({ url: applyUrl, fields: [], buttons: [apply] }, {
      applyUrl,
      postingUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    })).toEqual([apply]);
  });

  it('keeps BrassRing search shells and other UBS jobs unresolved', () => {
    const ubsUrl = 'https://jobs.ubs.com/TGNewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=348358&PageType=jobdetails';
    const apply = { text: 'Apply now', frame: 0 };
    const context = {
      applyUrl: ubsUrl,
      postingUrl: ubsUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    };
    const snapshot = { url: ubsUrl, fields: [], buttons: [apply] };

    expect(applicationEntryControls({ ...snapshot, url: ubsUrl.replace('&jobid=348358', '') }, context)).toEqual([]);
    expect(applicationEntryControls({ ...snapshot, url: ubsUrl.replace('jobid=348358', 'jobid=348359') }, context)).toEqual([]);
    expect(applicationEntryControls({ ...snapshot, buttons: [apply, { text: 'Apply for another job', frame: 0 }] }, context)).toEqual([]);
  });

  it('does not equate BrassRing identity values that differ only by case', () => {
    const postingUrl = 'https://jobs.ubs.com/TGNewUI/Search/Home/HomeWithPreLoad?partnerid=PartnerA&jobid=JobA';
    const apply = { text: 'Apply now', frame: 0 };

    expect(applicationEntryControls({
      url: postingUrl.replace('PartnerA', 'partnera').replace('JobA', 'joba'),
      fields: [],
      buttons: [apply],
    }, {
      applyUrl: postingUrl,
      postingUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    })).toEqual([]);
  });

  it('rejects BrassRing routes with duplicate identity parameters', () => {
    const postingUrl = 'https://jobs.ubs.com/TGNewUI/Search/Home/HomeWithPreLoad?partnerid=25008&jobid=348358';
    const apply = { text: 'Apply now', frame: 0 };

    expect(applicationEntryControls({
      url: `${postingUrl}&jobid=348358`,
      fields: [],
      buttons: [apply],
    }, {
      applyUrl: postingUrl,
      postingUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
    })).toEqual([]);
  });

  it('opens the sole BrassRing Apply now control when section/context omits the employer name', () => {
    const ubsUrl = 'https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=353466&PageType=jobdetails';
    const apply = {
      text: 'Apply now',
      frame: 0,
      section: 'Head Sales Office - Marketing, Design & Digital Sales, 100%',
      context: 'Job Details · Head Sales Office - Marketing, Design & Digital Sales, 100%',
    };
    expect(applicationEntryControls({
      url: `${ubsUrl}#jobDetails=353466_5012`,
      fields: [],
      buttons: [apply, { text: 'Save', frame: 0 }],
    }, {
      applyUrl: ubsUrl,
      postingUrl: ubsUrl,
      pageTitle: 'Head Sales Office - Marketing, Design & Digital Sales, 100% | UBS',
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
      job: {
        title: 'Sede di vendita - Marketing, Design & Digital Sales, 100%',
        observedPostingTitle: 'Head Sales Office - Marketing, Design & Digital Sales, 100%',
        company: 'UBS',
      },
    })).toEqual([apply]);
  });

  it.each([
    ['unverified posting', snapshot, { ...context, allowSingleExternalApplicationEntry: false }],
    ['different job', { ...snapshot, url: url.replace('123', '456') }, context],
    ['different origin', { ...snapshot, url: url.replace('helsana', 'other') }, context],
    ['listing', { ...snapshot, url: 'https://careers.helsana.ch/jobs/' }, { ...context, postingUrl: 'https://careers.helsana.ch/jobs/' }],
    ['application fields', { ...snapshot, fields: [{ inputType: 'email' }] }, context],
    ['unknown fields', { url, buttons }, context],
    ['form-owned CTA', { ...snapshot, buttons: [{ text: 'Jetzt bewerben', formId: 'application' }] }, context],
    ['conflicting posting identity', { ...snapshot, buttons: [{ text: 'Jetzt bewerben', postingId: 'other' }] }, context],
    ['multiple CTAs', { ...snapshot, buttons: [...buttons, { text: 'Apply now' }] }, context],
    ['frame CTA', { ...snapshot, buttons: [{ text: 'Jetzt bewerben', frame: 1 }] }, context],
    ['disabled CTA', { ...snapshot, buttons: [{ text: 'Jetzt bewerben', disabled: true }] }, context],
    ['chrome CTA', { ...snapshot, buttons: [{ text: 'Jetzt bewerben', chrome: true }] }, context],
  ])('keeps %s unresolved', (_name, page, entryContext) => {
    expect(applicationEntryControls(page, entryContext)).toEqual([]);
  });

  it('rejects a fieldless script CTA when posting identity markers conflict', () => {
    const postingUrl = 'https://portal.test/job/current/role/';
    expect(applicationEntryControls({
      url: postingUrl,
      fields: [],
      buttons: [{ text: 'Apply', frame: 0, postingId: 'other', context: 'postingId current' }],
    }, {
      postingUrl,
      allowSingleExternalApplicationEntry: true,
    })).toEqual([]);
  });

  it('rejects a title-matching fieldless CTA with a conflicting vacancy identity', () => {
    const postingUrl = 'https://portal.test/job/current/role/';
    expect(applicationEntryControls({
      url: postingUrl,
      fields: [],
      buttons: [{ text: 'Apply', frame: 0, vacancyContext: 'Current Role postingId other' }],
    }, {
      postingUrl,
      allowSingleExternalApplicationEntry: true,
      job: { title: 'Current Role' },
    })).toEqual([]);
  });

  it('matches BrassRing fieldless Apply CTA after siteid and query canonicalization', () => {
    const postingUrl = 'https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&jobid=353466&PageType=jobdetails';
    const canonicalUrl = 'https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5155&PageType=JobDetails&jobid=353466#jobDetails=353466_5155';
    const apply = { text: 'Apply now', frame: 0, section: 'Head Sales Office - Marketing, Design & Digital Sales, 100%' };
    expect(applicationEntryControls({
      url: canonicalUrl,
      fields: [],
      buttons: [apply],
    }, {
      applyUrl: postingUrl,
      postingUrl,
      pageTitle: 'Head Sales Office - Marketing, Design & Digital Sales, 100% | UBS - Experienced professionals - job boards',
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
      job: {
        company: 'UBS',
        title: 'Sede di vendita - Marketing, Design & Digital Sales, 100%',
        observedPostingTitle: 'Head Sales Office - Marketing, Design & Digital Sales, 100%',
      },
    })).toEqual([apply]);

    const otherJobUrl = 'https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5155&PageType=JobDetails&jobid=999999';
    expect(applicationEntryControls({
      url: otherJobUrl,
      fields: [],
      buttons: [apply],
    }, {
      applyUrl: postingUrl,
      postingUrl,
      pageTitle: 'Head Sales Office - Marketing, Design & Digital Sales, 100% | UBS - Experienced professionals - job boards',
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
      job: {
        company: 'UBS',
        title: 'Sede di vendita - Marketing, Design & Digital Sales, 100%',
        observedPostingTitle: 'Head Sales Office - Marketing, Design & Digital Sales, 100%',
      },
    })).toEqual([]);

    // Also matches when observedPostingTitle is absent (multi-h1 BrassRing page) via pageTitle
    expect(applicationEntryControls({
      url: canonicalUrl,
      fields: [],
      buttons: [apply],
    }, {
      applyUrl: postingUrl,
      postingUrl,
      pageTitle: 'Head Sales Office - Marketing, Design & Digital Sales, 100% | UBS - Experienced professionals - job boards',
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
      job: {
        company: 'UBS',
        title: 'Sede di vendita - Marketing, Design & Digital Sales, 100%',
      },
    })).toEqual([apply]);
  });

  it('opens repeated Adecco jobsuche script CTAs alongside unowned search bar and sector copy (#21964)', () => {
    const adeccoUrl = 'https://www.adecco.com/de-ch/jobsuche/synthetic-service-role/00000000-0000-0000-0000-000000000001';
    const applyTop = {
      text: 'AUF DEN JOB BEWERBEN',
      frame: 0,
      vacancyContext: 'Service Staff (m/w/d) Gastgewerbe / Tourismus / Freizeit Gastronomie, Tourismus und Hotelmanagement location_on Chur',
    };
    const applyBottom = { ...applyTop };
    const searchFields = [
      { id: 'f1', label: 'Jobs suchen', name: 'jobsearch-title', kind: 'text', formId: '', required: false },
      { id: 'f2', label: 'Standort', name: '', kind: 'combobox', formId: '', required: false },
    ];
    const adeccoCtx = {
      applyUrl: adeccoUrl,
      postingUrl: adeccoUrl,
      selectedPostingIsApplicationUrl: true,
      allowSingleExternalApplicationEntry: true,
      job: { company: 'Adecco', title: 'Service Staff (m/w/d)' },
    };

    expect(applicationEntryControls({ url: adeccoUrl, fields: searchFields, buttons: [applyTop, applyBottom] }, adeccoCtx))
      .toEqual([applyTop]);
    // Another employer/host or another label remains unresolved.
    const otherUrl = adeccoUrl.replace('www.adecco.com', 'jobs.example.test');
    expect(applicationEntryControls({ url: otherUrl, fields: searchFields, buttons: [applyTop, applyBottom] }, {
      ...adeccoCtx, applyUrl: otherUrl, postingUrl: otherUrl,
    })).toEqual([]);
  });

  it('binds repeated same-posting application links even when volatile timestamp params differ (#22433)', () => {
    const postingUrl = 'https://jobs.thelivingcircle.ch/jobs/69641046/Synthetic-Role';
    const link1 = {
      text: 'Jetzt bewerben',
      href: 'https://jobs.thelivingcircle.ch/application/649b99bd-e1ac-4d15-9e37-add1ac795c5b/69641046/?version=1&timestamp=1798681269530&locale=de',
      frame: 0,
    };
    const link2 = {
      text: 'Jetzt bewerben',
      href: 'https://jobs.thelivingcircle.ch/application/649b99bd-e1ac-4d15-9e37-add1ac795c5b/69641046/?version=1&timestamp=1798681269535&locale=de',
      frame: 0,
    };
    const baseCtx = {
      applyUrl: postingUrl,
      postingUrl,
      allowSingleExternalApplicationEntry: true,
      job: { company: 'The Living Circle', title: 'Synthetic Role' },
    };

    expect(applicationEntryControls({ url: postingUrl, fields: [], buttons: [], links: [link1, link2] }, baseCtx))
      .toEqual([link1]);
    // Non-volatile param mismatch, different application route, or wrong posting ID stays unresolved.
    expect(applicationEntryControls({
      url: postingUrl,
      fields: [],
      buttons: [],
      links: [link1, { ...link2, href: link2.href.replace('locale=de', 'locale=fr') }],
    }, baseCtx)).toEqual([]);
    expect(applicationEntryControls({
      url: postingUrl,
      fields: [],
      buttons: [],
      links: [link1, { ...link2, href: link2.href.replace('/69641046/', '/99999999/') }],
    }, baseCtx)).toEqual([]);
  });
});
