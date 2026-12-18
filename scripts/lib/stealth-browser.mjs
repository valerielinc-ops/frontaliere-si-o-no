/**
 * stealth-browser.mjs — per-purpose CloakBrowser support. The crawler and the
 * assisted application runner may opt in with separate Remote Config flags;
 * both use ONE shared CloakBrowser license key. CAPTCHA and anti-bot
 * challenges are still handed to Valerie; CloakBrowser is a browser transport,
 * not a challenge solver.
 *
 *   purpose    flag (RC → env)           key (RC → env, shared)
 *   crawler    STEALTH_BROWSER_CRAWLER   CLOAKBROWSER_LICENSE_KEY_ASSISTED
 *   assisted   STEALTH_BROWSER_ASSISTED  CLOAKBROWSER_LICENSE_KEY_ASSISTED
 *
 * The key holds ONE concurrent session, so the seat has one turn order, with
 * the assisted application (a paid service) first (owner decision 2026-12-05;
 * the separate crawler key was refused as invalid and is no longer read):
 *
 *   - the crawler takes the seat only while no assisted run is queued or
 *     running (scripts/lib/cloakbrowser-seat.mjs), asks again at every launch
 *     (the escalation in playwright-runtime.mjs releases the seat after each
 *     page) and gives the seat back, by closing its CloakBrowser, as soon as
 *     an assisted run appears;
 *   - the assisted runner retries a seat the vendor reports as taken for a few
 *     seconds, then falls back to Chromium: it never waits long for a crawler
 *     and never fails because of one.
 *
 * The flag's safe local default is off ('0'): without Remote Config nothing
 * changes. Activation is per run: the workflow's `node scripts/load-rc-env.mjs`
 * step reads the template once, before the script starts.
 *
 * When the key's only seat is taken (another run holds it, or a crashed one
 * has not released it yet — up to 4 min on a free key), when the key is
 * refused, when the crawler must leave the seat to an assisted run, or when
 * the binary cannot start, the launch falls back to the current Chromium
 * (launchChromium) instead of failing: the run goes on as it did before this
 * file existed.
 */
import { ensureChromiumInstalled, launchChromium, __test as chromiumTest } from './ensure-chromium.mjs';
import { assistedPriorityState, watchAssistedPriority } from './cloakbrowser-seat.mjs';

// The one license key, shared by every purpose. Its name stays the assisted
// one: that is the Remote Config parameter the owner kept.
export const STEALTH_LICENSE_KEY_ENV = 'CLOAKBROWSER_LICENSE_KEY_ASSISTED';

export const STEALTH_PURPOSES = Object.freeze({
  crawler: Object.freeze({ flag: 'STEALTH_BROWSER_CRAWLER' }),
  assisted: Object.freeze({ flag: 'STEALTH_BROWSER_ASSISTED' }),
});

// Optional upstream proxy for the stealth browser only (http://, socks5://).
export const STEALTH_PROXY_ENV = 'STEALTH_BROWSER_PROXY';

// A seat over the cap is refused AFTER the CDP handshake: the binary records
// the denial and exits about a second later. Waiting this long before handing
// the browser out turns that late refusal into a fallback, not a dead page.
const DENIAL_WAIT_MS = 2_500;
const DENIAL_POLL_MS = 250;

// The assisted application's patience for a seat a crawler still holds:
// 2 retries 2 s apart, each costing up to DENIAL_WAIT_MS, so ~12 s in all.
const ASSISTED_SEAT_RETRIES = 2;
const ASSISTED_SEAT_RETRY_MS = 2_000;

const ENGINE = Symbol.for('frontaliere.stealthBrowser.engine');

/** Whether `purpose` should use CloakBrowser in this run, and with which key. */
export function stealthConfig(purpose, env = process.env) {
  const spec = STEALTH_PURPOSES[purpose];
  if (!spec) throw new Error(`stealth-browser: unknown purpose "${purpose}"`);
  const flagOn = String(env[spec.flag] ?? '0').trim() === '1';
  const licenseKey = String(env[STEALTH_LICENSE_KEY_ENV] ?? '').trim();
  const reason = !flagOn ? 'disabled' : !/^cb_\w+$/.test(licenseKey) ? 'no_license_key' : null;
  return { enabled: reason === null, reason, licenseKey, proxy: String(env[STEALTH_PROXY_ENV] ?? '').trim() };
}

/** Why a CloakBrowser launch did not give a usable browser (never the key). */
export function classifyStealthFailure(error) {
  const text = String(error?.message || error || '');
  if (/session limit reached/i.test(text)) return 'session_in_use';
  if (/invalid, expired, or missing|invalid or expired|no cloakbrowser license key/i.test(text)) return 'license_invalid';
  if (/couldn't verify your license|could not be validated|server unreachable/i.test(text)) return 'license_unreachable';
  if (/Cannot find (?:module|package) ['"]?cloakbrowser|ERR_MODULE_NOT_FOUND.*cloakbrowser/i.test(text)) return 'not_installed';
  if (chromiumTest.isMissingBrowserError(error)) return 'missing_system_libs';
  return 'launch_error';
}

/** A desktop Chrome user agent used only by the separately scoped crawler. */
export function chromeUserAgent(version, platform = process.platform) {
  const system = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  const major = /^\d+/.exec(String(version || ''))?.[0] || '140';
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** 'cloakbrowser' or 'chromium', and why Chromium when it is the fallback. */
export function browserEngine(browser) {
  return browser?.[ENGINE] || { engine: 'chromium', reason: 'unmarked' };
}

export const isStealthBrowser = (browser) => browserEngine(browser).engine === 'cloakbrowser';

function mark(browser, engine, reason = null) {
  if (browser && typeof browser === 'object') {
    Object.defineProperty(browser, ENGINE, { value: Object.freeze({ engine, reason }), configurable: true });
  }
  return browser;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function lateDenial(cloak, browser, waitMs) {
  if (typeof cloak.licenseDenial !== 'function') return null;
  for (let waited = 0; ; waited += DENIAL_POLL_MS) {
    const denial = cloak.licenseDenial(browser);
    if (denial) return denial;
    if (browser?.isConnected && !browser.isConnected()) return new Error('cloakbrowser disconnected right after launch');
    if (waited >= waitMs) return null;
    await sleep(DENIAL_POLL_MS);
  }
}

/**
 * Launch CloakBrowser for `purpose` when its flag and key allow it, otherwise
 * (or when it cannot start) the usual Chromium. Always resolves to a
 * Playwright Browser; `browserEngine(browser)` says which one it is.
 *
 * Under CloakBrowser, locale and timezone are binary flags: callers must NOT
 * set userAgent, locale or timezoneId on the context (CDP emulation is itself
 * a tell), and should pass viewport: null so the page follows the window.
 *
 * @param {object} options
 * @param {'crawler'|'assisted'} options.purpose
 * @param {boolean} [options.headless=true]
 * @param {string} [options.locale] e.g. 'de-CH'
 * @param {string} [options.timezone='Europe/Zurich']
 * @param {string[]} [options.args] extra Chromium args for CloakBrowser
 * @param {boolean} [options.humanize=false] CloakBrowser's human-like input layer
 * @param {object} [options.fallbackOptions] launchChromium options (default { headless })
 * @param {object} [options.env=process.env]
 * @param {(line: string) => void} [options.log]
 * @param {object} [options.deps] tests: { cloak, launchChromium, ensureChromiumInstalled, denialWaitMs, assistedState, watchIntervalMs, seatRetries, seatRetryMs }
 */
export async function launchStealthOrChromium({
  purpose,
  headless = true,
  locale,
  timezone = 'Europe/Zurich',
  args = [],
  humanize = false,
  fallbackOptions,
  env = process.env,
  log = (line) => process.stderr.write(`${line}\n`),
  deps = {},
} = {}) {
  const config = stealthConfig(purpose, env);
  const fallback = async (reason) => {
    const browser = await (deps.launchChromium || launchChromium)(fallbackOptions ?? { headless });
    return mark(browser, 'chromium', reason);
  };
  if (!config.enabled) return fallback(config.reason);

  // The seat is the assisted application's first: the crawler asks before it
  // takes it, and only an affirmative "no assisted run" lets it through.
  const readAssistedState = () => (deps.assistedState || assistedPriorityState)({ env, log });
  if (purpose === 'crawler') {
    const state = await readAssistedState();
    if (state !== 'idle') {
      const why = state === 'active' ? 'assisted_priority' : 'seat_signal_unavailable';
      log(`[stealth-browser] crawler: ${why} → Chromium`);
      return fallback(why);
    }
  }

  let cloak;
  try {
    cloak = deps.cloak || (await import('cloakbrowser'));
  } catch (error) {
    log(`[stealth-browser] ${purpose}: CloakBrowser not installed (${classifyStealthFailure(error)}) → Chromium`);
    return fallback('not_installed');
  }

  const launchOptions = {
    licenseKey: config.licenseKey,
    headless,
    timezone,
    ...(locale ? { locale } : {}),
    ...(args.length ? { args } : {}),
    ...(humanize ? { humanize: true } : {}),
    ...(config.proxy ? { proxy: config.proxy } : {}),
  };
  const attempt = async () => {
    // Il primo `launch` in un container senza cache scarica il Chromium di CloakBrowser (214 MB): misurato 85 s, 777 s e
    // 2417 s per lo stesso file in tre ondate. Il tempo del launch lo rende visibile nel log del membro.
    const launchStartedAt = Date.now();
    const browser = await cloak.launch(launchOptions);
    log(`[step-timing] ${JSON.stringify({ step: 'cloakbrowser-launch', purpose, at: new Date().toISOString(), launchMs: Date.now() - launchStartedAt })}`);
    const denial = await lateDenial(cloak, browser, deps.denialWaitMs ?? DENIAL_WAIT_MS);
    if (denial) {
      await browser.close().catch(() => {});
      throw denial;
    }
    return browser;
  };
  const opened = (browser, note = '') => {
    log(`[stealth-browser] ${purpose}: CloakBrowser${note}`);
    if (purpose === 'crawler') {
      watchAssistedPriority(browser, {
        env,
        log,
        readState: readAssistedState,
        intervalMs: deps.watchIntervalMs,
      });
    }
    return mark(browser, 'cloakbrowser');
  };

  let reason;
  try {
    return opened(await attempt());
  } catch (error) {
    reason = classifyStealthFailure(error);
    // The assisted application never waits long for a crawler that holds the
    // seat: a few short retries (the crawler leaves as soon as it sees the
    // assisted run), then Chromium as always.
    if (purpose === 'assisted') {
      const retries = deps.seatRetries ?? ASSISTED_SEAT_RETRIES;
      const spacing = deps.seatRetryMs ?? ASSISTED_SEAT_RETRY_MS;
      for (let n = 0; n < retries && reason === 'session_in_use'; n += 1) {
        await sleep(spacing);
        try {
          return opened(await attempt(), ' (seat freed)');
        } catch (retryError) {
          reason = classifyStealthFailure(retryError);
        }
      }
    }
    // A fresh runner may lack Chromium's system libraries: the same install
    // that heals launchChromium heals CloakBrowser, then one more try.
    if (reason === 'missing_system_libs') {
      try {
        await (deps.ensureChromiumInstalled || ensureChromiumInstalled)();
        return opened(await attempt(), ' (after installing system libraries)');
      } catch (retryError) {
        reason = classifyStealthFailure(retryError);
      }
    }
  }
  log(`[stealth-browser] ${purpose}: CloakBrowser unavailable (${reason}) → Chromium`);
  return fallback(reason);
}
