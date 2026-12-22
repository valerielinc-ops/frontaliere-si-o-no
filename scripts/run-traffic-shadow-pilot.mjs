import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getRemoteConfig } from 'firebase-admin/remote-config';
import { getStorage } from 'firebase-admin/storage';
import { readTrafficShadowConfig, trafficShadowSlot } from '../functions/src/lib/trafficShadowConfig.js';
import { makeTrafficShadowCorridors } from './lib/traffic-shadow-corridors.mjs';
import { makeTrafficShadowLedger } from './lib/traffic-shadow-ledger.mjs';
import { makeTrafficShadowOutput, runTrafficShadowPilot } from './lib/traffic-shadow-pilot.mjs';

function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

async function main() {
  const slot = trafficShadowSlot(process.env.TRAFFIC_SHADOW_SLOT_UTC);
  const bucket = process.env.TRAFFIC_SHADOW_BUCKET;
  if (!slot || !process.env.GOOGLE_APPLICATION_CREDENTIALS || !bucket) return 'pilot-unavailable';

  const app = initializeApp({ credential: applicationDefault(), projectId: 'frontaliere-ticino' });
  const rc = getRemoteConfig(app);
  const readConfig = () => readTrafficShadowConfig({ getFreshTemplate: () => rc.getServerTemplate() });
  const config = await readConfig();
  if (!config.enabled || config.tileCap <= 0) return 'disabled';

  const snapshot = JSON.parse(gunzipSync(readFileSync(
    new URL('../tests/fixtures/border-routing-geometry-v4.osm.json.gz', import.meta.url),
  )).toString('utf8'));
  const corridors = makeTrafficShadowCorridors(snapshot,
    readJson('../data/border-routing-geometry.json'), readJson('../data/border-routing-geometry-review.json'));
  const file = getStorage(app).bucket(bucket).file(`shadow/traffic-pilot/v1/${slot}.json`);

  return runTrafficShadowPilot({
    slot,
    owner: randomUUID(),
    corridors,
    readConfig,
    loadKey: async () => (await rc.getTemplate()).parameters.TOMTOM_API_KEY?.defaultValue?.value,
    ledger: makeTrafficShadowLedger(getFirestore(app), slot),
    output: makeTrafficShadowOutput(file),
  });
}

main().then(status => console.log(`[traffic-shadow-pilot] ${status}`)).catch(() => {
  console.error('[traffic-shadow-pilot] internal-error');
  process.exitCode = 1;
});
