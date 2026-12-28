import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { extractCvText, renderPdf } from '../functions/src/assistedApplicationAiDocuments.js';
import { JOB_ACTIVE_IDS_URL, JOB_DETAIL_BASE } from '../functions/src/assistedApplicationAiJob.js';
import {
  DOCUMENTS_SCHEMA,
  MATCH_SCHEMA,
  PROFILE_SCHEMA,
  REQUIREMENTS_SCHEMA,
} from '../functions/src/assistedApplicationAiPrompts.js';
import { TAILORED_CV_SCHEMA } from '../functions/src/assistedApplicationTailoredCv.js';
import { CV_TEXT_VERSION } from '../scripts/assisted-application/lib/cv-text.mjs';
import { buildDraft, DraftAbort } from '../scripts/assisted-application/lib/draft.mjs';
import { classifyLiveness, classifyWorkdayLiveness, isHardClosed, resolvePublishedPostingAddressOf } from '../scripts/assisted-application/lib/liveness.mjs';
import { checkPostingLiveness } from '../scripts/assisted-application/lib/posting-liveness.mjs';
import { readPortalRequirements as readPortalRequirementsImpl } from '../scripts/assisted-application/lib/portal/portal.mjs';
import { decryptJson, encryptJson, maskValues } from '../scripts/assisted-application/lib/secure-run.mjs';
import { openRequiredQuestions, portalNeedsPlanner, submitApplication as submitApplicationImpl } from '../scripts/assisted-application/lib/submit.mjs';
import { submissionGuard } from '../functions/src/assistedApplicationSubmissionGuard.js';
import { evaluateRedFlags, factCheckAcknowledged, isTransientRunError, transition } from '../functions/src/assistedApplicationFlow.js';
import { createMemoryFirestore as createRawMemoryFirestore } from './helpers/memoryFirestore';
import { PNG_1X1, pdfPaintsImage } from './helpers/pdfImages';
import { applicationRunErrorCode, safeErrorCode, takeFactCheck, writeDraft } from '../scripts/assisted-application/agent.mjs';
import { permitOptions } from '../functions/src/lib/permitStatus.js';

type JobRoomPrereadContext = Record<string, unknown> & {
  job: Record<string, unknown> & {
    jobRoomAdvertisementIdentityStatus: string;
    jobRoomAdvertisementId: string;
    jobRoomChannelResolved: boolean;
    publishedPostingUrl: string;
  };
};

const KEY = Buffer.alloc(32, 7);
const ORDER_ID = 'order_RUN123';
const CV_LINES = [
  'Maria Rossi — Infermiera',
  'Email: maria.rossi@example.com — Telefono: +41 79 123 45 67 — Como',
  'Esperienza: Ospedale Civico Lugano, infermiera di reparto, 2018 – 2023. Reparto da 24 letti.',
  'Ridotto gli errori di somministrazione del 15% con un nuovo protocollo di doppio controllo.',
  'Lingue: italiano madrelingua, tedesco B1. Competenze: triage, terapia intensiva, cartella clinica.',
];

function cvPdf() {
  return renderPdf(CV_LINES.map((text) => ({ text })));
}

function fakeBucket() {
  const files = new Map<string, Buffer>();
  return {
    files,
    file: (key: string) => ({
      async save(content: Buffer | string) { files.set(key, Buffer.from(content)); },
      async download() {
        if (!files.has(key)) throw Object.assign(new Error('missing'), { code: 404 });
        return [files.get(key)];
      },
      async delete() { files.delete(key); },
    }),
  };
}

const POSTING = 'L’Ospedale cerca un’infermiera per il reparto di medicina. Requisiti: diploma SUP in cure infermieristiche, esperienza di reparto, tedesco B1. '
  + 'Inviare il CV con le pretese salariali. '.repeat(3);

function fakeFetch({ employerStatus = 200, employerHtml = '<main><p>Descrizione del posto di lavoro in reparto.</p><a>Candidati ora</a></main>', title = 'Infermiera di reparto' } = {}) {
  return vi.fn(async (url: string, init: any = {}) => {
    if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) {
      if (init.method === 'HEAD') return new Response(null, { status: 200 });
      return new Response(JSON.stringify({
        description: POSTING,
        url: 'https://jobs.lever.co/ospedale/1',
        applyUrl: 'https://jobs.lever.co/ospedale/1/apply',
        titleByLocale: { it: title },
        addressLocality: 'Lugano',
      }), { status: 200 });
    }
    return new Response(employerHtml.repeat(employerStatus === 200 ? 5 : 1), { status: employerStatus, headers: { 'content-type': 'text/html' } });
  });
}

function isMatchSchema(schema: any) {
  if (schema === MATCH_SCHEMA) return true;
  const values = schema?.properties?.matches?.items?.properties?.evidence?.enum;
  if (!Array.isArray(values) || !values.includes('') || !values.every(value => typeof value === 'string')) return false;
  const contract = structuredClone(schema);
  contract.properties.matches.items.properties.evidence = MATCH_SCHEMA.properties.matches.items.properties.evidence;
  return isDeepStrictEqual(contract, MATCH_SCHEMA);
}

function fakeCodex() {
  return vi.fn(async ({ schema, prompt }: { schema: unknown; prompt: string }) => {
    if (schema === PROFILE_SCHEMA) {
      return {
        fullName: 'Maria Rossi', email: 'maria.rossi@example.com', phone: '+41 79 123 45 67', location: 'Como', linkedin: '', website: '',
        headline: 'Infermiera', summary: '', workPermit: '', availability: '',
        languages: [{ language: 'italiano', level: 'madrelingua' }, { language: 'tedesco', level: 'B1' }],
        skills: ['triage'], experience: [{ role: 'Infermiera', employer: 'Ospedale Civico', location: 'Lugano', start: '2018', end: '2023', highlights: ['Reparto da 24 letti.'] }],
        education: [], certifications: [], cvLanguage: 'it',
      };
    }
    if (schema === REQUIREMENTS_SCHEMA) {
      return {
        postingLanguage: 'it', roleTitle: 'Infermiera',
        requirements: [
          { requirement: 'Diploma SUP', importance: 'critical', basis: 'stated', quote: 'diploma SUP in cure infermieristiche' },
          { requirement: 'Tedesco B1', importance: 'high', basis: 'stated', quote: 'tedesco B1' },
          { requirement: 'Empatia', importance: 'critical', basis: 'inferred', quote: 'inventata' },
          { requirement: 'Esperienza', importance: 'high', basis: 'stated', quote: 'citazione che non esiste' },
        ],
        languageRequirements: [], workPermitQuote: '', salaryRequested: true, applicationEmail: 'hr@invented.ch', contactPerson: '', applicationInstructions: 'Inviare il CV con le pretese salariali.',
      };
    }
    if (isMatchSchema(schema)) {
      const payload = JSON.parse(prompt.split('\n\n<<<POSTING EXCERPT')[0].split('\n\n').at(-1)!);
      const sources = payload.candidateSourceExcerpts;
      expect((schema as any).properties.matches.items.properties.evidence.enum).toEqual(['', ...sources.map((source: any) => source.id)]);
      const originalLanguage = sources.find((source: any) => source.text.includes('tedesco B1'));
      return {
        matches: [{ index: 1, status: 'met', evidence: originalLanguage?.id || 'tedesco B1' }, { index: 0, status: 'missing', evidence: 'diploma inventato nel CV' }],
        verdict: 'good', summaryIt: 'Buon profilo.', checksIt: [], questions: [],
      };
    }
    if (schema === DOCUMENTS_SCHEMA) {
      return {
        coverLetter: {
          salutation: 'Gentili Signore e Signori,',
          paragraphs: ['Dal 2018 al 2023 ho lavorato in un reparto da 24 letti e ridotto gli errori del 15%.', 'Ho 7 anni di esperienza.'],
          closing: 'Cordiali saluti',
        },
        emailSubject: 'Candidatura infermiera', emailBody: 'Gentili Signori,\nin allegato CV e lettera.\nCordiali saluti',
        motivationShort: 'Mi motiva il lavoro di reparto.', whyCompany: 'Ospedale di riferimento.',
      };
    }
    if (schema === TAILORED_CV_SCHEMA) {
      return {
        headline: 'Infermiera', summary: 'Infermiera con esperienza in reparto.', competencies: ['triage', 'astrofisica'],
        experience: [{ index: 0, bullets: ['Reparto da 24 letti.'] }], skills: ['triage'],
        localized: {
          headline: 'Infermiera', location: 'Como',
          experience: [{ index: 0, role: 'Infermiera', location: 'Lugano', highlights: ['Reparto da 24 letti.'] }],
          education: [], recognitions: [], certifications: [], aptitudeTests: [], projects: [],
          languages: [{ index: 0, language: 'italiano', level: 'madrelingua' }, { index: 1, language: 'tedesco', level: 'B1' }],
          interests: [], references: [], drivingLicence: '',
        },
      };
    }
    throw new Error('unexpected schema');
  });
}

const order = {
  jobId: 'ospedale-123', jobUrl: 'https://jobs.lever.co/ospedale/1', jobTitle: 'Infermiera', companyName: 'Ospedale',
  locale: 'it', applicantName: 'Maria Rossi', applicantEmail: 'maria.rossi@example.com', applicantPhone: '+41 79 123 45 67',
  cvStorageKey: `assisted-application-uploads/${ORDER_ID}/1-cv.pdf`,
};

function createMemoryFirestore(seed: Record<string, any> = {}) {
  const orderPath = `assisted_applications/${ORDER_ID}`;
  const seeded = { ...seed, [orderPath]: { ...order, ...(seed[orderPath] || {}) } };
  return createRawMemoryFirestore(seeded);
}

async function submitApplication(context: Record<string, any>) {
  if (context.dryRun || context.submissionGuard) return submitApplicationImpl(context);
  return submitApplicationImpl({
    ...context,
    submissionGuard: {
      claim: async () => ({ status: 'claimed', attemptId: 'test-attempt' }),
      markClicked: async () => {},
      markSent: async () => null,
      validateAnswerSources: async () => true,
      release: async () => {},
    },
  });
}

const quiet = () => {};
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

describe('draft mode', () => {
  it('builds the draft from Codex answers, with the career-ops guards applied in code', async () => {
    const bucket = fakeBucket();
    const codex = fakeCodex();
    const draftOrder = {
      ...order,
      applicantEmail: 'candidate@example.test',
      candidateAlias: { active: true, address: 'routing@example.test' },
    };
    const draft = await buildDraft({
      order: draftOrder, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex, bucket, runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });
    // Profile, requirements, match, letter and the tailored ATS CV (career-ops extras), and the one repair
    // of the letter: the gate stops «7 anni» (below), so the texts are asked once more.
    expect(codex).toHaveBeenCalledTimes(6);
    expect(draft.tailoredCv).toMatchObject({ status: 'ready', dropped: ['astrofisica'] });
    expect(bucket.files.has(draft.tailoredCv.pdfKey)).toBe(true);
    const tailoredCvText = await extractCvText(bucket.files.get(draft.tailoredCv.pdfKey)!, 'pdf');
    const coverLetterText = await extractCvText(bucket.files.get(draft.coverLetterPdfKey)!, 'pdf');
    for (const documentText of [tailoredCvText, coverLetterText]) {
      expect(documentText).toContain('candidate@example.test');
      expect(documentText).not.toContain('routing@example.test');
      expect(documentText).not.toContain('maria.rossi@example.com');
    }
    expect(draft.ats.original.structural.grade).toBeTruthy();
    expect(draft.ats.tailored.keywords).toBeTruthy();
    expect(['high_confidence', 'caution', 'suspicious']).toContain(draft.legitimacy.tier);
    expect(draft).toMatchObject({ status: 'ready', round: 1, verdict: 'good', language: 'it', channel: { type: 'lever' } });
    expect(draft.job.postingUrl).toBe('https://jobs.lever.co/ospedale/1');
    // Inferred rows are never critical; unverified quotes and invented addresses are dropped.
    expect(draft.requirements[2]).toMatchObject({ basis: 'inferred', importance: 'meaningful', quote: '' });
    expect(draft.requirements[3]).toMatchObject({ quote: '', quoteUnverified: true });
    expect(draft.formAnswers.find((field: any) => field.key === 'email')?.value).toBe('routing@example.test');
    expect(draft.requirementsRaw.applicationEmail).toBe('');
    // Evidence the CV does not contain is not kept as evidence.
    expect(draft.matches.find((item: any) => item.index === 0)).toMatchObject({ evidence: '', evidenceUnverified: true });
    expect(draft.matches.find((item: any) => item.index === 1)).toMatchObject({ evidence: expect.stringContaining('tedesco B1'), evidenceUnverified: false });
    // The posting asks for a salary expectation: the question is added even though the model forgot it.
    // The unambiguous Italian first name already fills the form of address, so it is not asked again.
    expect(draft.questions).toEqual([
      expect.objectContaining({ id: 'salary_expectation', required: true, source: 'rule' }),
    ]);
    // "7 anni" is not in the CV: flagged for the operator.
    expect(draft.factCheck).toMatchObject({ ok: true, unsupported: [] });
    expect(draft.coverLetter.text).not.toContain('7 anni');
    expect(bucket.files.has(draft.coverLetterPdfKey)).toBe(true);
    const archive = JSON.parse(bucket.files.get(draft.archiveKey)!.toString('utf8'));
    expect(decryptJson(archive, KEY).postingText).toContain('Ospedale cerca');
    expect(draft.applicationEmail.body).toContain('Maria Rossi');
    // The subject names the position and the candidate (the model's "Candidatura infermiera" is not used).
    expect(draft.applicationEmail.subject).toMatch(/^Candidatura per la posizione di .+ – Maria Rossi$/);
    // The e-mail framed like the letter: the code's salutation and closing, once each, the model's own removed.
    expect(draft.applicationEmail.body).toBe('Gentili signore e signori,\n\nin allegato CV e lettera.\n\nCordiali saluti\n\nMaria Rossi\nrouting@example.test\n+41 79 123 45 67');
    const documentsPrompt = (codex.mock.calls as any[]).find(([request]) => request.schema === DOCUMENTS_SCHEMA)[0].prompt;
    expect(documentsPrompt).toContain('emailBody is the message only: no greeting, no closing formula and no signature');
  });

  it('resolves SuccessFactors from the published job page when the saved apply URL is retired', async () => {
    const postingUrl = 'https://careers.helsana.ch/job/it-management-assistenz-a-80-helsana-dubendorf-stettbach-homeoff/1426391333/';
    const applyUrl = 'https://careers.helsana.ch/talentcommunity/apply/1426391333/?locale=de_DE';
    const successFactorsUrl = 'https://career5.successfactors.eu/career?company=Helsana&career_job_req_id=34525&lang=de_DE&career_ns=job_application';
    const page = `<html><body><h1>IT Management Assistenz (a) 80%</h1><p>${'IT Management Assistenz bei Helsana. '.repeat(30)}</p><a>Jetzt bewerben</a><script>j2w.init({ ssoCompanyId: 'Helsana', ssoUrl: 'https://career5.successfactors.eu', locale: 'de_DE' }); j2w.Apply.init({ applyWithLinkedIn2Config: { internalId: '34525-de_DE' } });</script></body></html>`;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      calls.push(`${init.method || 'GET'} ${url}`);
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) {
        if (init.method === 'HEAD') return new Response(null, { status: 200 });
        return new Response(JSON.stringify({
          description: POSTING,
          applyUrl,
          slugByLocale: { de: 'it-management-assistenz-a-80-helsana-dubendorf-stettbach-homeoff' },
          titleByLocale: { de: 'IT Management Assistenz (a) 80%' },
          addressLocality: 'Dübendorf',
        }), { status: 200 });
      }
      if (url === postingUrl) return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === applyUrl) return new Response(null, { status: 301, headers: { location: '/' } });
      return new Response('', { status: 404 });
    });

    const draft = await buildDraft({
      order: { ...order, jobId: 'helsana-872317162e36', jobUrl: applyUrl, jobTitle: 'IT Management Assistenz (a) 80%', companyName: 'Helsana' },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl, nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });

    expect(draft.job).toMatchObject({ postingUrl, applyUrl: successFactorsUrl });
    expect(draft.channel).toMatchObject({ type: 'successfactors', applyUrl: successFactorsUrl, postingUrl, via: 'successfactors' });
    expect(calls).toContain(`GET ${postingUrl}`);
    expect(calls).not.toContain(`GET ${applyUrl}`);
  });

  it.each(['html', 'pdf'])('uses the verified application route for a posting served as %s', async (format) => {
    const jobId = 'example-0123456789ab';
    const pdf = 'https://cdn.example.ch/bando.pdf';
    const postingUrl = format === 'html' ? 'https://jobs.example.ch/annuncio/' : pdf;
    const module = 'https://career2.successfactors.eu/careers?career_ns=job_application&company=ExampleP1&career_job_req_id=4723&lang=fr_FR';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      if (url === detailUrl) return new Response(JSON.stringify({ description: POSTING, url: postingUrl, applyUrl: pdf }));
      if (init.method === 'HEAD' && url === postingUrl) return new Response(null);
      if (url === pdf) return new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } });
      if (url === postingUrl) {
        return new Response(`<main><p>${POSTING}</p><a href="${module.replace(/&/g, '&amp;')}">Postuler maintenant</a></main>`,
          { headers: { 'content-type': 'text/html' } });
      }
      return new Response('', { status: 404 });
    });
    const readPortalRequirements = vi.fn(async () => ({ questions: [], documents: [] }));
    const draft = await buildDraft({
      order: { ...order, jobId, jobUrl: postingUrl }, orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns,
      fetchImpl, readPortalRequirements, log: quiet,
    });

    if (format === 'html') {
      expect(draft.channel).toMatchObject({ type: 'successfactors', applyUrl: module, via: 'successfactors' });
    } else {
      expect(draft.channel).toMatchObject({ type: 'unknown', document: true, applyUrl: '' });
      expect(draft.channel).not.toHaveProperty('via');
      expect(readPortalRequirements).not.toHaveBeenCalled();
    }
  });

  it('pre-reads Umantis requirements against the verified ATS vacancy route', async () => {
    const jobId = 'eoc-umantis-1153';
    const umantisPostingUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/1153/Description/4';
    const publishedPostingUrl = 'https://frontaliereticino.ch/it/lavoro/impiegato-amministrativo-eoc/';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING,
        url: publishedPostingUrl,
        applyUrl: umantisPostingUrl,
        title: 'Impiegato/a amministrativo',
        sourceLang: 'de-CH',
        titleByLocale: { it: 'Impiegato/a amministrativo', de: 'Sachbearbeiter/-in Verwaltung' },
      }), { status: 200 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url === publishedPostingUrl) {
        return new Response(`<main><h1>Impiegato/a amministrativo</h1><p>${'Posizione amministrativa presso EOC. '.repeat(30)}</p><button>Candidati ora</button></main>`, {
          status: 200, headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('', { status: 404 });
    });
    const readPortalRequirements = vi.fn(async () => ({ questions: [], documents: [] }));

    const draft = await buildDraft({
      order: { ...order, jobId, jobUrl: umantisPostingUrl, jobTitle: 'Impiegato/a amministrativo', companyName: 'EOC' },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl,
      readPortalRequirements, nowMs: Date.UTC(2026, 8, 30), log: quiet,
    } as any);

    expect(draft.job).toMatchObject({
      postingUrl: publishedPostingUrl,
      applyUrl: umantisPostingUrl,
      title: 'Impiegato/a amministrativo',
      sourceTitle: 'Sachbearbeiter/-in Verwaltung',
      postingTitle: 'Sachbearbeiter/-in Verwaltung',
      sourceLang: 'de-ch',
      titleByLocale: { it: 'Impiegato/a amministrativo', de: 'Sachbearbeiter/-in Verwaltung' },
    });
    expect(readPortalRequirements).toHaveBeenCalledWith(expect.objectContaining({
      applyUrl: umantisPostingUrl,
      postingUrl: umantisPostingUrl,
      job: expect.objectContaining({
      title: 'Impiegato/a amministrativo',
        sourceTitle: 'Sachbearbeiter/-in Verwaltung',
        titleByLocale: { it: 'Impiegato/a amministrativo', de: 'Sachbearbeiter/-in Verwaltung' },
      }),
    }));
  });

  it.each([
    { name: 'portal.handoff=posting_closed', portal: { questions: [], documents: [], handoff: 'posting_closed', portalContract: { currentUrl: 'https://www.coople.com/ch/jobs/de/id' } } },
    { name: 'portalContract.currentUrl=/ch/jobs/de/404', portal: { questions: [], documents: [], portalContract: { currentUrl: 'https://www.coople.com/ch/jobs/de/404' } } },
  ])('aborts draft with posting_closed when pre-read reports $name', async ({ portal }) => {
    const postingUrl = 'https://www.coople.com/ch/jobs/de/7b3bf1a3-8cd2-4d09-b3c4-76751698bce0';
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url === postingUrl) return new Response(`<main><p>${POSTING}</p><a href="${postingUrl}">Jetzt bewerben</a></main>`, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response('', { status: 404 });
    });
    const readPortalRequirements = vi.fn(async () => portal);

    await expect(buildDraft({
      order: { ...order, jobId: 'coople-7b3bf1a3', jobUrl: postingUrl, jobTitle: 'Mitarbeiter', companyName: 'Coople' },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl,
      readPortalRequirements, log: quiet,
    } as any)).rejects.toMatchObject({ eventType: 'posting_closed' });
  });

  it('keeps Job-Room’s public API formUrl ahead of the linked external advertisement', async () => {
    const id = 'eeeeeeee-ffff-4000-8111-222222222222';
    const jobId = `seco-jobroom-${id}`;
    const jobUrl = `https://www.job-room.ch/job-search/${id}`;
    const externalUrl = 'https://team.jobs/de/jobs/789';
    const formUrl = 'https://apply.acme.example/native/789';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const apiUrl = `https://www.job-room.ch/jobadservice/api/jobAdvertisements/${id}`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING, url: jobUrl, applyUrl: jobUrl,
        title: 'Infermiera', sourceLang: 'de',
        titleByLocale: { it: 'Infermiera', de: 'Pflegefachfrau Gesundheit' },
      }), { status: 200 });
      if (url === apiUrl) return new Response(JSON.stringify({
        jobContent: {
          externalUrl,
          applyChannel: { formUrl, emailAddress: null },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url === jobUrl) return new Response('<html><body><a href="https://apply.acme.example/native/789">Apply</a></body></html>', {
        status: 200, headers: { 'content-type': 'text/html' },
      });
      if (url === externalUrl) return new Response('<html><body><a href="https://apply.acme.example/discovered">Jetzt bewerben</a></body></html>', {
        status: 200, headers: { 'content-type': 'text/html' },
      });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      return new Response('', { status: 404 });
    });
    const prereadLaunch = vi.fn(async () => {
      throw new Error('verified Job-Room pre-read reached browser launch');
    });
    let actualPreread: Awaited<ReturnType<typeof readPortalRequirementsImpl>> | null = null;
    const readPortalRequirements = vi.fn(async (ctx: JobRoomPrereadContext) => {
      expect(ctx.job).toMatchObject({
        jobRoomAdvertisementIdentityStatus: 'verified',
        jobRoomAdvertisementId: id,
        jobRoomChannelResolved: true,
        publishedPostingUrl: jobUrl,
      });
      actualPreread = await readPortalRequirementsImpl({
        ...ctx,
        launch: prereadLaunch,
        portalReplay: true,
        resolvePublicHost: async () => true,
      });
      return actualPreread;
    });
    const draft = await buildDraft({
      order: { ...order, jobId, jobUrl, jobTitle: 'Infermiera', companyName: 'Ospedale' },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl,
      readPortalRequirements, nowMs: Date.UTC(2026, 8, 30), log: quiet,
    } as any);

    expect(draft.channel).toMatchObject({ type: 'employer_site', applyUrl: formUrl });
    expect(draft.job).toMatchObject({
      postingUrl: externalUrl,
      publishedPostingUrl: jobUrl,
      applyUrl: formUrl,
      sourceTitle: 'Pflegefachfrau Gesundheit',
      jobRoomAdvertisementIdentityStatus: 'verified',
      jobRoomAdvertisementId: id,
      jobRoomChannelResolved: true,
      jobRoomFormUrl: formUrl,
      jobRoomExternalUrl: externalUrl,
    });
    expect(readPortalRequirements).toHaveBeenCalledWith(expect.objectContaining({
      applyUrl: formUrl,
      postingUrl: externalUrl,
      job: expect.objectContaining({
        sourceTitle: 'Pflegefachfrau Gesundheit',
        publishedPostingUrl: jobUrl,
        jobRoomAdvertisementIdentityStatus: 'verified',
        jobRoomAdvertisementId: id,
        jobRoomChannelResolved: true,
      }),
    }));
    expect(actualPreread).not.toMatchObject({ handoff: 'posting_unbound' });
    expect(prereadLaunch).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledWith(apiUrl, expect.anything());
    expect(fetchImpl).not.toHaveBeenCalledWith(externalUrl, expect.anything());
  });

  it('does not pass a canonical fallback to Umantis pre-read when the vacancy id is unverified', async () => {
    const jobId = 'eoc-umantis-preread-unverified';
    const applyUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/1153/Application/New/4';
    const mismatchedPostingUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/1154/Description/4';
    const publishedPostingUrl = 'https://frontaliereticino.ch/it/lavoro/impiegato-amministrativo-eoc/';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING,
        url: publishedPostingUrl,
        applyUrl,
        titleByLocale: { it: 'Impiegato/a amministrativo' },
      }), { status: 200 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url === publishedPostingUrl) {
        return new Response(`<main><h1>Impiegato/a amministrativo</h1><p>${'Posizione amministrativa presso EOC. '.repeat(30)}</p><button>Candidati ora</button></main>`, {
          status: 200, headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('', { status: 404 });
    });
    const readPortalRequirements = vi.fn(async () => ({ questions: [], documents: [] }));

    await buildDraft({
      order: { ...order, jobId, jobUrl: mismatchedPostingUrl, jobTitle: 'Impiegato/a amministrativo', companyName: 'EOC' },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl,
      readPortalRequirements, nowMs: Date.UTC(2026, 8, 30), log: quiet,
    } as any);

    expect(readPortalRequirements).toHaveBeenCalledWith(expect.objectContaining({
      applyUrl,
      postingUrl: '',
    }));
  });

  it('drafts without the portal form when its pre-read fails: a diagnostic, never draft_failed (owner 2026-11-10)', async () => {
    // ECAM and Bank Cler, 2026-11-10: the reader aborted every request of a
    // generic employer page and the whole draft stopped at owner_takeover.
    // Whatever the reader does (hands off, rejects, throws synchronously),
    // the letter, the CV and the platform's answers are written, and the
    // form is read live by the submit run.
    const cases = [
      {
        reader: vi.fn(async () => ({ questions: [], documents: [], handoff: 'portal_reader_failed', readerError: 'net_failed' })),
        preRead: { status: 'unavailable', handoff: 'portal_reader_failed', readerError: 'net_failed' },
      },
      {
        reader: vi.fn(async () => { throw new ReferenceError('resolvePublicHost is not defined'); }),
        preRead: { status: 'unavailable', handoff: 'portal_reader_failed', readerError: 'code_error' },
      },
      {
        reader: vi.fn(() => { throw new Error('page.goto: net::ERR_FAILED at https://employer.example/jobs/1'); }),
        preRead: { status: 'unavailable', handoff: 'portal_reader_failed', readerError: 'net_failed' },
      },
      {
        reader: vi.fn(async () => ({ questions: [], documents: [], handoff: 'application_form_unreadable', readerError: 'Not A Class' })),
        preRead: { status: 'unavailable', handoff: 'application_form_unreadable' },
      },
    ];
    for (const { reader, preRead } of cases) {
      const draft = await buildDraft({
        order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
        codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(),
        readPortalRequirements: reader, nowMs: Date.UTC(2026, 8, 30), log: quiet,
      } as any);
      expect(reader).toHaveBeenCalledOnce();
      expect(draft).toMatchObject({ status: 'ready', round: 1, channel: { type: 'lever' } });
      expect(draft.portalPreRead).toEqual(preRead);
      expect(draft.coverLetter.text).toBeTruthy();
      // The rule questions are kept; nothing from the unread form is invented.
      expect(draft.questions.map((question: any) => question.id)).toEqual(['salary_expectation']);
      const { flow } = transition({ state: 'drafting', round: 1 } as any, { type: 'draft_ready' }, {
        order, draft, nowMs: Date.UTC(2026, 8, 30),
      });
      expect(flow.state).toBe('candidate_review');
      expect(flow.heldBy).not.toContain('draft_failed');
    }
  }, 180_000);

  it('records a pre-read that got through, with what it found', async () => {
    const reader = vi.fn(async () => ({ questions: [], documents: [] }));
    const draft = await buildDraft({
      order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(),
      readPortalRequirements: reader, nowMs: Date.UTC(2026, 8, 30), log: quiet,
    } as any);
    expect(draft.portalPreRead).toEqual({ status: 'read', questions: 0, documents: 0 });
  });

  it('classifies a published SuccessFactors job route even when the saved apply URL is stale', async () => {
    const postingUrl = 'https://career5.successfactors.eu/career/job/34525';
    const applyUrl = 'https://careers.helsana.ch/talentcommunity/apply/1426391333/?locale=de_DE';
    const page = `<html><body><h1>IT Management Assistenz (a) 80%</h1><p>${'IT Management Assistenz bei Helsana. '.repeat(30)}</p><a>Jetzt bewerben</a></body></html>`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) {
        return new Response(JSON.stringify({
          description: POSTING,
          url: postingUrl,
          applyUrl,
          titleByLocale: { de: 'IT Management Assistenz (a) 80%' },
          addressLocality: 'Dübendorf',
        }), { status: 200 });
      }
      if (url === postingUrl) return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response('', { status: 404 });
    });

    const draft = await buildDraft({
      order: { ...order, jobId: 'helsana-872317162e36', jobUrl: applyUrl, jobTitle: 'IT Management Assistenz (a) 80%', companyName: 'Helsana' },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl, nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });

    expect(draft.channel).toMatchObject({ type: 'successfactors', applyUrl: postingUrl, postingUrl });
  });

  it('rechecks the native posting when a saved ATS bookmark points to the wrong channel', async () => {
    const postingUrl = 'https://jobs.coopjobs.ch/posti-vacanti/impiegato-a/3a7435bb-c1f2-48ae-90ca-29e689e04a80';
    const savedApplyUrl = 'https://career2.successfactors.eu/career?company=Coop&career_ns=job_application&career_job_req_id=168494';
    const redirect = 'https://ohws.prospective.ch/public/v1/redirect/3a7435bb-c1f2-48ae-90ca-29e689e04a80/ats/';
    const pastaHrUrl = 'https://prod.pastahr.com/application/1eb40055-3f6a-4429-a92c-9ebbedc3c4aa';
    const page = `<main><h1>Impiegato / a – Interdiscount</h1><a title="Candidatura online" href="${redirect}">Candidatura online</a></main>`;
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) {
        return new Response(JSON.stringify({
          description: POSTING,
          url: postingUrl,
          applyUrl: savedApplyUrl,
          titleByLocale: { it: 'Impiegato / a' },
          addressLocality: 'Canobbio',
        }), { status: 200 });
      }
      if (url === postingUrl) return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === redirect) return new Response(null, { status: 303, headers: { location: pastaHrUrl } });
      return new Response('', { status: 404 });
    });

    const draft = await buildDraft({
      order: { ...order, jobId: 'interdiscount-3a7435bb-c1f', jobUrl: savedApplyUrl, jobTitle: 'Impiegato / a', companyName: 'Interdiscount' },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl, nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });

    expect(draft.job).toMatchObject({ postingUrl, applyUrl: pastaHrUrl });
    expect(draft.channel).toMatchObject({ type: 'pastahr', applyUrl: pastaHrUrl, postingUrl, via: 'prospective' });
    expect(fetchImpl).not.toHaveBeenCalledWith(savedApplyUrl, expect.anything());
  });

  it('writes an apprenticeship’s subject from the trade, and the fact gate reads that subject as a name', async () => {
    const draft = await buildDraft({
      order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch({ title: 'Apprendista impiegato/a di commercio AFC' }), nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });
    expect(draft.candidateType.type).toBe('apprentice');
    expect(draft.coverLetter.subject).toBe('Candidatura per un posto di tirocinio come impiegato/a di commercio AFC');
    expect(draft.applicationEmail.subject).toBe('Candidatura per un posto di tirocinio come impiegato/a di commercio AFC – Maria Rossi');
    // «AFC» in the subject is the trade's, not a diploma the CV must show: only the invented «7 anni» is flagged.
    expect(draft.factCheck).toMatchObject({ ok: true, unsupported: [] });
    expect(draft.coverLetter.text).not.toContain('7 anni');
  });

  it('writes the next round from the candidate as corrected on the review page', async () => {
    const codex = fakeCodex();
    const flow = { round: 2, answers: { work_permit: 'G' }, formOverrides: { languages: 'Deutsch C1', workPermit: 'B', salary: 'CHF 90000' } };
    const draft = await buildDraft({
      order, orderId: ORDER_ID, flow, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex, bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });
    const promptFor = (schema: unknown) => (codex.mock.calls as any[]).find(([request]) => schema === MATCH_SCHEMA ? isMatchSchema(request.schema) : request.schema === schema)[0].prompt;
    for (const schema of [MATCH_SCHEMA, DOCUMENTS_SCHEMA]) {
      expect(promptFor(schema)).toContain('Deutsch C1');
      expect(promptFor(schema)).toContain('"work_permit":"B"');
    }
    expect(draft.profile).toMatchObject({ languages: [{ language: 'Deutsch C1', level: '' }], workPermit: 'B' });
    // The corrected salary answers the question the posting asks.
    expect(draft.questions.map((question: any) => question.id)).not.toContain('salary_expectation');
    // The field's legacy «B» is the status the candidate chose (P4): every prompt and the gate read it.
    expect(draft.profile.permitStatus).toBe('permit_b');
    expect(draft.factSources.permitStatus).toBe('permit_b');
    expect(promptFor(DOCUMENTS_SCHEMA)).toContain('"swissPermit":{"status":"permit_b","name":"permesso di dimora (B)"}');
  });

  it('reuses a profile read by this version, normalized; a profile read before the kinds of experience is read again', async () => {
    const run = (previousDraft: any) => {
      const codex = fakeCodex();
      return buildDraft({
        order, orderId: ORDER_ID, flow: { round: 2, answers: {} }, previousDraft, cvBuffer: cvPdf(), cvType: 'pdf',
        codex, bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
      }).then((draft) => ({ draft, calls: codex.mock.calls.length }));
    };
    const { draft: first } = await run(null);
    const reused = await run({ ...first, profile: { ...first.profile, fullName: '  Maria   Rossi  ' } });
    // Match, documents and tailored CV only: profile and requirements are reused.
    // …and the one repair of the letter the gate stops («7 anni»), in every run of this fake.
    expect(reused.calls).toBe(4);
    expect(reused.draft.profile.fullName).toBe('Maria Rossi');
    const { aptitudeTests, recognitions, projects, interests, references, drivingLicence, ...older } = first.profile;
    const reread = await run({ ...first, profile: { ...older, experience: older.experience.map(({ kind, ...role }: any) => role) } });
    expect(reread.calls).toBe(6);
    // A CV text read before a fix of the reading (2026-10-07: the boxes of a PDF glued together) is read again.
    expect(first.cvTextVersion).toBe(CV_TEXT_VERSION);
    const { cvTextVersion, ...unversioned } = first;
    expect((await run(unversioned)).calls).toBe(6);
    expect((await run({ ...first, cvTextVersion: CV_TEXT_VERSION - 1 })).calls).toBe(6);
  });

  it('writes once more the texts the fact gate stops, told what the gate did not find, and keeps only a better version', async () => {
    // A real order of 2026-10-07: every warning stopped the draft at the owner with no clock, and most were a
    // rule of the prompt the model had missed (a job title translated). The gate stays as strict.
    const LETTER = { salutation: 'Gentili Signore e Signori,', closing: 'Cordiali saluti' };
    const documents = (paragraphs: string[]) => ({
      coverLetter: { ...LETTER, paragraphs }, emailSubject: 'Candidatura infermiera', emailBody: 'in allegato CV e lettera.',
      motivationShort: 'Mi motiva il lavoro di reparto.', whyCompany: 'Ospedale di riferimento.',
    });
    const backed = 'Dal 2018 al 2023 ho lavorato in un reparto da 24 letti e ridotto gli errori del 15%.';
    const draftWith = async (repair: (request: any) => any) => {
      const base = fakeCodex();
      const codex = vi.fn(async (request: any) => (request.schema === DOCUMENTS_SCHEMA && request.prompt.includes('"factCheckFindings"') ? repair(request) : base(request)));
      const draft = await buildDraft({
        order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
        codex, bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
      });
      return { draft, letters: (codex.mock.calls as any[]).map(([request]) => request).filter((request) => request.schema === DOCUMENTS_SCHEMA) };
    };

    // The repair leaves the invented figure out: the draft no longer stops at the owner.
    const fixed = await draftWith(() => documents([backed]));
    expect(fixed.draft.factCheck).toMatchObject({ ok: true, unsupported: [] });
    expect(fixed.draft.factRepair).toEqual({ before: 1, after: 0 });
    expect(fixed.draft.coverLetter.text).not.toContain('7 anni');
    expect(evaluateRedFlags(fixed.draft).owner).not.toContain('fact_check');
    // Asked once, with the gate's own finding and a shorter time than a first writing; the first call has none.
    expect(fixed.letters).toHaveLength(2);
    expect(fixed.letters[0].prompt).not.toContain('"factCheckFindings"');
    expect(fixed.letters[1].prompt).toContain('"factCheckFindings":[{"field":"coverLetter","kind":"number","token":"7"');
    expect(fixed.letters[1].timeoutMs).toBeLessThan(fixed.letters[0].timeoutMs);
    // The findings are no words of the candidate: they back no fact (flow.feedback would).
    expect(fixed.draft.factSources.answers).not.toContain('7');

    // If rewriting still invents facts, keep verified paragraphs and remove
    // the unsupported claims. The complete fact gate must then pass.
    const same = await draftWith(() => documents([backed, 'Ho 7 anni di esperienza.']));
    expect(same.draft.factRepair).toMatchObject({ before: 1, after: 0, method: 'verified_paragraphs' });
    expect(same.draft.factCheck).toMatchObject({ ok: true, unsupported: [] });
    expect(same.draft.coverLetter.text).toContain('dal 2018 al 2023 ho lavorato in un reparto da 24 letti e ridotto gli errori del 15\u00a0%.');
    expect(same.draft.coverLetter.text).not.toContain('7 anni');
    const worse = await draftWith(() => documents([backed, 'Ho 7 anni di esperienza con 99 colleghi.']));
    expect(worse.draft.factCheck).toMatchObject({ ok: true, unsupported: [] });
    expect(worse.draft.coverLetter.text).not.toContain('99 colleghi');
    expect(evaluateRedFlags(worse.draft).owner).not.toContain('fact_check');
    for (const repair of [() => { throw new Error('broker timed out'); }, () => documents([])]) {
      const fallback = await draftWith(repair);
      expect(fallback.draft).toMatchObject({ status: 'ready', factCheck: { ok: true, unsupported: [] }, factRepair: { before: 1, after: 0 } });
    }
  });

  it('writes the tailored CV once more when its gate stops it, instead of dropping it for the original', async () => {
    // A real draft of 2026-10-07: the summary named the posting's company, the gate read it as an employer the
    // candidate never had, and the whole tailored CV was dropped.
    const draftWith = async (repairSummary: string | Error) => {
      const base = fakeCodex();
      const codex = vi.fn(async (request: any) => {
        if (request.schema !== TAILORED_CV_SCHEMA) return base(request);
        const answer = await base(request);
        if (!request.prompt.includes('"factCheckFindings"')) return { ...answer, summary: 'Infermiera che si candida al ruolo presso Clinica Inventata.' };
        if (repairSummary instanceof Error) throw repairSummary;
        return { ...answer, summary: repairSummary };
      });
      const bucket = fakeBucket();
      const draft = await buildDraft({
        order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
        codex, bucket, runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
      });
      return { draft, bucket, cvs: (codex.mock.calls as any[]).map(([request]) => request).filter((request) => request.schema === TAILORED_CV_SCHEMA) };
    };
    const fixed = await draftWith('Infermiera con esperienza in reparto.');
    expect(fixed.draft.tailoredCv).toMatchObject({ status: 'ready', repaired: true });
    expect(fixed.bucket.files.has(fixed.draft.tailoredCv.pdfKey)).toBe(true);
    expect(fixed.cvs).toHaveLength(2);
    expect(fixed.cvs[1].prompt).toContain('"factCheckFindings":[{"field":"tailoredCv","kind":"employer","token":"Clinica Inventata"');
    // A repair the gate still stops, or that does not come: the original CV is sent, as before.
    for (const repair of ['Infermiera che si candida presso Clinica Inventata.', new Error('broker timed out')]) {
      const dropped = await draftWith(repair);
      expect(dropped.draft.tailoredCv).toMatchObject({ status: 'fact_check_failed', unsupported: [expect.objectContaining({ kind: 'employer', token: 'Clinica Inventata' })] });
      expect(dropped.draft.status).toBe('ready');
    }
  });

  it('stays inside the job’s 120 minutes when every Codex call takes all the time it is given, both repairs included', async () => {
    // The capacity of a draft run (review of #12244), measured on a clock of the test's own: a call ends when
    // its timeout does, calls made together run together, and the clock moves on only while the draft waits.
    const slowest = (answers: (request: any) => Promise<any>) => {
      let now = 0;
      let pump: ReturnType<typeof setTimeout> | null = null;
      const waiting: Array<{ end: number; done: () => void }> = [];
      const next = () => {
        if (pump) clearTimeout(pump);
        pump = setTimeout(() => {
          pump = null;
          if (!waiting.length) return;
          waiting.sort((first, second) => first.end - second.end);
          const call = waiting.shift()!;
          now = call.end;
          call.done();
          next();
        }, 25);
      };
      const codex = vi.fn(async (request: any) => {
        const answer = await answers(request);
        await new Promise<void>((done) => { waiting.push({ end: now + request.timeoutMs, done }); next(); });
        return answer;
      });
      return { codex, elapsedMs: () => now };
    };
    const run = async (repairs: boolean) => {
      const base = fakeCodex();
      const clock = slowest(async (request: any) => {
        const answer = await base(request);
        // Without repairs: a letter the gate passes. With: a letter and a tailored CV it stops, twice each.
        if (!repairs && request.schema === DOCUMENTS_SCHEMA) return { ...answer, coverLetter: { ...answer.coverLetter, paragraphs: [answer.coverLetter.paragraphs[0]] } };
        if (repairs && request.schema === TAILORED_CV_SCHEMA) return { ...answer, summary: 'Infermiera che si candida presso Clinica Inventata.' };
        return answer;
      });
      const draft = await buildDraft({
        order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
        codex: clock.codex, bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
      });
      return { draft, elapsedMs: clock.elapsedMs(), calls: clock.codex.mock.calls.length };
    };
    const MINUTE = 60_000;
    // Profile ∥ requirements, match ∥ tailored CV, documents: three half hours in a row, as before the repairs.
    const baseline = await run(false);
    expect(baseline.draft.factRepair).toBeUndefined();
    expect(baseline).toMatchObject({ calls: 5, elapsedMs: 90 * MINUTE });
    // Both repairs asked for, and both in vain: ten minutes more, never the two in a row.
    const worst = await run(true);
    expect(worst.draft.factRepair).toMatchObject({ before: 1, after: 0, method: 'verified_paragraphs' });
    expect(worst.draft.tailoredCv.status).toBe('fact_check_failed');
    expect(worst).toMatchObject({ calls: 7, elapsedMs: 100 * MINUTE });
    expect(worst.elapsedMs).toBeLessThanOrEqual(120 * MINUTE);
  });

  it('does not stop at the owner a seasonal job on Workday that is open: its age is no ghost sign', async () => {
    // A real order of 2026-10-07: «Weihnachtsaushilfe», published two months before, a generic text, and a page
    // read «expired» (Workday's empty shell). «Suspicious» held the draft at the owner with no clock.
    const jobUrl = 'https://acme.wd3.myworkdayjobs.com/en-US/Careers/job/Lugano/Weihnachtsaushilfe_R15163';
    const fetchImpl = (title: string) => vi.fn(async (url: string, init: any = {}) => {
      if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) {
        if (init.method === 'HEAD') return new Response(null, { status: 200 });
        return new Response(JSON.stringify({
          description: POSTING, applyUrl: jobUrl, titleByLocale: { it: 'Aiuto', de: title }, addressLocality: 'Lugano',
          datePosted: '2026-07-29', postingDateSource: 'reported',
        }), { status: 200 });
      }
      if (url.includes('/wday/cxs/acme/Careers/job/')) return new Response(JSON.stringify({ jobPostingInfo: { canApply: true, posted: true } }), { status: 200 });
      return new Response('<html><body><div id="root"></div></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    });
    const vague = () => {
      const codex = fakeCodex();
      return vi.fn(async (request: any) => {
        const answer = await codex(request);
        return request.schema === REQUIREMENTS_SCHEMA ? { ...answer, legitimacy: { specificity: 'vague', contradictions: [], contractorQuote: '', aiDirectedQuote: '', rolling: false } } : answer;
      });
    };
    const draftOf = (title: string) => buildDraft({
      order: { ...order, jobUrl }, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: vague(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fetchImpl(title), nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });
    const seasonal = await draftOf('Weihnachtsaushilfe (m/w/d)');
    expect(seasonal.liveness).toMatchObject({ result: 'active', code: 'ats_api_open' });
    expect(seasonal.legitimacy).toMatchObject({ tier: 'caution', ageDays: 63 });
    expect(seasonal.legitimacy.signals.map((signal: any) => `${signal.key}:${signal.weight}`)).toEqual(expect.arrayContaining(['age:neutral', 'apply_open:positive', 'vague:concerning']));
    expect(seasonal.legitimacy.notes.map((note: any) => note.key)).toContain('seasonal');
    expect(evaluateRedFlags(seasonal).owner).not.toContain('legitimacy');
    // The same posting for a job of every season is still the owner's to look at.
    const yearRound = await draftOf('Verkaufsberater (m/w/d)');
    expect(yearRound.legitimacy.tier).toBe('suspicious');
    expect(evaluateRedFlags(yearRound).owner).toContain('legitimacy');
  });

  it('keeps on the next round’s tailored CV the photo the candidate gave on the review page', async () => {
    const bucket = fakeBucket();
    await bucket.file(`assisted-application-uploads/${ORDER_ID}/photo-1.png`).save(PNG_1X1);
    const draft = await buildDraft({
      order, orderId: ORDER_ID, flow: { round: 2, answers: {}, photo: { key: `assisted-application-uploads/${ORDER_ID}/photo-1.png`, detectedType: 'png' } },
      previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf', codex: fakeCodex(), bucket, runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });
    expect(draft.tailoredCv).toMatchObject({ status: 'ready', photo: true, renderer: 'typst' });
    expect(await pdfPaintsImage(bucket.files.get(draft.tailoredCv.pdfKey)!)).toBe(true);
  }, 60_000);

  it('deletes the previous round’s tailored CV that carried the photo once the next draft replaces it', async () => {
    const bucket = fakeBucket();
    const photo = { key: `assisted-application-uploads/${ORDER_ID}/photo-1.png`, detectedType: 'png' };
    await bucket.file(photo.key).save(PNG_1X1);
    const store = createMemoryFirestore();
    const orderRef = store.db.collection('assisted_applications').doc(ORDER_ID);
    const build = (round: number) => buildDraft({
      order, orderId: ORDER_ID, flow: { round, answers: {}, photo }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket, runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });
    const first = await build(1);
    await writeDraft({ orderRef, bucket, draft: first, previousDraft: null });
    const next = await build(2);
    await writeDraft({ orderRef, bucket, draft: next, previousDraft: first });
    expect(store.read(`assisted_applications/${ORDER_ID}/ai_drafts/current`).tailoredCv.pdfKey).toBe(next.tailoredCv.pdfKey);
    // Only the PDF the draft names carries the photo: taken back on the review page, it leaves none behind.
    const withPhoto: string[] = [];
    for (const [key, bytes] of bucket.files) if (key.endsWith('.pdf') && await pdfPaintsImage(bytes)) withPhoto.push(key);
    expect(withPhoto).toEqual([next.tailoredCv.pdfKey]);

    // A PDF without the photo (none given, or the standard-font writer) is not this rule's: it stays for the purge.
    for (const tailoredCv of [{ renderer: 'typst' }, { renderer: 'legacy', photo: true }]) {
      const key = `assisted-application-uploads/${ORDER_ID}/ai-cv-r1-${tailoredCv.renderer}.pdf`;
      await bucket.file(key).save(cvPdf());
      await writeDraft({ orderRef, bucket, draft: next, previousDraft: { tailoredCv: { status: 'ready', pdfKey: key, ...tailoredCv } } });
      expect(bucket.files.has(key)).toBe(true);
    }

    // A delete that fails is logged; the draft (here a round whose tailored CV failed) is written all the same.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // On GitHub Actions the runner's summary() would append this line to the tests job's own summary page.
    vi.stubEnv('GITHUB_STEP_SUMMARY', '');
    const failing = { file: (key: string) => ({ ...bucket.file(key), delete: async () => { throw new Error('storage unavailable'); } }) };
    try {
      await writeDraft({ orderRef, bucket: failing, draft: { ...next, round: 3, tailoredCv: { status: 'failed', language: 'it' } }, previousDraft: next });
      expect(store.read(`assisted_applications/${ORDER_ID}/ai_drafts/current`)).toMatchObject({ round: 3, tailoredCv: { status: 'failed' } });
      expect(bucket.files.has(next.tailoredCv.pdfKey)).toBe(true);
      expect(log.mock.calls.map(([line]) => String(line))).toContain('[assisted-application] superseded tailored cv not deleted: storage unavailable');
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it('records the photo only when the PDF carries it: never with the standard-font writer', async () => {
    const bucket = fakeBucket();
    await bucket.file(`assisted-application-uploads/${ORDER_ID}/photo-1.png`).save(PNG_1X1);
    vi.stubEnv('ASSISTED_APPLICATION_PDF_RENDERER', 'legacy');
    try {
      const draft = await buildDraft({
        order, orderId: ORDER_ID, flow: { round: 2, answers: {}, photo: { key: `assisted-application-uploads/${ORDER_ID}/photo-1.png`, detectedType: 'png' } },
        previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf', codex: fakeCodex(), bucket, runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
      });
      expect(draft.tailoredCv).toMatchObject({ status: 'ready', renderer: 'legacy' });
      expect(draft.tailoredCv).not.toHaveProperty('photo');
      expect(await pdfPaintsImage(bucket.files.get(draft.tailoredCv.pdfKey)!)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it('stops before any Codex call when the posting is closed', async () => {
    const codex = fakeCodex();
    await expect(buildDraft({
      order, orderId: ORDER_ID, flow: { round: 1 }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex, bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch({ employerStatus: 404 }), log: quiet,
    })).rejects.toMatchObject({ eventType: 'posting_closed' });
    expect(codex).not.toHaveBeenCalled();
    expect(new DraftAbort('draft_failed', 'x').eventType).toBe('draft_failed');
  });

  it('forwards accounts, knowledge, cvText, and temporary upload files to portal pre-read and cleans up afterwards', async () => {
    const accounts = { load: vi.fn(async () => null) };
    const knowledge = { read: vi.fn(async () => null) };
    let seenCvPath = '';
    let existedDuringRead = false;
    const readPortalRequirements = vi.fn(async (ctx: any) => {
      seenCvPath = String(ctx?.files?.cv || '');
      existedDuringRead = Boolean(seenCvPath && existsSync(seenCvPath));
      return { questions: [], documents: [] };
    });

    const draft = await buildDraft({
      order: { ...order, candidateAlias: { active: true, address: 'c-wd23456789@candidature.frontaliereticino.ch' } },
      orderId: ORDER_ID,
      flow: { round: 1, answers: {} },
      previousDraft: null,
      cvBuffer: cvPdf(),
      cvType: 'pdf',
      codex: fakeCodex(),
      bucket: fakeBucket(),
      runKey: KEY,
      resolve: publicDns,
      fetchImpl: fakeFetch(),
      accounts,
      knowledge,
      readPortalRequirements,
      nowMs: Date.UTC(2026, 8, 30),
      log: quiet,
    } as any);

    expect(draft.status).toBe('ready');
    expect(readPortalRequirements).toHaveBeenCalledWith(expect.objectContaining({
      accounts,
      knowledge,
      cvText: expect.stringContaining('Maria'),
      files: expect.objectContaining({ cv: expect.stringMatching(/\.pdf$/) }),
    }));
    expect(existedDuringRead).toBe(true);
    expect(existsSync(seenCvPath)).toBe(false);
  });
});

describe('submit mode', () => {
  const baseDraft = {
    status: 'ready', round: 1, language: 'it', profile: { fullName: 'Maria Rossi' },
    coverLetter: { text: 'Gentili Signori,\n\nDal 2018 al 2023.\n\nSaluti' },
    applicationEmail: { to: 'hr@ospedale.ch', subject: 'Candidatura', body: 'In allegato CV e lettera.' },
    coverLetterPdfKey: `assisted-application-uploads/${ORDER_ID}/ai-cover-letter.pdf`,
    factSources: { text: CV_LINES.join('\n'), posting: POSTING, order: '' },
    questions: [{ id: 'salary_expectation', required: true }],
    formAnswers: [],
    channel: { type: 'email', email: 'hr@ospedale.ch', applyUrl: '' },
    job: { applyUrl: '' },
  };

  it('sends the e-mail application through Maileroo with both attachments and routes replies through the active alias', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo', messageId: 'm1' }] }));
    const candidateAlias = 'case-21280@candidature.frontaliereticino.ch';
    const event = await submitApplication({
      order: { ...order, candidateAlias: { active: true, address: candidateAlias } },
      orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: baseDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    // Maileroo replaces our Message-ID. Do not reference an ID the employer never received.
    expect(event).toMatchObject({ type: 'submit_succeeded', channel: 'email', followup: { to: 'hr@ospedale.ch', subject: 'Candidatura' } });
    expect(event.followup.messageId).toBeNull();
    const [[items, options]] = sendCascade.mock.calls as any;
    expect(options).toEqual({ delayMs: 0, forceProvider: ['maileroo', 'resend'] });
    expect(items[0].payload).toMatchObject({ to: ['hr@ospedale.ch'], replyTo: candidateAlias, from: '"Maria Rossi via Frontaliere Ticino" <valerie@frontaliereticino.ch>' });
    expect(items[0].payload.attachments.map((item: any) => item.filename)).toEqual(['CV_Maria_Rossi.pdf', 'Lettera_di_presentazione_Maria_Rossi.pdf']);
    // Sent in the candidate's name: no rewritten links, no open pixel.
    expect(items[0].payload).toMatchObject({ tracking: false, openTracking: false });
  });

  it('sends one dossier when the switch asks for it, never to an apprentice', async () => {
    const sent = async (candidateType: unknown) => {
      const bucket = fakeBucket();
      await bucket.file(baseDraft.coverLetterPdfKey).save(cvPdf());
      const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'resend', messageId: 'm1' }] }));
      await submitApplication({
        order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: { ...baseDraft, candidateType }, cvBuffer: cvPdf(), cvType: 'pdf',
        bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
      });
      return (sendCascade.mock.calls as any)[0][0][0].payload.attachments.map((item: any) => item.filename);
    };
    const previous = process.env.ASSISTED_APPLICATION_DOSSIER_MODE;
    process.env.ASSISTED_APPLICATION_DOSSIER_MODE = 'single';
    try {
      expect(await sent({ type: 'qualified', sector: 'health' })).toEqual(['Dossier_di_candidatura_Maria_Rossi.pdf']);
      expect(await sent({ type: 'first_job', sector: 'health' })).toEqual(['Dossier_di_candidatura_Maria_Rossi.pdf']);
      const separate = ['CV_Maria_Rossi.pdf', 'Lettera_di_presentazione_Maria_Rossi.pdf'];
      expect(await sent({ type: 'apprentice', sector: 'it' })).toEqual(separate);
      expect(await sent('apprentice')).toEqual(separate);
      expect(await sent(undefined)).toEqual(separate);
    } finally {
      if (previous === undefined) delete process.env.ASSISTED_APPLICATION_DOSSIER_MODE;
      else process.env.ASSISTED_APPLICATION_DOSSIER_MODE = previous;
    }
  });

  it('a dry run prepares the e-mail, keeps it encrypted next to the order, and sends nothing', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const sendCascade = vi.fn();
    const event = await submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: baseDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet, dryRun: true,
    });
    expect(event).toEqual({ type: 'dry_run_ready', channel: 'email' });
    expect(sendCascade).not.toHaveBeenCalled();
    expect([...bucket.files.keys()].some((key) => key.includes('dry-run-email'))).toBe(true);
  });

  it('fills the portal form with the corrections the candidate made on the review page', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const portalDraft = { ...baseDraft, channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' } };
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));
    await submitApplication({
      order, orderId: ORDER_ID, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      flow: { answers: { salary_expectation: 'CHF 80k' }, formOverrides: { firstName: 'Maria Luisa', lastName: 'Rossi', phone: '+41 91 000 00 00', location: 'Varese' } },
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet, codex: vi.fn(), portalRunner: runner,
    });
    const [[ctx]] = runner.mock.calls as any;
    expect(ctx.candidate.identity).toMatchObject({ fullName: 'Maria Luisa Rossi', firstName: 'Maria Luisa', lastName: 'Rossi', phone: '+41 91 000 00 00', location: 'Varese' });
    expect(ctx.files.cv).toMatch(/CV_Maria_Luisa_Rossi\.pdf$/);
  });

  it('uses the published posting URL for liveness and the SuccessFactors runner when the order URL is stale', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const applyUrl = 'https://jobs.six-group.com/talentcommunity/apply/1448418433/?locale=en_US';
    const postingUrl = 'https://jobs.six-group.com/job/Zurich-Senior-IT-Manager/1448418433/';
    const portalDraft = {
      ...baseDraft,
      job: { title: 'Senior IT Manager - CIO Office', postingUrl, applyUrl },
      channel: { type: 'successfactors', applyUrl, postingUrl: applyUrl, host: 'jobs.six-group.com', requiresAccount: false },
    };
    const fetchImpl = fakeFetch();
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));
    await submitApplication({
      order: { ...order, jobUrl: applyUrl }, orderId: ORDER_ID, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });

    expect(runner).toHaveBeenCalledWith(expect.objectContaining({ applyUrl, postingUrl }));
    expect(fetchImpl).toHaveBeenCalledWith(postingUrl, expect.objectContaining({ redirect: 'manual' }));
  });

  it('uses the published Job-Room listing for draft and submit liveness while retaining the external target', async () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const jobId = `seco-jobroom-${id}`;
    const jobUrl = `https://www.job-room.ch/job-search/${id}`;
    const apiUrl = `https://www.job-room.ch/jobadservice/api/jobAdvertisements/${id}`;
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const externalUrl = 'https://team.jobs/de/jobs/123';
    const postingPageRequests: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING, url: jobUrl, applyUrl: jobUrl, titleByLocale: { it: 'Infermiera di reparto' },
      }), { status: 200 });
      if (url === apiUrl) return new Response(JSON.stringify({
        jobContent: { externalUrl, applyChannel: {} },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url === jobUrl || url === externalUrl) {
        postingPageRequests.push(url);
        return new Response('<html><body><h1>Posto aperto</h1><p>Informazioni sul posto di lavoro.</p></body></html>', {
          status: 200, headers: { 'content-type': 'text/html' },
        });
      }
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      return new Response('', { status: 404 });
    });

    const draft = await buildDraft({
      order: { ...order, jobId, jobUrl, jobTitle: 'Infermiera di reparto', companyName: 'Ospedale Esempio' },
      orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl,
      nowMs: Date.UTC(2026, 8, 30), log: quiet,
    });

    expect(postingPageRequests[0]).toBe(jobUrl);
    expect(draft.job).toMatchObject({ postingUrl: externalUrl, publishedPostingUrl: jobUrl, applyUrl: externalUrl });
    await expect(resolvePublishedPostingAddressOf(draft, { ...order, jobId, jobUrl }, {
      fetchImpl, resolve: publicDns,
    })).resolves.toBe(jobUrl);
  });

  it('keeps the verified Umantis vacancy URL for portal matching when liveness uses the published page', async () => {
    const jobId = 'eoc-umantis-1153';
    const umantisPostingUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/1153/Description/4';
    const publishedPostingUrl = 'https://frontaliereticino.ch/it/lavoro/impiegato-amministrativo-eoc/';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING,
        url: publishedPostingUrl,
        applyUrl: umantisPostingUrl,
        titleByLocale: { it: 'Impiegato/a amministrativo' },
      }), { status: 200 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url === publishedPostingUrl) {
        return new Response(`<main>${'Impiegato amministrativo EOC. '.repeat(30)}<a>Candidati ora</a></main>`, {
          status: 200, headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('', { status: 404 });
    });
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));

    const event = await submitApplication({
      order: { ...order, jobId, jobUrl: umantisPostingUrl, jobTitle: 'Impiegato/a amministrativo', companyName: 'EOC' },
      orderId: ORDER_ID,
      draft: {
        ...baseDraft,
        job: { ...baseDraft.job, title: 'Impiegato/a amministrativo', postingUrl: umantisPostingUrl, applyUrl: umantisPostingUrl },
        channel: { type: 'umantis', applyUrl: umantisPostingUrl, postingUrl: umantisPostingUrl },
      },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns,
      fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });

    expect(event).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    expect(runner).toHaveBeenCalledWith(expect.objectContaining({
      applyUrl: umantisPostingUrl,
      postingUrl: umantisPostingUrl,
      channelType: 'umantis',
    }));
    expect(fetchImpl.mock.calls.map(([url]) => url)).toContain(publishedPostingUrl);
  });

  it('withholds the published fallback from submit when the Umantis vacancy id does not match', async () => {
    const jobId = 'eoc-umantis-submit-unverified';
    const applyUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/1153/Application/New/4';
    const mismatchedPostingUrl = 'https://recruitingapp-2761.umantis.com/Vacancies/1154/Description/4';
    const publishedPostingUrl = 'https://frontaliereticino.ch/it/lavoro/impiegato-amministrativo-eoc/';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING,
        url: publishedPostingUrl,
        applyUrl,
        titleByLocale: { it: 'Impiegato/a amministrativo' },
      }), { status: 200 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url === publishedPostingUrl) {
        return new Response(`<main>${'Impiegato amministrativo EOC. '.repeat(30)}<a>Candidati ora</a></main>`, {
          status: 200, headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('', { status: 404 });
    });
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));

    const event = await submitApplication({
      order: { ...order, jobId, jobUrl: publishedPostingUrl, jobTitle: 'Impiegato/a amministrativo', companyName: 'EOC' },
      orderId: ORDER_ID,
      draft: {
        ...baseDraft,
        job: { ...baseDraft.job, title: 'Impiegato/a amministrativo', postingUrl: publishedPostingUrl, applyUrl },
        channel: { type: 'umantis', applyUrl, postingUrl: mismatchedPostingUrl },
      },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns,
      fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });

    expect(event).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    expect(runner).toHaveBeenCalledWith(expect.objectContaining({ applyUrl, postingUrl: '' }));
  });

  it('resolves a required portal age question from the CV before the submit gate', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const portalDraft = {
      ...baseDraft,
      profile: { ...baseDraft.profile, dateOfBirth: '13.11.2001' },
      questions: [{ id: 'portal_hai_meno_di_26_anni', source: 'portal', question: 'Hai meno di 26 anni?', required: true, type: 'choice', options: ['Sì', 'No'] }],
      channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' },
    };
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));
    const event = await submitApplication({
      order, orderId: ORDER_ID, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet, codex: vi.fn(), portalRunner: runner,
    });
    expect(event).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    const [[ctx]] = runner.mock.calls as any;
    expect(ctx.candidate.portalQuestionsAnswered).toEqual([{ question: 'Hai meno di 26 anni?', answer: 'Sì', source: 'profile' }]);
  });

  it('defers a stale portal question to the live runner so it can recover field context', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const portalDraft = {
      ...baseDraft,
      questions: [{ id: 'portal_cap', source: 'portal', question: 'CAP', required: true, type: 'text', options: [] }],
      channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' },
    };
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));
    const event = await submitApplication({
      order, orderId: ORDER_ID, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet, codex: vi.fn(), portalRunner: runner,
    });
    expect(event).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('resolves a legacy Helsana submit from published detail when the saved apply URL is retired', async () => {
    const jobId = 'helsana-872317162e36';
    const postingUrl = 'https://careers.helsana.ch/job/it-management-assistenz-a-80-helsana-dubendorf-stettbach-homeoff/1426391333/';
    const staleApplyUrl = 'https://careers.helsana.ch/talentcommunity/apply/1426391333/?locale=de_DE';
    const successFactorsUrl = 'https://career5.successfactors.eu/career?company=Helsana&career_job_req_id=34525&lang=de_DE&career_ns=job_application';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const page = `<html><body><h1>IT Management Assistenz (a) 80%</h1><p>${'IT Management Assistenz bei Helsana. '.repeat(30)}</p><a>Jetzt bewerben</a><script>j2w.init({ ssoCompanyId: 'Helsana', ssoUrl: 'https://career5.successfactors.eu', locale: 'de_DE' }); j2w.Apply.init({ applyWithLinkedIn2Config: { internalId: '34525-de_DE' } });</script></body></html>`;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      calls.push(`${init.method || 'GET'} ${url}`);
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING,
        applyUrl: staleApplyUrl,
        slugByLocale: { de: 'it-management-assistenz-a-80-helsana-dubendorf-stettbach-homeoff' },
      }), { status: 200 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url === postingUrl && init.method === 'HEAD') return new Response(null, { status: 200 });
      if (url === postingUrl) return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === staleApplyUrl) return new Response(null, { status: 301, headers: { location: '/' } });
      return new Response('', { status: 404 });
    });
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));

    const event = await submitApplication({
      order: { ...order, jobId, jobUrl: staleApplyUrl, jobTitle: 'IT Management Assistenz (a) 80%', companyName: 'Helsana' },
      orderId: ORDER_ID,
      draft: { ...baseDraft, channel: { type: 'employer_site', applyUrl: staleApplyUrl, host: 'careers.helsana.ch', requiresAccount: false }, job: { applyUrl: staleApplyUrl } },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns,
      fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });

    expect(event).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    expect(runner).toHaveBeenCalledTimes(1);
    expect((runner.mock.calls as any)[0][0]).toMatchObject({ applyUrl: successFactorsUrl, postingUrl, channelType: 'successfactors' });
    expect((runner.mock.calls as any)[0][0].postingRouteProof).toEqual({
      via: 'successfactors',
      applyUrl: successFactorsUrl,
      postingUrl,
    });
    expect(calls).toContain(`GET ${postingUrl}`);
    expect(calls.some((call) => call.endsWith(staleApplyUrl))).toBe(false);
  });

  // Coop, 2026-10-02: jobs.coopjobs.ch → Prospective.ch redirect → SAP SuccessFactors.
  it('starts Coop on SuccessFactors and checks the posting, not the ATS sign-in, for liveness', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const posting = 'https://jobs.coopjobs.ch/offene-stellen/baecker/20d53107-db26-4a35-8f4c-b4d15bb4bb31';
    const redirect = 'https://ohws.prospective.ch/public/v1/redirect/20d53107-db26-4a35-8f4c-b4d15bb4bb31/ats/';
    const ats = 'https://career2.successfactors.eu/career?company=Coop&career_ns=job_application&career_job_req_id=170044';
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      calls.push(`${init.method || 'GET'} ${url}`);
      if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) return new Response(null, { status: 200 });
      if (url === redirect) return new Response(null, { status: 303, headers: { location: ats } });
      return new Response(`<main><p>${'Bäcker:in bei Coop. '.repeat(30)}</p><a class="main-btn apply" href="${redirect}">Jetzt bewerben</a></main>`, { status: 200, headers: { 'content-type': 'text/html' } });
    });
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));
    const submit = (draft: any) => submitApplication({
      order: { ...order, jobUrl: posting }, orderId: ORDER_ID, draft, cvBuffer: cvPdf(), cvType: 'pdf', flow: { answers: { salary_expectation: 'CHF 80k' } },
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });
    // A draft made before the redirect was resolved: resolved at submit time.
    await submit({ ...baseDraft, channel: { type: 'employer_site', applyUrl: posting, host: 'jobs.coopjobs.ch', requiresAccount: false } });
    expect((runner.mock.calls as any)[0][0].applyUrl).toBe(ats);
    expect((runner.mock.calls as any)[0][0].postingRouteProof).toEqual({
      via: 'successfactors',
      applyUrl: ats,
      postingUrl: posting,
    });
    // A draft made today: the ATS for the runner, the posting for liveness, SuccessFactors never fetched.
    calls.length = 0;
    await submit({ ...baseDraft, channel: { type: 'successfactors', applyUrl: ats, postingUrl: posting, via: 'prospective', host: 'career2.successfactors.eu', requiresAccount: true } });
    expect((runner.mock.calls as any)[1][0].applyUrl).toBe(ats);
    expect((runner.mock.calls as any)[1][0].postingRouteProof).toEqual({
      via: 'successfactors',
      applyUrl: ats,
      postingUrl: posting,
    });
    // An unverified direct SuccessFactors URL (`via: ''`) never invents provenance.
    await submit({ ...baseDraft, channel: { type: 'successfactors', applyUrl: ats, postingUrl: posting, via: '', host: 'career2.successfactors.eu', requiresAccount: true } });
    expect((runner.mock.calls as any)[2][0].postingRouteProof).toBeNull();
    expect(calls).toContain(`GET ${posting}`);
    expect(calls.some((call) => call.includes('successfactors'))).toBe(false);
  });

  it('stops a legacy employer-site document before claiming or opening a portal', async () => {
    const pdf = 'https://cdn.example.ch/bando.pdf';
    const portalRunner = vi.fn();
    const claim = vi.fn();
    const fetchImpl = vi.fn(async (url: string) => url === pdf
      ? new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } })
      : new Response('', { status: 404 }));
    const result = await submitApplication({
      order: { ...order, jobUrl: pdf },
      orderId: ORDER_ID,
      draft: {
        ...baseDraft,
        channel: { type: 'employer_site', applyUrl: pdf },
        job: { postingUrl: pdf, applyUrl: pdf },
      },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket: fakeBucket(), runKey: KEY, sendCascade: vi.fn(),
      resolve: publicDns, fetchImpl, log: quiet, codex: vi.fn(), portalRunner, submissionGuard: { claim },
    });
    expect(result).toEqual({ type: 'submit_failed', error: 'apply_url_is_document' });
    expect(claim).not.toHaveBeenCalled();
    expect(portalRunner).not.toHaveBeenCalled();
  });

  it('stops a classifier-marked document channel before claiming or opening a portal', async () => {
    const pdf = 'https://employer.example/bando.pdf';
    const portalRunner = vi.fn();
    const claim = vi.fn();
    const fetchImpl = vi.fn(async (url: string) => url === pdf
      ? new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } })
      : new Response('', { status: 404 }));
    const result = await submitApplication({
      order: { ...order, jobUrl: pdf },
      orderId: ORDER_ID,
      draft: {
        ...baseDraft,
        channel: { type: 'unknown', document: true },
        job: { applyUrl: pdf },
      },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket: fakeBucket(), runKey: KEY, sendCascade: vi.fn(),
      resolve: publicDns, fetchImpl, log: quiet, codex: vi.fn(), portalRunner, submissionGuard: { claim },
    });
    expect(result).toEqual({ type: 'submit_failed', error: 'apply_url_is_document' });
    expect(claim).not.toHaveBeenCalled();
    expect(portalRunner).not.toHaveBeenCalled();
  });

  // ECAM, CVRDEqJ3 2026-11-11: the posting is a PDF notice, its data names the career page for applications.
  it('keeps the apply page of a posting published as a document instead of opening the document', async () => {
    const jobId = 'ecam-0123456789ab';
    const pdf = 'https://www.example-ente.ch/wp-content/uploads/2026/01/Concorso-generale-2026.pdf';
    const career = 'https://www.example-ente.ch/lavora-con-noi/opportunita/';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      if (url === detailUrl) return new Response(JSON.stringify({ description: POSTING, url: pdf, applyUrl: career }), { status: 200 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (init.method === 'HEAD') return new Response(null, { status: 200 });
      if (url === pdf) return new Response(`<p>${'Concorso generale permanente 2026. '.repeat(20)}</p>`, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response(`<main><p>${'Lavora con noi. '.repeat(30)}</p><a href="${pdf}">bando</a><a href="https://forms.example-ente.ch/apply">Inviate la vostra candidatura</a></main>`, { status: 200, headers: { 'content-type': 'text/html' } });
    });
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));
    const result = await submitApplication({
      order: { ...order, jobId, jobUrl: pdf, jobTitle: 'Concorso generale permanente 2026', companyName: 'Ente Esempio (EE)' },
      orderId: ORDER_ID,
      draft: { ...baseDraft, channel: { type: 'employer_site', applyUrl: career, host: 'www.example-ente.ch', requiresAccount: false }, job: { postingUrl: pdf, applyUrl: career } },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns,
      fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });
    expect(runner).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    // The career page is where the application starts; the document stays the posting the runner reads.
    expect((runner.mock.calls as any)[0][0]).toMatchObject({ applyUrl: career, postingUrl: pdf, channelType: 'employer_site' });
  });

  it('hands off an unverified Job-Room route before submit refresh, liveness, portal runner, or send', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const route = `https://www.work.swiss:8443/job-search/${id}`;
    const fetchImpl = vi.fn(async () => { throw new Error('unverified Job-Room route must not fetch'); });
    const resolve = vi.fn(publicDns);
    const portalRunner = vi.fn();
    const sendCascade = vi.fn();

    const result = await submitApplicationImpl({
      order: { ...order, jobUrl: route },
      orderId: ORDER_ID,
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      draft: {
        ...baseDraft,
        channel: { type: 'employer_site', applyUrl: route, host: 'www.work.swiss', requiresAccount: false },
        job: {},
      },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket: fakeBucket(), runKey: KEY,
      sendCascade, fetchImpl, resolve, log: quiet, codex: vi.fn(), portalRunner,
    });

    expect(result).toEqual({ type: 'submit_handoff', reason: 'posting_unbound' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(portalRunner).not.toHaveBeenCalled();
    expect(sendCascade).not.toHaveBeenCalled();
  });

  it('refreshes a strict order-bound Job-Room identity before submitting an empty draft', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const route = `https://www.work.swiss/job-search/${id}`;
    const apiUrl = `https://www.job-room.ch/jobadservice/api/jobAdvertisements/${id}`;
    const externalUrl = 'https://careers.example.test/jobs/selected';
    const applyUrl = 'https://careers.example.test/apply/selected';
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      calls.push(`${init.method || 'GET'} ${url}`);
      if (url === apiUrl) {
        return new Response(JSON.stringify({
          jobContent: { externalUrl, applyChannel: { formUrl: applyUrl } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === route && init.method === 'HEAD') return new Response(null, { status: 200 });
      if (url === route) {
        return new Response(`<main><h1>Selected role</h1><p>${'Public Job-Room listing. '.repeat(20)}</p></main>`, {
          status: 200, headers: { 'content-type': 'text/html' },
        });
      }
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url.startsWith(JOB_DETAIL_BASE)) return new Response('', { status: 404 });
      return new Response('', { status: 404 });
    });
    const portalRunner = vi.fn(async () => ({
      event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] },
    }));
    const sendCascade = vi.fn();
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));

    const result = await submitApplicationImpl({
      order: { ...order, jobId: `seco-jobroom-${id}`, jobUrl: route },
      orderId: ORDER_ID,
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      draft: {
        ...baseDraft,
        channel: { type: 'employer_site', applyUrl: route, host: 'www.work.swiss', requiresAccount: false },
        job: {},
      },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket, runKey: KEY,
      sendCascade, fetchImpl, resolve: publicDns, log: quiet, codex: vi.fn(), portalRunner, dryRun: true,
    });

    expect(result).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    expect(calls).toContain(`GET ${apiUrl}`);
    expect(portalRunner).toHaveBeenCalledOnce();
    expect(portalRunner).toHaveBeenCalledWith(expect.objectContaining({
      job: expect.objectContaining({
        jobRoomAdvertisementIdentityStatus: 'verified',
        jobRoomAdvertisementId: id,
        jobRoomChannelResolved: true,
        publishedPostingUrl: route,
      }),
    }));
    expect(sendCascade).not.toHaveBeenCalled();
  });

  it.each([
    ['job-room.ch', 'https://www.job-room.ch'],
    ['work.swiss', 'https://www.work.swiss'],
  ])('keeps an already resolved non-Job-Room employer_site applyUrl for %s', async (_host, jobRoomBase) => {
    const jobId = 'hotel-de-la-paix-a5ed5d82';
    const jobRoomAdvertisementId = 'a5ed5d82-1111-2222-3333-444455556666';
    const jobRoomUrl = `${jobRoomBase}/job-search/${jobRoomAdvertisementId}`;
    const careerUrl = 'https://delapaix.ch/it/lavora-con-noi/';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      if (url === detailUrl) return new Response(null, { status: 404 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (init.method === 'HEAD') return new Response(null, { status: 200 });
      if (url === jobRoomUrl) return new Response(`<main><p>${'Chef de Partie presso Hotel de la Paix Lugano. '.repeat(12)}</p></main>`, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response(`<main><p>${'Lavora con noi Hotel de la Paix. '.repeat(20)}</p><form><input name="name"></form></main>`, { status: 200, headers: { 'content-type': 'text/html' } });
    });
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));
    await submitApplication({
      order: { ...order, jobId, jobUrl: jobRoomUrl, jobTitle: 'Chef de Partie', companyName: 'Hotel de la Paix' },
      orderId: ORDER_ID,
      draft: {
        ...baseDraft,
        channel: { type: 'employer_site', applyUrl: careerUrl, host: 'delapaix.ch', requiresAccount: false },
        job: {
          postingUrl: jobRoomUrl,
          publishedPostingUrl: jobRoomUrl,
          applyUrl: careerUrl,
          jobRoomAdvertisementIdentityStatus: 'verified',
          jobRoomAdvertisementId,
          jobRoomChannelResolved: true,
          jobRoomApplyUrl: careerUrl,
        },
      },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns,
      fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });
    expect(runner).toHaveBeenCalledTimes(1);
    expect((runner.mock.calls as any)[0][0]).toMatchObject({
      applyUrl: careerUrl,
      channelType: 'employer_site',
    });
  });

  it('re-resolves a synthesized SuccessFactors URL from the current published posting', async () => {
    const jobId = 'stadt-zuerich-bd8c02aa73de';
    const postingUrl = 'https://jobs.stadt-zuerich.ch/job/Application-Manager/1373719857/';
    const staleApplyUrl = 'https://career2.successfactors.eu/career?company=STZH&career_job_req_id=51796&lang=de_DE&career_ns=job_application';
    const detailUrl = `${JOB_DETAIL_BASE}/${encodeURIComponent(jobId)}.json`;
    const page = `<main><h1>Application Manager</h1><p>${POSTING.repeat(4)}</p><a href="/talentcommunity/apply/1373719857/?locale=de_DE">Jetzt bewerben</a></main>`;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
      calls.push(`${init.method || 'GET'} ${url}`);
      if (url === detailUrl) return new Response(JSON.stringify({
        description: POSTING,
        url: postingUrl,
        applyUrl: postingUrl,
        titleByLocale: { de: 'Application Manager' },
      }), { status: 200 });
      if (url === JOB_ACTIVE_IDS_URL) return new Response('', { status: 404 });
      if (url === postingUrl && init.method === 'HEAD') return new Response(null, { status: 200 });
      if (url === postingUrl) return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response('', { status: 404 });
    });
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const runner = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }));

    const event = await submitApplication({
      order: { ...order, jobId, jobUrl: postingUrl, jobTitle: 'Application Manager', companyName: 'Stadt Zürich' },
      orderId: ORDER_ID,
      draft: {
        ...baseDraft,
        job: { ...baseDraft.job, applyUrl: staleApplyUrl },
        channel: { type: 'successfactors', applyUrl: staleApplyUrl, postingUrl, via: 'successfactors', host: 'career2.successfactors.eu', requiresAccount: true },
      },
      flow: { answers: { salary_expectation: 'CHF 80k' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns,
      fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner,
    });

    expect(event).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    expect((runner.mock.calls as any)[0][0]).toMatchObject({ applyUrl: postingUrl, postingUrl, channelType: 'employer_site' });
    expect(calls).toContain(`GET ${detailUrl}`);
    expect(calls).toContain(`GET ${postingUrl}`);
    expect(calls.some((call) => call.includes(staleApplyUrl))).toBe(false);
  });

  // Coop's apprenticeships, 2026-10-02: the redirect ends on a WhatsApp chat (PastaHR).
  // Owner decision 2026-10-03: sent once the candidate has the link and the steps by e-mail.
  it('completes a WhatsApp-only application with its link, without running the browser', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const posting = 'https://jobs.coopjobs.ch/offene-stellen/detailhandel-efz/5ce03251-9c03-4836-9887-cdbd5753a42c';
    const redirect = 'https://ohws.prospective.ch/public/v1/redirect/5ce03251-9c03-4836-9887-cdbd5753a42c/ats/';
    const pasta = 'https://prod.pastahr.com/en/r/COFU2003?utm_medium=prospective-job-description';
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) return new Response(null, { status: 200 });
      if (url === redirect) return new Response(null, { status: 303, headers: { location: pasta } });
      return new Response(`<main><p>${'Lehrstelle bei Coop. '.repeat(30)}</p><a href="${redirect}">Jetzt bewerben</a></main>`, { status: 200, headers: { 'content-type': 'text/html' } });
    });
    const runner = vi.fn();
    const sendCascade = vi.fn();
    const submit = (draft: any, extra: Record<string, unknown> = {}) => submitApplication({
      order, orderId: ORDER_ID, draft, cvBuffer: cvPdf(), cvType: 'pdf', flow: { answers: { salary_expectation: 'CHF 80k' } },
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl, log: quiet, codex: vi.fn(), portalRunner: runner, ...extra,
    });
    const pastaChannel = { type: 'pastahr', applyUrl: pasta, postingUrl: posting, via: 'prospective', host: 'prod.pastahr.com', requiresAccount: false };
    const done = { type: 'submit_succeeded', channel: 'whatsapp', whatsappUrl: pasta };
    // The record of what left: nothing from us, the candidate sends from their phone.
    const recorded = { ...done, sent: expect.objectContaining({ packaging: 'whatsapp', channel: 'whatsapp', files: [] }) };
    // A draft from before the redirect was resolved, and one made today.
    await expect(submit({ ...baseDraft, channel: { type: 'employer_site', applyUrl: posting, host: 'jobs.coopjobs.ch', requiresAccount: false } }))
      .resolves.toEqual(recorded);
    await expect(submit({ ...baseDraft, channel: pastaChannel })).resolves.toEqual(recorded);
    expect([...bucket.files.keys()].some((key) => key.includes('submit-whatsapp'))).toBe(true);
    // A dry run says so and stores nothing; a WhatsApp channel without a PastaHR https link stays a handoff.
    await expect(submit({ ...baseDraft, channel: pastaChannel }, { dryRun: true })).resolves.toEqual({ type: 'dry_run_ready', channel: 'whatsapp' });
    await expect(submit({ ...baseDraft, channel: { ...pastaChannel, applyUrl: 'http://prod.pastahr.com/en/r/COFU2003' } }))
      .resolves.toEqual({ type: 'submit_handoff', reason: 'whatsapp' });
    expect(runner).not.toHaveBeenCalled();
    expect(sendCascade).not.toHaveBeenCalled();
  });

  // Rolex 2026-10-02: «Vos bulletins des trois dernières années scolaires», EVA and GRI results.
  const withDocuments = (draft: any) => ({
    ...draft,
    requiredDocuments: [
      { id: 'school_reports', label: 'Bulletins des trois dernières années', kind: 'school_report', keywords: ['bulletin'], required: true, quote: '' },
      // Welcome, not demanded: an application leaves without it.
      { id: 'eva_test', label: 'Résultats du test EVA', kind: 'aptitude_test', keywords: ['EVA'], required: false, quote: '' },
    ],
  });
  const documentsFlow = {
    answers: { salary_expectation: 'CHF 80k' },
    documents: {
      school_reports: { files: [
        { key: `assisted-application-uploads/${ORDER_ID}/doc-1.pdf`, name: 'a.pdf', detectedType: 'pdf' },
        { key: `assisted-application-uploads/${ORDER_ID}/doc-2.jpg`, name: 'b.jpg', detectedType: 'jpg' },
        // Never a key outside the order's folder.
        { key: 'assisted-application-uploads/other_order/doc.pdf', name: 'c.pdf', detectedType: 'pdf' },
      ] },
      eva_test: { files: [] },
    },
  };
  async function documentsBucket() {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    await bucket.file(`assisted-application-uploads/${ORDER_ID}/doc-1.pdf`).save(Buffer.from('%PDF-1.4 report 1'));
    await bucket.file(`assisted-application-uploads/${ORDER_ID}/doc-2.jpg`).save(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    await bucket.file('assisted-application-uploads/other_order/doc.pdf').save(Buffer.from('%PDF-1.4 not ours'));
    return bucket;
  }

  it('attaches the documents the posting requires, as the candidate gave them, to the e-mail', async () => {
    const bucket = await documentsBucket();
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'resend', messageId: 'm1' }] }));
    await submitApplication({
      order, orderId: ORDER_ID, flow: documentsFlow, draft: withDocuments(baseDraft), cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    const [[items]] = sendCascade.mock.calls as any;
    expect(items[0].payload.attachments.map((item: any) => item.filename)).toEqual([
      'CV_Maria_Rossi.pdf', 'Lettera_di_presentazione_Maria_Rossi.pdf',
      'Bulletins_des_trois_dernieres_annees_1_Maria_Rossi.pdf', 'Bulletins_des_trois_dernieres_annees_2_Maria_Rossi.jpg',
    ]);
    expect(Buffer.from(items[0].payload.attachments[2].content, 'base64').toString()).toBe('%PDF-1.4 report 1');
  });

  it('gives the portal planner the requested documents by slot, with their files', async () => {
    const bucket = await documentsBucket();
    const portalDraft = withDocuments({ ...baseDraft, channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' } });
    let seen: any = null;
    const runner = vi.fn(async (ctx: any) => {
      const { readFile } = await import('node:fs/promises');
      seen = { files: ctx.files, extra: ctx.candidate.documents.extra, first: (await readFile(ctx.files.extra_1[0])).toString() };
      return { event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } };
    });
    await submitApplication({
      order, orderId: ORDER_ID, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf', flow: documentsFlow,
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet, codex: vi.fn(), portalRunner: runner,
    });
    // With the names the document goes by: a form's «do you hold…?» about it is answered by the upload (plan.mjs).
    expect(seen.extra).toEqual([{ slot: 'extra_1', label: 'Bulletins des trois dernières années', kind: 'school_report', keywords: ['bulletin'] }]);
    expect(seen.files.extra_1).toHaveLength(2);
    expect(seen.files.extra_2).toBeUndefined();
    expect(seen.first).toBe('%PDF-1.4 report 1');
  });

  it('submits on a portal once, resumes a run that died before the click, never one that died after it', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const portalDraft = { ...baseDraft, channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' } };
    const submit = (db: any, portalRunner: any) => submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
      codex: vi.fn(), portalRunner, submissionGuard: submissionGuard(db, ORDER_ID, 1),
    });
    const sent = createMemoryFirestore();
    const clicksAndSends = vi.fn(async (ctx: any) => {
      const finalUrl = 'https://jobs.lever.co/ospedale/1/confirmation';
      await ctx.onBeforeSubmit({ formBinding: 'a'.repeat(64) });
      await ctx.onReceipt({ finalUrl });
      return { event: { type: 'submit_succeeded', channel: 'portal' }, evidence: { steps: [], finalUrl } };
    });
    expect(await submit(sent.db, clicksAndSends)).toMatchObject({ type: 'submit_succeeded', channel: 'lever' });
    // The replay hands over the record of the first send, as the e-mail's does.
    expect(await submit(sent.db, clicksAndSends)).toEqual({
      type: 'submit_succeeded', channel: 'lever', replayed: true,
      receiptId: expect.stringMatching(/^[a-f0-9]{40}$/),
      sent: expect.objectContaining({ packaging: 'portal', channel: 'lever', files: [] }),
    });
    expect(clicksAndSends).toHaveBeenCalledTimes(1);

    // Died after pressing submit: the outcome is unknown, the retry does not press it again.
    const afterClick = createMemoryFirestore();
    await expect(submit(afterClick.db, async (ctx: any) => { await ctx.onBeforeSubmit({ formBinding: 'a'.repeat(64) }); throw new Error('browser crashed'); })).rejects.toThrow('browser crashed');
    const neverAgain = vi.fn();
    expect(await submit(afterClick.db, neverAgain)).toEqual({ type: 'submit_failed', error: 'portal_ambiguous' });
    expect(neverAgain).not.toHaveBeenCalled();

    // Died while filling the form: nothing reached the employer, the retry starts again.
    const beforeClick = createMemoryFirestore();
    await expect(submit(beforeClick.db, async () => { throw new Error('browser crashed'); })).rejects.toThrow('browser crashed');
    const given = [{ question: 'Vorname', answer: 'Maria', source: 'identity' }];
    const again = vi.fn(async () => ({ event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [], answers: given } }));
    // What went into the form travels next to the event, for the draft (agent.mjs), never inside it.
    expect(await submit(beforeClick.db, again)).toEqual({ type: 'submit_handoff', reason: 'captcha', portalAnswers: { status: 'submit_handoff', at: expect.any(Number), answers: given } });
    expect(again).toHaveBeenCalledTimes(1);
    expect(beforeClick.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({ r1: { state: 'failed', reason: 'captcha' } });

    // An error before the click (here the cover letter cannot be read): released, the retry claims it again.
    const storageDown = createMemoryFirestore();
    const brokenBucket = { file: () => ({ download: async () => { throw new Error('storage_down'); }, save: async () => {} }) };
    const neverRun = vi.fn();
    await expect(submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket: brokenBucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
      codex: vi.fn(), portalRunner: neverRun, submissionGuard: submissionGuard(storageDown.db, ORDER_ID, 1),
    })).rejects.toThrow('storage_down');
    expect(neverRun).not.toHaveBeenCalled();
    expect(storageDown.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({ r1: { state: 'failed', reason: 'error: storage_down' } });
    expect(await submissionGuard(storageDown.db, ORDER_ID, 1).claim('portal', Date.now(), { resumable: true })).toMatchObject({ status: 'claimed', resumed: false });

    // The temporary folder cannot be created: released too, nothing was clicked.
    const noTmp = createMemoryFirestore();
    const previousTmp = process.env.TMPDIR;
    process.env.TMPDIR = '/nonexistent-aa-portal-tmp';
    try {
      await expect(submit(noTmp.db, neverRun)).rejects.toThrow();
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
    }
    expect(neverRun).not.toHaveBeenCalled();
    expect(noTmp.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({ r1: { state: 'failed' } });
    expect(await submissionGuard(noTmp.db, ORDER_ID, 1).claim('portal', Date.now(), { resumable: true })).toMatchObject({ status: 'claimed' });

    // A CAPTCHA that shows up after the final click: the portal may have the
    // application, so the claim stays "sending" and no later run presses it again.
    const captchaAfterClick = createMemoryFirestore();
    const clicksThenCaptcha = async (ctx: any) => { await ctx.onBeforeSubmit({ formBinding: 'a'.repeat(64) }); return { event: { type: 'submit_handoff', reason: 'captcha' }, evidence: { steps: [] } }; };
    expect(await submit(captchaAfterClick.db, clicksThenCaptcha)).toMatchObject({ type: 'submit_handoff', reason: 'captcha' });
    expect(captchaAfterClick.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({ r1: { state: 'sending' } });
    expect(await submissionGuard(captchaAfterClick.db, ORDER_ID, 1).claim('portal', Date.now(), { resumable: true })).toMatchObject({ status: 'in_flight' });
    const notAgain = vi.fn();
    expect(await submit(captchaAfterClick.db, notAgain)).toEqual({ type: 'submit_failed', error: 'portal_ambiguous' });
    expect(notAgain).not.toHaveBeenCalled();

    // The portal said in words, after the click, that it did not send (JOIN
    // «Non siamo riusciti a inviare…»): released, Valerie's retry claims it again.
    const refusedAfterClick = createMemoryFirestore();
    const clicksThenRefused = async (ctx: any) => { await ctx.onBeforeSubmit({ formBinding: 'a'.repeat(64) }); return { event: { type: 'submit_failed', error: 'portal_refused' }, evidence: { steps: [], antibot: true } }; };
    expect(await submit(refusedAfterClick.db, clicksThenRefused)).toMatchObject({ type: 'submit_failed', error: 'portal_refused' });
    expect(refusedAfterClick.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({
      r1: { state: 'failed', reason: 'portal_refused', clickedAt: expect.any(Number), confirmedNotSent: true },
    });
    expect(await submissionGuard(refusedAfterClick.db, ORDER_ID, 1).claim('portal', Date.now())).toMatchObject({ status: 'claimed' });

    // Coop's SuccessFactors, 2026-10-03: «Bewerben» answered with the portal's own
    // validation, then questions for the candidate: nothing left, released.
    const validationAfterClick = createMemoryFirestore();
    const clicksThenValidation = async (ctx: any) => { await ctx.onBeforeSubmit({ formBinding: 'a'.repeat(64) }); return { event: { type: 'submit_needs_candidate', questions: [{ question: 'Strasse und Hausnummer', type: 'text' }] }, evidence: { steps: [], finalOutcomes: ['validation'] } }; };
    expect(await submit(validationAfterClick.db, clicksThenValidation)).toMatchObject({ type: 'submit_needs_candidate' });
    expect(validationAfterClick.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({
      r1: { state: 'failed', reason: 'portal_validation', clickedAt: expect.any(Number), confirmedNotSent: true },
    });
    expect(await submissionGuard(validationAfterClick.db, ORDER_ID, 1).claim('portal', Date.now())).toMatchObject({ status: 'claimed' });
    // A validation, then a click whose outcome is unknown: kept "sending".
    const validationThenUnknown = createMemoryFirestore();
    const clicksTwice = async (ctx: any) => { await ctx.onBeforeSubmit({ formBinding: 'a'.repeat(64) }); return { event: { type: 'submit_failed', error: 'portal_ambiguous' }, evidence: { steps: [], finalOutcomes: ['validation', 'ambiguous'] } }; };
    expect(await submit(validationThenUnknown.db, clicksTwice)).toMatchObject({ type: 'submit_failed', error: 'portal_ambiguous' });
    expect(validationThenUnknown.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({ r1: { state: 'sending' } });
    expect(await submissionGuard(validationThenUnknown.db, ORDER_ID, 1).claim('portal', Date.now())).toMatchObject({ status: 'in_flight' });
  });

  it('persists a confirmed portal receipt before later runner failures can obscure it', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const portalDraft = { ...baseDraft, channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' } };
    const store = createMemoryFirestore();
    const portalRunner = async (ctx: any) => {
      await ctx.onBeforeSubmit({ uploads: [{ document: 'cv' }], formBinding: 'f'.repeat(64) });
      await ctx.onReceipt({ finalUrl: 'https://jobs.lever.co/ospedale/1/confirmation' });
      throw new Error('diagnostics failed after receipt');
    };
    const event = await submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
      codex: vi.fn(), portalRunner, submissionGuard: submissionGuard(store.db, ORDER_ID, 1),
    });
    expect(event).toMatchObject({ type: 'submit_succeeded', channel: 'lever', finalUrl: 'https://jobs.lever.co/ospedale/1/confirmation' });
    expect(store.read(`assisted_applications/${ORDER_ID}/automation/submission`)!.r1)
      .toMatchObject({ state: 'sent', formBinding: 'f'.repeat(64), finalUrl: 'https://jobs.lever.co/ospedale/1/confirmation' });
  }, 60_000);

  it('reclaims the submission only after a portal validation proves the first form was not sent', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const portalDraft = { ...baseDraft, channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' } };
    const store = createMemoryFirestore();
    const guard = submissionGuard(store.db, ORDER_ID, 1);
    const portalRunner = async (ctx: any) => {
      await ctx.onBeforeSubmit({ uploads: [], formBinding: 'a'.repeat(64) });
      await ctx.onConfirmedNotSent({ reason: 'portal_validation' });
      await ctx.onBeforeSubmit({ uploads: [], formBinding: 'b'.repeat(64) });
      await ctx.onReceipt({ finalUrl: 'https://jobs.lever.co/ospedale/1/confirmation' });
      return { event: { type: 'submit_succeeded', channel: 'portal' }, evidence: { steps: [], uploads: [] } };
    };
    const event = await submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: portalDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
      codex: vi.fn(), portalRunner, submissionGuard: guard,
    });
    expect(event).toMatchObject({ type: 'submit_succeeded', channel: 'lever' });
    expect(await guard.read()).toMatchObject({ state: 'sent', formBinding: 'b'.repeat(64) });
  }, 60_000);

  it('sends an application once per order and round, whatever the watchdog re-dispatches', async () => {
    const store = createMemoryFirestore();
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'resend', messageId: 'm1' }] }));
    const run = () => submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: baseDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
      submissionGuard: submissionGuard(store.db, ORDER_ID, 1),
    });
    expect(await run()).toMatchObject({ type: 'submit_succeeded', channel: 'email' });
    // The first run sent it, then died before its event: the retry does not send again.
    // The replay still hands over what the follow-ups need, from the record of the first send.
    expect(await run()).toMatchObject({ type: 'submit_succeeded', channel: 'email', replayed: true, followup: { to: 'hr@ospedale.ch', subject: 'Candidatura' } });
    expect(sendCascade).toHaveBeenCalledTimes(1);
    expect(store.read(`assisted_applications/${ORDER_ID}/automation/submission`)).toMatchObject({ r1: { state: 'sent', channel: 'email', to: 'hr@ospedale.ch' } });

    // A send cut off half-way (claimed, never marked): its outcome is unknown, never re-sent.
    const other = createMemoryFirestore();
    await submissionGuard(other.db, ORDER_ID, 1).claim('email', 1);
    const ambiguous = await submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft: baseDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
      submissionGuard: submissionGuard(other.db, ORDER_ID, 1),
    });
    expect(ambiguous).toEqual({ type: 'submit_failed', error: 'email_ambiguous' });
    expect(sendCascade).toHaveBeenCalledTimes(1);
  });

  // Close-out of 2026-10-03: the gate is run again at submit with the code of the day. A draft that was
  // clean under a looser gate (here: «45» backed by the phone number of the CV) must not be trapped.
  it('stops a send the fact gate no longer passes, with what it found for the draft, until the owner confirms', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'resend', messageId: 'm1' }] }));
    const submit = (draft: any) => submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, draft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    const draft = {
      ...baseDraft,
      coverLetter: { text: 'Gentili Signori,\n\nHo guidato un team di 45 persone.\n\nSaluti' },
      factCheck: { ok: true, unsupported: [], advisories: [], basis: 'pdf_text' },
    };
    expect(evaluateRedFlags(draft).owner).toEqual([]);
    const stopped: any = await submit(draft);
    expect(stopped).toMatchObject({ type: 'submit_failed', error: 'fact_check_not_acknowledged', factCheck: { ok: false } });
    expect(stopped.factCheck.unsupported).toEqual([expect.objectContaining({ field: 'coverLetter', kind: 'number', token: '45' })]);
    expect(sendCascade).not.toHaveBeenCalled();

    // agent.mjs: the result goes on the draft with the basis of its own check; the event carries no token.
    const patch = takeFactCheck(stopped, draft);
    expect(stopped).toEqual({ type: 'submit_failed', error: 'fact_check_not_acknowledged' });
    expect(patch).toEqual({ factCheck: { ok: false, unsupported: [expect.objectContaining({ kind: 'number', token: '45' })], advisories: expect.any(Array), basis: 'pdf_text' } });
    expect(takeFactCheck({ type: 'submit_succeeded', channel: 'email' }, draft)).toBeNull();
    // With it the owner's panel lists the tokens and the flow holds on them.
    const stored = { ...draft, ...patch };
    expect(evaluateRedFlags(stored).owner).toEqual(['fact_check']);

    // The two readers of the acknowledgement agree: the queue's tick, or the flag by name.
    for (const acknowledgement of [{ factCheckAcknowledgedAt: 1 }, { acknowledgedFlags: { fact_check: 1 } }]) {
      expect(evaluateRedFlags({ ...stored, ...acknowledgement }).owner).toEqual([]);
      expect(await submit({ ...stored, ...acknowledgement })).toMatchObject({ type: 'submit_succeeded', channel: 'email' });
    }
    expect(await submit({ ...stored, acknowledgedFlags: { no_posting: 1 } })).toMatchObject({ type: 'submit_failed', error: 'fact_check_not_acknowledged' });
    expect(sendCascade).toHaveBeenCalledTimes(2);

    // Review of #11425: a confirmation covers the warnings the owner saw, never a new one the gate of the
    // day finds. Confirmed for «Kubernetes» only (with its tokens, or an older tick on that stored result),
    // the send with «45» stops before any e-mail, and the stored result asks for a new confirmation.
    const confirmedForOther = { ...draft, factCheck: { ok: false, unsupported: [{ field: 'coverLetter', kind: 'tool', token: 'Kubernetes', context: '' }], advisories: [], basis: 'pdf_text' } };
    for (const acknowledgement of [{ factCheckAcknowledgedAt: 1, factCheckAcknowledgedTokens: ['coverLetter:tool:Kubernetes'] }, { factCheckAcknowledgedAt: 1 }, { acknowledgedFlags: { fact_check: 1 } }]) {
      const before = { ...confirmedForOther, ...acknowledgement };
      const again: any = await submit(before);
      expect(again).toMatchObject({ type: 'submit_failed', error: 'fact_check_not_acknowledged' });
      expect(again.factCheck.unsupported).toEqual([expect.objectContaining({ kind: 'number', token: '45' })]);
      const kept = takeFactCheck(again, before);
      expect(kept?.factCheckAcknowledgedTokens ?? before.factCheckAcknowledgedTokens).toEqual(['coverLetter:tool:Kubernetes']);
      expect(evaluateRedFlags({ ...before, ...kept }).owner).toEqual(['fact_check']);
    }
    // The field belongs to the warning: «45» confirmed in the e-mail is not «45» in the letter.
    const confirmedElsewhere = { ...stored, factCheckAcknowledgedAt: 1, factCheckAcknowledgedTokens: ['emailBody:number:45'] };
    expect(factCheckAcknowledged(confirmedElsewhere)).toBe(false);
    expect(await submit(confirmedElsewhere)).toMatchObject({ type: 'submit_failed', error: 'fact_check_not_acknowledged' });
    expect(sendCascade).toHaveBeenCalledTimes(2);
  });

  // P4, decision 8: the gate at submit judges with the status the candidate has now, not the one the letter was
  // written with.
  it('stops a letter that names a permit the candidate now says they do not hold', async () => {
    const bucket = fakeBucket();
    await bucket.file(baseDraft.coverLetterPdfKey).save(Buffer.from('%PDF-1.4 letter'));
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'resend', messageId: 'm1' }] }));
    const draft = {
      ...baseDraft,
      coverLetter: { text: 'Gentili Signori,\n\nLavoro a Lugano con la Grenzgängerbewilligung G.\n\nSaluti' },
      factSources: { ...baseDraft.factSources, permitStatus: '' },
      factCheck: { ok: true, unsupported: [], advisories: [], basis: 'pdf_text' },
      questions: [{ id: 'work_permit', question: 'Permesso?', type: 'choice', options: permitOptions('it'), required: false }, ...baseDraft.questions],
    };
    const submit = (workPermit: string) => submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k', work_permit: workPermit } }, draft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    const stopped: any = await submit(permitOptions('it')[5]);
    expect(stopped).toMatchObject({ type: 'submit_failed', error: 'fact_check_not_acknowledged' });
    expect(stopped.factCheck.unsupported).toEqual([expect.objectContaining({ field: 'coverLetter', kind: 'permit', token: 'Grenzgängerbewilligung' })]);
    expect(sendCascade).not.toHaveBeenCalled();
    // A legacy «G» is the status the letter names: not stopped by the gate.
    expect(await submit('G')).toMatchObject({ type: 'submit_succeeded', channel: 'email' });
  });

  // The e-mail leaves with the candidate's signature: the phone of the order, as the order writes it.
  // Its digits back no figure of the letter, and are no figure themselves when the gate runs at submit.
  it('sends an e-mail signed with a phone number written without the country prefix', async () => {
    const national = { ...order, applicantPhone: '079 123 45 67' };
    const bucket = fakeBucket();
    const draft = await buildDraft({
      order: national, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex: fakeCodex(), bucket, runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
    } as any);
    expect(draft.applicationEmail.body.endsWith('Maria Rossi\nmaria.rossi@example.com\n079 123 45 67')).toBe(true);
    expect(draft.factSources.order).toContain('079 123 45 67');
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'resend', messageId: 'm1' }] }));
    const event = await submitApplication({
      order: national, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } }, cvBuffer: cvPdf(), cvType: 'pdf',
      // The same draft, by e-mail, without the «7 anni» the model invented.
      draft: {
        ...draft,
        channel: { type: 'email', email: 'hr@ospedale.ch', applyUrl: '' },
        applicationEmail: { ...draft.applicationEmail, to: 'hr@ospedale.ch' },
        coverLetter: { ...draft.coverLetter, paragraphs: draft.coverLetter.paragraphs.slice(0, 1), text: draft.coverLetter.text.replace('\n\nHo 7 anni di esperienza.', '') },
      },
      bucket, runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    expect(event).toMatchObject({ type: 'submit_succeeded', channel: 'email' });
    expect((sendCascade.mock.calls as any)[0][0][0].payload.text).toContain('079 123 45 67');
  });

  // Owner decision 2026-10-08, on an order held twice for one requirement: a document the posting requires is
  // uploaded, not asked about. The model's own question and the portal's (read ahead) are both left out.
  it('does not ask whether the candidate holds a document the posting has them upload', async () => {
    const base = fakeCodex();
    const question = (id: string, text: string, type: string, options: string[] = []) => ({ id, question: text, why: 'L’annuncio lo chiede.', type, options, required: true });
    const codex = vi.fn(async (request: any) => {
      const answer = await base(request);
      if (request.schema === REQUIREMENTS_SCHEMA) {
        return { ...answer, requestedDocuments: [{ document: 'Diploma SUP', kind: 'diploma', required: true, quote: 'diploma SUP in cure infermieristiche', keywords: ['diploma SUP', 'Diplom FH'] }] };
      }
      if (isMatchSchema(request.schema)) {
        return { ...answer, questions: [question('sup_diploma', 'Possiedi il diploma SUP?', 'yes_no'), question('ward_years', 'Quanti anni di esperienza di reparto hai?', 'number')] };
      }
      return answer;
    });
    const logged: string[] = [];
    const draft = await buildDraft({
      order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex, bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30),
      log: (...parts: unknown[]) => { logged.push(parts.join(' ')); },
      // The portal's form asks the same, in its own words, and one thing only the candidate knows.
      // Its required attachment must be proposed in the same first review, not discovered after a failed submit.
      readPortalRequirements: async () => ({
        questions: [
          { id: 'portal_hai_un_diploma_sup', question: 'Hai un diploma SUP?', why: '', type: 'choice', options: ['Sì', 'No'], required: true, source: 'portal' },
          { id: 'portal_turni_notturni', question: 'Sei disponibile per i turni notturni?', why: '', type: 'choice', options: ['Sì', 'No'], required: true, source: 'portal' },
        ],
        documents: [{ id: 'portal_document_references', label: 'Arbeitszeugnisse', kind: 'reference', required: true, quote: 'Arbeitszeugnisse hochladen', keywords: ['Arbeitszeugnisse'] }],
      }),
    } as any);
    expect(draft.requiredDocuments).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'diploma_sup', label: 'Diploma SUP', required: true }),
      expect.objectContaining({ id: 'portal_document_references', label: 'Arbeitszeugnisse', required: true }),
    ]));
    const ids = draft.questions.map((item: any) => item.id);
    expect(ids).toEqual(expect.arrayContaining(['ward_years', 'salary_expectation', 'portal_turni_notturni']));
    expect(ids).not.toContain('sup_diploma');
    expect(ids).not.toContain('portal_hai_un_diploma_sup');
    expect(logged.filter((line) => line.startsWith('question answered by a required document'))).toEqual([
      'question answered by a required document sup_diploma diploma_sup',
      'question answered by a required document portal_hai_un_diploma_sup diploma_sup',
    ]);
    // The document holds the send, once: no question beside it.
    expect(evaluateRedFlags(draft, { ward_years: '5', salary_expectation: 'CHF 80k', portal_turni_notturni: 'Sì' })).toMatchObject({ candidate: [], documents: ['diploma_sup', 'portal_document_references'] });
    // The model is told what the candidate uploads.
    const matchPrompt = (codex.mock.calls as any[]).map(([request]) => request).find((request) => isMatchSchema(request.schema)).prompt;
    expect(matchPrompt).toContain('"requestedDocuments":[{"document":"Diploma SUP","required":true}]');
  });

  it('retires a matcher shift_flexibility question on a portal draft while auto-answering portal shift questions', async () => {
    const base = fakeCodex();
    const codex = vi.fn(async (request: any) => {
      const answer = await base(request);
      if (isMatchSchema(request.schema)) {
        return {
          ...answer,
          questions: [{
            id: 'shift_flexibility',
            question: 'Può lavorare con flessibilità su turni mattutini, serali e nei fine settimana?',
            why: 'Turni e weekend richiesti.',
            type: 'yes_no',
            options: ['Sì', 'No'],
            required: true,
          }],
        };
      }
      return answer;
    });
    const draft = await buildDraft({
      order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex, bucket: fakeBucket(), runKey: KEY, resolve: publicDns, fetchImpl: fakeFetch(), nowMs: Date.UTC(2026, 8, 30), log: quiet,
      readPortalRequirements: async () => ({
        questions: [
          { id: 'portal_what_is_your_marital_status', question: 'Qual è il tuo stato civile?*', why: '', type: 'choice', options: ['Celibe/nubile', 'Coniugato/a'], required: true, source: 'portal' },
        ],
        documents: [],
      }),
    } as any);

    expect(draft.questions.map((q: any) => q.id)).not.toContain('shift_flexibility');
    expect(draft.questions.map((q: any) => q.id)).toContain('portal_what_is_your_marital_status');
  });

  // Owner decision 2026-10-08: what the posting demands is uploaded, or nothing leaves. A waiver recorded by an
  // older flow sent the application without the document, to fail at the portal's upload or at the employer.
  it('never sends without a required document, whatever an older flow recorded', async () => {
    const draft = { ...baseDraft, requiredDocuments: [{ id: 'school_reports', label: 'Bulletins scolaires', kind: 'school_report', keywords: [], required: true, quote: '' }] };
    const sendCascade = vi.fn();
    const blocked = await submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' }, documents: { school_reports: { files: [], waivedAt: 1 } } }, draft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket: fakeBucket(), runKey: KEY, sendCascade, resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    expect(blocked).toEqual({ type: 'submit_needs_candidate', questions: [], documents: ['school_reports'] });
    expect(sendCascade).not.toHaveBeenCalled();
  });

  it('never sends with an open required question, and hands portals over to the candidate', async () => {
    expect(openRequiredQuestions(baseDraft, {})).toHaveLength(1);
    const legacyCvFacts = {
      ...baseDraft,
      profile: { languages: [
        { language: 'English', level: 'C1' },
        { language: 'Italian', level: 'C2' },
        { language: 'French', level: 'B2' },
        { language: 'Spanish', level: 'C1' },
      ] },
      factSources: { text: 'Languages\nEnglish C1\nItalian C2\nFrench B2\nSpanish C1' },
      questions: [{ id: 'german_level', question: 'Do you speak German? If so, how would you describe your proficiency level?', required: true }],
    };
    expect(openRequiredQuestions(legacyCvFacts, {})).toEqual([]);
    const duplicateLanguageQuestions = {
      profile: { languages: [] },
      questions: [
        { id: 'german_level', question: 'Qual è il tuo livello di tedesco?', type: 'choice', options: ['A1', 'B1'], required: true },
        { id: 'german_proficiency', question: 'Do you speak German? If so, how would you describe your proficiency level?', type: 'choice', options: ['A1', 'B1'], required: true },
      ],
    };
    expect(openRequiredQuestions(duplicateLanguageQuestions, { german_level: 'B1' })).toEqual([]);
    const blocked = await submitApplication({
      order, orderId: ORDER_ID, flow: { answers: {} }, draft: baseDraft, cvBuffer: cvPdf(), cvType: 'pdf',
      bucket: fakeBucket(), runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    expect(blocked).toEqual({ type: 'submit_needs_candidate', questions: [{ id: 'salary_expectation' }], documents: [] });
    const handoff = await submitApplication({
      order, orderId: ORDER_ID, flow: { answers: { salary_expectation: 'CHF 80k' } },
      draft: { ...baseDraft, channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/ospedale/1/apply' } },
      cvBuffer: cvPdf(), cvType: 'pdf', bucket: fakeBucket(), runKey: KEY, sendCascade: vi.fn(), resolve: publicDns, fetchImpl: fakeFetch(), log: quiet,
    });
    expect(handoff).toEqual({ type: 'submit_handoff', reason: 'portal_needs_candidate' });
  });

  // 2026-10-07: the Codex CLI's sandbox set-up failed in one run of the agent, the broker never started, the
  // portal was skipped and the order went to the owner. The agent now asks for another run when the draft's
  // channel is one the runner works; the error it reports is transient for the flow.
  it('knows which drafts need the planner, and the flow retries a run whose broker did not start', () => {
    expect(portalNeedsPlanner({ channel: { type: 'workday', applyUrl: 'https://acme.wd3.myworkdayjobs.com/Careers/job/Lugano/X_R1' } })).toBe(true);
    expect(portalNeedsPlanner({ channel: { type: 'employer_site' }, job: { applyUrl: 'https://careers.example/apply/1' } })).toBe(true);
    expect(portalNeedsPlanner({ channel: { type: 'workday' } })).toBe(false);
    expect(portalNeedsPlanner({ channel: { type: 'email', email: 'hr@example.ch' } })).toBe(false);
    expect(portalNeedsPlanner({ channel: { type: 'linkedin', applyUrl: 'https://www.linkedin.com/jobs/view/1' } })).toBe(false);
    expect(portalNeedsPlanner(null)).toBe(false);
    expect(isTransientRunError('codex_broker_unavailable')).toBe(true);
  });
});

describe('career-ops liveness', () => {
  it('reads closure banners in Italian, German, French and English', () => {
    for (const text of [
      'Ci dispiace, questo annuncio non è più disponibile.',
      'Diese Stelle ist leider nicht mehr verfügbar.',
      'Cette offre n’est plus disponible.',
      'This job is no longer available.',
      'Die Bewerbungsfrist ist abgelaufen.',
    ]) {
      expect(classifyLiveness({ status: 200, bodyText: `${text} ${'x '.repeat(200)}` })).toMatchObject({ result: 'expired', code: 'expired_body' });
    }
    expect(classifyLiveness({ status: 200, bodyText: 'y '.repeat(200), applyControls: ['Jetzt bewerben'] })).toMatchObject({ result: 'active' });
  });

  it('refunds only on unambiguous closure', () => {
    expect(isHardClosed({ result: 'expired', code: 'http_gone' })).toBe(true);
    expect(isHardClosed({ result: 'expired', code: 'insufficient_content' }, { datasetGone: true })).toBe(false);
    expect(isHardClosed({ result: 'expired', code: 'listing_page' }, { datasetGone: true })).toBe(true);
    expect(isHardClosed({ result: 'uncertain', code: 'bot_challenge' }, { datasetGone: true })).toBe(false);
  });

  it('asks Workday itself whether a posting is open: its page is the same empty shell, open or gone', async () => {
    // A real order of 2026-10-07: an open Workday posting read «expired, insufficient_content».
    expect(classifyWorkdayLiveness({ gone: false, info: { canApply: true, posted: true } })).toMatchObject({ result: 'active', code: 'ats_api_open' });
    expect(classifyWorkdayLiveness({ gone: false, info: { canApply: false, posted: true } })).toMatchObject({ result: 'expired', code: 'ats_api_closed' });
    expect(classifyWorkdayLiveness({ gone: false, info: { canApply: true, posted: false } })).toMatchObject({ result: 'expired', code: 'ats_api_closed' });
    expect(classifyWorkdayLiveness({ gone: true, info: null })).toMatchObject({ result: 'expired', code: 'ats_api_gone' });
    // Nothing said: the page is read as before.
    expect(classifyWorkdayLiveness({ gone: false, info: {} })).toBeNull();
    expect(classifyWorkdayLiveness(null)).toBeNull();
    // Workday's «gone» comes from an address this code derives: it refunds only when our dataset dropped the job too.
    for (const code of ['ats_api_gone', 'ats_api_closed']) {
      expect(isHardClosed({ result: 'expired', code })).toBe(false);
      expect(isHardClosed({ result: 'expired', code }, { datasetGone: true })).toBe(true);
    }
    expect(isHardClosed({ result: 'active', code: 'ats_api_open' }, { datasetGone: true })).toBe(false);

    const jobUrl = 'https://acme.wd3.myworkdayjobs.com/en-US/Careers/job/Lugano/Verkaufsberater_R15163';
    const shell = '<html><body><div id="root"></div></body></html>';
    const activeIndex = (ids: string[], generatedAt = new Date().toISOString()) => new Response(JSON.stringify({
      schemaVersion: 1, generatedAt, total: ids.length, ids,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    const workday = (api: () => Response, activeIds = ['acme-1'], generatedAt?: string, indexStatus = 200) => vi.fn(async (url: string) => {
      if (url === JOB_ACTIVE_IDS_URL) return indexStatus === 200
        ? activeIndex(activeIds, generatedAt)
        : new Response(null, { status: indexStatus });
      // A retired posting can still have a historical job-detail response.
      if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) return new Response(null, { status: 200 });
      return url.includes('/wday/cxs/acme/Careers/job/') ? api() : new Response(shell, { status: 200, headers: { 'content-type': 'text/html' } });
    });
    const check = (fetchImpl: any) => checkPostingLiveness({ order: { jobId: 'acme-1', jobUrl }, posting: { applyUrl: jobUrl }, fetchImpl, resolve: publicDns });
    const open = () => new Response(JSON.stringify({ jobPostingInfo: { canApply: true, posted: true } }), { status: 200 });
    const gone = () => new Response(JSON.stringify({ httpStatus: 404, message: 'not found: Job_Posting_Anchor_ID=Verkaufsberater_R15163' }), { status: 404 });
    expect(await check(workday(open))).toMatchObject({ page: { result: 'active', code: 'ats_api_open' }, closed: false, organization: '' });
    // The employer the posting's own data names goes with the result, for the runner's check of the form.
    const named = () => new Response(JSON.stringify({ jobPostingInfo: { canApply: true, posted: true }, hiringOrganization: { name: 'Acme Retail Germany GmbH' } }), { status: 200 });
    expect(await check(workday(named))).toMatchObject({ page: { code: 'ats_api_open' }, organization: 'Acme Retail Germany GmbH' });
    // The same career site under Workday's other name, myworkdaysite.com.
    for (const siteUrl of ['https://wd502.myworkdaysite.com/de-CH/recruiting/acme/Careers/job/Lugano/Verkaufsberater_R15163', 'https://acme.myworkdaysite.com/Careers/job/Lugano/Verkaufsberater_R15163']) {
      expect(await checkPostingLiveness({ order: { jobId: 'acme-1', jobUrl: siteUrl }, posting: { applyUrl: siteUrl }, fetchImpl: workday(open), resolve: publicDns }))
        .toMatchObject({ page: { result: 'active', code: 'ats_api_open' } });
      expect(await checkPostingLiveness({ order: { jobId: 'acme-1', jobUrl: siteUrl }, posting: { applyUrl: siteUrl }, fetchImpl: workday(gone), resolve: publicDns }))
        .toMatchObject({ page: { result: 'expired', code: 'ats_api_gone' } });
    }
    expect(await check(workday(gone))).toMatchObject({ page: { result: 'expired', code: 'ats_api_gone' }, datasetGone: false, closed: false });
    const staleDetail = workday(gone, ['another-active-job']);
    expect(await check(staleDetail)).toMatchObject({ page: { code: 'ats_api_gone' }, datasetGone: true, closed: true });
    expect(staleDetail.mock.calls.map(([url]) => url)).toContain(JOB_ACTIVE_IDS_URL);
    expect(staleDetail.mock.calls.some(([url]) => url.includes('/data/job-detail/'))).toBe(false);
    expect(await check(workday(gone, ['another-active-job'], new Date(Date.now() - 48 * 60 * 60_000).toISOString())))
      .toMatchObject({ page: { code: 'ats_api_gone' }, datasetGone: false, closed: false });
    expect(await check(workday(gone, [])))
      .toMatchObject({ page: { code: 'ats_api_gone' }, datasetGone: false, closed: false });
    expect(await check(workday(gone, [], undefined, 404)))
      .toMatchObject({ page: { code: 'ats_api_gone' }, datasetGone: false, closed: false });
    // Workday does not answer: the shell, as before, which never refunds.
    expect(await check(workday(() => new Response('', { status: 503 })))).toMatchObject({ page: { result: 'expired', code: 'insufficient_content' }, closed: false });
    expect(await check(workday(() => { throw new Error('socket hang up'); }))).toMatchObject({ page: { code: 'insufficient_content' }, closed: false });
  });
});

describe('personal data in a public run', () => {
  it('masks values and their variants, never a line break', () => {
    const lines: string[] = [];
    const count = maskValues([['Maria Rossi', '+41 79 123 45 67'], 'x', 'a\nb'], (line) => lines.push(line));
    expect(lines).toContain('::add-mask::Maria Rossi\n');
    expect(lines).toContain('::add-mask::Rossi\n');
    expect(lines).toContain('::add-mask::41791234567\n');
    expect(lines.some((line) => line.includes('a\nb'))).toBe(false);
    expect(count).toBe(lines.length);
  });

  it('masks a birth date in the other form too: the CV prints dd.mm.yyyy, the portals get YYYY-MM-DD', () => {
    const lines: string[] = [];
    maskValues(['12.03.1998', '14. März 2010'], (line) => lines.push(line));
    expect(lines).toEqual(expect.arrayContaining(['::add-mask::1998-03-12\n', '::add-mask::2010-03-14\n', '::add-mask::14.03.2010\n']));
  });

  it('encrypts evidence with authenticated encryption', () => {
    const envelope = encryptJson({ secret: 'CV' }, KEY);
    expect(decryptJson(envelope, KEY)).toEqual({ secret: 'CV' });
    expect(() => decryptJson({ ...envelope, data: Buffer.from('tampered').toString('base64') }, KEY)).toThrow();
    expect(() => decryptJson(envelope, Buffer.alloc(32, 1))).toThrow();
  });

  it('reports an unexpected download with the stable document stop', () => {
    expect(applicationRunErrorCode(new Error('page.goto: Download is starting'))).toBe('apply_url_is_document');
    expect(applicationRunErrorCode(new Error('page.goto: net::ERR_FAILED'))).toBe('page.goto: net::ERR_FAILED');
  });

  it('keeps addresses and phone numbers out of error codes', () => {
    expect(safeErrorCode(new Error('failed for maria.rossi@example.com at +41 79 123 45 67'))).toBe('failed for <email> at <number>');
  });
});
