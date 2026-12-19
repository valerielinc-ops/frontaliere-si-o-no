/**
 * Città di Lugano crawler parser tests
 *
 * Tests parseListingPage(), parseDetailPage(), buildJob(),
 * parseSwissDate(), stripHtml(), normalizeSpace().
 */
import { describe, it, expect } from 'vitest';
import { resolveActiveJobPostingDeadline } from '@/scripts/lib/jobposting-field-enrichment.mjs';
import { competitionDocumentFromDetail } from '@/scripts/lib/citta-di-lugano-competition-source.mjs';

import {
  parseListingPage,
  parseDetailPage,
  buildJob as buildCittaJob,
  parseSwissDate,
  stripHtml,
  normalizeSpace,
  CITTA_DI_LUGANO_FABRICATED_DESCRIPTION_RE,
} from '@/scripts/lib/citta-di-lugano-job-parser.mjs';

const OBSERVED_AT = new Date('2026-10-04T12:00:00.000Z');
const buildJob = (raw: any, options?: { description?: string; sourceLang?: string }) => raw && typeof raw === 'object'
  ? buildCittaJob({ ...raw, crawlObservedAt: OBSERVED_AT }, options)
  : buildCittaJob(raw, options);

// ─── Fixture: Concorsi pubblici listing page ───────────────
const LISTING_HTML = `
<html>
<body>
<main>
  <h1>Concorsi pubblici e posti di lavoro</h1>
  <div class="content">
    <ul>
      <li>
        <strong>Architetto/a progettista – Divisione edifici pubblici</strong>
        <br>Scadenza: 30.03.2026
        <a href="/downloadConcorsi/architetto-progettista.pdf">Capitolato</a>
        <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
      </li>
      <li>
        <strong>Operaio/a di manutenzione spazi sotterranei – Servizi urbani</strong>
        <br>Scadenza: 30.03.2026
        <a href="/downloadConcorsi/operaio-manutenzione.pdf">Capitolato</a>
        <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
      </li>
      <li>
        <strong>Personale addetto alle pulizie – Amministrazione comunale</strong>
        <br>Scadenza: 09.12.2026
        <a href="/downloadConcorsi/pulizie.pdf">Capitolato</a>
        <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
      </li>
      <li>
        <strong>Educatore/trice dell'infanzia – Divisione servizi extrascolastici</strong>
        <br>Scadenza: 09.12.2026
        <a href="/downloadConcorsi/educatore.pdf">Capitolato</a>
        <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
      </li>
      <li>
        <strong>Cassieri/e – Amministrazione comunale</strong>
        <br>Scadenza: 09.12.2026
        <a href="/downloadConcorsi/cassieri.pdf">Capitolato</a>
        <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
      </li>
    </ul>
  </div>
</main>
</body>
</html>`;

// ─── Fixture: Empty listing ────────────────────────────────
const EMPTY_LISTING = `
<html><body><main>
  <h1>Concorsi pubblici</h1>
  <p>Al momento non sono presenti concorsi attivi.</p>
</main></body></html>`;

const ONLINE_DESK_NAVIGATION = '<li><a href="https://egov.lugano.ch/">Sportello online</a></li>';

// Current CMS markup (the title is no longer guaranteed to be in <strong>).
const CURRENT_MARKUP_LISTING_HTML = `
<main>
  <h1>Concorsi</h1>
  <h3>Posti di lavoro</h3>
  <ul>
    <li>
      <div>il/la caposezione (realizzazione) al 100% presso la Divisione edilizia pubblica</div>
      <div>Scadenza | 26 ottobre 2026 |</div>
      <a href="/downloadConcorsi?name=Allegato1.pdf&amp;unid=ABC123">Capitolato di concorso</a>
      <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
    </li>
    <li>
      <div>addetti/e pulizie presso l'Amministrazione comunale</div>
      <div>Scadenza | 9 dicembre 2026 |</div>
      <a href="/downloadConcorsi?name=Allegato2.pdf&amp;unid=DEF456">Capitolato di concorso</a>
      <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
    </li>
  </ul>
</main>`;

// ═══════════════════════════════════════════════════════════════
// parseListingPage
// ═══════════════════════════════════════════════════════════════

describe('parseListingPage', () => {
  it('extracts job listings from concorsi page', () => {
    const jobs = parseListingPage(LISTING_HTML);
    expect(jobs.length).toBe(5);
  });

  it('extracts job titles from <strong> tags', () => {
    const jobs = parseListingPage(LISTING_HTML);
    const titles = jobs.map((j: { title: string }) => j.title);
    expect(titles[0]).toContain('Architetto/a progettista');
    expect(titles[1]).toContain('Operaio/a di manutenzione');
  });

  it('extracts deadline dates', () => {
    const jobs = parseListingPage(LISTING_HTML);
    expect((jobs[0] as any).deadline).toBe('2026-03-30');
    expect((jobs[2] as any).deadline).toBe('2026-12-09');
  });

  it('extracts PDF URLs', () => {
    const jobs = parseListingPage(LISTING_HTML);
    expect((jobs[0] as any).pdfUrl).toContain('downloadConcorsi');
    expect((jobs[0] as any).applyUrl).toBe((jobs[0] as any).pdfUrl);
  });

  it('does not publish a listing that exposes only the generic e-government service', () => {
    const html = `
      <ul>
        <li>
          <strong>Concorso senza bando individuale</strong>
          <a href="https://egov.lugano.ch/it/services/3">Partecipa</a>
        </li>
      </ul>`;
    expect(parseListingPage(html)).toHaveLength(0);
  });

  it('recognizes official competition detail links and detects an incomplete count', () => {
    const path = '/concorsi/0123456789ABCDEF0123456789ABCDEF/operatore.html';
    const html = `<main><div class="accordion concorsi">
      <p>sono presenti 2 concorsi</p>
      <div id="Posti_di_lavoro"><ul>
        <li><strong>Operatore di prova</strong>
          <table><tr><th>Scadenza</th><td>4 gennaio ${new Date().getFullYear() + 1}</td></tr></table>
          <a href="${path}">Scopri di più</a><a href="${path}">Scopri di più</a>
        </li>
      </ul></div></div></main>`;
    const incomplete = parseListingPage(html);
    expect(incomplete).toMatchObject({ length: 1, discoveredCount: 2, fetchOutcome: 'selector_miss' });
    const complete = parseListingPage(html.replace('2 concorsi', '1 concorso'));
    expect(complete).toMatchObject({ length: 1, discoveredCount: 1, fetchOutcome: 'ok' });
    expect(complete[0]).toMatchObject({ detailUrl: `https://www.lugano.ch${path}`, pdfUrl: '' });
  });

  it('keeps both competitions when their detail links are in nested lists', () => {
    const paths = [
      '/concorsi/0123456789ABCDEF0123456789ABCDEF/operatore.html',
      '/concorsi/1123456789ABCDEF0123456789ABCDEF/tecnico.html',
    ];
    const items = paths.map((path, index) => `
      <li><strong>Concorso di prova ${index + 1}</strong>
        <ul><li><a href="${path}">Scopri di più</a></li></ul>
      </li>`).join('');
    const html = `<main><div class="accordion concorsi">
      <p>sono presenti 2 concorsi</p>
      <div id="Posti_di_lavoro"><ul>${items}</ul></div>
    </div></main>`;

    const jobs = parseListingPage(html);
    expect(jobs).toMatchObject({ length: 2, discoveredCount: 2, fetchOutcome: 'ok' });
    expect(jobs.map((job) => job.detailUrl)).toEqual(paths.map((path) => `https://www.lugano.ch${path}`));
  });

  it('uses only the official PDF that belongs to the detail identifier', () => {
    const id = '0123456789ABCDEF0123456789ABCDEF';
    const detailUrl = `https://www.lugano.ch/concorsi/${id}/operatore.html`;
    const unrelated = '<a href="/downloadConcorsi?name=Allegato1.pdf&amp;unid=ALTRO">Altro</a>';
    const matching = `<a href="/downloadConcorsi?name=Allegato2.pdf&amp;unid=${id}">Capitolato</a>`;

    expect(competitionDocumentFromDetail(unrelated, detailUrl)).toBe('');
    expect(competitionDocumentFromDetail(unrelated + matching, detailUrl))
      .toBe(`https://www.lugano.ch/downloadConcorsi?name=Allegato2.pdf&unid=${id}`);
  });

  it('distinguishes navigation-only HTML from an explicitly empty competition board', () => {
    const navigationOnly = parseListingPage(`<main><ul>${ONLINE_DESK_NAVIGATION}</ul></main>`);
    expect(navigationOnly).toMatchObject({ length: 0, discoveredCount: 0, fetchOutcome: 'selector_miss' });
    expect(parseListingPage(EMPTY_LISTING)).toMatchObject({ length: 0, fetchOutcome: 'ok' });
  });

  it('keeps eight official documents when generic eGov links appear next to the competitions', () => {
    const documentIds = Array.from({ length: 8 }, (_, index) => `BANDO${index + 1}`);
    const items = documentIds.map((id) => `
      <li><strong>Concorso ${id}</strong>
        <a href="/downloadConcorsi?name=Allegato1.pdf&amp;unid=${id}">Capitolato</a>
        <a href="https://egov.lugano.ch/it/services/3/candidatura-online">Partecipa</a>
      </li>`).join('');
    const jobs = parseListingPage(`<main><ul>${ONLINE_DESK_NAVIGATION}${items}</ul></main>`);

    expect(jobs).toMatchObject({ length: 8, discoveredCount: 8, fetchOutcome: 'ok' });
    expect(jobs.map((job) => new URL(job.url).searchParams.get('unid'))).toEqual(documentIds);
    expect(jobs.every((job) => job.applyUrl === job.url)).toBe(true);
  });

  it('rejects document lookalikes without official competition identity', () => {
    const jobs = parseListingPage(`<ul>
      <li><strong>Concorso uno</strong><a href="https://example.test/downloadConcorsi/bando.pdf">PDF</a></li>
      <li><strong>Concorso due</strong><a href="/downloadConcorsi?name=Allegato1.pdf">PDF</a></li>
      <li><strong>Concorso tre</strong><a href="/documenti/regolamento.pdf">PDF</a></li>
      <li><strong>Concorso quattro</strong><a href="https://egov.lugano.ch/it/services/3/candidatura-online">Partecipa</a></li>
    </ul>`);
    expect(jobs).toMatchObject({ length: 0, discoveredCount: 0, fetchOutcome: 'selector_miss' });
  });

  it('sets location to Lugano for all jobs', () => {
    const jobs = parseListingPage(LISTING_HTML);
    for (const job of jobs) {
      expect((job as { location: string }).location).toBe('Lugano');
    }
  });

  it('returns empty array for empty input', () => {
    expect(parseListingPage('')).toHaveLength(0);
    expect(parseListingPage(null as unknown as string)).toHaveLength(0);
  });

  it('returns empty array for page with no listings', () => {
    expect(parseListingPage(EMPTY_LISTING)).toHaveLength(0);
  });

  it('parses current plain-text vacancy cards and Italian long-form deadlines', () => {
    const jobs = parseListingPage(CURRENT_MARKUP_LISTING_HTML);
    expect(jobs).toHaveLength(2);
    expect(jobs[0].title).toContain('caposezione');
    expect(jobs[0].deadline).toBe('2026-10-26');
    expect(jobs[1].deadline).toBe('2026-12-09');
    expect(jobs[0].pdfUrl).toBe('https://www.lugano.ch/downloadConcorsi?name=Allegato1.pdf&unid=ABC123');
    expect((jobs as any).discoveredCount).toBe(2);
    expect((jobs as any).fetchOutcome).toBe('ok');
  });

  it('uses the labelled application deadline before a synthetic JobPosting window', () => {
    const year = new Date().getUTCFullYear() + 1;
    const [listing] = parseListingPage(`<ul><li>
      <strong>Impiegato/a amministrativo/a (pubblicato il 01.01.${year})</strong>
      <table><tr><th>SCADENZA</th><td>4 gennaio ${year}</td></tr></table>
      <a href="/downloadConcorsi/impiegati.pdf">Capitolato</a>
    </li></ul>`);
    expect(listing.deadline).toBe(`${year}-01-04`);
    const job = { ...buildJob(listing), validThrough: `${year}-02-01`, validThroughSource: 'last-observed-window' };
    expect(resolveActiveJobPostingDeadline(job, new Date(`${year}-01-03T12:00:00Z`))).toEqual({
      validThrough: `${year}-01-04T23:59:59.999Z`,
      validThroughSource: 'source',
    });
    expect(resolveActiveJobPostingDeadline({ ...job, companyKey: 'other' }, new Date(`${year}-01-03T12:00:00Z`))
      .validThroughSource).not.toBe('source');
  });

  it('keeps an invalid or ambiguous application deadline unknown', () => {
    const year = new Date().getUTCFullYear() + 1;
    for (const deadline of [`31 febbraio ${year}`, `4 gennaio ${year} / Scadenza: 5 gennaio ${year}`]) {
      const [listing] = parseListingPage(`<ul><li><strong>Impiegato/a</strong>
        <span>• Scadenza: ${deadline}</span>
        <a href="/downloadConcorsi/impiegati.pdf">Capitolato</a>
      </li></ul>`);
      expect(listing.deadline).toBe('');
    }
  });

  it('keeps vacancy cards when document and action links are nested list items', () => {
    const jobs = parseListingPage(`
      <ul>
        <li>
          <div>un/a collaboratore/trice in ambito prestazioni sociali all'80%</div>
          <div>Scadenza | 26 ottobre 2026 |</div>
          <ul>
            <li><a href="/downloadConcorsi?name=Allegato1.pdf&amp;unid=ABC123">Capitolato di concorso</a></li>
            <li><a href="https://egov.lugano.ch/it/services/3">Partecipa</a></li>
          </ul>
        </li>
      </ul>`);

    expect(jobs).toHaveLength(1);
    expect(jobs[0].title).toContain('collaboratore/trice');
    expect(jobs[0].deadline).toBe('2026-10-26');
    expect(jobs[0].pdfUrl).toBe('https://www.lugano.ch/downloadConcorsi?name=Allegato1.pdf&unid=ABC123');
    expect((jobs as any).discoveredCount).toBe(1);
    expect((jobs as any).fetchOutcome).toBe('ok');
  });

  it('limits vacancy extraction to rendered main content', () => {
    const jobs = parseListingPage(`
      <style>.legacy-card::before { content: '<li>'; }</style>
      <nav>
        <ul><li>
          <strong>Voce di navigazione con scadenza</strong>
          <span>Scadenza: 31 dicembre 2099</span>
          <a href="/downloadConcorsi/navigation.pdf">Documento</a>
        </li></ul>
      </nav>
      ${CURRENT_MARKUP_LISTING_HTML}`);

    expect(jobs).toHaveLength(2);
    expect(jobs.map((job: { title: string }) => job.title)).not.toContain('Voce di navigazione con scadenza');
  });

  it('resolves document-relative PDF links against the Concorsi page URL', () => {
    const [job] = parseListingPage(`
      <ul><li>
        Operatore ufficio <span>Scadenza: 31 ottobre 2026</span>
        <a href="downloadConcorsi/bando.pdf">PDF</a>
      </li></ul>`);
    expect(job?.url).toBe('https://www.lugano.ch/la-mia-citta/amministrazione/albo-comunale/downloadConcorsi/bando.pdf');
  });
});

// ═══════════════════════════════════════════════════════════════
// parseSwissDate
// ═══════════════════════════════════════════════════════════════

describe('parseSwissDate', () => {
  it('parses DD.MM.YYYY to ISO format', () => {
    expect(parseSwissDate('30.03.2026')).toBe('2026-03-30');
  });

  it('pads single-digit day and month', () => {
    expect(parseSwissDate('1.1.2026')).toBe('2026-01-01');
  });

  it('parses Italian long-form dates from the live CMS', () => {
    expect(parseSwissDate('Scadenza | 9 dicembre 2026 |')).toBe('2026-12-09');
  });

  it('returns empty for invalid input', () => {
    expect(parseSwissDate('')).toBe('');
    expect(parseSwissDate('invalid')).toBe('');
  });
});

// ═══════════════════════════════════════════════════════════════
// buildJob
// ═══════════════════════════════════════════════════════════════

describe('buildJob', () => {
  it('requires an explicit crawl observation and never substitutes the competition date', () => {
    const raw = { title: 'Architetto/a progettista', url: 'https://www.lugano.ch/downloadConcorsi/architetto.pdf', datePosted: '2026-03-30' };
    expect(buildCittaJob(raw)).toBeNull();
    expect(buildCittaJob({ ...raw, crawlObservedAt: new Date(Number.NaN) })).toBeNull();

    const job = buildCittaJob({ ...raw, crawlObservedAt: OBSERVED_AT });
    expect(job!.crawledAt).toBe(OBSERVED_AT.toISOString());
    expect(job!.crawledAt).not.toBe(job!.datePosted);
  });

  it('builds a complete job object', () => {
    const job = buildJob({
      title: 'Architetto/a progettista',
      url: 'https://egov.lugano.ch/it/services/3',
      deadline: '2026-03-30',
    });
    expect(job).not.toBeNull();
    expect(job!.company).toBe('Città di Lugano');
    expect(job!.companyKey).toBe('citta-di-lugano');
    expect(job!.location).toBe('Lugano');
    expect(job!.canton).toBe('TI');
    expect(job!.applyUrl).toBe('');
  });

  it('uses the job-specific PDF as a handoff when the raw apply URL is generic', () => {
    const job = buildJob({
      title: 'Architetto/a progettista',
      url: 'https://www.lugano.ch/downloadConcorsi/architetto.pdf',
      pdfUrl: 'https://www.lugano.ch/downloadConcorsi/architetto.pdf',
      applyUrl: 'https://egov.lugano.ch/it/services/3',
    });
    expect(job!.applyUrl).toBe('https://www.lugano.ch/downloadConcorsi/architetto.pdf');
  });

  it('generates slug with company name', () => {
    const job = buildJob({ title: 'Educatore dell\'infanzia' });
    expect(job!.slug).toContain('citta-di-lugano');
  });

  it('generates only IT slug (other locales filled by translation pipeline)', () => {
    const job = buildJob({ title: 'Architetto progettista' });
    expect(job!.slugByLocale.it).toContain('citta-di-lugano');
    expect(job!.slugByLocale.en).toBeUndefined();
    expect(job!.slugByLocale.de).toBeUndefined();
    expect(job!.slugByLocale.fr).toBeUndefined();
  });

  it('writes no description of its own when the source has none', () => {
    const job = buildJob({ title: 'Test Position' });
    expect(job!.description).toBe('');
    expect(job!.descriptionByLocale).toEqual({ it: '' });
  });

  it('keeps a short source description as it is', () => {
    const job = buildJob({ title: 'Test Position', description: 'Concorso valido per il 2026.' });
    expect(job!.description).toBe('Concorso valido per il 2026.');
    expect(job!.description).not.toMatch(CITTA_DI_LUGANO_FABRICATED_DESCRIPTION_RE);
  });

  it('keys the locale maps on the language of the bando the runner passes, with the same slug', () => {
    const listing = { title: 'Architetto progettista', description: 'Concorso pubblico.' };
    const bando = 'Stellenausschreibung\n\nDie Stadt Lugano sucht eine Architektin oder einen Architekten.';
    const job = buildJob(listing, { description: bando, sourceLang: 'de' });
    expect(job!.description).toBe(bando);
    expect(job!.sourceLang).toBe('de');
    expect(job!.descriptionByLocale).toEqual({ de: bando });
    expect(job!.titleByLocale).toEqual({ de: 'Architetto progettista' });
    expect(job!.slugByLocale).toEqual({ de: buildJob(listing)!.slug });
    expect(job!.slug).toBe(buildJob(listing)!.slug);
    // Category and contract still come from the listing, as before.
    expect(job!.category).toBe(buildJob(listing)!.category);
  });

  it('returns null for empty or missing title', () => {
    expect(buildJob({ title: '' })).toBeNull();
    expect(buildJob(null as any)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════
// stripHtml / normalizeSpace
// ═══════════════════════════════════════════════════════════════

describe('stripHtml', () => {
  it('removes HTML tags', () => {
    expect(stripHtml('<p>Hello <b>world</b></p>')).not.toMatch(/<[a-z]/i);
  });

  it('decodes HTML entities', () => {
    expect(stripHtml('&amp;')).toBe('&');
  });

  it('returns empty for empty input', () => {
    expect(stripHtml('')).toBe('');
  });
});

describe('normalizeSpace', () => {
  it('collapses whitespace', () => {
    expect(normalizeSpace('hello    world')).toBe('hello world');
  });
});
