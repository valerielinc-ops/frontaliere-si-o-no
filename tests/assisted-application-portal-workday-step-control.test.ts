import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { NEXT_RE, SUBMIT_RE } from '../scripts/assisted-application/lib/portal/fill.mjs';
import {
  armWorkdayStepDispatchGuardInPage,
  clearWorkdayStepDispatchGuardInPage,
  readWorkdayStepDispatchGuardInPage,
} from '../scripts/assisted-application/lib/portal/workday-step-control.mjs';

const url = 'https://tenant.wd3.myworkdayjobs.com/en-US/Tenant/job/Zurich/Role_R-42/apply/applyManually';
let dom: JSDOM | null = null;

function setup({ pageUrl = url, frameUrl = pageUrl }: { pageUrl?: string; frameUrl?: string } = {}) {
  dom = new JSDOM('<iframe></iframe>', { url: pageUrl });
  const parentWindow = dom.window;
  const iframe = parentWindow.document.querySelector('iframe')!;
  iframe.src = frameUrl;
  const window = iframe.contentWindow!;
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
    expectedPageUrl: pageUrl,
    expectedFrameUrl: frameUrl,
    nextPattern: NEXT_RE.source,
    nextFlags: NEXT_RE.flags,
    submitPattern: SUBMIT_RE.source,
    submitFlags: SUBMIT_RE.flags,
  };
  const acknowledgement = (receipt: Record<string, unknown>) => {
    if (receipt.secret !== args.acknowledgementSecret) return Promise.resolve(false);
    acknowledgements.push(receipt);
    return Promise.resolve(true);
  };
  Object.defineProperty(window, args.acknowledgementBindingName, { value: acknowledgement });
  return { window, parentWindow, form, button, controlIdentity, args, acknowledgements, acknowledgement };
}

function dispatch(window: Window, target: Element, type: string) {
  const event = window.document.createEvent('Event');
  event.initEvent(type, true, true);
  target.dispatchEvent(event);
  return event;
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
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', reason: 'dispatch_target_changed' });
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
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', reason: 'dispatch_target_changed', dispatchCount: 0 });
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
