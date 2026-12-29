import { test, expect, type Page } from 'playwright/test';
import { resolveActiveJobDetailPath } from './lib/live-jobs';

const LIVE_BASE_URL = (process.env.LIVE_BASE_URL || 'https://frontaliereticino.ch').replace(/\/+$/, '');
const SYNTHETIC_CODE = 'synthetic-linkedin-code-for-live-test';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function blockRealProvidersAndTelemetry(page: Page): Promise<string[]> {
  const telemetryPayloads: string[] = [];
  // The consent dialog is blocked too: in a fresh profile it covers the page and
  // receives the tap meant for the recovery buttons. Someone returning from
  // LinkedIn has already answered it on the page they left.
  await page.route(
    /(?:linkedin\.com|google-analytics\.com|googletagmanager\.com|posthog|t\.frontaliereticino\.ch|clarity\.ms|identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|fundingchoicesmessages\.google\.com)/i,
    async (route) => {
      const request = route.request();
      if (/(?:google-analytics\.com|googletagmanager\.com|posthog|t\.frontaliereticino\.ch|clarity\.ms)/i.test(request.url())) {
        const headers = await request.allHeaders();
        telemetryPayloads.push(`${request.url()} ${request.postData() || ''} ${headers.referer || ''}`);
      }
      await route.abort();
    },
  );
  return telemetryPayloads;
}

function callbackUrl(jobPath: string): string {
  const state = encodeURIComponent(jobPath);
  return `${LIVE_BASE_URL}/auth/linkedin/callback/?code=${SYNTHETIC_CODE}&state=${state}`;
}

function cancelledCallbackUrl(jobPath: string): string {
  const state = encodeURIComponent(jobPath);
  return `${LIVE_BASE_URL}/auth/linkedin/callback/?error=access_denied&state=${state}`;
}

test.describe('live LinkedIn callback recovery (all providers mocked)', () => {
  test('cleans the URL before exchange and does not replay the code after a reload', async ({ page }) => {
    test.setTimeout(120_000);
    const jobPath = await resolveActiveJobDetailPath(page);
    const firstExchangeStarted = deferred();
    const releaseFirstExchange = deferred();
    let exchangeCalls = 0;

    const telemetryPayloads = await blockRealProvidersAndTelemetry(page);
    await page.route('**/linkedinAuthCallback', async (route) => {
      exchangeCalls += 1;
      if (exchangeCalls === 1) {
        firstExchangeStarted.resolve();
        await releaseFirstExchange.promise;
        try {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ customToken: null }),
          });
        } catch {
          // The first document is expected to be gone after the simulated reload.
        }
        return;
      }
      try {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'simulated duplicate exchange' }),
        });
      } catch {
        // A later navigation may cancel the mocked response.
      }
    });

    try {
      await page.goto(callbackUrl(jobPath), { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await firstExchangeStarted.promise;

      const inFlightUrl = new URL(page.url());
      expect(inFlightUrl.pathname).toBe(jobPath);
      expect(inFlightUrl.searchParams.has('code')).toBe(false);

      // Models Safari's document recovery while the one-use exchange is still
      // pending. The second mocked exchange returns 500 if the code is replayed.
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(3_000);

      expect(exchangeCalls).toBe(1);
      expect(new URL(page.url()).pathname).toBe(jobPath);
      expect(new URL(page.url()).searchParams.has('code')).toBe(false);
      expect(telemetryPayloads.join('\n')).not.toContain(SYNTHETIC_CODE);
    } finally {
      releaseFirstExchange.resolve();
    }
  });

  test('shows a useful error and returns to the originating job ad', async ({ page }) => {
    test.setTimeout(120_000);
    const jobPath = await resolveActiveJobDetailPath(page);
    let exchangeCalls = 0;

    const telemetryPayloads = await blockRealProvidersAndTelemetry(page);
    await page.route('**/linkedinAuthCallback', async (route) => {
      exchangeCalls += 1;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'simulated exchange failure' }),
      });
    });

    await page.goto(callbackUrl(jobPath), { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const alert = page.getByRole('alert');
    await expect(alert.getByText('Non siamo riusciti a completare l’accesso con LinkedIn.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Riprova con LinkedIn' })).toBeVisible();
    await expect(page.getByText('Lì puoi entrare anche con Google o con la tua email.')).toBeVisible();
    expect(exchangeCalls).toBe(1);
    expect(telemetryPayloads.join('\n')).not.toContain(SYNTHETIC_CODE);

    const returnButton = page.getByRole('button', { name: 'Torna all’annuncio' });
    await expect(returnButton).toBeVisible();
    const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await returnButton.click();
    await navigation;
    expect(new URL(page.url()).pathname).toBe(jobPath);
  });

  test('returns to the originating job ad when LinkedIn authorization is cancelled', async ({ page }) => {
    test.setTimeout(120_000);
    const telemetryPayloads = await blockRealProvidersAndTelemetry(page);
    const jobPath = await resolveActiveJobDetailPath(page);
    let exchangeCalls = 0;

    await page.route('**/linkedinAuthCallback', async (route) => {
      exchangeCalls += 1;
      await route.fulfill({ status: 500, body: 'unexpected exchange after cancellation' });
    });

    await page.goto(cancelledCallbackUrl(jobPath), { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForURL((url) => url.pathname === jobPath, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    expect(exchangeCalls).toBe(0);
    expect(new URL(page.url()).pathname).toBe(jobPath);
    expect(new URL(page.url()).searchParams.has('code')).toBe(false);
    expect(telemetryPayloads.join('\n')).not.toContain(SYNTHETIC_CODE);
  });
});
