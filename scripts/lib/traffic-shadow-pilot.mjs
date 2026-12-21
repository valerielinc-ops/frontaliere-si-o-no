import { trafficShadowSlot } from '../../functions/src/lib/trafficShadowConfig.js';
import { decodeTomtomOrbisFlowTile, matchTomtomOrbisFlowFeature } from './tomtom-orbis-flow.mjs';
import { SHADOW_CROSSINGS, SHADOW_DIRECTIONS, trafficShadowTiles } from './traffic-shadow-corridors.mjs';

const MAX_TILE_BYTES = 2 * 1024 * 1024;
const MAX_HTTP_AGE_MS = 5 * 60_000;
const MAX_RUN_MS = 90_000;
const REQUEST_TIMEOUT_MS = 8_000;

async function readBoundedTile(response) {
  if (!response.body) return new Uint8Array();
  const body = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await body.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > MAX_TILE_BYTES) {
        await body.cancel();
        throw new Error('tile-too-large');
      }
      chunks.push(value);
    }
  } finally {
    body.releaseLock();
  }
}

/** Reads only this Orbis family; no Routing, Flow Segment or retry fallback. */
export async function fetchTrafficShadowTile(tile, apiKey, fetchImpl = fetch, now = Date.now) {
  const { z, x, y } = tile;
  const url = new URL(`https://api.tomtom.com/maps/orbis/traffic/tile/flow/${z}/${x}/${y}.pbf`);
  url.search = new URLSearchParams({ apiVersion: '1', key: apiKey, tags: 'relative_speed,road_closure,part_of_two_way_road' });
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { status: response.status === 404 ? 'missing-tile' : 'provider-refused', features: [] };
    }
    const observedAt = new Date(now()).toISOString();
    const date = Date.parse(response.headers.get('date') ?? '');
    const ageHeader = response.headers.get('age');
    const age = ageHeader === null ? 0 : Number(ageHeader);
    if (!Number.isFinite(date) || date > Date.parse(observedAt) + 30_000 || !Number.isSafeInteger(age) || age < 0) {
      await response.body?.cancel();
      return { status: 'unknown-freshness', features: [], observedAt };
    }
    const cacheAgeMs = Math.max(age * 1000, Date.parse(observedAt) - date);
    if (cacheAgeMs > MAX_HTTP_AGE_MS) {
      await response.body?.cancel();
      return { status: 'stale-tile', features: [], observedAt, cacheAgeMs };
    }
    const bytes = await readBoundedTile(response);
    return { ...decodeTomtomOrbisFlowTile(bytes, tile), observedAt, cacheAgeMs };
  } catch (error) {
    return { status: error.message === 'tile-too-large' ? 'tile-too-large' : 'tile-unavailable', features: [] };
  }
}

function classifyDirection({ status, features }, corridors, direction) {
  if (status !== 'decoded') return { status };
  const matches = features.map(feature => matchTomtomOrbisFlowFeature(feature, corridors));
  const target = matches.filter(match => match.corridorId === direction);
  if (target.length > 1) return { status: 'ambiguous', reason: 'competing-features' };
  if (target.length === 1) return target[0];
  if (matches.some(match => match.reason === 'competing-corridors')) {
    return { status: 'ambiguous', reason: 'competing-corridors' };
  }
  return { status: 'unmatched', reason: 'insufficient-direction-evidence' };
}

export function makeTrafficShadowOutput(file) {
  return {
    async inspect(slot) {
      try {
        const [bytes] = await file.download();
        const value = JSON.parse(bytes.toString('utf8'));
        const cells = value.cells;
        const identities = Array.isArray(cells) ? new Set(cells.map(cell => `${cell.crossing}:${cell.direction}`)) : null;
        const expected = SHADOW_CROSSINGS.flatMap(slug => SHADOW_DIRECTIONS.map(direction => `${slug}:${direction}`));
        if (value.slot !== slot || value.schema !== 1 || cells?.length !== expected.length
          || expected.some(identity => !identities?.has(identity))) {
          return 'existing-invalid';
        }
        return 'already-recorded';
      } catch (error) {
        if (error.code === 404) return null;
        if (error instanceof SyntaxError || error instanceof TypeError) return 'existing-invalid';
        throw error;
      }
    },
    create: async (summary) => {
      try {
        await file.save(JSON.stringify(summary), {
          contentType: 'application/json',
          resumable: false,
          preconditionOpts: { ifGenerationMatch: 0 },
        });
        return 'recorded';
      } catch (error) {
        if (error.code === 412) return 'already-recorded';
        throw error;
      }
    },
  };
}

export async function runTrafficShadowPilot({
  slot, owner, corridors, readConfig, loadKey, ledger, output,
  requestTile = fetchTrafficShadowTile, now = Date.now,
}) {
  if (!trafficShadowSlot(slot, now())) return 'invalid-slot';
  const initial = await readConfig();
  if (!initial.enabled || initial.tileCap <= 0) return 'disabled';
  const existing = await output.inspect(slot);
  if (existing) return existing;

  const apiKey = await loadKey();
  if (!apiKey || !trafficShadowSlot(slot, now())) return 'pilot-unavailable';
  if (!await ledger.claimSlot(owner)) return 'already-running';

  const started = now();
  const cells = [];
  let stopReason;
  for (const { key, tile, targets } of trafficShadowTiles(corridors.crossings)) {
    if (!stopReason && (!trafficShadowSlot(slot, now()) || now() - started >= MAX_RUN_MS)) {
      stopReason = 'slot-expired';
    }
    const before = stopReason ? null : await readConfig();
    if (before && (!before.enabled || before.tileCap <= 0)) stopReason = 'disabled';
    if (!trafficShadowSlot(slot, now()) || now() - started >= MAX_RUN_MS) stopReason ??= 'slot-expired';
    const reservation = stopReason ?? await ledger.reserveTile(owner, key, before.tileCap);

    let result = { status: reservation, features: [] };
    if (reservation === 'reserved') {
      const current = await readConfig();
      if (!current.enabled || current.tileCap < before.tileCap) stopReason = 'disabled';
      if (!trafficShadowSlot(slot, now()) || now() - started >= MAX_RUN_MS) stopReason ??= 'slot-expired';
      result = stopReason ? { status: stopReason, features: [] } : await requestTile(tile, apiKey);
      if (result.status === 'provider-refused') stopReason = 'provider-refused';
    }
    for (const { crossing, direction } of targets) {
      cells.push({
        crossing: crossing.slug,
        direction,
        l1: classifyDirection(result, crossing.corridors, direction),
        observedAt: result.observedAt ?? null,
        cacheAgeMs: result.cacheAgeMs ?? null,
        l2: 'missing-route-proof',
        l3: 'missing-independent-reference',
      });
    }
  }

  const tileReserved = await ledger.slotUnits(owner);
  if (tileReserved === null || now() - started >= 110_000) return 'lease-expired';
  return output.create({
    schema: 1, slot, source: 'tomtom-orbis-v1', geometry: corridors.source,
    units: { tileReserved, routing: 0, flowSegment: 0 }, cells,
  });
}
