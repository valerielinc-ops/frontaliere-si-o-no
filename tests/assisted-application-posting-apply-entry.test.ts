import { describe, expect, it } from 'vitest';
import {
  applicationEntryControlMatchesSelectedPosting,
  applicationEntryControls,
} from '../scripts/assisted-application/lib/portal/portal.mjs';
import { refusal } from '../scripts/assisted-application/lib/portal/agent.mjs';

// Synthetic snapshot of a staffing company's posting page (shaped after the 2026-11-28 STA case): no form field,
// one «Jetzt bewerben!» anchor to `/bewerbung/?job-id=<internal id>` (a route that names neither the posting's URL
// id nor its role), a watch-list anchor and the cookie control (site chrome).
const POSTING = 'https://careers.example.test/stellen/example-role-in-testingen-116104/';
const APPLY = 'https://careers.example.test/bewerbung/?job-id=12345-EX';
const context = {
  applyUrl: POSTING, postingUrl: POSTING, sourceProtocol: null, postingRouteProof: null,
  job: { company: 'Example Staffing AG', title: 'Example Role' },
  // The posting binding already matched this page (postingMatch: match).
  allowSingleExternalApplicationEntry: true,
};
const applyButton = (over: Record<string, unknown> = {}) => ({ id: 'e1', text: 'Jetzt bewerben!', label: 'Jetzt bewerben!', href: APPLY, frame: 0, ...over });
const snapshot = (over: Record<string, unknown> = {}) => ({
  url: POSTING, fields: [], links: [], dialogs: [],
  buttons: [applyButton(), { id: 'e2', text: 'Auf Merkliste', href: '#', frame: 0 }, { id: 'e3', text: 'Zustimmung verwalten', chrome: true }],
  ...over,
});
const entryInfo = { button: true, name: 'Jetzt bewerben!', leaves: true, inForm: false, submits: false, href: APPLY };

describe('a fieldless, bound posting page: its sole application link is the entry, not the final send', () => {
  it('resolves the link as the posting entry and binds the agent control to it', () => {
    const snap = snapshot();
    const entries = applicationEntryControls(snap as any, context as any);
    expect(entries).toHaveLength(1);
    expect(applicationEntryControlMatchesSelectedPosting({ name: 'Jetzt bewerben!', href: APPLY } as any, entries, snap as any, context as any)).toBe(true);
  });

  it('lets the agent open it once the entry is proved, and keeps it reserved when it is not', () => {
    expect(refusal({ action: 'click' } as any, entryInfo as any, { navigationEnabled: true, allowApplicationEntry: true })).toBe('');
    expect(refusal({ action: 'click' } as any, entryInfo as any, { navigationEnabled: true, allowApplicationEntry: false })).toBe('final_submit_reserved');
  });

  it.each([
    ['Apply', 'Apply now'],
    ['Postuler', 'Postuler maintenant'],
    ['Candidarsi', 'Candidati ora'],
  ])('reads the control by its name in other languages (%s)', (_name, label) => {
    const snap = snapshot({ buttons: [applyButton({ text: label, label })] });
    expect(applicationEntryControls(snap as any, context as any)).toHaveLength(1);
  });

  it('repeated links to the same route (above and below the text) are one entry', () => {
    const snap = snapshot({ buttons: [applyButton(), applyButton({ id: 'e9' })] });
    expect(applicationEntryControls(snap as any, context as any)).toHaveLength(1);
  });

  it('takes a short route of the site itself, with or without a query string', () => {
    for (const href of ['https://careers.example.test/bewerbung/', 'https://careers.example.test/apply', 'https://careers.example.test/de/bewerbung/', 'https://careers.example.test/bewerbung/?job-id=12345-EX', 'https://careers.example.test/bewerbung/?job-id=123']) {
      expect(applicationEntryControls(snapshot({ buttons: [applyButton({ href })] }) as any, context as any)).toHaveLength(1);
    }
  });

  describe('stays unresolved', () => {
    it('when the page has a form field (a filled form is no entry page)', () => {
      const snap = snapshot({ fields: [{ id: 'f1', label: 'E-Mail', inputType: 'email', frame: 0 }] });
      expect(applicationEntryControls(snap as any, context as any)).toHaveLength(0);
    });

    it('when the posting binding did not match this page', () => {
      expect(applicationEntryControls(snapshot() as any, { ...context, allowSingleExternalApplicationEntry: false } as any)).toHaveLength(0);
    });

    it('when the page is not the posting itself', () => {
      const snap = snapshot({ url: 'https://careers.example.test/stellen/' });
      expect(applicationEntryControls(snap as any, context as any)).toHaveLength(0);
    });

    it('when two different routes both ask to apply', () => {
      const snap = snapshot({ buttons: [applyButton(), applyButton({ id: 'e8', text: 'Bewerben', label: 'Bewerben', href: 'https://careers.example.test/bewerbung/?job-id=999-EX' })] });
      expect(applicationEntryControls(snap as any, context as any)).toHaveLength(0);
    });

    it('when another application control (a script button) competes with the link', () => {
      const snap = snapshot({ buttons: [applyButton(), { id: 'e7', text: 'Jetzt bewerben', label: 'Jetzt bewerben', frame: 0 }] });
      expect(applicationEntryControls(snap as any, context as any)).toHaveLength(0);
    });

    it('when a dialog is open over the page, or a route proof disagrees', () => {
      expect(applicationEntryControls(snapshot({ dialogs: [{ dialog: true, dialogId: 'd1' }] }) as any, context as any)).toHaveLength(0);
      expect(applicationEntryControls(snapshot() as any, { ...context, postingRouteProof: { via: 'other' } } as any)).toHaveLength(0);
    });

    it('when the link is a final-send label', () => {
      const snap = snapshot({ buttons: [applyButton({ text: 'Bewerbung absenden', label: 'Bewerbung absenden' })] });
      expect(applicationEntryControls(snap as any, context as any)).toHaveLength(0);
    });

    it('when the route belongs to another host, or names a vacancy in its path', () => {
      for (const href of [
        'https://ats.example.test/apply/start',
        'https://careers.example.test/vacancies/2780/application/new',
        'https://careers.example.test/fr/jobs/apply/OtherPostingId',
        'https://careers.example.test/apply/job-b/',
        'https://careers.example.test/de/bewerbung/job-b',
      ]) {
        expect(applicationEntryControls(snapshot({ buttons: [applyButton({ href })] }) as any, context as any)).toHaveLength(0);
      }
    });

    it('when the only apply link goes to another vacancy\'s opaque slug (/apply/job-b/ from /stellen/job-a/)', () => {
      const posting = 'https://careers.example.test/stellen/job-a/';
      const snap = snapshot({ url: posting, buttons: [applyButton({ href: 'https://careers.example.test/apply/job-b/' })] });
      expect(applicationEntryControls(snap as any, { ...context, applyUrl: posting, postingUrl: posting } as any)).toEqual([]);
    });

    it('when the target is not https', () => {
      const snap = snapshot({ buttons: [applyButton({ href: 'http://careers.example.test/bewerbung/?job-id=1' })] });
      expect(applicationEntryControls(snap as any, context as any)).toHaveLength(0);
    });
  });

  describe('the real final send is untouched', () => {
    const filledForm = { button: true, name: 'Bewerbung absenden', leaves: false, inForm: true, submits: true };

    it('a filled form and «Bewerbung absenden» stay reserved even when entries are allowed', () => {
      expect(refusal({ action: 'click' } as any, filledForm as any, { navigationEnabled: true, allowApplicationEntry: true })).toBe('final_submit_reserved');
    });

    it('so do «Submit application» and «Jetzt bewerben» inside a form', () => {
      expect(refusal({ action: 'click' } as any, { ...filledForm, name: 'Submit application' } as any, { navigationEnabled: true, allowApplicationEntry: true })).toBe('final_submit_reserved');
      expect(refusal({ action: 'click' } as any, { ...entryInfo, inForm: true, leaves: false, submits: true } as any, { navigationEnabled: true, allowApplicationEntry: true })).toBe('final_submit_reserved');
    });
  });

  describe('employer-hosted selected posting detail route with unowned search bar and repeated script CTA', () => {
    const employerDetail = 'https://www.example-staffing.example/de-ch/jobsuche/operaia-o-assemblaggio-manuale-ticino/11111111-2222-4333-8444-555555555555';
    const matchingContext = {
      applyUrl: employerDetail,
      postingUrl: employerDetail,
      sourceProtocol: null,
      postingRouteProof: null,
      job: { company: 'Example Staffing', title: "Operaio a addetto a all'assemblaggio manuale" },
      allowSingleExternalApplicationEntry: true,
      selectedPostingIsApplicationUrl: true,
      postingEntry: true,
      postingMatch: 'match',
    };
    const searchFields = [
      { id: 's1', name: 'jobsearch-title', label: 'Jobs suchen', placeholder: 'Jobs suchen', formId: '', chrome: false, disabled: false },
      { id: 's2', name: '', label: 'Standort', placeholder: 'Stadt, Kanton oder PLZ', formId: '', chrome: false, disabled: false },
    ];
    const topButton = {
      id: 'cta1',
      text: 'AUF DEN JOB BEWERBEN',
      label: 'AUF DEN JOB BEWERBEN',
      href: '',
      formId: '',
      frame: 0,
      vacancyContext: 'Operaia/o assemblaggio manuale Technik und Fertigung Locarno Vollzeit AUF DEN JOB BEWERBEN',
    };
    const bottomButton = { ...topButton, id: 'cta2' };

    it('resolves the sole repeated script CTA when the employer card omits repeating the brand name and matches the URL slug role', () => {
      const snap = { url: employerDetail, fields: searchFields, buttons: [topButton, bottomButton], links: [], dialogs: [] };
      const entries = applicationEntryControls(snap as any, matchingContext as any);
      expect(entries).toEqual([topButton]);
      expect(applicationEntryControlMatchesSelectedPosting({ name: 'AUF DEN JOB BEWERBEN', href: '' } as any, entries, snap as any, matchingContext as any)).toBe(true);
    });

    it('keeps another job card or another employer unresolved even on the selected posting URL', () => {
      const otherJobCard = {
        ...topButton,
        vacancyContext: 'Magazziniere Logistik Basel Vollzeit AUF DEN JOB BEWERBEN',
      };
      const otherEmployerCard = {
        ...topButton,
        vacancyContext: 'Operaia/o assemblaggio manuale — Andere Firma AG AUF DEN JOB BEWERBEN',
      };
      expect(applicationEntryControls({ url: employerDetail, fields: searchFields, buttons: [otherJobCard], links: [], dialogs: [] } as any, matchingContext as any)).toEqual([]);
      expect(applicationEntryControls({ url: employerDetail, fields: searchFields, buttons: [otherEmployerCard], links: [], dialogs: [] } as any, matchingContext as any)).toEqual([]);

      const acmeBaselUrl = 'https://jobs.acme.example/jobs/data-analyst-basel';
      const acmeContext = {
        applyUrl: acmeBaselUrl,
        postingUrl: acmeBaselUrl,
        sourceProtocol: null,
        postingRouteProof: null,
        job: { company: 'Acme', title: 'Data Analyst Basel' },
        allowSingleExternalApplicationEntry: true,
        selectedPostingIsApplicationUrl: true,
        postingMatch: 'match',
      };
      const zurichCard = {
        id: 'cta-zrh',
        text: 'Apply now',
        label: 'Apply now',
        href: '',
        formId: '',
        frame: 0,
        vacancyContext: 'Data Analyst Zürich Apply now',
      };
      expect(applicationEntryControls({ url: acmeBaselUrl, fields: searchFields, buttons: [zurichCard], links: [], dialogs: [] } as any, acmeContext as any)).toEqual([]);
    });
  });

  describe('Recruitee single-offer detail route with repeated script Apply CTAs', () => {
    const offerUrl = 'https://jobs.example-bank.test/o/customer-advisor-100-team-lugano-ref-1159';
    const baseContext = {
      applyUrl: offerUrl,
      postingUrl: offerUrl,
      sourceProtocol: null,
      postingRouteProof: null,
      job: { company: 'Example Bank AG', title: 'Customer Advisor' },
      allowSingleExternalApplicationEntry: true,
      selectedPostingIsApplicationUrl: true,
      postingMatch: 'match',
    };
    const triggerApply = {
      id: 'b3',
      domId: 'radix-trigger-offer-application-form',
      text: 'Apply',
      label: '',
      href: '',
      formId: '',
      frame: 0,
      section: '',
      context: 'Apply · Tab · My information · Full name * · Email address *',
    };
    const requirementsApply = {
      id: 'b4',
      domId: '',
      text: 'Apply',
      label: '',
      href: '',
      formId: '',
      frame: 0,
      section: 'Job requirements',
      context: 'Job details · Job requirements',
    };

    it('resolves repeated script-only Apply triggers when neither repeats the role in tab chrome', () => {
      const snap = { url: offerUrl, fields: [], buttons: [triggerApply, requirementsApply], links: [], dialogs: [] };
      const entries = applicationEntryControls(snap as any, baseContext as any);
      expect(entries).toEqual([triggerApply]);
      expect(applicationEntryControlMatchesSelectedPosting({ name: 'Apply', href: '' } as any, entries, snap as any, baseContext as any)).toBe(true);
    });

    it('still rejects a conflicting card or another employer on an /o/<slug> route', () => {
      const otherJob = { ...requirementsApply, vacancyContext: 'Payroll Specialist · Apply' };
      const otherEmployer = { ...requirementsApply, section: 'Other Bank AG' };
      expect(applicationEntryControls({ url: offerUrl, fields: [], buttons: [otherJob], links: [], dialogs: [] } as any, baseContext as any)).toEqual([]);
      expect(applicationEntryControls({ url: offerUrl, fields: [], buttons: [otherEmployer], links: [], dialogs: [] } as any, baseContext as any)).toEqual([]);
    });
  });
});
