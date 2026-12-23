/**
 * The click-only Offerwall gate ships in two sources: the readable inline
 * copy in index.html (SPA shell) and FC_JOBBOARD_OFFERWALL_GATE_JS, which
 * OFFERWALL_FC_SNIPPET and ADSENSE_LOADER_CONTENT carry to the static pages.
 * This file EXECUTES both against a fake Funding Choices, because identical
 * identifiers in both places prove nothing about identical behaviour.
 *
 * Contract for the Funding Choices callback: it may carry OFFERWALL, the GDPR
 * consent message, and the ad-block message together. Once OFFERWALL is typed,
 * the gate filters AD_BLOCKING independently and applies the click-only
 * Offerwall policy, leaving consent and other message types available:
 * - off the job-board sections (JOB_BOARD_SECTION_PATHNAME_RX, shared with
 *   JobBoard's rewarded surface): suppress AD_BLOCKING and the Offerwall,
 *   whatever the
 *   consent state, and mark the gate `off_board`. AdSense includes the whole
 *   site (owner decision 2026-09-26), so this is what keeps the Offerwall off
 *   entry everywhere else; it never proceeds there;
 * - on every job-board section (all cantons, the Switzerland aggregator,
 *   it/en/de/fr), decision stored on both sides (our key AND a TC string in
 *   Funding Choices' FCCDCF cookie): hold the call until
 *   `__ftOfferwallGate.release()`;
 * - on a job-board section otherwise: suppress AD_BLOCKING and the Offerwall,
 *   so the CMP shows at once (holding it kept the CMP off screen in the live
 *   probe), and mark the gate `suppressed`.
 * The first, enum-less call proceeds at once everywhere (holding it delayed
 * the display ads in the live probe). If a later call is still enum-less, it
 * fails closed because the Offerwall cannot be suppressed by type without its
 * enum value. The live enum values are strings; every behaviour also runs
 * on a numeric enum, which the gate accepts too.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  ADSENSE_LOADER_CONTENT,
  FC_ADBLOCK_BRIDGE_JS,
  FC_JOBBOARD_OFFERWALL_GATE_JS,
  OFFERWALL_FC_SNIPPET,
} from '@/build-plugins/constants';
import { ADS_CONSENT_STORAGE_KEY } from '@/services/adsConsent';
import {
  JOB_BOARD_SECTION_PATHNAME_RX,
  JOB_BOARD_SECTION_PREFIX_SOURCE,
  isJobBoardSectionPathname,
} from '../scripts/lib/jobBoardSections.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const indexHtml = readFileSync(resolve(REPO_ROOT, 'index.html'), 'utf8');

function extractIndexHtmlGate(): string {
  const m = indexHtml.match(/<script>((?:(?!<\/script>)[\s\S])*__ftOfferwallGate[\s\S]*?)<\/script>/);
  if (!m) throw new Error('index.html no longer contains the __ftOfferwallGate script');
  return m[1];
}

const COPIES: Array<[string, string]> = [
  ['index.html inline copy', extractIndexHtmlGate()],
  ['FC_JOBBOARD_OFFERWALL_GATE_JS', FC_JOBBOARD_OFFERWALL_GATE_JS],
];

type FakeMessage = { proceed: (...args: unknown[]) => void; calls: unknown[][] };
type FakeWindow = {
  location: { pathname: string };
  history: {
    pushState: (...args: unknown[]) => void;
    replaceState: (...args: unknown[]) => void;
  };
  addEventListener: (type: string, listener: (event?: unknown) => void) => void;
  dispatchEvent: (event: { type: string; detail?: unknown }) => boolean;
  localStorage: { getItem: (key: string) => string | null };
  document: { cookie: string };
  googlefc?: {
    MessageTypeEnum?: Record<string, number | string>;
    controlledMessagingFunction?: (message: FakeMessage) => void;
    __ftOfferwallBootstrapComplete?: boolean;
    __ftOfferwallGateInstalled?: boolean;
  };
  __ftFcAdBlockBridge?: boolean;
  __ftAdBlock?: { blocked?: boolean; adsAllowed?: boolean };
  __ftOfferwallGate?: { state?: string; release?: (showOfferwall?: boolean) => boolean };
};

// FCCDCF in the shape read live on the job board (25-09; ids synthetic),
// before and after the consent click: the TC slot is null until the visitor
// decides.
const FCCDCF_BEFORE_CONSENT = encodeURIComponent(
  '[null,null,null,null,null,null,[[32,"[\\"0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0\\",[1790311937,43000000]]"]]]',
);
const FCCDCF_AFTER_CONSENT = encodeURIComponent(
  '[null,null,null,["CQrGT8AQrGT8AEsACBITCyFoAP_gAEPgABCYMGoB7C7cbCFCCDJ3ILsEEABHQJAAYsAwBAIAA","1~"],null,null,[]]',
);
const cookieWith = (fccdcf: string) => `_ga=GA1.1.1; FCCDCF=${fccdcf}; FCNEC=x`;

function install(
  src: string,
  pathname: string,
  {
    consent = 'granted',
    cookie = cookieWith(FCCDCF_AFTER_CONSENT),
    preset,
  }: { consent?: string | null; cookie?: string; preset?: FakeWindow['googlefc'] } = {},
): FakeWindow {
  const store: Record<string, string> = consent ? { [ADS_CONSENT_STORAGE_KEY]: consent } : {};
  const listeners = new Map<string, Array<(event?: unknown) => void>>();
  const win = {
    location: { pathname },
    history: {
      pushState: (_state: unknown, _title: unknown, url?: unknown) => {
        if (url !== undefined && url !== null) win.location.pathname = new URL(String(url), 'https://example.test').pathname;
      },
      replaceState: (_state: unknown, _title: unknown, url?: unknown) => {
        if (url !== undefined && url !== null) win.location.pathname = new URL(String(url), 'https://example.test').pathname;
      },
    },
    addEventListener: (type: string, listener: (event?: unknown) => void) => {
      const entries = listeners.get(type) ?? [];
      entries.push(listener);
      listeners.set(type, entries);
    },
    dispatchEvent: (event: { type: string; detail?: unknown }) => {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
      return true;
    },
    localStorage: { getItem: (key: string) => store[key] ?? null },
    document: { cookie },
    googlefc: preset,
  } satisfies FakeWindow;
  // eslint-disable-next-line no-new-func
  new Function('window', src)(win);
  return win;
}

function message(): FakeMessage {
  const calls: unknown[][] = [];
  let completed = false;
  return {
    calls,
    proceed: (...args: unknown[]) => {
      if (completed) throw new Error('Funding Choices messages are one-shot');
      completed = true;
      calls.push(args);
    },
  };
}

// The string shape is the live `googlefc.MessageTypeEnum` read on the job
// board (2026-09-27); a number-only check read it as missing (#9974).
const ENUMS: Array<[string, { OFFERWALL: number | string; AD_BLOCKING: number | string }]> = [
  ['numeric enum', { OFFERWALL: 1, AD_BLOCKING: 2 }],
  ['string enum', { OFFERWALL: 'offerwall', AD_BLOCKING: 'ad_blocking' }],
];
function extractIndexHtmlBridge(): string {
  const m = indexHtml.match(/<script>(\(function\(\)\{if\(window\.__ftFcAdBlockBridge\)[\s\S]*?)<\/script>/);
  if (!m) throw new Error('index.html no longer contains the AdBlock bridge script');
  return m[1];
}
/** Each gate copy with the AdBlock bridge that ships next to it. */
const BRIDGE_FOR: Record<string, string> = {
  [COPIES[0][1]]: extractIndexHtmlBridge(),
  [COPIES[1][1]]: FC_ADBLOCK_BRIDGE_JS,
};

const CASES = COPIES.flatMap(([copy, src]) => ENUMS.map(([shape, ENUM]) => [`${copy}, ${shape}`, src, ENUM] as const));

// Every section shape the shared matcher documents: TI legacy, other cantons
// (hyphenated slugs too), the Switzerland aggregator, every locale (optional
// `/it|/en|/de|/fr` prefix), and the section root with and without its
// trailing slash.
const BOARD_PATHS = [
  '/cerca-lavoro-ticino/',
  '/cerca-lavoro-ticino',
  '/cerca-lavoro-ticino/stagista-supsi/',
  '/cerca-lavoro-ticino/tutti/page-2/',
  '/cerca-lavoro-argovia/',
  '/cerca-lavoro-san-gallo/infermiere-sg/',
  '/cerca-lavoro-svizzera/',
  '/en/find-jobs-ticino/some-job/',
  '/en/find-jobs-geneva/',
  '/en/find-jobs-switzerland/',
  '/de/jobs-im-tessin/stelle/',
  '/de/jobs-in-aargau/',
  '/de/jobs-in-der-waadt/',
  '/de/jobs-in-schweiz/',
  '/fr/trouver-emploi-tessin/',
  '/fr/trouver-emploi-vaud/emploi-x/',
  '/fr/trouver-emploi-suisse/',
  // Optional `/it/` prefix, as in jobBoardSeoPure's CANTON_LANDING_RE.
  '/it/cerca-lavoro-ticino/',
  '/it/cerca-lavoro-ticino/slug/',
];

// Pages AdSense now includes but where "Candidati" does not exist: articles,
// the generic job pages outside the sections, profession x city landings,
// employer profiles, and paths that only carry a section segment further down.
const OFF_BOARD_PATHS = [
  '/',
  '/articoli/fisco/',
  '/articoli-frontaliere/permesso-g/',
  '/lavoro/',
  '/lavoro/infermiere/',
  '/jobs-lugano-infermiere/',
  '/en/jobs-lugano-nurse/',
  '/cerca-lavoro/',
  '/blog/cerca-lavoro-ticino/',
  '/it/',
  '/es/cerca-lavoro-ticino/',
  '/en/',
  '/aziende/esempio-sa/',
];

describe('fixtures', () => {
  it('follow the shared job-board matcher', () => {
    for (const path of BOARD_PATHS) expect(isJobBoardSectionPathname(path), path).toBe(true);
    for (const path of OFF_BOARD_PATHS) expect(isJobBoardSectionPathname(path), path).toBe(false);
  });
});

describe.each(CASES)('%s', (_name, src, ENUM) => {
  it.each(OFF_BOARD_PATHS)('filters AD_BLOCKING and suppresses Offerwall off the job board (%s), even with consent stored', (path) => {
    const win = install(src, path);
    win.googlefc!.MessageTypeEnum = ENUM;
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);
    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('off_board');
    expect(win.__ftOfferwallGate?.release).toBeUndefined();
  });

  it('filters AD_BLOCKING and suppresses Offerwall off the job board without a consent decision too', () => {
    const win = install(src, '/articoli/fisco/', { consent: null, cookie: cookieWith(FCCDCF_BEFORE_CONSENT) });
    win.googlefc!.MessageTypeEnum = ENUM;
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);
    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('off_board');
  });

  it.each(['/articoli/fisco/', '/cerca-lavoro-ticino/tutti/page-2/', '/de/jobs-in-aargau/'])(
    'allows only the first enum-less call for bootstrap (%s)',
    (path) => {
      const win = install(src, path);
      const bootstrap = message();
      win.googlefc!.controlledMessagingFunction!(bootstrap);
      expect(bootstrap.calls).toEqual([[true]]);
      expect(win.googlefc!.__ftOfferwallBootstrapComplete).toBe(true);
      expect(win.__ftOfferwallGate).toBeUndefined();

      const unclassifiedOfferwall = message();
      win.googlefc!.controlledMessagingFunction!(unclassifiedOfferwall);
      expect(unclassifiedOfferwall.calls).toEqual([[false]]);
      expect(win.__ftOfferwallGate).toBeUndefined();
    },
  );

  it.each(['/articoli/fisco/', '/cerca-lavoro-ticino/tutti/page-2/'])('uses the typed gate after bootstrap (%s)', (path) => {
    const win = install(src, path);
    const bootstrap = message();
    win.googlefc!.controlledMessagingFunction!(bootstrap);
    expect(bootstrap.calls).toEqual([[true]]);

    win.googlefc!.MessageTypeEnum = ENUM;
    const typed = message();
    win.googlefc!.controlledMessagingFunction!(typed);
    if (isJobBoardSectionPathname(path)) {
      expect(typed.calls).toEqual([]);
      expect(win.__ftOfferwallGate?.state).toBe('held');
    } else {
      expect(typed.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
      expect(win.__ftOfferwallGate?.state).toBe('off_board');
    }
  });

  it('filters AD_BLOCKING when the Offerwall enum is missing on the first call', () => {
    const win = install(src, '/articoli/fisco/');
    win.googlefc!.MessageTypeEnum = { AD_BLOCKING: 2, CONSENT: 3 };
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);
    expect(m.calls).toEqual([[false, [2]]]);
    expect(win.googlefc!.__ftOfferwallBootstrapComplete).toBe(true);
    expect(win.__ftOfferwallGate).toBeUndefined();
  });

  it('filters AD_BLOCKING and suppresses Offerwall when a blocker is confirmed on the job board', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.__ftAdBlock = { blocked: true, adsAllowed: false };
    win.googlefc!.MessageTypeEnum = ENUM;
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);

    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('suppressed');
    expect(win.__ftOfferwallGate?.release).toBeUndefined();
  });

  it('releases a held callback with AD_BLOCKING and Offerwall filtered when blocker detection arrives', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.googlefc!.MessageTypeEnum = ENUM;
    const held = message();
    win.googlefc!.controlledMessagingFunction!(held);
    expect(held.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');

    win.__ftAdBlock = { blocked: true, adsAllowed: false };
    win.dispatchEvent({ type: 'frontaliere:adblock-data' });
    expect(held.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('suppressed');

    const later = message();
    win.googlefc!.controlledMessagingFunction!(later);
    expect(later.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
  });

  it('releases on the click while the blocker verdict is still unknown', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.__ftFcAdBlockBridge = true;
    win.googlefc!.MessageTypeEnum = ENUM;
    const held = message();
    win.googlefc!.controlledMessagingFunction!(held);

    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(held.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(win.__ftOfferwallGate?.state).toBe('released');

    // A verdict arriving after the release cannot complete the call twice.
    win.__ftAdBlock = { blocked: true, adsAllowed: false };
    win.dispatchEvent({ type: 'frontaliere:adblock-data' });
    expect(held.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(win.__ftOfferwallGate?.state).toBe('released');
  });

  it('keeps holding after a non-blocking verdict, until the click', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.__ftFcAdBlockBridge = true;
    win.googlefc!.MessageTypeEnum = ENUM;
    const held = message();
    win.googlefc!.controlledMessagingFunction!(held);

    win.__ftAdBlock = { blocked: false, adsAllowed: false };
    win.dispatchEvent({ type: 'frontaliere:adblock-data' });
    expect(held.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');

    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(held.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(win.__ftOfferwallGate?.state).toBe('released');
  });

  it.each([
    ['no decision anywhere', { consent: null, cookie: cookieWith(FCCDCF_BEFORE_CONSENT) }],
    ['our key, but Funding Choices has no TC string', { consent: 'granted', cookie: cookieWith(FCCDCF_BEFORE_CONSENT) }],
    ['our key, but no FCCDCF cookie at all', { consent: 'granted', cookie: '_ga=GA1.1.1' }],
    ['our key, FCCDCF undecodable', { consent: 'granted', cookie: cookieWith('%E0%A4%A') }],
    ['a TC string, but not our key', { consent: null }],
  ])('%s: lets the CMP show, filters AD_BLOCKING and suppresses Offerwall', (_case, opts) => {
    for (const path of ['/cerca-lavoro-ticino/stagista-supsi/', '/fr/trouver-emploi-vaud/emploi-x/']) {
      const win = install(src, path, opts);
      win.googlefc!.MessageTypeEnum = ENUM;
      const m = message();
      win.googlefc!.controlledMessagingFunction!(m);
      expect(m.calls, path).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
      expect(win.__ftOfferwallGate?.state, path).toBe('suppressed');
    }
  });

  it.each(['granted', 'denied'])('with consent stored on both sides (%s), release keeps other FC types available and filters AD_BLOCKING', (consent) => {
    const win = install(src, '/cerca-lavoro-ticino/stagista-supsi/', { consent });
    win.googlefc!.MessageTypeEnum = ENUM;
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);
    expect(m.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');

    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(win.__ftOfferwallGate?.state).toBe('released');
    expect(win.__ftOfferwallGate!.release!()).toBe(false);
    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
  });

  it.each(BOARD_PATHS)('holds the Offerwall call on every job-board section (%s)', (path) => {
    const win = install(src, path);
    win.googlefc!.MessageTypeEnum = ENUM;
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);
    expect(m.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');
    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
  });

  it('releases every held call, and proceeds later calls once released', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.googlefc!.MessageTypeEnum = ENUM;
    const first = message();
    const second = message();
    win.googlefc!.controlledMessagingFunction!(first);
    win.googlefc!.controlledMessagingFunction!(second);
    win.__ftOfferwallGate!.release!();
    expect(first.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(second.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);

    // The permit is single use (FU-2026-11-27-007): a later callback is held
    // until a new click, it is not allowed through on the old one.
    const late = message();
    win.googlefc!.controlledMessagingFunction!(late);
    expect(late.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');
  });

  it('spends the release permit on the click: a second Funding Choices callback is held, and a new click releases it', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.googlefc!.MessageTypeEnum = ENUM;
    const first = message();
    win.googlefc!.controlledMessagingFunction!(first);
    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(first.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(win.__ftOfferwallGate?.state).toBe('released');

    const second = message();
    win.googlefc!.controlledMessagingFunction!(second);
    expect(second.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');
    const third = message();
    win.googlefc!.controlledMessagingFunction!(third);
    expect(third.calls).toEqual([]);

    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(second.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(third.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
  });

  it('suppresses a second callback when a blocker is confirmed after the permit was spent', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.googlefc!.MessageTypeEnum = ENUM;
    win.googlefc!.controlledMessagingFunction!(message());
    win.__ftOfferwallGate!.release!();
    win.__ftAdBlock = { blocked: true, adsAllowed: false };
    const second = message();
    win.googlefc!.controlledMessagingFunction!(second);
    expect(second.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('suppressed');
  });

  it('reads the blocker result from the event payload when the global is stale', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.__ftFcAdBlockBridge = true;
    win.googlefc!.MessageTypeEnum = ENUM;
    const held = message();
    win.googlefc!.controlledMessagingFunction!(held);

    win.dispatchEvent({ type: 'frontaliere:adblock-data', detail: { blocked: true, adsAllowed: false } });
    expect(held.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('suppressed');
  });

  it('a payload without a blocker does not suppress, whatever a stale global says', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.__ftFcAdBlockBridge = true;
    win.__ftAdBlock = { blocked: true, adsAllowed: false };
    win.googlefc!.MessageTypeEnum = ENUM;
    win.__ftAdBlock = undefined;
    const held = message();
    win.googlefc!.controlledMessagingFunction!(held);
    win.dispatchEvent({ type: 'frontaliere:adblock-data', detail: { blocked: false, adsAllowed: true } });
    expect(held.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');
  });

  it('keeps working with an older bridge whose event carries no detail', () => {
    const win = install(src, '/cerca-lavoro-ticino/');
    win.__ftFcAdBlockBridge = true;
    win.googlefc!.MessageTypeEnum = ENUM;
    const held = message();
    win.googlefc!.controlledMessagingFunction!(held);
    win.__ftAdBlock = { blocked: true, adsAllowed: false };
    win.dispatchEvent({ type: 'frontaliere:adblock-data' });
    expect(held.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);

    const win2 = install(src, '/cerca-lavoro-ticino/');
    win2.__ftFcAdBlockBridge = true;
    win2.googlefc!.MessageTypeEnum = ENUM;
    win2.googlefc!.controlledMessagingFunction!(message());
    win2.__ftAdBlock = { blocked: false, adsAllowed: false };
    expect(win2.__ftOfferwallGate!.release!()).toBe(true);
  });

  it('composes a pre-existing callback without bypassing the Offerwall gate', () => {
    const existing = (delegated: FakeMessage) => delegated.proceed(true);
    const win = install(src, '/cerca-lavoro-ticino/', { preset: { controlledMessagingFunction: existing } });
    expect(win.googlefc!.controlledMessagingFunction).not.toBe(existing);
    win.googlefc!.MessageTypeEnum = ENUM;
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);
    expect(m.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');
    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
  });

  it('keeps a callback-style delegated decision pending until it arrives', async () => {
    const existing = (delegated: FakeMessage) => {
      setTimeout(() => delegated.proceed(true), 0);
    };
    const win = install(src, '/cerca-lavoro-ticino/', { preset: { controlledMessagingFunction: existing } });
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);

    expect(m.calls).toEqual([]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(m.calls).toEqual([[true]]);
  });

  it('preserves a pre-existing type-specific decision while adding the Offerwall restriction', () => {
    const existing = (delegated: FakeMessage) => delegated.proceed(false, [ENUM.AD_BLOCKING]);
    const win = install(src, '/articoli/fisco/', { preset: { controlledMessagingFunction: existing } });
    win.googlefc!.MessageTypeEnum = ENUM;
    const m = message();
    win.googlefc!.controlledMessagingFunction!(m);
    expect(m.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
  });

  it('follows pushState, replaceState, and popstate without reinstalling the callback', () => {
    const win = install(src, '/articoli/fisco/');
    const callback = win.googlefc!.controlledMessagingFunction!;
    win.googlefc!.MessageTypeEnum = ENUM;

    const initial = message();
    callback(initial);
    expect(initial.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('off_board');

    win.history.pushState({}, '', '/cerca-lavoro-ticino/');
    const pushed = message();
    callback(pushed);
    expect(pushed.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');

    win.history.replaceState({}, '', '/articoli/fisco/');
    expect(pushed.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('off_board');

    win.location.pathname = '/cerca-lavoro-ticino/';
    win.dispatchEvent({ type: 'popstate' });
    const popped = message();
    callback(popped);
    expect(popped.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');

    win.location.pathname = '/articoli/fisco/';
    win.dispatchEvent({ type: 'popstate' });
    expect(popped.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('off_board');
    expect(win.googlefc!.controlledMessagingFunction).toBe(callback);
  });

  it('waits for a fresh Offerwall callback when entering the job board', () => {
    const win = install(src, '/');
    const callback = win.googlefc!.controlledMessagingFunction!;

    const first = message();
    callback(first);
    expect(first.calls).toEqual([[true]]);

    win.googlefc!.MessageTypeEnum = ENUM;
    const offBoardOfferwall = message();
    callback(offBoardOfferwall);
    expect(offBoardOfferwall.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(win.__ftOfferwallGate?.state).toBe('off_board');

    win.history.pushState({}, '', '/it/cerca-lavoro-ticino/');
    expect(win.__ftOfferwallGate?.state).toBe('idle');
    expect(win.__ftOfferwallGate!.release).toBeUndefined();

    const destinationOfferwall = message();
    callback(destinationOfferwall);
    expect(destinationOfferwall.calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');
    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(offBoardOfferwall.calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
    expect(destinationOfferwall.calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(first.calls).toEqual([[true]]);
    expect([offBoardOfferwall]
      .flatMap((m) => m.calls)
      .filter(([proceed]) => proceed === true)).toHaveLength(0);
  });
});

/**
 * Funding Choices as it behaves live (probe 2026-12-22, DI.run in Google's
 * loader): the AdBlock detection module runs only after the typed controlled
 * messaging call has proceeded. A gate that waits for the detection result
 * before proceeding therefore waits forever.
 */
function fundingChoicesDetectingAfterProceed(
  win: FakeWindow,
  ENUM: { OFFERWALL: number | string; AD_BLOCKING: number | string },
  { blocked }: { blocked: boolean },
): { typedCall: () => unknown[][] } {
  const fc = win.googlefc as unknown as Record<string, unknown> & {
    callbackQueue?: Array<Record<string, () => void>>;
    controlledMessagingFunction: (message: FakeMessage) => void;
  };
  const calls: unknown[][] = [];
  const detect = () => {
    fc.AdBlockerStatusEnum = { EXTENSION_AD_BLOCKER: 2, NO_AD_BLOCKER: 3 };
    fc.AllowAdsStatusEnum = { ADS_ALLOWED: 1, ADS_NOT_ALLOWED: 2 };
    fc.getAdBlockerStatus = () => (blocked ? 2 : 3);
    fc.getAllowAdsStatus = () => 2;
    for (const entry of fc.callbackQueue ?? []) entry.AD_BLOCK_DATA_READY?.();
  };
  return {
    typedCall: () => {
      // The first, enum-less call does not start the detection.
      fc.controlledMessagingFunction(message());
      (fc as Record<string, unknown>).MessageTypeEnum = ENUM;
      fc.controlledMessagingFunction({
        calls,
        proceed: (...args: unknown[]) => {
          calls.push(args);
          detect();
        },
      });
      return calls;
    },
  };
}

describe.each(CASES)('Funding Choices detects blockers only after proceed: %s', (_name, src, ENUM) => {
  function load() {
    const win = install(src, '/cerca-lavoro-ticino/');
    // eslint-disable-next-line no-new-func
    new Function('window', BRIDGE_FOR[src])(win);
    expect(win.__ftFcAdBlockBridge).toBeTruthy();
    return win;
  }

  it.each([false, true])('the click releases the held call, and the blocker verdict (blocked: %s) arrives after it', (blocked) => {
    const win = load();
    const calls = fundingChoicesDetectingAfterProceed(win, ENUM, { blocked }).typedCall();
    expect(calls).toEqual([]);
    expect(win.__ftAdBlock).toBeUndefined();

    expect(win.__ftOfferwallGate!.release!()).toBe(true);
    expect(calls).toEqual([[false, [ENUM.AD_BLOCKING]]]);
    expect(win.__ftAdBlock?.blocked).toBe(blocked);
  });

  it('never proceeds the Offerwall without the click', () => {
    const win = load();
    const calls = fundingChoicesDetectingAfterProceed(win, ENUM, { blocked: false }).typedCall();
    // Route changes, a repeated bridge verdict and time do not release it.
    win.history.replaceState({}, '', '/cerca-lavoro-ticino/altro-annuncio/');
    win.dispatchEvent({ type: 'popstate' });
    win.dispatchEvent({ type: 'frontaliere:adblock-data', detail: { blocked: false, adsAllowed: true } });
    expect(calls).toEqual([]);
    expect(win.__ftOfferwallGate?.state).toBe('held');

    // Leaving the board completes the call with the Offerwall filtered out.
    win.history.pushState({}, '', '/articoli/fisco/');
    expect(calls).toEqual([[false, [ENUM.AD_BLOCKING, ENUM.OFFERWALL]]]);
  });
});

/** The path regex literal a gate copy tests `pathname` against. */
function gatePathRegex(src: string): RegExp {
  const m = src.match(/function\s+isJobBoardPath\s*\(\)\s*\{[\s\S]*?return\s*\/((?:\\.|[^/\\\n])+)\/\.test\(p\)/);
  if (!m) throw new Error('gate copy no longer tests the pathname with a regex literal');
  return new RegExp(m[1]);
}

describe('job-board path drift', () => {
  it.each(COPIES)('%s uses the shared job-board section matcher', (_name, src) => {
    expect(gatePathRegex(src).source).toBe(JOB_BOARD_SECTION_PATHNAME_RX.source);
    expect(gatePathRegex(src).source).toContain(`(?:${JOB_BOARD_SECTION_PREFIX_SOURCE})-`);
  });

  it('every carrier embeds the same path regex', () => {
    const literal = `/${JOB_BOARD_SECTION_PATHNAME_RX.source}/`;
    expect(FC_JOBBOARD_OFFERWALL_GATE_JS).toContain(literal);
    expect(OFFERWALL_FC_SNIPPET).toContain(literal);
    expect(ADSENSE_LOADER_CONTENT).toContain(literal);
  });
});

describe('gate carriers', () => {
  it('the shared loader installs the gate before it can load Funding Choices', () => {
    const gateAt = ADSENSE_LOADER_CONTENT.indexOf(FC_JOBBOARD_OFFERWALL_GATE_JS);
    expect(gateAt).toBeGreaterThan(-1);
    expect(gateAt).toBeLessThan(ADSENSE_LOADER_CONTENT.indexOf('function ensureFc()'));
    // Before the bot and no-ads early returns: whatever else loads Funding
    // Choices on the page finds the gate installed.
    expect(gateAt).toBeLessThan(ADSENSE_LOADER_CONTENT.indexOf('reader_noads_active'));
  });

  it('the static snippet installs the gate before its Funding Choices loader', () => {
    const gateAt = OFFERWALL_FC_SNIPPET.indexOf(FC_JOBBOARD_OFFERWALL_GATE_JS);
    expect(gateAt).toBeGreaterThan(-1);
    expect(gateAt).toBeLessThan(OFFERWALL_FC_SNIPPET.indexOf('function loadFc()'));
  });

  it('index.html installs the gate before its Funding Choices loader', () => {
    expect(indexHtml.indexOf('__ftOfferwallGate')).toBeLessThan(indexHtml.indexOf('function loadFc()'));
  });

  it('index.html reads the same consent key the bridge writes', () => {
    expect(extractIndexHtmlGate()).toContain(`'${ADS_CONSENT_STORAGE_KEY}'`);
  });
});
