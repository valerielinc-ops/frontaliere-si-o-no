import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { createAdSlotRequests } from '../services/adSlotRequest';
import { createAdScriptLoader } from '../services/adScriptLoader';
import { createStaticAdSlotEligibility } from '../services/staticAdSlotEligibility';
import { createStaticAdDelivery } from '../services/staticAdDelivery';
import { probeIabAdBlock } from '../services/iabAdBlockProbe';
import { installAdRecovery } from '../services/adRecovery';
import { serializeStaticFunction } from '../build-plugins/shared/serializeStaticFunction';
import { ADSENSE_LOADER_CONTENT, FC_ENSURE_JS } from '../build-plugins/constants';
import { READER_SUBSCRIPTION_PATHS } from '../services/readerSubscriptionPath';

let dom: JSDOM;
let w: any;
let mutationObservers: Array<{ disconnect: () => void }>;
const emit = vi.fn();
function local<T extends (...args: any[]) => any>(fn: T): T { return w.eval(`(${fn.toString()})`); }
function slot(width: number, layout = 'in-article') {
  const parent = w.document.createElement('div'); parent.dataset.width = String(width);
  const el = w.document.createElement('ins'); el.dataset.width = String(width); el.dataset.adSlot = 'example'; el.dataset.adLayout = layout;
  parent.appendChild(el); w.document.body.appendChild(parent); return el;
}
beforeEach(() => {
  vi.useFakeTimers(); emit.mockClear();
  dom = new JSDOM('<!doctype html><html lang="it"><head></head><body><main>Article</main></body></html>', { url: 'https://frontaliereticino.ch/articolo/', runScripts: 'outside-only', pretendToBeVisual: true });
  w = dom.window; w.Date = Date;
  mutationObservers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver {
    constructor(callback: any) { super(callback); mutationObservers.push(this); }
  };
  w.adsbygoogle = []; w.gtag = emit;
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const width = Number(this.dataset.width || parseFloat(this.style.width) || 300);
    return { width, height: 100, top: 0, left: 0, bottom: 100, right: width };
  };
});
afterEach(() => { mutationObservers.forEach((observer) => observer.disconnect()); dom.window.close(); vi.clearAllTimers(); vi.useRealTimers(); });

describe('GA4 ad diagnostic dimensions', () => {
  it('keeps recovery reasons and sources queryable through registered dimensions', () => {
    const source = serializeStaticFunction(new URL('../services/ga4TrafficParams.ts', import.meta.url), 'emitAdDiagnostic');
    const send = w.eval(source);
    send('ad_recovery_action', { action: 'reload', reason: 'script_failed' });
    expect(emit).toHaveBeenCalledWith('event', 'ad_recovery_action', expect.objectContaining({ action: 'reload', component: 'script_failed' }));

    send('ad_block_probe', { source: 'iab_quick_bait', result: 'blocked' });
    expect(emit).toHaveBeenLastCalledWith('event', 'ad_block_probe', expect.objectContaining({
      action: 'blocked',
      component: 'iab_quick_bait',
      event_source: 'iab_quick_bait',
    }));
    expect(emit.mock.calls.at(-1)?.[2]).not.toHaveProperty('source');

    send('ad_reliability_state', { reason: 'response_pending', cmp_state: 'loaded' });
    expect(emit).toHaveBeenCalledWith('event', 'ad_reliability_state', expect.objectContaining({ action: 'response_pending', component: 'loaded' }));

    send('ad_reliability_state', { reason: 'adblock_detected', source: 'funding_choices', signal_state: 'blocked' });
    expect(emit).toHaveBeenCalledWith('event', 'ad_reliability_state', expect.objectContaining({ action: 'adblock_detected', component: 'funding_choices' }));

    send('ad_recovery_prompt', { source: 'funding_choices_native', reason: 'adblock_detected', prompt_action: 'shown' });
    expect(emit).toHaveBeenCalledWith('event', 'ad_recovery_prompt', expect.objectContaining({ action: 'adblock_detected', component: 'funding_choices_native' }));
  });
});

describe('shared manual-slot request contract', () => {
  it('boots the entire static ad loader without MutationObserver and cleans removed slots', async () => {
    w.MutationObserver = undefined;
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    const el = slot(300); el.className = 'adsbygoogle';
    expect(() => w.eval(ADSENSE_LOADER_CONTENT)).not.toThrow();
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    w.document.dispatchEvent(new w.Event('pointerdown'));
    const script = w.document.querySelector('script[src*="adsbygoogle.js"]');
    expect(script).not.toBeNull(); script.dispatchEvent(new w.Event('load'));
    expect(w.adsbygoogle).toHaveLength(1);
    el.setAttribute('data-ad-status', 'filled');
    await vi.advanceTimersByTimeAsync(1100);
    expect(el.getAttribute('data-ft-static-ad-state')).toBe('filled');
    el.remove(); await vi.advanceTimersByTimeAsync(1100);
    expect(w.eval('typeof MutationObserver')).toBe('undefined');
    const next = slot(300); next.className = 'adsbygoogle';
    await vi.advanceTimersByTimeAsync(1100);
    expect(w.adsbygoogle).toHaveLength(2);
    expect(next.getAttribute('data-ft-static-ad-state')).toBe('loading');
    next.setAttribute('data-ad-status', 'filled');
    w.document.dispatchEvent(new w.Event('visibilitychange'));
    expect(next.getAttribute('data-ft-static-ad-state')).toBe('filled');
  });
  it('requests a manual slot inserted after a MutationObserver-enabled bootstrap', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    w.eval(ADSENSE_LOADER_CONTENT); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    w.document.dispatchEvent(new w.Event('pointerdown'));
    w.document.querySelector('script[src*="adsbygoogle.js"]').dispatchEvent(new w.Event('load'));
    const el = slot(300); el.className = 'adsbygoogle';
    await vi.advanceTimersByTimeAsync(100);
    expect(w.adsbygoogle).toHaveLength(1);
    expect(el.getAttribute('data-ft-static-ad-state')).toBe('loading');
  });
  it('does not push at 161/249px, then requests once at 250px', () => {
    const api = local(createAdSlotRequests)(); const el = slot(161);
    expect(api.request(el).state).toBe('waiting_width');
    expect(el.classList.contains('adsbygoogle')).toBe(false);
    el.dataset.width = '249'; el.parentElement.dataset.width = '249';
    expect(api.request(el).state).toBe('waiting_width');
    el.dataset.width = '250'; el.parentElement.dataset.width = '250';
    expect(api.request(el).state).toBe('requested');
    expect(local(createAdSlotRequests)().request(el).state).toBe('processed');
    expect(w.adsbygoogle).toHaveLength(1);
  });
  it('checks the ins and parent content width, not the padded wrapper width', () => {
    const el = slot(275); el.parentElement.style.padding = '0 24px';
    expect(local(createAdSlotRequests)().request(el)).toMatchObject({ state: 'waiting_width', width: 227, minimum: 250 });
  });
  it('keeps other formats independent of the in-article 250px requirement', () => {
    expect(local(createAdSlotRequests)().request(slot(160, '')).state).toBe('requested');
  });
  it('never re-pushes a node initialized by the static shell or Google', () => {
    const el = slot(300); el.setAttribute('data-adsbygoogle-status', 'done');
    expect(local(createAdSlotRequests)().request(el).state).toBe('processed');
    expect(w.adsbygoogle).toHaveLength(0);
  });
  it('classifies TagError and removes failed nodes from the implicit queue', () => {
    const el = slot(300); w.adsbygoogle = { push() { const err = new w.Error('No slot size for availableWidth'); err.name = 'TagError'; throw err; } };
    expect(local(createAdSlotRequests)().request(el)).toMatchObject({ state: 'failed', code: 'invalid_size', errorName: 'TagError' });
    expect(el.classList.contains('adsbygoogle')).toBe(false);
  });
  it('does not retry a partially initialized element after a throw', () => {
    const el = slot(300); w.adsbygoogle = { push() { el.setAttribute('data-adsbygoogle-status', 'done'); throw new w.Error('already filled'); } };
    expect(local(createAdSlotRequests)().request(el).state).toBe('processed');
  });
  it('static scheduling defers a narrow slot without consuming the next slot’s push', () => {
    const narrow = slot(161); const valid = slot(300);
    const watchers = new Map(); const watch = (el: Element) => { if (!watchers.has(el)) watchers.set(el, { request: vi.fn(), fail: vi.fn() }); return watchers.get(el); };
    const delivery = local(createStaticAdDelivery)(local(createAdSlotRequests)(), local(createStaticAdSlotEligibility)(), watch, () => true, emit, '200px 0px');
    delivery.arm();
    expect(w.adsbygoogle).toHaveLength(1); expect(watch(valid).request).toHaveBeenCalledOnce();
    expect(narrow.classList.contains('adsbygoogle')).toBe(false);
    narrow.dataset.width = '250'; narrow.parentElement.dataset.width = '250';
    w.dispatchEvent(new w.Event('resize')); vi.advanceTimersByTime(50);
    expect(w.adsbygoogle).toHaveLength(2); expect(watch(narrow).request).toHaveBeenCalledOnce();
    delivery.arm(); expect(w.adsbygoogle).toHaveLength(2);
  });
  it('rearming static delivery keeps one resize callback for its document controller', () => {
    slot(161);
    const listeners = vi.spyOn(w, 'addEventListener');
    const delivery = local(createStaticAdDelivery)(local(createAdSlotRequests)(), local(createStaticAdSlotEligibility)(), () => ({ request() {}, fail() {} }), () => true, emit, '200px 0px');
    delivery.arm(); delivery.arm(); delivery.arm();
    expect(listeners.mock.calls.filter(([name]) => name === 'resize')).toHaveLength(1);
  });
  it('rechecks document eligibility before resize retries and resumes on verified consent', async () => {
    const el = slot(161); let permitted = true;
    const delivery = local(createStaticAdDelivery)(local(createAdSlotRequests)(), local(createStaticAdSlotEligibility)(), () => ({ request() {}, fail() {} }), () => true, emit, '200px 0px', () => permitted, 'frontaliere:ads-consent');
    delivery.arm(); permitted = false;
    el.dataset.width = '300'; el.parentElement.dataset.width = '300';
    w.dispatchEvent(new w.Event('resize')); await vi.advanceTimersByTimeAsync(50);
    expect(w.adsbygoogle).toHaveLength(0);
    permitted = true; w.dispatchEvent(new w.Event('frontaliere:ads-consent'));
    await vi.advanceTimersByTimeAsync(50);
    expect(w.adsbygoogle).toHaveLength(1);
  });
});

describe('singleton script recovery', () => {
  const src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
  it('shares attempts across callers and recovers a transient error without an online event', () => {
    const factory = local(createAdScriptLoader);
    const first = factory('adsense', src, () => true, emit);
    expect(factory('adsense', src, () => true, emit)).toBe(first);
    first.load(); w.document.scripts[0].dispatchEvent(new w.Event('error'));
    expect(first.state()).toBe('retry_wait');
    vi.advanceTimersByTime(2000);
    expect(first.attempts()).toBe(2);
    w.document.scripts[0].dispatchEvent(new w.Event('load'));
    expect(first.state()).toBe('loaded');
    vi.advanceTimersByTime(60000); first.load(); expect(first.attempts()).toBe(2);
  });
  it('keeps a slow script pending without duplicate injection and accepts late success', () => {
    const loader = local(createAdScriptLoader)('adsense', src, () => true, emit);
    loader.load(); vi.advanceTimersByTime(30000);
    expect(loader.state()).toBe('waiting_response'); loader.load();
    expect(loader.attempts()).toBe(1); expect(w.document.scripts).toHaveLength(1);
    w.document.scripts[0].dispatchEvent(new w.Event('load'));
    expect(loader.state()).toBe('loaded');
  });
  it('retries a script that emits neither load nor error after the hard timeout', () => {
    const loader = local(createAdScriptLoader)('adsense', src, () => true, emit);
    loader.load();
    vi.advanceTimersByTime(41_999);
    expect(loader.state()).toBe('waiting_response');
    expect(loader.attempts()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(loader.state()).toBe('retry_wait');
    vi.advanceTimersByTime(2000);
    expect(loader.attempts()).toBe(2);
    expect(w.document.scripts).toHaveLength(1);
  });
  it('recovers a removed bootstrap without resetting the attempt budget', () => {
    const loader = local(createAdScriptLoader)('adsense', src, () => true, emit);
    loader.load(); w.document.head.innerHTML = ''; loader.load();
    expect(loader.attempts()).toBe(2); expect(w.document.scripts).toHaveLength(1);
    w.document.head.innerHTML = ''; loader.load();
    w.document.head.innerHTML = ''; loader.load();
    expect(loader.attempts()).toBe(3); expect(w.document.scripts).toHaveLength(0);
    expect(loader.state()).toBe('failed');
  });
  it('bounds retries including repeated online events', () => {
    const loader = local(createAdScriptLoader)('adsense', src, () => true, emit);
    loader.load(); w.document.scripts[0].dispatchEvent(new w.Event('error')); vi.advanceTimersByTime(2000);
    w.document.scripts[0].dispatchEvent(new w.Event('error')); vi.advanceTimersByTime(6000);
    w.document.scripts[0].dispatchEvent(new w.Event('error'));
    for (let i = 0; i < 10; i++) w.dispatchEvent(new w.Event('online'));
    vi.advanceTimersByTime(60000); expect(loader.attempts()).toBe(3);
  });
  it('honors consent on every retry and never adds crossOrigin to the CMP', () => {
    let allowed = true;
    const loader = local(createAdScriptLoader)('cmp', 'https://fundingchoicesmessages.google.com/i/pub-example?ers=1', () => allowed, emit);
    loader.load(); expect(w.document.scripts[0].hasAttribute('crossorigin')).toBe(false);
    w.document.scripts[0].dispatchEvent(new w.Event('error')); allowed = false;
    vi.advanceTimersByTime(10000); expect(loader.attempts()).toBe(1);
  });
  it('reuses Funding Choices when the HTML bootstrap completed before recovery attached', () => {
    w.eval(`${FC_ENSURE_JS};ensureFc();`);
    const script = w.document.querySelector('script[data-fc-loader]');
    const concurrent = vi.fn(); script.onload = concurrent;
    script.dispatchEvent(new w.Event('load'));
    expect(concurrent).toHaveBeenCalledOnce();
    expect(script.getAttribute('data-loaded')).toBe('1');
    const loader = local(createAdScriptLoader)('cmp', script.src, () => true, emit);
    loader.load();
    expect(loader.state()).toBe('loaded');
    expect(w.document.querySelectorAll('script[data-fc-loader]')).toHaveLength(1);
  });
  it('counts an earlier Funding Choices error and keeps the legacy/recovery race singleton', () => {
    w.eval(`${FC_ENSURE_JS};ensureFc();`);
    const first = w.document.querySelector('script[data-fc-loader]');
    const concurrent = vi.fn(); first.onerror = concurrent;
    first.dispatchEvent(new w.Event('error'));
    expect(concurrent).toHaveBeenCalledOnce();
    expect(first.getAttribute('data-failed')).toBe('1');
    const loader = local(createAdScriptLoader)('cmp', first.src, () => true, emit);
    loader.load();
    const next = w.document.querySelector('script[data-fc-loader]');
    expect(next).not.toBe(first); expect(loader.attempts()).toBe(2);
    w.eval(`${FC_ENSURE_JS};ensureFc();`);
    next.dispatchEvent(new w.Event('load'));
    expect(loader.state()).toBe('loaded');
    expect(w.document.querySelectorAll('script[data-fc-loader]')).toHaveLength(1);
  });
  it('does not repeatedly probe a confirmed blocker, while preserving the first Auto Ads attempt', () => {
    w.__ftAdBlock = { blocked: true };
    const loader = local(createAdScriptLoader)('adsense', src, () => true, emit);
    loader.load(); expect(loader.attempts()).toBe(1);
    w.document.scripts[0].dispatchEvent(new w.Event('error')); vi.advanceTimersByTime(60000);
    expect(loader.attempts()).toBe(1);
  });
});

describe('IAB detection and independent recovery surface', () => {
  it('distinguishes real cosmetic filtering from an unmeasurable document', async () => {
    const style = w.document.createElement('style'); style.textContent = '.text-ad { display:none }'; w.document.head.appendChild(style);
    const result = local(probeIabAdBlock)(); await vi.advanceTimersByTimeAsync(200);
    await expect(result).resolves.toBe('blocked');
    expect(w.document.querySelector('.text-ad')).toBeNull();
    w.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 0, height: 0 });
    const unknown = local(probeIabAdBlock)(); await vi.advanceTimersByTimeAsync(200);
    await expect(unknown).resolves.toBe('unknown');
  });
  function recovery(result = 'blocked', state = 'failed', inlineHouseAds = false, readerSubscriptionPaths: readonly string[] = []) {
    return local(installAdRecovery)(() => Promise.resolve(result), () => ({ load() {}, state: () => state, subscribe() { return () => {}; } }), emit, () => true, { consentKey: 'frontaliere_ads_consent', consentEvent: 'frontaliere:ads-consent', publisherId: 'pub-example', inlineHouseAds, readerSubscriptionPaths });
  }
  it.each(Object.values(READER_SUBSCRIPTION_PATHS))('does not show ad recovery on reader subscription route %s', async (route) => {
    dom.reconfigure({ url: `https://frontaliereticino.ch${route}` });
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div>';
    w.document.body.append(houseSlot);
    recovery('blocked', 'loaded', true, Object.values(READER_SUBSCRIPTION_PATHS));
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(7000);
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    expect(emit.mock.calls.some(([name]) => name === 'ad_recovery_prompt')).toBe(false);
  });
  it('refreshes inline creatives when the local blocker probe resolves', async () => {
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    recovery('blocked', 'loaded');
    await vi.advanceTimersByTimeAsync(0);
    expect(w.__ftAdBlockProbe).toBe('blocked');
    expect(houseRefresh).toHaveBeenCalled();
  });
  it('probes for a blocker even when another placement already filled', async () => {
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    const filledSlot = w.document.createElement('ins');
    filledSlot.setAttribute('data-ad-status', 'filled');
    w.document.body.append(filledSlot);
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    const pendingGoogleSlot = w.document.createElement('div');
    pendingGoogleSlot.setAttribute('data-ft-house-google', '');
    pendingGoogleSlot.setAttribute('data-ft-ad-state', 'waiting_response');
    houseSlot.append(pendingGoogleSlot);
    w.document.body.append(houseSlot);
    recovery('blocked', 'loaded', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.__ftAdBlockProbe).toBe('blocked');
    expect(houseRefresh).toHaveBeenCalled();
  });
  it('uses inline house creatives instead of stacking a publisher blocker modal', async () => {
    w.__ftAdBlock = { blocked: true, adsAllowed: false };
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.setAttribute('data-ft-house-active', '');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div><div data-ft-house-host><a class="ft-house-creative">Lavoro in Svizzera?</a></div>';
    w.document.body.append(houseSlot);

    recovery('blocked', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(1000);

    expect(houseRefresh).toHaveBeenCalled();
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    expect(emit.mock.calls.some(([name]) => name === 'ad_recovery_prompt')).toBe(false);
  });
  it('waits for an eligible inline creative instead of opening a recovery modal', async () => {
    w.__ftAdBlock = { blocked: true, adsAllowed: false };
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.setAttribute('data-ft-house-eligible', '');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div><div data-ft-house-host></div>';
    w.document.body.append(houseSlot);

    recovery('blocked', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);

    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    expect(emit.mock.calls.some(([name]) => name === 'ad_recovery_prompt')).toBe(false);
  });
  it('keeps recovery available when a blocker-only inline slot has no renderable height', async () => {
    w.__ftAdBlock = { blocked: true, adsAllowed: false };
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.setAttribute('data-ft-house-eligible', '');
    houseSlot.setAttribute('data-ft-house-blocker-only', '');
    houseSlot.innerHTML = '<div data-ft-house-host></div>';
    houseSlot.getBoundingClientRect = () => ({ width: 320, height: 0, top: 0, left: 0, bottom: 0, right: 320 });
    w.document.body.append(houseSlot);

    recovery('blocked', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);

    expect(w.document.querySelector('dialog[open]')?.textContent).toContain('Lavoro in Svizzera? Lo cerchiamo noi per te.');
    expect(emit.mock.calls.some(([name]) => name === 'ad_recovery_prompt')).toBe(true);
  });
  it('keeps publisher recovery when inline mode has no rendered creative', async () => {
    w.__ftAdBlock = { blocked: true, adsAllowed: false };
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div>';
    w.document.body.append(houseSlot);

    recovery('blocked', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);

    const dialog = w.document.querySelector('dialog[open]');
    expect(dialog?.textContent).toContain('Lavoro in Svizzera? Lo cerchiamo noi per te.');
    expect(emit.mock.calls.some(([name]) => name === 'ad_recovery_prompt')).toBe(true);
  });
  it('offers the localized application service in legacy non-inline recovery and keeps every choice dismissible', async () => {
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    const pendingGoogleSlot = w.document.createElement('div');
    pendingGoogleSlot.setAttribute('data-ft-house-google', '');
    pendingGoogleSlot.setAttribute('data-ft-ad-state', 'waiting_response');
    houseSlot.append(pendingGoogleSlot);
    w.document.body.append(houseSlot);

    recovery('blocked', 'loaded', false);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);

    const dialog = w.document.querySelector('dialog[open]');
    expect(dialog?.textContent).toContain('Lavoro in Svizzera? Lo cerchiamo noi per te.');
    expect(dialog?.textContent).toContain('39,99 €');
    expect(dialog?.textContent).toContain('Pagamento unico · senza rinnovo');
    expect(dialog?.textContent).toContain('Gli annunci aiutano a mantenere gratuito il sito.');
    expect(dialog?.textContent).toContain('Ho consentito gli annunci — ricarica');
    expect(dialog?.textContent).toContain('Vuoi continuare a leggere con gli annunci?');
    expect(dialog?.textContent).toContain('Solo tu puoi consentire il sito nelle impostazioni.');
    const allowlistInstructions = dialog?.querySelector<HTMLDetailsElement>('.ft-recovery-allowlist-details');
    expect(allowlistInstructions?.querySelector('summary')?.textContent).toBe('Come consentire gli annunci');
    allowlistInstructions!.open = true;
    allowlistInstructions!.dispatchEvent(new w.Event('toggle'));
    expect(emit).toHaveBeenCalledWith('ad_recovery_action', expect.objectContaining({ action: 'allowlist_help_open', reason: 'adblock_detected' }));
    const offer = dialog?.querySelector<HTMLAnchorElement>('.ft-recovery-offer-link');
    expect(offer?.href).toContain('/automatizza-ricerca-lavoro-svizzera/?');
    expect(offer?.href).toContain('utm_campaign=application_concierge_adblock');
    expect(houseRefresh).toHaveBeenCalled();
    Array.from(dialog!.querySelectorAll<HTMLButtonElement>('.ft-recovery-actions button'))
      .find((el) => el.textContent === 'Continua a leggere')!.click();
    expect(w.document.querySelector('dialog[open]')).toBeNull();
    expect(w.sessionStorage.getItem('ft_native_application_offer_seen_v1')).toBe('1');
    expect(w.sessionStorage.getItem('ft_native_application_offer_dismissed_v1')).toBe('1');
    expect(w.localStorage.getItem('frontaliere_ads_consent')).toBeNull();
  });
  it.each([
    ['it', 'Lavoro in Svizzera? Lo cerchiamo noi per te.', '39,99 €', 'Scopri il servizio', 'Vuoi continuare a leggere con gli annunci?', 'Come consentire gli annunci'],
    ['en', 'Want to work in Switzerland? We’ll look for you.', '€39.99', 'See how it works', 'Want to keep reading with ads?', 'How to allow ads'],
    ['de', 'Arbeit in der Schweiz? Wir suchen für dich.', '39,99 €', 'Service ansehen', 'Möchtest du mit Werbung weiterlesen?', 'So erlaubst du Werbung'],
    ['fr', 'Un emploi en Suisse ? Nous le cherchons pour vous.', '39,99 €', 'Découvrir le service', 'Vous souhaitez continuer avec les annonces ?', 'Comment autoriser les annonces'],
  ])('localizes the legacy application offer and allowlist guidance in %s', async (locale, title, price, cta, allowlistTitle, allowlistInstructions) => {
    w.document.documentElement.lang = locale;
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div>';
    w.document.body.append(houseSlot);
    recovery('blocked', 'loaded', false);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);

    const dialog = w.document.querySelector('dialog[open]');
    expect(dialog?.textContent).toContain(title);
    expect(dialog?.textContent).toContain(price);
    expect(dialog?.textContent).toContain(allowlistTitle);
    expect(dialog?.querySelector('.ft-recovery-allowlist-details summary')?.textContent).toBe(allowlistInstructions);
    expect(dialog?.querySelector('.ft-recovery-offer-link')?.textContent).toBe(cta);
    expect(dialog?.textContent).toMatch(/free|gratuito|kostenlos|gratuit/i);
  });
  it.each(['escape', 'backdrop', 'close button'])('dismisses the application offer with %s', async (method) => {
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div>';
    w.document.body.append(houseSlot);
    recovery('blocked', 'loaded', false);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);

    const dialog = w.document.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog).not.toBeNull();
    if (method === 'escape') dialog.dispatchEvent(new w.Event('cancel', { cancelable: true }));
    else if (method === 'backdrop') dialog.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    else dialog.querySelector<HTMLButtonElement>('.ft-recovery-close')!.click();

    expect(w.document.querySelector('dialog[open]')).toBeNull();
    expect(w.sessionStorage.getItem('ft_native_application_offer_dismissed_v1')).toBe('1');
  });
  it('does not reopen the application offer already shown in this session', async () => {
    w.sessionStorage.setItem('ft_native_application_offer_seen_v1', '1');
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div>';
    w.document.body.append(houseSlot);
    recovery('blocked', 'loaded', false);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog[open]')).toBeNull();
  });
  it('records and defers to Google’s native recovery message instead of stacking a second popup', async () => {
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div>';
    w.document.body.append(houseSlot);
    const nativeMessage = w.document.createElement('div');
    nativeMessage.className = 'fc-ab-root';
    w.document.body.append(nativeMessage);

    const recoveryApi = recovery('blocked', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(6000);

    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    expect(emit).toHaveBeenCalledWith('ad_recovery_prompt', expect.objectContaining({ source: 'funding_choices_native', reason: 'adblock_detected', prompt_action: 'shown' }));
    nativeMessage.remove();
    recoveryApi.refresh();
    await vi.advanceTimersByTimeAsync(5000);
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
  });
  it('records Google-confirmed ad restoration once when Funding Choices reports ads allowed', async () => {
    w.__ftAdBlock = { blocked: false, adsAllowed: true };
    const recoveryApi = recovery('clear', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(0);

    expect(emit).toHaveBeenCalledWith('ad_recovery_outcome', {
      outcome: 'ads_allowed', evidence: 'funding_choices_status',
    });
    recoveryApi.refresh();
    w.dispatchEvent(new w.Event('frontaliere:adblock-data'));
    expect(emit.mock.calls.filter(([name, props]) => name === 'ad_recovery_outcome' && props?.outcome === 'ads_allowed')).toHaveLength(1);
  });
  it('reports Funding Choices blocker confirmation separately from the IAB probe', async () => {
    w.__ftAdBlock = { blocked: true, adsAllowed: false };
    recovery('clear', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(0);
    w.dispatchEvent(new w.Event('frontaliere:adblock-data'));
    await vi.advanceTimersByTimeAsync(100);

    const confirmedSignals = emit.mock.calls.filter(([name, props]) => name === 'ad_reliability_state' && props?.source === 'funding_choices');
    expect(confirmedSignals).toHaveLength(1);
    expect(confirmedSignals[0][1]).toEqual(expect.objectContaining({
      reason: 'adblock_detected', signal_state: 'blocked', blocked: 1, ads_allowed: 0,
    }));
  });
  it('reports a Funding Choices blocker signal that arrives after recovery starts', async () => {
    recovery('clear', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(0);
    expect(emit.mock.calls.some(([name, props]) => name === 'ad_reliability_state' && props?.source === 'funding_choices')).toBe(false);

    w.__ftAdBlock = { blocked: true, adsAllowed: false };
    w.dispatchEvent(new w.Event('frontaliere:adblock-data'));
    await vi.advanceTimersByTimeAsync(100);

    expect(emit.mock.calls.filter(([name, props]) => name === 'ad_reliability_state' && props?.source === 'funding_choices')).toHaveLength(1);
  });
  it('uses neutral publisher recovery for a terminal loader error without an inline creative', async () => {
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="waiting_response"></div>';
    w.document.body.append(houseSlot);
    recovery('clear', 'failed', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(14000);
    const dialog = w.document.querySelector('dialog[open]');
    expect(dialog?.textContent).toContain('Gli annunci non si caricano');
    expect(dialog?.textContent).not.toContain('Lavoro in Svizzera? Lo cerchiamo noi per te.');
  });
  it('does not run or report a blocker probe when every inline house slot is filled', async () => {
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    const filledSlot = w.document.createElement('div');
    filledSlot.setAttribute('data-house', 'article-inline');
    filledSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="filled"></div>';
    w.document.body.append(filledSlot);
    recovery('blocked', 'loaded', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.__ftAdBlockProbe).toBeUndefined();
    expect(houseRefresh).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalledWith('ad_block_probe', expect.anything());
  });
  it('does not recover or replace a Google-owned optimized slot', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    const google = slot(300);
    google.setAttribute('data-ad-status', 'unfill-optimized');
    google.setAttribute('data-ft-ad-state', 'optimized');
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    recovery('clear', 'loaded');
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(houseRefresh).not.toHaveBeenCalled();
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    expect(emit).not.toHaveBeenCalledWith('ad_block_probe', expect.anything());
  });
  it('does not probe an inline house slot occupied by optimized Google content', async () => {
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    houseSlot.innerHTML = '<div data-ft-house-google data-ft-ad-state="optimized"><ins data-ad-status="unfill-optimized"></ins></div>';
    w.document.body.append(houseSlot);
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    recovery('clear', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(houseRefresh).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalledWith('ad_block_probe', expect.anything());
  });
  it.each([
    ['generic optimized state', 'data-ad-state'],
    ['React lifecycle state', 'data-ft-ad-state'],
    ['static-shell lifecycle state', 'data-ft-static-ad-state'],
  ])('keeps an inline slot occupied when %s is reported on a descendant', async (_label, attribute) => {
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    const google = w.document.createElement('div');
    google.setAttribute('data-ft-house-google', '');
    const state = w.document.createElement('ins');
    state.setAttribute(attribute, 'optimized');
    google.append(state);
    houseSlot.append(google);
    w.document.body.append(houseSlot);
    const houseRefresh = vi.fn();
    w.__ftHouseAds = { refresh: houseRefresh };
    recovery('clear', 'loaded', true);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(houseRefresh).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalledWith('ad_block_probe', expect.anything());
  });
  it('reports a clear inline probe only after the slot remains unfilled for six seconds', async () => {
    const houseSlot = w.document.createElement('div');
    houseSlot.setAttribute('data-house', 'article-inline');
    const pendingGoogleSlot = w.document.createElement('div');
    pendingGoogleSlot.setAttribute('data-ft-house-google', '');
    pendingGoogleSlot.setAttribute('data-ft-ad-state', 'waiting_response');
    houseSlot.append(pendingGoogleSlot);
    w.document.body.append(houseSlot);
    recovery('clear', 'loaded', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).not.toHaveBeenCalledWith('ad_block_probe', expect.anything());
    await vi.advanceTimersByTimeAsync(6000);
    expect(emit).toHaveBeenCalledWith('ad_block_probe', expect.objectContaining({ result: 'clear' }));
  });
  it('does not hide a real script failure behind an unarmed GPT loading placeholder', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    const placeholder = w.document.createElement('div'); placeholder.setAttribute('data-ad-state', 'loading');
    placeholder.appendChild(w.document.createElement('div')); w.document.body.appendChild(placeholder);
    const script = w.document.createElement('script'); script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
    script.dataset.failed = '1'; script.dataset.ftScriptState = 'failed'; w.document.head.append(script);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog')?.textContent).toContain('Gli annunci non si caricano');
  });
  it.each(['data-ft-static-ad-state', 'data-ft-ad-state', 'data-ad-state'])('does not cover a pending slot (%s) because an earlier slot had no fill', async (attribute) => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    slot(300).setAttribute('data-ad-status', 'unfilled');
    const pending = slot(300); pending.setAttribute(attribute, 'loading');
    if (attribute === 'data-ad-state') pending.setAttribute('data-ft-ad-request-pending', '1');
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    pending.setAttribute(attribute, 'waiting_response');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    pending.setAttribute(attribute, 'unfilled');
    pending.removeAttribute('data-ft-ad-request-pending');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
  });
  it('waits for an actual GPT request and notices when that request ends', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    const box = w.document.createElement('div'); box.setAttribute('data-ad-state', 'loading');
    box.setAttribute('data-ft-ad-request-pending', '1'); w.document.body.append(box);
    const script = w.document.createElement('script'); script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
    script.dataset.failed = '1'; script.dataset.ftScriptState = 'failed'; w.document.head.append(script);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    box.removeAttribute('data-ft-ad-request-pending');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('dialog')?.textContent).toContain('Gli annunci non si caricano');
  });
  it.each(['self', 'descendant'])('recognizes legacy GPT query evidence on %s without treating every loading placeholder as pending', async (position) => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    slot(300).setAttribute('data-ad-status', 'unfilled');
    const box = w.document.createElement(position === 'self' ? 'ins' : 'div'); box.setAttribute('data-ad-state', 'loading');
    const target = position === 'self' ? box : w.document.createElement('div');
    target.setAttribute('data-google-query-id', 'test-query');
    if (target !== box) box.append(target);
    w.document.body.append(box);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
    expect(emit.mock.calls.some(([event, props]) => event === 'ad_reliability_state' && props.reason === 'response_pending')).toBe(true);
    target.removeAttribute('data-google-query-id');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
  });
  it('keeps a terminal script error visible even with a previous no-fill', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    slot(300).setAttribute('data-ad-status', 'unfilled');
    const script = w.document.createElement('script'); script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
    script.dataset.failed = '1'; script.dataset.ftScriptState = 'failed'; w.document.head.append(script);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog')?.textContent).toContain('Gli annunci non si caricano');
    expect(emit.mock.calls.some(([event, props]) => event === 'ad_reliability_state' && props.reason === 'script_failed')).toBe(true);
  });
  it.each(['self', 'ancestor'])('ignores an invisible app dialog on the %s when offering fallback', async (hiddenAt) => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    w.sessionStorage.setItem('ft_ad_recovery_prompted', '1');
    slot(300).setAttribute('data-ad-status', 'unfilled');
    const parent = w.document.createElement('div');
    const dialog = w.document.createElement('div');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    (hiddenAt === 'self' ? dialog : parent).style.visibility = 'hidden';
    parent.append(dialog); w.document.body.append(parent);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
  });
  it('resumes fallback when an app modal closes without another ad mutation', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    w.sessionStorage.setItem('ft_ad_recovery_prompted', '1');
    slot(300).setAttribute('data-ad-status', 'unfilled');
    const dialog = w.document.createElement('div');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    w.document.body.append(dialog);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
    dialog.style.visibility = 'hidden';
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
  });
  it.each(['class', 'style'])('reacts to Google CMP visibility changes through %s', async (attribute) => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    slot(300).setAttribute('data-ad-status', 'unfilled');
    const style = w.document.createElement('style'); style.textContent = '.hidden-cmp{display:none}'; w.document.head.append(style);
    const parent = w.document.createElement('section'); const message = w.document.createElement('div'); message.className = 'fc-consent-root';
    parent.append(message); w.document.body.append(parent);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
    parent.setAttribute(attribute, attribute === 'class' ? 'hidden-cmp' : 'display:none');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
    parent.removeAttribute(attribute);
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
  });
  it('does not promote a stale no-fill while a real ad script is retrying', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    slot(300).setAttribute('data-ad-status', 'unfilled');
    const script = w.document.createElement('script');
    script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
    script.dataset.ftScriptState = 'retry_wait'; script.dataset.failed = '1';
    w.document.head.append(script);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog,.ft-recovery-promo')).toBeNull();
    script.dataset.ftScriptState = 'loaded';
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
  });
  it('ignores unrelated page mutations but observes a newly filled ad', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    const el = slot(300); el.setAttribute('data-ad-status', 'unfilled');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
    const find = vi.spyOn(w.document, 'querySelector'); find.mockClear();
    for (let i = 0; i < 100; i++) w.document.querySelector('main').appendChild(w.document.createElement('p'));
    find.mockClear(); await vi.advanceTimersByTimeAsync(250);
    expect(find).not.toHaveBeenCalled();
    el.setAttribute('data-ad-status', 'filled');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
  });
  it('suspends fallback polling on forbidden routes and resumes through navigation', async () => {
    w.MutationObserver = undefined;
    const intervals = vi.spyOn(w, 'setInterval'); const clears = vi.spyOn(w, 'clearInterval');
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(intervals).toHaveBeenCalledTimes(1);
    w.history.pushState(null, '', '/automatizza-ricerca-lavoro-svizzera/');
    w.dispatchEvent(new w.Event('seo-tracking:pushstate'));
    await vi.advanceTimersByTimeAsync(250);
    const last = intervals.mock.results[0].value;
    expect(clears).toHaveBeenCalledWith(last);
    await vi.advanceTimersByTimeAsync(5000); expect(intervals).toHaveBeenCalledTimes(1);
    w.history.pushState(null, '', '/another-article/');
    w.dispatchEvent(new w.Event('seo-tracking:pushstate'));
    await vi.advanceTimersByTimeAsync(250);
    expect(intervals).toHaveBeenCalledTimes(2);
  });
  it('offers the localized service, a reload choice, and dismissal without inventing ad consent', async () => {
    recovery(); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    const dialog = w.document.querySelector('dialog[open]'); expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('39,99 €');
    expect(dialog.textContent).toContain('Gli annunci aiutano a mantenere gratuito il sito.');
    expect(dialog.textContent).toContain('Ho consentito gli annunci — ricarica');
    expect(dialog.querySelector('.ft-recovery-offer-link')).not.toBeNull();
    const dismiss = Array.from(dialog.querySelectorAll('button')).find((el: any) => el.textContent === 'Continua a leggere') as HTMLButtonElement;
    dismiss.click();
    expect(w.document.querySelector('dialog[open]')).toBeNull();
    expect(w.sessionStorage.getItem('ft_native_application_offer_dismissed_v1')).toBe('1');
    expect(w.localStorage.getItem('frontaliere_ads_consent')).toBeNull();
  });
  it('uses neutral error copy for a CMP failure without claiming an ad blocker', async () => {
    recovery('clear'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog')?.textContent).toContain('Gli annunci non si caricano');
    expect(w.document.querySelector('dialog')?.textContent).not.toContain('Abbiamo rilevato un blocco pubblicitario');
    expect(w.localStorage.getItem('frontaliere_ads_consent')).toBeNull();
  });
  it.each([
    'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
    'https://securepubads.g.doubleclick.net/tag/js/gpt.js',
    'https://pagead2.googlesyndication.com/tag/js/gpt.js',
  ])('observes a terminal head-script failure after the initial recovery deadline: %s', async (src) => {
    w.localStorage.setItem('frontaliere_ads_consent', 'granted');
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog')).toBeNull();
    const script = w.document.createElement('script'); script.src = src;
    script.setAttribute('data-ft-script-state', 'retry_wait');
    w.document.head.appendChild(script); script.setAttribute('data-failed', '1');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('dialog')).toBeNull();
    script.setAttribute('data-ft-script-state', 'loaded');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('dialog')).toBeNull();
    script.setAttribute('data-ft-script-state', 'failed');
    await vi.advanceTimersByTimeAsync(250);
    expect(w.document.querySelector('dialog')?.textContent).toContain('Gli annunci non si caricano');
    expect(emit.mock.calls.some(([event, props]) => event === 'ad_reliability_state' && props.reason === 'script_failed')).toBe(true);
  });
  it.each(['script', 'cmp'])('does not cover a merely slow %s download with recovery UI', async (kind) => {
    if (kind === 'script') {
      w.localStorage.setItem('frontaliere_ads_consent', 'granted');
      const script = w.document.createElement('script');
      script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
      script.setAttribute('data-ft-script-state', 'waiting_response'); w.document.head.appendChild(script);
    }
    recovery('clear', kind === 'cmp' ? 'waiting_response' : 'loaded');
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(30000);
    expect(w.document.querySelector('dialog')).toBeNull();
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
  });
  it('never stacks on a Google consent message and removes the promotion on late fill', async () => {
    w.localStorage.setItem('frontaliere_ads_consent', 'denied');
    const el = slot(300); el.setAttribute('data-ad-status', 'unfilled');
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    const promo = w.document.querySelector('.ft-recovery-promo');
    expect(promo).not.toBeNull();
    expect(promo?.textContent).toContain('Lavoro in Svizzera? Lo cerchiamo noi per te.');
    expect(promo?.textContent).toContain('Troviamo le offerte adatte al tuo mestiere e prepariamo le candidature per te.');
    expect(promo?.textContent).toContain('Scopri come funziona');
    expect(promo?.textContent).not.toMatch(/automatizza|intelligenza artificiale|su misura/i);
    el.setAttribute('data-ad-status', 'filled');
    await vi.advanceTimersByTimeAsync(200);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
  });
  it('leaves a working Safari-like filled page free of popup and fallback', async () => {
    const el = slot(366); el.setAttribute('data-ad-status', 'filled');
    recovery('blocked'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(30000);
    expect(w.document.querySelector('dialog')).toBeNull();
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
  });
  it('degrades without dialog or MutationObserver and still removes fallback on late fill', async () => {
    w.MutationObserver = undefined; w.HTMLDialogElement = undefined;
    const intervals = vi.spyOn(w, 'setInterval');
    recovery(); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('dialog')).toBeNull();
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
    slot(300).setAttribute('data-ad-status', 'filled');
    await vi.advanceTimersByTimeAsync(1200);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
    recovery();
    const filled = w.document.querySelector('ins[data-ad-status="filled"]'); filled.remove();
    w.history.pushState(null, '', '/another-article/');
    await vi.advanceTimersByTimeAsync(15000);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
    expect(intervals).toHaveBeenCalledOnce();
  });
  it('rechecks a late fill on foreground even when background timers did not run', async () => {
    w.MutationObserver = undefined; w.HTMLDialogElement = undefined;
    let visibility = 'visible';
    Object.defineProperty(w.document, 'visibilityState', { configurable: true, get: () => visibility });
    const nativeTimeout = w.setTimeout.bind(w);
    w.setTimeout = (callback: any, delay = 0, ...args: any[]) => nativeTimeout(callback, visibility === 'hidden' ? 60000 : delay, ...args);
    recovery(); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    expect(w.document.querySelector('.ft-recovery-promo')).not.toBeNull();
    visibility = 'hidden'; w.document.dispatchEvent(new w.Event('visibilitychange'));
    slot(300).setAttribute('data-ad-status', 'filled');
    // No timer advancement here models a throttled background tab.
    visibility = 'visible'; w.document.dispatchEvent(new w.Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(150);
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
  });
  it('does not cover an existing Google consent message', async () => {
    const message = w.document.createElement('div'); message.className = 'fc-consent-root'; w.document.body.append(message);
    recovery('blocked'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(30000);
    expect(w.document.querySelector('dialog')).toBeNull();
    expect(w.document.querySelector('.ft-recovery-promo')).toBeNull();
  });
  it('reopens Google consent from a neutral script recovery without changing the stored decision', async () => {
    const show = vi.fn(); w.googlefc = { showRevocationMessage: show };
    w.localStorage.setItem('frontaliere_ads_consent', 'denied');
    const failedScript = w.document.createElement('script');
    failedScript.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
    failedScript.setAttribute('data-failed', '1');
    failedScript.setAttribute('data-ft-script-state', 'failed');
    w.document.head.append(failedScript);
    recovery('clear', 'loaded'); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(13000);
    const dialog = w.document.querySelector('dialog[open]');
    expect(dialog?.textContent).toContain('Gli annunci non si caricano');
    const preferences = Array.from(w.document.querySelectorAll('dialog button')).find((el: any) => el.textContent === 'Apri le preferenze privacy') as HTMLButtonElement;
    expect(preferences).toBeTruthy(); preferences.click();
    expect(show).toHaveBeenCalledOnce();
    expect(w.localStorage.getItem('frontaliere_ads_consent')).toBe('denied');
  });
});
