// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  consumeLinkedInCallbackCode,
  getLinkedInFailureReturnPath,
  getLinkedInCallbackCopy,
  isLinkedInReturnToJob,
  LINKEDIN_CALLBACK_SESSION_KEY,
} from '@/services/linkedinReturn';

const indexHtml = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8');
const captureScript = (() => {
  const marker = "Move LinkedIn's one-use code out of the address before analytics runs.";
  const markerAt = indexHtml.indexOf(marker);
  if (markerAt < 0) throw new Error('LinkedIn callback scrub script is missing from index.html');
  const open = indexHtml.indexOf('<script>', markerAt);
  const openEnd = indexHtml.indexOf('>', open) + 1;
  const close = indexHtml.indexOf('</script>', markerAt);
  if (open < 0 || close < openEnd) throw new Error('LinkedIn callback scrub script is malformed');
  return indexHtml.slice(openEnd, close);
})();

afterEach(() => {
  window.sessionStorage.clear();
  delete (window as Window & { __FR_LINKEDIN_CALLBACK__?: unknown }).__FR_LINKEDIN_CALLBACK__;
  window.history.replaceState(null, '', '/');
});

describe('LinkedIn callback return', () => {
  it('removes the code synchronously and makes it available for one exchange only', () => {
    window.history.replaceState(
      null,
      '',
      '/auth/linkedin/callback/?code=synthetic-code-for-test&state=%2Fcerca-lavoro-ticino%2Ftest-job%2F',
    );

    new Function(captureScript)();

    const callbackUrl = new URL(window.location.href);
    const state = callbackUrl.searchParams.get('state') || '';
    expect(callbackUrl.searchParams.has('code')).toBe(false);
    expect(callbackUrl.searchParams.get('fr_linkedin_callback')).toBe('pending');
    expect(window.sessionStorage.getItem(LINKEDIN_CALLBACK_SESSION_KEY)).not.toBeNull();
    expect(consumeLinkedInCallbackCode(state)).toBe('synthetic-code-for-test');
    expect(consumeLinkedInCallbackCode(state)).toBeNull();
    expect(window.sessionStorage.getItem(LINKEDIN_CALLBACK_SESSION_KEY)).toBeNull();
  });

  it('does not return a stored code for another state', () => {
    window.sessionStorage.setItem(
      LINKEDIN_CALLBACK_SESSION_KEY,
      JSON.stringify({ code: 'synthetic-code-for-test', state: '%2Fjobs%2Fexample%2F' }),
    );

    expect(consumeLinkedInCallbackCode('%2Fjobs%2Fdifferent%2F')).toBeNull();
    expect(consumeLinkedInCallbackCode('%2Fjobs%2Fexample%2F')).toBeNull();
  });

  it('provides every visible callback message in all four locales', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const copy = getLinkedInCallbackCopy(locale);
      expect(copy.inProgress).not.toBe('');
      expect(copy.failed).not.toBe('');
      expect(copy.retry).not.toBe('');
      expect(copy.returnToJob).not.toBe('');
      expect(copy.returnToPage).not.toBe('');
      expect(copy.jobSignInHint).not.toBe('');
    }
  });

  it('labels an individual job detail as an ad and a company hub as a page', () => {
    expect(isLinkedInReturnToJob('/cerca-lavoro-ticino/synthetic-test-job/')).toBe(true);
    expect(isLinkedInReturnToJob('/cerca-lavoro-ticino/azienda-example/')).toBe(false);
    expect(isLinkedInReturnToJob('/')).toBe(false);
  });

  it('returns to the validated target when auth already restored after an exchange failure', () => {
    expect(getLinkedInFailureReturnPath('/cerca-lavoro-ticino/synthetic-test-job/', true))
      .toBe('/cerca-lavoro-ticino/synthetic-test-job/');
    expect(getLinkedInFailureReturnPath('/cerca-lavoro-ticino/synthetic-test-job/', false)).toBeNull();
    expect(getLinkedInFailureReturnPath(null, true)).toBeNull();
  });
});
