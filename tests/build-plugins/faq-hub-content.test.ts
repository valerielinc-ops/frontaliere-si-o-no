/**
 * Regression coverage for issue #3653 (FAQ hub fiscal entries + internal
 * linking to the tax-guide pillar pages and the evergreen salary-hub tax
 * articles).
 *
 * Three things are guarded here because they were the concrete risks of
 * growing `data/faq-hub/category-fisco.ts` past its original fixed size:
 *
 * 1. `faqHubPlugin.ts` used to hardcode "100" (total Q&A) and "(10)" (per
 *    category count) directly in the on-page copy/TOC. Adding entries
 *    without also making those dynamic would ship a page that visibly
 *    lies about its own content. This test asserts the FAQPage JSON-LD
 *    `mainEntity` length always matches `ALL_FAQ_HUB.length` and that the
 *    stale "100 ..." strings are gone from the rendered HTML.
 * 2. The per-category TOC count must track `getFaqHubByCategory(cat).length`
 *    for every category, not just fisco.
 * 3. `FaqHubRelatedLink.href` was extended to accept a
 *    `Record<locale, path>` so new entries can link to locale-specific
 *    routes without hardcoding a single locale's path and reusing it
 *    across all 4 rendered pages (the exact anti-pattern fixed in #3686
 *    for build-plugins/salaryHubArticles.ts). This test proves the three
 *    new fisco entries actually resolve a different href per locale.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../../build-plugins/constants';
import { faqHubPlugin, __renderFaqEntryPageForTest } from '../../build-plugins/faqHubPlugin';
import {
  ALL_FAQ_HUB,
  FAQ_HUB_CATEGORIES,
  FAQ_HUB_LOCALES,
  buildFaqHubPath,
  getFaqHubByCategory,
} from '../../data/faq-hub';
import { extractJsonLdBlocks, flattenSchemas } from '../post-build/seo-helpers';

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'faq-hub-content-test-'));
  fs.mkdirSync(path.join(tempRoot, 'dist'));
  tempRoots.push(tempRoot);
  return tempRoot;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Attribute matcher tolerant to `build-plugins/shared/htmlMinify.ts` step 5
 * ("remove quotes from HTML5-safe attribute values"): a value like `fh-lnk`
 * or a kebab-case id gets unquoted (`class=fh-lnk`) unless it ends in `/`
 * (every route path here does, per the site's mandatory-trailing-slash
 * convention, so hrefs stay quoted — but we don't rely on that either way).
 */
function attrEq(name: string, value: string): string {
  const v = escapeRegex(value);
  return `${name}=(?:"${v}"|${v})`;
}

async function runCloseBundle(plugin: Plugin): Promise<void> {
  await (plugin as unknown as { closeBundle: () => Promise<void> }).closeBundle();
}

afterEach(() => {
  while (tempRoots.length) {
    const dir = tempRoots.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function buildAllLocaleHtml(): Promise<Record<string, string>> {
  const tempRoot = makeTempRoot();
  await runCloseBundle(faqHubPlugin(tempRoot));
  const out: Record<string, string> = {};
  for (const locale of FAQ_HUB_LOCALES) {
    const urlPath = buildFaqHubPath(locale);
    const htmlPath = path.join(tempRoot, 'dist', urlPath, 'index.html');
    expect(fs.existsSync(htmlPath), `missing rendered page for locale ${locale}: ${htmlPath}`).toBe(true);
    out[locale] = fs.readFileSync(htmlPath, 'utf-8');
  }
  return out;
}

describe('FAQ hub (AE-5) — dynamic count sync (#3653 regression)', () => {
  it('FAQPage mainEntity count matches ALL_FAQ_HUB.length on every locale page, no stale "100" copy', async () => {
    const htmlByLocale = await buildAllLocaleHtml();

    for (const locale of FAQ_HUB_LOCALES) {
      const html = htmlByLocale[locale];
      const schemas = flattenSchemas(extractJsonLdBlocks(html));
      const faqPage = schemas.find((s) => s['@type'] === 'FAQPage');
      expect(faqPage, `${locale}: missing FAQPage JSON-LD`).toBeDefined();

      const mainEntity = faqPage?.mainEntity;
      expect(Array.isArray(mainEntity), `${locale}: FAQPage.mainEntity must be an array`).toBe(true);
      expect(mainEntity.length, `${locale}: FAQPage entity count must track ALL_FAQ_HUB`).toBe(
        ALL_FAQ_HUB.length,
      );

      // Regression guard: the old hardcoded "100 domande/risposte/FAQs/..."
      // copy must never resurface once the data set grows past 100.
      expect(html).not.toMatch(
        /\b100\s+(domande|risposte|FAQs?|answers|Fragen|Antworten|questions|réponses)\b/i,
      );
    }
  });

  it('per-category TOC count matches getFaqHubByCategory(cat).length for every category', async () => {
    const htmlByLocale = await buildAllLocaleHtml();
    const html = htmlByLocale.it;

    for (const cat of FAQ_HUB_CATEGORIES) {
      const count = getFaqHubByCategory(cat).length;
      const re = new RegExp(
        `${attrEq('href', `#cat-${cat}`)}[^>]*>[^<]*</a>[\\s\\S]{0,10}${attrEq(
          'class',
          'fh-tocc',
        )}>\\(${count}\\)</span>`,
      );
      expect(re.test(html), `TOC entry for category "${cat}" should read (${count})`).toBe(true);
    }

    // The 2027 withholding-tax FAQ adds a fourteenth fiscal entry.
    expect(getFaqHubByCategory('fisco').length).toBe(14);
  });
});

describe('FAQ hub (AE-5) — new fisco entries link internally per-locale (#3653)', () => {
  const NEW_ENTRY_IDS = [
    'fisco-guida-completa-tassazione-2026',
    'fisco-impatto-coniuge-figli-netto',
    'fisco-zona-frontaliera-20km-fiscalita',
  ];

  function extractArticle(html: string, id: string): string {
    const re = new RegExp(`<article ${attrEq('id', id)}[\\s\\S]*?</article>`);
    const match = re.exec(html);
    return match ? match[0] : '';
  }

  it('renders on every locale page with non-empty question/answer text', async () => {
    const htmlByLocale = await buildAllLocaleHtml();
    for (const locale of FAQ_HUB_LOCALES) {
      const html = htmlByLocale[locale];
      for (const id of NEW_ENTRY_IDS) {
        const articleHtml = extractArticle(html, id);
        expect(articleHtml, `${locale}: entry "${id}" missing from rendered page`).not.toBe('');
        // Inner HTML, then tags stripped: the heading wraps the question in an
        // <a> to its own per-question page (#5008), so a text-only capture
        // (`[^<]+`) matched nothing. What the test means is "the question text
        // is there and non-empty", which is markup-shape independent.
        const questionInner = new RegExp(
          `<h3 ${attrEq('class', 'fh-qt')}>([\\s\\S]*?)</h3>`,
        ).exec(articleHtml)?.[1];
        const question = questionInner?.replace(/<[^>]+>/g, '').trim();
        const answer = new RegExp(`<p ${attrEq('class', 'fh-qa')}>([\\s\\S]*?)</p>`).exec(articleHtml)?.[1];
        expect(question && question.trim().length > 0, `${locale}: entry "${id}" has empty question`).toBe(
          true,
        );
        expect(answer && answer.trim().length > 20, `${locale}: entry "${id}" has too-short answer`).toBe(
          true,
        );
      }
    }
  });

  it('resolves a distinct related-link href per locale (Record<locale, path> pattern, not one IT path reused)', async () => {
    const htmlByLocale = await buildAllLocaleHtml();

    for (const id of NEW_ENTRY_IDS) {
      const hrefByLocale: Record<string, string> = {};
      for (const locale of FAQ_HUB_LOCALES) {
        const html = htmlByLocale[locale];
        const articleHtml = extractArticle(html, id);
        expect(articleHtml, `${locale}: entry "${id}" missing`).not.toBe('');
        const hrefMatch = new RegExp(`href=(?:"([^"]+)"|([^\\s>]+))\\s+${attrEq(
          'class',
          'fh-lnk',
        )}`).exec(articleHtml);
        expect(hrefMatch, `${locale}: entry "${id}" has no related-link href`).toBeTruthy();
        hrefByLocale[locale] = (hrefMatch![1] ?? hrefMatch![2])!;

        // Every rendered href must itself carry the correct locale prefix
        // (or be the IT-rooted path for the it locale, which has none).
        if (locale !== 'it') {
          expect(
            hrefByLocale[locale].startsWith(`/${locale}/`),
            `${locale}: entry "${id}" related-link href "${hrefByLocale[locale]}" must be locale-prefixed`,
          ).toBe(true);
        }
      }

      expect(hrefByLocale.it, `entry "${id}": EN href must differ from IT`).not.toBe(hrefByLocale.en);
      expect(hrefByLocale.it, `entry "${id}": DE href must differ from IT`).not.toBe(hrefByLocale.de);
      expect(hrefByLocale.it, `entry "${id}": FR href must differ from IT`).not.toBe(hrefByLocale.fr);
    }
  });
});

describe('FAQ fiscal annual coverage', () => {
  it('keeps both 2027 tax answers eligible in all four locales', () => {
    for (const id of ['fisco-imposta-fonte-ticino-2027', 'fisco-imposta-fonte-aliquote-ticino']) {
      const entry = ALL_FAQ_HUB.find((candidate) => candidate.id === id)!;
      for (const locale of FAQ_HUB_LOCALES) {
        expect(countHtmlBodyWords(entry.answer[locale]), `${id} ${locale}`).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
      }
    }
  });
});

describe('FAQ hub — audit title lengths', () => {
  it('keeps the reported Italian FAQ titles concise without changing their questions', () => {
    const targets = [
      ['diritti-cassa-integrazione-rht', 'RHT e frontalieri: cassa integrazione'],
      ['diritti-disoccupazione-naspi-frontaliere', 'NASpI per frontalieri licenziati'],
      ['fisco-credito-imposta-80-percento', 'Credito d’imposta: tasse svizzere'],
      ['fisco-imposta-fonte-aliquote-ticino', 'Aliquote alla fonte Ticino: come scegliere la tabella'],
      ['permessi-residenza-aire-italia', 'Permesso G e iscrizione AIRE'],
      ['vita-quotidiana-parcheggio-multa-circolazione', 'Multe svizzere: pagare dall’Italia'],
    ] as const;

    for (const [id, expectedTitle] of targets) {
      const entry = ALL_FAQ_HUB.find((candidate) => candidate.id === id);
      expect(entry, `missing FAQ entry ${id}`).toBeDefined();
      const rendered = __renderFaqEntryPageForTest(
        entry!,
        'it',
        new Set<string>(),
        new Set(['it']),
      );
      const title = rendered.html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
      expect(title, id).toContain(expectedTitle);
      expect(title.length, id).toBeLessThanOrEqual(60);
    }
  });

  it('keeps the English and German FAQ hub titles within the 60-character target', async () => {
    const htmlByLocale = await buildAllLocaleHtml();
    for (const locale of ['en', 'de'] as const) {
      const title = htmlByLocale[locale].match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
      expect(title, locale).toBeTruthy();
      expect(title.length, locale).toBeLessThanOrEqual(60);
    }
  });
});

/**
 * Regression coverage for issue #4398 (FAQPage `acceptedAnswer.text` was cut
 * to ~280 chars / ~38 words average via `truncateForSchema`, while the
 * visible on-page answer averages 114.7 words — the JSON-LD that AI
 * crawlers/AI Overviews parse contradicted the page). `truncateForSchema`
 * was removed entirely (no other callers); the schema text must now track
 * the visible answer length for every entry whose full answer exceeds the
 * old 280-char cap.
 */
describe('FAQ hub — acceptedAnswer.text is not truncated to 280 chars (#4398)', () => {
  it('JSON-LD acceptedAnswer.text length tracks the visible answer length (IT)', async () => {
    const htmlByLocale = await buildAllLocaleHtml();
    const html = htmlByLocale.it;
    const schemas = flattenSchemas(extractJsonLdBlocks(html));
    const faqPage = schemas.find((s) => s['@type'] === 'FAQPage');
    expect(faqPage, 'missing FAQPage JSON-LD').toBeDefined();

    const mainEntity = faqPage?.mainEntity as Array<{ acceptedAnswer: { text: string } }>;
    expect(Array.isArray(mainEntity)).toBe(true);

    const visibleTexts: string[] = [];
    const articleRe = new RegExp(`<p ${attrEq('class', 'fh-qa')}>([\\s\\S]*?)</p>`, 'g');
    let match: RegExpExecArray | null;
    while ((match = articleRe.exec(html)) !== null) {
      visibleTexts.push(match[1].replace(/<[^>]+>/g, ''));
    }
    expect(visibleTexts.length, 'article count must match FAQPage mainEntity count').toBe(mainEntity.length);

    let overCapVisible = 0;
    let stillTruncatedInJsonLd = 0;
    for (let i = 0; i < mainEntity.length; i++) {
      const visibleLen = visibleTexts[i].length;
      const jsonLdLen = mainEntity[i].acceptedAnswer.text.length;
      if (visibleLen > 280) {
        overCapVisible++;
        // Old bug: truncateForSchema(text, 280) capped acceptedAnswer.text
        // well below the visible length for every long answer. If the cap
        // ever comes back, jsonLdLen would sit near/below 280 while
        // visibleLen stays in the 500-1200 char range (80-180 word answers).
        if (jsonLdLen < visibleLen - 100) stillTruncatedInJsonLd++;
      }
    }
    // Sanity: most FAQ answers are long enough to have hit the old cap —
    // otherwise this test would trivially pass without exercising the bug.
    expect(overCapVisible).toBeGreaterThan(mainEntity.length * 0.8);
    expect(
      stillTruncatedInJsonLd,
      'acceptedAnswer.text must not be truncated relative to the visible answer',
    ).toBe(0);
  });
});

/**
 * Regression coverage for issue #4405 (206 authoritative `[fonte: X]` /
 * `[source: X]` / `[Quelle: X]` citations across the FAQ hub, zero of them
 * hyperlinked). `linkifyCitations()` now converts every inline citation
 * into the same `[label](href)` markdown syntax the page already renders
 * as a real `<a href>` via `mdLinks()`.
 */
describe('FAQ hub — [fonte:]/[source:]/[Quelle:] citations are hyperlinked (#4405)', () => {
  it('every locale renders real citation links and leaves no un-linked bracket citation', async () => {
    const htmlByLocale = await buildAllLocaleHtml();
    for (const locale of FAQ_HUB_LOCALES) {
      const html = htmlByLocale[locale];

      const citationLinkRe = new RegExp(`<a ${attrEq('class', 's-TKxoRL')} href=(?:"https?:[^"]+"|https?:\\S+)`, 'g');
      const citationLinkCount = (html.match(citationLinkRe) ?? []).length;
      expect(citationLinkCount, `${locale}: expected hyperlinked citations`).toBeGreaterThan(50);

      // After linkifyCitations() + mdLinks(), no literal "[fonte:" /
      // "[source:" / "[Quelle:" bracket text should remain — it's always
      // consumed into an <a> tag.
      expect(
        html,
        `${locale}: found an un-linked [fonte:]/[source:]/[Quelle:] citation`,
      ).not.toMatch(/\[(fonte|source|Quelle)\s*:/);
    }
  });
});

describe('FAQ hub — FFS citations use the reachable Italian corporate source', () => {
  it('does not render the SBB consumer root that rejects automated requests', async () => {
    const htmlByLocale = await buildAllLocaleHtml();
    for (const locale of FAQ_HUB_LOCALES) {
      expect(htmlByLocale[locale], locale).toContain('https://company.sbb.ch/it/');
      expect(htmlByLocale[locale], locale).not.toContain('href="https://www.sbb.ch/"');
    }
  });
});

describe('FAQ hub — audited official source URLs remain live', () => {
  const RETIRED_AUDIT_URLS = [
    'https://www.bsv.admin.ch/bsv/de/home/sozialversicherungen/bv/reformen-revisionen.html',
    'https://www.agenziaentrate.gov.it/portale/web/guest/-/risposta-n-471-del-2022',
    'https://www.agenziaentrate.gov.it/portale/web/guest/schede/dichiarazioni/redditi-pf-2026',
    'https://www.agenziaentrate.gov.it/portale/documents/20143/5451565/Circolare+n.+4+del+12+febbraio+2024.pdf',
    'https://www.mef.gov.it/ministero/comunicati/2023/DM_10_10_2023_frontalieri.html',
    'https://www.estv.admin.ch/dam/estv/it/dokumente/dbst/kreisschreiben/1-022-D-2012-i.pdf',
    'https://www.adm.gov.it/portale/cittadini/automobili-e-veicoli',
  ];
  const EXPECTED_CURRENT_SOURCE_URLS = [
    'https://www.bsv.admin.ch/it/riforma-lpp-2024',
    'https://www.agenziaentrate.gov.it/portale/documents/20143/5984217/1_TU_Redditi.pdf',
    'https://infoprecompilata.agenziaentrate.gov.it/portale/quadro-rc',
    'https://www.mef.gov.it/',
    'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917',
    'https://www.estv.admin.ch/it/circolari-imposta-federale-diretta',
    'https://www.adm.gov.it/portale/carta-doganale-viaggiatore',
  ];

  it('contains only absolute HTTP(S) source links and no URL retired by the live audit', () => {
    const sources = ALL_FAQ_HUB.flatMap((entry) => entry.sources ?? []);

    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(() => new URL(source), `invalid FAQ source URL: ${source}`).not.toThrow();
      expect(new URL(source).protocol, `FAQ source must be HTTP(S): ${source}`).toMatch(/^https?:$/);
    }

    for (const retiredUrl of RETIRED_AUDIT_URLS) {
      expect(sources, `retired audit URL must not return to FAQ sources: ${retiredUrl}`).not.toContain(
        retiredUrl,
      );
    }

    for (const currentUrl of EXPECTED_CURRENT_SOURCE_URLS) {
      expect(sources, `expected verified source URL is missing: ${currentUrl}`).toContain(currentUrl);
    }
  });
});

describe('Swiss motorway vignette FAQ', () => {
  it.each([
    ['it', '1° dicembre 2026', '31 gennaio 2028', '31 gennaio 2027', '1° febbraio 2027'],
    ['en', '1 December 2026', '31 January 2028', '31 January 2027', '1 February 2027'],
    ['de', '1. Dezember 2026', '31. Januar 2028', '31. Januar 2027', '1. Februar 2027'],
    ['fr', '1er décembre 2026', '31 janvier 2028', '31 janvier 2027', '1er février 2027'],
  ] as const)('renders the single price and both editions’ dates in %s', (locale, ...dates) => {
    const vignette = ALL_FAQ_HUB.find(({ id }) => id === 'trasporti-vignetta-autostradale')!;
    const italianCar = ALL_FAQ_HUB.find(({ id }) => id === 'trasporti-auto-italiana-lavoro-ch')!;
    const { html } = __renderFaqEntryPageForTest(vignette, locale, new Set<string>(), new Set([locale]));

    for (const date of dates) expect(html).toContain(date);
    expect(vignette.answer[locale].match(/CHF 40/g)).toHaveLength(1);
    expect(italianCar.answer[locale].match(/CHF 40/g)).toHaveLength(1);
  });
});
