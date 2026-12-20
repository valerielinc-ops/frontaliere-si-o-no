import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ snapshot: null as any, onExtract: null as ((snapshot: any, stack: string) => void) | null }));
vi.mock('../scripts/assisted-application/lib/portal/fields.mjs', async importOriginal => ({
  ...await importOriginal<any>(), extractFields: vi.fn(async () => {
    state.onExtract?.(state.snapshot, new Error().stack || '');
    return state.snapshot ? {
      ...state.snapshot,
      buttons: (state.snapshot.buttons || []).map((button: any) => button.formId ? {
        ...button,
        pageUrl: button.pageUrl || state.snapshot.url,
        frameUrl: button.frameUrl || state.snapshot.url,
        documentInstance: button.documentInstance || 'fixture-document-instance',
        controlInstance: button.controlInstance || `fixture-control-${button.id}`,
        formInstance: button.formInstance || `fixture-form-${button.formId}`,
        formAction: button.formAction || state.snapshot.url,
        formActionAttribute: button.formActionAttribute ?? null,
        formMethod: button.formMethod || 'get',
        formMethodAttribute: button.formMethodAttribute ?? null,
        formTarget: button.formTarget || '',
        formTargetAttribute: button.formTargetAttribute ?? null,
        hasSubmitterFormAction: button.hasSubmitterFormAction ?? false,
        submitterFormActionAttribute: button.submitterFormActionAttribute ?? null,
        submitterFormAction: button.submitterFormAction || button.formAction || state.snapshot.url,
        hasSubmitterFormMethod: button.hasSubmitterFormMethod ?? false,
        submitterFormMethodAttribute: button.submitterFormMethodAttribute ?? null,
        submitterFormMethod: button.submitterFormMethod || button.formMethod || 'get',
        hasSubmitterFormTarget: button.hasSubmitterFormTarget ?? false,
        submitterFormTargetAttribute: button.submitterFormTargetAttribute ?? null,
        submitterFormTarget: button.submitterFormTarget || button.formTarget || '',
      } : button),
    } : state.snapshot;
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
import { advancedToFinalReview, embeddedEngelvoelkersApplyUrlFromHtml, postingAddressForPortal, readPortalRequirements, submitViaPortal, verifiedUmantisPostingAddress } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { planPage } from '../scripts/assisted-application/lib/portal/plan.mjs';
import * as filler from '../scripts/assisted-application/lib/portal/fill.mjs';
import { portalProtocolFromHtml } from '../scripts/assisted-application/lib/portal/protocol.mjs';

const title = 'Infrastructure Strategy Manager';
const applyUrl = 'https://careers.example/Careers/ApplicationMethods?jobId=42';
const profileUrl = 'https://careers.example/Careers/ApplicationConfirmation?jobId=42';
const reviewUrl = 'https://careers.example/Careers/ApplicationReview?jobId=42';
const receiptUrl = 'https://careers.example/Careers/ApplicationComplete?jobId=42';
const snapshot = (url: string, text: string, buttons: any[]) => ({ url, title, heading: title, text: `${title}. ${text}`, fields: [], buttons, errors: [], captcha: false, passwordVisible: false });
const profile = snapshot(profileUrl, 'Since you have already submitted your personal information, the application process will be simpler.', [{ id: 'navigation', text: 'Apply', href: reviewUrl }]);
const review = snapshot(reviewUrl, 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [{ id: 'commit', text: 'Apply' }]);
const receipt = snapshot(receiptUrl, 'Thank you for your application.', [{ text: 'My profile' }]);
const umantisPostingUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Description/4';
const umantisApplicationUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Application/New/4';
const umantisApplicantFields = [
  { id: 'first-name', label: 'Nome', kind: 'text', inputType: 'text', required: true, form: 0, frame: 0 },
  { id: 'last-name', label: 'Cognome', kind: 'text', inputType: 'text', required: true, form: 0, frame: 0 },
  { id: 'email', label: 'Indirizzo e-mail/login', kind: 'text', inputType: 'email', required: true, form: 0, frame: 0 },
  { id: 'password', label: 'Password', kind: 'text', inputType: 'password', required: true, form: 0, frame: 0 },
  { id: 'postal-code', label: 'NAP', kind: 'text', inputType: 'text', required: true, form: 0, frame: 0 },
  { id: 'city', label: 'Località', kind: 'text', inputType: 'text', required: true, form: 0, frame: 0 },
  { id: 'cover-letter', label: 'Lettera di presentazione', kind: 'file', inputType: 'file', required: true, form: 0, frame: 0 },
  { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', required: true, form: 0, frame: 0 },
];
const umantisApplicationForm = {
  ...snapshot(umantisApplicationUrl, 'Candidatura. Registrazione candidato', [
    { id: 'umantis-next', text: 'Avanti', disabled: false },
  ]),
  passwordVisible: true,
  fields: umantisApplicantFields,
};

function fixture(initial = profile, source: any = null, finalReview = review, finalClickError: Error | null = null, options: any = {}) {
  state.snapshot = source || initial;
  const buttonTransitions = options.buttonTransitions || {};
  let workdayGuardArgument: any = null;
  let workdayGuardStatus: any = { status: 'missing', dispatchCount: 0 };
  let finalGuardToken = '';
  let finalGuardReceipt: any = { status: 'missing', bindingMatches: false, clickDispatched: false };
  let selectedFrame: any = null;
  const exposedBindings = new Map<string, (source: any, receipt: any) => unknown>();
  const pageEvents = new Map<string, Set<(...args: any[]) => void>>();
  const contextEvents = new Map<string, Set<(...args: any[]) => void>>();
  const addEvent = (events: Map<string, Set<(...args: any[]) => void>>, name: string, listener: (...args: any[]) => void) => {
    const listeners = events.get(name) || new Set();
    listeners.add(listener);
    events.set(name, listeners);
  };
  const removeEvent = (events: Map<string, Set<(...args: any[]) => void>>, name: string, listener: (...args: any[]) => void) => {
    events.get(name)?.delete(listener);
  };
  const emitEvent = (events: Map<string, Set<(...args: any[]) => void>>, name: string) => {
    for (const listener of [...(events.get(name) || [])]) listener();
  };
  let routeHandler: ((route: any) => Promise<void>) | null = null;
  let pageClosed = false;
  const dispatchWorkdayCapture = () => {
    const argument = workdayGuardArgument;
    if (!argument) return { allowed: true, acknowledge: null };
    workdayGuardArgument = null;
    options.beforeWorkdayCapture?.();
    const currentPageUrl = String(page.url() || '');
    const currentFrameUrl = String((selectedFrame || page).url() || '');
    if (currentPageUrl !== argument.expectedPageUrl || currentFrameUrl !== argument.expectedFrameUrl) {
      workdayGuardStatus = { status: 'blocked', reason: 'dispatch_binding_changed', dispatchCount: 0 };
      options.onWorkdayGuardBlocked?.();
      return { allowed: false, acknowledge: null };
    }
    workdayGuardStatus = { status: 'dispatched', dispatchCount: 1 };
    const callback = exposedBindings.get('__frontaliereWorkdayStepDispatchAckV1');
    if (!callback || options.acknowledgeWorkdayDispatch === false) {
      return { allowed: true, acknowledge: async () => false };
    }
    const source = { page, frame: selectedFrame || page };
    const receipt = {
      token: argument.token,
      secret: argument.acknowledgementSecret,
      buttonId: argument.expectedButtonId,
      documentInstance: argument.expectedDocumentInstance,
      controlInstance: argument.expectedControlInstance,
      formId: argument.expectedFormId,
      formInstance: argument.expectedFormInstance,
      dispatchCount: 1,
    };
    return {
      allowed: true,
      acknowledge: async () => {
        const accepted = await callback(source, receipt);
        options.onWorkdayDispatchAcknowledged?.(accepted);
        if (options.replayWorkdayDispatchAcknowledgement === true) {
          options.onWorkdayDuplicateAcknowledgement?.(await callback(source, receipt));
        }
        return accepted === true;
      },
    };
  };
  const guard = vi.fn(async () => {
    expect(state.snapshot.url).toBe(options.guardUrl || reviewUrl);
    expect(click).not.toHaveBeenCalled();
    await options.beforeSubmit?.();
  });
  const click = vi.fn(async () => { expect(guard).toHaveBeenCalledTimes(1); state.snapshot = options.receiptSnapshot || receipt; });
  const openClick = vi.fn(async () => { expect(guard).not.toHaveBeenCalled(); state.snapshot = initial; options.onOpenClick?.(); });
  const finalGuardContract = (controlId: string) => {
    const control = [...(state.snapshot.buttons || [])].find((candidate: any) => candidate.id === controlId) || {};
    const formAction = String(control.formAction || state.snapshot.url || '');
    const submitterFormAction = String(control.submitterFormAction || formAction);
    const formMethod = String(control.formMethod || 'get').toLowerCase();
    const submitterFormMethod = String(control.submitterFormMethod || formMethod).toLowerCase();
    const formTarget = String(control.formTarget || '').toLowerCase();
    const submitterFormTarget = String(control.submitterFormTarget || formTarget).toLowerCase();
    return {
      ok: true,
      formId: String(control.formId || ''),
      nativeFormId: String(control.nativeFormId || ''),
      contractJson: JSON.stringify({
        owner: { resolvedAction: formAction, method: formMethod, target: formTarget },
        submitter: {
          resolvedFormAction: submitterFormAction,
          attributes: {
            ...(control.hasSubmitterFormMethod ? { formmethod: submitterFormMethod } : {}),
            ...(control.hasSubmitterFormTarget ? { formtarget: submitterFormTarget } : {}),
          },
        },
      }),
    };
  };
  const armFinalGuard = (controlId: string, argument: any) => {
    const control = [...(state.snapshot.buttons || [])].find((candidate: any) => candidate.id === controlId) || {};
    const contract = finalGuardContract(controlId);
    finalGuardToken = String(argument?.token || '');
    finalGuardReceipt = {
      status: 'armed', bindingMatches: true, clickDispatched: false, clickCount: 0, submitCount: 0,
      clickBindingMatches: false, submitBindingMatches: false,
      buttonId: controlId,
      formId: String(control.formId || ''),
      formAction: String(control.formAction || state.snapshot.url || ''),
      formMethod: String(control.formMethod || 'get').toLowerCase(),
      submitterFormAction: String(control.submitterFormAction || control.formAction || state.snapshot.url || ''),
      submitterFormMethod: String(control.submitterFormMethod || control.formMethod || 'get').toLowerCase(),
      submitterFormTarget: String(control.submitterFormTarget || control.formTarget || '').toLowerCase(),
    };
    return contract;
  };
  const page: any = {
    url: () => options.pageUrl?.() || state.snapshot.url, title: async () => state.snapshot.title || title, frames: () => [selectedFrame || page], mainFrame: () => page,
    exposeBinding: async (name: string, callback: (source: any, receipt: any) => unknown) => { exposedBindings.set(name, callback); },
    goto: vi.fn(async (url: string) => {
      if (url === (options.applyTarget || options.applyUrl) && options.applySnapshot) state.snapshot = options.applySnapshot;
      if (url === options.embeddedApplyUrl && options.applySnapshot) state.snapshot = options.applySnapshot;
      if (url === options.manualUrl && options.manualSnapshot) state.snapshot = options.manualSnapshot;
      if (url === reviewUrl) { expect(guard).not.toHaveBeenCalled(); state.snapshot = finalReview; }
      options.onGoto?.(url);
      return { status: () => 200 };
    }),
    content: async () => options.postingHtml || '',
    evaluate: async (fn: Function, argument?: any) => {
      if (fn.name === 'readWorkdayStepDispatchGuardInPage') return options.workdayGuardDocumentMissing === true
        ? { status: 'missing' } : workdayGuardStatus;
      if (fn.name === 'clearWorkdayStepDispatchGuardInPage') { options.onWorkdayGuardClear?.(); workdayGuardStatus = { status: 'missing', dispatchCount: 0 }; return true; }
      if (fn.name === 'readFinalFormGuardReceiptInPage') return finalGuardReceipt;
      if (fn.name === 'readFinalFormGuardStatusInPage') return finalGuardReceipt.status;
      if (fn.name === 'armWorkdayFinalSubmitNavigationHandoffInPage') return { ok: true, leaseCount: 0 };
      if (fn.name === 'clearFinalFormGuardInPage') {
        if (String(argument || '') === finalGuardToken) finalGuardToken = '';
        finalGuardReceipt = { status: 'missing', bindingMatches: false, clickDispatched: false };
        return true;
      }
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
      const clickControl = async () => {
        const hadWorkdayGuard = Boolean(workdayGuardArgument);
        const capture = hadWorkdayGuard ? dispatchWorkdayCapture() : { allowed: true, acknowledge: null };
        if (!capture.allowed) return;
        const transition = buttonTransitions[selector];
        let result;
        if (transition) result = await transition();
        else if (finalClickError && state.snapshot.url === reviewUrl)
          result = await Promise.reject(finalClickError);
        else if (state.snapshot === source) result = await openClick();
        else result = await click();
        if (finalGuardToken) {
          finalGuardReceipt = {
            ...finalGuardReceipt,
            status: 'click_checked', bindingMatches: true, clickDispatched: true, clickCount: 1,
            submitCount: 1, clickBindingMatches: true, submitBindingMatches: true,
          };
        }
        await capture.acknowledge?.();
        return result;
      };
      return {
        evaluate: async (fn: Function, argument: any) => fn.name === 'armWorkdayStepDispatchGuardInPage'
          ? (workdayGuardArgument = argument, workdayGuardStatus = { status: 'armed', dispatchCount: 0 }, options.onWorkdayDispatchGuardArmed?.(argument), { ok: true })
          : fn.name === 'armFinalFormClickGuardInPage'
            ? armFinalGuard(controlId, argument)
            : { ok: true, contractJson: JSON.stringify(argument) },
        click: clickControl,
        count: async () => {
          options.onWorkdayLocatorCount?.(controlId);
          return [...(state.snapshot.buttons || []), ...(state.snapshot.links || []), ...(state.snapshot.fields || [])]
            .filter((candidate: any) => candidate.id === controlId).length;
        },
        first: () => ({
          ...(field ? {
            fill: async (value: string) => { field.value = value; },
            inputValue: async () => field.value || '',
          } : {}),
          // Playwright's Locator.getAttribute is async and resolves null for an absent attribute; the
          // runner reads a link's href and target through it before and after the click.
          waitFor: async () => {
            if (!(state.snapshot.links || []).some((candidate: any) => candidate.id === controlId)) {
              throw new Error('not a visible link');
            }
          },
          getAttribute: async (name: string, _options?: unknown) => {
            const control: any = [...(state.snapshot.links || []), ...(state.snapshot.buttons || [])]
              .find((candidate: any) => candidate.id === controlId);
            const value = control?.[name];
            return typeof value === 'string' ? value : null;
          },
          click: (_options?: unknown) => clickControl(),
          evaluate: async (fn: Function, argument: any) => fn.name === 'armWorkdayStepDispatchGuardInPage'
            ? (workdayGuardArgument = argument, workdayGuardStatus = { status: 'armed', dispatchCount: 0 }, { ok: true })
            : fn.name === 'armFinalFormClickGuardInPage'
              ? armFinalGuard(controlId, argument)
            : field ? fn({ value: field.value || '' }, argument) : { ok: true, contractJson: JSON.stringify(argument) },
        }),
      };
    },
  };
  let routeContext: any;
  page.context = () => routeContext;
  page.on = (name: string, listener: (...args: any[]) => void) => addEvent(pageEvents, name, listener);
  page.once = (name: string, listener: (...args: any[]) => void) => addEvent(pageEvents, name, listener);
  page.off = (name: string, listener: (...args: any[]) => void) => removeEvent(pageEvents, name, listener);
  page.isClosed = () => pageClosed;
  routeContext = {
    pages: () => [page],
    newPage: async () => page,
    waitForEvent: async () => null,
    route: async (_pattern: string, handler: (route: any) => Promise<void>) => {
      routeHandler = handler;
      options.onNavigationRouteInstalled?.(routeHandler);
    },
    unroute: async () => { routeHandler = null; },
    once: (name: string, listener: (...args: any[]) => void) => addEvent(contextEvents, name, listener),
    off: (name: string, listener: (...args: any[]) => void) => removeEvent(contextEvents, name, listener),
    isClosed: () => pageClosed,
    close: async () => {
      if (pageClosed) return;
      pageClosed = true;
      emitEvent(pageEvents, 'close');
      emitEvent(contextEvents, 'close');
    },
  };
  selectedFrame = Object.create(page);
  selectedFrame.url = () => typeof options.frameUrl === 'function'
    ? options.frameUrl()
    : options.frameUrl || state.snapshot.url;
  const browser = { newContext: async () => routeContext, newPage: async () => page, close: async () => routeContext.close(), version: () => '151' };
  const codex = vi.fn();
  const context = { applyUrl: options.applyUrl || source?.url || applyUrl, postingUrl: options.postingUrl, channelType: options.channelType,
    postingRouteProof: options.postingRouteProof,
    job: options.job || { title }, language: 'en', candidate: { identity: {}, profile: {} }, files: {},
    codex, launch: async () => browser, onBeforeSubmit: guard,
    ...(options.onConfirmedNotSent ? { onConfirmedNotSent: options.onConfirmedNotSent } : {}),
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
});
describe('runner final guard across three application stages', () => {
  it('hands off when the portal runtime budget expires before the job timeout', async () => {
    const f = fixture(profile, null, review, null, { maxRuntimeMs: 1 });
    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_needs_candidate' });
    expect(result.evidence.runtimeBudget).toMatchObject({ maxRuntimeMs: 1 });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('navigates profile → review without a click claim, guards the final Apply once, then confirms this job receipt', async () => {
    const f = fixture();
    const result = await f.run();
    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.page.goto).toHaveBeenCalledWith(reviewUrl, { waitUntil: 'domcontentloaded' });
    expect(f.guard).toHaveBeenCalledTimes(1);
    expect(f.click).toHaveBeenCalledTimes(1);
  });

  it('waits for the bound Umantis applicant form and ignores transient shell controls', async () => {
    const shell = {
      ...snapshot(umantisApplicationUrl, 'Caricamento candidatura', [
        { id: 'language', text: 'Language', disabled: false },
      ]),
      fields: [
        { id: 'search', label: 'Search jobs', kind: 'text', inputType: 'text', form: 1, frame: 0 },
      ],
      links: [{ id: 'help', text: 'Help', href: 'https://recruitingapp-2761.umantis.com/help' }],
    };
    const posting = snapshot(umantisPostingUrl, 'Infrastructure Strategy Manager EOC', [
      { id: 'umantis-entry', text: 'Candidati ora', href: umantisApplicationUrl, disabled: false },
    ]);
    let mountPolls = 0;
    const f = fixture(shell, posting, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
      buttonTransitions: {
        '[data-aa-id="umantis-entry"]': async () => { state.snapshot = shell; },
      },
      onWait: (ms: number) => {
        if (ms !== 1000 || state.snapshot !== shell) return;
        mountPolls += 1;
        if (mountPolls === 15) state.snapshot = umantisApplicationForm;
      },
    });

    const result = await f.read();

    expect(mountPolls).toBe(15);
    expect(result.handoff).toBeUndefined();
    expect(result.portalContract).toMatchObject({ status: 'ready' });
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps a bound but permanently empty Umantis route unknown after the bounded mount wait', async () => {
    const shell = {
      ...snapshot(umantisApplicationUrl, 'Caricamento candidatura', [{ id: 'language', text: 'Language' }]),
      fields: [{ id: 'search', label: 'Search jobs', kind: 'text', inputType: 'text', form: 1, frame: 0 }],
    };
    let mountPolls = 0;
    const f = fixture(shell, null, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
      onWait: (ms: number) => {
        if (ms === 1000 && state.snapshot === shell) mountPolls += 1;
      },
    });

    const result = await f.read();

    expect(mountPolls).toBe(20);
    expect(result.handoff).toBe('application_stage_unknown');
    expect(result.portalContract).toMatchObject({ status: 'handoff', handoff: 'application_stage_unknown' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  const umantisStepRead = async (fields: any[], url = umantisApplicationUrl) => {
    const step = { ...snapshot(url, 'Candidatura. I campi contrassegnati con * sono obbligatori.', []), passwordVisible: true, fields };
    let waits = 0;
    const f = fixture(step, null, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
      onWait: (ms: number) => { if (ms === 1000) waits += 1; },
    });
    const result = await f.read();
    return { result, waits, f };
  };

  it.each([
    ['inside a form', { form: 0, frame: 0 }],
    ['outside any form', { frame: 0 }],
  ])('treats a bound Umantis step that asks only for the CV %s as mounted without waiting', async (_name, scope) => {
    const { result, waits, f } = await umantisStepRead([
      { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', required: true, ...scope },
    ]);

    expect(waits).toBe(0);
    expect(result.handoff).toBeUndefined();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps a bound Umantis sign-in step waiting until the bounded timeout', async () => {
    const { result, waits, f } = await umantisStepRead([
      { id: 'login-email', label: 'Email address', kind: 'text', inputType: 'email', form: 0, frame: 0 },
      { id: 'login-password', label: 'Password', kind: 'text', inputType: 'password', form: 0, frame: 0 },
    ]);

    expect(waits).toBe(20);
    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.click).not.toHaveBeenCalled();
  });

  it.each([
    ['a disabled password in another form', [
      { id: 'old-password', label: 'Password', kind: 'text', inputType: 'password', disabled: true, form: 1, frame: 0 },
      { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', form: 2, frame: 0 },
    ]],
    ['a password and an upload that has no form', [
      { id: 'password', label: 'Password', kind: 'text', inputType: 'password', form: 0, frame: 0 },
      { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', frame: 0 },
    ]],
    ['a password without form next to an upload in a form', [
      { id: 'password', label: 'Password', kind: 'text', inputType: 'password', frame: 0 },
      { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', form: 0, frame: 0 },
    ]],
    ['a password and an upload in different frames', [
      { id: 'password', label: 'Password', kind: 'text', inputType: 'password', form: 0, frame: 1 },
      { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', form: 0, frame: 0 },
    ]],
  ])('keeps a bound Umantis step waiting when it shows %s', async (_name, fields) => {
    const { result, waits, f } = await umantisStepRead(fields);

    expect(waits).toBe(20);
    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.click).not.toHaveBeenCalled();
  });

  it('treats a single Umantis form with the CV upload and a password as mounted', async () => {
    const { result, waits } = await umantisStepRead([
      { id: 'password', label: 'Password', kind: 'text', inputType: 'password', form: 0, frame: 0 },
      { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', form: 0, frame: 0 },
    ]);

    expect(waits).toBe(0);
    expect(result.handoff).toBeUndefined();
  });

  it('does not count a chrome or disabled upload as a mounted Umantis step', async () => {
    const { result, waits } = await umantisStepRead([
      { id: 'footer-upload', label: 'Curriculum', kind: 'file', inputType: 'file', chrome: true, form: 0, frame: 0 },
      { id: 'disabled-upload', label: 'Curriculum', kind: 'file', inputType: 'file', disabled: true, form: 1, frame: 0 },
    ]);

    expect(waits).toBe(20);
    expect(result.handoff).toBe('application_stage_unknown');
  });

  it('stops without waiting when the CV page belongs to another Umantis vacancy', async () => {
    const { result, waits, f } = await umantisStepRead([
      { id: 'cv', label: 'Curriculum', kind: 'file', inputType: 'file', required: true, form: 0, frame: 0 },
    ], 'https://recruitingapp-2761.umantis.com/Vacancies/9999/Application/New/4');

    expect(waits).toBe(0);
    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.click).not.toHaveBeenCalled();
  });

  it('fails closed when the initial Umantis navigation has already landed on an external same-role form', async () => {
    const externalForm = {
      ...snapshot('https://accounts.example/apply', 'Infrastructure Strategy Manager EOC', [
        { id: 'next', text: 'Avanti', disabled: false },
      ]),
      fields: umantisApplicantFields.map((field) => ({ ...field })),
    };
    const posting = snapshot(umantisPostingUrl, 'Infrastructure Strategy Manager EOC', [
      { id: 'umantis-entry', text: 'Candidati ora', href: umantisApplicationUrl, disabled: false },
    ]);
    const f = fixture(externalForm, posting, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
      onGoto: (url: string) => {
        if (url === umantisPostingUrl) state.snapshot = externalForm;
      },
    });

    const result = await f.read();

    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('keeps a route-bound Umantis page unknown when applicant fields are split across login and unrelated forms', async () => {
    const splitForms = {
      ...snapshot(umantisApplicationUrl, 'Sign in to your account for Infrastructure Strategy Manager EOC', [
        { id: 'next', text: 'Avanti', disabled: false },
      ]),
      passwordVisible: true,
      fields: [
        { id: 'login-email', label: 'Email address', kind: 'text', inputType: 'email', form: 0, frame: 0 },
        { id: 'login-password', label: 'Password', kind: 'text', inputType: 'password', form: 0, frame: 0 },
        { id: 'unrelated-first-name', label: 'Nome', kind: 'text', inputType: 'text', form: 1, frame: 0 },
        { id: 'unrelated-last-name', label: 'Cognome', kind: 'text', inputType: 'text', form: 1, frame: 0 },
        { id: 'unrelated-upload', label: 'Other attachment', kind: 'file', inputType: 'file', form: 1, frame: 0 },
      ],
    };
    const f = fixture(splitForms, null, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
    });

    const result = await f.read();

    expect(result.handoff).toBe('application_stage_unknown');
    expect(result.portalContract).toMatchObject({ status: 'handoff', handoff: 'application_stage_unknown' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps an Umantis route unknown when its binding changes during the initial mount wait', async () => {
    const wrongStep = {
      ...umantisApplicationForm,
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Application/New/5',
    };
    const shell = {
      ...snapshot(umantisApplicationUrl, 'Caricamento candidatura', [{ id: 'language', text: 'Language' }]),
      fields: [{ id: 'search', label: 'Search jobs', kind: 'text', inputType: 'text', form: 1, frame: 0 }],
    };
    let changedRoute = false;
    const f = fixture(shell, null, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
      onWait: (ms: number) => {
        if (ms === 1000 && state.snapshot === shell && !changedRoute) {
          changedRoute = true;
          state.snapshot = wrongStep;
        }
      },
    });

    const result = await f.read();

    expect(changedRoute).toBe(true);
    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps an Umantis route unknown when its binding changes during the post-entry mount wait', async () => {
    const shell = {
      ...snapshot(umantisApplicationUrl, 'Caricamento candidatura', [{ id: 'language', text: 'Language' }]),
      fields: [{ id: 'search', label: 'Search jobs', kind: 'text', inputType: 'text', form: 1, frame: 0 }],
    };
    const wrongStep = {
      ...umantisApplicationForm,
      url: 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Application/New/5',
    };
    const posting = snapshot(umantisPostingUrl, 'Infrastructure Strategy Manager EOC', [
      { id: 'umantis-entry', text: 'Candidati ora', href: umantisApplicationUrl, disabled: false },
    ]);
    let changedRoute = false;
    const f = fixture(shell, posting, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
      buttonTransitions: {
        '[data-aa-id="umantis-entry"]': async () => { state.snapshot = shell; },
      },
      onWait: (ms: number) => {
        if (ms === 1000 && state.snapshot === shell && !changedRoute) {
          changedRoute = true;
          state.snapshot = wrongStep;
        }
      },
    });

    const result = await f.read();

    expect(changedRoute).toBe(true);
    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it.each([
    ['different tenant', 'https://other.umantis.com/Vacancies/2806/Application/New/4'],
    ['different vacancy', 'https://recruitingapp-2761.umantis.com/Vacancies/2807/Application/New/4'],
    ['different application step', 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Application/New/5'],
  ])('does not accept a Umantis form mounted on a %s route', async (_reason, url) => {
    const unboundForm = { ...umantisApplicationForm, url };
    const f = fixture(unboundForm, null, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
    });

    const result = await f.read();

    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it.each([
    ['credentials', 'https://user@recruitingapp-2761.umantis.com/Vacancies/2806/Description/4'],
    ['fragment', 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Description/4#other-vacancy'],
    ['different step', 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Description/5'],
  ])('keeps an Umantis mount unknown when the posting owner has %s', async (_reason, postingUrl) => {
    const f = fixture(umantisApplicationForm, null, review, null, {
      applyUrl: umantisApplicationUrl,
      postingUrl,
      channelType: 'umantis',
      job: { company: 'EOC', title },
    });

    const result = await f.read();

    expect(result.handoff).toBe('application_stage_unknown');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it.each([
    ['credentials', 'https://user@recruitingapp-2761.umantis.com/Vacancies/2806/Application/New/4'],
    ['a fragment', 'https://recruitingapp-2761.umantis.com/Vacancies/2806/Application/New/4#other-vacancy'],
  ])('does not bind a clean posting to an Umantis apply URL with %s', (_reason, contaminatedApplyUrl) => {
    expect(verifiedUmantisPostingAddress({
      applyUrl: contaminatedApplyUrl,
      postingUrls: [umantisPostingUrl],
    })).toBe('');
    expect(postingAddressForPortal({
      applyUrl: contaminatedApplyUrl,
      postingUrls: [umantisPostingUrl],
      fallback: umantisPostingUrl,
    })).toBe('');
  });

  it('records an already visible same-posting receipt without arming a second submit', async () => {
    const f = fixture({ ...receipt, buttons: [{ text: 'Finish application' }] });
    const result = await f.run();
    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(result.evidence.finalOutcomes).toEqual(['confirmed']);
    expect(result.evidence.finalUrl).toBe(receiptUrl);
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('does not click an account confirmation whose owned review destination is absent', async () => {
    const f = fixture({ ...profile, buttons: [{ id: 'unknown', text: 'Apply' }] });
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('blocks and records any final click reached in portal replay mode', async () => {
    const portalReplayMetrics = { finalClickAttempts: 0 };
    const finalReview = {
      ...review,
      buttons: [{ id: 'commit', text: 'Apply', formId: 'application', frame: 0, disabled: false }],
    };
    const f = fixture(profile, null, finalReview, null, {
      portalReplay: true,
      portalReplayFenceInstalled: true,
      portalReplayMetrics,
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_replay_final_click_blocked' });
    expect(portalReplayMetrics.finalClickAttempts).toBe(1);
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('opens a same-ID SuccessFactors apply URL from a warmed posting when the shell has no apply control', async () => {
    const postingUrl = 'https://jobs.stadt-zuerich.ch/job/Application-Manager/1373719857/';
    const cityApplyUrl = 'https://jobs.stadt-zuerich.ch/talentcommunity/apply/1373719857/?locale=de_DE';
    const shell = { ...snapshot(postingUrl, 'Sprache', [{ id: 'language', text: 'Sprache', chrome: true }]) };
    const registration = {
      ...snapshot(cityApplyUrl, 'Create your account for Application Manager', [{ id: 'create', text: 'Bewerbungskonto erstellen' }]),
      fields: [
        { id: 'email', label: 'E-Mail-Adresse', kind: 'text', inputType: 'email', required: true },
        { id: 'password', label: 'Passwort', kind: 'text', inputType: 'password', required: true },
      ],
      passwordVisible: true,
    };
    const f = fixture(shell, null, review, null, {
      applyUrl: cityApplyUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'Stadt Zürich', title: 'Application Manager' },
      applySnapshot: registration,
    });

    const result = await f.run();

    expect(f.page.goto).toHaveBeenCalledWith(cityApplyUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(result.event).toMatchObject({ type: 'submit_handoff' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('continues after a fieldless UBS Apply now click', async () => {
    const postingUrl = 'https://jobs.ubs.com/TGNewUI/Search/Home/HomeWithPreLoad?partnerid=25008&siteid=5012&PageType=JobDetails&jobid=42';
    const posting = {
      ...snapshot(postingUrl, `${title}. UBS. Share Apply now Save`, [
        { id: 'share', text: 'Share', frame: 0, disabled: false },
        { id: 'posting-entry', text: 'Apply now', section: 'Job details', frame: 0, disabled: false },
        { id: 'save', text: 'Save', frame: 0, disabled: false },
      ]),
      title: `${title} | UBS`,
    };
    const fieldlessApplication = {
      ...snapshot(`${postingUrl}#apply`, 'Application wizard. Share Apply now Save', [
        { id: 'share', text: 'Share', frame: 0, disabled: false },
        // The live UBS surface supplies no vacancy context on the CTA; the
        // exact query-bound HomeWithPreLoad route is the proof used here.
        { id: 'application-entry', text: 'Apply now', section: 'Application wizard', frame: 0, disabled: false },
        { id: 'save', text: 'Save', frame: 0, disabled: false },
      ]),
      title: `${title} | UBS`,
    };
    const privacyLabels = [
      'UBS processing your Personal Data in the context of your application as outlined above',
      'The cross-border transfer of your Personal Data to above mentioned service providers to carry out the purpose of recruit',
      'Thank you for your interest in a job at UBS Note: You must AGREE to proceed.',
    ];
    const privacyGate = {
      ...snapshot(`${postingUrl}#privacy`, privacyLabels.join(' '), [
        { id: 'privacy-agree', text: 'Agree', frame: 0, disabled: false },
      ]),
      title: `${title} | UBS`,
      fields: [
        { id: 'processing', label: privacyLabels[0], kind: 'checkbox', inputType: 'checkbox', frame: 0 },
        { id: 'transfer', label: privacyLabels[1], kind: 'checkbox', inputType: 'checkbox', frame: 0 },
        { id: 'notice', label: privacyLabels[2], kind: 'radio', inputType: 'radio', frame: 0 },
      ],
    };
    const applicationForm = {
      ...snapshot(`${postingUrl}#form`, 'Application details', [
        { id: 'application-next', text: 'Next', formId: 'application', frame: 0, disabled: false },
      ]),
      title: `${title} | UBS`,
      fields: [
        { id: 'first', label: 'First Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'last', label: 'Last Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
      ],
    };
    const finalReview = {
      ...snapshot(`${postingUrl}#review`, 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [
        { id: 'commit', text: 'Apply', formId: 'application', frame: 0, disabled: false },
      ]),
      title: `${title} | UBS`,
    };
    const received = {
      ...snapshot(`${postingUrl}#confirmation`, `Thank you for your application for ${title}.`, []),
      title: `${title} | UBS`,
    };
    let fieldlessEntryClicks = 0;
    let privacyGateClicks = 0;
    const f = fixture(fieldlessApplication, posting, finalReview, null, {
      applyUrl: postingUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'UBS', title },
      guardUrl: finalReview.url,
      receiptSnapshot: received,
      buttonTransitions: {
        '[data-aa-id="application-entry"]': async () => {
          fieldlessEntryClicks += 1;
          if (fieldlessEntryClicks === 1) state.snapshot = privacyGate;
        },
        '[data-aa-id="privacy-agree"]': async () => {
          privacyGateClicks += 1;
          state.snapshot = applicationForm;
        },
        '[data-aa-id="application-next"]': async () => { state.snapshot = finalReview; },
      },
    });

    const result = await f.run();

    expect(f.openClick).toHaveBeenCalledOnce();
    expect(fieldlessEntryClicks).toBe(1);
    expect(privacyGateClicks).toBe(1);
    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();

    const otherPostingUrl = postingUrl.replace('jobid=42', 'jobid=43');
    const routeConflict = fixture({ ...fieldlessApplication, url: `${otherPostingUrl}#apply` }, posting, finalReview, null, {
      applyUrl: postingUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'UBS', title },
    });
    const routeConflictResult = await routeConflict.run();
    expect(routeConflictResult.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(routeConflict.guard).not.toHaveBeenCalled();
    expect(routeConflict.click).not.toHaveBeenCalled();

    const provenanceConflict = fixture(fieldlessApplication, posting, finalReview, null, {
      applyUrl: postingUrl,
      postingUrl: otherPostingUrl,
      channelType: 'employer_site',
      job: { company: 'UBS', title },
      buttonTransitions: {
        '[data-aa-id="application-entry"]': async () => {},
      },
    });
    const provenanceConflictResult = await provenanceConflict.run();
    expect(provenanceConflictResult.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(provenanceConflict.guard).not.toHaveBeenCalled();
    expect(provenanceConflict.click).not.toHaveBeenCalled();
  });

  it.each(['manual navigation', 'fieldless apply route'])('stops Workday %s recovery before reading a blank document', async (path) => {
    const posting = 'https://acme.wd3.myworkdayjobs.com/en-US/External/job/Zurich/Infrastructure-Strategy-Manager_R-42';
    const target = posting + '/apply';
    const manual = target + '/applyManually';
    const signIn = {
      ...snapshot(target, 'Sign In', [{ id: 'login', text: 'Sign In', formId: 'login', frame: 0 }]),
      passwordVisible: true,
      fields: [
        { id: 'email', kind: 'text', inputType: 'email', label: 'Email', formId: 'login', frame: 0, value: '' },
        { id: 'password', kind: 'text', inputType: 'password', label: 'Password', formId: 'login', frame: 0, value: '' },
      ],
    };
    const afterSignIn = path === 'manual navigation'
      ? snapshot('https://acme.wd3.myworkdayjobs.com/en-US/External', 'Candidate Home', [])
      : snapshot(target, '', []);
    let blank = false;
    const login = vi.fn(async () => { state.snapshot = afterSignIn; });
    const blankReads: string[] = [];
    let clock = Date.now();
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    state.onExtract = (_, stack) => { if (blank) blankReads.push(stack); };
    const f = fixture(signIn, null, review, null, {
      applyUrl: target,
      channelType: 'workday',
      job: { company: 'Acme', title },
      accounts: {
        load: async () => ({ email: 'account@example.test', password: 'fixture-password', verifiedAt: 1 }),
        mark: async () => {},
      },
      buttonTransitions: { '[data-aa-id="login"]': login },
      onWait: (ms: number) => { clock += ms; },
      onGoto: (url: string) => { if (url === manual) blank = true; },
      pageUrl: () => {
        // The URL still identifies /apply during the routing decision. The
        // browser resets the document when the recovery starts waiting.
        if (path === 'fieldless apply route' && state.snapshot === afterSignIn
          && /waitForNonBlankPage[\s\S]*restoreWorkdayApplication/.test(new Error().stack || '')) blank = true;
        return blank ? 'about:blank#resume' : state.snapshot.url;
      },
    });
    try {
      await expect(f.run()).rejects.toMatchObject({ code: 'popup_never_navigated' });
      expect(login).toHaveBeenCalledOnce();
      expect(f.page.goto.mock.calls.some(([url]: [string]) => url === manual)).toBe(path === 'manual navigation');
      expect(blankReads).toEqual([]);
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('waits for a blank Rituals Workday apply route to mount before handing it to the agent', async () => {
    const postingUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const applyUrl = `${postingUrl}/apply`;
    const blankApply = {
      ...snapshot(applyUrl, '', []),
      title: 'Rituals Careers',
      heading: '',
      text: '',
    };
    const mountedApply = {
      ...snapshot(applyUrl, 'Application', [{ id: 'apply', text: 'Apply', formId: 'application', frame: 0, disabled: false }]),
      fields: [
        { id: 'first', label: 'First Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'last', label: 'Last Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
        { id: 'cv', label: 'Resume / CV', kind: 'file', inputType: 'file', formId: 'application', frame: 0 },
      ],
    };
    const received = {
      ...snapshot(`${applyUrl}/applyManually`, 'Thank you for your application.', []),
      fields: [],
      buttons: [],
    };
    const posting = snapshot(postingUrl, 'Store Assistant Rituals Apply', [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }]);
    const f = fixture(blankApply, posting, review, null, {
      applyUrl,
      postingUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      guardUrl: applyUrl,
      receiptSnapshot: received,
      onWait: (ms: number) => {
        if (ms === 1000 && state.snapshot.url === applyUrl && !state.snapshot.fields.length && !state.snapshot.buttons.length) state.snapshot = mountedApply;
      },
    });

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
  });

  it.each([
    ['compound mixed-case action', { text: 'cOnTiNuE and SUBMIT application' }],
    ['conflicting accessible name', { text: 'Continue', ariaLabel: 'Submit application' }],
  ])('hands off an ambiguous Workday Next/Submit control without clicking: %s', async (_name, label) => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const application = {
      ...snapshot(manualUrl, 'Application details', [{ ...label, id: 'compound', formId: 'application', frame: 0, disabled: false }]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const f = fixture(application, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      job: { company: 'Richemont', title: 'Client Advisor' },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('keeps a later pure Workday Submit in the guarded final-submit path', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, frameUrl: 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=1', disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const finalStep = {
      ...snapshot(manualUrl, 'Additional application questions', [
        { id: 'submit', text: 'Submit application', formId: 'application', frame: 0,
          frameUrl: 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=1', disabled: false,
          formMethod: 'post', formMethodAttribute: 'post' },
      ]),
      fields: [{ id: 'question', label: 'Additional application question', kind: 'text', inputType: 'text', formId: 'application', frame: 0 }],
    };
    const received = {
      ...snapshot(manualUrl, 'Thank you for your application.', []),
      fields: [],
      buttons: [],
    };
    const frameUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=1';
    let dispatchUrls: { expectedFrameUrl?: string } | undefined;
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      frameUrl,
      onWorkdayDispatchGuardArmed: (argument: { expectedFrameUrl: string }) => { dispatchUrls = argument; },
      receiptSnapshot: received,
      job: { company: 'Richemont', title: 'Client Advisor' },
      buttonTransitions: {
        '[data-aa-id="continue"]': () => { state.snapshot = finalStep; },
      },
    });

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
    expect(f.openClick).not.toHaveBeenCalled();
    expect(dispatchUrls).toMatchObject({ expectedFrameUrl: frameUrl });
  });

  it('hands off a cross-origin Workday frame before arming or clicking', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const frameUrl = 'https://application-frame.example.test/session?step=1';
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, frameUrl, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const finalStep = {
      ...snapshot(manualUrl, 'Additional application questions', [
        { id: 'submit', text: 'Submit application', formId: 'application', frame: 0, disabled: false, formMethod: 'post', formMethodAttribute: 'post' },
      ]),
      fields: [{ id: 'question', label: 'Additional application question', kind: 'text', inputType: 'text', formId: 'application', frame: 0 }],
    };
    const received = { ...snapshot(manualUrl, 'Thank you for your application.', []), fields: [], buttons: [] };
    const acknowledgements: unknown[] = [];
    const guardArm = vi.fn();
    const nextTransition = vi.fn(() => { state.snapshot = finalStep; });
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      frameUrl,
      receiptSnapshot: received,
      onWorkdayDispatchGuardArmed: guardArm,
      onWorkdayDispatchAcknowledged: (value: unknown) => acknowledgements.push(value),
      job: { company: 'Richemont', title: 'Client Advisor' },
      buttonTransitions: { '[data-aa-id="continue"]': nextTransition },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(guardArm).not.toHaveBeenCalled();
    expect(acknowledgements).toEqual([]);
    expect(nextTransition).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('hands off without clicking when the selected Workday frame URL changes after guard arming', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    let frameUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=1';
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      frameUrl: () => frameUrl,
      onWorkdayDispatchGuardArmed: () => { frameUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=other'; },
      job: { company: 'Richemont', title: 'Client Advisor' },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(f.click).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('hands off when the selected Workday frame URL changes after extraction but before guard arming', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const frameSnapshotUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=1';
    let liveFrameUrl = frameSnapshotUrl;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, frameUrl: frameSnapshotUrl, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const guardArm = vi.fn();
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      frameUrl: () => liveFrameUrl,
      onWorkdayDispatchGuardArmed: guardArm,
      job: { company: 'Richemont', title: 'Client Advisor' },
    });
    state.onExtract = observed => {
      if (observed?.buttons?.some((button: any) => button.id === 'continue')) {
        liveFrameUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=changed';
      }
    };

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(guardArm).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('hands off when the top-level Workday route changes after extraction but before dispatch', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const frameUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=1';
    let livePageUrl = manualUrl;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, frameUrl, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const guardArm = vi.fn();
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      pageUrl: () => livePageUrl,
      frameUrl,
      onWorkdayLocatorCount: (controlId: string) => {
        if (controlId === 'continue') livePageUrl = `${manualUrl}#changed`;
      },
      onWorkdayDispatchGuardArmed: guardArm,
      job: { company: 'Richemont', title: 'Client Advisor' },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(guardArm).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('rejects guarded Workday dispatch when P drifts after arm and before the locator click', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const frameUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/application?step=1';
    let livePageUrl = manualUrl;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, frameUrl, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const acknowledgements: unknown[] = [];
    const blocked = vi.fn();
    const nextTransition = vi.fn(() => { state.snapshot = review; });
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      pageUrl: () => livePageUrl,
      frameUrl,
      beforeWorkdayCapture: () => { livePageUrl = `${manualUrl}?changed`; },
      onWorkdayGuardBlocked: blocked,
      onWorkdayDispatchAcknowledged: (value: unknown) => acknowledgements.push(value),
      job: { company: 'Richemont', title: 'Client Advisor' },
      buttonTransitions: { '[data-aa-id="continue"]': nextTransition },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(blocked).toHaveBeenCalledOnce();
    expect(acknowledgements).toEqual([]);
    expect(nextTransition).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('does not click a later pure Workday Submit when the final guard rejects it', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const frameUrl = manualUrl;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const finalStep = {
      ...snapshot(manualUrl, 'Additional application questions', [
        { id: 'submit', text: 'Submit application', formId: 'application', frame: 0, disabled: false, formMethod: 'post', formMethodAttribute: 'post' },
      ]),
      fields: [{ id: 'question', label: 'Additional application question', kind: 'text', inputType: 'text', formId: 'application', frame: 0 }],
    };
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      frameUrl,
      job: { company: 'Richemont', title: 'Client Advisor' },
      beforeSubmit: async () => { throw new Error('final_guard_denied'); },
      buttonTransitions: {
        '[data-aa-id="continue"]': () => { state.snapshot = finalStep; },
      },
    });

    await expect(f.run()).rejects.toThrow('final_guard_denied');

    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('routes a read-only Workday summary with a pure Submit through the final review and guard', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const finalSummary = {
      ...snapshot(manualUrl, 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [
        { id: 'submit', text: 'Submit application', formId: 'application', frame: 0, disabled: false, formMethod: 'post', formMethodAttribute: 'post' },
      ]),
      fields: [{ id: 'summary-name', label: 'Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0, readOnly: true }],
    };
    const received = { ...snapshot(manualUrl, 'Thank you for your application.', []), fields: [], buttons: [] };
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl, receiptSnapshot: received,
      job: { company: 'Richemont', title: 'Client Advisor' },
      buttonTransitions: { '[data-aa-id="continue"]': () => { state.snapshot = finalSummary; } },
    });

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('accepts same-URL document teardown only after the one-shot capture acknowledgement', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const finalSummary = {
      ...snapshot(manualUrl, 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [
        { id: 'submit', text: 'Submit application', formId: 'application', frame: 0, disabled: false, formMethod: 'post', formMethodAttribute: 'post' },
      ]),
      fields: [{ id: 'summary-name', label: 'Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0, readOnly: true }],
    };
    const received = { ...snapshot(manualUrl, 'Thank you for your application.', []), fields: [], buttons: [] };
    const acknowledgements: unknown[] = [];
    let duplicateAcknowledgement: unknown;
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl, receiptSnapshot: received,
      job: { company: 'Richemont', title: 'Client Advisor' },
      workdayGuardDocumentMissing: true,
      replayWorkdayDispatchAcknowledgement: true,
      onWorkdayDispatchAcknowledged: (value: unknown) => acknowledgements.push(value),
      onWorkdayDuplicateAcknowledgement: (value: unknown) => { duplicateAcknowledgement = value; },
      buttonTransitions: { '[data-aa-id="continue"]': () => { state.snapshot = finalSummary; } },
    });

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(acknowledgements).toEqual([true]);
    expect(duplicateAcknowledgement).toBe(false);
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
  });

  it('hands off on same-URL document teardown without a capture-time acknowledgement', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const finalSummary = {
      ...snapshot(manualUrl, 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [
        { id: 'submit', text: 'Submit application', formId: 'application', frame: 0, disabled: false, formMethod: 'post', formMethodAttribute: 'post' },
      ]),
      fields: [{ id: 'summary-name', label: 'Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0, readOnly: true }],
    };
    const guardClears: boolean[] = [];
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      job: { company: 'Richemont', title: 'Client Advisor' },
      workdayGuardDocumentMissing: true,
      acknowledgeWorkdayDispatch: false,
      onWorkdayGuardClear: () => guardClears.push(true),
      buttonTransitions: { '[data-aa-id="continue"]': () => { state.snapshot = finalSummary; } },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(guardClears).toEqual([true]);
  });

  it('keeps a read-only Workday summary Submit behind the guard when it denies', async () => {
    const postingUrl = 'https://richemont.wd3.myworkdayjobs.com/en-US/Richemont/job/Lausanne/Client-Advisor_R-12345';
    const applyUrl = `${postingUrl}/apply`;
    const manualUrl = `${applyUrl}/applyManually`;
    const firstStep = {
      ...snapshot(manualUrl, 'Application details', [
        { id: 'continue', text: 'Continue', formId: 'application', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'first', label: 'Given Name(s)*', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email Address*', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const finalSummary = {
      ...snapshot(manualUrl, 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [
        { id: 'submit', text: 'Submit application', formId: 'application', frame: 0, disabled: false, formMethod: 'post', formMethodAttribute: 'post' },
      ]),
      fields: [{ id: 'summary-name', label: 'Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0, readOnly: true }],
    };
    const f = fixture(firstStep, null, review, null, {
      applyUrl, postingUrl, channelType: 'workday', guardUrl: manualUrl,
      job: { company: 'Richemont', title: 'Client Advisor' },
      beforeSubmit: async () => { throw new Error('final_guard_denied'); },
      buttonTransitions: { '[data-aa-id="continue"]': () => { state.snapshot = finalSummary; } },
    });

    await expect(f.run()).rejects.toThrow('final_guard_denied');

    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('hands off an unproven Workday account route before waiting for a mount', async () => {
    const postingUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const applyUrl = `${postingUrl}/apply`;
    const account = snapshot('https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/login', 'Connexion', []);
    const posting = snapshot(postingUrl, 'Store Assistant Rituals Apply', [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }]);
    const f = fixture(account, posting, review, null, {
      applyUrl,
      postingUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
  });

  it('keeps a Workday chooser on the bare requisition route bound while it mounts', async () => {
    const jobUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const manualUrl = `${jobUrl}/apply/applyManually`;
    const chooser = {
      ...snapshot(jobUrl, '', []),
      title: 'Rituals Careers',
      heading: '',
      text: '',
    };
    const staleChooser = {
      ...chooser,
      buttons: [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }],
    };
    const mountedApplication = {
      ...snapshot(manualUrl, 'Application', [{ id: 'apply', text: 'Apply', formId: 'application', frame: 0, disabled: false }]),
      title: 'Store Assistant | Rituals Careers',
      heading: 'Store Assistant',
      text: 'Store Assistant | Rituals Careers. Application',
      fields: [
        { id: 'first', label: 'First Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'last', label: 'Last Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
        { id: 'cv', label: 'Resume / CV', kind: 'file', inputType: 'file', formId: 'application', frame: 0 },
      ],
    };
    const received = {
      ...snapshot(manualUrl, 'Thank you for your application.', []),
      fields: [],
      buttons: [],
    };
    const posting = snapshot(jobUrl, 'Store Assistant Rituals Apply', [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }]);
    const f = fixture(chooser, posting, review, null, {
      applyUrl: jobUrl,
      postingUrl: jobUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      guardUrl: manualUrl,
      receiptSnapshot: received,
      onWait: (ms: number) => {
        if (ms === 1000 && state.snapshot.url === jobUrl && !state.snapshot.fields.length && !state.snapshot.buttons.length) {
          state.snapshot = staleChooser;
        } else if (ms === 1000 && state.snapshot.url === jobUrl
          && state.snapshot.buttons.some((button: any) => button.id === 'entry') && !state.snapshot.fields.length) {
          state.snapshot = mountedApplication;
        }
      },
    });

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
  });

  it('waits beyond the post-CTA evidence window for a Workday chooser to mount', async () => {
    const jobUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const manualUrl = `${jobUrl}/apply/applyManually`;
    const chooser = {
      ...snapshot(jobUrl, '', []),
      title: 'Rituals Careers',
      heading: '',
      text: '',
    };
    const delayedChooser = {
      ...snapshot(jobUrl, 'Choose how to apply', []),
      title: 'Rituals Careers',
      heading: 'Choose how to apply',
      links: [{ id: 'manual', text: 'Apply manually', href: manualUrl }],
    };
    const mountedApplication = {
      ...snapshot(manualUrl, 'Application', [{ id: 'apply', text: 'Apply', formId: 'application', frame: 0, disabled: false }]),
      title: 'Store Assistant | Rituals Careers',
      heading: 'Store Assistant',
      text: 'Store Assistant | Rituals Careers. Application',
      fields: [
        { id: 'first', label: 'First Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'last', label: 'Last Name', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'Email', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
        { id: 'cv', label: 'Resume / CV', kind: 'file', inputType: 'file', formId: 'application', frame: 0 },
      ],
    };
    const received = {
      ...snapshot(manualUrl, 'Thank you for your application.', []),
      fields: [],
      buttons: [],
    };
    const posting = snapshot(jobUrl, 'Store Assistant Rituals Apply', [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }]);
    let chooserPolls = 0;
    const f = fixture(chooser, posting, review, null, {
      applyUrl: jobUrl,
      postingUrl: jobUrl,
      manualUrl,
      manualSnapshot: mountedApplication,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      guardUrl: manualUrl,
      receiptSnapshot: received,
      onWait: (ms: number) => {
        if (ms !== 1000 || state.snapshot !== chooser) return;
        chooserPolls += 1;
        if (chooserPolls === 7) state.snapshot = delayedChooser;
      },
    });

    const result = await f.run();

    expect(chooserPolls).toBe(7);
    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
  });

  it('does not treat a pre-existing duplicate Workday Apply CTA as a mounted chooser', async () => {
    const jobUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const postingBeforeClick = snapshot(jobUrl, 'Store Assistant Rituals Apply', [
      { id: 'entry-top', text: 'Apply', href: jobUrl, frame: 0, disabled: false },
      { id: 'entry-bottom', text: 'Apply', href: jobUrl, frame: 0, disabled: false },
    ]);
    const unchangedPosting = snapshot(jobUrl, 'Store Assistant Rituals Apply', [
      { id: 'entry-top', text: 'Apply', href: jobUrl, frame: 0, disabled: false },
      { id: 'entry-bottom', text: 'Apply', href: jobUrl, frame: 0, disabled: false },
    ]);
    const f = fixture(unchangedPosting, postingBeforeClick, review, null, {
      applyUrl: jobUrl,
      postingUrl: jobUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      guardUrl: review.url,
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('does not treat a mutated pre-click Workday Apply CTA as a mounted chooser', async () => {
    const jobUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const postingBeforeClick = snapshot(jobUrl, 'Store Assistant Rituals Apply', [
      {
        id: 'entry', text: 'Apply', href: jobUrl, frame: 0, disabled: false,
        documentInstance: 'doc-1', controlInstance: 'control-1',
      },
    ]);
    const mutatedPosting = snapshot(jobUrl, 'Store Assistant Rituals Apply now', [
      {
        id: 'entry', text: 'Apply now', href: jobUrl, frame: 0, disabled: false,
        documentInstance: 'doc-1', controlInstance: 'control-1',
      },
    ]);
    const f = fixture(mutatedPosting, postingBeforeClick, review, null, {
      applyUrl: jobUrl,
      postingUrl: jobUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      guardUrl: review.url,
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('rejects a Workday surface that appears after the polled apply route becomes unbound', async () => {
    const postingUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const applyUrl = `${postingUrl}/apply`;
    const blankApply = {
      ...snapshot(applyUrl, '', []),
      title: 'Rituals Careers',
      heading: '',
      text: '',
    };
    const unboundSurface = {
      ...snapshot('https://rituals.wd3.myworkdayjobs.com/en-US/Rituals', 'Search for jobs', [
        { id: 'search', text: 'Search', formId: 'search', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'keywords', label: 'Search jobs', kind: 'text', inputType: 'text', formId: 'search', frame: 0 },
      ],
    };
    const posting = snapshot(postingUrl, 'Store Assistant Rituals Apply', [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }]);
    const polledUnboundSnapshots: string[] = [];
    state.onExtract = (current, stack) => {
      if (current.url === unboundSurface.url && stack.includes('waitForWorkdayApplicationSurface')) {
        polledUnboundSnapshots.push(current.url);
      }
    };
    const f = fixture(blankApply, posting, review, null, {
      applyUrl,
      postingUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      onWait: (ms: number) => {
        if (ms === 1000 && state.snapshot.url === applyUrl) state.snapshot = unboundSurface;
      },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(polledUnboundSnapshots).toEqual([]);
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('rejects an already-unbound Workday URL before adopting the empty apply snapshot', async () => {
    const postingUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033';
    const applyUrl = `${postingUrl}/apply`;
    const unboundUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals';
    const blankApply = {
      ...snapshot(applyUrl, '', []),
      title: 'Rituals Careers',
      heading: '',
      text: '',
    };
    const posting = snapshot(postingUrl, 'Store Assistant Rituals Apply', [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }]);
    const navigationDiagnostics: any[] = [];
    let currentUrl = postingUrl;
    let applicationStarted = false;
    const f = fixture(blankApply, posting, review, null, {
      applyUrl,
      postingUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      pageUrl: () => currentUrl,
      onPortalNavigationDiagnostic: (diagnostic: any) => {
        if (applicationStarted) navigationDiagnostics.push(diagnostic);
      },
      onOpenClick: () => { applicationStarted = true; currentUrl = unboundUrl; },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(navigationDiagnostics).toEqual([]);
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('rejects a Workday surface that becomes unbound during the pre-poll wait', async () => {
    const postingUrl = 'https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Zurich/Store-Assistant_R-19033/';
    const applyUrl = `${postingUrl}apply/`;
    const blankApply = {
      ...snapshot(applyUrl, '', []),
      title: 'Rituals Careers',
      heading: '',
      text: '',
    };
    const unboundSurface = {
      ...snapshot('https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/', 'Search for jobs', [
        { id: 'search', text: 'Search', formId: 'search', frame: 0, disabled: false },
      ]),
      fields: [
        { id: 'keywords', label: 'Search jobs', kind: 'text', inputType: 'text', formId: 'search', frame: 0 },
      ],
    };
    const posting = snapshot(postingUrl, 'Store Assistant Rituals Apply', [{ id: 'entry', text: 'Apply', frame: 0, disabled: false }]);
    const navigationDiagnostics: any[] = [];
    let applicationStarted = false;
    const f = fixture(blankApply, posting, review, null, {
      applyUrl,
      postingUrl,
      channelType: 'workday',
      job: { company: 'Rituals Cosmetics Switzerland', title: 'Store Assistant' },
      onPortalNavigationDiagnostic: (diagnostic: any) => {
        if (applicationStarted) navigationDiagnostics.push(diagnostic);
      },
      onOpenClick: () => { applicationStarted = true; },
      onWait: (ms: number) => {
        if (ms === 1000 && state.snapshot.url === applyUrl) state.snapshot = unboundSurface;
      },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(navigationDiagnostics).toEqual([]);
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('opens a source-proven SuccessFactors module from a language-only posting shell', async () => {
    const postingUrl = 'https://careers.helsana.ch/job/it-management-assistenz/1426391333/';
    const moduleUrl = 'https://career5.successfactors.eu/career?company=Helsana&career_job_req_id=34525&lang=de_DE&career_ns=job_application';
    const postingRouteProof = { via: 'successfactors', applyUrl: moduleUrl, postingUrl };
    const shell = snapshot(postingUrl, 'Helsana careers', [{ id: 'language', text: 'Sprache', chrome: true }]);
    const registration = {
      ...snapshot(moduleUrl, 'Create your account for Infrastructure Strategy Manager', [{ id: 'create', text: 'Bewerbungskonto erstellen' }]),
      fields: [
        { id: 'email', label: 'E-Mail-Adresse', kind: 'text', inputType: 'email', required: true },
        { id: 'first-name', label: 'Vorname', kind: 'text', required: true },
        { id: 'last-name', label: 'Nachname', kind: 'text', required: true },
      ],
    };
    const f = fixture(shell, null, review, null, {
      applyUrl: moduleUrl,
      postingUrl,
      postingRouteProof,
      applySnapshot: registration,
      channelType: 'successfactors',
      job: { company: 'Helsana', title },
    });

    const result = await f.run();

    expect(f.page.goto).toHaveBeenCalledWith(postingUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(f.page.goto).toHaveBeenCalledWith(moduleUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(result.event).toMatchObject({ type: 'submit_handoff' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  describe('Oerlikon Jobs2Web redirect replay', () => {
    const postingUrl = 'https://careers.oerlikon.com/job/senior-project-manager/2048/';
    const redirectedPostingUrl = 'https://careers.oerlikon.com/job/senior-project-manager/4723-en_US/';
    const moduleUrl = 'https://career5.successfactors.eu/career?company=OERLIKON&career_job_req_id=4723&lang=en_US&career_ns=job_application';
    const job = { company: 'Oerlikon', title: 'Senior Project Manager' };
    const postingRouteProof = { via: 'successfactors', applyUrl: moduleUrl, postingUrl };
    const buttons = [
      { id: 'alerts', text: 'Job Alerts Link', href: 'https://careers.oerlikon.com/job-alerts', chrome: true },
      { id: 'apply-now', text: 'Apply now', href: moduleUrl, section: job.title, frame: 0, disabled: false },
    ];
    const posting = snapshot(postingUrl, 'Oerlikon careers', buttons);
    const redirectedPosting = snapshot(redirectedPostingUrl, 'Oerlikon careers', buttons);
    const registration = {
      ...snapshot(moduleUrl, 'Sign in to continue your application', [{ id: 'sign-in', text: 'Sign in' }]),
      fields: [
        { id: 'email', label: 'Email address', kind: 'text', inputType: 'email', required: true },
        { id: 'password', label: 'Password', kind: 'text', inputType: 'password', required: true },
      ],
      passwordVisible: true,
    };

    function replay(proof?: any) {
      const applyNowClick = vi.fn(async () => { state.snapshot = registration; });
      const f = fixture(posting, null, review, null, {
        applyUrl: moduleUrl,
        postingUrl,
        postingRouteProof: proof,
        channelType: 'successfactors',
        job,
        applySnapshot: registration,
        onGoto: (url: string) => {
          if (url === postingUrl) state.snapshot = redirectedPosting;
        },
        buttonTransitions: { '[data-aa-id="apply-now"]': applyNowClick },
      });
      return { ...f, applyNowClick };
    }

    function customPostingReplay(proof?: any) {
      const customPosting = {
        ...snapshot(postingUrl, `${job.company} · ${job.title}`, buttons),
        title: job.title,
        heading: job.title,
      };
      const applyNowClick = vi.fn(async () => { state.snapshot = registration; });
      const f = fixture(customPosting, null, review, null, {
        applyUrl: moduleUrl,
        postingUrl,
        postingRouteProof: proof,
        channelType: 'successfactors',
        job,
        applySnapshot: registration,
        buttonTransitions: { '[data-aa-id="apply-now"]': applyNowClick },
      });
      return { ...f, applyNowClick };
    }

    function continuationReplay(continuationUrl: string, proof?: any, href = continuationUrl) {
      const continuationButtons = buttons.map(button => button.id === 'apply-now'
        ? { ...button, href, vacancyContext: `${job.company} · ${job.title}` }
        : button);
      const customPosting = {
        ...snapshot(postingUrl, `${job.company} · ${job.title}`, continuationButtons),
        title: job.title,
        heading: job.title,
      };
      const continuation = { ...registration, url: continuationUrl };
      const applyNowClick = vi.fn(async () => { state.snapshot = continuation; });
      const f = fixture(customPosting, null, review, null, {
        applyUrl: moduleUrl,
        postingUrl,
        postingRouteProof: proof,
        channelType: 'successfactors',
        job,
        applySnapshot: registration,
        buttonTransitions: { '[data-aa-id="apply-now"]': applyNowClick },
      });
      return { ...f, applyNowClick };
    }

    it.each([
      { kind: 'absent', proof: undefined },
      { kind: 'another posting', proof: { ...postingRouteProof, postingUrl: redirectedPostingUrl } },
      { kind: 'another requisition', proof: { ...postingRouteProof, applyUrl: moduleUrl.replace('4723', '4724') } },
    ])('stops at the posting when a no-href CTA has $kind proof', async ({ proof }) => {
      const tenantUrl = 'https://career5.successfactors.eu/careers?company=OERLIKON';
      const f = continuationReplay(tenantUrl, proof, '');

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_unbound' });
      expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual([postingUrl]);
      expect(state.snapshot.url).toBe(postingUrl);
      expect(f.applyNowClick).not.toHaveBeenCalled();
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
    });

    it.each([
      { tenant: 'OERLIKON', matches: true },
      { tenant: 'AnotherEmployer', matches: false },
    ])('checks the tenant after a proven no-href CTA lands on $tenant', async ({ tenant, matches }) => {
      const tenantUrl = `https://career5.successfactors.eu/careers?company=${tenant}`;
      const f = continuationReplay(tenantUrl, postingRouteProof, '');

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.applyNowClick).toHaveBeenCalledOnce();
      const visited = f.page.goto.mock.calls.map(([url]: [string]) => url);
      expect(visited[0]).toBe(postingUrl);
      if (matches) expect(visited).toEqual([postingUrl, moduleUrl]);
      else expect(visited).not.toContain(moduleUrl);
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });

    it.each(['', 'http://careers.oerlikon.com/job/senior-project-manager/2048/', moduleUrl, `${moduleUrl}#apply`])(
      'does not enter or recheck an unproven module without a safe posting (%s)',
      async (unavailablePosting) => {
        const f = fixture(posting, null, review, null, {
          applyUrl: moduleUrl,
          postingUrl: unavailablePosting,
          channelType: 'successfactors',
          job,
          applySnapshot: registration,
        });

        const result = await f.run();

        expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_unbound' });
        expect(f.page.goto).not.toHaveBeenCalled();
        expect(f.openClick).not.toHaveBeenCalled();
        expect(f.guard).not.toHaveBeenCalled();
        expect(f.click).not.toHaveBeenCalled();
      },
    );

    it.each([
      { kind: 'portalcareer requisition', applyUrl: 'https://career5.successfactors.eu/portalcareer?career_job_req_id=4723' },
      { kind: 'careers without requisition', applyUrl: 'https://career5.successfactors.eu/careers?company=OERLIKON' },
      { kind: 'duplicate requisition', applyUrl: `${moduleUrl}&CAREER_JOB_REQ_ID=4724` },
      { kind: 'module with alternate vacancy', applyUrl: `${moduleUrl}&jobid=4724` },
    ])('treats a supplied $kind URL as an unproven entry', async ({ applyUrl }) => {
      for (const [source, proof] of [[postingUrl, undefined], [postingUrl, postingRouteProof], ['', undefined]] as const) {
        const f = fixture(posting, null, review, null, {
          applyUrl,
          postingUrl: source,
          postingRouteProof: proof,
          channelType: 'successfactors',
          job,
          applySnapshot: registration,
        });

        const result = await f.run();

        expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_unbound' });
        expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual(source ? [source] : []);
        expect(f.openClick).not.toHaveBeenCalled();
        expect(f.guard).not.toHaveBeenCalled();
        expect(f.click).not.toHaveBeenCalled();
      }

      const launch = vi.fn();
      const preread = await readPortalRequirements({
        applyUrl, postingUrl, postingRouteProof, job, channelType: 'successfactors', launch,
      });
      expect(preread).toMatchObject({ handoff: 'posting_unbound' });
      expect(launch).not.toHaveBeenCalled();
    });

    it('opens the module only after the posting redirects to the proven requisition', async () => {
      const f = replay(postingRouteProof);

      const result = await f.run();

      expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual([postingUrl, moduleUrl]);
      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.applyNowClick).not.toHaveBeenCalled();
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });

    it('stops at the posting when the redirect has no requisition proof', async () => {
      const f = replay();

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual([postingUrl]);
      expect(f.applyNowClick).not.toHaveBeenCalled();
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });

    it('does not follow a custom-domain Apply now CTA from a matching numeric route without proof', async () => {
      const f = customPostingReplay();

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual([postingUrl]);
      expect(state.snapshot.url).toBe(postingUrl);
      expect(f.applyNowClick).not.toHaveBeenCalled();
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });

    it('follows the same custom-domain Apply now CTA only with matching route proof', async () => {
      const f = customPostingReplay(postingRouteProof);

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual([postingUrl]);
      expect(state.snapshot.url).toBe(moduleUrl);
      expect(f.applyNowClick).toHaveBeenCalledOnce();
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });

    it.each([
      { kind: 'portalcareer requisition', url: 'https://career5.successfactors.eu/portalcareer?career_job_req_id=4723' },
      { kind: 'careers tenant', url: 'https://career5.successfactors.eu/careers?company=OERLIKON' },
      { kind: 'careers module with matching job selector', url: 'https://career5.successfactors.eu/careers?company=OERLIKON&career_job_req_id=4723&job=4723' },
    ])('does not follow the $kind continuation without route proof', async ({ url }) => {
      const f = continuationReplay(url);

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.page.goto.mock.calls.map(([target]: [string]) => target)).toEqual([postingUrl]);
      expect(state.snapshot.url).toBe(postingUrl);
      expect(f.applyNowClick).not.toHaveBeenCalled();
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });

    it.each([
      'portalcareer?career_job_req_id=4724',
      'careers?company=OERLIKON&jobid=4724',
      'careers?company=OERLIKON&JoB=4724',
      'careers?company=OERLIKON&career_job_req_id=4723&jobId=4723&JOBID=4724',
      'portalcareer?career_job_req_id=4723&job=4723',
    ])('does not follow the continuation %s with an unproven vacancy selector', async (route) => {
      const continuation = `https://career5.successfactors.eu/${route}`;
      const f = continuationReplay(continuation, postingRouteProof);

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.applyNowClick).not.toHaveBeenCalled();
      expect(f.page.goto.mock.calls.map(([target]: [string]) => target)).toEqual([postingUrl, moduleUrl]);
      expect(state.snapshot.url).toBe(moduleUrl);
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });

    it.each([
      { kind: 'portalcareer requisition', url: 'https://career5.successfactors.eu/portalcareer?career_job_req_id=4723', opensModuleAfterContinuation: false },
      { kind: 'careers tenant', url: 'https://career5.successfactors.eu/careers?company=OERLIKON', opensModuleAfterContinuation: true },
      { kind: 'careers module with matching job selector', url: 'https://career5.successfactors.eu/careers?company=OERLIKON&career_job_req_id=4723&job=4723', opensModuleAfterContinuation: false },
    ])('follows the $kind continuation only with matching route proof', async ({ url, opensModuleAfterContinuation }) => {
      const f = continuationReplay(url, postingRouteProof);

      const result = await f.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff' });
      expect(f.page.goto.mock.calls.map(([target]: [string]) => target))
        .toEqual(opensModuleAfterContinuation ? [postingUrl, moduleUrl] : [postingUrl]);
      expect(state.snapshot.url).toBe(opensModuleAfterContinuation ? moduleUrl : url);
      expect(f.applyNowClick).toHaveBeenCalledOnce();
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
      expect(state.snapshot.fields.every((field: any) => !field.value)).toBe(true);
    });
  });

  it('clicks one duplicated custom-domain Postuler entry and continues to the bound SuccessFactors sign-in', async () => {
    const applyUrl = 'https://career55.sapsf.eu/career?company=Fixture&career_job_req_id=77123&career_ns=job_application';
    const postingUrl = 'https://jobs.fictional-employer.test/job/customer-success-manager/990021/';
    const postingRouteProof = { via: 'successfactors', applyUrl, postingUrl };
    const vacancyContext = 'Fictional Employer GmbH\nCustomer Success Manager';
    const posting = snapshot(postingUrl, 'Fictional Employer GmbH · Customer Success Manager · Rechercher les offres', [
      { id: 'apply-top', text: 'Postuler »»', vacancyContext, chrome: true },
      { id: 'apply-bottom', text: 'Postuler »»', vacancyContext, chrome: true },
      { id: 'alert', text: 'Créer une alerte', chrome: true },
      { id: 'profile', text: 'Mon profil de candidature', chrome: true },
    ]);
    const signInUrl = applyUrl;
    const signIn = {
      ...snapshot(signInUrl, 'Sign in to continue your application', [{ id: 'sign-in', text: 'Sign in' }]),
      fields: [
        { id: 'email', label: 'Email address', kind: 'text', inputType: 'email', required: true },
        { id: 'password', label: 'Password', kind: 'text', inputType: 'password', required: true },
      ],
      passwordVisible: true,
    };
    const pressed: string[] = [];
    const f = fixture(posting, null, review, null, {
      applyUrl,
      postingUrl,
      postingRouteProof,
      channelType: 'successfactors',
      job: { company: 'Fictional Employer GmbH', title: 'Customer Success Manager' },
      applySnapshot: posting,
      buttonTransitions: {
        '[data-aa-id="apply-top"]': async () => { pressed.push('apply-top'); state.snapshot = signIn; },
        '[data-aa-id="apply-bottom"]': async () => { pressed.push('apply-bottom'); state.snapshot = signIn; },
      },
    });

    const result = await f.run();

    expect(pressed).toEqual(['apply-top']);
    expect(result.event).toMatchObject({ type: 'submit_handoff' });
    expect(result.event.reason).not.toBe('application_stage_unknown');
    expect(state.snapshot.url).toBe(signInUrl);
    expect(result.evidence.stopReport.diagnostics.ctaHop).toBeGreaterThan(1);
    expect(result.evidence.stopReport.diagnostics).not.toHaveProperty('postClickObserved');
    expect(result.evidence.stopReport.diagnostics.postClickTarget).toBe('unknown');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('does not report a click when the selected SuccessFactors link only loads through href fallback', async () => {
    const applyUrl = 'https://career55.sapsf.eu/career?company=Fixture&career_job_req_id=77123&lang=de_DE&career_ns=job_application';
    const postingUrl = 'https://jobs.fictional-employer.test/job/customer-success-manager/990021/';
    const postingRouteProof = { via: 'successfactors', applyUrl, postingUrl };
    const posting = {
      ...snapshot(postingUrl, 'Fictional Employer GmbH · Customer Success Manager', []),
      links: [{ id: 'apply-link', text: 'Postuler »»', href: applyUrl, vacancyContext: 'Fictional Employer GmbH\nCustomer Success Manager' }],
    };
    const signIn = {
      ...snapshot(applyUrl, 'Sign in to continue your application', [{ id: 'sign-in', text: 'Sign in' }]),
      fields: [
        { id: 'email', label: 'Email address', kind: 'text', inputType: 'email', required: true },
        { id: 'password', label: 'Password', kind: 'text', inputType: 'password', required: true },
      ],
      passwordVisible: true,
    };
    const failedClick = vi.fn(async () => { throw new Error('synthetic click timeout'); });
    const f = fixture(posting, null, review, null, {
      applyUrl,
      postingUrl,
      postingRouteProof,
      channelType: 'successfactors',
      job: { company: 'Fictional Employer GmbH', title: 'Customer Success Manager' },
      applySnapshot: signIn,
      buttonTransitions: { '[data-aa-id="apply-link"]': failedClick },
    });

    const result = await f.run();

    expect(failedClick).toHaveBeenCalledOnce();
    expect(f.page.goto).toHaveBeenCalledWith(applyUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(result.event).toMatchObject({ type: 'submit_handoff' });
    expect(result.evidence.stopReport.diagnostics).not.toHaveProperty('postClickObserved');
    expect(result.evidence.stopReport.diagnostics.postClickTarget).toBe('unknown');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('does not click the duplicate custom-domain CTA when the first click leaves the posting unchanged', async () => {
    const applyUrl = 'https://career55.sapsf.eu/career?company=Fixture&career_job_req_id=77123&career_ns=job_application';
    const postingUrl = 'https://jobs.fictional-employer.test/job/customer-success-manager/990021/';
    const postingRouteProof = { via: 'successfactors', applyUrl, postingUrl };
    const vacancyContext = 'Fictional Employer GmbH\nCustomer Success Manager';
    const posting = snapshot(postingUrl, 'Fictional Employer GmbH · Customer Success Manager', [
      { id: 'apply-top', text: 'Postuler »»', vacancyContext, chrome: true },
      { id: 'apply-bottom', text: 'Postuler »»', vacancyContext, chrome: true },
      { id: 'alert', text: 'Créer une alerte', chrome: true },
      { id: 'profile', text: 'Mon profil de candidature', chrome: true },
    ]);
    const pressed: string[] = [];
    const f = fixture(posting, null, review, null, {
      applyUrl,
      postingUrl,
      postingRouteProof,
      channelType: 'successfactors',
      job: { company: 'Fictional Employer GmbH', title: 'Customer Success Manager' },
      applySnapshot: posting,
      buttonTransitions: {
        '[data-aa-id="apply-top"]': async () => { pressed.push('apply-top'); },
        '[data-aa-id="apply-bottom"]': async () => { pressed.push('apply-bottom'); },
      },
    });

    const result = await f.run();

    expect(pressed).toEqual(['apply-top']);
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
  });

  it('opens a Career Site Builder Apply dropdown and its own menu entry instead of stopping as an unknown stage', async () => {
    // Synthetic shape of order s2Tbwwjd's posting: two identical «Jetzt
    // bewerben» disclosure toggles, a menu with the manual entry and LinkedIn.
    const postingUrl = 'https://careers.helsana.ch/job/Synthetic-Role/123/';
    const signInUrl = 'https://career5.successfactors.eu/careers?company=synthetic';
    const context = `${title} · Jetzt bewerben`;
    const toggles = [
      { id: 'toggle-top', text: 'Jetzt bewerben', popup: true, section: title, context },
      { id: 'toggle-bottom', text: 'Jetzt bewerben', popup: true, section: title, context },
    ];
    const posting = snapshot(postingUrl, 'Helsana careers', toggles);
    const menu = {
      ...posting,
      buttons: [toggles[0],
        { id: 'manual', text: 'Jetzt bewerben', menuItem: true, href: `${postingUrl}#`, section: title, context: title,
          applicationScopeId: 'application-scope', sectionGroupId: 'application-menu', sectionGroup: 'Application menu' },
        { id: 'linkedin', text: 'Apply with LinkedIn', menuItem: true, href: `${postingUrl}#`, section: title, context: title },
        toggles[1]],
    };
    const signIn = {
      ...snapshot(signInUrl, 'Anmelden', [{ id: 'sign-in', text: 'Anmelden' }]),
      fields: [
        { id: 'email', label: 'E-Mail-Adresse:*', kind: 'text', inputType: 'text', required: true },
        { id: 'password', label: 'Kennwort:*', kind: 'text', inputType: 'password', required: true },
      ],
      passwordVisible: true,
    };
    const pressed: string[] = [];
    const agentPages = new Map([
      [postingUrl, [toggles[0]]],
      [postingUrl + '#menu', menu.buttons],
      [signInUrl, signIn.buttons],
    ]);
    const action = (ref: string) => ({
      ref, action: 'click', value: '', document: 'none', question: '', context: '', answer: '', source: 'widget', evidence: '',
    });
    const f = fixture(posting, null, review, null, {
      applyUrl: postingUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'Helsana', title },
      agentSnapshot: (current: any) => {
        if (current === posting) return '- button "Jetzt bewerben" [ref=e0]';
        if (current === menu) return menu.buttons.map((button, index) => `- button "${button.text}" [ref=e${index}]`).join('\n');
        return '- textbox "E-Mail-Adresse" [ref=e0]\n- textbox "Kennwort" [ref=e1]';
      },
      agentControl: (current: any, ref: string) => {
        const index = Number(ref.slice(1));
        const controls = current === posting ? agentPages.get(postingUrl)! : current === menu ? agentPages.get(postingUrl + '#menu')! : [];
        const control = controls[index];
        if (!control) return null;
        return {
          selector: `[data-aa-id="${control.id}"]`,
          info: { name: control.text, labelName: '', otp: false, button: true, tag: 'button', inputType: 'button',
            editable: false, inList: false, inForm: false, href: control.href || '', submits: false,
            authForm: false, leaves: Boolean(control.href && !control.href.startsWith('#')), disabled: false },
        };
      },
      buttonTransitions: {
        '[data-aa-id="toggle-top"]': async () => { pressed.push('toggle-top'); state.snapshot = menu; },
        '[data-aa-id="manual"]': async () => { pressed.push('manual'); state.snapshot = signIn; },
        '[data-aa-id="linkedin"]': async () => { pressed.push('linkedin'); },
        '[data-aa-id="toggle-bottom"]': async () => { pressed.push('toggle-bottom'); },
      },
    });
    f.codex
      .mockResolvedValueOnce({ status: 'ACT', reason: '', actions: [action('e0')], advanceRef: '', submitRef: '', questions: [] })
      .mockResolvedValueOnce({ status: 'ACT', reason: '', actions: [action('e1')], advanceRef: '', submitRef: '', questions: [] })
      .mockResolvedValueOnce({ status: 'ACCOUNT_STEP', reason: '', actions: [], advanceRef: '', submitRef: '', questions: [] });

    const result = await f.run();

    expect(pressed.slice(0, 2)).toEqual(['toggle-top', 'manual']);
    expect(pressed).not.toContain('linkedin');
    // The paid listing and its single manual menu item are resolved by the
    // deterministic entry path. The missing account credentials are handed to
    // the existing auth flow without asking the model to invent them.
    expect(f.codex).not.toHaveBeenCalled();
    expect(result.event.type).toBe('submit_handoff');
    expect(state.snapshot.url).toBe(signInUrl);
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps a source-proven SuccessFactors module ahead of a Career Site Builder Apply dropdown', async () => {
    const postingUrl = 'https://careers.helsana.ch/job/it-management-assistenz/1426391333/';
    const moduleUrl = 'https://career5.successfactors.eu/career?company=Helsana&career_job_req_id=34525&lang=de_DE&career_ns=job_application';
    const postingRouteProof = { via: 'successfactors', applyUrl: moduleUrl, postingUrl };
    const context = `${title} · Jetzt bewerben`;
    const shell = snapshot(postingUrl, 'Helsana careers', [
      { id: 'toggle-top', text: 'Jetzt bewerben', popup: true, section: title, context },
      { id: 'toggle-bottom', text: 'Jetzt bewerben', popup: true, section: title, context },
    ]);
    const registration = {
      ...snapshot(moduleUrl, 'Create your account for Infrastructure Strategy Manager', [{ id: 'create', text: 'Bewerbungskonto erstellen' }]),
      fields: [
        { id: 'email', label: 'E-Mail-Adresse', kind: 'text', inputType: 'email', required: true },
        { id: 'first-name', label: 'Vorname', kind: 'text', required: true },
        { id: 'last-name', label: 'Nachname', kind: 'text', required: true },
      ],
    };
    const pressed: string[] = [];
    const f = fixture(shell, null, review, null, {
      applyUrl: moduleUrl,
      postingUrl,
      postingRouteProof,
      applySnapshot: registration,
      channelType: 'successfactors',
      job: { company: 'Helsana', title },
      buttonTransitions: {
        '[data-aa-id="toggle-top"]': async () => { pressed.push('toggle-top'); },
        '[data-aa-id="toggle-bottom"]': async () => { pressed.push('toggle-bottom'); },
      },
    });

    const result = await f.run();

    expect(f.page.goto).toHaveBeenCalledWith(moduleUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(pressed).toEqual([]);
    expect(result.event).toMatchObject({ type: 'submit_handoff' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('rejects a unique external Apply control that conflicts with the posting proof', async () => {
    const postingUrl = 'https://careers.helsana.ch/job/it-management-assistenz/1426391333/';
    const moduleUrl = 'https://career5.successfactors.eu/career?company=Helsana&career_job_req_id=34525&lang=de_DE&career_ns=job_application';
    const otherModuleUrl = 'https://career5.successfactors.eu/career?company=Helsana&career_job_req_id=34526&lang=de_DE&career_ns=job_application';
    const postingRouteProof = { via: 'successfactors', applyUrl: moduleUrl, postingUrl };
    const shell = snapshot(postingUrl, 'Helsana careers', [{ id: 'wrong-apply', text: 'Jetzt bewerben', href: otherModuleUrl }]);
    const registration = {
      ...snapshot(moduleUrl, 'Create your account for Infrastructure Strategy Manager', [{ id: 'create', text: 'Bewerbungskonto erstellen' }]),
      fields: [
        { id: 'email', label: 'E-Mail-Adresse', kind: 'text', inputType: 'email', required: true },
        { id: 'first-name', label: 'Vorname', kind: 'text', required: true },
        { id: 'last-name', label: 'Nachname', kind: 'text', required: true },
      ],
    };
    const f = fixture(shell, null, review, null, {
      applyUrl: moduleUrl,
      postingUrl,
      postingRouteProof,
      applySnapshot: registration,
      channelType: 'successfactors',
      job: { company: 'Helsana', title },
    });

    const result = await f.run();

    expect(f.page.goto).toHaveBeenCalledWith(moduleUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(f.page.goto).not.toHaveBeenCalledWith(otherModuleUrl, expect.anything());
    expect(result.event).toMatchObject({ type: 'submit_handoff' });
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('binds a localized TalentSoft heading to the paid posting URL, not the mutable application URL', async () => {
    const role = 'Gesamtverantwortliche/r Kundeninformation (60-100%)';
    const applyUrl = 'https://rhb-career.talent-soft.com/mein-portal/mein-lebenslauf-fuer-meine-bewerbung-fuer-gesamtverantwortliche-r-kundeninformation-60-100-_2233.aspx?ApplicationType=OfferApplication';
    const paidPostingUrl = applyUrl.replace('_2233.aspx', '_2234.aspx').replace('?ApplicationType=OfferApplication', '?source=paid-posting');
    const form = {
      ...snapshot(applyUrl, `Rhätische Bahn - Meine Bewerbung absenden\n${role}\nSie können nun Ihren Lebenslauf hochladen.`, [
        { id: 'next', text: 'Weiter' },
      ]),
      title: 'My application',
      fields: [{ id: 'cv', label: 'Lebenslauf', kind: 'file', inputType: 'file', required: true }],
    };
    const f = fixture(form, form, review, null, {
      applyUrl,
      postingUrl: paidPostingUrl,
      pageHeading: 'Rhätische Bahn - Meine Bewerbung absenden',
      job: { company: 'Ferrovia Retica (RhB)', title: role },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(result.evidence.postingMatch).toBe('mismatch');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('rejects an ambiguous TalentSoft heading set before arming the final submit', async () => {
    const role = 'Senior Engineer';
    const applyUrl = 'https://rhb-career.talent-soft.com/job/fixture_2233.aspx';
    const form = {
      ...snapshot(applyUrl, `${role}\nPlease complete your application.`, [
        { id: 'next', text: 'Continue' },
      ]),
      title: 'My application',
      fields: [{ id: 'cv', label: 'CV', kind: 'file', inputType: 'file', required: true }],
    };
    const f = fixture(form, form, review, null, {
      applyUrl,
      postingUrl: applyUrl,
      pageHeadings: ['Rhätische Bahn - My application', 'Other Resort - My application'],
      job: { company: 'Ferrovia Retica (RhB)', title: role },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(result.evidence.postingMatch).toBe('mismatch');
    expect(result.evidence.formMatchDiagnostics?.guard).toBe('heading_conflict');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('rejects a generic TalentSoft form whose requisition ID differs from the paid posting', async () => {
    const role = 'Senior Engineer';
    const paidPostingUrl = 'https://rhb-career.talent-soft.com/job/fixture_2233.aspx';
    const applyUrl = paidPostingUrl.replace('_2233.aspx', '_2234.aspx');
    const form = {
      ...snapshot(applyUrl, `${role}\nPlease complete your application.`, [
        { id: 'next', text: 'Continue' },
      ]),
      title: 'My application',
      fields: [{ id: 'cv', label: 'CV', kind: 'file', inputType: 'file', required: true }],
    };
    const f = fixture(form, form, review, null, {
      applyUrl,
      postingUrl: paidPostingUrl,
      pageHeadings: [],
      job: { company: 'Ferrovia Retica (RhB)', title: role },
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(result.evidence.postingMatch).toBe('mismatch');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('hands off the issue 17251 language-only shell without asking the candidate or guessing an apply URL', async () => {
    // Synthetic route; the issue preserves only /job/*/* and Sprache.
    const postingUrl = 'https://jobs.stadt-zuerich.ch/job/Synthetic-Role/42/';
    const shell = snapshot(postingUrl, 'Sprache', [{ id: 'language', text: 'Sprache', chrome: true }]);
    const f = fixture(shell, null, review, null, {
      applyUrl: postingUrl, postingUrl, channelType: 'successfactors',
      job: { title },
    });

    f.page.ariaSnapshot = async () => '- button "Sprache" [ref=e0]';
    f.codex.mockResolvedValue({ status: 'PARKED', reason: 'PARKED: no_job_entry', actions: [], advanceRef: '', submitRef: '', questions: [] });
    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(f.codex).toHaveBeenCalledOnce();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.page.goto.mock.calls.every(([url]: [string]) => url === postingUrl)).toBe(true);
  });

  it('stops if the verified SuccessFactors apply route redirects away from the posting ID', async () => {
    const postingUrl = 'https://jobs.stadt-zuerich.ch/job/Application-Manager/1373719857/';
    const cityApplyUrl = 'https://jobs.stadt-zuerich.ch/talentcommunity/apply/1373719857/?locale=de_DE';
    const shell = { ...snapshot(postingUrl, 'Sprache', [{ id: 'language', text: 'Sprache', chrome: true }]) };
    const genericLanding = snapshot('https://jobs.stadt-zuerich.ch/de/jobs.html', 'Job search', [{ id: 'language', text: 'Sprache', chrome: true }]);
    const f = fixture(shell, null, review, null, {
      applyUrl: cityApplyUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'Stadt Zürich', title: 'Application Manager' },
      applySnapshot: genericLanding,
    });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(result.evidence.stopReport.diagnostics).not.toHaveProperty('postClickObserved');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('hands off an exhausted pre-dispatch intermediate click with encrypted diagnostic evidence', async () => {
    state.snapshot = snapshot(applyUrl, 'Application step. Continue to the next part of the form.', [
      { id: 'step-next', text: 'Continue', formId: 'application', frame: 0, disabled: false },
    ]);
    state.snapshot.fields = [{ id: 'cv', kind: 'file', inputType: 'file', label: 'CV', required: false, formId: 'application', frame: 0 }];
    const clickTimeout = Object.assign(new Error('Timeout 6000ms exceeded waiting for locator'), {
      code: 'locator.click: Timeout 6000ms exceeded',
    });
    const candidates = { count: async () => 0, nth: () => null };
    const page: any = {
      url: () => state.snapshot.url,
      title: async () => title,
      frames: () => [page],
      mainFrame: () => page,
      goto: vi.fn(async () => ({ status: () => 200 })),
      evaluate: async (fn: Function) => {
        const source = String(fn);
        if (source.includes('navigator.userAgent')) return 'Chrome';
        if (source.includes('document.body')) return state.snapshot.text;
        return false;
      },
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      screenshot: async () => Buffer.from('fixture'),
      locator: vi.fn(() => ({
        count: async () => 0,
        nth: () => ({ click: vi.fn().mockRejectedValue(clickTimeout) }),
        first: () => ({ click: vi.fn().mockRejectedValue(clickTimeout) }),
      })),
      getByRole: vi.fn(() => candidates),
    };
    const context: any = { route: async () => {}, waitForEvent: async () => null, newPage: async () => page, close: async () => {} };
    const browser = { newContext: async () => context, close: async () => {}, version: () => '151' };

    const result = await submitViaPortal({
      applyUrl, job: { title }, language: 'en', candidate: { identity: {}, profile: {} }, files: {},
      skipPostingCheck: true, maxSteps: 2, codex: vi.fn(), launch: async () => browser,
    });

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(result.evidence.controlClickFailure).toEqual({ stage: 'intermediate', outcome: 'pre_dispatch' });
    expect(result.evidence.stopReport.reason).toBe('portal_control_click_unresolved');
    expect(result.evidence.stopReport.diagnostics).toMatchObject({
      pageClass: expect.stringMatching(/^(?:form|account|posting|search|receipt|unknown)$/),
      routeClass: expect.stringMatching(/^(?:application|account|posting|search|other|unknown)$/),
      postingOwnership: expect.stringMatching(/^(?:bound|unbound|mismatch|unknown)$/),
      ctaBinding: expect.stringMatching(/^(?:bound|unbound|ambiguous|not_evaluated|unknown)$/),
      ctaHop: expect.any(Number),
      ctaPhase: expect.stringMatching(/^(?:cookie_check|entry_selection|after_click|direct_route|unknown)$/),
      postClickTarget: expect.stringMatching(/^(?:selected_posting|bound_application|mismatch|unknown)$/),
      fieldCount: expect.any(Number),
      buttonCount: expect.any(Number),
      errorCount: expect.any(Number),
      ctaCandidateCount: expect.any(Number),
      ctaOwnedCount: expect.any(Number),
      ctaConflictCount: expect.any(Number),
      ctaAmbiguousCount: expect.any(Number),
    });
    expect(result.evidence.stopReport.diagnostics.ctaCandidateCount).toBeLessThanOrEqual(30);
    expect(result.evidence.stopReport.diagnostics.ctaConflictCount).toBeLessThanOrEqual(30);
    expect(result.evidence.stopReport.diagnostics).not.toHaveProperty('postClickObserved');
    expect(JSON.stringify(result.evidence.stopReport.diagnostics)).not.toContain(applyUrl);
    expect(result.evidence.finalOutcomes).toBeUndefined();
  });

  it('stops on an explicit posting region restriction before clicking its Apply control', async () => {
    const blockedPosting = snapshot(applyUrl,
      'Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen.',
      [{ id: 'details', text: 'Mehr erfahren', href: '', disabled: false }]);
    const f = fixture(blockedPosting);

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_region_unsupported' });
    expect(f.openClick).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('passes Yellowshark regional copy when its cookie dialog leaves an application entry', async () => {
    const yellowsharkPosting = snapshot(applyUrl,
      'Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen. Einreichen deiner Bewerbung in 10 Minuten.',
      [
        { id: 'close', text: 'Close dialog', chrome: true, cookieSurface: 'banner', cookieContextId: 'yellowshark', disabled: false },
        { id: 'accept', text: 'Alle akzeptieren', cookieSurface: 'banner', cookieContextId: 'yellowshark', context: 'Cookie consent', disabled: false },
        { id: 'reject', text: 'Ablehnen', cookieSurface: 'banner', cookieContextId: 'yellowshark', context: 'Cookie consent', disabled: false },
        { id: 'settings', text: 'Einstellungen anzeigen', cookieSurface: 'banner', cookieContextId: 'yellowshark', context: 'Cookie consent', disabled: false },
        { id: 'apply', text: 'JETZT BEWERBEN', section: title, context: 'Job ID: 42', disabled: false },
      ]);
    yellowsharkPosting.dialogs = [{ dialogId: 'd1' }];
    yellowsharkPosting.buttons.slice(0, 4).forEach((button: any) => { button.dialog = true; button.dialogId = 'd1'; });
    const afterCookie = {
      ...yellowsharkPosting,
      dialogs: [],
      buttons: [yellowsharkPosting.buttons.at(-1)],
    };
    const f = fixture(yellowsharkPosting, null, review, null, {
      buttonTransitions: {
        '[data-aa-id="reject"]': async () => { state.snapshot = afterCookie; },
        '[data-aa-id="apply"]': async () => { state.snapshot = profile; },
      },
    });

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
  });

  // Order 1EpmkrDu (Yellowshark, 2026-11-04/06): the employer geolocates the
  // runner's IP. With the notice, its Apply control is greyed out and never
  // responds; 6 of 19 runs got no notice and reached the form.
  const regionNotice = 'Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen.';
  const deadApplyClick = () => Promise.reject(new Error(
    'locator.click: Timeout 6000ms exceeded.\nCall log:\n  - waiting for locator(\'[data-aa-id="apply"]\').first()',
  ));

  it('reports the regional gate, not a dead click, when the notice stays and its Apply control never responds', async () => {
    const gated = snapshot(applyUrl, regionNotice,
      [{ id: 'apply', text: 'JETZT BEWERBEN', section: title, context: 'Job ID: 42', disabled: false }]);
    const f = fixture(gated, null, review, null, { buttonTransitions: { '[data-aa-id="apply"]': deadApplyClick } });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_region_unsupported' });
    // No fix issue: the gate is on the runner's IP and the retry ladder owns it; the screenshot stays in the evidence.
    expect(result.evidence.stopReport).toBeUndefined();
    expect(result.evidence.handoffScreenshot).toBeTruthy();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps a dead Apply click as a control stop when the posting states no regional gate', async () => {
    const ungated = snapshot(applyUrl, 'Senden Sie Ihre Bewerbung in 3 einfachen Schritten.',
      [{ id: 'apply', text: 'JETZT BEWERBEN', section: title, context: 'Job ID: 42', disabled: false }]);
    const f = fixture(ungated, null, review, null, { buttonTransitions: { '[data-aa-id="apply"]': deadApplyClick } });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(f.guard).not.toHaveBeenCalled();
  });

  it('resolves the explicit cookie choice before checking the Yellowshark posting identity', async () => {
    const postingUrl = 'https://jobs.yellowshark.com/job/example/?jobId=42';
    const cookieDialog = snapshot(postingUrl,
      'Dialog schliessen Alle akzeptieren Ablehnen Einstellungen anzeigen JETZT BEWERBEN',
      [
        { id: 'close', text: 'Dialog schliessen', chrome: true, cookieSurface: 'banner', cookieContextId: 'yellowshark', disabled: false },
        { id: 'accept', text: 'Alle akzeptieren', cookieSurface: 'banner', cookieContextId: 'yellowshark', context: 'Cookie consent', disabled: false },
        { id: 'reject', text: 'Ablehnen', cookieSurface: 'banner', cookieContextId: 'yellowshark', context: 'Cookie consent', disabled: false },
        { id: 'settings', text: 'Einstellungen anzeigen', cookieSurface: 'banner', cookieContextId: 'yellowshark', context: 'Cookie consent', disabled: false },
        { id: 'apply', text: 'JETZT BEWERBEN', section: title, context: 'Job ID: 42', disabled: false },
      ]);
    cookieDialog.title = 'Dialog schliessen';
    cookieDialog.dialogs = [{ dialogId: 'yellowshark' }];
    cookieDialog.buttons.slice(0, 4).forEach((button: any) => { button.dialog = true; button.dialogId = 'yellowshark'; });
    const visiblePosting = snapshot(postingUrl, 'Yellowshark AG · Infrastructure Strategy Manager', [
      { id: 'apply', text: 'JETZT BEWERBEN', section: title, context: 'Yellowshark AG — Infrastructure Strategy Manager · Job ID: 42', disabled: false },
    ]);
    visiblePosting.title = 'Yellowshark AG — Infrastructure Strategy Manager';
    // The fixture halts at a CAPTCHA after the owned Apply control; it must
    // never arm the final submit guard or click the final button.
    const captchaPage = { ...snapshot('https://jobs.yellowshark.com/application/', 'Verification required', []), captcha: true };
    const applyClicked = vi.fn(async () => { state.snapshot = captchaPage; });
    const f = fixture(cookieDialog, null, review, null, {
      applyUrl: postingUrl,
      postingUrl,
      job: { company: 'Yellowshark AG', title },
      agentSnapshot: (current: any) => current.buttons.map((button: any, index: number) => `- button "${button.text}" [ref=e${index}]`).join('\n'),
      agentControl: (current: any, ref: string) => {
        const control = current.buttons[Number(ref.slice(1))];
        if (!control) return null;
        return {
          selector: `[data-aa-id="${control.id}"]`,
          info: { name: control.text, labelName: '', otp: false, button: true, tag: 'button', inputType: 'button',
            editable: false, inList: false, inForm: false, href: control.href || '', submits: false,
            authForm: false, leaves: false, disabled: Boolean(control.disabled) },
        };
      },
      buttonTransitions: {
        '[data-aa-id="reject"]': async () => { state.snapshot = visiblePosting; },
        '[data-aa-id="apply"]': applyClicked,
      },
    });
    f.codex
      .mockResolvedValueOnce({ status: 'ACT', reason: '', actions: [{ ref: 'e0', action: 'click', value: '', document: 'none', question: '', context: '', answer: '', source: 'widget', evidence: '' }], advanceRef: '', submitRef: '', questions: [] })
      .mockResolvedValueOnce({ status: 'PARKED', reason: 'PARKED: challenge', actions: [], advanceRef: '', submitRef: '', questions: [] });

    const result = await f.run();

    expect(result.event.type).toBe('submit_handoff');
    expect(['captcha', 'captcha_present']).toContain(result.event.reason);
    expect(applyClicked).toHaveBeenCalledOnce();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  describe('a page with no application field and no posting id', () => {
    const postingUrl = 'https://jobs.example.test/job/synthetic-role/42/';
    const entry = { id: 'posting-apply', text: 'Apply now', frame: 0 };
    const selectedPosting = { ...snapshot(postingUrl, 'Career opportunities', [entry]), title: 'Careers', text: 'Career opportunities' };
    const hub = { ...snapshot('https://jobs.example.test/', 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [{ id: 'commit', text: 'Apply' }]), title: 'Jobs' };
    const build = (afterEntry: (url: string) => any) => {
      const f = fixture(hub, selectedPosting, review, null, { applyUrl: postingUrl, postingUrl, job: { company: 'Example Employer', title: 'Synthetic Role' }, portalReplay: true, portalReplayFenceInstalled: true, portalReplayMetrics: { finalClickAttempts: 0 } });
      const initialGoto = f.page.goto.getMockImplementation()!;
      let calls = 0;
      f.page.goto.mockImplementation(async (url: string, opts: any) => {
        calls += 1;
        const response = await initialGoto(url, opts);
        if (calls > 1) { const next = afterEntry(url); state.snapshot = next.snapshot; return { status: () => next.status }; }
        return response;
      });
      return f;
    };

    it('ends as posting_closed when the order posting address is gone', async () => {
      const gone = { ...snapshot('https://jobs.example.test/errorpage/?errortype=Exception', 'x', []), title: 'Error', text: 'x' };
      const f = build(() => ({ snapshot: gone, status: 200 }));
      const result = await f.run();
      expect(result.event).toMatchObject({ type: 'posting_closed', reason: 'expired_url' });
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
    });

    it('does not close on a hub that says another job is filled: the order address alone decides', async () => {
      const filledHub = { ...snapshot('https://jobs.example.test/', 'This position has been filled. Other roles: Please review the information below. Once you have reviewed, please select Submit to finalise your application.', [{ id: 'commit', text: 'Apply' }]), title: 'Jobs', text: 'This position has been filled. Other roles: Please review the information below.' };
      const live = { ...snapshot(postingUrl, `Synthetic Role ${'details '.repeat(200)}`, [{ id: 'x', text: 'Language' }]), title: 'Synthetic Role', text: `Synthetic Role ${'details '.repeat(200)}` };
      const f = fixture(filledHub, selectedPosting, review, null, { applyUrl: postingUrl, postingUrl, job: { company: 'Example Employer', title: 'Synthetic Role' }, portalReplay: true, portalReplayFenceInstalled: true, portalReplayMetrics: { finalClickAttempts: 0 } });
      const initialGoto = f.page.goto.getMockImplementation()!;
      let calls = 0;
      f.page.goto.mockImplementation(async (url: string, opts: any) => {
        calls += 1;
        const response = await initialGoto(url, opts);
        if (calls > 1) { state.snapshot = live; return { status: () => 200 }; }
        return response;
      });
      const result = await f.run();
      expect(result.event.type).not.toBe('posting_closed');
      expect(result.event.type).toBe('submit_handoff');
      expect(result.evidence.unboundPostingRecheck).toMatchObject({ reentered: true });
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
    });

    it('re-enters a live posting once, then keeps the stop with the diagnostic', async () => {
      const live = { ...snapshot(postingUrl, `Synthetic Role ${'details '.repeat(200)}`, [{ id: 'x', text: 'Language' }]), title: 'Synthetic Role', text: `Synthetic Role ${'details '.repeat(200)}` };
      const f = build(() => ({ snapshot: live, status: 200 }));
      const result = await f.run();
      expect(result.event.type).not.toBe('posting_closed');
      const reentries = f.page.goto.mock.calls.filter((call: any[]) => call[0] === postingUrl).length;
      expect(reentries).toBeLessThanOrEqual(2);
      expect(result.event.type).toBe('submit_handoff');
      expect(result.evidence.unboundPostingRecheck).toMatchObject({ reentered: true });
      expect(f.guard).not.toHaveBeenCalled();
      expect(f.click).not.toHaveBeenCalled();
    });
  });

  it('does not inherit posting identity from a selected posting Apply click into a talent pool', async () => {
    const postingUrl = 'https://jobs.example.test/job/synthetic-role/42/';
    const entry = { id: 'posting-apply', text: 'Apply now', frame: 0 };
    const selectedPosting = {
      ...snapshot(postingUrl, 'Career opportunities', [entry]),
      title: 'Careers',
      text: 'Career opportunities',
    };
    const talentPool = {
      ...snapshot('https://jobs.example.test/talent-community/', 'Join our talent pool for future opportunities.', []),
      title: 'Talent Pool',
      text: 'Join our talent pool for future opportunities.',
      fields: [{ id: 'email', kind: 'text', inputType: 'email', label: 'Email', required: true, formId: 'application', frame: 0 }],
    };
    const metrics = { finalClickAttempts: 0 };
    const f = fixture(talentPool, selectedPosting, review, null, {
      applyUrl: postingUrl,
      postingUrl,
      job: { company: 'Example Employer', title: 'Synthetic Role' },
      portalReplay: true,
      portalReplayFenceInstalled: true,
      portalReplayMetrics: metrics,
    });

    const result = await f.run();

    expect(f.openClick).toHaveBeenCalledOnce();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_unbound' });
    expect(result.evidence.postingMatch).toBe('mismatch');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(metrics.finalClickAttempts).toBe(0);
  });

  it('keeps a regional notice terminal for an unrelated job-card application CTA', async () => {
    const unrelatedCta = snapshot(applyUrl,
      'Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen.',
      [{ id: 'other-apply', text: 'JETZT BEWERBEN', section: 'Senior Data Analyst', disabled: false }]);
    const f = fixture(unrelatedCta);

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_region_unsupported' });
    expect(f.openClick).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  describe('a final click that only opens the final review (Deloitte Avature, order JvKpYedw)', () => {
    const summaryUrl = 'https://careers.example/Careers/ApplicationSummary?jobId=42';
    const reviewText = 'Please review the information below. Once you have reviewed, please select Submit to finalise your application.';
    const summary = snapshot(summaryUrl, reviewText, [{ id: 'final', text: 'Apply' }]);
    const recap = snapshot('https://careers.example/Careers/ApplicationRecap?jobId=42', reviewText, [{ id: 'again', text: 'Apply' }]);

    function reviewHarness(transitions: Record<string, () => void>) {
      state.snapshot = review;
      const clicks: string[] = [];
      const page: any = {
        url: () => state.snapshot.url, title: async () => title, frames: () => [page], mainFrame: () => page,
        goto: vi.fn(async () => ({ status: () => 200 })),
        evaluate: async (fn: Function) => {
          const source = String(fn);
          if (source.includes('navigator.userAgent')) return 'Chrome';
          return source.includes('document.body') ? state.snapshot.text : false;
        },
        waitForLoadState: async () => {}, waitForTimeout: async () => {}, screenshot: async () => Buffer.from('fixture'),
        getByRole: () => ({ count: async () => 0, filter: () => ({ first: () => ({ waitFor: async () => { throw new Error('not visible'); } }) }) }),
        locator: (selector: string) => ({
          count: async () => 0,
          first: () => ({
            click: async () => { clicks.push(selector); transitions[selector]?.(); },
            evaluate: async (_fn: Function, argument: any) => ({ ok: true, contractJson: JSON.stringify(argument) }),
          }),
        }),
      };
      const browser = { newContext: async () => ({ route: async () => {}, waitForEvent: async () => null, newPage: async () => page, close: async () => {} }), close: async () => {}, version: () => '151' };
      const guard = vi.fn(async () => {});
      const confirmedNotSent = vi.fn(async () => {});
      const run = () => submitViaPortal({
        applyUrl, job: { title }, language: 'en', candidate: { identity: {}, profile: {} }, files: {},
        codex: vi.fn(), launch: async () => browser, onBeforeSubmit: guard, onConfirmedNotSent: confirmedNotSent,
      });
      return { run, guard, confirmedNotSent, clicks };
    }

    it('releases the claim as not sent, then guards and confirms the review’s own final button', async () => {
      const h = reviewHarness({
        '[data-aa-id="commit"]': () => { state.snapshot = summary; },
        '[data-aa-id="final"]': () => { state.snapshot = receipt; },
      });

      const result = await h.run();

      expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
      expect(result.evidence.finalOutcomes).toEqual(['review_pending', 'confirmed']);
      expect(h.clicks).toEqual(['[data-aa-id="commit"]', '[data-aa-id="final"]']);
      expect(h.guard).toHaveBeenCalledTimes(2);
      expect(h.confirmedNotSent).toHaveBeenCalledOnce();
      expect(h.confirmedNotSent).toHaveBeenCalledWith({ reason: 'portal_review_pending' });
      // The first claim is released before the review's button is armed.
      expect(h.confirmedNotSent.mock.invocationCallOrder[0]).toBeLessThan(h.guard.mock.invocationCallOrder[1]);
    });

    it('hands off, released, when the review keeps opening another review', async () => {
      const h = reviewHarness({
        '[data-aa-id="commit"]': () => { state.snapshot = summary; },
        '[data-aa-id="final"]': () => { state.snapshot = recap; },
      });

      const result = await h.run();

      expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
      expect(result.evidence.finalOutcomes).toEqual(['review_pending', 'review_pending']);
      expect(h.clicks).toEqual(['[data-aa-id="commit"]', '[data-aa-id="final"]']);
      expect(h.confirmedNotSent).toHaveBeenCalledTimes(2);
    });

    it('reads a final review only on another page of the same posting', () => {
      const context = { applyUrl, submissionUrl: reviewUrl, job: { title } };
      expect(advancedToFinalReview(summary, { ...context, url: summaryUrl })).toBe(true);
      // The page that was clicked still showing its instructions is an unknown outcome, not a new step.
      expect(advancedToFinalReview(review, { ...context, url: reviewUrl })).toBe(false);
      expect(advancedToFinalReview({ ...summary, url: 'https://careers.example/Careers/ApplicationSummary?jobId=43' },
        { ...context, url: 'https://careers.example/Careers/ApplicationSummary?jobId=43' })).toBe(false);
      expect(advancedToFinalReview(receipt, { ...context, url: receiptUrl })).toBe(false);
      expect(advancedToFinalReview(null, { ...context, url: summaryUrl })).toBe(false);
    });
  });

  it('routes a non-form loading page outside the selected posting through navigation recovery', async () => {
    const unrecognized = { ...snapshot(applyUrl, 'Please wait while the portal loads.', []), text: 'Please wait while the portal loads.', title: 'Careers' };
    const f = fixture(unrecognized);
    f.page.ariaSnapshot = async () => '- text "Please wait while the portal loads" [ref=e0]';
    f.codex.mockResolvedValue({ status: 'PARKED', reason: 'PARKED: loading_shell', actions: [], advanceRef: '', submitRef: '', questions: [] });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.codex).toHaveBeenCalledOnce();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('routes a control-free page outside the selected route through navigation recovery', async () => {
    const otherTitle = { ...snapshot(applyUrl, 'Application portal is loading.', []),
      title: 'Different role', text: 'Application portal is loading.', fields: [] };
    const f = fixture(otherTitle);
    f.page.ariaSnapshot = async () => '- text "Application portal is loading" [ref=e0]';
    f.codex.mockResolvedValue({ status: 'PARKED', reason: 'PARKED: loading_shell', actions: [], advanceRef: '', submitRef: '', questions: [] });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.codex).toHaveBeenCalledOnce();
    expect(result.evidence.postingMatch).toBe('mismatch');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('follows the selected Engel & Völkers Lever entry from a chrome-only detail shell', async () => {
    const uuid = 'a6b47bf4-6819-48a4-bdab-f6160bd496ec';
    const postingUrl = `https://www.engelvoelkers.com/ch/it/azienda/carriera/offerte-di-lavoro/${uuid}`;
    const leverApply = `https://jobs.eu.lever.co/engelvoelkers/${uuid}/apply`;
    const leverReview = `${leverApply}/review`;
    const leverReceipt = `${leverApply}/confirmation`;
    const shell = {
      url: postingUrl,
      title: 'Careers',
      heading: '',
      text: '',
      fields: [],
      buttons: [
        { text: 'open navigation', chrome: true },
        { text: 'Comprare e affittare', chrome: true },
        { text: 'Vendere un immobile', chrome: true },
        { text: 'Agenti immobiliari', chrome: true },
        { text: 'Commercial', chrome: true },
        { text: 'Azienda', chrome: true },
        { text: 'IT', chrome: true },
        { text: 'Contattaci ora', chrome: true },
        { text: 'vai all\'inizio', chrome: true },
        { text: 'Gestisci le impostazioni [dato del candidato] cookie', chrome: true },
      ],
      errors: [], captcha: false, passwordVisible: false,
    };
    const embeddedHtml = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { data: { details: { posting: {
        id: uuid,
        urls: { apply: leverApply },
      } } } } },
    })}</script>`;
    const leverForm = {
      ...shell,
      url: leverApply,
      title,
      text: `Engel & Völkers — ${title}. Application form.`,
      fields: [{ id: 'cv', kind: 'file', inputType: 'file', label: 'CV', required: false, formId: 'application', frame: 0 }],
      buttons: [{ id: 'next', text: 'Next', formId: 'application', frame: 0, disabled: false }],
    };
    const leverReviewSnapshot = {
      ...leverForm,
      url: leverReview,
      text: `Engel & Völkers — ${title}. Review your application. Select Submit to send it.`,
      buttons: [{ id: 'commit', text: 'Submit', formId: 'application', frame: 0, disabled: false }],
    };
    const leverReceiptSnapshot = {
      ...leverReviewSnapshot,
      url: leverReceipt,
      text: `Thank you for your application to ${title}.`,
      fields: [],
      buttons: [],
    };
    let finalClickCount = 0;
    const f = fixture(shell, shell, review, null, {
      postingUrl,
      embeddedApplyUrl: leverApply,
      embeddedHtml,
      applySnapshot: leverForm,
      guardUrl: leverReview,
      receiptSnapshot: leverReceiptSnapshot,
      buttonTransitions: {
        '[data-aa-id="next"]': () => { state.snapshot = leverReviewSnapshot; },
        '[data-aa-id="commit"]': () => { finalClickCount += 1; state.snapshot = leverReceiptSnapshot; },
      },
      job: { title, company: 'Engel & Völkers' },
    });
    expect(embeddedEngelvoelkersApplyUrlFromHtml(embeddedHtml, postingUrl)).toBe(leverApply);

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.page.goto).toHaveBeenCalledWith(leverApply, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(finalClickCount).toBe(1);
  });

  it('opens the posting-owned CTA when an unrelated Apply control comes first', async () => {
    const headerClick = vi.fn(async () => {});
    const matchingClick = vi.fn(async () => { state.snapshot = profile; });
    const mixedPosting = snapshot(applyUrl,
      'Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen.',
      [
        { id: 'header-apply', text: 'JETZT BEWERBEN', href: 'https://careers.example/Careers/ApplicationMethods?jobId=99', disabled: false },
        { id: 'matching-apply', text: 'JETZT BEWERBEN', href: applyUrl, disabled: false },
      ]);
    const f = fixture(mixedPosting, null, review, null, {
      buttonTransitions: {
        '[data-aa-id="header-apply"]': headerClick,
        '[data-aa-id="matching-apply"]': matchingClick,
      },
    });

    const result = await f.run();

    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(headerClick).not.toHaveBeenCalled();
    expect(matchingClick).toHaveBeenCalledOnce();
  });

  it('waits for the Clinica posting CTA to mount its application form before carrying entry provenance', async () => {
    const postingUrl = 'https://www.clinica-holistica.ch/de/job/infrastructure-strategy-manager';
    const clinicaApplyUrl = `${postingUrl}/apply?jobId=clinica-19138`;
    const clinicaButtons = [
      'Patient/in',
      'Behandlungsangebot',
      'Über uns',
      'Jetzt bewerben',
      'Erfahre mehr',
      'Zum Kontaktformular',
      'Datenschutz',
    ].map((text, index) => ({ id: `clinica-${index}`, text, frame: 0, disabled: false }));
    const posting = {
      ...snapshot(postingUrl, `${title}. Clinica Holistica.`, clinicaButtons),
      title: `${title} | Clinica Holistica`,
    };
    const mounting = {
      ...snapshot(postingUrl, 'Bewerbungsformular wird geladen', []),
      title: `${title} | Clinica Holistica`,
    };
    const applicationForm = {
      ...snapshot(clinicaApplyUrl, `${title}. Bewerbungsformular.`, [
        { id: 'application-next', text: 'Weiter', formId: 'application', frame: 0, disabled: false },
      ]),
      title: `${title} | Clinica Holistica`,
      fields: [
        { id: 'first', label: 'Vorname', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'last', label: 'Nachname', kind: 'text', inputType: 'text', formId: 'application', frame: 0 },
        { id: 'email', label: 'E-Mail', kind: 'text', inputType: 'email', formId: 'application', frame: 0 },
      ],
    };
    const clinicaReview = {
      ...review,
      url: `${postingUrl}/application/review?jobId=clinica-19138`,
      title: `${title} | Clinica Holistica`,
      text: `${title}. Please review the information below. Once you have reviewed, please select Submit to finalise your application.`,
      buttons: [{ id: 'commit', text: 'Apply', formId: 'application', frame: 0, disabled: false }],
    };
    const clinicaReceipt = {
      ...receipt,
      url: `${postingUrl}/confirmation?jobId=clinica-19138`,
      title: `${title} | Clinica Holistica`,
      text: `Thank you for your application for ${title}.`,
      buttons: [],
    };
    let postCtaPolls = 0;
    const f = fixture(mounting, posting, clinicaReview, null, {
      applyUrl: clinicaApplyUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'Clinica Holistica', title },
      guardUrl: clinicaReview.url,
      receiptSnapshot: clinicaReceipt,
      buttonTransitions: {
        '[data-aa-id="application-next"]': async () => { state.snapshot = clinicaReview; },
      },
      onWait: (ms: number) => {
        if (ms !== 1000 || state.snapshot !== mounting) return;
        postCtaPolls += 1;
        if (postCtaPolls === 2) state.snapshot = applicationForm;
      },
    });

    const result = await f.run();

    expect(posting.buttons.map((button: any) => button.text)).toEqual([
      'Patient/in', 'Behandlungsangebot', 'Über uns', 'Jetzt bewerben',
      'Erfahre mehr', 'Zum Kontaktformular', 'Datenschutz',
    ]);
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(postCtaPolls).toBe(2);
    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
  });

  it('fails closed when the Clinica posting CTA produces no observable application evidence', async () => {
    const postingUrl = 'https://www.clinica-holistica.ch/de/job/infrastructure-strategy-manager';
    const clinicaApplyUrl = `${postingUrl}/apply?jobId=clinica-19138`;
    const posting = {
      ...snapshot(postingUrl, `${title}. Clinica Holistica.`, [
        'Patient/in',
        'Behandlungsangebot',
        'Über uns',
        'Jetzt bewerben',
        'Erfahre mehr',
        'Zum Kontaktformular',
        'Datenschutz',
      ].map((text, index) => ({ id: `clinica-${index}`, text, frame: 0, disabled: false }))),
      title: `${title} | Clinica Holistica`,
    };
    const noEvidence = {
      ...snapshot(clinicaApplyUrl, 'Bewerbungsformular wird geladen', []),
      title: `${title} | Clinica Holistica`,
    };
    let postCtaPolls = 0;
    const f = fixture(noEvidence, posting, review, null, {
      applyUrl: clinicaApplyUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'Clinica Holistica', title },
      onWait: (ms: number) => { if (ms === 1000 && state.snapshot === noEvidence) postCtaPolls += 1; },
    });

    const result = await f.run();

    expect(f.openClick).toHaveBeenCalledOnce();
    expect(postCtaPolls).toBeGreaterThan(0);
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('does not treat unchanged duplicate posting CTAs as post-entry evidence', async () => {
    const postingUrl = 'https://www.clinica-holistica.ch/de/job/infrastructure-strategy-manager';
    const clinicaApplyUrl = `${postingUrl}/apply?jobId=clinica-19138`;
    const clickedPosting = {
      ...snapshot(postingUrl, `${title}. Clinica Holistica.`, [
        { id: 'apply-top', text: 'Jetzt bewerben', frame: 0, disabled: false },
        { id: 'apply-bottom', text: 'Jetzt bewerben', formId: 'posting-form', frame: 0, disabled: false },
      ]),
      title: `${title} | Clinica Holistica`,
    };
    const posting = {
      ...clickedPosting,
      buttons: [clickedPosting.buttons[0]],
    };
    const f = fixture(clickedPosting, posting, review, null, {
      applyUrl: clinicaApplyUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'Clinica Holistica', title },
    });

    const result = await f.run();

    expect(f.openClick).toHaveBeenCalledOnce();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('does not treat an unchanged posting menu CTA as post-entry evidence', async () => {
    const postingUrl = 'https://www.clinica-holistica.ch/de/job/infrastructure-strategy-manager';
    const clinicaApplyUrl = `${postingUrl}/apply?jobId=clinica-19138`;
    const clickedPosting = {
      ...snapshot(postingUrl, `${title}. Clinica Holistica.`, [
        { id: 'apply-top', text: 'Jetzt bewerben', frame: 0, disabled: false },
        { id: 'apply-bottom', text: 'Jetzt bewerben', menuItem: true, href: `${postingUrl}#`, frame: 0, disabled: false },
      ]),
      title: `${title} | Clinica Holistica`,
    };
    const posting = {
      ...clickedPosting,
      buttons: [clickedPosting.buttons[0]],
    };
    const f = fixture(clickedPosting, posting, review, null, {
      applyUrl: clinicaApplyUrl,
      postingUrl,
      channelType: 'employer_site',
      job: { company: 'Clinica Holistica', title },
    });

    const result = await f.run();

    expect(f.openClick).toHaveBeenCalledOnce();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.codex).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps a regional notice terminal when a same-title no-href CTA lacks the current posting identity', async () => {
    const ambiguousPosting = snapshot(applyUrl,
      'Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen.',
      [
        { id: 'other-apply', text: 'JETZT BEWERBEN', section: title, context: 'Job ID: 43', disabled: false },
        { id: 'title-only-apply', text: 'JETZT BEWERBEN', section: title, disabled: false },
      ]);
    const f = fixture(ambiguousPosting);

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_region_unsupported' });
    expect(f.openClick).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps a regional notice terminal for a same-employer CTA on another role', async () => {
    const unrelatedCta = {
      ...snapshot(applyUrl,
        'Acme AG. Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen.',
        [{ id: 'other-apply', text: 'JETZT BEWERBEN', section: 'Acme AG — Junior Accountant', disabled: false }]),
      title: 'Senior Engineer — Acme AG',
      text: 'Senior Engineer. Acme AG. Leider können wir Bewerbungen aus Ihrer Region aktuell nicht unterstützen.',
    };
    const f = fixture(unrelatedCta, null, review, null, { job: { company: 'Acme AG', title: 'Senior Engineer' } });

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_region_unsupported' });
    expect(f.openClick).not.toHaveBeenCalled();
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('keeps posting_mismatch for an application surface that names another role', async () => {
    const otherRole = { ...snapshot(applyUrl, 'Application for a different role.', []),
      title: 'Different role', text: 'Application for a different role.',
      fields: [{ id: 'note', kind: 'text', inputType: 'text', label: 'Application note', formId: 'application', frame: 0 }] };
    const f = fixture(profile, otherRole);

    const result = await f.run();

    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(result.evidence.stopReport.diagnostics).not.toHaveProperty('postClickObserved');
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('hands off a proven pre-dispatch timeout from the agent-named advance locator', async () => {
    state.snapshot = snapshot(applyUrl, 'Application step. Continue to the next part of the form.', []);
    state.snapshot.fields = [{ id: 'cv', kind: 'file', inputType: 'file', label: 'CV', required: false, formId: 'application', frame: 0 }];
    const clickTimeout = Object.assign(new Error('Timeout 6000ms exceeded waiting for locator'), {
      code: 'locator.click: Timeout 6000ms exceeded',
    });
    const advanceClick = vi.fn().mockRejectedValue(clickTimeout);
    const advanceLocator = {
      evaluate: async () => ({ button: true, leaves: false, name: 'Continue' }),
      isEnabled: async () => true,
      click: advanceClick,
    };
    const emptyLocator = { count: async () => 0, nth: () => ({}), first: () => ({}) };
    const page: any = {
      url: () => state.snapshot.url,
      title: async () => title,
      frames: () => [page],
      mainFrame: () => page,
      ariaSnapshot: async () => '- button "Continue" [ref=e0]',
      goto: vi.fn(async () => ({ status: () => 200 })),
      evaluate: async (fn: Function) => {
        const source = String(fn);
        if (source.includes('navigator.userAgent')) return 'Chrome';
        if (source.includes('document.body')) return state.snapshot.text;
        return false;
      },
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      screenshot: async () => Buffer.from('fixture'),
      locator: vi.fn((selector: string) => selector === 'aria-ref=e0' ? advanceLocator : emptyLocator),
    };
    const context: any = { route: async () => {}, waitForEvent: async () => null, newPage: async () => page, close: async () => {} };
    const browser = { newContext: async () => context, close: async () => {}, version: () => '151' };
    const codex = vi.fn(async () => ({ status: 'REACHED_FORM', reason: 'test', actions: [], advanceRef: 'e0', submitRef: '', questions: [] }));

    const result = await submitViaPortal({
      applyUrl, job: { title }, language: 'en', candidate: { identity: {}, profile: {} }, files: {},
      skipPostingCheck: true, maxSteps: 2, codex, launch: async () => browser,
    });

    expect(advanceClick).toHaveBeenCalledOnce();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'portal_control_click_unresolved' });
    expect(result.evidence.controlClickFailure).toEqual({ stage: 'intermediate', outcome: 'pre_dispatch' });
    expect(result.evidence.stopReport.reason).toBe('portal_control_click_unresolved');
    expect(result.evidence.finalOutcomes).toBeUndefined();
  });

  it('does not reclassify an exhausted final submit click as an intermediate handoff', async () => {
    const clickTimeout = Object.assign(new Error('Timeout 6000ms exceeded waiting for locator'), {
      code: 'locator.click: Timeout 6000ms exceeded',
    });
    const finalReview = {
      ...review,
      buttons: [{ id: 'commit', text: 'Apply', formId: 'application', frame: 0, disabled: false }],
    };
    const f = fixture(profile, null, finalReview, clickTimeout);

    await expect(f.run()).rejects.toMatchObject({ code: 'portal_control_click_unresolved' });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).not.toHaveBeenCalled();
  });

  it.each(['ApplicationSave/ApplicationReview', 'Unknown/ApplicationReview', 'Save/application/review'])('never navigates an owned review suffix beneath an unproved parent: %s', async path => {
    const target = `https://careers.example/Careers/${path}?jobId=42`;
    const f = fixture({ ...profile, buttons: [{ id: 'navigation', text: 'Apply', href: target }] });
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(f.page.goto).not.toHaveBeenCalledWith(target, expect.anything());
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('uses captured protocol for a slug/path posting and guards only the review commit', async () => {
    const postingUrl = 'https://careers.example/Careers/JobDetail/Infrastructure-Strategy-Manager/42';
    const markup = (page: string) => `<meta name="avature.portal.id" content="87"><meta name="avature.portal.urlPath" content="Careers"><meta name="avature.portal.page" content="${page}"><portal-data id="synapserBootstrap" data-applicationName="customPortal" data-applicationCode="customPortal_87"></portal-data>`;
    const source = { ...snapshot(postingUrl, 'Read this vacancy and apply.', [{ id: 'open', text: 'Apply', section: title, context: 'Posting ID: 42' }]), protocol: await portalProtocolFromHtml(markup('JobDetail'), postingUrl) };
    const first = { ...profile, protocol: await portalProtocolFromHtml(markup('ApplicationConfirmation'), profileUrl) };
    const final = { ...review, protocol: await portalProtocolFromHtml(markup('ApplicationReview'), reviewUrl) };
    const f = fixture(first, source, final);
    const result = await f.run();
    expect(result.event).toEqual({ type: 'submit_succeeded', channel: 'portal' });
    expect(f.openClick).toHaveBeenCalledOnce();
    expect(f.page.goto).toHaveBeenCalledWith(reviewUrl, { waitUntil: 'domcontentloaded' });
    expect(f.guard).toHaveBeenCalledOnce();
    expect(f.click).toHaveBeenCalledOnce();
  });

  it('hands off a public gallery reached after an application step before agent fallback', async () => {
    const initial = snapshot(applyUrl, 'Application step.', [{ id: 'step-next', text: 'Next' }]);
    initial.fields = [{ id: 'application-note', kind: 'text', inputType: 'text', label: 'Application note', required: false, formId: 'application', frame: 0 }];
    const gallery = snapshot('https://careers.example/Careers/ApplicationMethods/bewerbungstipps/?jobId=42', 'Public content.', [
      { text: 'Menü', chrome: true },
      { text: 'Mein Konto', chrome: true },
      { text: 'Vorheriges', formId: 'public-gallery', frame: 0, disabled: false },
      { text: 'Nächstes', formId: 'public-gallery', frame: 0, disabled: false },
      { text: 'Öffne Bild in Grossansicht', formId: 'public-gallery', frame: 0, disabled: false },
      { text: 'Seite drucken', formId: 'public-gallery', frame: 0, disabled: false },
    ]);
    gallery.fields = [{
      id: 'attachment', kind: 'file', inputType: 'file',
      label: 'Eine oder mehrere Dateien auswählen (optional) (optional).', required: false,
      formId: 'public-gallery', frame: 0,
    }];
    state.snapshot = initial;
    const advance = vi.fn(async () => { state.snapshot = gallery; });
    const codex = vi.fn(async () => { throw new Error('public gallery must not reach the agent'); });
    const page: any = {
      frames: () => [page], mainFrame: () => page,
      url: () => state.snapshot.url,
      title: async () => title,
      ariaSnapshot: async () => state.snapshot.buttons.map((button: any, index: number) => `- button "${button.text}" [ref=e${index}]`).join('\n'),
      evaluate: async (fn: Function) => {
        const source = String(fn);
        if (source.includes('navigator.userAgent')) return 'Chrome';
        if (source.includes('document.body')) return state.snapshot.text;
        return false;
      },
      goto: vi.fn(async () => ({ status: () => 200 })),
      waitForLoadState: async () => {}, waitForTimeout: async () => {},
      screenshot: async () => Buffer.from('fixture'),
      locator: () => ({ count: async () => 0, nth: () => ({ click: advance }), first: () => ({ click: advance }) }),
      getByRole: () => ({ filter: () => ({ first: () => ({ waitFor: async () => { throw new Error('not found'); } }) }) }),
    };
    const context: any = {
      route: async () => {}, waitForEvent: async () => null,
      newPage: async () => page, close: async () => {},
    };
    const browser = { newContext: async () => context, close: async () => {}, version: () => '151' };

    vi.stubEnv('ASSISTED_APPLICATION_PRESUBMIT_COMPARE', 'shadow');
    vi.mocked(planPage).mockResolvedValueOnce({
      actions: [{ fieldId: 'application-note', action: 'fill', value: 'Test note', source: 'candidate' }],
      missingRequired: [],
    });
    const fill = vi.spyOn(filler, 'applyActions').mockImplementation(async (_page, fields, actions, _files, options) =>
      actions.map((action) => {
        const field = fields.find((item) => item.id === action.fieldId);
        field.value = action.value;
        return { fieldId: field.id, ok: true, method: options.methodFor?.(field) };
      }),
    );
    const result = await submitViaPortal({
      applyUrl, job: { title }, language: 'en', candidate: { identity: {}, profile: {} }, files: {},
      skipPostingCheck: true, maxSteps: 3, codex, launch: async () => browser,
    }).finally(() => {
      fill.mockRestore();
      vi.unstubAllEnvs();
    });

    expect(result.evidence.presubmitCompare?.fields).toEqual([
      { fieldId: 'application-note', kind: 'text', status: 'same', method: 'fill', rereadAfterTransition: false, required: false },
    ]);
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(advance).toHaveBeenCalledOnce();
    expect(codex).toHaveBeenCalledOnce();
  });
});

describe('Fachkraft posting application transition', () => {
  const postingUrl = 'https://www.fachkraft.ch/stellen/holzbau-planer-319228/';
  const formUrl = 'https://www.fachkraft.ch/bewerbung-handwerker/?job-id=21673-DEMO';
  const genericUrl = 'https://www.fachkraft.ch/bewerbung-handwerker/';
  const otherUrl = 'https://www.fachkraft.ch/bewerbung-handwerker/?job-id=21673-OTHER';
  const job = { title: 'Holzbau Planer Spezialprojekte', company: 'fachkraft.ch GmbH' };
  const form = { ...snapshot(formUrl, 'Jetzt bewerben', []), title: 'Jetzt bewerben', heading: 'Jetzt bewerben' };
  const vacancy = {
    ...snapshot(postingUrl, 'fachkraft.ch GmbH sucht für diese offene Stelle.', [
      { id: 'apply', text: 'Jetzt bewerben!', href: formUrl },
      { id: 'generic', text: 'Jetzt bewerben', href: genericUrl },
    ]),
    title: job.title,
    heading: job.title,
  };
  const postingHtml = (href: string, competingHref = '') => `
    <section class="ff-detail-page">
      <div class="ff-detail__job-internal-job-id"><strong>Referenz</strong><p>21673</p></div>
      <ul class="ff-sidebar__actions">
        <li><a href="${href}"><span>Jetzt bewerben!</span></a></li>
        ${competingHref ? `<li><a href="${competingHref}">Jetzt bewerben</a></li>` : ''}
      </ul>
    </section>
    <footer><a href="${genericUrl}">Jetzt bewerben</a></footer>`;

  it.each([postingUrl, formUrl])('opens the bound form via the selected posting for applyUrl %s', async (applyUrl) => {
    const f = fixture(vacancy, null, review, null, {
      applyUrl, postingUrl, postingHtml: postingHtml(formUrl, genericUrl), job, channelType: 'employer_site',
      applyTarget: formUrl, applySnapshot: form,
    });
    const result = await f.run();
    expect(result.evidence.entryClicked).toBe(true);
    expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual([postingUrl, formUrl]);
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it.each([
    { target: formUrl.replace('21673', '21674'), selected: postingUrl, competing: '', reason: 'application_stage_unknown' },
    { target: genericUrl, selected: postingUrl, competing: '', reason: 'application_stage_unknown' },
    { target: formUrl, selected: postingUrl, competing: otherUrl, reason: 'application_stage_unknown' },
    { target: otherUrl, selected: formUrl, competing: '', reason: 'posting_mismatch' },
  ])('stops before opening an unproven form ($reason)', async ({ target, selected, competing, reason }) => {
    const f = fixture(vacancy, null, review, null, {
      applyUrl: selected, postingUrl, postingHtml: postingHtml(target, competing), job, channelType: 'employer_site',
    });
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason });
    expect(new Set(f.page.goto.mock.calls.map(([url]: [string]) => url))).toEqual(new Set([postingUrl]));
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
    expect(f.openClick).not.toHaveBeenCalled();
  });

  it('rejects a redirect to a different full key before form planning', async () => {
    const f = fixture(vacancy, null, review, null, {
      applyUrl: postingUrl, postingUrl, postingHtml: postingHtml(formUrl), job, channelType: 'employer_site',
      applyTarget: formUrl, applySnapshot: { ...form, url: otherUrl },
    });
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_mismatch' });
    expect(f.page.goto.mock.calls.map(([url]: [string]) => url)).toEqual([postingUrl, formUrl, postingUrl]);
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });
});

describe('Job-Room resolved employer-site detail route entry', () => {
  it('clicks the repeated script CTA on the resolved employer detail route while ignoring unowned search inputs, and rejects a different employer', async () => {
    const jobRoomUrl = 'https://www.job-room.ch/job-search/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const jobRoomAdvertisementId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const employerUrl = 'https://www.example-staffing.example/de-ch/jobsuche/operaia-o-assemblaggio-manuale-ticino/11111111-2222-4333-8444-555555555555';
    const quickApplyUrl = 'https://rcf.example-staffing.example/quick-apply/demo/111';
    const searchFields = [
      { id: 'f1', kind: 'text', inputType: 'text', name: 'jobsearch-title', label: 'Jobs suchen', placeholder: 'Jobs suchen', formId: '', chrome: false, disabled: false },
      { id: 'f2', kind: 'combobox', inputType: 'text', name: '', label: 'Standort', placeholder: 'Stadt, Kanton oder PLZ', formId: '', chrome: false, disabled: false },
    ];
    const ctaTop = {
      id: 'cta1',
      text: 'AUF DEN JOB BEWERBEN',
      label: 'AUF DEN JOB BEWERBEN',
      href: '',
      formId: '',
      frame: 0,
      vacancyContext: 'Operaia/o assemblaggio manuale Technik und Fertigung Locarno Vollzeit AUF DEN JOB BEWERBEN',
    };
    const ctaBottom = { ...ctaTop, id: 'cta2' };
    const quickApplyForm = {
      ...snapshot(quickApplyUrl, 'Example Staffing Operaia/o assemblaggio manuale', [
        { id: 'submit1', text: 'Apply for this position' },
      ], [
        { id: 'email', kind: 'text', inputType: 'email', name: 'email', label: 'Email', required: true, formId: 'f-apply' },
      ]),
      title: 'Example Staffing | Operaia/o assemblaggio manuale',
    };
    const employerSnap = (companyText: string) => ({
      ...snapshot(employerUrl, `${companyText} Operaia/o assemblaggio manuale ${'dettagli '.repeat(40)}`, [ctaTop, ctaBottom], searchFields),
      title: 'Operaia/o assemblaggio manuale in Locarno',
    });

    const fMatch = fixture(quickApplyForm, employerSnap('Example Staffing'), review, null, {
      applyUrl: employerUrl,
      postingUrl: jobRoomUrl,
      channelType: 'employer_site',
      job: {
        title: "Operaio a addetto a all'assemblaggio manuale", company: 'Example Staffing', location: 'Locarno',
        publishedPostingUrl: jobRoomUrl, jobRoomAdvertisementIdentityStatus: 'verified', jobRoomAdvertisementId,
        jobRoomChannelResolved: true, jobRoomApplyUrl: employerUrl, jobRoomExternalUrl: employerUrl,
      },
      buttonTransitions: {
        '[data-aa-id="cta1"]': () => { state.snapshot = quickApplyForm; },
      },
    });
    fMatch.codex.mockResolvedValue({ status: 'PARKED', reason: 'PARKED: stop after opening form', actions: [], questions: [] });
    const matched = await fMatch.run();
    expect(matched.evidence.entryClicked).toBe(true);
    expect(matched.evidence.steps[0]?.url).toBe(quickApplyUrl);

    const wrongEmployerUrl = 'https://www.other-company.example/de-ch/jobsuche/operaia-o-assemblaggio-manuale-ticino/11111111-2222-4333-8444-555555555555';
    const fWrong = fixture(quickApplyForm, {
      ...snapshot(wrongEmployerUrl, `Other Company AG Operaia/o assemblaggio manuale ${'dettagli '.repeat(40)}`, [ctaTop, ctaBottom], searchFields),
      title: 'Operaia/o assemblaggio manuale in Locarno',
    }, review, null, {
      applyUrl: wrongEmployerUrl,
      postingUrl: jobRoomUrl,
      channelType: 'employer_site',
      job: {
        title: "Operaio a addetto a all'assemblaggio manuale", company: 'Example Staffing', location: 'Locarno',
        publishedPostingUrl: jobRoomUrl, jobRoomAdvertisementIdentityStatus: 'verified', jobRoomAdvertisementId,
        jobRoomChannelResolved: true, jobRoomApplyUrl: employerUrl, jobRoomExternalUrl: employerUrl,
      },
    });
    fWrong.codex.mockResolvedValue({ status: 'PARKED', reason: 'PARKED: stop', actions: [], questions: [] });
    const wrongCompany = await fWrong.run();
    expect(wrongCompany.event).toMatchObject({ type: 'submit_handoff', reason: 'posting_unbound' });
    expect(wrongCompany.evidence.steps).toEqual([]);
    expect(fWrong.openClick).not.toHaveBeenCalled();
  });

  it.each([
    ['missing identity', { jobRoomAdvertisementIdentityStatus: 'unknown', jobRoomAdvertisementId: '' }],
    ['mismatched identity', { jobRoomAdvertisementIdentityStatus: 'verified', jobRoomAdvertisementId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }],
  ])('hands off before browser launch when the selected Job-Room identity is %s', async (_label, identity) => {
    const selectedId = '11111111-2222-4333-8444-555555555555';
    const selectedUrl = `https://www.job-room.ch/job-search/${selectedId}`;
    const launch = vi.fn(async () => { throw new Error('unbound Job-Room source must not launch a browser'); });
    const ctx = {
      applyUrl: 'https://apply.example.test/form/selected',
      postingUrl: 'https://apply.example.test/form/selected',
      channelType: 'employer_site',
      job: {
        title: 'Selected role',
        publishedPostingUrl: selectedUrl,
        jobRoomChannelResolved: true,
        jobRoomApplyUrl: 'https://apply.example.test/form/selected',
        ...identity,
      },
      launch,
    };

    await expect(submitViaPortal(ctx)).resolves.toMatchObject({
      event: { type: 'submit_handoff', reason: 'posting_unbound' },
      evidence: { steps: [] },
    });
    const preread = await readPortalRequirements(ctx);

    expect(preread).toMatchObject({ handoff: 'posting_unbound', portalContract: { status: 'handoff', handoff: 'posting_unbound' } });
    expect(launch).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown identity paired with an external source URL', {
      jobRoomAdvertisementIdentityStatus: 'unknown',
      publishedPostingUrl: 'https://careers.example.test/jobs/selected',
    }],
    ['unknown identity paired with a malformed source URL', {
      jobRoomAdvertisementIdentityStatus: 'unknown',
      publishedPostingUrl: 'not a URL',
    }],
    ['conflicting identity without a source URL', {
      jobRoomAdvertisementIdentityStatus: 'conflict',
    }],
    ['verified identity without an official source URL', {
      jobRoomAdvertisementIdentityStatus: 'verified',
      jobRoomAdvertisementId: '11111111-2222-4333-8444-555555555555',
    }],
    ['verified identity with an external current route and unresolved channel', {
      jobRoomAdvertisementIdentityStatus: 'verified',
      jobRoomAdvertisementId: '11111111-2222-4333-8444-555555555555',
      publishedPostingUrl: 'https://www.job-room.ch/job-search/11111111-2222-4333-8444-555555555555',
    }],
  ])('hands off before browser launch for a namespaced Job-Room claim with %s', async (_label, identity) => {
    const id = '11111111-2222-4333-8444-555555555555';
    const externalRoute = 'https://careers.example.test/jobs/selected';
    const launch = vi.fn(async () => { throw new Error('unbound Job-Room source must not launch a browser'); });
    const ctx = {
      applyUrl: externalRoute,
      postingUrl: externalRoute,
      channelType: 'employer_site',
      job: {
        title: 'Selected role',
        jobId: `seco-jobroom-${id}`,
        jobRoomChannelResolved: false,
        ...identity,
      },
      launch,
    };

    await expect(submitViaPortal(ctx)).resolves.toMatchObject({
      event: { type: 'submit_handoff', reason: 'posting_unbound' },
      evidence: { steps: [] },
    });
    const preread = await readPortalRequirements(ctx);

    expect(preread).toMatchObject({ handoff: 'posting_unbound', portalContract: { status: 'handoff', handoff: 'posting_unbound' } });
    expect(launch).not.toHaveBeenCalled();
  });

  it('allows a verified Job-Room posting route to reach inspection while its channel is unresolved', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const route = `https://www.job-room.ch/job-search/${id}`;
    const launch = vi.fn(async () => { throw new Error('verified Job-Room route reached browser launch'); });
    const ctx = {
      applyUrl: route,
      postingUrl: route,
      channelType: 'employer_site',
      job: {
        title: 'Selected role',
        jobId: `seco-jobroom-${id}`,
        publishedPostingUrl: route,
        jobRoomAdvertisementIdentityStatus: 'verified',
        jobRoomAdvertisementId: id,
        jobRoomChannelResolved: false,
      },
      launch,
    };

    await expect(submitViaPortal(ctx)).rejects.toThrow('verified Job-Room route reached browser launch');
    expect(launch).toHaveBeenCalledOnce();
  });

  it('normalizes the work.swiss explicit default port when verified source identity matches', async () => {
    const id = '11111111-2222-4333-4444-555555555555';
    const route = `https://www.work.swiss:443/job-search/${id}`;
    const launch = vi.fn(async () => { throw new Error('verified work.swiss route reached browser launch'); });
    const ctx = {
      applyUrl: route,
      postingUrl: route,
      channelType: 'employer_site',
      job: {
        title: 'Selected role',
        publishedPostingUrl: `https://www.work.swiss/job-search/${id}`,
        jobRoomAdvertisementIdentityStatus: 'verified',
        jobRoomAdvertisementId: id,
        jobRoomChannelResolved: false,
      },
      launch,
    };

    await expect(submitViaPortal(ctx)).rejects.toThrow('verified work.swiss route reached browser launch');
    expect(launch).toHaveBeenCalledOnce();
  });

  it('fails closed on a work.swiss non-default-port route before submission, lookup, or browser launch when identity is absent', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const route = `https://www.work.swiss:8443/job-search/${id}`;
    const launch = vi.fn(async () => { throw new Error('unverified Job-Room route must not launch a browser'); });
    const fetchSpy = vi.fn(async () => { throw new Error('unverified Job-Room route must not start source lookup'); });
    vi.stubGlobal('fetch', fetchSpy);
    const ctx = {
      applyUrl: route,
      postingUrl: route,
      channelType: 'employer_site',
      job: {},
      launch,
    };

    await expect(submitViaPortal(ctx)).resolves.toMatchObject({
      event: { type: 'submit_handoff', reason: 'posting_unbound' },
      evidence: { steps: [] },
    });
    const preread = await readPortalRequirements(ctx);

    expect(preread).toMatchObject({ handoff: 'posting_unbound', portalContract: { status: 'handoff', handoff: 'posting_unbound' } });
    expect(launch).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('hands off a verified Job-Room-looking route on a non-default HTTPS port before browser launch', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const route = `https://www.job-room.ch:8443/job-search/${id}`;
    const launch = vi.fn(async () => { throw new Error('non-default Job-Room port must not launch a browser'); });
    const ctx = {
      applyUrl: route,
      postingUrl: route,
      channelType: 'employer_site',
      job: {
        title: 'Selected role',
        jobId: `seco-jobroom-${id}`,
        publishedPostingUrl: route,
        jobRoomAdvertisementIdentityStatus: 'verified',
        jobRoomAdvertisementId: id,
        jobRoomChannelResolved: false,
      },
      launch,
    };

    await expect(submitViaPortal(ctx)).resolves.toMatchObject({
      event: { type: 'submit_handoff', reason: 'posting_unbound' },
      evidence: { steps: [] },
    });
    const preread = await readPortalRequirements(ctx);

    expect(preread).toMatchObject({ handoff: 'posting_unbound', portalContract: { status: 'handoff', handoff: 'posting_unbound' } });
    expect(launch).not.toHaveBeenCalled();
  });
});
