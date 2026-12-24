import { describe, expect, it } from 'vitest';
import {
 safeIsoDate,
 composeJobPageTitle,
 composeJobPageH1,
 titleCompareKey,
} from '../build-plugins/jobsSeoPagesPlugin';
import { composeSerpJobTitle, truncateHeadline, TITLE_MAX_CHARS, TITLE_BRAND_SUFFIX } from '../build-plugins/shared/titleSuffix';
import { stripLeadingSectionLabel } from '../build-plugins/shared/jobDescription/parser';

describe('safeIsoDate', () => {
 it('returns ISO-8601 string for a valid date string', () => {
 expect(safeIsoDate('2025-01-15T10:00:00Z')).toBe('2025-01-15T10:00:00.000Z');
 });

 it('returns ISO-8601 string for a valid epoch number', () => {
 const result = safeIsoDate(1737000000000);
 expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
 });

 it('returns null for null', () => {
 expect(safeIsoDate(null)).toBeNull();
 });

 it('returns null for undefined', () => {
 expect(safeIsoDate(undefined)).toBeNull();
 });

 it('returns null for an unparseable string', () => {
 expect(safeIsoDate('not-a-date')).toBeNull();
 });

 it('returns null for an empty string', () => {
 expect(safeIsoDate('')).toBeNull();
 });

 it('never returns the literal string "Invalid Date"', () => {
 const samples: unknown[] = [
 'Invalid Date',
 'NaN',
 {},
 [],
 Number.NaN,
 'Mon, bogus format',
 '0000-00-00',
 ];
 for (const s of samples) {
 const out = safeIsoDate(s);
 expect(out === null || /^\d{4}-\d{2}-\d{2}T/.test(out)).toBe(true);
 expect(out).not.toBe('Invalid Date');
 }
 });
});

describe('composeSerpJobTitle', () => {
 it('keeps the full "role — company a city" + brand when everything fits', () => {
 expect(composeSerpJobTitle('Sviluppatore', 'Acme', 'Lugano', 'it'))
 .toBe('Sviluppatore — Acme a Lugano | Frontaliere Ticino');
 });

 it('uses the locale connector (en/de "in", fr "à")', () => {
 expect(composeSerpJobTitle('Developer', 'Acme', 'Lugano', 'en')).toContain('Acme in Lugano');
 expect(composeSerpJobTitle('Entwickler', 'Acme', 'Lugano', 'de')).toContain('Acme in Lugano');
 expect(composeSerpJobTitle('Développeur', 'Acme', 'Lugano', 'fr')).toContain('Acme à Lugano');
 });

 it('drops the COMPANY before touching the role or the city', () => {
 // Live SERP offender (Bell Schweiz AG, Zell): the old composer emitted
 // "Addetto alla Pianificazione della Produzione PPS —… · rif. zell".
 const out = composeSerpJobTitle(
  'Addetto alla Pianificazione della Produzione PPS', 'Bell Schweiz AG', 'Zell', 'it');
 expect(out).toBe('Addetto alla Pianificazione della Produzione PPS a Zell');
 expect(out).not.toContain('…');
 expect(out).not.toContain('rif.');
 expect(out.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 });

 it('never emits a mid-headline ellipsis while any candidate fits', () => {
 const out = composeSerpJobTitle(
  'Very Long Senior Software Engineer Position with Specialty',
  'International Consulting Group AG', 'Lugano', 'it');
 // role+city (67) overflows 66: the role stops before "with", the city stays.
 expect(out).toBe('Very Long Senior Software Engineer Position a Lugano');
 });

 it('preserves the city tail when even the bare role overflows', () => {
 const role = 'Specialist Senior Software Engineer Backend Distributed Systems Architect';
 const out = composeSerpJobTitle(role, 'Acme', 'Lugano', 'it');
 expect(out.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 expect(out).toBe('Specialist Senior Software Engineer Backend Distributed a Lugano');
 });

 it('uses the full 66-char budget (no phantom brand reservation)', () => {
 // Old composer reserved 21 chars for a brand it then dropped 92 % of
 // the time, truncating cores at ~49 chars. A 65-char headline must now
 // survive verbatim (brand dropped, no truncation).
 const role = 'Impiegato amministrativo settore logistica e spedizioni';
 const out = composeSerpJobTitle(role, '', 'Chiasso', 'it');
 expect(out).toBe(`${role} a Chiasso`);
 expect(out.length).toBeGreaterThan(60);
 expect(out.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 });

 it('budgets the disambiguator before the cascade so it always fits', () => {
 const out = composeSerpJobTitle('Stage', 'Lidl', 'Lugano', 'it', { disambiguator: '80%' });
 expect(out).toContain(' · 80%');
 expect(out.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 });

 it('drops a malformed oversized city instead of blowing the cap (regression)', () => {
 const malformedCity = ': Ticino, Switzerland.Availability to work on-site is required. What we offer youAt ALTEN you benefit from a permanent contract.';
 const out = composeSerpJobTitle('Java Software Ingegnere', 'ALTEN Switzerland', malformedCity, 'it');
 expect(out.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 });

 it.each([
  ['it', 'Fai carriera ora: Consulente del personale (100%) Edilizia & artigianato – sede di Rivera', /^Consulente del personale Edilizia & artigianato/],
  ['en', 'Start your career now: Recruitment Consultant (100%) Construction & Skilled Trades – location Rivera', /^Recruitment Consultant Construction/],
  ['de', 'Jetzt Karriere machen: Personalberater/in (100%) Bau & Handwerk – Standort Rivera', /^Personalberater\/in/],
  ['fr', 'Faites carrière dès maintenant : Conseiller/ère en personnel (100%) Construction & artisanat – site de Rivera', /^Conseiller\/ère en personnel/],
  ['de', 'Profi am Bagger gesucht – Baumaschinist Pneu- & Raupenbagger', /^Baumaschinist Pneu- & Raupenbagger/],
  // Not slogans: a trade that is sought, a bank, a change of career.
  ['de', 'Physiotherapeut/in gesucht – gemeinsam wachsen', /^Physiotherapeut\/in gesucht/],
  ['en', 'BANK-now - Personal Loan Advisor', /^BANK-now - Personal Loan Advisor/],
  ['en', 'Career Change to Customer Attendant', /^Career Change to Customer Attendant/],
 ])('starts from the trade, not from the slogan in front of it (%s, %s)', (locale, title, start) => {
 expect(composeSerpJobTitle(title, 'Example Personal GmbH', 'Rivera', locale)).toMatch(start);
 });

 it.each([
  ['it', 'Inserimento professionale / Secondo apprendistato come elettricista di rete AFC', 'Secondo apprendistato elettricista di rete AFC'],
  ['it', 'Riconversione professionale / seconda formazione come elettricista di rete AFC', 'Seconda formazione elettricista di rete AFC'],
  ['en', 'Career change / second apprenticeship as a Network Electrician with an EFZ', 'Second apprenticeship Network Electrician EFZ'],
  ['fr', 'Reconversion professionnelle / Deuxième apprentissage en tant qu’électricien·ne de réseau CFC', 'Deuxième apprentissage électricien·ne de réseau CFC'],
 ])('keeps the trade of a second apprenticeship when it has to cut (%s)', (locale, title, start) => {
 const out = composeSerpJobTitle(title, 'Example', 'Lauperswil', locale);
 expect(out.startsWith(start), out).toBe(true);
 expect(out.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 });

 it.each([
  ["Enseignement en tant qu'ingénieur automatique: en EFZ 2027", 'Kirchberg', "Enseignement en tant qu'ingénieur automatique: en EFZ à Kirchberg"],
  ["Formation en tant qu'infirmier(e) diplômé(e) HF (m/f/a) en cours avec début en mars ou septembre", 'Walzenhausen', "Formation en tant qu'infirmier diplômé HF en cours à Walzenhausen"],
  ['Apprentissage expérimental en tant qu’ingénieur d’usine et d’appareils EFZ (début de l’apprentissage en 2028)', 'Ebikon', 'Apprentissage expérimental en tant qu’ingénieur EFZ à Ebikon'],
 ])('keeps the elision of the employer: %s', (title, city, start) => {
 const out = composeSerpJobTitle(title, 'Example', city, 'fr');
 expect(out.startsWith(start), out).toBe(true);
 });

 it('never writes a word whole where the source elides it, nor leaves the elision without its word', () => {
 for (const [locale, title] of [
  ['fr', "Place d'apprentissage d'agent d'entretien d'ouvrages et d'installations CFC à partir d'août 2027"],
  ['fr', "Deuxième apprentissage en tant qu'opératrice d'installations de l'industrie alimentaire CFC, entrée à l'automne"],
  ['fr', "Nous recherchons un aide-soignant ou une aide-soignante pour l'unité d'hospitalisation de l'hôpital d'Aigle CFC 80%"],
  ['fr', 'Stage en tant qu’assistant(e) en santé et social EBA avec début en août 2027 à l’hôpital'],
  ['it', "Cercasi un'infermiera per l'unità d'urgenza dell'ospedale d'Acquarossa, diploma d'infermiera HF, dall'autunno"],
  ['it', "Infermiere/a tra il 70% e l'80% per il servizio di psichiatria, un'attività dell'ospedale d'Acquarossa"],
  ['it', "Apprendistato come operatrice d'edilizia dell'azienda d'impianti all'avanguardia AFC dall'agosto 2027"],
 ]) {
  // Every length, so that the cut falls on each word in turn.
  for (let maxChars = 30; maxChars <= TITLE_MAX_CHARS + 30; maxChars += 1) {
   const out = composeSerpJobTitle(title, 'Example', 'Ebikon', locale, { maxChars, brand: '' });
   for (const [word] of out.matchAll(/(?<!\p{L})\p{L}+['’]\S*/gu)) expect(title.toLowerCase(), out).toContain(word.toLowerCase());
   expect(out, title).not.toMatch(/\p{L}['’](?![\p{L}\d])/u);
   expect(out, title).not.toMatch(/(?<!\p{L})(?:que|de|le|la|un|una|della|alla|dalla) [aeiouàâéèêîôù]/iu);
  }
 }
 });

 it('keeps the workload after an elision', () => {
 expect(composeSerpJobTitle("Fisioterapista con percentuale di attività dell'80%, da concordare | Physioswiss", 'Example', 'Fully', 'it')).toMatch(/^Fisioterapista con percentuale di attività dell'80%/);
 expect(composeSerpJobTitle('Impiegato/a gestione mezzi di carico / pianificazione (a) con un grado d’occupazione dell’80%', 'Example', 'Schachen', 'it')).toMatch(/^Impiegato\/a gestione mezzi di carico 80%/);
 });

 it('says the hours once', () => {
 const once = (title: string, disambiguator?: string) => {
  const out = composeSerpJobTitle(title, 'Example AG', 'Pfäffikon', 'it', { disambiguator });
  expect(out.match(/%/g), out).toHaveLength(1);
  return out;
 };
 expect(once('Assistente medico (80% - 100%)', '80-100%')).toBe('Assistente medico — Example AG a Pfäffikon · 80-100%');
 expect(once('Assistente medico 80 – 100 %', '80-100% · Part-time')).toContain('Assistente medico');
 expect(once('Dipl. Professionista in cure HF 60 - 100% (m/f/d) 60-100 %')).toContain('HF 60-100%');
 // Other hours stay: they are not the ones of the token.
 expect(composeSerpJobTitle('Assistente medico 40%', 'Example AG', 'Pfäffikon', 'it', { disambiguator: '80%' })).toContain('40%');
 });
});

describe('composeSerpJobTitle measureLength (#3402: disambiguator-branch escape-budget gap)', () => {
 // Follow-up from PR #3365's adversarial check: the internal recursive
 // buildTitleWithBrand call at titleSuffix.ts:286 (the disambiguator branch)
 // did not forward measureLength, so the brand-append decision was always
 // budgeted on the RAW (pre-escape) length even for callers whose composed
 // title is later HTML-escaped exactly once (jobsSeoPagesPlugin.ts's
 // `<title>${esc(title)}</title>`). A company/role/city containing `&`
 // expands by 4 chars on escape ("&" -> "&amp;"), which can silently push
 // an already-budgeted title past the 66-char cap post-escape.
 const esc = (s: string): string => s
 .replace(/&/g, '&amp;')
 .replace(/</g, '&lt;')
 .replace(/>/g, '&gt;')
 .replace(/"/g, '&quot;');
 const role = 'Addetto vendite senior';
 const company = 'C&A';
 const city = 'Lugano';
 const disambiguator = '80%';

 it('without measureLength (raw default): brand is appended but the escaped title overflows the cap', () => {
 const out = composeSerpJobTitle(role, company, city, 'it', { disambiguator });
 expect(out.endsWith(TITLE_BRAND_SUFFIX)).toBe(true);
 expect(out.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 // The string that actually ships in <title>${esc(title)}</title> blows
 // the cap — this is the exact gap #3402 flagged for the reachable path.
 expect(esc(out).length).toBeGreaterThan(TITLE_MAX_CHARS);
 });

 it('with escape-aware measureLength: brand is dropped so the escaped title respects the cap', () => {
 const out = composeSerpJobTitle(role, company, city, 'it', {
 disambiguator,
 measureLength: (s) => esc(s).length,
 });
 expect(out.endsWith(TITLE_BRAND_SUFFIX)).toBe(false);
 expect(esc(out).length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 });

 it('composeJobPageTitle wrapper forwards measureLength to the disambiguator branch (live call-site shape)', () => {
 const withoutFix = composeJobPageTitle(role, company, city, 'it', disambiguator);
 const withFix = composeJobPageTitle(role, company, city, 'it', disambiguator, (s) => esc(s).length);
 expect(esc(withoutFix).length).toBeGreaterThan(TITLE_MAX_CHARS);
 expect(esc(withFix).length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
 });
});

describe('truncateHeadline', () => {
 it('returns input verbatim when within budget', () => {
 expect(truncateHeadline('Short core', 40)).toBe('Short core');
 });

 it('truncates word-aware on whitespace boundary when possible', () => {
 const out = truncateHeadline('Senior Software Engineer Backend Developer', 30);
 expect(out.length).toBeLessThanOrEqual(30);
 expect(out.endsWith('…')).toBe(true);
 const lastWord = out.replace(/…$/, '').split(/\s+/).pop() ?? '';
 expect('Senior Software Engineer Backend Developer'.split(/\s+/)).toContain(lastWord);
 });

 it('never leaves a dangling delimiter before the ellipsis (live "PPS —…" regression)', () => {
 // Cut landing right after the " — " company delimiter must strip it.
 const headline = 'Addetto alla Pianificazione della Produzione PPS — Bell Schweiz AG';
 const out = truncateHeadline(headline, 54);
 expect(out).toBe('Addetto alla Pianificazione della Produzione PPS…');
 expect(out).not.toMatch(/[—–\-·|,;:&(]\s*…$/);
 });

 it('falls back to hard cut for tokens with no usable space boundary', () => {
 const out = truncateHeadline('a'.repeat(50), 20);
 expect(out.length).toBeLessThanOrEqual(20);
 expect(out.endsWith('…')).toBe(true);
 });
});

describe('stripLeadingSectionLabel', () => {
 it('strips a flattened leading "Descrizione" heading (live Bell/Zell snippet)', () => {
 expect(stripLeadingSectionLabel('Descrizione Presso la sede di Zell, il team PPS pianifica.'))
 .toBe('Presso la sede di Zell, il team PPS pianifica.');
 });

 it('strips localized variants with optional separator', () => {
 expect(stripLeadingSectionLabel('Beschreibung: Wir suchen Verstärkung.')).toBe('Wir suchen Verstärkung.');
 expect(stripLeadingSectionLabel('Description du poste Nous recherchons un agent.')).toBe('Nous recherchons un agent.');
 expect(stripLeadingSectionLabel('Job description We are hiring.')).toBe('We are hiring.');
 });

 it('keeps legitimate sentences that merely start with the word', () => {
 const legit = 'Descrizione dettagliata delle mansioni nel documento allegato.';
 expect(stripLeadingSectionLabel(legit)).toBe(legit);
 });

 it('passes through empty/absent input', () => {
 expect(stripLeadingSectionLabel('')).toBe('');
 });
});

describe('titleCompareKey', () => {
 it('titleCompareKey normalizes case and whitespace like the H1 audit', () => {
 expect(titleCompareKey('  Developer —  Acme ')).toBe(titleCompareKey('developer — acme'));
 });
});

describe('composeJobPageTitle', () => {
 const SUFFIX = ' | Frontaliere Ticino';
 const MAX = 66; // TITLE_MAX_CHARS — audit:title-length cap

 it('appends the brand suffix when total ≤ 66', () => {
 const out = composeJobPageTitle('Dev', 'Acme', 'Lugano', 'it');
 expect(out.endsWith(SUFFIX)).toBe(true);
 expect(out.length).toBeLessThanOrEqual(MAX);
 });

 it('drops brand, company and last phrase of the role before the city', () => {
 const jobTitle = 'Very Long Senior Software Engineer Position with Specialty';
 const company = 'International Consulting Group AG';
 const out = composeJobPageTitle(jobTitle, company, 'Lugano', 'it');
 expect(out.length).toBeLessThanOrEqual(MAX);
 expect(out).toBe('Very Long Senior Software Engineer Position a Lugano');
 expect(out.endsWith(SUFFIX)).toBe(false);
 });

 it('includes the city in the headline', () => {
 const out = composeJobPageTitle('Dev', 'Acme', 'Lugano', 'it');
 expect(out).toContain('Lugano');
 });

 it('produces DIFFERENT titles for the same role in different cities', () => {
 const a = composeJobPageTitle('Stage', 'Lidl', 'Lugano', 'it');
 const b = composeJobPageTitle('Stage', 'Lidl', 'Bellinzona', 'it');
 expect(a).not.toBe(b);
 });

 it('preserves the city even when the headline is long', () => {
 const jobTitle = 'Impiegato/a amministrativo/a';
 const company = 'EOC – Ente Ospedaliero Cantonale';
 const lugano = composeJobPageTitle(jobTitle, company, 'Lugano', 'it');
 const bellinzona = composeJobPageTitle(jobTitle, company, 'Bellinzona', 'it');
 const novaggio = composeJobPageTitle(jobTitle, company, 'Novaggio', 'it');
 expect(lugano).toContain('Lugano');
 expect(bellinzona).toContain('Bellinzona');
 expect(novaggio).toContain('Novaggio');
 expect(new Set([lugano, bellinzona, novaggio]).size).toBe(3);
 });

 it('does not repeat the brand suffix twice', () => {
 const out = composeJobPageTitle('Dev', 'Acme', 'Lugano', 'it');
 const matches = out.match(/Frontaliere Ticino/g);
 expect(matches?.length ?? 0).toBeLessThanOrEqual(1);
 });

 it('handles empty company gracefully', () => {
 const out = composeJobPageTitle('Dev', '', 'Lugano', 'it');
 expect(out).toContain('Lugano');
 });

 it('caps the final <title> at 66 chars even when input contains malformed body content', () => {
 // Regression: PR #36 removed the truncate net; jobs whose `city` field
 // contained the full job description body produced 400+ char titles.
 const jobTitle = 'Java Software Ingegnere';
 const company = 'ALTEN Switzerland';
 const malformedCity = ': Ticino, Switzerland.Availability to work on-site is required. What we offer youAt ALTEN you benefit from a permanent contract.';
 const out = composeJobPageTitle(jobTitle, company, malformedCity, 'it');
 expect(out.length).toBeLessThanOrEqual(MAX);
 });

 it('keeps multi-slug jobs distinct via disambiguator inside the 66-char cap', () => {
 // Same role + company + city, two different human-readable disambig
 // tokens (e.g. salary range vs work-hours percentage). Each disambig
 // must land inside the cap so audit:title-uniqueness stays green.
 // Disambiguator now formatted as ` · ${token}` (was a hash before).
 const a = composeJobPageTitle('Stage', 'Lidl', 'Lugano', 'it', '80%');
 const b = composeJobPageTitle('Stage', 'Lidl', 'Lugano', 'it', 'CHF 30-45k');
 expect(a).not.toBe(b);
 expect(a.length).toBeLessThanOrEqual(MAX);
 expect(b.length).toBeLessThanOrEqual(MAX);
 // The "· {token}" separator must be present (not the legacy "(#hash8)").
 expect(a).toContain(' · 80%');
 expect(b).toContain(' · CHF 30-45k');
 });

 it('keeps the disambiguator even when jobTitle + company + city overflow the cap', () => {
 const longJob = 'Specialist Senior Software Engineer Backend Distributed Systems';
 const out = composeJobPageTitle(longJob, 'International Consulting Group AG', 'Lugano', 'it', 'apr 2027');
 expect(out.length).toBeLessThanOrEqual(MAX);
 expect(out).toContain(' · apr 2027');
 });
});

describe('composeJobPageH1', () => {
 it('combines title and company without brand suffix', () => {
 const h1 = composeJobPageH1('Developer', 'Acme');
 expect(h1).toBe('Developer — Acme');
 expect(h1).not.toContain('Frontaliere Ticino');
 expect(h1).not.toContain('Lugano');
 });

 it('omits the connector when company is empty', () => {
 expect(composeJobPageH1('Developer', '')).toBe('Developer');
 });

 it('differs from the page title (no city, no brand)', () => {
 const title = composeJobPageTitle('Developer', 'Acme', 'Lugano', 'it');
 const h1 = composeJobPageH1('Developer', 'Acme');
 expect(h1).not.toBe(title);
 // Specifically, H1 must not contain the brand suffix
 expect(h1.includes('| Frontaliere Ticino')).toBe(false);
 });
});
