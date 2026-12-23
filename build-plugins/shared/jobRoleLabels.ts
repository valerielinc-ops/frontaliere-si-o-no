/**
 * Display wording of the shared profession taxonomy
 * (`scripts/lib/profession-taxonomy.mjs`) in the four site languages.
 *
 * Each value completes one fixed template, so an irregular role never needs a
 * special case at the call site:
 *   it: «Lavoro <it> a Lugano»            de: «Stellen <de> in Lugano»
 *   en: «<en> jobs in Lugano»             fr: «Emploi <fr> à Lugano»
 *
 * `tests/unresolved-job-landing.test.ts` fails when a taxonomy entry has no
 * label here.
 */
export type RoleLabelLocale = 'it' | 'en' | 'de' | 'fr';

const labels = (it: string, en: string, de: string, fr: string): Record<RoleLabelLocale, string> => ({ it, en, de, fr });

export const JOB_ROLE_LABELS: Record<string, Record<RoleLabelLocale, string>> = {
  infermiere: labels('da infermiere', 'Nurse', 'als Pflegefachperson', "d'infirmier"),
  oss: labels('da operatore socio sanitario (OSS)', 'Healthcare assistant', 'als Fachperson Gesundheit', "d'assistant en soins et santé"),
  psicologo: labels('da psicologo', 'Psychologist', 'als Psychologe', 'de psychologue'),
  fisioterapista: labels('da fisioterapista', 'Physiotherapist', 'als Physiotherapeut', 'de physiothérapeute'),
  logopedista: labels('da logopedista', 'Speech therapist', 'als Logopäde', 'de logopédiste'),
  farmacista: labels('da farmacista', 'Pharmacist', 'als Apotheker', 'de pharmacien'),
  ostetrica: labels('da ostetrica', 'Midwife', 'als Hebamme', 'de sage-femme'),
  'assistente-dentale': labels('da assistente dentale', 'Dental assistant', 'als Dentalassistent', "d'assistant dentaire"),
  'tecnico-radiologia': labels('da tecnico di radiologia', 'Radiographer', 'als Radiologiefachperson', 'de technicien en radiologie'),
  ergoterapista: labels('da ergoterapista', 'Occupational therapist', 'als Ergotherapeut', "d'ergothérapeute"),
  dietista: labels('da dietista', 'Dietitian', 'als Ernährungsberater', 'de diététicien'),
  'ottico-optometrista': labels('da ottico', 'Optician', 'als Augenoptiker', "d'opticien"),
  podologo: labels('da podologo', 'Podiatrist', 'als Podologe', 'de podologue'),
  'assistente-medico': labels('da assistente di studio medico', 'Medical assistant', 'als Medizinischer Praxisassistent', "d'assistant médical"),
  'tso-strumentista': labels('da tecnico di sala operatoria', 'Operating theatre technician', 'als Fachperson Operationstechnik', 'de technicien en salle d’opération'),
  medico: labels('da medico', 'Physician', 'als Arzt', 'de médecin'),
  veterinario: labels('da veterinario', 'Veterinary', 'als Tierarzt', 'de vétérinaire'),
  'assistente-cura': labels('da assistente di cura', 'Care assistant', 'als Pflegehelfer', "d'auxiliaire de santé"),
  informatico: labels('da informatico', 'IT', 'als Informatiker', "d'informaticien"),
  'progettista-elettrico': labels('da progettista elettrico', 'Electrical designer', 'als Elektroplaner', "de projeteur en électricité"),
  polimeccanico: labels('da polimeccanico', 'Polymechanic', 'als Polymechaniker', 'de polymécanicien'),
  meccanico: labels('da meccanico', 'Mechanic', 'als Mechaniker', 'de mécanicien'),
  meccatronico: labels('da meccatronico', 'Mechatronics technician', 'als Mechatroniker', 'de mécatronicien'),
  saldatore: labels('da saldatore', 'Welder', 'als Schweisser', 'de soudeur'),
  'tecnico-cnc': labels('da operatore CNC', 'CNC operator', 'als CNC-Fachkraft', "d'opérateur CNC"),
  disegnatore: labels('da disegnatore tecnico', 'Draughtsperson', 'als Zeichner', 'de dessinateur'),
  automazione: labels("nell'automazione", 'Automation', 'in der Automation', "en automatisation"),
  contabile: labels('da contabile', 'Accountant', 'als Buchhalter', 'de comptable'),
  segretaria: labels('in segreteria', 'Secretary', 'im Sekretariat', 'en secrétariat'),
  'risorse-umane': labels('nelle risorse umane', 'Human resources', 'im Personalwesen', 'en ressources humaines'),
  fiduciario: labels('nel settore fiduciario', 'Fiduciary', 'im Treuhandbereich', 'dans le domaine fiduciaire'),
  'consulente-clientela': labels('da consulente alla clientela', 'Client advisor', 'als Kundenberater', 'de conseiller à la clientèle'),
  'assistente-sociale': labels('da assistente sociale', 'Social worker', 'als Sozialarbeiter', "d'assistant social"),
  docente: labels('da docente', 'Teacher', 'als Lehrperson', "d'enseignant"),
  receptionist: labels('da receptionist', 'Receptionist', 'an der Réception', 'de réceptionniste'),
  idraulico: labels('da idraulico', 'Plumber', 'als Sanitärinstallateur', 'de plombier'),
  falegname: labels('da falegname', 'Joiner', 'als Schreiner', 'de menuisier'),
  carpentiere: labels('da carpentiere', 'Carpenter', 'als Zimmermann', 'de charpentier'),
  pittore: labels('da pittore', 'Painter', 'als Maler', 'de peintre'),
  giardiniere: labels('da giardiniere', 'Gardener', 'als Gärtner', 'de jardinier'),
  lattoniere: labels('da lattoniere', 'Tinsmith', 'als Spengler', 'de ferblantier'),
  piastrellista: labels('da piastrellista', 'Tiler', 'als Plattenleger', 'de carreleur'),
  gessatore: labels('da gessatore', 'Plasterer', 'als Gipser', 'de plâtrier'),
  montatore: labels('da montatore', 'Fitter', 'als Monteur', 'de monteur'),
  magazziniere: labels('da magazziniere', 'Warehouse', 'als Logistiker', 'de magasinier'),
  corriere: labels('da corriere', 'Courier', 'als Kurier', 'de coursier'),
  gruista: labels('da gruista', 'Crane operator', 'als Kranführer', 'de grutier'),
  venditore: labels('da addetto alla vendita', 'Sales', 'im Verkauf', 'dans la vente'),
  cassiere: labels('da cassiere', 'Cashier', 'an der Kasse', 'de caissier'),
  'responsabile-negozio': labels('da responsabile di negozio', 'Store manager', 'als Filialleiter', 'de gérant de magasin'),
  macellaio: labels('da macellaio', 'Butcher', 'als Metzger', 'de boucher'),
  panettiere: labels('da panettiere', 'Baker', 'als Bäcker', 'de boulanger'),
  pasticcere: labels('da pasticcere', 'Pastry chef', 'als Konditor', 'de pâtissier'),
  parrucchiere: labels('da parrucchiere', 'Hairdresser', 'als Coiffeur', 'de coiffeur'),
  estetista: labels('da estetista', 'Beautician', 'als Kosmetiker', "d'esthéticien"),
  barista: labels('da barista', 'Barista', 'als Barista', 'de barista'),
  'aiuto-cucina': labels('da aiuto cucina', 'Kitchen assistant', 'als Küchenhilfe', "d'aide de cuisine"),
  'agente-sicurezza': labels('da agente di sicurezza', 'Security officer', 'im Sicherheitsdienst', "d'agent de sécurité"),
  custode: labels('da custode', 'Caretaker', 'als Hauswart', 'de concierge'),
  'addetto-pulizie': labels('da addetto alle pulizie', 'Cleaner', 'in der Reinigung', "d'agent de nettoyage"),
  operaio: labels('da operaio', 'Factory and site worker', 'als Arbeiter', "d'ouvrier"),
  impiegato: labels('da impiegato di commercio', 'Office clerk', 'als Kaufmännischer Angestellter', "d'employé de commerce"),
  ingegnere: labels('da ingegnere', 'Engineer', 'als Ingenieur', "d'ingénieur"),
  educatore: labels('da educatore', 'Educator', 'als Erzieher', "d'éducateur"),
  autista: labels('da autista', 'Driver', 'als Chauffeur', 'de chauffeur'),
  muratore: labels('da muratore', 'Bricklayer', 'als Maurer', 'de maçon'),
  cuoco: labels('da cuoco', 'Cook', 'als Koch', 'de cuisinier'),
  cameriere: labels('da cameriere', 'Waiter', 'im Service', 'de serveur'),
  elettricista: labels('da elettricista', 'Electrician', 'als Elektriker', "d'électricien"),
  architetto: labels('da architetto', 'Architect', 'als Architekt', "d'architecte"),
};
