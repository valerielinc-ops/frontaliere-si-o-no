// @vitest-environment jsdom
/**
 * Kill switch of the article layout experiment (#23006), end to end: the real
 * Remote Config client writes the decision, the real inline bootstrap reads it
 * in the next document. Each `openArticle()` is one full page load.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
 ARTICLE_DETAIL_LAYOUT_ENABLED as FLAG,
 ARTICLE_LAYOUT_ARM_KEY as ARM_KEY,
 ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER as STAMP,
 ARTICLE_LAYOUT_LEGACY_CACHE_KEY as V1_KEY,
 ARTICLE_LAYOUT_PREVIEW_CACHE_KEY as CACHE_KEY,
 renderArticleLayoutPreviewBootstrap,
 resolveArticleLayoutExposure,
} from '../packages/articles/engine/shared/articleLayoutExperiment';

// The real consent service: the bootstrap reads the blob it writes.
vi.unmock('@/services/consentService');

const TTL_MS = 300_000;
const V1_DECISION = () => JSON.stringify({ enabled: true, fetchedAt: Date.now(), expiresAt: Date.now() + TTL_MS });
const consent = () => import('../services/consentService');
const bootstrap = renderArticleLayoutPreviewBootstrap().replace(/^<script[^>]+>|<\/script>$/g, '');

function openArticle() {
 const root = document.implementation.createHTMLDocument().documentElement;
 new Function('document', 'matchMedia', bootstrap)({ documentElement: root }, () => ({ matches: true }));
 return { layout: root.getAttribute('data-ft-article-layout-preview'), counted: resolveArticleLayoutExposure(root) };
}

/** A page load that activates Remote Config: fresh module, one public config answer. */
async function activate(answer: string | undefined | Error | number) {
 vi.resetModules();
 vi.stubGlobal('fetch', vi.fn(async () => {
  if (answer instanceof Error) throw answer;
  if (typeof answer === 'number') return new Response('{}', { status: answer });
  return new Response(JSON.stringify({ OTHER: 'x', ...(answer === undefined ? {} : { [FLAG]: answer }) }), {
   headers: { [STAMP]: String(Date.now()) },
  });
 }));
 const firebase = await vi.importActual<typeof import('../services/firebase')>('../services/firebase');
 return firebase.fetchAndActivate();
}

beforeEach(async () => {
 vi.useFakeTimers();
 vi.spyOn(console, 'log').mockImplementation(() => {});
 vi.spyOn(console, 'warn').mockImplementation(() => {});
 vi.spyOn(console, 'error').mockImplementation(() => {});
 vi.doMock('@/services/errorReporter', () => ({ reportCaughtError: vi.fn() }));
 localStorage.clear();
 sessionStorage.clear();
 (await consent()).setDefaultConsent();
});

afterEach(() => {
 vi.doUnmock('@/services/errorReporter');
 vi.unstubAllGlobals();
 vi.restoreAllMocks();
 vi.useRealTimers();
 vi.resetModules();
});

describe('article layout kill switch', () => {
 it.each([['false', 'false'], ['missing', undefined], ['unreachable', new Error('offline')], ['HTTP 503', 503]])(
  'stores nothing and keeps the current layout when the flag is %s', async (_, answer) => {
   await activate(answer);
   expect(localStorage.getItem(ARM_KEY)).toBeNull();
   expect(sessionStorage.getItem(CACHE_KEY)).toBeNull();
   expect(openArticle()).toEqual({ layout: 'control', counted: null });
  });

 it.each([['treatment', 0.1, 'eligible'], ['control', 0.9, 'control']])(
  'serves the assigned %s arm while on and stops both layout and count once off', async (arm, draw, layout) => {
   vi.spyOn(Math, 'random').mockReturnValue(draw);
   await activate('true');
   expect(openArticle()).toEqual({ layout, counted: arm });

   vi.setSystemTime(Date.now() + TTL_MS);
   // The decision has expired even before the next Remote Config answer.
   expect(openArticle()).toEqual({ layout: 'control', counted: null });
   await activate('false');
   expect(sessionStorage.getItem(CACHE_KEY)).toBeNull();
   expect(openArticle()).toEqual({ layout: 'control', counted: null });

   // Back on: the visitor returns to the same arm, whatever the new draw.
   vi.spyOn(Math, 'random').mockReturnValue(1 - draw);
   vi.setSystemTime(Date.now() + TTL_MS);
   await activate('true');
   expect(openArticle()).toEqual({ layout, counted: arm });
  });

 it.each([['unreachable', new Error('offline')], ['HTTP 503', 503]])(
  'drops the treatment when Remote Config becomes %s', async (_, answer) => {
   vi.spyOn(Math, 'random').mockReturnValue(0.1);
   await activate('true');
   vi.setSystemTime(Date.now() + TTL_MS);
   await activate(answer);
   expect(sessionStorage.getItem(CACHE_KEY)).toBeNull();
   expect(openArticle()).toEqual({ layout: 'control', counted: null });
  });

 it('keeps every visitor in control when persistent storage is blocked', async () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
  await activate('true');
  expect(sessionStorage.getItem(CACHE_KEY)).toBeNull();
  expect(openArticle()).toEqual({ layout: 'control', counted: null });
 });

 it.each([['true'], ['false'], [503], [new Error('offline')]])(
  'deletes the v1 decision left by the previous release when the answer is %s', async (answer) => {
   sessionStorage.setItem(V1_KEY, V1_DECISION());
   await activate(answer);
   expect(sessionStorage.getItem(V1_KEY)).toBeNull();
  });

 it('deletes the v1 decision also when the refresh is served from the session cache', async () => {
  await activate('true');
  sessionStorage.setItem(V1_KEY, V1_DECISION());
  await activate('true');
  expect(fetch).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(V1_KEY)).toBeNull();
 });
});

describe('article layout and analytics consent', () => {
 const stored = () => [localStorage.getItem(ARM_KEY), sessionStorage.getItem(CACHE_KEY)];

 it.each(['undecided', 'refused'])('draws and stores nothing while consent is %s', async (state) => {
  if (state === 'undecided') localStorage.clear();
  else (await consent()).rejectAll();
  const draw = vi.spyOn(Math, 'random');
  await activate('true');
  expect(draw).not.toHaveBeenCalled();
  expect(stored()).toEqual([null, null]);
  expect(openArticle()).toEqual({ layout: 'control', counted: null });
 });

 it('deletes the arm when consent is withdrawn and enrols again only after a new consent', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.1);
  await activate('true');
  expect(openArticle()).toEqual({ layout: 'eligible', counted: 'treatment' });

  // The page already open keeps its layout and leaves the count.
  const root = document.documentElement;
  root.setAttribute('data-ft-article-layout-arm', 'treatment');
  (await consent()).rejectAll();
  expect(root.hasAttribute('data-ft-article-layout-arm')).toBe(false);
  expect(stored()).toEqual([null, null]);
  expect(openArticle()).toEqual({ layout: 'control', counted: null });

  (await consent()).acceptAll();
  expect(openArticle()).toEqual({ layout: 'control', counted: null });
  vi.setSystemTime(Date.now() + TTL_MS);
  await activate('true');
  expect(openArticle()).toEqual({ layout: 'eligible', counted: 'treatment' });
 });

 it('ignores a decision still stored when consent was withdrawn in another tab', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.1);
  await activate('true');
  localStorage.setItem('frontaliere_consent', JSON.stringify({ analytics: false, advertising: false, timestamp: 1 }));
  expect(sessionStorage.getItem(CACHE_KEY)).not.toBeNull();
  expect(openArticle()).toEqual({ layout: 'control', counted: null });
  await activate('true');
  expect(stored()).toEqual([null, null]);
 });
});
