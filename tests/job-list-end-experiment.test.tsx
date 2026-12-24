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
  default: (props: Record<string, unknown>) => <div data-testid="ad" data-props={JSON.stringify(props)} />,
}));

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
import { AD_SLOTS } from '@/services/adsenseSlots';
import { Analytics } from '@/services/analytics';
import {
  JOBLIST_END_ARM_DEADLINE_MS,
  JOBLIST_END_RC_KEYS,
  loadJobListEndArm,
  resetJobListEndExperimentForTests,
  resolveJobListEndArm,
} from '@/services/jobListEndExperiment';
import { resetNavExperimentForTests } from '@/services/navExperiment';

const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const BOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const DISPLAY_SLOT = '1111111111';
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
const pending = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-ft-listend-pending]');
async function shown() {
  const view = render(<JobListEndAd className="mt-4" />);
  await act(async () => { await loadJobListEndArm(); });
  return view;
}

beforeEach(() => {
  resetJobListEndExperimentForTests();
  resetNavExperimentForTests();
  localStorage.clear();
  rc.values = {};
  rc.fails = false;
  rc.hangs = false;
  rc.answer = [];
  rc.reads = [];
  phone = false;
  userAgent = PHONE_UA;
  displayUnit.slot = DISPLAY_SLOT;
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('no display unit in the console yet', () => {
  it('renders the multiplex at once, reads nothing and tags nobody, whatever Remote Config says', () => {
    displayUnit.slot = '';
    enable('{"display":100}', { ADS_JOBLIST_END_EXPERIMENT_FORCE: 'display' });
    const { container } = render(<JobListEndAd className="mt-4" />);
    expect(banner(container)).toEqual(MULTIPLEX);
    expect(pending(container)).toBeNull();
    expect(rc.reads).toEqual([]);
    expect(setAdExperiment).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });
});

describe('the unit of each arm', () => {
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

  it('requests no ad before the arm is known, and keeps the room of the multiplex', async () => {
    rc.hangs = true;
    const { container } = render(<JobListEndAd className="mt-4" />);
    expect(banner(container)).toBeNull();
    expect(pending(container)!.style.minHeight).toBe(`${AD_SLOTS.JOBLIST_END_MULTIPLEX.placeholderMinHeight}px`);
    expect(pending(container)!.className).toBe('mt-4');
  });

  it('gives up after the deadline: multiplex, and a late answer neither swaps nor tags', async () => {
    vi.useFakeTimers();
    enable('{"display":100}');
    rc.hangs = true;
    const { container } = render(<JobListEndAd className="mt-4" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(JOBLIST_END_ARM_DEADLINE_MS); });
    expect(banner(container)).toEqual(MULTIPLEX);
    rc.answer.forEach((answer) => answer());
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(banner(container)).toEqual(MULTIPLEX);
    expect(await loadJobListEndArm()).toBeNull();
    expect(setAdExperiment).not.toHaveBeenCalled();
  });

  it('decides once per document: the next list end renders its unit at once', async () => {
    enable('{"display":100}');
    await shown();
    rc.values = {};
    const second = render(<JobListEndAd className="mt-4" />);
    expect(banner(second.container)).toEqual(DISPLAY);
    expect(rc.reads).toHaveLength(Object.keys(JOBLIST_END_RC_KEYS).length);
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
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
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
  });
});
