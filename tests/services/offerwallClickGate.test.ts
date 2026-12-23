// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FC_OFFERWALL_ENTITLEMENT_COOKIE,
  OFFERWALL_APPEAR_TIMEOUT_MS,
  OFFERWALL_DISCARD_WATCH_MS,
  OFFERWALL_DISCARDED_ATTR,
  OFFERWALL_ENTITLEMENT_GRACE_MS,
  OFFERWALL_REVEAL_GRACE_MS,
  OFFERWALL_SLOW_MS,
  OFFERWALL_STAGE_STYLE_ID,
  OFFERWALL_STALL_REPORT_MS,
  isOfferwallHeld,
  isOfferwallStaged,
  offerwallGateStatus,
  parkedOfferwallRoot,
  releaseHeldOfferwall,
  revealStagedOfferwall,
  showParkedOfferwall,
} from '@/services/offerwallClickGate';

function holdOfferwall(onRelease: () => void = () => {}): void {
  window.__ftOfferwallGate = {
    state: 'held',
    release() {
      if (window.__ftOfferwallGate?.state !== 'held') return false;
      window.__ftOfferwallGate.state = 'released';
      onRelease();
      return true;
    },
  };
}

function mountRoot(className: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  document.body.appendChild(el);
  return el;
}

function setEntitlement(value: string): void {
  document.cookie = `${FC_OFFERWALL_ENTITLEMENT_COOKIE}=${value}; path=/`;
}

describe('offerwallClickGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState({}, '', '/');
    delete window.__ftOfferwallGate;
    document.body.innerHTML = '';
    document.cookie = `${FC_OFFERWALL_ENTITLEMENT_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });

  it('reports the gate status the click finds', () => {
    expect(offerwallGateStatus()).toBe('absent');
    window.__ftOfferwallGate = { state: 'suppressed' };
    expect(offerwallGateStatus()).toBe('suppressed');
    window.__ftOfferwallGate = { state: 'off_board' };
    expect(offerwallGateStatus()).toBe('off_board');
    expect(isOfferwallHeld(), 'an off-board page never holds an Offerwall').toBe(false);
    window.__ftOfferwallGate = { state: 'released' };
    expect(offerwallGateStatus()).toBe('released');
    window.__ftOfferwallGate = { state: 'held' };
    expect(offerwallGateStatus(), 'held without a release function is unusable').toBe('absent');
    holdOfferwall();
    expect(offerwallGateStatus()).toBe('held');
    expect(isOfferwallHeld()).toBe(true);
  });

  it('clears a stale off-board state after SPA entry into the job board, and keeps it recoverable', () => {
    window.history.replaceState({}, '', '/cerca-lavoro-ticino/azienda-esempio/offerta/');
    window.__ftOfferwallGate = { state: 'off_board' };

    // The gate waits for a fresh callback (`idle`), but the click gets the
    // off-board recovery reload, not the no-Offerwall path of `absent`.
    expect(offerwallGateStatus()).toBe('off_board');
    expect(window.__ftOfferwallGate?.state).toBe('idle');
    expect(isOfferwallHeld()).toBe(false);
  });

  it('reads a gate still waiting after SPA entry from an off-board page as off_board', () => {
    // The inline gate's reacquire: Funding Choices does not call again without
    // a page load (live 2026-10-06, still `idle` 28 s after the navigation).
    window.history.replaceState({}, '', '/cerca-lavoro-zurigo/azienda-esempio/offerta/');
    window.__ftOfferwallGate = { state: 'idle' };
    expect(offerwallGateStatus()).toBe('off_board');
    expect(isOfferwallHeld()).toBe(false);

    // A callback that does come still holds the Offerwall as usual.
    holdOfferwall();
    expect(offerwallGateStatus()).toBe('held');
  });

  it('reports not_held when Funding Choices never held an Offerwall on this page', async () => {
    expect(isOfferwallHeld()).toBe(false);
    await expect(releaseHeldOfferwall()).resolves.toEqual({ outcome: 'not_shown', reason: 'not_held' });
  });

  it('reports not_held when the visit started off the job board', async () => {
    window.__ftOfferwallGate = { state: 'off_board' };
    await expect(releaseHeldOfferwall()).resolves.toEqual({ outcome: 'not_shown', reason: 'not_held' });
    expect(window.__ftOfferwallGate?.state).toBe('off_board');
  });

  it('reports release_refused when the gate was already released', async () => {
    window.__ftOfferwallGate = { state: 'held', release: () => false };
    await expect(releaseHeldOfferwall()).resolves.toEqual({ outcome: 'not_shown', reason: 'release_refused' });
  });

  it('reports appear_timeout when no Offerwall renders in time', async () => {
    holdOfferwall();
    const onShown = vi.fn();
    const pending = releaseHeldOfferwall({ onShown });
    expect(window.__ftOfferwallGate?.state).toBe('released');
    await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS + 400);
    await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'appear_timeout' });
    expect(onShown).not.toHaveBeenCalled();
  });

  it('waits 6 s, no longer, for an Offerwall that was not prepared ahead', async () => {
    expect(OFFERWALL_APPEAR_TIMEOUT_MS).toBe(6000);
    holdOfferwall();
    const settled = vi.fn();
    void releaseHeldOfferwall().then(settled);
    await vi.advanceTimersByTimeAsync(5800);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(settled).toHaveBeenCalledWith({ outcome: 'not_shown', reason: 'appear_timeout' });
  });

  it('still shows an Offerwall that renders 5 s after the release', async () => {
    holdOfferwall(() => {
      setTimeout(() => mountRoot('fc-message-root'), 5000);
    });
    const onShown = vi.fn();
    const watch = new AbortController();
    const pending = releaseHeldOfferwall({ onShown, signal: watch.signal });
    await vi.advanceTimersByTimeAsync(5400);
    expect(onShown).toHaveBeenCalledWith({ shownMs: 5000, root: 'fc-message-root' });
    watch.abort();
    await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'aborted' });
  });

  it('completes as soon as Google writes a new entitlement, while the thank-you screen is still up', async () => {
    // Live E4 (25-09): FCOEC ~100 ms after the ad's close, root removed ~3.1 s later.
    holdOfferwall(() => {
      setTimeout(() => {
        mountRoot('fc-message-root');
      }, 600);
    });
    const onShown = vi.fn();
    const onClosed = vi.fn();
    const pending = releaseHeldOfferwall({ onShown, onClosed });

    await vi.advanceTimersByTimeAsync(1000);
    expect(onShown).toHaveBeenCalledWith(expect.objectContaining({ root: 'fc-message-root' }));

    setEntitlement('granted-1');
    await vi.advanceTimersByTimeAsync(200);
    const result = await pending;
    expect(result).toMatchObject({
      outcome: 'completed',
      signal: 'entitlement',
      closedMs: null,
      root: 'fc-message-root',
    });
    expect(onClosed).not.toHaveBeenCalled();
    // The root is still on screen: completion did not wait for it.
    expect(document.querySelector('.fc-message-root')).not.toBeNull();
  });

  it('ignores an entitlement left by an earlier grant, and completes only when it changes', async () => {
    setEntitlement('earlier-visit');
    holdOfferwall(() => {
      mountRoot('fc-message-root');
    });
    let settled = false;
    const pending = releaseHeldOfferwall().then((result) => {
      settled = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(settled, 'the pre-existing cookie is not a new grant').toBe(false);

    setEntitlement('granted-now');
    await vi.advanceTimersByTimeAsync(200);
    await expect(pending).resolves.toMatchObject({ outcome: 'completed', signal: 'entitlement' });
  });

  it('waits after the close for an entitlement written late', async () => {
    let root: HTMLDivElement | null = null;
    holdOfferwall(() => {
      root = mountRoot('fc-offerwall-root');
    });
    const onClosed = vi.fn();
    const pending = releaseHeldOfferwall({ onClosed });
    await vi.advanceTimersByTimeAsync(400);
    root!.style.display = 'none';
    await vi.advanceTimersByTimeAsync(OFFERWALL_ENTITLEMENT_GRACE_MS - 2000);
    expect(onClosed).toHaveBeenCalledTimes(1);
    setEntitlement('granted-2');
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toMatchObject({ outcome: 'completed', signal: 'root_closed' });
  });

  it('reports closed_without_reward when no entitlement follows the close', async () => {
    let root: HTMLDivElement | null = null;
    holdOfferwall(() => {
      root = mountRoot('fc-message-root');
    });
    const pending = releaseHeldOfferwall();
    await vi.advanceTimersByTimeAsync(400);
    root!.remove();
    await vi.advanceTimersByTimeAsync(OFFERWALL_ENTITLEMENT_GRACE_MS + 400);
    await expect(pending).resolves.toMatchObject({ outcome: 'closed_without_reward', root: 'fc-message-root' });
  });

  it('does not count an entitlement that predates the release', async () => {
    setEntitlement('earlier-visit');
    let root: HTMLDivElement | null = null;
    holdOfferwall(() => {
      root = mountRoot('fc-message-root');
    });
    const pending = releaseHeldOfferwall();
    await vi.advanceTimersByTimeAsync(400);
    root!.remove();
    await vi.advanceTimersByTimeAsync(OFFERWALL_ENTITLEMENT_GRACE_MS + 400);
    await expect(pending).resolves.toMatchObject({ outcome: 'closed_without_reward' });
  });

  it('never mistakes the consent message already on screen for the Offerwall', async () => {
    mountRoot('fc-consent-root');
    holdOfferwall();
    const onShown = vi.fn();
    const pending = releaseHeldOfferwall({ onShown });
    await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS + 400);
    await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'appear_timeout' });
    expect(onShown).not.toHaveBeenCalled();
  });

  it('reports a stall once and keeps following the Offerwall until it closes', async () => {
    let root: HTMLDivElement | null = null;
    holdOfferwall(() => {
      root = mountRoot('fc-message-root');
    });
    const onStalled = vi.fn();
    let settled = false;
    const pending = releaseHeldOfferwall({ onStalled }).then((result) => {
      settled = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(OFFERWALL_STALL_REPORT_MS + 1000);
    expect(onStalled).toHaveBeenCalledTimes(1);
    expect(onStalled).toHaveBeenCalledWith(expect.objectContaining({ root: 'fc-message-root' }));
    expect(settled, 'time on screen is not an outcome').toBe(false);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(onStalled).toHaveBeenCalledTimes(1);

    root!.remove();
    await vi.advanceTimersByTimeAsync(OFFERWALL_ENTITLEMENT_GRACE_MS + 400);
    await expect(pending).resolves.toMatchObject({ outcome: 'closed_without_reward' });
  });

  it('still grants a reward Google confirms after a stall', async () => {
    let root: HTMLDivElement | null = null;
    holdOfferwall(() => {
      root = mountRoot('fc-message-root');
    });
    const pending = releaseHeldOfferwall();
    await vi.advanceTimersByTimeAsync(OFFERWALL_STALL_REPORT_MS + 800);
    setEntitlement('granted-late');
    root!.remove();
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toMatchObject({ outcome: 'completed', signal: 'root_closed' });
  });

  describe('late Offerwall (GPT fallback support)', () => {
    it('reports a slow Offerwall once, before the appear timeout, without resolving', async () => {
      holdOfferwall();
      const onSlow = vi.fn();
      let settled = false;
      const pending = releaseHeldOfferwall({ onSlow }).then((result) => {
        settled = true;
        return result;
      });

      await vi.advanceTimersByTimeAsync(OFFERWALL_SLOW_MS - 200);
      expect(onSlow).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(400);
      expect(onSlow).toHaveBeenCalledTimes(1);
      expect(onSlow.mock.calls[0][0].elapsedMs).toBeGreaterThanOrEqual(OFFERWALL_SLOW_MS);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS);
      expect(onSlow).toHaveBeenCalledTimes(1);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'appear_timeout' });
    });

    it('does not report slow when the Offerwall renders in time', async () => {
      holdOfferwall(() => {
        setTimeout(() => {
          mountRoot('fc-message-root');
        }, 1000);
      });
      const onSlow = vi.fn();
      const onShown = vi.fn();
      void releaseHeldOfferwall({ onSlow, onShown });
      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS + 400);
      expect(onShown).toHaveBeenCalledTimes(1);
      expect(onSlow).not.toHaveBeenCalled();
    });

    it('resolves appear_timeout when onAppearTimeout does not ask to keep watching', async () => {
      holdOfferwall();
      const onAppearTimeout = vi.fn(() => 'resolve' as const);
      const pending = releaseHeldOfferwall({ onAppearTimeout });
      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS + 400);
      expect(onAppearTimeout).toHaveBeenCalledTimes(1);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'appear_timeout' });
    });

    it('keeps following a late Offerwall after the timeout, through to its reward', async () => {
      holdOfferwall(() => {
        setTimeout(() => {
          mountRoot('fc-message-root');
        }, OFFERWALL_APPEAR_TIMEOUT_MS + 3000);
      });
      const onAppearTimeout = vi.fn(() => 'keep_watching' as const);
      const onShown = vi.fn();
      let settled = false;
      const pending = releaseHeldOfferwall({ onAppearTimeout, onShown }).then((result) => {
        settled = true;
        return result;
      });

      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS + 400);
      expect(onAppearTimeout).toHaveBeenCalledTimes(1);
      expect(settled, 'kept watching after the timeout').toBe(false);

      await vi.advanceTimersByTimeAsync(3000);
      expect(onShown).toHaveBeenCalledWith(expect.objectContaining({ root: 'fc-message-root' }));
      expect(onAppearTimeout).toHaveBeenCalledTimes(1);

      setEntitlement('granted-late-render');
      await vi.advanceTimersByTimeAsync(400);
      await expect(pending).resolves.toMatchObject({ outcome: 'completed', signal: 'entitlement' });
    });

    it('stops watching on abort, and a later Offerwall is no longer reported', async () => {
      holdOfferwall();
      const controller = new AbortController();
      const onShown = vi.fn();
      const pending = releaseHeldOfferwall({
        signal: controller.signal,
        onShown,
        onAppearTimeout: () => 'keep_watching',
      });
      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS + 1000);
      controller.abort();
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'aborted' });

      mountRoot('fc-message-root');
      await vi.advanceTimersByTimeAsync(2000);
      expect(onShown).not.toHaveBeenCalled();
    });

    it('does not release at all when the signal is already aborted', async () => {
      holdOfferwall();
      const controller = new AbortController();
      controller.abort();
      await expect(releaseHeldOfferwall({ signal: controller.signal }))
        .resolves.toEqual({ outcome: 'not_shown', reason: 'aborted' });
      expect(window.__ftOfferwallGate?.state).toBe('held');
    });
  });

  describe('staged release behind the paid choice', () => {
    afterEach(() => {
      revealStagedOfferwall();
      document.getElementById('ft-offerwall-discarded')?.remove();
      document.body.style.overflow = '';
    });

    it('releases the Offerwall hidden, reports it ready, and never times out while hidden', async () => {
      holdOfferwall(() => {
        setTimeout(() => {
          mountRoot('fc-message-root');
        }, 1800);
      });
      const onStaged = vi.fn();
      const onShown = vi.fn();
      const onSlow = vi.fn();
      const onAppearTimeout = vi.fn();
      let settled = false;
      void releaseHeldOfferwall({ staged: true, onStaged, onShown, onSlow, onAppearTimeout }).then(() => {
        settled = true;
      });

      expect(isOfferwallStaged()).toBe(true);
      expect(window.__ftOfferwallGate?.state).toBe('released');
      await vi.advanceTimersByTimeAsync(2000);
      expect(onStaged).toHaveBeenCalledTimes(1);
      expect(onStaged).toHaveBeenCalledWith({ elapsedMs: expect.any(Number), root: 'fc-message-root' });
      expect(onStaged.mock.calls[0][0].elapsedMs).toBeGreaterThanOrEqual(1800);
      // The style keeps the root off screen: nothing is reported as shown.
      expect(window.getComputedStyle(document.querySelector('.fc-message-root') as Element).display).toBe('none');
      expect(onShown).not.toHaveBeenCalled();

      // The visitor reads the paid choice for longer than every timeout.
      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS * 3);
      expect(onSlow).not.toHaveBeenCalled();
      expect(onAppearTimeout).not.toHaveBeenCalled();
      expect(settled).toBe(false);
      expect(onStaged).toHaveBeenCalledTimes(1);
    });

    it('shows the staged Offerwall at once when it is revealed, timing it from the reveal', async () => {
      holdOfferwall(() => {
        setTimeout(() => {
          mountRoot('fc-message-root');
        }, 1500);
      });
      const onShown = vi.fn();
      const pending = releaseHeldOfferwall({ staged: true, onShown });
      await vi.advanceTimersByTimeAsync(20_000);

      revealStagedOfferwall();
      expect(isOfferwallStaged()).toBe(false);
      await vi.advanceTimersByTimeAsync(400);
      expect(onShown).toHaveBeenCalledTimes(1);
      expect(onShown.mock.calls[0][0]).toEqual({ shownMs: expect.any(Number), root: 'fc-message-root' });
      expect(onShown.mock.calls[0][0].shownMs).toBeLessThan(1000);

      setEntitlement('granted-staged');
      await vi.advanceTimersByTimeAsync(200);
      await expect(pending).resolves.toMatchObject({ outcome: 'completed', signal: 'entitlement' });
    });

    it('keeps the consent message usable while the Offerwall is staged', async () => {
      holdOfferwall();
      const consentRoot = mountRoot('fc-consent-root');
      void releaseHeldOfferwall({ staged: true });
      expect(document.getElementById(OFFERWALL_STAGE_STYLE_ID)).not.toBeNull();
      expect(window.getComputedStyle(consentRoot).display).not.toBe('none');
    });

    it('gives a staged Offerwall not yet rendered the rest of its appear timeout after the reveal', async () => {
      holdOfferwall();
      const onAppearTimeout = vi.fn();
      const pending = releaseHeldOfferwall({ staged: true, onAppearTimeout });
      await vi.advanceTimersByTimeAsync(2000);

      revealStagedOfferwall();
      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS - 2000 - 600);
      expect(onAppearTimeout).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'appear_timeout' });
    });

    it('gives a reveal after the appear timeout a short grace, not a new full wait', async () => {
      holdOfferwall();
      const onAppearTimeout = vi.fn();
      const pending = releaseHeldOfferwall({ staged: true, onAppearTimeout });
      await vi.advanceTimersByTimeAsync(OFFERWALL_APPEAR_TIMEOUT_MS + 5000);

      revealStagedOfferwall();
      await vi.advanceTimersByTimeAsync(OFFERWALL_REVEAL_GRACE_MS - 400);
      expect(onAppearTimeout).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(800);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'appear_timeout' });
    });

    it('takes the stage down when the release is refused', async () => {
      window.__ftOfferwallGate = { state: 'held', release: () => false };
      await expect(releaseHeldOfferwall({ staged: true }))
        .resolves.toEqual({ outcome: 'not_shown', reason: 'release_refused' });
      expect(isOfferwallStaged()).toBe(false);
    });

    it('keeps a closed choice\'s Offerwall hidden alone, and takes the stage down at once', async () => {
      holdOfferwall(() => {
        mountRoot('fc-message-root');
      });
      const controller = new AbortController();
      const pending = releaseHeldOfferwall({ staged: true, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'aborted' });

      // A release cannot be taken back: the Offerwall never comes on screen uninvited...
      const offerwall = document.querySelector('.fc-message-root') as HTMLElement;
      expect(offerwall.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(true);
      expect(window.getComputedStyle(offerwall).display).toBe('none');
      expect(offerwall.style.getPropertyValue('display')).toBe('none');
      expect(offerwall.style.getPropertyPriority('display')).toBe('important');
      // ...and the stage no longer hides any other Funding Choices message.
      expect(isOfferwallStaged()).toBe(false);
      const otherMessage = mountRoot('fc-ab-root');
      expect(window.getComputedStyle(otherMessage).display).not.toBe('none');
    });

    it('keeps the parked Offerwall hidden against Funding Choices\' own display rule', async () => {
      // Live 2026-10-06: `div.fc-message-root{display:flex!important}` outranked a bare
      // attribute rule, and the parked Offerwall stayed on screen over the page.
      const googleStyle = document.createElement('style');
      googleStyle.textContent = 'div.fc-message-root{display:flex!important}';
      holdOfferwall(() => {
        mountRoot('fc-message-root');
        document.head.appendChild(googleStyle);
      });
      const controller = new AbortController();
      void releaseHeldOfferwall({ staged: true, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();

      const offerwall = document.querySelector('.fc-message-root') as HTMLElement;
      // Inline and important: no stylesheet outranks it.
      expect(offerwall.style.getPropertyValue('display')).toBe('none');
      expect(offerwall.style.getPropertyPriority('display')).toBe('important');
      expect(window.getComputedStyle(offerwall).display).toBe('none');
      // The rule is as specific as the stage one (0,3,0), above Google's (0,1,1).
      expect(document.getElementById('ft-offerwall-discarded')?.textContent)
        .toBe(`[class*="fc-"][class*="-root"][${OFFERWALL_DISCARDED_ATTR}]{display:none!important}`);
      googleStyle.remove();
    });

    it('puts back the root\'s own inline display when the parked Offerwall is shown again', async () => {
      holdOfferwall(() => {
        mountRoot('fc-message-root').style.setProperty('display', 'block');
      });
      const controller = new AbortController();
      void releaseHeldOfferwall({ staged: true, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();
      const parked = parkedOfferwallRoot() as HTMLElement;
      expect(parked.style.getPropertyValue('display')).toBe('none');

      void showParkedOfferwall();
      expect(parked.style.getPropertyValue('display')).toBe('block');
      expect(parked.style.getPropertyPriority('display')).toBe('');
    });

    it('hides an Offerwall Google renders after the choice closed, and puts back the scroll it locks', async () => {
      holdOfferwall(() => {
        setTimeout(() => {
          mountRoot('fc-message-root');
          // Funding Choices locks the body scroll when it renders the Offerwall.
          document.body.style.overflow = 'hidden';
        }, 1500);
      });
      const controller = new AbortController();
      void releaseHeldOfferwall({ staged: true, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();
      // The offer that hosted the choice restores its own lock as it closes.
      document.body.style.overflow = 'auto';
      expect(isOfferwallStaged()).toBe(true);

      await vi.advanceTimersByTimeAsync(1800);
      const offerwall = document.querySelector('.fc-message-root') as HTMLElement;
      expect(offerwall.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(true);
      expect(window.getComputedStyle(offerwall).display).toBe('none');
      expect(isOfferwallStaged()).toBe(false);
      expect(document.body.style.overflow).toBe('auto');
    });

    it('never writes the closing choice\'s lock back on the page', async () => {
      // Google renders right after the choice closed, before the first sweep reads the page.
      document.body.style.overflow = 'hidden';
      holdOfferwall();
      const controller = new AbortController();
      void releaseHeldOfferwall({ staged: true, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();
      document.body.style.overflow = '';
      mountRoot('fc-message-root');
      document.body.style.overflow = 'hidden';

      await vi.advanceTimersByTimeAsync(800);
      expect(document.body.style.overflow).toBe('');
    });

    it('takes the stage down once a late render can no longer come after the choice closed', async () => {
      holdOfferwall();
      const controller = new AbortController();
      void releaseHeldOfferwall({ staged: true, signal: controller.signal, appearTimeoutMs: 6000 });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();

      // Longer than any appear timeout: a render after the stage came down would show uninvited.
      await vi.advanceTimersByTimeAsync(OFFERWALL_DISCARD_WATCH_MS - 1000);
      expect(isOfferwallStaged()).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(isOfferwallStaged()).toBe(false);
    });

    it('shows a parked Offerwall again at once and follows it to its reward', async () => {
      holdOfferwall(() => {
        mountRoot('fc-message-root');
      });
      const controller = new AbortController();
      void releaseHeldOfferwall({ staged: true, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();
      const parked = parkedOfferwallRoot();
      expect(parked).not.toBeNull();
      expect(window.getComputedStyle(parked as HTMLElement).display).toBe('none');

      // A later "Candidati" click on the same page: the gate is released, the parked one is reused.
      const onShown = vi.fn();
      const pending = showParkedOfferwall({ onShown });
      expect(parked?.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(false);
      expect(parked?.style.getPropertyValue('display')).toBe('');
      await vi.advanceTimersByTimeAsync(400);
      expect(onShown).toHaveBeenCalledTimes(1);
      expect(onShown.mock.calls[0][0]).toEqual({ shownMs: expect.any(Number), root: 'fc-message-root' });
      expect(onShown.mock.calls[0][0].shownMs).toBeLessThan(400);

      setEntitlement('granted-parked');
      await vi.advanceTimersByTimeAsync(200);
      await expect(pending).resolves.toMatchObject({ outcome: 'completed', signal: 'entitlement' });
      expect(parkedOfferwallRoot()).toBeNull();
    });

    it('reports not_held when no Offerwall is parked', async () => {
      await expect(showParkedOfferwall()).resolves.toEqual({ outcome: 'not_shown', reason: 'not_held' });
    });
  });

  describe('confirmed blocker (the verdict arrives after the release)', () => {
    type Verdict = { blocked?: boolean; adsAllowed?: boolean };
    const setVerdict = (verdict: Verdict | undefined) => {
      (window as unknown as { __ftAdBlock?: Verdict }).__ftAdBlock = verdict;
    };
    const BLOCKED: Verdict = { blocked: true, adsAllowed: false };

    afterEach(() => {
      setVerdict(undefined);
      delete window.__ftOfferwallReleased;
      document.getElementById(OFFERWALL_STAGE_STYLE_ID)?.remove();
      document.body.style.overflow = '';
    });

    it('ends the wait at once, long before the appear timeout', async () => {
      holdOfferwall();
      const onReleased = vi.fn();
      const onSlow = vi.fn();
      const pending = releaseHeldOfferwall({ onReleased, onSlow });
      expect(onReleased).toHaveBeenCalledTimes(1);
      expect(window.__ftOfferwallReleased).toBe(true);

      await vi.advanceTimersByTimeAsync(900);
      setVerdict(BLOCKED);
      await vi.advanceTimersByTimeAsync(200);

      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });
      expect(onSlow).not.toHaveBeenCalled();
    });

    it.each([
      ['no blocker', { blocked: false, adsAllowed: false }],
      ['a blocker that lets ads through', { blocked: true, adsAllowed: true }],
    ])('%s: keeps waiting for the Offerwall', async (_name, verdict) => {
      holdOfferwall(() => {
        setVerdict(verdict);
        setTimeout(() => mountRoot('fc-message-root'), 1500);
      });
      const onShown = vi.fn();
      void releaseHeldOfferwall({ onShown });
      await vi.advanceTimersByTimeAsync(2000);
      expect(onShown).toHaveBeenCalledTimes(1);
    });

    it('does not take an Offerwall already on screen away', async () => {
      holdOfferwall(() => {
        mountRoot('fc-message-root');
      });
      const onShown = vi.fn();
      const pending = releaseHeldOfferwall({ onShown });
      setVerdict(BLOCKED);
      await vi.advanceTimersByTimeAsync(400);
      expect(onShown).toHaveBeenCalledTimes(1);
      setEntitlement('granted-blocked-late');
      await vi.advanceTimersByTimeAsync(200);
      await expect(pending).resolves.toMatchObject({ outcome: 'completed' });
    });

    it('discards a staged Offerwall that renders later, and leaves the page scrollable', async () => {
      // The paid choice holds the scroll lock while the verdict arrives.
      document.body.style.overflow = 'hidden';
      holdOfferwall();
      const pending = releaseHeldOfferwall({ staged: true });
      setVerdict(BLOCKED);
      await vi.advanceTimersByTimeAsync(400);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });
      expect(isOfferwallStaged()).toBe(true);

      // The visitor leaves the choice: its lock goes. Google renders after that
      // and takes its own.
      document.body.style.overflow = '';
      await vi.advanceTimersByTimeAsync(400);
      const root = mountRoot('fc-message-root');
      document.body.style.overflow = 'hidden';
      await vi.advanceTimersByTimeAsync(800);

      expect(root.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(true);
      expect(root.style.getPropertyValue('display')).toBe('none');
      expect(isOfferwallStaged()).toBe(false);
      expect(document.body.style.overflow).toBe('');
    });

    it('discards a staged Offerwall already in the page', async () => {
      holdOfferwall(() => {
        mountRoot('fc-message-root');
      });
      const pending = releaseHeldOfferwall({ staged: true });
      setVerdict(BLOCKED);
      await vi.advanceTimersByTimeAsync(400);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });
      expect(parkedOfferwallRoot()).not.toBeNull();
      expect(isOfferwallStaged()).toBe(false);

      // It stays hidden for a blocker: a later click does not put it back.
      const onReleased = vi.fn();
      await expect(showParkedOfferwall({ onReleased }))
        .resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });
      expect(onReleased).not.toHaveBeenCalled();
      expect(parkedOfferwallRoot()?.style.getPropertyValue('display')).toBe('none');
    });

    it('keeps a late Offerwall of an unstaged release off screen too, and the page scrollable', async () => {
      // The click resumed after the recovery reload releases on screen; the
      // offer holds the scroll lock while the verdict arrives.
      document.body.style.overflow = 'hidden';
      holdOfferwall();
      const pending = releaseHeldOfferwall();
      setVerdict(BLOCKED);
      await vi.advanceTimersByTimeAsync(400);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });

      document.body.style.overflow = '';
      await vi.advanceTimersByTimeAsync(400);
      // A consent message that comes up meanwhile is left alone.
      const consent = mountRoot('fc-consent-root');
      await vi.advanceTimersByTimeAsync(400);
      expect(consent.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(false);
      const root = mountRoot('fc-message-root');
      document.body.style.overflow = 'hidden';
      await vi.advanceTimersByTimeAsync(800);

      expect(root.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(true);
      expect(window.getComputedStyle(root).display).toBe('none');
      expect(consent.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(false);
      expect(document.body.style.overflow).toBe('');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('leaves the page unlocked when the choice closes while the late Offerwall is being hidden', async () => {
      document.body.style.overflow = 'hidden';
      holdOfferwall();
      const pending = releaseHeldOfferwall({ staged: true });
      setVerdict(BLOCKED);
      await vi.advanceTimersByTimeAsync(400);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });

      // Google renders under the choice's own lock; the choice closes one sweep later.
      const root = mountRoot('fc-message-root');
      await vi.advanceTimersByTimeAsync(200);
      expect(root.hasAttribute(OFFERWALL_DISCARDED_ATTR)).toBe(true);
      document.body.style.overflow = '';
      await vi.advanceTimersByTimeAsync(800);
      expect(document.body.style.overflow).toBe('');
    });

    it('stops watching for a late Offerwall that never comes', async () => {
      holdOfferwall();
      const pending = releaseHeldOfferwall();
      setVerdict(BLOCKED);
      await vi.advanceTimersByTimeAsync(400);
      await expect(pending).resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });
      await vi.advanceTimersByTimeAsync(Math.max(OFFERWALL_APPEAR_TIMEOUT_MS, OFFERWALL_DISCARD_WATCH_MS));
      expect(vi.getTimerCount()).toBe(0);
    });

    it('completes a call still held for a confirmed blocker without releasing the Offerwall', async () => {
      const release = vi.fn(() => true);
      window.__ftOfferwallGate = { state: 'held', release };
      setVerdict(BLOCKED);
      const onReleased = vi.fn();
      await expect(releaseHeldOfferwall({ staged: true, onReleased }))
        .resolves.toEqual({ outcome: 'not_shown', reason: 'ad_blocked' });
      expect(release).toHaveBeenCalledExactlyOnceWith(false);
      expect(onReleased).not.toHaveBeenCalled();
      expect(window.__ftOfferwallReleased).toBeUndefined();
      expect(isOfferwallStaged()).toBe(false);
    });

    it('reports no release when the gate refuses it', async () => {
      window.__ftOfferwallGate = { state: 'held', release: () => false };
      const onReleased = vi.fn();
      await expect(releaseHeldOfferwall({ onReleased }))
        .resolves.toEqual({ outcome: 'not_shown', reason: 'release_refused' });
      expect(onReleased).not.toHaveBeenCalled();
    });
  });
});
