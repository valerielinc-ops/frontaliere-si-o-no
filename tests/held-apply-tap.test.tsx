/**
 * The apply link of a served offer, tapped while the session is being checked:
 * the tap must be answered once by the view that takes over, however late.
 * The same tap on the real job view: held-apply-tap-job-view.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { StaticPageFrameProvider, StaticPageView } from '@/components/shared/StaticPageFrame';
import type { StaticPageFrame } from '@/services/staticPageFrame';

const apply = vi.fn();
const scrolled: string[] = [];
let useHeldApplyTap: typeof import('@/hooks/useHeldApplyTap').useHeldApplyTap;
let HELD_APPLY_MAX_MS: number;
let dropHeldApplyTap: typeof import('@/services/heldApplyTap').dropHeldApplyTap;
let useServedPageFrame: typeof import('@/components/shared/StaticPageFrame').useServedPageFrame;
let Provider: typeof StaticPageFrameProvider;
let View: typeof StaticPageView;

type State = { decided: boolean; hasAccess: boolean; applyReady: boolean; offerSlug?: string };

/** The job view as JobBoard composes it. */
function Offer({ frame, ...state }: State & { frame: StaticPageFrame }) {
  useHeldApplyTap({ offerSlug: 'offerta-a', ...state, apply });
  if (!state.decided) return <Provider value={frame}><View fallback={null} /></Provider>;
  return state.hasAccess
    ? <button type="button">Candidati</button>
    : <div id="job-auth-gate">Accedi</div>;
}

const servedOffer = (): StaticPageFrame => {
  const section = document.createElement('section');
  section.innerHTML = '<a class="mab-cta" href="https://example.org/apply">Vai alla candidatura</a><a href="/altro/">Altro</a>';
  const view = { nodes: [section], className: '' };
  return { kind: 'job-detail', paths: [], heading: null, view, body: null, bodyAfterView: null };
};

const tap = (selector = 'a.mab-cta') => {
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  act(() => { document.querySelector(selector)!.dispatchEvent(click); });
  return click;
};

const checking = { decided: false, hasAccess: false, applyReady: false };
const open = (state: State = checking) => {
  const frame = servedOffer();
  const view = render(<Offer frame={frame} {...state} />);
  return (next: State) => view.rerender(<Offer frame={frame} {...next} />);
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ({ useHeldApplyTap } = await import('@/hooks/useHeldApplyTap'));
  ({ HELD_APPLY_MAX_MS, dropHeldApplyTap } = await import('@/services/heldApplyTap'));
  ({ StaticPageFrameProvider: Provider, StaticPageView: View, useServedPageFrame } = await import('@/components/shared/StaticPageFrame'));
  apply.mockReset();
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function record(this: Element) { scrolled.push(this.id || this.textContent || ''); };
  HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a tap on the served apply link during the session check', () => {
  it('applies once for a visitor with access, when the apply path is known', () => {
    const show = open();
    expect(tap().defaultPrevented).toBe(true);
    expect(tap().defaultPrevented).toBe(true); // an impatient second tap is the same request
    expect(document.querySelector('a.mab-cta')?.getAttribute('aria-busy')).toBe('true');
    show({ decided: true, hasAccess: true, applyReady: false });
    expect(apply).not.toHaveBeenCalled();
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).toHaveBeenCalledTimes(1);
    show({ decided: true, hasAccess: true, applyReady: false });
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('brings the access form on screen for a visitor without access, and applies nothing', () => {
    const show = open();
    tap();
    show({ decided: true, hasAccess: false, applyReady: true });
    expect(scrolled).toEqual(['job-auth-gate']);
    // Signing in from there is another gesture: the old tap is spent.
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).not.toHaveBeenCalled();
  });

  it('gives the link back after the deadline, and still answers the tap when the view comes', () => {
    const show = open();
    tap();
    act(() => { vi.advanceTimersByTime(HELD_APPLY_MAX_MS); });
    expect(document.querySelector('a.mab-cta')!.hasAttribute('aria-busy')).toBe(false);
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('lets a second tap after the deadline open the link, in place of the first', () => {
    const show = open();
    tap();
    act(() => { vi.advanceTimersByTime(HELD_APPLY_MAX_MS); });
    expect(tap().defaultPrevented).toBe(false);
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).not.toHaveBeenCalled();
  });

  it('does not answer on another offer, nor on the same one opened again', () => {
    const show = open();
    tap();
    show({ ...checking, offerSlug: 'offerta-b' });
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).not.toHaveBeenCalled();
  });

  it('forgets the tap when the visitor leaves for another section', () => {
    const section = (view: string) => renderHook(({ key }) => useServedPageFrame('/', key), { initialProps: { key: view } });
    const show = open();
    const app = section('job-board');
    tap();
    app.rerender({ key: 'job-board' });
    app.rerender({ key: 'stats' });
    expect(document.querySelector('a.mab-cta')!.hasAttribute('aria-busy')).toBe(false);
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).not.toHaveBeenCalled();
  });

  it('is answered by the command the visitor uses in the meantime', () => {
    const show = open();
    tap();
    show({ decided: true, hasAccess: true, applyReady: false });
    dropHeldApplyTap(); // first thing handleApply does
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).not.toHaveBeenCalled();
  });

  it('does nothing without a tap, and leaves the other links alone', () => {
    const show = open();
    expect(tap('a[href="/altro/"]').defaultPrevented).toBe(false);
    show({ decided: true, hasAccess: true, applyReady: true });
    expect(apply).not.toHaveBeenCalled();
    expect(scrolled).toEqual([]);
  });
});
