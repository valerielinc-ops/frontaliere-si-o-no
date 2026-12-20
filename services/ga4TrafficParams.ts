/**
 * Regole del confine Firebase→GA4 che proteggono l'attribuzione delle sessioni.
 *
 * GA4 legge i parametri evento `source`, `medium`, `campaign`, `term` e
 * `content` come sorgente di traffico. `traffic_attribution` e `funnel_step` li
 * usavano come semplici etichette: `(direct) / (none)` diventava `direct /
 * direct`, `utm_source=chatgpt.com` `chatgpt.com / direct` e `funnel_step`
 * `referral / (not set)`. Nessun gruppo di canali li riconosce, quindi circa il
 * 14% delle sessioni di ottobre 2026 e' finito in Unassigned. PostHog riceve i
 * nomi originali: `log()` lo alimenta prima di questo confine.
 */
const GA4_TRAFFIC_PARAM_RENAMES: Readonly<Record<string, string>> = {
 source: 'event_source',
 medium: 'event_medium',
 campaign: 'event_campaign',
 term: 'event_term',
 content: 'event_content',
};

export function neutralizeGa4TrafficParams<T extends Record<string, unknown>>(params: T): T {
 const renamed: Record<string, unknown> = {};
 for (const [key, value] of Object.entries(params)) {
  renamed[GA4_TRAFFIC_PARAM_RENAMES[key] ?? key] = value;
 }
 return renamed as T;
}

/**
 * Eventi emessi senza un'azione dell'utente, spesso su `pagehide`. Dopo la
 * scadenza di 30 minuti aprono una sessione nuova priva di `session_start`, che
 * GA4 riporta come `(not set)`. Il margine di un minuto copre lo scarto fra il
 * nostro orologio e quello di GA4.
 */
const GA4_PASSIVE_EVENTS: ReadonlySet<string> = new Set(['session_end', 'web_vitals', 'ad_page_diag']);
export const GA4_SESSION_IDLE_MS = 29 * 60 * 1000;

export function isStalePassiveGa4Event(eventName: string, lastEventAt: number | null, now: number): boolean {
 return GA4_PASSIVE_EVENTS.has(eventName) && lastEventAt !== null && now - lastEventAt >= GA4_SESSION_IDLE_MS;
}

// Static ad scripts serialize this module as a dependency-free unit.
/** GA4 only, bounded fields and no raw errors, query strings or identifiers. */
export function emitAdDiagnostic(event: string, properties: Record<string, string | number> = {}) {
  try {
    const w = window as Window & { gtag?: (...args: unknown[]) => void; dataLayer?: unknown[] };
    // These EVENT dimensions already exist in GA4. Its dimension quota is
    // full: retain event data for debugging while making recovery reasons,
    // probe sources, and CMP states queryable in ordinary reports.
    const action = properties.action ?? properties.outcome ?? properties.state ?? properties.result
      ?? properties.reason ?? properties.fallback_reason;
    const component = properties.component ?? properties.library ?? properties.source
      ?? properties.cmp_state ?? properties.probe ?? properties.campaign ?? properties.reason;
    const payload = {
      ...neutralizeGa4TrafficParams(properties),
      ...(action !== undefined ? { action } : {}),
      ...(component !== undefined ? { component } : {}),
      ...(properties.surface !== undefined ? { cta_surface: properties.surface } : {}),
      page_location: window.location.origin + window.location.pathname,
      transport_type: 'beacon',
    };
    if (typeof w.gtag === 'function') w.gtag('event', event, payload);
    else {
      const queue = w.dataLayer = w.dataLayer || [];
      (function (..._args: unknown[]) { queue.push(arguments); })('event', event, payload);
    }
  } catch { /* Measurement never owns ad delivery. */ }
}
