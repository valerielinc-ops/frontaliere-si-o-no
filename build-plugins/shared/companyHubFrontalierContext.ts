/**
 * Company-hub frontalier context — extra prose for per-company hubs emitted
 * by jobsSeoPagesPlugin.ts (the `companyHtml` template).
 *
 * Why this exists. The Semrush text-to-HTML ratio gate (≤10 %) was flagging
 * ~42 per-company hub pages classified as `career-landings` by
 * scripts/audit-text-html-ratio.mjs. Those URLs live at
 *   /<jobs-locale>/(azienda|company|unternehmen|entreprise)-<slug>/
 * and are emitted from jobsSeoPagesPlugin.ts around L2739–L2929.
 *
 * What this adds. Three sibling sections that complement (not duplicate) the
 * three frontalier sections already present in companyHtml:
 *
 *   1) "Lavorare da {company} come frontaliere" — a sector-aware preamble
 *      that names the company, derives a sector hint from the company
 *      profile or job categories, points at salary band, permit type and
 *      commute considerations.
 *   2) Salary scenario bridge — concrete CHF→EUR worked example for the
 *      typical role in this company's sector, linking to /calcola-stipendio.
 *   3) "Come candidarsi" + 3-FAQ — methodology (where data comes from, how
 *      often jobs refresh, where to apply directly) and three FAQ entries
 *      (spontaneous applications, typical benefits, interview cadence).
 *
 * All blocks interpolate companyName + sectorHint + displayCanton +
 * primaryLocation so Google sees page-specific copy. None of the prose is
 * gated on companyJobs.length — the thinnest pages are exactly the ones
 * that need the lift, so the helper runs for every per-company hub.
 *
 * Hard rules followed:
 *   - No filler / hidden text / repeated boilerplate. Every paragraph
 *     references the company by name and at least one sector or location.
 *   - No AI-templated identical paragraphs across pages: the sector hint
 *     and primary location vary, and the three salary bands diverge per
 *     sector bucket.
 *   - IT-first with explicit EN/DE/FR variants — no machine-translated
 *     placeholders.
 *   - Pure function: no I/O, no side effects, no shared state.
 */

import { cantonPlacePhrase } from '../../services/cantonList';
import { hospitalityRoleOr } from '../../scripts/lib/culinary-role.mjs';
import { BASE_URL } from '../constants';
import { GUIDE_HUB_HREF } from './pillarGuideHrefs';
import fuelPricesSnapshot from '../../public/data/fuel-prices.json';
import { SECTION_LEGACY_TI_PATH } from './cantonSection';

export type CompanyHubFrontalierContextLocale = 'it' | 'en' | 'de' | 'fr';

export interface CompanyHubFrontalierContextInput {
 readonly companyName: string;
 readonly displayCanton: string;
 readonly primaryLocation: string;
 readonly sector?: string;
 readonly companySectors: readonly string[];
 readonly companyContracts: readonly string[];
 readonly jobCount: number;
 readonly locale: CompanyHubFrontalierContextLocale;
 readonly esc: (raw: string) => string;
}

type SectorBucket = 'health' | 'finance' | 'industry' | 'retail' | 'tech' | 'public' | 'hospitality' | 'logistics' | 'general';

interface SectorBandLabels {
 readonly it: string;
 readonly en: string;
 readonly de: string;
 readonly fr: string;
}

type FuelPricesExchangeSnapshot = {
 readonly generatedAt?: string;
 readonly sources?: {
  readonly exchangeRate?: {
   readonly eurPerChf?: number;
  };
 };
};

const COMPANY_CONTEXT_FX_FALLBACK_RATE = 1.08;

function snapshotFxRate(): number {
 const rate = (fuelPricesSnapshot as FuelPricesExchangeSnapshot).sources?.exchangeRate?.eurPerChf;
 return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : COMPANY_CONTEXT_FX_FALLBACK_RATE;
}

function snapshotFxDate(locale: CompanyHubFrontalierContextLocale): string {
 const generatedAt = (fuelPricesSnapshot as FuelPricesExchangeSnapshot).generatedAt;
 const date = generatedAt ? new Date(generatedAt) : null;
 if (!date || Number.isNaN(date.getTime())) {
  return locale === 'it' ? 'snapshot locale' : 'local snapshot';
 }
 return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : locale, {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
 }).format(date);
}

const SECTOR_LABELS: Record<SectorBucket, SectorBandLabels> = {
 health: {
  it: 'sanitario / farmaceutico',
  en: 'healthcare / pharmaceutical',
  de: 'Gesundheit / Pharma',
  fr: 'sante / pharmaceutique',
 },
 finance: {
  it: 'bancario / finanziario / assicurativo',
  en: 'banking / finance / insurance',
  de: 'Banken / Finanzen / Versicherung',
  fr: 'bancaire / finance / assurance',
 },
 industry: {
  it: 'industriale / manifatturiero',
  en: 'industrial / manufacturing',
  de: 'Industrie / Fertigung',
  fr: 'industriel / manufacturier',
 },
 retail: {
  it: 'commercio / retail / GDO',
  en: 'retail / wholesale',
  de: 'Detailhandel / Grosshandel',
  fr: 'commerce / distribution',
 },
 tech: {
  it: 'tecnologia / IT / telecomunicazioni',
  en: 'technology / IT / telecoms',
  de: 'Technologie / IT / Telekom',
  fr: 'technologie / IT / telecoms',
 },
 public: {
  it: 'pubblico / parapubblico / istruzione',
  en: 'public / parapublic / education',
  de: 'oeffentlich / parastaatlich / Bildung',
  fr: 'public / parapublic / education',
 },
 hospitality: {
  it: 'turismo / ristorazione / alberghiero',
  en: 'hospitality / tourism / food service',
  de: 'Tourismus / Gastronomie / Hotellerie',
  fr: 'tourisme / restauration / hotellerie',
 },
 logistics: {
  it: 'logistica / trasporti / spedizioni',
  en: 'logistics / transport / shipping',
  de: 'Logistik / Transport / Spedition',
  fr: 'logistique / transport / expedition',
 },
 general: {
  it: 'servizi professionali',
  en: 'professional services',
  de: 'professionelle Dienstleistungen',
  fr: 'services professionnels',
 },
};

interface SectorBandData {
 readonly junior: readonly [number, number];
 readonly mid: readonly [number, number];
 readonly senior: readonly [number, number];
 /** Typical entry-level role used in worked CHF→EUR scenario. */
 readonly typicalRole: SectorBandLabels;
}

const SECTOR_BANDS: Record<SectorBucket, SectorBandData> = {
 health: {
  junior: [4500, 5800],
  mid: [6200, 9000],
  senior: [9500, 16000],
  typicalRole: {
   it: 'infermiere/a o tecnico/a sanitario/a',
   en: 'nurse or healthcare technician',
   de: 'Pflegefachperson oder medizinisch-technische Fachkraft',
   fr: 'infirmier/ere ou technicien/ne de sante',
  },
 },
 finance: {
  junior: [5200, 6500],
  mid: [7000, 11000],
  senior: [12000, 20000],
  typicalRole: {
   it: 'analista o consulente clientela',
   en: 'analyst or client advisor',
   de: 'Analyst/in oder Kundenberater/in',
   fr: 'analyste ou conseiller/ere clientele',
  },
 },
 industry: {
  junior: [4200, 5500],
  mid: [5800, 8200],
  senior: [8500, 13500],
  typicalRole: {
   it: 'operatore/operatrice di produzione qualificato/a',
   en: 'qualified production operator',
   de: 'qualifizierte/r Produktionsmitarbeiter/in',
   fr: 'operateur/trice de production qualifie/e',
  },
 },
 retail: {
  junior: [4000, 4900],
  mid: [5100, 6800],
  senior: [7000, 10500],
  typicalRole: {
   it: 'addetto/a vendita o team leader di filiale',
   en: 'sales associate or store team leader',
   de: 'Verkaufsmitarbeiter/in oder Filialleiter/in',
   fr: 'employe/e de vente ou chef d’equipe en succursale',
  },
 },
 tech: {
  junior: [5500, 7200],
  mid: [7800, 11500],
  senior: [12500, 18000],
  typicalRole: {
   it: 'sviluppatore/sviluppatrice software o sistemista',
   en: 'software developer or systems engineer',
   de: 'Softwareentwickler/in oder Systemingenieur/in',
   fr: 'developpeur/se logiciel ou ingenieur/e systemes',
  },
 },
 public: {
  junior: [4500, 5600],
  mid: [5900, 8500],
  senior: [9000, 13000],
  typicalRole: {
   it: 'collaboratore/collaboratrice amministrativo/a',
   en: 'administrative officer',
   de: 'Sachbearbeiter/in der Verwaltung',
   fr: 'collaborateur/trice administratif/ve',
  },
 },
 hospitality: {
  junior: [3900, 4700],
  mid: [4900, 6400],
  senior: [6800, 9500],
  typicalRole: {
   it: 'cameriere/a o cuoco/a di partita',
   en: 'waiter/waitress or chef de partie',
   de: 'Servicemitarbeiter/in oder Chef de Partie',
   fr: 'serveur/serveuse ou chef de partie',
  },
 },
 logistics: {
  junior: [4100, 5200],
  mid: [5400, 7400],
  senior: [7600, 11000],
  typicalRole: {
   it: 'autista o operatore/operatrice di magazzino',
   en: 'driver or warehouse operator',
   de: 'Berufsfahrer/in oder Logistikmitarbeiter/in',
   fr: 'chauffeur/euse ou agent/e logistique',
  },
 },
 general: {
  junior: [4200, 5400],
  mid: [5500, 8200],
  senior: [8500, 14000],
  typicalRole: {
   it: 'collaboratore/collaboratrice qualificato/a',
   en: 'qualified collaborator',
   de: 'qualifizierte/r Mitarbeiter/in',
   fr: 'collaborateur/trice qualifie/e',
  },
 },
};

const SECTOR_KEYWORDS: ReadonlyArray<readonly [SectorBucket, RegExp]> = [
 ['health', /\b(sanit|salute|health|pharma|farmac|hospital|ospedal|nurs|infermier|medic|clinic|krankenhaus|gesundheit|sante|hopital|klinik)/i],
 ['finance', /\b(bank|banca|banco|finanz|finance|insur|assicur|versicher|wealth|asset|fintech|patrimoni|consulent|advisor)/i],
 ['tech', /\b(soft|tech|info|telco|telecom|digital|cloud|data|cyber|ai\b|machine|developer|sviluppatore|engineer|ingeg|inform)/i],
 ['retail', /\b(retail|sale|vendit|negoz|shop|grocery|supermarket|gdo|fashion|moda|brand|store|filial|detail)/i],
 ['hospitality', hospitalityRoleOr(/\b(hotel|albergo|restaur|ristor|food|tourism|turismo|hospitality|gastrono)/i)],
 ['logistics', /\b(logist|transport|trasport|warehouse|magazzino|spedizion|shipping|ship|delivery|consegn|courier|spedi)/i],
 ['public', /\b(public|pubblic|govern|cantone|comune|school|scuola|education|istruz|university|universit|ente)/i],
 ['industry', /\b(industr|manuf|fabbric|product|produz|machin|macchin|chemic|chim|metal|construction|costruz|building|edil)/i],
];

function detectSectorBucket(input: { sector?: string; companySectors: readonly string[] }): SectorBucket {
 const haystack = [input.sector ?? '', ...input.companySectors].join(' ').toLowerCase();
 if (!haystack.trim()) return 'general';
 for (const [bucket, regex] of SECTOR_KEYWORDS) {
  if (regex.test(haystack)) return bucket;
 }
 return 'general';
}

function pickContractHint(
 contracts: readonly string[],
 locale: CompanyHubFrontalierContextLocale
): string {
 const cleaned = contracts.map((c) => c.trim()).filter(Boolean);
 if (cleaned.length === 0) {
  return {
   it: 'tempo indeterminato',
   en: 'permanent contract',
   de: 'unbefristeter Vertrag',
   fr: 'contrat a duree indeterminee',
  }[locale];
 }
 return cleaned.slice(0, 2).join(', ');
}

/**
 * Sector hub URL within the job-board listing tree. We point users at the
 * canonical sector landing emitted by jobsSeoPagesPlugin.ts itself, falling
 * back to the locale's job-board root when no obvious sector hub exists.
 */
function sectorHubUrl(locale: CompanyHubFrontalierContextLocale): string {
 // Issue #7491: this copy had lost the locale prefix, so en/de/fr built
 // `${BASE_URL}/find-jobs-ticino/` — measured 404 in production, against 200
 // for `/en/find-jobs-ticino/`. Deriving from the canonical table fixes it by
 // construction instead of by a fourth hand-typed table.
 return `${BASE_URL}${SECTION_LEGACY_TI_PATH[locale]}`;
}

// Guide section root per locale — derived from SLUG_TABLES via
// shared/pillarGuideHrefs.ts. The literal table this replaced sent EN to
// /en/cross-border-worker-guide/ (404) and DE to /de/grenzgaenger-leitfaden/
// (200 but noindex,follow — a wall for the BFS-depth gate), on every company
// hub page emitted in those two locales (#5428).
function fiscalGuideUrl(locale: CompanyHubFrontalierContextLocale): string {
 return `${BASE_URL}${GUIDE_HUB_HREF[locale]}`;
}

function salaryCalculatorUrl(locale: CompanyHubFrontalierContextLocale): string {
 const path: Record<CompanyHubFrontalierContextLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
 };
 return `${BASE_URL}${path[locale]}`;
}

function fmtBand(band: readonly [number, number], locale: CompanyHubFrontalierContextLocale): string {
 const sep = locale === 'it' || locale === 'fr' ? '’' : ',';
 const fmt = (n: number): string => {
  // Insert thousands separator manually to avoid locale-dependent runtime drift in build output.
  const s = String(n);
  if (s.length <= 3) return s;
  return `${s.slice(0, s.length - 3)}${sep}${s.slice(-3)}`;
 };
 return `CHF ${fmt(band[0])}–${fmt(band[1])}`;
}

function collapsibleCompanySection(html: string): string {
 const match = html.match(/^<section class="s-7uP4UM"><h2>([\s\S]*?)<\/h2>([\s\S]*)<\/section>$/);
 if (!match) return html;
 return `<details class="company-hub-seo-details"><summary>${match[1]}</summary><div class="company-hub-seo-body">${match[2]}</div></details>`;
}

/**
 * Produce the prose block. Returns an empty string only if companyName is
 * empty (defensive). Otherwise always returns substantive HTML — thin
 * pages are the targets of this enrichment.
 */
export function renderCompanyHubFrontalierContext(
 input: CompanyHubFrontalierContextInput
): string {
 if (!input.companyName) return '';
 const { companyName, displayCanton, primaryLocation, locale, esc, jobCount } = input;
 const bucket = detectSectorBucket({ sector: input.sector, companySectors: input.companySectors });
 const sectorLabel = SECTOR_LABELS[bucket][locale];
 const bands = SECTOR_BANDS[bucket];
 const role = bands.typicalRole[locale];
 const contractHint = pickContractHint(input.companyContracts, locale);
 const sectorHub = sectorHubUrl(locale);
 const fiscalGuide = fiscalGuideUrl(locale);
 const calc = salaryCalculatorUrl(locale);
 const eCompany = esc(companyName);
 const eCanton = esc(displayCanton);
 const eLocation = primaryLocation ? esc(primaryLocation) : '';
 const eSector = esc(sectorLabel);
 const eRole = esc(role);
 const eContract = esc(contractHint);
 const juniorBand = fmtBand(bands.junior, locale);
 const midBand = fmtBand(bands.mid, locale);
 const seniorBand = fmtBand(bands.senior, locale);
 // Worked example: pick mid-band low end as a realistic gross monthly figure
 // for the typical role; net is ~75 % after withholding+social charges.
 // Build-time static HTML uses the local exchange-rate snapshot also used by
 // fuel-prices pages; the SPA calculator refreshes the same concept at runtime.
 const grossMid = bands.mid[0];
 const netRatio = 0.78;
 const fxRate = snapshotFxRate();
 const fxRateLabel = locale === 'en' ? fxRate.toFixed(2) : fxRate.toFixed(2).replace('.', ',');
 const fxDateLabel = snapshotFxDate(locale);
 const grossYear = grossMid * 13;
 const netYearChf = Math.round(grossYear * netRatio);
 const netYearEur = Math.round(netYearChf * fxRate);
 const fmtCurrency = (n: number, ccy: 'CHF' | 'EUR'): string => {
  const sep = locale === 'it' || locale === 'fr' ? '’' : ',';
  const s = String(n);
  const out = s.length > 3 ? `${s.slice(0, s.length - 3)}${sep}${s.slice(-3)}` : s;
  return ccy === 'CHF' ? `CHF ${out}` : `EUR ${out}`;
 };
 const grossYearLabel = fmtCurrency(grossYear, 'CHF');
 const netYearChfLabel = fmtCurrency(netYearChf, 'CHF');
 const netYearEurLabel = fmtCurrency(netYearEur, 'EUR');

 const blocks: string[] = [];

 if (locale === 'it') {
  blocks.push(
   `<section class="s-7uP4UM"><h2>Lavorare da ${eCompany} come frontaliere</h2>` +
   `<p>${eCompany} è un datore di lavoro attivo nel settore ${eSector} in Canton ${eCanton}` +
   `${eLocation ? `, con presenza diretta a ${eLocation}` : ''}. Per i frontalieri italiani candidarsi a una delle ${jobCount} posizioni aperte significa lavorare con il Permesso G: residenza in uno Stato UE/AELS, rientro al domicilio almeno una volta a settimana e contratto con un datore di lavoro svizzero. La distanza dal confine non conta per il permesso. Le tipologie contrattuali tipiche di ${eCompany} sono ${eContract}, e la mansione di riferimento per il sondaggio retributivo è quella di ${eRole}.</p>` +
   `<p>Tre elementi pesano più della cifra in busta paga quando si valuta un’offerta di ${eCompany}: la <strong>banda salariale del settore ${eSector}</strong> ${esc(cantonPlacePhrase(displayCanton, 'it'))} (${juniorBand} per ruoli junior, ${midBand} per ruoli intermedi, ${seniorBand} per ruoli senior, 13ª inclusa); l’<strong>imposta alla fonte cantonale</strong> e i contributi sociali svizzeri (vedi la <a href="${fiscalGuide}">guida frontaliere</a>); la <strong>distanza fra residenza e sede</strong>${eLocation ? `, in particolare se ${eLocation} comporta tragitti diversi dai valichi standard di Brogeda o Stabio` : ''}. Confronta sempre il netto svizzero con il netto italiano equivalente prima di accettare.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>Stipendio medio nel settore di ${eCompany}: scenario CHF→EUR</h2>` +
   `<p>Per quantificare il vantaggio reale di un’assunzione presso ${eCompany} usiamo come riferimento il ruolo di ${eRole} a inizio banda intermedia (${grossMid.toLocaleString('it-CH')} CHF lordi mensili). Su 13 mensilità fanno ${grossYearLabel} lordi annui. Sottraendo imposta alla fonte (~10 % ${esc(cantonPlacePhrase(displayCanton, 'it'))} per single senza figli a carico) e contributi sociali svizzeri (AVS/AI/IPG, AD, LPP) si arriva a circa ${netYearChfLabel} netti annui. Convertendo a un cambio CHF/EUR di ${fxRateLabel} (snapshot ECB locale aggiornato al ${fxDateLabel}) si ottengono ${netYearEurLabel} di potere d’acquisto in Italia.</p>` +
   `<p>Prima di confrontare questa cifra con uno stipendio italiano, togli i costi del frontaliere: tragitto, eventuale parcheggio e, se scegli la LAMal, il premio della cassa malati. Un nuovo frontaliere dichiara lo stipendio anche in Italia, quindi può restare meno. Per simulare il tuo caso esatto con età, situazione familiare e città di residenza usa il <a href="${calc}">calcolatore stipendio</a>; per scoprire altri datori di lavoro nel settore ${eSector} consulta il <a href="${sectorHub}">job board ${eCanton}</a>.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>Come candidarsi e domande frequenti</h2>` +
   `<p><strong>Metodologia.</strong> Le ${jobCount} posizioni aperte di ${eCompany} che vedi in questa pagina vengono aggregate dal nostro crawler ogni 24 ore dalle pagine "Lavora con noi" ufficiali e dai principali ATS svizzeri (Greenhouse, Workday, SmartRecruiters, jobs.ch, jobup.ch). Quando clicchi su un annuncio vieni rediretto/a alla scheda originale dell’azienda: candidati sempre sul sito ufficiale, mai su intermediari non verificati. Se un annuncio risulta non più disponibile, la cache potrebbe avere fino a 24 ore di ritardo rispetto al feed sorgente.</p>` +
   `<dl class="s-i7j-Ox">` +
   `<dt class="s-mRmzDD">${eCompany} accetta candidature spontanee?</dt>` +
   `<dd class="s-afNmi4">La maggior parte dei datori di lavoro svizzeri delle dimensioni di ${eCompany} mantiene un portale candidature aperto tutto l’anno. Anche se non vedi una posizione aperta corrispondente al tuo profilo, invia CV + lettera di motivazione tramite la sezione carriere ufficiale: gli HR svizzeri archiviano le candidature spontanee per 6–12 mesi e le riattivano quando si apre un ruolo affine.</dd>` +
   `<dt class="s-mRmzDD">Che benefit offre tipicamente ${eCompany} oltre allo stipendio?</dt>` +
   `<dd class="s-afNmi4">I datori di lavoro nel settore ${eSector} ${esc(cantonPlacePhrase(displayCanton, 'it'))} non hanno benefit uguali per tutti: conta il contratto. Chiedi se è prevista la 13ª mensilità (la legge non la impone), quanto paga l’azienda per la cassa pensioni e quanti giorni di telelavoro sono ammessi. Per legge le vacanze sono almeno 4 settimane. Per le imposte dei frontalieri il telelavoro dall’Italia non deve superare il 25 % del tempo.</dd>` +
   `<dt class="s-mRmzDD">Quanto dura il processo di selezione?</dt>` +
   `<dd class="s-afNmi4">Per posizioni di livello operativo o intermedio in aziende come ${eCompany}, il processo standard è: screening CV (1–2 settimane), colloquio HR telefonico o video (30–45 minuti), uno o due colloqui tecnici/manageriali, eventuale assessment o case study, offerta. Tempo totale tipico: 4–8 settimane dalla candidatura alla firma. Il Permesso G viene richiesto dal datore dopo la firma e impiega altre 2–6 settimane.</dd>` +
   `</dl>` +
   `</section>`
  );
 } else if (locale === 'en') {
  blocks.push(
   `<section class="s-7uP4UM"><h2>Working at ${eCompany} as a cross-border worker</h2>` +
   `<p>${eCompany} hires in the ${eSector} sector across the Canton of ${eCanton}` +
   `${eLocation ? `, with a direct presence in ${eLocation}` : ''}. For Italian cross-border workers, applying to one of the ${jobCount} open roles means working with a G permit: residence in an EU/EFTA state, a return home at least once a week and a contract with a Swiss employer. Distance from the border does not matter for the permit. ${eCompany}’s typical contract types are ${eContract}, and the reference role for the salary survey on this page is ${eRole}.</p>` +
   `<p>Three things matter more than the headline gross when evaluating an ${eCompany} offer: the <strong>sector salary band for ${eSector}</strong> in ${eCanton} (${juniorBand} for junior roles, ${midBand} for mid roles, ${seniorBand} for senior roles, 13th included); <strong>cantonal withholding tax</strong> and Swiss social charges (see the <a href="${fiscalGuide}">cross-border worker guide</a>); and the <strong>commute distance</strong>${eLocation ? `, particularly if ${eLocation} sits off the standard Brogeda or Stabio crossings` : ''}. Always compare the Swiss net to the Italian net equivalent before accepting.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>Average sector salary at ${eCompany}: a CHF→EUR scenario</h2>` +
   `<p>To quantify the real upside of joining ${eCompany} we use a ${eRole} at the bottom of the mid band (${grossMid.toLocaleString('en-CH')} CHF gross monthly) as a reference. Across 13 monthly payments that is ${grossYearLabel} gross per year. After withholding tax (~10 % in ${eCanton} for a single filer with no dependants) and Swiss social charges (AHV/IV/EO, ALV, BVG/LPP), the figure lands at roughly ${netYearChfLabel} net per year. Converted at a CHF/EUR rate of ${fxRateLabel} (local ECB snapshot updated on ${fxDateLabel}), that’s ${netYearEurLabel} of Italian-side purchasing power.</p>` +
   `<p>Before you compare this figure with an Italian salary, subtract the costs of cross-border work: commuting, parking if needed and, if you choose LAMal, the health insurance premium. New cross-border workers also declare the salary in Italy, so less may be left. For a personalised simulation that accounts for age, family status and your home town use the <a href="${calc}">salary calculator</a>; to discover other employers in the ${eSector} sector see the <a href="${sectorHub}">${eCanton} job board</a>.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>How to apply &amp; FAQ</h2>` +
   `<p><strong>Methodology.</strong> The ${jobCount} ${eCompany} open positions on this page are aggregated by our crawler every 24 hours from the official "Careers" pages and the main Swiss ATS systems (Greenhouse, Workday, SmartRecruiters, jobs.ch, jobup.ch). Clicking a posting routes you to the original company listing: always apply on the official site, never via unverified intermediaries. Cached entries can lag the upstream feed by up to 24 hours.</p>` +
   `<dl class="s-i7j-Ox">` +
   `<dt class="s-mRmzDD">Does ${eCompany} accept speculative applications?</dt>` +
   `<dd class="s-afNmi4">Most Swiss employers the size of ${eCompany} run an always-on candidate portal. Even if no current opening matches your profile, send CV + cover letter through the official careers section: Swiss HR teams retain speculative applications for 6–12 months and reactivate them when an adjacent role opens.</dd>` +
   `<dt class="s-mRmzDD">What benefits does ${eCompany} typically offer beyond salary?</dt>` +
   `<dd class="s-afNmi4">Employers in the ${eSector} sector in ${eCanton} do not all offer the same benefits: it depends on the contract. Ask whether a 13th salary is included (the law does not require it), how much the company pays into the pension fund and how many days of telework are allowed. By law, holidays are at least 4 weeks. For cross-border workers’ taxes, telework from Italy must not exceed 25 % of working time.</dd>` +
   `<dt class="s-mRmzDD">How long does the hiring process take?</dt>` +
   `<dd class="s-afNmi4">For operational or mid-level roles at companies the size of ${eCompany}, the standard funnel is: CV screening (1–2 weeks), HR phone or video screen (30–45 minutes), one or two technical/managerial interviews, an optional assessment or case study, and an offer. Typical end-to-end: 4–8 weeks from application to signature. The G permit is then requested by the employer and takes another 2–6 weeks to issue.</dd>` +
   `</dl>` +
   `</section>`
  );
 } else if (locale === 'de') {
  blocks.push(
   `<section class="s-7uP4UM"><h2>Bei ${eCompany} als Grenzgänger arbeiten</h2>` +
   `<p>${eCompany} ist ein Arbeitgeber im Bereich ${eSector} im Kanton ${eCanton}` +
   `${eLocation ? `, mit Präsenz in ${eLocation}` : ''}. Für italienische Grenzgänger bedeutet eine Bewerbung auf eine der ${jobCount} offenen Stellen ein Arbeitsverhältnis mit G-Bewilligung: Wohnsitz in einem EU/EFTA-Staat, mindestens wöchentliche Rückkehr an den Wohnort und ein Vertrag mit einem Schweizer Arbeitgeber. Die Entfernung zur Grenze spielt für die Bewilligung keine Rolle. Die typischen Vertragsformen bei ${eCompany} sind ${eContract}, und als Referenzrolle für die Lohnübersicht dieser Seite verwenden wir ${eRole}.</p>` +
   `<p>Drei Faktoren wiegen schwerer als die Brutto-Schlagzeile, wenn Sie ein ${eCompany}-Angebot bewerten: die <strong>Lohnbandbreite im Sektor ${eSector}</strong> ${esc(cantonPlacePhrase(displayCanton, 'de'))} (${juniorBand} für Junior, ${midBand} für mittlere Stufen, ${seniorBand} für Senior, 13. inklusive); die <strong>kantonale Quellensteuer</strong> und schweizerische Sozialabzüge (siehe <a href="${fiscalGuide}">Grenzgänger-Leitfaden</a>); und die <strong>Pendeldistanz</strong>${eLocation ? `, insbesondere wenn ${eLocation} abseits der üblichen Grenzübergänge Brogeda oder Stabio liegt` : ''}. Vergleichen Sie immer das Schweizer Netto mit dem italienischen Netto-Äquivalent, bevor Sie zusagen.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>Durchschnittslohn im Sektor von ${eCompany}: CHF→EUR-Szenario</h2>` +
   `<p>Um den realen Vorteil eines Engagements bei ${eCompany} zu quantifizieren, verwenden wir als Referenz ${eRole} am unteren Ende der mittleren Bandbreite (${grossMid.toLocaleString('de-CH')} CHF brutto monatlich). Über 13 Monatsgehälter ergibt das ${grossYearLabel} brutto pro Jahr. Nach Quellensteuer (~10 % ${esc(cantonPlacePhrase(displayCanton, 'de'))} für Alleinstehende ohne unterhaltsberechtigte Kinder) und schweizerischen Sozialabzügen (AHV/IV/EO, ALV, BVG) bleiben rund ${netYearChfLabel} netto pro Jahr. Umgerechnet zu einem CHF/EUR-Kurs von ${fxRateLabel} (lokaler EZB-Snapshot, aktualisiert am ${fxDateLabel}) sind das ${netYearEurLabel} an italienischer Kaufkraft.</p>` +
   `<p>Bevor Sie diesen Betrag mit einem italienischen Lohn vergleichen, ziehen Sie die Kosten als Grenzgänger ab: Arbeitsweg, allenfalls Parkplatz und, wenn Sie sich nach KVG versichern, die Krankenkassenprämie. Neue Grenzgänger deklarieren den Lohn auch in Italien, es kann also weniger übrig bleiben. Für eine personalisierte Simulation mit Alter, Familienstand und Wohnort nutzen Sie den <a href="${calc}">Lohnrechner</a>; um andere Arbeitgeber im Sektor ${eSector} zu finden, besuchen Sie die <a href="${sectorHub}">${eCanton}-Stellenbörse</a>.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>Bewerbung &amp; häufige Fragen</h2>` +
   `<p><strong>Methodik.</strong> Die ${jobCount} offenen Stellen von ${eCompany} auf dieser Seite werden alle 24 Stunden von unserem Crawler aus den offiziellen Karriereseiten und den wichtigsten Schweizer ATS-Systemen (Greenhouse, Workday, SmartRecruiters, jobs.ch, jobup.ch) aggregiert. Ein Klick auf eine Anzeige leitet Sie zur Originalausschreibung der Firma weiter: bewerben Sie sich immer auf der offiziellen Seite, nie über nicht verifizierte Vermittler. Cache-Einträge können bis zu 24 Stunden gegenüber dem Quell-Feed nachhinken.</p>` +
   `<dl class="s-i7j-Ox">` +
   `<dt class="s-mRmzDD">Akzeptiert ${eCompany} Initiativbewerbungen?</dt>` +
   `<dd class="s-afNmi4">Die meisten Schweizer Arbeitgeber in der Grösse von ${eCompany} führen ein dauerhaft offenes Bewerbungsportal. Auch wenn keine aktuelle Stelle zu Ihrem Profil passt, senden Sie CV und Motivationsschreiben über den offiziellen Karrierebereich: Schweizer HR-Teams archivieren Initiativbewerbungen 6–12 Monate und reaktivieren sie, sobald eine passende Rolle geöffnet wird.</dd>` +
   `<dt class="s-mRmzDD">Welche Zusatzleistungen bietet ${eCompany} typischerweise?</dt>` +
   `<dd class="s-afNmi4">Arbeitgeber im Sektor ${eSector} ${esc(cantonPlacePhrase(displayCanton, 'de'))} bieten nicht alle dieselben Leistungen: Entscheidend ist der Vertrag. Fragen Sie, ob ein 13. Monatslohn vorgesehen ist (das Gesetz schreibt ihn nicht vor), wie viel die Firma in die Pensionskasse einzahlt und wie viele Homeoffice-Tage erlaubt sind. Gesetzlich sind mindestens 4 Wochen Ferien. Für die Steuern der Grenzgänger darf das Homeoffice in Italien 25 % der Arbeitszeit nicht überschreiten.</dd>` +
   `<dt class="s-mRmzDD">Wie lange dauert das Auswahlverfahren?</dt>` +
   `<dd class="s-afNmi4">Für operative oder mittlere Rollen bei Unternehmen wie ${eCompany} verläuft der Standardprozess wie folgt: CV-Screening (1–2 Wochen), HR-Telefon- oder Video-Screening (30–45 Minuten), ein bis zwei Fach- oder Führungsinterviews, optionales Assessment oder Case Study, Angebot. Typische Gesamtdauer: 4–8 Wochen von der Bewerbung bis zur Unterschrift. Die G-Bewilligung wird danach vom Arbeitgeber beantragt und dauert weitere 2–6 Wochen.</dd>` +
   `</dl>` +
   `</section>`
  );
 } else {
  // fr
  blocks.push(
   `<section class="s-7uP4UM"><h2>Travailler chez ${eCompany} comme frontalier</h2>` +
   `<p>${eCompany} recrute dans le secteur ${eSector} ${esc(cantonPlacePhrase(displayCanton, 'fr'))}` +
   `${eLocation ? `, avec une presence directe a ${eLocation}` : ''}. Pour les frontaliers italiens, postuler a l’un des ${jobCount} postes ouverts signifie travailler avec un permis G : domicile dans un État de l’UE ou de l’AELE, retour au domicile au moins une fois par semaine et contrat avec un employeur suisse. La distance de la frontière ne compte pas pour le permis. Les types de contrat typiques chez ${eCompany} sont ${eContract}, et le poste de reference pour la grille salariale de cette page est ${eRole}.</p>` +
   `<p>Trois elements pesent davantage que le brut affiche au moment d’evaluer une offre de ${eCompany} : la <strong>fourchette salariale du secteur ${eSector}</strong> ${esc(cantonPlacePhrase(displayCanton, 'fr'))} (${juniorBand} pour les postes juniors, ${midBand} pour les postes intermediaires, ${seniorBand} pour les postes seniors, 13e inclus) ; l’<strong>impôt à la source cantonal</strong> et les charges sociales suisses (voir le <a href="${fiscalGuide}">guide frontalier</a>) ; et la <strong>distance domicile-travail</strong>${eLocation ? `, en particulier si ${eLocation} ne se trouve pas sur les axes habituels de Brogeda ou Stabio` : ''}. Comparez toujours le net suisse avec l’equivalent net italien avant d’accepter.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>Salaire moyen dans le secteur de ${eCompany} : scenario CHF→EUR</h2>` +
   `<p>Pour quantifier le gain reel d’une embauche chez ${eCompany}, nous prenons comme reference ${eRole} en bas de la fourchette intermediaire (${grossMid.toLocaleString('fr-CH')} CHF brut mensuel). Sur 13 mois, cela donne ${grossYearLabel} brut par an. Apres impôt à la source (~10 % ${esc(cantonPlacePhrase(displayCanton, 'fr'))} pour un celibataire sans personne a charge) et charges sociales suisses (AVS/AI/APG, AC, LPP), il reste environ ${netYearChfLabel} net annuel. Converti a un taux CHF/EUR de ${fxRateLabel} (snapshot BCE local mis a jour le ${fxDateLabel}), cela represente ${netYearEurLabel} de pouvoir d’achat italien.</p>` +
   `<p>Avant de comparer ce montant avec un salaire italien, retranchez les coûts du travail frontalier : trajet, parking éventuel et, si vous choisissez la LAMal, la prime de la caisse maladie. Un nouveau frontalier déclare aussi le salaire en Italie, il peut donc rester moins. Pour une simulation personnalisee tenant compte de votre age, situation familiale et ville de residence, utilisez le <a href="${calc}">calculateur de salaire</a> ; pour decouvrir d’autres employeurs du secteur ${eSector}, consultez le <a href="${sectorHub}">job board ${eCanton}</a>.</p>` +
   `</section>`
  );
  blocks.push(
   `<section class="s-7uP4UM"><h2>Comment postuler &amp; FAQ</h2>` +
   `<p><strong>Methodologie.</strong> Les ${jobCount} postes ouverts de ${eCompany} affiches sur cette page sont agreges par notre crawler toutes les 24 heures depuis les pages « Carrieres » officielles et les principaux ATS suisses (Greenhouse, Workday, SmartRecruiters, jobs.ch, jobup.ch). Un clic sur une annonce vous redirige vers la fiche d’origine de l’entreprise : postulez toujours sur le site officiel, jamais via des intermediaires non verifies. Le cache peut accuser jusqu’à 24 heures de retard sur le flux source.</p>` +
   `<dl class="s-i7j-Ox">` +
   `<dt class="s-mRmzDD">${eCompany} accepte-t-elle les candidatures spontanees ?</dt>` +
   `<dd class="s-afNmi4">La plupart des employeurs suisses de la taille de ${eCompany} maintiennent un portail candidatures ouvert toute l’annee. Même en l’absence de poste ouvert correspondant, envoyez votre CV et une lettre de motivation via la section carrieres officielle : les RH suisses conservent les candidatures spontanees 6 a 12 mois et les reactivent dès qu’un poste similaire s’ouvre.</dd>` +
   `<dt class="s-mRmzDD">Quels avantages ${eCompany} offre-t-elle au-dela du salaire ?</dt>` +
   `<dd class="s-afNmi4">Les employeurs du secteur ${eSector} ${esc(cantonPlacePhrase(displayCanton, 'fr'))} n’offrent pas tous les mêmes avantages : tout dépend du contrat. Demandez si un 13e salaire est prévu (la loi ne l’impose pas), combien l’entreprise verse à la caisse de pension et combien de jours de télétravail sont admis. La loi garantit au moins 4 semaines de vacances. Pour l’impôt des frontaliers, le télétravail depuis l’Italie ne doit pas dépasser 25 % du temps de travail.</dd>` +
   `<dt class="s-mRmzDD">Combien de temps dure le processus de selection ?</dt>` +
   `<dd class="s-afNmi4">Pour des rôles operationnels ou intermediaires chez des entreprises de la taille de ${eCompany}, le processus standard est : tri de CV (1 a 2 semaines), entretien RH telephonique ou video (30 a 45 minutes), un ou deux entretiens techniques ou managers, eventuel assessment ou cas pratique, offre. Duree typique de bout en bout : 4 a 8 semaines entre la candidature et la signature. Le permis G est ensuite demande par l’employeur et prend 2 a 6 semaines supplementaires.</dd>` +
   `</dl>` +
   `</section>`
  );
 }

 return blocks.map(collapsibleCompanySection).join('\n');
}
