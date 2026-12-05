import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * #5130 follow-up — the `it` build was OOM-killed inside `events-seo-pages`.
 *
 * Run 31062047677, `build-locale (it)`, `[profile-mem]`:
 *
 *   austrian-border-municipality-pages  rss_mb=10145  heapUsed_mb=4907
 *   events-seo-pages                    rss_mb=12281  heapUsed_mb=4917   → Killed
 *
 * +2,136 MB of RSS with heapUsed +10 MB and arrayBuffers flat: ~1.97 GB that no
 * V8 counter accounts for, which is why no `--max-old-space-size` ever helped.
 * The same spike is in the run that SURVIVED (31036546298: 9,891 → 11,839, then
 * back down to 11,496 at the next plugin), so it is transient allocation, not a
 * leak — and the build died only because the floor beneath it had risen ~254 MB.
 *
 * Three quarters of that allocation was rendered-then-discarded HTML: the plugin
 * rendered all four locales and `WriteCollector.add()` dropped the non-owned
 * ones as its FIRST action. This test pins the gate that stops producing them.
 *
 * The invariance argument is unusually strong here and the tests below encode
 * it: the chokepoint that decides what ships already rejected these writes, so
 * not rendering them cannot change a byte of output.
 */

const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN = fs.readFileSync(
  path.join(REPO_ROOT, 'build-plugins/eventsSeoPagesPlugin.ts'),
  'utf8',
);
/** Source minus `//` comment lines, so prose is never a match. */
const CODE = PLUGIN.split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');

afterEach(() => {
  vi.resetModules();
});

describe('#5130 — events-seo-pages does not render locales this shard discards', () => {
  it('gates every render loop, not just the biggest one', () => {
    // A source-wide count also includes two title-disambiguation passes that
    // compute stable metadata without emitting pages, plus the inbound-link
    // patch loop after the collector flush. The four locale loops between
    // sitemap collection and that patch render the actual pages.
    const renderSectionStart = CODE.indexOf('const perCantonSitemap: Array<');
    const renderSectionEnd = CODE.indexOf('await staticPagesFlushed', renderSectionStart);
    expect(renderSectionStart).toBeGreaterThan(-1);
    expect(renderSectionEnd).toBeGreaterThan(renderSectionStart);
    const renderSection = CODE.slice(renderSectionStart, renderSectionEnd);
    const localeLoopStarts = [...renderSection.matchAll(/for \(const locale of LOCALES\) \{/g)]
      .map((match) => match.index ?? -1)
      .filter((index) => index >= 0);
    const localeLoopSegments = localeLoopStarts.map((start, index) =>
      renderSection.slice(start, localeLoopStarts[index + 1] ?? renderSection.length),
    );
    // The loop that only prepares former paths for the low-yield lookup is
    // intentionally ungated; it does not render or emit a page.
    const renderLoops = localeLoopSegments.filter((segment) => segment.includes('await emit(() => render'));
    const gatedRenderLoops = renderLoops.filter((segment) =>
      /^for \(const locale of LOCALES\) \{\s*if \(!shouldEmitLocale\(locale\)\)/.test(segment),
    );
    expect(renderLoops).toHaveLength(4);
    expect(gatedRenderLoops).toHaveLength(renderLoops.length);

    // Live slug migrations use a compact locale loop, so their shared helper
    // must guard before rendering or writing each redirect page.
    expect(CODE).toContain(
      'for (const migration of liveSlugMigrations) for (const locale of LOCALES) await emitSlugRedirect(locale, migration);',
    );
    expect(CODE).toMatch(
      /const emitSlugRedirect = async \(locale: Locale, migration: EventSlugMigration\) => \{\s*if \(!shouldEmitLocale\(locale\)\) return;/,
    );
  });

  it('waits for writer capacity before rendering and retaining each page', () => {
    expect(CODE).toMatch(
      /const collector = new WriteCollector\(\{[\s\S]{0,160}autoFlushThreshold: 1024,/,
    );
    expect(CODE).toMatch(
      /const emit = async \(renderPage: \(\) => \{ urlPath: string; html: string; wordCount: number \}\) => \{\s*await collector\.awaitDrainSlot\(2\);\s*const rendered = renderPage\(\);/,
    );
    expect(CODE).toMatch(
      /await collector\.awaitDrainSlot\(2\);\s*const html = renderEventSlugRedirectPage\(/,
    );
  });

  it('imports the shared filter rather than re-deriving locale ownership', () => {
    expect(CODE).toMatch(/import \{[^}]*shouldEmitLocale[^}]*\} from '\.\/shared\/localeEmitFilter'/);
  });

  it('leaves the sitemap and cross-locale slug assignment OUTSIDE the gate', () => {
    // These must stay complete for all four locales or the shard publishes
    // truncated hreflang alternates — the exact failure localeEmitFilter's
    // docblock warns about. They are built from perCantonSitemap/detailSlugs,
    // never inside a gated loop.
    const sitemapAt = CODE.indexOf('const sitemapXml = buildSitemap(');
    const historicalSitemapAt = CODE.indexOf('const historicalSitemapShards = buildHistoricalSitemapShards(');
    const gateAt = CODE.indexOf('if (!shouldEmitLocale(locale))');
    expect(sitemapAt).toBeGreaterThan(-1);
    expect(historicalSitemapAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(-1);
    // buildSitemap is called after the loops, at top level of the handler —
    // assert it is not inside a `shouldEmitLocale` guard by checking no gate
    // appears between the last emit loop and it on the same nesting path.
    expect(CODE.slice(sitemapAt, sitemapAt + 200)).not.toContain('shouldEmitLocale');
    expect(CODE.slice(historicalSitemapAt, historicalSitemapAt + 200)).not.toContain('shouldEmitLocale');
  });

  it('still patches inbound hub links for every locale', () => {
    // patchInboundLink is idempotent and skips a hub that isn't on disk, so it
    // stays ungated — the `it` shard already reports only `it` reached.
    const patchLoop = CODE.indexOf('INBOUND_HUBS[locale]');
    expect(patchLoop).toBeGreaterThan(-1);
    const enclosing = CODE.slice(Math.max(0, patchLoop - 300), patchLoop);
    expect(enclosing).not.toContain('shouldEmitLocale');
  });

  it('links localized section hubs directly to their national events index', () => {
    expect(CODE).toContain('href="${nationalIndexPath(locale)}"');
    expect(CODE).toContain('${esc(NATIONAL_COPY[locale].breadcrumbLabel)}');
  });

  it('reports what it skipped, so the next deploy can be compared', () => {
    expect(CODE).toContain('skippedLocaleRenders');
    expect(CODE).toContain('non-owned-locale renders skipped');
  });
});

describe('#5130 — the gate is a no-op on the default all-locale build', () => {
  async function loadFilter(buildLocale: string | undefined) {
    vi.resetModules();
    const prev = process.env.BUILD_LOCALE;
    if (buildLocale === undefined) delete process.env.BUILD_LOCALE;
    else process.env.BUILD_LOCALE = buildLocale;
    try {
      return await import('../build-plugins/shared/localeEmitFilter');
    } finally {
      if (prev === undefined) delete process.env.BUILD_LOCALE;
      else process.env.BUILD_LOCALE = prev;
    }
  }

  it('renders all four locales when BUILD_LOCALE is unset', async () => {
    const f = await loadFilter(undefined);
    expect(f.EMIT_ALL_LOCALES).toBe(true);
    for (const l of ['it', 'en', 'de', 'fr']) expect(f.shouldEmitLocale(l)).toBe(true);
  });

  it.each(['it', 'en', 'de', 'fr'])('on the %s shard renders exactly one locale', async (loc) => {
    const f = await loadFilter(loc);
    const rendered = ['it', 'en', 'de', 'fr'].filter((l) => f.shouldEmitLocale(l));
    expect(rendered).toEqual([loc]);
  });

  it('the collector this gate mirrors really does discard the other three', async () => {
    // The load-bearing claim: WriteCollector.add() drops a non-owned-locale
    // write before doing anything else, so the render was pure waste. Asserted
    // against the source so a future change to that order is caught here.
    const batch = fs.readFileSync(path.join(REPO_ROOT, 'build-plugins/batchWrite.ts'), 'utf8');
    expect(batch).toContain('this.addWithClaim(filePath, content, claim);');
    const addAt = batch.indexOf('private addWithClaim(');
    expect(addAt).toBeGreaterThan(-1);
    // Bound the window by the end of add() instead of a fixed char count:
    // #9131 grew the comments above the existence check past 2000 chars.
    const addEnd = batch.indexOf('\n /**', addAt);
    expect(addEnd).toBeGreaterThan(addAt);
    const body = batch.slice(addAt, addEnd);
    const dropAt = body.indexOf('!EMIT_ALL_LOCALES && !shouldEmitPath(filePath, this._distDir)');
    const claimAt = body.indexOf('claimOutput(filePath, this._pluginName, content)');
    const existsAt = body.indexOf('fs.existsSync(filePath)');
    expect(dropAt).toBeGreaterThan(-1);
    expect(claimAt).toBeGreaterThan(-1);
    expect(existsAt).toBeGreaterThan(-1);
    // The locale drop happens BEFORE the collision claim and before any disk
    // work — i.e. the content is discarded outright, never used for anything.
    expect(dropAt).toBeLessThan(claimAt);
    expect(dropAt).toBeLessThan(existsAt);
  });
});
