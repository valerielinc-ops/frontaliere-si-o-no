/**
 * Crawler anti-bot escalation (owner decision 2026-11-09). With
 * STEALTH_BROWSER_CRAWLER on, a page the vanilla Chromium could not get
 * (403/429/522 or a challenge title) is fetched once more in CloakBrowser on
 * the shared key, past the Cloudflare challenge. The seat goes back after each
 * page (the assisted application has it first). With the flag off, or the
 * seat not ours, the original
 * AntiBotBlockError surfaces exactly as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AntiBotBlockError,
  closeAll,
  fetchWithRateLimit,
} from '../scripts/lib/ats-clients/playwright-runtime.mjs';

const KEY = 'cb_0123456789abcdef0123456789abcdef';
const ON = { STEALTH_BROWSER_CRAWLER: '1', CLOAKBROWSER_LICENSE_KEY_ASSISTED: KEY };
const SESSION_LIMIT = 'CloakBrowser Pro: session limit reached for your plan.';

const DIRECT_CRAWLER_BROWSER_FILES = [
  'scripts/update-alten-jobs.mjs',
  'scripts/update-bosch-jobs.mjs',
  'scripts/update-cambiavalute-jobs.mjs',
  'scripts/update-colin-cie-jobs.mjs',
  'scripts/update-csc-costruzioni-jobs.mjs',
  'scripts/update-delvitech-jobs.mjs',
  'scripts/update-denner-jobs.mjs',
  'scripts/update-giorgio-armani-jobs.mjs',
  'scripts/update-goline-jobs.mjs',
  'scripts/update-grace-jobs.mjs',
  'scripts/update-migros-jobs.mjs',
  'scripts/update-usi-jobs.mjs',
  'scripts/lib/albergo-gardenia-job-parser.mjs',
  'scripts/lib/clinica-holistica-engiadina-job-parser.mjs',
  'scripts/lib/jobup-ch-feed-common.mjs',
  'scripts/lib/migrolino-job-parser.mjs',
  'scripts/lib/pastahr-widget-client.mjs',
  'scripts/lib/prospector/spec-crawler.mjs',
  'scripts/lib/ticino-comuni-crawler.mjs',
];

// Gradini voluti che aprono Chromium semplice: l'unico `launchChromium(` ammesso, nel solo ramo del gradino indicato.
// Il resto del file deve comunque passare da `launchStealthOrChromium` (alten: gradino `browser-primary`).
const DELIBERATE_PLAIN_CHROMIUM_TIER: Record<string, RegExp> = {
  'scripts/update-alten-jobs.mjs': /if \(tier === 'chromium-plain'\) \{\s*return launchChromium\(/g,
};

beforeEach(() => {
  process.env.JOBS_CRAWLER_RETRY_BASE_MS = '0';
});
afterEach(() => {
  delete process.env.JOBS_CRAWLER_RETRY_BASE_MS;
  vi.restoreAllMocks();
});

function blockedPage() {
  return {
    goto: vi.fn(async () => ({ status: () => 403 })),
    title: vi.fn(async () => 'Just a moment...'),
    close: vi.fn(async () => {}),
  };
}

function stealthPage(states: Array<{ title: string; cfInterstitial?: boolean }>, status = 403) {
  let i = 0;
  let title = states[0].title;
  return {
    goto: vi.fn(async () => ({ status: () => status })),
    title: vi.fn(async () => title),
    close: vi.fn(async () => {}),
    frames: () => [],
    evaluate: vi.fn(async () => {
      const state = states[Math.min(i++, states.length - 1)];
      title = state.title;
      return { title: state.title, cfInterstitial: Boolean(state.cfInterstitial), turnstileToken: false, turnstileWidget: false };
    }),
    waitForTimeout: vi.fn(async () => {}),
    waitForLoadState: vi.fn(async () => {}),
  };
}

function setup({ vanillaPages, stealthPages, launch }: {
  vanillaPages: unknown[];
  stealthPages: unknown[];
  launch?: () => Promise<unknown>;
}) {
  const vanillaBrowser = { close: vi.fn(async () => {}) };
  let v = 0;
  const context = { browser: () => vanillaBrowser, newPage: vi.fn(async () => vanillaPages[v++]) };
  let s = 0;
  const stealthContext = { newPage: vi.fn(async () => stealthPages[s++]), setDefaultNavigationTimeout: vi.fn() };
  const cloakBrowser = { close: vi.fn(async () => {}), isConnected: () => true, newContext: vi.fn(async () => stealthContext) };
  const cloak = { launch: vi.fn(launch || (async () => cloakBrowser)), licenseDenial: vi.fn(() => null) };
  const stealthDeps = {
    cloak,
    denialWaitMs: 0,
    assistedState: vi.fn(async () => 'idle'),
    watchIntervalMs: 3_600_000,
    launchChromium: vi.fn(async () => ({ close: vi.fn(async () => {}) })),
  };
  return { vanillaBrowser, context, stealthContext, cloakBrowser, cloak, stealthDeps };
}

describe('fetchWithRateLimit stealth escalation', () => {
  it('keeps failing fast when the flag is off', async () => {
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [] });
    await expect(fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', { minDelayMs: 0, env: {}, stealthDeps: t.stealthDeps }))
      .rejects.toBeInstanceOf(AntiBotBlockError);
    expect(t.cloak.launch).not.toHaveBeenCalled();
  });

  it('re-fetches a blocked page in CloakBrowser, past the interstitial, and keeps going there while a page is open', async () => {
    const first = stealthPage([{ title: 'Just a moment...', cfInterstitial: true }, { title: 'Jobs at Acme' }]);
    const second = stealthPage([{ title: 'Job 42 at Acme' }], 200);
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [first, second] });
    const options = {
      minDelayMs: 0,
      env: ON,
      stealthDeps: t.stealthDeps,
      challengeTimeoutMs: 2_000,
      navigationTimeoutMs: 1_000,
    };

    expect(await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', options)).toBe(first);
    expect(t.cloak.launch).toHaveBeenCalledWith(expect.objectContaining({ licenseKey: KEY, headless: true, locale: 'it-CH' }));
    // No CDP overrides on the stealth context: CloakBrowser's own fingerprint.
    expect(t.cloakBrowser.newContext).toHaveBeenCalledWith();
    expect(t.stealthContext.setDefaultNavigationTimeout).toHaveBeenCalledWith(1_000);

    expect(await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs/42', options)).toBe(second);
    expect(t.context.newPage).toHaveBeenCalledTimes(1); // the second fetch skipped the vanilla browser
    expect(t.cloak.launch).toHaveBeenCalledTimes(1); // the first page is still open: same seat

    await closeAll(t.vanillaBrowser as never);
    expect(t.cloakBrowser.close).toHaveBeenCalled(); // frees the key's seat
    expect(t.vanillaBrowser.close).toHaveBeenCalled();
  });

  it('surfaces the original block when the seat is already in use', async () => {
    const t = setup({
      vanillaPages: [blockedPage()],
      stealthPages: [],
      launch: async () => { throw new Error(SESSION_LIMIT); },
    });
    const error = await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AntiBotBlockError);
    expect((error as Error).message).toMatch(/status=403/);
    expect(t.stealthDeps.launchChromium).toHaveBeenCalledTimes(1); // the fallback opened…
  });

  it('says the block held also with CloakBrowser when the refusal is not a challenge', async () => {
    const hard = stealthPage([{ title: 'Forbidden' }], 403);
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [hard] });
    const error = await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps, challengeTimeoutMs: 50 })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AntiBotBlockError);
    expect((error as { stealthTried?: boolean }).stealthTried).toBe(true);
    expect(hard.close).toHaveBeenCalled();
  });
});

describe('fetchWithRateLimit stealth escalation — review #17750', () => {
  it('retries a transient CloakBrowser navigation failure, then returns the page', async () => {
    const failing = stealthPage([{ title: 'Jobs at Acme' }]);
    failing.goto.mockImplementation(async () => { throw new Error('page.goto: Timeout 60000ms exceeded.'); });
    const succeeding = stealthPage([{ title: 'Jobs at Acme' }], 200);
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [failing, succeeding] });
    const page = await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps });
    expect(page).toBe(succeeding);
    expect(failing.close).toHaveBeenCalled();
  });

  it('closes a launched CloakBrowser whose context cannot open, freeing the seat for the next escalation', async () => {
    const t = setup({ vanillaPages: [blockedPage(), blockedPage()], stealthPages: [] });
    t.cloakBrowser.newContext.mockRejectedValueOnce(new Error('context failed'));
    await expect(fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps }))
      .rejects.toBeInstanceOf(AntiBotBlockError);
    expect(t.cloakBrowser.close).toHaveBeenCalledTimes(1);
    await closeAll(t.vanillaBrowser as never);
    expect(t.vanillaBrowser.close).toHaveBeenCalled();
  });
});

describe('fetchWithRateLimit stealth escalation — one shared seat', () => {
  function closablePage(states: Array<{ title: string; cfInterstitial?: boolean }>, status = 200) {
    const page = stealthPage(states, status) as ReturnType<typeof stealthPage> & { once: (event: string, fn: () => void) => void; fireClose: () => void };
    let onClose: () => void = () => {};
    page.once = (_event, fn) => { onClose = fn; };
    page.fireClose = () => onClose();
    return page;
  }

  it('gives the seat back when the page closes and asks again for the next one', async () => {
    const first = closablePage([{ title: 'Jobs at Acme' }], 200);
    const second = closablePage([{ title: 'Job 42 at Acme' }], 200);
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [first, second] });
    const options = { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps, challengeTimeoutMs: 2_000 };

    expect(await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', options)).toBe(first);
    expect(t.stealthDeps.assistedState).toHaveBeenCalledTimes(1);
    expect(t.cloakBrowser.close).not.toHaveBeenCalled();

    first.fireClose();
    await vi.waitFor(() => expect(t.cloakBrowser.close).toHaveBeenCalledTimes(1));

    // Escalated context: the next page goes to CloakBrowser again, after a new look at the assisted runs.
    expect(await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs/42', options)).toBe(second);
    expect(t.cloak.launch).toHaveBeenCalledTimes(2);
    expect(t.stealthDeps.assistedState).toHaveBeenCalledTimes(2);
    expect(t.context.newPage).toHaveBeenCalledTimes(1);
  });

  it('keeps the seat while another page is still open', async () => {
    const first = closablePage([{ title: 'Jobs at Acme' }], 200);
    const second = closablePage([{ title: 'Job 42 at Acme' }], 200);
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [first, second] });
    const options = { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps, challengeTimeoutMs: 2_000 };
    await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', options);
    await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs/42', options);
    first.fireClose();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(t.cloakBrowser.close).not.toHaveBeenCalled();
    second.fireClose();
    await vi.waitFor(() => expect(t.cloakBrowser.close).toHaveBeenCalledTimes(1));
  });

  it('frees the seat at once when the escalated page is refused', async () => {
    const hard = stealthPage([{ title: 'Forbidden' }], 403);
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [hard] });
    await expect(fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps, challengeTimeoutMs: 50 }))
      .rejects.toBeInstanceOf(AntiBotBlockError);
    expect(t.cloakBrowser.close).toHaveBeenCalledTimes(1);
  });

  it.each(['active', 'unknown'])('does not take the seat while the assisted state is %s: the original block surfaces', async (state) => {
    const t = setup({ vanillaPages: [blockedPage()], stealthPages: [] });
    t.stealthDeps.assistedState.mockResolvedValue(state);
    const error = await fetchWithRateLimit(t.context as never, 'https://acme.test/jobs', { minDelayMs: 0, env: ON, stealthDeps: t.stealthDeps })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AntiBotBlockError);
    expect((error as Error).message).toMatch(/status=403/);
    expect(t.cloak.launch).not.toHaveBeenCalled();
  });
});

describe('createBrowser user agent', () => {
  it('declares the bot unless the stealth escalation is on', async () => {
    vi.resetModules();
    vi.doMock('../scripts/lib/ensure-chromium.mjs', async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      launchChromium: vi.fn(async () => ({ version: () => '156.0.8078.47' })),
    }));
    const runtime = await import('../scripts/lib/ats-clients/playwright-runtime.mjs');
    const declared = await runtime.createBrowser({ env: {} });
    expect(declared._frontaliereDefaultUserAgent).toMatch(/^FrontaliereTicino-Bot\//);
    const disguised = await runtime.createBrowser({ env: ON });
    expect(disguised._frontaliereDefaultUserAgent).toMatch(/Chrome\/156\.0\.0\.0 Safari\/537\.36$/);
    expect(disguised._frontaliereDefaultUserAgent).not.toMatch(/bot|headless/i);
    vi.doUnmock('../scripts/lib/ensure-chromium.mjs');
  });
});

describe('direct crawler launch coverage', () => {
  it('routes every direct crawler browser through the CloakBrowser-aware entrypoint', () => {
    for (const relativePath of DIRECT_CRAWLER_BROWSER_FILES) {
      const raw = readFileSync(resolve(process.cwd(), relativePath), 'utf8');
      const allowed = DELIBERATE_PLAIN_CHROMIUM_TIER[relativePath];
      if (allowed) expect(raw.match(allowed)?.length, `${relativePath}: un solo gradino chromium-plain`).toBe(1);
      const source = allowed ? raw.replace(allowed, 'if (tier === "chromium-plain") { return PLAIN_TIER(') : raw;
      expect(source, relativePath).not.toMatch(/\blaunchChromium\s*\(/);
      expect(source, relativePath).toMatch(/\blaunchStealthOrChromium\s*\(/);
      expect(source, relativePath).toMatch(/purpose:\s*['"]crawler['"]/);
    }
  });

  it('keeps the shared browser discovery fallback on the escalation runtime', () => {
    const source = readFileSync(resolve(process.cwd(), 'scripts/lib/shared-jobs-crawler.mjs'), 'utf8');
    expect(source).not.toMatch(/\blaunchChromium\s*\(/);
    expect(source).toMatch(/fetchWithRateLimit\(context/);
    expect(source).toMatch(/closeAll\(browser\)/);
  });
});
