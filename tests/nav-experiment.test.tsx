/**
 * nav-v1 (services/navExperiment.ts): who is enrolled, in which arm, and when a
 * job link may be left to the browser. The HEAD probe is the real one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rc = vi.hoisted(() => ({ values: {} as Record<string, string>, fails: false, reads: [] as string[] }));
vi.mock('@/services/firebase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/firebase')>()),
  getConfigValue: vi.fn(async (key: string) => {
    rc.reads.push(key);
    if (rc.fails) throw new Error('unreachable');
    return rc.values[key] ?? '';
  }),
}));

const autologin = vi.hoisted(() => ({ inFlight: false }));
vi.mock('@/services/newsletterAutologinSignal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/newsletterAutologinSignal')>()),
  isNewsletterAutologinInFlight: () => autologin.inFlight,
}));

import { Analytics } from '@/services/analytics';
import {
  followsPublishedPage,
  loadNavArm,
  opensJobsAsDocuments,
  resetNavExperimentForTests,
  resolveNavArm,
  watchJobLink,
} from '@/services/navExperiment';

const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const PAGE = '/cerca-lavoro-ticino/magazziniere-esempio-chiasso/';
const HALF = '{"control":50,"document":50}';
const setAdExperiment = vi.mocked(Analytics.setAdExperiment);
const canLeaveDocument = vi.mocked(Analytics.canLeaveDocument);
const fetchMock = vi.fn();
let phone = true;
let userAgent = PHONE_UA;

/** Every observed link is in view at once. */
class InView {
  constructor(private readonly callback: (entries: unknown[], self: InView) => void) {}
  observe(target: Element) { this.callback([{ isIntersecting: true, target }], this); }
  unobserve() {}
  disconnect() {}
}

function link(href: string, parent: Element = document.body, className = ''): HTMLAnchorElement {
  const anchor = document.createElement('a');
  anchor.setAttribute('href', href);
  anchor.className = className;
  parent.appendChild(anchor);
  return anchor;
}

const enable = (arms: string, extra: Record<string, string> = {}) => {
  rc.values = { ADS_NAV_EXPERIMENT_ENABLED: 'true', ADS_NAV_EXPERIMENT_ARMS: arms, ...extra };
};
const published = async (anchor: HTMLAnchorElement) => {
  watchJobLink(anchor);
  await vi.waitFor(() => expect(followsPublishedPage(anchor)).toBe(true));
};

beforeEach(() => {
  resetNavExperimentForTests();
  localStorage.clear();
  document.body.innerHTML = '';
  window.history.replaceState({}, '', '/cerca-lavoro-ticino/');
  rc.values = {};
  rc.fails = false;
  rc.reads = [];
  phone = true;
  userAgent = PHONE_UA;
  autologin.inFlight = false;
  setAdExperiment.mockReset();
  canLeaveDocument.mockReset();
  canLeaveDocument.mockReturnValue(true);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: unknown) => ({ ok: true, url: String(url) }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('IntersectionObserver', InView);
  vi.spyOn(navigator, 'userAgent', 'get').mockImplementation(() => userAgent);
  vi.mocked(window.matchMedia).mockImplementation((query) => ({
    matches: phone && query === '(max-width: 767px)',
    media: query,
  }) as MediaQueryList);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('enrolment', () => {
  async function expectNobody() {
    expect(await loadNavArm()).toBeNull();
    expect(setAdExperiment).not.toHaveBeenCalled();
    expect(opensJobsAsDocuments()).toBe(false);
  }

  it.each([
    ['nothing in Remote Config', {}],
    ['enabled false', { ADS_NAV_EXPERIMENT_ENABLED: 'false', ADS_NAV_EXPERIMENT_ARMS: HALF }],
    ['enabled not the word true', { ADS_NAV_EXPERIMENT_ENABLED: '1', ADS_NAV_EXPERIMENT_ARMS: HALF }],
  ])('is off with %s, and writes no visitor id', async (_case, values) => {
    rc.values = values;
    await expectNobody();
    expect(localStorage.length).toBe(0);
  });

  it('is off when Remote Config cannot be reached', async () => {
    rc.fails = true;
    await expectNobody();
  });

  it.each([
    ['arms not JSON', 'x', ''],
    ['arms not an object', '[1]', ''],
    ['an unknown arm', '{"document":50,"spa":50}', ''],
    ['a negative weight', '{"control":-1,"document":2}', ''],
    ['no weight at all', '{"control":0}', ''],
    ['no arms', '', ''],
    ['an unknown forced arm', HALF, 'spa'],
  ])('enrols nobody with %s', async (_case, arms, force) => {
    enable(arms, { ADS_NAV_EXPERIMENT_FORCE: force });
    await expectNobody();
  });

  it.each(['control', 'document'])('tags the `%s` arm before any tap', async (arm) => {
    enable(`{"${arm}":100}`);
    expect(await loadNavArm()).toBe(arm);
    expect(setAdExperiment).toHaveBeenCalledExactlyOnceWith(`nav-v1:${arm}`);
  });

  it('forces the arm only while enabled', async () => {
    enable('{"control":100}', { ADS_NAV_EXPERIMENT_FORCE: 'document' });
    expect(await loadNavArm()).toBe('document');
    expect(resolveNavArm({ enabled: 'false', force: 'document', visitorId: 'a' })).toBeNull();
  });

  it('keeps the arm of a visitor across documents, with both arms in use', async () => {
    enable(HALF);
    const first = await loadNavArm();
    resetNavExperimentForTests();
    expect(await loadNavArm()).toBe(first);

    const arms = Array.from({ length: 400 }, (_, i) => resolveNavArm({ enabled: 'true', arms: HALF, visitorId: `visitor-${i}` }));
    const inDocument = arms.filter((arm) => arm === 'document').length;
    expect(inDocument).toBeGreaterThan(160);
    expect(inDocument).toBeLessThan(240);
    expect(arms.filter((arm) => arm === 'control').length).toBe(400 - inDocument);
  });

  it('leaves wide screens out without reading Remote Config', async () => {
    enable('{"document":100}');
    phone = false;
    await expectNobody();
    expect(rc.reads).toEqual([]);
  });

  it('leaves bots out', async () => {
    enable('{"document":100}');
    userAgent = 'Mozilla/5.0 (Linux; Android 6.0.1) AppleWebKit/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
    await expectNobody();
  });

  it('leaves ad-free subscribers out', async () => {
    enable('{"document":100}');
    localStorage.setItem('reader_noads_active', 'true');
    await expectNobody();
  });

  it('enrols nobody, without throwing, when storage is denied', async () => {
    enable(HALF);
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    await expectNobody();
  });
});

describe('leaving a job link to the browser', () => {
  beforeEach(async () => {
    enable('{"document":100}');
    await loadNavArm();
  });

  it('does so for a page the probe found published', async () => {
    await published(link(PAGE));
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(PAGE), expect.objectContaining({ method: 'HEAD' }));
  });

  it('does not for a page that is not published', async () => {
    fetchMock.mockResolvedValue({ ok: false, url: '' });
    const anchor = link(PAGE);
    watchJobLink(anchor);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(followsPublishedPage(anchor)).toBe(false);
  });

  it('does not while the answer is unknown', () => {
    expect(followsPublishedPage(link(PAGE))).toBe(false);
  });

  it('does not remember the page on screen as a job page', async () => {
    const card = link('/cerca-lavoro-ticino/');
    watchJobLink(card);
    window.history.replaceState({}, '', PAGE);
    expect(followsPublishedPage(card)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not for the page on screen', async () => {
    const anchor = link(PAGE);
    await published(anchor);
    window.history.replaceState({}, '', PAGE);
    expect(followsPublishedPage(anchor)).toBe(false);
  });

  it('does not while events could not leave with the page', async () => {
    const anchor = link(PAGE);
    await published(anchor);
    canLeaveDocument.mockReturnValue(false);
    expect(followsPublishedPage(anchor)).toBe(false);
  });

  it('does not while an email-link sign-in is in flight', async () => {
    const anchor = link(PAGE);
    await published(anchor);
    autologin.inFlight = true;
    expect(followsPublishedPage(anchor)).toBe(false);
  });

  it('does so for a card of the prerendered list, and only there', () => {
    const main = document.createElement('main');
    main.className = 'seo-static-content job-board-static-content';
    document.body.appendChild(main);
    expect(followsPublishedPage(link(PAGE, main, 'jc-link'))).toBe(true);
    expect(followsPublishedPage(link(PAGE, main))).toBe(false);
    expect(followsPublishedPage(link(PAGE, document.body, 'jc-link'))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never does in the control arm', async () => {
    resetNavExperimentForTests();
    enable('{"control":100}');
    await loadNavArm();
    const main = document.createElement('main');
    main.className = 'seo-static-content job-board-static-content';
    document.body.appendChild(main);
    expect(followsPublishedPage(link(PAGE, main, 'jc-link'))).toBe(false);
  });
});
