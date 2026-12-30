import { describe, expect, it, vi } from 'vitest';
import {
  extractYoustyOpenApprenticeships,
  extractYoustyWidgetApplicationUrl,
  htmlFragmentToMarkdown,
  parseYoustyApprenticeshipHtml,
} from '@/scripts/lib/yousty-job-parser.mjs';

const SAMPLE_HTML = `
<!DOCTYPE html>
<html lang="de">
  <body>
    <div class="content-panel-new">
      <noscript>
        <h1>Lehrstelle bei Unione Farmaceutica Distribuzione SA in Lugano als Logistiker/in EFZ</h1>
        <h2>Lehrstellenbeschreibung</h2>
        <div>
          <p><strong>Sei interessato a svolgere un apprendistato come impiegato/a in logistica AFC? Evviva! 🥳</strong></p>
          <p>Galenica è il primo fornitore di servizi sanitari completamente integrato in Svizzera.</p>
          <p><strong>Cosa ti aspetta da noi 🎒</strong></p>
          <ul>
            <li>Imparerai a conoscere l'intero flusso delle merci</li>
            <li>Sarai sostenuto e incoraggiato dai nostri formatori pratici.</li>
          </ul>
          <p><strong>Cosa porti con te 🤙🏼</strong></p>
          <ul>
            <li>Ti piace il lavoro pratico e fisico</li>
          </ul>
        </div>
        <h2>Dein Arbeitsort</h2>
        <div>Via Figino 6, 6917 Lugano</div>
      </noscript>
    </div>
  </body>
</html>
`;

const COMPANY_URL = 'https://www.yousty.ch/de-CH/lehrstellen/firmen/2234171-a-b-buersten-technik-ag';
const COMPANY_NAME = 'A+B Bürsten-Technik AG';
const COMPANY_SPEC = { companyName: COMPANY_NAME, seedUrls: [COMPANY_URL] };
const COMPANY_ROWS = [
  ['12473241-logistiker-in-efz-wattwil-sg-a-b-buersten-technik-ag', 'Logistiker/in EFZ, Wattwil'],
  ['12473242-produktionsmechaniker-in-efz-wattwil-sg-a-b-buersten-technik-ag', 'Produktionsmechaniker/in EFZ, Wattwil'],
  ['12779894-anlagenfuehrer-in-efz-wattwil-sg-a-b-buersten-technik-ag', 'Anlagenführer/in EFZ, Wattwil'],
  ['12473240-kaufmann-frau-kv-efz-dienstleistung-und-administration-da-wattwil-sg-a-b-buersten-technik-ag', 'Kaufmann/-frau (KV) EFZ Dienstleistung und Administration DA, Wattwil'],
];

function companyRows(rows = COMPANY_ROWS) {
  return rows.map(([slug, title]) => `<li><a href="/de-CH/lehrstellen/profile/${slug}">${title}</a></li>`).join('');
}

function companyListing({ employer = COMPANY_NAME, openHeading = `Offene Lehrstellen bei ${COMPANY_NAME}`, rows = COMPANY_ROWS, beforeOpen = '', betweenHeadingAndList = '', afterOpen = '' } = {}) {
  return `<html><head><link rel="canonical" href="${COMPANY_URL}"></head><body>
    <noscript><h1>${employer}</h1>${beforeOpen}<h2>${openHeading}</h2>${betweenHeadingAndList}<ul>${companyRows(rows)}</ul>${afterOpen}</noscript>
  </body></html>`;
}

describe('parseYoustyApprenticeshipHtml', () => {
  it('extracts the real apprenticeship description from the noscript block', () => {
    const parsed = parseYoustyApprenticeshipHtml(SAMPLE_HTML);

    expect(parsed.description).toContain('Sei interessato a svolgere un apprendistato come impiegato/a in logistica AFC?');
    expect(parsed.description).toContain('Cosa ti aspetta da noi');
    expect(parsed.description).toContain('- Imparerai a conoscere l\'intero flusso delle merci');
    expect(parsed.description).toContain('- Ti piace il lavoro pratico e fisico');
    expect(parsed.description).not.toContain('Dein Arbeitsort');
  });

  it('extracts the vacancy-specific Swiss address from the native workplace section', () => {
    const parsed = parseYoustyApprenticeshipHtml(SAMPLE_HTML);

    expect(parsed.locationCandidates).toEqual([{
      location: '6917 Lugano',
      addressLocality: 'Lugano',
      addressCountry: 'CH',
      postalCode: '6917',
      streetAddress: 'Via Figino 6',
    }]);
  });

  it('preserves structural line breaks in a native workplace address', () => {
    const parsed = parseYoustyApprenticeshipHtml(`
      <noscript>
        <h2>Lehrstellenbeschreibung</h2>
        <div><p>Eine ausführliche Beschreibung für interessierte Lernende.</p></div>
        <h2>Arbeitsort</h2>
        <div>Bahnhofstrasse 1<br>8000 Zürich</div>
      </noscript>
    `);

    expect(parsed.locationCandidates).toEqual([{
      location: '8000 Zürich',
      addressLocality: 'Zürich',
      addressCountry: 'CH',
      postalCode: '8000',
      streetAddress: 'Bahnhofstrasse 1',
    }]);
  });

  it('does not treat postal-looking application-shell text as vacancy geography', () => {
    const parsed = parseYoustyApprenticeshipHtml(`
      <div>Grund 2, 6234 Triengen</div>
      <noscript>
        <h2>Lehrstellenbeschreibung</h2>
        <div><p>Eine abwechslungsreiche Lehrstelle mit einer ausführlichen Beschreibung für interessierte Lernende.</p></div>
      </noscript>
    `);

    expect(parsed.locationCandidates).toEqual([]);
  });

  it('does not treat the profile page as an application URL when no handoff is parsed', () => {
    const parsed = parseYoustyApprenticeshipHtml(SAMPLE_HTML);
    expect(parsed.applyUrl).toBe('');
  });

  it('recognizes only an explicit UUID-bound Yousty application widget URL', () => {
    const profileUrl = 'https://www.yousty.ch/de-CH/lehrstellen/profile/1234-beispiel?widget=60fe46a6-e22b-4512-ae18-ab0157fbb01d';
    expect(parseYoustyApprenticeshipHtml(SAMPLE_HTML, profileUrl).applyUrl).toBe(profileUrl);
    expect(extractYoustyWidgetApplicationUrl(profileUrl)).toBe(profileUrl);
  });

  it('keeps bare, malformed-widget, and non-Yousty profile URLs content-only', () => {
    expect(extractYoustyWidgetApplicationUrl('https://www.yousty.ch/de-CH/lehrstellen/profile/1234-beispiel')).toBe('');
    expect(extractYoustyWidgetApplicationUrl('https://www.yousty.ch/de-CH/lehrstellen/profile/1234-beispiel?widget=not-a-uuid')).toBe('');
    expect(extractYoustyWidgetApplicationUrl('https://evil.yousty.ch/de-CH/lehrstellen/profile/1234-beispiel?widget=60fe46a6-e22b-4512-ae18-ab0157fbb01d')).toBe('');
  });

  it('uses the JobPosting URL as an application handoff when directApply is true', () => {
    const applyUrl = 'https://www.yousty.ch/de-CH/lehrstellen/profile/1234-beispiel';
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      url: applyUrl,
      directApply: true,
    })}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe(applyUrl);
  });

  it('does not let a self-closing SVG script consume the following JSON-LD', () => {
    const html = '<svg><script /></svg><script type="application/ld+json">{"@type":"JobPosting","directApply":true,"url":"https://example.test/apply"}</script>';

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://example.test/apply');
  });

  it('skips JSON-LD scripts inside inert template content', () => {
    const html = '<template><script type="application/ld+json">{"@type":"JobPosting","directApply":true,"url":"https://example.test/template"}</script></template><script type="application/ld+json">{"@type":"JobPosting","directApply":true,"url":"https://example.test/live"}</script>';

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://example.test/live');
  });

  it('does not use a JobPosting URL without directApply evidence', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      url: 'https://www.yousty.ch/de-CH/lehrstellen/profile/1234-beispiel',
      directApply: false,
    })}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('');
  });

  it('selects a later JobPosting that provides direct-application evidence', () => {
    const html = `<script type="application/ld+json">${JSON.stringify([
      { '@type': 'JobPosting', directApply: false, url: 'https://www.yousty.ch/jobs/1' },
      { '@type': 'JobPosting', directApply: true, url: 'https://www.yousty.ch/jobs/2' },
    ])}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://www.yousty.ch/jobs/2');
  });

  it('extracts a direct-application JobPosting from an object-valued @graph', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': {
        '@type': 'JobPosting',
        directApply: true,
        url: 'https://www.yousty.ch/jobs/2',
      },
    })}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://www.yousty.ch/jobs/2');
  });

  it('recognizes the schema.org JobPosting IRI', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'https://schema.org/JobPosting',
      directApply: true,
      url: 'https://www.yousty.ch/jobs/2',
    })}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://www.yousty.ch/jobs/2');
  });

  it('parses JSON-LD scripts with legal whitespace around the type attribute assignment', () => {
    const html = `<script type = application/ld+json>${JSON.stringify({
      '@type': 'JobPosting',
      directApply: true,
      url: 'https://www.yousty.ch/jobs/2',
    })}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://www.yousty.ch/jobs/2');
  });

  it('does not treat text inside another attribute as a JSON-LD type', () => {
    const html = `<script data-note="type=application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      directApply: true,
      url: 'https://www.yousty.ch/jobs/2',
    })}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('');
  });

  it('finds a real JSON-LD type after a quoted attribute containing a tag delimiter', () => {
    const html = `<script data-note="contains > here" type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      directApply: true,
      url: 'https://www.yousty.ch/jobs/2',
    })}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://www.yousty.ch/jobs/2');
  });

  it('ignores script-shaped text in an attribute before the real JSON-LD element', () => {
    const html = `<div data-template='<script type="application/ld+json">{"@type":"JobPosting","directApply":true,"url":"bad"}</script>'><script type="application/ld+json">{"@type":"JobPosting","directApply":true,"url":"good"}</script></div>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('good');
  });

  it('decodes entity-encoded JSON-LD type attributes like the browser does', () => {
    const html = `<script type="application/ld&#x2B;json">{"@type":"JobPosting","directApply":true,"url":"https://apply.example/"}</script>`;

    expect(parseYoustyApprenticeshipHtml(html).applyUrl).toBe('https://apply.example/');
  });

  it('does not activate stylesheet parsing while reading a Yousty profile', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = `${SAMPLE_HTML}<style>this is not valid { css: !!!</style>`;

    try {
      expect(parseYoustyApprenticeshipHtml(html).description).toContain('Cosa ti aspetta da noi');
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('extracts the profile from a large application shell without parsing that shell as DOM', () => {
    const shell = `<style>${'x'.repeat(100_000)}</style><script>${'x'.repeat(100_000)}</script>`;
    const html = `${shell}<noscript><h2>Lehrstellenbeschreibung</h2><div><p>${'Eine abwechslungsreiche Lehrstelle mit guter Ausbildung. '.repeat(20)}</p></div></noscript>`;

    expect(parseYoustyApprenticeshipHtml(html).description).toContain('Eine abwechslungsreiche Lehrstelle mit guter Ausbildung.');
  });
});

describe('extractYoustyOpenApprenticeships', () => {
  it('reads only the source-owned open list when the later SEO section repeats its links', () => {
    const html = companyListing().replace('</body></html>', `
      <section data-seo-links>
        <h2>Alle Lehrstellen bei ${COMPANY_NAME}</h2><ul>${companyRows()}</ul>
      </section></body></html>`);

    const result = extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC);
    expect(result).toHaveLength(4);
    expect(result.map(({ title, url }) => [title, url])).toEqual(COMPANY_ROWS.map(([slug, title]) => [
      title,
      `https://www.yousty.ch/de-CH/lehrstellen/profile/${slug}`,
    ]));
    expect(result.every((row) => row.urlExplicit === true)).toBe(true);
  });

  it('continues to accept the source-owned open block when the old boundary heading follows it', () => {
    const html = companyListing({
      rows: [COMPANY_ROWS[0]],
      afterOpen: `<h2>Alle Lehrstellen bei ${COMPANY_NAME}</h2>`,
    });

    expect(extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC)).toHaveLength(1);
  });

  it('counts source rows before deduplication and rejects duplicate detail identity', () => {
    const html = companyListing({ rows: [COMPANY_ROWS[0], COMPANY_ROWS[0]] });

    expect(() => extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC))
      .toThrow(/malformed or duplicate row/);
  });

  it('fails closed when the employer heading does not attest the configured company', () => {
    const html = companyListing({ employer: 'A different employer AG' });

    expect(() => extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC))
      .toThrow(/company profile or open apprenticeships block is unverified/);
  });

  it('fails closed when the company H1 is duplicated inside the source block', () => {
    const html = companyListing({ beforeOpen: `<h1>${COMPANY_NAME}</h1>` });

    expect(() => extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC))
      .toThrow(/company profile or open apprenticeships block is unverified/);
  });

  it('fails closed when the open heading is absent, duplicated, or separated from the list', () => {
    const missing = companyListing({ openHeading: `Alle Lehrstellen bei ${COMPANY_NAME}` });
    const duplicated = companyListing({ afterOpen: `<h2>Offene Lehrstellen bei ${COMPANY_NAME}</h2>` });
    const separated = companyListing({ betweenHeadingAndList: '<p>Aktuell offene Lehrstellen</p>' });

    for (const html of [missing, duplicated, separated]) {
      expect(() => extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC))
        .toThrow(/company profile or open apprenticeships block is unverified/);
    }
  });

  it('fails closed for an empty open list without a source-owned empty marker', () => {
    const html = companyListing({ rows: [] });

    expect(() => extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC))
      .toThrow(/company profile or open apprenticeships block is unverified/);
  });

  it('rejects a source row without a title instead of promoting an unknown vacancy', () => {
    const html = `<html><head><link rel="canonical" href="${COMPANY_URL}"></head><body>
      <noscript><h1>${COMPANY_NAME}</h1><h2>Offene Lehrstellen bei ${COMPANY_NAME}</h2>
        <ul><li><a href="/de-CH/lehrstellen/profile/12473241-logistiker-in-efz-wattwil-sg-a-b-buersten-technik-ag"></a></li></ul>
      </noscript></body></html>`;

    expect(() => extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC))
      .toThrow(/malformed or duplicate row/);
  });

  it('rejects a detail URL outside the native Yousty tenant and profile route', () => {
    const html = `<html><head><link rel="canonical" href="${COMPANY_URL}"></head><body>
      <noscript><h1>${COMPANY_NAME}</h1><h2>Offene Lehrstellen bei ${COMPANY_NAME}</h2>
        <ul><li><a href="https://evil.yousty.ch/de-CH/lehrstellen/profile/1234-example">Role</a></li></ul>
      </noscript></body></html>`;

    expect(() => extractYoustyOpenApprenticeships(html, COMPANY_URL, COMPANY_SPEC))
      .toThrow(/malformed or duplicate row/);
  });
});

describe('inline markup stays inside its sentence', () => {
  it('does not split <strong>/<b> runs into their own paragraphs', () => {
    // Solique benefit block and Yousty intro, as served (2026-09-29).
    expect(htmlFragmentToMarkdown('<style>.adjust-padding{ padding-left:15px !important; }</style><p>Du lernst den Warenfluss kennen</p>'))
      .toBe('Du lernst den Warenfluss kennen');
    expect(htmlFragmentToMarkdown('<b>5 Wochen Ferien</b>, mit der Möglichkeit bis zu 10 Ferientage zusätzlich zu kaufen'))
      .toBe('5 Wochen Ferien, mit der Möglichkeit bis zu 10 Ferientage zusätzlich zu kaufen');
    expect(htmlFragmentToMarkdown('<p><strong>Du interessierst dich für eine Lehrstelle? Juhui! </strong>🥳</p><ul><li><p>Du lernst den gesamten Warenfluss kennen</p></li></ul>'))
      .toBe('Du interessierst dich für eine Lehrstelle? Juhui! 🥳\n\n- Du lernst den gesamten Warenfluss kennen');
  });

  it('keeps <br> as a line break inside a paragraph', () => {
    expect(htmlFragmentToMarkdown('<b>Das grösste Apothekennetz</b><br/>Amavita ist ein Unternehmen im Galenica Netzwerk.'))
      .toBe('Das grösste Apothekennetz\nAmavita ist ein Unternehmen im Galenica Netzwerk.');
  });

  it('reads the French profile heading ("Description de l\'apprentissage")', () => {
    const html = `<noscript><h1>Places d’apprentissage chez Amavita à Le Lignon</h1><h2>Description de l&#39;apprentissage</h2><div><p>Nous offrons une place d’apprentissage variée et captivante de Assistant/e en pharmacie CFC.</p></div><h2>Ta façon de travailler</h2><div>Place du Lignon 19, 1219 Le Lignon</div></noscript>`;
    const parsed = parseYoustyApprenticeshipHtml(html);
    expect(parsed.description).toBe('Nous offrons une place d’apprentissage variée et captivante de Assistant/e en pharmacie CFC.');
  });
});
