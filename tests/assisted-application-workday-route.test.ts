import { describe, expect, it } from 'vitest';
import {
  isWorkdayApplicationRouteBound,
  isWorkdayJobRouteBound,
  isWorkdayTenantAccountRoute,
  sameWorkdayJobRoute,
  workdayBareLocaleFallbackUrl,
  workdayCompletedApplicationRoute,
  workdayJobRoute,
  workdayManualApplicationUrl,
} from '../scripts/assisted-application/lib/portal/workday-route.mjs';

const applyUrl = 'https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/job/Mendrisio%2C-Outlet/Consultant_R-12345-1/apply/applyManually';

function workdaySnapshot(url: string, fields: any[], buttons: any[]) {
  return {
    url,
    pageMarker: '',
    fields,
    buttons,
    links: [],
    dialogs: [],
    captcha: false,
    passwordVisible: false,
    errors: [],
    text: '',
  };
}

function dynamicWorkdayPage(initialSnapshot: any, onClick: (id: string, snapshot: any) => void = () => {}) {
  let currentSnapshot = initialSnapshot;
  const clicks: string[] = [];
  const frame = {
    evaluate: async (fn: Function) => fn.name === 'extractFieldsInPage' ? currentSnapshot : false,
    locator: (selector: string) => {
      const match = /data-aa-id="([^"]+)"/.exec(selector);
      const id = match?.[1] || '';
      let locator: any;
      locator = {
        first: () => locator,
        count: async () => 0,
        allInnerTexts: async () => [],
        click: async () => {
          clicks.push(id);
          onClick(id, currentSnapshot);
        },
        fill: async (value: string) => {
          const field = currentSnapshot.fields.find((item: any) => item.id === id);
          if (field) field.value = value;
        },
        inputValue: async () => currentSnapshot.fields.find((item: any) => item.id === id)?.value || '',
      };
      return locator;
    },
  };
  const page = {
    url: () => initialSnapshot.url,
    frames: () => [frame],
    waitForTimeout: async () => {},
  };
  return { page, clicks, getSnapshot: () => currentSnapshot };
}

describe('Workday tenant account routes', () => {
  it.each(['login', 'createAccount', 'forgotPassword', 'passwordreset', 'resetPassword', 'verifyEmail', 'activate'])(
    'recognizes the same-site account route %s', (route) => {
      expect(isWorkdayTenantAccountRoute(`https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/${route}`, applyUrl)).toBe(true);
    },
  );

  it('uses the same site parser when the account route omits the locale segment', () => {
    expect(isWorkdayTenantAccountRoute('https://acme.wd3.myworkdayjobs.com/AcmeCareers/login', applyUrl)).toBe(true);
  });

  it.each([
    'https://acme.wd3.myworkdayjobs.com/fr-FR/OtherSite/login',
    'https://other.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/login',
    'https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/introduceYourself',
    'https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/job/Other-Location/Consultant_R-54321-2',
    'https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/account/login',
  ])('rejects an unrelated route: %s', (pageUrl) => {
    expect(isWorkdayTenantAccountRoute(pageUrl, applyUrl)).toBe(false);
    expect(isWorkdayJobRouteBound(pageUrl, applyUrl)).toBe(false);
  });

  it('requires HTTPS and rejects credentials or fragments', () => {
    expect(isWorkdayTenantAccountRoute('http://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/login', applyUrl)).toBe(false);
    expect(isWorkdayTenantAccountRoute('https://user:pass@acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/login', applyUrl)).toBe(false);
    expect(isWorkdayTenantAccountRoute('https://acme.wd3.myworkdayjobs.com/fr-FR/AcmeCareers/login#account', applyUrl)).toBe(false);
  });

  it('builds one canonical manual-apply URL tied to the selected requisition', () => {
    expect(workdayManualApplicationUrl(applyUrl)).toBe(applyUrl);
    expect(workdayManualApplicationUrl(applyUrl.replace('/apply/applyManually', '')))
      .toBe(applyUrl);
    expect(isWorkdayApplicationRouteBound(workdayManualApplicationUrl(applyUrl), applyUrl)).toBe(true);
  });

  it.each([
    'https://acme.wd3.myworkdayjobs.com/en-US/AcmeCareers/job/Lugano/Verkaufsberater_R15163',
    'https://acme.wd3.myworkdayjobs.com/en-US/AcmeCareers/job/Lugano/Store-Assistant_JR01234-1',
    'https://roche.wd3.myworkdayjobs.com/en-US/roche-ext/job/Basel/Technical-Product-Owner_202606-116471-2',
    'https://wd3.myworkdaysite.com/recruiting/hamilton/hamilton_jobs/job/Bonaduz/CSV-Requirements-Engineer-80---100----w-m-d-_JR-6026-1',
  ])('recognizes Workday requisition-id variants: %s', (postingUrl) => {
    expect(workdayJobRoute(postingUrl)).not.toBeNull();
    expect(isWorkdayJobRouteBound(postingUrl + '/apply', postingUrl)).toBe(true);
  });

  it.each([
    'https://roche.wd3.myworkdayjobs.com/en-US/roche-ext/details/Spcialiste-Biostatistiques---Data-Science-Mdical',
    'https://roche.wd3.myworkdayjobs.com/en-US/roche-ext/details/Technical-Product-Owner--Sites--SHE---Sustainability_202606-116471-2',
  ])('recognizes the Workday details posting route: %s', (detailsUrl) => {
    const route = workdayJobRoute(detailsUrl);
    expect(route).toMatchObject({ location: [], suffix: '' });
    expect(isWorkdayJobRouteBound(`${detailsUrl}/apply/applyManually`, detailsUrl)).toBe(true);
    expect(workdayManualApplicationUrl(detailsUrl)).toBe(`${detailsUrl}/apply/applyManually`);
  });

  it('binds a Workday details route to the same requisition job route', () => {
    const jobRoute = 'https://roche.wd3.myworkdayjobs.com/en-US/roche-ext/job/Basel/Technical-Product-Owner_202606-116471-2';
    const detailsRoute = 'https://roche.wd3.myworkdayjobs.com/en-US/roche-ext/details/Technical-Product-Owner_202606-116471-2';
    expect(sameWorkdayJobRoute(workdayJobRoute(jobRoute), workdayJobRoute(detailsRoute))).toBe(true);
  });

  it('strips a bare two-letter Workday locale segment as fallback', () => {
    expect(workdayBareLocaleFallbackUrl(
      'https://roche.wd3.myworkdayjobs.com/en/roche-ext/job/Rotkreuz/Associate-Business-Product-Owner_202611-128370-1',
    )).toBe('https://roche.wd3.myworkdayjobs.com/roche-ext/job/Rotkreuz/Associate-Business-Product-Owner_202611-128370-1');
    expect(workdayBareLocaleFallbackUrl(applyUrl)).toBe('');
  });

  it('recognizes Continue Application on a bound Workday requisition route', async () => {
    const { applicationEntryControls } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const url = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Sion/Conseiller-de-Vente--h-f-_R2420';
    const cont = { text: 'Continue Application', frame: 0 };
    expect(applicationEntryControls({
      url,
      fields: [],
      buttons: [cont, { text: 'Candidate Home', frame: 0 }],
    }, { applyUrl: url, postingUrl: url, allowSingleExternalApplicationEntry: true })).toEqual([cont]);
    expect(applicationEntryControls({
      url: 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Other/Role_R9999',
      fields: [],
      buttons: [cont],
    }, { applyUrl: url, postingUrl: url, allowSingleExternalApplicationEntry: true })).toEqual([]);
  });

  it('maps Workday From* and To* profile date fields to start and end', async () => {
    const { profileEntryAnswer } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const entry = { role: 'Consultant', employer: 'ACME', start: '2021-03', end: '2024-06' };
    expect(profileEntryAnswer(entry, 'experience', { label: 'From*' })).toEqual({ value: '2021-03', source: 'profile' });
    expect(profileEntryAnswer(entry, 'experience', { label: 'To*' })).toEqual({ value: '2024-06', source: 'profile' });
    expect(profileEntryAnswer(entry, 'education', { label: 'From*' })).toEqual({ value: '2021-03', source: 'profile' });
  });

  it('clears prefilled Workday spinbuttons before writing Month and Year', async () => {
    const { fillWorkdayDate } = await import('../scripts/assisted-application/lib/portal/fill.mjs');
    const state = { Month: '03', Year: '2024' };
    const makeSpin = (key: 'Month' | 'Year') => ({
      count: async () => 1,
      first: () => makeSpin(key),
      evaluate: async () => true,
      fill: async (v: string) => { state[key] = v; },
      press: async () => {},
    });
    const wrapper = {
      locator: (sel: string) => {
        if (sel.includes('Month')) return makeSpin('Month');
        if (sel.includes('Year')) return makeSpin('Year');
        return { count: async () => 2, nth: (i: number) => makeSpin(i === 0 ? 'Month' : 'Year') };
      },
    };
    await fillWorkdayDate(wrapper as any, '05/2024');
    expect(state).toEqual({ Month: '05', Year: '2024' });
  });

  it('fills all three Day/Month/Year spinbuttons in fillWorkdayFullDate and rejects partial dates', async () => {
    const { fillWorkdayFullDate } = await import('../scripts/assisted-application/lib/portal/fill.mjs');
    const state = { Day: '', Month: '', Year: '' };
    const makeSpin = (key: 'Day' | 'Month' | 'Year') => ({
      count: async () => 1,
      first: () => makeSpin(key),
      evaluate: async () => true,
      fill: async (v: string) => { state[key] = v; },
      press: async () => {},
    });
    const wrapper = {
      locator: (sel: string) => {
        if (sel.includes('Day')) return makeSpin('Day');
        if (sel.includes('Month')) return makeSpin('Month');
        if (sel.includes('Year')) return makeSpin('Year');
        return { count: async () => 3, nth: (i: number) => makeSpin(i === 0 ? 'Day' : i === 1 ? 'Month' : 'Year') };
      },
    };
    await expect(fillWorkdayFullDate(wrapper as any, '2005')).rejects.toThrow('date_unreadable');
    await fillWorkdayFullDate(wrapper as any, '1990-05-12');
    expect(state).toEqual({ Day: '12', Month: '05', Year: '1990' });
  });

  it('skips Add Another in fillProfileSections when inline Workday rows already exist', async () => {
    const { fillProfileSections } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const clicks: string[] = [];
    const page = {
      url: () => 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Biel/Role_R3537/apply/applyManually',
      frames: () => [{
        locator: () => ({ first: () => ({ click: async () => { clicks.push('clicked'); } }) }),
      }],
    };
    const snapshot = {
      url: page.url(),
      fields: [
        { id: 'jt-1', label: 'Job Title*', section: 'Work Experience', context: 'Work Experience 1', kind: 'text', required: true },
        { id: 'co-1', label: 'Company*', section: 'Work Experience', context: 'Work Experience 1', kind: 'text', required: true },
      ],
      buttons: [
        { id: 'del-1', text: 'Delete', section: 'Work Experience', frame: 0 },
        { id: 'add-another', text: 'Add Another', section: 'Work Experience', frame: 0 },
      ],
    };
    const candidate = {
      profile: {
        experience: [{ role: 'Sales', employer: 'ACME', start: '2022-01', end: '2024-01' }],
        education: [],
      },
    };
    const done = new Set<string>();
    const result = await fillProfileSections(page as any, snapshot as any, { candidate, done });
    expect(clicks).toEqual([]);
    expect(result.counts).toEqual([]);
    expect(result.handoff).toBe('profile_section_row_fill_failed');
    expect(done).toEqual(new Set());
  });

  it('blocks Work Experience Job Title*, Company*, From*, To* from candidate prompts when CV profile has experience', async () => {
    const { profileSectionQuestionsOwnedByCv } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const candidate = {
      profile: {
        experience: [{ role: 'Sales', employer: 'ACME', start: '2022-01', end: '2024-01' }],
        education: [],
      },
    };
    expect(profileSectionQuestionsOwnedByCv(candidate, [
      { applicationQuestion: 'Job Title*', section: 'Work Experience', context: 'Work Experience 8 · Job Title*' },
      { applicationQuestion: 'Company*', section: 'Work Experience', context: 'Work Experience 8 · Company*' },
      { applicationQuestion: 'From*', context: 'From*', addressContext: { owners: ['From*', 'Work Experience 1', 'Work Experience'] } },
      { applicationQuestion: 'To*', context: 'To*', addressContext: { owners: ['To*', 'Work Experience 1', 'Work Experience'] } },
    ])).toBe(true);
    expect(profileSectionQuestionsOwnedByCv(candidate, [
      { applicationQuestion: 'Why do you want to join Rituals?', section: 'Application Questions' },
    ])).toBe(false);
    expect(profileSectionQuestionsOwnedByCv({
      profile: { experience: [{ role: 'x' }], education: [] },
    }, [
      { applicationQuestion: 'School*', context: 'Work Experience and Education' },
    ])).toBe(false);
  });

  it('returns profile_section_row_fill_failed without marking done when inline row fill fails', async () => {
    const { fillProfileSections } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const done = new Set<string>();
    const page = {
      url: () => 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Sion/Role_R2420/apply/applyManually',
      frames: () => [{
        locator: () => ({ first: () => ({ count: async () => 0 }) }),
      }],
    };
    const snapshot = {
      url: page.url(),
      fields: [
        { id: 'jt-1', label: 'Job Title*', section: 'Work Experience 1', kind: 'text', required: true, value: '' },
      ],
      buttons: [
        { id: 'del-1', text: 'Delete', section: 'Work Experience', frame: 0 },
        { id: 'add-another', text: 'Add Another', section: 'Work Experience', frame: 0 },
      ],
    };
    const candidate = {
      profile: {
        experience: [{ role: 'Sales', employer: 'ACME', start: '2022-01', end: '2024-01' }],
        education: [],
      },
    };
    const result = await fillProfileSections(page as any, snapshot as any, { candidate, done });
    expect(result.handoff).toBe('profile_section_row_fill_failed');
    expect(done.has(`${page.url()}|experience`)).toBe(false);
  });

  it('returns profile_section_row_fill_failed without marking done when an extra inline row cannot be deleted', async () => {
    const { fillProfileSections } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const done = new Set<string>();
    const page = {
      url: () => 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Sion/Role_R2420/apply/applyManually',
      frames: () => [{
        locator: () => ({ first: () => ({ click: async () => { throw new Error('delete_failed'); } }) }),
      }],
    };
    const snapshot = {
      url: page.url(),
      fields: [
        { id: 'jt-1', label: 'Job Title*', section: 'Work Experience 1', kind: 'text', required: true, value: 'Sales' },
        { id: 'jt-2', label: 'Job Title*', section: 'Work Experience 2', kind: 'text', required: true, value: '' },
      ],
      buttons: [
        { id: 'del-1', text: 'Delete', section: 'Work Experience', frame: 0 },
        { id: 'del-2', text: 'Delete', section: 'Work Experience', frame: 0 },
        { id: 'add-another', text: 'Add Another', section: 'Work Experience', frame: 0 },
      ],
    };
    const candidate = {
      profile: {
        experience: [{ role: 'Sales', employer: 'ACME', start: '2022-01', end: '2024-01' }],
        education: [],
      },
    };
    const result = await fillProfileSections(page as any, snapshot as any, { candidate, done });
    expect(result.handoff).toBe('profile_section_row_fill_failed');
    expect(done.has(`${page.url()}|experience`)).toBe(false);
  });

  it('creates and fills missing inline rows before marking the Workday section done', async () => {
    const { fillProfileSections } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const url = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Sion/Role_R2420/apply/applyManually';
    const snapshot = workdaySnapshot(url, [
      { id: 'jt-1', label: 'Job Title*', section: 'Work Experience 1', context: 'Work Experience 1', kind: 'text', required: true, value: 'Sales' },
    ], [
      { id: 'add-another', text: 'Add Another', section: 'Work Experience', frame: 0 },
    ]);
    const mock = dynamicWorkdayPage(snapshot, (id, current) => {
      if (id !== 'add-another') return;
      current.fields.push({
        id: 'jt-2',
        label: 'Job Title*',
        section: 'Work Experience 2',
        context: 'Work Experience 2',
        kind: 'text',
        required: true,
        value: '',
      });
    });
    const candidate = {
      profile: {
        experience: [
          { role: 'Sales', employer: 'ACME', start: '2022-01', end: '2024-01' },
          { role: 'Consultant', employer: 'Globex', start: '2020-01', end: '2021-01' },
        ],
        education: [],
      },
    };
    const done = new Set<string>();
    const result = await fillProfileSections(mock.page as any, snapshot as any, { candidate, done });
    expect(mock.clicks).toEqual(['add-another']);
    expect(mock.getSnapshot().fields.find((field: any) => field.id === 'jt-2')?.value).toBe('Consultant');
    expect(result.handoff).toBeUndefined();
    expect(done.has(`${url}|experience`)).toBe(true);
  });

  it('hands off when an extra empty inline row has no delete control', async () => {
    const { fillProfileSections } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const url = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Sion/Role_R2420/apply/applyManually';
    const snapshot = workdaySnapshot(url, [
      { id: 'jt-1', label: 'Job Title*', section: 'Work Experience 1', context: 'Work Experience 1', kind: 'text', required: true, value: 'Sales' },
      { id: 'jt-2', label: 'Job Title*', section: 'Work Experience 2', context: 'Work Experience 2', kind: 'text', required: true, value: '' },
    ], [
      { id: 'add-another', text: 'Add Another', section: 'Work Experience', frame: 0 },
    ]);
    const mock = dynamicWorkdayPage(snapshot);
    const candidate = {
      profile: {
        experience: [{ role: 'Sales', employer: 'ACME', start: '2022-01', end: '2024-01' }],
        education: [],
      },
    };
    const done = new Set<string>();
    const result = await fillProfileSections(mock.page as any, snapshot as any, { candidate, done });
    expect(result.handoff).toBe('profile_section_row_fill_failed');
    expect(mock.clicks).toEqual([]);
    expect(done.has(`${url}|experience`)).toBe(false);
  });

  it('hands off when a successful delete click leaves the empty extra row in the refreshed snapshot', async () => {
    const { fillProfileSections } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const url = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Sion/Role_R2420/apply/applyManually';
    const snapshot = workdaySnapshot(url, [
      { id: 'jt-1', label: 'Job Title*', section: 'Work Experience 1', context: 'Work Experience 1', kind: 'text', required: true, value: 'Sales' },
      { id: 'jt-2', label: 'Job Title*', section: 'Work Experience 2', context: 'Work Experience 2', kind: 'text', required: true, value: '' },
    ], [
      { id: 'del-1', text: 'Delete', section: 'Work Experience', frame: 0 },
      { id: 'del-2', text: 'Delete', section: 'Work Experience', frame: 0 },
      { id: 'add-another', text: 'Add Another', section: 'Work Experience', frame: 0 },
    ]);
    const mock = dynamicWorkdayPage(snapshot);
    const candidate = {
      profile: {
        experience: [{ role: 'Sales', employer: 'ACME', start: '2022-01', end: '2024-01' }],
        education: [],
      },
    };
    const done = new Set<string>();
    const result = await fillProfileSections(mock.page as any, snapshot as any, { candidate, done });
    expect(result.handoff).toBe('profile_section_row_fill_failed');
    expect(mock.clicks).toContain('del-2');
    expect(done.has(`${url}|experience`)).toBe(false);
  });

  it('recognizes Essential Only and Workday technical-essential cookie banners', async () => {
    const { COOKIE_REJECT_RE, dismissCookieBanner } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    expect(COOKIE_REJECT_RE.test('Essential Only')).toBe(true);
    expect(COOKIE_REJECT_RE.test('Only essential cookies')).toBe(true);
    expect(COOKIE_REJECT_RE.test('Essential')).toBe(false);
    expect(COOKIE_REJECT_RE.test('Necessary')).toBe(false);
    expect(COOKIE_REJECT_RE.test('Rifiuta')).toBe(true);

    const clicks: string[] = [];
    let dismissed = false;
    const bannerText = 'This site uses only technical essential cookies. More information is available in our Cookie Policy';
    const frame = {
      url: () => 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR100/apply',
      evaluate: async (fn: Function) => {
        if (fn.name === 'extractFieldsInPage') {
          return {
            url: 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR100/apply',
            fields: [],
            buttons: dismissed
              ? [{ id: 'manual', text: 'Compila manualmente', frame: 0 }]
              : [
                { id: 'reject', text: 'Rifiuta', frame: 0 },
                { id: 'accept', text: 'Accetta cookie', frame: 0 },
                { id: 'manual', text: 'Compila manualmente', frame: 0 },
              ],
            links: [],
            dialogs: [],
            errors: [],
            captcha: false,
            passwordVisible: false,
            text: dismissed ? '' : bannerText,
          };
        }
        if (String(fn).includes('document.body?.innerText')) return dismissed ? '' : bannerText;
        return !dismissed;
      },
      locator: (selector: string) => ({
        first: () => ({
          waitFor: async () => {},
          click: async () => {
            clicks.push(selector);
            if (selector.includes('reject')) dismissed = true;
          },
        }),
      }),
    };
    const page = {
      url: () => 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Role_JR100/apply',
      frames: () => [frame],
      mainFrame: () => frame,
      waitForTimeout: async () => {},
    };
    const res = await dismissCookieBanner(page as any, {
      url: page.url(),
      fields: [],
      buttons: [
        { id: 'reject', text: 'Rifiuta', frame: 0 },
        { id: 'accept', text: 'Accetta cookie', frame: 0 },
        { id: 'manual', text: 'Compila manualmente', frame: 0 },
      ],
      links: [],
      dialogs: [],
      text: bannerText,
    });
    expect(res.status).toBe('dismissed');
    expect(clicks).toEqual(['[data-aa-id="reject"]']);
  });

  it('promotes cross-origin career-site Apply Now -> Workday /apply -> Compila manualmente to applyManually without parking on application_stage_unknown', async () => {
    const { submitViaPortal } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    const careerUrl = 'https://careers.example-brand.test/en/jobs/jr134420/engraver/';
    const wdApplyUrl = 'https://tenant.wd3.myworkdayjobs.com/it-IT/tenant/job/City/Engraver_JR134420/apply';
    const wdManualUrl = `${wdApplyUrl}/applyManually`;
    const clicks: string[] = [];
    let currentUrl = careerUrl;
    let cookieDismissed = false;

    const currentSnapshot = () => {
      if (currentUrl === careerUrl) {
        return {
          url: careerUrl,
          title: 'Engraver - Example Brand',
          heading: 'Engraver',
          text: 'Engraver Craftsmanship Apply Now',
          fields: [],
          buttons: [],
          links: [{ id: 'apply-now', text: 'Apply Now', href: wdApplyUrl, frame: 0 }],
          dialogs: [],
          errors: [],
          captcha: false,
          passwordVisible: false,
        };
      }
      if (currentUrl === wdApplyUrl) {
        return {
          url: wdApplyUrl,
          title: 'Workday',
          heading: 'Engraver',
          text: cookieDismissed
            ? 'Avvia la tua candidatura Compila manualmente'
            : 'This site uses only technical essential cookies. Rifiuta Accetta cookie Compila manualmente',
          fields: [],
          buttons: [
            ...(cookieDismissed ? [] : [
              { id: 'wd-reject', text: 'Rifiuta', frame: 0 },
              { id: 'wd-accept', text: 'Accetta cookie', frame: 0 },
            ]),
            { id: 'wd-manual', text: 'Compila manualmente', frame: 0 },
            { id: 'wd-last', text: 'Utilizza i dati della mia ultima candidatura', frame: 0 },
          ],
          links: [],
          dialogs: [],
          errors: [],
          captcha: false,
          passwordVisible: false,
        };
      }
      return {
        url: wdManualUrl,
        title: 'Workday',
        heading: 'Crea account',
        text: 'Crea account Indirizzo e-mail Password',
        fields: [
          { id: 'email', kind: 'text', inputType: 'email', label: 'Indirizzo e-mail', required: true, frame: 0, value: '' },
          { id: 'pwd', kind: 'text', inputType: 'password', label: 'Password', required: true, frame: 0, value: '' },
        ],
        buttons: [{ id: 'create-account', text: 'Crea account', frame: 0 }],
        links: [],
        dialogs: [],
        errors: [],
        captcha: false,
        passwordVisible: true,
      };
    };

    const frame: any = {
      url: () => currentUrl,
      evaluate: async (fn: Function) => {
        const snap = currentSnapshot();
        if (fn.name === 'extractFieldsInPage') return snap;
        const src = String(fn);
        if (src.includes('navigator.userAgent')) return 'Chrome';
        if (src.includes("querySelectorAll('h1,")) return [snap.heading];
        if (src.includes('document.body?.innerText')) return snap.text;
        return currentUrl === wdApplyUrl && !cookieDismissed;
      },
      locator: (selector: string) => ({
        count: async () => 0,
        first: () => ({
          waitFor: async () => {},
          getAttribute: async (name: string) => {
            if (name === 'href' && selector.includes('apply-now')) return wdApplyUrl;
            return null;
          },
          click: async () => {
            clicks.push(selector);
            if (selector.includes('apply-now')) currentUrl = wdApplyUrl;
            else if (selector.includes('wd-reject')) cookieDismissed = true;
            else if (selector.includes('wd-manual')) currentUrl = wdManualUrl;
          },
        }),
      }),
      getByRole: () => ({
        count: async () => 0,
        filter: () => ({ first: () => ({ waitFor: async () => { throw new Error('not visible'); } }) }),
      }),
    };
    const page: any = {
      ...frame,
      title: async () => currentSnapshot().title,
      content: async () => `<html><title>${currentSnapshot().title}</title></html>`,
      frames: () => [frame],
      mainFrame: () => frame,
      goto: vi.fn(async (target: string) => {
        currentUrl = target;
        return { status: () => 200, headers: () => ({}) };
      }),
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      screenshot: async () => Buffer.from('fixture'),
      on: () => {},
      off: () => {},
    };
    const context: any = {
      route: async () => {},
      waitForEvent: async () => null,
      newPage: async () => page,
      close: async () => {},
      pages: () => [page],
      on: () => {},
      off: () => {},
      addInitScript: async () => {},
      cookies: async () => [],
      addCookies: async () => {},
    };
    const browser = { newContext: async () => context, close: async () => {}, version: () => '151' };

    const result = await submitViaPortal({
      applyUrl: careerUrl,
      postingUrl: careerUrl,
      channelType: 'employer_site',
      job: { title: 'Engraver', company: 'Example Brand' },
      language: 'it',
      candidate: { identity: { firstName: 'Alex', lastName: 'Rossi', email: 'runner@example.test' }, profile: {} },
      files: {},
      skipPostingCheck: true,
      maxSteps: 3,
      codex: vi.fn(),
      launch: async () => browser,
    });

    expect(clicks).toContain('[data-aa-id="apply-now"]');
    expect(clicks).toContain('[data-aa-id="wd-reject"]');
    expect(page.goto).toHaveBeenCalledWith(wdManualUrl, expect.any(Object));
    expect(currentUrl).toBe(wdManualUrl);
    expect(result.evidence?.entryClicked).toBe(true);
    expect(result.evidence?.portalContract?.applyUrl).toEqual({
      origin: 'https://tenant.wd3.myworkdayjobs.com',
      path: '/it-IT/tenant/job/City/Engraver_JR134420/apply',
    });
    expect(result.event?.reason).toBe('account');
  });

  it('parses tenant-scoped Workday jobTasks/completed/application confirmation routes', () => {
    expect(workdayCompletedApplicationRoute('https://richemont.wd3.myworkdayjobs.com/it-IT/richemont/jobTasks/completed/application')).toEqual({
      origin: 'https://richemont.wd3.myworkdayjobs.com',
      site: ['richemont'],
    });
    expect(workdayCompletedApplicationRoute('https://richemont.wd3.myworkdayjobs.com/richemont/jobTasks/completed/application/')).toEqual({
      origin: 'https://richemont.wd3.myworkdayjobs.com',
      site: ['richemont'],
    });
    expect(workdayCompletedApplicationRoute('https://richemont.wd3.myworkdayjobs.com/it-IT/richemont/jobTasks/pending')).toBeNull();
  });
});
