import React, { useEffect, useState } from 'react';
import { Briefcase, Building2, Loader2, MapPin, RefreshCw, Search, Wallet } from 'lucide-react';

import { Analytics } from '@/services/analytics';
import { useTranslation, type Locale } from '@/services/i18n';
import {
 fetchJobBoardStats,
 type JobBoardLeader,
 type JobBoardSalaryLeader,
 type CantonJobBoardStats,
} from '@/services/jobBoardStatsService';
import { buildPath, ensureJobSlugMapLoaded, pushRoute } from '@/services/router';
import { SalaryPercentileCard } from '@/components/community/SalaryPercentileCard';

const MIN_DECLARED_SALARY_SAMPLE = 30;
const COVERAGE_COPY = {
 it: ['Annunci attivi in Ticino', 'Stipendi dichiarati', 'Stipendi stimati', 'Campione ridotto', 'Ruoli con più annunci attivi', 'Località con più annunci attivi', 'Aziende con più annunci attivi'],
 en: ['Active listings in Ticino', 'Reported salaries', 'Estimated salaries', 'Small sample', 'Roles with the most active listings', 'Locations with the most active listings', 'Companies with the most active listings'],
 de: ['Aktive Stellenanzeigen im Tessin', 'Angegebene Löhne', 'Geschätzte Löhne', 'Kleine Stichprobe', 'Berufe mit den meisten aktiven Inseraten', 'Orte mit den meisten aktiven Inseraten', 'Unternehmen mit den meisten aktiven Inseraten'],
 fr: ['Offres actives au Tessin', 'Salaires déclarés', 'Salaires estimés', 'Échantillon réduit', 'Métiers avec le plus d’offres actives', 'Localités avec le plus d’offres actives', 'Entreprises avec le plus d’offres actives'],
} as const;

const COPY: Record<Locale, {
 title: string;
 intro: string;
 methodology: string;
 updated: string;
 refresh: string;
 allJobs: string;
 salaryCompare: string;
 jobsToday: string;
 overview: string;
 kpiTrackedLocations: string;
 salaryCompanies: string;
 salaryLocations: string;
 salaryTitles: string;
 empty: string;
 noteTitle: string;
 noteBody: string;
 disclaimerTitle: string;
 disclaimer: string;
}> = {
 it: {
 title: 'Osservatorio stipendi e lavori più richiesti in Ticino',
 intro: 'Offerte attive in Ticino, stipendi dichiarati negli annunci e stime del portale.',
 methodology: 'Fonte: portale lavoro Frontaliere Ticino. Le classifiche degli annunci si basano sulle offerte attive al momento dell’aggiornamento.',
 updated: 'Aggiornato',
 refresh: 'Aggiorna osservatorio',
 allJobs: 'Tutte le offerte in Ticino',
 salaryCompare: 'Confronta stipendi',
 jobsToday: 'Offerte di lavoro Ticino oggi',
 overview: 'Panoramica statistiche',
 kpiTrackedLocations: 'Località monitorate',
 salaryCompanies: 'Aziende con stipendio medio più alto',
 salaryLocations: 'Località con stipendio medio più alto',
 salaryTitles: 'Ruoli con stipendio medio più alto',
 empty: 'Osservatorio non disponibile in questo momento.',
 noteTitle: 'Come leggere questi dati',
 noteBody: 'Usa questa pagina per capire dove si muove il mercato: per entrare nel dettaglio apri le pagine azienda, le landing per località e il confronto stipendi.',
 disclaimerTitle: 'Nota sugli stipendi',
 disclaimer: 'I valori degli stipendi riportati in questa pagina sono stime indicative, ricavate tramite euristiche applicate ai dati presenti negli annunci di lavoro. Sono da considerare esclusivamente a scopo informativo e orientativo e non costituiscono un riferimento contrattuale ne retributivo.',
 },
 en: {
 title: 'Ticino salary and job demand observatory',
 intro: 'Active listings in Ticino, salaries reported in listings and estimates from the job board.',
 methodology: 'Updated daily from the Frontaliere Ticino board. The “most in-demand” roles below are based on observed listing volume and publishing activity.',
 updated: 'Updated',
 refresh: 'Refresh observatory',
 allJobs: 'All jobs in Ticino',
 salaryCompare: 'Compare salaries',
 jobsToday: 'Ticino jobs today',
 overview: 'Stats overview',
 kpiTrackedLocations: 'Tracked locations',
 salaryCompanies: 'Companies with the highest average salary',
 salaryLocations: 'Locations with the highest average salary',
 salaryTitles: 'Roles with the highest average salary',
 empty: 'Observatory not available right now.',
 noteTitle: 'How to read this page',
 noteBody: 'Use this view to spot where the market is moving. Then open company pages, city landings and the salary comparison page for deeper analysis.',
 disclaimerTitle: 'Salary disclaimer',
 disclaimer: 'The salary figures shown on this page are indicative estimates derived from heuristics applied to job listing data. They are provided for informational and guidance purposes only and do not constitute contractual or compensation references.',
 },
 de: {
 title: 'Observatorium fur Löhne und gefragte Jobs im Tessin',
 intro: 'Aktive Stellen im Tessin, in Inseraten angegebene Löhne und Schätzungen des Jobportals.',
 methodology: 'Tägliches Update aus dem Frontaliere-Ticino-Board. Die hier gezeigten gefragten Rollen basieren auf beobachtetem Inserate- und Veröffentlichungsvolumen.',
 updated: 'Aktualisiert',
 refresh: 'Observatorium aktualisieren',
 allJobs: 'Alle Jobs im Tessin',
 salaryCompare: 'Gehälter vergleichen',
 jobsToday: 'Jobs im Tessin heute',
 overview: 'Statistik-Übersicht',
 kpiTrackedLocations: 'Erfasste Orte',
 salaryCompanies: 'Unternehmen mit dem höchsten Durchschnittsgehalt',
 salaryLocations: 'Orte mit dem höchsten Durchschnittsgehalt',
 salaryTitles: 'Rollen mit dem höchsten Durchschnittsgehalt',
 empty: 'Observatorium derzeit nicht verfügbar.',
 noteTitle: 'So lesen Sie diese Daten',
 noteBody: 'Mit dieser Seite erkennen Sie Marktbewegungen. Wechseln Sie dann zu Unternehmensseiten, Orts-Landings und zum Gehaltsvergleich für mehr Tiefe.',
 disclaimerTitle: 'Hinweis zu den Gehältern',
 disclaimer: 'Die auf dieser Seite angezeigten Gehaltswerte sind indikative Schätzungen, die mithilfe von Heuristiken aus den Daten der Stellenanzeigen abgeleitet wurden. Sie dienen ausschliesslich zu Informations- und Orientierungszwecken und stellen keine vertragliche oder vergütungsrelevante Referenz dar.',
 },
 fr: {
 title: 'Observatoire des salaires et des emplois les plus demandes au Tessin',
 intro: 'Offres actives au Tessin, salaires déclarés dans les annonces et estimations du portail.',
 methodology: 'Mise a jour quotidienne a partir du job board Frontaliere Ticino. Les postes “les plus demandes” ci-dessous reposent sur le volume observe des annonces et des publications.',
 updated: 'Mis a jour',
 refresh: 'Rafraichir l observatoire',
 allJobs: 'Toutes les offres au Tessin',
 salaryCompare: 'Comparer les salaires',
 jobsToday:"Offres d'emploi au Tessin aujourd'hui",
 overview: 'Apercu des statistiques',
 kpiTrackedLocations: 'Lieux suivis',
 salaryCompanies: 'Entreprises avec le salaire moyen le plus eleve',
 salaryLocations: 'Lieux avec le salaire moyen le plus eleve',
 salaryTitles: 'Postes avec le salaire moyen le plus eleve',
 empty: 'Observatoire indisponible pour le moment.',
 noteTitle: 'Comment lire ces donnees',
 noteBody: 'Utilisez cette page pour voir ou bouge le marche. Ouvrez ensuite les pages entreprise, les landing locales et la page de comparaison des salaires.',
 disclaimerTitle: 'Avertissement sur les salaires',
 disclaimer: 'Les valeurs salariales affichees sur cette page sont des estimations indicatives, obtenues par des heuristiques appliquees aux donnees des offres d\u2019emploi. Elles sont fournies a titre informatif et indicatif uniquement et ne constituent pas une reference contractuelle ou salariale.',
 },
};

const FORMAT_LOCALE: Record<Locale, string> = {
 it: 'it-CH',
 en: 'en-CH',
 de: 'de-CH',
 fr: 'fr-CH',
};

function formatCurrency(value: number, locale: Locale): string {
 return new Intl.NumberFormat(FORMAT_LOCALE[locale], {
 style: 'currency',
 currency: 'CHF',
 maximumFractionDigits: 0,
 }).format(value || 0);
}

function formatDate(value: string, locale: Locale): string {
 const parsed = new Date(value);
 if (Number.isNaN(parsed.getTime())) return value;
 return parsed.toLocaleDateString(FORMAT_LOCALE[locale], {
 day: '2-digit',
 month: '2-digit',
 year: 'numeric',
 });
}

function localizeLeaderSlug(url: string, locale: Locale): string {
 const slug = url.split('/').pop() || '';
 const companyPrefix: Record<Locale, string> = { it: 'azienda', en: 'company', de: 'unternehmen', fr: 'entreprise' };
 const searchPrefix: Record<Locale, string> = { it: 'ricerca', en: 'search', de: 'suche', fr: 'recherche' };
 if (slug.startsWith('azienda-')) return `${companyPrefix[locale]}-${slug.slice('azienda-'.length)}`;
 if (slug.startsWith('ricerca-')) return `${searchPrefix[locale]}-${slug.slice('ricerca-'.length)}`;
 return slug;
}

function leaderHref(item: JobBoardLeader, locale: Locale): string {
 return buildPath({ activeTab: 'job-board', jobSlug: localizeLeaderSlug(item.url, locale) }, locale);
}

function navigateTo(route: Parameters<typeof buildPath>[0], locale?: Locale) {
 Analytics.trackSelectContent('jobs_salary_observatory_link', buildPath(route, locale));
 pushRoute(route);
 window.dispatchEvent(new PopStateEvent('popstate'));
}

function ActionLink(props: { label: string; route: Parameters<typeof buildPath>[0]; locale: Locale }) {
 return (
 <a
 href={buildPath(props.route, props.locale)}
 className="inline-flex items-center rounded-full border border-accent-border bg-accent-subtle px-3 py-1.5 text-xs font-bold text-accent no-underline hover:border-accent-border bg-accent-subtle text-accent hover:border-accent-border"
 onClick={(event) => {
 event.preventDefault();
 navigateTo(props.route, props.locale);
 }}
 >
 {props.label}
 </a>
 );
}

function Kpi(props: { label: string; value: string; accent: string }) {
 return (
 <div className={`rounded-2xl border p-4 ${props.accent}`}>
 <div className="text-xs font-bold uppercase tracking-wide text-muted">{props.label}</div>
 <div className="mt-2 text-2xl font-bold text-heading">{props.value}</div>
 </div>
 );
}

function LeaderBlock(props: {
 title: string;
 items: Array<JobBoardLeader | JobBoardSalaryLeader>;
 locale: Locale;
 valueRenderer: (item: JobBoardLeader | JobBoardSalaryLeader) => string;
 icon: React.ReactNode;
 empty: string;
}) {
 return (
 <div className="rounded-3xl border border-edge bg-surface p-5 shadow-sm border-edge">
 <h3 className="mb-4 flex items-center gap-2 text-sm font-bold text-body">
 {props.icon}
 {props.title}
 </h3>
 {props.items.length === 0 ? (
 <div className="rounded-2xl border border-dashed border-edge px-4 py-6 text-sm text-muted">
 {props.empty}
 </div>
 ) : (
 <div className="space-y-3">
 {props.items.map((item, index) => (
 <a
 key={`${item.key}-${item.url}`} href={leaderHref(item, props.locale)} className="flex items-center justify-between gap-3 rounded-2xl border border-edge px-3 py-2 no-underline transition-colors hover:border-accent" onClick={(event) => { event.preventDefault(); navigateTo({ activeTab: 'job-board', jobSlug: localizeLeaderSlug(item.url, props.locale) }, props.locale); }} > <div className="min-w-0"> <div className="text-xs font-bold font-display text-muted">#{index + 1}</div> <div className="line-clamp-2 text-sm font-semibold font-display text-heading">{item.name}</div> </div> <div className="shrink-0 text-right text-sm font-bold font-display text-accent"> {props.valueRenderer(item)} </div> </a> ))} </div> )} </div> ); } export const JobsSalaryObservatory: React.FC = () => { const { locale } = useTranslation(); const copy = COPY[locale] || COPY.it; const [data, setData] = useState<CantonJobBoardStats | null>(null); const [loading, setLoading] = useState(true); const [refreshing, setRefreshing] = useState(false); const [error, setError] = useState<string | null>(null); const load = async (forceRefresh = false) => { try { setError(null); if (forceRefresh) setRefreshing(true); else setLoading(true); const result = await fetchJobBoardStats(forceRefresh); setData(result?.byCanton?.TI ?? null); } catch (err: any) { setError(err?.message || copy.empty); } finally { setLoading(false); setRefreshing(false); } }; useEffect(() => { Analytics.trackPageView(buildPath({ activeTab: 'stats', statsSubTab: 'jobs-observatory' }, locale), copy.title); /* Leader links may point at real job slugs: buildPath resolves their canton + localized slug via the job slug map (by-construction canton-correct links). The map is no longer idle-loaded on every route (issue #3526), so this corpus-wide consumer loads the monolith on demand, on this route only. */ void ensureJobSlugMapLoaded().catch(() => { /* non-critical: links degrade to legacy TI base, clicks still bridge */ }); void load(false); }, [locale, copy.title]); if (loading) { return ( <div className="rounded-3xl border border-edge bg-surface p-6 shadow-sm flex items-center justify-center"> <Loader2 className="h-5 w-5 animate-spin text-accent" /> </div> ); } if (!data) { return ( <div className="rounded-3xl border border-edge bg-surface p-6 text-sm text-subtle shadow-sm"> {error || copy.empty} </div> ); } const coverageCopy = COVERAGE_COPY[locale] || COVERAGE_COPY.it; const reportedSalary = data.salary?.reportedSalaryData; const salaryLeaders = data.salary?.leaders; return ( <div className="space-y-6"> <div className="rounded-3xl border border-edge bg-surface p-6 shadow-sm"> <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between"> <div className="max-w-4xl"> <h2 className="flex items-center gap-2 text-lg font-bold font-display text-heading"> <Wallet className="h-5 w-5 text-accent" /> {copy.title} </h2> <p className="mt-3 text-sm leading-7 text-subtle">{copy.intro}</p> <p className="mt-3 text-sm leading-7 text-muted">{copy.methodology}</p> <div className="mt-5 flex flex-wrap gap-2"> <ActionLink label={copy.allJobs} route={{ activeTab: 'job-board', jobBoardCanton: 'TI' }} locale={locale} /> <ActionLink label={copy.jobsToday} route={{ activeTab: 'job-board', jobSlug: locale === 'it' ? 'offerte-di-lavoro-ticino-oggi' : locale === 'en' ? 'ticino-jobs-today' : locale === 'de' ? 'jobs-tessin-heute' : 'offres-emploi-tessin-aujourdhui' }} locale={locale} /> <ActionLink label={copy.salaryCompare} route={{ activeTab: 'stats', statsSubTab: 'salary-compare' }} locale={locale} /> <ActionLink label={copy.overview} route={{ activeTab: 'stats', statsSubTab: 'overview' }} locale={locale} /> </div> </div> <div className="rounded-2xl border border-edge bg-surface-alt p-4"> <div className="text-xs font-bold font-display uppercase tracking-[0.16em] text-muted">{copy.updated}</div> <div className="mt-2 text-sm font-semibold font-display text-strong">{formatDate(data.generatedAt, locale)}</div> <button type="button" onClick={() => void load(true)} disabled={refreshing} className="mt-4 inline-flex items-center gap-2 rounded-xl border border-edge px-3 py-2 text-xs font-bold font-display text-body hover:border-accent" > <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
 {copy.refresh}
 </button>
 </div>
 </div>
 </div>

 <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
 <Kpi label={coverageCopy[0]} value={String(data.totals.activeJobs)} accent="border-accent-border bg-accent-subtle" />
 <Kpi label={coverageCopy[1]} value={String(data.declaredCount)} accent="border-success-border bg-success-subtle" />
 <Kpi label={coverageCopy[2]} value={String(data.estimatedCount)} accent="border-accent-border bg-accent-subtle" />
 <Kpi label={copy.kpiTrackedLocations} value={String(data.totals.activeLocations)} accent="border-accent-border bg-accent-subtle" />
 </div>

 {data.declaredCount < MIN_DECLARED_SALARY_SAMPLE && <p className="text-sm text-muted">{coverageCopy[3]}</p>}
 <SalaryPercentileCard
  p10Salary={reportedSalary?.p10}
  p25Salary={reportedSalary?.p25}
  medianSalary={reportedSalary?.median}
  p75Salary={reportedSalary?.p75}
  p90Salary={reportedSalary?.p90}
  exactSalaryCount={reportedSalary?.exactSalaryCount}
  salaryRangeCount={reportedSalary?.salaryRangeCount}
  medianRangeMin={reportedSalary?.medianRangeMin}
  medianRangeMax={reportedSalary?.medianRangeMax}
  canton="TI"
  locale={locale}
 />

 <div className="rounded-3xl border border-edge bg-surface p-5 shadow-sm border-edge">
 <h3 className="mb-3 text-sm font-bold text-body">{copy.noteTitle}</h3>
 <p className="text-sm leading-7 text-subtle">{copy.noteBody}</p>
 </div>

 <div className="rounded-3xl border border-warning-border bg-warning-subtle p-5">
 <h3 className="mb-2 flex items-center gap-2 text-xs font-bold text-warning">
 <Wallet className="h-4 w-4" />
 {copy.disclaimerTitle}
 </h3>
 <p className="text-xs leading-7 text-warning">{copy.disclaimer}</p>
 </div>

 <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
 <LeaderBlock title={copy.salaryCompanies} items={salaryLeaders?.topSalaryCompanies || []} locale={locale} valueRenderer={(item) => formatCurrency(Number((item as JobBoardSalaryLeader).weightedSalary || (item as JobBoardSalaryLeader).avgMid || 0), locale)} icon={<Building2 size={16} className="text-accent" />} empty={copy.empty} />
 <LeaderBlock title={copy.salaryLocations} items={salaryLeaders?.topSalaryLocations || []} locale={locale} valueRenderer={(item) => formatCurrency(Number((item as JobBoardSalaryLeader).weightedSalary || (item as JobBoardSalaryLeader).avgMid || 0), locale)} icon={<MapPin size={16} className="text-success" />} empty={copy.empty} />
 <LeaderBlock title={copy.salaryTitles} items={salaryLeaders?.topSalaryTitles || []} locale={locale} valueRenderer={(item) => formatCurrency(Number((item as JobBoardSalaryLeader).weightedSalary || (item as JobBoardSalaryLeader).avgMid || 0), locale)} icon={<Wallet size={16} className="text-warning" />} empty={copy.empty} />
 </div>

 <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
 <LeaderBlock title={coverageCopy[4]} items={data.leaders.topTitlesActive} locale={locale} valueRenderer={(item) => String(item.count ?? 0)} icon={<Search size={16} className="text-accent" />} empty={copy.empty} />
 <LeaderBlock title={coverageCopy[5]} items={data.leaders.topLocationsActive} locale={locale} valueRenderer={(item) => String(item.count ?? 0)} icon={<MapPin size={16} className="text-accent" />} empty={copy.empty} />
 <LeaderBlock title={coverageCopy[6]} items={data.leaders.topCompaniesActive} locale={locale} valueRenderer={(item) => String(item.count ?? 0)} icon={<Briefcase size={16} className="text-accent" />} empty={copy.empty} />
 </div>
 </div>
 );
};

export default JobsSalaryObservatory;
