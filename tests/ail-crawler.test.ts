import { describe, it, expect } from 'vitest';
import { buildPdfBackedDescription } from '../scripts/lib/pdf-job-content.mjs';
import { stableSlugHash } from '../scripts/lib/dedicated-crawler-common.mjs';
import { buildStableJobIdentity } from '../scripts/lib/job-identity.mjs';
import {
  ailJobMatchKey,
  ailPostingUrls,
  buildAilDescriptionFields,
  classifyAilListingHtml,
  dropAilFabricatedText,
  parseListingPage,
} from '../scripts/update-ail-jobs.mjs';

// ──────────────────────────────────────────────────────────────
// Inline the title extraction + overlap functions (mirrors crawler)
// ──────────────────────────────────────────────────────────────

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function extractTitleFromPdf(pdfText = '') {
  if (!pdfText) return '';
  const roleMatch = pdfText.match(
    /per il ruolo di\s+(.+?)(?:\s*Cosa farai|\s*Il tuo impatto|\s*Requisiti|\s*Chi cerchiamo|\s*Le tue|$)/i
  );
  if (roleMatch) return normalizeSpace(roleMatch[1]);
  const posMatch = pdfText.match(/(?:Posizione|Ruolo)\s*:\s*(.+?)(?:\n|$)/i);
  if (posMatch) return normalizeSpace(posMatch[1]);
  return '';
}

function titleOverlap(expected = '', actual = '') {
  const norm = (s: string) =>
    s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const expWords = norm(expected).split(' ').filter(Boolean);
  const actWords = new Set(norm(actual).split(' ').filter(Boolean));
  if (expWords.length === 0) return 1;
  const matches = expWords.filter((w) => actWords.has(w)).length;
  return matches / expWords.length;
}

// ──────────────────────────────────────────────────────────────
// Real PDF text fixtures (extracted from actual AIL PDFs)
// ──────────────────────────────────────────────────────────────

const FIXTURE_PROJECT_COORDINATOR_PDF = `AIL SA Casella postale 6901 Lugano Centro operativo Via Industria 2 6933 Muzzano Tel. 058 470 70 70 www.ail.ch • info@ail.ch Chi siamo: Siamo una Società dinamica nel settore dell'energia e nell'erogazione di acqua potabile, in evoluzione e con un forte focus sull'innovazione e sullo sviluppo delle persone. Cerchiamo una persona appassionata per il ruolo di Project Coordinator Cosa farai concretamente: Supporterai in modo strutturato i Responsabili di Progetto nelle attività di progettazione, realizzazione e pianificazione delle reti elettriche AT/MT/BT, inclusa l'illuminazione pubblica e gli impianti di produzione e stoccaggio di energia elettrica. In particolare: • Gestire lo scadenziario legato al progetto e alle attività dei Responsabili di Progetto • Supportare i Responsabili di progetto nell'allestimento della documentazione e dei formulari di progetto • Assicurare un allineamento continuo nella pianificazione e nella comunicazione tra i vari stakeholder • Supportare la preparazione della documentazione necessaria per le sedute dei comitati di progetto • Assistere i Responsabili di Progetto nella gestione dell'avanzamento dei lavori e del budget • Organizzare e coordinare le risorse in modo efficiente • Segnalare ai Responsabili di Progetto eventuali criticità e ritardi Chi cerchiamo: • Formazione tecnica in ingegneria, architettura o equivalente, con qualifiche o certificazioni nel Project Management (IPMA, PMI, PRINCE2 o equivalenti) • Esperienza in gestione e coordinazione di progetti complessi, preferibilmente nel settore energetico o delle infrastrutture • Ottima padronanza della lingua italiana parlata e scritta • Conoscenza di almeno una seconda lingua nazionale, preferibilmente il tedesco • Ottime capacità organizzative, di comunicazione e di lavoro in team • Senso di responsabilità, flessibilità e proattività • Buona conoscenza dei principali strumenti informatici (MS Office, strumenti di project management) Cosa offriamo: • Un ambiente di lavoro stimolante, innovativo e in continua evoluzione • Possibilità di crescita professionale e formazione continua • Condizioni di impiego moderne e competitive • Un contesto dove il tuo contributo fa davvero la differenza`;

const FIXTURE_AUDIT_PDF = `AIL SA Casella postale 6901 Lugano Centro operativo Via Industria 2 6933 Muzzano Tel. 058 470 70 70 www.ail.ch • info@ail.ch Chi siamo: Siamo una Società dinamica nel settore dell'energia, in evoluzione e con un forte focus sull'innovazione e sullo sviluppo delle persone. Cerchiamo una persona con forte integrità, autonomia e visione strategica, per il ruolo di Responsabile della Revisione interna (Audit) Il tuo impatto: In questo ruolo, sarai una figura chiave nel garantire il buon funzionamento del sistema di controllo interno, assicurando l'adeguatezza e l'efficacia dei nostri sistemi di governance, gestione dei rischi e conformità. Pianificare e condurre audit interni completi su processi operativi, finanziari e di conformità. Valutare l'efficacia dei controlli interni e proporre raccomandazioni per il miglioramento. Redigere report di audit dettagliati, con osservazioni e piani d'azione correttivi. Monitorare l'attuazione delle misure correttive e assicurare il follow-up. Collaborare con il management per identificare e mitigare i rischi aziendali. Supportare la conformità alle normative locali, federali e settoriali. Garantire l'allineamento delle attività di audit con gli standard professionali (IIA, IPPF). Cosa ci aspettiamo: Laurea in economia, finanza, contabilità, diritto o disciplina equivalente. Certificazione professionale in ambito audit o revisione (CIA, CRMA, CPA o equivalente). Esperienza consolidata nel campo della revisione interna o esterna, preferibilmente nel settore energetico o dei servizi pubblici. Ottima padronanza della lingua italiana parlata e scritta. Conoscenza di almeno una seconda lingua nazionale, preferibilmente il tedesco. Spirito d'iniziativa, forte capacità analitiche e pensiero critico. Eccellenti capacità comunicative e di redazione. Discrezione, integrità e indipendenza nel giudizio. Capacità di lavorare in autonomia e gestire più attività contemporaneamente. Cosa offriamo: Un ambiente di lavoro stimolante e in continua evoluzione. Possibilità di crescita professionale e formazione continua. Condizioni di impiego moderne e competitive.`;

// ──────────────────────────────────────────────────────────────
// Title extraction tests
// ──────────────────────────────────────────────────────────────

describe('extractTitleFromPdf — AIL PDFs', () => {
  it('extracts "Project Coordinator" from PDF 1', () => {
    const title = extractTitleFromPdf(FIXTURE_PROJECT_COORDINATOR_PDF);
    expect(title).toBe('Project Coordinator');
  });

  it('extracts "Responsabile della Revisione interna (Audit)" from PDF 2', () => {
    const title = extractTitleFromPdf(FIXTURE_AUDIT_PDF);
    expect(title).toBe('Responsabile della Revisione interna (Audit)');
  });

  it('returns empty string for empty input', () => {
    expect(extractTitleFromPdf('')).toBe('');
  });

  it('returns empty string for text without role pattern', () => {
    expect(extractTitleFromPdf('This is random text without a role mention.')).toBe('');
  });
});

// ──────────────────────────────────────────────────────────────
// Title overlap tests
// ──────────────────────────────────────────────────────────────

describe('titleOverlap — AIL title validation', () => {
  it('returns 1.0 for exact match', () => {
    expect(titleOverlap('Project Coordinator', 'Project Coordinator')).toBe(1);
  });

  it('returns 1.0 for matching titles from listing and PDF', () => {
    const listingTitle = 'Project Coordinator';
    const pdfTitle = extractTitleFromPdf(FIXTURE_PROJECT_COORDINATOR_PDF);
    expect(titleOverlap(listingTitle, pdfTitle)).toBe(1);
  });

  it('returns 1.0 for audit role title match', () => {
    const listingTitle = 'Responsabile della Revisione interna (Audit)';
    const pdfTitle = extractTitleFromPdf(FIXTURE_AUDIT_PDF);
    expect(titleOverlap(listingTitle, pdfTitle)).toBeGreaterThanOrEqual(0.7);
  });

  it('returns low overlap for mismatched titles', () => {
    expect(titleOverlap('Ingegnere Elettrico', 'Project Coordinator')).toBeLessThan(0.5);
  });

  it('handles accented characters', () => {
    expect(titleOverlap('Responsabile Revisione', 'Responsabile Revisione')).toBe(1);
  });

  it('returns 1 for empty expected', () => {
    expect(titleOverlap('', 'anything')).toBe(1);
  });
});

// ──────────────────────────────────────────────────────────────
// Description building tests
// ──────────────────────────────────────────────────────────────

describe('buildAilDescriptionFields — the PDF call, nothing of the runner', () => {
  it('publishes the Project Coordinator call alone, keyed by its language', () => {
    const fields = buildAilDescriptionFields(FIXTURE_PROJECT_COORDINATOR_PDF);

    expect(fields.description.length).toBeGreaterThanOrEqual(500);
    expect(fields.description).toContain('progettazione');
    expect(fields.description).toContain('Chi cerchiamo');
    expect(fields.sourceLang).toBe('it');
    expect(fields.descriptionByLocale).toEqual({ it: fields.description });
    // The runner's former header/footer lines are gone.
    expect(fields.description).not.toMatch(/posizione aperta a Lugano\/Muzzano|\*\*Settore:\*\*|\*\*Sede:\*\*|## Project Coordinator/);
  });

  it('publishes the Audit call alone', () => {
    const fields = buildAilDescriptionFields(FIXTURE_AUDIT_PDF);

    expect(fields.description.length).toBeGreaterThanOrEqual(500);
    expect(fields.description).toContain('Revisione interna');
    expect(fields.description).toContain('governance');
  });

  it('gives a call without readable text no description', () => {
    expect(buildAilDescriptionFields('').description).toBe('');
  });
});

describe('dropAilFabricatedText — stored wrapper fossils', () => {
  it('drops the wrapped description, source slot and translations', () => {
    const wrapped = '## Supporto organizzativo\n\nAziende Industriali di Lugano (AIL) SA — posizione aperta a Lugano/Muzzano (TI).\n\nChi siamo: Siamo una Società dinamica nel settore dell’energia.';
    const job: any = {
      sourceLang: 'it',
      description: wrapped,
      descriptionByLocale: { it: wrapped, en: '## Organisational support\n\nAziende Industriali di Lugano (AIL) SA — open position in Lugano/Muzzano (TI).' },
    };
    expect(dropAilFabricatedText(job)).toBe(true);
    expect(job.description).toBe('');
    expect(job.descriptionByLocale).toEqual({});
    expect(job.needsRetranslation).toBe(true);
  });

  it('leaves a clean job alone', () => {
    const job: any = { sourceLang: 'it', description: 'Chi siamo: Siamo una Società dinamica.', descriptionByLocale: { it: 'Chi siamo: Siamo una Società dinamica.', en: 'About us.' } };
    expect(dropAilFabricatedText(job)).toBe(false);
    expect(job.descriptionByLocale.en).toBe('About us.');
  });
});

describe('buildPdfBackedDescription — generic fallback', () => {
  it('uses fallback when no PDF text available', () => {
    const desc = buildPdfBackedDescription({
      introLines: ['## Test Position'],
      pdfText: '',
      fallbackText: 'Consultare il bando ufficiale per maggiori dettagli.',
      footerLines: ['Sede: Lugano'],
    });

    expect(desc).toContain('Consultare il bando');
  });
});

describe('AIL crawler listing classification', () => {
  it('accepts the official no-openings marker as a complete empty snapshot', () => {
    const result = classifyAilListingHtml(
      '<div class="inner-title">Al momento non ci sono posizioni aperte</div>',
    );

    expect(result.listings).toEqual([]);
    expect(result.fetchOutcome).toBe('ok');
    expect(result.authoritativeEmptySnapshot).toBe(true);
  });

  it('accepts the official no-openings marker when AIL appends its application CTA', () => {
    const result = classifyAilListingHtml(
      '<div class="inner-title mt-4">Al momento non ci sono posizioni aperte, inoltraci qui il tuo dossier di candidatura spontanea.</div>',
    );

    expect(result.listings).toEqual([]);
    expect(result.fetchOutcome).toBe('ok');
    expect(result.authoritativeEmptySnapshot).toBe(true);
  });

  it('recognises the live nested empty state with its linked application CTA', () => {
    const html = [
      '<div class="col-12 col-lg-10 offset-lg-1">',
      '<div class="inner-title mt-4">',
      '<p>Al momento non ci sono posizioni aperte, ',
      '<a href="/AIL/risorse-umane/candidatura-spontanea.html">inoltraci qui</a> ',
      'il tuo dossier di candidatura spontanea.</p>',
      '</div>',
      '</div>',
    ].join('');
    const result = classifyAilListingHtml(html);

    expect(result.listings).toEqual([]);
    expect(result.fetchOutcome).toBe('ok');
    expect(result.authoritativeEmptySnapshot).toBe(true);
  });

  it('does not treat an unexpected continuation as an authoritative empty marker', () => {
    const result = classifyAilListingHtml(
      '<div class="inner-title">Al momento non ci sono posizioni aperte, le candidature sono invece aperte.</div>',
    );

    expect(result.fetchOutcome).toBe('selector_miss');
    expect(result.authoritativeEmptySnapshot).toBe(false);
  });

  it('keeps an unrecognised zero fail-closed', () => {
    const result = classifyAilListingHtml(
      '<div class="inner-title">Le posizioni saranno aggiornate a breve</div>',
    );

    expect(result.listings).toEqual([]);
    expect(result.fetchOutcome).toBe('selector_miss');
    expect(result.authoritativeEmptySnapshot).toBe(false);
  });

  it('requires the official empty marker context, not just matching words', () => {
    const result = classifyAilListingHtml(
      '<script>const message = "Al momento non ci sono posizioni aperte";</script>',
    );

    expect(result.fetchOutcome).toBe('selector_miss');
    expect(result.authoritativeEmptySnapshot).toBe(false);
  });

  it('ignores script and style contents inside the empty-state container', () => {
    for (const tag of ['script', 'style']) {
      const result = classifyAilListingHtml(
        `<div class="layout"><div class="inner-title"><${tag}>Al momento non ci sono posizioni aperte</${tag}></div></div>`,
      );

      expect(result.fetchOutcome).toBe('selector_miss');
      expect(result.authoritativeEmptySnapshot).toBe(false);
    }
  });

  it('requires an exact class attribute and class token', () => {
    for (const html of [
      '<div data-class="inner-title">Al momento non ci sono posizioni aperte</div>',
      '<div class="not-inner-title">Al momento non ci sono posizioni aperte</div>',
    ]) {
      const result = classifyAilListingHtml(html);
      expect(result.fetchOutcome).toBe('selector_miss');
      expect(result.authoritativeEmptySnapshot).toBe(false);
    }
  });

  it('recognises a job article as a successful non-empty response', () => {
    const html = [
      '<article class="job-position">',
      '<h4>Operatore rete</h4>',
      '<a href="/downloadJobPosition?uuid=abc123-def456">Bando PDF</a>',
      '</article>',
    ].join('');

    expect(parseListingPage(html)).toHaveLength(1);
    expect(classifyAilListingHtml(html)).toMatchObject({
      fetchOutcome: 'ok',
      authoritativeEmptySnapshot: false,
    });
  });

  it('keeps direct AIL PDFs and the separate application id link', () => {
    const html = [
      '<article class="job-position">',
      '<h4>Impiegata/o amministrativa/o</h4>',
      '<p><a href="https://www.ail.ch/dam/jcr:abc/Amministrativo%2016.10.pdf">Bando di concorso</a></p>',
      '<a href="/AIL/risorse-umane/concorsi.html?applicationId=972d6f71-cb83-44f6-817b-a9b9617e00c2">Vai alla candidatura</a>',
      '</article>',
    ].join('');

    expect(parseListingPage(html)).toMatchObject([{
      title: 'Impiegata/o amministrativa/o',
      pdfUrl: 'https://www.ail.ch/dam/jcr:abc/Amministrativo%2016.10.pdf',
      applyUrl: 'https://www.ail.ch/AIL/risorse-umane/concorsi.html?applicationId=972d6f71-cb83-44f6-817b-a9b9617e00c2',
      uuid: '972d6f71-cb83-44f6-817b-a9b9617e00c2',
    }]);
  });
});

// Issue 22758: every AIL posting carried the careers page as its address, so
// each new vacancy inherited the slug and the history of the previous one.
describe('AIL posting identity', () => {
  const article = (title: string, id: string) => `<article class="job-position"><h4>${title}</h4>
    <a href="/AIL/risorse-umane/concorsi.html?applicationId=${id}">Candidati</a></article>`;
  const FIRST = '11111111-aaaa-4bbb-8ccc-000000000001';
  const SECOND = '22222222-aaaa-4bbb-8ccc-000000000002';
  const postings = parseListingPage(article('Capo progetto', FIRST) + article('Contabile', SECOND))
    .map((listing) => ({ ...ailPostingUrls(listing), title: listing.title }));

  it('gives two postings two addresses, two identities and two slug hashes', () => {
    expect(postings).toHaveLength(2);
    expect(new Set(postings.map((job) => job.url)).size).toBe(2);
    expect(new Set(postings.map((job) => buildStableJobIdentity(job))).size).toBe(2);
    expect(new Set(postings.map((job) => stableSlugHash(job))).size).toBe(2);
  });

  it('identifies a posting without an application id by the PDF of its call', () => {
    const block = (links: string) => `<article class="job-position"><h4>Contabile</h4>${links}</article>`;
    const [withPdf] = parseListingPage(block('<a href="/dam/jcr:33333333-aaaa/Contabile.pdf">Bando</a>'));
    expect(ailPostingUrls(withPdf).url).toBe(withPdf.pdfUrl);
    expect(withPdf.pdfUrl).toContain('/dam/jcr:33333333-aaaa/');
    // The source gives this one no address of its own.
    const [bare] = parseListingPage(block(''));
    expect(ailPostingUrls(bare).url).toBe(bare.applyUrl);
  });

  it('never takes a document common to several postings for the call of one', () => {
    const service = '<a href="/dam/jcr:99999999-aaaa/Condizioni%20generali.pdf">Condizioni generali</a>';
    const block = (title: string, own: string) => `<article class="job-position"><h4>${title}</h4>${service}${own}</article>`;
    const call = (id: string) => `<a href="/dam/jcr:${id}/Bando.pdf"><span>Bando di concorso</span></a>`;
    const listings = parseListingPage(
      block('Contabile', call('44444444-aaaa')) + block('Capo progetto', call('55555555-aaaa')) + block('Giurista', ''),
    );
    expect(listings.map((listing) => listing.pdfUrl)).toEqual([
      'https://www.ail.ch/dam/jcr:44444444-aaaa/Bando.pdf',
      'https://www.ail.ch/dam/jcr:55555555-aaaa/Bando.pdf',
      '',
    ]);
    expect(new Set(listings.slice(0, 2).map((listing) => ailPostingUrls(listing).url)).size).toBe(2);
    // One call for two positions: both keep its text, neither takes its address.
    const joint = parseListingPage(block('Contabile', call('66666666-aaaa')) + block('Giurista', call('66666666-aaaa')));
    expect(joint.every((listing) => listing.pdfUrl.includes('/jcr:66666666-aaaa/'))).toBe(true);
    expect(joint.some((listing) => ailPostingUrls(listing).url === listing.pdfUrl)).toBe(false);
    // Alone on the page, nothing says the other document is shared: its name does.
    expect(parseListingPage(block('Contabile', call('44444444-aaaa')))[0].pdfUrl).toContain('/jcr:44444444-aaaa/');
  });

  it('recognises a stored posting by its application id, not by its slug', () => {
    const careersPage = 'https://www.ail.ch/AIL/risorse-umane/offerte-di-lavoro.html';
    const stored = { url: careersPage, applyUrl: postings[0].applyUrl, slug: 'capo-progetto-ail-lugano' };
    expect(ailJobMatchKey(stored)).toBe(ailJobMatchKey(postings[0]));
    expect(ailJobMatchKey({ ...postings[1], slug: 'capo-progetto-ail-lugano' })).not.toBe(ailJobMatchKey(stored));
  });
});
