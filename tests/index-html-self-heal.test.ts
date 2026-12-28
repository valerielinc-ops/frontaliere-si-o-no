/**
 * Root index.html — regression test for its OWN inline cross-chunk version-skew
 * self-heal listeners.
 *
 * Every static SEO page (job-detail, hub, landing, ...) loads the shared
 * EARLY_BOOT_CONTENT script (see build-plugins/constants.ts, covered by
 * tests/build-plugins/earlyBootSelfHeal.test.ts). The root index.html — the
 * actual SPA entry point — carries its OWN hand-maintained inline copy of the
 * same recovery logic instead, registered before the deferred
 * `<script type="module">` so it can catch link-time errors that fire before
 * React ever mounts. It cannot `import` services/resilientImport.ts (this
 * script runs pre-module), so its message patterns must be kept in sync by
 * hand — the same pattern-class drift risk flagged in AGENTS.md
 * §Non-Negotiables #6.
 *
 * This test pins that the inline copy stays in sync with
 * CHUNK_LOAD_ERROR_SUBSTRINGS (resilientImport.ts): it was previously missing
 * 'Importing a module script failed' (WebKit's generic module-load-failure
 * wording), the exact same gap fixed in EARLY_BOOT_CONTENT for issue #3216
 * item 1 — a Safari user landing directly on `/` (cold entry, not via a
 * static SEO page) and hitting that signature had no self-heal listener here
 * either.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const indexHtml = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8');

// Extract the inline bootstrap <script> block — it starts right after the
// "Chunk-load error recovery" comment and ends at the </script> immediately
// preceding the deferred `<script type="module" src="/index.tsx">` tag.
const BOOTSTRAP_SCRIPT = (() => {
  const marker = 'Reload BUDGET shared by every recovery handler below';
  const commentStart = indexHtml.indexOf(marker);
  expect(commentStart, 'bootstrap self-heal comment must exist in index.html').toBeGreaterThan(-1);
  const scriptOpenEnd = indexHtml.indexOf('>', indexHtml.lastIndexOf('<script>', commentStart)) + 1;
  const scriptClose = indexHtml.indexOf('</script>', commentStart);
  expect(scriptClose, 'closing </script> for the bootstrap block must exist').toBeGreaterThan(commentStart);
  return indexHtml.slice(scriptOpenEnd, scriptClose);
})();

function loadBootstrap(): void {
  new Function(BOOTSTRAP_SCRIPT)();
}

function reloadBudgetTotal(): number {
  const budget: Record<string, number> = JSON.parse(sessionStorage.getItem('_swReloadCount') || '{}');
  return Object.values(budget).reduce((a, b) => a + Number(b), 0);
}

describe('index.html inline bootstrap self-heal', () => {
  it('is valid, self-contained JS', () => {
    expect(() => new Function(BOOTSTRAP_SCRIPT)).not.toThrow();
  });

  it("includes 'Importing a module script failed' in its unhandledrejection detection (issue #3216 item 1)", () => {
    expect(BOOTSTRAP_SCRIPT).toMatch(/Importing a module script failed/);
  });

  it('suppresses Firebase missing-object-store rejections before React mounts (issue #7919)', () => {
    expect(BOOTSTRAP_SCRIPT).toMatch(/Object store cannot be found in the database/);
  });

  describe('runtime behaviour', () => {
    const originalLocation = window.location;
    let reloadSpy: ReturnType<typeof vi.fn>;

    beforeAll(() => {
      loadBootstrap();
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

    function dispatchImportFailure(reason: Error): void {
      const event = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason });
      window.dispatchEvent(event);
    }

    it('waits three seconds after cache bust before reloading a chunk failure', async () => {
      const reason = new Error('Importing a module script failed.');
      dispatchImportFailure(reason);

      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2_999);
      expect(reloadSpy).not.toHaveBeenCalled();
      expect(reloadBudgetTotal()).toBe(0);
      expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(reloadBudgetTotal()).toBe(1);
      expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_import');
    });

    it('prevents the Firebase missing-object-store rejection without reloading', () => {
      const reason = new Error('InvalidStateError: Object store cannot be found in the database');
      const event = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason });
      window.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(sessionStorage.getItem('_swReloadCount')).toBeNull();
      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('reloads on a link-time module-export skew SyntaxError after the settle delay', async () => {
      const err = Object.assign(new SyntaxError("does not provide an export named 'getApp'"), {});
      window.dispatchEvent(Object.assign(new Event('error'), { error: err, message: err.message }));

      await settleRecovery();
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(reloadBudgetTotal()).toBe(1);
      expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_skew');
    });

    it('reloads on the stale navigation-wrapper apply TypeError after the settle delay', async () => {
      const err = Object.assign(new TypeError("Cannot read properties of undefined (reading 'apply')"), {});
      window.dispatchEvent(Object.assign(new Event('error'), { error: err, message: err.message }));

      await settleRecovery();
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(reloadBudgetTotal()).toBe(1);
      expect(JSON.parse(sessionStorage.getItem('_forceReloadInfo') || '{}').source).toBe('index_html_skew');
    });

    it.each(['pagehide', 'popstate', 'hashchange'])('cancels the pending reload on %s', async (eventName) => {
      dispatchImportFailure(new Error('Importing a module script failed.'));
      window.dispatchEvent(new Event(eventName));
      await vi.advanceTimersByTimeAsync(5_000);

      expect(reloadSpy).not.toHaveBeenCalled();
      expect(reloadBudgetTotal()).toBe(0);
      expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();
      const [resourceError] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
      expect(resourceError.triggeredReload).toBe(false);
    });

    it('cancels when the URL changed without a navigation event', async () => {
      dispatchImportFailure(new Error('Importing a module script failed.'));
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...originalLocation, hostname: 'frontaliereticino.ch', href: 'https://frontaliereticino.ch/it/annunci/', reload: reloadSpy },
      });
      await vi.advanceTimersByTimeAsync(5_000);

      expect(reloadSpy).not.toHaveBeenCalled();
      expect(reloadBudgetTotal()).toBe(0);
      expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();
    });

    it('marks an exhausted budget as blocked without starting a reload', () => {
      const reason = new Error('Importing a module script failed.');
      sessionStorage.setItem('_swReloadCount', JSON.stringify({ [reason.message]: 2 }));
      dispatchImportFailure(reason);

      expect(reloadSpy).not.toHaveBeenCalled();
      expect(reloadBudgetTotal()).toBe(2);
      const [resourceError] = JSON.parse(sessionStorage.getItem('_resourceErrors') || '[]');
      expect(resourceError.triggeredReload).toBe('blocked');
      expect(sessionStorage.getItem('_forceReloadInfo')).toBeNull();
    });

    it('keeps the ad-blocker sentinel and skips reloads for blocked chunks', async () => {
      dispatchImportFailure(new Error('Failed to fetch dynamically imported module: https://cdn.frontaliereticino.ch/assets/adsbygoogle.js'));
      await settleRecovery();

      expect(sessionStorage.getItem('_adBlockSeen')).toBe('1');
      expect(sessionStorage.getItem('_swReloadCount')).toBeNull();
      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('records the resource reload marker only when the delayed reload starts', async () => {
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
});
