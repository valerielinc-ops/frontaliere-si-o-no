import { describe, expect, it } from 'vitest';
import { COMPANY_CITY_COPY } from '@/build-plugins/shared/companyCityCopy';
import { renderCompanyHubAbout, renderCompanyHubFrontalierFacts } from '@/build-plugins/shared/companyHubFacts';
import { renderCompanyProfile } from '@/build-plugins/shared/companyProfileFacts';
import { renderExpiredJobFaq, renderExpiredJobFrontalierInfo } from '@/build-plugins/shared/expiredJobFaq';
import { buildHubFaqHtml } from '@/build-plugins/seoHubsPlugin';
import { WEEKLY_EMPLOYERS_PROSE } from '@/build-plugins/shared/weeklyEmployersCopy';
import { socialShareRange } from '@/build-plugins/shared/salaryLandingShell';

/**
 * The employer pages used to print recruiting times, bonus sizes, a «typical»
 * 18-28 % deduction and a five-week holiday right for over-50s. None had a
 * source and the last one is not in the law.
 */
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const esc = (raw: string): string => raw.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function pages(locale: (typeof LOCALES)[number]): string {
  const args = { employer: 'Rossi & Figli SA', city: 'Lugano', jobsCount: 1 };
  const facts = {
    companyName: 'Rossi & Figli SA', displayCanton: 'Ticino', cantonCode: 'TI', primaryLocation: 'Lugano',
    locationsHtml: '<a href="/x/">Lugano</a>', companyContracts: ['X'], jobCount: 1, locale, esc,
  };
  const city = COMPANY_CITY_COPY[locale];
  return [
    city.intro({ employer: args.employer, city: args.city, topRoles: [] }),
    city.editorial(args),
    city.methodology({ ...args, delta: 0, hasHistoricalDelta: false }),
    city.updateAnswer,
    city.teleworkAnswer(args.employer),
    ...city.frontalier(args),
    renderCompanyHubAbout(facts),
    renderCompanyHubFrontalierFacts(facts),
    renderExpiredJobFaq({ locale, canton: 'Ticino', lamalHref: '/x/' }),
    renderExpiredJobFrontalierInfo({ locale, location: 'Lugano', canton: 'Ticino', isTicino: true }),
    WEEKLY_EMPLOYERS_PROSE[locale].indexMethodology,
    WEEKLY_EMPLOYERS_PROSE[locale].indexUse,
    WEEKLY_EMPLOYERS_PROSE[locale].editorial('Lugano'),
    WEEKLY_EMPLOYERS_PROSE[locale].methodology,
    ...Object.values(WEEKLY_EMPLOYERS_PROSE[locale].context({ city: 'Lugano', isRegional: false, jobsCount: 12, companiesCount: 4 })),
  ].join('\n');
}

describe('employer page copy', () => {
  it.each(LOCALES)('prints no unsourced range or duration (%s)', (locale) => {
    const text = pages(locale);
    // Ranges of weeks, days, minutes or interview rounds, and money or bonus ranges.
    expect(text).not.toMatch(/\d+\s*[-–]\s*\d+\s*(?:settiman|week|Woche|semaine|giorn|day|Tag|jour|minut|Minut|mesi|month|Monat|mois|step)/);
    expect(text).not.toMatch(/18\s*[-–]\s*28|8\s*[-–]\s*12\s*%|5\s*[-–]\s*15\s*%|1[.,]5\s*[-–]\s*3\s*%/);
    expect(text).not.toMatch(/(?:over|über|oltre i|sopra i|plus de)[- ]50\b/i);
    // The only percentage range is the one our own calculator gives.
    const ranges = [...text.matchAll(/\d+\s*[-–]\s*\d+\s*%/g)].map((match) => match[0]);
    expect(new Set(ranges)).toEqual(new Set([socialShareRange()]));
  });

  it.each(LOCALES)('gives the statutory rules with their articles (%s)', (locale) => {
    const text = pages(locale);
    expect(text).toMatch(/art(?:icle|\.)?\s*335b/i);
    expect(text).toMatch(/340-340c/);
    expect(text).toMatch(/329a/);
    expect(text).toMatch(/321c/);
  });

  it.each(LOCALES)('escapes the employer name in HTML paragraphs (%s)', (locale) => {
    const html = COMPANY_CITY_COPY[locale].frontalier({ employer: 'Rossi & Figli SA', city: 'Lugano', jobsCount: 2 }).join('');
    expect(html).toContain('Rossi &amp; Figli SA');
    expect(html).not.toContain('Rossi & Figli SA');
  });

  it('links the Ticino crossings map only from Ticino ads', () => {
    const info = { locale: 'it' as const, location: 'Zurigo', canton: 'Zurigo' };
    expect(renderExpiredJobFrontalierInfo({ ...info, isTicino: false })).not.toMatch(/valichi|Brogeda|Lugano/);
    expect(renderExpiredJobFrontalierInfo({ ...info, isTicino: true })).toContain('/guida-frontaliere/mappa-live-valichi/');
  });

  it('writes one stated salary as one ad, not as an average', () => {
    const intro = COMPANY_CITY_COPY.it.intro;
    const args = { employer: 'Acme', city: 'Lugano', topRoles: [] };
    expect(intro({ ...args, avgSalary: 70000, reportedSalaryCount: 1 })).toContain('Un annuncio dichiara lo stipendio');
    expect(intro({ ...args, avgSalary: 70000, reportedSalaryCount: 3 })).toContain('3 annunci dichiarano lo stipendio: in media');
    expect(intro(args)).toContain('non dichiarano lo stipendio');
  });
});

describe('renderCompanyProfile', () => {
  const profile = {
    founded: 1980,
    employees: { value: 6078, scope: 'group', year: 2025 },
    sectorFamily: 'health',
    headquarters: 'Bellinzona',
    description: { it: 'Testo.' },
  } as const;

  it('writes facts in the page language with their scope and year', () => {
    expect(renderCompanyProfile(profile, 'it', esc)).toContain('<strong>Dipendenti:</strong> 6.078 in tutto il gruppo (2025)');
    const german = renderCompanyProfile(profile, 'de', esc);
    expect(german).toContain('<strong>Gegründet:</strong> 1980');
    expect(german).toContain('<strong>Branche:</strong> Gesundheit');
    expect(renderCompanyProfile(profile, 'fr', esc)).toContain('Informations clés');
    const round = { employees: { value: 5000, scope: 'switzerland', approx: true } } as const;
    expect(renderCompanyProfile(round, 'it', esc)).toContain('<strong>Dipendenti:</strong> circa 5.000 in Svizzera</li>');
  });

  it('does not show a description written in another language', () => {
    expect(renderCompanyProfile(profile, 'de', esc)).not.toContain('Testo.');
    expect(renderCompanyProfile({}, 'it', esc)).toBe('');
  });

  it('the index pages promise no hiring times and describe the authors as the about page does', () => {
    const hubs = ['jobs', 'sectors', 'companies', 'articles'] as const;
    for (const locale of LOCALES) {
      const text = hubs.map((hub) => buildHubFaqHtml(locale, hub)).join('\n');
      expect(text, locale).not.toMatch(/\d+ ?(?:-|–|a|to|bis|à) ?\d+ (?:settimane|weeks|Wochen|semaines|giorni lavorativi|business days|(?:Arbeits|Werk)tage|jours ouvr)/);
      expect(text, locale).not.toMatch(/Varese|Varèse|48 (?:ore|hours|Stunden|heures)/);
      expect(text, locale).toMatch(/IA generativa|generative AI|generative KI|IA générative/);
    }
  });
});
