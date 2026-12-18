/**
 * La bozza di una candidatura spontanea (scheda 18b): niente annuncio, quindi nessuna lettura di requisiti ne'
 * confronto; la lettera parte da CV, ruolo desiderato e pagina pubblica del datore. Nomi e URL inventati.
 */
import { describe, expect, it, vi } from 'vitest';
import { extractCvText, renderPdf } from '../functions/src/assistedApplicationAiDocuments.js';
import {
  DOCUMENTS_SCHEMA,
  PROFILE_SCHEMA,
  REQUIREMENTS_SCHEMA,
} from '../functions/src/assistedApplicationAiPrompts.js';
import { TAILORED_CV_SCHEMA } from '../functions/src/assistedApplicationTailoredCv.js';
import { buildDraft } from '../scripts/assisted-application/lib/draft.mjs';
import { spontaneousJobId } from '../functions/src/lib/spontaneousChannelId.js';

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
      throw new Error('no posting: requirements must not be asked');
    }
    if ((schema as any)?.properties?.matches) {
      throw new Error('no posting: nothing to match');
    }
    if (schema === DOCUMENTS_SCHEMA) {
      return {
        coverLetter: {
          salutation: 'Gentili Signore e Signori,',
          paragraphs: ['Dal 2018 al 2023 ho lavorato in un reparto da 24 letti e ridotto gli errori del 15%.', 'Ho lavorato in reparto per cinque anni.'],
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


const ID = spontaneousJobId('employer-demo');
const EMPLOYER_PAGE = '<main><h1>Lavora con noi</h1><p>La Clinica Demo SA a Lugano si occupa di cure infermieristiche e di riabilitazione.</p>'
  + '<p>Non ci sono posti aperti, ma accettiamo candidature spontanee.</p></main>';
const order = {
  jobId: ID, jobUrl: 'https://clinica-demo.example/lavora-con-noi/', jobTitle: 'Candidatura spontanea: Infermiera', companyName: 'Clinica Demo SA',
  applicationKind: 'spontaneous', desiredRole: 'Infermiera di reparto', desiredArea: 'Medicina', employerLanguage: 'it',
  locale: 'it', applicantName: 'Maria Rossi', applicantEmail: 'maria.rossi@example.com', applicantPhone: '+41 79 123 45 67',
  cvStorageKey: `assisted-application-uploads/${ORDER_ID}/1-cv.pdf`,
};
const quiet = () => {};
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
const fetchImpl = vi.fn(async (url: string, init: any = {}) => {
  if (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')) return new Response('', { status: 404 });
  if (init.method === 'HEAD') return new Response(null, { status: 200 });
  return new Response(EMPLOYER_PAGE.repeat(3), { status: 200, headers: { 'content-type': 'text/html' } });
});

describe('spontaneous draft', () => {
  it('asks no requirements and no match, and writes a letter that names the desired role and no posting', async () => {
    const codex = fakeCodex();
    const bucket = fakeBucket();
    const draft = await buildDraft({
      order, orderId: ORDER_ID, flow: { round: 1, answers: {} }, previousDraft: null, cvBuffer: cvPdf(), cvType: 'pdf',
      codex, bucket, runKey: KEY, resolve: publicDns, fetchImpl, nowMs: Date.UTC(2027, 2, 10), log: quiet,
    });
    const schemas = (codex.mock.calls as any[]).map(([request]) => request.schema);
    expect(schemas).not.toContain(REQUIREMENTS_SCHEMA);
    expect(schemas.some((schema) => schema?.properties?.matches)).toBe(false);
    expect(schemas).toContain(DOCUMENTS_SCHEMA);
    expect(draft.status).toBe('ready');
    expect(draft.requirements).toEqual([]);
    const documentsPrompt = (codex.mock.calls as any[]).find(([request]) => request.schema === DOCUMENTS_SCHEMA)[0].prompt;
    expect(documentsPrompt).toContain('UNSOLICITED application');
    expect(documentsPrompt).toContain('Infermiera di reparto');
    expect(documentsPrompt).toContain('Clinica Demo SA a Lugano');
    expect(draft.coverLetter.subject).toContain('Infermiera di reparto');
    const letter = await extractCvText(bucket.files.get(draft.coverLetterPdfKey)!, 'pdf');
    expect(letter).not.toMatch(/annuncio|inserzione|posto vacante|Rif\./i);
  });
});
