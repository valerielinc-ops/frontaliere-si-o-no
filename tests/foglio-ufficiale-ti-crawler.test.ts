// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  fetchAllFoglioUfficialeTiJobs,
  isFoglioUfficialeTiJob,
  parseFoglioUfficialeTiPublication,
  validateFoglioUfficialeTiSnapshot,
  FOGLIO_UFFICIALE_TI_KEY,
} from '../scripts/lib/foglio-ufficiale-ti-job-parser.mjs';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const roots: string[] = [];

function notice(overrides: {
  id?: string;
  publicationDate?: string;
  deadline?: string;
  body?: string;
  title?: string;
  jobInformation?: string;
  registrationOffice?: string;
  rubric?: string;
  subRubric?: string;
} = {}) {
  const body = overrides.body ?? [
    'Il Dipartimento della formazione e dell’apprendimento indice un concorso per un posto nel servizio pubblico ticinese.',
    'La persona scelta svolgerà attività amministrative e di supporto, collaborando con gli uffici e con il personale delle sedi cantonali.',
    'Sono richieste capacità organizzative, precisione nella gestione delle pratiche, conoscenza degli strumenti informatici e disponibilità a lavorare in gruppo.',
    'La candidatura deve includere i documenti richiesti e rispettare le condizioni indicate nell’avviso ufficiale pubblicato nel Foglio ufficiale.',
    'Per informazioni operative consultare il documento firmato, che contiene i requisiti e le modalità di presentazione della candidatura.',
    'Contatto: Sig.ra Anna Rossi, +41 91 555 01 02, anna.rossi@example.invalid.',
  ].join('\n');
  return {
    meta: {
      id: overrides.id ?? 'test-publication-1',
      publicationDate: overrides.publicationDate ?? '2026-12-20T08:00:00.000+01:00',
      expirationDate: '2026-12-28T23:59:59.000+01:00',
      publicationState: 'PUBLISHED',
      rubric: overrides.rubric ?? 'AI-TI',
      subRubric: overrides.subRubric ?? 'AI-TI20',
      language: 'it',
      publicationNumber: '1/2026',
      registrationOffice: { displayName: 'Etichetta metadati non usata' },
      title: { it: overrides.title ?? 'Assunzione di personale', en: 'Personnel recruitment' },
    },
    content: {
      deadlineApplicationDocuments: overrides.deadline ?? '31.01.2027',
      deliveryOfApplication: { selectType: 'EMAIL' },
      jobPercentage: '80–100%',
      jobAdvertisement: body,
      jobInformation: overrides.jobInformation ?? 'Operatore tecnico comunale',
      registrationOffice: overrides.registrationOffice ?? 'Sig.ra Anna Rossi\nVia della Prova 1\n6500 Bellinzona',
      informationMunicipality: { town: 'Bellinzona', swissZipCode: '6500' },
      url: 'https://www.ti.ch/concorsi/candidatura',
    },
  };
}

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foglio-ufficiale-ti-test-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data', 'jobs', 'by-crawler'), { recursive: true });
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('Foglio ufficiale AI-TI20 parser', () => {
  it.each(['writing', 'electronically', 'electronicallyAndWriting'])(
    'retains the official %s application delivery without inventing a URL',
    (mode) => {
      const publication = notice();
      publication.content.deliveryOfApplication.selectType = mode;
      publication.content.url = '';
      const { job } = parseFoglioUfficialeTiPublication(publication, { now: NOW });
      expect(job?.officialNoticeApplicationDelivery).toBe(mode);
      expect(job?.applyUrl).toBeUndefined();
    },
  );

  it('adds the reviewed Minusio form only for the exact electronic notice and source deadline', () => {
    const publication = notice({
      id: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      deadline: '22.01.2027',
    });
    publication.content.deliveryOfApplication.selectType = 'electronically';
    publication.content.url = '';
    const { job } = parseFoglioUfficialeTiPublication(publication, { now: NOW });
    expect(job).toMatchObject({
      externalId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      validThrough: '2027-01-22',
      validThroughSource: 'source',
      applyUrl: 'https://concorsi.minusio.ch/index.php?MasterId=g1_10615&id_item=10615&lng=1&node=617&rif=0c8a3fb56e',
      officialApplicationEvidenceId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
    });
  });

  it('keeps a source-provided application URL ahead of the registered override', () => {
    const publication = notice({
      id: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      deadline: '22.01.2027',
    });
    publication.content.deliveryOfApplication.selectType = 'electronically';
    publication.content.url = 'https://applications.example.test/minusio-role';

    const { job } = parseFoglioUfficialeTiPublication(publication, { now: NOW });

    expect(job?.applyUrl).toBe('https://applications.example.test/minusio-role');
    expect(job).not.toHaveProperty('officialApplicationEvidenceId');
  });

  it('keeps the reviewed Lugano general portal separate from applyUrl', () => {
    const publication = notice({
      id: '62c70723-4780-4a22-b949-a178c7e714b9',
      deadline: '04.01.2027',
    });
    publication.content.deliveryOfApplication.selectType = 'electronically';
    publication.content.url = '';
    const { job } = parseFoglioUfficialeTiPublication(publication, { now: NOW });
    expect(job).toMatchObject({
      externalId: '62c70723-4780-4a22-b949-a178c7e714b9',
      validThrough: '2027-01-04',
      validThroughSource: 'source',
      officialNoticeApplicationDelivery: 'electronically',
    });
    expect(job).not.toHaveProperty('applyUrl');
  });

  it('does not attach the Minusio destination when the source deadline differs', () => {
    const publication = notice({
      id: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      deadline: '23.01.2027',
    });
    publication.content.deliveryOfApplication.selectType = 'electronically';
    publication.content.url = '';
    const { job } = parseFoglioUfficialeTiPublication(publication, { now: NOW });
    expect(job).not.toHaveProperty('applyUrl');
  });

  it('uses the application deadline, never the portal publication expiry, and keeps the signed PDF URL', () => {
    const parsed = parseFoglioUfficialeTiPublication(notice(), { now: NOW });

    expect(parsed.reason).toBe('');
    expect(parsed.job).toMatchObject({
      company: 'Dipartimento della formazione e dell’apprendimento',
      companyKey: FOGLIO_UFFICIALE_TI_KEY,
      title: 'Operatore tecnico comunale',
      location: '6500 Bellinzona',
      deadline: '2027-01-31',
      validThrough: '2027-01-31',
      validThroughSource: 'source',
      url: 'https://www.amtsblattportal.ch/api/v1/publications/test-publication-1/pdf',
      applyUrl: 'https://www.ti.ch/concorsi/candidatura',
      pensumMin: 80,
      pensumMax: 100,
      contract: 'full-time',
    });
    expect(parsed.job?.description).toContain('PDF ufficiale firmato, che fa fede:');
    expect(parsed.job?.description).not.toContain('anna.rossi@example.invalid');
    expect(parsed.job?.description).not.toContain('+41 91 555 01 02');
    expect(parsed.job?.description).not.toContain('Anna Rossi');
    expect(parsed.job?.officialNoticeApplicationDelivery).toBeUndefined();
    expect(parsed.job?.officialApplicationEvidenceId).toBeUndefined();
    expect(isFoglioUfficialeTiJob(parsed.job)).toBe(true);
  });

  it('reads a deadline from notice text and bounds undated notices to 30 days', () => {
    const fromText = parseFoglioUfficialeTiPublication(notice({
      deadline: '',
      body: `${notice().content.jobAdvertisement}\nTermine del concorso: entro il 24 gennaio 2027.`,
    }), { now: NOW });
    expect(fromText.job?.deadline).toBe('2027-01-24');

    const fresh = parseFoglioUfficialeTiPublication(notice({
      deadline: '',
      publicationDate: '2026-12-15T08:00:00.000+01:00',
      body: notice().content.jobAdvertisement.replace('Contatto:', 'Informazioni:'),
    }), { now: NOW });
    expect(fresh.job).not.toHaveProperty('deadline');
    expect(parseFoglioUfficialeTiPublication(notice({
      deadline: '',
      publicationDate: '2026-11-27T08:00:00.000+01:00',
      body: notice().content.jobAdvertisement.replace('Contatto:', 'Informazioni:'),
    }), { now: NOW }).reason).toBe('no-deadline-over-30-days');
  });

  it('rejects an expired notice and one outside the exact personnel rubric', () => {
    expect(parseFoglioUfficialeTiPublication(notice({ deadline: '26.12.2026' }), { now: NOW }).reason)
      .toBe('expired-deadline');
    expect(parseFoglioUfficialeTiPublication(notice({
      deadline: '',
      body: `${notice().content.jobAdvertisement}\nTermine del concorso: 26 dicembre 2026.`,
    }), { now: NOW }).reason).toBe('expired-deadline');
    expect(parseFoglioUfficialeTiPublication(notice({ subRubric: 'AI-TI10' }), { now: NOW }).reason)
      .toBe('out-of-rubric');
  });

  it('uses the notice body when registrationOffice starts with a person and counts unclear employers', () => {
    const body = notice().content.jobAdvertisement;
    const parsed = parseFoglioUfficialeTiPublication(notice({
      registrationOffice: 'Giulia Riva\nUfficio personale',
      body,
    }), { now: NOW });
    expect(parsed.job?.company).toBe('Dipartimento della formazione e dell’apprendimento');

    expect(parseFoglioUfficialeTiPublication(notice({
      registrationOffice: 'Giulia Riva\nUfficio personale',
      body: body.replace('Il Dipartimento della formazione e dell’apprendimento indice', 'La persona responsabile comunica'),
    }), { now: NOW }).reason).toBe('unclear-employer');
  });

  it('reads the ISO timestamp the API sends as deadline', () => {
    expect(parseFoglioUfficialeTiPublication(notice({ deadline: '2027-01-15T00:00:00.000Z' }), { now: NOW }).job?.deadline)
      .toBe('2027-01-15');
    expect(parseFoglioUfficialeTiPublication(notice({ deadline: '2026-12-17T00:00:00.000Z' }), { now: NOW }).reason)
      .toBe('expired-deadline');
  });

  it.each([
    ['Annuncio di lavoro per l’assunzione di un/a Ergoterapista, 40-50%', 'Ergoterapista, 40-50%'],
    ['Annuncio di lavoro per Custode degli stabili comunali, 100%, Bellinzona', 'Custode degli stabili comunali, 100%'],
    ['Annuncio di lavoro per la nomina e l’incarico di docenti per l’anno scolastico 2027/2028', 'Nomina e incarico di docenti per l’anno scolastico 2027/2028'],
  ])('publishes the role of «%s»', (title, role) => {
    const { job } = parseFoglioUfficialeTiPublication(notice({ title, jobInformation: '' }), { now: NOW });
    expect(job?.title.replaceAll("'", '’')).toBe(role);
  });

  it('takes the role from the notice text when the title names none', () => {
    const { job } = parseFoglioUfficialeTiPublication(notice({
      title: 'Annuncio di lavoro per l’assunzione di personale',
      jobInformation: 'La Fondazione Prato Verde apre il concorso per l’assunzione di: Ergoterapista 50% per la sede di Bellinzona.',
    }), { now: NOW });
    expect(job?.title).toBe('Ergoterapista');
  });

  it('knows a foundation or an association from a person', () => {
    expect(parseFoglioUfficialeTiPublication(notice({
      registrationOffice: 'Fondazione Prato Verde\nVia della Prova 2\n6500 Bellinzona',
    }), { now: NOW }).job?.company).toBe('Fondazione Prato Verde');
  });

  it('leaves the cantonal openings to the reader of ti.ch/concorsi', () => {
    const publication = notice({
      body: 'Il bando completo, con i requisiti e le condizioni, è pubblicato sul sito www.ti.ch/concorsi.',
      jobInformation: 'Il bando completo è pubblicato sul sito www.ti.ch/concorsi.',
      registrationOffice: 'Repubblica e Cantone Ticino\nSezione delle risorse umane\n6500 Bellinzona',
    });
    expect(parseFoglioUfficialeTiPublication(publication, { now: NOW }).reason).toBe('listed-on-ti-ch-concorsi');
  });

  it('keeps a complete notice that also mentions ti.ch/concorsi', () => {
    const complete = 'Il Comune cerca una persona per la cura degli stabili, la manutenzione degli impianti e il servizio picchetto. '.repeat(4);
    const publication = notice({
      title: 'Annuncio di lavoro per Custode degli stabili comunali, 80%, Bellinzona',
      body: `${complete}Il modulo di candidatura si trova su https://www.ti.ch/concorsi.`,
      registrationOffice: 'Città di Bellinzona - Settore Risorse umane\nVia della Prova 1\n6500 Bellinzona',
    });
    const parsed = parseFoglioUfficialeTiPublication(publication, { now: NOW });
    expect(parsed.reason).not.toBe('listed-on-ti-ch-concorsi');
    expect(parsed.job?.description).toContain('manutenzione degli impianti');
  });
});

describe('Foglio ufficiale complete reader and duplicate gate', () => {
  it('reads every page of the public API and validates only a complete snapshot', async () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, 'data', 'jobs', 'by-crawler', 'mendrisio.json'), '[]');
    const records = [notice({ id: 'page-a', title: 'Operatore tecnico 1' }), notice({ id: 'page-b', title: 'Operatore tecnico 2' })];
    const requests: URL[] = [];
    const fetchImpl = async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      requests.push(url);
      const page = Number(url.searchParams.get('pageRequest.page'));
      const record = records[page];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          total: records.length,
          pageRequest: { page, size: 1 },
          content: record ? [record] : [],
        }),
      };
    };

    const result = await fetchAllFoglioUfficialeTiJobs({ root, now: NOW, fetchImpl, pageSize: 1 });
    expect(requests).toHaveLength(2);
    expect(requests[0].searchParams.get('tenant')).toBe('kabti');
    expect(requests[0].searchParams.get('subRubrics')).toBe('AI-TI20');
    expect(requests[0].searchParams.get('includeContent')).toBe('true');
    expect(result.jobs).toHaveLength(2);
    expect(result.stats.received).toBe(2);
    expect(validateFoglioUfficialeTiSnapshot(result.jobs)).toBe(true);
  });

  it('fails closed on an incomplete page and drops a matching open employer-role-deadline duplicate', async () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, 'data', 'jobs', 'by-crawler', 'mendrisio.json'), JSON.stringify([{
      company: 'Dipartimento della formazione e dell’apprendimento',
      companyKey: 'mendrisio',
      title: 'Operatore tecnico comunale',
      deadline: '2027-01-31',
      validThrough: '2027-01-31',
      validThroughSource: 'source',
      url: 'https://mendrisio.ch/offerte/123',
    }]));
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ total: 1, pageRequest: { page: 0, size: 100 }, content: [notice()] }),
    });
    const result = await fetchAllFoglioUfficialeTiJobs({ root, now: NOW, fetchImpl });
    expect(result.jobs).toHaveLength(0);
    expect(result.stats.duplicates).toBe(1);
    expect(validateFoglioUfficialeTiSnapshot(result.jobs)).toBe(true);

    const incompleteFetch = async (input: URL | RequestInfo) => {
      const page = Number(new URL(String(input)).searchParams.get('pageRequest.page'));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          total: 2,
          pageRequest: { page, size: 1 },
          content: page === 0 ? [notice()] : [],
        }),
      };
    };
    await expect(fetchAllFoglioUfficialeTiJobs({ root, now: NOW, fetchImpl: incompleteFetch, pageSize: 1 }))
      .rejects.toThrow('0 of 1 expected records');
  });

  it.each([
    ['the employer’s own page words title and office its own way', { company: 'Città di Bellinzona', title: 'Custode stabili comunali (pensum 80%)', validThrough: '2027-01-31', validThroughSource: 'source' }, 1],
    ['the ad names the town and the notice does too', { company: 'Istituto Prato Verde', location: 'Bellinzona', title: 'Custode degli stabili', validThrough: '2027-01-31', validThroughSource: 'source' }, 1],
    ['the ad of the same employer states no deadline', { company: 'Città di Bellinzona', title: 'Custode degli stabili comunali' }, 1],
    ['a shorter role that only shares its first word', { company: 'Città di Bellinzona', title: 'Custode', validThrough: '2027-01-31', validThroughSource: 'source' }, 0],
    ['a longer role that only shares its first word', { company: 'Città di Bellinzona', title: 'Custode responsabile piscina e campi sportivi', validThrough: '2027-01-31', validThroughSource: 'source' }, 0],
    ['the ad writes a variable workload into the title', { company: 'Città di Bellinzona', title: 'Custode degli stabili comunali (con percentuali lavorative variabili)', validThrough: '2027-01-31', validThroughSource: 'source' }, 1],
    ['another role of the same employer', { company: 'Città di Bellinzona', title: 'Bagnino/a', validThrough: '2027-01-31', validThroughSource: 'source' }, 0],
    ['the same role with another deadline', { company: 'Città di Bellinzona', title: 'Custode degli stabili comunali', validThrough: '2027-03-31', validThroughSource: 'source' }, 0],
    ['the same role of another employer without deadline', { company: 'Istituto Prato Verde', location: 'Bellinzona', title: 'Custode degli stabili comunali' }, 0],
  ])('compares openings by role, deadline and employer or town: %s', async (_label, ad, duplicates) => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, 'data', 'jobs', 'by-crawler', 'altri.json'), JSON.stringify([{
      companyKey: 'altri', canton: 'TI', url: 'https://example.test/offerte/1', ...ad,
    }]));
    const record = notice({
      title: 'Annuncio di lavoro per Custode degli stabili comunali, 80%, Bellinzona',
      registrationOffice: 'Città di Bellinzona - Settore Risorse umane\nVia della Prova 1\n6500 Bellinzona',
    });
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ total: 1, pageRequest: { page: 0, size: 100 }, content: [record] }),
    });
    const result = await fetchAllFoglioUfficialeTiJobs({ root, now: NOW, fetchImpl });
    expect(result.stats.duplicates).toBe(duplicates);
    expect(result.jobs).toHaveLength(1 - duplicates);
  });

  it.each([
    ['every role has its own ad', ['Stagista settimane pratiche', 'Apprendista giardiniere', 'Apprendisti impiegati di commercio'], 1],
    ['one role has no ad', ['Stagista settimane pratiche', 'Apprendista giardiniere'], 0],
  ])('compares a notice for several roles with the single ads of the employer: %s', async (_label, titles, duplicates) => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, 'data', 'jobs', 'by-crawler', 'altri.json'), JSON.stringify(titles.map((title, index) => ({
      companyKey: 'altri', canton: 'TI', url: `https://example.test/offerte/${index}`, company: 'Città di Bellinzona', title,
      validThrough: '2027-01-31', validThroughSource: 'source',
    }))));
    const record = notice({
      title: 'Annuncio di lavoro per 2 apprendisti impiegati di commercio, 1 giardiniere, 1 stagista settimane pratiche, Bellinzona',
      registrationOffice: 'Città di Bellinzona - Settore Risorse umane\nVia della Prova 1\n6500 Bellinzona',
    });
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ total: 1, pageRequest: { page: 0, size: 100 }, content: [record] }),
    });
    const result = await fetchAllFoglioUfficialeTiJobs({ root, now: NOW, fetchImpl });
    expect(result.stats.duplicates).toBe(duplicates);
  });

  it.each([
    ['one ad with the same role and deadline', ['Custode degli stabili comunali']],
    ['one ad for each of its roles', ['Custode stabili', 'Comunali']],
    ['one ad in the town the notice names', ['Custode degli stabili comunali'], 'Bellinzona'],
  ])('does not take two openings without an employer for the same one: %s', async (_label, titles, location = '') => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, 'data', 'jobs', 'by-crawler', 'altri.json'), JSON.stringify(titles.map((title, index) => ({
      companyKey: 'altri', canton: 'TI', url: `https://example.test/offerte/${index}`, company: '', title, location,
      validThrough: '2027-01-31', validThroughSource: 'source',
    }))));
    const record = notice({ title: 'Annuncio di lavoro per Custode degli stabili comunali, 80%, Bellinzona', registrationOffice: '' });
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ total: 1, pageRequest: { page: 0, size: 100 }, content: [record] }),
    });
    const result = await fetchAllFoglioUfficialeTiJobs({ root, now: NOW, fetchImpl });
    expect(result.stats.duplicates).toBe(0);
  });

  it('does not dedupe two open notices when the source states no deadline', async () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, 'data', 'jobs', 'by-crawler', 'mendrisio.json'), JSON.stringify([{
      company: 'Dipartimento della formazione e dell’apprendimento',
      companyKey: 'mendrisio',
      title: 'Operatore tecnico comunale',
      url: 'https://mendrisio.ch/offerte/456',
    }]));
    const noDeadline = notice({ deadline: '', body: notice().content.jobAdvertisement.replace('Contatto:', 'Informazioni:') });
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ total: 1, pageRequest: { page: 0, size: 100 }, content: [noDeadline] }),
    });

    const result = await fetchAllFoglioUfficialeTiJobs({ root, now: NOW, fetchImpl });
    expect(result.jobs).toHaveLength(1);
    expect(result.stats.duplicates).toBe(0);
  });
});
