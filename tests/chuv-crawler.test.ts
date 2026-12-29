/**
 * CHUV (Hireserve feed + vacancy page).
 *
 * Issue 5253: a vacancy page that was not read used to be published as a stub
 * assembled from the feed classifications ("<title> — CHUV · Département: … ·
 * Catégorie: … · Lieu: … · Taux d'activité: …"). Only the source's body above
 * the 50-word floor is published; below it the job stays out of the run and
 * the standard pipeline keeps the stored source body under its miss grace.
 * Fixtures are minimised feed and page shapes (the Hireserve `job_description`
 * block the parser reads); no `data/**` is read.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractChuvDetailDescription, fetchAllChuvJobs, FEED_URL, stripStoredChuvContacts } from '../scripts/lib/chuv-job-parser.mjs';

const SOURCE_WORDS = ('Le Service de médecine interne du CHUV recherche un-e infirmier-ère diplômé-e pour son unité de soins aigus. '
  + 'Vous assurez la prise en soins globale des patient-e-s hospitalisé-e-s, collaborez étroitement avec l équipe médicale et '
  + 'interprofessionnelle, participez à la formation des étudiant-e-s et contribuez aux projets qualité du service. Vous êtes titulaire '
  + 'd un diplôme d infirmier-ère reconnu en Suisse et justifiez d une expérience en médecine aiguë.').split(' ');
const text = (n: number) => SOURCE_WORDS.slice(0, n).join(' ');
const page = (body: string) => `<html><body><div class="job_description"><h1>Infirmier-ère en médecine interne</h1><p>${body}</p></div></body></html>`;

const FEED = {
  jobs: [{
    id: 101,
    title: 'Infirmier-ère en médecine interne',
    status: 'Open',
    display_in_list: 'Y',
    weblink: 'https://recrutement.chuv.ch/vacancy/101',
    locations: [{ city: 'Lausanne' }],
    classifications: {},
  }],
};

function stubChuv(page: string | null, feed = FEED) {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input);
    if (url === FEED_URL) return new Response(JSON.stringify(feed), { status: 200 });
    return page === null ? new Response('', { status: 503 }) : new Response(page, { status: 200 });
  });
  return fetchAllChuvJobs();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('fetchAllChuvJobs — only a source body above the floor is published', () => {
  it('publishes the vacancy body under its own language', async () => {
    const [job] = await stubChuv(page(text(SOURCE_WORDS.length)));
    expect(job.sourceLang).toBe('fr');
    expect(job.description).toContain('unité de soins aigus');
  });

  it('does not publish a vacancy whose page could not be read, and invents no description', async () => {
    const jobs = await stubChuv(null);
    expect(jobs).toEqual([]);
    expect(JSON.stringify(jobs)).not.toMatch(/ — CHUV|Département:|Taux d'activité:/);
  });

  it('publishes a 50-word source body and not a 49-word one', async () => {
    expect(await stubChuv(page(text(49)))).toEqual([]);
    const [job] = await stubChuv(page(text(50)));
    expect(job.description.split(/\s+/)).toHaveLength(50);
  });

  it('keeps the Vaud locality, reported posting date, and written deadline', async () => {
    const datePosted = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const deadline = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const feed = {
      jobs: FEED.jobs.map((listing) => ({
        ...listing,
        publication: { internet: { publish_date: `${datePosted} 00:00:00` } },
      })),
    };
    const [job] = await stubChuv(page(`${text(SOURCE_WORDS.length)} Date limite de candidature : ${deadline}`), feed);

    expect(job.location).toBe('Lausanne');
    expect(job.canton).toBe('VD');
    expect(job.postalCode).toBe('1011');
    expect(job.datePosted).toBe(datePosted);
    expect(job.postingDateSource).toBe('reported');
    expect(job.description).toContain(`Date limite de candidature : ${deadline}`);
    expect(job.validThrough).toBeUndefined();
  });

  it('removes personal contact details and keeps generic application instructions', async () => {
    const html = `<html><body><div class="job_description"><h1>Infirmier-ère en médecine interne</h1>
      <p>${text(SOURCE_WORDS.length)}</p>
      <h2>Contact et envoi de candidature</h2>
      <p>Pour postuler, utilisez le bouton de candidature en ligne.</p>
      <p>La procédure comment postuler en ligne explique les étapes.</p>
      <p>Personne de contact : Exemple Fictif</p>
      <p>Téléphone : +41 00 000 00 00</p><p>Courriel : contact@example.invalid</p>
      <p>Pour une difficulté technique, contactez l'Unité recrutement à recrutement@example.invalid.</p>
    </div></body></html>`;
    const [job] = await stubChuv(html);

    expect(job.description).toContain('unité de soins aigus');
    expect(job.description).toContain('Contact et envoi de candidature');
    expect(job.description).toContain('comment postuler en ligne');
    expect(job.description).toContain('recrutement@example.invalid');
    expect(job.description).not.toMatch(/Exemple Fictif|\+41|contact@example\.invalid/i);
  });

  it('removes contact lines even when the source has no contact heading', () => {
    const description = extractChuvDetailDescription(`<div class="job_description">
      <p>${text(SOURCE_WORDS.length)}</p>
      <p>Pour tout renseignement, contacter Exemple Fictif, téléphone : +41 00 000 00 00.</p>
    </div>`);

    expect(description).toContain('unité de soins aigus');
    expect(description).not.toMatch(/Exemple Fictif|\+41/i);
  });

  it('removes the named contacts of the closing block and keeps the recruitment unit', () => {
    const description = extractChuvDetailDescription(`<div class="job_description">
      <p>${text(SOURCE_WORDS.length)}</p>
      <h9 class="item9">Contact et envoi de candidature</h9>
      <p class="item9"><p><span>Contact pour informations sur la fonction</span>&nbsp;: Prof. A. Esempio, chef de service, au 000 000 00 00 ou Mme Prova Finta, ICS, au 000 000 00 00. Une journée d’immersion est prévue.</p>
      <p>Contact pour informations sur le pré-stage : Finta Prova, infirmière responsable, tél. : 000 000 00 00.</p>
      <p>Renseignements sur la procédure : Prova Esempio, assistante de direction, au +41 00 000 00 00</p>
      <p>Contact pour informations sur la fonction : Mme Esempio Finta, ICUS</p>
      <p>Finta Esempio, Ergothérapeute cheffe de service, au 000 000 00 00</p>
      <p>De plus amples informations peuvent être obtenues auprès de la Dre Prova Finta ( prova.finta@example.invalid ), Responsable.</p>
      <p>Contact person in case of questions about this role : Finta Esempio, finta.esempio@example.invalid</p>
      <p>Si pour des raisons techniques vous ne pouvez pas postuler en ligne, contactez notre Unité recrutement, soit par mail à e.recrutement@example.invalid , soit par téléphone au 000 000 11 11.</p>
    </div>`);

    expect(description).not.toMatch(/Esempio|Prova|Finta|000 00 00/);
    expect(description).toContain('Contact et envoi de candidature Une journée d’immersion est prévue.');
    expect(description).toContain('e.recrutement@example.invalid , soit par téléphone au 000 000 11 11.');
  });

  it('cleans stored vacancies in every language', () => {
    const body = text(SOURCE_WORDS.length);
    const contact = 'Contact et envoi de candidature Contact pour informations sur la fonction : M. Esempio Finto, ICS, au 000 000 00 00 Dans la mesure où toutes nos candidatures sont traitées en ligne, postulez par internet.';
    const clean = `${body} Contact et envoi de candidature Dans la mesure où toutes nos candidatures sont traitées en ligne, postulez par internet.`;
    const dirty = `${body} ${contact}`;
    const [copied, untouched] = stripStoredChuvContacts([
      { sourceLang: 'fr', description: dirty, descriptionByLocale: { fr: dirty, it: dirty, de: 'Übersetzung mit M. Esempio Finto, 000 000 00 00.' } },
      { sourceLang: 'fr', description: clean, descriptionByLocale: { fr: clean, it: 'Traduzione pulita.' } },
    ]);

    // The German text was made from the names: it is translated again.
    expect(copied).toEqual({ sourceLang: 'fr', description: clean, descriptionByLocale: { fr: clean, it: clean } });
    expect(untouched.descriptionByLocale).toEqual({ fr: clean, it: 'Traduzione pulita.' });
  });

  it('cleans the stored vacancies on every run', () => {
    const runner = readFileSync(resolve(__dirname, '../scripts/update-chuv-jobs.mjs'), 'utf8');
    expect(runner).toContain('prepareExistingJobs: stripStoredChuvContacts');
  });

  it.each([403, 429])('stops on HTTP %s from a vacancy detail', async (status) => {
    let detailRequests = 0;
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input) === FEED_URL) return new Response(JSON.stringify(FEED), { status: 200 });
      detailRequests += 1;
      return new Response('', { status });
    });

    await expect(fetchAllChuvJobs()).rejects.toMatchObject({ code: 'CHUV_ACCESS_BLOCKED' });
    expect(detailRequests).toBe(1);
  });

  it('stops on an anti-robot challenge page', async () => {
    let detailRequests = 0;
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input) === FEED_URL) return new Response(JSON.stringify(FEED), { status: 200 });
      detailRequests += 1;
      return new Response('<html><title>Just a moment</title><div id="challenge-platform"></div></html>', { status: 200 });
    });

    await expect(fetchAllChuvJobs()).rejects.toMatchObject({ code: 'CHUV_ACCESS_BLOCKED' });
    expect(detailRequests).toBe(1);
  });

  it('spaces detail requests by at least one second', async () => {
    const jobs = [FEED.jobs[0], { ...FEED.jobs[0], id: 102, weblink: 'https://recrutement.chuv.ch/vacancy/102' }];
    const detailStarts: number[] = [];
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input) === FEED_URL) return new Response(JSON.stringify({ jobs }), { status: 200 });
      detailStarts.push(Date.now());
      return new Response(page(text(SOURCE_WORDS.length)), { status: 200 });
    });

    const pending = fetchAllChuvJobs();
    await vi.runAllTimersAsync();
    await pending;

    expect(detailStarts).toHaveLength(2);
    expect(detailStarts[1] - detailStarts[0]).toBeGreaterThanOrEqual(1000);
  });
});
