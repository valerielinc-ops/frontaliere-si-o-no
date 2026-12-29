import { PROFESSION_FACTS, type ProfessionId, type ProfessionLocale } from '../professionLandingsData';

/**
 * Reader-facing names for the recognition authority and the collective
 * agreement of a profession. PROFESSION_FACTS stores one Italian working label
 * ("Nessuna (non regolamentata)", "Nessun CCL obbligatorio sitewide"): inserted
 * as it is, every locale read "many employers value an Nessuna (non
 * regolamentata) dossier" and "the applicable agreement is the Nessun CCL".
 */
type Localized = Readonly<Record<ProfessionLocale, string>>;

/** SECO's list of generally binding agreements. It has no English version. */
export const SECO_AGREEMENTS_URL: Localized = {
  it: 'https://www.seco.admin.ch/it/contratti-collettivi-di-lavoro-confederazione/',
  en: 'https://www.seco.admin.ch/it/contratti-collettivi-di-lavoro-confederazione/',
  de: 'https://www.seco.admin.ch/de/gesamtarbeitsvertraege-bund/',
  fr: 'https://www.seco.admin.ch/fr/convention-collectives-de-travail-confederation/',
};

const SRK: Localized = {
  it: 'CRS (Croce Rossa Svizzera)',
  en: 'SRC (Swiss Red Cross)',
  de: 'SRK (Schweizerisches Rotes Kreuz)',
  fr: 'CRS (Croix-Rouge suisse)',
};
const SERI: Localized = {
  it: 'SEFRI (Segreteria di Stato per la formazione, la ricerca e l’innovazione)',
  en: 'SERI (State Secretariat for Education, Research and Innovation)',
  de: 'SBFI (Staatssekretariat für Bildung, Forschung und Innovation)',
  fr: 'SEFRI (Secrétariat d’État à la formation, à la recherche et à l’innovation)',
};

/** Professions without an entry have no recognition procedure to name. */
const AUTHORITY: Partial<Record<ProfessionId, Localized>> = {
  infermiere: SRK,
  fisioterapista: SRK,
  ostetrica: SRK,
  'tecnico-radiologia': SRK,
  oss: SRK,
  impiegato: SERI,
  muratore: SERI,
  educatore: SERI,
  cuoco: SERI,
  'assistente-dentale': SERI,
  'assistente-sociale': SERI,
  macellaio: SERI,
  autista: {
    it: 'USTRA (Ufficio federale delle strade)',
    en: 'FEDRO (Federal Roads Office)',
    de: 'ASTRA (Bundesamt für Strassen)',
    fr: 'OFROU (Office fédéral des routes)',
  },
  elettricista: {
    it: 'ESTI (Ispettorato federale degli impianti a corrente forte)',
    en: 'ESTI (Federal Inspectorate for Heavy Current Installations)',
    de: 'ESTI (Eidgenössisches Starkstrominspektorat)',
    fr: 'ESTI (Inspection fédérale des installations à courant fort)',
  },
  ingegnere: {
    it: 'SEFRI e REG (registro svizzero degli ingegneri)',
    en: 'SERI and REG (Swiss register of engineers)',
    de: 'SBFI und REG (Schweizer Ingenieurregister)',
    fr: 'SEFRI et REG (registre suisse des ingénieurs)',
  },
  psicologo: {
    it: 'PsyCo (Commissione delle professioni psicologiche, UFSP)',
    en: 'PsyCo (Psychology Professions Commission, FOPH)',
    de: 'PsyKo (Psychologieberufekommission, BAG)',
    fr: 'PsyCo (Commission des professions de la psychologie, OFSP)',
  },
  logopedista: {
    it: 'CDPE (Conferenza dei direttori cantonali della pubblica educazione)',
    en: 'EDK (Conference of Cantonal Ministers of Education)',
    de: 'EDK (Konferenz der kantonalen Erziehungsdirektorinnen und -direktoren)',
    fr: 'CDIP (Conférence des directrices et directeurs cantonaux de l’instruction publique)',
  },
  farmacista: {
    it: 'MEBEKO (Commissione delle professioni mediche, UFSP)',
    en: 'MEBEKO (Medical Professions Commission, FOPH)',
    de: 'MEBEKO (Medizinalberufekommission, BAG)',
    fr: 'MEBEKO (Commission des professions médicales, OFSP)',
  },
  'ottico-optometrista': {
    it: 'CRS per l’optometrista, SEFRI per l’ottico AFC',
    en: 'SRC for optometrists, SERI for opticians',
    de: 'SRK für Optometristen, SBFI für Augenoptiker',
    fr: 'CRS pour les optométristes, SEFRI pour les opticiens CFC',
  },
  architetto: {
    it: 'REG (registro svizzero) e OTIA per l’esercizio in Ticino',
    en: 'REG (Swiss register) and OTIA for practising in Ticino',
    de: 'REG (Schweizer Register) und OTIA für die Berufsausübung im Tessin',
    fr: 'REG (registre suisse) et OTIA pour l’exercice au Tessin',
  },
};

const HOSPITALITY: Localized = {
  it: 'L-GAV, il contratto collettivo dell’industria alberghiera e della ristorazione',
  en: 'L-GAV, the collective agreement for hotels and restaurants',
  de: 'L-GAV des Gastgewerbes',
  fr: 'CCNT de l’hôtellerie-restauration',
};
const HOSPITALS: Localized = {
  it: 'CCL EOC o CCL Cliniche private ticinesi, secondo il datore di lavoro',
  en: 'agreement of the EOC (public hospitals) or of the private clinics in Ticino, depending on the employer',
  de: 'GAV des EOC (öffentliche Spitäler) oder der Tessiner Privatkliniken, je nach Arbeitgeber',
  fr: 'CCT de l’EOC (hôpitaux publics) ou des cliniques privées tessinoises, selon l’employeur',
};

/** Professions without an entry have no agreement that covers the whole profession. */
const AGREEMENT: Partial<Record<ProfessionId, Localized>> = {
  infermiere: HOSPITALS,
  fisioterapista: HOSPITALS,
  'tecnico-radiologia': HOSPITALS,
  muratore: {
    it: 'CNM (contratto nazionale mantello dell’edilizia principale)',
    en: 'LMV (national framework agreement for the main construction trade)',
    de: 'LMV (Landesmantelvertrag für das Bauhauptgewerbe)',
    fr: 'CN (Convention nationale du secteur principal de la construction)',
  },
  cuoco: HOSPITALITY,
  cameriere: HOSPITALITY,
  ostetrica: { it: 'CCL EOC', en: 'agreement of the EOC (public hospitals)', de: 'GAV des EOC (öffentliche Spitäler)', fr: 'CCT de l’EOC (hôpitaux publics)' },
  oss: {
    it: 'CCL EOC o ROCA (case per anziani ticinesi), secondo il datore di lavoro',
    en: 'agreement of the EOC (public hospitals) or ROCA (Ticino care homes), depending on the employer',
    de: 'GAV des EOC (öffentliche Spitäler) oder ROCA (Tessiner Altersheime), je nach Arbeitgeber',
    fr: 'CCT de l’EOC (hôpitaux publics) ou ROCA (maisons pour personnes âgées tessinoises), selon l’employeur',
  },
  operaio: {
    it: 'CCL del settore del datore di lavoro (metallurgia, chimica, alimentare)',
    en: 'agreement of the employer’s sector (metalworking, chemicals, food)',
    de: 'GAV der Branche des Arbeitgebers (Metall, Chemie, Lebensmittel)',
    fr: 'CCT de la branche de l’employeur (métallurgie, chimie, alimentaire)',
  },
  impiegato: {
    it: 'CCL del settore del datore di lavoro (banche, commercio al dettaglio, industria)',
    en: 'agreement of the employer’s sector (banking, retail, industry)',
    de: 'GAV der Branche des Arbeitgebers (Banken, Detailhandel, Industrie)',
    fr: 'CCT de la branche de l’employeur (banques, commerce de détail, industrie)',
  },
  psicologo: {
    it: 'CCL EOC o contratti istituzionali OSC nel settore pubblico',
    en: 'EOC agreement or the OSC institutional contracts in the public sector',
    de: 'GAV des EOC oder die institutionellen Verträge der OSC im öffentlichen Sektor',
    fr: 'CCT de l’EOC ou contrats institutionnels de l’OSC dans le secteur public',
  },
  'assistente-sociale': {
    it: 'CCL del settore sociale ticinese (istituti sociali)',
    en: 'agreement for social institutions in Ticino',
    de: 'GAV der Tessiner Sozialinstitutionen',
    fr: 'CCT des institutions sociales tessinoises',
  },
  macellaio: {
    it: 'CCL per l’industria svizzera della carne',
    en: 'agreement for the Swiss meat trade',
    de: 'GAV für das Schweizer Metzgereigewerbe',
    fr: 'CCT de la boucherie-charcuterie suisse',
  },
  saldatore: {
    it: 'CCL dell’industria MEM o delle costruzioni metalliche',
    en: 'agreement of the MEM industry or of metal construction',
    de: 'GAV der MEM-Industrie oder des Metallbaus',
    fr: 'CCT de l’industrie MEM ou de la construction métallique',
  },
};

const NO_AGREEMENT_NOTE: Partial<Record<ProfessionId, Localized>> = {
  farmacista: {
    it: ' pharmaSuisse pubblica raccomandazioni salariali.',
    en: ' pharmaSuisse publishes pay recommendations.',
    de: ' pharmaSuisse veröffentlicht Lohnempfehlungen.',
    fr: ' pharmaSuisse publie des recommandations salariales.',
  },
  'assistente-dentale': {
    it: ' La SSO, la Società svizzera odontoiatri, pubblica raccomandazioni salariali.',
    en: ' The Swiss Dental Association (SSO) publishes pay recommendations.',
    de: ' Die Schweizerische Zahnärzte-Gesellschaft (SSO) veröffentlicht Lohnempfehlungen.',
    fr: ' La Société suisse des médecins-dentistes (SSO) publie des recommandations salariales.',
  },
  logopedista: {
    it: ' Nella scuola e nella sanità pubblica valgono i contratti cantonali.',
    en: ' Public schools and healthcare use cantonal contracts.',
    de: ' In Schule und öffentlichem Gesundheitswesen gelten kantonale Verträge.',
    fr: ' L’école et la santé publiques appliquent les contrats cantonaux.',
  },
};

const NO_AGREEMENT: Localized = {
  it: 'Nessun contratto collettivo obbligatorio copre l’intera professione: contano il contratto individuale e, se esiste, il CCL del datore di lavoro.',
  en: 'No compulsory collective agreement covers the whole profession: the individual contract applies, together with the employer’s agreement where there is one.',
  de: 'Kein verbindlicher GAV gilt für den ganzen Beruf: Massgebend sind der Einzelarbeitsvertrag und, falls vorhanden, der GAV des Arbeitgebers.',
  fr: 'Aucune convention collective obligatoire ne couvre toute la profession : le contrat individuel s’applique, avec la CCT de l’employeur s’il en existe une.',
};

const SECO_LABEL: Localized = {
  it: 'SECO — Contratti collettivi di lavoro',
  en: 'SECO — Collective employment agreements',
  de: 'SECO — Gesamtarbeitsverträge',
  fr: 'SECO — Conventions collectives de travail',
};

export interface ProfessionReferences {
  /** "CRS (Croce Rossa Svizzera)", or null when no recognition procedure exists. */
  readonly authority: string | null;
  /** Name for a source link: the authority, or SERI when there is none. */
  readonly authoritySource: string;
  readonly authorityUrl: string;
  /** Name of the agreement, or null when none covers the whole profession. */
  readonly agreement: string | null;
  /** Full sentence for the professions without an agreement. */
  readonly noAgreement: string;
  readonly agreementSource: string;
  readonly agreementUrl: string;
}

export function professionReferences(locale: ProfessionLocale, id: ProfessionId): ProfessionReferences {
  const facts = PROFESSION_FACTS[id];
  const authority = AUTHORITY[id]?.[locale] ?? null;
  const agreement = AGREEMENT[id]?.[locale] ?? null;
  const ownAgreementSite = agreement !== null && facts.cclUrl.includes('l-gav.ch');
  return {
    authority,
    authoritySource: authority ?? SERI[locale],
    authorityUrl: facts.recognitionAuthorityUrl,
    agreement,
    noAgreement: `${NO_AGREEMENT[locale]}${NO_AGREEMENT_NOTE[id]?.[locale] ?? ''}`,
    agreementSource: ownAgreementSite ? 'L-GAV' : SECO_LABEL[locale],
    agreementUrl: ownAgreementSite ? facts.cclUrl : SECO_AGREEMENTS_URL[locale],
  };
}
