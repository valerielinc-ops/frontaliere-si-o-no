/**
 * Arm a one-control event guard in the exact browser frame. The window capture
 * listener runs synchronously before document/target handlers, so a changed or
 * replaced Next control cannot reach Workday's click handler.
 */
export function armWorkdayStepDispatchGuardInPage(button, {
  token = '',
  expectedButtonId = '',
  acknowledgementBindingName = '',
  acknowledgementSecret = '',
  expectedDocumentInstance = '',
  expectedControlInstance = '',
  expectedFormId = '',
  expectedFormInstance = '',
  expectedFormAction = '',
  expectedFormActionAttribute = null,
  expectedFormMethod = 'get',
  expectedFormMethodAttribute = null,
  expectedFormTarget = '',
  expectedFormTargetAttribute = null,
  expectedHasSubmitterFormMethod = false,
  expectedSubmitterFormMethodAttribute = null,
  expectedSubmitterFormMethod = 'get',
  expectedHasSubmitterFormTarget = false,
  expectedSubmitterFormTargetAttribute = null,
  expectedSubmitterFormTarget = '',
  expectedHasSubmitterFormAction = false,
  expectedSubmitterFormActionAttribute = null,
  expectedSubmitterFormAction = '',
  expectedPageUrl = '',
  expectedFrameUrl = '',
  nextPattern = '',
  nextFlags = 'i',
  submitPattern = '',
  submitFlags = 'i',
  allowNonTargetChoiceClicks = false,
  allowImplicitHandoff = false,
} = {}) {
  const document = button?.ownerDocument;
  const view = document?.defaultView;
  const fail = reason => ({ ok: false, reason });
  if (!document || !view || typeof token !== 'string' || !token
    || !expectedButtonId || !expectedDocumentInstance || !expectedControlInstance
    || !acknowledgementBindingName || !acknowledgementSecret
    || typeof view[acknowledgementBindingName] !== 'function'
    || !expectedFormId || !expectedFormInstance || !expectedFormAction || !expectedSubmitterFormAction
    || !expectedPageUrl || !expectedFrameUrl
    || typeof expectedHasSubmitterFormAction !== 'boolean'
    || typeof expectedHasSubmitterFormMethod !== 'boolean'
    || typeof expectedHasSubmitterFormTarget !== 'boolean'
    || !['get', 'post'].includes(String(expectedFormMethod).toLowerCase())
    || !['get', 'post'].includes(String(expectedSubmitterFormMethod).toLowerCase())
    || !['', '_self'].includes(String(expectedFormTarget).toLowerCase())
    || !['', '_self'].includes(String(expectedSubmitterFormTarget).toLowerCase())
    || !(expectedFormActionAttribute === null || typeof expectedFormActionAttribute === 'string')
    || !(expectedFormMethodAttribute === null || typeof expectedFormMethodAttribute === 'string')
    || !(expectedFormTargetAttribute === null || typeof expectedFormTargetAttribute === 'string')
    || !(expectedSubmitterFormMethodAttribute === null || typeof expectedSubmitterFormMethodAttribute === 'string')
    || !(expectedSubmitterFormTargetAttribute === null || typeof expectedSubmitterFormTargetAttribute === 'string')
    || !(expectedSubmitterFormActionAttribute === null || typeof expectedSubmitterFormActionAttribute === 'string')) return fail('invalid_dispatch_binding');
  try {
    // Cross-origin parent/frame ownership has no source-backed proof in this
    // flow. Reject it before installing a dispatch guard or allowing a click.
    const pageOrigin = new URL(expectedPageUrl).origin;
    if (pageOrigin !== new URL(expectedFrameUrl).origin
      || new URL(expectedFormAction).origin !== pageOrigin
      || new URL(expectedSubmitterFormAction).origin !== pageOrigin) {
      return fail('dispatch_binding_changed');
    }
  } catch {
    return fail('invalid_dispatch_binding');
  }
  let nextRe;
  let submitRe;
  try {
    nextRe = new RegExp(nextPattern, nextFlags);
    submitRe = new RegExp(submitPattern, submitFlags);
  } catch {
    return fail('invalid_dispatch_patterns');
  }

  const identityState = view.__frontalierePortalControlIdentity;
  const compact = value => String(value ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim();
  const renderedText = control => {
    const clone = control?.cloneNode?.(true);
    clone?.querySelectorAll?.('[aria-hidden="true"], svg').forEach(node => node.remove());
    return compact(clone?.textContent ?? control?.textContent);
  };
  const labelsFor = control => {
    const labelledBy = String(control?.getAttribute?.('aria-labelledby') || '').split(/\s+/u)
      .filter(Boolean).map(id => document.getElementById(id)?.innerText || document.getElementById(id)?.textContent || '').filter(Boolean).join(' ');
    const associatedLabels = control?.labels
      ? [...control.labels].map(label => label?.innerText || label?.textContent || '').filter(Boolean).join(' ')
      : '';
    return [...new Set([
      renderedText(control),
      control?.value,
      control?.getAttribute?.('aria-label'),
      control?.getAttribute?.('alt'),
      associatedLabels,
      control?.getAttribute?.('title'),
      labelledBy,
    ].map(compact).filter(Boolean))];
  };
  const hasNextOnlyName = control => {
    const labels = labelsFor(control);
    return labels.length > 0 && labels.every(label => nextRe.test(label) && !submitRe.test(label));
  };
  const isUniqueIdOwner = (id, owner) => {
    if (!id) return false;
    const matches = [...document.querySelectorAll('[data-aa-id]')]
      .filter(element => element.getAttribute('data-aa-id') === id);
    return matches.length === 1 && matches[0] === owner;
  };
  const liveBindingMatches = () => {
    let currentPageUrl = '';
    try {
      // Workday frames are currently accepted only when same-origin with the
      // selected posting page. Reading top.location.href is synchronous in
      // that contract and throws for cross-origin frames, which remain unknown.
      currentPageUrl = String(view.top?.location?.href || '');
    } catch {
      return false;
    }
    if (!button.isConnected || button.ownerDocument !== document
      || String(document.__frontalierePortalDocumentInstance || '') !== expectedDocumentInstance
      || currentPageUrl !== expectedPageUrl
      || String(view.location?.href || '') !== expectedFrameUrl
      || !isUniqueIdOwner(expectedButtonId, button)
      || String(button.getAttribute('data-aa-id') || '') !== expectedButtonId
      || String(identityState?.nodes?.get(button) || '') !== expectedControlInstance
      || button.disabled === true || String(button.getAttribute('aria-disabled') || '').toLowerCase() === 'true'
      || button.hidden === true || String(button.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return false;
    const owner = button.form || button.closest?.('form') || null;
    const hasSubmitterFormAction = button.hasAttribute('formaction');
    const submitterFormActionAttribute = hasSubmitterFormAction ? button.getAttribute('formaction') : null;
    const hasSubmitterFormMethod = button.hasAttribute('formmethod');
    const submitterFormMethodAttribute = hasSubmitterFormMethod ? button.getAttribute('formmethod') : null;
    const hasSubmitterFormTarget = button.hasAttribute('formtarget');
    const submitterFormTargetAttribute = hasSubmitterFormTarget ? button.getAttribute('formtarget') : null;
    let submitterFormAction = '';
    let submitterFormMethod = '';
    let submitterFormTarget = '';
    try {
      submitterFormAction = hasSubmitterFormAction
        ? new URL(submitterFormActionAttribute || '', document.baseURI).href
        : String(owner?.action || '');
      submitterFormMethod = hasSubmitterFormMethod
        ? String(button.formMethod || owner?.method || 'get').toLowerCase()
        : String(owner?.method || 'get').toLowerCase();
      submitterFormTarget = hasSubmitterFormTarget
        ? String(button.formTarget || '').toLowerCase()
        : String(owner?.target || '').toLowerCase();
    } catch {
      return false;
    }
    return Boolean(owner
      && String(owner.getAttribute('data-aa-id') || '') === expectedFormId
      && String(identityState?.nodes?.get(owner) || '') === expectedFormInstance
      && isUniqueIdOwner(expectedFormId, owner)
      && String(owner.action || '') === expectedFormAction
      && owner.getAttribute('action') === expectedFormActionAttribute
      && String(owner.method || 'get').toLowerCase() === expectedFormMethod
      && owner.getAttribute('method') === expectedFormMethodAttribute
      && String(owner.target || '').toLowerCase() === expectedFormTarget
      && owner.getAttribute('target') === expectedFormTargetAttribute
      && hasSubmitterFormAction === expectedHasSubmitterFormAction
      && submitterFormActionAttribute === expectedSubmitterFormActionAttribute
      && submitterFormAction === expectedSubmitterFormAction
      && hasSubmitterFormMethod === expectedHasSubmitterFormMethod
      && submitterFormMethodAttribute === expectedSubmitterFormMethodAttribute
      && submitterFormMethod === expectedSubmitterFormMethod
      && hasSubmitterFormTarget === expectedHasSubmitterFormTarget
      && submitterFormTargetAttribute === expectedSubmitterFormTargetAttribute
      && submitterFormTarget === expectedSubmitterFormTarget
      && hasNextOnlyName(button));
  };
  const registry = view.__frontaliereWorkdayStepDispatchGuards
    || (view.__frontaliereWorkdayStepDispatchGuards = Object.create(null));
  if (registry[token]) return fail('dispatch_token_in_use');
  const ownerForm = button.form || button.closest?.('form') || null;
  const state = {
    mode: 'step',
    button, ownerForm, status: 'armed', reason: '', dispatchCount: 0, submitCount: 0,
    rawSubmitCount: 0, eventNames: [], listener: null,
    submitPrototype: null, originalSubmitDescriptor: null, guardedSubmit: null,
    bindingMatches: liveBindingMatches,
    clickBindingMatches: false,
    implicitBindingMatches: false,
    allowImplicitHandoff,
    submitBindingMatches: false,
  };
  const acknowledgeDispatch = view[acknowledgementBindingName];
  const block = (event, reason) => {
    state.status = 'blocked';
    state.reason = reason;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  };
  state.listener = event => {
    if (state.status === 'blocked') {
      block(event, state.reason || 'dispatch_already_blocked');
      return;
    }
    if (!liveBindingMatches()) {
      block(event, 'dispatch_binding_changed');
      return;
    }
    if (event.type === 'submit') {
      if (event.target !== ownerForm || event.submitter !== button || state.submitCount !== 0) {
        block(event, 'dispatch_submitter_changed');
        return;
      }
      if (state.status === 'armed' && state.dispatchCount === 0) {
        let acknowledgement;
        try {
          acknowledgement = acknowledgeDispatch({
            token,
            secret: acknowledgementSecret,
            buttonId: expectedButtonId,
            documentInstance: expectedDocumentInstance,
            controlInstance: expectedControlInstance,
            formId: expectedFormId,
            formInstance: expectedFormInstance,
            dispatchCount: 1,
          });
        } catch {
          block(event, 'dispatch_acknowledgement_failed');
          return;
        }
        if (!acknowledgement || typeof acknowledgement.then !== 'function') {
          block(event, 'dispatch_acknowledgement_failed');
          return;
        }
        acknowledgement.catch(() => {});
        state.status = 'dispatched';
        state.dispatchCount = 1;
        state.implicitBindingMatches = allowImplicitHandoff === true;
      } else if (state.status !== 'dispatched' || state.dispatchCount !== 1) {
        block(event, 'dispatch_binding_changed');
        return;
      }
      state.submitCount = 1;
      state.submitBindingMatches = true;
      return;
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const eventBelongsToButton = path.includes(button)
      || event.target === button
      || button.contains?.(event.target) === true;
    if (!eventBelongsToButton) {
      const isChoiceClick = path.some(node => node?.nodeType === 1
        && node.matches?.('[role="option"], [role="listbox"], [role="combobox"], [aria-autocomplete], [data-automation-id*="option" i]'));
      const pathControl = path.find(node => node?.nodeType === 1
        && node.matches?.('button, input[type="submit"], input[type="image"], input[type="button"], a[href], [role="button"], [role="link"]'));
      const pathControlName = pathControl ? labelsFor(pathControl).join(' ') : '';
      const pathControlMutates = Boolean(pathControl && (
        (pathControl.tagName === 'INPUT' && ['submit', 'image'].includes(String(pathControl.type || '').toLowerCase()))
        || (pathControl.tagName === 'BUTTON' && String(pathControl.getAttribute('type') || 'submit').toLowerCase() === 'submit')
        || (pathControl.matches?.('a[href], [role="link"]') && Boolean(pathControl.getAttribute('href')))
        || nextRe.test(pathControlName) || submitRe.test(pathControlName)
      ));
      if (allowNonTargetChoiceClicks && (event.type !== 'click' || isChoiceClick && !pathControlMutates)) return;
      block(event, 'dispatch_target_changed');
      return;
    }
    if (event.type === 'click') {
      if (state.status === 'dispatched' || state.dispatchCount !== 0) {
        block(event, 'duplicate_dispatch');
        return;
      }
      let acknowledgement;
      try {
        acknowledgement = acknowledgeDispatch({
          token,
          secret: acknowledgementSecret,
          buttonId: expectedButtonId,
          documentInstance: expectedDocumentInstance,
          controlInstance: expectedControlInstance,
          formId: expectedFormId,
          formInstance: expectedFormInstance,
          dispatchCount: 1,
        });
      } catch {
        block(event, 'dispatch_acknowledgement_failed');
        return;
      }
      if (!acknowledgement || typeof acknowledgement.then !== 'function') {
        block(event, 'dispatch_acknowledgement_failed');
        return;
      }
      // The Playwright binding reports the capture-time proof to Node before
      // Workday's target/bubble handlers can navigate or replace this document.
      acknowledgement.catch(() => {});
      state.status = 'dispatched';
      state.dispatchCount = 1;
      state.clickBindingMatches = true;
    }
  };
  const installListeners = () => {
    for (const eventName of ['pointerdown', 'mousedown', 'click', 'submit']) {
      view.addEventListener(eventName, state.listener, true);
      state.eventNames.push(eventName);
    }
    registry[token] = state;
  };
  if (!liveBindingMatches()) {
    // Even if a caller accidentally continues after the failed arm result,
    // keep a capture blocker installed so a cross-origin or drifted P/F
    // document cannot deliver this control's event to page handlers.
    state.status = 'blocked';
    state.reason = 'dispatch_binding_changed';
    installListeners();
  }
  if (!registry[token]) installListeners();
  const submitPrototype = view.HTMLFormElement?.prototype;
  const submitDescriptor = submitPrototype && Object.getOwnPropertyDescriptor(submitPrototype, 'submit');
  if (submitPrototype && submitDescriptor?.writable === true && typeof submitDescriptor.value === 'function') {
    state.submitPrototype = submitPrototype;
    state.originalSubmitDescriptor = submitDescriptor;
    state.guardedSubmit = function guardedWorkdayStepSubmit() {
      block(null, 'dispatch_submitter_missing');
      return undefined;
    };
    try {
      Object.defineProperty(submitPrototype, 'submit', { ...submitDescriptor, value: state.guardedSubmit });
    } catch {
      clearWorkdayStepDispatchGuardInPage(token, view);
      return fail('implicit_submit_guard_unavailable');
    }
  } else {
    clearWorkdayStepDispatchGuardInPage(token, view);
    return fail('implicit_submit_guard_unavailable');
  }
  if (state.status !== 'armed') return fail(state.reason || 'dispatch_binding_changed');
  return { ok: true, buttonId: expectedButtonId, formId: expectedFormId };
}

/**
 * Arm a one-shot guard for a non-advancing Workday widget inside the exact
 * application form. The caller blocks navigation requests for the duration
 * of the click, since Location.href cannot be safely shadowed in a frame.
 * @param {HTMLButtonElement | HTMLInputElement} button
 * @param {{
 *   token: string, acknowledgementBindingName: string, acknowledgementSecret: string,
 *   expectedButtonId: string, expectedDocumentInstance: string, expectedControlInstance: string,
 *   expectedFormId: string, expectedFormInstance: string, expectedFormAction: string,
 *   expectedFormActionAttribute: string | null, expectedPageUrl: string, expectedFrameUrl: string,
 *   expectedButtonNames: string[], nextPattern: string, nextFlags?: string,
 *   submitPattern: string, submitFlags?: string
 * }} [options]
 * @returns {{ok: true, buttonId: string, formId: string} | {ok: false, reason: string}}
 */
export function armWorkdayWidgetDispatchGuardInPage(button, {
  token = '',
  acknowledgementBindingName = '',
  acknowledgementSecret = '',
  expectedButtonId = '',
  expectedDocumentInstance = '',
  expectedControlInstance = '',
  expectedFormId = '',
  expectedFormInstance = '',
  expectedFormAction = '',
  expectedFormActionAttribute = null,
  expectedPageUrl = '',
  expectedFrameUrl = '',
  expectedButtonNames = [],
  nextPattern = '',
  nextFlags = 'i',
  submitPattern = '',
  submitFlags = 'i',
} = {}) {
  const document = button?.ownerDocument;
  const view = document?.defaultView;
  const fail = reason => ({ ok: false, reason });
  if (!document || !view || typeof token !== 'string' || !token
    || !acknowledgementBindingName || !acknowledgementSecret
    || typeof view[acknowledgementBindingName] !== 'function'
    || !expectedButtonId || !expectedDocumentInstance || !expectedControlInstance
    || !expectedFormId || !expectedFormInstance || !expectedFormAction
    || !expectedPageUrl || !expectedFrameUrl
    || !(expectedFormActionAttribute === null || typeof expectedFormActionAttribute === 'string')
    || !Array.isArray(expectedButtonNames) || expectedButtonNames.some(name => typeof name !== 'string')) {
    return fail('invalid_dispatch_binding');
  }
  try {
    const pageOrigin = new URL(expectedPageUrl).origin;
    if (!pageOrigin || pageOrigin !== new URL(expectedFrameUrl).origin
      || new URL(expectedFormAction).origin !== pageOrigin) return fail('dispatch_binding_changed');
  } catch {
    return fail('invalid_dispatch_binding');
  }
  if (view.navigator?.serviceWorker?.controller) return fail('dispatch_service_worker_uncovered');

  let nextRe;
  let submitRe;
  try {
    nextRe = new RegExp(nextPattern, nextFlags);
    submitRe = new RegExp(submitPattern, submitFlags);
  } catch {
    return fail('invalid_dispatch_patterns');
  }

  const identityState = view.__frontalierePortalControlIdentity;
  const compact = value => String(value ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim();
  const renderedText = control => {
    const clone = control?.cloneNode?.(true);
    clone?.querySelectorAll?.('[aria-hidden="true"], svg').forEach(node => node.remove());
    return compact(clone?.textContent ?? control?.textContent);
  };
  const labelsFor = control => {
    const labelledBy = String(control?.getAttribute?.('aria-labelledby') || '').split(/\s+/u)
      .filter(Boolean).map(id => document.getElementById(id)?.innerText || document.getElementById(id)?.textContent || '').filter(Boolean).join(' ');
    const associatedLabels = control?.labels
      ? [...control.labels].map(label => label?.innerText || label?.textContent || '').filter(Boolean).join(' ')
      : '';
    return [...new Set([
      renderedText(control),
      control?.value,
      control?.getAttribute?.('name'),
      control?.getAttribute?.('aria-label'),
      control?.getAttribute?.('alt'),
      associatedLabels,
      control?.getAttribute?.('title'),
      labelledBy,
    ].map(compact).filter(Boolean))];
  };
  const hasWidgetOnlyName = control => {
    const labels = labelsFor(control);
    const observedNames = expectedButtonNames.map(compact).filter(Boolean);
    return labels.length > 0 && observedNames.length > 0
      && labels.every(label => !nextRe.test(label) && !submitRe.test(label))
      && observedNames.every(label => !nextRe.test(label) && !submitRe.test(label));
  };
  const isUniqueIdOwner = (id, owner) => {
    if (!id) return false;
    const matches = [...document.querySelectorAll('[data-aa-id]')]
      .filter(element => element.getAttribute('data-aa-id') === id);
    return matches.length === 1 && matches[0] === owner;
  };
  const ownerForm = button.form || button.closest?.('form') || null;
  const isWidgetControl = () => (button.tagName === 'BUTTON' && button.type === 'button'
      || button.tagName === 'INPUT' && String(button.type || '').toLowerCase() === 'button')
    && !button.hasAttribute('formaction')
    && !button.matches?.('a[href], [role="link"]')
    && hasWidgetOnlyName(button);
  const widgetStateSnapshot = () => {
    if (!ownerForm?.isConnected) return '';
    const controls = new Set([button]);
    for (const control of ownerForm.querySelectorAll(
      'input, select, textarea, [contenteditable="true"], [role], [aria-expanded], [aria-selected], [aria-checked], [aria-pressed]',
    )) controls.add(control);
    for (const id of String(button.getAttribute('aria-controls') || '').split(/\s+/u).filter(Boolean)) {
      const controlled = document.getElementById(id);
      if (controlled) controls.add(controlled);
    }
    return JSON.stringify([...controls].map(control => ({
      id: String(control.getAttribute?.('data-aa-id') || control.id || ''),
      tag: String(control.tagName || '').toLowerCase(),
      role: String(control.getAttribute?.('role') || ''),
      expanded: String(control.getAttribute?.('aria-expanded') || ''),
      pressed: String(control.getAttribute?.('aria-pressed') || ''),
      selected: String(control.getAttribute?.('aria-selected') || ''),
      checked: String(control.getAttribute?.('aria-checked') || ''),
      hidden: control.hidden === true,
      ariaHidden: String(control.getAttribute?.('aria-hidden') || ''),
      className: String(control.getAttribute?.('class') || ''),
      style: String(control.getAttribute?.('style') || ''),
      value: 'value' in control ? String(control.value ?? '') : '',
      checkedValue: 'checked' in control ? control.checked === true : false,
      selectedIndex: 'selectedIndex' in control ? Number(control.selectedIndex) : -1,
      text: control === button || control.getAttribute?.('aria-controls') ? compact(control.textContent) : '',
    })));
  };
  const liveBindingMatches = () => {
    let currentPageUrl = '';
    try {
      currentPageUrl = String(view.top?.location?.href || '');
    } catch {
      return false;
    }
    if (!ownerForm || !button.isConnected || button.ownerDocument !== document
      || String(document.__frontalierePortalDocumentInstance || '') !== expectedDocumentInstance
      || currentPageUrl !== expectedPageUrl
      || String(view.location?.href || '') !== expectedFrameUrl
      || !isUniqueIdOwner(expectedButtonId, button)
      || String(button.getAttribute('data-aa-id') || '') !== expectedButtonId
      || String(identityState?.nodes?.get(button) || '') !== expectedControlInstance
      || button.disabled === true || String(button.getAttribute('aria-disabled') || '').toLowerCase() === 'true'
      || button.hidden === true || String(button.getAttribute('aria-hidden') || '').toLowerCase() === 'true'
      || !isWidgetControl()) return false;
    const currentOwnerForm = button.form || button.closest?.('form') || null;
    const target = compact(ownerForm.getAttribute('target') || '').toLowerCase();
    return currentOwnerForm === ownerForm && ownerForm.isConnected && ownerForm.ownerDocument === document
      && String(ownerForm.getAttribute('data-aa-id') || '') === expectedFormId
      && String(identityState?.nodes?.get(ownerForm) || '') === expectedFormInstance
      && isUniqueIdOwner(expectedFormId, ownerForm)
      && String(ownerForm.action || '') === expectedFormAction
      && ownerForm.getAttribute('action') === expectedFormActionAttribute
      && (!target || target === '_self');
  };

  const registry = view.__frontaliereWorkdayStepDispatchGuards
    || (view.__frontaliereWorkdayStepDispatchGuards = Object.create(null));
  if (registry[token]) return fail('dispatch_token_in_use');
  const initialWidgetState = widgetStateSnapshot();
  if (!initialWidgetState) return fail('dispatch_widget_state_unavailable');
  let state;
  const widgetCompletionSignal = () => state?.dispatchCount === 1
    && state?.status === 'dispatched'
    && liveBindingMatches()
    && widgetStateSnapshot() !== initialWidgetState;
  state = {
    button,
    ownerForm,
    expectedPageUrl,
    expectedFrameUrl,
    expectedDocumentInstance,
    expectedButtonId,
    expectedControlInstance,
    expectedFormId,
    expectedFormInstance,
    expectedFormAction,
    expectedFormActionAttribute,
    mode: 'widget',
    status: 'armed',
    reason: '',
    dispatchCount: 0,
    submitCount: 0,
    eventNames: [],
    listener: null,
    restorers: [],
    bindingMatches: liveBindingMatches,
    widgetCompletionSignal,
    leaseActive: false,
    pageOrigin: new URL(expectedPageUrl).origin,
    frameOrigin: new URL(expectedFrameUrl).origin,
    allowedHandoffSubmits: new Set(),
    finalNavigationAuthorization: null,
  };
  const acknowledgeDispatch = view[acknowledgementBindingName];
  const block = (event, reason) => {
    state.status = 'blocked';
    state.reason = reason;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  };
  const leaseBindingMatches = () => {
    try {
      return new URL(String(view.top?.location?.href || '')).origin === state.pageOrigin
        && new URL(String(view.location?.href || '')).origin === state.frameOrigin;
    } catch {
      return false;
    }
  };
  const handoffForClick = control => {
    for (const [handoffToken, candidate] of Object.entries(registry)) {
      if (candidate === state || candidate.mode !== 'step' || candidate.button !== control
        || candidate.bindingMatches?.() !== true
        || !((candidate.status === 'armed' && candidate.dispatchCount === 0)
          || (candidate.status === 'dispatched' && candidate.dispatchCount === 1))) continue;
      return { kind: 'next', token: handoffToken, state: candidate };
    }
    const finalRegistry = view.__frontaliereFinalFormGuards || {};
    for (const [handoffToken, candidate] of Object.entries(finalRegistry)) {
      if (candidate?.button === control && candidate.owner === ownerForm
        && candidate.status === 'click_checked' && candidate.clickDispatched === true
        && candidate.bindingMatches?.() === true) {
        return { kind: 'final', token: handoffToken, state: candidate };
      }
    }
    return null;
  };
  const currentFinalSubmitBindingMatches = (authorization, requireSubmit = false) => {
    if (!authorization || authorization.consumed || authorization.leaseToken !== token
      || !state.leaseActive || state.bindingMatches?.() !== true || !leaseBindingMatches()) return false;
    const candidate = authorization.finalGuard;
    const form = authorization.form;
    const control = authorization.control;
    if (!candidate || candidate !== view.__frontaliereFinalFormGuards?.[authorization.finalToken]
      || candidate.owner !== ownerForm || candidate.button !== control || control?.form !== form
      || form !== ownerForm || !form?.isConnected || !control?.isConnected
      || String(view.top?.location?.href || '') !== authorization.pageUrl
      || String(view.location?.href || '') !== authorization.frameUrl
      || String(document.__frontalierePortalDocumentInstance || '') !== authorization.documentInstance
      || String(form.getAttribute('data-aa-id') || '') !== authorization.formId
      || String(identityState?.nodes?.get(form) || '') !== authorization.formInstance
      || String(control.getAttribute('data-aa-id') || '') !== authorization.controlId
      || String(identityState?.nodes?.get(control) || '') !== authorization.controlInstance
      || candidate.bindingMatches?.() !== true
      || candidate.status !== 'click_checked' || candidate.clickDispatched !== true
      || candidate.clickCount !== 1 || candidate.clickBindingMatches !== true
      || requireSubmit && (candidate.submitCount !== 1 || candidate.submitBindingMatches !== true)
      || !requireSubmit && candidate.submitCount !== 0) return false;
    try {
      const ownerAction = new URL(String(form.action || ''));
      const action = new URL(control.hasAttribute('formaction')
        ? new URL(String(control.getAttribute('formaction') || ''), document.baseURI).href
        : String(form.action || ''));
      const ownerMethod = String(form.method || 'get').toLowerCase();
      const method = String(control.hasAttribute('formmethod') ? control.formMethod : form.method || 'get').toLowerCase();
      const ownerTarget = String(form.target || '').toLowerCase();
      const target = String(control.hasAttribute('formtarget') ? control.formTarget : form.target || '').toLowerCase();
      return ownerAction.href === authorization.ownerActionUrl
        && action.href === authorization.actionUrl
        && ownerMethod === authorization.ownerMethod
        && method === authorization.method
        && ownerTarget === authorization.ownerTarget
        && target === authorization.target
        && ownerAction.protocol === 'https:' && action.protocol === 'https:'
        && ownerAction.origin === state.pageOrigin && action.origin === state.pageOrigin
        && authorization.method === 'post' && ['', '_self'].includes(authorization.target)
        && ['', '_self'].includes(authorization.ownerTarget);
    } catch {
      return false;
    }
  };
  const handoffForSubmit = (form, submitter) => {
    for (const [handoffToken, candidate] of Object.entries(registry)) {
      if (candidate === state || candidate.mode !== 'step' || candidate.ownerForm !== form
        || candidate.bindingMatches?.() !== true || submitter !== candidate.button) continue;
      const nextClick = candidate.status === 'dispatched' && candidate.dispatchCount === 1;
      // Implicit Enter can dispatch submit before the browser emits a button
      // click. The independently armed Next listener verifies this submitter.
      const implicitNext = candidate.allowImplicitHandoff === true
        && candidate.status === 'armed' && candidate.dispatchCount === 0;
      if (!nextClick && !implicitNext) continue;
      return { kind: 'next', token: handoffToken, state: candidate };
    }
    const finalRegistry = view.__frontaliereFinalFormGuards || {};
    for (const [handoffToken, candidate] of Object.entries(finalRegistry)) {
      if (candidate?.owner === form && candidate.status === 'click_checked'
        && candidate.clickDispatched === true && candidate.clickCount === 1
        && candidate.clickBindingMatches === true && candidate.submitCount === 0
        && candidate.bindingMatches?.() === true && submitter === candidate.button
        && state.finalNavigationAuthorization?.finalToken === handoffToken
        && state.finalNavigationAuthorization.finalGuard === candidate
        && currentFinalSubmitBindingMatches(state.finalNavigationAuthorization)) {
        return { kind: 'final', token: handoffToken, state: candidate };
      }
    }
    return null;
  };
  const consumeHandoffSubmit = handoff => {
    const key = `${handoff.kind}:${handoff.token}`;
    if (state.allowedHandoffSubmits.has(key)) return false;
    if (handoff.kind === 'final') {
      const authorization = state.finalNavigationAuthorization;
      if (!authorization || authorization.finalToken !== handoff.token
        || authorization.pending || !currentFinalSubmitBindingMatches(authorization)) return false;
      authorization.pending = true;
    }
    state.allowedHandoffSubmits.add(key);
    return true;
  };
  const restoreUrl = () => {
    if (String(view.location?.href || '') === expectedFrameUrl) return;
    try {
      nativeReplaceState.call(view.history, null, '', expectedFrameUrl);
    } catch {
      // A same-document URL mutation remains a blocked action even if the
      // browser refuses to restore it; the Node-side P/F check also fails.
    }
  };
  const nativeReplaceState = view.history?.replaceState;
  const consumedNextUnloads = new Set();
  state.listener = event => {
    if (event.type === 'beforeunload') {
      const authorization = state.finalNavigationAuthorization;
      if (authorization?.pending === true && !authorization.consumed
        && currentFinalSubmitBindingMatches(authorization, true)) {
        // The caller arms this exact destination only after proving the
        // selected Workday application route. The browser request is still
        // independently checked by the retained Node-side navigation gate.
        authorization.pending = false;
        authorization.consumed = true;
        return;
      }
      if (state.leaseActive && state.status === 'dispatched' && leaseBindingMatches()) {
        const verifiedNext = Object.entries(registry).find(([nextToken, step]) =>
          step?.mode === 'step' && step.ownerForm === ownerForm
          && step.status === 'dispatched' && step.dispatchCount === 1
          && step.submitCount === 1 && step.rawSubmitCount === 0
          && (step.clickBindingMatches === true || step.implicitBindingMatches === true)
          && step.submitBindingMatches === true
          && step.bindingMatches?.() === true && state.allowedHandoffSubmits.has(`next:${nextToken}`)
          && !consumedNextUnloads.has(nextToken));
        if (verifiedNext) {
          consumedNextUnloads.add(verifiedNext[0]);
          return;
        }
      }
      block(event, 'widget_navigation_blocked');
      try { event.returnValue = ''; } catch { /* The network route remains the hard stop. */ }
      return;
    }
    if (event.type === 'hashchange' || event.type === 'popstate') {
      block(event, 'widget_navigation_blocked');
      restoreUrl();
      return;
    }
    if (state.status === 'blocked') {
      block(event, state.reason || 'widget_lease_blocked');
      return;
    }
    if (state.leaseActive) {
      if (!leaseBindingMatches()) {
        block(event, 'dispatch_binding_changed');
        return;
      }
      if (event.type === 'submit') {
        const handoff = handoffForSubmit(event.target, event.submitter || null);
        if (handoff && consumeHandoffSubmit(handoff)) return;
        block(event, 'widget_form_submit_blocked');
        return;
      }
      if (event.type !== 'click') return;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const control = path.find(node => node?.nodeType === 1
        && node.matches?.('button, input[type="submit"], input[type="image"], input[type="button"], a[href], [role="button"], [role="link"]'))
        || (event.target?.nodeType === 1 ? event.target.closest?.('button, input[type="submit"], input[type="image"], input[type="button"], a[href], [role="button"], [role="link"]') : null);
      if (!control) return;
      const labels = labelsFor(control);
      const dangerous = control.tagName === 'BUTTON'
          && String(control.getAttribute('type') || 'submit').toLowerCase() === 'submit'
        || control.tagName === 'INPUT' && ['submit', 'image'].includes(String(control.type || '').toLowerCase())
        || control.matches?.('a[href], [role="link"]') && Boolean(control.getAttribute('href'))
        || labels.some(label => nextRe.test(label) || submitRe.test(label));
      if (!dangerous || handoffForClick(control)) return;
      block(event, 'widget_lease_action_blocked');
      return;
    }
    if (!liveBindingMatches()) {
      block(event, 'dispatch_binding_changed');
      return;
    }
    if (event.type === 'submit') {
      block(event, 'widget_form_submit_blocked');
      return;
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const eventBelongsToButton = path.includes(button)
      || event.target === button
      || button.contains?.(event.target) === true;
    if (!eventBelongsToButton) {
      block(event, 'dispatch_target_changed');
      return;
    }
    if (event.type !== 'click') return;
    if (state.status !== 'armed' || state.dispatchCount !== 0) {
      block(event, 'duplicate_dispatch');
      return;
    }
    let acknowledgement;
    try {
      acknowledgement = acknowledgeDispatch({
        token,
        secret: acknowledgementSecret,
        buttonId: expectedButtonId,
        documentInstance: expectedDocumentInstance,
        controlInstance: expectedControlInstance,
        formId: expectedFormId,
        formInstance: expectedFormInstance,
        dispatchCount: 1,
      });
    } catch {
      block(event, 'dispatch_acknowledgement_failed');
      return;
    }
    if (!acknowledgement || typeof acknowledgement.then !== 'function') {
      block(event, 'dispatch_acknowledgement_failed');
      return;
    }
    acknowledgement.catch(() => {});
    state.status = 'dispatched';
    state.dispatchCount = 1;
  };

  const installFunctionGuard = (target, name, guarded) => {
    if (!target) return false;
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    if (descriptor && descriptor.configurable === false) return false;
    try {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: descriptor?.enumerable ?? false,
        writable: true,
        value: guarded,
      });
    } catch {
      return false;
    }
    if (target[name] !== guarded) return false;
    state.restorers.push(() => {
      if (target[name] !== guarded) return;
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else delete target[name];
    });
    return true;
  };
  const guardedFormMethod = (method, original) => function guardedWidgetFormMethod(...args) {
    if (!state.leaseActive || method === 'submit') {
      block(null, 'widget_form_submit_blocked');
      return undefined;
    }
    const handoff = handoffForSubmit(this, args[0] || null);
    if (!handoff || state.allowedHandoffSubmits.has(`${handoff.kind}:${handoff.token}`)) {
      block(null, 'widget_form_submit_blocked');
      return undefined;
    }
    return original.apply(this, args);
  };
  const blockCall = reason => function blockedWidgetCall() {
    block(null, reason);
    return undefined;
  };

  if (!liveBindingMatches()) return fail('dispatch_binding_changed');
  if (registry[token]) return fail('dispatch_token_in_use');
  if (!installFunctionGuard(view, 'open', blockCall('widget_navigation_blocked'))) {
    return fail('widget_navigation_guard_unavailable');
  }
  const history = view.history;
  for (const method of ['pushState', 'replaceState', 'back', 'forward', 'go']) {
    if (typeof history?.[method] === 'function'
      && !installFunctionGuard(history, method, blockCall('widget_navigation_blocked'))) {
      for (const restore of state.restorers.reverse()) restore();
      return fail('widget_navigation_guard_unavailable');
    }
  }
  const formPrototype = view.HTMLFormElement?.prototype;
  for (const method of ['submit', 'requestSubmit']) {
    if (typeof formPrototype?.[method] !== 'function') continue;
    const originalPrototypeMethod = formPrototype[method];
    if (!installFunctionGuard(formPrototype, method, guardedFormMethod(method, originalPrototypeMethod))) {
      for (const restore of state.restorers.reverse()) restore();
      return fail('widget_submit_guard_unavailable');
    }
    const ownerDescriptor = Object.getOwnPropertyDescriptor(ownerForm, method);
    if (ownerDescriptor) {
      if (typeof ownerDescriptor.value !== 'function'
        || !installFunctionGuard(ownerForm, method, guardedFormMethod(method, ownerDescriptor.value))) {
        for (const restore of state.restorers.reverse()) restore();
        return fail('widget_submit_guard_unavailable');
      }
    }
  }
  for (const eventName of ['pointerdown', 'mousedown', 'click', 'submit', 'beforeunload', 'hashchange', 'popstate']) {
    view.addEventListener(eventName, state.listener, true);
    state.eventNames.push(eventName);
  }
  registry[token] = state;
  if (!liveBindingMatches()) {
    clearWorkdayStepDispatchGuardInPage(token, view);
    return fail('dispatch_binding_changed');
  }
  return { ok: true, buttonId: expectedButtonId, formId: expectedFormId };
}

/** Allow listbox Enter handling but stop any implicit Workday form advance. */
export function armWorkdayImplicitSubmitBlockerInPage(form, {
  token = '',
  expectedFormId = '',
  expectedFormInstance = '',
  expectedDocumentInstance = '',
  expectedPageUrl = '',
  expectedFrameUrl = '',
  nextPattern = '',
  nextFlags = 'i',
  submitPattern = '',
  submitFlags = 'i',
} = {}) {
  const document = form?.ownerDocument || globalThis.document;
  const view = document?.defaultView;
  const targetForm = expectedFormId ? form : null;
  const fail = reason => ({ ok: false, reason });
  if (!document || !view || typeof token !== 'string' || !token
    || !expectedDocumentInstance || !expectedPageUrl || !expectedFrameUrl
    || Boolean(targetForm) !== Boolean(expectedFormId && expectedFormInstance)) return fail('invalid_dispatch_binding');
  try {
    if (new URL(expectedPageUrl).origin !== new URL(expectedFrameUrl).origin) {
      return fail('dispatch_binding_changed');
    }
  } catch {
    return fail('invalid_dispatch_binding');
  }
  let nextRe;
  let submitRe;
  try {
    nextRe = new RegExp(nextPattern, nextFlags);
    submitRe = new RegExp(submitPattern, submitFlags);
  } catch {
    return fail('invalid_dispatch_patterns');
  }
  const identityState = view.__frontalierePortalControlIdentity;
  const compact = value => String(value ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim();
  const controlName = control => compact([
    control?.getAttribute?.('aria-label'),
    control?.innerText,
    control?.value,
    control?.textContent,
    control?.getAttribute?.('title'),
  ].filter(Boolean).join(' '));
  const isSubmitControl = control => control?.tagName === 'BUTTON'
      && String(control.getAttribute('type') || 'submit').toLowerCase() === 'submit'
    || control?.tagName === 'INPUT' && ['submit', 'image'].includes(String(control.type || '').toLowerCase());
  const bindingMatches = () => {
    let currentPageUrl = '';
    try {
      currentPageUrl = String(view.top?.location?.href || '');
    } catch {
      return false;
    }
    return String(document.__frontalierePortalDocumentInstance || '') === expectedDocumentInstance
      && currentPageUrl === expectedPageUrl
      && String(view.location?.href || '') === expectedFrameUrl
      && (!targetForm || (targetForm.isConnected && targetForm.ownerDocument === document
        && String(targetForm.getAttribute('data-aa-id') || '') === expectedFormId
        && String(identityState?.nodes?.get(targetForm) || '') === expectedFormInstance));
  };
  const registry = view.__frontaliereWorkdayStepDispatchGuards
    || (view.__frontaliereWorkdayStepDispatchGuards = Object.create(null));
  if (registry[token]) return fail('dispatch_token_in_use');
  const state = {
    form: targetForm,
    status: 'armed',
    reason: '',
    dispatchCount: 0,
    eventNames: [],
    listener: null,
    submitPrototype: null,
    originalSubmitDescriptor: null,
    guardedSubmit: null,
  };
  const block = (event, reason) => {
    state.status = 'blocked';
    state.reason = reason;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  };
  state.listener = event => {
    if (!bindingMatches()) {
      block(event, 'dispatch_binding_changed');
      return;
    }
    if (event.type === 'submit') {
      block(event, 'implicit_form_submit');
      return;
    }
    if (event.type !== 'click') return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const control = path.find(node => node?.nodeType === 1
      && node.matches?.('button, input[type="submit"], input[type="image"], input[type="button"], a[href], [role="button"], [role="link"]'))
      || (event.target?.nodeType === 1 ? event.target.closest?.('button, input[type="submit"], input[type="image"], input[type="button"], a[href], [role="button"], [role="link"]') : null);
    if (control) {
      const name = controlName(control);
      if (isSubmitControl(control) || control.matches?.('a[href], [role="link"]') && Boolean(control.getAttribute('href'))
        || nextRe.test(name) || submitRe.test(name)) {
        block(event, 'implicit_form_advance');
        return;
      }
    }
    const isChoiceClick = path.some(node => node?.nodeType === 1
      && node.matches?.('[role="option"], [role="listbox"], [role="combobox"], [aria-autocomplete], [data-automation-id*="option" i]'));
    if (isChoiceClick) return;
    block(event, 'implicit_form_action');
  };
  if (!bindingMatches()) {
    state.status = 'blocked';
    state.reason = 'dispatch_binding_changed';
  }
  registry[token] = state;
  for (const eventName of ['click', 'submit']) {
    view.addEventListener(eventName, state.listener, true);
    state.eventNames.push(eventName);
  }
  const prototype = view.HTMLFormElement?.prototype;
  const submitDescriptor = prototype && Object.getOwnPropertyDescriptor(prototype, 'submit');
  if (prototype && submitDescriptor?.writable === true && typeof submitDescriptor.value === 'function') {
    state.submitPrototype = prototype;
    state.originalSubmitDescriptor = submitDescriptor;
    state.guardedSubmit = function guardedWorkdayFormSubmit(...args) {
      block(null, 'implicit_form_submit');
      return undefined;
    };
    try {
      Object.defineProperty(prototype, 'submit', { ...submitDescriptor, value: state.guardedSubmit });
    } catch {
      clearWorkdayStepDispatchGuardInPage(token, view);
      return fail('implicit_submit_guard_unavailable');
    }
  } else {
    clearWorkdayStepDispatchGuardInPage(token, view);
    return fail('implicit_submit_guard_unavailable');
  }
  return state.status === 'armed' ? { ok: true, ...(targetForm ? { formId: expectedFormId } : {}) } : fail(state.reason);
}

/**
 * @param {string} token
 * @param {Window & typeof globalThis} [targetWindow]
 * @returns {{status: 'missing', completionSignal?: false} | {
 *   status: 'armed' | 'blocked' | 'dispatched', reason: string,
 *   dispatchCount: number, submitCount: number, rawSubmitCount: number,
 *   clickBindingMatches: boolean, implicitBindingMatches: boolean, submitBindingMatches: boolean,
 *   buttonId: string, formId: string, formInstance: string, leaseActive: boolean,
 *   bindingMatches?: boolean, completionSignal?: boolean
 * }}
 */
export function readWorkdayStepDispatchGuardInPage(token, targetWindow = globalThis.window) {
  const state = targetWindow?.__frontaliereWorkdayStepDispatchGuards?.[token];
  return state ? {
    status: /** @type {'armed' | 'blocked' | 'dispatched'} */ (state.status),
    reason: state.reason,
    dispatchCount: state.dispatchCount,
    submitCount: Number(state.submitCount) || 0,
    rawSubmitCount: Number(state.rawSubmitCount) || 0,
    clickBindingMatches: state.clickBindingMatches === true,
    implicitBindingMatches: state.implicitBindingMatches === true,
    submitBindingMatches: state.submitBindingMatches === true,
    buttonId: String(state.button?.getAttribute?.('data-aa-id') || ''),
    formId: String(state.ownerForm?.getAttribute?.('data-aa-id') || ''),
    formInstance: String(state.bindingMatches && state.ownerForm
      ? state.ownerForm.ownerDocument?.defaultView?.__frontalierePortalControlIdentity?.nodes?.get(state.ownerForm) || ''
      : ''),
    leaseActive: state.leaseActive === true,
    ...(typeof state.bindingMatches === 'function' ? { bindingMatches: state.bindingMatches() } : {}),
    ...(typeof state.widgetCompletionSignal === 'function' ? { completionSignal: state.widgetCompletionSignal() } : {}),
  } : { status: 'missing' };
}

/** Promote a completed UI-only widget guard into a session lease. */
export function activateWorkdayWidgetSessionLeaseInPage(token, targetWindow = globalThis.window) {
  const state = targetWindow?.__frontaliereWorkdayStepDispatchGuards?.[token];
  if (!state || state.mode !== 'widget' || state.status !== 'dispatched'
    || state.dispatchCount !== 1 || state.bindingMatches?.() !== true
    || state.widgetCompletionSignal?.() !== true) return false;
  state.leaseActive = true;
  return true;
}

/**
 * Arm the page-side half of a verified final Workday navigation.
 *
 * The Node caller may invoke this only after the selected-posting route proof
 * and retained request guard have accepted the exact POST destination. This
 * page-side capability still requires the same P/F/document/form/control
 * identities and one exact final submitter event before it permits one
 * beforeunload; the Node request guard independently checks the matching
 * frame, method, destination, receipt, and same-origin redirects.
 *
 * @param {{
 *   leaseToken?: string, finalToken: string, pageUrl: string, frameUrl: string,
 *   documentInstance: string, formId: string, formInstance: string,
 *   controlId: string, controlInstance: string, ownerActionUrl: string,
 *   ownerMethod: string, ownerTarget: string, verifiedActionUrl: string,
 *   method: string, target: string, selectedRouteKey: string,
 *   ownerActionRouteKey: string, destinationRouteKey: string
 * }} binding
 * @param {Window & typeof globalThis} [targetWindow]
 * @returns {{ok: boolean, reason?: string, leaseCount?: number}}
 */
export function armWorkdayFinalSubmitNavigationHandoffInPage(binding, targetWindow = globalThis.window) {
  if (typeof binding?.leaseToken !== 'string' || !binding.leaseToken) {
    const registry = targetWindow?.__frontaliereWorkdayStepDispatchGuards || {};
    const finalOwner = targetWindow?.__frontaliereFinalFormGuards?.[binding?.finalToken]?.owner;
    if (!finalOwner) return { ok: false, reason: 'final_handoff_form_unbound' };
    const registeredTokens = Object.entries(registry).map(([token]) => token);
    if (Object.values(registry).some(state => state?.ownerForm !== finalOwner)) {
      return { ok: false, reason: 'final_handoff_lease_form_mismatch' };
    }
    const leaseTokens = registeredTokens;
    if (leaseTokens.length === 0) return { ok: true, leaseCount: 0 };
    const armedTokens = [];
    for (const leaseToken of leaseTokens) {
      const result = armWorkdayFinalSubmitNavigationHandoffInPage({ ...binding, leaseToken }, targetWindow);
      if (!result.ok) {
        for (const armedLeaseToken of armedTokens) {
          const state = registry[armedLeaseToken];
          if (state?.finalNavigationAuthorization?.finalToken === binding.finalToken) {
            state.finalNavigationAuthorization = null;
          }
        }
        return { ok: false, reason: result.reason || 'final_handoff_lease_unavailable' };
      }
      armedTokens.push(leaseToken);
    }
    return { ok: true, leaseCount: armedTokens.length };
  }
  const view = targetWindow;
  const document = view?.document;
  const fail = reason => ({ ok: false, reason });
  const state = view?.__frontaliereWorkdayStepDispatchGuards?.[binding.leaseToken];
  if (!document || !state || state.mode !== 'widget' || !state.leaseActive
    || state.status !== 'dispatched' || state.dispatchCount !== 1
    || state.bindingMatches?.() !== true || state.finalNavigationAuthorization
    || !binding.finalToken || !binding.pageUrl || !binding.frameUrl
    || !binding.documentInstance || !binding.formId || !binding.formInstance
    || !binding.controlId || !binding.controlInstance || !binding.ownerActionUrl
    || !binding.verifiedActionUrl || !binding.selectedRouteKey
    || binding.selectedRouteKey !== binding.ownerActionRouteKey
    || binding.selectedRouteKey !== binding.destinationRouteKey
    || String(binding.method || '').toLowerCase() !== 'post'
    || !['', '_self'].includes(String(binding.target || '').toLowerCase())
    || !['', '_self'].includes(String(binding.ownerTarget || '').toLowerCase())) {
    return fail('invalid_final_handoff_binding');
  }
  if (state.expectedPageUrl !== binding.pageUrl || state.expectedFrameUrl !== binding.frameUrl
    || state.expectedDocumentInstance !== binding.documentInstance
    || state.expectedFormId !== binding.formId || state.expectedFormInstance !== binding.formInstance) {
    return fail('final_handoff_binding_changed');
  }
  let ownerAction;
  let action;
  try {
    const page = new URL(binding.pageUrl);
    const frame = new URL(binding.frameUrl);
    ownerAction = new URL(binding.ownerActionUrl);
    action = new URL(binding.verifiedActionUrl);
    if (page.protocol !== 'https:' || frame.protocol !== 'https:'
      || page.origin !== frame.origin || ownerAction.origin !== page.origin || action.origin !== page.origin
      || ownerAction.username || ownerAction.password || ownerAction.hash
      || action.username || action.password || action.hash) return fail('final_handoff_destination_unbound');
    if (String(view.top?.location?.href || '') !== binding.pageUrl
      || String(view.location?.href || '') !== binding.frameUrl
      || String(document.__frontalierePortalDocumentInstance || '') !== binding.documentInstance) {
      return fail('final_handoff_route_changed');
    }
  } catch {
    return fail('final_handoff_destination_unbound');
  }
  const form = state.ownerForm;
  const finalGuard = view.__frontaliereFinalFormGuards?.[binding.finalToken];
  const control = finalGuard?.button;
  const identities = view.__frontalierePortalControlIdentity?.nodes;
  if (!form || !control || finalGuard.owner !== form || form !== state.ownerForm
    || finalGuard.status !== 'armed' || finalGuard.clickDispatched !== false
    || finalGuard.clickCount !== 0 || finalGuard.submitCount !== 0
    || finalGuard.bindingMatches?.() !== true
    || !form.isConnected || !control.isConnected || control.form !== form
    || String(form.getAttribute('data-aa-id') || '') !== binding.formId
    || String(identities?.get(form) || '') !== binding.formInstance
    || String(control.getAttribute('data-aa-id') || '') !== binding.controlId
    || String(identities?.get(control) || '') !== binding.controlInstance) {
    return fail('final_handoff_form_unbound');
  }
  let contract;
  try { contract = JSON.parse(String(finalGuard.contractJson || '')); } catch { contract = null; }
  const ownerContract = contract?.owner || {};
  const submitterContract = contract?.submitter || {};
  const submitterAttributes = submitterContract.attributes || {};
  const effectiveAction = String(submitterContract.resolvedFormAction || ownerContract.resolvedAction || '');
  const effectiveMethod = String(Object.hasOwn(submitterAttributes, 'formmethod')
    ? submitterAttributes.formmethod : ownerContract.method || 'get').toLowerCase();
  const effectiveTarget = String(Object.hasOwn(submitterAttributes, 'formtarget')
    ? submitterAttributes.formtarget : ownerContract.target || '').toLowerCase();
  const ownerMethod = String(ownerContract.method || 'get').toLowerCase();
  const ownerTarget = String(ownerContract.target || '').toLowerCase();
  let currentAction = '';
  try {
    currentAction = control.hasAttribute('formaction')
      ? new URL(String(control.getAttribute('formaction') || ''), document.baseURI).href
      : String(form.action || '');
  } catch { return fail('final_handoff_destination_unbound'); }
  if (String(contract?.page || '') !== `${new URL(binding.frameUrl).origin}${new URL(binding.frameUrl).pathname}${new URL(binding.frameUrl).search}`
    || String(ownerContract.aaId || '') !== binding.formId
    || String(ownerContract.resolvedAction || '') !== ownerAction.href
    || ownerMethod !== String(binding.ownerMethod || '').toLowerCase()
    || ownerTarget !== String(binding.ownerTarget || '').toLowerCase()
    || effectiveAction !== action.href || currentAction !== action.href
    || effectiveMethod !== String(binding.method || '').toLowerCase()
    || effectiveTarget !== String(binding.target || '').toLowerCase()
    || effectiveMethod !== 'post' || !['', '_self'].includes(effectiveTarget)) {
    return fail('final_handoff_form_contract_changed');
  }
  state.finalNavigationAuthorization = {
    leaseToken: binding.leaseToken,
    finalToken: binding.finalToken,
    pageUrl: binding.pageUrl,
    frameUrl: binding.frameUrl,
    documentInstance: binding.documentInstance,
    formId: binding.formId,
    formInstance: binding.formInstance,
    controlId: binding.controlId,
    controlInstance: binding.controlInstance,
    form,
    control,
    finalGuard,
    ownerActionUrl: ownerAction.href,
    ownerMethod,
    ownerTarget,
    actionUrl: action.href,
    method: effectiveMethod,
    target: effectiveTarget,
    pending: false,
    consumed: false,
  };
  return { ok: true };
}

/**
 * Remove a partially armed final navigation capability after another lease failed validation.
 * @param {{leaseToken?: string, finalToken?: string}} [binding]
 * @param {Window & typeof globalThis} [targetWindow]
 * @returns {boolean}
 */
export function clearWorkdayFinalSubmitNavigationHandoffInPage(binding = {}, targetWindow = globalThis.window) {
  const state = targetWindow?.__frontaliereWorkdayStepDispatchGuards?.[binding.leaseToken];
  if (!state || state.finalNavigationAuthorization?.finalToken !== binding.finalToken) return false;
  state.finalNavigationAuthorization = null;
  return true;
}

/**
 * Wait until a widget's own same-form control state proves that its click completed.
 * @param {import('playwright').Frame} frame
 * @param {string} token
 * @param {{retain: (cleanup: () => Promise<unknown>) => boolean}} requestGuard
 * @param {number} [timeoutMs]
 * @returns {Promise<{
 *   status: string, completionSignal: boolean, completionTimedOut?: boolean,
 *   leaseRetained?: boolean, reason?: string
 * } & Record<string, unknown>>}
 */
export async function waitForWorkdayWidgetDispatchCompletion(frame, token, requestGuard, timeoutMs = 6_000) {
  if (!frame || typeof frame.evaluate !== 'function' || typeof token !== 'string' || !token
    || typeof requestGuard?.retain !== 'function'
    || !Number.isFinite(timeoutMs) || timeoutMs < 0) return { status: 'missing', completionSignal: false };
  const deadline = Date.now() + timeoutMs;
  let status = { status: 'missing', completionSignal: false };
  do {
    status = await frame.evaluate(readWorkdayStepDispatchGuardInPage, token).catch(() => ({ status: 'missing', completionSignal: false }));
    if (status?.status === 'blocked' || status?.completionSignal === true) break;
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))));
  } while (Date.now() <= deadline);
  if (status?.status === 'blocked' || status?.completionSignal !== true) {
    return { ...status, completionSignal: false, completionTimedOut: status?.completionSignal !== true };
  }
  const finalStatus = await frame.evaluate(readWorkdayStepDispatchGuardInPage, token)
    .catch(() => ({ status: 'missing', completionSignal: false }));
  if (finalStatus?.status !== 'dispatched' || finalStatus?.bindingMatches !== true
    || finalStatus?.completionSignal !== true) {
    return { ...finalStatus, completionSignal: false };
  }
  // A same-form UI change proves the widget changed state, but cannot prove
  // that an async handler has finished. Keep the navigation and submit lease
  // alive through the rest of this page session so delayed work remains
  // fail-closed after network quiet or the caller's click promise resolves.
  const leaseActive = await frame.evaluate(activateWorkdayWidgetSessionLeaseInPage, token).catch(() => false);
  if (!leaseActive) return { ...finalStatus, status: 'blocked', reason: 'widget_lease_unavailable', completionSignal: false };
  const retained = requestGuard.retain(async () => {
    await frame.evaluate(clearWorkdayStepDispatchGuardInPage, token).catch(() => false);
  });
  return { ...finalStatus, completionSignal: true, leaseRetained: retained === true };
}

export function clearWorkdayStepDispatchGuardInPage(token, targetWindow = globalThis.window) {
  const view = targetWindow;
  const registry = view?.__frontaliereWorkdayStepDispatchGuards;
  const state = registry?.[token];
  if (!state) return false;
  for (const eventName of state.eventNames) view.removeEventListener(eventName, state.listener, true);
  if (state.submitPrototype && state.originalSubmitDescriptor && state.submitPrototype.submit === state.guardedSubmit) {
    Object.defineProperty(state.submitPrototype, 'submit', state.originalSubmitDescriptor);
  }
  for (const restore of [...(state.restorers || [])].reverse()) {
    try { restore(); } catch { /* Leave third-party changes intact during cleanup. */ }
  }
  delete registry[token];
  return true;
}

/**
 * Abort navigation requests while a guarded local widget click runs. This is
 * the browser-level stop for Location.href/assign/replace and form-target
 * navigations, whose Location setters cannot be safely replaced in-page.
 *
 * @template T
 * @param {import('playwright').Page} page
 * @param {(requestGuard: {
 *   page: import('playwright').Page, blockedNavigations: number, retained: boolean,
 *   retain: (cleanup: () => Promise<unknown>) => boolean,
 *   waitForResourceIdle: (timeoutMs?: number, quietMs?: number) => Promise<boolean>,
 *   authorizeVerifiedNavigation: (options: {
 *     token: string, frame: import('playwright').Frame, actionUrl: string, method: string,
 *     verify: () => boolean | Promise<boolean>
 *   }) => boolean,
 *   clearNavigationAuthorization: (token: string) => boolean,
 *   navigationAuthorizationConsumed: (token: string) => boolean
 * }) => T | Promise<T>} callback
 * @returns {Promise<T>}
 */
export async function withWorkdayWidgetNavigationBlock(page, callback) {
  const context = typeof page?.context === 'function' ? page.context() : null;
  if (!context || typeof context.route !== 'function' || typeof context.unroute !== 'function'
    || typeof context.pages !== 'function' || typeof context.once !== 'function'
    || typeof page?.once !== 'function' || typeof page?.on !== 'function'
    || typeof page?.off !== 'function' || typeof callback !== 'function') {
    throw new Error('widget_navigation_guard_unavailable');
  }
  const pages = context.pages();
  if (!Array.isArray(pages) || pages.length !== 1 || pages[0] !== page) {
    throw new Error('widget_navigation_guard_page_ownership_unknown');
  }
  let blockedNavigations = 0;
  let routeInstalled = false;
  let retained = false;
  const retainedCleanups = [];
  let released = false;
  let removeCloseListeners = () => {};
  let navigationAuthorization = null;
  const activeResourceRequests = new Set();
  let lastResourceActivityAt = Date.now();
  const onRequest = request => {
    let navigation = false;
    try {
      navigation = typeof request?.isNavigationRequest === 'function' && request.isNavigationRequest();
    } catch {
      navigation = true;
    }
    if (navigation) return;
    activeResourceRequests.add(request);
    lastResourceActivityAt = Date.now();
  };
  const onResourceRequestEnd = request => {
    if (activeResourceRequests.delete(request)) lastResourceActivityAt = Date.now();
  };
  const routeHandler = async route => {
    const request = route?.request?.();
    if (!request || typeof request.isNavigationRequest !== 'function') {
      blockedNavigations += 1;
      try { await route.abort('blockedbyclient'); } catch { /* Fail closed after a malformed route receipt. */ }
      return;
    }
    if (!request.isNavigationRequest()) {
      if (typeof route.fallback === 'function') await route.fallback();
      else await route.abort('blockedbyclient');
      return;
    }
    const authorization = navigationAuthorization;
    const requestFrame = (() => {
      try { return typeof request.frame === 'function' ? request.frame() : null; } catch { return null; }
    })();
    const requestUrl = (() => {
      try { return typeof request.url === 'function' ? String(request.url()) : ''; } catch { return ''; }
    })();
    const requestMethod = (() => {
      try { return typeof request.method === 'function' ? String(request.method()).toUpperCase() : ''; } catch { return ''; }
    })();
    const requestOrigin = (() => {
      try { return new URL(requestUrl).origin; } catch { return ''; }
    })();
    const requestHasHandoffFrame = authorization && requestFrame === authorization.frame
      && requestOrigin === authorization.origin;
    const isInitialHandoffRequest = requestHasHandoffFrame && requestMethod === authorization.method
      && !authorization.consumed && requestUrl === authorization.actionUrl;
    const redirectedFrom = (() => {
      try { return typeof request.redirectedFrom === 'function' ? request.redirectedFrom() : null; } catch { return null; }
    })();
    const isAuthorizedRedirect = requestHasHandoffFrame && authorization.consumed
      && redirectedFrom === authorization.lastRequest;
    let verified = false;
    if (isInitialHandoffRequest) {
      verified = await Promise.resolve().then(() => authorization.verify()).catch(() => false) === true;
    }
    // Verification crosses into the page. A concurrent request may have
    // consumed the authorization while this handler was waiting.
    const canConsume = isInitialHandoffRequest && verified && !authorization.consumed;
    if (authorization === navigationAuthorization && (canConsume || isAuthorizedRedirect)
      && typeof route.fallback === 'function') {
      authorization.consumed = true;
      authorization.lastRequest = request;
      await route.fallback();
      return;
    }
    blockedNavigations += 1;
    try {
      await route.abort('blockedbyclient');
    } catch {
      // The attempt still fails closed even if the page closed before abort.
    }
  };
  await context.route('**/*', routeHandler);
  routeInstalled = true;
  page.on('request', onRequest);
  page.on('requestfinished', onResourceRequestEnd);
  page.on('requestfailed', onResourceRequestEnd);
  const waitForResourceIdle = async (timeoutMs = 6_000, quietMs = 500) => {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(quietMs) || quietMs < 0) return false;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      if (activeResourceRequests.size === 0 && Date.now() - lastResourceActivityAt >= quietMs) return true;
      await new Promise(resolve => setTimeout(resolve, Math.min(25, Math.max(0, deadline - Date.now()))));
    }
    return activeResourceRequests.size === 0 && Date.now() - lastResourceActivityAt >= quietMs;
  };
  const release = async () => {
    if (released) return;
    released = true;
    removeCloseListeners();
    page.off('request', onRequest);
    page.off('requestfinished', onResourceRequestEnd);
    page.off('requestfailed', onResourceRequestEnd);
    try {
      if (routeInstalled) {
        routeInstalled = false;
        await context.unroute('**/*', routeHandler);
      }
    } finally {
      for (const cleanup of [...retainedCleanups].reverse()) await cleanup().catch(() => {});
      retainedCleanups.length = 0;
    }
  };
  const retain = cleanup => {
    if (typeof cleanup !== 'function' || released) return false;
    retainedCleanups.push(cleanup);
    if (!retained) {
      retained = true;
      const releaseOnClose = () => { void release().catch(() => {}); };
      page.once('close', releaseOnClose);
      context.once('close', releaseOnClose);
      removeCloseListeners = () => {
        page.off?.('close', releaseOnClose);
        context.off?.('close', releaseOnClose);
      };
      if (page.isClosed?.() === true || context.isClosed?.() === true) releaseOnClose();
    }
    return true;
  };
  const authorizeVerifiedNavigation = ({ token, frame, actionUrl, method, verify } = {}) => {
    if (!retained || released || typeof token !== 'string' || !token
      || !frame || typeof frame.evaluate !== 'function' || typeof verify !== 'function'
      || String(method || '').toUpperCase() !== 'POST' || navigationAuthorization) return false;
    let target;
    let current;
    try {
      target = new URL(String(actionUrl || ''));
      current = new URL(String(page.url?.() || ''));
    } catch {
      return false;
    }
    if (target.origin !== current.origin) return false;
    navigationAuthorization = {
      token,
      frame,
      actionUrl: target.href,
      method: 'POST',
      origin: target.origin,
      verify,
      consumed: false,
      lastRequest: null,
    };
    return true;
  };
  const clearNavigationAuthorization = token => {
    if (!navigationAuthorization || navigationAuthorization.token !== token) return false;
    navigationAuthorization = null;
    return true;
  };
  const navigationAuthorizationConsumed = token => navigationAuthorization?.token === token
    && navigationAuthorization.consumed === true;
  try {
    return await callback({
      page,
      get blockedNavigations() { return blockedNavigations; },
      get retained() { return retained; },
      retain,
      waitForResourceIdle,
      authorizeVerifiedNavigation,
      clearNavigationAuthorization,
      navigationAuthorizationConsumed,
    });
  } finally {
    if (!retained) {
      await release().catch(() => {
        throw new Error('widget_navigation_guard_cleanup_failed');
      });
    }
  }
}
