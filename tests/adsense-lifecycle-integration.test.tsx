// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://frontaliereticino.ch/" }
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { ADSENSE_LOADER_CONTENT } from '@/build-plugins/constants';
import { adSlotHtml, STATIC_AD_UNIQUE_PLACEMENTS } from '@/build-plugins/lib/adSlotHtml';
import { AD_SLOTS } from '@/services/adsenseSlots';
import { ADS_CONSENT_STORAGE_KEY, ADS_CONSENT_CHANGE_EVENT } from '@/services/adsConsent';

const eventSpy = vi.hoisted(() => vi.fn());
const wasAutologin = vi.hoisted(() => vi.fn(() => false));
const autologinSettled = vi.hoisted(() => new Set<() => void>());
vi.mock('@/services/newsletterAutologinSignal', () => ({
 wasNewsletterAutologinAttempted: wasAutologin,
 subscribeNewsletterAutologin: (cb: () => void) => { autologinSettled.add(cb); return () => { autologinSettled.delete(cb); }; },
}));
vi.mock('@/services/adAnalytics', () => ({ isLikelyBot: () => false, trackAdEvent: eventSpy }));
let observers: Array<{ cb: IntersectionObserverCallback; options?: IntersectionObserverInit; targets: Element[]; disconnected: boolean }>;
let position = 100;
const adScript = () => document.querySelector<HTMLScriptElement>('script[src*="pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"]');
const boxRect = (top = position, height = 336) => ({ top, bottom: top + height, left: 0, right: 390, width: 390, height, x: 0, y: top, toJSON() {} });
beforeEach(() => {
 vi.useFakeTimers(); observers = []; position = 100; eventSpy.mockClear(); wasAutologin.mockReturnValue(false);
 document.body.innerHTML = ''; document.head.innerHTML = ''; localStorage.clear();
 window.history.replaceState(null, '', '/cerca-lavoro-ticino/');
 localStorage.setItem(ADS_CONSENT_STORAGE_KEY, 'granted');
 Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1' });
 delete (window as Window & { __FT_SENSITIVE_DOCUMENT__?: boolean }).__FT_SENSITIVE_DOCUMENT__;
 window.adsbygoogle = [];
 vi.stubGlobal('requestIdleCallback', (cb: () => void) => { cb(); return 1; });
 vi.stubGlobal('cancelIdleCallback', () => {});
 vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
 vi.stubGlobal('IntersectionObserver', class {
  record: typeof observers[number];
  constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) { this.record = { cb, options, targets: [], disconnected: false }; observers.push(this.record); }
  observe(el: Element) { this.record.targets.push(el); } disconnect() { this.record.disconnected = true; } unobserve() {}
 });
 vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => boxRect());
});
afterEach(async () => { cleanup(); document.body.innerHTML = ''; await Promise.resolve(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function near() {
 const observer = [...observers].reverse().find((io) => !io.disconnected && io.options?.rootMargin === '200px 0px');
 expect(observer).toBeTruthy();
 observer!.cb(observer!.targets.map((target) => ({ target, isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry)), {} as IntersectionObserver);
}
function exit() {
 position = 2000;
 for (const io of observers.filter((o) => !o.disconnected && !o.options?.rootMargin)) io.cb(io.targets.map((target) => ({ target, isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry)), {} as IntersectionObserver);
}
async function mount() { const { default: Banner } = await import('@/components/shared/AdSenseBanner'); return { Banner, ...render(<Banner adSlot={AD_SLOTS.JOBLIST_INFEED_MOBILE.slot} placement="joblist-infeed-main-4" />) }; }

describe('SPA lifecycle and layout owner', () => {
 it('holds the slot while an email link is in the URL, then starts it once the link is cleaned', async () => {
  wasAutologin.mockReturnValue(true);
  window.history.replaceState(null, '', '/cerca-lavoro-ticino/?ac=synthetic-code&ne=candidate%40example.test');
  await mount();
  await act(async () => { near(); vi.advanceTimersByTime(10_000); });
  expect(adScript()).toBeNull();
  window.history.replaceState(null, '', '/cerca-lavoro-ticino/');
  await act(async () => { autologinSettled.forEach((cb) => cb()); });
  await act(async () => { near(); });
  expect(adScript()).not.toBeNull();
 });

 it('denies residual signed URLs through retries, then restores once on a clean SPA route', async () => {
  wasAutologin.mockReturnValue(true);
  window.history.replaceState(null, '', '/?ac=synthetic-code&ne=candidate%40example.test&utm_source=email');
  const residual = document.createElement('iframe');
  residual.src = `https://ads.example.test/frame?url=${encodeURIComponent(window.location.href)}`;
  document.body.appendChild(residual);
  const { Banner, rerender } = await mount();
  expect(adScript()).toBeNull();
  window.history.replaceState(null, '', '/?utm_source=email');
  await act(async () => {
   window.dispatchEvent(new Event(ADS_CONSENT_CHANGE_EVENT));
   document.dispatchEvent(new Event('pointerdown'));
   window.dispatchEvent(new Event('online'));
   vi.advanceTimersByTime(10_000);
  });
  rerender(<Banner adSlot={AD_SLOTS.JOBLIST_INFEED_MOBILE.slot} placement="joblist-infeed-main-4" />);
  await act(async () => { vi.advanceTimersByTime(10_000); });
  expect(adScript()).toBeNull();
  expect(window.adsbygoogle).toHaveLength(0);
  expect(window.location.search).toBe('?utm_source=email');
  residual.remove();
  window.history.replaceState(null, '', '/cerca-lavoro-ticino/infermieri/?utm_source=email');
  rerender(<Banner adSlot={AD_SLOTS.JOBLIST_INFEED_MOBILE.slot} placement="joblist-infeed-main-4" />);
  await act(async () => { vi.advanceTimersByTime(10_000); });
  expect(document.querySelectorAll('script[src*="adsbygoogle.js"]')).toHaveLength(1);
  await act(async () => { window.dispatchEvent(new Event(ADS_CONSENT_CHANGE_EVENT)); document.dispatchEvent(new Event('pointerdown')); });
  expect(document.querySelectorAll('script[src*="adsbygoogle.js"]')).toHaveLength(1);
 });

 it.each(['granted', 'denied'])('requests once after %s and preserves a slow fill', async (decision) => {
  localStorage.removeItem(ADS_CONSENT_STORAGE_KEY);
  await mount(); expect(adScript()).toBeNull();
  await act(async () => { localStorage.setItem(ADS_CONSENT_STORAGE_KEY, decision); window.dispatchEvent(new Event(ADS_CONSENT_CHANGE_EVENT)); });
  await act(async () => { adScript()!.dispatchEvent(new Event('load')); near(); });
  expect(window.adsbygoogle).toHaveLength(1);
  await act(async () => { vi.advanceTimersByTime(30_000); });
  expect(document.querySelector('[data-ft-ad-state]')?.getAttribute('data-ft-ad-state')).toBe('waiting_response');
  const el = document.querySelector('ins')!;
  await act(async () => { el.setAttribute('data-ad-status', 'filled'); });
  expect(document.querySelector('[data-ft-ad-state]')?.getAttribute('data-ft-ad-state')).toBe('filled');
  expect(eventSpy.mock.calls.filter(([event]) => event === 'ad_request')).toHaveLength(1);
 });
 it('shows AdSense optimized empty-slot suggestions and records a distinct non-fill event', async () => {
  const { Banner } = await mount();
  await act(async () => { adScript()!.dispatchEvent(new Event('load')); near(); });
  const wrapper = document.querySelector<HTMLElement>('[data-ft-ad-state]')!;
  const ins = document.querySelector('ins')!;
  await act(async () => { ins.setAttribute('data-ad-status', 'unfill-optimized'); });
  expect(wrapper.dataset.ftAdState).toBe('optimized');
  expect(wrapper.style.opacity).toBe('1');
  expect(wrapper.style.maxHeight).toBe('336px');
  expect(eventSpy.mock.calls.some(([event]) => event === 'ad_google_optimized')).toBe(true);
  expect(eventSpy.mock.calls.some(([event]) => event === 'ad_filled')).toBe(false);
 });
 it('keeps visible script failure stable, collapses offscreen, retries on online and resets for a SPA route', async () => {
  const { Banner, rerender } = await mount();
  (window as any).__ftAdBlock = { blocked: true };
  await act(async () => { adScript()!.dispatchEvent(new Event('error')); });
  const wrapper = document.querySelector<HTMLElement>('[data-ft-ad-state]')!;
  expect(wrapper.style.minHeight).toBe('336px');
  expect(wrapper.dataset.ftAdState).toBe('unavailable');
  await act(async () => { exit(); });
  expect(parseFloat(wrapper.style.minHeight)).toBe(0);
  delete (window as any).__ftAdBlock;
  await act(async () => { window.dispatchEvent(new Event('online')); });
  position = 100;
  await act(async () => { adScript()!.dispatchEvent(new Event('load')); near(); });
  expect(window.adsbygoogle).toHaveLength(1);
  const previous = document.querySelector('ins');
  window.history.replaceState(null, '', '/cerca-lavoro-ticino/infermieri/');
  rerender(<Banner adSlot={AD_SLOTS.JOBLIST_INFEED_MOBILE.slot} placement="joblist-infeed-main-4" />);
  expect(document.querySelector('ins')).toBeNull();
  await act(async () => { near(); });
  expect(document.querySelector('ins')).not.toBe(previous);
  expect(window.adsbygoogle).toHaveLength(2);
 });
 it('caps the unconfirmed box at its reserve and releases it on fill (CLS)', async () => {
  // Google sizes a multiplex <ins> before answering (1790px measured live on
  // `/`, 2026-10-24); an uncapped box grew into that invisible space and then
  // collapsed. Until `filled` the wrapper clips to the reserve.
  await mount();
  await act(async () => { adScript()!.dispatchEvent(new Event('load')); near(); });
  const wrapper = document.querySelector<HTMLElement>('[data-ft-ad-state]')!;
  expect(wrapper.dataset.ftAdState).toBe('loading');
  expect(wrapper.style.maxHeight).toBe('336px');
  expect(wrapper.style.maxHeight).toBe(wrapper.style.minHeight);
  await act(async () => { document.querySelector('ins')!.setAttribute('data-ad-status', 'filled'); });
  expect(wrapper.dataset.ftAdState).toBe('filled');
  expect(wrapper.style.maxHeight).toBe('');
 });
 it('does not treat a queued adsbygoogle array as proof of a loaded script', async () => {
  await mount(); await act(async () => { near(); });
  expect(window.adsbygoogle).toHaveLength(0);
  await act(async () => { adScript()!.dispatchEvent(new Event('load')); });
  expect(window.adsbygoogle).toHaveLength(1);
 });
});

describe('static serialized lifecycle', () => {
 it('keeps every registry placement attributable while omitting reconstructible HTML metadata', () => {
  for (const name of Object.keys(AD_SLOTS) as Array<keyof typeof AD_SLOTS>) {
   document.body.innerHTML = adSlotHtml(name);
   const slot = document.querySelector('ins')!;
   const signature = JSON.stringify([slot.getAttribute('data-ad-slot'), slot.getAttribute('data-ad-format'), slot.getAttribute('data-ad-layout') || '']);
   expect(slot.getAttribute('data-ad-placement') || STATIC_AD_UNIQUE_PLACEMENTS[signature]).toBe(name.toLowerCase());
  }
  expect(adSlotHtml('JOBDETAIL_TOP_BANNER')).not.toContain('data-ad-placement');
  expect(adSlotHtml('FT_DRIVEBY_ATF_DISPLAY')).not.toContain('data-ad-placement');
 });
 it('reports the top-banner placement from its unique tuple through the external loader', () => {
  const track = vi.fn(); vi.stubGlobal('gtag', track);
  document.body.innerHTML = adSlotHtml('JOBDETAIL_TOP_BANNER');
  new Function(ADSENSE_LOADER_CONTENT)(); adScript()!.dispatchEvent(new Event('load')); near();
  expect(track).toHaveBeenCalledWith('event', 'ad_request', expect.objectContaining({ placement: 'jobdetail_top_banner', render_path: 'static' }));
 });
 it('keeps optimized empty-slot suggestions visible in the static loader after the response deadline', async () => {
  const track = vi.fn(); vi.stubGlobal('gtag', track);
  document.body.innerHTML = adSlotHtml('JOBDETAIL_TOP_BANNER');
  new Function(ADSENSE_LOADER_CONTENT)(); adScript()!.dispatchEvent(new Event('load')); near();
  await act(async () => { vi.advanceTimersByTime(30_000); });
  const slot = document.querySelector('ins')!;
  expect(slot).toHaveAttribute('data-ft-static-ad-state', 'waiting_response');
  await act(async () => { slot.setAttribute('data-ad-status', 'unfill-optimized'); });
  expect(slot).toHaveAttribute('data-ft-static-ad-state', 'optimized');
  expect(slot).not.toHaveAttribute('data-ft-static-ad-collapsed');
  expect(track).toHaveBeenCalledWith('event', 'ad_google_optimized', expect.objectContaining({ ad_status: 'unfill-optimized', render_path: 'static' }));
  await act(async () => { vi.advanceTimersByTime(60_000); });
  expect(slot).not.toHaveAttribute('data-ft-static-ad-collapsed');
  expect(slot.style.maxHeight).toBe('100px');
  await act(async () => { slot.setAttribute('data-ad-status', 'filled'); });
  expect(slot.style.maxHeight).toBe('');
  expect(slot.style.overflow).toBe('');
 });
 it('never includes anchor, vignette or automatic in-page slots in manual requests', async () => {
  document.body.innerHTML = '<ins id="manual" class="adsbygoogle" data-ad-slot="1"></ins><ins class="adsbygoogle" data-ad-slot="2" data-anchor-status="displayed"></ins><ins class="adsbygoogle" data-ad-slot="3" data-vignette-loaded="true"></ins><div class="google-auto-placed"><ins class="adsbygoogle" data-ad-slot="4"></ins></div>';
  new Function(ADSENSE_LOADER_CONTENT)(); adScript()!.dispatchEvent(new Event('load')); near();
  expect(window.adsbygoogle).toHaveLength(1);
  await act(async () => { document.querySelector('#manual')!.setAttribute('data-ad-status', 'unfilled'); });
  exit();
  expect(document.querySelectorAll('[data-ft-static-ad-collapsed]')).toHaveLength(1);
  expect(document.querySelector('#manual')).toHaveAttribute('data-ft-static-ad-collapsed');
 });
 it('does not leave permanent reserve for a no-ads entitlement', () => {
  localStorage.setItem('reader_noads_active', 'true');
  document.body.innerHTML = '<ins class="adsbygoogle" data-ad-slot="2093992129" style="min-height:1100px"></ins>';
  new Function(ADSENSE_LOADER_CONTENT)();
  expect(adScript()).toBeNull();
  expect(document.querySelector('ins')).not.toHaveAttribute('data-ft-static-ad-collapsed');
  exit(); expect(document.querySelector('ins')).toHaveAttribute('data-ft-static-ad-collapsed');
 });
});
