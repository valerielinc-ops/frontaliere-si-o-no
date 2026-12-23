import { describe, expect, it } from 'vitest';
import { createAuditor } from '../scripts/audit-title-no-disambig-hash.mjs';
import { distinctJobTitle, jobTitleTokens, type JobTitleFacts } from '../build-plugins/shared/jobTitleTokens';
import { composeSerpJobTitle, finalizeJobBoardTitle, TITLE_MAX_CHARS } from '../build-plugins/shared/titleSuffix';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const facts = (over: Partial<JobTitleFacts> = {}): JobTitleFacts => ({ role: 'Polimeccanico/a', company: 'STA Personal AG', city: 'Sursee', job: {}, ...over });
const texts = (f: JobTitleFacts, locale: Locale = 'it', title = f.role) => jobTitleTokens(f, locale, title).map(({ text }) => text);

/** Titles of a run of jobs, the way the page loop claims them. */
function titlesOf(jobs: readonly JobTitleFacts[], locale: Locale): string[] {
  const taken = new Set<string>();
  const numbers = new Map<string, number>();
  const key = (title: string) => finalizeJobBoardTitle(title).toLowerCase();
  return jobs.map((job) => {
    const compose = (disambiguator = '', replaces: ReadonlySet<string> = new Set()) => composeSerpJobTitle(
      job.role, replaces.has('company') ? '' : job.company, replaces.has('city') ? '' : job.city, locale, { disambiguator });
    let title = compose();
    if (taken.has(key(title))) {
      const first = key(title);
      title = distinctJobTitle({
        locale, title, compose, tokens: jobTitleTokens(job, locale, title), isTaken: (candidate) => taken.has(key(candidate)),
        nextNumber: () => { numbers.set(first, (numbers.get(first) ?? 1) + 1); return numbers.get(first)!; },
      });
    }
    taken.add(key(title));
    return title;
  });
}

describe('jobTitleTokens', () => {
  it('offers employer, town, workload, contract, posting date and pay, in this order', () => {
    const job = { employmentType: 'PART_TIME', salaryMin: 60400, salaryMax: 85000, postingDateSource: 'reported', datePosted: day(9), postedDate: day(9) };
    const tokens = texts(facts({ role: 'Polimeccanico/a 60 - 80 %', job }), 'it', 'Polimeccanico');
    expect(tokens.slice(0, 4)).toEqual(['STA Personal', 'Sursee', '60-80%', 'Part-time']);
    expect(tokens[4]).toMatch(/^\d{1,2} \p{L}{3,4}\.? \d{4}$/u);
    expect(tokens[5]).toBe('CHF 60-85k');
  });

  it('leaves out what the title says, full time and a date nobody reported', () => {
    const job = { employmentType: 'FULL_TIME', postingDateSource: 'unknown', postedDate: day(9) };
    expect(texts(facts({ role: 'Cuoco 100%', job }), 'it', 'Cuoco — STA Personal AG a Sursee')).toEqual([]);
  });

  it('speaks the language of the page', () => {
    const contracts = LOCALES.map((locale) => texts(facts({ company: '', city: '', job: { employmentType: 'TEMPORARY' } }), locale)[0]);
    expect(contracts).toEqual(['Temporaneo', 'Temporary', 'Befristet', 'Temporaire']);
  });
});

describe('distinct job titles', () => {
  const role = 'Polimeccanico/a - Produzione CNC con infrastrutture moderne';

  it('tells twins apart with more of the role first, then with a fact', () => {
    expect(titlesOf([
      facts({ role }),
      facts({ role }),
      facts({ role, job: { salaryMin: 60000, salaryMax: 85000 } }),
    ], 'it')).toEqual([
      'Polimeccanico/a — STA Personal AG a Sursee | Frontaliere Ticino',
      'Polimeccanico/a - Produzione CNC a Sursee | Frontaliere Ticino',
      'Polimeccanico/a - Produzione CNC a Sursee · STA Personal',
    ]);
  });

  it.each(LOCALES)('never writes a code, repeats a title or exceeds the budget, not even for equal records (%s)', async (locale) => {
    const codes = { id: 'sta-personal-sursee-a7fc241b', slug: 'polimeccanico-sursee-a7fc241b', jobId: 'a7fc241b' };
    const jobs = [role, 'Cuoco', 'Infermiera/e diplomata/o HF/FH per turno notturno fisso nella riabilitazione precoce (f/m/a) 80 - 100 %']
      .flatMap((name) => [{}, { employmentType: '80%' }, { salaryMin: 60000, salaryMax: 85000 }, {}, {}, {}]
        .map((job) => facts({ role: name, job: { ...codes, ...job } })));
    const titles = titlesOf(jobs, locale);
    expect(new Set(titles.map((title) => title.toLowerCase())).size, titles.join('\n')).toBe(jobs.length);
    const audit = createAuditor();
    for (const [i, title] of titles.entries()) {
      expect(title.length, title).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      expect(title).not.toMatch(/…|a7fc241b|[0-9a-f]{8}/);
      audit.collect(`dist/cerca-lavoro-ticino/a-${i}/index.html`, `<title>${title}</title>`);
    }
    expect((await audit.report()).offendersTotal).toBe(0);
  });
});

describe('composeSerpJobTitle on a role longer than the title', () => {
  it.each([
    // Brackets and workload go before the words of the role.
    ['Infermiera (a) 80 - 100 %', 'Rega', 'Zug', 'Infermiera (a) 80 - 100 % — Rega a Zug | Frontaliere Ticino'],
    ['Specialista in cure intensive e urgenze pediatriche (m/f/d) 80.5 - 100%', '', 'Lugano', 'Specialista in cure intensive e urgenze pediatriche a Lugano'],
    ['Assistente di direzione tra 80 e 100% per il servizio di psichiatria', '', 'Monthey', 'Assistente di direzione per il servizio di psichiatria a Monthey'],
    // The cut falls before a preposition, never after one or after an adjective.
    ['Elettricista di montaggio per nuove costruzioni e ristrutturazioni', '', 'Gossau', 'Elettricista di montaggio per nuove costruzioni a Gossau'],
    ['Ingegnere per lo sviluppo e la messa in servizio di reti di telecomunicazione', '', 'Lugano', 'Ingegnere per lo sviluppo e la messa in servizio di reti a Lugano'],
    // The legal form of the employer goes before the employer.
    ['Responsabile del servizio clienti', 'Consorzio Alfa e Omega AG', 'Zug', 'Responsabile del servizio clienti — Consorzio Alfa e Omega a Zug'],
    // A town the role or the employer names is not repeated.
    ['Consulente per l’agenzia generale Zug', '', 'Zug', 'Consulente per l’agenzia generale Zug | Frontaliere Ticino'],
    ['Giardiniere', 'Città di Lugano', 'Lugano', 'Giardiniere — Città di Lugano | Frontaliere Ticino'],
  ])('%s', (role, company, city, expected) => {
    expect(composeSerpJobTitle(role, company, city, 'it')).toBe(expected);
  });

  it('does not end on half a German compound or on an adjective', () => {
    expect(composeSerpJobTitle('Montage-Elektriker/in für anspruchsvolle Neu- und Umbauten in der Region', '', 'Affoltern am Albis', 'de'))
      .toBe('Montage-Elektriker/in in Affoltern am Albis | Frontaliere Ticino');
  });
});

describe('audit-title-no-disambig-hash', () => {
  it.each([
    ['cerca-lavoro-ticino/a', 'Cuoco a Lugano · rif. a7fc241b', 1],
    ['fr/trouver-emploi-tessin/a', 'Cuisinier à Lugano · réf. abc1', 1],
    ['articoli-ticino/a', 'Notizia (#a7fc241b)', 1],
    ['cerca-lavoro-ticino/a', 'Product Manager (Ref. : 2026-245) a Lugano · 80%', 0],
  ])('%s: %s', async (dir, title, offenders) => {
    const audit = createAuditor();
    audit.collect(`dist/${dir}/index.html`, `<title>${title}</title>`);
    expect((await audit.report()).offendersTotal).toBe(offenders);
  });
});
