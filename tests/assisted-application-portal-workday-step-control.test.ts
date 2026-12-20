import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import type { Frame, Page } from 'playwright';
import { NEXT_RE, SUBMIT_RE } from '../scripts/assisted-application/lib/portal/fill.mjs';
import {
  armFinalFormClickGuardInPage,
  clearFinalFormGuardInPage,
  installFinalFormGuardCaptureInPage,
  readFinalFormGuardReceiptInPage,
} from '../scripts/assisted-application/lib/portal/form-contract.mjs';
import {
  armWorkdayFinalSubmitNavigationHandoffInPage,
  activateWorkdayWidgetSessionLeaseInPage,
  armWorkdayStepDispatchGuardInPage,
  armWorkdayWidgetDispatchGuardInPage,
  clearWorkdayStepDispatchGuardInPage,
  clearWorkdayFinalSubmitNavigationHandoffInPage,
  readWorkdayStepDispatchGuardInPage,
  waitForWorkdayWidgetDispatchCompletion,
  withWorkdayWidgetNavigationBlock,
} from '../scripts/assisted-application/lib/portal/workday-step-control.mjs';
import { workdayJobRoute } from '../scripts/assisted-application/lib/portal/workday-route.mjs';

const url = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/job/Zurich/Role_R-42/apply/applyManually';
let dom: JSDOM | null = null;
type BrowserWindow = Window & typeof globalThis;

function setup({ pageUrl = url, frameUrl = pageUrl }: { pageUrl?: string; frameUrl?: string } = {}) {
  dom = new JSDOM('<iframe></iframe>', { url: pageUrl });
  const parentWindow = dom.window;
  const iframe = parentWindow.document.querySelector('iframe')!;
  iframe.src = frameUrl;
  const window = iframe.contentWindow as BrowserWindow;
  window.document.open();
  window.document.write('<form data-aa-id="form-1"><button type="button" data-aa-id="button-1">Continue</button></form>');
  window.document.close();
  const form = window.document.querySelector('form')!;
  const button = window.document.querySelector('button')!;
  const acknowledgements: Array<Record<string, unknown>> = [];
  const controlIdentity: { nodes: WeakMap<Element, string> } = {
    nodes: new WeakMap([[form, 'control-form-1'], [button, 'control-button-1']]),
  };
  Object.defineProperty(window.document, '__frontalierePortalDocumentInstance', { value: 'document-1' });
  Object.defineProperty(window, '__frontalierePortalControlIdentity', { value: controlIdentity });
  const args = {
    token: 'dispatch-test',
    acknowledgementBindingName: '__dispatchAck',
    acknowledgementSecret: 'private-fixture-secret',
    expectedButtonId: 'button-1',
    expectedDocumentInstance: 'document-1',
    expectedControlInstance: 'control-button-1',
    expectedFormId: 'form-1',
    expectedFormInstance: 'control-form-1',
    expectedFormAction: form.action,
    expectedFormActionAttribute: form.getAttribute('action'),
    expectedHasSubmitterFormAction: false,
    expectedSubmitterFormActionAttribute: null,
    expectedSubmitterFormAction: form.action,
    expectedPageUrl: pageUrl,
    expectedFrameUrl: frameUrl,
    nextPattern: NEXT_RE.source,
    nextFlags: NEXT_RE.flags,
    submitPattern: SUBMIT_RE.source,
    submitFlags: SUBMIT_RE.flags,
    expectedButtonNames: ['Choose department'],
  };
  const acknowledgement = (receipt: Record<string, unknown>) => {
    if (receipt.secret !== args.acknowledgementSecret) return Promise.resolve(false);
    acknowledgements.push(receipt);
    return Promise.resolve(true);
  };
  Object.defineProperty(window, args.acknowledgementBindingName, { value: acknowledgement });
  return { window, parentWindow, form, button, controlIdentity, args, acknowledgements, acknowledgement };
}

function dispatch(window: BrowserWindow, target: Element, type: string) {
  const event = window.document.createEvent('Event');
  event.initEvent(type, true, true);
  target.dispatchEvent(event);
  return event;
}

function setupWidget(options: { pageUrl?: string; frameUrl?: string; label?: string } = {}) {
  const result = setup(options);
  result.button.textContent = options.label || 'Choose department';
  result.button.setAttribute('aria-expanded', 'false');
  result.args.expectedButtonNames = [options.label || 'Choose department'];
  return result;
}

function navigationPageFixture() {
  type Listener = (...args: any[]) => void;
  const pageListeners = new Map<string, Set<Listener>>();
  const contextListeners = new Map<string, Set<Listener>>();
  const add = (listeners: Map<string, Set<Listener>>, event: string, handler: Listener) => {
    const handlers = listeners.get(event) || new Set<Listener>();
    handlers.add(handler);
    listeners.set(event, handlers);
  };
  const remove = (listeners: Map<string, Set<Listener>>, event: string, handler: Listener) => {
    listeners.get(event)?.delete(handler);
  };
  const emit = (listeners: Map<string, Set<Listener>>, event: string, ...args: any[]) => {
    for (const handler of [...(listeners.get(event) || [])]) handler(...args);
  };
  let routeHandler: ((route: any) => Promise<void>) | null = null;
  let unrouteCalls = 0;
  const page: any = {
    context: () => context,
    url: () => url,
    once: (event: string, handler: Listener) => add(pageListeners, event, handler),
    on: (event: string, handler: Listener) => add(pageListeners, event, handler),
    off: (event: string, handler: Listener) => remove(pageListeners, event, handler),
    isClosed: () => false,
  };
  const context = {
    pages: () => [page],
    route: async (_pattern: string, handler: (route: any) => Promise<void>) => { routeHandler = handler; },
    unroute: async () => { unrouteCalls += 1; },
    once: (event: string, handler: Listener) => add(contextListeners, event, handler),
    off: (event: string, handler: Listener) => remove(contextListeners, event, handler),
    isClosed: () => false,
  };
  return {
    page: page as unknown as Page,
    emitPage: (event: string, ...args: any[]) => emit(pageListeners, event, ...args),
    emitClose: () => emit(pageListeners, 'close'),
    get routeHandler() { return routeHandler; },
    get unrouteCalls() { return unrouteCalls; },
  };
}

function navigationRequest(frame: object, requestUrl: string, method: string, redirectedFrom: object | null = null) {
  return {
    isNavigationRequest: () => true,
    frame: () => frame,
    url: () => requestUrl,
    method: () => method,
    redirectedFrom: () => redirectedFrom,
  };
}

// Only evaluation and identity are exercised by these in-process fixtures.
function evaluationFrame(window: BrowserWindow): Frame {
  return { evaluate: async (fn: (token: string, window: BrowserWindow) => unknown, token: string) => fn(token, window) } as unknown as Frame;
}

async function completeWidgetLease(
  window: BrowserWindow,
  button: HTMLButtonElement,
  args: NonNullable<Parameters<typeof armWorkdayWidgetDispatchGuardInPage>[1]>,
  navigation: ReturnType<typeof navigationPageFixture>,
) {
  const frame = evaluationFrame(window);
  let lease: any = null;
  let status: any = null;
  button.addEventListener('click', () => button.setAttribute('aria-expanded', 'true'));
  await withWorkdayWidgetNavigationBlock(navigation.page, async requestGuard => {
    lease = requestGuard;
    expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');
    status = await waitForWorkdayWidgetDispatchCompletion(frame, String(args.token), requestGuard, 1_000);
    return status;
  });
  return { frame, lease, status };
}

function finalHandoffBinding(
  window: BrowserWindow,
  form: HTMLFormElement,
  final: HTMLButtonElement,
  args: Record<string, unknown>,
  leaseToken: string,
  finalToken: string,
) {
  const identityState = (window as unknown as {
    __frontalierePortalControlIdentity?: { nodes?: WeakMap<Element, string> };
  }).__frontalierePortalControlIdentity;
  const actionUrl = final.hasAttribute('formaction')
    ? new URL(final.getAttribute('formaction') || '', window.document.baseURI).href
    : form.action;
  const routeKey = (value: string) => {
    const route = workdayJobRoute(value);
    return route ? JSON.stringify([
      route.origin,
      route.site.map(segment => String(segment).toLowerCase()),
      route.requisitionSlug,
    ]) : '';
  };
  return {
    leaseToken,
    finalToken,
    pageUrl: String(args.expectedPageUrl || ''),
    frameUrl: String(args.expectedFrameUrl || ''),
    documentInstance: String(args.expectedDocumentInstance || ''),
    formId: String(args.expectedFormId || ''),
    formInstance: String(args.expectedFormInstance || ''),
    controlId: String(final.getAttribute('data-aa-id') || ''),
    controlInstance: String(identityState?.nodes?.get(final) || ''),
    ownerActionUrl: form.action,
    ownerMethod: String(form.method || 'get').toLowerCase(),
    ownerTarget: String(form.target || '').toLowerCase(),
    verifiedActionUrl: actionUrl,
    method: String(final.hasAttribute('formmethod') ? final.formMethod : form.method || 'get').toLowerCase(),
    target: String(final.hasAttribute('formtarget') ? final.formTarget : form.target || '').toLowerCase(),
    selectedRouteKey: routeKey(String(args.expectedPageUrl || '')),
    ownerActionRouteKey: routeKey(form.action),
    destinationRouteKey: routeKey(actionUrl),
  };
}

afterEach(() => {
  dom?.window.close();
  dom = null;
});

describe('Workday Next dispatch guard', () => {
  it('dispatches the unchanged original Next control once and removes listeners on cleanup', () => {
    const { window, button, args, acknowledgements } = setup();
    const pageHandler = () => { button.setAttribute('data-clicked', 'true'); };
    button.addEventListener('click', pageHandler);

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'dispatched', dispatchCount: 1 });
    expect(acknowledgements).toHaveLength(1);
    expect(button.getAttribute('data-clicked')).toBe('true');
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);

    button.removeAttribute('data-clicked');
    dispatch(window, button, 'click');
    expect(button.getAttribute('data-clicked')).toBe('true');
  });

  it('allows a stable selected frame URL that differs from the top-level posting URL', () => {
    const pageUrl = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/job/Zurich/Role_R-42/apply/applyManually';
    const frameUrl = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/application?flow=1';
    const { window, button, args, acknowledgements } = setup({ pageUrl, frameUrl });

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');

    expect(acknowledgements).toHaveLength(1);
    expect(acknowledgements[0]).toMatchObject({ dispatchCount: 1 });
    expect(acknowledgements[0]).not.toHaveProperty('url');
    expect(acknowledgements[0]).not.toHaveProperty('frameUrl');
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'dispatched', dispatchCount: 1 });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('blocks dispatch when the selected frame URL changes after arming', () => {
    const pageUrl = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/job/Zurich/Role_R-42/apply/applyManually';
    const frameUrl = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/application?flow=1';
    const { window, button, args, acknowledgements } = setup({ pageUrl, frameUrl });
    let pageClicks = 0;
    button.addEventListener('click', () => { pageClicks += 1; });

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    window.history.pushState({}, '', '/Tenant/application?flow=2');
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');

    expect(pageClicks).toBe(0);
    expect(acknowledgements).toHaveLength(0);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', reason: 'dispatch_binding_changed', dispatchCount: 0 });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('refuses to arm a cross-origin frame before installing or dispatching a guard', () => {
    const pageUrl = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/job/Zurich/Role_R-42/apply/applyManually';
    const frameUrl = 'https://external.wd3.myworkdayjobs.com/en-US/Tenant/application?flow=1';
    const { window, button, args, acknowledgements } = setup({ pageUrl, frameUrl });
    let pageClicks = 0;
    button.addEventListener('click', () => { pageClicks += 1; });

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: false, reason: 'dispatch_binding_changed' });
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'missing' });
    expect(pageClicks).toBe(0);
    expect(acknowledgements).toHaveLength(0);
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(false);
  });

  it('blocks the event synchronously when top-level P drifts before capture', () => {
    const { window, parentWindow, button, args, acknowledgements } = setup();
    let pageHandlers = 0;
    button.addEventListener('pointerdown', () => { pageHandlers += 1; });
    button.addEventListener('mousedown', () => { pageHandlers += 1; });
    button.addEventListener('click', () => { pageHandlers += 1; });

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    parentWindow.history.pushState({}, '', '/en-US/Tenant/job/Zurich/Role_R-42/apply/changed');
    const pointerdown = dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');

    expect(pointerdown.defaultPrevented).toBe(true);
    expect(pageHandlers).toBe(0);
    expect(acknowledgements).toHaveLength(0);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({
      status: 'blocked', reason: 'dispatch_binding_changed', dispatchCount: 0,
    });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('blocks when a classified Next changes to Submit during pointer dispatch', () => {
    const { window, button, args } = setup();
    let pageClicks = 0;
    button.addEventListener('pointerdown', () => { button.textContent = 'Submit application'; });
    button.addEventListener('click', () => { pageClicks += 1; });

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');

    expect(pageClicks).toBe(0);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', dispatchCount: 0 });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('blocks a replacement node with the same data-aa-id and a different control instance', () => {
    const { window, form, button, controlIdentity, args } = setup();
    let pageClicks = 0;
    button.addEventListener('click', () => { pageClicks += 1; });
    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });

    const replacement = window.document.createElement('button');
    replacement.type = 'button';
    replacement.dataset.aaId = args.expectedButtonId;
    replacement.textContent = 'Continue';
    form.replaceChild(replacement, button);
    controlIdentity.nodes.set(replacement, 'control-button-replacement');
    replacement.addEventListener('click', () => { pageClicks += 1; });
    dispatch(window, replacement, 'pointerdown');
    dispatch(window, replacement, 'mousedown');
    dispatch(window, replacement, 'click');

    expect(pageClicks).toBe(0);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', reason: 'dispatch_binding_changed' });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('blocks a replacement node with a different data-aa-id after the pointerdown starts', () => {
    const { window, form, button, controlIdentity, args, acknowledgements } = setup();
    let pageClicks = 0;
    button.addEventListener('pointerdown', () => {
      const replacement = window.document.createElement('button');
      replacement.type = 'button';
      replacement.dataset.aaId = 'button-new';
      replacement.textContent = 'Submit application';
      form.replaceChild(replacement, button);
      controlIdentity.nodes.set(replacement, 'control-button-new');
      replacement.addEventListener('click', () => { pageClicks += 1; });
    });

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    const replacement = window.document.querySelector('[data-aa-id="button-new"]')!;
    dispatch(window, replacement, 'mousedown');
    dispatch(window, replacement, 'click');

    expect(pageClicks).toBe(0);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', reason: 'dispatch_binding_changed', dispatchCount: 0 });
    expect(acknowledgements).toHaveLength(0);
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('accepts a click whose event target is a nested child of the original Next button', () => {
    const { window, button, args, acknowledgements } = setup();
    const icon = window.document.createElement('span');
    icon.textContent = '→';
    icon.setAttribute('aria-hidden', 'true');
    button.textContent = '';
    button.setAttribute('aria-label', 'Continue');
    button.appendChild(icon);
    let pageClicks = 0;
    button.addEventListener('click', () => { pageClicks += 1; });

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, icon, 'pointerdown');
    dispatch(window, icon, 'mousedown');
    dispatch(window, icon, 'click');

    expect(pageClicks).toBe(1);
    expect(acknowledgements).toHaveLength(1);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'dispatched', dispatchCount: 1 });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('attests the click before a same-URL document teardown and rejects a forged acknowledgement', async () => {
    const { window, button, args, acknowledgements, acknowledgement } = setup();
    await expect(acknowledgement({ token: args.token, dispatchCount: 1 })).resolves.toBe(false);
    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');
    expect(acknowledgements).toHaveLength(1);

    const nextDocument = new JSDOM('<main>reloaded</main>', { url });
    dom!.window.close();
    dom = nextDocument;
    expect(readWorkdayStepDispatchGuardInPage(args.token, nextDocument.window)).toMatchObject({ status: 'missing' });
    expect(acknowledgements[0]).toMatchObject({
      token: args.token,
      buttonId: args.expectedButtonId,
      documentInstance: args.expectedDocumentInstance,
      controlInstance: args.expectedControlInstance,
      formId: args.expectedFormId,
      formInstance: args.expectedFormInstance,
      dispatchCount: 1,
    });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('refuses to arm if the accessible intent changed before the guarded dispatch is installed', () => {
    const { button, args } = setup();
    button.textContent = 'Submit application';
    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: false, reason: 'dispatch_binding_changed' });
    expect(readWorkdayStepDispatchGuardInPage(args.token, dom!.window)).toMatchObject({ status: 'missing' });
  });
});

describe('Workday same-form widget dispatch guard', () => {
  it('allows one source-bound widget click and restores every patched method', () => {
    const { window, form, button, args, acknowledgements } = setupWidget();
    const originalOpen = window.open;
    const originalPushState = window.history.pushState;
    const originalReplaceState = window.history.replaceState;
    const originalSubmit = window.HTMLFormElement.prototype.submit;
    const originalRequestSubmit = window.HTMLFormElement.prototype.requestSubmit;
    let pageClicks = 0;
    button.addEventListener('click', () => {
      pageClicks += 1;
      button.setAttribute('aria-expanded', 'true');
    });

    expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    expect(window.open).not.toBe(originalOpen);
    expect(window.history.pushState).not.toBe(originalPushState);
    expect(window.HTMLFormElement.prototype.submit).not.toBe(originalSubmit);
    expect(window.HTMLFormElement.prototype.requestSubmit).not.toBe(originalRequestSubmit);
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');

    expect(pageClicks).toBe(1);
    expect(acknowledgements).toHaveLength(1);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({
      status: 'dispatched', dispatchCount: 1, bindingMatches: true, completionSignal: true,
    });
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
    expect(window.open).toBe(originalOpen);
    expect(window.history.pushState).toBe(originalPushState);
    expect(window.history.replaceState).toBe(originalReplaceState);
    expect(window.HTMLFormElement.prototype.submit).toBe(originalSubmit);
    expect(window.HTMLFormElement.prototype.requestSubmit).toBe(originalRequestSubmit);
  });

  it('retains the submit trap after the widget signal and blocks a submit timer after resource idle', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    const navigation = navigationPageFixture();
    let submitEvents = 0;
    form.addEventListener('submit', () => { submitEvents += 1; });
    button.addEventListener('click', () => {
      button.setAttribute('aria-expanded', 'true');
      const request = { isNavigationRequest: () => false };
      navigation.emitPage('request', request);
      setTimeout(() => form.requestSubmit(), 10);
      setTimeout(() => navigation.emitPage('requestfinished', request), 30);
    });
    const frame = evaluationFrame(window);

    const status = await withWorkdayWidgetNavigationBlock(navigation.page, async requestGuard => {
      expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
      dispatch(window, button, 'pointerdown');
      dispatch(window, button, 'mousedown');
      dispatch(window, button, 'click');
      return waitForWorkdayWidgetDispatchCompletion(frame, args.token, requestGuard, 1_000);
    });

    expect(status).toMatchObject({ status: 'dispatched', completionSignal: true, leaseRetained: true });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(submitEvents).toBe(0);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({
      status: 'blocked', reason: 'widget_form_submit_blocked', leaseActive: true,
    });
    expect(navigation.unrouteCalls).toBe(0);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'missing' });
  });

  it('retains a page-session lease after a same-form widget state signal', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    const navigation = navigationPageFixture();
    const frame = evaluationFrame(window);
    button.addEventListener('click', () => {
      button.setAttribute('aria-expanded', 'true');
    });

    const status = await withWorkdayWidgetNavigationBlock(navigation.page, async requestGuard => {
      expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
      dispatch(window, button, 'pointerdown');
      dispatch(window, button, 'mousedown');
      dispatch(window, button, 'click');
      return waitForWorkdayWidgetDispatchCompletion(frame, args.token, requestGuard, 1_000);
    });

    expect(status).toMatchObject({ status: 'dispatched', completionSignal: true, leaseRetained: true });
    expect(navigation.unrouteCalls).toBe(0);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'missing' });
  });

  it('blocks a widget timer that submits after the old 500ms network-idle window', async () => {
    const { window, form, button, args } = setupWidget();
    const navigation = navigationPageFixture();
    const frame = evaluationFrame(window);
    let submitEvents = 0;
    form.addEventListener('submit', () => { submitEvents += 1; });
    button.addEventListener('click', () => {
      button.setAttribute('aria-expanded', 'true');
      setTimeout(() => form.requestSubmit(), 750);
    });

    const status = await withWorkdayWidgetNavigationBlock(navigation.page, async requestGuard => {
      expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
      dispatch(window, button, 'pointerdown');
      dispatch(window, button, 'mousedown');
      dispatch(window, button, 'click');
      return waitForWorkdayWidgetDispatchCompletion(frame, args.token, requestGuard, 1_000);
    });

    expect(status).toMatchObject({ status: 'dispatched', completionSignal: true, leaseRetained: true });
    // The former completion rule returned after 500ms of quiet, before this timer fired.
    await new Promise(resolve => setTimeout(resolve, 800));
    expect(submitEvents).toBe(0);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({
      status: 'blocked', reason: 'widget_form_submit_blocked',
    });
    expect(form.isConnected).toBe(true);
    expect(navigation.unrouteCalls).toBe(0);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
  });

  it('permits one delayed Next POST only after the same-form Next click and submitter are verified', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    form.method = 'post';
    const navigation = navigationPageFixture();
    const { frame, lease } = await completeWidgetLease(window, button, args, navigation);
    const next = window.document.createElement('button');
    next.type = 'submit';
    next.dataset.aaId = 'next-1';
    next.textContent = 'Next';
    form.append(next);
    controlIdentity.nodes.set(next, 'control-next-1');
    const stepArgs = {
      token: 'step-next-1',
      acknowledgementBindingName: args.acknowledgementBindingName,
      acknowledgementSecret: args.acknowledgementSecret,
      expectedButtonId: 'next-1',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-next-1',
      expectedFormId: args.expectedFormId,
      expectedFormInstance: args.expectedFormInstance,
      expectedFormAction: form.action,
      expectedFormActionAttribute: form.getAttribute('action'),
      expectedFormMethod: 'post',
      expectedFormMethodAttribute: form.getAttribute('method'),
      expectedFormTarget: '',
      expectedFormTargetAttribute: null,
      expectedHasSubmitterFormMethod: false,
      expectedSubmitterFormMethodAttribute: null,
      expectedSubmitterFormMethod: 'post',
      expectedHasSubmitterFormTarget: false,
      expectedSubmitterFormTargetAttribute: null,
      expectedSubmitterFormTarget: '',
      expectedHasSubmitterFormAction: false,
      expectedSubmitterFormActionAttribute: null,
      expectedSubmitterFormAction: form.action,
      expectedPageUrl: args.expectedPageUrl,
      expectedFrameUrl: args.expectedFrameUrl,
      nextPattern: NEXT_RE.source,
      nextFlags: NEXT_RE.flags,
      submitPattern: SUBMIT_RE.source,
      submitFlags: SUBMIT_RE.flags,
    };
    expect(armWorkdayStepDispatchGuardInPage(next, stepArgs)).toMatchObject({ ok: true });
    let submitEvents = 0;
    form.addEventListener('submit', event => { submitEvents += 1; event.preventDefault(); });
    next.addEventListener('click', () => setTimeout(() => form.requestSubmit(next), 750));
    expect(lease.authorizeVerifiedNavigation({
      token: 'step-get-is-rejected', frame, actionUrl: form.action, method: 'GET', verify: () => true,
    })).toBe(false);
    expect(lease.authorizeVerifiedNavigation({
      token: 'step-cross-origin-is-rejected', frame,
      actionUrl: 'https://external.example/apply', method: 'POST', verify: () => true,
    })).toBe(false);
    expect(lease.authorizeVerifiedNavigation({
      token: stepArgs.token,
      frame,
      actionUrl: form.action,
      method: 'POST',
      verify: () => {
        const receipt = readWorkdayStepDispatchGuardInPage(stepArgs.token, window);
        return receipt.status === 'dispatched' && receipt.dispatchCount === 1
          && receipt.submitCount === 1 && receipt.rawSubmitCount === 0
          && receipt.clickBindingMatches === true && receipt.submitBindingMatches === true
          && receipt.buttonId === 'next-1'
          && receipt.formId === 'form-1' && receipt.formInstance === 'control-form-1';
      },
    })).toBe(true);

    dispatch(window, next, 'pointerdown');
    dispatch(window, next, 'mousedown');
    dispatch(window, next, 'click');
    await new Promise(resolve => setTimeout(resolve, 800));
    expect(submitEvents).toBe(1);
    expect(readWorkdayStepDispatchGuardInPage(stepArgs.token, window)).toMatchObject({
      status: 'dispatched', dispatchCount: 1, submitCount: 1, bindingMatches: true,
    });

    let continued = 0;
    let aborted = 0;
    const routeHandler = navigation.routeHandler!;
    const firstRequest = navigationRequest(frame, form.action, 'POST');
    await routeHandler({
      request: () => navigationRequest(frame, `${form.action}/other`, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    const otherFrame = { evaluate: frame.evaluate };
    await routeHandler({
      request: () => navigationRequest(otherFrame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    await routeHandler({ request: () => firstRequest, fallback: async () => { continued += 1; }, abort: async () => { aborted += 1; } });
    await routeHandler({ request: () => navigationRequest(frame, form.action, 'POST'), fallback: async () => { continued += 1; }, abort: async () => { aborted += 1; } });
    expect({ continued, aborted }).toEqual({ continued: 1, aborted: 3 });
    expect(lease.navigationAuthorizationConsumed(stepArgs.token)).toBe(true);
    expect(lease.clearNavigationAuthorization(stepArgs.token)).toBe(true);
    expect(clearWorkdayStepDispatchGuardInPage(stepArgs.token, window)).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
  });

  it('requires onBeforeSubmit and the exact final click before one final POST handoff', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    form.method = 'post';
    installFinalFormGuardCaptureInPage(window.document);
    const navigation = navigationPageFixture();
    const { frame, lease } = await completeWidgetLease(window, button, args, navigation);
    const final = window.document.createElement('button');
    final.type = 'submit';
    final.dataset.aaId = 'final-1';
    final.textContent = 'Submit application';
    form.append(final);
    controlIdentity.nodes.set(final, 'control-final-1');
    const token = 'final-guard-1';
    expect(armFinalFormClickGuardInPage(final, {
      token,
      expectedButtonId: 'final-1',
      expectedFormId: 'form-1',
      expectedRoleFormId: '',
      expectedButtonName: 'Submit application',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-final-1',
      expectedFormInstance: args.expectedFormInstance,
    })).toMatchObject({ ok: true });
    let submitEvents = 0;
    form.addEventListener('submit', event => { submitEvents += 1; event.preventDefault(); });
    let beforeSubmitCompleted = false;
    const verifyFinalReceipt = async () => {
      if (!beforeSubmitCompleted) return false;
      const receipt = await frame.evaluate(readFinalFormGuardReceiptInPage, token);
      return receipt.status === 'click_checked' && receipt.bindingMatches === true
        && receipt.clickDispatched === true && receipt.clickCount === 1
        && receipt.submitCount === 1 && receipt.clickBindingMatches === true
        && receipt.submitBindingMatches === true
        && receipt.buttonId === 'final-1' && receipt.formId === 'form-1'
        && receipt.formAction === form.action && receipt.formMethod === 'post';
    };
    expect(lease.authorizeVerifiedNavigation({
      token,
      frame,
      actionUrl: form.action,
      method: 'POST',
      verify: verifyFinalReceipt,
    })).toBe(true);
    expect(armWorkdayFinalSubmitNavigationHandoffInPage(
      finalHandoffBinding(window, form, final, args, String(args.token), token),
      window,
    )).toMatchObject({ ok: true });
    let continued = 0;
    let aborted = 0;
    const routeHandler = navigation.routeHandler!;
    await routeHandler({
      request: () => navigationRequest(frame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    expect({ continued, aborted }).toEqual({ continued: 0, aborted: 1 });

    beforeSubmitCompleted = true;
    dispatch(window, final, 'pointerdown');
    dispatch(window, final, 'mousedown');
    dispatch(window, final, 'click');
    expect(readFinalFormGuardReceiptInPage(token, undefined, window)).toMatchObject({
      status: 'click_checked', bindingMatches: true, clickDispatched: true, clickCount: 1,
      clickBindingMatches: true, submitCount: 0,
    });
    form.requestSubmit(final);
    expect(submitEvents).toBe(1);
    expect(readFinalFormGuardReceiptInPage(token, undefined, window)).toMatchObject({
      submitCount: 1, submitBindingMatches: true,
    });
    await routeHandler({
      request: () => navigationRequest(frame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    await routeHandler({
      request: () => navigationRequest(frame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    expect({ continued, aborted }).toEqual({ continued: 1, aborted: 2 });
    expect(lease.navigationAuthorizationConsumed(token)).toBe(true);
    expect(lease.clearNavigationAuthorization(token)).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
  });

  it('authorizes one delayed final POST after network idle only when the same form submit receipt arrives', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    form.method = 'post';
    installFinalFormGuardCaptureInPage(window.document);
    const navigation = navigationPageFixture();
    const { frame, lease } = await completeWidgetLease(window, button, args, navigation);
    const final = window.document.createElement('button');
    final.type = 'submit';
    final.dataset.aaId = 'final-delayed-post-1';
    final.textContent = 'Submit application';
    form.append(final);
    controlIdentity.nodes.set(final, 'control-final-delayed-post-1');
    const token = 'final-delayed-post-guard-1';
    expect(armFinalFormClickGuardInPage(final, {
      token,
      expectedButtonId: 'final-delayed-post-1',
      expectedFormId: 'form-1',
      expectedButtonName: 'Submit application',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-final-delayed-post-1',
      expectedFormInstance: args.expectedFormInstance,
    })).toMatchObject({ ok: true });

    let beforeSubmitCompleted = false;
    const verifyFinalReceipt = async () => {
      if (!beforeSubmitCompleted) return false;
      const receipt = await frame.evaluate(readFinalFormGuardReceiptInPage, token);
      return receipt.status === 'click_checked' && receipt.bindingMatches === true
        && receipt.clickDispatched === true && receipt.clickCount === 1
        && receipt.submitCount === 1 && receipt.clickBindingMatches === true
        && receipt.submitBindingMatches === true && receipt.buttonId === 'final-delayed-post-1'
        && receipt.formId === 'form-1' && receipt.submitterFormAction === form.action
        && receipt.submitterFormMethod === 'post' && receipt.submitterFormTarget === '';
    };
    expect(lease.authorizeVerifiedNavigation({ token, frame, actionUrl: form.action, method: 'POST', verify: verifyFinalReceipt })).toBe(true);
    expect(armWorkdayFinalSubmitNavigationHandoffInPage(
      finalHandoffBinding(window, form, final, args, String(args.token), token),
      window,
    )).toMatchObject({ ok: true });

    let continued = 0;
    let aborted = 0;
    let routeResult: Promise<void> | null = null;
    form.addEventListener('submit', event => {
      event.preventDefault();
      routeResult = navigation.routeHandler!({
        request: () => navigationRequest(frame, form.action, 'POST'),
        fallback: async () => { continued += 1; },
        abort: async () => { aborted += 1; },
      });
    });
    final.addEventListener('click', () => {
      setTimeout(() => form.requestSubmit(final), 750);
    });
    beforeSubmitCompleted = true;
    dispatch(window, final, 'pointerdown');
    dispatch(window, final, 'mousedown');
    dispatch(window, final, 'click');

    expect(await lease.waitForResourceIdle(1_000, 500)).toBe(true);
    expect(readFinalFormGuardReceiptInPage(token, undefined, window)).toMatchObject({
      clickDispatched: true, clickCount: 1, submitCount: 0,
    });
    expect(lease.navigationAuthorizationConsumed(token)).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 800));
    expect(readFinalFormGuardReceiptInPage(token, undefined, window)).toMatchObject({
      bindingMatches: true, clickCount: 1, submitCount: 1, submitBindingMatches: true,
    });
    expect(routeResult).not.toBeNull();
    await routeResult;
    expect({ continued, aborted }).toEqual({ continued: 1, aborted: 0 });
    expect(lease.navigationAuthorizationConsumed(token)).toBe(true);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    expect(clearFinalFormGuardInPage(final, token)).toBe(true);
    expect(lease.clearNavigationAuthorization(token)).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
  });

  it('blocks raw form.submit() on a source-bound Workday final form', () => {
    const { window, form, args, controlIdentity } = setupWidget();
    form.method = 'post';
    const nativeSubmit = window.HTMLFormElement.prototype.submit;
    const final = window.document.createElement('button');
    final.type = 'submit';
    final.dataset.aaId = 'final-raw-1';
    final.textContent = 'Submit application';
    form.append(final);
    controlIdentity.nodes.set(final, 'control-final-raw-1');
    installFinalFormGuardCaptureInPage(window.document);

    expect(armFinalFormClickGuardInPage(final, {
      token: 'final-raw-guard-1',
      expectedButtonId: 'final-raw-1',
      expectedFormId: 'form-1',
      expectedButtonName: 'Submit application',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-final-raw-1',
      expectedFormInstance: args.expectedFormInstance,
    })).toMatchObject({ ok: true });
    expect(window.HTMLFormElement.prototype.submit).not.toBe(nativeSubmit);

    expect(() => form.submit()).not.toThrow();
    expect(readFinalFormGuardReceiptInPage('final-raw-guard-1', undefined, window)).toMatchObject({
      status: 'blocked_before_click', clickDispatched: false, submitCount: 0,
    });
    expect(form.isConnected).toBe(true);
    expect(clearFinalFormGuardInPage(final, 'final-raw-guard-1')).toBe(true);
    expect(window.HTMLFormElement.prototype.submit).toBe(nativeSubmit);
  });

  it('keeps a final Workday guard and route lease through a submit timer after the old idle window', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    form.method = 'post';
    installFinalFormGuardCaptureInPage(window.document);
    const navigation = navigationPageFixture();
    const { frame, lease } = await completeWidgetLease(window, button, args, navigation);
    const final = window.document.createElement('button');
    final.type = 'submit';
    final.dataset.aaId = 'final-delayed-1';
    final.textContent = 'Submit application';
    form.append(final);
    controlIdentity.nodes.set(final, 'control-final-delayed-1');
    let submitEvents = 0;
    form.addEventListener('submit', event => { submitEvents += 1; event.preventDefault(); });
    final.addEventListener('click', () => {
      setTimeout(() => form.requestSubmit(final), 750);
    });
    const token = 'final-delayed-guard-1';
    let cleanupCalls = 0;
    expect(lease.retain(async () => {
      cleanupCalls += 1;
      clearFinalFormGuardInPage(final, token);
    })).toBe(true);
    expect(armFinalFormClickGuardInPage(final, {
      token,
      expectedButtonId: 'final-delayed-1',
      expectedFormId: 'form-1',
      expectedButtonName: 'Submit application',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-final-delayed-1',
      expectedFormInstance: args.expectedFormInstance,
    })).toMatchObject({ ok: true });
    expect(lease.authorizeVerifiedNavigation({
      token,
      frame,
      actionUrl: form.action,
      method: 'POST',
      verify: () => {
        const receipt = readFinalFormGuardReceiptInPage(token, undefined, window);
        return receipt.bindingMatches === true && receipt.clickDispatched === true
          && receipt.clickCount === 1 && receipt.submitCount === 1
          && receipt.submitBindingMatches === true;
      },
    })).toBe(true);
    expect(armWorkdayFinalSubmitNavigationHandoffInPage(
      finalHandoffBinding(window, form, final, args, String(args.token), token),
      window,
    )).toMatchObject({ ok: true });
    dispatch(window, final, 'pointerdown');
    dispatch(window, final, 'mousedown');
    dispatch(window, final, 'click');
    expect(readFinalFormGuardReceiptInPage(token, undefined, window)).toMatchObject({
      status: 'click_checked', clickDispatched: true, clickCount: 1, submitCount: 0,
    });
    await new Promise(resolve => setTimeout(resolve, 800));
    expect(readFinalFormGuardReceiptInPage(token, undefined, window)).toMatchObject({
      status: 'click_checked', bindingMatches: true, clickCount: 1, submitCount: 1,
      clickBindingMatches: true, submitBindingMatches: true,
    });
    expect(submitEvents).toBe(1);
    expect(lease.retained).toBe(true);
    expect(navigation.unrouteCalls).toBe(0);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    const beforeUnload = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(false);
    let continued = 0;
    let aborted = 0;
    await navigation.routeHandler!({
      request: () => navigationRequest(frame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    const secondBeforeUnload = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(secondBeforeUnload);
    expect(secondBeforeUnload.defaultPrevented).toBe(true);
    await navigation.routeHandler!({
      request: () => navigationRequest(frame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    expect({ continued, aborted }).toEqual({ continued: 1, aborted: 1 });
    expect(lease.navigationAuthorizationConsumed(token)).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
    expect(cleanupCalls).toBe(1);
  });

  it.each([
    ['mixed-case external destination', 'https://EXTERNAL.example/apply'],
    ['another Workday tenant destination', 'https://tenant.wd3.myworkdayjobs.com/en-US/OtherTenant/job/Zurich/Role_R-42/apply/applyManually'],
  ])('keeps the final handoff closed for %s', async (_caseName, actionUrl) => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    form.method = 'post';
    installFinalFormGuardCaptureInPage(window.document);
    const navigation = navigationPageFixture();
    const { lease } = await completeWidgetLease(window, button, args, navigation);
    const final = window.document.createElement('button');
    final.type = 'submit';
    final.dataset.aaId = 'final-mismatched-destination';
    final.setAttribute('formaction', actionUrl);
    final.textContent = 'Submit application';
    form.append(final);
    controlIdentity.nodes.set(final, 'control-final-mismatched-destination');
    const token = 'final-mismatched-destination-guard';
    expect(armFinalFormClickGuardInPage(final, {
      token,
      expectedButtonId: 'final-mismatched-destination',
      expectedFormId: 'form-1',
      expectedButtonName: 'Submit application',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-final-mismatched-destination',
      expectedFormInstance: args.expectedFormInstance,
    })).toMatchObject({ ok: true });
    expect(armWorkdayFinalSubmitNavigationHandoffInPage(
      finalHandoffBinding(window, form, final, args, String(args.token), token),
      window,
    )).toMatchObject({ ok: false });

    let submitEvents = 0;
    form.addEventListener('submit', event => { submitEvents += 1; event.preventDefault(); });
    dispatch(window, final, 'pointerdown');
    dispatch(window, final, 'mousedown');
    dispatch(window, final, 'click');
    form.requestSubmit(final);
    const beforeUnload = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(submitEvents).toBe(0);
    expect(beforeUnload.defaultPrevented).toBe(true);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  it('does not arm a final navigation handoff for a different form', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    form.method = 'post';
    installFinalFormGuardCaptureInPage(window.document);
    const navigation = navigationPageFixture();
    await completeWidgetLease(window, button, args, navigation);
    const otherForm = window.document.createElement('form');
    otherForm.dataset.aaId = 'form-2';
    window.document.body.append(otherForm);
    const otherFinal = window.document.createElement('button');
    otherFinal.type = 'submit';
    otherFinal.dataset.aaId = 'final-other-form';
    otherFinal.textContent = 'Submit application';
    otherForm.append(otherFinal);
    controlIdentity.nodes.set(otherForm, 'control-form-2');
    controlIdentity.nodes.set(otherFinal, 'control-final-other-form');
    const token = 'final-other-form-guard';
    expect(armFinalFormClickGuardInPage(otherFinal, {
      token,
      expectedButtonId: 'final-other-form',
      expectedFormId: 'form-2',
      expectedButtonName: 'Submit application',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-final-other-form',
      expectedFormInstance: 'control-form-2',
    })).toMatchObject({ ok: true });
    expect(armWorkdayFinalSubmitNavigationHandoffInPage({
      ...finalHandoffBinding(window, otherForm, otherFinal, args, String(args.token), token),
      formId: 'form-2',
      formInstance: 'control-form-2',
    }, window)).toMatchObject({ ok: false });

    let otherFormSubmit = 0;
    otherForm.addEventListener('submit', event => { otherFormSubmit += 1; event.preventDefault(); });
    dispatch(window, otherFinal, 'pointerdown');
    dispatch(window, otherFinal, 'mousedown');
    dispatch(window, otherFinal, 'click');
    otherForm.requestSubmit(otherFinal);
    expect(otherFormSubmit).toBe(0);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    expect(otherForm.isConnected).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  it('arms every same-form widget lease atomically and permits only one verified final navigation', async () => {
    const { window, form, button, args, controlIdentity } = setupWidget();
    form.method = 'post';
    installFinalFormGuardCaptureInPage(window.document);
    const navigation = navigationPageFixture();
    const { frame, lease } = await completeWidgetLease(window, button, args, navigation);
    const second = window.document.createElement('button');
    second.type = 'button';
    second.dataset.aaId = 'button-2';
    second.textContent = 'Choose location';
    second.setAttribute('aria-expanded', 'false');
    form.append(second);
    controlIdentity.nodes.set(second, 'control-button-2');
    second.addEventListener('click', () => second.setAttribute('aria-expanded', 'true'));
    const secondArgs = {
      ...args,
      token: 'dispatch-test-second-widget',
      expectedButtonId: 'button-2',
      expectedControlInstance: 'control-button-2',
      expectedButtonNames: ['Choose location'],
    };
    expect(armWorkdayWidgetDispatchGuardInPage(second, secondArgs)).toMatchObject({ ok: true });
    dispatch(window, second, 'pointerdown');
    dispatch(window, second, 'mousedown');
    dispatch(window, second, 'click');
    expect(await waitForWorkdayWidgetDispatchCompletion(frame, secondArgs.token, lease, 1_000))
      .toMatchObject({ status: 'dispatched', leaseRetained: true });

    const final = window.document.createElement('button');
    final.type = 'submit';
    final.dataset.aaId = 'final-multi-lease';
    final.textContent = 'Submit application';
    form.append(final);
    controlIdentity.nodes.set(final, 'control-final-multi-lease');
    const finalToken = 'final-multi-lease-guard';
    expect(armFinalFormClickGuardInPage(final, {
      token: finalToken,
      expectedButtonId: 'final-multi-lease',
      expectedFormId: 'form-1',
      expectedButtonName: 'Submit application',
      expectedDocumentInstance: args.expectedDocumentInstance,
      expectedControlInstance: 'control-final-multi-lease',
      expectedFormInstance: args.expectedFormInstance,
    })).toMatchObject({ ok: true });
    const sharedBinding = finalHandoffBinding(window, form, final, args, String(args.token), finalToken);
    const leaseTokens = [String(args.token), String(secondArgs.token)];
    const multiBinding = { ...sharedBinding, leaseToken: undefined };
    controlIdentity.nodes.set(second, 'stale-control-instance');
    expect(armWorkdayFinalSubmitNavigationHandoffInPage(multiBinding, window)).toMatchObject({ ok: false });
    expect(clearWorkdayFinalSubmitNavigationHandoffInPage({
      leaseToken: leaseTokens[0], finalToken,
    }, window)).toBe(false);
    expect(clearWorkdayFinalSubmitNavigationHandoffInPage({
      leaseToken: leaseTokens[1], finalToken,
    }, window)).toBe(false);
    controlIdentity.nodes.set(second, 'control-button-2');
    expect(armWorkdayFinalSubmitNavigationHandoffInPage(multiBinding, window))
      .toMatchObject({ ok: true, leaseCount: 2 });

    let submitEvents = 0;
    form.addEventListener('submit', event => { submitEvents += 1; event.preventDefault(); });
    expect(lease.authorizeVerifiedNavigation({
      token: finalToken,
      frame,
      actionUrl: form.action,
      method: 'POST',
      verify: () => {
        const receipt = readFinalFormGuardReceiptInPage(finalToken, undefined, window);
        return receipt.bindingMatches === true && receipt.clickDispatched === true
          && receipt.clickCount === 1 && receipt.submitCount === 1
          && receipt.submitBindingMatches === true;
      },
    })).toBe(true);
    dispatch(window, final, 'pointerdown');
    dispatch(window, final, 'mousedown');
    dispatch(window, final, 'click');
    form.requestSubmit(final);
    expect(submitEvents).toBe(1);
    const firstUnload = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(firstUnload);
    expect(firstUnload.defaultPrevented).toBe(false);

    let continued = 0;
    let aborted = 0;
    await navigation.routeHandler!({
      request: () => navigationRequest(frame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    const replayUnload = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(replayUnload);
    expect(replayUnload.defaultPrevented).toBe(true);
    await navigation.routeHandler!({
      request: () => navigationRequest(frame, form.action, 'POST'),
      fallback: async () => { continued += 1; },
      abort: async () => { aborted += 1; },
    });
    expect({ continued, aborted }).toEqual({ continued: 1, aborted: 1 });
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
  });

  it.each([
    ['form.submit()', (form: HTMLFormElement) => form.submit(), 'widget_form_submit_blocked'],
    ['form.requestSubmit()', (form: HTMLFormElement) => form.requestSubmit(), 'widget_form_submit_blocked'],
    ['history.pushState()', (_form: HTMLFormElement, window: BrowserWindow) => window.history.pushState({}, '', '?changed=1'), 'widget_navigation_blocked'],
    ['window.open()', (_form: HTMLFormElement, window: BrowserWindow) => window.open('https://external.example/'), 'widget_navigation_blocked'],
  ])('blocks a widget handler that calls %s before form or URL changes', (_name, invoke, reason) => {
    const { window, form, button, args, acknowledgements } = setupWidget();
    let handlerRan = false;
    button.addEventListener('click', () => {
      handlerRan = true;
      invoke(form, window);
    });

    expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');

    expect(handlerRan).toBe(true);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', reason });
    expect(acknowledgements).toHaveLength(1);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('blocks requestSubmit from a different form and rejects a moved widget owner', () => {
    const { window, form, button, args } = setupWidget();
    const otherForm = window.document.createElement('form');
    window.document.body.appendChild(otherForm);
    let pageClicks = 0;
    button.addEventListener('click', () => {
      otherForm.requestSubmit();
      pageClicks += 1;
    });
    expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');
    expect(pageClicks).toBe(1);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({
      status: 'blocked', reason: 'widget_form_submit_blocked',
    });
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);

    const moved = setupWidget();
    const otherOwner = moved.window.document.createElement('form');
    otherOwner.dataset.aaId = 'form-other';
    moved.window.document.body.appendChild(otherOwner);
    otherOwner.appendChild(moved.button);
    moved.controlIdentity.nodes.set(otherOwner, 'control-form-other');
    expect(armWorkdayWidgetDispatchGuardInPage(moved.button, moved.args))
      .toMatchObject({ ok: false, reason: 'dispatch_binding_changed' });
  });

  it('refuses cross-origin P/F, non-self form targets, and Next or Submit via aria-labelledby', () => {
    const crossOrigin = setupWidget({
      pageUrl: url,
      frameUrl: 'https://external.wd3.myworkdayjobs.com/en-US/Tenant/application?flow=1',
    });
    expect(armWorkdayWidgetDispatchGuardInPage(crossOrigin.button, crossOrigin.args))
      .toMatchObject({ ok: false, reason: 'dispatch_binding_changed' });

    const otherTarget = setupWidget();
    otherTarget.form.target = '_blank';
    expect(armWorkdayWidgetDispatchGuardInPage(otherTarget.button, otherTarget.args))
      .toMatchObject({ ok: false, reason: 'dispatch_binding_changed' });

    for (const name of ['Continue to next step', 'Submit application']) {
      const labelled = setupWidget();
      const label = labelled.window.document.createElement('span');
      label.id = 'widget-label';
      label.textContent = name;
      labelled.window.document.body.appendChild(label);
      labelled.button.setAttribute('aria-labelledby', label.id);
      labelled.args.expectedButtonNames = ['Choose department', name];
      expect(armWorkdayWidgetDispatchGuardInPage(labelled.button, labelled.args))
        .toMatchObject({ ok: false, reason: 'dispatch_binding_changed' });
    }
  });

  it('aborts location and form-target navigation requests before the page or frame changes', async () => {
    let routeHandler: ((route: any) => Promise<void>) | null = null;
    const pageUrl = url;
    const frameUrl = url;
    const page: any = { once: () => {}, on: () => {}, off: () => {} };
    const context = {
      pages: () => [page],
      route: async (_pattern: string, handler: (route: any) => Promise<void>) => { routeHandler = handler; },
      unroute: async () => {},
      once: () => {},
    };
    page.context = () => context;
    const blocked: string[] = [];
    let resourceFallbacks = 0;

    const result = await withWorkdayWidgetNavigationBlock(page, async guard => {
      await routeHandler!({
        request: () => ({ isNavigationRequest: () => false }),
        fallback: async () => { resourceFallbacks += 1; },
      });
      for (const attempt of ['location.href', 'location.assign', 'location.replace', 'form target']) {
        const route = {
          request: () => ({ isNavigationRequest: () => true }),
          abort: async () => { blocked.push(attempt); },
        };
        await routeHandler!(route);
      }
      return guard.blockedNavigations;
    });

    expect(result).toBe(4);
    expect(resourceFallbacks).toBe(1);
    expect(blocked).toEqual(['location.href', 'location.assign', 'location.replace', 'form target']);
    expect(pageUrl).toBe(url);
    expect(frameUrl).toBe(url);
  });

  it('retains the navigation route until page close when a delayed widget navigation is blocked', async () => {
    const { window, form, button, args } = setupWidget();
    const navigation = navigationPageFixture();
    let guardCleanupCalls = 0;
    let blocked = 0;
    const frame = evaluationFrame(window);
    let result: { status: string; blockedNavigations: number } | undefined;

    button.addEventListener('click', () => {
      button.setAttribute('aria-expanded', 'true');
      const request = { isNavigationRequest: () => false };
      navigation.emitPage('request', request);
      setTimeout(() => {
        void navigation.routeHandler!({
          request: () => ({ isNavigationRequest: () => true }),
          abort: async () => { blocked += 1; },
        });
      }, 0);
      setTimeout(() => navigation.emitPage('requestfinished', request), 30);
    });
    result = await withWorkdayWidgetNavigationBlock(navigation.page, async requestGuard => {
      expect(armWorkdayWidgetDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
      dispatch(window, button, 'pointerdown');
      dispatch(window, button, 'mousedown');
      dispatch(window, button, 'click');
      const status = await waitForWorkdayWidgetDispatchCompletion(frame, args.token, requestGuard, 1_000);
      expect(status).toMatchObject({ status: 'dispatched', completionSignal: true, leaseRetained: true });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(requestGuard.blockedNavigations).toBe(1);
      expect(requestGuard.retain(async () => {
        guardCleanupCalls += 1;
        clearWorkdayStepDispatchGuardInPage(args.token, window);
      })).toBe(true);
      return { status: status.status, blockedNavigations: requestGuard.blockedNavigations };
    });

    expect(result).toEqual({ status: 'dispatched', blockedNavigations: 1 });
    expect(blocked).toBe(1);
    expect(navigation.unrouteCalls).toBe(0);
    expect(window.location.href).toBe(args.expectedFrameUrl);
    expect(form.isConnected).toBe(true);
    await navigation.routeHandler!({
      request: () => ({ isNavigationRequest: () => true }),
      abort: async () => { blocked += 1; },
    });
    expect(blocked).toBe(2);
    expect(navigation.unrouteCalls).toBe(0);

    navigation.emitClose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.unrouteCalls).toBe(1);
    expect(guardCleanupCalls).toBe(1);
  });
});
