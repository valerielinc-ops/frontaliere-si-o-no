// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SkeletonInputCard } from '@/components/shared/Skeletons';
import { ensureLocaleLoaded, setLocale, t } from '@/services/i18n';
import { pageTextsReady, prefixedLocale, URL_LOCALE_WAIT_MS, urlLocaleReady } from '@/services/urlLocaleReady';

afterEach(() => {
  vi.useRealTimers();
  setLocale('it');
});

describe('the first frame speaks the language of the URL', () => {
  it.each([
    ['/en/', 'en'], ['/de', 'de'], ['/fr/articles-frontalier/', 'fr'],
    ['/', null], ['/articoli-frontaliere/', null], ['/entrate/', null],
  ] as const)('%s → %s', (path, locale) => {
    expect(prefixedLocale(path)).toBe(locale);
  });

  it('waits for the chunks of that language, and only for those', async () => {
    const load = vi.fn(async () => {});
    await urlLocaleReady('/de/', load);
    expect(load.mock.calls).toEqual([['de']]);
    await urlLocaleReady('/articoli-frontaliere/', load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('starts anyway when the chunks fail or never arrive', async () => {
    await expect(urlLocaleReady('/fr/', async () => { throw new Error('chunk'); })).resolves.toBeUndefined();
    vi.useFakeTimers();
    const waiting = urlLocaleReady('/fr/', () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(URL_LOCALE_WAIT_MS);
    await expect(waiting).resolves.toBeUndefined();
  });
});

describe('the texts of a tool are there before the tool', () => {
  // The transport tool is under /vivere-in-ticino/, its texts are not in the
  // chunk of that tab: the tab chunk alone left the keys on screen.
  it.each([
    ['/vivere-in-ticino/trasporti-frontalieri/', 'it'],
    ['/en/living-in-ticino/transport/', 'en'],
  ] as const)('%s', async (path, locale) => {
    await pageTextsReady(path);
    setLocale(locale);
    for (const key of ['transport.title', 'guide.places.title']) expect(t(key)).not.toBe(key);
    if (locale === 'en') expect(t('transport.title')).not.toBe('Calcolatore Costi Trasporto');
  });

  it('never holds the app for a chunk that fails or never arrives', async () => {
    await expect(pageTextsReady('/', async () => { throw new Error('chunk'); })).resolves.toBeUndefined();
    vi.useFakeTimers();
    const waiting = pageTextsReady('/', () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(URL_LOCALE_WAIT_MS);
    await expect(waiting).resolves.toBeUndefined();
  });
});

describe('the calculator placeholder', () => {
  it('adds no H1 to the one of the page and is not in Italian on a German page', async () => {
    await ensureLocaleLoaded('de');
    setLocale('de');
    const html = renderToStaticMarkup(<SkeletonInputCard />);
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('Stipendio');
  });
});
