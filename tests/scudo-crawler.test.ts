import { describe, expect, it } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import {
  fetchAllScudoJobs,
  isScudoTrustedDomain,
  parseScudoContest,
  parseScudoRole,
  SCUDO_CONTEST_URL,
} from '../scripts/lib/scudo-job-parser.mjs';

const YEAR = new Date().getUTCFullYear();
const inside = (body: string) => `<html><body><main><div class="post-content">${body}</div></main></body></html>`;

function contest(year = YEAR, roles = ['Infermieri con attestato CRS', 'Infermieri con specializzazioni DAS e MAS: Cure Palliative,', 'Operatori sociosanitari OSS con attestato svizzero']) {
  return inside(`<h1>Lavora con noi</h1><h2>Concorso generale assunzione collaboratori – ${year}</h2>
    <p>È aperto il concorso annuale per l’assunzione dei seguenti collaboratori:</p>
    <ul>${roles.map((role) => `<li><p>${role}</p></li>`).join('')}</ul>
    <h2>Condizioni generali</h2><ul><li>Grado d’occupazione minimo richiesto per tutti i profili: 50%</li></ul>
    <p>Il concorso è aperto ai cittadini:</p><ul><li>Svizzeri</li><li>Con permesso “C” domicilio</li></ul>
    <h2>Invio candidature</h2><p>Le offerte in busta chiusa vanno inoltrate alla Direzione del servizio.</p>
    <h2>Informazioni</h2><p>Numero di telefono 091 000 00 00, dalla Direttrice Nome Inventato.</p>`);
}

const rolePage = (title: string) => inside(`<h1>${title}</h1>
  <p>La figura assiste gli utenti a domicilio, collabora con i medici curanti e segnala le criticità al servizio.</p>
  <a href="/lavora-con-noi/">torna a Lavora con noi</a><h2>Lavora con noi</h2><p>Ricerchiamo operatori motivati.</p>
  <h2>Condizioni</h2><ul><li>Residenza – domicilio nel nostro Cantone</li></ul>
  <h2>Opportunità di carriera</h2><p>Clicca sul pulsante.</p>`);

const reader = (contestHtml: string) => async (url: string) => ({
  body: url === SCUDO_CONTEST_URL ? contestHtml : rolePage(`Figura ${url.split('/').filter(Boolean).at(-1)}`),
});

describe('SCuDo job parser', () => {
  it('publishes one vacancy per role of the current contest, with the shared conditions', async () => {
    const jobs = await fetchAllScudoJobs({ read: reader(contest()) } as never);
    expect(jobs.map((job: { url: string }) => job.url)).toEqual([
      'https://www.scudo.ch/lavora-con-noi/infermieri-formazione-base-sssci-o-supsi/',
      'https://www.scudo.ch/lavora-con-noi/infermieri-e-infermiere-con-specializzazioni-das-e-mas/',
      'https://www.scudo.ch/lavora-con-noi/operatori-socio-sanitari-oss/',
    ]);
    expect(new Set(jobs.map((job: { slug: string }) => job.slug)).size).toBe(3);
    expect(jobs[0]).toMatchObject({
      companyKey: 'scudo', sourceLang: 'it', location: 'Viganello', postalCode: '6962', canton: 'TI',
      streetAddress: 'Via Crocetta 10', applyUrl: SCUDO_CONTEST_URL,
    });
    expect(jobs.every((job: { url: string }) => isScudoTrustedDomain(job.url))).toBe(true);
    const text = jobs[0].description;
    expect(text).toContain('• Residenza – domicilio nel nostro Cantone');
    expect(text).toContain('Il concorso è aperto ai cittadini:\n• Svizzeri\n• Con permesso “C” domicilio');
    expect(text).toContain('Le offerte in busta chiusa');
    expect(text).not.toMatch(/Nome Inventato|091 000|Clicca|Ricerchiamo operatori/);
  });

  it('does not read the minimum workload of all roles as the workload of one', async () => {
    const [job] = await fetchAllScudoJobs({ read: reader(contest()) } as never);
    expect(job.employmentType).toBe('OTHER');
    expect(job.pensumMin).toBeUndefined();
  });

  it('reads the contest of a past year as an empty board', async () => {
    const jobs = await fetchAllScudoJobs({ read: reader(contest(YEAR - 1)) } as never);
    expect(jobs).toHaveLength(0);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
  });

  it('counts the year in Swiss time', () => {
    expect(parseScudoContest(contest(2026), new Date('2026-12-31T22:59:00Z')).open).toBe(true);
    expect(parseScudoContest(contest(2026), new Date('2026-12-31T23:01:00Z')).open).toBe(false);
  });

  it('fails on a page it does not recognize instead of emptying the board', () => {
    expect(() => parseScudoContest(inside('<h1>Lavora con noi</h1>'))).toThrow(/yearly contest heading/);
    expect(() => parseScudoContest(contest(YEAR, []))).toThrow(/no readable role/);
    expect(() => parseScudoContest(contest(YEAR, ['Giardinieri diplomati']))).toThrow(/unknown role/);
    expect(() => parseScudoContest('<main>Checking your browser</main>')).toThrow(/anti-robot/);
    const open = parseScudoContest(contest());
    expect(() => parseScudoRole(inside('<h1>Figura</h1><p>Testo.</p>'), open.roles[0], open)).toThrow(/no readable description/);
  });
});
