#!/usr/bin/env node
/**
 * Puts the click Worker (infra/cloudflare-click-worker) in front of
 * click.frontaliereticino.ch, or takes it away.
 *
 *   node scripts/cf-click-worker.mjs status
 *   node scripts/cf-click-worker.mjs on      # route, then DNS record proxied
 *   node scripts/cf-click-worker.mjs off     # back to Maileroo alone
 *
 * `off` removes the route first: from that moment every request reaches
 * Maileroo, also while resolvers still hold the proxied addresses. Both are
 * safe to repeat. Env: CF_API_TOKEN, optional CF_ZONE_ID.
 */
import { REST_BASE, DEFAULT_ZONE_NAME, resolveZoneId } from './lib/cf-analytics.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

export const CLICK_WORKER = 'frontaliere-click-redirect';
export const CLICK_RECORD = { name: `click.${DEFAULT_ZONE_NAME}`, type: 'CNAME', content: 'click.maileroo.net' };
export const CLICK_ROUTE = `${CLICK_RECORD.name}/*`;

/**
 * @param {string} path
 * @param {{method?: string, body?: Record<string, unknown>}} [init]
 */
async function cloudflare(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${REST_BASE}${path}`, {
    method,
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${process.env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    throw new Error(`Cloudflare ${method} ${path}: HTTP ${res.status} ${JSON.stringify(json?.errors ?? [])}`);
  }
  return json.result;
}

/** Whether a route pattern can match the click host: exact, or through a `*`. */
function coversClickHost(pattern) {
  const host = pattern.replace(/^https?:\/\//, '').split('/')[0];
  const regex = host.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${regex}$`, 'i').test(CLICK_RECORD.name);
}

async function readState(api, zoneId) {
  const records = await api(`/zones/${zoneId}/dns_records?name=${CLICK_RECORD.name}`);
  const onHost = (await api(`/zones/${zoneId}/workers/routes`)).filter((r) => coversClickHost(r.pattern));
  return {
    records,
    route: onHost.find((r) => r.pattern === CLICK_ROUTE) ?? null,
    // Any of these could take part of the clicks away from our route.
    otherRoutes: onHost.filter((r) => r.pattern !== CLICK_ROUTE),
  };
}

/** @param {string} action status, on or off */
export async function run(action, { zoneId, api = cloudflare, log = console.log }) {
  if (!['status', 'on', 'off'].includes(action)) throw new Error('usage: cf-click-worker.mjs status|on|off');
  const { records, route, otherRoutes } = await readState(api, zoneId);
  const [record] = records;
  // Anything but the one known CNAME means the DNS changed under us: stop.
  if (records.length !== 1 || record.type !== CLICK_RECORD.type || record.content !== CLICK_RECORD.content) {
    throw new Error(`unexpected DNS for ${CLICK_RECORD.name}: ${JSON.stringify(records.map((r) => [r.type, r.content]))}`);
  }
  if (route && route.script !== CLICK_WORKER) {
    throw new Error(`route ${CLICK_ROUTE} belongs to ${route.script || 'no script'}, not to ${CLICK_WORKER}`);
  }
  // Only `on`: nothing but our own route may stand in the way of `off`.
  if (action === 'on' && otherRoutes.length) {
    throw new Error(`other routes on ${CLICK_RECORD.name}: ${otherRoutes.map((r) => `${r.pattern} -> ${r.script || 'no script'}`).join(', ')}`);
  }
  const setProxied = (proxied) => (record.proxied === proxied
    ? null
    : api(`/zones/${zoneId}/dns_records/${record.id}`, { method: 'PATCH', body: { proxied } }));

  if (action === 'on') {
    if (!route) {
      await api(`/zones/${zoneId}/workers/routes`, {
        method: 'POST',
        // Past a Worker limit, requests go to Maileroo instead of error 1027.
        body: { pattern: CLICK_ROUTE, script: CLICK_WORKER, request_limit_fail_open: true },
      });
    }
    await setProxied(true);
  } else if (action === 'off') {
    if (route) await api(`/zones/${zoneId}/workers/routes/${route.id}`, { method: 'DELETE' });
    await setProxied(false);
  }

  const after = action === 'status' ? { records, route } : await readState(api, zoneId);
  const state = { proxied: after.records[0]?.proxied === true, route: after.route?.script ?? null };
  log(`${CLICK_RECORD.name}: proxied=${state.proxied} route=${state.route ?? 'none'}`);
  return state;
}

if (isInvokedDirectly(import.meta.url)) {
  (async () => {
    if (!process.env.CF_API_TOKEN) throw new Error('CF_API_TOKEN missing (source bin/rc-env.sh from the workspace root)');
    const zoneId = await resolveZoneId(process.env.CF_API_TOKEN, DEFAULT_ZONE_NAME, process.env.CF_ZONE_ID);
    await run(process.argv[2], { zoneId });
  })().catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  });
}
