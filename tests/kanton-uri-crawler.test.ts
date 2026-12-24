// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllKantonUriJobs, KANTON_URI_LISTING_URL } from '../scripts/lib/kanton-uri-job-parser.mjs';
import { writtenSourceDate } from '../scripts/lib/public-employer-source.mjs';
import { pagesReader, SAMPLE_BODY } from './helpers/publicEmployerPages';

const ad = (id: number) => `${KANTON_URI_LISTING_URL}/${id}`;
const row = (id: number, name: string, prozent = '') => ({ name: `<a href="/_rte/job/${id}">${name}</a>`, prozent, firma: 'Amt für Muster' });
const listing = (...rows: unknown[]) => `<table data-entities="${JSON.stringify({ data: rows })
  .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"></table>`;
const block = (kind: string, inner: string) => `<div class="icms-block-container "><div class="icms-${kind}-container">${inner}</div></div>`;
const detail = (procedure: string, task = SAMPLE_BODY) => `<h1 class="modal-title">Kontakt</h1><address>6460 Altdorf</address>
  <h1 class="contentTitle">x</h1>
  ${block('text', `<h2>Aufgaben</h2><div>${task}</div>`)}
  ${block('desclist', '<h2>Allgemeine Informationen</h2><dl><dt>Arbeitspensum</dt><dd>60 - 80 %</dd><dt>Arbeitgeber</dt><dd>Amt für Muster</dd></dl>')}
  ${block('text', `<h2>Verfahren</h2><div>${procedure}</div>`)}
  ${block('text', '<h2>Unterschrift</h2><div>Altdorf, 6. November 2026<br />Max Muster, Regierungsrat</div>')}
  ${block('text', '<a class="icms-btn" href="#">Für diese Stelle bewerben</a>')}`;

describe('Kanton Uri', () => {
  it('reads the table, the fields and the stated deadline, without signature, contact or appointments', async () => {
    const jobs = await fetchAllKantonUriJobs({
      read: pagesReader({
        [KANTON_URI_LISTING_URL]: listing(
          row(1, 'Musterjurist (60 - 80 %)', '60 - 80 %'),
          row(2, 'Reinigung am Stützpunkt Göschenen'),
          row(3, 'Mitglied der Musterschutzkommission'),
        ),
        [ad(1)]: detail('Für Auskünfte steht Ihnen Max Muster, Telefon +41 41 000 00 00, gerne zur Verfügung.<br />Bewerbungsfrist: 15. Januar 2027'),
        [ad(2)]: detail('Bitte bewerben Sie sich bis am 31. Dezember 2026 online.<br />Bewerbungsfrist:'),
      }),
    });

    expect(jobs).toHaveLength(2);
    expect(jobs.discoveredCount).toBe(2);
    expect(jobs[0]).toMatchObject({
      company: 'Kanton Uri', location: 'Altdorf', canton: 'UR', postalCode: '6460',
      pensumMin: 60, pensumMax: 80, validThrough: '2027-01-15', url: ad(1),
    });
    expect(jobs[0].description).toContain('Arbeitspensum: 60 - 80 %');
    expect(jobs[0].description).not.toMatch(/Max Muster|000 00 00|Regierungsrat|bewerben$/);
    // The signature date is not a publication date.
    expect(jobs[0].datePosted).toBeFalsy();
    expect(jobs[1]).toMatchObject({ location: 'Göschenen', validThrough: '2026-12-31' });
    expect(jobs[1].description).not.toContain('Bewerbungsfrist');
    expect(jobs.locationSources).toEqual({ ad: 1, fallback: 1 });
  });

  it('takes the workplace the text names, and fails on an error or a page without its table', async () => {
    const run = (page: string | number) => fetchAllKantonUriJobs({
      read: pagesReader({ [KANTON_URI_LISTING_URL]: page, [ad(1)]: detail('', `${SAMPLE_BODY} Ihr neuer Arbeitsort ist Flüelen.`) }),
    });
    const jobs = await run(listing(row(1, 'Musterdisposition')));
    expect(jobs[0]).toMatchObject({ location: 'Flüelen', canton: 'UR' });
    await expect(run(503)).rejects.toThrow('503');
    await expect(run('<html>Wartung</html>')).rejects.toThrow('without its table data');
    await expect(run(listing(row(1, 'A'), { name: 'ohne Link' }))).rejects.toThrow('incomplete');
    const empty = await run(listing());
    expect(empty).toHaveLength(0);
    expect(empty.discoveredCount).toBe(0);
  });

  it('reads written German and French dates and nothing else', () => {
    expect(writtenSourceDate('15. Januar 2027')).toBe('2027-01-15');
    expect(writtenSourceDate('1er mars 2027.')).toBe('2027-03-01');
    expect(writtenSourceDate('4 janvier 2027')).toBe('2027-01-04');
    expect(writtenSourceDate('07.12.2026')).toBe('2026-12-07');
    expect(writtenSourceDate('31. Februar 2027')).toBe('');
    expect(writtenSourceDate('nach Vereinbarung')).toBe('');
  });
});
