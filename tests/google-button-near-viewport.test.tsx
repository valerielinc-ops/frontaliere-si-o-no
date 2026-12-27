import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

const renderGoogle = vi.hoisted(() => vi.fn(async () => true));
const signIn = vi.hoisted(() => vi.fn(async () => null));

vi.mock('@/services/authService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/authService')>()),
  useAuth: () => ({ user: null, loading: false, signIn }),
  renderGoogleButtonWithReadiness: renderGoogle,
}));

import LeadMagnetCTA from '@/components/shared/LeadMagnetCTA';
import SocialSignInButtons from '@/components/shared/SocialSignInButtons';

/** Reports nothing until the test says the observed box came close. */
class FakeIO {
  static instances: FakeIO[] = [];
  targets: Element[] = [];
  constructor(private callback: IntersectionObserverCallback, public options?: IntersectionObserverInit) {
    FakeIO.instances.push(this);
  }
  observe(target: Element) { this.targets.push(target); }
  unobserve() {}
  disconnect() { this.targets = []; }
  takeRecords() { return []; }
  intersect() {
    this.callback(
      this.targets.map((target) => ({ isIntersecting: true, intersectionRatio: 1, target })) as unknown as IntersectionObserverEntry[],
      this as unknown as IntersectionObserver,
    );
  }
}

describe('the rendered Google button waits until its box is near the viewport', () => {
  beforeEach(() => {
    localStorage.clear();
    renderGoogle.mockClear();
    signIn.mockClear();
    FakeIO.instances = [];
    vi.stubGlobal('IntersectionObserver', FakeIO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    ['SocialSignInButtons', () => <SocialSignInButtons locale="it" />],
    ['LeadMagnetCTA compact', () => <LeadMagnetCTA variant="tax_checklist" compact />],
    ['LeadMagnetCTA full', () => <LeadMagnetCTA variant="generic" />],
  ])('%s', async (_label, element) => {
    const { container } = render(element());
    const slot = container.querySelector('[data-google-signin-slot]')!;
    const gisContainer = slot.firstElementChild!;

    expect(renderGoogle).not.toHaveBeenCalled();
    // Until then the fallback inside the same box signs in.
    fireEvent.click(slot.querySelector('button')!);
    expect(signIn).toHaveBeenCalledTimes(1);

    const observer = FakeIO.instances.find((io) => io.targets.includes(gisContainer))!;
    expect(observer.options?.rootMargin).toBe('200px');
    await act(async () => observer.intersect());

    expect(renderGoogle).toHaveBeenCalledTimes(1);
    expect(renderGoogle.mock.calls[0]).toContain(gisContainer);
    expect(slot.querySelector('button')).toBeNull();
  });
});
