import { useState, useMemo, useEffect, useCallback, type CSSProperties } from 'react';
import { useTranslation } from '@/services/i18n';
import { Clock, MapPin, AlertTriangle, TrendingUp, TrendingDown, Minus, Info, Database, Loader2 } from 'lucide-react';
import { reportCaughtError } from '@/services/errorReporter';
import { typicalWaitLabel } from '@/services/borderWaitBand';
import { PUBLIC_TRAFFIC_HISTORY_URL } from '@/services/publicTrafficEndpoints';
import { PUBLIC_TRAFFIC_HISTORY_TARGETS } from '../../functions/src/publicTrafficHistoryData.js';

/* ─── Types ─── */

/** Day (0-6) → hour (0-23), both Swiss time → average minutes (or number of readings) */
type AggregatedTraffic = Record<number, Record<number, number>>;

interface CrossingHistory {
 minutes: AggregatedTraffic;
 samples: AggregatedTraffic;
}

/** An hour is called best or worst only with this many readings behind it. */
const MIN_CELL_SAMPLES = 4;

function isAggregatedTraffic(value: unknown): value is AggregatedTraffic {
 if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
 let hasReading = false;
 for (const [day, hours] of Object.entries(value)) {
  const dayNumber = Number(day);
  if (!Number.isInteger(dayNumber) || dayNumber < 0 || dayNumber > 6 || !hours || typeof hours !== 'object' || Array.isArray(hours)) return false;
  for (const [hour, minutes] of Object.entries(hours)) {
   const hourNumber = Number(hour);
   if (!Number.isInteger(hourNumber) || hourNumber < 0 || hourNumber > 23 || typeof minutes !== 'number' || !Number.isFinite(minutes)) return false;
   hasReading = true;
  }
 }
 return hasReading;
}

const CROSSING_NAMES = PUBLIC_TRAFFIC_HISTORY_TARGETS.map(target => target.name);
const DAY_NAMES_IT = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const PEAK_HOURS = new Set([5, 6, 7, 8, 9, 17, 18, 19, 20, 21]);

/* ─── localStorage cache for aggregated history ─── */

const IS_TEST_ENV = typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || !!process.env.VITEST);
const HISTORY_LS_KEY = 'traffic_history_swiss_time_cache';
const HISTORY_LS_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours — historical aggregates change slowly

function getHistoryCache(): Record<string, CrossingHistory> | null {
 if (IS_TEST_ENV) return null;
 try {
 const raw = localStorage.getItem(HISTORY_LS_KEY);
 if (!raw) return null;
 const parsed = JSON.parse(raw);
 if (!parsed?.data || typeof parsed.timestamp !== 'number') return null;
 if ((Date.now() - parsed.timestamp) >= HISTORY_LS_TTL_MS) return null;
 return parsed.data as Record<string, CrossingHistory>;
 } catch { return null; }
}

function setHistoryCache(data: Record<string, CrossingHistory>): void {
 if (IS_TEST_ENV) return;
 try {
 localStorage.setItem(HISTORY_LS_KEY, JSON.stringify({ data, timestamp: Date.now() }));
 } catch { /* ignore */ }
}

/* ─── Public read-model fetch ─── */

/** Fetches the server-side aggregate without exposing Firestore to the browser. */
async function fetchAndAggregate(crossingNames: string[]): Promise<Record<string, CrossingHistory>> {
 // 1. Fresh localStorage cache — skip the endpoint on repeat page loads within TTL
 const cached = getHistoryCache();
 if (cached) return cached;

 const response = await fetch(PUBLIC_TRAFFIC_HISTORY_URL, { credentials: 'omit', mode: 'cors' });
 if (!response.ok) throw new Error(`trafficHistory HTTP ${response.status}`);
 const payload = await response.json() as { history?: unknown; sampleCounts?: Record<string, unknown> };
 if (!payload || typeof payload.history !== 'object' || payload.history === null || Array.isArray(payload.history)) {
  throw new Error('invalid trafficHistory response');
 }

 const allowedNames = new Set(crossingNames);
 const result: Record<string, CrossingHistory> = {};
 for (const [name, value] of Object.entries(payload.history)) {
  if (!allowedNames.has(name) || !isAggregatedTraffic(value)) continue;
  const samples = payload.sampleCounts?.[name];
  result[name] = { minutes: value, samples: isAggregatedTraffic(samples) ? samples : {} };
 }
 if (Object.keys(result).length > 0) setHistoryCache(result);
 return result;
}

/** Average minutes measured in that hour; `null` when nobody measured it. */
function getWaitMinutes(history: CrossingHistory | undefined, day: number, hour: number): number | null {
 return history?.minutes[day]?.[hour] ?? null;
}

function getColorClass(minutes: number | null): string {
 if (minutes === null) return 'bg-surface-raised text-subtle';
 if (minutes <= 2) return 'bg-success-subtle text-success';
 if (minutes <= 5) return 'bg-success-subtle text-success';
 if (minutes <= 10) return 'bg-warning-subtle text-warning';
 if (minutes <= 18) return 'bg-warning-subtle text-warning';
 if (minutes <= 25) return 'bg-danger-subtle text-danger';
 return 'bg-danger text-on-accent';
}

function getTrendIcon(current: number, previous: number) {
 if (current > previous + 2) return <TrendingUp size={14} className="text-danger" />;
 if (current < previous - 2) return <TrendingDown size={14} className="text-success" />;
 return <Minus size={14} className="text-muted" />;
}

export default function TrafficHistory() {
 const { t, locale } = useTranslation();
 const [selectedCrossing, setSelectedCrossing] = useState(CROSSING_NAMES[0]);
 const [realData, setRealData] = useState<Record<string, CrossingHistory>>({});
 const [loading, setLoading] = useState(true);

 /* Fetch the public traffic-history read model on mount */
 const loadData = useCallback(async () => {
 setLoading(true);
 try {
 const data = await fetchAndAggregate(CROSSING_NAMES);
 setRealData(data);
 } catch (err) {
 console.warn('[TrafficHistory] Public history fetch failed', err);
 reportCaughtError(err, 'TrafficHistory.loadData');
 } finally {
 setLoading(false);
 }
 }, []);

 useEffect(() => { loadData(); }, [loadData]);

 const history = realData[selectedCrossing];
 const notAvailable = typicalWaitLabel(undefined, locale);

 /* Best & worst time analysis: measured weekday hours only */
 const analysis = useMemo(() => {
 const cells = [1, 2, 3, 4, 5].flatMap(day => Object.entries(history?.minutes[day] ?? {})
 .filter(([hour]) => (history?.samples[day]?.[Number(hour)] ?? 0) >= MIN_CELL_SAMPLES)
 .map(([hour, wait]) => ({ day, hour: Number(hour), wait })));
 const best = cells.reduce<typeof cells[number] | null>((min, cell) => (min === null || cell.wait < min.wait ? cell : min), null);
 const worst = cells.reduce<typeof cells[number] | null>((max, cell) => (max === null || cell.wait > max.wait ? cell : max), null);
 const differ = best !== null && worst !== null && worst.wait > best.wait;

 const dayAverages = DAY_NAMES_IT.map((name, day) => {
 const measured = [7, 8, 9].map(hour => getWaitMinutes(history, day, hour)).filter((wait): wait is number => wait !== null);
 return { name, day, avg: measured.length === 0 ? null : Math.round(measured.reduce((a, b) => a + b, 0) / measured.length) };
 });

 return { best: differ ? best : null, worst: differ ? worst : null, dayAverages };
 }, [history]);

 /* Heatmap data */
 const heatmapData = useMemo(() => {
 return DAY_NAMES_IT.map((dayName, dayIdx) => ({
 dayName,
 dayIdx,
 hours: HOURS.map(h => ({
 hour: h,
 wait: getWaitMinutes(history, dayIdx, h),
 })),
 }));
 }, [history]);


 return (
 <div className="max-w-4xl mx-auto space-y-6">
 {/* Header */}
 <div className="text-center mb-6">
 <h2 className="text-2xl sm:text-3xl font-bold font-display text-strong mb-2 flex items-center justify-center gap-2">
 <Clock size={28} className="text-accent" />
 {t('trafficHistory.title')}
 </h2>
 <p className="text-subtle">{t('trafficHistory.subtitle')}</p>
 {/* Data source badge */}
 {loading ? (
 <span className="inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full text-xs font-medium bg-surface-raised text-subtle">
 <Loader2 size={12} className="animate-spin" />
 {t('trafficHistory.loading')}
 </span>
 ) : (
 <span className={`inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full text-xs font-medium ${
 history
 ? 'bg-success-subtle text-success'
 : 'bg-warning-subtle text-warning'
 }`}>
 {history ? <Database size={12} /> : <Info size={12} />}
 {history ? t('trafficHistory.sourceReal') : t('trafficHistory.sourceModel')}
 </span>
 )}
 </div>

 {/* Crossing selector */}
 <div className="flex flex-wrap gap-2 justify-center">
 {CROSSING_NAMES.map(name => (
 <button
 key={name}
 onClick={() => setSelectedCrossing(name)}
 className={`px-4 py-2 rounded-xl text-sm font-medium transition-[color,background-color,border-color,box-shadow] ${
 selectedCrossing === name
 ? 'bg-accent-strong text-on-accent shadow-lg'
 : 'bg-surface text-body border border-edge hover:border-accent-border'
 }`}
 >
 <MapPin size={14} className="inline mr-1" />
 {name}
 </button>
 ))}
 </div>

 {/* Quick insights */}
 <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
 <div className="bg-success-subtle border border-success-border rounded-xl p-4">
 <p className="text-sm text-success font-semibold mb-1">{t('trafficHistory.bestTime')}</p>
 <p className="text-lg font-bold text-success">
 {analysis.best ? `${DAY_NAMES_IT[analysis.best.day]} ${analysis.best.hour}:00` : notAvailable}
 </p>
 {analysis.best && <p className="text-sm text-success">{analysis.best.wait} min</p>}
 </div>
 <div className="bg-danger-subtle border border-danger-border rounded-xl p-4">
 <p className="text-sm text-danger font-semibold mb-1">{t('trafficHistory.worstTime')}</p>
 <p className="text-lg font-bold text-danger">
 {analysis.worst ? `${DAY_NAMES_IT[analysis.worst.day]} ${analysis.worst.hour}:00` : notAvailable}
 </p>
 {analysis.worst && <p className="text-sm text-danger">{analysis.worst.wait} min</p>}
 </div>
 <div className="bg-accent-subtle border border-accent-border rounded-xl p-4">
 <p className="text-xs text-link font-semibold mb-1">{t('trafficHistory.dailyAvg')}</p>
 <div className="flex gap-1 mt-1">
 {analysis.dayAverages.map(d => (
 <div key={d.day} className="flex-1 text-center">
 <p className="text-xs text-accent">{d.name}</p>
 <p className={`text-xs font-bold rounded px-1 py-0.5 ${d.avg === null ? 'text-subtle' : d.avg > 15 ? 'text-danger' : d.avg > 8 ? 'text-warning' : 'text-success'}`}>
 {d.avg === null ? '–' : `${d.avg}'`}
 </p>
 </div>
 ))}
 </div>
 </div>
 </div>

 {/* Heatmap */}
 <div className="bg-surface rounded-2xl border border-edge p-4">
 <h3 className="text-base font-semibold text-body mb-4 flex items-center gap-2">
 <AlertTriangle size={16} className="text-warning" />
 {t('trafficHistory.heatmapTitle')}
 </h3>

 <div className="relative overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
 {/* Scroll hint gradient for mobile */}
 <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-surface sm:hidden z-10" />
 <div className="min-w-[600px] sm:min-w-0">
 {/* Hour headers */}
 <div className="flex items-center mb-1">
 <div className="w-12 shrink-0" />
 {HOURS.filter(h => h >= 5 && h <= 21).map(h => (
 <div key={h} className={`flex-1 text-center text-xs text-muted font-mono ${!PEAK_HOURS.has(h) ? 'hidden sm:block' : ''}`}>
 {h}
 </div>
 ))}
 </div>

 {/* Day rows */}
 {heatmapData.map(row => (
 <div key={row.dayIdx} className="flex items-center mb-1">
 <div className="w-12 shrink-0 text-xs font-semibold text-subtle">
 {row.dayName}
 </div>
 {row.hours.filter(h => h.hour >= 5 && h.hour <= 21).map(cell => (
 <div
 key={cell.hour}
 className={`flex-1 text-center text-xs font-mono rounded-sm mx-px py-1 cursor-default ${getColorClass(cell.wait)} ${!PEAK_HOURS.has(cell.hour) ? 'hidden sm:block' : ''}`}
 title={`${row.dayName} ${cell.hour}:00 — ${cell.wait === null ? notAvailable : `${cell.wait} min`}`}
 >
 {cell.wait ?? '·'}
 </div>
 ))}
 </div>
 ))}
 </div>
 </div>

 {/* Legend */}
 <div className="flex items-center gap-2 mt-4 text-xs text-muted">
 <span>{t('trafficHistory.legend')}:</span>
 <span className="px-2 py-0.5 rounded bg-success-subtle text-success">0-5'</span>
 <span className="px-2 py-0.5 rounded bg-warning-subtle text-warning">5-10'</span>
 <span className="px-2 py-0.5 rounded bg-warning-subtle text-warning">10-18'</span>
 <span className="px-2 py-0.5 rounded bg-danger-subtle text-danger">18-25'</span>
 <span className="px-2 py-0.5 rounded bg-danger text-on-accent">25'+</span>
 </div>
 </div>

 {/* Daily comparison */}
 <div className="bg-surface rounded-2xl border border-edge p-4">
 <h3 className="text-base font-semibold text-body mb-4">
 {t('trafficHistory.morningRush')} (7:00–9:00)
 </h3>
 <div className="space-y-2">
 {analysis.dayAverages.filter(d => d.day >= 1 && d.day <= 5).map((d, i) => (
 <div key={d.day} className="flex items-center gap-3">
 <span className="w-10 text-sm font-medium text-subtle">{d.name}</span>
 <div className="flex-1 h-6 bg-surface-raised rounded-full overflow-hidden">
 <div
 className={`h-full w-full rounded-full transition-transform origin-left [transform:var(--sx)] ${d.avg === null ? '' : d.avg > 18 ? 'bg-danger-strong' : d.avg > 10 ? 'bg-warning' : 'bg-success-strong'}`}
 style={{ ['--sx']: `scaleX(${Math.min((d.avg ?? 0) / 30, 1)})` } as CSSProperties}
 />
 </div>
 <div className="flex items-center gap-1 w-16 text-right">
 <span className="text-sm font-bold text-body">{d.avg === null ? notAvailable : `${d.avg}'`}</span>
 {i > 0 && d.avg !== null && getTrendIcon(d.avg, analysis.dayAverages[d.day - 1]?.avg ?? d.avg)}
 </div>
 </div>
 ))}
 </div>
 </div>

 {/* Info notice */}
 <div className="bg-surface-alt/50 border border-edge rounded-xl p-4 flex items-start gap-3">
 <Info size={18} className="text-muted shrink-0 mt-0.5" />
 <p className="text-sm text-muted">
 {history ? t('trafficHistory.dataNoteReal') : t('trafficHistory.dataNote')}
 </p>
 </div>
 </div>
 );
}
