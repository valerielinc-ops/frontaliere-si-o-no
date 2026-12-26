// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localeSwitchPageUrl } from '@/services/routerLocaleSwitch';
import { setLocale } from '@/services/i18n';

const { resolveArticleBySlugMock, publishedSlugsForIdsMock } = vi.hoisted(() => ({
  resolveArticleBySlugMock: vi.fn(),
  publishedSlugsForIdsMock: vi.fn(),
}));

vi.mock('@/services/runtimeArticleResolution', () => ({
  resolveArticleBySlug: resolveArticleBySlugMock,
  publishedSlugsForIds: publishedSlugsForIdsMock,
}));

const ORIGIN = 'https://frontaliereticino.ch';

function alternates(paths: Record<string, string>): void {
  for (const [lang, path] of Object.entries(paths)) {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.setAttribute('hreflang', lang);
    link.href = `${ORIGIN}${path}`;
    document.head.appendChild(link);
  }
}

function staticBody({ insideRoot }: { insideRoot: boolean }): void {
  const main = '<main class="seo-static-content"></main>';
  document.body.innerHTML = insideRoot ? `<div id="root">${main}</div>` : `<div id="root"></div>${main}`;
}

describe('localeSwitchPageUrl', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    resolveArticleBySlugMock.mockReset().mockResolvedValue(null);
    publishedSlugsForIdsMock.mockReset().mockResolvedValue([]);
    setLocale('it');
  });

  it('loads the hreflang page of an article instead of keeping the Italian slug', async () => {
    window.history.replaceState({}, '', '/articoli-frontaliere/stage-di-prova-uno/');
    alternates({
      it: '/articoli-frontaliere/stage-di-prova-uno/',
      de: '/de/grenzgaenger-artikel/praktikum-probe-eins/',
    });
    await expect(localeSwitchPageUrl('de')).resolves.toBe('/de/grenzgaenger-artikel/praktikum-probe-eins/');
  });

  it('asks the published slug maps for an article newer than the build', async () => {
    window.history.replaceState({}, '', '/articoli-frontaliere/articolo-fresco-di-prova/?utm=a');
    resolveArticleBySlugMock.mockResolvedValue({ id: 'articolo-fresco-di-prova' });
    publishedSlugsForIdsMock.mockResolvedValue([['articolo-fresco-di-prova', {
      it: 'articolo-fresco-di-prova',
      de: 'frischer-probeartikel',
    }]]);
    await expect(localeSwitchPageUrl('de')).resolves.toBe('/de/grenzgaenger-artikel/frischer-probeartikel/?utm=a');
  });

  it('does not trust an alternate that only repeats the slug of the address', async () => {
    window.history.replaceState({}, '', '/articoli-frontaliere/articolo-nuovo-di-prova/');
    // What the app writes for an article it cannot resolve yet.
    alternates({
      it: '/articoli-frontaliere/articolo-nuovo-di-prova/',
      de: '/de/grenzgaenger-artikel/articolo-nuovo-di-prova/',
    });
    resolveArticleBySlugMock.mockResolvedValue({ id: 'articolo-nuovo-di-prova' });
    publishedSlugsForIdsMock.mockResolvedValue([['articolo-nuovo-di-prova', {
      it: 'articolo-nuovo-di-prova',
      de: 'neuer-probeartikel',
    }]]);
    await expect(localeSwitchPageUrl('de')).resolves.toBe('/de/grenzgaenger-artikel/neuer-probeartikel/');
  });

  it('does not guess an address when no published slug proves it', async () => {
    window.history.replaceState({}, '', '/articoli-frontaliere/articolo-senza-mappa/');
    resolveArticleBySlugMock.mockResolvedValue({ id: 'articolo-senza-mappa' });
    await expect(localeSwitchPageUrl('de')).resolves.toBeNull();
  });

  it('loads the alternate of a page whose body is static HTML', async () => {
    window.history.replaceState({}, '', '/cerca-lavoro-ticino/azienda-banca-di-prova/');
    staticBody({ insideRoot: false });
    alternates({
      it: '/cerca-lavoro-ticino/azienda-banca-di-prova/',
      de: '/de/jobs-im-tessin/unternehmen-banca-di-prova/',
    });
    await expect(localeSwitchPageUrl('de')).resolves.toBe('/de/jobs-im-tessin/unternehmen-banca-di-prova/');
  });

  it('ignores alternates that describe another page', async () => {
    window.history.replaceState({}, '', '/cerca-lavoro-ticino/azienda-banca-di-prova/');
    staticBody({ insideRoot: false });
    alternates({ it: '/', de: '/de/' });
    await expect(localeSwitchPageUrl('de')).resolves.toBeNull();
  });

  it('rewrites in place on the pages the app renders itself', async () => {
    window.history.replaceState({}, '', '/cerca-lavoro-ticino/');
    staticBody({ insideRoot: true });
    alternates({ it: '/cerca-lavoro-ticino/', de: '/de/jobs-im-tessin/' });
    await expect(localeSwitchPageUrl('de')).resolves.toBeNull();
  });
});
