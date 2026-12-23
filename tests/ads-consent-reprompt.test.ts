// @vitest-environment jsdom
/**
 * Consent message shown again after a refusal: when (services/adsConsentReprompt.ts)
 * and how (services/adsConsentRepromptRunner.ts). Fake clock, fake Funding
 * Choices and TCF API.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const track = vi.fn();
let remoteConfig: Record<string, string> = {};
const fetchAndActivate = vi.fn(async () => true);
let routeTab: Record<string, unknown> = { activeTab: 'job-board' };

vi.mock('@/services/analytics', () => ({ Analytics: { trackAdsConsentReprompt: (...args: unknown[]) => track(...args) } }));
vi.mock('@/services/firebase', () => ({
  fetchAndActivate: () => fetchAndActivate(),
  getPublicConfigValue: async (key: string) => remoteConfig[key] ?? null,
}));
let routeByPath: Record<string, Record<string, unknown>> = {};
vi.mock('@/services/router', () => ({ parsePath: (path: string) => ({ route: routeByPath[path] ?? routeTab }) }));

import {
  ADS_REPROMPT_STATE_KEY,
  claimAdsReprompt,
  isAdsRepromptAddress,
  isAdsRepromptDue,
  isAdsRepromptRoute,
  isAdsRepromptScreenBusy,
  isAdsRepromptStepTarget,
  markAdsRepromptAsked,
  parseAdsRepromptConfig,
  readAdsRepromptState,
  recordAdsRepromptVisit,
  touchAdsRepromptVisit,
} from '@/services/adsConsentReprompt';
import { startAdsConsentReprompt, type AdsRepromptRunner } from '@/services/adsConsentRepromptRunner';
import { ADS_CONSENT_CHANGE_EVENT } from '@/services/adsConsent';
import { getActiveSlotId, releaseSlot, requestSlot, POPUP_PRIORITY } from '@/services/popupQueue';
import SkeletonFallback, { SkeletonJobBoard, SkeletonJobDetail } from '@/components/shared/Skeletons';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 0, 10, 9, 0, 0);
const ON = parseAdsRepromptConfig('on', '0', '168');

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
};
const brokenStorage = {
  getItem: () => { throw new Error('blocked'); },
  setItem: () => { throw new Error('blocked'); },
};

describe('when to ask again', () => {
  let storage: ReturnType<typeof memoryStorage>;
  const visit = (at: number) => recordAdsRepromptVisit(storage, 'denied', at)!;
  const due = (at: number, config = ON) => isAdsRepromptDue(visit(at), config, at);

  beforeEach(() => { storage = memoryStorage(); });

  it('does not ask a minute after the refusal, nor in another tab of the same visit', () => {
    expect(due(START)).toBe(false);
    expect(due(START + MINUTE)).toBe(false);
    // Another tab reads the same state, however long the visit lasts.
    expect(due(START + 25 * MINUTE)).toBe(false);
    expect(due(START + 50 * MINUTE)).toBe(false);
    expect(due(START + 75 * MINUTE)).toBe(false);
  });

  it('asks on the first visit after 30 minutes away', () => {
    visit(START);
    expect(due(START + 29 * MINUTE)).toBe(false);
    expect(due(START + 59 * MINUTE)).toBe(true);
  });

  it('asks a visitor who refused before this code existed, using the stored decision time', () => {
    storage.setItem('frontaliere_ads_consent_decision_at', String(START - DAY));
    expect(due(START)).toBe(true);
    storage = memoryStorage();
    storage.setItem('frontaliere_ads_consent_decision_at', String(START - 5 * MINUTE));
    expect(due(START)).toBe(false);
  });

  it('counts activity inside a page, but not the hiding of an idle tab', () => {
    visit(START);
    touchAdsRepromptVisit(storage, START + 20 * MINUTE);
    expect(due(START + 40 * MINUTE)).toBe(false);

    storage = memoryStorage();
    visit(START);
    touchAdsRepromptVisit(storage, START + 2 * HOUR, false);
    expect(due(START + 2 * HOUR + MINUTE)).toBe(true);
  });

  it('waits 7 days after a re-ask, then asks once more', () => {
    visit(START);
    expect(due(START + HOUR)).toBe(true);
    claimAdsReprompt(storage, START + HOUR);
    markAdsRepromptAsked(storage, START + HOUR);
    expect(due(START + HOUR + MINUTE)).toBe(false);
    expect(due(START + DAY)).toBe(false);
    expect(due(START + 7 * DAY)).toBe(false);
    expect(due(START + 7 * DAY + 2 * HOUR)).toBe(true);
  });

  it('gives each visit one attempt, shared by the tabs', () => {
    visit(START);
    expect(due(START + HOUR)).toBe(true);
    expect(claimAdsReprompt(storage, START + HOUR)).toBe(true);
    // The message did not load: nothing else is recorded, and the visit is spent.
    expect(due(START + HOUR + MINUTE)).toBe(false);
    expect(due(START + 2 * HOUR)).toBe(true);
  });

  it('takes both intervals from the configuration', () => {
    const config = parseAdsRepromptConfig('on', '24', '0');
    visit(START);
    expect(due(START + 2 * HOUR, config)).toBe(false);
    expect(due(START + 25 * HOUR, config)).toBe(true);
    claimAdsReprompt(storage, START + 25 * HOUR);
    markAdsRepromptAsked(storage, START + 25 * HOUR);
    expect(due(START + 25 * HOUR + MINUTE, config)).toBe(false);
    expect(due(START + 27 * HOUR, config)).toBe(true);
  });

  it('is off unless the flag says on, and keeps the hours within sense', () => {
    for (const flag of [null, '', 'off', 'true', '1']) expect(parseAdsRepromptConfig(flag, '0', '1').enabled).toBe(false);
    expect(parseAdsRepromptConfig(' ON ', null, null)).toEqual({ enabled: true, firstMs: 0, repeatMs: 7 * DAY });
    expect(parseAdsRepromptConfig('on', '-5', 'sette')).toEqual({ enabled: true, firstMs: 0, repeatMs: 7 * DAY });
    expect(parseAdsRepromptConfig('on', '1e9', 'Infinity')).toEqual({ enabled: true, firstMs: 365 * DAY, repeatMs: 7 * DAY });
    visit(START);
    expect(due(START + HOUR, parseAdsRepromptConfig('off', '0', '168'))).toBe(false);
  });

  it('leaves alone who accepted or has not answered, and forgets an old refusal', () => {
    for (const consent of ['granted', null] as const) {
      expect(recordAdsRepromptVisit(storage, consent, START)).toBeNull();
      expect(storage.getItem(ADS_REPROMPT_STATE_KEY)).toBeNull();
    }
    visit(START);
    expect(recordAdsRepromptVisit(storage, 'granted', START + HOUR)).toBeNull();
    expect(readAdsRepromptState(storage)).not.toHaveProperty('refusedAt');
    // Refusing again later is a new refusal: not in the same visit.
    expect(due(START + 2 * HOUR)).toBe(false);
  });

  describe('a new "no" after a "yes"', () => {
    const decide = (at: number) => storage.setItem('frontaliere_ads_consent_decision_at', String(at));
    const askedOnce = () => {
      decide(START);
      visit(START);
      expect(due(START + HOUR)).toBe(true);
      claimAdsReprompt(storage, START + HOUR);
      markAdsRepromptAsked(storage, START + HOUR);
    };
    const expectSevenDaysFrom = (refusal: number) => {
      expect(due(refusal + HOUR)).toBe(false);
      expect(due(refusal + 2 * DAY)).toBe(false);
      expect(due(refusal + 7 * DAY + 2 * HOUR)).toBe(true);
    };

    it('restarts the 7 days from the new refusal', () => {
      askedOnce();
      decide(START + 30 * DAY);
      recordAdsRepromptVisit(storage, 'granted', START + 30 * DAY);
      decide(START + 31 * DAY);
      visit(START + 31 * DAY);
      expectSevenDaysFrom(START + 31 * DAY);
    });

    it('does so when the "yes" was given where nothing was watching', () => {
      askedOnce();
      decide(START + 31 * DAY);
      visit(START + 31 * DAY);
      expectSevenDaysFrom(START + 31 * DAY);
    });

    it('keeps a first refusal first when its timestamp moves by milliseconds', () => {
      decide(START);
      visit(START);
      decide(START + 3);
      expect(due(START + HOUR)).toBe(true);
    });
  });

  it('never asks when the browser storage is unavailable', () => {
    expect(readAdsRepromptState(brokenStorage)).toBeUndefined();
    expect(recordAdsRepromptVisit(brokenStorage, 'denied', START)).toBeNull();
    expect(claimAdsReprompt(brokenStorage, START)).toBe(false);
    expect(() => touchAdsRepromptVisit(brokenStorage, START)).not.toThrow();
  });
});

describe('where it must not open', () => {
  beforeEach(() => { document.body.innerHTML = ''; delete (window as { __ftOfferwallGate?: unknown }).__ftOfferwallGate; });

  it('allows only public browsing sections', () => {
    for (const activeTab of ['job-board', 'calculator', 'blog', 'stats']) expect(isAdsRepromptRoute({ activeTab })).toBe(true);
    for (const activeTab of ['privacy', 'profile', 'subscribe', 'data-deletion', 'contact', 'consulting', 'feedback',
      'petition', 'publish', 'publisher-dashboard', 'direct-employer-apply', 'newsletter-preferences',
      'email-confirmed', 'admin', 'journalist-dashboard', 'followed-companies', 'something-new']) {
      expect(isAdsRepromptRoute({ activeTab }), activeTab).toBe(false);
    }
    expect(isAdsRepromptRoute({ activeTab: 'job-board', applicationConciergeLocale: 'it' })).toBe(false);
    expect(isAdsRepromptRoute({ activeTab: 'job-board', pasteLinkApplicationLocale: 'it' })).toBe(false);
  });

  it('rejects addresses with access codes, email links and payment returns', () => {
    const base = 'https://frontaliereticino.ch/cerca-lavoro-ticino/';
    expect(isAdsRepromptAddress(base)).toBe(true);
    expect(isAdsRepromptAddress(`${base}?utm_source=x&gclid=1&q=infermiere&page=2`)).toBe(true);
    for (const suffix of ['?ac=1&ne=a%40b.ch', '?ne=a%40b.ch', '?token=abc', '?oobCode=abc&mode=signIn', '?code=1&state=2',
      '?assisted_application_order_id=9', '?application_concierge_payment_return=1', '?spontanea=1', '#access_token=abc']) {
      expect(isAdsRepromptAddress(base + suffix), suffix).toBe(false);
    }
  });

  it.each([
    ['sign-in modal', '<div role="dialog" aria-modal="true">Accedi</div>'],
    ['application form', '<div role="dialog" aria-modal="false"><input type="text"></div>'],
    ['password field', '<form><input type="password"></form>'],
    ['CV upload', '<form><input type="file"></form>'],
    ['SumUp checkout', '<iframe src="https://gateway.sumup.com/x"></iframe>'],
    ['Stripe checkout', '<iframe src="https://js.stripe.com/x"></iframe>'],
    ['rewarded video dialog', '<div role="dialog" aria-modal="true">Video</div>'],
    ['offerwall', '<div class="fc-monetization-dialog-container">x</div>'],
    ['Google One Tap', '<div id="credential_picker_container"></div>'],
    ['sign-in gate inside a job page, even below the fold', '<div style="position:absolute;top:5000px"><div id="job-auth-gate" role="region"><button>Accedi</button></div></div>'],
  ])('sees a %s on screen', (_name, html) => {
    expect(isAdsRepromptScreenBusy(document)).toBe(false);
    document.body.innerHTML = html;
    expect(isAdsRepromptScreenBusy(document)).toBe(true);
  });

  it('ignores hidden dialogs, bottom prompts and the consent message itself', () => {
    document.body.innerHTML = '<div style="display:none"><div role="dialog" aria-modal="true">x</div></div>'
      + '<div role="dialog" aria-modal="false"><button>Attiva avviso</button></div>'
      + '<div class="fc-consent-root"><div role="dialog" aria-modal="true">CMP</div></div>';
    expect(isAdsRepromptScreenBusy(document)).toBe(false);
  });

  it('ignores a hidden job gate and the newsletter box present on most pages', () => {
    document.body.innerHTML = '<div hidden><div id="job-auth-gate">x</div></div>'
      + '<form><input type="email"><button>Iscriviti</button></form>';
    expect(isAdsRepromptScreenBusy(document)).toBe(false);
  });

  it('counts a released offerwall and a field being typed in', () => {
    (window as { __ftOfferwallGate?: unknown }).__ftOfferwallGate = { state: 'released' };
    expect(isAdsRepromptScreenBusy(document)).toBe(true);
    delete (window as { __ftOfferwallGate?: unknown }).__ftOfferwallGate;
    document.body.innerHTML = '<input type="email">';
    expect(isAdsRepromptScreenBusy(document)).toBe(false);
    document.querySelector('input')!.focus();
    expect(isAdsRepromptScreenBusy(document)).toBe(true);
  });

  it('treats a click on a control, not on text, as the possible start of a step', () => {
    document.body.innerHTML = '<p>testo</p><button><span>Candidati</span></button><input>';
    expect(isAdsRepromptStepTarget(document.querySelector('p'), 'click')).toBe(false);
    expect(isAdsRepromptStepTarget(document.querySelector('span'), 'click')).toBe(true);
    expect(isAdsRepromptStepTarget(document.querySelector('button'), 'focusin')).toBe(false);
    expect(isAdsRepromptStepTarget(document.querySelector('input'), 'focusin')).toBe(true);
  });
});

describe('showing the message', () => {
  let runner: AdsRepromptRunner | null = null;
  let tcf: Array<(data: unknown, ok: boolean) => void> = [];
  const showRevocationMessage = vi.fn(() => {
    const root = document.createElement('div');
    root.className = 'fc-consent-root';
    document.body.appendChild(root);
    emitTcf({ eventStatus: 'cmpuishown' });
  });
  const emitTcf = (data: Record<string, unknown>) => tcf.forEach((listener) => listener(data, true));
  const closeMessage = () => document.querySelector('.fc-consent-root')?.remove();
  const answer = (consent: boolean) => {
    if (consent) {
      // The bridge records the grant before any later TCF listener runs.
      window.localStorage.setItem('frontaliere_ads_consent', 'granted');
      window.dispatchEvent(new CustomEvent(ADS_CONSENT_CHANGE_EVENT, { detail: 'granted' }));
    }
    emitTcf({ eventStatus: 'useractioncomplete', gdprApplies: true, purpose: { consents: { 1: consent } } });
    closeMessage();
  };
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const open = async (landing = window.location.href) => {
    runner?.stop();
    runner = startAdsConsentReprompt(landing);
    runner.enterPage();
    await advance(4000);
  };
  const outcomes = () => track.mock.calls.map(([outcome]) => outcome);
  const state = () => readAdsRepromptState(window.localStorage)!;
  /** Refused in an earlier visit. */
  const refusedYesterday = () => {
    window.localStorage.setItem('frontaliere_ads_consent', 'denied');
    window.localStorage.setItem('frontaliere_ads_consent_decision_at', String(Date.now() - DAY));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    window.localStorage.clear();
    delete (window as { __ftAdsConsentDecision?: unknown }).__ftAdsConsentDecision;
    delete (window as { __ftAdsConsentDecisionAt?: unknown }).__ftAdsConsentDecisionAt;
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/cerca-lavoro-ticino/');
    routeTab = { activeTab: 'job-board' };
    routeByPath = {};
    remoteConfig = { ADS_CONSENT_REPROMPT: 'on' };
    tcf = [];
    track.mockClear();
    fetchAndActivate.mockClear();
    showRevocationMessage.mockClear();
    Object.defineProperty(navigator, 'webdriver', { configurable: true, value: false });
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15) Mobile Safari/537.36');
    (window as unknown as { googlefc: unknown }).googlefc = { showRevocationMessage };
    (window as unknown as { __tcfapi: unknown }).__tcfapi = (command: string, _v: number, callback: (data: unknown, ok: boolean) => void) => {
      if (command !== 'addEventListener') return;
      tcf.push(callback);
      // The API replays the current state to a new listener.
      callback({ eventStatus: 'useractioncomplete', gdprApplies: true, purpose: { consents: { 1: false } } }, true);
    };
  });

  afterEach(() => {
    runner?.stop();
    runner = null;
    releaseSlot('ads-consent-reprompt');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('opens Google\'s message once on the next visit, and a second "no" holds for 7 days', async () => {
    refusedYesterday();
    await open();
    expect(fetchAndActivate).toHaveBeenCalled();
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
    expect(outcomes()).toEqual(['shown']);
    expect(getActiveSlotId()).toBe('ads-consent-reprompt');
    answer(false);
    await advance(3000);
    expect(outcomes()).toEqual(['shown', 'refused']);
    expect(getActiveSlotId()).toBeNull();

    await vi.advanceTimersByTimeAsync(DAY);
    await open();
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(7 * DAY);
    await open();
    expect(showRevocationMessage).toHaveBeenCalledTimes(2);
  });

  it('reports an acceptance and never asks that visitor again', async () => {
    refusedYesterday();
    await open();
    answer(true);
    await advance(3000);
    expect(track.mock.calls).toEqual([['shown', 'denied'], ['accepted', 'granted']]);
    await vi.advanceTimersByTimeAsync(30 * DAY);
    await open();
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
  });

  it('reports a message closed without an answer, which also holds for 7 days', async () => {
    refusedYesterday();
    await open();
    closeMessage();
    await advance(3000);
    expect(outcomes()).toEqual(['shown', 'dismissed']);
    expect(window.localStorage.getItem('frontaliere_ads_consent')).toBe('denied');
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    await open();
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
  });

  it('counts a "no" given on another surface as a new refusal', async () => {
    refusedYesterday();
    routeTab = { activeTab: 'privacy' };
    await open();
    showRevocationMessage();
    showRevocationMessage.mockClear();
    answer(false);
    expect(state().askedAt).toBe(Date.now());
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    routeTab = { activeTab: 'job-board' };
    await open();
    expect(showRevocationMessage).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([]);
  });

  it.each([
    ['the switch is off', () => { remoteConfig = {}; }],
    ['the visitor accepted', () => { window.localStorage.setItem('frontaliere_ads_consent', 'granted'); }],
    ['the visitor has not answered', () => { window.localStorage.removeItem('frontaliere_ads_consent'); }],
    ['the section is personal', () => { routeTab = { activeTab: 'profile' }; }],
    ['the address carries a code', () => { window.history.replaceState(null, '', '/cerca-lavoro-ticino/?token=abc'); }],
    ['a sign-in modal is open', () => { document.body.innerHTML = '<div role="dialog" aria-modal="true">x</div>'; }],
    ['a sign-in gate holds the popup queue', () => { requestSlot('gate', POPUP_PRIORITY.AUTH_GATE); }],
    ['the job page shows its sign-in gate', () => { document.body.innerHTML = '<div id="job-auth-gate"><button>Accedi</button></div>'; }],
    ['the page is one job, its sign-in section not there yet', () => { routeTab = { activeTab: 'job-board', jobSlug: 'infermiere-lugano' }; }],
    ['the reader paid for no ads', () => { window.localStorage.setItem('reader_noads_active', 'true'); }],
    ['the visitor is a robot', () => { Object.defineProperty(navigator, 'webdriver', { configurable: true, value: true }); }],
    ['Funding Choices never loads', () => { (window as unknown as { googlefc: unknown }).googlefc = {}; }],
  ])('does nothing when %s', async (_name, arrange) => {
    refusedYesterday();
    arrange();
    await open();
    await advance(30_000);
    releaseSlot('gate');
    expect(showRevocationMessage).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([]);
  });

  it('asks on the job list a visitor who landed on one job', async () => {
    refusedYesterday();
    const landing = '/cerca-lavoro-ticino/infermiere-lugano/';
    routeByPath[landing] = { activeTab: 'job-board', jobSlug: 'infermiere-lugano' };
    window.history.pushState(null, '', landing);
    await open(`${window.location.origin}${landing}`);
    await advance(30_000);
    expect(showRevocationMessage).not.toHaveBeenCalled();
    window.history.pushState(null, '', '/cerca-lavoro-ticino/');
    runner!.enterPage();
    await advance(5000);
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
  });

  it('does not queue the message for a Funding Choices that loads late', async () => {
    refusedYesterday();
    const googlefc: { callbackQueue?: unknown[] } = {};
    (window as unknown as { googlefc: unknown }).googlefc = googlefc;
    await open();
    await advance(30_000);
    expect(googlefc.callbackQueue).toBeUndefined();
  });

  it.each([
    ['an email link', '/cerca-lavoro-ticino/?ac=code&ne=a%40b.ch', 'job-board'],
    ['a payment return', '/cerca-lavoro-ticino/infermiere/?application_concierge_payment_return=1', 'job-board'],
    ['a personal section', '/preferenze-newsletter/', 'newsletter-preferences'],
  ])('leaves the whole document alone after landing from %s', async (_name, landing, activeTab) => {
    refusedYesterday();
    routeByPath[landing.split('?')[0]] = { activeTab };
    // The sign-in or the payment has already moved the visitor elsewhere.
    window.history.pushState(null, '', '/cerca-lavoro-ticino/altro/');
    await open(`${window.location.origin}${landing}`);
    window.history.pushState(null, '', '/calcola-stipendio/');
    runner!.enterPage();
    await advance(30_000);
    expect(showRevocationMessage).not.toHaveBeenCalled();
    // The next document load is not concerned.
    await open();
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
  });

  it('waits for a page still loading, and gives it up if the sign-in gate is what loads', async () => {
    refusedYesterday();
    document.body.innerHTML = renderToStaticMarkup(createElement(SkeletonJobDetail));
    await open();
    await advance(5000);
    expect(showRevocationMessage).not.toHaveBeenCalled();
    document.body.innerHTML = '<div id="job-auth-gate"><button>Accedi</button></div>';
    await advance(30_000);
    expect(showRevocationMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['the job list', SkeletonJobBoard],
    ['a section still downloading', SkeletonFallback],
  ])('asks only after the skeleton of %s is gone', async (_name, Skeleton) => {
    refusedYesterday();
    document.body.innerHTML = renderToStaticMarkup(createElement(Skeleton));
    await open();
    expect(showRevocationMessage).not.toHaveBeenCalled();
    document.body.innerHTML = '<h1>Annuncio</h1>';
    await advance(2000);
    expect(showRevocationMessage).not.toHaveBeenCalled();
    await advance(2000);
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
  });

  it('gives the page up after a click on a control, and asks on the next page', async () => {
    refusedYesterday();
    document.body.innerHTML = '<button>Candidati</button>';
    runner = startAdsConsentReprompt(window.location.href);
    runner.enterPage();
    await advance(1000);
    document.querySelector('button')!.click();
    await advance(30_000);
    expect(showRevocationMessage).not.toHaveBeenCalled();
    window.history.pushState(null, '', '/cerca-lavoro-ticino/altro/');
    runner.enterPage();
    await advance(4000);
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
  });

  it('gives the page up when a step appears while it waits', async () => {
    refusedYesterday();
    runner = startAdsConsentReprompt(window.location.href);
    runner.enterPage();
    await advance(1000);
    document.body.innerHTML = '<div role="dialog" aria-modal="true">x</div>';
    await advance(400);
    document.body.innerHTML = '';
    await advance(30_000);
    expect(showRevocationMessage).not.toHaveBeenCalled();
  });

  it('opens in one tab only', async () => {
    refusedYesterday();
    const other = startAdsConsentReprompt(window.location.href);
    runner = startAdsConsentReprompt(window.location.href);
    runner.enterPage();
    other.enterPage();
    await advance(5000);
    other.stop();
    expect(showRevocationMessage).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when the message never appears, and tries again on a later visit', async () => {
    refusedYesterday();
    showRevocationMessage.mockImplementationOnce(() => {});
    await open();
    await advance(30_000);
    expect(outcomes()).toEqual([]);
    expect(getActiveSlotId()).toBeNull();
    await vi.advanceTimersByTimeAsync(HOUR);
    await open();
    expect(outcomes()).toEqual(['shown']);
  });
});
