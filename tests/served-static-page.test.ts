// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { parsePath } from '@/services/router';
import { readServedStaticPath, rereadServedStaticPage } from '@/services/servedStaticPage';

const ORIGIN = 'https://frontaliereticino.ch';

function serve(path: string, { canonical = path, main = '<main class="seo-static-content"><h1>Eventi</h1></main>' } = {}) {
  window.history.replaceState(null, '', path);
  document.head.innerHTML = `<link rel="canonical" href="${ORIGIN}${canonical}">`;
  document.body.innerHTML = `<div id="root"></div>${main}`;
  rereadServedStaticPage();
}

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
  rereadServedStaticPage();
});

describe('a static page the router has no pattern for', () => {
  // Live on 2026-12-23: each of these was replaced by the calculator, canonical included.
  it.each([
    '/eventi/altri-cantoni/',
    '/en/events/other-cantons/this-week/',
    '/vita-in-ticino/lavoro-a-lugano/',
    '/de/pflegehelfer-schweiz/',
    '/ricerca/',
  ])('%s stays the served page', (path) => {
    serve(path);
    const parsed = parsePath(path);
    expect(parsed.notFoundPath).toBeUndefined();
    expect(parsed.route.staticOverlay).toBe(true);
  });

  it('keeps the language of the URL', () => {
    serve('/de/pflegehelfer-schweiz/');
    expect(parsePath('/de/pflegehelfer-schweiz/').locale).toBe('de');
  });

  it('also covers a body the build left inside #root', () => {
    window.history.replaceState(null, '', '/en/work-in-lugano/');
    document.head.innerHTML = `<link rel="canonical" href="${ORIGIN}/en/work-in-lugano/">`;
    document.body.innerHTML = '<div id="root"><main id="main-content"><h1>Work in Lugano</h1></main></div>';
    rereadServedStaticPage();
    expect(parsePath('/en/work-in-lugano/').notFoundPath).toBeUndefined();
  });
});

describe('a missing page stays missing', () => {
  it('when the server answered with the home shell or the 404 bridge', () => {
    serve('/questa-pagina-non-esiste/', { canonical: '/' });
    expect(parsePath('/questa-pagina-non-esiste/').notFoundPath).toBe('/questa-pagina-non-esiste/');
  });

  it('when the document has no content of its own', () => {
    serve('/questa-pagina-non-esiste/', { main: '<main class="seo-static-content"><h1> </h1></main>' });
    expect(parsePath('/questa-pagina-non-esiste/').notFoundPath).toBe('/questa-pagina-non-esiste/');
  });

  it('for any URL other than the one the document was served for', () => {
    serve('/ricerca/');
    expect(parsePath('/questa-pagina-non-esiste/').notFoundPath).toBe('/questa-pagina-non-esiste/');
  });

  it('reads the canonical, not the address bar alone', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<main class="seo-static-content"><h1>x</h1></main>';
    expect(readServedStaticPath(document, { pathname: '/x/', origin: ORIGIN })).toBeNull();
  });
});
