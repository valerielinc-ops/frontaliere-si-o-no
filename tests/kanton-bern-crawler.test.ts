// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { fetchAllKantonBernJobs, kantonBernListingUrl } from '../scripts/lib/kanton-bern-job-parser.mjs';
import { buildPublicVacancy, collectPublicVacancies, removeContactPersons, resolvePublicWorkplace, statedPensum } from '../scripts/lib/public-employer-source.mjs';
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
    ])).toBe(`${SAMPLE_BODY}\nMehr erfahren? Schule Musterfeld`);
    // A sentence that follows a bare web address is not part of the contact.
    expect(clean([SAMPLE_BODY, 'Telefon 052 267 00 00 oder www.example.ch/stellen Ein Motivationsschreiben ist nicht nötig.']))
      .toBe(`${SAMPLE_BODY}\nwww.example.ch/stellen Ein Motivationsschreiben ist nicht nötig.`);
    // «(Telefon, Schalter)» is job text, even in an ad that also has a number.
    const desk = '• Sie beraten die Kundschaft (Telefon, Schalter, E-Mail).';
    expect(clean([SAMPLE_BODY, desk, 'Tel. 031 633 00 00'])).toBe(`${SAMPLE_BODY}\n${desk}`);
  });

  it('takes out the contact detail and keeps what the sentence says about the job', () => {
    expect(removeContactPersons('Pensum 60–80 %, Eintritt 01.08.2027, Tel. 031 000 00 00'))
      .toBe('Pensum 60–80 %, Eintritt 01.08.2027');
    expect(removeContactPersons('Pensum 80–100 %, Auskunft: Tel. 031 000 00 00')).toBe('Pensum 80–100 %');
    expect(removeContactPersons('Max Muster\nWir freuen uns auf Ihre Bewerbung.\n031 000 00 00'))
      .toBe('Wir freuen uns auf Ihre Bewerbung.');
    expect(removeContactPersons('Arbeitsort Stans (Telefon: 2 Tage Homeoffice)'))
      .toBe('Arbeitsort Stans (Telefon: 2 Tage Homeoffice)');
    expect(removeContactPersons('Arbeitsort Stans (Telefon: 2 Tage Homeoffice)\nTel. 031 000 00 00'))
      .toBe('Arbeitsort Stans (Telefon: 2 Tage Homeoffice)');
    expect(removeContactPersons('Bewerbungen bis 31. Januar 2027 an stellen.bern@example.ch.'))
      .toBe('Bewerbungen bis 31. Januar 2027 an stellen.bern@example.ch.');
    expect(removeContactPersons('Bewerbung bis 31.01.2027 an erika.beispiel@example.ch oder 031 000 00 00.'))
      .toBe('Bewerbung bis 31.01.2027.');
  });

  it('knows a signature with a role, and a date of availability from a date of the job', () => {
    for (const signature of ['Anna Keller, Stv. Leitung', 'Anna Keller - Koordinationsstelle Muster', 'Frau A. Keller']) {
      const request = signature.startsWith('Frau') ? `Auskünfte erteilt Ihnen gerne ${signature}.` : signature;
      expect(removeContactPersons(`${SAMPLE_BODY}\n${request}\nTel. 031 000 00 00`)).toBe(SAMPLE_BODY);
    }
    expect(removeContactPersons(`${SAMPLE_BODY}\nIhre Fragen beantwortet Ihnen ab 4. Januar 2027 gerne Max Muster, Leiter Musterdienste. Telefon 052 267 00 00 Mehr erfahren?`))
      .toBe(`${SAMPLE_BODY}\nMehr erfahren?`);
    expect(removeContactPersons(`${SAMPLE_BODY}\nAuskünfte erteilt Ihnen gerne Max Muster, des. Chef Musterabteilung. Tel. 031 000 00 00`)).toBe(SAMPLE_BODY);
    expect(removeContactPersons(`${SAMPLE_BODY}\n• bis zum 24.12.2026 Max Muster, Bereichsleiter Vollzug, Tel. 031 000 00 00; und\n• ab dem 28.12.2026 Anna Keller, designierte Leiterin Musterabteilung, 031 000 00 00`)).toBe(SAMPLE_BODY);
    expect(removeContactPersons(`${SAMPLE_BODY}\nPour plus d'informations, vous pouvez vous adresser à Jean Exemple, inspecteur, par téléphone au 031 000 00 00.`)).toBe(SAMPLE_BODY);
    expect(removeContactPersons('Arbeitsort Stans, Tel. 031 000 00 00')).toBe('Arbeitsort Stans');
    expect(removeContactPersons('Arbeitsort Stans\n031 000 00 00')).toBe('Arbeitsort Stans');
    expect(removeContactPersons('Stellenantritt per 1. März 2027, Auskunft: Tel. 031 000 00 00'))
      .toBe('Stellenantritt per 1. März 2027');
  });

  it('takes out a labelled contact person also when the number is on the next line, or absent', () => {
    for (const named of ['Ansprechperson: Max Muster', 'Ihr Ansprechpartner: Max Muster', 'Ihre Ansprechpartnerin Anna Keller', 'Auskunft: Frau Anna Keller, Leiterin Musteramt']) {
      expect(removeContactPersons(`${SAMPLE_BODY}\n${named}\nTel. 031 000 00 00`)).toBe(SAMPLE_BODY);
      expect(removeContactPersons(`${SAMPLE_BODY}\n${named}`)).toBe(SAMPLE_BODY);
    }
    // A duty that uses the same word names nobody.
    const duty = 'Du bist Ansprechperson für Kinder und Eltern.';
    expect(removeContactPersons(duty)).toBe(duty);
  });

  it('takes out two contact persons, or one named by the sentence, without a number', () => {
    for (const named of [
      'Ansprechpersonen: Max Muster und Erika Beispiel stehen Ihnen gerne zur Verfügung.',
      'Auskünfte erteilt Ihnen Max Muster.',
      'Ihre Fragen beantwortet Ihnen gerne Erika Beispiel, Leiterin Musterdienste.',
    ]) {
      expect(removeContactPersons(`${SAMPLE_BODY}\n${named} Telearbeit ist möglich.`)).toBe(`${SAMPLE_BODY}\nTelearbeit ist möglich.`);
    }
    // An office that answers is not a person.
    const office = 'Für Auskünfte steht Ihnen unser Personaldienst gerne zur Verfügung.';
    expect(removeContactPersons(office)).toBe(office);
  });

  it('keeps a duty that speaks of questions or contacts beside a number', () => {
    expect(removeContactPersons('Sie beantworten Fragen zu Verkehrsthemen, Tel. 031 000 00 00.')).toBe('Sie beantworten Fragen zu Verkehrsthemen.');
    expect(removeContactPersons('Du bist Ansprechperson für Kinder und Eltern, Tel. 031 000 00 00.')).toBe('Du bist Ansprechperson für Kinder und Eltern.');
    expect(removeContactPersons('Du bist Ansprechperson für Kinder und Eltern in der Stadt Bern.\n031 000 00 00'))
      .toBe('Du bist Ansprechperson für Kinder und Eltern in der Stadt Bern.');
    // The same opening with a name beside the number is a contact.
    for (const contact of [
      'Als Ansprechperson steht Ihnen Max Muster zur Verfügung, Tel. 031 000 00 00.',
      'Sie sind bei Fragen gerne für Sie da: Max Muster, Tel. 031 000 00 00.',
      'Sie beantworten Fragen gerne: Max Muster, Tel. 031 000 00 00.',
    ]) expect(removeContactPersons(`${SAMPLE_BODY}\n${contact}`)).toBe(SAMPLE_BODY);
  });

  it('keeps what another clause of the sentence says about the job', () => {
    expect(removeContactPersons('Sie unterstützen die Kundschaft bei Fragen zur Anmeldung, Auskunft erteilt Ihnen gerne Max Muster.'))
      .toBe('Sie unterstützen die Kundschaft bei Fragen zur Anmeldung.');
    expect(removeContactPersons('Die Stelle umfasst Kinderbetreuung und Fragen zu Lehrplänen; Auskunft erteilt Ihnen gerne Max Muster.'))
      .toBe('Die Stelle umfasst Kinderbetreuung und Fragen zu Lehrplänen.');
    expect(removeContactPersons(`${SAMPLE_BODY}\nFür Fragen zur Stelle, zum Team oder zum Pensum steht Ihnen Max Muster gerne zur Verfügung.`)).toBe(SAMPLE_BODY);
  });

  it('reads a long run of labels or spaces in linear time', () => {
    const started = performance.now();
    removeContactPersons('Tel. '.repeat(20_000));
    removeContactPersons(`Tel. 031 000 00 00${' '.repeat(100_000)}x`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('does not let one or two dead pages stop an employer with few vacancies', async () => {
    const entries = ['1', '2', '3', '4'].map((id) => ({ id, url: `https://jobs.example.ch/${id}` }));
    const run = (dead: string[], status = 404) => collectPublicVacancies(employer, entries, async (entry: { id: string; url: string }) => {
      if (dead.includes(entry.id)) throw Object.assign(new Error(`Source page unavailable (${status})`), { status });
      return buildPublicVacancy(employer, vacancy({ id: entry.id, url: entry.url }));
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await run(['2'])).map((job) => job.externalId)).toEqual(['1', '3', '4']);
    // Two the source removed neither; three of four, or two that cannot be read, say the source changed.
    expect((await run(['2', '3'])).map((job) => job.externalId)).toEqual(['1', '4']);
    await expect(run(['1', '2', '3'])).rejects.toThrow('3/4 vacancies could not be read');
    await expect(run(['1', '2', '3', '4'])).rejects.toThrow('could not be read');
    await expect(run(['2', '3'], 500)).rejects.toThrow('2/4 vacancies could not be read');
    warn.mockRestore();
  });

  it('skips a vacancy it cannot read, keeps the stored record and fails above the failure grace', async () => {
    const entries = Array.from({ length: 20 }, (_, i) => ({ id: String(i), url: `https://jobs.example.ch/${i}` }));
    const stored = [
      { ...buildPublicVacancy(employer, vacancy({ id: '0', url: entries[0].url }))!, crawledAt: '2026-12-01T00:00:00.000Z', crawlerMissStreak: 1 },
      { ...buildPublicVacancy(employer, vacancy({ id: '1', url: entries[1].url }))! },
    ];
    const run = (failing: Record<string, () => unknown>) => collectPublicVacancies(
      employer, entries,
      async (entry: { id: string; url: string }) => (failing[entry.id]
        ? failing[entry.id]()
        : buildPublicVacancy(employer, vacancy({ id: entry.id, url: entry.url }))),
      { existingJobs: stored },
    );
    const status = (code: number) => () => { throw Object.assign(new Error(`Source page unavailable (${code})`), { status: code }); };
    const empty = () => buildPublicVacancy(employer, vacancy({ description: 'Tel. 031 000 00 00' }));
    const warned: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((message: unknown) => { warned.push(String(message)); });

    // 0: read error on a published ad. 1: published ad whose page answers 404. 2: new ad left without text.
    const jobs = await run({ 0: status(503), 1: status(404), 2: empty });
    expect(jobs.map((job) => job.externalId)).toEqual(['0', '1', ...entries.slice(3).map((entry) => entry.id)]);
    expect(jobs[0].crawledAt > '2026-12-01T00:00:00.000Z').toBe(true);
    expect(jobs[0]).not.toHaveProperty('crawlerMissStreak');
    expect(jobs.detailDrop).toEqual({ candidates: 20, gone: 0, rejected: 1 });
    expect(warned.join('\n')).toMatch(/503.*stored record kept.*\/0$/m);
    expect(warned.join('\n')).toMatch(/404.*stored record kept.*\/1$/m);
    // A 404 on an ad never published is the only one counted as gone.
    expect((await run({ 5: status(404) })).map((job) => job.externalId)).not.toContain('5');
    expect((await run({ 5: status(404) })).detailDrop).toEqual({ candidates: 20, gone: 1, rejected: 0 });
    expect(warned.join('\n')).toContain('3/20 vacancies skipped');

    await expect(run({ 0: status(503), 3: status(503), 4: empty, 5: status(410) })).rejects.toThrow('4/20 vacancies could not be read (limit 15%)');
    // Only an outage keeps its own error, which the pipeline reads as transient.
    const offline = () => { throw new Error('fetch failed: https://jobs.example.ch'); };
    await expect(run({ 0: offline, 3: offline, 4: offline, 5: offline })).rejects.toThrow(/^fetch failed/);
    warn.mockRestore();
  });

  it('retires a stored ad once the list drops it, not while its page only answers 404', async () => {
    const entry = (id: string) => ({ id, url: `https://jobs.example.ch/${id}` });
    const stored = ['1', '2'].map((id) => buildPublicVacancy(employer, vacancy({ id, url: entry(id).url }))!);
    const run = (ids: string[]) => collectPublicVacancies(employer, ids.map(entry), async (listed: { id: string; url: string }) => {
      if (listed.id === '2') throw Object.assign(new Error('Source page unavailable (404)'), { status: 404 });
      return buildPublicVacancy(employer, vacancy({ id: listed.id, url: listed.url }));
    }, { existingJobs: stored });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect((await run(['1', '2'])).map((job) => job.externalId)).toEqual(['1', '2']);
    expect((await run(['1'])).map((job) => job.externalId)).toEqual(['1']);
    warn.mockRestore();
  });

  it('removes a personal address written without a separator and keeps office mailboxes', () => {
    for (const personal of ['mmuster@example.ch', 'MusterM@example.ch', 'beispiel@example.ch']) {
      const left = removeContactPersons(`${SAMPLE_BODY}\nAuskünfte: ${personal}`);
      expect(left, personal).toBe(SAMPLE_BODY);
    }
    const offices = [
      'info', 'personal', 'hr', 'jobs', 'bewerbungen', 'personaldienst', 'recruiting', 'recrutement', 'emploi', 'candidature',
      'sekretariat', 'bauamt', 'sozialdienste', 'stadtkanzlei', 'kantonspolizei', 'tribunalexemple', 'kesb', 'sid', 'ptps', 'example',
    ];
    for (const office of offices) {
      const text = `Bewerbung an ${office}@example.ch senden.`;
      expect(removeContactPersons(text), office).toBe(text);
    }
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
