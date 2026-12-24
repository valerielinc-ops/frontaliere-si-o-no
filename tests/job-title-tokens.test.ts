import { describe, expect, it } from 'vitest';
import { createAuditor } from '../scripts/audit-title-no-disambig-hash.mjs';
import { distinctJobTitle, jobTitleTokens, type JobTitleFacts } from '../build-plugins/shared/jobTitleTokens';
import { composeSerpJobTitle, finalizeJobBoardTitle, TITLE_MAX_CHARS, titleNamingRole } from '../build-plugins/shared/titleSuffix';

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
        locale, compose, tokens: jobTitleTokens(job, locale, title), isTaken: (candidate) => taken.has(key(candidate)),
        nextNumber: () => { numbers.set(first, (numbers.get(first) ?? 1) + 1); return numbers.get(first)!; },
      });
    }
    taken.add(key(title));
    return title;
  });
}

describe('jobTitleTokens', () => {
  it('offers employer, workload, contract, town, posting date and pay, in this order', () => {
    const job = { employmentType: 'PART_TIME', salaryMin: 60400, salaryMax: 85000, postingDateSource: 'reported', datePosted: day(9), postedDate: day(9) };
    const tokens = texts(facts({ role: 'Polimeccanico/a 60 - 80 %', job }), 'it', 'Polimeccanico');
    expect(tokens.slice(0, 4)).toEqual(['STA Personal', '60-80%', 'Part-time', 'Sursee']);
    expect(tokens[4]).toMatch(/^\d{1,2} \p{L}{3,4}\.? \d{4}$/u);
    expect(tokens[5]).toBe('CHF 60-85k');
  });

  it('leaves out what the title says, full time and a date nobody reported', () => {
    const job = { employmentType: 'FULL_TIME', postingDateSource: 'unknown', postedDate: day(9) };
    expect(texts(facts({ role: 'Cuoco 100%', job }), 'it', 'Cuoco — STA Personal AG a Sursee')).toEqual([]);
  });

  it('does not offer an employer the title already names, whatever the spelling', () => {
    expect(texts(facts({ company: 'Physio Alfa' }), 'de', 'PHYSIOTHERAPEUT | PhysioAlfa')).toEqual(['Sursee']);
    expect(texts(facts({ company: 'Hôtel Alfa SA' }), 'fr', 'Réceptionniste HOTEL ALFA')).toEqual(['Sursee']);
  });

  it('speaks the language of the page', () => {
    const contracts = LOCALES.map((locale) => texts(facts({ company: '', city: '', job: { employmentType: 'TEMPORARY' } }), locale)[0]);
    expect(contracts).toEqual(['Temporaneo', 'Temporary', 'Befristet', 'Temporaire']);
  });
});

describe('distinct job titles', () => {
  const role = 'Polimeccanico/a - Produzione CNC con infrastrutture moderne';

  it('tells twins apart with a fact, and keeps the role before the employer', () => {
    expect(titlesOf([
      facts({ role }),
      facts({ role }),
      facts({ role, job: { salaryMin: 60000, salaryMax: 85000 } }),
    ], 'it')).toEqual([
      'Polimeccanico/a - Produzione CNC con infrastrutture a Sursee',
      'Polimeccanico/a - Produzione CNC a Sursee · STA Personal',
      'Polimeccanico/a - Produzione CNC a Sursee · CHF 60-85k',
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

describe('composeSerpJobTitle', () => {
  const headline = (role: string, company: string, city: string, locale: Locale) => composeSerpJobTitle(role, company, city, locale)
    .replace(/ \| Frontaliere Ticino$/, '');

  it.each([
    // The employer's codes say nothing to who searches.
    ['it', 'Customer Advisor Team Lugano - ref. 1159', 'Banca Alfa', 'Lugano', 'Customer Advisor Team Lugano — Banca Alfa'],
    ['de', 'P2622 - Prüfungs- und CAPA-Leitung', 'Pharma Alfa', 'Lausanne', 'Prüfungs- und CAPA-Leitung — Pharma Alfa in Lausanne'],
    ['en', 'M365 Engineer (80-100%)', 'Alfa AG', 'Bern', 'M365 Engineer (80-100%) — Alfa AG in Bern'],
    ['fr', '2027 - Apprentissage employé de commerce CFC', 'Banque Alfa', 'Sion', '2027 - Apprentissage employé de commerce CFC — Banque Alfa à Sion'],
    ['de', 'Kundenberater Team Zug 100% - Ref. 1116', 'Alfa Bank', 'Zug', 'Kundenberater Team Zug 100% — Alfa Bank'],
    // A word the source says twice is said once, also when the whole role fits.
    ['en', 'Junior Project Manager Heating EFZ EFZ', 'Alfa AG', 'Luzern', 'Junior Project Manager Heating EFZ — Alfa AG in Luzern'],
    ['fr', 'Gestionnaire de projet Chauffage CFC CFC', 'Alfa SA', 'Sion', 'Gestionnaire de projet Chauffage CFC — Alfa SA à Sion'],
    // The filler goes before the qualification does; it stays when both fit.
    ['de', 'Lehrstelle als Detailhandelsassistent/in EBA Lebensmittel 2027', 'Laden Alfa', 'Escholzmatt-Marbach', 'Lehrstelle Detailhandelsassistent/in EBA in Escholzmatt-Marbach'],
    ['it', 'Apprendistato come installatore di impianti sanitari AFC (da agosto 2027)', 'Impianti Alfa', 'Kirchlindach', 'Apprendistato installatore di impianti sanitari AFC a Kirchlindach'],
    ['en', 'Apprenticeship as a retail assistant EBA Lebensmittel 2027', 'Shop Alfa', 'Welschenrohr-Gänsbrunnen', 'Apprenticeship retail assistant EBA in Welschenrohr-Gänsbrunnen'],
    ['fr', 'Apprentissage en tant que spécialiste du transport routier CFC (dès août)', 'Transports Alfa', 'Emmen', 'Apprentissage spécialiste du transport routier CFC à Emmen'],
    ['de', 'Lehrstelle als Koch/Köchin EFZ', 'Hotel Alfa', 'Bern', 'Lehrstelle als Koch/Köchin EFZ — Hotel Alfa in Bern'],
    ['de', 'Lehrstelle als Detailhandelsassistent/in EBA Lebensmittel 2027', 'VOLG', 'Bonaduz', 'Lehrstelle als Detailhandelsassistent/in EBA — VOLG in Bonaduz'],
    // «am» waits for its noun.
    ['de', 'Physiotherapeut/in 40 – 80% gesucht, 8008 Seefeld ZH am Zürichsee', 'Praxis Alfa', 'Zürich', 'Physiotherapeut/in 40-80% gesucht, 8008 Seefeld ZH in Zürich'],
    // Past the place, what follows a dash is the slogan of the ad: whole or absent.
    ['de', 'Stellenanzeige Physiotherapeut/in (50–100%) in Liestal – Genug Zeit für deine Patienten, volle Entlastung', 'Praxis Alfa', 'Liestal', 'Stellenanzeige Physiotherapeut/in 50-100% in Liestal — Praxis Alfa'],
    ['en', 'Job posting for a physiotherapist (50–100%) in Liestal (near Basel) – Enough time for your patients', 'Practice Alfa', 'Liestal', 'Job posting for a physiotherapist 50-100% in Liestal'],
    ['it', 'Fisioterapista (40–80%) a Lugano – aiuta a plasmare il nostro team in crescita', 'Studio Alfa', 'Lugano', 'Fisioterapista 40-80% a Lugano — Studio Alfa'],
    ['fr', 'Physiothérapeute (60–100%) à Sion – aider à façonner notre équipe en pleine croissance', 'Cabinet Alfa', 'Sion', 'Physiothérapeute 60-100% à Sion — Cabinet Alfa'],
    ['de', 'Koch in Bern – Hotel am See', 'Hotel Alfa', 'Bern', 'Koch in Bern – Hotel am See — Hotel Alfa'],
    ['it', 'Product Manager (Ref. : 2026-245)', 'Alfa SA', 'Lugano', 'Product Manager — Alfa SA a Lugano'],
    ['de', 'Produktionsleiter (SR-ECO-LO-2026-250-LD)', 'Labor Alfa', 'Genf', 'Produktionsleiter — Labor Alfa in Genf'],
    ['it', 'Curatore (SR-ECO-LO-2026-250-LD)', 'Laboratorio Alfa', 'Ginevra', 'Curatore — Laboratorio Alfa a Ginevra'],
    ['en', 'Process Engineer (m/f/d) - REF303629G', 'Alfa AG', 'Visp', 'Process Engineer (m/f/d) — Alfa AG in Visp'],
    ['fr', 'Aide-soignant·e, spécifications 101152', 'Clinique Alfa', 'Sion', 'Aide-soignant·e — Clinique Alfa à Sion'],
    // Years, grades, contract names and qualifications are not codes.
    ['de', 'Sachbearbeiter/in Abt. III, Lehrstelle 2027', 'Amt Alfa', 'Zug', 'Sachbearbeiter/in Abt. III, Lehrstelle 2027 — Amt Alfa in Zug'],
    ['it', 'Auditor ISO 9001', 'Alfa SA', 'Chiasso', 'Auditor ISO 9001 — Alfa SA a Chiasso'],
    // The invitation in front of the role is not the role.
    ['de', 'Wir suchen Sie: Eine Klassenhilfe für die 4. Klasse (ca. 5 Stunden/Woche)', 'Schule Alfa', 'Biel/Bienne', 'Klassenhilfe für die 4. Klasse — Schule Alfa in Biel/Bienne'],
    ['en', 'We are looking for you: A class help for the 4th grade (about 5 hours / week)', 'Schule Alfa', 'Biel/Bienne', 'Class help for the 4th grade — Schule Alfa in Biel/Bienne'],
    ['it', 'La cerchiamo: un’assistente di classe per la 4ª classe', 'Scuola Alfa', 'Bienne', 'Assistente di classe per la 4ª classe — Scuola Alfa a Bienne'],
    ['fr', 'Nous vous recherchons: Une aide en classe pour la 4ème année', 'École Alfa', 'Bienne', 'Aide en classe pour la 4ème année — École Alfa à Bienne'],
    ['de', 'Schreiner/in Maschinist gesucht!', 'Holz Alfa AG', 'Uster', 'Schreiner/in Maschinist gesucht — Holz Alfa AG in Uster'],
    ['en', 'The primary school Alfa is looking for a teacher for school curative education IF in cycle 2', 'Schule Alfa', 'Alfa', 'Teacher for school curative education IF in cycle 2 — Schule Alfa'],
    ['de', 'Engagiert, kompetent, flexibel? Wir suchen genau Sie als Fachlehrperson textiles Gestalten 35% ab August 27', 'Schule Alfa', 'Bern', 'Fachlehrperson textiles Gestalten 35% ab August 27 in Bern'],
    ['de', 'Luxushotel sucht Director of Brand & Marketing (m/w/d)', 'Alfa AG', 'St. Moritz', 'Director of Brand & Marketing (m/w/d) — Alfa AG in St. Moritz'],
    ['it', 'Stiamo crescendo! Cresci con noi? Cerchiamo un/a fisioterapista (40–100%)', 'Studio Alfa', 'Worb', 'Fisioterapista (40–100%) — Studio Alfa a Worb'],
    ['it', 'Cercasi urgentemente! Insegnante di francese', 'Scuola Alfa', 'Chur', 'Insegnante di francese — Scuola Alfa a Chur'],
    ['en', 'Seeking a replacement physiotherapist', 'Alfa Clinic', 'Delémont', 'Replacement physiotherapist — Alfa Clinic in Delémont'],
    ['fr', 'Nous VOUS recherchons comme civiliste engagé', 'École Alfa', 'Bulle', 'Civiliste engagé — École Alfa à Bulle'],
    // Words that only begin like an invitation are the role.
    ['fr', 'Chercheur postdoctoral en géométrie', 'Institut Alfa', 'Lausanne', 'Chercheur postdoctoral en géométrie — Institut Alfa à Lausanne'],
    ['fr', 'Assistant de recherche clinique', 'Institut Alfa', 'Sion', 'Assistant de recherche clinique — Institut Alfa à Sion'],
    ['de', 'Suchtberater/in', 'Beratung Alfa', 'Visp', 'Suchtberater/in — Beratung Alfa in Visp'],
    ['de', 'Fachperson Sucht und Prävention', 'Beratung Alfa', 'Visp', 'Fachperson Sucht und Prävention — Beratung Alfa in Visp'],
    // An invitation without a role is whole and with who invites, or it gives way.
    ['de', 'Teamplayer gesucht!', 'Praxis Alfa', 'Baar', 'Teamplayer gesucht — Praxis Alfa in Baar'],
    ['de', 'Wir suchen DICH zur Verstärkung unseres jungen, engagierten Teams', 'Praxis Alfa', 'Uznach', 'Stelle — Praxis Alfa in Uznach'],
    ['it', 'Stiamo cercando di rafforzare il nostro team giovane e impegnato', 'Studio Alfa', 'Uznach', 'Offerta di lavoro — Studio Alfa a Uznach'],
    ['en', 'We are looking for YOU to strengthen our young, committed team', 'Alfa Clinic', 'Uznach', 'Job — Alfa Clinic in Uznach'],
    ['fr', 'Nous sommes à votre recherche pour renforcer notre équipe jeune et engagée', 'Cabinet Alfa', 'Uznach', 'Offre d’emploi — Cabinet Alfa à Uznach'],
    // The employer the role names is not said again.
    ['de', 'Verkaufsberater/in - 80% - Sport Alfa Schaffhausen', 'Sport Alfa', 'Schaffhausen', 'Verkaufsberater/in - 80% - Sport Alfa Schaffhausen'],
    ['it', 'Fisioterapista 50% | PhysioAlfa', 'Physio Alfa', 'Monthey', 'Fisioterapista 50% | PhysioAlfa a Monthey'],
    ['fr', 'Chauffeur·euse de CAR ALFA', 'Car Alfa AG', 'Ilanz', 'Chauffeur·euse de CAR ALFA à Ilanz'],
    ['en', 'Pharmacist (m/f/d)', 'Alfa AG (Alfa)', 'Bern', 'Pharmacist (m/f/d) — Alfa AG in Bern'],
    // A connector left open in capitals, or before the town.
    ['it', 'RESPONSABILE DI PROGETTO IN INGEGNERIA DEI PROCESSI PER IMPIANTI DI DEPURAZIONE', 'Alfa Consulting', 'Luzern', 'RESPONSABILE DI PROGETTO IN INGEGNERIA DEI PROCESSI a Luzern'],
    ['de', 'BEGLEITPERSON FÜR UNSEREN SPRINGERPOOL IM WOHNBEREICH 60 - 90%', 'Stiftung Alfa', 'Kloten', 'BEGLEITPERSON FÜR UNSEREN SPRINGERPOOL IM WOHNBEREICH in Kloten'],
    ['en', 'PROJECT MANAGER, PROCESS ENGINEERING FOR WASTEWATER TREATMENT PLANTS', 'Alfa Consulting', 'Luzern', 'PROJECT MANAGER, PROCESS ENGINEERING — Alfa Consulting in Luzern'],
    ['fr', 'DESSINATEUR·RICE EN BÂTIMENT SPÉCIALISÉ·E EN PLANIFICATION D’EXÉCUTION 80-100%', 'Alfa Consulting', 'Luzern', 'DESSINATEUR·RICE EN BÂTIMENT SPÉCIALISÉ·E à Luzern'],
    ['fr', 'Aide-soignant·e à temps partiel/à', 'Clinique Alfa', 'Genève', 'Aide-soignant·e à temps partiel — Clinique Alfa à Genève'],
    // Letters that name something close a title.
    ['de', 'Lehrperson Sekundarstufe I', 'Schule Alfa', 'Zug', 'Lehrperson Sekundarstufe I — Schule Alfa in Zug'],
    ['de', 'Kranführer Kat. A', 'Bau Alfa', 'Chur', 'Kranführer Kat. A — Bau Alfa in Chur'],
    ['en', 'Team Lead Data & AI', 'Alfa Ltd', 'Zug', 'Team Lead Data & AI — Alfa Ltd in Zug'],
    ['en', 'Carpenter, Sufers region', 'Alfa AG', '', 'Carpenter, Sufers region — Alfa AG'],
    // A qualification next to an abbreviation this code does not know stays.
    ['fr', 'Vendeur en restauration (FH/D)', 'Société coopérative Alfa Genève', 'Carouge', 'Vendeur en restauration (FH/D) à Carouge'],
    ['de', 'Praktikum in Forschung und Entwicklung der Lebensmittelchemie (Uni/ETH/FH)', 'Alfa AG', 'Zug', 'Praktikum in Forschung und Entwicklung Uni/ETH/FH — Alfa AG in Zug'],
    ['de', 'Dipl. Fachfrau / Dipl. Fachmann Operationstechnik HF (OT HF/TOA) 80-100%', 'Spital Alfa', 'Wetzikon', 'Dipl. Fachfrau Operationstechnik HF — Spital Alfa in Wetzikon'],
    // Said once; and a bracket the source left open says nothing.
    ['de', 'Junior-Projektleiter Heizung (Heizungsplaner EFZ und/oder Heizungsmonteur/Chefmonteur EFZ)', 'Alfa Consulting', 'Luzern', 'Junior-Projektleiter Heizung EFZ — Alfa Consulting in Luzern'],
    ['de', '<![CDATA[Physiotherapeutin EFZ]]>', 'Klinik Alfa', 'Zug', 'Physiotherapeutin EFZ — Klinik Alfa in Zug'],
    ['en', 'Data Analyst (80-10', 'Alfa Bank', 'Chur', 'Data Analyst — Alfa Bank in Chur'],
    // Qualification, grade and part time outlive the employer's name; full time goes first.
    ['it', 'Installatore di impianti sanitari e di riscaldamento AFC (m/f/d) 80-100%', 'Alfa Sagl', 'Zugo', 'Installatore di impianti sanitari e di riscaldamento AFC a Zugo'],
    ['de', 'Dipl. Pflegefachfrau / Dipl. Pflegefachmann HF/FH (a) 40 - 60 %', 'Klinik Alfa', 'Zürich', 'Dipl. Pflegefachfrau HF/FH 40-60% — Klinik Alfa in Zürich'],
    ['de', 'Fachspezialist/in Logistik, Lager und Unterhalt EFZ (100%)', 'Transporte Alfa AG', 'Altdorf', 'Fachspezialist/in Logistik, Lager und Unterhalt EFZ in Altdorf'],
    ['fr', 'Gestionnaire du commerce de détail spécialisé CFC (h/f/d) 100%', 'Société coopérative Alfa', 'Vevey', 'Gestionnaire du commerce de détail spécialisé CFC à Vevey'],
    ['en', 'Registered Nurse HF / FH for the interdisciplinary emergency ward 60%', 'Hospital Alfa', 'Chur', 'Registered Nurse HF/FH 60% — Hospital Alfa in Chur'],
    ['it', 'Sviluppatore di applicazioni (Senior) per la piattaforma dei pagamenti', 'Banca Alfa', 'Zugo', 'Sviluppatore di applicazioni (Senior) — Banca Alfa a Zugo'],
    ['de', 'Projektleiter/in (Junior) für den Ausbau und Unterhalt der Tramlinien', 'Verkehrsbetriebe Alfa', 'Basel', 'Projektleiter/in (Junior) für den Ausbau und Unterhalt in Basel'],
    ['it', 'Medico assistente senior 50% per la medicina interna generale', 'Clinica Alfa', 'Mendrisio', 'Medico assistente senior 50% per la medicina interna a Mendrisio'],
    // The legal form of the employer goes before the employer.
    ['it', 'Responsabile del servizio clienti', 'Consorzio Alfa e Omega AG', 'Zug', 'Responsabile del servizio clienti — Consorzio Alfa e Omega a Zug'],
    // A town the role or the employer names is not repeated.
    ['it', 'Consulente per l’agenzia generale Zug', '', 'Zug', 'Consulente per l’agenzia generale Zug'],
    ['it', 'Giardiniere', 'Città di Lugano', 'Lugano', 'Giardiniere — Città di Lugano'],
    // No word is left waiting for the next one.
    ['it', 'Assistente di direzione dal 1° gennaio fino a', '', 'Zofingen', 'Assistente di direzione dal 1° gennaio a Zofingen'],
    ['de', 'Verkaufsberater/in Innendienst 100% ab', 'Alfa AG', 'Belp', 'Verkaufsberater/in Innendienst 100% — Alfa AG in Belp'],
    ['it', 'Ingegnere ambientale per la riduzione dell’inquinamento atmosferico', '', 'Affoltern am Albis', 'Ingegnere ambientale a Affoltern am Albis'],
    ['it', 'Elettricista di montaggio per nuove costruzioni e ristrutturazioni', '', 'Gossau', 'Elettricista di montaggio per nuove costruzioni a Gossau'],
    ['it', 'Specialista in cure intensive e urgenze pediatriche (m/f/d) 80.5 - 100%', '', 'Lugano', 'Specialista in cure intensive e urgenze pediatriche a Lugano'],
    ['de', 'Montage-Elektriker/in für anspruchsvolle Neu- und Umbauten in der Region', '', 'Affoltern am Albis', 'Montage-Elektriker/in in Affoltern am Albis'],
    ['en', 'Communications Specialist with a focus on political communications', '', 'Solothurn', 'Communications Specialist in Solothurn'],
    // Two jobs in one title: the second is whole or absent.
    ['it', 'Specialista in economia domestica AFC oppure addetto ai servizi CFP', 'Casa Alfa', 'Küsnacht', 'Specialista in economia domestica AFC — Casa Alfa a Küsnacht'],
    // Without a title the employer is the title.
    ['it', '(m/f/d)', 'Alfa SA', 'Sursee', 'Alfa SA a Sursee'],
    ['en', '', 'Alfa Ltd', 'Zug', 'Alfa Ltd in Zug'],
    // Without either it says what the page is, never the town alone.
    ['it', '(m/f)', '', 'Chur', 'Offerta di lavoro a Chur'],
    ['de', '', '', 'Sursee', 'Stelle in Sursee'],
  ] as const)('%s: %s', (locale, role, company, city, expected) => {
    expect(headline(role, company, city, locale)).toBe(expected);
  });
});

describe('titleNamingRole', () => {
  it('takes the role from another title only when this one just invites', () => {
    expect(titleNamingRole('Wir suchen DICH zur Verstärkung unseres Teams', ['', undefined, 'Cerchiamo:', 'Fisioterapista (m/f)'])).toBe('Fisioterapista (m/f)');
    expect(titleNamingRole('Wir suchen DICH zur Verstärkung unseres Teams', ['Cerchiamo di rafforzare il team'])).toBe('Wir suchen DICH zur Verstärkung unseres Teams');
    expect(titleNamingRole('Wir suchen eine Logopädin', ['Logopedista'])).toBe('Wir suchen eine Logopädin');
    expect(titleNamingRole('', ['Logopedista'])).toBe('');
  });
});

describe('audit-title-no-disambig-hash', () => {
  it.each([
    ['cerca-lavoro-ticino/a', 'Cuoco a Lugano · rif. a7fc241b', 1],
    ['fr/trouver-emploi-tessin/a', 'Cuisinier à Lugano · réf. abc1', 1],
    ['articoli-ticino/a', 'Notizia (#a7fc241b)', 1],
    ['cerca-lavoro-ticino/a', 'Product Manager (Ref. : 2026-245) a Lugano · 80%', 1],
    ['cerca-lavoro-ticino/a', 'Customer Advisor Team Lugano - ref. 1159 — Banca Alfa', 1],
    ['de/jobs-im-tessin/a', 'Kundenberater Team Zug 100% - Ref. 1116 — Alfa Bank', 1],
    ['de/jobs-im-tessin/a', 'Produktionsleiter (SR-ECO-LO-2026-250-LD) in Genf', 1],
    ['cerca-lavoro-ticino/a', 'Impiegata AFC 60% — Alfa SA a Lugano · 12 dic 2026 · annuncio 2', 0],
    ['articoli-ticino/a', 'Legge federale (1140)', 0],
  ])('%s: %s', async (dir, title, offenders) => {
    const audit = createAuditor();
    audit.collect(`dist/${dir}/index.html`, `<title>${title}</title>`);
    expect((await audit.report()).offendersTotal).toBe(offenders);
  });
});

describe('pay token provenance', () => {
  it('marks an estimated range as an estimate in every language, and only then', () => {
    const words = { it: '(stima)', en: '(est.)', de: '(Schätzung)', fr: '(est.)' } as const;
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const range = (salarySource: string) => texts(facts({ job: { salaryMin: 60000, salaryMax: 85000, salarySource } }), locale);
      expect(range('estimated')).toContain(`CHF 60-85k ${words[locale]}`);
      expect(range('reported')).toContain('CHF 60-85k');
    }
  });
});
