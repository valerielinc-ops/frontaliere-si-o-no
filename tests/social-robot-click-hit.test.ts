// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clickChecked, clickHitTest, ensureInstagramReelOriginalCrop, typeCaption } from '../scripts/social-robot/lib/flows.mjs';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('clickHitTest', () => {
  it.each([
    ['switch thumb', '[data-part="thumb"]', false, { ok: true, viaWidget: true }],
    ['outside button', '#outside', false, { ok: false, obstacle: 'button#outside "Other control"' }],
    ['thumb beside two inputs', '[data-part="thumb"]', true, { ok: false, obstacle: 'span' }],
    ['control itself', '.Switch__input', false, { ok: true }],
  ] as const)('checks the %s at the click point', (_case, selector, secondInput, expected) => {
    document.body.innerHTML = `
      <div data-e2e="aigc_container" class="container"><span class="TUXText">Contenuti generati dall'IA</span>
        <div class="Tooltip__root"><div class="switch"><div class="Switch__root" data-layout="switch-root">
          <div class="Switch__content Switch__content--checked-false" aria-checked="false" data-state="unchecked" data-disabled="false">
            <span data-part="thumb" data-state="unchecked" class="Switch__thumb Switch__thumb--checked-false"></span>
            <input role="switch" type="checkbox" aria-hidden="true" id=":r4e:" tabindex="0" class="Switch__input" style="appearance: none;">
            ${secondInput ? '<input type="checkbox">' : ''}
          </div>
        </div></div></div>
      </div>
      <button id="outside">Other control</button>`;
    const node = document.querySelector('.Switch__input');
    const top = document.querySelector(selector);
    const elementFromPoint = vi.fn(() => top);
    vi.stubGlobal('document', { elementFromPoint });

    expect(clickHitTest(node, { x: 10, y: 20 })).toEqual(expected);
    expect(elementFromPoint).toHaveBeenCalledWith(10, 20);
  });
});

function clickableLocator(hit = { ok: true }) {
  return {
    boundingBox: async () => ({ x: 0, y: 0, width: 20, height: 20 }),
    evaluate: vi.fn(async () => hit),
    click: vi.fn(async (..._options: unknown[]) => {}),
  };
}

describe('clickChecked', () => {
  it.each([
    [{ ok: true, viaWidget: true }, [{ force: true }]],
    [{ ok: true }, []],
  ] as const)('uses click options only for a verified widget (%j)', async (hit, args) => {
    const locator = clickableLocator(hit);
    await clickChecked({}, locator, { step: null, snap: async () => {} });

    expect(locator.evaluate).toHaveBeenCalledWith(clickHitTest, { x: 10, y: 10 });
    expect(locator.click.mock.calls).toEqual([args]);
  });
});

describe('Instagram caption editor', () => {
  it.each([
    ['Caption #tag', false, true],
    ['Caption #tag', true, true],
    ['Caption #tag mitten im Text', false, false],
  ] as const)('types %j with suggestion visibility %s', async (caption, suggestionsVisible, endsWithHashtag) => {
    let value = '';
    const editor = { ...clickableLocator(), innerText: async () => value };
    const title = clickableLocator();
    const suggestion = '#tag 104.474 post';
    const locator = (visible: boolean, element = {}) => ({
      count: async () => Number(visible),
      nth: () => ({ isVisible: async () => visible, ...element }),
    });
    const page = {
      keyboard: {
        type: vi.fn(async (text: string, _options?: { delay: number }) => { value += text; }),
        press: vi.fn(),
      },
      getByText: vi.fn((pattern: RegExp) => locator(suggestionsVisible && pattern.test(suggestion))),
      getByRole: vi.fn(() => ({
        getByText: (pattern: RegExp) => locator(pattern.test('Nuovo reel'), title),
        locator: () => locator(false),
      })),
    };

    await typeCaption(page, editor, caption, { platform: 'instagram', human: { typeDelay: () => 12 } });

    expect(page.keyboard.type.mock.calls).toEqual(endsWithHashtag ? [[caption, { delay: 12 }], [' ']] : [[caption, { delay: 12 }]]);
    expect(page.keyboard.press).not.toHaveBeenCalled();
    expect(title.click).toHaveBeenCalledTimes(Number(suggestionsVisible));
  });
});

describe('Instagram Reel crop', () => {
  it.each([
    { name: 'Italian Originale', control: 'Seleziona ritaglio', original: 'Originale', expected: ['menu', 'Originale'] },
    { name: 'English Original', control: 'Select crop', original: 'Original', expected: ['menu', 'Original'] },
    { name: 'missing control with a vertical preview', expected: [] },
    { name: '9:16 fallback', control: 'Seleziona ritaglio', expected: ['menu', '9:16'] },
    { name: 'preview stays square', control: 'Seleziona ritaglio', original: 'Originale', square: true, expected: ['menu', 'Originale'] },
    { name: 'missing control with a square preview', square: true, expected: [] },
  ])('$name', async ({ control, original, square, expected }) => {
    const clicks: string[] = [];
    let width = control || square ? 680 : 383;
    let menuOpen = false;
    const snap = vi.fn(async () => {});
    const step = { set: vi.fn() };
    const icon = {};
    const locator = (label?: string, action?: () => void) => ({
      count: async () => Number(Boolean(label)),
      nth: () => ({
        ...clickableLocator(),
        isVisible: async () => Boolean(label),
        click: async () => { if (label) clicks.push(label); action?.(); },
      }),
    });
    const page = {
      getByRole: (role: string, { name }: { name: RegExp }) => {
        expect(role).toBe('img');
        return control && name.test(control) ? icon : null;
      },
    };
    const dialog = {
      locator: (selector: string) => ({
        filter: ({ has }: { has: unknown }) => locator(selector === 'button' && has === icon ? 'menu' : undefined, () => { menuOpen = true; }),
        evaluateAll: (measure: (media: unknown[]) => number | null) => {
          expect(selector).toBe('video:visible, img:visible');
          return Promise.resolve(measure([{ tagName: 'VIDEO', getBoundingClientRect: () => ({ width, height: 680 }) }]));
        },
      }),
      getByText: (pattern: RegExp) => {
        const label = menuOpen ? [original, '9:16'].find((item) => item && pattern.test(item)) : undefined;
        return locator(label, () => { if (!square) width = 383; });
      },
    };

    const result = ensureInstagramReelOriginalCrop({ page, dialog, step, snap, guard: async () => {}, timeout: 0 });
    if (square) {
      await expect(result).rejects.toMatchObject({ errorClass: 'crop-not-original', step: 'reel-crop', pressed: false });
    } else {
      await expect(result).resolves.toBe('original');
    }
    expect(clicks).toEqual(expected);
    expect(step.set).toHaveBeenCalledWith('reel-crop');
    expect(snap.mock.calls).toEqual([['reel-crop']]);
  });
});
