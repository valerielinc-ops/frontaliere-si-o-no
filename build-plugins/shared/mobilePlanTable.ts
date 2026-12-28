import { MOBILE_OPERATORS, mobilePlanOn, mobilePlansOn, type MobileOperator } from '../../data/mobileOperators';
import { escHtml } from './htmlEscape';

type Locale = 'it' | 'en' | 'de' | 'fr';

const COPY: Record<Locale, {
  headers: readonly string[];
  unlimited: string;
  notStated: string;
  included: string;
  extra: string;
  perMonth: string;
  offerUntil: (date: string) => string;
  offerEnded: (date: string) => string;
  regular: (price: string) => string;
  source: string;
  official: (name: string) => string;
}> = {
  it: {
    headers: ['Piano', 'Prezzo al mese', 'Giga in Italia', 'Giga in Svizzera', 'Controllato', 'Fonte'],
    unlimited: 'illimitati', notStated: 'non indicato', included: 'inclusi', extra: 'a pagamento a parte', perMonth: 'al mese',
    offerUntil: (date) => `offerta fino al ${date}`, offerEnded: (date) => `offerta scaduta il ${date}, prezzo da ricontrollare`,
    regular: (price) => `poi o fuori offerta ${price}`, source: 'Sito ufficiale', official: (name) => `Sito ufficiale di ${name}`,
  },
  en: {
    headers: ['Plan', 'Price per month', 'Data in Italy', 'Data in Switzerland', 'Checked', 'Source'],
    unlimited: 'unlimited', notStated: 'not stated', included: 'included', extra: 'charged separately', perMonth: 'a month',
    offerUntil: (date) => `offer until ${date}`, offerEnded: (date) => `offer ended on ${date}, price to be checked again`,
    regular: (price) => `${price} afterwards or without the offer`, source: 'Official site', official: (name) => `${name} official site`,
  },
  de: {
    headers: ['Tarif', 'Preis pro Monat', 'Daten in Italien', 'Daten in der Schweiz', 'Geprüft', 'Quelle'],
    unlimited: 'unbegrenzt', notStated: 'nicht angegeben', included: 'inklusive', extra: 'separat kostenpflichtig', perMonth: 'pro Monat',
    offerUntil: (date) => `Angebot bis ${date}`, offerEnded: (date) => `Angebot am ${date} abgelaufen, Preis neu zu prüfen`,
    regular: (price) => `danach oder ohne Angebot ${price}`, source: 'Offizielle Website', official: (name) => `Offizielle Website von ${name}`,
  },
  fr: {
    headers: ['Forfait', 'Prix par mois', 'Données en Italie', 'Données en Suisse', 'Vérifié', 'Source'],
    unlimited: 'illimitées', notStated: 'non indiqué', included: 'incluses', extra: 'facturées à part', perMonth: 'par mois',
    offerUntil: (date) => `offre jusqu’au ${date}`, offerEnded: (date) => `offre terminée le ${date}, prix à revérifier`,
    regular: (price) => `${price} ensuite ou hors offre`, source: 'Site officiel', official: (name) => `Site officiel de ${name}`,
  },
};

const DATE_TAG: Record<Locale, string> = { it: 'it-IT', en: 'en-GB', de: 'de-CH', fr: 'fr-FR' };

/** "2026-12-28" → "28 dicembre 2026"; "2026-05" → "maggio 2026" (only the month is known). */
export function mobilePlanDate(value: string, locale: Locale): string {
  const hasDay = value.length === 10;
  return new Intl.DateTimeFormat(DATE_TAG[locale], {
    ...(hasDay ? { day: 'numeric' as const } : {}), month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${hasDay ? value : `${value}-01`}T00:00:00Z`));
}

const money = (amount: number, country: MobileOperator['country'], locale: Locale) => {
  const digits = amount.toFixed(2);
  return country === 'CH' ? `CHF ${digits}` : `€ ${locale === 'en' ? digits : digits.replace('.', ',')}`;
};

const data = (value: number | string | undefined, locale: Locale) => {
  if (value === undefined) return COPY[locale].notStated;
  if (typeof value !== 'number') return value === 'illimitati' ? COPY[locale].unlimited : value;
  return `${locale === 'en' ? value : String(value).replace('.', ',')} ${locale === 'fr' ? 'Go' : 'GB'}`;
};

const PER_DAY: Record<Locale, string> = { it: 'giorno', en: 'day', de: 'Tag', fr: 'jour' };

/** «4,88 €/MB, 0,49 €/min»: what the use costs when no allowance is included. */
function usageRates(
  roaming: { costPerDay?: number; costPerMB?: number; costPerMinute?: number }, country: MobileOperator['country'], locale: Locale,
): string {
  return ([[roaming.costPerDay, PER_DAY[locale]], [roaming.costPerMB, 'MB'], [roaming.costPerMinute, 'min']] as const)
    .filter(([amount]) => amount !== undefined)
    .map(([amount, unit]) => {
      const digits = (amount as number).toFixed(2);
      return country === 'CH' ? `CHF ${digits}/${unit}` : `${locale === 'en' ? digits : digits.replace('.', ',')} €/${unit}`;
    })
    .join(', ');
}

/** Data usable in the other country, saying whether it is part of the plan or a paid extra. */
export function mobilePlanAbroad(operator: MobileOperator, locale: Locale): string {
  const copy = COPY[locale];
  const roaming = operator.country === 'IT' ? operator.roamingInSwitzerland : operator.roamingInItaly;
  if (!roaming) return copy.notStated;
  if (roaming.included) {
    return roaming.dataLimit === undefined ? copy.notStated : `${data(roaming.dataLimit, locale)} ${copy.included}`;
  }
  const fee = roaming.monthlyFee === undefined ? '' : ` (${money(roaming.monthlyFee, operator.country, locale)} ${copy.perMonth})`;
  const rates = usageRates(roaming, operator.country, locale);
  const extra = `${copy.extra}${fee}${rates ? `: ${rates}` : ''}`;
  return roaming.dataLimit === undefined ? extra : `${data(roaming.dataLimit, locale)} ${extra}`;
}

/** Price with the end of its offer; an ended offer without a stated regular price is marked as such. */
export function mobilePlanPrice(plan: MobileOperator, locale: Locale, todayIso: string): string {
  const copy = COPY[locale];
  const operator = mobilePlanOn(plan, todayIso);
  const regular = operator.regularMonthlyCost === undefined ? '' : money(operator.regularMonthlyCost, operator.country, locale);
  const ended = operator.offerEndsOn !== undefined && operator.offerEndsOn < todayIso;
  const notes = [
    operator.offerEndsOn === undefined ? '' : (ended ? copy.offerEnded : copy.offerUntil)(mobilePlanDate(operator.offerEndsOn, locale)),
    regular ? copy.regular(regular) : '',
  ].filter(Boolean);
  return `${money(operator.monthlyCost, operator.country, locale)}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
}

/** The whole comparison, readable without JavaScript, from the list the app uses. */
export function mobilePlanTableHtml(locale: Locale, todayIso: string): string {
  const copy = COPY[locale];
  const head = copy.headers.map((label, index) => `<th class="${index === 0 ? 's-NTotfT' : 's-bgy2Ol'}">${label}</th>`).join('');
  const rows = mobilePlansOn(todayIso).map((operator) => {
    const home = data(operator.dataGB, locale);
    const abroad = mobilePlanAbroad(operator, locale);
    const cells = [
      mobilePlanPrice(operator, locale, todayIso),
      operator.country === 'IT' ? home : abroad,
      operator.country === 'IT' ? abroad : home,
      mobilePlanDate(operator.checkedOn, locale),
    ].map((cell) => `<td class="s-bgy2Ol">${escHtml(cell)}</td>`).join('');
    return `<tr><td class="s-aVO1nD">${escHtml(operator.name)}</td>${cells}<td class="s-bgy2Ol"><a class="s-U9K6Vf" href="${escHtml(operator.sourceUrl)}" rel="noopener nofollow" aria-label="${escHtml(copy.official(operator.name))}">${copy.source}</a></td></tr>`;
  }).join('');
  return `<table class="s-VhqZBv"><thead><tr class="s-3WzZY3">${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

const ITALIAN_IN_SWITZERLAND = ['Iliad', 'ho. Mobile', 'Fastweb Mobile', 'Vodafone', 'TIM Mobile Digital', 'WindTre'] as const;

/** One factual line per Italian operator people look up by name. */
export function italianOperatorsInSwitzerland(): string[] {
  return ITALIAN_IN_SWITZERLAND.map((name) => {
    const operator = MOBILE_OPERATORS.find((item) => item.name === name);
    if (!operator) throw new Error(`mobilePlanTable: ${name} missing from data/mobileOperators.ts`);
    return `${name} in Svizzera: ${mobilePlanAbroad(operator, 'it')}. Dato controllato: ${mobilePlanDate(operator.checkedOn, 'it')}.`;
  });
}
