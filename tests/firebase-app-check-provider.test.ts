// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureRecaptchaLoaded, resetRecaptchaLoaderForTests } from '@/services/recaptchaLoader';

const scriptId = 'recaptcha-enterprise-loader';

afterEach(() => {
  document.getElementById(scriptId)?.remove();
  resetRecaptchaLoaderForTests();
  vi.unstubAllGlobals();
});

describe('App Check reCAPTCHA Enterprise loader', () => {
  it('loads one Enterprise script when only the legacy client is ready', async () => {
    vi.stubGlobal('grecaptcha', { ready: vi.fn() });
    const first = ensureRecaptchaLoaded('site-key');
    const second = ensureRecaptchaLoaded('site-key');
    const scripts = document.querySelectorAll<HTMLScriptElement>(`#${scriptId}`);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe('https://www.google.com/recaptcha/enterprise.js?render=site-key');

    vi.stubGlobal('grecaptcha', { enterprise: { ready: (callback: () => void) => callback() } });
    scripts[0].dispatchEvent(new Event('load'));
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  });

  it('allows a retry after the script request fails', async () => {
    const first = ensureRecaptchaLoaded('site-key');
    const failed = document.getElementById(scriptId)!;
    failed.dispatchEvent(new Event('error'));
    await expect(first).rejects.toThrow('Failed to load reCAPTCHA script');

    const retry = ensureRecaptchaLoaded('site-key');
    const script = document.getElementById(scriptId)!;
    expect(script).not.toBe(failed);
    vi.stubGlobal('grecaptcha', { enterprise: { ready: (callback: () => void) => callback() } });
    script.dispatchEvent(new Event('load'));
    await expect(retry).resolves.toBeUndefined();
  });
});
