import { correctedCrawlerCompanyWebsite, crawlerCompanyWebsites } from './crawler-company-websites.mjs';

// These are publishing platforms, not the employer's brand domains. A
// companyDomain on one of them must not be sent to Google as the logo source.
const ATS_HOST_MARKERS = [
  'allibo.com',
  'altamiraweb.com',
  'apps.be.ch',
  'arca24.careers',
  'careers.softgarden.de',
  'softgarden.de',
  'csod.com',
  'concludis.de',
  'dualoo.com',
  'greenhouse.io',
  'icims.com',
  'intervieweb.it',
  'jobcloud.ch',
  'jobs.ch',
  'jobup.ch',
  'jobalino.ch',
  'myworkdayjobs.com',
  'ncoreplat.com',
  'oraclecloud.com',
  'personio.',
  'prospective.ch',
  'refline.ch',
  'reflinejobs.io',
  'recruitee.com',
  'recruitingapp-',
  'salesforce-sites.com',
  'smartrecruiters.com',
  'solique.ch',
  'successfactors.',
  'talent-soft.com',
  'talentics.ai',
  'teamtailor.com',
  'umantis.com',
  'workable.com',
  'zohorecruit.com',
];

export const DOMAIN_OVERRIDES = {
  // Issue #18884: official sites verified at adecco.com/en-ch, baumont.ch,
  // flexsis.ch, mitopersonal.ch, provia.jobs, and sago-personal.ch. The
  // acquisition workflow still has to validate the logo asset itself.
  adecco: ['adecco.com'],
  'baumont-ag': ['baumont.ch'],
  // Legal identity: https://www.team.jobs/impressum (das team ag).
  // Brand asset: https://team.jobs/favicon/apple-touch-icon.png.
  'das-team-ag': ['team.jobs'],
  'flexsis-sa': ['flexsis.ch'],
  // Legal identity and Bonaduz site:
  // https://www.hamiltoncompany.com/bonaduz-switzerland
  // Company imprint: https://www.hamiltoncompany.com/about-us/impressum
  hamilton: ['hamiltoncompany.com'],
  'hamilton-ag': ['hamiltoncompany.com'],
  'leteam-ressources-humaines': ['team.jobs'],
  'mito-personal-ag': ['mitopersonal.ch'],
  'provia-personal-ag': ['provia.jobs'],
  'sago-personal-ag': ['sago-personal.ch'],
  'amina-bank': ['amina.ch'],
  'apleona-schweiz-ag': ['apleona.com'],
  'badrutts-palace': ['badruttspalace.com'],
  // Issue #18884: the employers with the most vacancies and no logo. Each home
  // page was opened on 2027-01-02 and names the employer in its own title.
  'bau-agro-personal-ag': ['bauagro.ch'],
  'canton-du-jura': ['jura.ch'],
  'etat-de-geneve': ['ge.ch'],
  'hotel-eden-roc': ['edenroc.ch'],
  'hotelis-sa-sion': ['hotelis.ch'],
  'iss-facility-services-ag': ['iss.ch'],
  'kanton-appenzell-ausserrhoden': ['ar.ch'],
  'kanton-bern': ['be.ch'],
  'kanton-luzern': ['lu.ch'],
  'kanton-nidwalden': ['nw.ch'],
  'kanton-uri': ['ur.ch'],
  'kantonsspital-graubunden': ['ksgr.ch'],
  'kobot-personal-gmbh': ['kobot.ch'],
  'moreno-placements': ['moreno-placements.ch'],
  'planova-human-capital-ag': ['planova.ch'],
  'prospective-kanton-zug': ['zg.ch'],
  randstad: ['randstad.ch'],
  'stadt-schaffhausen': ['stadt-schaffhausen.ch'],
  'stadt-thun': ['thun.ch'],
  'stadt-winterthur': ['stadt.winterthur.ch'],
  'stadt-zug': ['stadtzug.ch'],
  'umantis-schaffhausen-schulen': ['sh.ch'],
  'workmanagement-ag': ['workmanagement.ch'],
  cippatrasporti: ['cippatrasporti.ch', 'cippa.ch'],
  // The official contact page identifies Crans-Montana Food & Beverage SA;
  // the employer's vacancy page uses the same mycma.ch identity.
  // https://www.mycma.ch/contact/
  // https://www.mycma.ch/emplois/specialiste-communication-senior/
  'crans-montana-food-and-beverage-sa': ['mycma.ch'],
  // The dedicated employer crawler identifies csc-sa.ch as CSC's official site;
  // NCore is only the linked publishing platform for the vacancies.
  'csc-costruzioni-sa': ['csc-sa.ch'],
  // Conservatorio della Svizzera italiana publishes its institutional identity
  // on conservatorio.ch; never fall back to a crawler favicon or Clearbit.
  conservatorio: ['conservatorio.ch'],
  'ferrovia-retica': ['rhb.ch'],
  'fisiocare-sagl': ['fisiocare.ch', 'fisiocare.com'],
  gmo: ['gmo.ch'],
  'gz-dielsdorf': ['gzdielsdorf.ch'],
  // Global Sana's employer domain is verified on https://globalsana.ch/;
  // `ch.talent.com` is only the shared publishing source.
  'global-sana': ['globalsana.ch'],
  'impresa-pizzarotti': ['pizzarotti.it'],
  jsafrasarasin: ['jsafrasarasin.ch', 'jsafrasarasin.com'],
  'kanton-aargau': ['ag.ch'],
  // The canton imprint identifies the Standeskanzlei Graubünden as the
  // publisher, while its heraldry page declares the official canton mark.
  // https://www.gr.ch/DE/Seiten/Impressum.aspx
  // https://www.gr.ch/DE/kanton/wappen/Seiten/Kantonswappen.aspx
  'kanton-graubunden': ['gr.ch'],
  lonza: ['lonza.com'],
  michaelpage: ['michaelpage.ch', 'michaelpage.com'],
  'matterhorn-gotthard-bahn': ['mgb.ch'],
  // hydro.ch/fr/hydro-exploitation-162.html identifies the employer and Sion office.
  'hydro-exploitation-sa': ['hydro.ch'],
  // schweizerhofzermatt.ch/en/terms-and-conditions names MRH-Zermatt SA as operator.
  'mrh-zermatt-sa': ['schweizerhofzermatt.ch'],
  'recruitingapp-1154': ['sgkb.ch'],
  // Issue #6504: these are employer-owned domains, never ATS or directory
  // hosts. yellowshark is first because it covers most of the affected jobs.
  answerconsulting: ['answerconsulting.ch'],
  yellowshark: ['yellowshark.com'],
  bucherer: ['bucherer.com', 'bucherer.ch'],
  'comadur-swatch-group': ['swatchgroup.com'],
  // Nivarox-FAR has its own official brand site; never use the shared
  // Swatch Group pool as a logo source for this employer.
  'nivarox-swatch-group': ['nivarox.com'],
  'edmond-de-rothschild': ['edmond-de-rothschild.com'],
  'nord-anglia': ['nordangliaeducation.com'],
  grischapersonal: ['grischapersonal.ch'],
  'gim-architekten': ['gim.ch'],
  imerys: ['imerys.com'],
  mediamarkt: ['mediamarkt.ch'],
  // The official Metzgerei Meyer site matches the employer's JobRoom contact domain.
  'metzgerei-wursterei-viehhandel-rene-meyer': ['metzgerei-meyer.ch'],
  // The official imprint names Müntener & Thomas Personal- und
  // Unternehmensberatung AG and its Swiss commercial-register identifier.
  // https://www.mt-jobs.ch/impressum/
  'muntener-thomas-personal-und-unternehmensberatung-ag': ['mt-jobs.ch'],
  // mpa-praxisstellen.ch is a PKS Personal AG microsite; use the employer
  // domain declared by its dedicated crawler in audit mode.
  'mpa-praxisstellen-ch': ['pks-personal.ch'],
  brefispersonal: ['brefis.ch'],
  parmag: ['parmag.ch'],
  endeso: ['endeso.ch'],
  'integra-biosciences': ['integra-biosciences.com'],
  benu: ['benu.ch'],
  'pantr-ch': ['pantr.ch'],
  'rh-expert-ch': ['rh-expert.ch'],
  kone: ['kone.com'],
  fisba: ['fisba.com'],
  'schweizerhof-flims': ['schweizerhof-flims.ch'],
  'blatters-hotel': ['blatters-hotel.ch'],
  'mcm-group': ['mcm-group.ch'],
  christinavassalli: ['christinavassalli.ch'],
  clariant: ['clariant.com'],
  // The official brand site identifies collardi as a Bellini Personal AG brand.
  collardi: ['collardi.ch'],
  neoproconseils: ['neoproconseils.ch'],
  '1a-hunkeler': ['1a-hunkeler.ch'],
  anicura: ['anicura.ch'],
  apply: ['leitpuls.ch'],
  artificialy: ['artificialy.com'],
  'atec-personal': ['atec-personal.ch'],
  // The official company page identifies the audited legal entity and UID.
  'avec-competence-gmbh': ['avecco.ch'],
  'buersten-technik': ['buersten-technik.ch'],
  elprom: ['elprom.ch'],
  'farmacia-internazionale-dr-merloni': ['internationalpharmacy.swiss'],
  'mueller-steinmaur': ['mueller-steinmaur.ch'],
  'protectas-sa': ['protectas.com'],
  // Recurrence measured on 2026-10-18. Keep these domains explicit: audit
  // mode must never turn a company key or an ATS URL into a logo source.
  'opus-personal': ['opus-personal.ch'],
  // The official Accès Personnel site identifies the Swiss staffing company.
  'acces-personnel-sa': ['acces-personnel.ch'],
  // The official AGAT site lists both audited branches at Sion and Martigny.
  agat: ['agat-job.com'],
  'agat-martigny': ['agat-job.com'],
  'agat-sion-gare': ['agat-job.com'],
  'elite-interim': ['eliteinterim.ch'],
  physioswiss: ['physioswiss.ch'],
  'rehaklinik-seewis': ['vitrea-gesundheit.ch'],
  'swiss-timing-swatch-group': ['swisstiming.com'],
  // Official employer homepage for Sympajobs AG in Reinach BL.
  'sympajobs-reinach-bl': ['sympajobs.ch'],
  'deillon-delley-architectes': ['deillondelley.ch'],
  'project-interim': ['projectinterim.ch'],
  'technic-emplois': ['technic-emplois.ch'],
  'fondation-domus': ['fondation-domus.ch'],
  gipo: ['gipo.ch'],
  'hugo-boss': ['hugoboss.com'],
  'seniorenzentrum-engelhof': ['seniorenzentrum-engelhof.ch'],
  my: ['teojakob.ch'],
  // Official OK JOB SA site; the audit key keeps its hyphenated source identity.
  'ok-job-sa': ['okjob.ch'],
  okjob: ['okjob.ch'],
  // Official contact page lists JOB Ticino SA and its job-ti.ch email.
  'job-ticino-sa': ['job-ti.ch'],
  // Work Selection's imprint identifies Work Selection AG on this domain.
  'work-selection': ['workselection.com'],
  // The official Zenhäusern contact page names Zenhäusern Frères SA.
  'zenhausern-freres-sa': ['chezzen.ch'],
  // Official team.jobs branch pages identify the Locarno employer as il team sa.
  'il-team-sa': ['team.jobs'],
  pianorm: ['pianorm.ch'],
  // The crawler's official employer domain is pks-personal.ch; never derive
  // an audit source from the pks-bewerbung key or its ATS/job URL.
  'pks-bewerbung-ch': ['pks-personal.ch'],
  // recruitingapp-2563 is a Umantis tenant; Switch is the verified employer,
  // so the acquisition source must be switch.ch rather than the ATS host.
  'recruitingapp-2563': ['switch.ch'],
  'proman-fleurier': ['proman-group.ch'],
  // The official imprint identifies United Machining SA at machining.com.
  'united-machining': ['machining.com'],
  switch: ['switch.ch'],
  wokin: ['wokin.ch'],
  // Keep both the canonical and legacy keys source-backed while the audit
  // reconciles historical records to the canonical `zaugg` identity.
  zaugg: ['zaugg.swiss'],
  'zaugg-ag': ['zaugg.swiss'],
  // martigny.ch's official directory points to cms-martigny.ch.
  'centre-medico-social-martigny-regions': ['cms-martigny.ch'],
  // zhg.swiss/de/impressum identifies Zermatt Hospitality Group AG.
  'zermatt-hospitality-group-ag': ['zhg.swiss'],
};

// The public homepage exposes a 32px site mark and its lazy-loaded markup can
// end without a usable icon in strict audit mode. The media page publishes the
// verified ZAUGG Group logo on the employer's own domain; use it as an
// explicit acquisition source, never as a runtime URL.
export const VERIFIED_LOGO_SOURCE_URLS = Object.freeze({
  // Both official mycma.ch pages above declare this Spotlio CDN asset as
  // their og:logo. The external CDN is an acquisition input only.
  'crans-montana-food-and-beverage-sa': Object.freeze([
    'https://public-assets.spotliodata.com/facdb621-d9f0-4e43-a3dc-6c5e34de60d7.png',
  ]),
  'das-team-ag': Object.freeze([
    'https://team.jobs/favicon/apple-touch-icon.png',
  ]),
  'kanton-graubunden': Object.freeze([
    'https://cdn.gr.ch/gr/prod/images/logo.svg',
  ]),
  // The home page icons are decorative drawings; this is the brand mark the
  // site's own theme serves.
  randstad: Object.freeze([
    'https://www.randstad.ch/themes/custom/bluex/src/assets/img/logo-bluex.png',
  ]),
  'muntener-thomas-personal-und-unternehmensberatung-ag': Object.freeze([
    'https://www.mt-jobs.ch/wp-content/uploads/2025/08/cropped-MT_LOGO_SVG-192x192.png',
  ]),
  zaugg: Object.freeze([
    'https://www.zaugg.swiss/cache/files/4ec575c09db3768f7a95e732a05217ce8a2c2956.png',
  ]),
  'zaugg-ag': Object.freeze([
    'https://www.zaugg.swiss/cache/files/4ec575c09db3768f7a95e732a05217ce8a2c2956.png',
  ]),
});

export function normalizeDomain(value) {
  let raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  try {
    raw = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname;
  } catch {
    return '';
  }
  return raw.replace(/^www\./, '').replace(/\.$/, '');
}

export function isAtsDomain(domain) {
  const value = normalizeDomain(domain);
  return !value
    || value === 'frontaliereticino.ch'
    || ATS_HOST_MARKERS.some((marker) => value === marker || value.endsWith(`.${marker}`) || value.includes(marker));
}

function addUnique(list, seen, value) {
  const domain = normalizeDomain(value);
  if (!domain || seen.has(domain)) return;
  seen.add(domain);
  list.push(domain);
}

const STRIP_SUFFIXES = [
  '-ag', '-sa', '-spa', '-gmbh', '-ltd', '-inc', '-llc', '-plc', '-nv', '-bv',
  '-co-kg', '-co', '-srl', '-sarl', '-sas', '-sagl',
  '-svizzera', '-suisse', '-schweiz', '-switzerland', '-svizzero',
  '-ticino', '-lugano', '-bellinzona', '-locarno', '-chiasso', '-mendrisio',
  '-italia', '-italy', '-france', '-germany', '-deutschland',
  '-group', '-groups', '-holding', '-international', '-global', '-europe', '-world',
];

function stripSuffixes(slug) {
  let value = slug;
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of STRIP_SUFFIXES) {
      if (value.endsWith(suffix) && value.length > suffix.length) {
        value = value.slice(0, -suffix.length);
        changed = true;
        break;
      }
    }
  }
  return value || slug;
}

/**
 * Audit mode is deliberately source-backed: the audit input never authorizes
 * a domain derived from a company key, a job URL, or generic crawler metadata.
 * It accepts only explicit overrides, domains marked by the Ticino Comune
 * source contract, or verified employer websites from SECO records. The legacy mode remains
 * available for manual recovery and keeps its historical guessed candidates;
 * the weekly workflow must invoke `--from-audit`.
 */
export function domainCandidates(key, metadata = {}, options = {}) {
  const fromAudit = options === true || options?.fromAudit === true;
  const companyKey = String(key || '').trim();
  const candidates = [];
  const seen = new Set();
  const add = (value) => {
    const corrected = correctedCrawlerCompanyWebsite(normalizeDomain(value));
    addUnique(candidates, seen, corrected === undefined ? value : corrected);
  };

  if (crawlerCompanyWebsites.get(companyKey)?.website === null) return candidates;

  for (const domain of DOMAIN_OVERRIDES[companyKey] || []) add(domain);
  for (const domain of metadata.sourceBackedCompanyDomains || []) {
    if (!isAtsDomain(domain)) add(domain);
  }
  for (const domain of metadata.verifiedEmployerDomains || []) {
    if (!isAtsDomain(domain)) add(domain);
  }
  if (fromAudit) {
    return candidates;
  }

  for (const domain of metadata.companyDomains || []) {
    if (!isAtsDomain(domain)) add(domain);
  }
  for (const domain of metadata.urlHosts || []) {
    if (!isAtsDomain(domain)) add(domain);
  }

  const stripped = stripSuffixes(companyKey);
  const firstWord = companyKey.split('-')[0];
  add(`${companyKey}.ch`);
  add(`${companyKey}.com`);
  if (stripped !== companyKey) {
    add(`${stripped}.ch`);
    add(`${stripped}.com`);
  }
  if (firstWord.length > 1 && firstWord !== companyKey && firstWord !== stripped) {
    add(`${firstWord}.ch`);
    add(`${firstWord}.com`);
  }
  return candidates;
}

const AUDIT_STATUS_REASONS = {
  missing: 'nessun dominio ufficiale dichiarato',
  broken: 'sorgente ufficiale irraggiungibile o riferimento rotto',
  external: 'sorgente esterna da rendere stabile sul CDN',
  partial: 'copertura parziale',
  'pending-deploy': 'asset presente nel checkout, in attesa del deploy CDN',
  'low-quality': 'qualità insufficiente',
  'quality-unverified': 'qualità non verificabile',
  unverified: 'sorgente non verificabile',
};

const ACQUISITION_REASON_LABELS = {
  'no-official-domain': 'nessun dominio ufficiale dichiarato',
};

export function selectAuditCandidates(entries = []) {
  return entries.filter((entry) => (
    (entry?.status === 'missing'
      || entry?.status === 'partial'
      || entry?.status === 'external'
      || Number(entry?.externalJobCount || 0) > 0
      || entry?.status === 'low-quality'
      || Number(entry?.lowQualityJobCount || 0) > 0)
    && String(entry?.companyKey || '').trim()
  ));
}

export function auditIssueReason(company = {}) {
  const reason = String(company.reason || '').trim();
  return ACQUISITION_REASON_LABELS[reason] || reason
    || AUDIT_STATUS_REASONS[company.status]
    || 'anomalia logo non classificata';
}

export function buildResidualReport(report, acquisition = {}) {
  const results = new Map(
    (acquisition.targets || [])
      .filter((result) => result?.companyKey)
      .map((result) => [result.companyKey, result]),
  );
  const residual = (report.affectedCompanies || [])
    .filter((company) => results.get(company.companyKey)?.status !== 'verified')
    .map((company) => ({
      ...company,
      reason: auditIssueReason(results.get(company.companyKey) || company),
    }));

  const countCompanies = (status) => residual.filter((company) => company.status === status).length;
  const countJobs = (field, status = null) => residual
    .filter((company) => status === null || company.status === status)
    .reduce((sum, company) => sum + Number(company[field] || 0), 0);

  return {
    ...report,
    affectedCompanies: residual,
    companies: residual.filter((company) => company.status === 'missing'),
    missing: countCompanies('missing'),
    missingJobCount: countJobs('missingJobCount', 'missing'),
    broken: countCompanies('broken'),
    brokenJobCount: countJobs('brokenJobCount', 'broken'),
    pendingDeploy: residual.filter((company) => Number(company.pendingDeployJobCount || 0) > 0).length,
    pendingDeployJobCount: countJobs('pendingDeployJobCount'),
    external: residual.filter((company) => Number(company.externalJobCount || 0) > 0).length,
    externalJobCount: countJobs('externalJobCount'),
    partial: countCompanies('partial'),
    partialJobCount: countJobs('affectedJobCount', 'partial'),
    lowQuality: residual.filter((company) => Number(company.lowQualityJobCount || 0) > 0).length,
    lowQualityJobCount: countJobs('lowQualityJobCount'),
    qualityUnverified: residual.filter((company) => Number(company.qualityUnverifiedJobCount || 0) > 0).length,
    qualityUnverifiedJobCount: countJobs('qualityUnverifiedJobCount'),
    unverified: countCompanies('unverified'),
    unverifiedJobCount: countJobs('unverifiedJobCount', 'unverified'),
    acquisition: {
      acquired: Number(acquisition.acquired || 0),
      failed: Number(acquisition.failed || 0),
      qualityRejected: Number(acquisition.qualityRejected || 0),
    },
  };
}
