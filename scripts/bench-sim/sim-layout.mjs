// THROWAWAY BENCH. The layout registry, read once from R2, then from a file.
import fs from 'node:fs';
import { readSectionTreeLayoutRegistry } from '../lib/section-tree-layout-registry.mjs';
import { parseFanoutAutoThreshold } from '../lib/section-tree-fanout-policy.mjs';
import { stageSectionTreeLayout } from '../lib/section-tree-layout-stage.mjs';
import { sectionTreeLayoutSections } from '../../infra/cloudflare-worker/section-tree-layout-schema.js';

const [command, ...args] = process.argv.slice(2);
const read = () => JSON.parse(fs.readFileSync(process.env.SIM_LAYOUT_REGISTRY, 'utf8'));
const get = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
if (command === 'save') {
  fs.writeFileSync(args[0], JSON.stringify(process.env.SIM_FAKE_LAYOUT ? JSON.parse(process.env.SIM_FAKE_LAYOUT) : await readSectionTreeLayoutRegistry()));
  console.log(`[sim] hash layout: ${sectionTreeLayoutSections(JSON.parse(fs.readFileSync(args[0], 'utf8'))).join(' ')}`);
} else if (command === 'probe') {
  // Read-only question to the live Worker: not part of what is simulated.
} else if (command === 'stage') {
  console.log(JSON.stringify(await stageSectionTreeLayout({
    section: get('section'), locale: get('locale'), percent: Number(get('pct')), threshold: parseFanoutAutoThreshold(get('threshold')), stage: get('stage'), sub: get('sub'), mode: get('mode'),
    workerLayoutConfirmed: args.includes('--worker-layout-confirmed'), registeredUnmeasured: args.includes('--registered-unmeasured'),
    readRegistry: async () => read(), probeWorker: async () => {}, waitSettled: async () => 0,
  })));
} else {
  console.log(JSON.stringify(sectionTreeLayoutSections(read())));
}
