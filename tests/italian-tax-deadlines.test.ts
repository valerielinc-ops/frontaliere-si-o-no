import { describe, expect, it } from 'vitest';
import { HOLIDAY_CATALOGUE } from '@/build-plugins/shared/ticinoHolidaysCatalog.mjs';
import {
  ITALIAN_TAX_DEADLINES,
  TAX_CALENDAR_YEARS,
  localIsoDate,
  currentDeclarationYear,
  formatDeadline,
  isDeadlinePast,
  nextYearlyDeadline,
} from '@/services/italianTaxDeadlines';
import { getTaxCalendarDeadlines, splitByPast } from '@/services/taxCalendarDeadlines';
import { renderTaxDeadlinesEditorial } from '@/build-plugins/shared/taxDeadlinesEditorial';
import itFisco from '@/services/locales/it-fisco';
import enFisco from '@/services/locales/en-fisco';
import deFisco from '@/services/locales/de-fisco';
import frFisco from '@/services/locales/fr-fisco';

// Giorni fissi: qui si prova l'aritmetica del calendario, non una finestra mobile.
const at = (iso: string) => new Date(`${iso}T12:00:00`);

const plusDays = (iso: string, days: number) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** D.L. 70/2011 art. 7 c. 1 lett. h: sabato e festivi passano al primo giorno lavorativo. */
function firstWorkingDay(iso: string): string {
  const holidays = HOLIDAY_CATALOGUE.filter(item => item.italy).map(item => item.date(Number(iso.slice(0, 4))));
  let day = iso;
  while ([0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()) || holidays.includes(day)) day = plusDays(day, 1);
  return day;
}

/** I termini annuali di legge, prima dello spostamento. */
const LEGAL_TERMS = {
  cu: '03-16',
  precompilata: '04-30',
  accontoImu: '06-16',
  saldo: '06-30',
  modello730: '09-30',
  integrativo730: '10-25',
  redditiPF: '10-31',
  secondoAcconto: '11-30',
  saldoImu: '12-16',
} as const;

const translator = (texts: Record<string, string>) => (key: string, params: Record<string, string | number>) => {
  if (!texts[key]) throw new Error(`Testo mancante: ${key}`);
  return Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), texts[key]);
};

describe('scadenze fiscali italiane', () => {
  it.each([...TAX_CALENDAR_YEARS])('le date del %s sono i termini di legge portati al primo giorno lavorativo', year => {
    const deadlines = ITALIAN_TAX_DEADLINES[year];
    for (const [name, monthDay] of Object.entries(LEGAL_TERMS)) {
      expect(deadlines[name as keyof typeof LEGAL_TERMS], name).toBe(firstWorkingDay(`${year}-${monthDay}`));
    }
    expect(deadlines.saldoConMaggiorazione).toBe(firstWorkingDay(plusDays(deadlines.saldo, 30)));
  });

  it('il modello Redditi scade il 2 novembre in entrambi gli anni', () => {
    expect(new Date('2026-10-31T00:00:00Z').getUTCDay()).toBe(6);
    expect(new Date('2027-10-31T00:00:00Z').getUTCDay()).toBe(0);
    expect(ITALIAN_TAX_DEADLINES[2026].redditiPF).toBe('2026-11-02');
    expect(ITALIAN_TAX_DEADLINES[2027].redditiPF).toBe('2027-11-02');
  });

  it('la guida passa alla dichiarazione dell’anno dopo solo dopo il secondo acconto', () => {
    expect(currentDeclarationYear(at('2026-11-30'))).toBe(2026);
    expect(currentDeclarationYear(at('2026-12-01'))).toBe(2027);
    expect(currentDeclarationYear(at('2028-02-01'))).toBe(2027);
  });

  it('una scadenza annuale passa all’anno dopo solo dal giorno successivo', () => {
    expect(nextYearlyDeadline('03-31', at('2026-03-31'))).toBe('2026-03-31');
    expect(nextYearlyDeadline('03-31', at('2026-04-01'))).toBe('2027-03-31');
    expect(nextYearlyDeadline('12-31', at('2026-04-01'))).toBe('2026-12-31');
    expect(() => nextYearlyDeadline('31 marzo')).toThrow();
  });

  it('la data di oggi è quella di chi legge, anche poco dopo mezzanotte', () => {
    expect(localIsoDate(new Date(2027, 0, 1, 0, 30))).toBe('2027-01-01');
    expect(localIsoDate(new Date(2027, 11, 31, 23, 30))).toBe('2027-12-31');
  });

  it('il giorno della scadenza è ancora utile', () => {
    expect(isDeadlinePast('2026-09-30', at('2026-09-30'))).toBe(false);
    expect(isDeadlinePast('2026-09-30', at('2026-10-01'))).toBe(true);
  });

  it.each([
    ['it', '2 novembre 2026'],
    ['en', '2 November 2026'],
    ['de', '2. November 2026'],
    ['fr', '2 novembre 2026'],
  ])('scrive la data nella lingua della pagina (%s)', (locale, expected) => {
    expect(formatDeadline('2026-11-02', locale)).toBe(expected);
  });
});

describe('voci del calendario', () => {
  const all = getTaxCalendarDeadlines(translator(itFisco));
  const fiscal = all.filter(item => !['festivo', 'facoltativo'].includes(item.category));

  it.each(Object.entries({ it: itFisco, en: enFisco, de: deFisco, fr: frFisco }))('ogni voce è tradotta e senza segnaposto (%s)', (_locale, texts) => {
    for (const item of getTaxCalendarDeadlines(translator(texts))) {
      expect(`${item.title} ${item.description} ${item.notes ?? ''}`, item.id).not.toMatch(/[{}]/);
    }
  });

  it('gli id sono unici e quelli del 2026 restano quelli salvati dai lettori', () => {
    expect(new Set(all.map(item => item.id)).size).toBe(all.length);
    expect(all.filter(item => item.date.startsWith('2026-')).every(item => /^(d|h|hf)\d+$/.test(item.id))).toBe(true);
    expect(all.filter(item => item.date.startsWith('2027-')).every(item => item.id.endsWith('-2027'))).toBe(true);
  });

  it('dal 1° gennaio 2027 le scadenze 2027 vengono prima e quelle 2026 restano sotto', () => {
    const { upcoming, past } = splitByPast(fiscal, '2027-01-01');
    expect(upcoming).toHaveLength(past.length);
    expect(upcoming.every(item => item.date.startsWith('2027-'))).toBe(true);
    expect(upcoming[0].date).toBe('2027-03-16');
    expect(past[0].date).toBe('2026-12-31');
  });

  it('nel 2027 dieci festività ticinesi cadono in settimana e cinque nel fine settimana', () => {
    const holidays = all.filter(item => item.category === 'festivo' && item.date.startsWith('2027-'));
    const weekend = holidays.filter(item => [0, 6].includes(new Date(`${item.date}T00:00:00Z`).getUTCDay()));
    expect(holidays).toHaveLength(15);
    expect(weekend).toHaveLength(5);
    expect(holidays.map(item => item.date)).toEqual(expect.arrayContaining(['2027-03-29', '2027-05-06', '2027-05-17', '2027-05-27']));
  });

  it('i giorni facoltativi del 2026 non sono cambiati', () => {
    const optional = all.filter(item => item.category === 'facoltativo' && item.date.startsWith('2026-')).map(item => [item.id, item.date]);
    expect(Object.fromEntries(optional)).toEqual({
      hf1: '2026-01-02', hf2: '2026-02-16', hf3: '2026-02-17', hf4: '2026-04-04', hf5: '2026-04-03', hf6: '2026-12-31',
    });
  });
});

describe('testo generato dal server per la pagina delle scadenze', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('elenca prima il 2027 e poi il 2026, con la data del calendario (%s)', locale => {
    const html = renderTaxDeadlinesEditorial(locale).join('\n');
    expect(html).not.toMatch(/[{}]|undefined/);
    expect(html.match(/<li /g)).toHaveLength(28);
    expect(html).toContain('<time datetime="2027-11-02">');
    expect(html.indexOf('datetime="2027-12-31"')).toBeLessThan(html.indexOf('datetime="2026-03-16"'));
  });
});
