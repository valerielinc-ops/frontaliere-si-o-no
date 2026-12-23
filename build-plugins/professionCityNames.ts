/**
 * Visible names of the profession × city family, per locale.
 *
 * URL slugs and `?q=` keywords stay in professionLandingsData (ASCII, frozen):
 * these are only what a reader sees, so they carry accents and natural forms.
 */
import type { ProfessionId, ProfessionLocale } from './professionLandingsData';
import type { CityHubKey } from './cityJobsHub';

type RoleNames = Readonly<Record<ProfessionLocale, string>>;

const names = (it: string, en: string, de: string, fr: string): RoleNames => ({ it, en, de, fr });

const ROLE_NAMES: Readonly<Record<ProfessionId, RoleNames>> = {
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
};

/** Capitalised role name, for titles, labels and link text. */
export function professionCityRoleName(locale: ProfessionLocale, id: ProfessionId): string {
  return ROLE_NAMES[id][locale];
}

/** The role name inside a sentence: German nouns and acronyms keep their capital. */
export function professionCityRoleInSentence(locale: ProfessionLocale, id: ProfessionId): string {
  const name = ROLE_NAMES[id][locale];
  if (locale === 'de' || /^\p{Lu}{2}/u.test(name)) return name;
  return name.charAt(0).toLowerCase() + name.slice(1);
}

const IT_CITY_NAMES: Readonly<Record<string, string>> = { zurich: 'Zurigo', geneve: 'Ginevra' };

/** City name in running text; `display` is the native spelling used by default. */
export function professionCityName(locale: ProfessionLocale, cityKey: CityHubKey, display: string): string {
  return (locale === 'it' && IT_CITY_NAMES[cityKey]) || display;
}

/**
 * City name in the `<title>` and `<h1>`. In Italian «Zurigo» and «Ginevra» also
 * name the canton (its own landing family), so the city page says so.
 */
export function professionCityHeadlineName(locale: ProfessionLocale, cityKey: CityHubKey, display: string): string {
  const name = professionCityName(locale, cityKey, display);
  return locale === 'it' && IT_CITY_NAMES[cityKey] ? `${name} (città)` : name;
}
