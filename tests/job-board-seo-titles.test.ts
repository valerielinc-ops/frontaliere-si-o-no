import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildJobBoardSeo,
  countActiveJobsByLocale,
  getActiveJobCountsByLocale,
  isJobActiveForLocale,
  isJobBoardLandingPath,
  JOB_BOARD_LANDING_PATHS,
  type JobBoardLocale,
} from '../build-plugins/jobBoardSeo'
import { buildCantonLandingTitle } from '../services/seo/job-board-titles'
import {
  composeSerpJobTitle,
  escapeForBudget,
  finalizeJobBoardTitle,
  TITLE_MAX_CHARS,
} from '../build-plugins/shared/titleSuffix'

describe('buildCantonLandingTitle', () => {
  it('uses live job-offer intent for the Zurich canton landing', () => {
    const title = buildCantonLandingTitle({
      locale: 'it',
      cantonDisplay: 'Zurigo',
      count: 137,
      year: 2026,
    })
    expect(title).toContain('Offerte di lavoro in Zurigo')
    expect(title).toContain('137')
    expect(title).toContain('2026')
  })
})

describe('job-board emitter title contract', () => {
  it('measures the final title after HTML escaping, not only the raw builder value', () => {
    const raw = 'Rossi & Figli Sagl — offerte di lavoro per tecnici specializzati a Lugano e dintorni';
    const title = finalizeJobBoardTitle(raw);

    expect(escapeForBudget(title).length).toBeLessThanOrEqual(66)
    expect(title).toContain('Rossi & Figli Sagl')
  })

  it('keeps disambiguators visible for colliding overlong titles', () => {
    const measureEscaped = (value: string) => escapeForBudget(value).length;
    const role = 'Specialista amministrativo & compliance per grandi organizzazioni internazionali';
    const titleA = composeSerpJobTitle(role, 'C&A Schweiz', 'Zurigo', 'it', {
      disambiguator: 'rif. a1b2c3d4',
      measureLength: measureEscaped,
    });
    const titleB = composeSerpJobTitle(role, 'C&A Schweiz', 'Zurigo', 'it', {
      disambiguator: 'rif. e5f6a7b8',
      measureLength: measureEscaped,
    });
    const emittedA = finalizeJobBoardTitle(titleA);
    const emittedB = finalizeJobBoardTitle(titleB);

    expect(escapeForBudget(emittedA).length).toBeLessThanOrEqual(TITLE_MAX_CHARS)
    expect(escapeForBudget(emittedB).length).toBeLessThanOrEqual(TITLE_MAX_CHARS)
    expect(emittedA).not.toBe(emittedB)
    expect(emittedA).toContain('rif. a1b2c3d4')
    expect(emittedB).toContain('rif. e5f6a7b8')
  })
})

describe('isJobBoardLandingPath', () => {
  it('matches all four landing paths with trailing slash', () => {
    expect(isJobBoardLandingPath('/cerca-lavoro-ticino/')).toBe(true)
    expect(isJobBoardLandingPath('/en/find-jobs-ticino/')).toBe(true)
    expect(isJobBoardLandingPath('/de/jobs-im-tessin/')).toBe(true)
    expect(isJobBoardLandingPath('/fr/trouver-emploi-tessin/')).toBe(true)
  })

  it('matches paths without trailing slash', () => {
    expect(isJobBoardLandingPath('/cerca-lavoro-ticino')).toBe(true)
    expect(isJobBoardLandingPath('/en/find-jobs-ticino')).toBe(true)
  })

  it('does not match detail pages or unrelated paths', () => {
    expect(isJobBoardLandingPath('/cerca-lavoro-ticino/some-job-slug/')).toBe(false)
    expect(isJobBoardLandingPath('/cerca-lavoro-ticino/pagina-2/')).toBe(false)
    expect(isJobBoardLandingPath('/')).toBe(false)
    expect(isJobBoardLandingPath('/en/')).toBe(false)
    expect(isJobBoardLandingPath('')).toBe(false)
  })
})

describe('buildJobBoardSeo (F3a — CTR-optimized titles)', () => {
  const year = 2026

  it('injects the live count on title, without emoji (IT)', () => {
    const entry = buildJobBoardSeo('it', 2408, year)
    // Short <title> (50-66 chars): keyword + year + count, NO brand
    expect(entry.title).toContain('2408')
    expect(entry.title).not.toMatch(/\p{Extended_Pictographic}/u)
    expect(entry.title).toContain(`${year}`)
    expect(entry.title).toContain('Offerte di lavoro Ticino')
    // OG title retains legacy brand suffix (unconstrained length)
    expect(entry.ogT.startsWith('2408 ')).toBe(true)
    expect(entry.ogT).toContain('Offerte di Lavoro Ticino')
    // Desc includes number + primary keyword + CTA
    expect(entry.desc).toContain('2408')
    expect(entry.desc).toContain('offerte di lavoro in Ticino')
    expect(entry.desc).toContain('accesso gratuito')
  })

  it('keeps title and og title free of emoji at any count', () => {
    for (const count of [499, 500, 5000]) {
      const entry = buildJobBoardSeo('en', count, year)
      expect(entry.title).toContain(String(count))
      expect(`${entry.title} ${entry.ogT}`).not.toMatch(/\p{Extended_Pictographic}/u)
    }
  })

  it('falls back to count-less copy when count is zero', () => {
    const entry = buildJobBoardSeo('it', 0, year)
    expect(entry.title).toContain('Offerte di lavoro Ticino')
    // Zero-count desc has no numeric jobs count
    expect(entry.desc).not.toMatch(/\b\d{2,}\b/)
  })

  it('mentions primary sector keywords in every locale description', () => {
    // Desc now leads with "sanità/healthcare/Pflege/santé" as primary sector
    // anchor — matches highest-impression queries like "lavoro sanità ticino".
    const it = buildJobBoardSeo('it', 1200, year)
    expect(it.desc).toContain('sanità')
    expect(it.desc).toContain('EOC')

    const en = buildJobBoardSeo('en', 1200, year)
    expect(en.desc).toContain('healthcare')
    expect(en.desc).toContain('EOC')

    const de = buildJobBoardSeo('de', 1200, year)
    expect(de.desc).toContain('Pflege')
    expect(de.desc).toContain('EOC')

    const fr = buildJobBoardSeo('fr', 1200, year)
    expect(fr.desc).toContain('santé')
    expect(fr.desc).toContain('EOC')
  })

  it('produces locale-appropriate copy', () => {
    const en = buildJobBoardSeo('en', 2394, year)
    expect(en.title).toContain('Jobs in Ticino')
    expect(en.desc).toContain('Switzerland')

    const de = buildJobBoardSeo('de', 2394, year)
    expect(de.title).toContain('Jobs im Tessin')
    expect(de.desc).toContain('Pflege')

    const fr = buildJobBoardSeo('fr', 2406, year)
    expect(fr.title).toContain('Emploi Tessin')
    expect(fr.desc).toContain('offres')
  })

  it('is deterministic for fixed inputs', () => {
    const a = buildJobBoardSeo('it', 1234, 2026)
    const b = buildJobBoardSeo('it', 1234, 2026)
    expect(a).toEqual(b)
  })

  it('enforces 50-66 visible-char title length for SERP safety', () => {
    // The shared title module allows a 10% tolerance over the 60-char target;
    // below 50 still looks stubby.
    for (const loc of ['it', 'en', 'de', 'fr'] as const) {
      for (const count of [0, 1, 42, 148, 500, 2408, 12345]) {
        const entry = buildJobBoardSeo(loc, count, year)
        const visible = [...entry.title].length
        expect(
          visible,
          `${loc} count=${count}: "${entry.title}" length=${visible}`,
        ).toBeGreaterThanOrEqual(50)
        expect(visible).toBeLessThanOrEqual(66)
      }
    }
  })
})

describe('isJobActiveForLocale', () => {
  const longDesc = 'word '.repeat(60).trim()
  const shortDesc = 'word '.repeat(10).trim()

  it('returns true when the locale description has >=50 words', () => {
    expect(isJobActiveForLocale({ descriptionByLocale: { it: longDesc } }, 'it')).toBe(true)
  })

  it('falls back to top-level description for Italian only', () => {
    expect(isJobActiveForLocale({ description: longDesc }, 'it')).toBe(true)
    expect(isJobActiveForLocale({ description: longDesc }, 'en')).toBe(false)
  })

  it('excludes expired jobs', () => {
    expect(
      isJobActiveForLocale({ expired: true, descriptionByLocale: { it: longDesc } }, 'it'),
    ).toBe(false)
  })

  it('keeps a needsRetranslation=true job active for its own source locale (boolean)', () => {
    // needsRetranslation=true means translations FROM the source locale are
    // stale/pending — it never means the source locale's own content is bad.
    expect(
      isJobActiveForLocale(
        { needsRetranslation: true, descriptionByLocale: { it: longDesc } },
        'it',
      ),
    ).toBe(true)
    expect(
      isJobActiveForLocale(
        { needsRetranslation: true, sourceLang: 'de', descriptionByLocale: { de: longDesc } },
        'de',
      ),
    ).toBe(true)
  })

  it('excludes jobs flagged needsRetranslation (boolean) for a non-source locale', () => {
    expect(
      isJobActiveForLocale(
        { needsRetranslation: true, sourceLang: 'de', descriptionByLocale: { it: longDesc } },
        'it',
      ),
    ).toBe(false)
  })

  it('excludes jobs flagged needsRetranslation for that locale (object)', () => {
    const job = {
      needsRetranslation: { en: true },
      descriptionByLocale: { it: longDesc, en: longDesc },
    }
    expect(isJobActiveForLocale(job, 'it')).toBe(true)
    expect(isJobActiveForLocale(job, 'en')).toBe(false)
  })

  it('excludes descriptions with <50 words', () => {
    expect(
      isJobActiveForLocale({ descriptionByLocale: { it: shortDesc } }, 'it'),
    ).toBe(false)
  })
})

describe('countActiveJobsByLocale', () => {
  it('tallies active jobs per locale', () => {
    const longDesc = 'word '.repeat(60).trim()
    const shortDesc = 'word '.repeat(10).trim()
    const jobs = [
      { descriptionByLocale: { it: longDesc, en: longDesc, de: longDesc, fr: longDesc } },
      { descriptionByLocale: { it: longDesc, en: shortDesc, de: longDesc, fr: longDesc } },
      { expired: true, descriptionByLocale: { it: longDesc, en: longDesc, de: longDesc, fr: longDesc } },
    ]
    const counts = countActiveJobsByLocale(jobs)
    expect(counts).toEqual({ it: 2, en: 1, de: 2, fr: 2 })
  })
})

describe('getActiveJobCountsByLocale', () => {
  it('returns zeros when data/jobs.json is missing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jbsEo-'))
    try {
      const counts = getActiveJobCountsByLocale(tmp)
      expect(counts).toEqual({ it: 0, en: 0, de: 0, fr: 0 })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('counts the national listing inventory by default and keeps explicit canton filtering', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jbsEo-'))
    try {
      fs.mkdirSync(path.join(tmp, 'data'), { recursive: true })
      const longDesc = 'word '.repeat(60).trim()
      const jobs = [
        { id: 'ti-a', title: 'Ruolo A', company: 'Esempio SA', canton: 'TI', descriptionByLocale: { it: longDesc } },
        { id: 'ti-b', title: 'Ruolo B', company: 'Esempio SA', canton: 'TI' },
        { id: 'zh-a', title: 'Ruolo C', company: 'Esempio SA', canton: 'ZH', descriptionByLocale: { it: longDesc, en: longDesc } },
        { id: 'ti-expired', title: 'Ruolo scaduto', company: 'Esempio SA', canton: 'TI', expiredAt: new Date().toISOString() },
        {
          id: 'ti-retired', title: 'Ruolo ritirato', company: 'Esempio SA', canton: 'TI',
          url: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
          sourceUrl: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
        },
      ]
      fs.writeFileSync(path.join(tmp, 'data/jobs.json'), JSON.stringify(jobs))
      expect(getActiveJobCountsByLocale(tmp)).toEqual({ it: 3, en: 3, de: 3, fr: 3 })
      expect(getActiveJobCountsByLocale(tmp, 'TI')).toEqual({ it: 2, en: 2, de: 2, fr: 2 })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('chooses the national stable-ID winner before canton filtering', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jbsEo-'))
    try {
      fs.mkdirSync(path.join(tmp, 'data'), { recursive: true })
      const longDesc = 'word '.repeat(60).trim()
      const jobs = [
        {
          id: 'cross-canton-stable-id', title: 'Ruolo storico', company: 'Esempio SA', canton: 'TI',
          firstSeenAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
          descriptionByLocale: { it: longDesc, en: longDesc, de: longDesc, fr: longDesc },
        },
        {
          id: 'cross-canton-stable-id', title: 'Ruolo corrente', company: 'Esempio SA', canton: 'ZH',
          firstSeenAt: new Date().toISOString(),
          descriptionByLocale: { it: longDesc, en: longDesc, de: longDesc, fr: longDesc },
        },
      ]
      fs.writeFileSync(path.join(tmp, 'data/jobs.json'), JSON.stringify(jobs))

      expect(getActiveJobCountsByLocale(tmp)).toEqual({ it: 1, en: 1, de: 1, fr: 1 })
      expect(getActiveJobCountsByLocale(tmp, 'TI')).toEqual({ it: 0, en: 0, de: 0, fr: 0 })
      expect(getActiveJobCountsByLocale(tmp, 'ZH')).toEqual({ it: 1, en: 1, de: 1, fr: 1 })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('keeps static Ticino landing metadata canton-scoped', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../build-plugins/staticPagesPlugin.ts'),
      'utf8',
    )
    expect(source.match(/const jobBoardCounts = getActiveJobCountsByLocale\([^\n]+\)/g)).toEqual([
      "const jobBoardCounts = getActiveJobCountsByLocale(rootDir, 'TI')",
    ])
  })
})

describe('JOB_BOARD_LANDING_PATHS', () => {
  it('has one path per locale', () => {
    const locales: JobBoardLocale[] = ['it', 'en', 'de', 'fr']
    for (const l of locales) {
      expect(JOB_BOARD_LANDING_PATHS[l]).toMatch(/^\/.+\/$/)
    }
  })
})
