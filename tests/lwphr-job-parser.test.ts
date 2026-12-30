import { describe, expect, it } from 'vitest';
import {
  parseLwphrOpenJobs,
  inferLwphrCanton,
  inferLwphrLocation,
  buildLwphrLocalizedPayload,
  isUsableLwphrPdf,
  LWPHR_FABRICATED_DESCRIPTION_RE,
} from '../scripts/lib/lwphr-job-parser.mjs';

const HTML = `
<div class="accordion__item">
  <div class="accordion__title">POSIZIONI APERTE</div>
  <div class="accordion__content">
    <a href="/uploads/1/4/6/5/146598773/hr_specialist.pdf">HR SPECIALIST</a><br />
    <a href="/uploads/1/4/6/5/146598773/it_security_architect.pdf">IT SECURITY ARCHITECT</a>
  </div>
</div>
<div class="accordion__item">
  <div class="accordion__title">POSIZIONI ARCHIVIATE</div>
  <div class="accordion__content">
    <a href="/uploads/1/4/6/5/146598773/software_engineer.pdf">SOFTWARE ENGINEER</a>
  </div>
</div>
`;

const CURRENT_SITE_HTML = `
<section class="opportunities">
  <h2>POsizioni aperte</h2>
  <div class="open-list">
    <a href="/uploads/1/4/6/5/146598773/planner.pdf">PLANNER</a>
    <a href="/uploads/1/4/6/5/146598773/sales_e_marketing_manager.pdf">SALES E MARKETING MANAGER</a>
  </div>
  <h2>POSIZIONI ARCHIVIATE</h2>
  <div class="archive-list">
    <a href="/uploads/1/4/6/5/146598773/software_engineer.pdf">SOFTWARE ENGINEER</a>
  </div>
</section>
`;

describe('lwphr-job-parser', () => {
  it('extracts only open pdf jobs from the current accordion', () => {
    const jobs = parseLwphrOpenJobs(HTML);
    expect(jobs).toHaveLength(2);
    expect(jobs[0].pdfUrl).toContain('lwphr.ch/uploads/');
  });

  it('extracts open PDF jobs when the site no longer uses accordion markup', () => {
    const jobs = parseLwphrOpenJobs(CURRENT_SITE_HTML);
    expect(jobs.map((job) => job.title)).toEqual([
      'PLANNER',
      'SALES E MARKETING MANAGER',
    ]);
  });

  it('rejects failed, thin, and empty PDF extractions before merge', () => {
    expect(isUsableLwphrPdf({ error: 'HTTP 404 while fetching PDF' })).toBe(false);
    expect(isUsableLwphrPdf({ thin: true, text: '' })).toBe(false);
    expect(isUsableLwphrPdf({ text: 'Role description and requirements.' })).toBe(true);
  });

  it('infers Swiss locations from PDF text without inventing a city', () => {
    expect(inferLwphrLocation('Consulente', 'Sede di lavoro: Luganese')).toBe('Lugano');
    expect(inferLwphrLocation('Marketing Manager', 'Sede di lavoro Ticino')).toBe('');
    expect(inferLwphrLocation('Marketing Manager', 'Sede di lavoro Zürich, Switzerland')).toBe('Zürich');
  });

  it('builds titles and slugs, no description of its own', () => {
    const localized = buildLwphrLocalizedPayload({
      title: 'HR SPECIALIST',
      location: 'Lugano',
    });
    expect(localized.titles.it).toBe('HR SPECIALIST');
    expect(localized.slugs.it).toBe(localized.slugs.en);
    expect(localized.slugs.it).toContain('lugano');
    // The PDF text is published alone by the runner, in its own language: the
    // payload no longer wraps it in four intros and a "PDF ufficiale" line.
    expect(localized).not.toHaveProperty('descriptions');
  });

  it('recognises the former wrappers in stored jobs', () => {
    expect(LWPHR_FABRICATED_DESCRIPTION_RE.test('LWP Ledermann Wieting & Partners pubblica questa opportunita sul proprio portale per il mercato svizzero.')).toBe(true);
    expect(LWPHR_FABRICATED_DESCRIPTION_RE.test('LWP Ledermann Wieting & Partners lists this role on its Swiss opportunities portal.')).toBe(true);
    expect(LWPHR_FABRICATED_DESCRIPTION_RE.test('HR Specialist\n\nMain Duties: Manage employee documentation.')).toBe(false);
  });

  it('recovers an explicit narrative workplace from LWP PDFs', () => {
    expect(inferLwphrLocation(
      'Relationship manager',
      'Per la sede prestigiosa di St. Moritz, siamo stati incaricati di selezionare il seguente profilo professionale.',
    )).toBe('St. Moritz');
    expect(inferLwphrLocation(
      'Consulente patrimoniale',
      'Per la sede operativa nel Luganese, ci ha incaricato di selezionare la seguente figura professionale.',
    )).toBe('Lugano');
  });

  it('accepts contracted and possessive worksite articles across PDF line wraps', () => {
    expect(inferLwphrLocation(
      'Consulente',
      "presso l'ufficio di Lugano,\nsiamo stati incaricati di selezionare il profilo.",
    )).toBe('Lugano');
    expect(inferLwphrLocation(
      'Consulente',
      'presso la nostra sede di Lugano,\nsiamo stati incaricati di selezionare il profilo.',
    )).toBe('Lugano');
    expect(inferLwphrLocation(
      'Consulente',
      "all'interno dell'ufficio di Lugano,\nsiamo stati incaricati di selezionare il profilo.",
    )).toBe('Lugano');
    expect(inferLwphrLocation(
      'Consulente',
      'nell’ufficio di Lugano, siamo stati incaricati di selezionare il profilo.',
    )).toBe('Lugano');
    expect(inferLwphrLocation(
      'Consulente',
      "all'ufficio di Lugano, siamo stati incaricati di selezionare il profilo.",
    )).toBe('Lugano');
  });

  it('removes PDF hyphenation before matching narrative worksite and mandate', () => {
    expect(inferLwphrLocation(
      'Relationship manager',
      'Per la sede presti-\ngiosa di St. Moritz, siamo stati incari-\ncati di selezionare il profilo.',
    )).toBe('St. Moritz');
  });

  it('does not promote an employer seat even when a broad mandate token shares the line', () => {
    expect(inferLwphrLocation(
      'Consulente',
      'Azienda con sede a Lugano ricerca una figura da inserire altrove.',
    )).toBe('');
    expect(inferLwphrLocation(
      'Consulente',
      'La società ha sede nel Luganese e opera su tutto il territorio svizzero.',
    )).toBe('');
  });

  it.each([
    ['Studio Legale e Notarile con sede nel Luganese, ci ha incaricati di ricercare una/un valida/o Segretaria/o Legale', 'Lugano'],
    ['Il nostro cliente, un’importante Banca Svizzera sita nel luganese, ci ha incaricato di selezionare, la seguente figura professionale:', 'Lugano'],
    ['Il nostro cliente è un importante Independent Asset Manager (IAM/EAM) con sede principale a Lugano. Con Mandato Esclusivo, siamo stati incaricati di selezionare la seguente figura professionale:', 'Lugano'],
    ['Per importante società finanziaria nel Luganese ricerchiamo la seguente figura:', 'Lugano'],
    ['Per nostro cliente ricerchiamo la seguente figura:\n\nRequisiti:\n\n• Conoscenza del territorio in particolar Luganese e Mendrisiotto', 'Lugano'],
    ['Azienda sita nel Mendrisiotto, ci ha incaricato di selezionare un profilo.', 'Mendrisio'],
  ])('falls back on the client area when the PDF names no workplace: %s', (pdfText, city) => {
    expect(inferLwphrLocation('Consulente', pdfText)).toBe(city);
    expect(inferLwphrCanton('Consulente', pdfText)).toBe('TI');
  });

  it.each([
    'Il cliente è una banca sita nel Luganese, ci ha incaricato di selezionare il profilo.\nSede di lavoro: Ticino',
    'Per nostro cliente ricerchiamo la seguente figura:\n\nLa banca ha filiali e una società sorella con sede a Lugano.',
    'Per azienda attiva nel settore industriale ricerchiamo la seguente figura.',
    'Conoscenza del territorio svizzero e della clientela di Lugano',
  ])('keeps the workplace empty when the client area is not the answer: %s', (pdfText) => {
    expect(inferLwphrLocation('Consulente', pdfText)).toBe('');
  });

  it.each([
    ['LWP, con sede a Lugano, ricerchiamo per una banca con sede a Zurigo un consulente patrimoniale.', 'Zurigo'],
    ['LWP, società di selezione con sede a Lugano, ricerchiamo per un nostro cliente sito a Berna un contabile.', 'Berna'],
    ['Per una società con sede a Mendrisio, LWP, con sede a Lugano, ha avviato la ricerca: ricerchiamo un contabile.', 'Mendrisio'],
    ['LWP, con sede a Lugano, ricerchiamo per una banca svizzera un consulente patrimoniale.', ''],
    ['Siamo una società di selezione con sede a Lugano e ricerchiamo per nostro cliente un contabile.', ''],
    ['Per una banca con sede nel Canton Berna ricerchiamo un contabile.', ''],
  ])('never takes the seat of the recruiter for the client’s: %s', (pdfText, city) => {
    expect(inferLwphrLocation('', pdfText)).toBe(city);
  });

  it('prefers an explicit worksite label when the client seat differs', () => {
    expect(inferLwphrLocation(
      'Consulente',
      'Il cliente ha sede nel Luganese. Sede di lavoro: Zürich.',
    )).toBe('Zürich');
  });

  it.each([
    ['Consulente Zurigo', 'Sede di lavoro: Basilea', 'Basilea'],
    ['Consulente Lugano', 'Banca privata\nLuogo di lavoro\nBerna', 'Berna'],
    ['', 'Sede di\nlavoro: Lugano\n\nBanca con sede a Zurigo ci ha incaricato di selezionare', 'Lugano'],
    ['', 'Luogo di lavoro: da concordare\nSede di lavoro: Bellinzona', 'Bellinzona'],
    ['Consulente Zurigo', 'Sede di lavoro: da concordare', 'Zurigo'],
  ])('reads the workplace label before anything else: «%s» with %j', (title, pdfText, city) => {
    expect(inferLwphrLocation(title, pdfText)).toBe(city);
  });

  it.each([
    ['Banca con sede nel Canton Ticino. Il referente vive a Lugano. Ci ha incaricato di selezionare', ''],
    ['Per la sede nel Canton Ticino. Il referente vive a Lugano. Siamo stati incaricati di selezionare', ''],
    ['Sede di lavoro: Ticino. Il referente è a Lugano.', ''],
    ['Banca con sede a St. Gallen. Ci ha incaricato di selezionare un contabile', 'St. Gallen'],
    ['Per la sede prestigiosa di St. Moritz. Siamo stati incaricati di selezionare un contabile', 'St. Moritz'],
  ])('never reads the place of another sentence: %s', (pdfText, city) => {
    expect(inferLwphrLocation('', pdfText)).toBe(city);
  });
});
