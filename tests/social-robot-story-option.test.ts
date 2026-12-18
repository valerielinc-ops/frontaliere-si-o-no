// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';

import { RobotError, stepTracker } from '../scripts/social-robot/lib/flows.mjs';
import {
  FINAL_STORY_ERROR_CLASSES,
  assertNoUnknownDialog,
  ensureFacebookReelOptionOff,
  readFacebookReelOption,
  scanFacebookReelOption,
  textSeen,
} from '../scripts/social-robot/lib/instagram-story.mjs';

const LABEL = 'Allow your story to be shared as a reel to Facebook';

/** Run the real scan function inside a DOM, the way Playwright runs it inside the page. */
function scan(html: string, mode: 'read' | 'first-on' = 'read') {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only' });
  const result = dom.window.eval(`(${scanFacebookReelOption.toString()})`)(mode);
  // the array comes from another realm: copy it so that toEqual compares plain arrays
  return Array.isArray(result) ? [...result] : result;
}

describe('the «share as a Facebook reel» switch as the page shows it', () => {
  const real = (attrs = '') => `<span>${LABEL}</span><input type="checkbox" role="switch" aria-label="${LABEL}" ${attrs}>`;

  it('reads off, on, and absent', () => {
    expect(scan(real())).toEqual(['off']);
    expect(scan(real('checked'))).toEqual(['on']);
    expect(scan('<h1>Create story</h1><button>Share</button>')).toEqual([]);
  });

  it('never calls a switch «off» without a positive signal', () => {
    // a role=switch that is not an input and says nothing: unknown, not off
    expect(scan(`<div role="switch" aria-label="${LABEL}">x</div>`)).toEqual(['unknown']);
    expect(scan(`<div role="switch" aria-checked="mixed" aria-label="${LABEL}">x</div>`)).toEqual(['unknown']);
    expect(scan(`<input type="checkbox" role="switch" aria-checked="mixed" aria-label="${LABEL}">`)).toEqual(['unknown']);
    // aria-checked="false" is a positive «off»; aria-checked="true" is «on» even on a non-input
    expect(scan(`<div role="switch" aria-checked="false" aria-label="${LABEL}">x</div>`)).toEqual(['off']);
    expect(scan(`<div role="switch" aria-checked="true" aria-label="${LABEL}">x</div>`)).toEqual(['on']);
  });

  it('finds the label through aria-labelledby, a wrapping <label>, or the text of a non-input switch', () => {
    expect(scan(`<span id="l">${LABEL}</span><input type="checkbox" role="switch" aria-labelledby="l" checked>`)).toEqual(['on']);
    expect(scan(`<label>${LABEL}<input type="checkbox" role="switch"></label>`)).toEqual(['off']);
    expect(scan(`<div role="switch" aria-checked="true">${LABEL}</div>`)).toEqual(['on']);
  });

  it('ignores switches that are not about a Facebook reel', () => {
    expect(scan('<input type="checkbox" role="switch" aria-label="Allow comments" checked><input type="checkbox" aria-label="Share as reel" checked>')).toEqual([]);
  });

  it('with twin controls one that is on is enough, and first-on hands back that one', () => {
    const html = `${real()}${real('checked id="b"')}`;
    expect(scan(html)).toEqual(['off', 'on']);
    expect(scan(html, 'first-on')?.id).toBe('b');
    expect(scan(real(), 'first-on')).toBeNull();
  });
});

type Reads = Array<unknown | Error>;
/** A page whose reads of the switch come from a script, and whose click is counted. */
function fakePage(reads: Reads, { clickFails = false, noControl = false } = {}) {
  const seen = { reads: 0, clicks: 0, snaps: [] as string[] };
  const page = {
    evaluate: async () => {
      const next = reads[Math.min(seen.reads, reads.length - 1)];
      seen.reads += 1;
      if (next instanceof Error) throw next;
      return next;
    },
    evaluateHandle: async () => ({
      asElement: () => (noControl ? null : { click: async () => { seen.clicks += 1; if (clickFails) throw new Error('element is not clickable'); } }),
    }),
  };
  return { page: page as never, seen };
}
const ctx = (seen: { snaps: string[] }, timeouts = { option: 0, ui: 50 }) => ({
  step: stepTracker(),
  snap: async (name: string) => { seen.snaps.push(name); },
  guard: async () => {},
  timeouts,
});

describe('ensureFacebookReelOptionOff: three outcomes, never a default', () => {
  it('off: goes on, touches nothing', async () => {
    const { page, seen } = fakePage([['off']]);
    await expect(ensureFacebookReelOptionOff(page, ctx(seen))).resolves.toBe('off');
    expect(seen.clicks).toBe(0);
  });

  it('on: turns it off, reads it again, and goes on only if the second read says off', async () => {
    const { page, seen } = fakePage([['on'], ['off']]);
    await expect(ensureFacebookReelOptionOff(page, ctx(seen))).resolves.toBe('turned-off');
    expect(seen).toMatchObject({ clicks: 1, reads: 2 });
  });

  it('on and still on after the click: stops', async () => {
    const { page, seen } = fakePage([['on'], ['on']]);
    await expect(ensureFacebookReelOptionOff(page, ctx(seen))).rejects.toMatchObject({ errorClass: 'story-facebook-option', pressed: false, message: expect.stringMatching(/second read says "on"/) });
    expect(seen.clicks).toBe(1);
  });

  it('on and the second read fails or is not readable: stops', async () => {
    for (const second of [new Error('detached'), ['unknown'], []]) {
      const { page, seen } = fakePage([['on'], second]);
      await expect(ensureFacebookReelOptionOff(page, ctx(seen))).rejects.toMatchObject({ errorClass: 'story-facebook-option' });
    }
  });

  it('on and the click fails (or the control vanished): stops, with the reason', async () => {
    const failing = fakePage([['on']], { clickFails: true });
    await expect(ensureFacebookReelOptionOff(failing.page, ctx(failing.seen))).rejects.toMatchObject({ errorClass: 'story-facebook-option', message: expect.stringMatching(/could not be turned off \(element is not clickable\)/) });
    const gone = fakePage([['on']], { noControl: true });
    await expect(ensureFacebookReelOptionOff(gone.page, ctx(gone.seen))).rejects.toMatchObject({ errorClass: 'story-facebook-option', message: expect.stringMatching(/is gone/) });
  });

  it('absent: stops once the short wait is over, and says it is the page that changed', async () => {
    const { page, seen } = fakePage([[]]);
    await expect(ensureFacebookReelOptionOff(page, ctx(seen))).rejects.toMatchObject({ errorClass: 'story-facebook-option', pressed: false, message: expect.stringMatching(/not on the composer.*the page changed/) });
    expect(seen.snaps).toContain('story-facebook-option-absent');
  });

  it('absent at first, there a moment later: goes on', async () => {
    const { page, seen } = fakePage([[], [], ['off']]);
    await expect(ensureFacebookReelOptionOff(page, ctx(seen, { option: 5_000, ui: 50 }))).resolves.toBe('off');
    expect(seen.reads).toBe(3);
  });

  it('a read that fails, a reply that is not a list, or a control without a state: stops, never «off»', async () => {
    for (const reply of [new Error('Execution context was destroyed'), undefined, null, { not: 'a list' }, ['unknown'], ['off', 'unknown']]) {
      const { page, seen } = fakePage([reply]);
      await expect(ensureFacebookReelOptionOff(page, ctx(seen))).rejects.toMatchObject({ errorClass: 'story-facebook-option', pressed: false, message: expect.stringMatching(/cannot be read/) });
      expect(seen.clicks).toBe(0);
    }
  });

  it('readFacebookReelOption names the four states', async () => {
    expect((await readFacebookReelOption(fakePage([['off']]).page)).state).toBe('off');
    expect((await readFacebookReelOption(fakePage([['off', 'on']]).page)).state).toBe('on');
    expect((await readFacebookReelOption(fakePage([[]]).page)).state).toBe('absent');
    expect((await readFacebookReelOption(fakePage([new Error('x')]).page)).state).toBe('unreadable');
  });

  it('is retryable: not a final error, not a press', () => {
    expect(FINAL_STORY_ERROR_CLASSES).not.toContain('story-facebook-option');
    expect(FINAL_STORY_ERROR_CLASSES).not.toContain('story-read-failed');
  });
});

describe('the other reads that exclude a risk fail closed too', () => {
  const textPage = (isVisible: () => Promise<boolean>) => ({ getByText: () => ({ first: () => ({ isVisible }) }) }) as never;

  it('textSeen: an error while looking is story-read-failed, not «not there»', async () => {
    await expect(textSeen(textPage(async () => true), /x/, 'a verdict', stepTracker())).resolves.toBe(true);
    await expect(textSeen(textPage(async () => false), /x/, 'a verdict', stepTracker())).resolves.toBe(false);
    await expect(textSeen(textPage(async () => { throw new Error('page closed'); }), /x/, 'the «too long» verdict', stepTracker()))
      .rejects.toMatchObject({ errorClass: 'story-read-failed', message: expect.stringMatching(/the «too long» verdict: page closed/) });
  });

  const dialogPage = ({ count, visible }: { count: () => Promise<number>; visible: () => Promise<boolean> }) => ({
    locator: () => ({ count, nth: () => ({ isVisible: visible, innerText: async () => 'Terms updated' }) }),
  }) as never;
  const opts = () => ({ step: stepTracker(), snap: async () => {} });

  it('assertNoUnknownDialog: no dialog passes; an unreadable list, or a dialog that cannot be asked, stops', async () => {
    await expect(assertNoUnknownDialog(dialogPage({ count: async () => 0, visible: async () => false }), opts())).resolves.toBeUndefined();
    await expect(assertNoUnknownDialog(dialogPage({ count: async () => 1, visible: async () => false }), opts())).resolves.toBeUndefined();
    await expect(assertNoUnknownDialog(dialogPage({ count: async () => { throw new Error('detached'); }, visible: async () => false }), opts()))
      .rejects.toMatchObject({ errorClass: 'story-read-failed' });
    await expect(assertNoUnknownDialog(dialogPage({ count: async () => 1, visible: async () => { throw new Error('detached'); } }), opts()))
      .rejects.toMatchObject({ errorClass: 'interstitial-unknown' });
  });

  it('a RobotError keeps its class and is not pressed', () => {
    const err = new RobotError('story-read-failed', 'x', { step: 'story-processing' });
    expect(err).toMatchObject({ errorClass: 'story-read-failed', pressed: false });
  });
});
