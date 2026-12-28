import { describe, expect, it } from 'vitest';
import { removeItalianContactNames } from '../scripts/lib/public-employer-source.mjs';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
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

  it('removes a contact named with a courtesy title, the letterhead and symbol-font bullets', () => {
    const job = parseAbadPdf([
      'Associazione bellinzonese Salita Mariotti 2 – Casella postale 236 – 6500 Bellinzona 5 Tel. +41 91 000 00 00 Fax +41 91 000 00 01 www.abad.ch info@abad.ch',
      'La vostra persona di contatto Direttore, sig. Nome Inventato +41 91 000 00 00 info@abad.ch',
      PDF_BODY,
      'Requisiti: \uF0B7 diploma riconosciuto \uF0B7 patente di guida',
    ].join(' '), { id: 'bando', title: 'Infermiera/e', url: 'https://www.abad.ch/wp-content/uploads/annuncio.pdf' });
    expect(job.description).not.toMatch(/Nome|Inventato|persona di contatto|Direttore|\+41|Fax/i);
    expect(job.description).toContain('\n• diploma riconosciuto\n• patente di guida');
  });

  it('takes the workload from the list only: a percentage in the notice can be a minimum', () => {
    const job = parseAbadPdf(`${PDF_BODY}\nGrado di occupazione minimo: 50%. Grado massimo 80%.`, {
      id: 'generale', title: 'Concorso generale', workload: '', url: 'https://www.abad.ch/wp-content/uploads/generale.pdf',
    });
    expect(job.pensumMin ?? null).toBeNull();
  });

  it('proves an empty board when every notice is past its deadline', async () => {
    const jobs = await fetchAllAbadJobs({
      read: async () => ({ body: listing(['Infermiera/e, 70-80%']) }),
      extractPdfImpl: async () => ({ rawText: `${PDF_BODY}\nLe candidature devono pervenire entro il 31.01.2000.` }),
    } as never);
    expect(jobs).toHaveLength(0);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
  });

  it('does not read notices in another format as an empty board', () => {
    const page = (items: string) => `<main><strong>Posizioni vacanti</strong><ul>${items}</ul><strong>Candidature spontanee</strong></main>`;
    expect(() => parseAbadListing(page('<li><a href="https://www.abad.ch/annuncio/infermiera/">Infermiera/e</a></li>'))).toThrow(/not PDF notices/);
    expect(() => parseAbadListing(page('<li>Infermiera/e, scrivere in sede</li>'))).toThrow(/no readable notice/);
  });

  it.each([
    ['possono essere richieste al Sig. Nome Inventato, Segretario comunale, tel. 091 000 00 00', 'possono essere richieste al Segretario comunale, tel. 091 000 00 00'],
    ['contattare la Vicesegretaria, signora Nome Inventato Cognome allo 091 000 00 00', 'contattare la Vicesegretaria allo 091 000 00 00'],
    ['rivolgersi al Segretario comunale, sig. Nome Inventato, al seguente numero', 'rivolgersi al Segretario comunale, al seguente numero'],
    ['rivolgersi alla signora Inventata per informazioni', 'rivolgersi alla persona di contatto per informazioni'],
    ['presso la sig.ra Nome Inventato, responsabile della Sezione, tel. 091 000 00 00', 'presso la responsabile della Sezione, tel. 091 000 00 00'],
    ['presso il signor Nome Inventato, tel. 091 000 00 00', 'presso il contatto, tel. 091 000 00 00'],
    ['due  spazi , e una virgola staccata', 'due  spazi , e una virgola staccata'],
    ['Gentile signora, egregio signor candidato', 'Gentile signora, egregio signor candidato'],
    ['laurea magistrale (dott. Economia)', 'laurea magistrale (dott. Economia)'],
  ])('takes the person out of «%s» and leaves the office', (text, expected) => {
    expect(removeItalianContactNames(text)).toBe(expected);
  });
});
