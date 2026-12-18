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
  expectedPageUrl = '',
  expectedFrameUrl = '',
  nextPattern = '',
  nextFlags = 'i',
  submitPattern = '',
  submitFlags = 'i',
} = {}) {
  const document = button?.ownerDocument;
  const view = document?.defaultView;
  const fail = reason => ({ ok: false, reason });
  if (!document || !view || typeof token !== 'string' || !token
    || !expectedButtonId || !expectedDocumentInstance || !expectedControlInstance
    || !acknowledgementBindingName || !acknowledgementSecret
    || typeof view[acknowledgementBindingName] !== 'function'
    || !expectedFormId || !expectedFormInstance || !expectedPageUrl || !expectedFrameUrl) return fail('invalid_dispatch_binding');
  try {
    // Cross-origin parent/frame ownership has no source-backed proof in this
    // flow. Reject it before installing a dispatch guard or allowing a click.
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
  const renderedText = control => {
    const clone = control?.cloneNode?.(true);
    clone?.querySelectorAll?.('[aria-hidden="true"], svg').forEach(node => node.remove());
    return compact(clone?.textContent ?? control?.textContent);
  };
  const labelsFor = control => {
    const labelledBy = String(control?.getAttribute?.('aria-labelledby') || '').split(/\s+/u)
      .filter(Boolean).map(id => document.getElementById(id)?.innerText || document.getElementById(id)?.textContent || '').filter(Boolean).join(' ');
    return [...new Set([
      renderedText(control),
      control?.value,
      control?.getAttribute?.('aria-label'),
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
    return Boolean(owner
      && String(owner.getAttribute('data-aa-id') || '') === expectedFormId
      && String(identityState?.nodes?.get(owner) || '') === expectedFormInstance
      && isUniqueIdOwner(expectedFormId, owner)
      && hasNextOnlyName(button));
  };
  const registry = view.__frontaliereWorkdayStepDispatchGuards
    || (view.__frontaliereWorkdayStepDispatchGuards = Object.create(null));
  if (registry[token]) return fail('dispatch_token_in_use');
  const state = { button, status: 'armed', reason: '', dispatchCount: 0, eventNames: [], listener: null };
  const acknowledgeDispatch = view[acknowledgementBindingName];
  const block = (event, reason) => {
    state.status = 'blocked';
    state.reason = reason;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  };
  state.listener = event => {
    if (state.status === 'blocked') {
      block(event, state.reason || 'dispatch_already_blocked');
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
    if (!liveBindingMatches()) {
      block(event, 'dispatch_binding_changed');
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
    for (const eventName of ['pointerdown', 'mousedown', 'click']) {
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
    return fail('dispatch_binding_changed');
  }
  installListeners();
  return { ok: true, buttonId: expectedButtonId, formId: expectedFormId };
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
  delete registry[token];
  return true;
}
