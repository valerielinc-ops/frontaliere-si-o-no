// locale-segment-ok: official external SECO Italian source, independent of app locale
const U1_SECO_SOURCE = 'https://www.arbeit.swiss/it/persone-in-cerca-dimpiego/prestazioni-dellassicurazione';
import React, { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue, Suspense } from 'react';
import AvgRentValue from '@/components/shared/AvgRentValue';
import IrpefAddizionaleValue from '@/components/shared/IrpefAddizionaleValue';
import { useStaticPageFrame } from '@/components/shared/StaticPageFrame';
import { useTranslation } from '../../services/i18n';
import { PROVINCE_NAMES } from '../../services/provinceList';
import { lazyRetry } from '@/services/lazyRetry';
import { requestSlot, releaseSlot, isActive, subscribe, markSlotShown, POPUP_PRIORITY } from '@/services/popupQueue';
// NaspiCalculator pulls Recharts (~vendor-charts ~150KB gzip). Lazy-load it so the
// FrontierGuide chunk stays chart-free until the unemployment section is rendered.
const NaspiCalculator = lazyRetry(() => import('@/components/calculator/NaspiCalculator'));
// Keep the Leaflet shell out of the eager guide chunk; load it with the map tab.
const LazyMapCanvas = lazyRetry(() => import('@/components/shared/MapCanvas'));
// Shown inside the reserved map box while Leaflet loads — same height, no shift.
const MAP_LOADING = (
 <div className="flex h-[500px] w-full items-center justify-center"><span className="text-muted text-sm">Loading map…</span></div>
);
import { MapPin, Clock, TrendingUp, Home, Car, ShoppingCart, FileText, AlertCircle, CheckCircle2, Info, ArrowRight, Building2, Landmark, Shield, Users, Navigation, Timer, BarChart3, Euro, Heart, Briefcase, Calendar, Mountain, GraduationCap, Baby, BookOpen, LifeBuoy, Search, Filter, Star, ExternalLink, Rocket, X, SmilePlus, Backpack, Phone, Lightbulb, Calculator, Tag } from 'lucide-react';
import { Analytics } from '../../services/analytics';

const TaxCalendar = lazyRetry(() => import('@/components/fisco/TaxCalendar'));
const WorkPermitsGuide = lazyRetry(() => import('./WorkPermitsGuide'));
const TicinoCompanies = lazyRetry(() => import('@/components/vita/TicinoCompanies'));
const FirstDayGuide = lazyRetry(() => import('./FirstDayGuide'));
const CarTransferGuide = lazyRetry(() => import('./CarTransferGuide'));
const WeeklyQuiz = lazyRetry(() => import('@/components/fisco/WeeklyQuiz'));
const Glossary = lazyRetry(() => import('@/components/pages/Glossary'));
const FaqSection = lazyRetry(() => import('@/components/pages/FaqSection'));


import { borderCrossings as centralizedBorderCrossings, type BorderCrossing } from '../../data/borderCrossings';
import borderWaitCurrent from '../../data/border-wait-current.json';
import { MUNICIPALITIES as BORDER_MUNICIPALITIES } from '@/data/municipalities';
import { borderMunicipalityPathFor } from '@/build-plugins/borderMunicipalityData';
import { TICINO_VITA_CORRIDOR_PROVINCES } from '@/build-plugins/shared/borderMunicipalityCorridors';
import { slugifyCrossingName } from '../../services/borderCrossingSlug';
import { effectiveWaitMinutes, type BorderWaitCurrentEntry } from '@/services/borderWaitCurrentService';
import { nearestOpenCrossing } from '@/services/nearestBorderCrossing';

type WaitSnapshot = { perCrossing?: Record<string, BorderWaitCurrentEntry> };

// Build-time bundled snapshot — used as the initial value and as a fallback
// when the live fetch fails. The live page refreshes this at runtime (see the
// fetch effect in FrontierGuide) because data/border-wait-current.json is
// paths-ignored by deploy.yml, so a freshly-committed snapshot would otherwise
// stay invisible until the next unrelated deploy rebuilds the bundle.
const CURRENT_BORDER_WAIT = borderWaitCurrent as WaitSnapshot;
const LiveWaitContext = React.createContext<WaitSnapshot>(CURRENT_BORDER_WAIT);

// Live snapshot source: raw main reflects the scheduler's commits immediately
// (CORS '*', ~5min CDN cache), no deploy required.
const LIVE_BORDER_WAIT_URL =
  'https://raw.githubusercontent.com/valerielinc-ops/frontaliere-si-o-no/main/data/border-wait-current.json';

function crossingSlug(crossing: BorderCrossing): string {
 if (crossing.name.startsWith('Gaggiolo')) return 'gaggiolo';
 if (crossing.name.startsWith('San Pietro')) return 'san-pietro';
 return slugifyCrossingName(crossing.name);
}

function municipalityProfilePath(municipality: { name: string; province: string }): string | null {
 // The searchable Italian catalog is wider than the Ticino living guides.
 // Use the publisher's corridor and path builder, not a guessed destination.
 return TICINO_VITA_CORRIDOR_PROVINCES.has(municipality.province)
 ? borderMunicipalityPathFor('it', municipality.name)
 : null;
}

// Determine nearest border crossing based on province and coordinates
function getBorderCrossing(province: string, lat: number, lng: number, name: string): string {
 if (name ==="Campione d'Italia") return 'Campione (enclave)';
 switch (province) {
 case 'CO':
 if (lat > 46.0 && lng < 9.15) return 'Gandria';
 return 'Chiasso';
 case 'VA':
 if (name === 'Porto Ceresio' || name === 'Brusimpiano') return 'Porto Ceresio';
 if (name === 'Lavena Ponte Tresa') return 'Ponte Tresa';
 if (lat > 45.97) return 'Zenna';
 if (lat > 45.92 && lng < 8.85) return 'Ponte Tresa';
 return 'Gaggiolo';
 case 'VB':
 if (lng > 8.65) return 'Brissago';
 return 'Sempione';
 case 'SO':
 if (name === 'Livigno') return 'Livigno';
 if (name === 'Madesimo' || name === 'Campodolcino') return 'Spluga';
 if (lng > 9.8) return 'Campocologno';
 return 'Castasegna';
 case 'LC':
 return 'Chiasso (via CO)';
 case 'AO':
 if (lat > 45.85) return 'Gran San Bernardo';
 return 'Piccolo San Bernardo';
 case 'VC':
 return 'Sempione (via VB)';
 case 'MB':
 return 'Chiasso (via CO)';
 case 'BG':
 return 'Castasegna (via SO)';
 case 'BS':
 return 'Stelvio';
 case 'TN':
 return 'Stelvio';
 case 'BZ':
 if (name === 'Stelvio' || name === 'Prato Allo Stelvio') return 'Stelvio';
 return 'Resia / Brennero';
 default:
 return 'Chiasso';
 }
}

// Determine new/old agreement type based on distance from Swiss border
function getAgreementType(distanceKm: number): 'new' | 'old' | 'both' {
 return distanceKm <= 20 ? 'both' : 'old';
}

function currentWaitLabel(slug: string, snapshot: WaitSnapshot = CURRENT_BORDER_WAIT): string {
 const current = snapshot.perCrossing?.[slug];
 const total = effectiveWaitMinutes(current);
 return typeof total === 'number' ? `${Math.max(0, Math.round(total))} min` : 'n.d.';
}

/**
 * Parses the low (`index=0`) or high (`index=1`) bound of a "X-Y min"
 * wait-time range label. Returns NaN when the range is missing (crossings
 * without traffic-history data yet), so existing NaN-guarded comparisons
 * downstream stay correct instead of throwing on `undefined.split(...)`.
 */
function parseWaitBound(range: string | undefined, index: 0 | 1): number {
 const part = range?.split('-')[index];
 return part !== undefined ? parseInt(part, 10) : NaN;
}

function trafficToneClasses(level: BorderCrossing['trafficLevel']): string {
 if (level === 'high') return 'bg-warning-subtle text-warning border-warning-border';
 if (level === 'medium') return 'bg-info-subtle text-info border-info-border';
 return 'bg-success-subtle text-success border-success-border';
}


// Custom marker icons per tipo (need the `L` handed over by MapCanvas)
const TRAFFIC_COLORS = { high: '#ef4444', medium: '#f59e0b', low: '#10b981' } as const;
const MUNICIPALITIES_PAGE_SIZE = 24;

const createCustomIcon = (L: any, type: 'new' | 'old' | 'both') => {
 const colors = {
 new: '#533afd', // stripe-600
 old: '#ea580c', // orange-600
 both: '#9333ea' // stripe-600
 };
 return L.divIcon({
 className: 'custom-marker',
 html: `<div style="background-color: ${colors[type]}; width: 28px; height: 28px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); border: 3px solid white; box-shadow: 0 3px 6px rgba(0,0,0,0.4);"></div>`,
 iconSize: [28, 28],
 iconAnchor: [14, 28],
 popupAnchor: [0, -28]
 });
};

const InfoCard = ({ icon: Icon, title, children, color ="blue" }: any) => {
 const colorClasses = {
 blue:"from-info-strong to-success-strong border-info-border",
 green:"from-success-strong to-info-strong border-success-border",
 purple:"from-success-strong to-warning-strong border-success-border",
 orange:"from-warning-strong to-danger-strong border-warning-border",
 teal:"from-info-strong to-info-strong border-info-border"
 };

 return (
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 shadow-sm hover:shadow-md transition-shadow">
 <div className="flex items-center gap-3 mb-4">
 <div className={`p-2.5 bg-gradient-to-br ${colorClasses[color as keyof typeof colorClasses]} rounded-xl`}>
 <Icon className="text-on-accent" size={20} />
 </div>
 <h3 className="text-lg font-bold font-display text-strong">{title}</h3>
 </div>
 <div className="space-y-3 text-sm text-subtle">
 {children}
 </div>
 </div>
 );
};

const SectionHeader = ({ icon: Icon, title, subtitle }: any) => (
 <div className="flex items-center gap-4 mb-6">
 <div className="p-3 bg-gradient-to-br from-info-strong to-warm-500 rounded-2xl shadow-lg">
 <Icon className="text-on-accent" size={28} />
 </div>
 <div>
 <h2 className="text-2xl sm:text-3xl font-bold font-display text-strong">{title}</h2>
 {subtitle && <p className="text-sm text-muted mt-1">{subtitle}</p>}
 </div>
 </div>
);

interface Municipality {
 name: string;
 province: string;
 profilePath: string | null;
 distance: number;
 borderCrossing: string;
 borderCrossingSlug: string;
 borderCrossingDistanceKm: number;
 borderCrossingMorning: string;
 borderCrossingEvening: string;
 borderCrossingHours: string;
 borderCrossingTraffic: BorderCrossing['trafficLevel'];
 borderCrossingCustomsPresent: boolean;
 borderCrossingHasWebcam: boolean;
 population: number;
 type: 'new' | 'old' | 'both';
 lat: number;
 lng: number;
 irpefAddizionale: number;
 fascia: '1' | '1A' | '2';
 avgRentMonthly: number;
}

interface FrontierGuideProps {
 activeSection?: string;
}

type GuideSection = 'municipalities' | 'living-ch' | 'living-it' | 'border' | 'calendar' | 'holidays' | 'permits' | 'companies' | 'places' | 'schools' | 'unemployment' | 'first-day' | 'car-transfer' | 'quiz' | 'glossary' | 'faq';

interface MunicipalityDetailPanelProps {
 municipality: Municipality;
 t: (key: string, paramsOrFallback?: string | Record<string, string | number>) => string;
 onClose: () => void;
}

const MunicipalityLiveWaitBadge: React.FC<{
 crossingSlug: string;
 traffic: BorderCrossing['trafficLevel'];
 label: string;
}> = React.memo(({ crossingSlug, traffic, label }) => {
 const liveWait = React.useContext(LiveWaitContext);
 return (
  <span className={`shrink-0 rounded-lg border px-2.5 py-1 text-xs font-bold ${trafficToneClasses(traffic)}`}>
   {label}: {currentWaitLabel(crossingSlug, liveWait)}
  </span>
 );
});

const MunicipalityLiveWaitSource: React.FC<{
 crossingSlug: string;
 label: string;
}> = React.memo(({ crossingSlug, label }) => {
 const liveWait = React.useContext(LiveWaitContext);
 return <p className="mt-3 text-xs text-muted">{label}: {liveWait.perCrossing?.[crossingSlug]?.source ?? 'storico dogane'}</p>;
});

// ══════════ SCHOOL DIRECTORY DATA ══════════
const SCHOOL_TYPE_ORDER = ['nido', 'infanzia', 'elementare', 'media', 'superiore'];
interface SchoolEntry {
 name: string;
 type: 'nido' | 'infanzia' | 'elementare' | 'media' | 'superiore';
 city: string;
 address?: string;
 website?: string;
 phone?: string;
 nature: 'pubblica' | 'privata' | 'paritaria';
 rating?: number; // 1-5
 notes?: string;
}



const SCHOOL_TYPE_CONFIG: Record<SchoolEntry['type'], { label: string; Icon: React.ComponentType<{ size?: number; className?: string }>; color: string }> = {
 nido: { label: 'Nido (0-3)', Icon: Baby, color: 'purple' },
 infanzia: { label: 'Infanzia (3-6)', Icon: SmilePlus, color: 'emerald' },
 elementare: { label: 'Elementare (6-11)', Icon: BookOpen, color: 'blue' },
 media: { label: 'Media (11-15)', Icon: Backpack, color: 'amber' },
 superiore: { label: 'Superiore (15-19)', Icon: GraduationCap, color: 'teal' },
};

const SchoolDirectory: React.FC<{ t: (key: string) => string }> = ({ t }) => {
 const [schoolSearch, setSchoolSearch] = useState('');
 const [schoolTypeFilter, setSchoolTypeFilter] = useState<import('@/components/vita/TicinoSchoolsData').SchoolEntry['type'] | 'all'>('all');
 const [schoolNatureFilter, setSchoolNatureFilter] = useState<'all' | 'pubblica' | 'privata'>('all');
 const [schools, setSchools] = useState<import('@/components/vita/TicinoSchoolsData').SchoolEntry[] | null>(null);
 const [loading, setLoading] = useState(false);

 useEffect(() => {
 let mounted = true;
 setLoading(true);
 import('@/components/vita/TicinoSchoolsData').then(mod => {
 if (mounted) {
 setSchools(mod.TICINO_SCHOOLS);
 setLoading(false);
 }
 });
 return () => { mounted = false; };
 }, []);

 const filteredSchools = useMemo(() => (schools || []).filter(s => {
 const matchSearch = !schoolSearch ||
 s.name.toLowerCase().includes(schoolSearch.toLowerCase()) ||
 s.city.toLowerCase().includes(schoolSearch.toLowerCase());
 const matchType = schoolTypeFilter === 'all' || s.type === schoolTypeFilter;
 const matchNature = schoolNatureFilter === 'all' || s.nature === schoolNatureFilter;
 return matchSearch && matchType && matchNature;
 }), [schools, schoolSearch, schoolTypeFilter, schoolNatureFilter]);

 const groupedByType = useMemo(() => filteredSchools.reduce((acc, s) => {
 if (!acc[s.type]) acc[s.type] = [];
 acc[s.type].push(s);
 return acc;
 }, {} as Record<string, import('@/components/vita/TicinoSchoolsData').SchoolEntry[]>), [filteredSchools]);

 return (
 <div className="bg-surface rounded-2xl border-2 border-accent-border overflow-hidden">
 {/* Header */}
 <div className="bg-gradient-to-r from-info-strong via-success-strong to-warm-600 p-5 text-on-accent">
 <div className="flex items-center gap-3">
 <BookOpen size={24} />
 <div>
 <h3 className="text-lg font-bold font-display">{t('guide.schools.directoryTitle') || 'Elenco Scuole del Ticino'}</h3>
 <p className="text-on-accent/80 text-xs">{filteredSchools.length} {t('guide.schools.schoolsFound') || 'scuole trovate'}</p>
 </div>
 </div>
 </div>

 {/* Filters */}
 <div className="p-4 border-b border-edge space-y-3">
 {/* Search */}
 <div className="relative">
 <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
 <input
 type="text"
 value={schoolSearch}
 onChange={(e) => setSchoolSearch(e.target.value)}
 placeholder={t('guide.schools.searchPlaceholder') || 'Cerca per nome o città...'}
 aria-label={t('guide.schools.searchPlaceholder') || 'Cerca per nome o città...'}
 className="w-full pl-10 pr-4 py-2 bg-surface-alt border border-edge rounded-lg text-base focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 </div>

 {/* Type filter pills */}
 <div className="flex flex-wrap gap-1.5">
 <button
 onClick={() => setSchoolTypeFilter('all')}
 className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${schoolTypeFilter === 'all' ? 'bg-accent-strong text-on-accent' : 'bg-surface-raised text-subtle'}`}
 >
 {t('calendar.all') || 'Tutte'}
 </button>
 {(Object.entries(SCHOOL_TYPE_CONFIG) as [SchoolEntry['type'], typeof SCHOOL_TYPE_CONFIG[SchoolEntry['type']]][]).map(([key, cfg]) => (
 <button
 key={key}
 onClick={() => setSchoolTypeFilter(key)}
 className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${schoolTypeFilter === key ? 'bg-accent-strong text-on-accent' : 'bg-surface-raised text-subtle'}`}
 >
 <cfg.Icon size={14} className="shrink-0" /> {cfg.label}
 </button>
 ))}
 </div>

 {/* Nature filter */}
 <div className="flex gap-1.5">
 {(['all', 'pubblica', 'privata'] as const).map(n => (
 <button
 key={n}
 onClick={() => setSchoolNatureFilter(n)}
 className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${schoolNatureFilter === n ? 'bg-surface-raised text-heading' : 'bg-surface-raised text-subtle'}`}
 >
 {n === 'all' ? (t('calendar.all') || 'Tutte') : n === 'pubblica' ? ' Pubblica' : ' Privata'}
 </button>
 ))}
 </div>
 </div>

 {/* School list grouped by type */}
 <div className="p-4 space-y-4 max-h-[600px] overflow-y-auto">
 {(Object.entries(groupedByType) as [string, import('@/components/vita/TicinoSchoolsData').SchoolEntry[]][])
 .sort(([a], [b]) => {
 return SCHOOL_TYPE_ORDER.indexOf(a) - SCHOOL_TYPE_ORDER.indexOf(b);
 })
 .map(([type, schools]) => {
 const cfg = SCHOOL_TYPE_CONFIG[type as SchoolEntry['type']];
 return (
 <div key={type}>
 <div className="flex items-center gap-2 mb-2">
 <cfg.Icon size={18} className="text-subtle" />
 <h4 className="font-bold text-sm text-body">{cfg.label}</h4>
 <span className="text-xs font-bold bg-surface-raised text-body px-2 py-0.5 rounded-full">{schools.length}</span>
 </div>
 <div className="space-y-1.5">
 {schools.map((school, i) => (
 <div key={i} className="bg-surface-alt rounded-xl p-3 border border-edge hover:shadow-sm transition-[color,background-color,border-color,box-shadow]">
 <div className="flex items-start justify-between gap-2">
 <div className="flex-1 min-w-0">
 <div className="flex items-center gap-2 flex-wrap">
 <h5 className="font-bold text-sm text-strong">{school.name}</h5>
 <span className={`px-1.5 py-0.5 rounded text-xs font-bold uppercase ${school.nature === 'pubblica' ? 'bg-success-subtle text-success' : 'bg-warning-subtle text-warning'}`}>
 {school.nature}
 </span>
 </div>
 <div className="flex items-center gap-3 mt-1 text-xs text-muted">
 <span className="flex items-center gap-1"><MapPin size={11} /> {school.city}</span>
 {school.address && <span className="hidden sm:inline">{school.address}</span>}
 {school.phone && <span className="flex items-center gap-1"><Phone size={11} aria-hidden="true" /> {school.phone}</span>}
 </div>
 {school.notes && (
 <p className="text-xs text-accent mt-1 font-medium"> {school.notes}</p>
 )}
 </div>
 <div className="flex items-center gap-2 shrink-0">
 {school.rating && (
 <div className="flex items-center gap-0.5">
 {Array.from({ length: 5 }).map((_, si) => (
 <Star key={si} size={10} className={si < school.rating! ? 'text-warning fill-warning' : 'text-edge'} />
 ))}
 </div>
 )}
 {school.website && (
 <a href={school.website} target="_blank" rel="noopener noreferrer" className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg bg-accent-subtle text-accent hover:bg-accent-subtle/30 transition-colors" aria-label={`${school.name} website`}>
 <ExternalLink size={12} />
 </a>
 )}
 </div>
 </div>
 </div>
 ))}
 </div>
 </div>
 );
 })}

 {filteredSchools.length === 0 && (
 <div className="text-center py-8 text-muted">
 <GraduationCap size={32} className="mx-auto mb-2 opacity-30" />
 <p className="text-xs font-medium">{t('guide.schools.noSchoolsFound') || 'Nessuna scuola trovata con i filtri selezionati'}</p>
 </div>
 )}
 </div>
 </div>
 );
};

const MunicipalityDetailPanel: React.FC<MunicipalityDetailPanelProps> = React.memo(({ municipality, t, onClose }) => (
 <div className="bg-surface rounded-2xl border-2 border-accent-border p-5 sm:p-6 shadow-lg animate-fade-in">
 <div className="flex items-start justify-between gap-4 mb-5">
 <div>
 <h3 className="text-xl font-bold font-display text-strong">{municipality.name}</h3>
 <p className="text-sm text-muted mt-0.5">
 {municipality.province} · {
 municipality.type === 'both'
 ? `${t('guide.new')} + ${t('guide.old')}`
 : municipality.type === 'new' ? t('guide.new') : t('guide.old')
 }
 </p>
 </div>
 <button
 onClick={(e) => { e.stopPropagation(); onClose(); }}
 className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-surface-raised transition-colors text-muted flex-shrink-0"
 aria-label={t('guide.municipalities.detail.close')}
 >
 <X size={20} />
 </button>
 </div>

 <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-5">
 <div className="bg-neutral-subtle rounded-xl p-3">
 <p className="text-sm text-muted mb-1">{t('guide.municipalities.detail.fascia')}</p>
 <p className="font-bold text-strong">Fascia {municipality.fascia}</p>
 </div>
 <div className="bg-neutral-subtle rounded-xl p-3">
 <p className="text-sm text-muted mb-1">{t('guide.municipalities.detail.irpef')}</p>
 <p className="font-bold text-strong"><IrpefAddizionaleValue municipality={municipality} /></p>
 </div>
 <div className="bg-surface-alt/50 rounded-xl p-3">
 <p className="text-sm text-muted mb-1">{t('guide.municipalities.detail.avgRent')}</p>
 <p className="font-bold text-strong"><AvgRentValue municipality={municipality} suffix={`/${t('guide.municipalities.detail.perMonth')}`} /></p>
 </div>
 <div className="bg-surface-alt/50 rounded-xl p-3">
 <p className="text-sm text-muted mb-1">{t('guide.municipalities.detail.distance')}</p>
 <p className="font-bold text-strong">{municipality.distance} km</p>
 </div>
 <div className="bg-surface-alt/50 rounded-xl p-3">
 <p className="text-sm text-muted mb-1">{t('guide.municipalities.detail.borderCrossing')}</p>
 <p className="font-bold text-strong text-sm">{municipality.borderCrossing}</p>
 </div>
 <div className="bg-surface-alt/50 rounded-xl p-3">
 <p className="text-sm text-muted mb-1">{t('guide.municipalities.detail.population')}</p>
 <p className="font-bold text-strong">{municipality.population.toLocaleString('it-IT')}</p>
 </div>
 </div>

 <div className="mb-5 rounded-2xl border border-edge bg-surface-alt/60 p-4">
 <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
 <div>
 <p className="text-xs font-semibold uppercase tracking-wider text-muted">{t('guide.municipalities.detail.nearestCustoms')}</p>
 <h4 className="mt-1 text-lg font-bold text-strong">{municipality.borderCrossing}</h4>
 <p className="mt-1 text-sm text-subtle">
 {municipality.borderCrossingDistanceKm.toLocaleString('it-IT', { maximumFractionDigits: 1 })} km · {municipality.borderCrossingHours}
 </p>
 </div>
 <MunicipalityLiveWaitBadge
 crossingSlug={municipality.borderCrossingSlug}
 traffic={municipality.borderCrossingTraffic}
 label={t('guide.municipalities.detail.currentWait')}
 />
 </div>
 <div className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
 <div className="rounded-xl bg-surface p-3">
 <p className="text-xs text-muted">{t('guide.municipalities.detail.avgMorning')}</p>
 <p className="font-bold text-body">{municipality.borderCrossingMorning}</p>
 </div>
 <div className="rounded-xl bg-surface p-3">
 <p className="text-xs text-muted">{t('guide.municipalities.detail.avgEvening')}</p>
 <p className="font-bold text-body">{municipality.borderCrossingEvening}</p>
 </div>
 <div className="rounded-xl bg-surface p-3">
 <p className="text-xs text-muted">{t('guide.municipalities.detail.customsControl')}</p>
 <p className="font-bold text-body">{municipality.borderCrossingCustomsPresent ? t('guide.yes') : t('guide.no')}</p>
 </div>
 <div className="rounded-xl bg-surface p-3">
 <p className="text-xs text-muted">Webcam</p>
 <p className="font-bold text-body">{municipality.borderCrossingHasWebcam ? t('guide.yes') : t('guide.no')}</p>
 </div>
 </div>
 <MunicipalityLiveWaitSource
 crossingSlug={municipality.borderCrossingSlug}
 label={t('guide.municipalities.detail.waitSource')}
 />
 <div className="mt-4 flex flex-col gap-2 sm:flex-row">
 <a
 href={`/traffico-dogane/${municipality.borderCrossingSlug}/oggi/`}
 onClick={() => Analytics.trackUIInteraction('guida', 'municipalities', 'cta_border_wait', 'click', municipality.name)}
 className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-info-border bg-info-subtle px-4 py-2 text-sm font-bold text-info hover:bg-info-subtle/70"
 >
 <Timer size={16} />
 {t('guide.municipalities.detail.borderWaitCta')}
 </a>
 {municipality.profilePath && <a
 href={municipality.profilePath}
 onClick={() => Analytics.trackUIInteraction('guida', 'municipalities', 'cta_profile', 'click', municipality.name)}
 className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-accent-border bg-accent-subtle px-4 py-2 text-sm font-bold text-accent hover:bg-accent-subtle/70"
 >
 <ArrowRight size={16} />
 {t('guide.municipalities.detail.profileCta')}
 </a>}
 </div>
 </div>

 <div className="flex flex-col sm:flex-row gap-3 mb-5">
 <button
 onClick={() => {
 Analytics.trackUIInteraction('guida', 'municipalities', 'cta_calculator', 'click', municipality.name);
 window.dispatchEvent(new CustomEvent('navigate-tab', { detail: { tab: 'calculator' } }));
 }}
 className="flex-1 flex items-center justify-center gap-2 bg-accent hover:bg-accent-hover text-on-accent font-bold py-3 px-4 rounded-xl transition-colors"
 >
 <Euro size={16} />
 {t('guide.municipalities.detail.ctaCalculator')}
 </button>
 <button
 onClick={() => {
 Analytics.trackUIInteraction('guida', 'municipalities', 'cta_compare', 'click', municipality.name);
 window.dispatchEvent(new CustomEvent('navigate-tab', { detail: { tab: 'guida', subTab: 'border' } }));
 }}
 className="flex-1 flex items-center justify-center gap-2 bg-info-strong hover:bg-info-strong-hover text-on-accent font-bold py-3 px-4 rounded-xl transition-colors"
 >
 <BarChart3 size={16} />
 {t('guide.municipalities.detail.ctaCompare')}
 </button>
 <button
 onClick={() => {
 Analytics.trackUIInteraction('guida', 'municipalities', 'cta_jobs', 'click', municipality.name);
 window.dispatchEvent(new CustomEvent('navigate-tab', { detail: { tab: 'job-board' } }));
 }}
 className="flex-1 flex items-center justify-center gap-2 bg-success-strong hover:bg-success-strong-hover text-on-accent font-bold py-3 px-4 rounded-xl transition-colors"
 >
 <Briefcase size={16} />
 {t('guide.municipalities.detail.ctaJobs')}
 </button>
 </div>

 <div className="border-t border-edge pt-4">
 <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-3">{t('guide.municipalities.detail.links')}</p>
 <div className="flex flex-wrap gap-x-4 gap-y-2">
 <button
 onClick={() => { Analytics.trackUIInteraction('guida', 'municipalities', 'editorial_link', 'click', 'fisco'); window.dispatchEvent(new CustomEvent('navigate-tab', { detail: { tab: 'fisco' } })); }}
 className="text-sm text-accent hover:underline flex items-center gap-1"
 >
 <ArrowRight size={12} />{t('guide.municipalities.detail.linkFiscal')}
 </button>
 <button
 onClick={() => { Analytics.trackUIInteraction('guida', 'municipalities', 'editorial_link', 'click', 'border'); window.dispatchEvent(new CustomEvent('navigate-tab', { detail: { tab: 'guida', subTab: 'border' } })); }}
 className="text-sm text-accent hover:underline flex items-center gap-1"
 >
 <ArrowRight size={12} />{t('guide.municipalities.detail.linkBorder')}
 </button>
 <button
 onClick={() => { Analytics.trackUIInteraction('guida', 'municipalities', 'editorial_link', 'click', 'living-ch'); window.dispatchEvent(new CustomEvent('navigate-tab', { detail: { tab: 'vita', subTab: 'living-ch' } })); }}
 className="text-sm text-accent hover:underline flex items-center gap-1"
 >
 <ArrowRight size={12} />{t('guide.municipalities.detail.linkLiving')}
 </button>
 </div>
 </div>
 </div>
));

// Memoized card to avoid re-rendering all 518 municipality cards on select
// (INP): `selectedMunicipality` (unlike search/sort/filter, see the
// useDeferredValue block below) drives the ▲/▼ hint + detail-panel insert and
// must update on the SAME click for correct UX, so it isn't deferred — but
// without memoization every card in the list re-renders synchronously on each
// click just to recompute `isSelected`. `m`/`t` stay referentially stable
// across a selection change (filteredMunicipalities is memoized on the
// deferred filter/sort/search values, not on selectedMunicipality; `t` is a
// module-level function), so React.memo here means only the previously- and
// newly-selected card actually re-render. Same pattern as JobCard in
// components/community/JobBoard.tsx.
interface MunicipalityCardProps {
 m: Municipality;
 isSelected: boolean;
 t: (key: string, paramsOrFallback?: string | Record<string, string | number>) => string;
 onClick: (m: Municipality) => void;
}
const MunicipalityCard: React.FC<MunicipalityCardProps> = React.memo(({ m, isSelected, t, onClick }) => (
 <div
 onClick={() => onClick(m)}
 onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(m); } }}
 role="button"
 tabIndex={0}
 aria-expanded={isSelected}
 className={`bg-gradient-to-br ${m.type === 'new' ? 'from-accent-subtle to-accent-subtle border-accent-border' : 'from-warning-subtle to-danger-subtle border-warning-border'} rounded-2xl border-2 p-5 hover:shadow-lg transition-[color,background-color,border-color,box-shadow] cursor-pointer select-none ${isSelected ? 'ring-2 ring-accent ring-offset-2 shadow-lg' : ''}`}
 >
 <div className="flex items-start justify-between gap-4">
 <div className="flex-1">
 <div className="flex items-center gap-3 mb-2 flex-wrap">
 <h3 className="text-xl font-bold font-display text-strong">{m.name}</h3>
 {m.type === 'both' ? (
 <>
 <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-accent-strong text-on-accent">
 {t('guide.new')}
 </span>
 <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-warning-strong text-on-accent">
 {t('guide.old')}
 </span>
 </>
 ) : (
 <span className={`px-2.5 py-1 rounded-lg text-xs font-bold ${m.type === 'new' ? 'bg-accent-strong text-on-accent' : 'bg-warning-strong text-on-accent'}`}>
 {m.type === 'new' ? t('guide.new') : t('guide.old')}
 </span>
 )}
 <span className="ml-auto text-xs text-accent font-medium">
 {isSelected ? '▲' : '▼'} {t('guide.municipalities.detail.clickHint')}
 </span>
 </div>
 <div className="grid sm:grid-cols-2 gap-3 text-sm">
 <div className="flex items-center gap-2 text-body">
 <MapPin size={16} className="text-accent" />
 <span><strong>{t('guide.province')}:</strong> {m.province}</span>
 </div>
 <div className="flex items-center gap-2 text-body">
 <Navigation size={16} className="text-success" />
 <span><strong>{t('guide.distance')}:</strong> {m.distance} {t('guide.kmFromBorder')}</span>
 </div>
 <div className="flex items-center gap-2 text-body">
 <Car size={16} className="text-warning" />
 <span><strong>{t('guide.borderCrossing')}:</strong> {m.borderCrossing}</span>
 </div>
 <div className="flex items-center gap-2 text-body">
 <Users size={16} className="text-accent" />
 <span><strong>{t('guide.population')}:</strong> {m.population.toLocaleString('it-IT')}</span>
 </div>
 </div>
 <div className="mt-4 rounded-xl border border-edge bg-surface/70 p-3">
 <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
 <div className="min-w-0">
 <p className="text-xs font-semibold uppercase tracking-wider text-muted">{t('guide.municipalities.detail.nearestCustoms')}</p>
 <p className="truncate text-sm font-bold text-strong">{m.borderCrossing}</p>
 </div>
 <MunicipalityLiveWaitBadge
 crossingSlug={m.borderCrossingSlug}
 traffic={m.borderCrossingTraffic}
 label={t('guide.municipalities.detail.currentWait')}
 />
 </div>
 <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-subtle">
 <span>{t('guide.municipalities.detail.avgMorning')}: <strong className="text-body">{m.borderCrossingMorning}</strong></span>
 <span>{t('guide.municipalities.detail.avgEvening')}: <strong className="text-body">{m.borderCrossingEvening}</strong></span>
 </div>
 <div className="mt-3 flex flex-wrap gap-2">
 <a
 href={`/traffico-dogane/${m.borderCrossingSlug}/oggi/`}
 onClick={(event) => {
 event.stopPropagation();
 Analytics.trackUIInteraction('guida', 'municipalities', 'card_border_wait', 'click', m.name);
 }}
 className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-info-subtle px-3 py-1.5 text-xs font-bold text-info hover:bg-info-subtle/70"
 >
 <Timer size={13} />
 {t('guide.municipalities.detail.borderWaitCta')}
 </a>
 {m.profilePath && <a
 href={m.profilePath}
 onClick={(event) => {
 event.stopPropagation();
 Analytics.trackUIInteraction('guida', 'municipalities', 'card_profile', 'click', m.name);
 }}
 className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-accent-subtle px-3 py-1.5 text-xs font-bold text-accent hover:bg-accent-subtle/70"
 >
 <ArrowRight size={13} />
 {t('guide.municipalities.detail.profileCta')}
 </a>}
 </div>
 </div>
 </div>
 <CheckCircle2 size={24} className={`flex-shrink-0 ${isSelected ? 'text-accent' : m.type === 'new' ? 'text-accent' : 'text-warning'}`} />
 </div>
 </div>
));

interface MunicipalityMapProps {
 municipalities: Municipality[];
 totalCount: number;
 t: (key: string, paramsOrFallback?: string | Record<string, string | number>) => string;
}

// Keep the Leaflet subtree out of unrelated guide renders (selection, banner,
// or live-wait state). `municipalities` is the bounded page slice, so marker
// and Popup construction remains bounded even when the filtered result set is
// the full dataset; the paginated list remains the accessible complete view.
const MunicipalityMap: React.FC<MunicipalityMapProps> = React.memo(({ municipalities, totalCount, t }) => (
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6 overflow-hidden">
 <div className="flex items-center gap-3 mb-4">
 <div className="p-2 bg-gradient-to-br from-success-strong to-info-strong rounded-xl">
 <MapPin className="text-on-accent" size={20} />
 </div>
 <div>
 <h3 className="text-xl font-bold font-display text-strong">{t('guide.municipalities.mapTitle')}</h3>
 <p className="text-xs text-muted mt-1">
 {t('guide.municipalities.mapPageNote', { count: municipalities.length, total: totalCount })}
 </p>
 </div>
 </div>
 {/* Legenda */}
 <div className="flex gap-4 mb-4 flex-wrap text-sm">
 <div className="flex items-center gap-2">
 <div className="w-4 h-4 rounded-full bg-accent-strong"></div>
 <span className="text-body">{t('guide.legendNewOnly')}</span>
 </div>
 <div className="flex items-center gap-2">
 <div className="w-4 h-4 rounded-full bg-warning-strong"></div>
 <span className="text-body">{t('guide.legendOldOnly')}</span>
 </div>
 <div className="flex items-center gap-2">
 <div className="w-4 h-4 rounded-full bg-accent-strong"></div>
 <span className="text-body">{t('guide.legendBoth')}</span>
 </div>
 </div>
 <Suspense fallback={MAP_LOADING}>
 <LazyMapCanvas
 center={[46.0, 9.2]}
 zoom={8}
 height="500px"
 className="rounded-xl overflow-hidden border-2 border-edge"
 placeholder={MAP_LOADING}
 >
 {({ Marker, Popup, L }) => {
 // Build the 3 icon variants once instead of calling createCustomIcon per
 // marker — Leaflet icon construction is part of the long task this boundary
 // isolates.
 const iconByType: Record<'new' | 'old' | 'both', any> = {
 new: createCustomIcon(L, 'new'),
 old: createCustomIcon(L, 'old'),
 both: createCustomIcon(L, 'both'),
 };
 return (
  <>
  {municipalities.map((m) => (
 <Marker
 key={m.name}
 position={[m.lat, m.lng]}
 icon={iconByType[m.type]}
 >
 <Popup>
 <div className="text-sm">
 <h4 className="font-bold text-base mb-1">{m.name}</h4>
 <div className="space-y-1 text-xs">
 <p><strong>{t('guide.province')}:</strong> {m.province}</p>
 <p><strong>{t('guide.distance')}:</strong> {m.distance} km</p>
 <p><strong>{t('guide.population')}:</strong> {m.population.toLocaleString('it-IT')}</p>
 <p><strong>{t('guide.borderCrossing')}:</strong> {m.borderCrossing}</p>
 <div className="flex gap-1 mt-2">
 {m.type === 'both' ? (
 <>
 <span className="px-2 py-0.5 rounded bg-accent-strong text-on-accent text-xs font-bold">{t('guide.new')}</span>
 <span className="px-2 py-0.5 rounded bg-warning-strong text-on-accent text-xs font-bold">{t('guide.old')}</span>
 </>
 ) : (
 <span className={`px-2 py-0.5 rounded ${m.type === 'new' ? 'bg-accent-strong' : 'bg-warning-strong'} text-on-accent text-xs font-bold`}>
 {m.type === 'new' ? t('guide.new') : t('guide.old')}
 </span>
 )}
 </div>
 </div>
 </div>
 </Popup>
 </Marker>
 ))}
 </>
 );
 }}
 </LazyMapCanvas>
 </Suspense>
 </div>
));

const FrontierGuide: React.FC<FrontierGuideProps> = ({ activeSection: externalSection }) => {
 const { t } = useTranslation();
 const [internalSection, setInternalSection] = useState<GuideSection>((externalSection as GuideSection) || 'municipalities');

 // Sync with external section from router
 useEffect(() => {
 if (externalSection && externalSection !== internalSection) {
 setInternalSection(externalSection as GuideSection);
 }
 }, [externalSection]);

 const activeSection = internalSection;

 // Live border-wait snapshot — fetched from raw main so the page reflects the
 // scheduler's latest commit without waiting for a deploy (the JSON is bundled
 // at build time and paths-ignored by deploy.yml). Falls back to the bundled
 // snapshot on any error, so behaviour is unchanged when offline/blocked.
 const [liveWait, setLiveWait] = useState<WaitSnapshot>(CURRENT_BORDER_WAIT);
 useEffect(() => {
 let cancelled = false;
 fetch(LIVE_BORDER_WAIT_URL, { cache: 'no-store' })
 .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
 .then((data: WaitSnapshot) => {
 if (!cancelled && data && data.perCrossing) setLiveWait(data);
 })
 .catch(() => { /* keep bundled fallback */ });
 return () => { cancelled = true; };
 }, []);

 // Guide welcome banner — shown once, auto-dismissed after 15s
 const BANNER_KEY = 'frontaliere_guide_banner_dismissed';
 // The served page already opens with its own title and introduction: there the
 // banner would only repeat them, and push the tool down seconds after load.
 const titledByServedPage = Boolean(useStaticPageFrame()?.heading);
 const [showBanner, setShowBanner] = useState(() => {
 if (titledByServedPage) return false;
 try { return localStorage.getItem(BANNER_KEY) !== 'true'; } catch { return true; }
 });
 const [bannerVisible, setBannerVisible] = useState(false);
 const [bannerQueueActive, setBannerQueueActive] = useState(false);

 useEffect(() => {
 if (!showBanner) return;
 // Request popup queue slot
 requestSlot('guide-banner', POPUP_PRIORITY.GUIDE_BANNER);
 const unsub = subscribe(() => setBannerQueueActive(isActive('guide-banner')));
 setBannerQueueActive(isActive('guide-banner'));
 return () => { unsub(); releaseSlot('guide-banner'); };
 }, [showBanner]);

 useEffect(() => {
 if (showBanner && bannerQueueActive && bannerVisible) markSlotShown('guide-banner');
 }, [showBanner, bannerQueueActive, bannerVisible]);

 // Only start slide-in + auto-dismiss when queue gives us the slot
 useEffect(() => {
 if (!showBanner || !bannerQueueActive) return;
 const showTimer = setTimeout(() => setBannerVisible(true), 500);
 const hideTimer = setTimeout(() => {
 setBannerVisible(false);
 setTimeout(() => {
 setShowBanner(false);
 releaseSlot('guide-banner');
 try { localStorage.setItem(BANNER_KEY, 'true'); } catch {}
 }, 500);
 }, 15000);
 return () => { clearTimeout(showTimer); clearTimeout(hideTimer); };
 }, [showBanner, bannerQueueActive]);

 const dismissBanner = () => {
 setBannerVisible(false);
 setTimeout(() => {
 setShowBanner(false);
 releaseSlot('guide-banner');
 try { localStorage.setItem(BANNER_KEY, 'true'); } catch {}
 }, 500);
 };

 const [sortBy, setSortBy] = useState<'distance' | 'population'>('population');
 const [filterType, setFilterType] = useState<'all' | 'new' | 'old'>('all');
 const [filterProvince, setFilterProvince] = useState<string>('all');
 const [municipalitySearch, setMunicipalitySearch] = useState('');
 // INP fix: the input/buttons stay bound to the immediate value (typing/click
 // paints instantly), but the expensive filter/sort + 518-card/518-marker
 // re-render reads DEFERRED copies so it runs at low priority off the
 // interaction's critical path. Real-user INP p75 on this page was ~1728ms
 // pre-fix (#2795); only `municipalitySearch` was deferred there — the sort/
 // filter-chip buttons (sortBy, filterType, filterProvince) fed the same
 // heavy `filteredMunicipalities` memo undeferred, which field data (#4302,
 // INP p75 1696ms) shows still dominates since chip clicks are at least as
 // common as typing a search query.
 const deferredMunicipalitySearch = useDeferredValue(municipalitySearch);
 const deferredSortBy = useDeferredValue(sortBy);
 const deferredFilterType = useDeferredValue(filterType);
 const deferredFilterProvince = useDeferredValue(filterProvince);
 const [municipalityPage, setMunicipalityPage] = useState(1);
 const [borderFilter, setBorderFilter] = useState<'all' | 'low-traffic' | '24h' | 'morning' | 'evening'>('all');
 const [selectedTime, setSelectedTime] = useState<'morning' | 'evening' | 'night'>('morning');
 const [selectedMunicipality, setSelectedMunicipality] = useState<Municipality | null>(null);

 // Track municipality view + open/close detail panel.
 // Stable ([] deps) so MunicipalityCard's React.memo isn't defeated by a new
 // `onClick` reference on every render — reads the current selection via a
 // ref instead of closing over `selectedMunicipality` state.
 const selectedMunicipalityRef = useRef<Municipality | null>(null);
 useEffect(() => { selectedMunicipalityRef.current = selectedMunicipality; }, [selectedMunicipality]);
 const handleMunicipalityClick = useCallback((municipality: Municipality) => {
 const opening = selectedMunicipalityRef.current?.name !== municipality.name;
 setSelectedMunicipality(opening ? municipality : null);
 Analytics.trackMunicipalityView(municipality.name, municipality.type);
 if (opening) {
 Analytics.trackUIInteraction('guida', 'municipalities', 'card', 'detail_opened', municipality.name);
 }
 }, []);

 // Track map marker click
 const handleMapMarkerClick = (location: string, type: string) => {
 Analytics.trackMapInteraction(type === 'border' ? 'Border Crossings' : 'Municipalities', 'Click Marker', location);
 };

 // Comuni frontalieri — lista completa da data/municipalities.ts (115 comuni, 5 province)
 // Static fields: nearestOpenCrossing is expensive and doesn't depend on liveWait;
 // computed once at mount so the live-fetch update doesn't re-run them 518×.
 const lombardyMunicipalitiesBase = useMemo(() => BORDER_MUNICIPALITIES.map(m => {
 const nearest = nearestOpenCrossing(m.lat, m.lng);
 const crossing = nearest.crossing;
 const slug = crossingSlug(crossing);
 return {
 name: m.name,
 province: PROVINCE_NAMES[m.province] || m.province,
 profilePath: municipalityProfilePath(m),
 distance: m.distanceKm,
 borderCrossing: crossing.name || getBorderCrossing(m.province, m.lat, m.lng, m.name),
 borderCrossingSlug: slug,
 borderCrossingDistanceKm: nearest.distanceKm,
 borderCrossingMorning: crossing.avgWaitMorning ?? 'n.d.',
 borderCrossingEvening: crossing.avgWaitEvening ?? 'n.d.',
 borderCrossingHours: crossing.hours,
 borderCrossingTraffic: crossing.trafficLevel,
 borderCrossingCustomsPresent: crossing.customsPresent,
 borderCrossingHasWebcam: (crossing.webcams?.length ?? 0) > 0,
 population: m.population,
 type: getAgreementType(m.distanceKm),
 lat: m.lat,
 lng: m.lng,
 irpefAddizionale: m.irpefAddizionale,
 fascia: m.fascia,
 avgRentMonthly: m.avgRentMonthly,
 };
 }), []);

 // Keep the 518 static municipality objects referentially stable. Live wait
 // values are consumed by the small badge/source leaves below, so a refresh
 // does not clone the list or invalidate filtering, sorting, and markers.
 const filteredMunicipalities = useMemo(() => lombardyMunicipalitiesBase
 .filter(m => {
 const q = deferredMunicipalitySearch.trim().toLowerCase();
 if (q && !`${m.name} ${m.province} ${m.borderCrossing}`.toLowerCase().includes(q)) return false;
 if (deferredFilterProvince !== 'all' && m.province !== PROVINCE_NAMES[deferredFilterProvince]) return false;
 if (deferredFilterType === 'all') return true;
 if (deferredFilterType === 'new') return m.type === 'new' || m.type === 'both';
 if (deferredFilterType === 'old') return m.type === 'old' || m.type === 'both';
 return true;
 })
 .sort((a, b) => {
 if (deferredSortBy === 'distance') return a.distance - b.distance;
 return b.population - a.population;
 }), [lombardyMunicipalitiesBase, deferredFilterProvince, deferredFilterType, deferredSortBy, deferredMunicipalitySearch]);
 const municipalityPageCount = Math.max(1, Math.ceil(filteredMunicipalities.length / MUNICIPALITIES_PAGE_SIZE));
 const currentMunicipalityPage = Math.min(municipalityPage, municipalityPageCount);
 const visibleMunicipalities = useMemo(() => {
 const start = (currentMunicipalityPage - 1) * MUNICIPALITIES_PAGE_SIZE;
 return filteredMunicipalities.slice(start, start + MUNICIPALITIES_PAGE_SIZE);
 }, [filteredMunicipalities, currentMunicipalityPage]);
 const municipalityPageStart = filteredMunicipalities.length === 0
 ? 0
 : (currentMunicipalityPage - 1) * MUNICIPALITIES_PAGE_SIZE + 1;
 const municipalityPageEnd = Math.min(
 currentMunicipalityPage * MUNICIPALITIES_PAGE_SIZE,
 filteredMunicipalities.length,
 );
 const selectedMunicipalityIndex = selectedMunicipality
 ? visibleMunicipalities.findIndex((m) => m.name === selectedMunicipality.name)
 : -1;
 const desktopDetailInsertIndex = selectedMunicipalityIndex >= 0
 ? Math.min(
 selectedMunicipalityIndex % 2 === 0 ? selectedMunicipalityIndex + 1 : selectedMunicipalityIndex,
 visibleMunicipalities.length - 1,
 )
 : -1;

 // Return to the first result page when the deferred query/sort/filter changes;
 // the selected detail stays in state and is rendered above the page if it is
 // still part of the filtered result set.
 useEffect(() => {
 setMunicipalityPage(1);
 }, [deferredMunicipalitySearch, deferredSortBy, deferredFilterType, deferredFilterProvince]);
 useEffect(() => {
 if (municipalityPage !== currentMunicipalityPage) setMunicipalityPage(currentMunicipalityPage);
 }, [municipalityPage, currentMunicipalityPage]);

 // Dogane Canton Ticino - Italia (fonte centralizzata: data/borderCrossings.ts)
 // waitNow/waitSource (issue #4892 sibling fix): avgWaitMorning/avgWaitEvening
 // are hand-curated for only ~32/143 crossings and render 'n.d.' for the rest,
 // even though `liveWait` (fetched above) already has data for ~140/143 — the
 // exact same root defect fixed in BorderMunicipalitiesMap.tsx's popup, here in
 // FrontierGuide's own crossing cards. Reuses the currentWaitLabel/liveWait
 // machinery already wired up for the municipality cards above — added as an
 // EXTRA "now" stat, not a replacement, since a live
 // reading is a single current value, not bucketed by time-of-day like the
 // historical morning/evening averages.
 const borderCrossings = useMemo(() => centralizedBorderCrossings.map(c => {
 const slug = slugifyCrossingName(c.name);
 return {
 name: c.name,
 foreignSide: c.foreignSide,
 avgWaitMorning: c.avgWaitMorning,
 avgWaitEvening: c.avgWaitEvening,
 peak: c.peak,
 hours: c.hours,
 tips: c.tips,
 lat: c.lat,
 lng: c.lng,
 traffic: c.trafficLevel,
 slug,
 waitNow: currentWaitLabel(slug, liveWait),
 waitSource: liveWait.perCrossing?.[slug]?.source ?? 'storico dogane',
 };
 }), [liveWait]);

 const filteredBorderCrossings = useMemo(() =>
 borderCrossings
 .filter(border => {
 if (border.traffic === 'closed') return false;
 if (borderFilter === 'low-traffic') return border.traffic === 'low';
 if (borderFilter === '24h') return border.hours === '24h';
 if (borderFilter === 'morning') {
 const maxWait = parseWaitBound(border.avgWaitMorning, 1);
 return !isNaN(maxWait) && maxWait <= 10;
 }
 if (borderFilter === 'evening') {
 const maxWait = parseWaitBound(border.avgWaitEvening, 1);
 return !isNaN(maxWait) && maxWait <= 12;
 }
 return true;
 })
 .sort((a, b) => {
 if (selectedTime === 'morning') {
 const aWait = parseWaitBound(a.avgWaitMorning, 0) || 999;
 const bWait = parseWaitBound(b.avgWaitMorning, 0) || 999;
 return aWait - bWait;
 } else if (selectedTime === 'evening') {
 const aWait = parseWaitBound(a.avgWaitEvening, 0) || 999;
 const bWait = parseWaitBound(b.avgWaitEvening, 0) || 999;
 return aWait - bWait;
 }
 return 0;
 }),
 [borderCrossings, borderFilter, selectedTime]
 );

 return (
 <div className="space-y-8 pb-12">
 {/* Welcome card — inline, dismissible, shown once */}
 {showBanner && bannerQueueActive && bannerVisible && (
 <div className="bg-gradient-to-br from-info-strong to-success-strong text-on-accent rounded-2xl shadow-stripe-md p-4 sm:p-5 border border-info/30 relative animate-fade-in">
 <button
 onClick={dismissBanner}
 className="absolute top-2 right-2 p-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-on-accent/70 hover:text-on-accent hover:bg-on-accent/20 rounded-full transition-colors"
 aria-label={t('guide.closeBanner')}
 >
 <X size={16} />
 </button>
 <div className="flex items-start gap-3 pr-6">
 <div className="shrink-0 p-2 bg-on-accent/20 rounded-xl">
 <MapPin size={24} className="text-on-accent" />
 </div>
 <div className="space-y-1">
 <h3 className="text-sm sm:text-base font-bold leading-tight">
 {t('guide.title')}
 </h3>
 <p className="text-xs sm:text-sm text-on-accent/80 leading-relaxed">
 {t('guide.subtitle')}
 </p>
 </div>
 </div>
 </div>
 )}

 {/* Content Sections */}
 {activeSection === 'municipalities' && (
 <div className="space-y-6 animate-fade-in">
 <LiveWaitContext.Provider value={liveWait}>
 <SectionHeader 
 icon={MapPin} 
 title={t('guide.municipalities.title')} 
 subtitle={t('guide.municipalities.subtitle')}
 />

 {/* Filtri e Ordinamento */}
 <div className="bg-surface rounded-2xl border border-edge p-5">
 <div className="relative mb-4">
 <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
 <input
 type="search"
 value={municipalitySearch}
 onChange={(e) => setMunicipalitySearch(e.target.value)}
 placeholder={t('guide.municipalities.searchPlaceholder')}
 aria-label={t('guide.municipalities.searchLabel')}
 className="w-full rounded-xl border border-edge bg-surface-alt py-3 pl-10 pr-4 text-base text-body outline-none transition focus:border-accent-border focus:ring-2 focus:ring-accent/20"
 />
 </div>
 <div className="flex flex-wrap gap-4 items-center justify-between">
 <div className="flex items-center gap-2">
 <span className="text-sm font-bold text-body">{t('guide.sortBy')}:</span>
 <button
 onClick={() => setSortBy('distance')}
 className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
 sortBy === 'distance'
 ? 'bg-accent-strong text-on-accent shadow-md'
 : 'bg-surface-raised text-subtle hover:bg-surface-raised'
 }`}
 >
  {t('guide.distance')}
 </button>
 <button
 onClick={() => setSortBy('population')}
 className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
 sortBy === 'population'
 ? 'bg-accent-strong text-on-accent shadow-md'
 : 'bg-surface-raised text-subtle hover:bg-surface-raised'
 }`}
 >
  {t('guide.population')}
 </button>
 </div>
 <div className="flex items-center gap-2">
 <span className="text-sm font-bold text-body">{t('guide.show')}:</span>
 <button
 onClick={() => setFilterType('all')}
 className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
 filterType === 'all'
 ? 'bg-accent-strong text-on-accent shadow-md'
 : 'bg-surface-raised text-subtle hover:bg-surface-raised'
 }`}
 >
 {t('guide.all')}
 </button>
 <button
 onClick={() => setFilterType('new')}
 className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
 filterType === 'new'
 ? 'bg-accent-strong text-on-accent shadow-md'
 : 'bg-surface-raised text-subtle hover:bg-surface-raised'
 }`}
 >
 {t('guide.newWithin20km')}
 </button>
 <button
 onClick={() => setFilterType('old')}
 className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
 filterType === 'old'
 ? 'bg-warning-strong text-on-accent shadow-md'
 : 'bg-surface-raised text-subtle hover:bg-surface-raised'
 }`}
 >
 {t('guide.oldBeyond20km')}
 </button>
 </div>
 </div>
 {/* Province filter */}
 <div className="flex flex-wrap gap-2 items-center mt-3 pt-3 border-t border-edge">
 <span className="text-sm font-bold text-body">{t('guide.province')}:</span>
 {['all', 'CO', 'VA', 'VB', 'SO', 'LC'].map(p => (
 <button
 key={p}
 onClick={() => setFilterProvince(p)}
 className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
 filterProvince === p
 ? 'bg-success-strong text-on-accent shadow-md'
 : 'bg-surface-raised text-subtle hover:bg-surface-raised'
 }`}
 >
 {p === 'all' ? t('guide.all') : PROVINCE_NAMES[p]}
 </button>
 ))}
 </div>
 </div>

 {/* Lista Comuni */}
 {filteredMunicipalities.length === 0 && (
 <div className="rounded-2xl border border-edge bg-surface p-6 text-center text-sm text-muted">
 {t('guide.municipalities.noResults')}
 </div>
 )}
 {filteredMunicipalities.length > 0 && (
 <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-edge bg-surface-alt p-4 sm:flex-row sm:items-center sm:justify-between">
 <p className="text-sm text-subtle" aria-live="polite">
 {t('guide.municipalities.showing', {
 from: municipalityPageStart,
 to: municipalityPageEnd,
 total: filteredMunicipalities.length,
 })}
 </p>
 {municipalityPageCount > 1 && (
 <nav className="flex items-center justify-between gap-3" aria-label={t('guide.municipalities.pagination.label')} aria-controls="municipality-results">
 <button
 type="button"
 onClick={() => setMunicipalityPage((page) => Math.max(1, page - 1))}
 disabled={currentMunicipalityPage === 1}
 aria-label={t('guide.municipalities.pagination.previous')}
 className="rounded-lg border border-edge px-3 py-1.5 text-xs font-semibold text-body transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
 >
 {t('guide.municipalities.pagination.previous')}
 </button>
 <span className="text-xs font-semibold text-subtle" aria-current="page">
 {t('guide.municipalities.pagination.pageOf', { page: currentMunicipalityPage, pages: municipalityPageCount })}
 </span>
 <button
 type="button"
 onClick={() => setMunicipalityPage((page) => Math.min(municipalityPageCount, page + 1))}
 disabled={currentMunicipalityPage === municipalityPageCount}
 aria-label={t('guide.municipalities.pagination.next')}
 className="rounded-lg border border-edge px-3 py-1.5 text-xs font-semibold text-body transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
 >
 {t('guide.municipalities.pagination.next')}
 </button>
 </nav>
 )}
 </div>
 )}
 {selectedMunicipality && selectedMunicipalityIndex < 0 && filteredMunicipalities.some((m) => m.name === selectedMunicipality.name) && (
 <div className="mb-4">
 <MunicipalityDetailPanel municipality={selectedMunicipality} t={t} onClose={() => setSelectedMunicipality(null)} />
 </div>
 )}
 <div id="municipality-results" className="grid md:grid-cols-2 gap-4">
 {visibleMunicipalities.map((m, idx) => {
 const isSelected = selectedMunicipality?.name === m.name;
 return (
 // stable key (name is unique) so re-sorting/filtering doesn't churn the
 // whole 518-card subtree — idx kept below only for the detail-insert slot
 <React.Fragment key={m.name}>
 <MunicipalityCard m={m} isSelected={isSelected} t={t} onClick={handleMunicipalityClick} />
 {isSelected && (
 <div className="md:hidden">
 <MunicipalityDetailPanel municipality={m} t={t} onClose={() => setSelectedMunicipality(null)} />
 </div>
 )}
 {selectedMunicipality && idx === desktopDetailInsertIndex && (
 <div className="hidden md:block md:col-span-2">
 <MunicipalityDetailPanel municipality={selectedMunicipality} t={t} onClose={() => setSelectedMunicipality(null)} />
 </div>
 )}
 </React.Fragment>
 );
 })}
 </div>

 {/* Mappa Interattiva: markers bounded alla pagina corrente; la lista sopra
     conserva tutti i risultati e la navigazione da tastiera. */}
 <MunicipalityMap municipalities={visibleMunicipalities} totalCount={filteredMunicipalities.length} t={t} />

 <div className="bg-warning-subtle border-2 border-warning-border rounded-2xl p-6">
 <div className="flex items-start gap-3">
 <AlertCircle size={24} className="text-warning flex-shrink-0" />
 <div className="text-sm text-warning space-y-2">
 <p className="font-bold">{t('guide.municipalities.importantNote')}</p>
 <ul className="space-y-1 text-xs">
 <li>• {t('guide.municipalities.note1')}</li>
 <li>• {t('guide.municipalities.note2')}</li>
 <li>• {t('guide.municipalities.note3')}</li>
 <li>• {t('guide.municipalities.note4')} <a href="https://www.ti.ch/fonte" target="_blank" rel="noopener noreferrer" className="underline font-semibold">www.ti.ch/fonte</a></li>
 <li>• {t('guide.municipalities.note5')}</li>
 </ul>
 </div>
 </div>
 </div>
 </LiveWaitContext.Provider>
 </div>
 )}

 {activeSection === 'border' && (
 <div className="space-y-6 animate-fade-in">
 <SectionHeader 
 icon={Timer} 
 title={t('guide.border.title')} 
 subtitle={t('guide.border.subtitle')}
 />

 {/* Smart Filters */}
 <div className="bg-surface rounded-2xl border border-edge p-5 shadow-sm">
 <h3 className="text-base font-semibold text-body mb-4 flex items-center gap-2">
 <BarChart3 size={16} className="text-accent" />
 {t('guide.border.smartFilters')}
 </h3>
 
 <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
 <button
 onClick={() => {
 setBorderFilter('all');
 const count = borderCrossings.filter(b => b.traffic !== 'closed').length;
 Analytics.trackBorderFilter('all', count);
 }}
 className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-colors ${borderFilter === 'all' ? 'bg-accent-strong text-on-accent shadow-lg' : 'bg-surface-raised text-subtle hover:bg-surface-raised '}`}
 >
  {t('guide.all')} ({borderCrossings.filter(b => b.traffic !== 'closed').length})
 </button>
 <button
 onClick={() => {
 setBorderFilter('low-traffic');
 const count = borderCrossings.filter(b => b.traffic === 'low').length;
 Analytics.trackBorderFilter('low-traffic', count);
 }}
 className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-colors ${borderFilter === 'low-traffic' ? 'bg-success-strong text-on-accent shadow-lg' : 'bg-surface-raised text-subtle hover:bg-surface-raised '}`}
 >
  {t('guide.border.lowTraffic')} ({borderCrossings.filter(b => b.traffic === 'low').length})
 </button>
 <button
 onClick={() => {
 setBorderFilter('24h');
 const count = borderCrossings.filter(b => b.hours === '24h').length;
 Analytics.trackBorderFilter('24h', count);
 }}
 className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-colors ${borderFilter === '24h' ? 'bg-accent-strong text-on-accent shadow-lg' : 'bg-surface-raised text-subtle hover:bg-surface-raised '}`}
 >
  {t('guide.border.open24h')} ({borderCrossings.filter(b => b.hours === '24h').length})
 </button>
 <button
 onClick={() => {
 setBorderFilter('morning');
 const count = borderCrossings.filter(b => {
 const maxWait = parseWaitBound(b.avgWaitMorning, 1);
 return !isNaN(maxWait) && maxWait <= 10;
 }).length;
 Analytics.trackBorderFilter('morning', count);
 }}
 className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-colors ${borderFilter === 'morning' ? 'bg-warning-strong text-on-accent shadow-lg' : 'bg-surface-raised text-subtle hover:bg-surface-raised '}`}
 >
  {t('guide.border.fastMorning')}
 </button>
 <button
 onClick={() => {
 setBorderFilter('evening');
 const count = borderCrossings.filter(b => {
 const maxWait = parseWaitBound(b.avgWaitEvening, 1);
 return !isNaN(maxWait) && maxWait <= 12;
 }).length;
 Analytics.trackBorderFilter('evening', count);
 }}
 className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-colors ${borderFilter === 'evening' ? 'bg-accent-strong text-on-accent shadow-lg' : 'bg-surface-raised text-subtle hover:bg-surface-raised '}`}
 >
  {t('guide.border.fastEvening')}
 </button>
 </div>

 {/* Time selector */}
 <div className="mt-4 p-4 bg-gradient-to-r from-info-subtle to-success-subtle rounded-xl border border-info-border">
 <div className="text-sm font-bold text-body mb-2">
  {t('guide.border.timeAdvice')}:
 </div>
 <div className="flex gap-2">
 <button
 onClick={() => {
 setSelectedTime('morning');
 const count = borderCrossings.filter(b => {
 const maxWait = parseWaitBound(b.avgWaitMorning, 1);
 return !isNaN(maxWait) && maxWait <= 8;
 }).length;
 Analytics.trackBorderTimeSelection('morning', count);
 }}
 className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold transition-colors ${selectedTime === 'morning' ? 'bg-warning-strong text-on-accent' : 'bg-surface text-subtle'}`}
 >
  {t('guide.border.morning')} (7-9)
 </button>
 <button
 onClick={() => {
 setSelectedTime('evening');
 const count = borderCrossings.filter(b => {
 const maxWait = parseWaitBound(b.avgWaitEvening, 1);
 return !isNaN(maxWait) && maxWait <= 12;
 }).length;
 Analytics.trackBorderTimeSelection('evening', count);
 }}
 className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold transition-colors ${selectedTime === 'evening' ? 'bg-accent-strong text-on-accent' : 'bg-surface text-subtle'}`}
 >
  {t('guide.border.evening')} (17-19)
 </button>
 <button
 onClick={() => {
 setSelectedTime('night');
 const count = borderCrossings.filter(b => b.hours === '24h' && b.traffic === 'low').length;
 Analytics.trackBorderTimeSelection('night', count);
 }}
 className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold transition-colors ${selectedTime === 'night' ? 'bg-accent-strong text-on-accent' : 'bg-surface text-subtle'}`}
 >
  {t('guide.border.night')}
 </button>
 </div>
 </div>
 </div>

 {/* Interactive Map */}
 <div className="bg-surface rounded-2xl border border-edge p-5 shadow-sm">
 <h3 className="text-base font-semibold text-body mb-4 flex items-center gap-2">
 <MapPin size={16} className="text-danger" />
 {t('guide.border.interactiveMap')}
 </h3>
 <Suspense fallback={MAP_LOADING}>
 <LazyMapCanvas
 center={[45.87, 8.95]}
 zoom={10}
 height="500px"
 className="rounded-xl overflow-hidden border-2 border-edge"
 placeholder={MAP_LOADING}
 >
 {({ Marker, Popup, L }) => (
  <>
  {borderCrossings
 .filter(border => {
 if (border.traffic === 'closed') return false;
 if (borderFilter === 'low-traffic') return border.traffic === 'low';
 if (borderFilter === '24h') return border.hours === '24h';
 if (borderFilter === 'morning') {
 const maxWait = parseWaitBound(border.avgWaitMorning, 1);
 return !isNaN(maxWait) && maxWait <= 10;
 }
 if (borderFilter === 'evening') {
 const maxWait = parseWaitBound(border.avgWaitEvening, 1);
 return !isNaN(maxWait) && maxWait <= 12;
 }
 return true;
 })
 .map((border, idx) => {
 const trafficColor = border.traffic === 'high' ? TRAFFIC_COLORS.high : border.traffic === 'medium' ? TRAFFIC_COLORS.medium : TRAFFIC_COLORS.low;
 const customIcon = L.divIcon({
 className: 'custom-border-marker',
 html: `<div style="background-color: ${trafficColor}; width: 24px; height: 24px; border-radius: 50%; border: 3px solid white; box-shadow: 0 2px 5px rgba(0,0,0,0.3);"></div>`,
 iconSize: [24, 24],
 iconAnchor: [12, 12],
 });
 return (
 <Marker key={idx} position={[border.lat, border.lng]} icon={customIcon}>
 <Popup>
 <div className="text-sm min-w-[200px]">
 <div className="font-bold text-strong mb-1">{border.name}</div>
 <div className="text-sm text-subtle mb-2"> {border.foreignSide}</div>
 <div className="text-xs space-y-1">
 <div><strong>{t('guide.municipalities.detail.currentWait')}:</strong> {border.waitNow}</div>
 <div><strong>{t('guide.border.morning')}:</strong> {border.avgWaitMorning ?? 'n.d.'}</div>
 <div><strong>{t('guide.border.evening')}:</strong> {border.avgWaitEvening ?? 'n.d.'}</div>
 <div><strong>{t('guide.border.hours')}:</strong> {t(border.hours)}</div>
 <div className="pt-2 border-t border-edge">
 <Lightbulb size={12} aria-hidden="true" className="inline" /> {t(border.tips)}
 </div>
 </div>
 </div>
 </Popup>
 </Marker>
 );
 })}
 </>
 )}
 </LazyMapCanvas>
 </Suspense>
 <div className="mt-3 flex items-center justify-center gap-6 text-xs">
 <div className="flex items-center gap-2">
 <div className="w-3 h-3 rounded-full bg-danger-strong border-2 border-white"></div>
 <span className="text-subtle">{t('guide.border.highTraffic')}</span>
 </div>
 <div className="flex items-center gap-2">
 <div className="w-3 h-3 rounded-full bg-warning-strong border-2 border-white"></div>
 <span className="text-subtle">{t('guide.border.mediumTraffic')}</span>
 </div>
 <div className="flex items-center gap-2">
 <div className="w-3 h-3 rounded-full bg-success-strong border-2 border-white"></div>
 <span className="text-subtle">{t('guide.border.lowTrafficLabel')}</span>
 </div>
 </div>
 </div>

 {/* Border Crossings Grid */}
 <div className="grid md:grid-cols-2 gap-4">
 {filteredBorderCrossings.map((border, idx) => {
 const isRecommended = 
 (selectedTime === 'morning' && parseWaitBound(border.avgWaitMorning, 1) <= 8) ||
 (selectedTime === 'evening' && parseWaitBound(border.avgWaitEvening, 1) <= 12) ||
 (selectedTime === 'night' && border.hours === '24h' && border.traffic === 'low');

 return (
 <div 
 key={idx} 
 className={`bg-surface rounded-2xl border-2 p-5 hover:shadow-lg transition-[color,background-color,border-color,box-shadow] ${isRecommended ? 'border-success ring-2 ring-success/20' : 'border-edge'}`}
 >
 {isRecommended && (
 <div className="mb-3 px-3 py-1.5 bg-success-strong text-on-accent text-xs font-bold rounded-full inline-flex items-center gap-1.5">
  {t('guide.border.recommendedFor')} {selectedTime === 'morning' ? t('guide.border.morning') : selectedTime === 'evening' ? t('guide.border.evening') : t('guide.border.night')}
 </div>
 )}
 
 <div className="flex items-center gap-3 mb-3">
 <div className={`p-2 rounded-lg ${border.traffic === 'high' ? 'bg-danger-strong' : border.traffic === 'medium' ? 'bg-warning-strong' : 'bg-success-strong'}`}>
 <Navigation className="text-on-accent" size={18} />
 </div>
 <div className="flex-1">
 <a
  href={`/traffico-dogane/${border.slug}/oggi/`}
  aria-label={`Vai alla pagina del valico ${border.name}`}
  className="text-lg font-bold font-display text-strong hover:text-accent transition-colors no-underline"
 >
  {border.name}
 </a>
 <p className="text-sm text-muted"> {border.foreignSide}</p>
 </div>
 </div>

 <div className="space-y-2">
 <div className="flex items-center justify-between">
 <span className="text-sm text-subtle">{t('guide.municipalities.detail.currentWait')}</span>
 <span className="text-sm font-bold text-strong">{border.waitNow}</span>
 </div>
 <div className="flex items-center justify-between">
 <span className="text-sm text-subtle">{t('guide.border.waitMorning')} (7-9)</span>
 <span className={`text-sm font-bold ${selectedTime === 'morning' ? 'text-warning' : 'text-subtle'}`}>{border.avgWaitMorning ?? 'n.d.'}</span>
 </div>
 <div className="flex items-center justify-between">
 <span className="text-sm text-subtle">{t('guide.border.waitEvening')} (17-19)</span>
 <span className={`text-sm font-bold ${selectedTime === 'evening' ? 'text-accent' : 'text-subtle'}`}>{border.avgWaitEvening ?? 'n.d.'}</span>
 </div>
 <div className="pt-2 border-t border-edge">
 <div className="text-sm text-muted mb-1">{t('guide.border.openingHours')}</div>
 <div className={`text-sm font-semibold ${border.hours === '24h' ? 'text-success' : 'text-warning'}`}>{t(border.hours)}</div>
 </div>
 <div className="pt-2 border-t border-edge">
 <div className="text-sm text-muted mb-1">{t('guide.border.peakHours')}</div>
 <div className="text-xs font-semibold text-strong">{border.peak ? t(border.peak) : 'n.d.'}</div>
 </div>
 <div className="p-2.5 bg-neutral-subtle rounded-lg border border-neutral-border">
 <div className="text-xs text-neutral">
 <strong>{t('guide.border.tip')}:</strong> {t(border.tips)}
 </div>
 </div>
 <a
  href={`https://www.google.com/maps/search/?api=1&query=${border.lat},${border.lng}`}
  target="_blank"
  rel="noopener noreferrer"
  aria-label={`Apri ${border.name} su Google Maps`}
  className="mt-1 flex items-center justify-center gap-1.5 w-full py-2 bg-surface-raised text-subtle rounded-lg text-xs font-semibold hover:text-strong hover:bg-surface-alt transition-colors no-underline border border-edge"
 >
  <MapPin size={12} aria-hidden="true" />
  Apri su Google Maps
 </a>
 </div>
 </div>
 );
 })}
 </div>

 <InfoCard icon={Clock} title={t('guide.border.travelTimes')} color="blue">
 <div className="grid sm:grid-cols-2 gap-3">
 <div className="p-3 bg-surface-alt rounded-lg">
 <div className="text-sm text-muted mb-1">Como → Lugano</div>
 <div className="text-lg font-bold text-accent">25-40 min</div>
 </div>
 <div className="p-3 bg-surface-alt rounded-lg">
 <div className="text-sm text-muted mb-1">Varese → Mendrisio</div>
 <div className="text-lg font-bold text-accent">20-35 min</div>
 </div>
 <div className="p-3 bg-surface-alt rounded-lg">
 <div className="text-sm text-muted mb-1">Varese → Lugano</div>
 <div className="text-lg font-bold text-accent">30-45 min</div>
 </div>
 <div className="p-3 bg-surface-alt rounded-lg">
 <div className="text-sm text-muted mb-1">Milano → Lugano</div>
 <div className="text-lg font-bold text-accent">60-90 min</div>
 </div>
 </div>
 <p className="text-sm text-muted mt-3">
 * {t('guide.border.travelTimesNote')}
 </p>
 </InfoCard>

 <InfoCard icon={Car} title={t('guide.border.commutingTips')} color="purple">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.border.tip1Title')}:</strong> {t('guide.border.tip1')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.border.tip2Title')}:</strong> {t('guide.border.tip2')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.border.tip3Title')}:</strong> {t('guide.border.tip3')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.border.tip4Title')}:</strong> {t('guide.border.tip4')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.border.tip5Title')}:</strong> {t('guide.border.tip5')}</span>
 </li>
 </ul>
 </InfoCard>
 </div>
 )}

 {activeSection === 'living-ch' && (
 <div className="space-y-6 animate-fade-in">
 <SectionHeader 
 icon={Home} 
 title={t('guide.livingCH.title')} 
 subtitle={t('guide.livingCH.subtitle')}
 />

 <div className="grid md:grid-cols-2 gap-6">
 <InfoCard icon={FileText} title={t('guide.livingCH.documentsTitle')} color="blue">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.doc1Title')}:</strong> {t('guide.livingCH.doc1')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.doc2Title')}:</strong> {t('guide.livingCH.doc2')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.doc3Title')}:</strong> {t('guide.livingCH.doc3')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.doc4Title')}:</strong> {t('guide.livingCH.doc4')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.doc5Title')}:</strong> {t('guide.livingCH.doc5')}</span>
 </li>
 </ul>
 </InfoCard>

 <InfoCard icon={Shield} title={t('guide.livingCH.insuranceTitle')} color="purple">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <div>
 <strong>{t('guide.livingCH.ins1Title')}:</strong>
 <div className="text-xs mt-1">{t('guide.livingCH.ins1')}</div>
 </div>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <div>
 <strong>{t('guide.livingCH.ins2Title')}:</strong>
 <div className="text-xs mt-1">{t('guide.livingCH.ins2')}</div>
 </div>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <div>
 <strong>{t('guide.livingCH.ins3Title')}:</strong>
 <div className="text-xs mt-1">{t('guide.livingCH.ins3')}</div>
 </div>
 </li>
 </ul>
 </InfoCard>

 <InfoCard icon={Briefcase} title={t('guide.livingCH.prosTitle')} color="green">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.pro1Title')}:</strong> {t('guide.livingCH.pro1')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.pro2Title')}:</strong> {t('guide.livingCH.pro2')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.pro3Title')}:</strong> {t('guide.livingCH.pro3')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.pro4Title')}:</strong> {t('guide.livingCH.pro4')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.pro5Title')}:</strong> {t('guide.livingCH.pro5')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.pro6Title')}:</strong> {t('guide.livingCH.pro6')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.pro7Title')}:</strong> {t('guide.livingCH.pro7')}</span>
 </li>
 </ul>
 </InfoCard>

 <InfoCard icon={AlertCircle} title={t('guide.livingCH.consTitle')} color="orange">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.con1Title')}:</strong> {t('guide.livingCH.con1')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.con2Title')}:</strong> {t('guide.livingCH.con2')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.con3Title')}:</strong> {t('guide.livingCH.con3')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.con4Title')}:</strong> {t('guide.livingCH.con4')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.con5Title')}:</strong> {t('guide.livingCH.con5')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingCH.con6Title')}:</strong> {t('guide.livingCH.con6')}</span>
 </li>
 </ul>
 </InfoCard>
 </div>

 <div className="grid md:grid-cols-1 gap-6">
 <InfoCard icon={Euro} title={t('guide.livingCH.investTitle')} color="teal">
 <div className="space-y-4">
 <div className="p-4 bg-success-subtle rounded-xl border-2 border-success-border">
 <div className="flex items-center gap-2 mb-2">
 <CheckCircle2 size={18} className="text-success" />
 <strong className="text-success">{t('guide.livingCH.capitalGainTitle')}</strong>
 </div>
 <p className="text-sm text-body mb-2">
 {t('guide.livingCH.capitalGainDesc')}
 </p>
 <p className="text-sm text-subtle">
  {t('guide.livingCH.capitalGainNote')}
 </p>
 </div>

 <div className="p-4 bg-warning-subtle rounded-xl border-2 border-warning-border">
 <div className="flex items-center gap-2 mb-2">
 <AlertCircle size={18} className="text-warning" />
 <strong className="text-warning">{t('guide.livingCH.wealthTaxTitle')}</strong>
 </div>
 <p className="text-sm text-body mb-2">
 {t('guide.livingCH.wealthTaxDesc')}
 </p>
 <div className="text-xs space-y-1 text-subtle mb-3">
 <div className="flex items-start gap-2">
 <BarChart3 size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
 <span><strong>{t('guide.livingCH.wealthTaxRate')}:</strong> {t('guide.livingCH.wealthTaxRateDesc')}</span>
 </div>
 <div className="flex items-start gap-2">
 <Briefcase size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
 <span><strong>{t('guide.livingCH.wealthTaxExemption')}:</strong> {t('guide.livingCH.wealthTaxExemptionDesc')}</span>
 </div>
 <div className="flex items-start gap-2">
 <Calculator size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
 <span><strong>{t('guide.livingCH.wealthTaxExample')}:</strong> {t('guide.livingCH.wealthTaxExampleDesc')}</span>
 </div>
 </div>
 
 {/* Ticino progressive brackets table */}
 <div className="mt-3 p-3 bg-surface/50 rounded-lg border border-warning-border">
 <p className="text-xs font-bold text-warning mb-2">{t('guide.livingCH.wealthTaxBrackets')}</p>
 <div className="grid grid-cols-2 gap-1 text-xs">
 <span className="font-semibold text-body">{t('guide.livingCH.wealthBracketRange')}</span>
 <span className="font-semibold text-body">{t('guide.livingCH.wealthBracketRate')}</span>
 <span className="text-subtle">CHF 0 – 200.000</span>
 <span className="text-success">0‰ ({t('guide.livingCH.wealthExempt')})</span>
 <span className="text-subtle">CHF 200.001 – 300.000</span>
 <span className="text-subtle">~1,5‰</span>
 <span className="text-subtle">CHF 300.001 – 500.000</span>
 <span className="text-subtle">~2,0‰</span>
 <span className="text-subtle">CHF 500.001 – 1.000.000</span>
 <span className="text-subtle">~2,5‰</span>
 <span className="text-subtle">CHF 1.000.001+</span>
 <span className="text-subtle">~3,0‰</span>
 </div>
 </div>

 <div className="mt-3 text-sm text-muted space-y-1">
 <p><strong>{t('guide.livingCH.wealthTaxableAssets')}:</strong> {t('guide.livingCH.wealthTaxableAssetsDesc')}</p>
 <p><strong>{t('guide.livingCH.wealthPermitB')}:</strong> {t('guide.livingCH.wealthPermitBDesc')}</p>
 </div>
 </div>
 </div>
 </InfoCard>

 <InfoCard icon={ShoppingCart} title={t('guide.livingCH.taxFreeTitle')} color="purple">
 <div className="space-y-4">
 <div className="p-4 bg-accent-subtle rounded-xl border-2 border-accent-border">
 <div className="flex items-center gap-2 mb-2">
 <CheckCircle2 size={18} className="text-accent" />
 <strong className="text-accent">{t('guide.livingCH.taxFreeRight')}</strong>
 </div>
 <p className="text-sm text-body mb-3">
 {t('guide.livingCH.taxFreeDesc')}
 </p>
 <div className="space-y-2 text-xs text-subtle">
 <div className="flex items-start gap-2">
 <Tag size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
 <div>
 <strong>{t('guide.livingCH.taxFreeMin')}:</strong> {t('guide.livingCH.taxFreeMinDesc')}
 </div>
 </div>
 <div className="flex items-start gap-2">
 <FileText size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
 <div>
 <strong>{t('guide.livingCH.taxFreeProcedure')}:</strong> {t('guide.livingCH.taxFreeProcedureDesc')}
 </div>
 </div>
 <div className="flex items-start gap-2">
 <Euro size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
 <div>
 <strong>{t('guide.livingCH.taxFreeRefund')}:</strong> {t('guide.livingCH.taxFreeRefundDesc')}
 </div>
 </div>
 <div className="flex items-start gap-2">
 <Clock size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
 <div>
 <strong>{t('guide.livingCH.taxFreeTiming')}:</strong> {t('guide.livingCH.taxFreeTimingDesc')}
 </div>
 </div>
 </div>
 </div>

 <div className="p-4 bg-accent-subtle rounded-xl border border-accent-border">
 <div className="text-xs space-y-2 text-accent">
 <p className="flex items-center gap-1"><Lightbulb size={12} aria-hidden="true" /><strong>{t('guide.livingCH.taxFreeTipsTitle')}:</strong></p>
 <ul className="space-y-1 ml-4">
 <li>• {t('guide.livingCH.taxFreeTip1')}</li>
 <li>• {t('guide.livingCH.taxFreeTip2')}</li>
 <li>• {t('guide.livingCH.taxFreeTip3')}</li>
 <li>• {t('guide.livingCH.taxFreeTip4')}</li>
 <li>• {t('guide.livingCH.taxFreeTip5')}</li>
 </ul>
 </div>
 </div>
 </div>
 </InfoCard>
 </div>

 {/* Religious Places in Ticino */}
 <InfoCard icon={Landmark} title={t('guide.livingCH.religiousTitle')} color="purple">
 <div className="space-y-4">
 <p className="text-sm text-body">{t('guide.livingCH.religiousIntro')}</p>

 {/* Catholic */}
 <div>
 <h4 className="font-bold text-sm text-accent mb-2">{t('guide.livingCH.catholicTitle')}</h4>
 <ul className="space-y-2">
 {(['catholic1', 'catholic2', 'catholic3', 'catholic4', 'catholic5', 'catholic6'] as const).map((k) => (
 <li key={k} className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span className="text-sm"><strong>{t(`guide.livingCH.${k}Name`)}:</strong> {t(`guide.livingCH.${k}Desc`)}</span>
 </li>
 ))}
 </ul>
 </div>

 {/* Protestant / Reformed */}
 <div>
 <h4 className="font-bold text-sm text-accent mb-2">{t('guide.livingCH.protestantTitle')}</h4>
 <ul className="space-y-2">
 {(['protestant1', 'protestant2', 'protestant3'] as const).map((k) => (
 <li key={k} className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span className="text-sm"><strong>{t(`guide.livingCH.${k}Name`)}:</strong> {t(`guide.livingCH.${k}Desc`)}</span>
 </li>
 ))}
 </ul>
 </div>

 {/* Other religions */}
 <div>
 <h4 className="font-bold text-sm text-success mb-2">{t('guide.livingCH.otherReligionsTitle')}</h4>
 <ul className="space-y-2">
 {(['otherRel1', 'otherRel2', 'otherRel3'] as const).map((k) => (
 <li key={k} className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-success flex-shrink-0 mt-0.5" />
 <span className="text-sm"><strong>{t(`guide.livingCH.${k}Name`)}:</strong> {t(`guide.livingCH.${k}Desc`)}</span>
 </li>
 ))}
 </ul>
 </div>

 {/* SEO content */}
 <div className="p-4 bg-accent-subtle rounded-xl border border-accent-border">
 <p className="text-xs text-accent leading-relaxed">
 {t('guide.livingCH.religiousSeo')}
 </p>
 </div>
 </div>
 </InfoCard>
 </div>
 )}

 {activeSection === 'living-it' && (
 <div className="space-y-6 animate-fade-in">
 <SectionHeader 
 icon={Users} 
 title={t('guide.livingIT.title')} 
 subtitle={t('guide.livingIT.subtitle')}
 />

 <div className="grid md:grid-cols-2 gap-6">
 <InfoCard icon={FileText} title={t('guide.livingIT.documentsTitle')} color="blue">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.doc1Title')}:</strong> {t('guide.livingIT.doc1')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.doc2Title')}:</strong> {t('guide.livingIT.doc2')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.doc3Title')}:</strong> {t('guide.livingIT.doc3')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.doc4Title')}:</strong> {t('guide.livingIT.doc4')}</span>
 </li>
 </ul>
 </InfoCard>

 <InfoCard icon={Heart} title={t('guide.livingIT.healthTitle')} color="purple">
 <div className="space-y-3">
 <div>
 <strong className="text-accent">{t('guide.livingIT.healthOpt1')}</strong>
 <div className="text-xs mt-1">{t('guide.livingIT.healthOpt1Desc')}</div>
 </div>
 <div>
 <strong className="text-success">{t('guide.livingIT.healthOpt2')}</strong>
 <div className="text-xs mt-1">{t('guide.livingIT.healthOpt2Desc')}</div>
 </div>
 <div className="p-3 bg-accent-subtle rounded-lg text-xs text-accent">
  {t('guide.livingIT.healthTip')}
 </div>
 </div>
 </InfoCard>

 <InfoCard icon={Briefcase} title={t('guide.livingIT.prosTitle')} color="green">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.pro1Title')}:</strong> {t('guide.livingIT.pro1')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.pro2Title')}:</strong> {t('guide.livingIT.pro2')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.pro3Title')}:</strong> {t('guide.livingIT.pro3')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.pro4Title')}:</strong> {t('guide.livingIT.pro4')}</span>
 </li>
 <li className="flex items-start gap-2">
 <CheckCircle2 size={16} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.pro5Title')}:</strong> {t('guide.livingIT.pro5')}</span>
 </li>
 </ul>
 </InfoCard>

 <InfoCard icon={AlertCircle} title={t('guide.livingIT.consTitle')} color="orange">
 <ul className="space-y-2">
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.con1Title')}:</strong> {t('guide.livingIT.con1')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.con2Title')}:</strong> {t('guide.livingIT.con2')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.con3Title')}:</strong> {t('guide.livingIT.con3')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.con4Title')}:</strong> {t('guide.livingIT.con4')}</span>
 </li>
 <li className="flex items-start gap-2">
 <AlertCircle size={16} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.livingIT.con5Title')}:</strong> {t('guide.livingIT.con5')}</span>
 </li>
 </ul>
 </InfoCard>
 </div>

 <div className="bg-gradient-to-br from-info-subtle to-success-subtle rounded-2xl border-2 border-info-border p-6">
 <div className="flex items-start gap-3">
 <Info size={24} className="text-info flex-shrink-0" />
 <div className="space-y-3 text-xs text-info">
 <p className="font-bold">{t('guide.livingIT.checklistTitle')}</p>
 <div className="grid sm:grid-cols-2 gap-2 text-xs">
 <div className="flex items-center gap-2">
 <CheckCircle2 size={14} className="text-info" />
 <span>{t('guide.livingIT.check1')}</span>
 </div>
 <div className="flex items-center gap-2">
 <CheckCircle2 size={14} className="text-info" />
 <span>{t('guide.livingIT.check2')}</span>
 </div>
 <div className="flex items-center gap-2">
 <CheckCircle2 size={14} className="text-info" />
 <span>{t('guide.livingIT.check3')}</span>
 </div>
 <div className="flex items-center gap-2">
 <CheckCircle2 size={14} className="text-info" />
 <span>{t('guide.livingIT.check4')}</span>
 </div>
 <div className="flex items-center gap-2">
 <CheckCircle2 size={14} className="text-info" />
 <span>{t('guide.livingIT.check5')}</span>
 </div>
 <div className="flex items-center gap-2">
 <CheckCircle2 size={14} className="text-info" />
 <span>{t('guide.livingIT.check6')}</span>
 </div>
 </div>
 </div>
 </div>
 </div>

 {/* Religious Places in Italian border region */}
 <InfoCard icon={Landmark} title={t('guide.livingIT.religiousTitle')} color="purple">
 <div className="space-y-4">
 <p className="text-sm text-body">{t('guide.livingIT.religiousIntro')}</p>

 {/* Catholic */}
 <div>
 <h4 className="font-bold text-sm text-accent mb-2">{t('guide.livingIT.catholicTitle')}</h4>
 <ul className="space-y-2">
 {(['catholic1', 'catholic2', 'catholic3', 'catholic4', 'catholic5', 'catholic6'] as const).map((k) => (
 <li key={k} className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span className="text-sm"><strong>{t(`guide.livingIT.${k}Name`)}:</strong> {t(`guide.livingIT.${k}Desc`)}</span>
 </li>
 ))}
 </ul>
 </div>

 {/* Protestant / Evangelical */}
 <div>
 <h4 className="font-bold text-sm text-accent mb-2">{t('guide.livingIT.protestantTitle')}</h4>
 <ul className="space-y-2">
 {(['protestant1', 'protestant2'] as const).map((k) => (
 <li key={k} className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span className="text-sm"><strong>{t(`guide.livingIT.${k}Name`)}:</strong> {t(`guide.livingIT.${k}Desc`)}</span>
 </li>
 ))}
 </ul>
 </div>

 {/* Other religions */}
 <div>
 <h4 className="font-bold text-sm text-success mb-2">{t('guide.livingIT.otherReligionsTitle')}</h4>
 <ul className="space-y-2">
 {(['otherRel1', 'otherRel2', 'otherRel3'] as const).map((k) => (
 <li key={k} className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-success flex-shrink-0 mt-0.5" />
 <span className="text-sm"><strong>{t(`guide.livingIT.${k}Name`)}:</strong> {t(`guide.livingIT.${k}Desc`)}</span>
 </li>
 ))}
 </ul>
 </div>

 {/* SEO content */}
 <div className="p-4 bg-accent-subtle rounded-xl border border-accent-border">
 <p className="text-xs text-accent leading-relaxed">
 {t('guide.livingIT.religiousSeo')}
 </p>
 </div>
 </div>
 </InfoCard>
 </div>
 )}

 {activeSection === 'calendar' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[600px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <TaxCalendar initialTab="fiscal" />
 </Suspense>
 </div>
 )}

 {activeSection === 'holidays' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[600px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <TaxCalendar initialTab="holidays" />
 </Suspense>
 </div>
 )}

 {activeSection === 'permits' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[600px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <WorkPermitsGuide />
 </Suspense>
 </div>
 )}

 {activeSection === 'companies' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[400px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <TicinoCompanies />
 </Suspense>
 </div>
 )}

 {activeSection === 'places' && (
 <div className="space-y-6 animate-fade-in">
 <SectionHeader 
 icon={Mountain} 
 title={t('guide.places.title')} 
 subtitle={t('guide.places.subtitle')}
 />

 {/* Natura e Montagne */}
 <div className="grid md:grid-cols-2 gap-6">
 <InfoCard icon={Mountain} title={t('guide.places.natureTitle')} color="green">
 <div className="space-y-4">
 <div className="p-3 bg-success-subtle rounded-xl">
 <img src="/images/places/monte-san-salvatore.webp" alt="Monte San Salvatore" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-success mb-1"> Monte San Salvatore</div>
 <p className="text-xs">{t('guide.places.sanSalvatore')}</p>
 <div className="mt-2 flex items-center gap-2 text-xs text-muted">
 <MapPin size={12} /> Lugano · <Clock size={12} />{t('guide.places.funicular')}: 12 min
 </div>
 </div>
 <div className="p-3 bg-success-subtle rounded-xl">
 <img src="/images/places/monte-bre.webp" alt="Monte Brè" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-success mb-1"> Monte Brè</div>
 <p className="text-xs">{t('guide.places.monteBreDesc')}</p>
 <div className="mt-2 flex items-center gap-2 text-xs text-muted">
 <MapPin size={12} /> Lugano · <Clock size={12} />{t('guide.places.funicular')}: 15 min
 </div>
 </div>
 <div className="p-3 bg-success-subtle rounded-xl">
 <img src="/images/places/monte-generoso.webp" alt="Monte Generoso" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-success mb-1"> Monte Generoso</div>
 <p className="text-xs">{t('guide.places.monteGeneroso')}</p>
 <div className="mt-2 flex items-center gap-2 text-xs text-muted">
 <MapPin size={12} /> Capolago · <Clock size={12} />{t('guide.places.cograil')}: 40 min
 </div>
 </div>
 <div className="p-3 bg-success-subtle rounded-xl">
 <img src="/images/places/gandria.webp" alt="Sentiero dell'Olivo" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-success mb-1"> Sentiero dell'Olivo</div>
 <p className="text-xs">{t('guide.places.sentieroOlivo')}</p>
 <div className="mt-2 flex items-center gap-2 text-xs text-muted">
 <MapPin size={12} /> Gandria-Castagnola · <Clock size={12} /> ~2h
 </div>
 </div>
 </div>
 </InfoCard>

 <InfoCard icon={Heart} title={t('guide.places.lakesTitle')} color="blue">
 <div className="space-y-4">
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/lago-lugano.webp" alt="Lago di Lugano" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> Lago di Lugano (Ceresio)</div>
 <p className="text-xs">{t('guide.places.lagoCeresio')}</p>
 <div className="mt-2 flex items-center gap-2 text-xs text-muted">
 <Navigation size={12} />{t('guide.places.lakeActivities')}
 </div>
 </div>
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/ascona.webp" alt="Lago Maggiore" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> Lago Maggiore</div>
 <p className="text-xs">{t('guide.places.lagoMaggiore')}</p>
 <div className="mt-2 flex items-center gap-2 text-xs text-muted">
 <Navigation size={12} /> Locarno, Ascona, Brissago
 </div>
 </div>
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/foroglio.webp" alt="Cascata di Foroglio" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> Cascata di Foroglio</div>
 <p className="text-xs">{t('guide.places.foroglio')}</p>
 <div className="mt-2 flex items-center gap-2 text-xs text-muted">
 <MapPin size={12} /> Val Bavona · <Clock size={12} /> ~1.5h {t('guide.places.fromLugano')}
 </div>
 </div>
 </div>
 </InfoCard>
 </div>

 {/* Città e Cultura */}
 <div className="grid md:grid-cols-2 gap-6">
 <InfoCard icon={Building2} title={t('guide.places.citiesTitle')} color="purple">
 <div className="space-y-4">
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/lugano-view.webp" alt="Lugano" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> Lugano</div>
 <p className="text-xs">{t('guide.places.luganoDesc')}</p>
 </div>
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/locarno.webp" alt="Locarno & Ascona" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> Locarno & Ascona</div>
 <p className="text-xs">{t('guide.places.locarnoDesc')}</p>
 </div>
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/bellinzona.webp" alt="Bellinzona" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> Bellinzona</div>
 <p className="text-xs">{t('guide.places.bellinzonaDesc')}</p>
 </div>
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/mendrisio.webp" alt="Mendrisio" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> Mendrisio</div>
 <p className="text-xs">{t('guide.places.mendrisioDesc')}</p>
 </div>
 </div>
 </InfoCard>

 <InfoCard icon={Landmark} title={t('guide.places.cultureTitle')} color="orange">
 <div className="space-y-4">
 <div className="p-3 bg-warning-subtle rounded-xl">
 <img src="/images/places/film-festival.webp" alt="Film Festival Locarno" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-warning mb-1"> Film Festival Locarno</div>
 <p className="text-xs">{t('guide.places.filmFestival')}</p>
 <div className="mt-1 text-xs text-muted">{t('guide.places.august')}</div>
 </div>
 <div className="p-3 bg-warning-subtle rounded-xl">
 <img src="/images/places/lac-lugano.webp" alt="LAC Lugano Arte e Cultura" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-warning mb-1"> LAC Lugano Arte e Cultura</div>
 <p className="text-xs">{t('guide.places.lacDesc')}</p>
 </div>
 <div className="p-3 bg-warning-subtle rounded-xl">
 <img src="/images/places/castelgrande.webp" alt="Castelli di Bellinzona" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-warning mb-1"> Castelli di Bellinzona</div>
 <p className="text-xs">{t('guide.places.castelliDesc')}</p>
 </div>
 <div className="p-3 bg-warning-subtle rounded-xl">
 <div className="font-bold text-warning mb-1"> Grotti ticinesi</div>
 <p className="text-xs">{t('guide.places.grottiDesc')}</p>
 </div>
 </div>
 </InfoCard>
 </div>

 {/* Attività e Famiglie */}
 <div className="grid md:grid-cols-2 gap-6">
 <InfoCard icon={Users} title={t('guide.places.familyTitle')} color="teal">
 <div className="space-y-4">
 <div className="p-3 bg-info-subtle rounded-xl">
 <img src="/images/places/swissminiatur.webp" alt="Swissminiatur" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-info mb-1"> Swissminiatur</div>
 <p className="text-xs">{t('guide.places.swissminiatur')}</p>
 <div className="mt-1 text-xs text-muted"><MapPin size={12} className="inline" /> Melide ·  CHF 19/adulto</div>
 </div>
 <div className="p-3 bg-info-subtle rounded-xl">
 <div className="font-bold text-info mb-1"> Parco Civico Lugano</div>
 <p className="text-xs">{t('guide.places.parcoCivico')}</p>
 <div className="mt-1 text-xs text-muted"><MapPin size={12} className="inline" /> Lugano ·  {t('guide.places.free')}</div>
 </div>
 <div className="p-3 bg-info-subtle rounded-xl">
 <div className="font-bold text-info mb-1"> Lido di Lugano</div>
 <p className="text-xs">{t('guide.places.lidoLugano')}</p>
 <div className="mt-1 text-xs text-muted"><MapPin size={12} className="inline" /> Lugano ·  CHF 10/adulto</div>
 </div>
 <div className="p-3 bg-info-subtle rounded-xl">
 <div className="font-bold text-info mb-1"> Ferrovia Monte Generoso</div>
 <p className="text-xs">{t('guide.places.ferroviaGeneroso')}</p>
 <div className="mt-1 text-xs text-muted"><MapPin size={12} className="inline" /> Capolago ·  CHF 70/A-R</div>
 </div>
 </div>
 </InfoCard>

 <InfoCard icon={ShoppingCart} title={t('guide.places.shoppingTitle')} color="blue">
 <div className="space-y-4">
 <div className="p-3 bg-accent-subtle rounded-xl">
 <img src="/images/places/foxtown.webp" alt="FoxTown Factory Stores" className="w-full h-32 object-cover rounded-lg mb-2" loading="lazy" width={400} height={128} />
 <div className="font-bold text-accent mb-1"> FoxTown Factory Stores</div>
 <p className="text-xs">{t('guide.places.foxtown')}</p>
 <div className="mt-1 text-xs text-muted"><MapPin size={12} className="inline" /> Mendrisio · <Navigation size={12} className="inline" /> 5 min {t('guide.places.fromBorder')}</div>
 </div>
 <div className="p-3 bg-accent-subtle rounded-xl">
 <div className="font-bold text-accent mb-1"> Centro Commerciale Lugano Sud</div>
 <p className="text-xs">{t('guide.places.luganoSud')}</p>
 <div className="mt-1 text-xs text-muted"><MapPin size={12} className="inline" /> Grancia</div>
 </div>
 <div className="p-3 bg-accent-subtle rounded-xl">
 <div className="font-bold text-accent mb-1"> Manor Lugano</div>
 <p className="text-xs">{t('guide.places.manorDesc')}</p>
 <div className="mt-1 text-xs text-muted"><MapPin size={12} className="inline" /> Lugano centro</div>
 </div>
 </div>
 </InfoCard>
 </div>

 {/* Consiglio per frontalieri */}
 <div className="bg-gradient-to-br from-success-subtle to-info-subtle rounded-2xl border-2 border-success-border p-6">
 <div className="flex items-start gap-3">
 <Info size={24} className="text-success flex-shrink-0" />
 <div className="space-y-3 text-sm text-success">
 <p className="font-bold">{t('guide.places.tipTitle')}</p>
 <ul className="space-y-1 text-xs">
 <li>• {t('guide.places.tip1')}</li>
 <li>• {t('guide.places.tip2')}</li>
 <li>• {t('guide.places.tip3')}</li>
 <li>• {t('guide.places.tip4')}</li>
 </ul>
 </div>
 </div>
 </div>
 </div>
 )}

 {activeSection === 'schools' && (
 <div className="space-y-6 animate-fade-in">
 <SectionHeader 
 icon={GraduationCap} 
 title={t('guide.schools.title')} 
 subtitle={t('guide.schools.subtitle')}
 />

 {/* Panoramica sistema scolastico */}
 <div className="bg-gradient-to-br from-warning-subtle to-warning-subtle rounded-2xl border-2 border-warning-border p-6">
 <div className="flex items-start gap-3">
 <Info size={24} className="text-warning flex-shrink-0" />
 <div className="text-sm text-warning">
 <p className="font-bold mb-2">{t('guide.schools.overviewTitle')}</p>
 <p className="text-xs">{t('guide.schools.overviewDesc')}</p>
 </div>
 </div>
 </div>

 {/* Nido (0-3 anni) */}
 <InfoCard icon={Baby} title={t('guide.schools.nidoTitle')} color="purple">
 <div className="space-y-4">
 <div className="p-4 bg-accent-subtle rounded-xl border border-accent-border">
 <div className="grid sm:grid-cols-3 gap-3 mb-3">
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.age')}</div>
 <div className="font-bold text-accent">0-3 {t('guide.schools.years')}</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.cost')}</div>
 <div className="font-bold text-accent">CHF 1'200-2'500/{t('guide.schools.month')}</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.hours')}</div>
 <div className="font-bold text-accent">7:00-18:30</div>
 </div>
 </div>
 <p className="text-xs">{t('guide.schools.nidoDesc')}</p>
 </div>
 <div className="text-xs space-y-2">
 <p className="font-bold text-body">{t('guide.schools.nearBorderTitle')}:</p>
 <div className="grid sm:grid-cols-2 gap-2">
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Chiasso/Mendrisio:</strong> {t('guide.schools.nidoChiasso')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Stabio/Ligornetto:</strong> {t('guide.schools.nidoStabio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Ponte Tresa/Agno:</strong> {t('guide.schools.nidoPonteTresa')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Lugano centro:</strong> {t('guide.schools.nidoLugano')}</span>
 </div>
 </div>
 </div>
 </div>
 </InfoCard>

 {/* Scuola dell'infanzia (3-6 anni) */}
 <InfoCard icon={Heart} title={t('guide.schools.kindergartenTitle')} color="green">
 <div className="space-y-4">
 <div className="p-4 bg-success-subtle rounded-xl border border-success-border">
 <div className="grid sm:grid-cols-3 gap-3 mb-3">
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.age')}</div>
 <div className="font-bold text-success">3-6 {t('guide.schools.years')}</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.cost')}</div>
 <div className="font-bold text-success">{t('guide.schools.free')} (pubblica)</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.hours')}</div>
 <div className="font-bold text-success">8:30-15:30</div>
 </div>
 </div>
 <p className="text-xs">{t('guide.schools.kindergartenDesc')}</p>
 </div>
 <div className="text-xs space-y-2">
 <p className="font-bold text-body">{t('guide.schools.nearBorderTitle')}:</p>
 <div className="grid sm:grid-cols-2 gap-2">
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>Chiasso:</strong> {t('guide.schools.kindergartenChiasso')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>Mendrisio:</strong> {t('guide.schools.kindergartenMendrisio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>Stabio:</strong> {t('guide.schools.kindergartenStabio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-success flex-shrink-0 mt-0.5" />
 <span><strong>Balerna:</strong> {t('guide.schools.kindergartenBalerna')}</span>
 </div>
 </div>
 </div>
 </div>
 </InfoCard>

 {/* Scuola elementare (6-11 anni) */}
 <InfoCard icon={BookOpen} title={t('guide.schools.primaryTitle')} color="blue">
 <div className="space-y-4">
 <div className="p-4 bg-accent-subtle rounded-xl border border-accent-border">
 <div className="grid sm:grid-cols-3 gap-3 mb-3">
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.age')}</div>
 <div className="font-bold text-accent">6-11 {t('guide.schools.years')}</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.cost')}</div>
 <div className="font-bold text-accent">{t('guide.schools.free')} (pubblica)</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.hours')}</div>
 <div className="font-bold text-accent">8:15-15:45</div>
 </div>
 </div>
 <p className="text-xs">{t('guide.schools.primaryDesc')}</p>
 </div>
 <div className="text-xs space-y-2">
 <p className="font-bold text-body">{t('guide.schools.nearBorderTitle')}:</p>
 <div className="grid sm:grid-cols-2 gap-2">
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Chiasso:</strong> {t('guide.schools.primaryChiasso')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Mendrisio:</strong> {t('guide.schools.primaryMendrisio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Stabio/Ligornetto:</strong> {t('guide.schools.primaryStabio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <span><strong>Balerna/Novazzano:</strong> {t('guide.schools.primaryBalerna')}</span>
 </div>
 </div>
 </div>
 </div>
 </InfoCard>

 {/* Scuola media (11-15 anni) */}
 <InfoCard icon={GraduationCap} title={t('guide.schools.middleTitle')} color="orange">
 <div className="space-y-4">
 <div className="p-4 bg-warning-subtle rounded-xl border border-warning-border">
 <div className="grid sm:grid-cols-3 gap-3 mb-3">
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.age')}</div>
 <div className="font-bold text-warning">11-15 {t('guide.schools.years')}</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.cost')}</div>
 <div className="font-bold text-warning">{t('guide.schools.free')} (pubblica)</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.hours')}</div>
 <div className="font-bold text-warning">8:00-16:00</div>
 </div>
 </div>
 <p className="text-xs">{t('guide.schools.middleDesc')}</p>
 </div>
 <div className="text-xs space-y-2">
 <p className="font-bold text-body">{t('guide.schools.nearBorderTitle')}:</p>
 <div className="grid sm:grid-cols-2 gap-2">
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>Chiasso:</strong> {t('guide.schools.middleChiasso')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>Mendrisio:</strong> {t('guide.schools.middleMendrisio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>Stabio:</strong> {t('guide.schools.middleStabio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-warning flex-shrink-0 mt-0.5" />
 <span><strong>Balerna:</strong> {t('guide.schools.middleBalerna')}</span>
 </div>
 </div>
 </div>
 </div>
 </InfoCard>

 {/* Liceo / Scuole superiori (15-19 anni) */}
 <InfoCard icon={Landmark} title={t('guide.schools.highSchoolTitle')} color="teal">
 <div className="space-y-4">
 <div className="p-4 bg-info-subtle rounded-xl border border-info-border">
 <div className="grid sm:grid-cols-3 gap-3 mb-3">
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.age')}</div>
 <div className="font-bold text-info">15-19 {t('guide.schools.years')}</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.cost')}</div>
 <div className="font-bold text-info">{t('guide.schools.free')} / CHF 500-1'500</div>
 </div>
 <div className="text-center p-2 bg-surface rounded-lg">
 <div className="text-sm text-muted">{t('guide.schools.hours')}</div>
 <div className="font-bold text-info">8:00-16:30</div>
 </div>
 </div>
 <p className="text-xs">{t('guide.schools.highSchoolDesc')}</p>
 </div>
 <div className="text-xs space-y-2">
 <p className="font-bold text-body">{t('guide.schools.highSchoolTypes')}:</p>
 <div className="grid sm:grid-cols-2 gap-2">
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.schools.liceoTitle')}:</strong> {t('guide.schools.liceoDesc')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.schools.smsTitle')}:</strong> {t('guide.schools.smsDesc')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.schools.scTitle')}:</strong> {t('guide.schools.scDesc')}</span>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>{t('guide.schools.spcTitle')}:</strong> {t('guide.schools.spcDesc')}</span>
 </div>
 </div>
 </div>
 <div className="text-xs space-y-2 mt-3">
 <p className="font-bold text-body">{t('guide.schools.mainHighSchools')}:</p>
 <div className="grid sm:grid-cols-2 gap-2">
 <div className="flex items-start gap-2">
 <MapPin size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>Mendrisio:</strong> {t('guide.schools.highSchoolMendrisio')}</span>
 </div>
 <div className="flex items-start gap-2">
 <MapPin size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>Lugano:</strong> {t('guide.schools.highSchoolLugano')}</span>
 </div>
 <div className="flex items-start gap-2">
 <MapPin size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>Bellinzona:</strong> {t('guide.schools.highSchoolBellinzona')}</span>
 </div>
 <div className="flex items-start gap-2">
 <MapPin size={14} className="text-info flex-shrink-0 mt-0.5" />
 <span><strong>Locarno:</strong> {t('guide.schools.highSchoolLocarno')}</span>
 </div>
 </div>
 </div>
 </div>
 </InfoCard>

 {/* ══════════ ELENCO SCUOLE FILTRABILI ══════════ */}
 <SchoolDirectory t={t} />

 {/* Servizi complementari */}
 <div className="grid md:grid-cols-2 gap-6">
 <InfoCard icon={Clock} title={t('guide.schools.servicesTitle')} color="blue">
 <div className="space-y-3">
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <div>
 <strong>{t('guide.schools.mensa')}:</strong>
 <div className="text-xs mt-1">{t('guide.schools.mensaDesc')}</div>
 </div>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <div>
 <strong>{t('guide.schools.dopoScuola')}:</strong>
 <div className="text-xs mt-1">{t('guide.schools.dopoScuolaDesc')}</div>
 </div>
 </div>
 <div className="flex items-start gap-2">
 <CheckCircle2 size={14} className="text-accent flex-shrink-0 mt-0.5" />
 <div>
 <strong>{t('guide.schools.trasporto')}:</strong>
 <div className="text-xs mt-1">{t('guide.schools.trasportoDesc')}</div>
 </div>
 </div>
 </div>
 </InfoCard>

 <InfoCard icon={Euro} title={t('guide.schools.costsTitle')} color="orange">
 <div className="space-y-3">
 <div className="overflow-x-auto">
 <table className="w-full text-xs">
 <thead>
 <tr className="border-b border-edge">
 <th className="text-left py-2 font-bold">{t('guide.schools.schoolType')}</th>
 <th className="text-right py-2 font-bold">{t('guide.schools.annualCost')}</th>
 </tr>
 </thead>
 <tbody className="divide-y divide-edge">
 <tr>
 <td className="py-2">{t('guide.schools.nidoShort')}</td>
 <td className="py-2 text-right font-bold text-warning">CHF 14'400-30'000</td>
 </tr>
 <tr>
 <td className="py-2">{t('guide.schools.kindergartenShort')}</td>
 <td className="py-2 text-right font-bold text-success">{t('guide.schools.free')}</td>
 </tr>
 <tr>
 <td className="py-2">{t('guide.schools.primaryShort')}</td>
 <td className="py-2 text-right font-bold text-success">{t('guide.schools.free')}</td>
 </tr>
 <tr>
 <td className="py-2">{t('guide.schools.middleShort')}</td>
 <td className="py-2 text-right font-bold text-success">{t('guide.schools.free')}</td>
 </tr>
 <tr>
 <td className="py-2">{t('guide.schools.highSchoolShort')}</td>
 <td className="py-2 text-right font-bold text-accent">{t('guide.schools.free')} / CHF 500-1'500</td>
 </tr>
 <tr>
 <td className="py-2">{t('guide.schools.mensaShort')}</td>
 <td className="py-2 text-right font-bold text-warning">CHF 8-15/{t('guide.schools.perDay')}</td>
 </tr>
 <tr>
 <td className="py-2">{t('guide.schools.dopoScuolaShort')}</td>
 <td className="py-2 text-right font-bold text-warning">CHF 15-30/{t('guide.schools.perDay')}</td>
 </tr>
 </tbody>
 </table>
 </div>
 </div>
 </InfoCard>
 </div>

 {/* Consigli per frontalieri */}
 <div className="bg-gradient-to-br from-warning-subtle to-warning-subtle rounded-2xl border-2 border-warning-border p-6">
 <div className="flex items-start gap-3">
 <AlertCircle size={24} className="text-warning flex-shrink-0" />
 <div className="space-y-3 text-sm text-warning">
 <p className="font-bold">{t('guide.schools.importantTitle')}</p>
 <ul className="space-y-1 text-xs">
 <li>• {t('guide.schools.important1')}</li>
 <li>• {t('guide.schools.important2')}</li>
 <li>• {t('guide.schools.important3')}</li>
 <li>• {t('guide.schools.important4')}</li>
 <li>• {t('guide.schools.important5')}</li>
 </ul>
 <div className="mt-3 p-3 bg-surface/50 rounded-xl text-xs">
 <strong>{t('guide.schools.usefulLinks')}:</strong>
 <div className="mt-2 space-y-1">
 <div>• <a href="https://www4.ti.ch/decs/ds/cosa-offre-la-scuola" target="_blank" rel="noopener noreferrer" className="underline font-semibold">DECS - {t('guide.schools.linkDecs')}</a></div>
 <div>• <a href="https://www.ti.ch/pre-scuola" target="_blank" rel="noopener noreferrer" className="underline font-semibold">{t('guide.schools.linkPreScuola')}</a></div>
 </div>
 </div>
 </div>
 </div>
 </div>
 </div>
 )}

 {activeSection === 'unemployment' && (
 <div className="space-y-6 animate-fade-in">
 <SectionHeader 
 icon={LifeBuoy}
 title={t('guide.unemployment.title')}
 subtitle={t('guide.unemployment.description')}
 />

 {/* Introduction */}
 <InfoCard icon={AlertCircle} title={t('guide.unemployment.intro.title')} color="orange">
 <p className="text-subtle text-sm leading-relaxed mb-3">{t('guide.unemployment.intro.text')}</p>
 <div className="bg-warning-subtle border border-warning-border rounded-xl p-3 text-xs">
 <strong className="text-warning">{t('guide.unemployment.intro.important')}</strong>
 </div>
 </InfoCard>

 {/* Switzerland Unemployment */}
 <InfoCard icon={Shield} title={t('guide.unemployment.ch.title')} color="orange">
 <div className="space-y-4">
 {/* Who is entitled */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <Users size={16} className="text-danger" />{t('guide.unemployment.ch.whoTitle')}
 </h4>
 <ul className="text-sm text-subtle space-y-1.5">
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{t('guide.unemployment.ch.who1')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{t('guide.unemployment.ch.who2')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{t('guide.unemployment.ch.who3')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{t('guide.unemployment.ch.who4')}</li>
 </ul>
 </div>

 {/* Amounts */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <Euro size={16} className="text-danger" />{t('guide.unemployment.ch.amountsTitle')}
 </h4>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
 <div className="bg-danger-subtle rounded-lg p-3">
 <div className="text-2xl font-bold text-danger">70%</div>
 <div className="text-sm text-muted">{t('guide.unemployment.ch.amount70')}</div>
 </div>
 <div className="bg-danger-subtle rounded-lg p-3">
 <div className="text-2xl font-bold text-danger">80%</div>
 <div className="text-sm text-muted">{t('guide.unemployment.ch.amount80')}</div>
 </div>
 </div>
 <p className="text-sm text-muted mt-2">{t('guide.unemployment.ch.maxInsured')}</p>
 </div>

 {/* Duration */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <Clock size={16} className="text-danger" />{t('guide.unemployment.ch.durationTitle')}
 </h4>
 <div className="overflow-x-auto">
 <table className="w-full text-xs">
 <thead><tr className="bg-surface-raised">
 <th className="p-2 text-left rounded-tl-lg">{t('guide.unemployment.ch.contributionPeriod')}</th>
 <th className="p-2 text-left">{t('guide.unemployment.ch.age')}</th>
 <th className="p-2 text-left rounded-tr-lg">{t('guide.unemployment.ch.maxDays')}</th>
 </tr></thead>
 <tbody className="divide-y divide-edge">
 <tr><td className="p-2">12 {t('guide.unemployment.ch.months')}</td><td className="p-2">&lt; 25</td><td className="p-2 font-bold">200</td></tr>
 <tr><td className="p-2">12 {t('guide.unemployment.ch.months')}</td><td className="p-2">25+</td><td className="p-2 font-bold">260</td></tr>
 <tr><td className="p-2">18 {t('guide.unemployment.ch.months')}</td><td className="p-2">25–54</td><td className="p-2 font-bold">400</td></tr>
 <tr><td className="p-2">22 {t('guide.unemployment.ch.months')}</td><td className="p-2">55+</td><td className="p-2 font-bold">520</td></tr>
 </tbody>
 </table>
 </div>
 </div>

 {/* Procedure */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <FileText size={16} className="text-danger" />{t('guide.unemployment.ch.procedureTitle')}
 </h4>
 <ol className="text-sm text-subtle space-y-2">
 <li className="flex items-start gap-2"><span className="bg-danger-subtle text-danger rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">1</span>{t('guide.unemployment.ch.step1')}</li>
 <li className="flex items-start gap-2"><span className="bg-danger-subtle text-danger rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">2</span>{t('guide.unemployment.ch.step2')}</li>
 <li className="flex items-start gap-2"><span className="bg-danger-subtle text-danger rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">3</span>{t('guide.unemployment.ch.step3')}</li>
 <li className="flex items-start gap-2"><span className="bg-danger-subtle text-danger rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">4</span>{t('guide.unemployment.ch.step4')}</li>
 <li className="flex items-start gap-2"><span className="bg-danger-subtle text-danger rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">5</span>{t('guide.unemployment.ch.step5')}</li>
 </ol>
 </div>

 {/* Frontalieri specifics */}
 <div className="bg-warning-subtle border border-warning-border rounded-xl p-5">
 <h4 className="font-bold text-warning mb-2 flex items-center gap-2">
 <AlertCircle size={16} />{t('guide.unemployment.ch.frontalieriTitle')}
 </h4>
 <ul className="text-sm text-subtle space-y-1.5">
 <li className="flex items-start gap-2"><ArrowRight size={14} className="text-warning mt-0.5 shrink-0" />{t('guide.unemployment.ch.frontalieri1')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="text-warning mt-0.5 shrink-0" />{t('guide.unemployment.ch.frontalieri2')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="text-warning mt-0.5 shrink-0" />{t('guide.unemployment.ch.frontalieri3')} <a href={U1_SECO_SOURCE} className="underline" target="_blank" rel="noopener noreferrer">SECO — PD U1</a></li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="text-warning mt-0.5 shrink-0" />{t('guide.unemployment.ch.frontalieri4')}</li>
 </ul>
 </div>
 </div>
 </InfoCard>

 {/* Italy Unemployment (NASpI) */}
 <InfoCard icon={Landmark} title={t('guide.unemployment.it.title')} color="green">
 <div className="space-y-4">
 {/* Who is entitled */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <Users size={16} className="text-success" />{t('guide.unemployment.it.whoTitle')}
 </h4>
 <ul className="text-sm text-subtle space-y-1.5">
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{t('guide.unemployment.it.who1')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{t('guide.unemployment.it.who2')}</li>
 <li className="flex items-start gap-2"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{t('guide.unemployment.it.who3')}</li>
 </ul>
 </div>

 {/* Amounts */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <Euro size={16} className="text-success" />{t('guide.unemployment.it.amountsTitle')}
 </h4>
 <div className="text-sm text-subtle space-y-2">
 <p>{t('guide.unemployment.it.amount1')}</p>
 <p>{t('guide.unemployment.it.amount2')}</p>
 <div className="bg-success-subtle rounded-lg p-3 mt-2">
 <div className="text-lg font-bold text-success">€ 1.584,70</div>
 <div className="text-sm text-muted">{t('guide.unemployment.it.maxMonthly')} (2026)</div>
 </div>
 </div>
 </div>

 {/* Duration */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <Clock size={16} className="text-success" />{t('guide.unemployment.it.durationTitle')}
 </h4>
 <p className="text-sm text-subtle">{t('guide.unemployment.it.duration1')}</p>
 <p className="text-sm text-subtle mt-1">{t('guide.unemployment.it.duration2')}</p>
 </div>

 {/* Procedure */}
 <div className="bg-surface rounded-xl p-5 border border-edge">
 <h4 className="font-bold text-strong mb-2 flex items-center gap-2">
 <FileText size={16} className="text-success" />{t('guide.unemployment.it.procedureTitle')}
 </h4>
 <ol className="text-sm text-subtle space-y-2">
 <li className="flex items-start gap-2"><span className="bg-success-subtle text-success rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">1</span>{t('guide.unemployment.it.step1')}</li>
 <li className="flex items-start gap-2"><span className="bg-success-subtle text-success rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">2</span>{t('guide.unemployment.it.step2')}</li>
 <li className="flex items-start gap-2"><span className="bg-success-subtle text-success rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">3</span>{t('guide.unemployment.it.step3')}</li>
 <li className="flex items-start gap-2"><span className="bg-success-subtle text-success rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">4</span>{t('guide.unemployment.it.step4')}</li>
 <li className="flex items-start gap-2"><span className="bg-success-subtle text-success rounded-full w-6 h-6 flex items-center justify-center text-xs font-bold shrink-0">5</span>{t('guide.unemployment.it.step5')}</li>
 </ol>
 </div>

 {/* Frontalieri specifics */}
 <div className="bg-accent-subtle border border-accent-border rounded-xl p-5">
 <h4 className="font-bold text-accent mb-2 flex items-center gap-2">
 <Info size={16} />{t('guide.unemployment.it.frontalieriTitle')}
 </h4>
 <ul className="text-sm text-subtle space-y-1.5">
 <li className="flex items-start gap-2"><ArrowRight size={14} className="text-accent mt-0.5 shrink-0" />{t('guide.unemployment.it.frontalieri1')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="text-accent mt-0.5 shrink-0" />{t('guide.unemployment.it.frontalieri2')}</li>
 <li className="flex items-start gap-2"><ArrowRight size={14} className="text-accent mt-0.5 shrink-0" />{t('guide.unemployment.it.frontalieri3')}</li>
 </ul>
 </div>
 </div>
 </InfoCard>

 {/* Comparison Table */}
 <InfoCard icon={BarChart3} title={t('guide.unemployment.comparison.title')} color="purple">
 <div className="overflow-x-auto">
 <table className="w-full text-sm">
 <thead>
 <tr className="bg-surface-raised">
 <th className="p-3 text-left rounded-tl-lg"></th>
 <th className="p-3 text-center text-danger font-bold">🇨🇭 {t('guide.unemployment.comparison.switzerland')}</th>
 <th className="p-3 text-center text-success font-bold rounded-tr-lg">🇮🇹 {t('guide.unemployment.comparison.italy')}</th>
 </tr>
 </thead>
 <tbody className="divide-y divide-edge">
 <tr><td className="p-3 font-medium">{t('guide.unemployment.comparison.name')}</td><td className="p-3 text-center">AD / ALV</td><td className="p-3 text-center">NASpI</td></tr>
 <tr><td className="p-3 font-medium">{t('guide.unemployment.comparison.amount')}</td><td className="p-3 text-center">70-80%</td><td className="p-3 text-center">75% → 25%</td></tr>
 <tr><td className="p-3 font-medium">{t('guide.unemployment.comparison.maxDuration')}</td><td className="p-3 text-center">520 {t('guide.unemployment.ch.days')}</td><td className="p-3 text-center">24 {t('guide.unemployment.ch.months')}</td></tr>
 <tr><td className="p-3 font-medium">{t('guide.unemployment.comparison.deadline')}</td><td className="p-3 text-center">{t('guide.unemployment.comparison.chDeadline')}</td><td className="p-3 text-center">68 {t('guide.unemployment.ch.days')}</td></tr>
 <tr><td className="p-3 font-medium">{t('guide.unemployment.comparison.body')}</td><td className="p-3 text-center">SECO / URC</td><td className="p-3 text-center">INPS</td></tr>
 <tr><td className="p-3 font-medium">{t('guide.unemployment.comparison.waitingPeriod')}</td><td className="p-3 text-center">5 {t('guide.unemployment.ch.days')}</td><td className="p-3 text-center">8 {t('guide.unemployment.ch.days')}</td></tr>
 </tbody>
 </table>
 </div>
 </InfoCard>

 {/* NASPI Calculator */}
 <Suspense fallback={<div className="min-h-[600px]" aria-hidden="true" />}>
 <NaspiCalculator />
 </Suspense>

 {/* Useful Links */}
 <InfoCard icon={Info} title={t('guide.unemployment.links.title')} color="blue">
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
 <a href="https://www.arbeit.swiss/it" target="_blank" rel="noopener noreferrer" className="bg-surface border border-edge rounded-xl p-3 hover:border-danger transition-colors group">
 <div className="font-bold text-sm text-strong group-hover:text-danger">🇨🇭 arbeit.swiss</div>
 <div className="text-sm text-muted">{t('guide.unemployment.links.arbeit')}</div>
 </a>
 <a href="https://www.seco.admin.ch/it/assicurazione-disoccupazione-servizio-pubblico-collocamento" target="_blank" rel="noopener noreferrer" className="bg-surface border border-edge rounded-xl p-3 hover:border-danger transition-colors group">
 <div className="font-bold text-sm text-strong group-hover:text-danger">🇨🇭 SECO</div>
 <div className="text-sm text-muted">{t('guide.unemployment.links.seco')}</div>
 </a>
 <a href="https://www.inps.it/content/inps-site/it/it/dettaglio-scheda.it.schede-servizio-strumento.schede-servizi.50593.naspi-indennit-mensile-di-disoccupazione.html" target="_blank" rel="noopener noreferrer" className="bg-surface border border-edge rounded-xl p-3 hover:border-success transition-colors group">
 <div className="font-bold text-sm text-strong group-hover:text-success">🇮🇹 INPS - NASpI</div>
 <div className="text-sm text-muted">{t('guide.unemployment.links.inps')}</div>
 </a>
 <a href="https://www.ti.ch/lav" target="_blank" rel="noopener noreferrer" className="bg-surface border border-edge rounded-xl p-3 hover:border-danger transition-colors group">
 <div className="font-bold text-sm text-strong group-hover:text-danger">🇨🇭 URC Ticino</div>
 <div className="text-sm text-muted">{t('guide.unemployment.links.urc')}</div>
 </a>
 </div>
 </InfoCard>
 </div>
 )}

 {activeSection === 'first-day' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[600px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <FirstDayGuide />
 </Suspense>
 </div>
 )}

 {activeSection === 'car-transfer' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[600px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <CarTransferGuide />
 </Suspense>
 </div>
 )}

 {activeSection === 'quiz' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[400px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <WeeklyQuiz />
 </Suspense>
 </div>
 )}

 {activeSection === 'glossary' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[400px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <Glossary />
 </Suspense>
 </div>
 )}

 {activeSection === 'faq' && (
 <div className="animate-fade-in">
 <Suspense fallback={<div className="flex items-center justify-center min-h-[400px]"><div className="animate-spin rounded-full h-6 w-6 sm:h-8 sm:w-8 border-2 border-accent border-t-transparent" /></div>}>
 <FaqSection />
 </Suspense>
 </div>
 )}



 </div>
 );
};

export default FrontierGuide;
