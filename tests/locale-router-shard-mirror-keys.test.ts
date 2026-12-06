/**
 * R2 mirror of the editorial sections: the pure functions that turn a
 * public path into an object key. Decoded once, rejected when it could leave
 * the unit, re-encoded one segment at a time, resolved with Pages semantics.
 * Real non-ASCII article URLs come from the blog sitemap (85 of them are raw
 * NFC characters a client sends as %C3%A9 and the like).
 */
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as router from '../infra/cloudflare-worker/locale-router.js';

const {
  SECTION_ROUTES,
  resolveShardMirrorTarget,
  shardMirrorContentType,
  shardMirrorEncodeKey,
  shardMirrorKeyForPath,
  shardMirrorUnitForPath,
  shardMirrorUnits,
} = router;

const route = (prefix: string) => SECTION_ROUTES.find((candidate: any) => candidate.prefix === prefix);
const IT = route('/cerca-lavoro-uri');
const FR_ARTICLES = route('/fr/articles-frontalier');
const DE_ARTICLES = route('/de/grenzgaenger-artikel');

describe('shardMirrorKeyForPath', () => {
  it.each([
    ['/cerca-lavoro-uri/', 'cerca-lavoro-uri/'],
    ['/cerca-lavoro-uri', 'cerca-lavoro-uri'],
    ['/cerca-lavoro-uri/a/b/', 'cerca-lavoro-uri/a/b/'],
    ['/cerca-lavoro-uri/a.html', 'cerca-lavoro-uri/a.html'],
    ['/cerca-lavoro-uri/doc.pdf', 'cerca-lavoro-uri/doc.pdf'],
    ['/en/find-jobs-uri/x/', 'en/find-jobs-uri/x/'],
  ])('keeps %s as %s', (pathname, key) => {
    expect(shardMirrorKeyForPath(pathname)).toBe(key);
  });

  it.each([
    // Real article slugs (fixtures from the blog sitemap), as a client sends them.
    ['/fr/articles-frontalier/ristournes-gel%C3%A9es-tessin-italie/', 'fr/articles-frontalier/ristournes-gelées-tessin-italie/'],
    ['/fr/articles-frontalier/ristournes-gel%c3%a9es-tessin-italie/', 'fr/articles-frontalier/ristournes-gelées-tessin-italie/'],
    ['/fr/articles-frontalier/ristournes-gelées-tessin-italie/', 'fr/articles-frontalier/ristournes-gelées-tessin-italie/'],
    ['/de/grenzgaenger-artikel/aktienmarkt-rot-%C3%B6lpreise-tessin/', 'de/grenzgaenger-artikel/aktienmarkt-rot-ölpreise-tessin/'],
    ['/de/grenzgaenger-artikel/aktienmarkt-rot-ölpreise-tessin/', 'de/grenzgaenger-artikel/aktienmarkt-rot-ölpreise-tessin/'],
    ['/de/grenzgaenger-artikel/stra%C3%9Fe-zoll/', 'de/grenzgaenger-artikel/straße-zoll/'],
    ['/de/grenzgaenger-artikel/g%C3%BCnstig-ma%C3%9Fnahmen/', 'de/grenzgaenger-artikel/günstig-maßnahmen/'],
  ])('decodes %s once, with no normalisation', (pathname, key) => {
    expect(shardMirrorKeyForPath(pathname)).toBe(key);
  });

  it('does not rewrite NFD to NFC or back', () => {
    const nfd = 'é';
    expect(shardMirrorKeyForPath(`/cerca-lavoro-uri/${encodeURIComponent(nfd)}/`)).toBe(`cerca-lavoro-uri/${nfd}/`);
    expect(shardMirrorKeyForPath(`/cerca-lavoro-uri/${encodeURIComponent(nfd)}/`)).not.toBe('cerca-lavoro-uri/é/');
  });

  it.each([
    ['plus sign', '/cerca-lavoro-uri/a+b/', 'cerca-lavoro-uri/a+b/'],
    ['encoded space', '/cerca-lavoro-uri/a%20b/', 'cerca-lavoro-uri/a b/'],
    ['encoded percent', '/cerca-lavoro-uri/100%25/', 'cerca-lavoro-uri/100%/'],
    ['parentheses', '/cerca-lavoro-uri/a(b)/', 'cerca-lavoro-uri/a(b)/'],
    ['encoded hash', '/cerca-lavoro-uri/a%23b/', 'cerca-lavoro-uri/a#b/'],
    ['encoded question mark', '/cerca-lavoro-uri/a%3Fb/', 'cerca-lavoro-uri/a?b/'],
    ['double encoded dots stay text', '/cerca-lavoro-uri/%252e%252e/', 'cerca-lavoro-uri/%2e%2e/'],
  ])('keeps special characters: %s', (_name, pathname, key) => {
    expect(shardMirrorKeyForPath(pathname)).toBe(key);
  });

  it.each([
    ['encoded slash', '/cerca-lavoro-uri/a%2Fb/'],
    ['encoded slash lower case', '/cerca-lavoro-uri/a%2fb/'],
    ['encoded backslash', '/cerca-lavoro-uri/a%5Cb/'],
    ['encoded backslash lower case', '/cerca-lavoro-uri/a%5cb/'],
    ['raw backslash', '/cerca-lavoro-uri/a\\b/'],
    ['NUL', '/cerca-lavoro-uri/a%00b/'],
    ['line feed', '/cerca-lavoro-uri/a%0Ab/'],
    ['DEL', '/cerca-lavoro-uri/a%7Fb/'],
    ['encoded dot dot', '/cerca-lavoro-uri/%2e%2e/x/'],
    ['encoded dot dot upper case', '/cerca-lavoro-uri/%2E%2E/x/'],
    ['encoded single dot', '/cerca-lavoro-uri/%2e/x/'],
    ['dot dot segment', '/cerca-lavoro-uri/../x/'],
    ['bad escape', '/cerca-lavoro-uri/%ZZ/'],
    ['truncated UTF-8', '/cerca-lavoro-uri/%C3/'],
    ['lone continuation byte', '/cerca-lavoro-uri/%80/'],
    ['inner empty segment', '/cerca-lavoro-uri//x/'],
    ['no leading slash', 'cerca-lavoro-uri/x/'],
    ['not a string', undefined],
  ])('refuses %s', (_name, pathname) => {
    expect(shardMirrorKeyForPath(pathname as string)).toBeNull();
  });

  it('refuses a path of more than 600 characters', () => {
    expect(shardMirrorKeyForPath(`/cerca-lavoro-uri/${'a'.repeat(600)}/`)).toBeNull();
    expect(shardMirrorKeyForPath(`/cerca-lavoro-uri/${'a'.repeat(500)}/`)).not.toBeNull();
  });

  it('keeps the 880-byte key bound unreachable from a pathname: 600 characters decode to at most 600 bytes', () => {
    // A character costs at least one byte and at most 3 escape characters per
    // byte, so the 600-character bound alone keeps every key far below 880 bytes.
    const emoji = '%F0%9F%98%80';
    const key = shardMirrorKeyForPath(`/cerca-lavoro-uri/${emoji.repeat(40)}/`) as string;
    expect(key).not.toBeNull();
    expect(new TextEncoder().encode(key).length).toBeLessThan(880);
  });

  it('never yields a key with a dot segment, an empty inner segment, NUL or a backslash (2000 seeded strings)', () => {
    let seed = 0x2f6e2b1;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    const alphabet = ['a', 'b', '.', '..', '%2e', '%2E%2E', '%2f', '%5c', '%00', '%252e', '/', '//', '%C3%A9', '%ZZ',
      '\\', '%0a', '_tree', 'x', '%20', '+', '%25', '%', '%e0%a4'];
    for (let round = 0; round < 2000; round += 1) {
      let path = '/cerca-lavoro-uri';
      const length = 1 + (next() % 9);
      for (let index = 0; index < length; index += 1) path += `${next() % 3 === 0 ? '/' : ''}${alphabet[next() % alphabet.length]}`;
      const key = shardMirrorKeyForPath(path);
      if (key === null) continue;
      const parts = key.split('/');
      expect(parts.slice(0, -1).every(Boolean), path).toBe(true);
      expect(parts.some((part) => part === '.' || part === '..'), path).toBe(false);
      expect(/[\u0000-\u001f\u007f\\]/u.test(key), path).toBe(false);
    }
  });

  it('is idempotent through encode and decode', () => {
    for (const pathname of [
      '/fr/articles-frontalier/ristournes-gel%C3%A9es-tessin-italie/',
      '/de/grenzgaenger-artikel/stra%C3%9Fe-zoll/',
      '/cerca-lavoro-uri/a%20b%2B%25/',
      '/cerca-lavoro-uri/%252e%252e/',
    ]) {
      const key = shardMirrorKeyForPath(pathname) as string;
      const encoded = shardMirrorEncodeKey(key);
      expect(shardMirrorKeyForPath(`/${encoded}`), pathname).toBe(key);
    }
    expect(shardMirrorEncodeKey('cerca-lavoro-uri/a b/')).toBe('cerca-lavoro-uri/a%20b/');
    expect(shardMirrorEncodeKey('cerca-lavoro-uri/%2e%2e/')).toBe('cerca-lavoro-uri/%252e%252e/');
    expect(shardMirrorEncodeKey('de/x/ölpreise')).toBe('de/x/%C3%B6lpreise');
  });
});

describe('resolveShardMirrorTarget (Pages semantics)', () => {
  const keys = (pathname: string, section = IT) => resolveShardMirrorTarget(pathname, section)?.candidates
    .map((candidate: any) => `${candidate.key}${candidate.directory ? '@dir' : ''}`) ?? null;

  it.each([
    ['/cerca-lavoro-uri/', ['cerca-lavoro-uri/index.html']],
    ['/cerca-lavoro-uri/x/', ['cerca-lavoro-uri/x/index.html']],
    ['/cerca-lavoro-uri/x.html', ['cerca-lavoro-uri/x.html']],
    ['/cerca-lavoro-uri/x/index.html', ['cerca-lavoro-uri/x/index.html']],
    ['/cerca-lavoro-uri/x/y.pdf', ['cerca-lavoro-uri/x/y.pdf']],
    ['/cerca-lavoro-uri/x', ['cerca-lavoro-uri/x.html', 'cerca-lavoro-uri/x/index.html@dir']],
    ['/cerca-lavoro-uri', ['cerca-lavoro-uri.html', 'cerca-lavoro-uri/index.html@dir']],
    ['/cerca-lavoro-uri.html', ['cerca-lavoro-uri.html']],
  ])('maps %s', (pathname, expected) => {
    expect(keys(pathname)).toEqual(expected);
  });

  it('puts the .html file before the directory index for a path without extension', () => {
    const candidates = resolveShardMirrorTarget('/cerca-lavoro-uri/pagina', IT).candidates;
    expect(candidates[0].key.endsWith('.html')).toBe(true);
    expect(candidates[0].directory).toBe(false);
    expect(candidates[1].directory).toBe(true);
  });

  it('resolves non-ASCII article paths, however the client wrote them', () => {
    const expected = ['fr/articles-frontalier/ristournes-gelées-tessin-italie/index.html'];
    expect(keys('/fr/articles-frontalier/ristournes-gel%C3%A9es-tessin-italie/', FR_ARTICLES)).toEqual(expected);
    expect(keys('/fr/articles-frontalier/ristournes-gelées-tessin-italie/', FR_ARTICLES)).toEqual(expected);
    expect(keys('/de/grenzgaenger-artikel/aktienmarkt-rot-%C3%B6lpreise-tessin/', DE_ARTICLES))
      .toEqual(['de/grenzgaenger-artikel/aktienmarkt-rot-ölpreise-tessin/index.html']);
    expect(keys('/de/grenzgaenger-artikel/stra%C3%9Fe/', DE_ARTICLES)).toEqual(['de/grenzgaenger-artikel/straße/index.html']);
  });

  it.each([
    ['outside the prefix', '/cerca-lavoro-vaud/x/'],
    ['look-alike prefix', '/cerca-lavoro-uri-altro/x/'],
    ['the origin root', '/'],
    ['the origin 404 page', '/404.html'],
    ['a file next to the unit', '/CNAME'],
    ['_tree layout', '/cerca-lavoro-uri/_tree/ab/x/'],
    ['_tree through an escape', '/cerca-lavoro-uri/%5Ftree/ab/'],
    ['more than 8 segments', '/cerca-lavoro-uri/a/b/c/d/e/f/g/h/'],
    ['an encoded slash', '/cerca-lavoro-uri/a%2Fb/'],
    ['traversal escape', '/cerca-lavoro-uri/%2e%2e/vaud/'],
    ['bad escape', '/cerca-lavoro-uri/%ZZ/'],
  ])('does not resolve %s', (_name, pathname) => {
    expect(keys(pathname)).toBeNull();
  });

  it('allows exactly 8 segments', () => {
    expect(keys('/cerca-lavoro-uri/a/b/c/d/e/f/g/')).not.toBeNull();
  });

  it('knows the 8 editorial units and who owns a path', () => {
    expect(shardMirrorUnits().slice().sort()).toEqual(
      ['articolifrontaliere', 'articolisvizzera']
        .flatMap((section) => ['it', 'en', 'de', 'fr'].map((locale) => `${section}-${locale}`))
        .sort(),
    );
    expect(shardMirrorUnitForPath('/articoli-frontaliere/x/')).toBe('articolifrontaliere-it');
    expect(shardMirrorUnitForPath('/de/grenzgaenger-artikel.html')).toBe('articolifrontaliere-de');
    expect(shardMirrorUnitForPath('/fr/articles-suisse/x/')).toBe('articolisvizzera-fr');
    // The canton sections have no mirror: Pages (or their own R2 tree) answers.
    expect(shardMirrorUnitForPath('/cerca-lavoro-uri/x/')).toBeNull();
    expect(shardMirrorUnitForPath('/de/jobs-im-wallis.html')).toBeNull();
    expect(shardMirrorUnitForPath('/cerca-lavoro-ticino/')).toBeNull();
    expect(shardMirrorUnitForPath('/articoli-frontaliere-altro/')).toBeNull();
    expect(shardMirrorUnitForPath('/')).toBeNull();
  });
});

describe('shardMirrorContentType', () => {
  it.each([
    ['a/index.html', 'text/html; charset=utf-8'],
    ['a/b.HTML', 'text/html; charset=utf-8'],
    ['a/sitemap.xml', 'application/xml; charset=utf-8'],
    ['a/data.json', 'application/json; charset=utf-8'],
    ['a/robots.txt', 'text/plain; charset=utf-8'],
    ['a/x.css', 'text/css; charset=utf-8'],
    ['a/x.js', 'text/javascript; charset=utf-8'],
    ['a/x.svg', 'image/svg+xml'],
    ['a/x.png', 'image/png'],
    ['a/x.jpg', 'image/jpeg'],
    ['a/x.jpeg', 'image/jpeg'],
    ['a/x.webp', 'image/webp'],
    ['a/x.gif', 'image/gif'],
    ['a/x.ico', 'image/x-icon'],
    ['a/x.woff', 'font/woff'],
    ['a/x.woff2', 'font/woff2'],
    ['a/x.pdf', 'application/pdf'],
    ['a/x.webmanifest', 'application/manifest+json'],
    ['a/x.js.map', 'application/json; charset=utf-8'],
    ['a/x.unknown', 'application/octet-stream'],
    ['a.b/noextension', 'application/octet-stream'],
    ['a/__proto__', 'application/octet-stream'],
    ['a/x.constructor', 'application/octet-stream'],
  ])('%s -> %s', (key, type) => {
    expect(shardMirrorContentType(key)).toBe(type);
  });
});
