// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllKantonBernJobs, kantonBernListingUrl } from '../scripts/lib/kanton-bern-job-parser.mjs';
import { buildPublicVacancy, collectPublicVacancies, resolvePublicWorkplace, statedPensum } from '../scripts/lib/public-employer-source.mjs';
import { jobPostingPage, pagesReader, place, SAMPLE_BODY } from './helpers/publicEmployerPages';

const ad = (slug: string) => `https://www.jobs.apps.be.ch/offene-stellen/${slug}/00000000-0000-0000-0000-${slug}`;
const tile = (url: string, title: string, organisation: string) => `<li><a class="job" href="${url}" title="${title}">
  <h5>${title}</h5><div class="job-meta"><div class="organisation"><span id="level1" class="inst-parent">${organisation}</span></div>
  <div class="location"><span>Bern</span></div></div></a></li>`;
const listing = (declared: number, ...tiles: string[]) => `<b>${declared}</b> Treffer<ul>${tiles.join('')}</ul>`;

describe('Kanton Bern', () => {
  it('reads every listing page, leaves the other employers out and keeps the ad’s place, workload and deadline', async () => {
    const jobs = await fetchAllKantonBernJobs({
      read: pagesReader({
        [kantonBernListingUrl(0)]: listing(4,
          tile(ad('a'), 'Sachbearbeiter/in Muster 60 - 80 %', 'Finanzdirektion'),
          tile(ad('b'), 'Dozent/in Muster 50 %', 'Berner Fachhochschule')),
        [kantonBernListingUrl(250)]: listing(4,
          tile('https://jobs.unibe.ch/offene-stellen/x/1', 'Assistenz Muster', 'Universität Bern'),
          tile(ad('c'), 'Stage Muster, 100 - 80 %', 'Direktion für Inneres und Justiz')),
        [ad('a')]: jobPostingPage({
          datePosted: '2026-12-01',
          validThrough: '2027-01-15',
          jobLocation: place({ addressLocality: 'Biel', addressRegion: 'Bern', postalCode: '2501', streetAddress: 'Musterstrasse 1' }),
        }),
        [ad('c')]: jobPostingPage({ datePosted: '2026-12-02' }),
      }),
    });

    expect(jobs.map((job) => job.url)).toEqual([ad('a'), ad('c')]);
    expect(jobs.discoveredCount).toBe(2);
    expect(jobs[0]).toMatchObject({
      company: 'Kanton Bern', companyKey: 'kanton-bern', location: 'Biel', canton: 'BE', postalCode: '2501',
      streetAddress: 'Musterstrasse 1', pensumMin: 60, pensumMax: 80, employmentType: 'PART_TIME',
      datePosted: '2026-12-01', validThrough: '2027-01-15', sector: 'Amministrazione Pubblica', sourceLang: 'de',
    });
    expect(jobs[1].location).toBe('Bern');
    expect(jobs[1]).not.toHaveProperty('validThrough');
    expect(jobs[1]).toMatchObject({ pensumMin: 80, pensumMax: 100 });
  });

  it('fails instead of returning a shorter board, so the stored jobs stay', async () => {
    const run = (page: string | number) => fetchAllKantonBernJobs({
      read: pagesReader({ [kantonBernListingUrl(0)]: page, [kantonBernListingUrl(250)]: listing(9) }),
    });
    await expect(run(503)).rejects.toThrow('503');
    await expect(run('<html>Wartung</html>')).rejects.toThrow('declared total');
    await expect(run(listing(9, tile(ad('a'), 'Muster', 'Finanzdirektion')))).rejects.toThrow('incomplete');
  });

  it('takes the canton the source states over a namesake municipality', () => {
    expect(resolvePublicWorkplace({ locality: 'Biel' }, { canton: 'BE' })).toMatchObject({ canton: 'BE' });
    expect(resolvePublicWorkplace({ locality: 'Le Landeron', addressRegion: 'Bern', postalCode: '2525' }, { canton: 'BE' })).toMatchObject({ canton: 'NE' });
    expect(resolvePublicWorkplace({ locality: 'Berne-Bümpliz' }, { canton: 'BE' })).toMatchObject({ locality: 'Berne', canton: 'BE' });
    expect(resolvePublicWorkplace({ locality: 'Biel VS' }, { canton: 'BE' })).toMatchObject({ canton: 'VS' });
    expect(resolvePublicWorkplace({ locality: 'Diverse Standorte' }, { canton: 'BE' })).toEqual({ kind: 'none' });
    expect(resolvePublicWorkplace({ locality: 'Konstanz', addressCountry: 'DE' }, { canton: 'BE' })).toEqual({ kind: 'foreign' });
    expect(resolvePublicWorkplace({ locality: 'Nirgendwo' }, { canton: 'BE' })).toEqual({ kind: 'unresolved' });
  });
});

describe('public employers: what every one of the six shares', () => {
  const employer = { key: 'kanton-muster', name: 'Kanton Muster', domain: 'example.ch', portal: 'jobs.example.ch', canton: 'BE', city: 'Bern', postalCode: '3011' };
  const vacancy = (over: Record<string, unknown> = {}) => ({
    id: '1', url: 'https://jobs.example.ch/1', title: 'Mustersachbearbeitung', description: SAMPLE_BODY, ...over,
  });

  it('lets the ad’s postcode decide the canton, and the name only without a known one', () => {
    const where = (locality: string, postalCode: string, canton = 'LU') => resolvePublicWorkplace({ locality, postalCode }, { canton });
    expect(where('Muri', '3074', 'AG')).toMatchObject({ kind: 'ad', locality: 'Muri', canton: 'BE' });
    expect(where('Muri', '5630', 'BE')).toMatchObject({ canton: 'AG' });
    expect(resolvePublicWorkplace({ locality: '3074 Muri' }, { canton: 'AG' })).toMatchObject({ canton: 'BE' });
    // The postcode's official locality carries the longer form of the name.
    expect(where('Stein', '8260')).toMatchObject({ canton: 'SH' });
    expect(where('Musterareal', '3011')).toMatchObject({ canton: 'BE' });
    expect(where('Muri', '9999', 'AG')).toMatchObject({ canton: 'AG' });
    // A postcode that contradicts the name stays unresolved.
    expect(where('Bern', '8400', 'BE')).toEqual({ kind: 'unresolved' });
  });

  it('reads a bracketed canton sign as a canton, never as a country', () => {
    expect(resolvePublicWorkplace({ locality: 'Oberdorf (SO)' }, { canton: 'NW' })).toMatchObject({ kind: 'ad', canton: 'SO' });
    expect(resolvePublicWorkplace({ locality: 'Muri (AG)' }, { canton: 'BE' })).toMatchObject({ kind: 'ad', canton: 'AG' });
  });

  it('reads «Biel» as BE unless the ad says otherwise', () => {
    expect(resolvePublicWorkplace({ locality: 'Biel' }, { canton: 'LU' })).toMatchObject({ canton: 'BE' });
    expect(resolvePublicWorkplace({ locality: 'Biel/Bienne' }, { canton: 'LU' })).toMatchObject({ canton: 'BE' });
    expect(resolvePublicWorkplace({ locality: 'Biel', addressRegion: 'VS' }, { canton: 'LU' })).toMatchObject({ canton: 'VS' });
  });

  it('prefers, among several places, the one in the employer’s canton and else the first', () => {
    expect(resolvePublicWorkplace({ locality: 'Zürich und Bern' }, { canton: 'BE' })).toMatchObject({ locality: 'Bern', canton: 'BE' });
    expect(resolvePublicWorkplace({ locality: 'Zürich und Bern' }, { canton: 'LU' })).toMatchObject({ locality: 'Zürich' });
    expect(buildPublicVacancy(employer, vacancy({ places: [{ addressLocality: 'Zürich' }, { addressLocality: 'Thun' }] })))
      .toMatchObject({ location: 'Thun', canton: 'BE' });
    // The portal's list only speaks when the ad's own data names no place.
    expect(buildPublicVacancy(employer, vacancy({ places: [{ addressLocality: 'Le Landeron', postalCode: '2525' }], listed: 'Bern' })))
      .toMatchObject({ location: 'Le Landeron', canton: 'NE' });
  });

  it('never reads part of a year or of a longer number as a workload', () => {
    expect(statedPensum('Eintritt 1. März 2027 à 80%')).toMatchObject({ pensum: '80%' });
    expect(statedPensum('Start 2027 bis 100 %')).toMatchObject({ pensum: '100%' });
    expect(statedPensum('Stellenantritt 01.04.2027 bis 80%')).toMatchObject({ pensum: '80%' });
    expect(statedPensum('Befristet 2026 - 2027, 50 %')).toMatchObject({ pensum: '50%' });
    expect(statedPensum('Pensum 60-80 %')).toMatchObject({ pensum: '60 - 80%' });
    expect(statedPensum('Umsatz 1250% seit 2027')).toEqual({});
  });

  it('declares no full-time contract when the source states no workload', () => {
    expect(buildPublicVacancy(employer, vacancy())).toMatchObject({ contract: 'other', employmentType: 'OTHER' });
    expect(buildPublicVacancy(employer, vacancy({ employmentType: 'FULL_TIME' }))).toMatchObject({ contract: 'other', employmentType: 'OTHER' });
    expect(buildPublicVacancy(employer, vacancy({ employmentType: 'PART_TIME' }))).toMatchObject({ contract: 'part-time', employmentType: 'PART_TIME' });
    expect(buildPublicVacancy(employer, vacancy({ workload: '100%' }))).toMatchObject({ contract: 'full-time', employmentType: 'FULL_TIME' });
    expect(buildPublicVacancy(employer, vacancy({ term: 'befristet' }))).toMatchObject({ contract: 'temporary' });
  });

  it('removes the contact person’s name, phone and e-mail and leaves the job text whole', () => {
    const job = [
      'Deine Aufgaben',
      '• Du führst 2 Teams mit 80 - 100 % Pensum ab 01.04.2027, Gehaltsklasse 18, Budget 1 200 000 Franken.',
      '• Flexible Arbeitsmodelle (Telearbeit möglich)',
      'Bewerbung bis 31.01.2027 über unser Portal.',
    ];
    const contacts = [
      'Nähere Auskünfte erteilt Ihnen gerne Erika Beispiel, Leiterin Musterdienste, Telefon 041 618 00 00.',
      'Herr Dr. Max Muster, Co-Leiter, freut sich auf deinen Anruf unter Telefon +41 52 635 00 00.',
      'Fragen beantwortet Ihnen Petra Probe, Tel. 052 267 00 00 oder petra.probe@example.ch.',
      'Kontakt: hans.beispiel@example.ch',
      'Vreni Vorlage',
      'HR Spezialistin Recruiting',
      '+41 52 632 00 00',
      'Für alle fachlichen Fragen:',
      'Lorenz Muster',
      'Standortleiter',
      '079 000 00 00',
      'Für Auskünfte steht dir Nina Muster zur Verfügung. Telefon 031 633 00 00.',
      'M. Jean Exemple vous renseigne au tél. +41 (0)31 633 00 00.',
    ];
    const { description, descriptionByLocale } = buildPublicVacancy(employer, vacancy({
      description: [...job.slice(0, 3), ...contacts, job[3]].join('\n'),
    }))!;

    expect(description).not.toMatch(/Beispiel,|Erika|Max|Petra|Probe|Vreni|Lorenz|Nina|Exemple|@|\b0\d{2} \d{3}|\+41/);
    for (const line of job) expect(description).toContain(line);
    expect(descriptionByLocale.de).toBe(description);
    // A block with blank lines and one-letter labels, between indented job lines.
    expect(buildPublicVacancy(employer, vacancy({
      description: [SAMPLE_BODY, '', 'Sandra König-Muster', '', 'HR-Beraterin', 'T +41 31 848 00 00', '', ' Das Departement stellt sich vor. '].join('\n'),
    }))!.description).toBe([SAMPLE_BODY, '', ' Das Departement stellt sich vor.'].join('\n'));
    // The same line can carry job text and a contact sentence: only the latter goes.
    expect(buildPublicVacancy(employer, vacancy({
      description: `${SAMPLE_BODY} Die Stelle beginnt am 1. März 2027. Auskünfte: Erika Beispiel, Tel. 041 618 00 00. Wir freuen uns.`,
    }))!.description).toBe(`${SAMPLE_BODY} Die Stelle beginnt am 1. März 2027. Wir freuen uns.`);
  });

  it('keeps a contact person together with an abbreviation, a unit line or a back-reference', () => {
    const clean = (lines: string[]) => buildPublicVacancy(employer, vacancy({ description: lines.join('\n') }))!.description;
    // «Stv.» does not end the sentence that carries the number.
    expect(clean([SAMPLE_BODY, 'Dein Kontakt bei Fragen: Erika Beispiel, Stv. Amtsleiterin, +41 31 635 00 00.'])).toBe(SAMPLE_BODY);
    // The number is in the sentence after the one naming the persons.
    expect(clean([SAMPLE_BODY, 'Für Auskünfte zur Stelle stehen Erika Beispiel, Leiterin Wohngruppe, sowie Max Muster, gerne zur Verfügung. Beide sind unter der Telefonnummer 031 636 00 00 erreichbar.'])).toBe(SAMPLE_BODY);
    // A signature line that opens with the address belongs to the sentence above it.
    expect(clean([
      SAMPLE_BODY,
      'Ihre Fragen beantwortet Ihnen gerne Erika Beispiel, Schulleiterin Primar',
      'erika.beispiel@example.ch Telefon 052 267 00 00 Mehr erfahren? Schule Musterfeld',
    ])).toBe(`${SAMPLE_BODY}\nSchule Musterfeld`);
    // A sentence that follows a bare web address is not part of the contact.
    expect(clean([SAMPLE_BODY, 'Telefon 052 267 00 00 oder www.example.ch/stellen Ein Motivationsschreiben ist nicht nötig.']))
      .toBe(`${SAMPLE_BODY}\nEin Motivationsschreiben ist nicht nötig.`);
    // «(Telefon, Schalter)» is job text, even in an ad that also has a number.
    const desk = '• Sie beraten die Kundschaft (Telefon, Schalter, E-Mail).';
    expect(clean([SAMPLE_BODY, desk, 'Tel. 031 633 00 00'])).toBe(`${SAMPLE_BODY}\n${desk}`);
  });

  it('gives each vacancy the same slug in whatever order the list comes', async () => {
    const read = async (ids: string[]) => (await collectPublicVacancies(
      employer, ids.map((id) => ({ id, url: `https://jobs.example.ch/${id}` })),
      async (entry: { id: string }) => buildPublicVacancy(employer, vacancy({ id: entry.id })),
    )).map((job) => [job.externalId, job.slug, job.slugByLocale.de, job.slugDisambiguator]);
    const forward = await read(['11', '22']);

    expect(await read(['22', '11'])).toEqual([...forward].reverse());
    expect(await read(['22'])).toEqual([forward[1]]);
    expect(forward[0][1]).toBe(forward[0][2]);
    expect(forward[0][1]).not.toBe(forward[1][1]);
    expect(forward[0][1].endsWith(`-${forward[0][3]}`)).toBe(true);
  });
});
