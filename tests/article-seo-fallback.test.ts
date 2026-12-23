import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  articleBodySectionLabel,
  buildArticleSeoSections,
  cleanupArticleBodySections,
  renderArticleDerivedSectionsHtml,
  renderArticleInlineMarkup,
} from '@/build-plugins/articleSeoFallback';
import { normalizeArticleMarkdown } from '@/packages/articles/engine/shared/normalizeArticleMarkdown';
import { flattenedSwissBody1, flattenedSwissBody3, flattenedSwissBodies } from './fixtures/flattenedArticleBodies';

const wordCount = (value: string) => value.split(/\s+/).filter(Boolean).length;

const keyed = (texts: Array<string | undefined>) =>
  texts.map((text, i) => ({ key: `body${i + 1}`, text }));

describe('article SEO fallback builder', () => {
  it('builds rich Italian fallback sections with enough semantic depth', () => {
    const sections = buildArticleSeoSections(
      'it',
      'Telelavoro frontalieri: cosa cambia nel 2026',
      'Accordo aggiornato tra Italia e Svizzera sul telelavoro dei frontalieri.',
      'telelavoro frontalieri, accordo italia svizzera, imposta alla fonte, lavoro ticino',
    );

    expect(sections).toHaveLength(5);
    expect(sections.every((section) => section.paragraphs.length >= 1)).toBe(true);

    const allText = sections.flatMap((section) => [section.heading, ...section.paragraphs]).join(' ');
    expect(wordCount(allText)).toBeGreaterThan(320);
    expect(allText).toContain('telelavoro');
    expect(allText).toContain('imposta');
  });

  // Issue #5560: STOP_WORDS used to hardcode the literal '2026' instead of a
  // year-shaped test, so any other four-digit year (past or future) could win
  // a topicTerms slot and displace a genuinely distinctive term. The year
  // tokens live only in `keywords` here (never echoed verbatim like title/desc
  // are), so a year surfacing in the output can only come from topicTerms —
  // this fails today for any year outside the hand-written '2026' literal.
  it('never lets a bare year win a topicTerms slot, for any year', () => {
    const sections = buildArticleSeoSections(
      'it',
      'Novita sul regime frontalieri',
      'Guida pratica aggiornata per chi lavora in Ticino.',
      'regime frontalieri, novita fiscali, 1998, 2031, scadenza importante, obbligo dichiarativo',
    );

    const allText = sections.flatMap((section) => [section.heading, ...section.paragraphs]).join(' ');
    expect(allText).not.toMatch(/\b1998\b/);
    expect(allText).not.toMatch(/\b2031\b/);
    expect(allText).toContain('novita');
    expect(allText).toContain('regime');
  });

  it('never states a fixed fiscal year, in any language (#23007)', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const text = JSON.stringify(buildArticleSeoSections(locale, 'Titolo', 'Descrizione.', ''));
      expect(text, locale).not.toMatch(/\b20\d\d\b/);
    }
  });

  it('is never added on a word-count threshold, in either emitter (#23007)', () => {
    for (const file of ['packages/articles/engine/ogPagesPlugin.ts', 'build-plugins/staticPagesPlugin.ts']) {
      expect(readFileSync(resolve(__dirname, '..', file), 'utf8'), file).not.toMatch(/bodyWordCount/);
    }
  });

  it('labels body sections in natural, accented German and French (#23007)', () => {
    expect(articleBodySectionLabel('de', 2)).toBe('Praktische Details');
    expect(articleBodySectionLabel('fr', 2)).toBe('Détails pratiques');
    expect(articleBodySectionLabel('fr', 3)).toBe('Points clés');
  });

  it('renders markdown-like article body sections into semantic HTML', () => {
    const sections = cleanupArticleBodySections(keyed([
      '## Titolo\n**Testo** con [link](https://example.com) e `code`',
      undefined,
      '- punto uno\n- punto due',
    ]));

    expect(sections.map((s) => s.html)).toEqual([
      '<h3>Titolo</h3><p><strong>Testo</strong> con <a href="https://example.com">link</a> e <code>code</code></p>',
      '<ul><li>punto uno</li><li>punto due</li></ul>',
    ]);
  });

  it('renders underscore emphasis without changing identifiers that contain underscores', () => {
    expect(renderArticleInlineMarkup('_Fonte: Ticinonline, 24 febbraio 2026_')).toBe(
      '<em>Fonte: Ticinonline, 24 febbraio 2026</em>',
    );
    expect(renderArticleInlineMarkup('**_mobilità pubblica_**')).toBe(
      '<strong><em>mobilità pubblica</em></strong>',
    );
    expect(renderArticleInlineMarkup('MOPS_DanceSyndrome')).toBe('MOPS_DanceSyndrome');
  });

  it('renders emphasis nested inside Markdown link labels', () => {
    expect(renderArticleInlineMarkup('[**Riforma disoccupazione frontalieri**](https://example.com)')).toBe(
      '<a href="https://example.com"><strong>Riforma disoccupazione frontalieri</strong></a>',
    );
    expect(renderArticleInlineMarkup('[*La mia impresa, il mio futuro*](https://example.com)')).toBe(
      '<a href="https://example.com"><em>La mia impresa, il mio futuro</em></a>',
    );
  });

  it('turns legacy disclosure tags into headings instead of visible markup', () => {
    const [section] = cleanupArticleBodySections(keyed([
      'Intro.\n\n<details>\n<summary>Coverage</summary>\nBody.\n</details>',
    ]));

    expect(section.html).toContain('<h3>Coverage</h3>');
    expect(section.html).toContain('<p>Body.</p>');
    expect(section.html).not.toMatch(/(?:&lt;|<\/?)(?:details|summary)/i);
  });

  it('leaves disclosure-looking tags inside fenced code unchanged', () => {
    const source = '```html\n<details><summary>literal</summary></details>\n```';

    expect(normalizeArticleMarkdown(source)).toBe(source);
  });

  it('normalizes Unicode line separators into Markdown line breaks', () => {
    const source = `## En bref${String.fromCharCode(0x2028)}- point vérifié${String.fromCharCode(0x2029)}## Faits clés`;
    const normalized = normalizeArticleMarkdown(source);

    expect(normalized).toBe('## En bref\n- point vérifié\n## Faits clés');
    expect(normalized).not.toMatch(/[\u2028\u2029]/);
  });

  it('preserves Unicode separators inside fenced code while normalizing them outside', () => {
    for (const separator of [String.fromCharCode(0x2028), String.fromCharCode(0x2029)]) {
      const source = [
        `## Titolo${separator}Paragrafo`,
        '```text',
        `line one${separator}line two`,
        '```',
      ].join('\n');

      expect(normalizeArticleMarkdown(source)).toBe([
        '## Titolo',
        'Paragrafo',
        '```text',
        `line one${separator}line two`,
        '```',
      ].join('\n'));
    }
  });

  it('keeps a closing fence on its own line when a Unicode separator precedes it', () => {
    const separator = String.fromCharCode(0x2028);
    const source = `\`\`\`text${separator}line one${separator}\`\`\`${separator}## heading dopo`;

    expect(normalizeArticleMarkdown(source)).toBe([
      `\`\`\`text${separator}line one`,
      '```',
      '## heading dopo',
    ].join('\n'));
  });

  it('clamps a skipped heading level under the article section wrapper', () => {
    const html = renderArticleDerivedSectionsHtml([
      { heading: 'Contesto', html: '<h4>Analisi</h4><p>Testo.</p>' },
    ]);

    expect(html).toContain('<h2>Contesto</h2><h3>Analisi</h3>');
  });

  it('recovers flattened headings instead of emitting a long heading block', () => {
    const [section] = cleanupArticleBodySections(keyed([
      '## In short - Point one - Point two ## Key facts - What: value - When: today ## Accident Details The medical emergency continued ## Additional information For more details, consult the official source.',
    ]));

    expect(section.html).toContain('<h3>In short</h3><ul><li>Point one</li><li>Point two</li></ul>');
    expect(section.html).toContain('<h3>Key facts</h3>');
    expect(section.html).toContain('<h3>Accident Details</h3><p>The medical emergency continued</p>');
    expect(section.html).toContain('<h3>Additional information</h3><p>For more details');
    expect(section.html).not.toMatch(/<h3>[^<]{121}/);
  });

  it('recovers the headings from the reported Swiss flight article', () => {
    const [section] = cleanupArticleBodySections([{ key: 'body1', text: flattenedSwissBody1 }]);
    const headings = [...section.html.matchAll(/<h[2-6]>([^<]*)<\/h[2-6]>/g)].map((match) => match[1]);

    expect(headings).toEqual(['In short', 'Key facts', 'Accident Details', 'Additional information']);
    expect(headings.every((heading) => heading.length <= 120)).toBe(true);
  });

  it('keeps every body section of the reported article within heading length limits', () => {
    const sections = cleanupArticleBodySections(
      flattenedSwissBodies.map((text, index) => ({ key: `body${index + 1}`, text })),
    );
    const headings = sections.flatMap((section) =>
      [...section.html.matchAll(/<h[2-6]>([^<]*)<\/h[2-6]>/g)].map((match) => match[1]),
    );

    expect(headings).toContain('Medical emergency: Swiss flight back over the Atlantic');
    expect(headings.every((heading) => heading.length <= 120)).toBe(true);
    expect(cleanupArticleBodySections([{ key: 'body3', text: flattenedSwissBody3 }])[0].html).toContain('For passengers involved');
  });

  it('escapes HTML-special characters in body markdown before adding markup', () => {
    const sections = cleanupArticleBodySections(keyed(['Tom & Jerry <script>alert(1)</script>']));

    expect(sections.map((s) => s.html)).toEqual(['<p>Tom &amp; Jerry &lt;script&gt;alert(1)&lt;/script&gt;</p>']);
  });

  it('renders legacy HTML anchors from archived bodies without exposing markup', () => {
    const [section] = cleanupArticleBodySections(keyed([
      'Fonte: <a href="https://www.seco.admin.ch/" target="_blank" rel="noopener">SECO</a>.',
    ]));

    expect(section.html).toBe(
      '<p>Fonte: <a href="https://www.seco.admin.ch/">SECO</a>.</p>',
    );
    expect(section.html).not.toContain('&lt;a');
    expect(section.html).not.toContain('target=');
  });

  it('normalizes legacy angle nav markers without exposing malformed URLs', () => {
    expect(renderArticleInlineMarkup('[LAMal](<nav:health>)')).toBe('LAMal');
    expect(renderArticleInlineMarkup('[Costo della vita](<nav:cost-of-living>)')).toBe('Costo della vita');
    expect(renderArticleInlineMarkup('[Calcolatore](<nav:calculator>)')).toBe('Calcolatore');
    expect(renderArticleInlineMarkup('Usa il <nav:calculator>calcolatore</nav:calculator>.')).toBe('Usa il calcolatore.');
    expect(renderArticleInlineMarkup('Usa il calcolatore (<nav:calculator>).')).toBe('Usa il calcolatore.');
    expect(renderArticleInlineMarkup('prefisso(<nav:calculator>)')).toBe('prefisso(&lt;nav:calculator&gt;)');
    expect(renderArticleInlineMarkup('<nav:calculator>')).toBe('');
    expect(renderArticleInlineMarkup('<nav:calculator>.')).toBe('.');
    expect(renderArticleInlineMarkup('<nav:calculator> costo')).toBe('&lt;nav:calculator&gt; costo');
    expect(renderArticleInlineMarkup('</nav:health>')).toBe('&lt;/nav:health&gt;');
    expect(renderArticleInlineMarkup('<nav:calculator> costo </nav:health>')).toBe(
      '&lt;nav:calculator&gt; costo &lt;/nav:health&gt;',
    );
  });

  it('renders markdown links in visible FAQ-style answers with safe URLs', () => {
    const [section] = cleanupArticleBodySections(keyed([
      'Verifica la [pagina ufficiale](https://www.estv.admin.ch/it/).',
    ]));

    expect(section.html).toBe(
      '<p>Verifica la <a href="https://www.estv.admin.ch/it/">pagina ufficiale</a>.</p>',
    );
  });

  it('keeps unsafe inline URLs as escaped text', () => {
    const [section] = cleanupArticleBodySections(keyed([
      '[Apri](javascript:alert)',
    ]));

    expect(section.html).toBe('<p>Apri</p>');
    expect(section.html).not.toContain('javascript:');
  });

  it('keeps article email contacts visible without a crawlable mailto target', () => {
    const html = renderArticleInlineMarkup(
      '[redazione@example.test](mailto:redazione@example.test) oppure <a href="mailto:help@example.test">help@example.test</a>',
    );

    expect(html).toBe('redazione@example.test oppure help@example.test');
    expect(html).not.toContain('mailto:');
    expect(html).not.toContain('/cdn-cgi/l/email-protection');

    expect(renderArticleInlineMarkup('[Contact &amp; support](mailto:help@example.test)'))
      .toBe('Contact &amp; support');
  });

  it.each(['mailto&#58;help@example.test', 'mailto&#x3a;help@example.test'])
    ('rejects numerically encoded mailto targets (%s)', (href) => {
      expect(renderArticleInlineMarkup(`[Contact](${href})`)).toBe('Contact');
      expect(renderArticleInlineMarkup(`<a href="${href}">Contact</a>`)).toBe('Contact');
    });

  it.each([
    'alertswiss.ch', 'www.chiasso.ch/missione-emergenza-chiasso-2026', 'calculator',
    'https:example.test', 'https://', '//example.test/', '/\\example.test/',
  ])('does not invent article-child URLs from an unresolved source href (%s)', (href) => {
    expect(renderArticleInlineMarkup(`[**Fonte**](${href})`)).toBe('<strong>Fonte</strong>');
    expect(renderArticleInlineMarkup(`<a href="${href}">Fonte</a>`)).toBe('Fonte');
  });

  it.each([
    'https://example.test/source/?id=1', 'http://example.test/source/',
    '/cambio-chf-eur/', '#fonti', '../other-article/', './document.pdf',
    'foo/bar', '?section', 'other-article', 'report.pdf', './alertswiss.ch', 'calculator/help',
  ])('preserves resolved and standard relative article links (%s)', (href) => {
    expect(renderArticleInlineMarkup(`[Fonte](${href})`)).toBe(`<a href="${href}">Fonte</a>`);
    expect(renderArticleInlineMarkup(`<a href="${href}">Fonte</a>`)).toBe(`<a href="${href}">Fonte</a>`);
  });

  it('renders single-# headings (used by some articles) as h3, not literal text', () => {
    const sections = cleanupArticleBodySections(keyed(['# Titolo principale\nTesto del paragrafo.']));

    expect(sections.map((s) => s.html)).toEqual(['<h3>Titolo principale</h3><p>Testo del paragrafo.</p>']);
  });

  it('keeps the complete visible HTML for a long body section', () => {
    const repeated = Array.from({ length: 220 }, (_, i) => `Frase editoriale ${i + 1}.`).join(' ');
    const [section] = cleanupArticleBodySections(keyed([
      `## Dati ufficiali\n${repeated}\n\n## Conclusione\nQuesta conclusione deve restare visibile nella pagina completa.`,
    ]));

    expect(section.html.length).toBeGreaterThan(1800);
    expect(section.html).toContain('Questa conclusione deve restare visibile nella pagina completa.');
    expect(section.html).not.toContain('<p>…</p>');
  });

  // Issue #5415: the daily brief ships two pipe tables per edition. Before this,
  // the engine had no table branch, so their rows landed in paragraphBuf and were
  // joined with spaces into one <p> of raw pipes — verified live on 2026-08-08
  // across all four locales (0 <table>, pipes visible).
  describe('pipe tables', () => {
    const table = [
      '| Valico | Attesa |',
      '|---|---|',
      '| Chiasso-Brogeda | 12 min |',
      '| Ponte Tresa | 0 min |',
    ].join('\n');

    it('renders a pipe table as a real table, not a paragraph of pipes', () => {
      const [section] = cleanupArticleBodySections(keyed([table]));

      expect(section.html).toBe(
        '<table aria-label="Table 1: Valico"><caption class="sr-only">Table 1: Valico</caption><thead><tr><th scope="col">Valico</th><th scope="col">Attesa</th></tr></thead>'
        + '<tbody><tr><td>Chiasso-Brogeda</td><td>12 min</td></tr>'
        + '<tr><td>Ponte Tresa</td><td>0 min</td></tr></tbody></table>',
      );
      expect(section.html).not.toContain('|');
    });

    it('gives each table a unique accessible name across body sections', () => {
      const [firstTable, secondTable] = cleanupArticleBodySections([
        { key: 'body1', text: '| anno | valore |\n|---|---|\n| 2025 | 1 |' },
        { key: 'body2', text: '| anno | valore |\n|---|---|\n| 2026 | 2 |' },
      ]);

      expect(firstTable.html).toContain('aria-label="Table 1: anno"');
      expect(secondTable.html).toContain('aria-label="Table 2: anno"');
      expect(firstTable.html).toContain('<th scope="col">anno</th>');
      expect(secondTable.html).toContain('<th scope="col">anno</th>');
    });

    it('pads an incomplete row so every column header has a data cell', () => {
      const [section] = cleanupArticleBodySections(keyed([
        '| Voce | Valore | Fonte |\n|---|---|---|\n| Cambio | 1.07 |',
      ]));

      expect(section.html).toContain('<td>—</td>');
      expect(section.html.match(/<td>/g) ?? []).toHaveLength(3);
    });

    it('renders inline markup inside cells', () => {
      const [section] = cleanupArticleBodySections(keyed([
        '| Voce | Valore |\n|---|---|\n| **Cambio** | [1.07](/cambio-chf-eur/) |',
      ]));

      expect(section.html).toContain('<td><strong>Cambio</strong></td>');
      expect(section.html).toContain('<td><a href="/cambio-chf-eur/">1.07</a></td>');
    });

    it('keeps surrounding prose in its own blocks', () => {
      const [section] = cleanupArticleBodySections(keyed([`Prima.\n\n${table}\n\nDopo.`]));

      expect(section.html).toBe(`<p>Prima.</p>${cleanupArticleBodySections(keyed([table]))[0].html}<p>Dopo.</p>`);
    });

    // The engine renders 3.100+ articles that never meant to draw a table. A `|`
    // in ordinary prose must stay ordinary prose — the separator row is what
    // makes a table a table.
    it('leaves prose containing a pipe alone', () => {
      const [section] = cleanupArticleBodySections(keyed([
        'Il modulo va compilato | firmato | consegnato entro il 30 giugno.',
      ]));

      expect(section.html).toBe('<p>Il modulo va compilato | firmato | consegnato entro il 30 giugno.</p>');
    });

    it('leaves pipe-prefixed lines with no separator row alone', () => {
      const [section] = cleanupArticleBodySections(keyed(['| a | b |\n| c | d |']));

      expect(section.html).toBe('<p>| a | b | | c | d |</p>');
    });

    it('escapes cell content before adding markup', () => {
      const [section] = cleanupArticleBodySections(keyed(['| A |\n|---|\n| <script>x</script> & co |']));

      expect(section.html).toContain('<td>&lt;script&gt;x&lt;/script&gt; &amp; co</td>');
    });

    it('keeps a heading-like table cell inside the table', () => {
      const [section] = cleanupArticleBodySections(keyed([
        [
          '| Voce | Nota con ## marker interno |',
          '|---|---|',
          '| Valore | testo della riga |',
        ].join('\n'),
      ]));

      expect(section.html).toContain('<table aria-label="Table 1: Voce">');
      expect(section.html).toContain('<th scope="col">Nota con ## marker interno</th>');
      expect(section.html).not.toContain('<h3>');
    });

    it('does not promote a heading inside fenced content', () => {
      const fence = String.fromCharCode(96).repeat(3);
      const [section] = cleanupArticleBodySections(keyed([
        [
          fence + 'md',
          '',
          '## heading interno',
          '',
          fence,
        ].join('\n'),
      ]));

      expect(section.html).not.toContain('<h3>');
      expect(section.html).toContain('heading interno');
    });

    it('preserves code indentation while the fence is kept out of heading recovery', () => {
      const fence = String.fromCharCode(96).repeat(3);
      const [section] = cleanupArticleBodySections(keyed([
        [
          fence + 'ts',
          '    const value = 1;',
          '      return value;',
          '  ' + fence,
        ].join('\n'),
      ]));

      expect(section.html).not.toContain('<h3>');
      expect(section.html).toContain('    const value = 1;');
      expect(section.html).toContain('      return value;');
    });
  });

  it('preserves the source key when an intermediate body section is empty, so heading pairing never shifts (#3205)', () => {
    const sections = cleanupArticleBodySections(keyed([
      'Testo del primo blocco.',
      undefined, // body2 empty/dropped — must not shift body3's html onto body2's slot
      'Testo del terzo blocco.',
    ]));

    expect(sections).toHaveLength(2);
    expect(sections[0].key).toBe('body1');
    expect(sections[0].html).toContain('primo blocco');
    expect(sections[1].key).toBe('body3');
    expect(sections[1].html).toContain('terzo blocco');

    // Mirrors the caller-side pairing in staticPagesPlugin.ts / ogPagesPlugin.ts:
    // heading must be looked up by stable key, not by the post-filter array index
    // (which would wrongly pair body3's html with body2's heading).
    const headingByKey: Record<string, string> = {
      body1: 'Contesto',
      body2: 'Dettagli operativi',
      body3: 'Punti chiave',
    };
    const paired = sections.map((s) => ({ heading: headingByKey[s.key], html: s.html }));

    expect(paired[0].heading).toBe('Contesto');
    expect(paired[1].heading).toBe('Punti chiave');
  });
});
