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

function setup() {
  dom = new JSDOM('<form data-aa-id="form-1"><button type="button" data-aa-id="button-1">Continue</button></form>', { url });
  const { window } = dom;
  const form = window.document.querySelector('form')!;
  const button = window.document.querySelector('button')!;
  Object.defineProperty(window.document, '__frontalierePortalDocumentInstance', { value: 'document-1' });
  window.__frontalierePortalControlIdentity = {
    nodes: new WeakMap([[form, 'control-form-1'], [button, 'control-button-1']]),
  };
  const args = {
    token: 'dispatch-test',
    expectedButtonId: 'button-1',
    expectedDocumentInstance: 'document-1',
    expectedControlInstance: 'control-button-1',
    expectedFormId: 'form-1',
    expectedFormInstance: 'control-form-1',
    expectedUrl: url,
    nextPattern: NEXT_RE.source,
    nextFlags: NEXT_RE.flags,
    submitPattern: SUBMIT_RE.source,
    submitFlags: SUBMIT_RE.flags,
  };
  return { window, form, button, args };
}

function dispatch(window: Window, target: Element, type: string) {
  return target.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
}

afterEach(() => {
  dom?.window.close();
  dom = null;
});

describe('Workday Next dispatch guard', () => {
  it('dispatches the unchanged original Next control once and removes listeners on cleanup', () => {
    const { window, button, args } = setup();
    const pageHandler = () => { button.setAttribute('data-clicked', 'true'); };
    button.addEventListener('click', pageHandler);

    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });
    dispatch(window, button, 'pointerdown');
    dispatch(window, button, 'mousedown');
    dispatch(window, button, 'click');
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'dispatched', dispatchCount: 1 });
    expect(button.getAttribute('data-clicked')).toBe('true');
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);

    button.removeAttribute('data-clicked');
    dispatch(window, button, 'click');
    expect(button.getAttribute('data-clicked')).toBe('true');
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
    const { window, form, button, args } = setup();
    let pageClicks = 0;
    button.addEventListener('click', () => { pageClicks += 1; });
    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: true });

    const replacement = window.document.createElement('button');
    replacement.type = 'button';
    replacement.dataset.aaId = args.expectedButtonId;
    replacement.textContent = 'Continue';
    form.replaceChild(replacement, button);
    window.__frontalierePortalControlIdentity.nodes.set(replacement, 'control-button-replacement');
    replacement.addEventListener('click', () => { pageClicks += 1; });
    dispatch(window, replacement, 'pointerdown');
    dispatch(window, replacement, 'mousedown');
    dispatch(window, replacement, 'click');

    expect(pageClicks).toBe(0);
    expect(readWorkdayStepDispatchGuardInPage(args.token, window)).toMatchObject({ status: 'blocked', reason: 'dispatch_target_changed' });
    expect(clearWorkdayStepDispatchGuardInPage(args.token, window)).toBe(true);
  });

  it('refuses to arm if the accessible intent changed before the guarded dispatch is installed', () => {
    const { button, args } = setup();
    button.textContent = 'Submit application';
    expect(armWorkdayStepDispatchGuardInPage(button, args)).toMatchObject({ ok: false, reason: 'dispatch_binding_changed' });
    expect(readWorkdayStepDispatchGuardInPage(args.token, dom!.window)).toMatchObject({ status: 'missing' });
  });
});
