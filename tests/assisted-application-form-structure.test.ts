import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ snapshot: null as any, onExtract: null as ((snapshot: any, stack: string) => void) | null }));
vi.mock('../scripts/assisted-application/lib/portal/fields.mjs', async importOriginal => ({
  ...await importOriginal<any>(), extractFields: vi.fn(async () => {
    state.onExtract?.(state.snapshot, new Error().stack || '');
    return state.snapshot;
  }), registerPortalChannelType: vi.fn(),
}));
vi.mock('../scripts/assisted-application/lib/portal/plan.mjs', async importOriginal => ({
  ...await importOriginal<any>(), planPage: vi.fn(async () => ({ actions: [], missingRequired: [] })),
}));
vi.mock('../scripts/assisted-application/lib/portal/diagnostics.mjs', async importOriginal => ({
  ...await importOriginal<any>(), startPortalDiagnostics: () => ({ data: {}, currentAttempt: () => 1, installFetchObserver: async () => {},
    beginAttempt: async () => {}, beforeClick: () => {}, afterClick: () => {}, beforeSubmit: async () => {},
    finalClick: () => {}, challengeAfterClick: () => false, afterSubmit: async () => {}, finish: async () => {} }),
}));
import { submitViaPortal } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { planPage } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { formStructureOf, FORM_STRUCTURE_LIMITS } from '../scripts/assisted-application/lib/portal/form-structure.mjs';

// The structure of the page in the run's report: invented employer, role and candidate; nothing here is a real form.
const title = 'Infrastructure Strategy Manager';
const applyUrl = 'https://careers.example/Careers/ApplicationMethods?jobId=42';
const profileUrl = 'https://careers.example/Careers/ApplicationConfirmation?jobId=42';
const reviewUrl = 'https://careers.example/Careers/ApplicationReview?jobId=42';
const receiptUrl = 'https://careers.example/Careers/ApplicationComplete?jobId=42';
const snapshot = (url: string, text: string, buttons: any[], fields: any[] = []) => ({ url, title, heading: title, text: `${title}. ${text}`, fields, buttons, errors: [], captcha: false, passwordVisible: false });
const profile = snapshot(profileUrl, 'Since you have already submitted your personal information, the application process will be simpler.', [{ id: 'navigation', text: 'Apply', href: reviewUrl }]);
const review = snapshot(reviewUrl, 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [{ id: 'commit', text: 'Submit application', disabled: false }]);
const receipt = snapshot(receiptUrl, 'Thank you for your application.', [{ text: 'My profile' }]);
const CANDIDATE = { identity: { name: 'Ada Rossi', firstName: 'Ada', lastName: 'Rossi', email: 'ada.rossi@example.test', phone: '+41 79 000 00 00' }, profile: {} };
const JOB = { company: 'Acme Widgets SA', title };
// A form already filled in: the values typed are in the snapshot, the structure must not carry them.
const filledForm = (url: string) => snapshot(url, 'Application form', [{ id: 'commit', text: 'Submit application', disabled: false }, { id: 'save', text: 'Save draft for Acme Widgets SA', disabled: false }], [
  { id: 'f1', kind: 'text', inputType: 'text', label: 'First name', name: 'first_name', required: true, value: 'Ada', section: 'Personal data', form: 0, frame: 0 },
  { id: 'f2', kind: 'text', inputType: 'email', label: 'Email', name: 'email', required: true, value: 'ada.rossi@example.test', section: 'Personal data', form: 0, frame: 0 },
  { id: 'f3', kind: 'select', label: 'Country', name: 'country', required: true, value: 'CH', search: true, options: [{ label: 'Switzerland', value: 'CH' }, { label: 'Italy', value: 'IT' }], form: 0, frame: 0 },
  { id: 'f4', kind: 'text', inputType: 'text', label: 'Why Acme Widgets SA?', required: false, value: 'Ada Rossi wants this job', form: 0, frame: 0 },
]);

function fixture(initial = profile, source: any = null, finalReview = review, finalClickError: Error | null = null, options: any = {}) {
  state.snapshot = source || initial;
  const buttonTransitions = options.buttonTransitions || {};
  const guard = vi.fn(async () => {
    expect(state.snapshot.url).toBe(options.guardUrl || reviewUrl);
    expect(click).not.toHaveBeenCalled();
  });
  const click = vi.fn(async () => { expect(guard).toHaveBeenCalledTimes(1); state.snapshot = options.receiptSnapshot || receipt; });
  const openClick = vi.fn(async () => { expect(guard).not.toHaveBeenCalled(); state.snapshot = initial; options.onOpenClick?.(); });
  const page: any = {
    url: () => options.pageUrl?.() || state.snapshot.url, title: async () => state.snapshot.title || title, frames: () => [page], mainFrame: () => page,
    goto: vi.fn(async (url: string) => {
      if (url === (options.applyTarget || options.applyUrl) && options.applySnapshot) state.snapshot = options.applySnapshot;
      if (url === options.embeddedApplyUrl && options.applySnapshot) state.snapshot = options.applySnapshot;
      if (url === options.manualUrl && options.manualSnapshot) state.snapshot = options.manualSnapshot;
      if (url === reviewUrl) { expect(guard).not.toHaveBeenCalled(); state.snapshot = finalReview; }
      options.onGoto?.(url);
      return { status: () => 200 };
    }),
    content: async () => options.postingHtml || '',
    evaluate: async (fn: Function) => {
      const source = String(fn);
      if (source.includes('navigator.userAgent')) return 'Chrome';
      if (source.includes("querySelectorAll('h1,")) {
        if (Object.prototype.hasOwnProperty.call(options, 'pageHeadings')) return options.pageHeadings;
        if (options.pageHeading) return [options.pageHeading];
        return state.snapshot.heading ? [state.snapshot.heading] : [];
      }
      if (source.includes("script#__NEXT_DATA__")) return options.embeddedHtml || '';
      return source.includes('document.body') ? state.snapshot.text : false;
    },
    ...(options.agentSnapshot ? { ariaSnapshot: async () => options.agentSnapshot(state.snapshot) } : {}),
    waitForLoadState: async () => {}, waitForTimeout: async (ms: number) => { options.onWait?.(ms); }, screenshot: async () => Buffer.from('fixture'),
    getByRole: () => ({
      count: async () => 0,
      filter: () => ({ first: () => ({ waitFor: async () => { throw new Error('not visible'); } }) }),
    }),
    locator: (selector: string) => {
      const ref = /^aria-ref=(e\d+)$/.exec(selector)?.[1] || '';
      const agentControl = ref ? options.agentControl?.(state.snapshot, ref) : null;
      if (agentControl) {
        return {
          evaluate: async (fn: Function) => fn.name === 'allowAgentApplicationEntryClickInPage' ? true : agentControl.info,
          isEnabled: async () => !agentControl.info.disabled,
          click: async () => {
            const transition = buttonTransitions[agentControl.selector];
            if (transition) return transition();
            return state.snapshot === source ? openClick() : click();
          },
        };
      }
      const controlId = /^\[data-aa-id="([^"]+)"\]$/.exec(selector)?.[1] || '';
      const field = options.accounts && state.snapshot.fields.find((item: any) => item.id === controlId);
      return {
        count: async () => 0,
        first: () => ({
          ...(field ? {
            fill: async (value: string) => { field.value = value; },
            inputValue: async () => field.value || '',
          } : {}),
          // Playwright's Locator.getAttribute is async and resolves null for an absent attribute; the
          // runner reads a link's href and target through it before and after the click.
          getAttribute: async (name: string, _options?: unknown) => {
            const control: any = [...(state.snapshot.links || []), ...(state.snapshot.buttons || [])]
              .find((candidate: any) => candidate.id === controlId);
            const value = control?.[name];
            return typeof value === 'string' ? value : null;
          },
          click: (_options?: unknown) => {
            const transition = buttonTransitions[selector];
            if (transition) return transition();
            return finalClickError && state.snapshot.url === reviewUrl
              ? Promise.reject(finalClickError)
              : state.snapshot === source ? openClick() : click();
          },
          evaluate: async (fn: Function, argument: any) => field
            ? fn({ value: field.value || '' }, argument)
            : { ok: true, contractJson: JSON.stringify(argument) },
        }),
      };
    },
  };
  const browser = { newContext: async () => ({ route: async () => {}, waitForEvent: async () => null, newPage: async () => page, close: async () => {} }), close: async () => {}, version: () => '151' };
  const codex = vi.fn();
  const context = { applyUrl: options.applyUrl || source?.url || applyUrl, postingUrl: options.postingUrl, channelType: options.channelType,
    postingRouteProof: options.postingRouteProof,
    job: options.job || { title }, language: 'en', candidate: options.candidate || { identity: {}, profile: {} }, files: {},
    ...(options.dryRun ? { dryRun: true } : {}),
    codex, launch: async () => browser, onBeforeSubmit: guard,
    ...(options.accounts ? { accounts: options.accounts } : {}),
    onPortalNavigationDiagnostic: options.onPortalNavigationDiagnostic,
    ...(Object.prototype.hasOwnProperty.call(options, 'maxRuntimeMs') ? { maxRuntimeMs: options.maxRuntimeMs } : {}),
    ...(options.portalReplay === true ? {
      portalReplay: true,
      portalReplayFenceInstalled: options.portalReplayFenceInstalled === true,
      portalReplayMetrics: options.portalReplayMetrics,
    } : {}),
  };
  const run = () => submitViaPortal(context);
  const read = () => readPortalRequirements(context);
  return { run, read, guard, click, openClick, page, codex };
}

beforeEach(() => {
  state.onExtract = null;
  vi.clearAllMocks();
  vi.mocked(planPage).mockImplementation(async () => ({ actions: [], missingRequired: [] }));
});


const SECRETS = ['Ada', 'Rossi', 'ada.rossi@example.test', '+41 79', 'Acme', 'Widgets', 'wants this job'];
const leaks = (value: unknown) => SECRETS.filter((secret) => JSON.stringify(value).toLowerCase().includes(secret.toLowerCase()));

describe('the structure of the page in the run report', () => {
  it('a stop keeps the structure of the page it stopped on, without a value even on a form already filled in', async () => {
    const form = filledForm(applyUrl);
    const f = fixture(form, null, review, null, { maxRuntimeMs: 1, candidate: CANDIDATE, job: JOB });
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff' });
    const structure = result.evidence.formStructure;
    expect(structure.fields.map((field: any) => [field.label, field.kind, field.required])).toEqual([
      ['First name', 'text', true], ['Email', 'text', true], ['Country', 'select', true], ['Why <redacted>?', 'text', false],
    ]);
    expect(structure.fields[0].section).toBe('Personal data');
    expect(structure.fields[2]).toMatchObject({ search: true, options: ['Switzerland', 'Italy'] });
    expect(structure.buttons.map((button: any) => button.text)).toEqual(['Submit application', 'Save draft for <redacted>']);
    expect(structure.pageUrl).toBe('https://employer.example/<slug>/<slug>');
    for (const field of structure.fields) expect(field).not.toHaveProperty('value');
    expect(leaks(structure)).toEqual([]);
  });

  it('a dry run keeps it too, from the page it was ready to send', async () => {
    const f = fixture(review, null, review, null, { dryRun: true, candidate: CANDIDATE, job: JOB, guardUrl: reviewUrl });
    state.snapshot = { ...filledForm(reviewUrl), text: review.text };
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'dry_run_ready' });
    expect(result.evidence.formStructure.fields).toHaveLength(4);
    expect(leaks(result.evidence.formStructure)).toEqual([]);
    expect(f.click).not.toHaveBeenCalled();
  });

  it('a run that goes to the candidate for an answer keeps it', async () => {
    vi.mocked(planPage).mockImplementation(async () => ({ actions: [], missingRequired: [{ fieldId: 'f4', question: 'Why us?', why: 'unknown', validation: { kind: 'text' } } as any] }));
    const f = fixture(filledForm(applyUrl), null, review, null, { candidate: CANDIDATE, job: JOB });
    const result = await f.run();
    expect(['submit_needs_candidate', 'submit_handoff']).toContain(result.event.type);
    expect(result.evidence.formStructure.fields).toHaveLength(4);
    expect(leaks(result.evidence.formStructure)).toEqual([]);
  });

  it('a page that still shows the employer after the cleaning is not kept, and only the reason is noted', () => {
    const page = (label: string) => snapshot(applyUrl, 'x', [{ text: 'Submit' }], [{ id: 'f1', kind: 'text', label, required: false }]);
    const job = { company: 'Acme SA', title };
    // Spelled as the cleaning knows it, it is struck out; spelled otherwise, the check finds it in any separator or case.
    expect(formStructureOf(page('Why Acme SA?'), { job })).toHaveProperty('structure');
    for (const label of ['Acme-SA careers', 'ACMESA jobs', 'Äcme S.A. team']) expect(formStructureOf(page(label), { job })).toEqual({ skipped: 'not_anonymous', problems: 1 });
  });

  it('the limits hold: 150 fields, 60 options a field, 60 KB, and an oversize page is not forced in', () => {
    const many = snapshot(applyUrl, 'x', Array.from({ length: 80 }, (_, i) => ({ text: `Button ${i}` })), Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, kind: 'select', label: `Question ${i}`, required: false, options: Array.from({ length: 100 }, (_, j) => ({ label: `Option ${j}`, value: String(j) })) })));
    const kept: any = formStructureOf(many, {});
    expect(kept.structure.fields.length).toBeLessThanOrEqual(FORM_STRUCTURE_LIMITS.maxFields);
    expect(Math.max(...kept.structure.fields.map((field: any) => (field.options || []).length))).toBeLessThanOrEqual(FORM_STRUCTURE_LIMITS.maxOptions);
    expect(kept.structure.buttons.length).toBeLessThanOrEqual(FORM_STRUCTURE_LIMITS.maxButtons);
    expect(Buffer.byteLength(JSON.stringify(kept.structure))).toBeLessThanOrEqual(FORM_STRUCTURE_LIMITS.maxBytes);
    const huge = snapshot(applyUrl, 'x', [], Array.from({ length: 150 }, (_, i) => ({ id: `f${i}`, kind: 'text', label: `Q${i} ${'long caption '.repeat(40)}`, context: 'c '.repeat(95), section: 's '.repeat(95), required: false })));
    expect(formStructureOf(huge, {})).toEqual({ skipped: 'too_large' });
  });

  it('a failure of the anonymizer changes nothing in the run', async () => {
    const f = fixture(filledForm(applyUrl), null, review, null, { maxRuntimeMs: 1, candidate: { get identity() { throw new Error('boom'); } }, job: JOB });
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_needs_candidate' });
    expect(result.evidence.formStructure).toEqual({ skipped: 'error' });
  });
});
