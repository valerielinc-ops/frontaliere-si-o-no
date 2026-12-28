import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { SELF_HEAL_SCRIPT_CONTENT, EARLY_BOOT_CONTENT } from '../../build-plugins/constants.ts';

/**
 * Every static SEO page loads EARLY_BOOT_CONTENT before its module SPA script.
 * This fixture checks the same recovery contract as the root index bootstrap.
 */
function loadSelfHeal(): void {
  new Function(SELF_HEAL_SCRIPT_CONTENT)();
}

function reloadBudgetTotal(): number {
  const budget: Record<string, number> = JSON.parse(sessionStorage.getItem('_swReloadCount') || '{}');
  return Object.values(budget).reduce((a, b) => a + Number(b), 0);
}

describe('SELF_HEAL_SCRIPT_CONTENT', () => {
  const originalLocation = window.location;
  let reloadSpy: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    loadSelfHeal();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    reloadSpy = vi.fn();
    sessionStorage.clear();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, hostname: 'frontaliereticino.ch', reload: reloadSpy },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  async function settleRecovery(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3_000);
  }

  function dispatchChunkFailure(reason: Error): void {
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
  }

  it('stores the diagnostics of a failed resource and keeps the ad-blocker sentinel', () => {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = 'https://securepubads.g.doubleclick.net/pagead/x.js';
    document.head.appendChild(link);
    link.dispatchEvent(new Event('error'));
    link.remove();

    const [stored] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
    expect(stored).toMatchObject({ rel: 'modulepreload', vis: document.visibilityState, online: navigator.onLine });
    expect(sessionStorage.getItem('_adBlockSeen')).toBe('1');
    expect(sessionStorage.getItem('_swReloadCount')).toBeNull();
  });

  it('stores dynamic import diagnostics before a delayed recovery starts', async () => {
    dispatchChunkFailure(new Error('Failed to fetch dynamically imported module: https://cdn.frontaliereticino.ch/assets/a.js'));
    await vi.advanceTimersByTimeAsync(0);

    const [stored] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
    expect(stored).toMatchObject({ type: 'dynamic_import', vis: document.visibilityState, online: navigator.onLine });
    expect(stored.triggeredReload).toBe(false);
    expect(reloadBudgetTotal()).toBe(0);

    window.dispatchEvent(new Event('pagehide'));
  });

  it('is valid, self-contained JS and is included in EARLY_BOOT_CONTENT', () => {
    expect(() => new Function(SELF_HEAL_SCRIPT_CONTENT)).not.toThrow();
    expect(EARLY_BOOT_CONTENT.endsWith(SELF_HEAL_SCRIPT_CONTENT)).toBe(true);
  });

  it('suppresses Safari IndexedDB object-store errors before the app mounts', () => {
    expect(EARLY_BOOT_CONTENT).toMatch(/Object store cannot be found in the database/i);

    const reason = new Error('InvalidStateError: Object store cannot be found in the database');
    const event = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason });

    expect(window.dispatchEvent(event)).toBe(false);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('waits three seconds after cache bust before reloading a Safari-style link-time SyntaxError', async () => {
    const err = Object.assign(new SyntaxError("Importing binding name 'r' is not found."), {});
    window.dispatchEvent(Object.assign(new Event('error'), { error: err, message: err.message }));

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(reloadBudgetTotal()).toBe(0);
    expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadBudgetTotal()).toBe(1);
    expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_skew');
  });

  it.each([
    ["does not provide an export named 'getApp'", SyntaxError],
    ['n.getApp is not a function', TypeError],
    ["Cannot read properties of undefined (reading 'apply')", TypeError],
  ] as const)('reloads on the recognized version-skew signature: %s', async (message, ErrorType) => {
    const err = Object.assign(new ErrorType(message), {});
    window.dispatchEvent(Object.assign(new Event('error'), { error: err, message: err.message }));

    await settleRecovery();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadBudgetTotal()).toBe(1);
    expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_skew');
  });

  it('ignores unrelated TypeErrors that are not version-skew signatures', async () => {
    const err = Object.assign(new TypeError('Cannot read properties of undefined'), {});
    window.dispatchEvent(Object.assign(new Event('error'), { error: err, message: err.message }));

    await vi.advanceTimersByTimeAsync(0);
    expect(sessionStorage.getItem('_swReloadCount')).toBeNull();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('reloads on an unhandledrejection carrying a module-link skew message', async () => {
    dispatchChunkFailure(new Error("Importing binding name 'x' is not found."));

    await settleRecovery();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadBudgetTotal()).toBe(1);
    expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_import');
  });

  it('reloads on WebKit generic module-load-failure wording', async () => {
    dispatchChunkFailure(new Error('Importing a module script failed.'));

    await settleRecovery();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadBudgetTotal()).toBe(1);
    expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_import');
  });

  it('does not reload for ad-blocked resource script errors', async () => {
    const script = document.createElement('script');
    script.src = 'https://example.com/adsbygoogle.js';
    document.body.appendChild(script);
    script.dispatchEvent(new Event('error'));
    script.remove();
    await vi.advanceTimersByTimeAsync(0);

    expect(sessionStorage.getItem('_adBlockSeen')).toBe('1');
    expect(sessionStorage.getItem('_swReloadCount')).toBeNull();
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('does not spend a signature budget that is already exhausted', async () => {
    const err = Object.assign(new TypeError('n.getApp is not a function'), {});
    sessionStorage.setItem('_swReloadCount', JSON.stringify({ [err.message]: 2 }));
    window.dispatchEvent(Object.assign(new Event('error'), { error: err, message: err.message }));
    await vi.advanceTimersByTimeAsync(0);

    expect(reloadBudgetTotal()).toBe(2);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it('still reloads a different signature after another signature reaches its ceiling', async () => {
    sessionStorage.setItem('_swReloadCount', JSON.stringify({ 'some-other-signature': 2 }));
    const err = Object.assign(new TypeError('n.getApp is not a function'), {});
    window.dispatchEvent(Object.assign(new Event('error'), { error: err, message: err.message }));

    await settleRecovery();
    expect(reloadBudgetTotal()).toBe(3);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it.each(['pagehide', 'popstate', 'hashchange'])('cancels a pending reload on %s', async (eventName) => {
    dispatchChunkFailure(new Error('Importing a module script failed.'));
    window.dispatchEvent(new Event(eventName));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(reloadBudgetTotal()).toBe(0);
    expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();
    const [resourceError] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
    expect(resourceError.triggeredReload).toBe(false);
  });

  it('cancels when the URL changed without a navigation event', async () => {
    dispatchChunkFailure(new Error('Importing a module script failed.'));
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, hostname: 'frontaliereticino.ch', href: 'https://frontaliereticino.ch/it/annunci/', reload: reloadSpy },
    });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(reloadBudgetTotal()).toBe(0);
    expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();
  });

  it('leaves the diagnostic marker pending when navigation cancels before reload', async () => {
    dispatchChunkFailure(new Error('Importing a module script failed.'));
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(5_000);

    const [resourceError] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
    expect(resourceError.triggeredReload).toBe(false);
    expect(reloadBudgetTotal()).toBe(0);
  });

  it('marks a blocked dynamic import without spending more budget', () => {
    const reason = new Error('Importing a module script failed.');
    sessionStorage.setItem('_swReloadCount', JSON.stringify({ [reason.message]: 2 }));
    dispatchChunkFailure(reason);

    expect(reloadBudgetTotal()).toBe(2);
    expect(reloadSpy).not.toHaveBeenCalled();
    const [resourceError] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
    expect(resourceError.triggeredReload).toBe('blocked');
    expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();
  });

  it('marks resource reload only when the delayed reload starts', async () => {
    const script = document.createElement('script');
    script.src = 'https://cdn.frontaliereticino.ch/assets/stale.js';
    document.body.appendChild(script);
    script.dispatchEvent(new Event('error'));
    script.remove();

    await vi.advanceTimersByTimeAsync(0);
    const [pendingError] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
    expect(pendingError.triggeredReload).toBe(false);
    expect(reloadBudgetTotal()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadBudgetTotal()).toBe(1);
    const [reloadedError] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
    expect(reloadedError.triggeredReload).toBe(true);
    expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_script');
  });
});
