/**
 * listend-v1 (services/jobListEndExperiment.ts): which unit closes a job list,
 * who is enrolled, and what `ad_exp` says when nav-v1 runs too.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/AdSenseBanner', () => ({
  default: (props: Record<string, unknown>) => {
    rendered.units.push(String(props.adSlot));
    return <div data-testid="ad" data-props={JSON.stringify(props)} />;
  },
}));

const rendered = vi.hoisted(() => ({ units: [] as string[] }));

const rc = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  fails: false,
  hangs: false,
  answer: [] as Array<() => void>,
  reads: [] as string[],
}));
vi.mock('@/services/firebase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/firebase')>()),
  getConfigValue: vi.fn(async (key: string) => {
    rc.reads.push(key);
    if (rc.fails) throw new Error('unreachable');
    if (rc.hangs) await new Promise<void>((resolve) => { rc.answer.push(resolve); });
    return rc.values[key] ?? '';
  }),
}));

import JobListEndAd from '@/components/community/JobListEndAd';
import { PUBLIC_CONFIG_KEYS } from '@/functions/src/publicConfigKeys.js';
import { AD_SLOTS, resolveSlotPlaceholderMinHeight } from '@/services/adsenseSlots';
import { Analytics } from '@/services/analytics';
import {
  JOBLIST_END_RC_KEYS,
  prepareJobListEndArm,
  resetJobListEndExperimentForTests,
  resolveJobListEndArm,
} from '@/services/jobListEndExperiment';
import { resetNavExperimentForTests } from '@/services/navExperiment';

const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const BOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const DISPLAY_SLOT = '2143648225';
const displayUnit = AD_SLOTS.JOBLIST_END_DISPLAY as { slot: string };
const REGISTERED_SLOT = displayUnit.slot;
const MULTIPLEX = {
  adSlot: AD_SLOTS.JOBLIST_END_MULTIPLEX.slot,
  adFormat: AD_SLOTS.JOBLIST_END_MULTIPLEX.format,
  className: 'mt-4',
};
const DISPLAY = { adSlot: DISPLAY_SLOT, adFormat: 'auto', className: 'mt-4' };
const setAdExperiment = vi.mocked(Analytics.setAdExperiment);
let phone = false;
let userAgent = PHONE_UA;

const enable = (arms: string, extra: Record<string, string> = {}) => {
  rc.values = { ADS_JOBLIST_END_EXPERIMENT_ENABLED: 'true', ADS_JOBLIST_END_EXPERIMENT_ARMS: arms, ...extra };
};
const banner = (container: HTMLElement) => {
  const ad = container.querySelector('[data-testid="ad"]');
  return ad ? JSON.parse(ad.getAttribute('data-props')!) as Record<string, unknown> : null;
};
/** The arm is asked for first (the board's mount), then the list ends. */
async function shown() {
  await prepareJobListEndArm();
  const view = render(<JobListEndAd className="mt-4" />);
  await act(async () => {});
  return view;
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

beforeEach(() => {
  resetJobListEndExperimentForTests();
  resetNavExperimentForTests();
  localStorage.clear();
  rc.values = {};
  rc.fails = false;
  rc.hangs = false;
  rc.answer = [];
  rc.reads = [];
  rendered.units = [];
  phone = false;
  userAgent = PHONE_UA;
  displayUnit.slot = REGISTERED_SLOT;
  setAdExperiment.mockReset();
  vi.spyOn(navigator, 'userAgent', 'get').mockImplementation(() => userAgent);
  vi.mocked(window.matchMedia).mockImplementation((query) => ({
    matches: phone && query === '(max-width: 767px)',
    media: query,
  }) as MediaQueryList);
});
afterEach(() => {
  cleanup();
  displayUnit.slot = REGISTERED_SLOT;
  vi.restoreAllMocks();
});

describe('without a display unit (empty slot)', () => {
  it('renders the multiplex at once, reads nothing and tags nobody, whatever Remote Config says', async () => {
    displayUnit.slot = '';
    enable('{"display":100}', { ADS_JOBLIST_END_EXPERIMENT_FORCE: 'display' });
    await prepareJobListEndArm();
    const { container } = render(<JobListEndAd className="mt-4" />);
    expect(banner(container)).toEqual(MULTIPLEX);
    expect(rc.reads).toEqual([]);
    expect(setAdExperiment).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });
});

describe('the unit of each arm', () => {
  it('has a display unit in the registry, with the reserve of the unit it borrows', () => {
    expect(AD_SLOTS.JOBLIST_END_DISPLAY.slot).toBe(DISPLAY_SLOT);
    expect(resolveSlotPlaceholderMinHeight(DISPLAY_SLOT, 'auto', undefined, 1400)).toBe(336);
  });

  it.each([
    ['nothing in Remote Config', {}],
    ['enabled false', { ADS_JOBLIST_END_EXPERIMENT_ENABLED: 'false', ADS_JOBLIST_END_EXPERIMENT_ARMS: '{"display":100}' }],
    ['an unknown arm', { ADS_JOBLIST_END_EXPERIMENT_ENABLED: 'true', ADS_JOBLIST_END_EXPERIMENT_ARMS: '{"native":100}' }],
  ])('keeps the multiplex and tags nobody with %s', async (_case, values) => {
    rc.values = values;
    const { container } = await shown();
    expect(banner(container)).toEqual(MULTIPLEX);
    expect(setAdExperiment).not.toHaveBeenCalled();
    // Off writes no visitor id.
    if (rc.values.ADS_JOBLIST_END_EXPERIMENT_ENABLED !== 'true') expect(localStorage.length).toBe(0);
  });

  it('keeps the multiplex when Remote Config cannot be reached', async () => {
    rc.fails = true;
    const { container } = await shown();
    expect(banner(container)).toEqual(MULTIPLEX);
    expect(setAdExperiment).not.toHaveBeenCalled();
  });

  it.each([
    ['control', MULTIPLEX],
    ['display', DISPLAY],
  ])('shows the `%s` arm its unit and tags it', async (arm, expected) => {
    enable(`{"${arm}":100}`);
    const { container } = await shown();
    expect(banner(container)).toEqual(expected);
    await vi.waitFor(() => expect(setAdExperiment).toHaveBeenCalledExactlyOnceWith(`listend-v1:${arm}`));
  });

  it.each([
    ['off (the default)', () => {}],
    ['not answering', () => { rc.hangs = true; }],
  ])('starts the multiplex on the first render with Remote Config %s', (_case, become) => {
    become();
    void prepareJobListEndArm();
    const { container } = render(<JobListEndAd className="mt-4" />);
    expect(banner(container)).toEqual(MULTIPLEX);
  });

  it('never swaps a rendered unit: a late `display` answer counts from the next list end on', async () => {
    enable('{"display":100}');
    rc.hangs = true;
    const asked = prepareJobListEndArm();
    const first = render(<JobListEndAd className="mt-4" />);
    await vi.waitFor(() => expect(rc.answer).toHaveLength(Object.keys(JOBLIST_END_RC_KEYS).length));
    rc.answer.forEach((answer) => answer());
    await act(async () => { await asked; });
    first.rerender(<JobListEndAd className="mt-4" />);
    expect(banner(first.container)).toEqual(MULTIPLEX);
    await settle();
    expect(setAdExperiment).not.toHaveBeenCalled();
    expect(banner(render(<JobListEndAd className="mt-4" />).container)).toEqual(DISPLAY);
    expect(banner(first.container)).toEqual(MULTIPLEX);
  });

  it('tags nobody when the arm is known but no list end was rendered', async () => {
    enable('{"display":100}');
    await prepareJobListEndArm();
    await settle();
    expect(setAdExperiment).not.toHaveBeenCalled();
  });

  it('asks once per document and tags once, however many list ends', async () => {
    enable('{"display":100}');
    await shown();
    rc.values = {};
    const second = await shown();
    expect(banner(second.container)).toEqual(DISPLAY);
    await settle();
    expect(rc.reads).toHaveLength(Object.keys(JOBLIST_END_RC_KEYS).length);
    expect(setAdExperiment).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['answered before the list end', true, DISPLAY_SLOT],
    ['answered after it', false, AD_SLOTS.JOBLIST_END_MULTIPLEX.slot],
  ])('on a 1400px desktop keeps one unit, so one reserved height, with the arm %s', async (_case, inTime, slot) => {
    const width = window.innerWidth;
    window.innerWidth = 1400;
    try {
      enable('{"display":100}');
      const asked = prepareJobListEndArm();
      if (inTime) await asked;
      const { container } = render(<JobListEndAd className="mt-4" />);
      const first = container.innerHTML;
      await act(async () => { await asked; });
      await settle();
      // No box of another size before or after the unit: the 600px of the multiplex never turns into 336px.
      expect(container.innerHTML).toBe(first);
      expect(container.childElementCount).toBe(1);
      expect(new Set(rendered.units)).toEqual(new Set([slot]));
    } finally {
      window.innerWidth = width;
    }
  });
});

describe('a list end below the fold', () => {
  let near: () => void = () => {};
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        near = () => { void act(() => { callback([{ isIntersecting: true }]); }); };
      }
      observe() {}
      disconnect() {}
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('takes the arm when it comes near, so a list already there at the first render is enrolled too', async () => {
    enable('{"display":100}');
    // The order of the board: the list end renders, then the mount effect asks.
    const { container } = render(<JobListEndAd className="mt-4" />);
    await act(async () => { await prepareJobListEndArm(); });
    await settle();
    expect(banner(container)).toBeNull();
    expect(setAdExperiment).not.toHaveBeenCalled();
    near();
    await settle();
    expect(banner(container)).toEqual(DISPLAY);
    expect(setAdExperiment).toHaveBeenCalledWith('listend-v1:display');
  });

  it('shows the multiplex and enrols nobody when it is near before the answer', async () => {
    enable('{"display":100}');
    rc.hangs = true;
    void prepareJobListEndArm();
    const { container } = render(<JobListEndAd className="mt-4" />);
    near();
    expect(banner(container)).toEqual(MULTIPLEX);
    await settle();
    expect(setAdExperiment).not.toHaveBeenCalled();
  });

  it('shows the multiplex as it comes near with the flag off', async () => {
    const { container } = render(<JobListEndAd className="mt-4" />);
    await act(async () => { await prepareJobListEndArm(); });
    near();
    expect(banner(container)).toEqual(MULTIPLEX);
    expect(setAdExperiment).not.toHaveBeenCalled();
  });
});

describe('who is in the test', () => {
  it.each([
    ['bots', () => { userAgent = BOT_UA; }],
    ['ad-free subscribers', () => localStorage.setItem('reader_noads_active', 'true')],
  ])('leaves %s out, without reading Remote Config', async (_case, become) => {
    enable('{"display":100}');
    become();
    const { container } = await shown();
    expect(banner(container)).toEqual(MULTIPLEX);
    expect(rc.reads).toEqual([]);
    expect(setAdExperiment).not.toHaveBeenCalled();
  });

  it('splits visitors in two and keeps each one in its arm', () => {
    const draw = (visitorId: string) => resolveJobListEndArm({ enabled: 'true', arms: '{"control":50,"display":50}', visitorId });
    const arms = Array.from({ length: 400 }, (_, i) => draw(`visitor-${i}`));
    const inDisplay = arms.filter((arm) => arm === 'display').length;
    expect(inDisplay).toBeGreaterThan(160);
    expect(inDisplay).toBeLessThan(240);
    expect(arms.filter((arm) => arm === 'control')).toHaveLength(400 - inDisplay);
    expect(draw('visitor-7')).toBe(arms[7]);
  });

  it('leaves `ad_exp` to nav-v1 on an enrolled phone, and still serves the arm', async () => {
    phone = true;
    enable('{"display":100}', { ADS_NAV_EXPERIMENT_ENABLED: 'true', ADS_NAV_EXPERIMENT_ARMS: '{"control":100}' });
    const { container } = await shown();
    expect(banner(container)).toEqual(DISPLAY);
    await vi.waitFor(() => expect(setAdExperiment).toHaveBeenCalledWith('nav-v1:control'));
    await settle();
    expect(setAdExperiment.mock.calls).toEqual([['nav-v1:control']]);
  });

  it('tags a phone that nav-v1 did not enrol', async () => {
    phone = true;
    enable('{"display":100}');
    await shown();
    await vi.waitFor(() => expect(setAdExperiment).toHaveBeenCalledExactlyOnceWith('listend-v1:display'));
  });
});

describe('wiring', () => {
  it('lets the browser read the three keys', () => {
    expect(PUBLIC_CONFIG_KEYS).toEqual(expect.arrayContaining(Object.values(JOBLIST_END_RC_KEYS)));
  });

  it('closes every list of JobBoard through the one helper', () => {
    const source = readFileSync(path.resolve(__dirname, '../components/community/JobBoard.tsx'), 'utf-8');
    expect(source).not.toContain('AD_SLOTS.JOBLIST_END_');
    expect(source.match(/<JobListEndAd\b/g)).toHaveLength(9);
    expect(source).toContain('void prepareJobListEndArm();');
  });
});
