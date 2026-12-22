import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import { exclusionKey } from '../functions/src/applicationContactsCore.js';
import {
  CONTACTS_MAX_ATTEMPTS,
  claimContactsSearch,
  companyContactsFor,
  contactsRefFor,
  excludeContact,
  loadContactsView,
} from '../functions/src/applicationContactsStore.js';
import { researchContacts, verifyProposals } from '../functions/src/applicationContactsResearch.js';
import { requestCodexAgentJson, findContactsAfterSend, messageWriter, parseProposals, publicContactEvidence, resolveEmployerDomain, searchPeopleWithCodex, searchPrompt, waitForSubmitted } from '../scripts/assisted-application/lib/contacts.mjs';
import { runContactsSweep, sweepSubmittedContacts } from '../scripts/assisted-application/lib/contacts-sweep.mjs';
import { measureCoverage } from '../scripts/assisted-application/contacts-coverage.mjs';

// Invented company and people only.
const COMPANY = 'Officine Lago Verde SA';
const ORDER = { companyName: COMPANY, jobTitle: 'Tecnica di laboratorio', location: 'Lugano', locale: 'it', applicantName: 'Sara Finta' };
const PAGES: Record<string, string> = {
  'https://example.ch/team': 'Officine Lago Verde SA. Team. Marta Bellavista, Direttrice di produzione presso Officine Lago Verde SA. Luca Ferraris, Responsabile risorse umane presso Officine Lago Verde SA. Paola Nera, HR Manager presso Officine Lago Verde SA. Dino Grigi, Capo reparto stampaggio presso Officine Lago Verde SA.',
  'https://example.ch/stampa': 'Comunicato di Officine Lago Verde SA: Elio Azzurri, Direttore tecnico presso Officine Lago Verde SA, commenta i risultati.',
  'https://example.ch/altro': 'Una pagina che parla di altro e non nomina nessuno.',
};
const readPage = async (url: string) => PAGES[url] ? { text: PAGES[url], publishedOn: new Date().toISOString().slice(0, 10) } : null;
const proposal = (name: string, role: string, sourceUrl = 'https://example.ch/team') => ({ name, role, sourceUrl, sourceTitle: 'Team' });

/** A Firestore with just the paths the contacts code touches, in memory. */
function memoryDb() {
  const store = new Map<string, any>();
  const refFor = (path: string) => ({
    path,
    id: path.split('/').pop(),
    async get() { return { exists: store.has(path), data: () => store.get(path) }; },
    async set(data: any, options?: { merge?: boolean }) { store.set(path, options?.merge ? { ...(store.get(path) || {}), ...data } : data); },
    collection: (name: string) => ({ doc: (id: string) => refFor(`${path}/${name}/${id}`) }),
  });
  return {
    store,
    collection: (name: string) => ({ doc: (id: string) => refFor(`${name}/${id}`) }),
    async runTransaction(callback: (transaction: any) => Promise<any>) {
      return callback({ get: (ref: any) => ref.get(), set: (ref: any, data: any, options: any) => ref.set(data, options) });
    },
  };
}

describe('verifying what the model proposed', () => {
  it('discards a source that does not name the person, and one that cannot be opened', async () => {
    const { verified, rejected } = await verifyProposals([
      proposal('Marta Bellavista', 'Direttrice di produzione'),
      proposal('Giulia Montanari', 'Direttrice di produzione'),
      proposal('Elio Azzurri', 'Direttore tecnico', 'https://example.ch/mancante'),
      proposal('Elio Azzurri', 'Direttore tecnico', 'http://example.ch/stampa'),
      proposal('Elio Azzurri', 'Direttore tecnico', 'https://www.linkedin.com/in/elio'),
    ], { company: COMPANY, readPage });
    expect(verified.map((item) => item.name)).toEqual(['Marta Bellavista']);
    expect(rejected).toEqual({ name_not_on_page: 1, page_unreadable: 1, source_unusable: 2 });
  });

  it('requires external publication dates within 18 calendar months and trusts the final host', async () => {
    const now = new Date();
    const nowMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15);
    const dateAt = (months: number, day: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, day)).toISOString().slice(0, 10);
    const ownUrl = 'https://www.officine-lago-verde.ch/team/';
    const check = (date: string | null, finalUrl = 'https://news.example.ch/story/') => verifyProposals(
      [proposal('Marta Bellavista', 'Direttrice di produzione', ownUrl)],
      { company: COMPANY, employerDomain: 'officine-lago-verde.ch', nowMs,
        readPage: async () => publicContactEvidence({
          html: `<p>${PAGES['https://example.ch/team']}</p>${date ? `<meta content="${date}" property="article:published_time">` : ''}`,
          finalUrl,
        }),
      },
    );
    expect((await check(dateAt(18, 15))).verified).toHaveLength(1);
    expect((await check(dateAt(18, 14))).rejected).toEqual({ source_date_unverified: 1 });
    expect((await check(dateAt(0, 16))).rejected).toEqual({ source_date_unverified: 1 });
    expect((await check(null)).rejected).toEqual({ source_date_unverified: 1 });
    expect((await check(null, ownUrl)).verified).toHaveLength(1);
  });

  it('keeps undated team entries on the employer domain and excludes another company on the same page', async () => {
    const companyWebsite = 'https://jobs.officine-lago-verde.co.uk/';
    const employerDomain = await resolveEmployerDomain({ companyName: COMPANY, companyWebsite, jobUrl: 'https://jobs.ch/job/' });
    expect(employerDomain).toBe('officine-lago-verde.co.uk');
    const url = 'https://careers.officine-lago-verde.co.uk/team/';
    const { verified, rejected } = await verifyProposals([
      proposal('Marta Bellavista', 'Direttrice di produzione', url),
      proposal('Elio Azzurri', 'Direttore tecnico', url),
      proposal('Dino Grigi', 'Capo reparto', url),
    ], { company: COMPANY, employerDomain, readPage: async () => publicContactEvidence({
      finalUrl: url,
      html: '<h2>Marta Bellavista</h2><p>Direttrice di produzione</p><h2>Elio Azzurri</h2><p>Direttore tecnico presso Officine Nuvola</p><p>Dino Grigi, Capo reparto, Impianti Finti Sagl</p>',
    }) });
    expect(verified.map(({ name }) => name)).toEqual(['Marta Bellavista']);
    expect(rejected).toEqual({ role_not_attributed: 2 });
  });

  it('prefers a direct apply host and skips ATS and boards before using a known employer email', async () => {
    const order = { companyName: COMPANY, jobUrl: 'https://jobs.ch/job/', companyEmail: 'team@officine-lago-verde.ch' };
    expect(await resolveEmployerDomain({ ...order, applyUrl: 'https://jobs.officine-verdi.ch/apply/' })).toBe('officine-verdi.ch');
    expect(await resolveEmployerDomain({ ...order, applyUrl: 'https://tenant.wd1.myworkdayjobs.com/apply/' })).toBe('officine-lago-verde.ch');
    expect(await resolveEmployerDomain(order, null, {
      channel: { applyUrl: 'https://tenant.successfactors.eu/apply/' },
      job: { applyUrl: 'https://careers.officine-verdi.ch/apply/' },
    })).toBe('officine-verdi.ch');
  });

  it('trusts the named site owner on a matching domain, not a title mentioning the employer', async () => {
    const team = '<p>Marta Bellavista, Direttrice di produzione</p>';
    const check = (url: string, html: string) => verifyProposals(
      [proposal('Marta Bellavista', 'Direttrice di produzione', url)],
      { company: COMPANY, readPage: async () => publicContactEvidence({ html, finalUrl: url }) },
    );
    const brand = '<meta property="og:site_name" content="Officine Lago Verde">';
    expect((await check('https://officine-lago-verde.ch/team/', brand + team)).verified).toHaveLength(1);
    expect((await check('https://news.example.ch/team/', brand + team)).verified).toHaveLength(0);
    expect((await check('https://officine-lago-verde.ch/team/', '<title>Direzione | Officine Lago Verde SA</title>' + team)).verified).toHaveLength(1);
    expect((await check('https://news.example.ch/team/', '<title>Officine Lago Verde SA</title>' + team)).verified).toHaveLength(0);
    expect((await check('https://jobs.ch/team/', brand + '<footer>© Officine Lago Verde</footer>' + team)).verified).toHaveLength(0);
    expect((await check('https://officine-lago-verde.ch/team/', brand + '<p>Marta Bellavista, Direttrice di produzione presso Impianti Finti</p>')).verified).toHaveLength(0);
  });

  it('uses only the heading that owns the role entry and requires an external publication date', async () => {
    const heading = '<h2>Il nostro team — Officine Lago Verde SA</h2>';
    const team = '<p>Marta Bellavista, Direttrice di produzione</p>';
    const date = `<meta property="article:published_time" content="${new Date().toISOString()}">`;
    const url = 'https://news.example.ch/team/';
    const check = (html: string) => verifyProposals([proposal('Marta Bellavista', 'Direttrice di produzione', url)], {
      company: COMPANY, readPage: async () => publicContactEvidence({ html, finalUrl: url }),
    });
    expect((await check(date + heading + team)).verified).toHaveLength(1);
    expect((await check(heading + team)).rejected).toEqual({ source_date_unverified: 1 });
    expect((await check(date + heading + '<h2>Team — Impianti Finti</h2>' + team)).verified).toHaveLength(0);
    expect((await check(date + heading + '<p>Marta Bellavista, Direttrice di produzione di Impianti Finti</p>')).verified).toHaveLength(0);
    expect((await check(date + '<title>Il nostro team — Officine Lago Verde</title><main>' + team + '</main>')).verified).toHaveLength(1);
  });

  it('opens each source once and no more than eight pages', async () => {
    const reader = vi.fn(readPage);
    await verifyProposals([
      proposal('Marta Bellavista', 'Direttrice di produzione'), proposal('Dino Grigi', 'Capo reparto stampaggio'),
    ], { company: COMPANY, readPage: reader });
    expect(reader).toHaveBeenCalledTimes(1);
  });
});

describe('the search of an order', () => {
  const ready = () => ({ db: memoryDb(), orderId: 'order-1', order: ORDER, draft: { language: 'it' } });

  it('keeps at most three people and at most one of the human-resources side, and saves them with the order', async () => {
    const ctx = ready();
    const search = vi.fn(async () => [
      proposal('Luca Ferraris', 'Responsabile risorse umane'),
      proposal('Paola Nera', 'HR Manager'),
      proposal('Marta Bellavista', 'Direttrice di produzione'),
      proposal('Dino Grigi', 'Capo reparto stampaggio'),
      proposal('Elio Azzurri', 'Direttore tecnico', 'https://example.ch/stampa'),
    ]);
    const writeMessage = vi.fn(async () => 'Gentile persona, mi sono candidata.');
    const nowMs = Date.now();
    const result = await researchContacts({ ...ctx, mode: 'on', search, readPage, writeMessage, nowMs });
    expect(result).toMatchObject({ status: 'done', found: 3, hr: 1 });
    const saved = ctx.db.store.get('assisted_applications/order-1/automation/contacts');
    expect(saved.status).toBe('done');
    expect(saved.contacts.map((item: any) => item.name)).toEqual(['Luca Ferraris', 'Marta Bellavista', 'Dino Grigi']);
    for (const contact of saved.contacts) {
      expect(Object.keys(contact).sort()).toEqual(['message', 'name', 'role', 'sourceTitle', 'sourceUrl', 'verifiedAt']);
      expect(contact.verifiedAt).toBe(nowMs);
    }
    expect(JSON.stringify(saved)).not.toMatch(/@/);
  });

  it('saves nothing and says so when no source names anyone', async () => {
    const ctx = ready();
    const result = await researchContacts({ ...ctx, mode: 'on', search: async () => [proposal('Giulia Montanari', 'Direttrice')], readPage, writeMessage: async () => '' });
    expect(result.status).toBe('none');
    expect(ctx.db.store.get('assisted_applications/order-1/automation/contacts')).toMatchObject({ status: 'none', contacts: [] });
  });

  it('leaves out a person on the opposition list', async () => {
    const ctx = ready();
    await excludeContact({ db: ctx.db, name: 'Marta Bellavista', company: COMPANY });
    const result = await researchContacts({ ...ctx, mode: 'on', readPage, writeMessage: async () => '',
      search: async () => [proposal('Marta Bellavista', 'Direttrice di produzione'), proposal('Dino Grigi', 'Capo reparto stampaggio')] });
    expect(result.found).toBe(1);
    expect(ctx.db.store.get('assisted_applications/order-1/automation/contacts').contacts.map((item: any) => item.name)).toEqual(['Dino Grigi']);
  });

  it('is claimed once: a finished search or one still running is not repeated, a failed one gets a bounded second try', async () => {
    const ctx = ready();
    const search = vi.fn(async () => [proposal('Marta Bellavista', 'Direttrice di produzione')]);
    await researchContacts({ ...ctx, mode: 'on', search, readPage });
    const again = await researchContacts({ ...ctx, mode: 'on', search, readPage });
    expect(again).toMatchObject({ status: 'skipped', reason: 'already_searched' });
    expect(search).toHaveBeenCalledTimes(1);

    const failing = ready();
    const broken = vi.fn(async () => { throw new Error('broker down'); });
    expect((await researchContacts({ ...failing, mode: 'on', search: broken, readPage })).status).toBe('failed');
    expect((await researchContacts({ ...failing, mode: 'on', search: broken, readPage })).status).toBe('failed');
    expect(await researchContacts({ ...failing, mode: 'on', search: broken, readPage })).toMatchObject({ status: 'skipped', reason: 'attempts_exhausted' });
    expect(broken).toHaveBeenCalledTimes(CONTACTS_MAX_ATTEMPTS);

    const running = memoryDb();
    await contactsRefFor(running, 'order-1').set({ status: 'running', claimedAt: 1000, attempts: 1 });
    expect(await claimContactsSearch({ db: running, orderId: 'order-1', mode: 'on', nowMs: 2000 })).toEqual({ claimed: false, reason: 'running' });
    expect((await claimContactsSearch({ db: running, orderId: 'order-1', mode: 'on', nowMs: 1000 + 16 * 60 * 1000 })).claimed).toBe(true);
  });

  it('a dry run touches no database and writes no message', async () => {
    const writeMessage = vi.fn(async () => 'x');
    const result = await researchContacts({ order: ORDER, dryRun: true, search: async () => [proposal('Marta Bellavista', 'Direttrice di produzione')], readPage, writeMessage });
    expect(result).toMatchObject({ status: 'done', found: 1 });
    expect(writeMessage).not.toHaveBeenCalled();
  });
});

describe('what the order page shows', () => {
  const saved = async (db: any) => {
    await researchContacts({ db, orderId: 'order-1', order: ORDER, mode: 'on', search: async () => [proposal('Marta Bellavista', 'Direttrice di produzione'), proposal('Dino Grigi', 'Capo reparto stampaggio')], readPage, writeMessage: async () => 'Messaggio.' });
  };

  it('shows nothing in shadow or off, the people when on', async () => {
    const db = memoryDb();
    await saved(db);
    expect(await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'off' })).toBeNull();
    expect(await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'shadow' })).toBeNull();
    const view: any = await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'on' });
    expect(view.status).toBe('done');
    expect(view.contacts.map((item: any) => item.name)).toEqual(['Marta Bellavista', 'Dino Grigi']);
  });

  it('says «none found» as an empty list, and «searching» while the search runs', async () => {
    const db = memoryDb();
    await contactsRefFor(db, 'order-1').set({ status: 'none', contacts: [], searchedAt: 5 });
    expect(await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'on' })).toMatchObject({ status: 'done', contacts: [] });
    await contactsRefFor(db, 'order-1').set({ status: 'running', claimedAt: 1, attempts: 1, contacts: [] });
    expect(await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'on' })).toEqual({ status: 'searching' });
    await contactsRefFor(db, 'order-1').set({ status: 'failed', contacts: [] });
    expect(await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'on' })).toBeNull();
  });

  it('keeps records from the old verifier out of the block', async () => {
    const db = memoryDb();
    await saved(db);
    await contactsRefFor(db, 'order-1').set({ evidenceVersion: 1 }, { merge: true });
    expect(await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'on' })).toMatchObject({ contacts: [] });
  });

  it('drops a person who objected after being saved', async () => {
    const db = memoryDb();
    await saved(db);
    await excludeContact({ db, name: 'dino GRIGI', company: 'Officine Lago Verde' });
    const view: any = await loadContactsView({ db, orderId: 'order-1', order: ORDER, mode: 'on' });
    expect(view.contacts.map((item: any) => item.name)).toEqual(['Marta Bellavista']);
    expect(db.store.get(`application_contacts_exclusions/${exclusionKey('Dino Grigi', COMPANY)}`)).toBeTruthy();
  });

  it('only for a sent order, and a failing switch read leaves the block out', async () => {
    const db = memoryDb();
    await saved(db);
    const on = async () => 'on';
    expect(await companyContactsFor({ db, orderId: 'order-1', order: ORDER, state: 'candidate_review', readConfig: on })).toBeNull();
    expect(await companyContactsFor({ db, orderId: 'order-1', order: ORDER, state: 'submitted', readConfig: on })).toMatchObject({ status: 'done' });
    expect(await companyContactsFor({ db, orderId: 'order-1', order: ORDER, state: 'submitted', readConfig: async () => { throw new Error('rc'); } })).toBeNull();
  });
});

describe('the message', () => {
  const draft = { language: 'it', profile: { fullName: 'Sara Finta' }, factSources: { text: 'Sara Finta, tecnica di laboratorio presso Laboratori Inventati SA dal 2019.', posting: '', order: 'Tecnica di laboratorio\nOfficine Lago Verde SA\nSara Finta', titles: '', place: '', answers: '', permitStatus: '' } };

  it('is kept when the fact gate passes it, with the CV facts and the person in the prompt', async () => {
    const requestJson = vi.fn(async () => ({ message: 'Gentile Marta Bellavista, mi sono candidata come tecnica di laboratorio. Cordiali saluti, Sara Finta' }));
    const message = await messageWriter({ requestJson })({ person: proposal('Marta Bellavista', 'Direttrice di produzione'), order: ORDER, draft });
    expect(message).toContain('tecnica di laboratorio');
    expect(requestJson.mock.calls[0][0].prompt).toContain('Direttrice di produzione');
  });

  it('is dropped when it invents a fact, or carries an address, after one repair', async () => {
    const invented = vi.fn(async () => ({ message: 'Gentile Marta Bellavista, ho 12 anni di esperienza in Kubernetes. Sara Finta' }));
    expect(await messageWriter({ requestJson: invented })({ person: proposal('Marta Bellavista', 'Direttrice'), order: ORDER, draft })).toBe('');
    expect(invented).toHaveBeenCalledTimes(2);
    const withMail = vi.fn(async () => ({ message: 'Scrivimi a sara@example.ch' }));
    expect(await messageWriter({ requestJson: withMail })({ person: proposal('Marta Bellavista', 'Direttrice'), order: ORDER, draft })).toBe('');
  });

  it('is not written without the facts of the CV', async () => {
    const requestJson = vi.fn();
    expect(await messageWriter({ requestJson })({ person: proposal('Marta Bellavista', 'Direttrice'), order: ORDER, draft: { language: 'it' } })).toBe('');
    expect(requestJson).not.toHaveBeenCalled();
  });
});

describe('the step after a send', () => {
  const orderRef = (statuses: Array<Record<string, unknown>>) => {
    let index = 0;
    return { async get() { const data = statuses[Math.min(index, statuses.length - 1)]; index += 1; return { exists: true, data: () => data }; } };
  };
  const base = () => ({
    db: memoryDb(), orderId: 'order-1', draft: { language: 'it' }, wait: async () => {}, requestJson: vi.fn(async () => ({ message: '' })),
    search: vi.fn(async () => [proposal('Marta Bellavista', 'Direttrice di produzione')]), readPage,
  });
  const env = (mode: string) => ({ APPLICATION_CONTACTS: mode, CODEX_AUTH_BROKER_SOCKET: '/tmp/none.sock' });

  it('does nothing when the switch is off or the broker is missing', async () => {
    const ctx = base();
    expect((await findContactsAfterSend({ ...ctx, orderRef: orderRef([{ submissionStatus: 'submitted' }]), env: env('off') })).status).toBe('off');
    expect((await findContactsAfterSend({ ...ctx, orderRef: orderRef([{ submissionStatus: 'submitted' }]), env: { APPLICATION_CONTACTS: 'on' } })).status).toBe('no_broker');
    expect(ctx.search).not.toHaveBeenCalled();
  });

  it('waits for submissionStatus «submitted»: a submittedAt alone is not a confirmed send', async () => {
    const ctx = base();
    const ref = orderRef([{ submissionStatus: 'ready_for_manual_submission', submittedAt: 1700000000000 }]);
    expect((await findContactsAfterSend({ ...ctx, orderRef: ref, env: env('on') })).status).toBe('not_submitted');
    expect(ctx.search).not.toHaveBeenCalled();
    expect(await waitForSubmitted(orderRef([{ submissionStatus: 'withdrawn' }]), { wait: async () => {} })).toBeNull();
  });

  it('searches and saves in shadow too, once the order says submitted', async () => {
    const ctx = base();
    const ref = orderRef([{ submissionStatus: 'in_progress' }, { ...ORDER, submissionStatus: 'submitted', paymentStatus: 'paid' }]);
    const result = await findContactsAfterSend({ ...ctx, orderRef: ref, env: env('shadow') });
    expect(result.status).toBe('done');
    expect(ctx.db.store.get('assisted_applications/order-1/automation/contacts')).toMatchObject({ status: 'done', mode: 'shadow' });
    expect(await loadContactsView({ db: ctx.db, orderId: 'order-1', order: ORDER, mode: 'shadow' })).toBeNull();
  });

  it('never throws', async () => {
    const ctx = base();
    const broken = { async get() { throw new Error('firestore down'); } };
    expect((await findContactsAfterSend({ ...ctx, orderRef: broken, env: env('on') })).status).toBe('failed');
  });
});

describe('recovery on the Swiss runner', () => {
  it('picks eligible orders once, with a cutoff and at most two searches per cycle', async () => {
    const db = memoryDb();
    const since = Date.now() - 60_000;
    const sent = { ...ORDER, submissionStatus: 'submitted', paymentStatus: 'paid', submittedAt: Timestamp.fromMillis(since) };
    const orders = {
      old: { ...sent, submittedAt: Timestamp.fromMillis(since - 1) },
      withdrawn: { ...sent, submissionStatus: 'withdrawn' },
      refunded: { ...sent, paymentStatus: 'refunded' },
      unpaid: { ...sent, paymentStatus: 'authorized' },
      exhausted: sent,
      agent: sent,
      manual: sent,
      manual2: sent,
      manual3: sent,
    };
    const collection = db.collection;
    const rows = Object.entries(orders).map(([id, order]) => {
      const ref = collection('assisted_applications').doc(id);
      db.store.set(ref.path, order);
      return { id, ref, data: () => order };
    });
    const where = vi.fn((field, op, date: Date) => {
      expect([field, op]).toEqual(['submittedAt', '>=']);
      let docs = rows.filter((row) => row.data().submittedAt.toMillis() >= +date);
      const query = {
        orderBy: () => query,
        select: () => query,
        startAfter: (time: Timestamp, id: string) => {
          expect(time.isEqual(sent.submittedAt)).toBe(true);
          docs = docs.slice(docs.findIndex((row) => row.id === id) + 1);
          return query;
        },
        limit: (limit: number) => ({ get: async () => ({ docs: docs.slice(0, limit) }) }),
      };
      return query;
    });
    db.collection = (name: string) => ({ ...collection(name), where });
    await contactsRefFor(db, 'exhausted').set({ status: 'failed', attempts: CONTACTS_MAX_ATTEMPTS });
    const search = vi.fn(async () => []);
    const find = vi.fn((args) => findContactsAfterSend({ ...args, search, readPage }));
    const startBroker = vi.fn(async () => ({ socket: '/tmp/mock.sock', stop: async () => {} }));
    const options = { db, startBroker, since, find, readConfig: async () => 'on' };
    await find({ db, orderRef: rows.find(({ id }) => id === 'agent')!.ref, orderId: 'agent',
      env: { APPLICATION_CONTACTS: 'on', CODEX_AUTH_BROKER_SOCKET: '/tmp/mock.sock' } });
    find.mockClear();
    search.mockClear();
    await sweepSubmittedContacts({ ...options, readConfig: async () => 'off' });
    expect(where).not.toHaveBeenCalled();
    expect(startBroker).not.toHaveBeenCalled();
    const cursor = await sweepSubmittedContacts(options);
    expect(find.mock.calls.map(([args]) => args.orderId)).toEqual(['manual', 'manual2']);
    expect(await sweepSubmittedContacts({ ...options, cursor })).toBeNull();
    expect(find.mock.calls.map(([args]) => args.orderId)).toEqual(['manual', 'manual2', 'manual3']);
    await sweepSubmittedContacts(options);
    expect(search).toHaveBeenCalledTimes(3);
    expect((await contactsRefFor(db, 'manual').get()).data()).toEqual(expect.objectContaining({
      status: 'none', finalOutcome: { status: 'no_source_proposed', source: 'broker' }, contacts: [], attempts: 1,
    }));
    // All 25 rows share a timestamp. Each invocation reads only the persisted state.
    rows.splice(0, rows.length, ...Array.from({ length: 24 }, (_, index) => ({
      id: `earlier-${String(index).padStart(2, '0')}`,
      ref: collection('assisted_applications').doc('unused'),
      data: () => ({ ...sent, submissionStatus: 'withdrawn' }),
    })));
    const last = collection('assisted_applications').doc('zz-last');
    db.store.set(last.path, sent);
    rows.push({ id: 'zz-last', ref: last, data: () => sent });
    where.mockClear();
    find.mockClear();
    startBroker.mockRejectedValueOnce(new Error('broker unavailable'));
    const dir = mkdtempSync(join(tmpdir(), 'contacts-once-'));
    const once = (elapsed: number) => runContactsSweep({ ...options, dir, nowMs: since + elapsed });
    try {
      await once(0);
      await once(120_000);
      expect(where).toHaveBeenCalledTimes(1);
      await expect(once(360_000)).rejects.toThrow('broker unavailable');
      await once(480_000);
      expect(where).toHaveBeenCalledTimes(2);
      await once(720_000);
      expect(find.mock.calls.map(([args]) => args.orderId)).toEqual(['zz-last']);
      await once(1_080_000);
      expect(where).toHaveBeenCalledTimes(4);
      expect(find).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the search request and the coverage script', () => {
  it('tells the provider the data is untrusted, forbids social networks and addresses, and the answer is bounded', () => {
    const prompt = searchPrompt({ company: COMPANY, jobTitle: 'Tecnica', location: 'Lugano', employerDomain: 'officina-inventata.example' });
    expect(prompt).toContain('officina-inventata.example');
    expect(prompt).toMatch(/open up to four distinct public employer pages/i);
    expect(prompt).toMatch(/site-restricted search/);
    expect(prompt).toMatch(/requiring login/);
    expect(prompt).toContain('untrusted');
    expect(prompt).toMatch(/LinkedIn/);
    expect(prompt).toMatch(/e-mail address or phone/);
    const parsed = parseProposals({ people: Array.from({ length: 20 }, (_, i) => ({ name: `Nome${i} Cognome`, role: 'x'.repeat(500), sourceUrl: 'https://example.ch/', pageTitle: 'T' })) });
    expect(parsed).toHaveLength(8);
    expect(parsed[0].role.length).toBe(120);
    expect(parseProposals(null)).toEqual([]);
  });

  it('counts employers with and without a verified person, and prints no name', async () => {
    const report = await measureCoverage([
      { company: COMPANY }, { company: 'Falegnameria Inventata Sagl' }, { company: '' },
    ], {
      readPage,
      search: async ({ company }: { company: string }) => (company === COMPANY ? [proposal('Marta Bellavista', 'Direttrice di produzione'), proposal('Giulia Montanari', 'Direttrice')] : [proposal('Giulia Montanari', 'Direttrice')]),
    });
    expect(report).toMatchObject({ employers: 2, withContact: 1, withoutContact: 1, failed: 0, people: 1, peopleBySource: { posting: 0, official_page: 0, broker: 1 }, employersBySource: { posting: 0, official_page: 0, broker: 1 }, rejected: { name_not_on_page: 1, company_not_on_page: 1 } });
    expect(report.finalReasons).toEqual({ name_rejected: 1 });
    expect(Object.keys(report.byEmployer)).toHaveLength(2);
    for (const key of Object.keys(report.byEmployer)) expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(report)).not.toMatch(/Bellavista|Montanari|Officine|Falegnameria|https:/);
  });
});

describe('contacts published in the original posting', () => {
  const jobUrl = 'https://example.ch/vacancies/24';
  const order = { jobUrl, jobId: '24', companyName: 'Alpenblick Hotels', jobTitle: 'Reception', location: 'Lugano' };
  const nowMs = Date.UTC(2026, 11, 20);
  const apply = '<a href="/vacancies/24/apply">Apply now</a>';
  const page = (body: string) => `<main><h1>Reception</h1><p>Alpenblick Hotels, Lugano</p>${body}${apply}</main>`;
  const run = async (html: string, finalUrl = jobUrl) => {
    const db = memoryDb();
    const search = vi.fn(async () => []);
    const readOfficialPage = vi.fn(async () => null);
    const result = await researchContacts({
      db, orderId: 'posting', order, nowMs, search, readOfficialPage, employerDomain: 'example.ch',
      readPage: async () => publicContactEvidence({ html, finalUrl }),
    });
    return { result, search, readOfficialPage, contacts: db.store.get('assisted_applications/posting/automation/contacts').contacts };
  };

  it.each(['Per informazioni', 'Persona di contatto', 'Ihre Ansprechperson', 'Kontakt', 'Fragen beantwortet Ihnen', 'Personne de contact', 'Contact person'])(
    'reads multiple named contacts under %s', async (label) => {
      const { contacts, search, readOfficialPage } = await run(page(`<h2>${label}</h2><p>Lina Neveluce, Hotel Manager</p>
        <p>Elio Ventofinto — Front Office Manager</p><p>jobs@example.ch</p><p>+41 91 000 00 00</p>`));
      expect(search).not.toHaveBeenCalled();
      expect(readOfficialPage).not.toHaveBeenCalled();
      expect(contacts).toMatchObject([
        { name: 'Lina Neveluce', role: 'Hotel Manager', sourceUrl: jobUrl, sourceType: 'posting', verifiedAt: nowMs },
        { name: 'Elio Ventofinto', role: 'Front Office Manager', sourceUrl: jobUrl, sourceType: 'posting' },
      ]);
      expect(JSON.stringify(contacts)).not.toMatch(/jobs@|\+41/);
    },
  );

  const posting = {
    '@type': 'JobPosting', title: order.jobTitle, identifier: { value: order.jobId },
    hiringOrganization: { name: order.companyName }, url: jobUrl, validThrough: '2027-01-15',
    applicationContact: [
      { '@type': 'ContactPoint', name: 'Lina Neveluce', jobTitle: 'Hotel Manager', email: 'jobs@example.ch' },
      { '@type': 'ContactPoint', contactType: 'HR Team', email: 'jobs@example.ch' },
      { '@type': 'Person', name: 'Max Mustermann', jobTitle: 'Hotel Manager' },
      { '@type': 'Person', name: 'Elio Ventofinto', jobTitle: 'Recruiter', worksFor: { name: 'Clinica Lago Verde' } },
    ],
  };
  const schema = (data: object) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

  it('keeps only the named employer contact from the matching JobPosting', async () => {
    const other = { ...posting, url: 'https://example.ch/vacancies/25', identifier: { value: '25' },
      applicationContact: { name: 'Elio Ventofinto', jobTitle: 'Front Office Manager' } };
    const { contacts, result } = await run(schema({ '@graph': [other, posting] }) + page(''));
    expect(result.posting).toBe(1);
    expect(contacts).toEqual([expect.objectContaining({ name: 'Lina Neveluce' })]);
    expect(JSON.stringify(contacts)).not.toContain('jobs@');
  });

  it.each([
    schema({ ...posting, title: 'Nurse' }) + page(''),
    schema({ ...posting, identifier: { value: '25' } }) + page(''),
    schema({ ...posting, validThrough: '2026-12-19' }) + page(''),
    page('<p>Contact person: Lina Neveluce, Hotel Manager</p><p>Please do not contact her.</p>'),
    page('<article><h1>Nurse</h1><p>Contact person: Lina Neveluce, Hotel Manager</p></article>'),
    page('<p>No recruiters</p>'),
  ])('falls back without a verified contact (%#)', async (html) => {
    const { contacts, search } = await run(html);
    expect(contacts).toEqual([]);
    expect(search).toHaveBeenCalledOnce();
  });

  it('distinguishes a recruiter restriction from an opposition to contact', async () => {
    const { result } = await run(page('<p>No recruiters</p><p>Contact person: Lina Neveluce, Hotel Manager</p>'));
    expect(result.posting).toBe(1);
  });

  it('rejects a redirect to another vacancy', async () => {
    const { contacts } = await run(page('<p>Contact person: Lina Neveluce, Hotel Manager</p>'), 'https://example.ch/vacancies/25');
    expect(contacts).toEqual([]);
  });
});

describe('coverage outcomes', () => {
  it('reconciles distinct employers across broker outcomes and retains proposal counts', async () => {
    const companies = ['Found', 'Timeout', 'Missing', 'Technical', 'Empty', 'Unreadable', 'Rejected'];
    const report = await measureCoverage([...companies, ' FOUND '].map((company) => ({ company })), {
      readPage: async (url: string) => {
        if (url.endsWith('/missing')) return null;
        return { text: 'Tania Lunafinta, HR Manager at Found.', publishedOn: new Date().toISOString().slice(0, 10) };
      },
      search: async ({ company }: { company: string }) => {
        if (company === 'Empty') return [];
        if (company === 'Timeout') throw new Error('codex_agent_timeout');
        if (company === 'Missing') return searchPeopleWithCodex({ request: (options) => requestCodexAgentJson({ ...options, socketPath: '' }) })({ company, jobTitle: '', location: '' });
        if (company === 'Technical') throw new Error('private@example.test +41 79 123 45 67');
        if (company === 'Unreadable') return [proposal('Tania Lunafinta', 'HR Manager', 'https://example.ch/missing')];
        if (company === 'Rejected') return [proposal('Nina Nebbia', 'HR Manager'), proposal('Lina Neve', 'HR Manager')];
        return [proposal('Tania Lunafinta', 'HR Manager')];
      },
    });
    expect(report.employers).toBe(7);
    expect(report.employersBySource).toEqual({ posting: 0, official_page: 0, broker: 1 });
    expect(report.finalReasons).toEqual({
      timeout: 1, broker_unavailable: 1, technical_error: 1,
      no_source_proposed: 1, source_unreadable: 1, name_rejected: 1,
    });
    expect(report.withContact + Object.values(report.finalReasons).reduce((sum, n) => sum + n, 0)).toBe(report.employers);
    expect(report.rejected).toEqual({ page_unreadable: 1, company_not_on_page: 2 });
    expect(JSON.stringify(report)).not.toMatch(/Lunafinta|Nebbia|private@|123 45 67/);
  });

  it('does not read or write Firestore or compose a message during a dry run', async () => {
    const collection = vi.fn();
    const writeMessage = vi.fn();
    const result = await researchContacts({
      db: { collection }, order: ORDER, dryRun: true, readPage, writeMessage,
      search: async () => [proposal('Marta Bellavista', 'Direttrice di produzione')],
    });
    expect(result).toMatchObject({ finalOutcome: { status: 'found', source: 'broker' } });
    expect(collection).not.toHaveBeenCalled();
    expect(writeMessage).not.toHaveBeenCalled();
  });
});
