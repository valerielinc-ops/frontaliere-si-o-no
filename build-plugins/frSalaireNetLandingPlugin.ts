/**
 * FR landing — "Calcul salaire net frontalier en Suisse 2026".
 *
 * Targets the French Semrush keyword `calcul salaire net suisse frontalier`
 * (CH database, 880 searches/month). Our `/fr/` homepage ranks position 48
 * for this query because we don't have a dedicated topical landing — only
 * the multilingual home + the generic `/fr/calculer-salaire/` calculator UI.
 *
 * This plugin emits a single static HTML page at:
 *
 *   /fr/calculer-salaire/calcul-salaire-net-frontalier-suisse/
 *
 * The page is self-contained: it does not register a new SPA route (router.ts
 * is intentionally untouched here), so it relies on Vite's GitHub Pages
 * fallback (`public/404.html` → `index.html`) for client-side hydration. The
 * static HTML wins for SEO / first paint; the SPA may replace it on hydrate
 * with the generic `/fr/calculer-salaire/` calculator view, which is the
 * desired behaviour (every CTA on the page leads there anyway).
 *
 * Layout — template B mobile-first per CLAUDE.md regola #17. The page is a
 * CALCULATOR FUNNEL landing (not per-mestiere): the meaty above-the-fold
 * content is the 3 stat tiles + primary CTA to the calculator + curated
 * "exemples chiffrés" cards + "cantons frontaliers" grid. The long prose
 * (cotisations breakdown, scenarios table, FAQ) lives BELOW the "Pour aller
 * plus loin" divider so it never pushes the calculator CTA below the
 * mobile 414 px fold.
 *
 * Body order (template B, mobile-first):
 *   1. breadcrumb
 *   2. header (eyebrow · H1 · dense lede ≤120 chars)
 *   3. 3 stat tiles (FR frontaliers count · median salary · saving vs FR)
 *   4. primary CTA → /fr/calculer-salaire/ (the calculator app)
 *   5. "Exemples chiffrés" — 3 curated mini-profile cards
 *   6. "Cantons frontaliers les plus convoités" — 4 canton cards
 *   7. ─── "Pour aller plus loin" divider ───
 *   8. long-form sections (cotisations breakdown, scenarios, FAQ, related)
 *
 * Hreflang points at the closest existing sibling page in each locale:
 *   it     → /calcola-stipendio/
 *   en     → /en/calculate-salary/
 *   de     → /de/gehalt-berechnen/
 *   fr     → self (canonical)
 *   x-default → IT canonical (matches the rest of the site).
 *
 * JSON-LD: BreadcrumbList + FAQPage + Article + WebApplication (the
 * calculator referenced by the primary CTA).
 *
 * Sitemap: writes `dist/sitemap-fr-salaire-net.xml` and patches the
 * `sitemap.xml` index. `sitemapAliasPlugin` auto-discovers the file.
 *
 * Gate: SKIP_FR_SALAIRE_NET=1 fast-exits the plugin for local builds. CI
 * (`npm run build:ci`) always exercises it — exit 0 required.
 *
 * Every net figure comes from the calculator engine (`netScenario`). The engine
 * models a salary earned in Ticino by a resident of Italy: the page says so and
 * gives the rules for French residents in words, without figures of its own.
 * Stat tiles carry their source next to the value.
 */

import { DEFAULT_EXCHANGE_RATE, DEFAULT_INPUTS } from '../constants';
import { calculateSimulation, getTicinoTaxRate } from '../services/calculationService';
import { ticinoSourceTaxableIncomeCHF } from '../services/withholdingTariffTi';
import { defaultTicinoCalculatorTaxYear } from '../services/ticinoTariffYear';
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords, DRIVEBY_AD_SNIPPET } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { adSlotHtml, endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { renderAuthoritativeSourcesHtml } from './shared/authoritativeSources';
import { FX_HREF } from './shared/comparatorHref';
import { WriteCollector } from './batchWrite';
import { imageObjectLd } from '../services/seo/imageObjectLd';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { guardArticleJsonLdDescription } from './shared/safeTruncate';
import {
  H1_STYLE,
  LEDE_STYLE,
  BODY_STYLE,
  H2_STYLE,
  H3_STYLE,
  LINK_ACCENT_STYLE,
  HERO_EYEBROW_STYLE,
  SMALL_HEADING_STYLE,
  renderStatGrid,
} from './shared/seoContentTokens';

// ── Constants ────────────────────────────────────────────────────

const FX_TEXT = DEFAULT_EXCHANGE_RATE.toFixed(2).replace('.', ',');

const TARIFF_YEAR = defaultTicinoCalculatorTaxYear();

const fmtChf = (n: number): string => Math.round(n).toLocaleString('fr-CH', { maximumFractionDigits: 0 });
const fmtPct = (n: number): string => `${(n * 100).toFixed(1).replace('.', ',')} %`;

/**
 * Salaire au Tessin, résident en Italie, célibataire sans enfants, 30 ans,
 * commune à moins de 20 km, 12 mensualités : les mêmes entrées que le simulateur.
 */
export function netScenario(grossMonthly: number) {
  const annual = grossMonthly * 12;
  const run = (frontierWorkerType: 'NEW' | 'OLD') => calculateSimulation({
    ...DEFAULT_INPUTS,
    annualIncomeCHF: annual,
    monthsBasis: 12,
    frontierWorkerType,
    distanceZone: 'WITHIN_20KM',
    maritalStatus: 'SINGLE',
    children: 0,
    familyMembers: 1,
    ticinoWithholdingTaxYear: TARIFF_YEAR,
    expensesIT: [],
    expensesCH: [],
  }).itResident;
  const newWorker = run('NEW');
  const payslipNet = Math.round(newWorker.swissNetIncomeMonthlyCHF ?? newWorker.netIncomeMonthly);
  const sourceTaxRate = getTicinoTaxRate(
    ticinoSourceTaxableIncomeCHF(annual, 0), 'SINGLE', 0, false, true, TARIFF_YEAR, false,
  ).rate;
  return {
    gross: grossMonthly,
    payslipNet,
    netAfterIrpef: Math.round(newWorker.netIncomeMonthly),
    oldWorkerNet: Math.round(run('OLD').netIncomeMonthly),
    payslipDeductionRate: 1 - payslipNet / grossMonthly,
    sourceTaxRate,
  };
}

const SCENARIOS = [4_500, 6_000, 8_000, 10_000].map(netScenario);
const [LOW, MID, HIGH, TOP] = SCENARIOS;
const DEDUCTION_RANGE = `${fmtPct(Math.min(...SCENARIOS.map((x) => x.payslipDeductionRate)))} à ${fmtPct(Math.max(...SCENARIOS.map((x) => x.payslipDeductionRate)))}`;

const IMPOTS_URL = 'https://www.impots.gouv.fr/international-particulier/salaries-en-suisse';
const OFS_FRONTALIERS_URL = 'https://www.bfs.admin.ch/bfs/fr/home/statistiques/travail-remuneration/activite-professionnelle-temps-travail/population-active/frontaliers.html';

const URL_PATH = '/fr/calculer-salaire/calcul-salaire-net-frontalier-suisse/';
const CALCULATOR_PATH = '/fr/calculer-salaire/';
const LOCALE = 'fr' as const;
const OG_LOCALE = 'fr_CH';
const TITLE = `Calcul salaire net frontalier Suisse ${TARIFF_YEAR} | Frontaliere Ticino`;
const META_DESCRIPTION =
  `Salaire net d'un frontalier en Suisse avec les barèmes ${TARIFF_YEAR} : cotisations, impôt à la source, exemples au Tessin et règles pour Genève, Vaud et les autres cantons.`;
const H1 = `Calcul salaire net frontalier en Suisse ${TARIFF_YEAR}`;

// Dense lede — ≤120 chars per CLAUDE.md regola #16. The full numeric story
// moves into the stat tiles below.
export const DENSE_LEDE =
  'Cotisations, impôt à la source, exemples chiffrés : ce qui change selon le canton et le pays de résidence.';

// Stat tiles. Sources:
//  - OFS, statistique des frontaliers, 3e trimestre 2026 : 241 012 frontaliers
//    étrangers résidant en France (414 488 au total).
//  - OFS, enquête suisse sur la structure des salaires 2024 : médiane suisse
//    CHF 7 024 brut par mois, plein temps, secteurs privé et public.
//  - Accord franco-suisse du 11 avril 1983 : huit cantons (BE, SO, BS, BL, VD,
//    VS, NE, JU) dont les frontaliers sont imposés en France.
const STAT_FRONTALIERS = '~241 000';
const STAT_FRONTALIERS_LABEL = 'Frontaliers FR';
const STAT_MEDIAN = 'CHF 7 024';
const STAT_MEDIAN_LABEL = 'Salaire médian brut';
const STAT_FRENCH_TAX = '8';
const STAT_FRENCH_TAX_LABEL = 'Cantons imposés en France';

// Hreflang siblings — closest existing canonical per locale.
const HREFLANG_SIBLINGS: ReadonlyArray<{ hreflang: string; href: string }> = [
  { hreflang: 'fr', href: `${BASE_URL}${URL_PATH}` },
  { hreflang: 'it', href: `${BASE_URL}/calcola-stipendio/` },
  { hreflang: 'en', href: `${BASE_URL}/en/calculate-salary/` },
  { hreflang: 'de', href: `${BASE_URL}/de/gehalt-berechnen/` },
  { hreflang: 'x-default', href: `${BASE_URL}/calcola-stipendio/` },
];

// ── Helpers ──────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Content blocks ───────────────────────────────────────────────

interface FaqItem {
  readonly question: string;
  readonly answer: string;
}

export const FAQS: ReadonlyArray<FaqItem> = [
  {
    question: 'Combien gagne un frontalier en Suisse en moyenne ?',
    answer:
      `Selon l\'Office fédéral de la statistique, le salaire médian en Suisse est de 7 024 CHF brut par mois pour un plein temps (2024, secteurs privé et public) ; ce n\'est pas un chiffre propre aux frontaliers. Au Tessin, avec ${fmtChf(MID.gross)} CHF brut par mois, un célibataire résidant en Italie et nouveau frontalier touche environ ${fmtChf(MID.payslipNet)} CHF nets sur la fiche de paie, puis environ ${fmtChf(MID.netAfterIrpef)} CHF une fois l\'IRPEF italienne payée (estimation du simulateur).`,
  },
  {
    question: 'Quelles sont les déductions sur le salaire suisse ?',
    answer:
      `Sur la fiche de paie : AVS/AI/APG (5,3 %), assurance chômage (1,1 % jusqu\'à 148 200 CHF par an), prévoyance professionnelle LPP (la part salariée dépend de l\'âge et de la caisse), assurance accident non professionnel et, dans les cantons où il est prélevé, l\'impôt à la source. Au Tessin, pour un célibataire nouveau frontalier, le total va d\'environ ${DEDUCTION_RANGE} entre ${fmtChf(LOW.gross)} et ${fmtChf(TOP.gross)} CHF brut par mois. L\'assurance maladie n\'est pas retenue sur le salaire : elle se paie à part.`,
  },
  {
    question: 'Le frontalier paie-t-il des impôts en France ou en Italie sur le salaire suisse ?',
    answer:
      'Cela dépend du pays de résidence et du canton. Résident en France : dans les cantons de Berne, Soleure, Bâle-Ville, Bâle-Campagne, Vaud, Valais, Neuchâtel et Jura, un frontalier qui rentre en règle générale chaque jour est imposé en France (accord de 1983, attestation 2041-AS) ; à Genève et dans les autres cantons, l\'impôt est prélevé à la source en Suisse et le salaire se déclare aussi en France, avec un crédit d\'impôt. Résident en Italie et travaillant au Tessin, dans les Grisons ou en Valais : l\'accord de 2020, appliqué depuis 2024, distingue les anciens frontaliers (en poste comme frontaliers entre le 31 décembre 2018 et le 17 juillet 2023 et habitant alors une commune frontalière), imposés uniquement en Suisse, et les nouveaux, imposés à la source à 80 % en Suisse puis en Italie avec un crédit d\'impôt.',
  },
  {
    question: 'Comment convertir CHF en EUR sur la fiche de paie ?',
    answer:
      `La fiche de paie suisse est libellée en CHF. La conversion en euros dépend du taux appliqué par votre banque le jour du change. Au taux de marché retenu par le site (relevé par TwelveData, 1 CHF ≈ ${FX_TEXT} EUR), un salaire net de 5 200 CHF représente environ ${Math.round((5200 * DEFAULT_EXCHANGE_RATE) / 10) * 10} EUR. Notre comparateur de change CHF/EUR présente le taux du jour et les services Wise/Revolut.`,
  },
];

const BREAKDOWN_ROWS: ReadonlyArray<{ label: string; rate: string; note: string }> = [
  { label: 'AVS / AI / APG (vieillesse + invalidité + perte de gain)', rate: '5,3 %', note: 'Sans plafond' },
  { label: 'Assurance chômage (AC)', rate: '1,1 %', note: 'Jusqu\'à 148 200 CHF/an' },
  { label: 'Prévoyance professionnelle (LPP / 2e pilier)', rate: '3,5 % à 9 %', note: 'Part salariée au minimum légal, sur le salaire coordonné, selon l\'âge ; la caisse peut prévoir davantage' },
  { label: 'Assurance accident non professionnel (LAA)', rate: '~1 %', note: 'Variable selon l\'assureur' },
  { label: 'Impôt à la source (Tessin, nouveau frontalier célibataire)', rate: `${fmtPct(LOW.sourceTaxRate)} à ${fmtPct(TOP.sourceTaxRate)}`, note: `Barème progressif ${TARIFF_YEAR}, de ${fmtChf(LOW.gross)} à ${fmtChf(TOP.gross)} CHF brut par mois` },
];

// Above-the-fold "exemples chiffrés" : trois bruts de la table, net du moteur.
const PROFILE_EXAMPLES = [LOW, MID, HIGH].map((x) => ({
  gross: `${fmtChf(x.gross)} CHF brut par mois`,
  payslipNet: `≈ ${fmtChf(x.payslipNet)} CHF sur la fiche de paie`,
  netAfterIrpef: `≈ ${fmtChf(x.netAfterIrpef)} CHF après l'IRPEF italienne`,
}));

// Ce qui change selon le canton de travail, pour un résident en France (et le
// Tessin, où les chiffres de la page s'appliquent à un résident en Italie).
interface CantonCard {
  readonly name: string;
  readonly rule: string;
}

export const TOP_CANTONS: ReadonlyArray<CantonCard> = [
  { name: 'Genève', rule: 'Impôt à la source en Suisse, crédit d\'impôt en France' },
  { name: 'Vaud', rule: 'Frontalier résidant en France : imposé en France' },
  { name: 'Jura', rule: 'Frontalier résidant en France : imposé en France' },
  { name: 'Tessin', rule: 'Impôt à la source en Suisse ; résidents d\'Italie : voir ci-dessous' },
];

const INTERNAL_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/fr/calculer-salaire/', label: 'Calculateur salaire net frontalier (simulation complète)' },
  { href: FX_HREF.fr, label: 'Comparateur change CHF / EUR (meilleurs taux)' },
  { href: '/fr/guide-frontalier/guide-complet-calcul-salaire-frontalier-2026/', label: 'Guide complet: salaire frontalier 2026' },
  { href: '/fr/comparaisons-frontaliers/', label: 'Tous les comparateurs frontaliers (banques, assurance, mobile)' },
];

// ── Template B above-the-fold renderers ──────────────────────────

function renderProfileExamples(): string {
  const cards = PROFILE_EXAMPLES.map(
    (p) => `<div class="s-card" style="display:flex;flex-direction:column;gap:4px">
      <div class="s-YR-bwN">${esc(p.gross)}</div>
      <div class="s-Z7vpPG">${esc(p.payslipNet)}</div>
      <div class="s-jOqm8t">${esc(p.netAfterIrpef)}</div>
    </div>`,
  ).join('');
  return `<section class="s-KZc0LQ">
    <h2 style="${H2_STYLE}">Exemples chiffrés</h2>
    <p style="${BODY_STYLE};max-width:780px">
      Salaire au Tessin, résident en Italie, nouveau frontalier, célibataire sans enfants, 30 ans,
      moins de 20 km, 12 mensualités, tarif ${TARIFF_YEAR}. Estimations du simulateur : elles ne
      valent pas pour un résident en France.
    </p>
    <div class="s-J2fKgL">${cards}</div>
  </section>`;
}

function renderCantonsGrid(): string {
  const cells = TOP_CANTONS.map(
    (c) => `<div class="s-cpad s-cbody" style="display:flex;align-items:center;gap:10px">
      <div class="s-KGNylX">
        <div class="s-AT4KWZ">${esc(c.name)}</div>
        <div class="s--JqMke">${esc(c.rule)}</div>
      </div>
    </div>`,
  ).join('');
  return `<section class="s-KZc0LQ">
    <h2 style="${H2_STYLE}">Cantons frontaliers les plus convoités</h2>
    <p style="${BODY_STYLE};max-width:780px">
      Pour un résident en France, l'imposition dépend du canton. La règle des huit cantons suppose
      un retour en règle générale quotidien (au plus 45 nuitées en Suisse par an à plein temps) et
      l'attestation 2041-AS remise à l'employeur
      (<a href="${IMPOTS_URL}" style="${LINK_ACCENT_STYLE}" rel="noopener">impots.gouv.fr, salariés en Suisse</a>).
    </p>
    <div class="s-yG5zT8">${cells}</div>
  </section>`;
}

function renderApprofondisciDivider(label: string): string {
  return `<div class="s-7V0OIo" role="separator" aria-label="${esc(label)}">
    <span class="s-EIg6N7" aria-hidden="true"></span>
    <span style="${SMALL_HEADING_STYLE};margin:0">${esc(label)}</span>
    <span class="s-EIg6N7" aria-hidden="true"></span>
  </div>`;
}

// ── Long-form (below-the-fold) renderers ─────────────────────────

function renderBreakdownTable(): string {
  const rows = BREAKDOWN_ROWS.map(
    (r) => `
      <tr class="s-_yM8Lx">
        <td class="s-aVTCCh">${esc(r.label)}</td>
        <td class="s-uqJP2T">${esc(r.rate)}</td>
        <td class="s-6olq44">${esc(r.note)}</td>
      </tr>`,
  ).join('');
  return `
    <div class="s-card" style="overflow-x:auto;padding:0;border-radius:14px">
      <table class="s-grO3Cl">
        <thead>
          <tr class="s-_esAK2">
            <th class="s-QTDcUd">Cotisation</th>
            <th class="s-QTDcUd">Taux</th>
            <th class="s-QTDcUd">Remarques</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderScenariosTable(): string {
  const rows = SCENARIOS.map(
    (s) => `
      <tr class="s-_yM8Lx">
        <td class="s-9Z4OtE">${fmtChf(s.gross)} CHF</td>
        <td class="s-fLU9Xz">${fmtChf(s.payslipNet)} CHF</td>
        <td class="s-fLU9Xz">${fmtChf(s.netAfterIrpef)} CHF</td>
        <td class="s-BsBNiT">${esc(fmtPct(s.payslipDeductionRate))}</td>
      </tr>`,
  ).join('');
  return `
    <div class="s-card" style="overflow-x:auto;padding:0;border-radius:14px">
      <table class="s-w50MTU">
        <caption class="s-li0wom">
          Estimations pour un célibataire sans enfants travaillant au Tessin et résidant en Italie (nouveau frontalier, ${TARIFF_YEAR}).
        </caption>
        <thead>
          <tr class="s-_esAK2">
            <th class="s-QTDcUd">Salaire brut mensuel</th>
            <th class="s-QTDcUd">Net sur la fiche de paie</th>
            <th class="s-QTDcUd">Net après IRPEF italienne</th>
            <th class="s-QTDcUd">Retenues sur la fiche</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderFaqBlock(): string {
  return FAQS.map(
    (f) => `
      <details class="s-card" style="margin:0 0 10px;border-radius:12px">
        <summary class="s-ZAbW3N">${esc(f.question)}</summary>
        <p class="s-XXXebZ">${esc(f.answer)}</p>
      </details>`,
  ).join('');
}

function renderInternalLinks(): string {
  const items = INTERNAL_LINKS.map(
    (l) =>
      `<li class="s-Pkexk_"><a href="${esc(l.href)}" style="${LINK_ACCENT_STYLE}">${esc(l.label)}</a></li>`,
  ).join('');
  return `<ul class="s-BNZI5h">${items}</ul>`;
}

// ── Page assembly ────────────────────────────────────────────────

interface RenderOpts {
  readonly distDir?: string;
  readonly dateStamp: string;
}

interface RenderResult {
  readonly html: string;
  readonly wordCount: number;
}

function renderPage(opts: RenderOpts): RenderResult {
  const { distDir, dateStamp } = opts;
  const canonicalUrl = `${BASE_URL}${URL_PATH}`;
  const homeUrl = `${BASE_URL}/${LOCALE}/`;
  const calcUrl = `${BASE_URL}${CALCULATOR_PATH}`;

  const hreflangHtml = HREFLANG_SIBLINGS.map(
    (h) => `    <link rel="alternate" hreflang="${h.hreflang}" href="${h.href}">`,
  ).join('\n');

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Accueil', item: homeUrl },
      { '@type': 'ListItem', position: 2, name: 'Calculer le salaire', item: calcUrl },
      { '@type': 'ListItem', position: 3, name: H1, item: canonicalUrl },
    ],
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: LOCALE,
    mainEntity: FAQS.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    })),
  });

  const articleLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    headline: H1,
    description: guardArticleJsonLdDescription(META_DESCRIPTION),
    image: `${BASE_URL}/og-image.png`,
    inLanguage: LOCALE,
    url: canonicalUrl,
    author: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
    publisher: {
      '@type': 'Organization',
      '@id': `${BASE_URL}/#organization`,
      name: 'Frontaliere Ticino',
      url: `${BASE_URL}/`,
      logo: imageObjectLd({
        url: `${BASE_URL}/icons/icon-512x512.png`,
        width: 512,
        height: 512,
      }),
    },
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
  });

  // WebApplication LD — the calculator the primary CTA points at. Helps
  // Google understand that the page exposes an interactive tool, not just
  // an article.
  const webAppLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: 'Calculateur salaire net frontalier Suisse',
    url: calcUrl,
    applicationCategory: 'FinanceApplication',
    operatingSystem: 'Any',
    inLanguage: LOCALE,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'EUR',
    },
    provider: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
  });

  // Above-the-fold blocks (template B order).
  const statTilesHtml = renderStatGrid([
    { label: STAT_FRONTALIERS_LABEL, value: STAT_FRONTALIERS, tone: 'success' },
    { label: STAT_MEDIAN_LABEL, value: STAT_MEDIAN, tone: 'accent' },
    { label: STAT_FRENCH_TAX_LABEL, value: STAT_FRENCH_TAX, tone: 'warning' },
  ]);
  const statSourcesHtml = `<p class="s-4GMup_" style="${BODY_STYLE};font-size:13px">Sources : <a href="${OFS_FRONTALIERS_URL}" rel="noopener">OFS, frontaliers résidant en France (3e trimestre 2026)</a> ; OFS, salaire médian suisse 2024, plein temps, tous salariés ; <a href="${IMPOTS_URL}" rel="noopener">impots.gouv.fr</a>.</p>`;

  const primaryCtaHtml = `<div class="s-KZc0LQ"><a href="${esc(calcUrl)}" class="s-cta">Lancer la simulation gratuite →</a></div>`;

  const profileExamplesHtml = renderProfileExamples();
  const cantonsGridHtml = renderCantonsGrid();
  const dividerHtml = renderApprofondisciDivider('Pour aller plus loin');
  const frSalaireInlineAd = `<div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>`;

  const body = `
    <nav class="s-bcr">
      <a href="${esc(homeUrl)}" class="s-bcl">Accueil</a>
      <span> / </span>
      <a href="${esc(calcUrl)}" class="s-bcl">Calculer le salaire</a>
      <span> / </span>
      <span>Calcul salaire net frontalier Suisse ${TARIFF_YEAR}</span>
    </nav>
    <header class="s-YcUNX5">
      <p style="${HERO_EYEBROW_STYLE}">Calculateur · Frontalier suisse · ${TARIFF_YEAR} · Mis à jour ${esc(dateStamp)}</p>
      <h1 style="${H1_STYLE}">${esc(H1)}</h1>
      <p style="${LEDE_STYLE}">${esc(DENSE_LEDE)}</p>
    </header>
    ${statTilesHtml}
    ${primaryCtaHtml}
    ${statSourcesHtml}
    ${DRIVEBY_AD_SNIPPET}
    ${profileExamplesHtml}
    ${cantonsGridHtml}
    ${dividerHtml}
    ${frSalaireInlineAd}

    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">Comment est calculé le salaire net en Suisse</h2>
      <p style="${BODY_STYLE};max-width:780px">
        Le salaire net d'un frontalier au Tessin résulte du salaire brut moins les
        cotisations sociales obligatoires et l'impôt à la source. Le tableau ci-dessous
        détaille chacune des déductions appliquées chaque mois sur la fiche de paie suisse.
      </p>
      ${renderBreakdownTable()}
      <p style="${BODY_STYLE};max-width:780px;margin-top:14px">
        Sur la fiche de paie, les retenues d'un célibataire nouveau frontalier au Tessin vont d'environ
        <strong>${DEDUCTION_RANGE}</strong> du brut dans les quatre exemples ci-dessous. S'il réside en
        Italie, il faut ensuite compter l'IRPEF italienne ; l'assurance maladie se paie à part.
      </p>
    </section>

    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">Tableau de référence: brut vs net (4 scénarios)</h2>
      <p style="${BODY_STYLE};max-width:780px">
        Quatre salaires calculés avec le moteur du simulateur, avec les hypothèses indiquées sous
        « Exemples chiffrés ». Les montants sont mensuels ; la dernière colonne porte sur la seule
        fiche de paie suisse.
      </p>
      ${renderScenariosTable()}
      <h3 style="${H3_STYLE}">Adaptation à votre situation</h3>
      <p style="${BODY_STYLE};max-width:780px">
        Ces estimations sont indicatives. Pour un calcul personnalisé tenant compte de
        votre situation familiale, du nombre d'enfants, de votre statut d'ancien ou de nouveau
        frontalier et de la distance de votre commune en Italie, utilisez notre simulateur.
      </p>
      <p class="s-4GMup_">
        <a href="${esc(calcUrl)}" class="s-cta">Lancer la simulation complète</a>
      </p>
    </section>

    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">Questions fréquentes</h2>
      ${renderFaqBlock()}
    </section>

    ${renderAuthoritativeSourcesHtml('fr', undefined, { section: 's-KZc0LQ', headingStyle: H2_STYLE, list: 'my-2.5 ml-5 list-disc space-y-1.5 text-body' })}

    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">Liens utiles</h2>
      ${renderInternalLinks()}
    </section>`;

  const wordCount = countHtmlBodyWords(body);
  const indexable = wordCount >= MIN_INDEXABLE_WORDS;
  const indexableBody = indexable
    ? body
    : body.replace(DRIVEBY_AD_SNIPPET, '').replace(frSalaireInlineAd, '');
  const bodyHtml = `<main class="s-xzWvwM">${indexableBody}${endOfContentMultiplexHtml({ indexable, contentHtml: indexableBody })}</main>`;

  const html = buildSeoPageHtml({
    locale: LOCALE,
    title: TITLE,
    description: META_DESCRIPTION,
    canonicalUrl,
    robots: indexable ? 'index,follow' : 'noindex,follow',
    ogType: 'article',
    ogLocale: OG_LOCALE,
    hreflangHtml,
    jsonLdScripts: [breadcrumbLd, faqLd, articleLd, webAppLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'calculator', activeSubTab: 'calculator' },
  });

  return { html, wordCount };
}

// ── Sitemap ──────────────────────────────────────────────────────

function buildSitemapXml(dateStamp: string): string {
  const altLinks = HREFLANG_SIBLINGS.map(
    (h) => `    <xhtml:link rel="alternate" hreflang="${h.hreflang}" href="${h.href}" />`,
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
  <url>
    <loc>${BASE_URL}${URL_PATH}</loc>
${altLinks}
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>
</urlset>
`;
}

function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    let idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes('sitemap-fr-salaire-net.xml')) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/sitemap-fr-salaire-net.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-fr-salaire-net\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[fr-salaire-net] failed to patch sitemap index', err);
  }
}

// ── Plugin entry ─────────────────────────────────────────────────

export function frSalaireNetLandingPlugin(rootDir: string): Plugin {
  return {
    name: 'fr-salaire-net-landing',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_FR_SALAIRE_NET === '1') {
        console.log('\x1b[33m[fr-salaire-net]\x1b[0m Skipped (SKIP_FR_SALAIRE_NET=1)');
        return;
      }

      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      const dateStamp = new Date().toISOString().slice(0, 10);

      const collector = new WriteCollector({
        distDir,
        pluginName: 'frSalaireNetLandingPlugin',
      });
      const rendered = renderPage({ distDir, dateStamp });

      if (rendered.wordCount < MIN_INDEXABLE_WORDS) {
        console.warn(
          `\x1b[33m[fr-salaire-net]\x1b[0m Page below MIN_INDEXABLE_WORDS (${rendered.wordCount}) — emitted as noindex,follow`,
        );
      }

      const indexPath = np.join(distDir, URL_PATH, 'index.html');
      const flatPath = np.join(distDir, URL_PATH.replace(/\/+$/, '') + '.html');
      collector.add(indexPath, rendered.html);
      collector.add(flatPath, rendered.html);

      try {
        const xml = buildSitemapXml(dateStamp);
        fs.mkdirSync(distDir, { recursive: true });
        const sitemapPath = np.join(distDir, 'sitemap-fr-salaire-net.xml');
        fs.writeFileSync(sitemapPath, xml, 'utf-8');
      } catch (err) {
        console.warn('\x1b[33m[fr-salaire-net]\x1b[0m sitemap write failed:', err);
      }

      const t0 = Date.now();
      const written = await collector.flush();
      console.log(
        `\x1b[36m[fr-salaire-net]\x1b[0m Generated 1 page (${rendered.wordCount} words) — flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      // Always-run: patch sitemap.xml index (regenerated each build).
      if (fs.existsSync(np.join(distDir, 'sitemap-fr-salaire-net.xml'))) {
        try {
          patchSitemapIndex(distDir, dateStamp);
        } catch (err) {
          console.warn('\x1b[33m[fr-salaire-net]\x1b[0m sitemap-index patch failed:', err);
        }
      }
    },
  };
}

// Test-only export: keeps the static ad contract testable without running the
// full Vite closeBundle pipeline.
export { renderPage as __renderFrSalaireNetPageForTest };
