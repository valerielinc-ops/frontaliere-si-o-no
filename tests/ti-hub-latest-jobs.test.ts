import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyTiHubLatestJobsSlot,
  renderTiHubLatestJobsBlock,
  summarizeTiHubInventory,
  TI_HUB_LATEST_JOBS_LIMIT,
  TI_HUB_LATEST_JOBS_MARKER,
  TI_HUB_LATEST_JOBS_SLOT,
} from '../build-plugins/shared/tiHubLatestJobs';
import {
  CANTON_LISTING_GRID_END,
  CANTON_LISTING_GRID_START,
  replaceCantonJobListingGrid,
} from '../build-plugins/shared/cantonJobListingGrid';
import { renderJobCardsWithInfeedAds } from '../build-plugins/shared/jobCardsWithInfeedAds';
import { patchTiHubFile, tiHubIndexPath, tiHubLatestJobsPlugin } from '../build-plugins/tiHubLatestJobsPlugin';
import {
  _resetJobsSeoPagesSignalForTests,
  registerJobsSeoPagesProducer,
  resolveJobsSeoPagesFlushed,
  resolveStaticPagesFlushed,
  setTiHubLatestJobsBlocks,
} from '../build-plugins/shared/buildSignals';
import { shouldEmitLocale } from '../build-plugins/shared/localeEmitFilter';
import { SECTION_LEGACY_TI_ROOT } from '../build-plugins/shared/cantonSection';
import {
  buildCantonHubH1,
  buildListingHubH1,
  buildListingHubTitle,
} from '../services/seo/job-board-titles';
import { buildListingHubMeta } from '../services/seo/meta-descriptions';
import { buildJobBoardSeo } from '../build-plugins/jobBoardSeoPure';
import { salaryStatsJobHubHref } from '../build-plugins/salaryStatsChCantonPages';

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

function job(i: number, extra: Record<string, unknown> = {}) {
  return {
    job: {
      title: `Ruolo ${i}`,
      company: i % 2 ? 'EOC' : 'PEMSA',
      location: i % 3 ? 'Lugano' : 'Bellinzona',
      canton: 'TI',
      datePosted: daysAgo(i),
      ...extra,
    },
    href: `https://frontaliereticino.ch/cerca-lavoro-ticino/ruolo-${i}/`,
  };
}

const STATS = summarizeTiHubInventory([
  { location: 'Lugano', company: 'EOC' },
  { location: 'Lugano, TI', company: 'eoc' },
  { location: 'Bellinzona', company: 'PEMSA' },
]);

describe('summarizeTiHubInventory', () => {
  it('counts cities by first comma part and employers case-insensitively', () => {
    expect(STATS.topCity).toEqual({ name: 'Lugano', count: 2 });
    expect(STATS.employerCount).toBe(2);
    expect(STATS.topEmployer).toEqual({ name: 'EOC', count: 2 });
  });

  it('returns empty stats for an empty pool', () => {
    expect(summarizeTiHubInventory([])).toEqual({ topCity: null, employerCount: 0, topEmployer: null });
  });
});

describe('renderTiHubLatestJobsBlock', () => {
  const base = {
    stats: STATS,
    todayHref: '/cerca-lavoro-ticino/offerte-di-lavoro-ticino-oggi/',
    allHref: '/cerca-lavoro-ticino/tutti/',
  };

  it('renders nothing without a linkable job, so the hub never shows an empty grid', () => {
    expect(renderTiHubLatestJobsBlock({ ...base, locale: 'it', jobs: [] })).toBe('');
  });

  it('keeps the fresh link block after the card grid inside the existing section', () => {
    const freshHtml = '<div data-fresh-jobs><h2>Annunci aggiunti</h2></div>';
    const html = renderTiHubLatestJobsBlock({ ...base, locale: 'it', jobs: [job(1)], freshHtml });

    expect(html.indexOf('data-fresh-jobs')).toBeGreaterThan(html.indexOf('data-listing-grid'));
    expect(html.match(/<\/section>/g)).toHaveLength(1);
    expect(html).toContain(`</div>${freshHtml}</section>`);
  });

  it('keeps a link-only fresh block when there are no rich cards', () => {
    const freshHtml = '<div data-fresh-jobs><ul><li>Annuncio recente</li></ul></div>';
    const html = renderTiHubLatestJobsBlock({ ...base, locale: 'it', jobs: [], freshHtml });

    expect(html).toContain('data-listing-grid');
    expect(html).toContain(freshHtml);
    expect(html.match(/<\/section>/g)).toHaveLength(1);
  });

  it('puts the short answer of the hub before everything else', () => {
    const answerHtml = '<p data-hub-answer>In Ticino ci sono 2 offerte.</p>';
    const html = renderTiHubLatestJobsBlock({ ...base, locale: 'it', jobs: [job(1)], answerHtml });
    expect(html).toContain(`<section ${TI_HUB_LATEST_JOBS_MARKER}>${answerHtml}`);
  });

  it('links every card to its active detail URL and caps the grid', () => {
    const jobs = Array.from({ length: TI_HUB_LATEST_JOBS_LIMIT + 5 }, (_, i) => job(i));
    const html = renderTiHubLatestJobsBlock({ ...base, locale: 'it', jobs });
    expect(html).toContain(TI_HUB_LATEST_JOBS_MARKER);
    expect(html).toContain('Ultime offerte di lavoro in Ticino');
    // The shared card renderer emits site-relative hrefs (trailing slash kept).
    const hrefs = [...html.matchAll(/href="(\/cerca-lavoro-ticino\/ruolo-\d+\/)"/g)].map((m) => m[1]);
    expect(new Set(hrefs).size).toBe(TI_HUB_LATEST_JOBS_LIMIT);
    expect(html).toContain('href="/cerca-lavoro-ticino/offerte-di-lavoro-ticino-oggi/"');
    expect(html).toContain('href="/cerca-lavoro-ticino/tutti/"');
    // Data area order (AGENTS.md landing order): tiles → CTA → listing.
    expect(html.indexOf('data-stat-tile-grid')).toBeLessThan(html.indexOf('data-primary-cta'));
    expect(html.indexOf('data-primary-cta')).toBeLessThan(html.indexOf('data-listing-grid'));
    expect(html).toContain('class="space-y-3 min-h-[600px] my-6 [content-visibility:auto] [contain-intrinsic-size:auto_2900px]"');
    expect(html).not.toContain('sm:grid-cols-2');
    expect(html).not.toContain('lg:grid-cols-3');
    expect(html).toContain('[content-visibility:auto]');
    expect(html).toContain('[contain-intrinsic-size:auto_2900px]');
  });

  it('places the in-feed ads of the app after cards 3, 6 and 9, never after the last one', () => {
    const withAds = (count: number) => {
      const jobs = Array.from({ length: count }, (_, i) => job(i + 1));
      const cardsHtml = renderJobCardsWithInfeedAds({ locale: 'it', canton: 'TI', jobs, adExperimentActive: false });
      return renderTiHubLatestJobsBlock({ ...base, locale: 'it', jobs, cardsHtml });
    };
    const adPositions = (html: string) => html.split('class="ft-infeed-ad')
      .slice(0, -1)
      .map((_, i, parts) => parts.slice(0, i + 1).join('').split('<article').length - 1);

    expect(adPositions(withAds(TI_HUB_LATEST_JOBS_LIMIT))).toEqual([3, 6, 9]);
    expect(adPositions(withAds(3))).toEqual([]);
    // The patcher cuts the block at its first </section>: the ads must not add one.
    expect(withAds(TI_HUB_LATEST_JOBS_LIMIT).match(/<\/section>/g)).toHaveLength(1);
  });

  it('keeps the ad markup out of the module the client imports', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../build-plugins/shared/tiHubLatestJobs.ts'), 'utf8');
    expect(source).not.toMatch(/from '[^']*(adSlotHtml|jobCardsWithInfeedAds)'/);
  });

  it('shows one localized date for the newest source-reported posting among the rendered cards', () => {
    const older = job(3, { postingDateSource: 'reported' });
    const newest = job(2, { postingDateSource: 'reported' });
    const fallback = job(1, { postingDateSource: 'first-seen', firstSeenAt: daysAgo(1) });
    const outsideGrid = job(0, { postingDateSource: 'reported' });
    const withoutOutside = [older, fallback, newest, ...Array.from({ length: 9 }, (_, i) => job(i + 5))];

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      for (const list of [withoutOutside, [...withoutOutside].reverse()]) {
        const html = renderTiHubLatestJobsBlock({ ...base, locale, jobs: [...list, outsideGrid] });
        const dates = [...html.matchAll(/<time data-ti-hub-latest-posting datetime="([^"]+)">([^<]+)<\/time>/g)];
        expect(dates).toHaveLength(1);
        expect(dates[0][1]).toBe(newest.job.datePosted);
        expect(dates[0][2]).toBe(new Intl.DateTimeFormat(`${locale}-CH`, {
          dateStyle: 'long',
          timeZone: 'Europe/Zurich',
        }).format(new Date(newest.job.datePosted)));
        expect(html.indexOf('data-ti-hub-latest-posting')).toBeLessThan(html.indexOf('data-listing-grid'));
      }
    }
  });

  it('omits the date when linked jobs carry only unverified, invalid or future dates', () => {
    const jobs = [
      job(1),
      job(2, { postingDateSource: 'reported', datePosted: 'invalid', firstSeenAt: daysAgo(2) }),
      job(3, { postingDateSource: 'reported', datePosted: daysAgo(-1) }),
    ];
    const html = renderTiHubLatestJobsBlock({ ...base, locale: 'it', jobs });
    expect(html).toContain('data-listing-grid');
    expect(html).not.toContain('data-ti-hub-latest-posting');
  });

  it('escapes crawler-sourced stat values', () => {
    const html = renderTiHubLatestJobsBlock({
      ...base,
      locale: 'en',
      jobs: [job(1)],
      stats: { topCity: { name: '<b>Lugano</b>', count: 3 }, employerCount: 1, topEmployer: null },
    });
    expect(html).not.toContain('<b>Lugano</b>');
    expect(html).toContain('&lt;b&gt;Lugano&lt;/b&gt;');
  });

  it('has its own heading in every locale', () => {
    const headings = (['it', 'en', 'de', 'fr'] as const).map((locale) =>
      renderTiHubLatestJobsBlock({ ...base, locale, jobs: [job(1)] }).match(/<h2[^>]*>([^<]+)<\/h2>/)?.[1],
    );
    expect(new Set(headings).size).toBe(4);
  });
});

describe('applyTiHubLatestJobsSlot / patchTiHubFile', () => {
  const page = `<h1>x</h1><div>${TI_HUB_LATEST_JOBS_SLOT}<h2>rest</h2></div>`;

  it('replaces the slot, clears it when the block is empty, and is idempotent', () => {
    const block = `<section ${TI_HUB_LATEST_JOBS_MARKER}>cards</section>`;
    const inserted = applyTiHubLatestJobsSlot(page, block);
    expect(inserted.outcome).toBe('inserted');
    expect(inserted.html).toContain('cards');
    expect(inserted.html).not.toContain(TI_HUB_LATEST_JOBS_SLOT);
    expect(applyTiHubLatestJobsSlot(inserted.html, block).outcome).toBe('duplicate');
    const cleared = applyTiHubLatestJobsSlot(page, '');
    expect(cleared.outcome).toBe('cleared');
    expect(cleared.html).toBe('<h1>x</h1><div><h2>rest</h2></div>');
    expect(applyTiHubLatestJobsSlot('<h1>x</h1>', block).outcome).toBe('no-slot');
  });

  it('replaces an existing Ticino block with current content on a later fast publish', () => {
    const previous = `<section ${TI_HUB_LATEST_JOBS_MARKER}>old cards</section>`;
    const pageWithPrevious = `<h1>x</h1>${previous}<footer>kept</footer>`;
    const current = `<section ${TI_HUB_LATEST_JOBS_MARKER}>new cards</section>`;
    const result = applyTiHubLatestJobsSlot(pageWithPrevious, current);
    expect(result.outcome).toBe('inserted');
    expect(result.html).toContain('new cards');
    expect(result.html).not.toContain('old cards');
    expect(result.html).toContain('<footer>kept</footer>');
  });

  it('replaces only the marked canton listing grid and fails closed without unique markers', () => {
    const page = `<main>${CANTON_LISTING_GRID_START}<old-grid>${CANTON_LISTING_GRID_END}</main>`;
    const result = replaceCantonJobListingGrid(page, '<new-grid>');
    expect(result).toBe('<main><new-grid></main>');
    expect(() => replaceCantonJobListingGrid('<main>unmarked</main>', '<new-grid>')).toThrow(/listing grid/u);
  });

  it('writes the patched hub file and reports a missing one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-hub-'));
    const file = path.join(dir, 'index.html');
    fs.writeFileSync(file, page);
    expect(patchTiHubFile(file, `<section ${TI_HUB_LATEST_JOBS_MARKER}>ok</section>`)).toBe('inserted');
    expect(fs.readFileSync(file, 'utf-8')).toContain('>ok<');
    expect(patchTiHubFile(path.join(dir, 'missing.html'), 'x')).toBe('missing-file');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('Ticino hub metadata', () => {
  it('keeps the measured count without refresh promises or fixed sector lists in any locale', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      for (const count of [0, 2, 943]) {
        const description = buildListingHubMeta({ locale, count });
        expect(description).not.toMatch(/\b(?:oggi|today|heute|eoc|sanità|healthcare|pflege|santé)\b|ogni giorno|daily|täglich|aujourd'hui|chaque jour|à jour|actualisées/i);
        if (count > 0) expect(description).toContain(String(count));
      }
    }
  });
});

describe('job hub H1 builders', () => {
  it('states the head query and the live count on the Ticino hub, distinct from the title', () => {
    expect(buildListingHubH1({ locale: 'it', count: 943 })).toBe('Offerte di lavoro in Ticino: 943 annunci attivi');
    expect(buildListingHubH1({ locale: 'en', count: 943 })).toBe('Jobs in Ticino: 943 open vacancies');
    expect(buildListingHubH1({ locale: 'de', count: 1200 })).toBe("Stellenangebote im Tessin: 1'200 offene Stellen");
    expect(buildListingHubH1({ locale: 'fr', count: 0 })).toBe('Offres d’emploi au Tessin');
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const seo = buildJobBoardSeo(locale, 943, 2026);
      expect(seo.h1).toBe(buildListingHubH1({ locale, count: 943 }));
      expect(seo.h1).not.toBe(seo.title);
    }
  });

  it('replaces the bare canton-name H1 with the searched shape', () => {
    expect(buildCantonHubH1({ locale: 'it', cantonDisplay: 'Zurigo', count: 8205 })).toBe("Lavoro Zurigo: 8'205 offerte di lavoro attive");
    expect(buildCantonHubH1({ locale: 'it', cantonDisplay: 'Svizzera', count: 10 })).toBe('Lavoro in Svizzera: 10 offerte di lavoro attive');
    expect(buildCantonHubH1({ locale: 'en', cantonDisplay: 'Geneva', count: 0 })).toBe('Jobs in Geneva');
    expect(buildCantonHubH1({ locale: 'de', cantonDisplay: 'Wallis', count: 5 })).toBe('Jobs im Wallis: 5 offene Stellen');
    expect(buildCantonHubH1({ locale: 'fr', cantonDisplay: 'Genève', count: 1099 })).toBe("Emploi dans le canton de Genève : 1'099 offres actives");
  });

  it('no longer pads the German hub title with a stray "kostenlos"', () => {
    for (const count of [1, 99, 938, 12582]) {
      expect(buildListingHubTitle({ locale: 'de', count, year: 2026 })).not.toContain('kostenlos');
    }
  });
});

describe('salary page → canton job hub link', () => {
  it('targets the canton job hub with a trailing slash in every locale', () => {
    expect(salaryStatsJobHubHref('it', 'TI')).toBe('/cerca-lavoro-ticino/');
    expect(salaryStatsJobHubHref('it', 'ZH')).toBe('/cerca-lavoro-zurigo/');
    expect(salaryStatsJobHubHref('fr', 'GE')).toBe('/fr/trouver-emploi-geneve/');
    expect(salaryStatsJobHubHref('de', 'TI')).toBe('/de/jobs-im-tessin/');
  });
});

describe('tiHubLatestJobsPlugin closeBundle', () => {
  it('waits for both producers before checking a dist created during closeBundle', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-hub-late-dist-'));
    const dist = path.join(root, 'dist');
    const previousFastBuild = process.env.FAST_BUILD;
    let pluginRun: Promise<void> | undefined;
    let finished = false;
    delete process.env.FAST_BUILD;
    _resetJobsSeoPagesSignalForTests();
    registerJobsSeoPagesProducer();
    setTiHubLatestJobsBlocks(null);

    try {
      const plugin = tiHubLatestJobsPlugin(root) as { closeBundle: () => Promise<void> };
      pluginRun = plugin.closeBundle().then(() => { finished = true; });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(finished).toBe(false);
      expect(fs.existsSync(dist)).toBe(false);

      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        const indexPath = tiHubIndexPath(dist, locale);
        fs.mkdirSync(path.dirname(indexPath), { recursive: true });
        fs.writeFileSync(indexPath, `<h1>x</h1>${TI_HUB_LATEST_JOBS_SLOT}`);
      }

      resolveStaticPagesFlushed();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(finished).toBe(false);
      resolveJobsSeoPagesFlushed();
      await pluginRun;
      pluginRun = undefined;

      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        if (!shouldEmitLocale(locale)) continue;
        expect(fs.readFileSync(tiHubIndexPath(dist, locale), 'utf-8')).toBe('<h1>x</h1>');
      }
    } finally {
      resolveStaticPagesFlushed();
      resolveJobsSeoPagesFlushed();
      if (pluginRun) await pluginRun.catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
      if (previousFastBuild === undefined) delete process.env.FAST_BUILD;
      else process.env.FAST_BUILD = previousFastBuild;
      _resetJobsSeoPagesSignalForTests();
    }
  });

  const run = async (rootDir: string) => {
    const prev = process.env.FAST_BUILD;
    process.env.FAST_BUILD = '1'; // no jobsSeo producer: blocks stay null → slot cleared
    resolveStaticPagesFlushed();
    try {
      const plugin = tiHubLatestJobsPlugin(rootDir) as { closeBundle: () => Promise<void> };
      await plugin.closeBundle();
    } finally {
      if (prev === undefined) delete process.env.FAST_BUILD;
      else process.env.FAST_BUILD = prev;
    }
  };

  it('fails the build when an emitted hub is missing or lost its slot', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-hub-plugin-'));
    const dist = path.join(root, 'dist');
    fs.mkdirSync(dist);
    for (const locale of ['it', 'en', 'de'] as const) {
      fs.mkdirSync(path.dirname(tiHubIndexPath(dist, locale)), { recursive: true });
      fs.writeFileSync(tiHubIndexPath(dist, locale), `<h1>x</h1>${locale === 'de' ? '' : TI_HUB_LATEST_JOBS_SLOT}`);
    }
    await expect(run(root)).rejects.toThrow(/de=no-slot, fr=missing-file/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('clears the slot on every hub when there is no producer block', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-hub-plugin-'));
    const dist = path.join(root, 'dist');
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      fs.mkdirSync(path.dirname(tiHubIndexPath(dist, locale)), { recursive: true });
      fs.writeFileSync(tiHubIndexPath(dist, locale), `<h1>x</h1>${TI_HUB_LATEST_JOBS_SLOT}`);
    }
    await run(root);
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(fs.readFileSync(tiHubIndexPath(dist, locale), 'utf-8')).toBe('<h1>x</h1>');
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
});

/**
 * `buildPage()` in staticPagesPlugin.ts is not callable on its own (see
 * tests/spa-tab-static-content.test.ts), so the slot contract is pinned on the
 * source: deploy 40087494526 failed with de/fr/en=no-slot because the slot was
 * pushed only inside the `isJobsIndex` branch, which the en/de/fr hubs never
 * reach (SECTION_EDITORIAL / LOCALE_EDITORIAL branches come first).
 */
describe('staticPagesPlugin emits the slot on every locale hub', () => {
  const src = fs.readFileSync(path.join(__dirname, '../build-plugins/staticPagesPlugin.ts'), 'utf-8');

  it('inserts the slot after the editorial branch chain, before editorialHtml is rendered', () => {
    const guard = src.indexOf('if (isJobsIndex && !editorialBlocks.includes(TI_HUB_LATEST_JOBS_SLOT)) editorialBlocks.unshift(TI_HUB_LATEST_JOBS_SLOT);');
    const render = src.indexOf('const editorialHtml = localizeOfficialSourceRootLinks(');
    const lastBranchPush = src.lastIndexOf('editorialBlocks.push(', render);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(lastBranchPush);
    expect(guard).toBeLessThan(render);
  });

  it('isJobsIndex matches all four Ticino hub roots', () => {
    const m = src.match(/const isJobsIndex = (\/.+\/)\.test\(canonicalPath\);/);
    expect(m).not.toBeNull();
    const rx = new Function(`return ${m![1]};`)() as RegExp;
    for (const root of Object.values(SECTION_LEGACY_TI_ROOT)) {
      expect(rx.test(`${root}/`)).toBe(true);
    }
  });
});
