import { describe, expect, it } from 'vitest';
import {
  fetchAllAbadJobs,
  parseAbadListing,
  parseAbadPdf,
  ABAD_USER_AGENT,
} from '../scripts/lib/abad-job-parser.mjs';

const PDF_BODY = [
  'Associazione Bellinzonese per l’Assistenza e cura a Domicilio',
  'Bando di concorso per una figura professionale nei servizi di assistenza e cura a domicilio.',
  'La persona selezionata collaborerà con il gruppo interdisciplinare e garantirà interventi di qualità.',
  'Sono richiesti formazione adeguata, autonomia, capacità organizzative e disponibilità al lavoro di squadra.',
  'Le candidature sono da inoltrare secondo le modalità indicate nel presente bando.',
].join('\n');

function listing(titles: string[]) {
  return `<main><h1>Lavorare con noi</h1><strong>Posizioni vacanti</strong><ul>${titles.map((title, i) =>
    `<li><a href="https://www.abad.ch/wp-content/uploads/annuncio-${i + 1}.pdf"><strong>${title}</strong></a></li>`).join('')}</ul><strong>Candidature spontanee</strong></main>`;
}

describe('ABAD job parser', () => {
  it('reads the listed PDFs, excludes personal contact data, and keeps missing dates unknown', async () => {
    const calls: string[] = [];
    const jobs = await fetchAllAbadJobs({
      read: async (url: string) => {
        calls.push(url);
        return { body: listing(['Infermiera/e, 70-80%', 'Stagiste/i e Civilisti, 80%-100%']) };
      },
      extractPdfImpl: async (url: string, options: { headers: Record<string, string> }) => {
        expect(options.headers['User-Agent']).toBe(ABAD_USER_AGENT);
        return { rawText: `${PDF_BODY}\n\nPersona di contatto: Nome Inventato\nTelefono: +41 91 000 00 00\ne-mail: nome.fittizio@example.invalid` };
      },
    } as never);

    expect(calls).toHaveLength(1);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ companyKey: 'abad', sourceLang: 'it', location: 'Bellinzona', postalCode: '6500', postingDateSource: 'unknown', pensumMin: 70, pensumMax: 80 });
    expect(parseAbadListing(listing(['Infermiera/e, 70-80%'])).entries[0]).toMatchObject({ title: 'Infermiera/e', workload: '70-80%' });
    expect(jobs[0].description).not.toMatch(/Nome Inventato|\+41 91|example\.invalid/i);
    expect(jobs[0].description).toContain('La persona selezionata');
  });

  it('recognizes a valid empty vacancies section and rejects a changed page', () => {
    expect(parseAbadListing(listing([]))).toMatchObject({ entries: [], recognized: true });
    expect(() => parseAbadListing('<main><h1>Lavora con noi</h1><p>Pagina aggiornata</p></main>'))
      .toThrow(/recognized vacancies section is missing/);
  });

  it('uses a place named in the bando and omits an expired vacancy', () => {
    const place = parseAbadPdf(`${PDF_BODY}\nLuogo di lavoro: 6900 Lugano`, {
      id: 'bando', title: 'Infermiera/e', url: 'https://www.abad.ch/wp-content/uploads/annuncio.pdf',
    });
    expect(place).toMatchObject({ location: 'Lugano', postalCode: '6900' });
    expect(parseAbadPdf(`${PDF_BODY}\nScadenza: 01.01.2000`, {
      id: 'scaduto', title: 'Infermiera/e', url: 'https://www.abad.ch/wp-content/uploads/annuncio.pdf',
    })).toBeNull();
  });
});
