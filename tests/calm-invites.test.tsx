// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEscapeToClose } from '@/components/shared/useEscapeToClose';

const { remoteConfig } = vi.hoisted(() => ({ remoteConfig: { onePerVisit: 'off' } }));
vi.mock('@/services/firebase', () => ({ getConfigValue: vi.fn(async () => remoteConfig.onePerVisit) }));

const load = async () => ({
  queue: await import('@/services/popupQueue'),
  calculator: await import('@/services/calculatorQuiet'),
});

async function showInvite(queue: Awaited<ReturnType<typeof load>>['queue']) {
  queue.requestSlot('newsletter-popup', queue.POPUP_PRIORITY.NEWSLETTER);
  queue.markSlotShown('newsletter-popup');
  queue.releaseSlot('newsletter-popup');
  await vi.dynamicImportSettled();
}

describe('no invite while the calculator is in use', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    sessionStorage.clear();
    remoteConfig.onePerVisit = 'off';
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    document.body.innerHTML = '';
  });

  it('waits after a value changes or a result is asked for', async () => {
    const { queue, calculator } = await load();
    document.body.innerHTML = '<div data-calculator><input id="salary" /><button id="ask">Calcola</button></div><button id="other"></button>';
    fireEvent.click(document.getElementById('other')!);
    expect(queue.canShowPromotionalPrompt()).toBe(true);

    fireEvent.click(document.getElementById('ask')!);
    expect(queue.canShowPromotionalPrompt()).toBe(false);
    expect(queue.requestSlot('newsletter-popup', queue.POPUP_PRIORITY.NEWSLETTER)).toBe(false);
    vi.advanceTimersByTime(calculator.CALCULATOR_QUIET_MS + 600);
    expect(queue.isActive('newsletter-popup')).toBe(true);
    queue.releaseSlot('newsletter-popup');

    document.getElementById('salary')!.focus();
    vi.advanceTimersByTime(calculator.CALCULATOR_QUIET_MS * 3);
    expect(queue.canShowPromotionalPrompt()).toBe(false);
  });

  it('holds a deferred prompt until the calculator is left alone', async () => {
    const { calculator } = await load();
    const run = vi.fn();
    calculator.noteCalculatorUse();
    calculator.runWhenCalculatorIdle(run);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(calculator.CALCULATOR_QUIET_MS);
    expect(run).toHaveBeenCalledOnce();
  });

  it('keeps allowing later invites while the one-per-visit flag is off', async () => {
    const { queue } = await load();
    await showInvite(queue);
    vi.advanceTimersByTime(61_000);
    expect(queue.canShowPromotionalPrompt()).toBe(true);
  });

  it('allows one invite per visit when Remote Config says on', async () => {
    remoteConfig.onePerVisit = 'on';
    const { queue } = await load();
    await showInvite(queue);
    vi.advanceTimersByTime(3_600_000);
    expect(queue.canShowPromotionalPrompt()).toBe(false);
  });

  it('does not count a consent choice as the visit invite', async () => {
    remoteConfig.onePerVisit = 'on';
    const { queue } = await load();
    queue.markPromotionalPromptShown();
    await vi.dynamicImportSettled();
    vi.advanceTimersByTime(61_000);
    expect(queue.canShowPromotionalPrompt()).toBe(true);
  });
});

describe('Escape closes windows', () => {
  afterEach(cleanup);

  function Window({ onClose }: { onClose: () => void }) {
    useEscapeToClose(onClose);
    return <div role="dialog" />;
  }

  it('closes the window on top first, then the one below', () => {
    const below = vi.fn();
    const above = vi.fn();
    const first = render(<Window onClose={below} />);
    const second = render(<Window onClose={above} />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(above).toHaveBeenCalledOnce();
    expect(below).not.toHaveBeenCalled();
    second.unmount();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(below).toHaveBeenCalledOnce();
    first.unmount();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(below).toHaveBeenCalledOnce();
  });
});
