/**
 * Web Vitals Telemetry — reports Core Web Vitals to GA4 and PostHog
 *
 * Uses Google's official `web-vitals` library for accurate measurements.
 * Reports: LCP, INP, CLS, FCP, TTFB
 *
 * GA4: all sessions, via Analytics.log() pipeline, respects consent state.
 * PostHog: 20% sample (session-level), first-party RUM — CF Web Analytics
 *   ingest is defunct on this zone (see issue 3558 / 3503).
 *
 * Enhanced with device-type and connection-quality dimensions so that
 * reports can be filtered by mobile vs desktop and by network speed.
 */

import { isAnalyticsGranted } from '@/services/consentService';
import { deriveAnalyticsPageContext } from '@/services/analyticsPageContext';
import { buildCwvAttributionEvent, installInteractionRecorder } from '@/services/webVitalsAttribution';
import { buildTtfbDiagEvent } from '@/services/ttfbDiag';

// Session-level sampling: all CWV metrics for a session are included or excluded
// together so p75 calculations remain consistent across metrics.
const POSTHOG_INCLUDE = Math.random() < 0.2; // 20% → within PostHog free-tier 1M/mo

type WebVitalMetric = {
 name: string;
 value: number;
 rating: string;
 id: string;
 navigationType: string;
 attribution?: unknown;
};

/** Detect device type from screen width + touch capability */
function getDeviceType(): 'mobile' | 'tablet' | 'desktop' {
 const w = window.innerWidth || screen.width;
 const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
 if (w < 768 && hasTouch) return 'mobile';
 if (w < 1024 && hasTouch) return 'tablet';
 return 'desktop';
}

/** Get effective connection type from Network Information API */
function getConnectionInfo(): { effectiveType: string; downlink: number; rtt: number } {
 const conn = (navigator as any).connection;
 return {
 effectiveType: conn?.effectiveType || 'unknown',
 downlink: conn?.downlink ?? -1,
 rtt: conn?.rtt ?? -1,
 };
}

function getMetricAttribution(metric: WebVitalMetric): Record<string, string | number | null> {
 const a = metric.attribution as Record<string, unknown> | undefined;
 if (!a) return {};

 if (metric.name === 'CLS') {
 const source = a.largestShiftSource as { previousRect?: DOMRectReadOnly; currentRect?: DOMRectReadOnly } | undefined;
 return {
 largest_shift_target: String(a.largestShiftTarget || '').slice(0, 180) || null,
 largest_shift_value: typeof a.largestShiftValue === 'number' ? a.largestShiftValue : null,
 largest_shift_time: typeof a.largestShiftTime === 'number' ? Math.round(a.largestShiftTime) : null,
 largest_shift_load_state: String(a.loadState || '') || null,
 largest_shift_prev_y: source?.previousRect ? Math.round(source.previousRect.y) : null,
 largest_shift_prev_h: source?.previousRect ? Math.round(source.previousRect.height) : null,
 largest_shift_curr_y: source?.currentRect ? Math.round(source.currentRect.y) : null,
 largest_shift_curr_h: source?.currentRect ? Math.round(source.currentRect.height) : null,
 };
 }

 if (metric.name === 'LCP') {
 return {
 lcp_target: String(a.target || '').slice(0, 180) || null,
 lcp_url: String(a.url || '').slice(0, 240) || null,
 lcp_ttfb: typeof a.timeToFirstByte === 'number' ? Math.round(a.timeToFirstByte) : null,
 lcp_resource_load_delay: typeof a.resourceLoadDelay === 'number' ? Math.round(a.resourceLoadDelay) : null,
 lcp_resource_load_duration: typeof a.resourceLoadDuration === 'number' ? Math.round(a.resourceLoadDuration) : null,
 lcp_element_render_delay: typeof a.elementRenderDelay === 'number' ? Math.round(a.elementRenderDelay) : null,
 };
 }

 if (metric.name === 'INP') {
 return {
 inp_target: String(a.interactionTarget || '').slice(0, 180) || null,
 inp_type: String(a.interactionType || '') || null,
 inp_load_state: String(a.loadState || '') || null,
 inp_input_delay: typeof a.inputDelay === 'number' ? Math.round(a.inputDelay) : null,
 inp_processing_duration: typeof a.processingDuration === 'number' ? Math.round(a.processingDuration) : null,
 inp_presentation_delay: typeof a.presentationDelay === 'number' ? Math.round(a.presentationDelay) : null,
 inp_script_duration: typeof a.totalScriptDuration === 'number' ? Math.round(a.totalScriptDuration) : null,
 inp_style_layout_duration: typeof a.totalStyleAndLayoutDuration === 'number' ? Math.round(a.totalStyleAndLayoutDuration) : null,
 };
 }

 return {};
}

function sendToGA4(metric: WebVitalMetric) {
 if (!isAnalyticsGranted()) return;
 const pageContext = deriveAnalyticsPageContext(location.pathname);
 const device = getDeviceType();
 const conn = getConnectionInfo();
 const attribution = getMetricAttribution(metric);
 const metricValue = Math.round(metric.name === 'CLS' ? metric.value * 1000 : metric.value);
 // The `largest_shift_*` / `inp_*` parameters above are not registered GA4
 // dimensions (the property is at 50 of 50), so the Data API cannot read them.
 // A poor CLS/INP (or a slow TTFB) is re-emitted as `ui_interaction` on
 // already-registered dimensions. Built before the `analytics` import resolves,
 // so it describes the DOM at report time.
 const cwvAttribution = buildCwvAttributionEvent(metric) ?? buildTtfbDiagEvent(metric);

 import('@/services/analytics').then(({ Analytics }) => {
 // Typed, non-optional call. This was `(Analytics as any).log?.(…)`, and
 // because `Analytics` exposed no `log` the `?.` swallowed every event:
 // GA4 received 0 `web_vitals` in 90 days. Keeping it typed means the next
 // time the member moves, the build fails instead of the data disappearing.
 Analytics.log('web_vitals', {
 metric_name: metric.name,
 metric_value: metricValue,
 metric_rating: metric.rating,
 metric_id: metric.id,
 navigation_type: metric.navigationType,
 page_path: location.pathname,
 page_template: pageContext.pageTemplate,
 content_group: pageContext.contentGroup,
 site_section: pageContext.siteSection,
 content_locale: pageContext.contentLocale,
 route_family: pageContext.routeFamily,
 device_type: device,
 connection_type: conn.effectiveType,
 connection_downlink: conn.downlink,
 connection_rtt: conn.rtt,
 screen_width: window.innerWidth || 0,
 screen_height: window.innerHeight || 0,
 ...attribution,
 });
 // Same page_path as web_vitals: without it enrichEventParams would use
 // currentScreen, which can differ on a hide right after an SPA navigation.
 if (cwvAttribution) Analytics.log('ui_interaction', {
  ...cwvAttribution,
  // Reuse the registered Web Vitals value dimension. GA4's built-in
  // deviceCategory is attached to this same browser event; device_type keeps
  // the client payload aligned with the companion web_vitals event.
  metric_value: metricValue,
  device_type: device,
  page_path: location.pathname,
 });
 }).catch(() => {});

 if (import.meta.env.DEV) {
 const color = metric.rating === 'good' ? '🟢' : metric.rating === 'needs-improvement' ? '🟡' : '🔴';
 console.log(`${color} [WebVitals] ${metric.name}: ${metric.value.toFixed(1)} (${metric.rating}) [${device}/${conn.effectiveType}]`);
 }
}

function sendToPostHog(metric: WebVitalMetric) {
 if (!POSTHOG_INCLUDE) return;
 const value = Math.round(metric.name === 'CLS' ? metric.value * 1000 : metric.value);
 const attribution = getMetricAttribution(metric);
 import('@/services/posthog').then(({ captureEvent }) => {
 captureEvent('web_vitals', {
 metric_name: metric.name,
 metric_value: value,
 metric_rating: metric.rating,
 path: location.pathname,
 device_type: getDeviceType(),
 ...attribution,
 });
 }).catch(() => {});
}

/**
 * Initialize Web Vitals observers. Call once after first user interaction.
 * Uses Google's `web-vitals` library for accurate, spec-compliant measurements.
 */
export function initWebVitals() {
 // Remember the target of recent interactions at the time they happen: when
 // the INP report arrives the node is often gone (list re-render on click).
 // Passive + capture, O(1) body (see recordInteraction): must not add INP.
 // useUIState installs it earlier; this call covers any other caller.
 try {
 installInteractionRecorder();
 } catch {
 // No document (non-browser): nothing to record.
 }
 import('web-vitals/attribution').then(({ onCLS, onLCP, onFCP, onTTFB, onINP }) => {
 const report = (metric: WebVitalMetric) => {
 sendToGA4(metric);
 sendToPostHog(metric);
 };
 onCLS(report);
 onLCP(report);
 onFCP(report);
 onTTFB(report);
 onINP(report);
 }).catch(() => {
 // Fallback: web-vitals not available — fail silently
 });
}
