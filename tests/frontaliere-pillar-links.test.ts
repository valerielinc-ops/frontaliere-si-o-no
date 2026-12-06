/**
 * F11 C — link interni verso la pagina pilastro «frontaliere»
 * (`/frontaliere/`, `/en/cross-border-worker/`, `/de/grenzgaenger/`,
 * `/fr/frontalier/`).
 *
 * Due superfici:
 *   1. le regole contestuali degli articoli (`blogContextualLinksData.ts`):
 *      solo frasi a intento esplicito, mai la parola isolata, priorita' sotto
 *      ogni altra regola e tetto di 3 link per articolo invariato;
 *   2. le guide della home: il rail `ORPHAN_PILLAR_LINKS` (locale root,
 *      calcolatore, bacheca lavoro) e le liste statiche di `index.html` (home IT).
 *
 * Le fixture sono inventate: nessun testo di articolo reale.
 */
import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { injectContextualLinks } from '@/build-plugins/blogContextualLinksPlugin';
import {
  BLOG_CONTEXTUAL_LINKS,
  BLOG_LINKS_MAX_PER_ARTICLE,
  type BlogLinkLocale,
} from '@/build-plugins/blogContextualLinksData';
import { buildFrontalierePillarPath } from '@/build-plugins/frontalierePillarData';
import { ORPHAN_PILLAR_LINKS } from '@/build-plugins/staticPagesPlugin';
import { FRONTALIERE_PILLAR_HREF } from '@/build-plugins/shared/pillarGuideHrefs';

const LOCALES: readonly BlogLinkLocale[] = ['it', 'en', 'de', 'fr'];
const PILLAR_PATH: Record<BlogLinkLocale, string> = {
  it: '/frontaliere/',
  en: '/en/cross-border-worker/',
  de: '/de/grenzgaenger/',
  fr: '/fr/frontalier/',
};

const FILLER = `<p>${'lorem '.repeat(560)}</p>`;
const article = (...paragraphs: string[]): string =>
  `<article>${FILLER}${paragraphs.map((p) => `<p>${p}</p>`).join('')}</article>`;

const pillarRules = (locale: BlogLinkLocale) =>
  BLOG_CONTEXTUAL_LINKS[locale].filter((r) => r.targetUrl === PILLAR_PATH[locale]);

describe('F11 C — pillar contextual rules: configuration', () => {
  it.each(LOCALES)('%s: target literal equals the router path and the build path', (locale) => {
    expect(PILLAR_PATH[locale]).toBe(buildFrontalierePillarPath(locale));
    expect(pillarRules(locale).length).toBeGreaterThanOrEqual(3);
    for (const rule of pillarRules(locale)) expect(rule.id).toContain('.pillar.');
  });

  it.each(LOCALES)('%s: every pillar rule ranks below every other rule', (locale) => {
    const others = BLOG_CONTEXTUAL_LINKS[locale].filter((r) => r.targetUrl !== PILLAR_PATH[locale]);
    const lowestOther = Math.min(...others.map((r) => r.priority));
    for (const rule of pillarRules(locale)) expect(rule.priority).toBeLessThan(lowestOther);
  });

  it('the per-article cap is still 3', () => {
    expect(BLOG_LINKS_MAX_PER_ARTICLE).toBe(3);
  });
});

describe('F11 C — pillar contextual rules: explicit intent only', () => {
  const POSITIVE: ReadonlyArray<[BlogLinkLocale, string, string]> = [
    ['it', 'Per lavorare come frontaliere serve un contratto con un datore svizzero.', 'lavorare come frontaliere'],
    ['it', 'Molti chiedono come diventare frontaliere dopo il diploma.', 'diventare frontaliere'],
    ['it', 'Chi vuole diventare un frontaliere deve informarsi sui requisiti.', 'diventare un frontaliere'],
    ['it', 'Per lavorare come frontaliera serve un contratto con un datore svizzero.', 'lavorare come frontaliera'],
    ['it', 'Per lavorare come una frontaliera bisogna conoscere le regole fiscali.', 'lavorare come una frontaliera'],
    ['it', 'Molte chiedono come diventare una frontaliera dopo il diploma.', 'diventare una frontaliera'],
    ['it', 'Quanto guadagna chi decide di fare la frontaliera in Svizzera?', 'fare la frontaliera'],
    ['it', 'Quanto guadagna chi decide di fare il frontaliere in Svizzera?', 'fare il frontaliere'],
    ['it', 'Il permesso G viene rilasciato dal cantone di lavoro.', 'permesso G'],
    ['en', 'Working as a cross-border worker means paying tax at source.', 'Working as a cross-border worker'],
    ['en', 'You can become a cross-border worker after signing a contract.', 'become a cross-border worker'],
    ['en', 'The G permit is issued by the canton of employment.', 'G permit'],
    ['de', 'Wer als Grenzgänger arbeiten will, braucht einen Arbeitsvertrag.', 'als Grenzgänger arbeiten'],
    ['de', 'So kann man Grenzgänger werden und den Wohnsitz behalten.', 'Grenzgänger werden'],
    ['de', 'Die Grenzgängerbewilligung G gilt fünf Jahre.', 'Grenzgängerbewilligung G'],
    ['fr', 'Pour travailler comme frontalier il faut un contrat suisse.', 'travailler comme frontalier'],
    ['fr', 'Devenir frontalière demande quelques démarches.', 'Devenir frontalière'],
    ['fr', 'Elle veut travailler comme une frontalière dès le mois prochain.', 'travailler comme une frontalière'],
    ['fr', 'Devenir une frontalière demande quelques démarches.', 'Devenir une frontalière'],
    // forma decomposta (e + U+0300): stessa parola, altra codifica
    ['fr', 'Devenir frontali\u0065\u0300re demande quelques démarches.', 'Devenir frontali\u0065\u0300re'],
    ['de', 'Wer als Grenzga\u0308nger arbeiten will, braucht einen Arbeitsvertrag.', 'als Grenzga\u0308nger arbeiten'],
    ['fr', 'Le permis G est délivré par le canton.', 'permis G'],
  ];

  it.each(POSITIVE)('%s: «%s» links to the pillar', (locale, sentence, anchor) => {
    const result = injectContextualLinks(article(sentence), locale);
    const link = result.injected.find((ij) => ij.targetUrl === PILLAR_PATH[locale]);
    expect(link, sentence).toBeDefined();
    expect(link!.anchorText).toBe(anchor);
    expect(result.html).toContain(`<a href="${PILLAR_PATH[locale]}" data-contextual-link="${link!.ruleId}">${anchor}</a>`);
  });

  const NEGATIVE: ReadonlyArray<[BlogLinkLocale, string]> = [
    ['it', 'Il frontaliere ha passato il valico alle otto, i frontalieri sono molti.'],
    ['it', 'Il lavoro del frontaliere cambia da settore a settore.'],
    ['it', 'La frontaliera ha passato il valico alle otto, una frontaliera attendeva.'],
    ['it', 'Per fare la spesa in Svizzera serve il franco, per diventare ricchi serve altro.'],
    ['it', 'Il permesso B non è il permesso di soggiorno temporaneo.'],
    ['en', 'The cross-border worker crossed the border while other workers waited.'],
    ['en', 'A new permit for gardeners was approved.'],
    ['de', 'Der Grenzgänger fuhr früh los, die Grenzgänger standen im Stau.'],
    ['de', 'Er will im Tessin werden, was sein Vater war.'],
    ['fr', 'Le frontalier a passé la douane, les frontaliers attendent.'],
    ['fr', 'Ils veulent devenir propriétaires au Tessin.'],
  ];

  it.each(NEGATIVE)('%s: the bare word or a near miss does not link: «%s»', (locale, sentence) => {
    const result = injectContextualLinks(article(sentence), locale);
    expect(result.injected.map((ij) => ij.targetUrl)).not.toContain(PILLAR_PATH[locale]);
  });

  it('does not link the pillar from inside a heading or an existing anchor', () => {
    const html = `<article><h2>Come diventare frontaliere</h2>${FILLER}`
      + '<p>Leggi <a href="/altra-guida/">come lavorare come frontaliere</a> prima di decidere.</p></article>';
    const result = injectContextualLinks(html, 'it');
    expect(result.injected.map((ij) => ij.targetUrl)).not.toContain('/frontaliere/');
  });

  it('is idempotent and skips an article that already links the pillar', () => {
    const html = article('Per lavorare come frontaliere serve un contratto.');
    const first = injectContextualLinks(html, 'it');
    expect(first.injected.map((ij) => ij.targetUrl)).toContain('/frontaliere/');
    expect(injectContextualLinks(first.html, 'it').injected).toHaveLength(0);
    const already = injectContextualLinks(article('Vedi <a href="/frontaliere/">la guida</a>.', 'Il permesso G serve.'), 'it');
    expect(already.injected.map((ij) => ij.targetUrl)).not.toContain('/frontaliere/');
  });
});

describe('F11 C — the cap of 3 links is kept and the pillar never displaces another link', () => {
  const BUSY_IT = article(
    'I premi cassa malati in Ticino salgono ancora.',
    'Il mercato del lavoro in Ticino resta solido.',
    'Le aziende che assumono a Lugano cercano tecnici.',
    'Per lavorare come frontaliere conta anche il permesso G.',
  );

  it('with three higher-priority matches the pillar gets no slot', () => {
    const result = injectContextualLinks(BUSY_IT, 'it');
    const targets = result.injected.map((ij) => ij.targetUrl);
    expect(targets).toHaveLength(BLOG_LINKS_MAX_PER_ARTICLE);
    expect(targets).not.toContain('/frontaliere/');
    expect(targets).toContain('/premi-cassa-malati/ticino/');
    expect(targets).toContain('/mercato-lavoro-ticino/');
    expect(targets).toContain('/aziende-che-assumono/ticino/settimana-corrente/');
  });

  it('with two higher-priority matches the pillar takes the free third slot, once', () => {
    const html = article(
      'I premi cassa malati in Ticino salgono ancora.',
      'Il mercato del lavoro in Ticino resta solido.',
      'Per lavorare come frontaliere conta anche il permesso G.',
    );
    const targets = injectContextualLinks(html, 'it').injected.map((ij) => ij.targetUrl);
    expect(targets).toHaveLength(3);
    expect(targets.filter((t) => t === '/frontaliere/')).toHaveLength(1);
  });

  it('never exceeds the cap whichever rules match', () => {
    for (const locale of LOCALES) {
      const html = article(
        'x lavorare come frontaliere diventare frontaliere permesso G work as a cross-border worker become a cross-border worker G permit',
        'Grenzgänger werden als Grenzgänger arbeiten Grenzgängerbewilligung G travailler comme frontalier devenir frontalier permis G',
      );
      expect(injectContextualLinks(html, locale).injected.length).toBeLessThanOrEqual(BLOG_LINKS_MAX_PER_ARTICLE);
    }
  });
});

describe('F11 C — the pillar is linked from the home guide blocks in 4 languages', () => {
  it.each(LOCALES)('%s: the guides rail carries the pillar path', (locale) => {
    expect(FRONTALIERE_PILLAR_HREF[locale]).toBe(PILLAR_PATH[locale]);
    const pill = ORPHAN_PILLAR_LINKS[locale].find((l) => l.href === PILLAR_PATH[locale]);
    expect(pill, locale).toBeDefined();
    expect(pill!.label.length).toBeGreaterThan(10);
  });

  it('the Italian home lists the pillar in both static guide lists of index.html', () => {
    const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const hits = html.match(/<a href="\/frontaliere\/"/g) ?? [];
    expect(hits).toHaveLength(2);
    const column = html.slice(html.indexOf('>Guide Pratiche</h3>'));
    expect(column.indexOf('href="/frontaliere/"')).toBeGreaterThan(-1);
    expect(column.indexOf('href="/frontaliere/"')).toBeLessThan(column.indexOf('href="/guida-frontaliere/"'));
  });
});
