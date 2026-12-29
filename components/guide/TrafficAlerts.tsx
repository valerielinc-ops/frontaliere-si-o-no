import React, { useState, useEffect, useMemo } from 'react';
import { Marker, Popup } from 'react-leaflet';
import L from 'leaflet';
import MapCanvas from '@/components/shared/MapCanvas';
import { AlertTriangle, Clock, Car, TrendingUp, RefreshCw, Navigation, CheckCircle2, Filter, ExternalLink, MapPin } from 'lucide-react';
import Callout from '@/components/shared/Callout';
import {
 trafficService,
 hasLiveTrafficData,
 effectiveTrafficWaitMinutes,
 type TrafficData,
 type TrafficStatus,
} from '../../services/trafficService';
import { slugifyCrossingName } from '../../services/borderCrossingSlug';
import { officialTrafficSourceNames } from '../../services/officialTrafficSourceNames';
import { Analytics } from '../../services/analytics';
import { borderCrossings as centralizedCrossings } from '../../data/borderCrossings';
import { useTranslation } from '@/services/i18n';
import { buildOggiPath, type BorderWaitLocale, type BorderCrossingSlug } from '@/build-plugins/borderWaitData';
import { reportCaughtError } from '@/services/errorReporter';
import { MAP_COLORS } from '@/services/mapColors';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { getProvinceName } from '@/services/provinceList';

const borderCrossings = centralizedCrossings.map(c => ({
 ...c,
 coordinates: [c.lat, c.lng] as [number, number],
}));

const STATUS_COLORS: Record<string, string> = {
 green: MAP_COLORS.success,
 yellow: MAP_COLORS.warning,
 red: MAP_COLORS.danger,
};

const STATUS_BG_CLASSES: Record<string, string> = {
 green: 'bg-success-subtle text-success',
 yellow: 'bg-warning-subtle text-warning',
 red: 'bg-danger-subtle text-danger',
};

const STATUS_DOT_CLASSES: Record<string, string> = {
 green: 'bg-success-strong',
 yellow: 'bg-warning-strong',
 red: 'bg-danger-strong',
};

const STATUS_TEXT_CLASSES: Record<string, string> = {
 green: 'text-success',
 yellow: 'text-warning',
 red: 'text-danger',
};

const STATUS_LABEL_KEYS: Record<string, string> = {
 green: 'traffic.status.green',
 yellow: 'traffic.status.yellow',
 red: 'traffic.status.red',
};

const POPUP_HEADER_STYLE: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' };
const POPUP_DOT_STYLE: React.CSSProperties = { width: '16px', height: '16px', borderRadius: '50%', flexShrink: 0 };
const POPUP_TITLE_STYLE: React.CSSProperties = { margin: 0 };
const POPUP_BODY_STYLE: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '14px' };
const POPUP_ROW_STYLE: React.CSSProperties = { display: 'flex', justifyContent: 'space-between' };
const POPUP_CAPITALIZE_STYLE: React.CSSProperties = { textTransform: 'capitalize' };
const POPUP_NAV_LINK_STYLE: React.CSSProperties = {
 marginTop: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center',
 gap: '6px', width: '100%', padding: '8px', backgroundColor: MAP_COLORS.accent,
 color: 'white', borderRadius: '8px', fontSize: '13px', fontWeight: 700, textDecoration: 'none',
};

const createTrafficIcon = (status: TrafficStatus, waitTime: number) => {
 const color = STATUS_COLORS[status];
 const size = status === 'red' ? 42 : status === 'yellow' ? 36 : 30;
 return L.divIcon({
 className: 'traffic-marker',
 html: `
 <div style="
 width: ${size}px; height: ${size}px;
 background: ${color};
 border: 3px solid white;
 border-radius: 50%;
 box-shadow: 0 2px 8px rgba(0,0,0,0.3), 0 0 0 2px ${color}40;
 display: flex; align-items: center; justify-content: center;
 color: white; font-weight: 800; font-size: ${size > 36 ? 14 : 12}px;
 font-family: system-ui;
 ${status === 'red' ? 'animation: pulse 2s infinite;' : ''}
">${waitTime}</div>
 `,
 iconSize: [size, size],
 iconAnchor: [size / 2, size / 2],
 popupAnchor: [0, -size / 2 - 4],
 });
};

function effectiveWait(t: TrafficData): number | null {
 return effectiveTrafficWaitMinutes(t);
}

function effectiveStatus(t: TrafficData): TrafficStatus | null {
 return effectiveWait(t) === null ? null : t.status ?? null;
}

interface TrafficAlertsProps {
 initialCrossingId?: string;
}

const TrafficAlerts: React.FC<TrafficAlertsProps> = ({ initialCrossingId }) => {
 const { t, locale } = useTranslation();
 const [trafficData, setTrafficData] = useState<TrafficData[]>([]);
 const [loading, setLoading] = useState(false);
 const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
 const [liveTrafficAvailable, setLiveTrafficAvailable] = useState(false);
 const [selectedCrossing, setSelectedCrossing] = useState<string | null>(null);
 // Not a hardcoded union: options are derived from whatever provinces/
 // countries actually exist in `borderCrossings` at render time (see
 // `availableProvinces` below), so a newly added province (e.g. 'VB', or a
 // future non-Italian one) is automatically selectable with no code change.
 const [filterRegion, setFilterRegion] = useState<string>('all');

 const loadTrafficData = async () => {
 setLoading(true);
 try {
 const data = await trafficService.getTrafficData();
 setTrafficData(data);
 setLastRefresh(new Date());
 setLiveTrafficAvailable(hasLiveTrafficData(data));
 Analytics.trackTrafficAlerts('refresh');
 } catch (error) {
 console.error('Error loading traffic data:', error);
 reportCaughtError(error, 'trafficAlerts.loadData');
 } finally {
 setLoading(false);
 }
 };

 useEffect(() => {
 loadTrafficData();
 Analytics.trackTrafficAlerts('view');
 const interval = setInterval(() => loadTrafficData(), 60 * 60 * 1000);
 return () => clearInterval(interval);
 }, []);

 useEffect(() => {
 if (!initialCrossingId) return;
 const match = borderCrossings.find((c) => slugifyCrossingName(c.name) === initialCrossingId);
 if (!match) return;
 setSelectedCrossing(match.name);
 requestAnimationFrame(() => {
 const el = document.getElementById(`crossing-${initialCrossingId}`);
 el?.scrollIntoView({ block: 'start', behavior: 'auto' });
 });
 }, [initialCrossingId]);

 const sortedTraffic = useMemo(
 () => [...trafficData]
 .filter((traffic) => effectiveWait(traffic) !== null)
 .sort((a, b) => (effectiveWait(a) ?? 0) - (effectiveWait(b) ?? 0)),
 [trafficData]
 );

 const allCrossingsWithTraffic = useMemo(() => {
 return borderCrossings
 // trafficLevel undefined just means "no historical trafficLevel label
 // assigned yet" (e.g. non-Ticino borders added later) — it is NOT the
 // same as 'closed' and must not be excluded here, else this list is
 // blind to every non-Ticino crossing (issue #4892 sibling fix). The
 // map markers already render every crossing unfiltered; this list
 // must match, filtering only the crossings actually marked closed.
 .filter(c => c.trafficLevel !== 'closed')
 .map(c => {
 const traffic = trafficData.find(t => t.crossingName === c.name);
 return {
 crossing: c,
 traffic: traffic ?? null,
 };
 })
 .sort((a, b) => {
 if (!a.traffic) return b.traffic ? 1 : 0;
 if (!b.traffic) return -1;
 return (effectiveWait(a.traffic) ?? Infinity) - (effectiveWait(b.traffic) ?? Infinity);
 });
 }, [trafficData]);

 // Filter-chip options, derived from the crossings actually on screen
 // (post trafficLevel-exclusion) instead of a hardcoded province list —
 // mirrors the same pattern already used for the municipality filter in
 // BorderMunicipalitiesMap.tsx/FrontierGuide.tsx.
 const availableProvinces = useMemo(
 () => Array.from(new Set(allCrossingsWithTraffic.map(({ crossing }) => crossing.province))).sort(),
 [allCrossingsWithTraffic]
 );

 const filteredCrossingsWithTraffic = useMemo(() => {
 if (filterRegion === 'all') return allCrossingsWithTraffic;
 return allCrossingsWithTraffic.filter(({ crossing }) => crossing.province === filterRegion);
 }, [allCrossingsWithTraffic, filterRegion]);

 const fastest = sortedTraffic[0];
 const slowest = sortedTraffic[sortedTraffic.length - 1];
 const fastestWait = fastest ? effectiveWait(fastest) : null;
 const slowestWait = slowest ? effectiveWait(slowest) : null;

 const mapCenter: [number, number] = [45.92, 8.97];

 // INP (#4302 sibling of the BorderMunicipalitiesMap fix): the mobile
 // (`lg:hidden`) and desktop (`hidden lg:grid`) layouts below each render
 // their OWN map, and Tailwind's responsive classes only toggle
 // CSS `display` — both React-Leaflet map instances (tile layer + every
 // crossing Marker) mounted unconditionally, doubling the real init cost on
 // a page (/traffico-dogane/<crossing>/oggi/) that only ever shows one of
 // them. Mount only the viewport-matching one via MapCanvas `active`; the
 // reserved box keeps its layout either way, so this does not reintroduce CLS.
 const isDesktopViewport = useMediaQuery('(min-width: 1024px)');

 const getTrafficForCrossing = (name: string) =>
 trafficData.find(t => t.crossingName === name);

 const regionPills = (
 <div className="flex flex-wrap gap-2 items-center">
 <div className="flex items-center gap-1.5">
 <Filter size={13} className="text-muted" />
 <span className="text-xs font-bold text-subtle">{t('traffic.filterBy')}:</span>
 </div>
 {['all', ...availableProvinces].map((r) => (
 <button
 key={r}
 onClick={() => setFilterRegion(r)}
 className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
 filterRegion === r
 ? 'bg-warning-strong text-on-accent'
 : 'bg-surface-raised text-subtle hover:bg-surface-raised'
 }`}
 >
 {r === 'all' ? t('traffic.regionAll') : getProvinceName(r)}
 </button>
 ))}
 </div>
 );

 const statusCallout = (
 <Callout
 status={liveTrafficAvailable ? 'success' : 'warning'}
 icon={liveTrafficAvailable ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
 >
 <span className={`text-sm ${liveTrafficAvailable ? 'text-success' : 'text-warning'}`}>
 {liveTrafficAvailable ? t('traffic.dataReal') : t('traffic.dataSimulated')}
 </span>
 </Callout>
 );

 const legend = (
 <div className="flex items-center justify-center gap-4 text-xs text-muted">
 <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-success-strong inline-block"></span> {t('traffic.status.green')}</span>
 <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-warning-strong inline-block"></span> {t('traffic.status.yellow')}</span>
 <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-danger-strong inline-block"></span> {t('traffic.status.red')}</span>
 </div>
 );

 const chiassoEditorial = initialCrossingId?.startsWith('chiasso-') ? (
 <div className="bg-surface rounded-2xl border border-edge p-5 sm:p-6">
 <h3 className="text-lg font-bold font-display text-heading mb-3">
 {t('traffic.chiassoEditorial.title', 'Traffico dogana Chiasso e Brogeda: orari, code e valichi alternativi')}
 </h3>
 <div className="space-y-3 text-sm leading-7 text-body max-w-4xl">
 <p dangerouslySetInnerHTML={{ __html: t('traffic.chiassoEditorial.p1', 'Il valico di <strong>Chiasso Brogeda</strong> è il principale punto di attraversamento merci/autotrasporti sulla A2 e assorbe il traffico pesante fra l’Italia e il Ticino; <strong>Chiasso Strada</strong> (Chiasso Centro) è invece la dogana urbana dedicata alle autovetture sulla vecchia statale del Gaggiolo e si raggiunge dall’uscita autostradale di Como Monte Olimpino. La differenza pratica per il frontaliere è netta: Brogeda ha più corsie ma è intasato dai TIR, Chiasso Centro è più snello ma obbligato dai semafori cittadini di Como e Chiasso.') }} />
 <p dangerouslySetInnerHTML={{ __html: t('traffic.chiassoEditorial.p2', 'Negli <strong>orari di punta</strong> il traffico dei pendolari va <strong>verso il Ticino al mattino</strong> e <strong>verso l’Italia nel tardo pomeriggio</strong>. Il venerdì pomeriggio e la domenica sera si aggiunge quello turistico. Entrambi i valichi sono aperti 24 ore su 24. Quanto si aspetta cambia da un’ora all’altra: guarda qui sotto l’ultima attesa misurata e l’ora della misura.') }} />
 <p dangerouslySetInnerHTML={{ __html: t('traffic.chiassoEditorial.p3', 'Per <strong>evitare la coda</strong>, in zona Chiasso puoi confrontare <strong>Drezzo–Pedrinate</strong>, <strong>Bizzarone–Novazzano</strong> e <strong>Ronago–Novazzano</strong>. Sono valichi locali più piccoli: prima di deviare confronta la loro attesa misurata con quella di Brogeda e i chilometri in più, perché una deviazione conviene solo se la coda evitata è più lunga del tragitto aggiunto.') }} />
 <p dangerouslySetInnerHTML={{ __html: t('traffic.chiassoEditorial.p4', 'Nella mappa qui sotto trovi l’ultima misura di ogni valico. Le attese si misurano fino a otto volte al giorno dal lunedì al venerdì e fino a quattro nel fine settimana. Le webcam lungo la A2 si vedono sul sito del Canton Ticino: usale per controllare la situazione prima di partire.') }} />
 </div>
 </div>
 ) : null;

 const crossingCards = (
 <>
 {filteredCrossingsWithTraffic.map(({ crossing, traffic }) => {
 const isSelected = selectedCrossing === crossing.name;
 const crossingId = slugifyCrossingName(crossing.name);
 const status = traffic ? effectiveStatus(traffic) : null;
 const bgColor = status === 'green' ? 'bg-success-strong' : status === 'yellow' ? 'bg-warning-strong' : status === 'red' ? 'bg-danger-strong' : 'bg-surface-raised';
 const borderColor = status === 'green' ? 'border-success' : status === 'yellow' ? 'border-warning' : status === 'red' ? 'border-danger' : 'border-edge';
 const textColor = status === 'green' ? 'text-success' : status === 'yellow' ? 'text-warning' : status === 'red' ? 'text-danger' : 'text-muted';
 const wait = traffic ? effectiveWait(traffic) : null;
 const waitLabel = wait === null ? t('traffic.notAvailable', 'n.d.') : `${wait} min`;
 const trafficLabel = status
 ? `${t(STATUS_LABEL_KEYS[status])} — ${waitLabel}`
 : traffic
 ? `${t('traffic.notAvailable', 'n.d.')} — ${waitLabel}`
 : waitLabel;

 return (
 <div
 key={crossing.name}
 id={`crossing-${crossingId}`}
 role="button"
 tabIndex={0}
 onClick={() => setSelectedCrossing(isSelected ? null : crossing.name)}
 onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setSelectedCrossing(isSelected ? null : crossing.name); }}
 className={`text-left bg-surface rounded-xl border-2 p-4 hover:shadow-md transition-[color,background-color,border-color,box-shadow] cursor-pointer ${
 isSelected ? `${borderColor} ring-2 ring-offset-1` : 'border-edge'
 }`}
 >
 <div className="flex items-center gap-3 mb-3">
 <div className={`w-10 h-10 ${bgColor} rounded-full flex items-center justify-center ${traffic ? 'text-on-accent' : 'text-muted'} font-bold text-xs shadow-md`}>
 {wait === null ? t('traffic.notAvailable', 'n.d.') : wait}
 </div>
 <div className="flex-1 min-w-0">
 <h3 className="font-bold text-strong truncate">{crossing.name}</h3>
 <p className="text-sm text-muted">{crossing.canton} — {crossing.province} · {crossing.type}</p>
 </div>
 </div>

 <div className="flex items-center justify-between gap-2">
 <span className={`text-sm font-bold ${textColor}`}>
 {trafficLabel}
 </span>
 <div className="flex items-center gap-2 shrink-0">
 <a
 href={buildOggiPath(locale as BorderWaitLocale, crossingId as BorderCrossingSlug)}
 className="flex items-center gap-1 text-xs text-link hover:underline font-medium no-underline"
 onClick={(e) => e.stopPropagation()}
 aria-label={`${t('traffic.viewCrossingPage')} ${crossing.name}`}
 >
 <ExternalLink size={11} />
 {t('traffic.viewCrossingPage')}
 </a>
 </div>
 </div>

 {traffic && (traffic.officialBulletin || officialTrafficSourceNames(traffic.officialSources)) && (
 <p className="mt-2 text-xs text-muted">{traffic.officialBulletin || officialTrafficSourceNames(traffic.officialSources)}</p>
 )}
 {isSelected && (
 <div className="mt-3 pt-3 border-t border-edge space-y-1.5 text-sm">
 <div className="flex justify-between">
 <span className="text-muted">{t('traffic.hours')}</span>
 <span className="font-bold">{crossing.open24h ? '24/7' : t('traffic.limited')}</span>
 </div>
 <div className="flex justify-between">
 <span className="text-muted">{t('traffic.customs')}</span>
 <span className="font-bold">{crossing.customsPresent ? t('traffic.yes') : t('traffic.no')}</span>
 </div>
 {traffic?.crossingProvider && effectiveWait(traffic) !== null && (
 <div className="flex justify-between">
 <span className="text-muted">{t('traffic.source')}</span>
 <span className="inline-flex items-center gap-1 font-bold"><MapPin size={12} aria-hidden="true" /> {traffic.crossingProvider}</span>
 </div>
 )}
 <a
 href={`https://www.google.com/maps/dir/?api=1&destination=${crossing.coordinates[0]},${crossing.coordinates[1]}&travelmode=driving`}
 target="_blank"
 rel="noopener noreferrer"
 className="mt-2 flex items-center justify-center gap-1.5 w-full py-2 bg-accent-strong text-on-accent rounded-lg text-xs font-bold hover:bg-accent-strong-hover transition-colors no-underline"
 onClick={(e) => e.stopPropagation()}
 >
 <Navigation size={12} />
 {t('traffic.openGoogleMaps')}
 </a>
 </div>
 )}
 </div>
 );
 })}
 </>
 );

 const tipsSection = (
 <div className="bg-gradient-to-br from-accent-subtle to-accent-subtle rounded-2xl border border-accent-border p-6">
 <h3 className="text-xl font-bold font-display text-strong mb-4 flex items-center gap-2">
 <Navigation size={24} className="text-accent" />
 {t('traffic.tipsTitle')}
 </h3>
 <div className="grid md:grid-cols-2 gap-4">
 <div className="p-4 bg-surface/50 rounded-xl">
 <p className="font-bold text-accent mb-2">{t('traffic.tipsBestTimesTitle')}</p>
 <ul className="space-y-1 text-sm text-body list-disc ml-4">
 <li>{t('traffic.tipsMorning')}</li>
 <li>{t('traffic.tipsEvening')}</li>
 <li>{t('traffic.tipsAvoidWeekend')}</li>
 </ul>
 </div>
 <div className="p-4 bg-surface/50 rounded-xl">
 <p className="font-bold text-accent mb-2">{t('traffic.tipsAltRoutesTitle')}</p>
 <ul className="space-y-1 text-sm text-body list-disc ml-4">
 <li>{t('traffic.tipsAvoidChiasso')}</li>
 <li>{t('traffic.tipsTryAlternatives')}</li>
 <li>{t('traffic.tipsLocalCrossings')}</li>
 </ul>
 </div>
 </div>
 </div>
 );

 return (
 <div className="space-y-6 pb-8">
 <style>{`
 @keyframes pulse {
 0%, 100% { transform: scale(1); opacity: 1; }
 50% { transform: scale(1.15); opacity: 0.85; }
 }
 .traffic-marker { background: none !important; border: none !important; }
 `}</style>

 {/* ── MOBILE layout (lg:hidden) ────────────────────────────── */}
 <div className="lg:hidden space-y-3">
 {/* Compact header */}
 <div className="flex items-center gap-2.5">
 <div className="p-1.5 bg-warning-subtle rounded-lg">
 <Car className="w-5 h-5 text-warning" />
 </div>
 <h2 className="text-lg font-bold font-display text-warning">{t('traffic.title')}</h2>
 </div>

 {/* Region filter pills + refresh */}
 <div className="flex flex-wrap gap-2 items-center justify-between">
 {regionPills}
 <button
 onClick={loadTrafficData}
 disabled={loading}
 className="flex items-center gap-1.5 px-3 py-1.5 bg-accent-strong text-on-accent rounded-lg text-xs font-bold hover:bg-accent-strong-hover disabled:opacity-50 transition-colors"
 >
 <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
 {t('traffic.refresh')}
 </button>
 </div>

 {statusCallout}

 {chiassoEditorial}

 {/* Map */}
 <MapCanvas
 center={mapCenter}
 zoom={11}
 height="55vh"
 active={isDesktopViewport === false}
 className="rounded-xl overflow-hidden border border-edge"
 >
 {borderCrossings.map((crossing) => {
 const traffic = getTrafficForCrossing(crossing.name);
 if (!traffic) return null;
 const status = effectiveStatus(traffic);
 const waitTime = effectiveWait(traffic);
 if (status === null || waitTime === null) return null;
 return (
 <Marker
 key={crossing.name}
 position={crossing.coordinates}
 icon={createTrafficIcon(status, waitTime)}
 eventHandlers={{ click: () => { setSelectedCrossing(crossing.name); Analytics.trackTrafficAlerts('filter', crossing.name, waitTime); } }}
 >
 <Popup maxWidth={280}>
 <div className="p-1">
 <div style={POPUP_HEADER_STYLE}>
 <div className={`${STATUS_DOT_CLASSES[status]}`} style={POPUP_DOT_STYLE} />
 <h3 className="font-bold text-base text-heading" style={POPUP_TITLE_STYLE}>{crossing.name}</h3>
 </div>
 <div style={POPUP_BODY_STYLE}>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.wait')}</span><span className={`font-bold ${STATUS_TEXT_CLASSES[status]}`}>{waitTime} min — {t(STATUS_LABEL_KEYS[status])}</span></div>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.type')}</span><span className="font-bold" style={POPUP_CAPITALIZE_STYLE}>{crossing.type}</span></div>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.zone')}</span><span className="font-bold">{crossing.canton} — {crossing.province}</span></div>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.hours')}</span><span className="font-bold">{crossing.open24h ? '24/7' : t('traffic.limited')}</span></div>
 {crossing.customsPresent && (<div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.customs')}</span><span className="font-bold text-link">{t('traffic.customsPresent')}</span></div>)}
 {traffic?.crossingProvider && effectiveWait(traffic) !== null && (<div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.source')}</span><span className="inline-flex items-center gap-1 font-bold"><MapPin size={12} aria-hidden="true" /> {traffic.crossingProvider}</span></div>)}
 </div>
 <a href={`https://www.google.com/maps/dir/?api=1&destination=${crossing.coordinates[0]},${crossing.coordinates[1]}&travelmode=driving`} target="_blank" rel="noopener noreferrer" style={POPUP_NAV_LINK_STYLE}>{t('traffic.navigateHere')}</a>
 </div>
 </Popup>
 </Marker>
 );
 })}
 </MapCanvas>

 {legend}

 {/* Crossing list */}
 <div className="space-y-2">
 {crossingCards}
 </div>
 </div>

 {/* ── DESKTOP layout (hidden lg:grid) ──────────────────────── */}
 <div className="hidden lg:grid grid-cols-2 gap-6">
 {/* Left column */}
 <div className="space-y-4">
 {/* Header */}
 <div className="bg-gradient-to-br from-warning-subtle to-warning-subtle rounded-2xl p-6 border border-warning-border">
 <div className="flex items-center gap-3 mb-2">
 <div className="p-2 bg-warning-subtle rounded-xl">
 <Car className="w-6 h-6 text-warning" />
 </div>
 <h2 className="text-2xl font-bold font-display text-warning">{t('traffic.title')}</h2>
 </div>
 <p className="text-warning text-sm">{t('traffic.subtitle')}</p>
 </div>

 {statusCallout}

 {/* Quick stats */}
 {fastest && slowest && (
 <div className="grid grid-cols-2 gap-4">
 <div className="bg-gradient-to-br from-success-subtle to-success-subtle rounded-xl border border-success-border p-4">
 <div className="flex items-center gap-2 mb-1">
 <TrendingUp size={18} className="text-success" />
 <span className="text-xs font-bold text-success">{t('traffic.fastest')}</span>
 </div>
 <p className="text-lg font-bold font-display text-strong">{fastest.crossingName}</p>
 <p className="text-2xl font-bold text-success">{fastestWait === null ? t('traffic.notAvailable', 'n.d.') : `${fastestWait} min`}</p>
 </div>
 <div className="bg-gradient-to-br from-danger-subtle to-warning-subtle rounded-xl border border-danger-border p-4">
 <div className="flex items-center gap-2 mb-1">
 <AlertTriangle size={18} className="text-danger" />
 <span className="text-xs font-bold text-danger">{t('traffic.slowest')}</span>
 </div>
 <p className="text-lg font-bold font-display text-strong">{slowest.crossingName}</p>
 <p className="text-2xl font-bold text-danger">{slowestWait === null ? t('traffic.notAvailable', 'n.d.') : `${slowestWait} min`}</p>
 </div>
 </div>
 )}

 {/* Controls bar */}
 <div className="bg-surface rounded-xl p-4 border border-edge flex flex-wrap gap-3 items-center">
 {regionPills}
 <span className="text-edge hidden sm:inline">|</span>
 <div className="flex items-center gap-2 ml-auto">
 <Clock size={14} className="text-muted" />
 <span className="text-xs text-subtle">{lastRefresh.toLocaleTimeString('it-IT')}</span>
 <button
 onClick={loadTrafficData}
 disabled={loading}
 className="flex items-center gap-1.5 px-3 py-1.5 bg-accent-strong text-on-accent rounded-lg text-xs font-bold hover:bg-accent-strong-hover disabled:opacity-50 transition-colors"
 >
 <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
 {t('traffic.refresh')}
 </button>
 </div>
 </div>

 {chiassoEditorial}

 {/* Scrollable crossing list */}
 <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
 {crossingCards}
 </div>
 </div>

 {/* Right column — sticky map */}
 <div className="sticky top-4 space-y-3 self-start">
 <MapCanvas
 center={mapCenter}
 zoom={11}
 height="70vh"
 minHeight={500}
 active={isDesktopViewport === true}
 className="rounded-xl overflow-hidden border-2 border-edge shadow-lg"
 >
 {borderCrossings.map((crossing) => {
 const traffic = getTrafficForCrossing(crossing.name);
 if (!traffic) return null;
 const status = effectiveStatus(traffic);
 const waitTime = effectiveWait(traffic);
 if (status === null || waitTime === null) return null;
 return (
 <Marker
 key={crossing.name}
 position={crossing.coordinates}
 icon={createTrafficIcon(status, waitTime)}
 eventHandlers={{ click: () => { setSelectedCrossing(crossing.name); Analytics.trackTrafficAlerts('filter', crossing.name, waitTime); } }}
 >
 <Popup maxWidth={280}>
 <div className="p-1">
 <div style={POPUP_HEADER_STYLE}>
 <div className={`${STATUS_DOT_CLASSES[status]}`} style={POPUP_DOT_STYLE} />
 <h3 className="font-bold text-base text-heading" style={POPUP_TITLE_STYLE}>{crossing.name}</h3>
 </div>
 <div style={POPUP_BODY_STYLE}>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.wait')}</span><span className={`font-bold ${STATUS_TEXT_CLASSES[status]}`}>{waitTime} min — {t(STATUS_LABEL_KEYS[status])}</span></div>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.type')}</span><span className="font-bold" style={POPUP_CAPITALIZE_STYLE}>{crossing.type}</span></div>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.zone')}</span><span className="font-bold">{crossing.canton} — {crossing.province}</span></div>
 <div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.hours')}</span><span className="font-bold">{crossing.open24h ? '24/7' : t('traffic.limited')}</span></div>
 {crossing.customsPresent && (<div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.customs')}</span><span className="font-bold text-link">{t('traffic.customsPresent')}</span></div>)}
 {traffic?.crossingProvider && effectiveWait(traffic) !== null && (<div style={POPUP_ROW_STYLE}><span className="text-muted">{t('traffic.source')}</span><span className="inline-flex items-center gap-1 font-bold"><MapPin size={12} aria-hidden="true" /> {traffic.crossingProvider}</span></div>)}
 </div>
 <a href={`https://www.google.com/maps/dir/?api=1&destination=${crossing.coordinates[0]},${crossing.coordinates[1]}&travelmode=driving`} target="_blank" rel="noopener noreferrer" style={POPUP_NAV_LINK_STYLE}>{t('traffic.navigateHere')}</a>
 </div>
 </Popup>
 </Marker>
 );
 })}
 </MapCanvas>
 {legend}
 </div>
 </div>

 {tipsSection}
 </div>
 );
};

export default TrafficAlerts;
