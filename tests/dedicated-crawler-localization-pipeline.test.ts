import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetJobLocalizationPipelineStateForTests,
} from '../scripts/lib/job-localization-pipeline.mjs';
import {
  enrichJobLocalesDCC,
  translateMissingJobLocales,
} from '../scripts/lib/dedicated-crawler-common.mjs';
import { isolateCrawlerHistoricalData } from './helpers/isolate-crawler-historical-data.mjs';

const ORIGINAL_ENV = { ...process.env };
isolateCrawlerHistoricalData();

describe('dedicated crawler localization pipeline integration', () => {
  let tempDir: string;
  let jobsPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-dedicated-localize-'));
    jobsPath = path.join(tempDir, 'jobs.json');
    process.env.JOBS_LOCALIZATION_LOCAL_ENABLED = '1';
    process.env.JOBS_LOCALIZATION_MEMORY_PATH = path.join(tempDir, 'memory.json');
    process.env.JOBS_NLLB_ENDPOINT = 'http://127.0.0.1:9001/translate';
    process.env.JOBS_LIBRETRANSLATE_ENDPOINT = 'http://127.0.0.1:5000/translate';
    delete process.env.JOBS_OLLAMA_MODEL;
    resetJobLocalizationPipelineStateForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.env = { ...ORIGINAL_ENV };
    resetJobLocalizationPipelineStateForTests();
  });

  it.each([
    { pending: ['de'], expected: ['de'] },
    { pending: undefined, expected: ['de', 'en', 'fr'] },
    { pending: [], expected: [] },
  ])('limits cascade provider requests for $pending', async ({ pending, expected }) => {
    const sourceTitle = 'Assistente amministrativo';
    const sourceDescription = 'La persona collabora con il team amministrativo, prepara la documentazione, gestisce gli archivi e assiste i clienti durante le pratiche di registrazione. Risponde alle richieste di informazioni e aggiorna i registri interni secondo le procedure aziendali.';
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const { targetLang, target, text, q } = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        json: async () => ({ translatedText: (text || q) === sourceTitle
          ? ({ de: 'Verwaltungsassistenz', en: 'Administrative Assistant', fr: 'Assistant administratif' } as Record<string, string>)[targetLang || target]
          : 'An administrative team member prepares documentation and handles correspondence, coordinates the intake of new registrations and works with clients. The role includes updating company records and responding to incoming questions about procedures.' }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const result = await enrichJobLocalesDCC({
      title: sourceTitle,
      description: sourceDescription,
      sourceLang: 'it',
      companyKey: 'example',
      needsRetranslation: true,
    }, { minDescriptionChars: 120 }, {
      retranslationLocales: pending,
      isAnyModelAvailable: () => true,
      FORCE_LOCALIZE_COMPANY_KEYS: new Set(['example']),
      normalizeCompanyKey: (value: string) => value.toLowerCase(),
    });

    const targets = fetchMock.mock.calls.map(([, init]) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return body.targetLang || body.target;
    });
    expect([...new Set(targets)].sort()).toEqual(expected);
    expect(result).not.toHaveProperty('needsRetranslationLocales');
  });

  it('fills missing locales through the local pipeline before legacy free APIs', async () => {
    fs.writeFileSync(jobsPath, `${JSON.stringify([{
      slug: 'job-demo',
      company: 'Demo SA',
      location: 'Lugano',
      title: 'Assistente amministrativo',
      description: '## Responsabilita\n- Supporto al team operativo e amministrativo su pratiche ricorrenti\n- Preparazione documenti, archivio e gestione corrispondenza\n\n## Requisiti\n- Esperienza in amministrazione di almeno 3 anni\n- Capacita di lavorare con processi strutturati e documentazione interna',
      titleByLocale: { it: 'Assistente amministrativo' },
      descriptionByLocale: {
        it: '## Responsabilita\n- Supporto al team operativo e amministrativo su pratiche ricorrenti\n- Preparazione documenti, archivio e gestione corrispondenza\n\n## Requisiti\n- Esperienza in amministrazione di almeno 3 anni\n- Capacita di lavorare con processi strutturati e documentazione interna',
      },
      slugByLocale: { it: 'job-demo' },
    }], null, 2)}\n`, 'utf-8');

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const target = body.targetLang || body.target;
      const text = String(body.text || body.q || '');
      let translatedText = '';
      if (text === 'Assistente amministrativo') {
        translatedText = target === 'en' ? 'Administrative Assistant' : target === 'de' ? 'Administrative Assistenz' : 'Assistant administratif';
      } else {
        translatedText = target === 'en'
          ? '## Responsibilities\n- Support the operational and administrative team on recurring processes\n- Prepare documents, archives and inbound correspondence\n\n## Requirements\n- At least 3 years of administrative experience\n- Comfortable with structured workflows and internal documentation'
          : target === 'de'
            ? '## Aufgaben\n- Das operative und administrative Team bei wiederkehrenden Prozessen unterstuetzen\n- Dokumente, Archiv und eingehende Korrespondenz vorbereiten\n\n## Anforderungen\n- Mindestens 3 Jahre Verwaltungserfahrung\n- Sicher im Umgang mit strukturierten Ablaufen und interner Dokumentation'
            : '## Responsabilites\n- Soutenir l equipe operationnelle et administrative sur les processus recurrents\n- Preparer les documents, les archives et la correspondance entrante\n\n## Exigences\n- Au moins 3 ans d experience administrative\n- A l aise avec des processus structures et la documentation interne';
      }
      return {
        ok: true,
        json: async () => ({ translatedText }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const result = await translateMissingJobLocales({ dataJobsPath: jobsPath });
    const jobs = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(result.changed).toBe(true);
    expect(jobs[0].titleByLocale.en).toBe('Administrative Assistant');
    expect(jobs[0].descriptionByLocale.de).toContain('## Aufgaben');
    expect(jobs[0].descriptionByLocale.fr).toContain('## Responsabilites');
    expect(fetchMock).toHaveBeenCalled();
  });

  it('skips a two-character provider title before persisting locale slots', async () => {
    const sourceTitle = 'Assistente amministrativo';
    fs.writeFileSync(jobsPath, `${JSON.stringify([{
      slug: 'job-short-title-provider',
      company: 'Demo SA',
      location: 'Lugano',
      title: sourceTitle,
      description: '## Responsabilita\n- Supporto al team operativo e amministrativo su pratiche ricorrenti\n- Preparazione documenti, archivio e gestione corrispondenza\n\n## Requisiti\n- Esperienza in amministrazione di almeno 3 anni\n- Capacita di lavorare con processi strutturati e documentazione interna',
      titleByLocale: { it: sourceTitle },
      descriptionByLocale: {
        it: '## Responsabilita\n- Supporto al team operativo e amministrativo su pratiche ricorrenti\n- Preparazione documenti, archivio e gestione corrispondenza\n\n## Requisiti\n- Esperienza in amministrazione di almeno 3 anni\n- Capacita di lavorare con processi strutturati e documentazione interna',
      },
      slugByLocale: { it: 'job-short-title-provider' },
    }], null, 2)}\n`, 'utf-8');

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const target = body.targetLang || body.target;
      const text = String(body.text || body.q || '');
      if (text === sourceTitle && String(url).includes(':9001')) {
        return { ok: true, json: async () => ({ translatedText: 'AB' }) };
      }
      if (text === sourceTitle) {
        const titles: Record<string, string> = {
          en: 'Administrative Assistant',
          de: 'Administrative Assistenz',
          fr: 'Assistant administratif',
        };
        return { ok: true, json: async () => ({ translatedText: titles[target] }) };
      }
      return {
        ok: true,
        json: async () => ({
          translatedText: target === 'en'
            ? '## Responsibilities\n- Support the operational and administrative team on recurring processes\n- Prepare documents, archives and inbound correspondence\n\n## Requirements\n- At least 3 years of administrative experience\n- Comfortable with structured workflows and internal documentation'
            : target === 'de'
              ? '## Aufgaben\n- Das operative und administrative Team bei wiederkehrenden Prozessen unterstuetzen\n- Dokumente, Archiv und eingehende Korrespondenz vorbereiten\n\n## Anforderungen\n- Mindestens 3 Jahre Verwaltungserfahrung\n- Sicher im Umgang mit strukturierten Ablaufen und interner Dokumentation'
              : '## Responsabilites\n- Soutenir l equipe operationnelle et administrative sur les processus recurrents\n- Preparer les documents, les archives et la correspondance entrante\n\n## Exigences\n- Au moins 3 ans d experience administrative\n- A l aise avec des processus structures et la documentation interne',
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    await translateMissingJobLocales({ dataJobsPath: jobsPath });
    const jobs = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(jobs[0].titleByLocale.en).toBe('Administrative Assistant');
    expect(jobs[0].titleByLocale.de).toBe('Administrative Assistenz');
    expect(jobs[0].titleByLocale.fr).toBe('Assistant administratif');
    expect(Object.values(jobs[0].titleByLocale).every((title) => String(title).trim().length >= 3)).toBe(true);
  });

  it('leaves locale empty and sets needsRetranslation when translation providers return nothing', { timeout: 45000 }, async () => {
    fs.writeFileSync(jobsPath, `${JSON.stringify([{
      slug: 'job-title-fallback',
      company: 'Demo SA',
      location: 'Lugano',
      title: 'Relationship Manager',
      description: '## Responsibilities\n- Manage strategic client relationships and recurring operational follow-up\n- Coordinate internal stakeholders for complex financial needs\n\n## Requirements\n- Proven private banking experience with cross-border clients\n- Strong English communication and stakeholder management skills',
      titleByLocale: { en: 'Relationship Manager' },
      descriptionByLocale: {
        en: '## Responsibilities\n- Manage strategic client relationships and recurring operational follow-up\n- Coordinate internal stakeholders for complex financial needs\n\n## Requirements\n- Proven private banking experience with cross-border clients\n- Strong English communication and stakeholder management skills',
        de: '## Aufgaben\n- Bestehende lokalisierte Beschreibung, damit nur der Titel-Fallback getestet wird\n\n## Anforderungen\n- Bestehender Inhalt',
        fr: '## Responsabilites\n- Description localisee deja presente pour tester uniquement le fallback du titre\n\n## Exigences\n- Contenu existant',
        it: '## Responsabilita\n- Descrizione gia presente per testare solo il fallback del titolo\n\n## Requisiti\n- Contenuto esistente',
      },
      slugByLocale: { en: 'job-title-fallback' },
    }], null, 2)}\n`, 'utf-8');

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ translatedText: '' }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    await translateMissingJobLocales({ dataJobsPath: jobsPath });
    const jobs = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    // hardenJobLocaleFields (called inside translateMissingJobLocales) fills empty locale
    // titles with the source title as placeholder so the deploy gate doesn't block on them.
    // needsRetranslation=true ensures the translate pipeline will retranslate with AI later.
    expect(jobs[0].titleByLocale.de).toBe('Relationship Manager');
    expect(jobs[0].titleByLocale.fr).toBe('Relationship Manager');
    expect(jobs[0].needsRetranslation).toBe(true);
  });

  it('repairs thin localized descriptions when the base description is rich', async () => {
    const richEnglishDescription = '## Responsibilities\n'
      + '- Manage reservations, pricing and guest communication across phone and email channels\n'
      + '- Coordinate occupancy strategy with the front office and revenue priorities\n\n'
      + '## Requirements\n'
      + '- Experience in hospitality reservations or guest services\n'
      + '- Strong command of English, German and customer-facing communication';

    fs.writeFileSync(jobsPath, `${JSON.stringify([{
      slug: 'job-thin-localized-description',
      company: 'Grace La Margna St. Moritz',
      location: 'St. Moritz',
      title: 'Reservation Agent (m/w) - be the master in filling the house at the best price',
      description: richEnglishDescription,
      titleByLocale: {
        en: 'Reservation Agent (m/w) - be the master in filling the house at the best price',
        it: 'Agente di prenotazione (m/w) - essere il maestro nel riempire la casa al miglior prezzo',
        de: 'Reservierungsagent (m/w) - sei der Meister darin, das Haus zum besten Preis zu fuellen',
        fr: 'Agent de reservation (h/f) - etre le maitre du remplissage au meilleur prix',
      },
      descriptionByLocale: {
        en: 'Reservation Agent (m/w) - be the master in filling the house at the best price',
        it: 'Agente di prenotazione (m/w) - essere il maestro nel riempire la casa al miglior prezzo',
        de: 'Reservierungsagent (m/w) - sei der Meister darin, das Haus zum besten Preis zu fuellen',
        fr: 'Agent de reservation (h/f) - etre le maitre du remplissage au meilleur prix',
      },
      slugByLocale: { en: 'job-thin-localized-description' },
    }], null, 2)}\n`, 'utf-8');

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const target = body.targetLang || body.target;
      return {
        ok: true,
        json: async () => ({
          translatedText: target === 'it'
            ? '## Responsabilita\n- Gestire prenotazioni, prezzi e comunicazione con gli ospiti via telefono ed e-mail\n- Coordinare l occupazione con front office e obiettivi di revenue\n\n## Requisiti\n- Esperienza in prenotazioni alberghiere o guest service\n- Ottima padronanza dell inglese, del tedesco e della comunicazione con il cliente'
            : target === 'de'
              ? '## Aufgaben\n- Reservierungen, Preise und Gaestekommunikation per Telefon und E-Mail betreuen\n- Die Auslastungsstrategie mit Front Office und Revenue abstimmen\n\n## Anforderungen\n- Erfahrung in Hotelreservierungen oder im Gaesteservice\n- Sehr gute Englischkenntnisse, Deutsch und kundenorientierte Kommunikation'
              : '## Responsabilites\n- Gerer les reservations, les prix et la communication clients par telephone et e-mail\n- Coordonner l occupation avec le front office et les objectifs de revenu\n\n## Exigences\n- Experience en reservations hotelieres ou service clients\n- Excellente maitrise de l anglais, de l allemand et de la communication client',
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    await translateMissingJobLocales({ dataJobsPath: jobsPath, minDescriptionChars: 120 });
    const jobs = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(jobs[0].descriptionByLocale.en).toBe(richEnglishDescription);
    expect(jobs[0].descriptionByLocale.it).toContain('## Responsabilita');
    expect(jobs[0].descriptionByLocale.de).toContain('## Aufgaben');
    expect(jobs[0].descriptionByLocale.fr).toContain('## Responsabilites');
  });

  it('uses the authoritative structured description before the flattened source-locale slot', async () => {
    const job = {
      source: 'publisher-submitted',
      sourceLang: 'it',
      company: 'Example SA',
      companyKey: 'example',
      url: 'https://example.test/jobs/demo',
      title: 'Ruolo di prova',
      description: '- A\n- B',
      titleByLocale: {
        it: 'Ruolo di prova',
        en: 'Example role',
        de: 'Beispielrolle',
        fr: 'Poste exemple',
      },
      descriptionByLocale: {
        it: 'A B',
        en: 'A B',
        de: 'A B',
        fr: 'A B',
      },
    };

    const enriched = await enrichJobLocalesDCC(job, { minDescriptionChars: 120 }, {
      LOCALES: ['it', 'en', 'de', 'fr'],
      FORCE_LOCALIZE_COMPANY_KEYS: new Set(['example']),
      normalizeCompanyKey: (value: string) => value.toLowerCase(),
      normalizeHost: (value: string) => value,
      hostOf: (value: string) => new URL(value).host,
    });

    expect(enriched.needsRetranslation).toBe(true);
  });

  it('keeps the queue marker when SKIP_AI_TRANSLATION has complete titles but source-copied descriptions', async () => {
    process.env.SKIP_AI_TRANSLATION = '1';
    const sourceTitle = 'Facharzt Allgemeine Innere Medizin';
    const sourceDescription = 'Beschreibung der Stelle mit ausreichend langem Inhalt. '.repeat(8);
    fs.writeFileSync(jobsPath, `${JSON.stringify([{
      slug: 'job-partial-argos',
      company: 'Demo SA',
      location: 'Lugano',
      title: sourceTitle,
      description: sourceDescription,
      sourceLang: 'de',
      needsRetranslation: true,
      titleByLocale: {
        de: sourceTitle,
        it: 'Medico specialista in medicina interna',
        en: 'Specialist in general internal medicine',
        fr: 'Médecin spécialiste en médecine interne générale',
      },
      descriptionByLocale: { de: sourceDescription },
      slugByLocale: { de: 'job-partial-argos' },
    }], null, 2)}\n`, 'utf-8');

    await translateMissingJobLocales({ dataJobsPath: jobsPath });
    const [job] = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(job.needsRetranslation).toBe(true);
  });

  it('keeps the queue marker after a title succeeds while descriptions remain below the floor', async () => {
    const sourceTitle = 'Facharzt Allgemeine Innere Medizin';
    const sourceDescription = 'Beschreibung der Stelle mit ausreichend langem Inhalt. '.repeat(8);
    fs.writeFileSync(jobsPath, `${JSON.stringify([{
      slug: 'job-partial-title-success',
      company: 'Demo SA',
      location: 'Lugano',
      title: sourceTitle,
      description: sourceDescription,
      sourceLang: 'de',
      needsRetranslation: true,
      titleByLocale: {
        de: sourceTitle,
        it: sourceTitle,
        en: 'Specialist in general internal medicine',
        fr: 'Médecin spécialiste en médecine interne générale',
      },
      descriptionByLocale: {
        de: sourceDescription,
        it: 'Contenuto breve',
        en: 'Short content',
        fr: 'Contenu court',
      },
      slugByLocale: { de: 'job-partial-title-success' },
    }], null, 2)}\n`, 'utf-8');

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const text = String(body.text || body.q || '');
      const target = body.targetLang || body.target;
      return {
        ok: true,
        json: async () => ({
          translatedText: text === sourceTitle
            ? target === 'it' ? 'Medico specialista in medicina interna' : 'Specialist in general internal medicine'
            : '',
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    await translateMissingJobLocales({ dataJobsPath: jobsPath });
    const [job] = JSON.parse(fs.readFileSync(jobsPath, 'utf-8'));

    expect(job.titleByLocale.it).toBe('Medico specialista in medicina interna');
    expect(job.descriptionByLocale.en).toBe('Short content');
    expect(job.needsRetranslation).toBe(true);
  });
});
