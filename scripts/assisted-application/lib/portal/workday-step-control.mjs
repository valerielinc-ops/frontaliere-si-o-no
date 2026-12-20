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
    || !(expectedFormActionAttribute === null || typeof expectedFormActionAttribute === 'string')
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
    let submitterFormAction = '';
    try {
      submitterFormAction = hasSubmitterFormAction
        ? new URL(submitterFormActionAttribute || '', document.baseURI).href
        : String(owner?.action || '');
    } catch {
      return false;
    }
    return Boolean(owner
      && String(owner.getAttribute('data-aa-id') || '') === expectedFormId
      && String(identityState?.nodes?.get(owner) || '') === expectedFormInstance
      && isUniqueIdOwner(expectedFormId, owner)
      && String(owner.action || '') === expectedFormAction
      && owner.getAttribute('action') === expectedFormActionAttribute
      && hasSubmitterFormAction === expectedHasSubmitterFormAction
      && submitterFormActionAttribute === expectedSubmitterFormActionAttribute
      && submitterFormAction === expectedSubmitterFormAction
      && hasNextOnlyName(button));
  };
  const registry = view.__frontaliereWorkdayStepDispatchGuards
    || (view.__frontaliereWorkdayStepDispatchGuards = Object.create(null));
  if (registry[token]) return fail('dispatch_token_in_use');
  const ownerForm = button.form || button.closest?.('form') || null;
  const state = {
    button, ownerForm, status: 'armed', reason: '', dispatchCount: 0, submitCount: 0,
    rawSubmitCount: 0, eventNames: [], listener: null,
    submitPrototype: null, originalSubmitDescriptor: null, guardedSubmit: null,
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
      } else if (state.status !== 'dispatched' || state.dispatchCount !== 1) {
        block(event, 'dispatch_binding_changed');
        return;
      }
      state.submitCount = 1;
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
    state.guardedSubmit = function guardedWorkdayStepSubmit(...args) {
      if (this !== ownerForm || state.status !== 'dispatched' || state.dispatchCount !== 1
        || state.submitCount !== 0 || state.rawSubmitCount !== 0 || !liveBindingMatches()) {
        block(null, 'dispatch_raw_submit_unproven');
        return undefined;
      }
      state.rawSubmitCount = 1;
      state.submitCount = 1;
      return submitDescriptor.value.apply(this, args);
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

export function readWorkdayStepDispatchGuardInPage(token, targetWindow = globalThis.window) {
  const state = targetWindow?.__frontaliereWorkdayStepDispatchGuards?.[token];
  return state ? { status: state.status, reason: state.reason, dispatchCount: state.dispatchCount } : { status: 'missing' };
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
  delete registry[token];
  return true;
}
