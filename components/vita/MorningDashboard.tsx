/**
 * MorningDashboard —"Buongiorno Frontaliere" personalized morning widget
 *
 * Shows at a glance:
 * - Weather for Como/Lugano (Open-Meteo API, free, no key)
 * - Border crossing traffic status (via trafficService)
 * - CHF-EUR exchange rate (via exchangeRateService)
 * - Current time in both Italy and Switzerland
 * - Personalized greeting based on time of day
 */

import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import {
 Sun, Cloud, CloudRain, CloudSnow, CloudLightning, CloudDrizzle, CloudFog, Wind,
 Thermometer, Droplets, ArrowRightLeft, Clock, MapPin, AlertTriangle,
 RefreshCw, Sunrise, Sunset, Navigation, TrendingUp, TrendingDown, Minus,
 ChevronRight, Eye
} from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { reportCaughtError } from '@/services/errorReporter';
import { getCachedExchangeRate, useExchangeRate } from '@/services/exchangeRateService';
import {
 trafficService,
 effectiveTrafficWaitMinutes,
 type TrafficData,
} from '@/services/trafficService';
import { borderCrossings } from '@/data/borderCrossings';
import { Analytics } from '@/services/analytics';
import { unlockAchievement } from '@/services/gamificationService';
import { useAuth, getUserDisplayName } from '@/services/authService';
import { findMunicipality } from '@/data/municipalities';
import { loadStoredUserProfile, userWeatherCacheKey } from '@/services/userProfileStorage';
import { ToolTitle } from '@/components/shared/StaticPageFrame';

// ─── Open-Meteo Weather Types ────────────────────────────────

interface WeatherData {
 temperature: number;
 apparentTemperature: number;
 humidity: number;
 windSpeed: number;
 weatherCode: number;
 isDay: boolean;
}

interface DailyForecast {
 date: string;
 tempMax: number;
 tempMin: number;
 weatherCode: number;
 precipitationProbability: number;
}

interface LocationWeather {
 name: string;
 country: string;
 current: WeatherData;
 daily: DailyForecast[];
 sunrise: string;
 sunset: string;
}

// ─── Weather Helpers ─────────────────────────────────────────

const LOCATIONS = {
 lugano: { lat: 46.0037, lng: 8.9511, name: 'Lugano', country: 'CH' },
 como: { lat: 45.8081, lng: 9.0852, name: 'Como', country: 'IT' },
} as const;

function getWeatherIcon(code: number, isDay: boolean): React.ReactNode {
 // WMO weather codes → icons
 if (code === 0 || code === 1) return <Sun className="w-full h-full text-warning" />;
 if (code === 2) return <Cloud className="w-full h-full text-muted" />;
 if (code === 3) return <Cloud className="w-full h-full text-muted" />;
 if (code >= 45 && code <= 48) return <CloudFog className="w-full h-full text-muted" />;
 if (code >= 51 && code <= 55) return <CloudDrizzle className="w-full h-full text-accent" />;
 if (code >= 56 && code <= 57) return <CloudDrizzle className="w-full h-full text-accent" />;
 if (code >= 61 && code <= 65) return <CloudRain className="w-full h-full text-accent" />;
 if (code >= 66 && code <= 67) return <CloudRain className="w-full h-full text-accent" />;
 if (code >= 71 && code <= 77) return <CloudSnow className="w-full h-full text-accent" />;
 if (code >= 80 && code <= 82) return <CloudRain className="w-full h-full text-accent" />;
 if (code >= 85 && code <= 86) return <CloudSnow className="w-full h-full text-accent" />;
 if (code >= 95 && code <= 99) return <CloudLightning className="w-full h-full text-warning" />;
 return <Sun className="w-full h-full text-warning" />;
}

function getWeatherLabel(code: number, t: (key: string) => string): string {
 if (code === 0) return t('morning.weather.clear');
 if (code === 1) return t('morning.weather.mainlyClear');
 if (code === 2) return t('morning.weather.partlyCloudy');
 if (code === 3) return t('morning.weather.overcast');
 if (code >= 45 && code <= 48) return t('morning.weather.fog');
 if (code >= 51 && code <= 57) return t('morning.weather.drizzle');
 if (code >= 61 && code <= 67) return t('morning.weather.rain');
 if (code >= 71 && code <= 77) return t('morning.weather.snow');
 if (code >= 80 && code <= 82) return t('morning.weather.showers');
 if (code >= 85 && code <= 86) return t('morning.weather.snowShowers');
 if (code >= 95 && code <= 99) return t('morning.weather.thunderstorm');
 return t('morning.weather.clear');
}

const WEATHER_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

async function fetchWeather(loc: { lat: number; lng: number; name: string; country: string }): Promise<LocationWeather | null> {
 try {
 const { fetchOpenMeteo } = await import('@/services/weather/openMeteoFetcher');
 const res = await fetchOpenMeteo({ lat: loc.lat, lng: loc.lng, hourlyHours: 0, dailyDays: 3 });
 if (!res.ok || !res.current) return null;
 const dailySource = res.daily7 ?? [];
 return {
 name: loc.name,
 country: loc.country,
 current: {
 temperature: res.current.temperature,
 apparentTemperature: res.current.apparentTemp ?? res.current.temperature,
 humidity: res.current.humidity ?? 0,
 windSpeed: res.current.windSpeedKmh ?? 0,
 weatherCode: res.current.weatherCode,
 isDay: res.current.isDay,
 },
 daily: dailySource.map((d) => ({
 date: d.date,
 tempMax: d.tempMax,
 tempMin: d.tempMin,
 weatherCode: d.weatherCode,
 precipitationProbability: d.precipProb ?? 0,
 })),
 sunrise: dailySource[0]?.sunrise ?? '',
 sunset: dailySource[0]?.sunset ?? '',
 };
 } catch (e) {
 reportCaughtError(e, 'morningDashboard.fetchWeather', { apiEndpoint: 'open-meteo.com' });
 return null;
 }
}

function useWeather(uid?: string | null) {
 const [weather, setWeather] = useState<{ lugano: LocationWeather | null; como: LocationWeather | null; user: LocationWeather | null }>({ lugano: null, como: null, user: null });
 const [loading, setLoading] = useState(true);
 const requestSequence = useRef(0);

 useLayoutEffect(() => {
  requestSequence.current += 1;
  setWeather({ lugano: null, como: null, user: null });
  setLoading(true);
  return () => { requestSequence.current += 1; };
 }, [uid]);

 const fetchAll = useCallback(async () => {
 const request = ++requestSequence.current;
 const isCurrentRequest = () => request === requestSequence.current;
 setLoading(true);
 setWeather({ lugano: null, como: null, user: null });
 const cacheKey = userWeatherCacheKey(uid);
 // Try cache first
 try {
 const cached = localStorage.getItem(cacheKey);
 if (cached) {
 const { data, timestamp } = JSON.parse(cached);
 if (Date.now() - timestamp < WEATHER_CACHE_TTL) {
 if (isCurrentRequest()) {
  setWeather(data);
  setLoading(false);
 }
 return;
 }
 }
 } catch { /* ignore */ }

 // Check user profile for municipality
 let userLocation: { lat: number; lng: number; name: string; country: string } | null = null;
 try {
 const profile = loadStoredUserProfile(uid);
 if (typeof profile?.municipality === 'string') {
 const mun = findMunicipality(profile.municipality);
 if (mun && mun.lat && mun.lng) {
 // Don't fetch user weather if it's the same as Lugano or Como
 const isLugano = Math.abs(mun.lat - LOCATIONS.lugano.lat) < 0.05 && Math.abs(mun.lng - LOCATIONS.lugano.lng) < 0.05;
 const isComo = Math.abs(mun.lat - LOCATIONS.como.lat) < 0.05 && Math.abs(mun.lng - LOCATIONS.como.lng) < 0.05;
 if (!isLugano && !isComo) {
 userLocation = { lat: mun.lat, lng: mun.lng, name: mun.name, country: 'IT' };
 }
 }
 }
 } catch { /* ignore */ }

 const [lugano, como, user] = await Promise.all([
 fetchWeather(LOCATIONS.lugano),
 fetchWeather(LOCATIONS.como),
 userLocation ? fetchWeather(userLocation) : Promise.resolve(null),
 ]);
 if (!isCurrentRequest()) return;
 const result = { lugano, como, user };
 setWeather(result);
 try {
 localStorage.setItem(cacheKey, JSON.stringify({ data: result, timestamp: Date.now() }));
 } catch { /* ignore */ }
 setLoading(false);
 }, [uid]);

 useEffect(() => {
  void fetchAll();
  return () => { requestSequence.current += 1; };
 }, [fetchAll]);

 return { weather, loading, refresh: fetchAll };
}

// ─── Greeting ────────────────────────────────────────────────

function getGreeting(t: (key: string) => string): string {
 const h = new Date().getHours();
 if (h < 6) return t('morning.greeting.night');
 if (h < 12) return t('morning.greeting.morning');
 if (h < 18) return t('morning.greeting.afternoon');
 return t('morning.greeting.evening');
}

function getTimeEmoji(): string {
 const h = new Date().getHours();
 if (h < 6) return '🌙';
 if (h < 8) return '🌅';
 if (h < 12) return '☀️';
 if (h < 17) return '🌤️';
 if (h < 20) return '🌇';
 return '🌙';
}

// ─── Reserved space ──────────────────────────────────────────

/**
 * Data that is still on its way is drawn with the markup it will have, unseen:
 * cards of the loaded height need no breakpoint-by-breakpoint estimate, and
 * nothing below them moves when the answers arrive.
 */
const PENDING_WEATHER: LocationWeather = {
 name: '–',
 country: '–',
 current: { temperature: 0, apparentTemperature: 0, humidity: 0, windSpeed: 0, weatherCode: 0, isDay: true },
 daily: ['0', '1', '2'].map((date) => ({ date, tempMax: 0, tempMin: 0, weatherCode: 0, precipitationProbability: 0 })),
 sunrise: '',
 sunset: '',
};

const Pending: React.FC<{ when: boolean; className: string; cover: React.ReactNode; children: React.ReactNode }> = ({ when, className, cover, children }) => (
 <div className="relative">
 <div className={when ? `${className} invisible` : className} aria-hidden={when || undefined}>{children}</div>
 {when && <div className="absolute inset-0 flex items-center justify-center" data-testid="morning-pending">{cover}</div>}
 </div>
);

const Spinner: React.FC<{ tone: 'border-accent' | 'border-info' }> = ({ tone }) => (
 <div className={`w-6 h-6 border-2 ${tone} border-t-transparent rounded-full animate-spin`} />
);

// ─── Component ───────────────────────────────────────────────

const MorningDashboard: React.FC = () => {
 const { t, revision: translationRevision } = useTranslation();
 const { user } = useAuth();
 const displayName = getUserDisplayName(user);
 const { weather, loading: weatherLoading, refresh: refreshWeather } = useWeather(user?.uid);
 const { rate, loading: rateLoading } = useExchangeRate();
 const [traffic, setTraffic] = useState<TrafficData[]>([]);
 const [trafficLoading, setTrafficLoading] = useState(true);
 const [currentTime, setCurrentTime] = useState(new Date());

 // Fetch traffic data
 useEffect(() => {
 const fetchTraffic = async () => {
 setTrafficLoading(true);
 try {
 const data = await trafficService.getTrafficData();
 setTraffic(data);
 } catch (e) { reportCaughtError(e, 'morningDashboard.fetchTraffic'); }
 setTrafficLoading(false);
 };
 fetchTraffic();
 const interval = setInterval(fetchTraffic, 15 * 60 * 1000); // refresh every 15 min
 return () => clearInterval(interval);
 }, []);

 // Update clock every minute
 useEffect(() => {
 const interval = setInterval(() => setCurrentTime(new Date()), 60_000);
 return () => clearInterval(interval);
 }, []);

 // Track engagement
 useEffect(() => {
 Analytics.trackComparatorView('morning');
 unlockAchievement('first_visit');
 }, []);

 const greeting = useMemo(() => getGreeting(t), [currentTime, t, translationRevision]);
 const timeEmoji = useMemo(() => getTimeEmoji(), [currentTime]);

 const timeStr = currentTime.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
 const dateStr = currentTime.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

 // Traffic summary
 const topCrossings = useMemo(() => {
 // trafficLevel undefined = no historical label yet (e.g. non-Ticino
 // borders), NOT 'closed' — filtering it out left this "fastest crossings"
 // widget blind to every non-Ticino crossing (issue #4892 sibling fix).
 // Missing readings stay unavailable: a trafficLevel label is not a live
 // provider observation and must not be turned into a fabricated status.
 const openCrossings = borderCrossings.filter(bc => bc.trafficLevel !== 'closed');
 return openCrossings
 .map(bc => {
 const live = traffic.find(t => t.crossingName === bc.name);
 const waitMinutes = effectiveTrafficWaitMinutes(live, currentTime.getTime());
 return {
 name: bc.name,
 foreignSide: bc.foreignSide,
 waitMinutes,
 status: waitMinutes === null ? undefined : live?.status,
 type: bc.type,
 };
 })
 .sort((a, b) => (a.waitMinutes ?? Infinity) - (b.waitMinutes ?? Infinity))
 .slice(0, 5);
 }, [traffic, currentTime]);

 const handleRefresh = useCallback(() => {
 refreshWeather();
 trafficService.clearCache();
 trafficService.getTrafficData().then(setTraffic);
 Analytics.trackUIInteraction('morning_dashboard', 'button', 'refresh', 'click');
 }, [refreshWeather]);

 // Previous close rate for trend indicator
 const prevRate = useMemo(() => {
 return getCachedExchangeRate();
 }, []);

 return (
 <div className="space-y-6">
 {/* Welcome Back Banner for signed-in users */}
 {user && (
 <div className="bg-gradient-to-r from-accent-subtle to-accent-subtle border border-accent-border rounded-2xl p-4 sm:p-6">
 <div className="flex items-center gap-3">
 <div className="text-2xl">👋</div>
 <div>
 <h2 className="text-lg font-bold font-display text-heading">
 {t('morning.welcomeBack', { name: displayName })}
 </h2>
 <p className="text-sm text-subtle">{t('morning.welcomeSubtitle')}</p>
 </div>
 </div>
 </div>
 )}

 {/* Header — Greeting + Clock */}
 <div className="text-center space-y-2">
 <ToolTitle className="text-3xl sm:text-4xl font-bold font-display text-heading">
 {timeEmoji} {greeting}
 </ToolTitle>
 <div className="flex items-center justify-center gap-3 text-muted">
 <Clock className="w-4 h-4" />
 <span className="text-lg font-medium tabular-nums">{timeStr}</span>
 <span className="text-sm capitalize">{dateStr}</span>
 </div>
 <button
 onClick={handleRefresh}
 className="inline-flex items-center gap-1.5 px-3 py-1 text-xs text-muted hover:text-strong hover:bg-surface-raised rounded-lg transition-colors"
 aria-label={t('morning.refresh')}
 >
 <RefreshCw className="w-3.5 h-3.5" />
 {t('morning.refresh')}
 </button>
 </div>

 {/* Main Grid */}
 <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">

 {/* Weather Card — User's Municipality (if set in profile) */}
 {weather.user && (
 <WeatherCard
 location={weather.user}
 loading={weatherLoading}
 flag="📍"
 t={t}
 />
 )}

 {/* Weather Card — Lugano */}
 <WeatherCard
 location={weather.lugano}
 loading={weatherLoading}
 flag="🇨🇭"
 t={t}
 />

 {/* Weather Card — Como */}
 <WeatherCard
 location={weather.como}
 loading={weatherLoading}
 flag="🇮🇹"
 t={t}
 />

 {/* Exchange Rate Card */}
 <div className="bg-surface/60 rounded-2xl border border-edge p-3 sm:p-5 space-y-3">
 <div className="flex items-center justify-between">
 <h3 className="font-bold text-heading flex items-center gap-2 text-sm sm:text-base">
 <ArrowRightLeft className="w-4 h-4 text-link" />
 {t('morning.exchangeRate')}
 </h3>
 <span className="text-sm text-muted">CHF → EUR</span>
 </div>
 <Pending when={rateLoading} className="space-y-2" cover={<Spinner tone="border-accent" />}>
 <div className="flex items-baseline gap-2">
 <span className="text-2xl sm:text-3xl font-bold text-heading tabular-nums">
 {rate.toFixed(4)}
 </span>
 {prevRate && Math.abs(rate - prevRate) > 0.0001 && (
 <span className={`flex items-center gap-0.5 text-xs font-semibold ${rate > prevRate ? 'text-success' : 'text-danger'}`}>
 {rate > prevRate ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
 {((rate - prevRate) * 100).toFixed(2)}%
 </span>
 )}
 </div>
 <div className="grid grid-cols-2 gap-3 text-sm">
 <div className="bg-surface-alt rounded-lg p-2 text-center">
 <div className="text-sm text-muted">100 CHF =</div>
 <div className="font-bold text-heading">{(100 * rate).toFixed(2)} €</div>
 </div>
 <div className="bg-surface-alt rounded-lg p-2 text-center">
 <div className="text-sm text-muted">1000 CHF =</div>
 <div className="font-bold text-heading">{(1000 * rate).toFixed(2)} €</div>
 </div>
 </div>
 </Pending>
 </div>
 </div>

 {/* Traffic Section */}
 <div className="bg-surface/60 rounded-2xl border border-edge p-3 sm:p-5 space-y-3 sm:space-y-4">
 <div className="flex items-center justify-between">
 <h3 className="font-bold text-heading flex items-center gap-2 text-sm sm:text-base">
 <Navigation className="w-4 h-4 text-accent" />
 {t('morning.traffic.title')}
 </h3>
 </div>

 <Pending when={trafficLoading} className="space-y-2" cover={<Spinner tone="border-accent" />}>
 {topCrossings.map((crossing) => (
 <div
 key={crossing.name}
 className="flex items-center gap-3 p-2.5 sm:p-3 rounded-xl bg-surface-alt border border-edge"
 >
 <div className={`w-3 h-3 rounded-full flex-shrink-0 ${
 crossing.status === 'green' ? 'bg-success-strong' :
 crossing.status === 'yellow' ? 'bg-warning-strong' :
 crossing.status === 'red' ? 'bg-danger-strong' :
 'bg-surface-raised'
 }`} />
 <div className="min-w-0 flex-1">
 <div className="font-semibold text-sm text-heading truncate">
 {crossing.name}
 </div>
 <div className="text-sm text-muted">
 {crossing.foreignSide}
 </div>
 </div>
 <div className="text-right flex-shrink-0">
 <div className={`text-sm font-bold ${
 crossing.waitMinutes === null ? 'text-muted' :
 crossing.waitMinutes === 0 ? 'text-success' :
 crossing.waitMinutes <= 10 ? 'text-warning' :
 'text-danger'
 }`}>
 {crossing.waitMinutes === null
 ? t('traffic.notAvailable', 'n.d.')
 : crossing.waitMinutes > 0
 ? `~${crossing.waitMinutes} min`
 : t('morning.traffic.clear')
 }
 </div>
 </div>
 </div>
 ))}
 </Pending>

 <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
 <span>{t('morning.traffic.top5')}</span>
 <span className="flex items-center gap-1">
 <span className="w-2 h-2 rounded-full bg-success-strong inline-block" /> {t('morning.traffic.statusGreen')}
 </span>
 <span className="flex items-center gap-1">
 <span className="w-2 h-2 rounded-full bg-warning-strong inline-block" /> {t('morning.traffic.statusYellow')}
 </span>
 <span className="flex items-center gap-1">
 <span className="w-2 h-2 rounded-full bg-danger-strong inline-block" /> {t('morning.traffic.statusRed')}
 </span>
 </div>
 </div>

 {/* Quick Tips */}
 <div className="bg-gradient-to-br from-success-subtle to-info-subtle rounded-2xl border border-success-border/40 p-3 sm:p-5 space-y-3">
 <h3 className="font-bold text-success flex items-center gap-2">
 <Eye className="w-4 h-4" />
 {t('morning.tips.title')}
 </h3>
 <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
 <TipCard
 emoji="🚗"
 title={t('morning.tips.bestCrossing')}
 value={topCrossings[0]?.name || '-'}
 subtitle={topCrossings[0]?.waitMinutes == null
 ? t('traffic.notAvailable', 'n.d.')
 : topCrossings[0].waitMinutes > 0
 ? `~${topCrossings[0].waitMinutes} min`
 : t('morning.traffic.clear')
 }
 />
 <TipCard
 emoji="💱"
 title={t('morning.tips.todayRate')}
 value={`1 CHF = ${rate.toFixed(4)} €`}
 subtitle={t('morning.tips.liveRate')}
 />
 <TipCard
 emoji="🌡️"
 title={t('morning.tips.tempDiff')}
 value={weather.lugano && weather.como
 ? `${(weather.lugano.current.temperature - weather.como.current.temperature).toFixed(1)}°C`
 : '-'
 }
 subtitle={t('morning.tips.luganoVsComo')}
 />
 </div>
 </div>

 {/* 3-Day Forecast */}
 <div className="bg-surface/60 rounded-2xl border border-edge p-3 sm:p-5 space-y-4">
 <h3 className="font-bold text-heading flex items-center gap-2 text-sm sm:text-base">
 <Cloud className="w-4 h-4 text-info" />
 {t('morning.forecast.title')}
 </h3>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
 {([['lugano', '🇨🇭'], ['como', '🇮🇹']] as const).map(([city, flag]) => (
 <Pending
 key={city}
 when={weatherLoading || !weather[city]}
 className="space-y-2"
 cover={weatherLoading ? <Spinner tone="border-info" /> : <p className="text-sm text-muted">{t('morning.weather.unavailable')}</p>}
 >
 <ForecastStrip location={weather[city] ?? PENDING_WEATHER} flag={flag} t={t} />
 </Pending>
 ))}
 </div>
 </div>
 </div>
 );
};

// ─── Sub-components ──────────────────────────────────────────

interface WeatherCardProps {
 location: LocationWeather | null;
 loading: boolean;
 flag: string;
 t: (key: string) => string;
}

const WeatherCard: React.FC<WeatherCardProps> = ({ location, loading, flag, t }) => {
 const ready = !loading && location !== null;
 const shown = location ?? PENDING_WEATHER;
 const { current } = shown;

 return (
 <div className="bg-surface/60 rounded-2xl border border-edge p-3 sm:p-5">
 <Pending
 when={!ready}
 className="space-y-3"
 cover={loading ? <Spinner tone="border-info" /> : <p className="text-sm text-muted">{t('morning.weather.unavailable')}</p>}
 >
 <div className="flex items-center justify-between">
 <h3 className="font-bold text-heading flex items-center gap-2 text-sm sm:text-base">
 <span className="text-lg">{flag}</span>
 {shown.name}
 </h3>
 <span className="text-sm text-muted">{shown.country}</span>
 </div>

 <div className="flex items-center gap-4">
 <div className="w-12 h-12 sm:w-14 sm:h-14 flex-shrink-0">
 {getWeatherIcon(current.weatherCode, current.isDay)}
 </div>
 <div>
 <div className="text-2xl sm:text-3xl font-bold text-heading tabular-nums">
 {ready ? `${Math.round(current.temperature)}°C` : '–'}
 </div>
 <div className="text-sm text-subtle">
 {ready ? getWeatherLabel(current.weatherCode, t) : '–'}
 </div>
 </div>
 </div>

 <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 sm:gap-2 text-xs">
 <div className="flex items-center gap-1 text-muted">
 <Thermometer className="w-3 h-3" />
 <span>{t('morning.weather.feels')} {Math.round(current.apparentTemperature)}°</span>
 </div>
 <div className="flex items-center gap-1 text-muted">
 <Droplets className="w-3 h-3" />
 <span>{current.humidity}%</span>
 </div>
 <div className="flex items-center gap-1 text-muted">
 <Wind className="w-3 h-3" />
 <span>{Math.round(current.windSpeed)} km/h</span>
 </div>
 </div>

 {/* Sunrise / Sunset */}
 <div className="flex items-center justify-between text-xs text-muted pt-1 border-t border-edge">
 <span className="flex items-center gap-1">
 <Sunrise className="w-3 h-3 text-warning" />
 {shown.sunrise.split('T')[1]?.slice(0, 5) ?? '–'}
 </span>
 <span className="flex items-center gap-1">
 <Sunset className="w-3 h-3 text-warning" />
 {shown.sunset.split('T')[1]?.slice(0, 5) ?? '–'}
 </span>
 </div>
 </Pending>
 </div>
 );
};

interface TipCardProps {
 emoji: string;
 title: string;
 value: string;
 subtitle: string;
}

const TipCard: React.FC<TipCardProps> = ({ emoji, title, value, subtitle }) => (
 <div className="bg-surface/60 rounded-xl p-3 space-y-1">
 <div className="text-xs font-semibold text-accent flex items-center gap-1.5">
 <span>{emoji}</span> {title}
 </div>
 <div className="font-bold text-heading text-sm">{value}</div>
 <div className="text-sm text-muted">{subtitle}</div>
 </div>
);

interface ForecastStripProps {
 location: LocationWeather;
 flag: string;
 t: (key: string) => string;
}

const ForecastStrip: React.FC<ForecastStripProps> = ({ location, flag, t }) => (
 <>
 <div className="text-sm font-semibold text-body flex items-center gap-1.5">
 <span>{flag}</span> {location.name}
 </div>
 <div className="flex gap-2 sm:gap-3 overflow-x-auto -mx-1 px-1">
 {location.daily.map((day, i) => {
 const dayLabel = i === 0
 ? t('morning.forecast.today')
 : i === 1
 ? t('morning.forecast.tomorrow')
 : location === PENDING_WEATHER
 ? '–'
 : new Date(day.date).toLocaleDateString('it-IT', { weekday: 'short' });

 return (
 <div key={day.date} className="flex-1 text-center bg-surface-alt rounded-lg p-2 space-y-1">
 <div className="text-xs font-medium text-muted capitalize">{dayLabel}</div>
 <div className="w-7 h-7 mx-auto">
 {getWeatherIcon(day.weatherCode, true)}
 </div>
 <div className="text-xs font-bold text-heading">
 {Math.round(day.tempMax)}° / {Math.round(day.tempMin)}°
 </div>
 <div className={`text-xs text-link flex items-center justify-center gap-0.5${day.precipitationProbability > 0 ? '' : ' invisible'}`} aria-hidden={day.precipitationProbability > 0 ? undefined : true}>
 <Droplets className="w-2.5 h-2.5" />
 {day.precipitationProbability}%
 </div>
 </div>
 );
 })}
 </div>
 </>
);

export default MorningDashboard;
