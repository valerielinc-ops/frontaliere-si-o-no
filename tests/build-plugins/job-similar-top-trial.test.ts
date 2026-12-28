import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FRESH_LINKS_SALT, linkBucket, ROTATION_LINKS_SALT } from '../../build-plugins/shared/freshLinksExperiment.mjs';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { JOB_POSTING_DESCRIPTION_HTML_SALT } from '../../build-plugins/shared/jobPostingDescriptionHtml';
import { SIMILAR_TOP_SALT, similarTopGroup, similarTopPercent } from '../../build-plugins/shared/similarTopExperiment.mjs';
import { renderSimilarTop } from '../../build-plugins/shared/similarTopSection';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';
import deCopy from '../../services/locales/de-core';
import enCopy from '../../services/locales/en-core';
import frCopy from '../../services/locales/fr-core';
import itCopy from '../../services/locales/it-core';

vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'ZH'] };
});

// The temporary checkout has no source code to fingerprint; the switch in the fingerprint is
// covered by jobsSeoReuse.test.ts, here the input key of each page is what counts.
vi.mock('../../build-plugins/shared/incrementalHtmlReuse.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/incrementalHtmlReuse.mjs')>();
  return {
    ...actual,
    computeJobsSeoEmitterFingerprints: () => Object.fromEntries(actual.JOBS_SEO_EMITTER_KINDS.map((kind) => [kind, `code-${kind}`])),
    computeJobsSeoRenderDataDigest: () => 'render-data',
  };
});

const locales = ['it', 'en', 'de', 'fr'] as const;
type Locale = typeof locales[number];
const SWITCH = 'JOB_SIMILAR_TOP_PERCENT';

describe('the switch and the halves', () => {
  it.each([undefined, '', '0', '49', '51', '100', '50%', '5 0', 'true', 'on', '-50', '50.0', '0x32', 'NaN'])(
    'stays off with %j', (value) => {
      expect(similarTopPercent({ [SWITCH]: value })).toBe(0);
      expect(similarTopGroup('any-offer', similarTopPercent({ [SWITCH]: value }))).toBeNull();
    },
  );

  it('turns on only with 50 and splits the offers in two, never the ones without an identity', () => {
    expect(similarTopPercent({ [SWITCH]: ' 50 ' })).toBe(50);
    const groups = Array.from({ length: 4000 }, (_, i) => similarTopGroup(`offer-${i}`, 50));
    const test = groups.filter((group) => group === 'test').length;
    expect(test + groups.filter((group) => group === 'control').length).toBe(4000);
    expect(test / 4000).toBeGreaterThan(0.46);
    expect(test / 4000).toBeLessThan(0.54);
    expect(similarTopGroup('', 50)).toBeNull();
  });

  it('cuts across the halves of the other trials', () => {
    const others = [FRESH_LINKS_SALT, ROTATION_LINKS_SALT, JOB_POSTING_DESCRIPTION_HTML_SALT];
    expect(others).not.toContain(SIMILAR_TOP_SALT);
    const ids = Array.from({ length: 4000 }, (_, i) => `offer-${i}`);
    for (const salt of others) {
      const inOther = ids.filter((id) => linkBucket(id, salt) < 50);
      const share = inOther.filter((id) => similarTopGroup(id, 50) === 'test').length / inOther.length;
      expect(share, salt).toBeGreaterThan(0.45);
      expect(share, salt).toBeLessThan(0.55);
    }
  });
});

describe('the block', () => {
  const props = {
    cards: ['<li>1</li>', '<li>2</li>', '<li>3</li>', '<li>4</li>'],
    sectionPath: '/cerca-lavoro-ticino/', category: 'health', title: 'Custode & C.',
  };

  it('is nothing at all without a group', () => {
    expect(renderSimilarTop({ ...props, group: null, locale: 'it' })).toEqual({ css: '', mainAttr: '', section: '' });
  });

  it('prints in each language the words the app uses for the same invite', () => {
    const app: Record<Locale, Record<string, string>> = { it: itCopy, en: enCopy, de: deCopy, fr: frCopy };
    const headings = locales.map((locale) => {
      const block = JSDOM.fragment(renderSimilarTop({ ...props, group: 'test', locale }).section);
      expect(block.querySelector('.similar-top-invite p')?.textContent).toBe(app[locale]['jobBoard.similarTop.invite']);
      expect(block.querySelector('.similar-top-invite a')?.textContent).toBe(app[locale]['jobBoard.similarTop.cta']);
      expect(app[locale]['jobBoard.similarTop.success']).toBeTruthy();
      return block.querySelector('h2')?.textContent;
    });
    expect(new Set(headings).size).toBe(4);
  });

  it('links the alert form of the canton list, from the category or, when it says nothing, the title', () => {
    const href = (category: string) => JSDOM.fragment(renderSimilarTop({ ...props, category, group: 'test', locale: 'it' }).section)
      .querySelector('.similar-top-invite a')?.getAttribute('href');
    expect(href('health')).toBe('/cerca-lavoro-ticino/?q=Sanit%C3%A0&alert=1#job-alert-form');
    expect(href('other')).toBe('/cerca-lavoro-ticino/?q=Custode+%26+C.&alert=1#job-alert-form');
    expect(href('')).toBe(href('other'));
  });

  it('uses only semantic colours', () => {
    const { css } = renderSimilarTop({ ...props, group: 'test', locale: 'it' });
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl/i);
    expect(css).toMatch(/\.similar-top-invite\{min-height:\d+px/);
  });
});

/** Real runs of the emitter on invented offers. */
describe('the served pages', () => {
  const now = new Date();
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const text = 'La struttura cerca una persona per il turno diurno. Il lavoro comprende la preparazione dei materiali, il controllo delle consegne, la registrazione delle attività e il contatto con i reparti. Si lavora in un gruppo stabile, con affiancamento iniziale e formazione interna durante i primi mesi. Servono precisione, puntualità e disponibilità a imparare le procedure della sede. Il contratto è a tempo pieno e i turni vengono comunicati con anticipo.';
  const roles = ['Custode', 'Giardiniere', 'Magazziniere', 'Cuoco', 'Falegname', 'Elettricista', 'Contabile', 'Autista'];
  const inEveryLocale = (value: (locale: Locale) => string) =>
    Object.fromEntries(locales.map((locale) => [locale, value(locale)])) as Record<Locale, string>;
  const job = (role: string, i: number) => {
    const slug = `${role.toLowerCase()}-prova-lugano`;
    return {
      id: `offer-fixture-${i}`,
      slug,
      title: role,
      slugByLocale: inEveryLocale((locale) => (locale === 'it' ? slug : `${locale}-${slug}`)),
      titleByLocale: inEveryLocale(() => role),
      description: `${role}. ${text}`,
      descriptionByLocale: inEveryLocale(() => `${role}. ${text}`),
      company: `Ditta Prova ${i} SA`,
      companyKey: `ditta-prova-${i}`,
      category: 'other',
      location: 'Lugano',
      canton: 'TI',
      addressLocality: 'Lugano',
      postalCode: '6900',
      streetAddress: 'Via Prova 1',
      streetAddressSource: 'listing-source',
      url: `https://jobs.example.invalid/offer/${i}/`,
      datePosted: daysAgo(3),
      crawledAt: daysAgo(1),
      postingDateSource: 'reported',
      employmentType: 'FULL_TIME',
      salaryMin: 60000,
      salaryMax: 70000,
    };
  };
  type Offer = ReturnType<typeof job>;
  const jobs = roles.map(job);
  const closed = { ...job('Imbianchino', 90), datePosted: daysAgo(20), crawledAt: daysAgo(6), expiredAt: daysAgo(2) };
  const pagePath = (offer: Offer, locale: Locale) => buildCanonicalJobDetailPath(locale, 'TI', offer.slugByLocale[locale]);
  const roots: string[] = [];

  interface Run {
    page: (offer: Offer, locale: Locale) => string;
    files: Map<string, string>;
    /** Entry of each page in the manifest: what decides if a built page is written again. */
    entries: Map<string, string>;
  }

  async function build(percent: string | undefined): Promise<Run> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-v11-trial-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'data'));
    fs.mkdirSync(path.join(root, 'dist'));
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(root, 'data/canton-url-slugs.json'));
    fs.writeFileSync(path.join(root, 'dist/index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify(jobs));
    fs.writeFileSync(path.join(root, 'data/expired-jobs.json'), JSON.stringify([closed]));
    // A closed offer keeps the addresses the slug registry has published.
    writeAllKnownJobSlugs({ [closed.slug]: inEveryLocale((locale) => pagePath(closed, locale)) }, root);
    vi.stubEnv(SWITCH, percent);
    vi.stubEnv('INCREMENTAL_MANIFEST', '1');
    vi.stubEnv('BUILD_LOCALE', '');
    vi.stubEnv('DEPLOY_BUILD_ID', '123456789');
    vi.resetModules();
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    const { getIncrementalManifestMap } = await import('../../build-plugins/shared/incrementalManifest.mjs');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    const dist = path.join(root, 'dist');
    const files = new Map(fs.readdirSync(dist, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.html'))
      .map((file) => [file, fs.readFileSync(path.join(dist, file), 'utf8')]));
    const manifests = [...(getIncrementalManifestMap(root, [...locales])?.values() ?? [])] as { entriesByPath: Map<string, unknown> }[];
    const entries = new Map(manifests.flatMap((manifest) =>
      [...manifest.entriesByPath].map(([page, entry]): [string, string] => [page, JSON.stringify(entry)])));
    return { files, entries, page: (offer, locale) => files.get(`${pagePath(offer, locale).slice(1)}index.html`)! };
  }

  let off: Run;
  let odd: Run;
  let on: Run;
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    off = await build(undefined);
    odd = await build('100');
    on = await build('50');
  }, 600_000);
  afterAll(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  });

  /** The three places the trial writes in, removed: what is left has to be the page of today. */
  const withoutTrial = (html: string) => html
    .replace(/<style>\.similar-top\{.*?<\/style>/, '')
    .replace(/ data-similar-top=["']?(?:test|control)["']?/, '')
    .replace(/<section class=["']?similar-top["']?>.*?<\/section><div class=["']?similar-top-invite["']?>.*?<\/div>/s, '');

  it('the fixture has offers in both halves', () => {
    expect(new Set(jobs.map((offer) => similarTopGroup(offer.id, 50)))).toEqual(new Set(['test', 'control']));
    for (const offer of jobs) {
      const related = new JSDOM(off.page(offer, 'it')).window.document.querySelectorAll('main.static-job-page section.related a.rja');
      expect(related.length, offer.slug).toBeGreaterThan(3);
    }
  });

  it('is off without the parameter and with a value it does not know: same files, byte for byte', () => {
    expect([...off.files.values()].join('')).not.toContain('similar-top');
    expect([...odd.files.keys()].sort()).toEqual([...off.files.keys()].sort());
    for (const [file, html] of off.files) expect(odd.files.get(file) === html, file).toBe(true);
    expect(off.entries.size).toBeGreaterThan(0);
    expect(odd.entries).toEqual(off.entries);
  });

  it.each(locales)('adds three cards and one invite in the trial half and only marks the other, in %s', (locale) => {
    for (const offer of jobs) {
      const group = similarTopGroup(offer.id, 50);
      const label = `${offer.slug} ${group}`;
      const html = on.page(offer, locale);
      const main = new JSDOM(html).window.document.querySelector<HTMLElement>('main.static-job-page')!;
      expect(main.dataset.similarTop, label).toBe(group);
      const block = main.querySelector('section.similar-top');
      expect(main.querySelectorAll('.similar-top-invite'), label).toHaveLength(group === 'test' ? 1 : 0);
      if (group === 'control') {
        expect(withoutTrial(html) === off.page(offer, locale), label).toBe(true);
        expect(block, label).toBeNull();
        expect(html, label).not.toContain('.similar-top');
        continue;
      }
      // The minifier drops the line break the new block took the place of: nothing a reader can see.
      const joined = (page: string) => page.replace(/>\s+</g, '><');
      expect(joined(withoutTrial(html)) === joined(off.page(offer, locale)), label).toBe(true);
      const hrefs = (scope: Element) => [...scope.querySelectorAll('a.rja')].map((link) => link.getAttribute('href'));
      expect(hrefs(block!), label).toHaveLength(3);
      expect(hrefs(block!), label).toEqual(hrefs(main.querySelector('section.related:not([data-relevant-articles])')!).slice(0, 3));
      for (const href of hrefs(block!)) expect(href).toMatch(/^https:\/\/frontaliereticino\.ch\/[^?#]+\/$/);
      expect(block!.querySelector('ins, .ft-infeed-ad'), label).toBeNull();
      // Description, its apply link where it was, the offers, the invite, the employer, the list at the bottom.
      const order = ['[data-job-description-full]', 'a.cta', 'section.similar-top', '.similar-top-invite', 'a.cb', 'section.related']
        .map((selector) => main.querySelector(selector)!);
      for (let at = 1; at < order.length; at += 1) {
        expect(order[at - 1].compareDocumentPosition(order[at]) & 4, `${label} ${at}`).toBeTruthy();
      }
    }
  });

  it('gives the pages of the trial a new key, so the ones already built are written again', () => {
    for (const offer of jobs) {
      for (const locale of locales) {
        const page = [...off.entries.keys()].find((key) => key.replace(/^\/|\/$/g, '') === pagePath(offer, locale).replace(/^\/|\/$/g, ''));
        expect(page, `${offer.slug} ${locale}`).toBeDefined();
        expect(on.entries.get(page!), `${offer.slug} ${locale}`).not.toBe(off.entries.get(page!));
      }
    }
  });

  it('serves the same half at the other addresses of an offer, and leaves the closed offer and every other page alone', () => {
    const leaf = (file: string) => file.replace(/(?:\/index)?\.html$/, '').split('/').pop()!;
    const offerAt = new Map(jobs.flatMap((offer) => locales.map((locale) => [offer.slugByLocale[locale], offer] as const)));
    const untouched: string[] = [];
    for (const [file, html] of on.files) {
      const offer = offerAt.get(leaf(file));
      if (offer && html.includes('static-job-page')) {
        expect(html.match(/ data-similar-top=["']?(test|control)/)?.[1], file).toBe(similarTopGroup(offer.id, 50));
        continue;
      }
      untouched.push(file);
      expect(html === off.files.get(file), file).toBe(true);
      expect(html, file).not.toContain('similar-top');
    }
    expect([...on.files.keys()].sort()).toEqual([...off.files.keys()].sort());
    for (const locale of locales) expect(untouched).toContain(`${pagePath(closed, locale).slice(1)}index.html`);
  });
});
