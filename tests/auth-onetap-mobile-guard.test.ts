import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');

describe('Google One Tap configuration', () => {
  it('opts into FedCM without calling unsupported prompt moment methods', () => {
    const source = readFileSync(resolve(root, 'services/authService.ts'), 'utf8');

    expect(source).toContain('auto_select: true');
    expect(source).toContain('use_fedcm_for_prompt: true');
    // Google's FedCM migration guide removes the display-moment methods and the
    // skipped reason; isSkippedMoment() and isDismissedMoment() stay supported
    // (https://developers.google.com/identity/gsi/web/guides/fedcm-migration).
    expect(source).not.toMatch(/isDisplayMoment|isDisplayed\(|isNotDisplayed|getNotDisplayedReason|getSkippedReason/);
    expect(source).toContain('disableAutoSelect');
  });

  it('keeps tap-outside dismissal off when FedCM serves the prompt', () => {
    const source = readFileSync(resolve(root, 'services/authService.ts'), 'utf8');

    // GIS emulates tap-outside under FedCM by aborting the browser request,
    // which logs "FedCM get() rejects with AbortError" on the next page click.
    expect(source).toContain('cancel_on_tap_outside: !isFedCmPromptContext()');
    expect(source).not.toMatch(/cancel_on_tap_outside:\s*true/);
  });

  it('mobile guard still protects signInWithGoogle popup flow', () => {
    const source = readFileSync(resolve(root, 'services/authService.ts'), 'utf8');

    expect(source).toContain('function isMobileBrowserContext()');
  });
});
