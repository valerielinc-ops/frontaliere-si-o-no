import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { diagnosticLocation, diagnosticText, isChallengeRequest, portalHandoffReason, portalXhrRateLimit, responseErrors, startPortalDiagnostics } from '../scripts/assisted-application/lib/portal/diagnostics.mjs';
import { redactStopReport, stopIssue } from '../scripts/assisted-application/lib/portal/stop-report.mjs';

function fixture() {
  const page = Object.assign(new EventEmitter(), {
    url: () => 'https://jobs.example/apply?token=private',
    evaluate: vi.fn(async () => ({ messages: ['Profile URL required'], invalid: [{ label: 'LinkedIn', message: 'Invalid URL', required: true, filled: false }] })),
  });
  const context = Object.assign(new EventEmitter(), { pages: () => [page] });
  const request = { url: () => 'https://jobs.example/api/apply?email=private', method: () => 'POST', resourceType: () => 'fetch', failure: () => ({ errorText: 'net::ERR_FAILED' }) };
  const response = (body: object, status = 200) => ({ request: () => request, url: request.url, status: () => status, headerValue: async (key: string): Promise<string | null> => key === 'content-type' ? 'application/json' : String(Buffer.byteLength(JSON.stringify(body))), body: async () => Buffer.from(JSON.stringify(body)) });
  return { page, context, request, response };
}

describe('encrypted portal diagnostics', () => {
  it('strips queries, fragments, credentials and named secrets from diagnostic text', () => {
    expect(diagnosticLocation('https://user:pass@jobs.example/apply?token=private#secret')).toEqual({ host: 'jobs.example', path: '/apply' });
    expect(diagnosticLocation('data:text/plain,private')).toBeNull();
    const text = diagnosticText('https://jobs.example/api?token=private Bearer abc password="secret" recaptcha-token=hidden');
    expect(text).not.toMatch(/private|abc|secret|hidden/);
    expect(diagnosticText('a'.repeat(2000))).toHaveLength(800);
  });

  it('extracts validation errors, including successful HTTP responses, without copying account data', () => {
    expect(responseErrors({ data: { email: 'private', password: 'secret' }, errors: [{ code: 'INVALID_PROFILE', message: 'Profile URL required', field: 'linkedin' }] }))
      .toEqual([{ code: 'INVALID_PROFILE', message: 'Profile URL required', field: 'linkedin' }]);
    expect(responseErrors({ errors: { linkedin: ['Invalid URL'], password: 'secret' } })).toEqual([{ message: 'Invalid URL', field: 'linkedin' }]);
    expect(responseErrors({ data: { user: 'private' }, token: 'secret' })).toEqual([]);
    expect(responseErrors('opaque-credential')).toEqual([]);
    expect(responseErrors({ code: 'opaque-credential', message: 'Welcome' })).toEqual([]);
    expect(responseErrors({ message: 'Invalid URL' }, true)).toEqual([{ message: 'Invalid URL' }]);
    expect(responseErrors({ success: false, code: 'INVALID_URL', message: 'Invalid URL' })).toEqual([{ code: 'INVALID_URL', message: 'Invalid URL' }]);
  });

  it('records console, page errors, failed requests and HTTP 200 validation errors around the final click', async () => {
    const { context, page, request, response } = fixture();
    const failures: object[] = [];
    const diagnostics = startPortalDiagnostics(context, failures);
    await diagnostics.beforeSubmit(page);
    page.emit('console', { type: () => 'error', text: () => 'Profile URL required token=private', location: () => ({ url: 'https://jobs.example/app.js?token=private' }) });
    page.emit('pageerror', new Error('client_validation_failed'));
    context.emit('request', request);
    context.emit('requestfailed', request);
    context.emit('response', response({ errors: [{ field: 'linkedin', message: 'Required' }], data: { password: 'private' } }));
    context.emit('response', response({ error: { code: 'INVALID_PROFILE' } }, 422));
    await diagnostics.afterSubmit(page, 'refused');
    await diagnostics.finish();
    expect(diagnostics.data.console[0]).toMatchObject({ phase: 'submit', text: 'Profile URL required token=[redacted]' });
    expect(diagnostics.data.pageErrors[0].message).toBe('client_validation_failed');
    expect(diagnostics.data.requestFailures[0].error).toBe('net::ERR_FAILED');
    expect(diagnostics.data.responses[0]).toMatchObject({ status: 200, errors: [{ field: 'linkedin', message: 'Required' }] });
    expect(failures).toEqual([{ host: 'jobs.example', path: '/api/apply', method: 'POST', status: 422 }]);
    expect(diagnostics.data.validation[1]).toMatchObject({ phase: 'after_submit', outcome: 'refused', frames: [{ invalid: [{ label: 'LinkedIn', filled: false }] }] });
    expect(JSON.stringify(diagnostics.data)).not.toContain('private');
    expect(context.listenerCount('response')).toBe(0);
    expect(page.listenerCount('console')).toBe(0);
  });

  it('attaches popup pages, caps early noise and reserves room for the submit', async () => {
    const { context, page, request } = fixture();
    const popup = fixture().page;
    const diagnostics = startPortalDiagnostics(context);
    context.emit('page', popup);
    for (let i = 0; i < 100; i += 1) context.emit('request', request);
    expect(diagnostics.data.requests).toHaveLength(40);
    await diagnostics.beforeSubmit(page);
    expect(diagnostics.data.requests).toHaveLength(10);
    context.emit('request', request);
    popup.emit('pageerror', new Error('popup_error'));
    expect(diagnostics.data.requests.at(-1).phase).toBe('submit');
    expect(diagnostics.data.pageErrors.at(-1).message).toBe('popup_error');
    await diagnostics.finish();
    expect(popup.listenerCount('pageerror')).toBe(0);
  });

  // Workday, 2026-10-07: the page loaded forty requests by itself, so the registration's own was never kept and
  // the evidence could not say whether it had left.
  it('makes room for a click that decides the run before the final one, and marks what follows with its phase', async () => {
    const { context, request } = fixture();
    const diagnostics = startPortalDiagnostics(context);
    for (let i = 0; i < 100; i += 1) context.emit('request', request);
    expect(diagnostics.data.requests).toHaveLength(40);
    context.emit('request', request);
    expect(diagnostics.data.requests).toHaveLength(40);
    diagnostics.beforeClick('account');
    expect(diagnostics.data.requests).toHaveLength(10);
    context.emit('request', request);
    expect(diagnostics.data.requests).toHaveLength(11);
    expect(diagnostics.data.requests.at(-1).phase).toBe('account');
    diagnostics.afterClick();
    context.emit('request', request);
    expect(diagnostics.data.requests.at(-1).phase).toBe('navigation');
    await diagnostics.finish();
  });

  // Lever, TSMG 2026-10-01: an hCaptcha challenge after SUBMIT APPLICATION, gone by the end of the wait.
  it('knows a human challenge served after the final click, even once the capped lists are full', async () => {
    expect(isChallengeRequest('https://api.hcaptcha.com/getcaptcha/e33f87f8-88ec-4e1a-9a13-df9bbb1d8120?s=x')).toBe(true);
    expect(isChallengeRequest('https://www.google.com/recaptcha/api2/payload?p=x&k=y')).toBe(true);
    expect(isChallengeRequest('https://www.recaptcha.net/recaptcha/enterprise/payload')).toBe(true);
    for (const url of [
      'https://api.hcaptcha.com/checksiteconfig?v=1', 'https://imgs3.hcaptcha.com/tip/abc.jpeg', 'https://hcaptcha.com.evil.example/getcaptcha/x',
      'https://www.google.com/recaptcha/api2/reload?k=y', 'https://jobs.example/getcaptcha', 'not a url',
    ]) expect(isChallengeRequest(url)).toBe(false);

    const { context, page, request } = fixture();
    const challenge = { ...request, url: () => 'https://api.hcaptcha.com/getcaptcha/site', resourceType: () => 'xhr' };
    const diagnostics = startPortalDiagnostics(context);
    // Before the click a challenge (a checkbox on the form, or one arriving during beforeSubmit) is not the send's.
    context.emit('request', challenge);
    await diagnostics.beforeSubmit(page);
    context.emit('request', challenge);
    expect(diagnostics.challengeAfterClick()).toBe(false);
    diagnostics.finalClick();
    for (let i = 0; i < 60; i += 1) context.emit('request', request);
    context.emit('request', challenge);
    expect(diagnostics.data.requests).toHaveLength(40);
    expect(diagnostics.challengeAfterClick()).toBe(true);
    // The next attempt (after a validation error) starts clean: a challenge of the previous click does not count (review of #10810).
    await diagnostics.beforeSubmit(page);
    diagnostics.finalClick();
    expect(diagnostics.challengeAfterClick()).toBe(false);
    await diagnostics.finish();
  });

  it.each([null, '', 'NaN', 'Infinity', '-1', '65537', '1.5'])('does not buffer a JSON response with unbounded size %s', async (size) => {
    const { context, response } = fixture();
    const diagnostics = startPortalDiagnostics(context);
    const large = response({ error: 'x'.repeat(70_000) });
    large.headerValue = async (key: string) => key === 'content-type' ? 'application/json' : size;
    large.body = vi.fn(large.body);
    context.emit('response', large);
    await diagnostics.finish();
    expect(large.body).not.toHaveBeenCalled();
    expect(diagnostics.data.responses[0].bodySkipped).toBe('size_not_bounded');
  });
});

describe('diagnostic account subcauses in public stop reports', () => {
  const report = (patch: Record<string, unknown> = {}) => ({
    host: 'career2.successfactors.eu',
    path: '/career',
    reason: 'account',
    channel: 'successfactors',
    step: 2,
    buttons: ['Konto anlegen'],
    fields: [],
    errors: [],
    agent: [],
    ...patch,
  });

  it('keeps only the allowlisted account code and stage so the next stop has a verifiable cause', () => {
    const clean = redactStopReport(report({ accountFailure: { code: 'no_create_button', stage: 'login' } }));
    expect(clean.accountFailure).toEqual({ code: 'no_create_button', stage: 'login' });
    expect(stopIssue(clean).description).toContain('**Sottocausa account:** `no_create_button` (fase `login`)');

    const verification = redactStopReport(report({
      reason: 'account_verification',
      accountFailure: { code: 'verification_unobserved', stage: 'verification' },
    }));
    expect(verification.accountFailure).toEqual({ code: 'verification_unobserved', stage: 'verification' });
  });

  it.each([
    ['unknown code', { code: 'candidate@example.test', stage: 'login' }, 'account'],
    ['unknown stage', { code: 'no_create_button', stage: 'candidate@example.test' }, 'account'],
    ['extra candidate data', { code: 'no_create_button', stage: 'login', email: 'candidate@example.test' }, 'account'],
  ])('does not publish an invalid account subcause (%s)', (_name, accountFailure, reason) => {
    const clean = redactStopReport(report({ accountFailure, reason }));
    expect(clean).not.toHaveProperty('accountFailure');
    expect(stopIssue(clean).description).not.toContain('Sottocausa account');
  });
});


describe('transient CAPTCHA provider failures', () => {
  const responses = [{ host: 'api.nopecha.com', path: '/v1/recognition/turnstile', status: 520, attempt: 1 }];
  it.each(['captcha', 'portal_needs_candidate'])('classifies %s as a technical outage only before the final click', reason => {
    expect(portalHandoffReason(reason, { diagnostics: { responses }, attempt: 1 })).toBe('captcha_provider_unavailable');
    expect(portalHandoffReason(reason, { diagnostics: { responses }, attempt: 1, finalClickAttempted: true })).toBe(reason);
  });
  it('scopes the final-click fence to the current attempt', () => {
    const context = { diagnostics: { responses: responses.map(entry => ({ ...entry, attempt: 2 })) }, attempt: 2 };
    expect(portalHandoffReason('captcha', { ...context, finalClickAttempt: 1 })).toBe('captcha_provider_unavailable');
    expect(portalHandoffReason('captcha', { ...context, finalClickAttempt: 2 })).toBe('captcha');
  });
  it.each([
    { host: 'api.nopecha.com.evil.test', path: '/v1/recognition/turnstile', status: 520 },
    { host: 'jobs.example.test', path: '/v1/recognition/turnstile', status: 520 },
    { host: 'api.nopecha.com', path: '/unrelated', status: 520 },
    { host: 'api.nopecha.com', path: '/v1/recognition/turnstile', status: 200 },
    { host: 'api.nopecha.com', path: '/v1/recognition/turnstile', status: 401 },
  ])('does not infer a provider outage from unrelated or non-transient responses: %j', entry => {
    expect(portalHandoffReason('captcha', { diagnostics: { responses: [entry] } })).toBe('captcha');
  });
  it('recognizes a measured shared-IP rejection without requiring a later server error', () => {
    const blocked = { host: 'api.nopecha.com', path: '/v1/status', status: 403, attempt: 1, errors: [{ message: ' Banned IP ' }] };
    const context = { diagnostics: { responses: [blocked] }, attempt: 1 };
    expect(portalHandoffReason('captcha', context)).toBe('captcha_provider_unavailable');
    expect(portalHandoffReason('portal_needs_candidate', context)).toBe('captcha_provider_unavailable');
    expect(portalHandoffReason('captcha', { ...context, finalClickAttempted: true })).toBe('captcha');
    expect(portalHandoffReason('captcha', { ...context, attempt: 2 })).toBe('captcha');
    for (const patch of [
      { host: 'jobs.example.test' }, { path: '/unrelated' }, { status: 200 },
      { errors: [{ message: 'Other access error' }] }, { errors: [] },
    ]) expect(portalHandoffReason('captcha', { diagnostics: { responses: [{ ...blocked, ...patch }] }, attempt: 1 })).toBe('captcha');
  });

  it('never converts a candidate-only action into a technical retry', () => {
    expect(portalHandoffReason('whatsapp', { diagnostics: { responses }, attempt: 1 })).toBe('whatsapp');
  });
  it('ignores a provider outage recorded by a previous portal attempt', () => {
    expect(portalHandoffReason('portal_needs_candidate', {
      diagnostics: { responses: [{ host: 'api.nopecha.com', path: '/v1/recognition/recaptcha', status: 503, attempt: 1 }] },
      attempt: 2,
    })).toBe('portal_needs_candidate');
  });
  it('tags a response with the attempt in which its request started', async () => {
    const { context, request, response } = fixture();
    const diagnostics = startPortalDiagnostics(context);
    await diagnostics.beginAttempt();
    context.emit('request', request);
    context.emit('response', response({ errors: ['provider unavailable'] }, 503));
    await diagnostics.beginAttempt();
    expect(diagnostics.data.responses[0]).toMatchObject({ attempt: 1, status: 503 });
    expect(portalHandoffReason('portal_needs_candidate', {
      diagnostics: diagnostics.data,
      attempt: diagnostics.currentAttempt(),
    })).toBe('portal_needs_candidate');
    await diagnostics.finish();
  });

  it('promotes pre-click upload and form stops to portal_rate_limited on XHR HTTP 429 responses', () => {
    const upload429 = {
      host: 'www.example-portal.ch',
      path: '/wp-content/plugins/lbwp/views/api/upload.php',
      method: 'POST',
      status: 429,
      attempt: 1,
      rateLimited: true,
      retryAfterMs: 120_000,
    };
    expect(portalXhrRateLimit('upload_failed', {
      diagnostics: { responses: [upload429] },
      attempt: 1,
      portalUrl: 'https://www.example-portal.ch/bewerbung/',
    })).toEqual(upload429);
    expect(portalHandoffReason('upload_failed', {
      diagnostics: { responses: [upload429] },
      attempt: 1,
      portalUrl: 'https://www.example-portal.ch/bewerbung/',
    })).toBe('portal_rate_limited');
    expect(portalHandoffReason('cv_upload_failed', {
      diagnostics: { responses: [upload429] },
      attempt: 1,
      portalUrl: 'https://www.example-portal.ch/bewerbung/',
    })).toBe('portal_rate_limited');
    expect(portalHandoffReason('refused', {
      diagnostics: { responses: [{ host: 'api.example-portal.ch', path: '/nonce/', method: 'POST', status: 429, attempt: 1 }] },
      attempt: 1,
      portalUrl: 'https://www.example-portal.ch/bewerbung/',
    })).toBe('portal_rate_limited');
    // Unrelated third-party analytics 429 cannot mask a form stop.
    expect(portalHandoffReason('refused', {
      diagnostics: { responses: [{ host: 'analytics.other.test', path: '/collect', method: 'POST', status: 429, attempt: 1 }] },
      attempt: 1,
      portalUrl: 'https://www.example-portal.ch/bewerbung/',
    })).toBe('refused');
    // Once final submit was clicked on this attempt, never reclassify as pre-click rate limit.
    expect(portalHandoffReason('upload_failed', {
      diagnostics: { responses: [upload429] },
      attempt: 1,
      finalClickAttempt: 1,
      portalUrl: 'https://www.example-portal.ch/bewerbung/',
    })).toBe('upload_failed');
  });
});
