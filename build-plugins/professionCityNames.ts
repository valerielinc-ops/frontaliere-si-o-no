/**
 * Visible names of the profession × city family, per locale.
 *
 * URL slugs stay in professionLandingsData (ASCII, frozen): these are what a
 * reader sees and what the job-board search is asked for, so they carry accents
 * and natural forms.
 */
import type { AnyProfessionId, ProfessionLocale } from './professionLandingsData';
import { CITY_ONLY_ROLES, isCityOnlyProfessionId, type ProfessionCityId } from './professionCityRoles';

type LocaleNames = Readonly<Record<ProfessionLocale, string>>;

const names = (it: string, en: string, de: string, fr: string): LocaleNames => ({ it, en, de, fr });

const ROLE_NAMES: Readonly<Record<AnyProfessionId, LocaleNames>> = {
  infermiere: names('Infermiere', 'Nurse', 'Krankenpfleger', 'Infirmier'),
  operaio: names('Operaio', 'Worker', 'Arbeiter', 'Ouvrier'),
  impiegato: names('Impiegato', 'Clerk', 'Sachbearbeiter', 'Employé'),
  ingegnere: names('Ingegnere', 'Engineer', 'Ingenieur', 'Ingénieur'),
  educatore: names('Educatore', 'Educator', 'Erzieher', 'Éducateur'),
  autista: names('Autista', 'Driver', 'Fahrer', 'Chauffeur'),
  muratore: names('Muratore', 'Mason', 'Maurer', 'Maçon'),
  cuoco: names('Cuoco', 'Cook', 'Koch', 'Cuisinier'),
  cameriere: names('Cameriere', 'Waiter', 'Kellner', 'Serveur'),
  elettricista: names('Elettricista', 'Electrician', 'Elektriker', 'Électricien'),
  psicologo: names('Psicologo', 'Psychologist', 'Psychologe', 'Psychologue'),
  fisioterapista: names('Fisioterapista', 'Physiotherapist', 'Physiotherapeut', 'Physiothérapeute'),
  logopedista: names('Logopedista', 'Speech therapist', 'Logopäde', 'Logopédiste'),
  farmacista: names('Farmacista', 'Pharmacist', 'Apotheker', 'Pharmacien'),
  ostetrica: names('Ostetrica', 'Midwife', 'Hebamme', 'Sage-femme'),
  'assistente-dentale': names('Assistente dentale', 'Dental assistant', 'Dentalassistent', 'Assistant dentaire'),
  'tecnico-radiologia': names('Tecnico di radiologia', 'Radiographer', 'Radiologiefachmann', 'Technicien en radiologie'),
  oss: names('OSS', 'Healthcare assistant', 'FaGe', 'Assistant en soins'),
  'ottico-optometrista': names('Ottico optometrista', 'Optician', 'Optiker', 'Opticien'),
  contabile: names('Contabile', 'Accountant', 'Buchhalter', 'Comptable'),
  'assistente-sociale': names('Assistente sociale', 'Social worker', 'Sozialarbeiter', 'Assistant social'),
  macellaio: names('Macellaio', 'Butcher', 'Metzger', 'Boucher'),
  saldatore: names('Saldatore', 'Welder', 'Schweisser', 'Soudeur'),
  architetto: names('Architetto', 'Architect', 'Architekt', 'Architecte'),
  dietista: names('Dietista', 'Dietitian', 'Ernährungsberater', 'Diététicien'),
  meccanico: names('Meccanico', 'Mechanic', 'Mechaniker', 'Mécanicien'),
  automazione: names('Tecnico di automazione', 'Automation technician', 'Automatiker', 'Technicien en automatisation'),
  montatore: names('Montatore', 'Fitter', 'Monteur', 'Monteur'),
  'addetto-pulizie': names('Addetto alle pulizie', 'Cleaner', 'Reinigungskraft', 'Agent de nettoyage'),
};

/** Capitalised role name, for titles, labels and link text. */
export function professionCityRoleName(locale: ProfessionLocale, id: ProfessionCityId): string {
  return (isCityOnlyProfessionId(id) ? CITY_ONLY_ROLES[id].names : ROLE_NAMES[id])[locale];
}

/** The role name inside a sentence: German nouns and acronyms keep their capital. */
export function professionCityRoleInSentence(locale: ProfessionLocale, id: ProfessionCityId): string {
  const name = professionCityRoleName(locale, id);
  if (locale === 'de' || /^\p{Lu}{2}/u.test(name)) return name;
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * The role as job-board search text. The board requires every word, so the
 * connector goes; slug words would miss ads («logopaede» is not «Logopäde»).
 */
export function professionCitySearchRole(locale: ProfessionLocale, id: ProfessionCityId): string {
  if (isCityOnlyProfessionId(id)) return CITY_ONLY_ROLES[id].search[locale];
  // The Italian acronym also matches unrelated ads; the spelled-out role does not.
  if (locale === 'it' && id === 'oss') return 'operatore socio sanitario';
  return ROLE_NAMES[id][locale].toLowerCase().replace(/ (?:di|alle|en|de) /, ' ');
}

/**
 * German «{role}-Stellen», unless the role is a phrase («Fachperson Apotheke»)
 * or a «-person», which a compound would garble.
 */
export function germanRoleOpenings(role: string, noun: 'Stelle' | 'Stellen'): string {
  return / |person$/.test(role) ? `${noun} als ${role}` : `${role}-${noun}`;
}

const CITY_NAMES: Readonly<Record<string, LocaleNames>> = {
  lugano: names('Lugano', 'Lugano', 'Lugano', 'Lugano'),
  mendrisio: names('Mendrisio', 'Mendrisio', 'Mendrisio', 'Mendrisio'),
  bellinzona: names('Bellinzona', 'Bellinzona', 'Bellinzona', 'Bellinzona'),
  locarno: names('Locarno', 'Locarno', 'Locarno', 'Locarno'),
  chiasso: names('Chiasso', 'Chiasso', 'Chiasso', 'Chiasso'),
  zurich: names('Zurigo', 'Zurich', 'Zürich', 'Zurich'),
  basel: names('Basilea', 'Basel', 'Basel', 'Bâle'),
  bern: names('Berna', 'Bern', 'Bern', 'Berne'),
  luzern: names('Lucerna', 'Lucerne', 'Luzern', 'Lucerne'),
  geneve: names('Ginevra', 'Geneva', 'Genf', 'Genève'),
  lausanne: names('Losanna', 'Lausanne', 'Lausanne', 'Lausanne'),
  appenzell: names('Appenzello', 'Appenzell', 'Appenzell', 'Appenzell'),
  'biel-bienne': names('Bienne', 'Biel/Bienne', 'Biel', 'Bienne'),
  'brig-glis': names('Briga-Glis', 'Brig-Glis', 'Brig-Glis', 'Brigue-Glis'),
  chur: names('Coira', 'Chur', 'Chur', 'Coire'),
  delemont: names('Delémont', 'Delémont', 'Delsberg', 'Delémont'),
  fribourg: names('Friburgo', 'Fribourg', 'Freiburg', 'Fribourg'),
  glarus: names('Glarona', 'Glarus', 'Glarus', 'Glaris'),
  murten: names('Morat', 'Murten', 'Murten', 'Morat'),
  neuchatel: names('Neuchâtel', 'Neuchâtel', 'Neuenburg', 'Neuchâtel'),
  porrentruy: names('Porrentruy', 'Porrentruy', 'Pruntrut', 'Porrentruy'),
  schaffhausen: names('Sciaffusa', 'Schaffhausen', 'Schaffhausen', 'Schaffhouse'),
  schwyz: names('Svitto', 'Schwyz', 'Schwyz', 'Schwytz'),
  sierre: names('Sierre', 'Sierre', 'Siders', 'Sierre'),
  sion: names('Sion', 'Sion', 'Sitten', 'Sion'),
  solothurn: names('Soletta', 'Solothurn', 'Solothurn', 'Soleure'),
  'st-gallen': names('San Gallo', 'St. Gallen', 'St. Gallen', 'Saint-Gall'),
  thun: names('Thun', 'Thun', 'Thun', 'Thoune'),
  visp: names('Visp', 'Visp', 'Visp', 'Viège'),
  winterthur: names('Winterthur', 'Winterthur', 'Winterthur', 'Winterthour'),
  zug: names('Zugo', 'Zug', 'Zug', 'Zoug'),
};

/** City name as the reader's language writes it; `display` covers an unlisted key. */
export function professionCityName(locale: ProfessionLocale, cityKey: string, display: string): string {
  return CITY_NAMES[cityKey]?.[locale] ?? display;
}

/** French contracts «à» and «de» with a commune's own article: «au Locle», «des Bois». */
export function contractFrenchPlace(text: string, city: string): string {
  const match = /^(Les?) (.+)$/.exec(city);
  if (!match) return text;
  const [, article, rest] = match;
  return text
    .replaceAll(`à ${city}`, `${article === 'Le' ? 'au' : 'aux'} ${rest}`)
    .replaceAll(`de ${city}`, `${article === 'Le' ? 'du' : 'des'} ${rest}`);
}

/** Fits the prepositions of a finished text to the town: «au Locle», «ad Ascona». */
export function fitPlacePrepositions(locale: ProfessionLocale, text: string, city: string): string {
  if (locale === 'fr') return contractFrenchPlace(text, city);
  if (locale === 'it' && city.startsWith('A')) return text.replaceAll(` a ${city}`, ` ad ${city}`);
  return text;
}

/** In Italian these two also name the canton, which has its own landing family. */
const IT_MARKED_AS_CITY: ReadonlySet<string> = new Set(['zurich', 'geneve']);

/** City name in the `<title>` and `<h1>`: «Zurigo (città)», «Ginevra (città)». */
export function professionCityHeadlineName(locale: ProfessionLocale, cityKey: string, display: string): string {
  const name = professionCityName(locale, cityKey, display);
  return locale === 'it' && IT_MARKED_AS_CITY.has(cityKey) ? `${name} (città)` : name;
}
