import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const mod = await import('../scripts/ci/scan-crawler-fleet-stall.mjs');
const WF = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'crawler-fleet-stall-watchdog.yml'), 'utf8');

const NOW = Date.parse('2026-12-16T03:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const tsv = (rows: Array<[string, number]>) => rows.map(([g, h]) => `${hoursAgo(h)}\tAuto-update crawler group ${g} jobs`).join('\n');

describe('watchdog della flotta crawler (portato sul sito)', () => {
  it('la flotta e\' quella del sito: 25 gruppi, soglia = meta\'', () => {
    expect(mod.EXPECTED_GROUPS).toBe(25);
    expect(mod.MIN_GROUPS_PER_DAY).toBe(13);
    expect(mod.STALL_ISSUE_TITLE).toBe('Crawler fleet: i gruppi non consegnano dati');
  });
  it('conta come consegna il commit `Auto-update crawler group NN jobs` che il Cloud Run Job scrive', () => {
    const rows = mod.parseDeliveryRows(tsv([['03', 2], ['04', 3]])).rows;
    const deliveries = mod.groupDeliveries(rows, NOW);
    expect(deliveries.map((d: any) => d.group).sort()).toEqual(['03', '04']);
  });
  it('un\'ondata sana (>= 13 gruppi in 36 h) non suona; sotto soglia o ferma si', () => {
    const healthy = mod.groupDeliveries(mod.parseDeliveryRows(tsv(Array.from({ length: 20 }, (_, i) => [String(i + 1).padStart(2, '0'), 6] as [string, number]))).rows, NOW);
    expect(mod.stallVerdict({ deliveries: healthy, nowMs: NOW, stallHours: 6, readable: true }).stalled).toBe(false);
    const few = mod.groupDeliveries(mod.parseDeliveryRows(tsv([['01', 30], ['02', 30]])).rows, NOW);
    expect(mod.stallVerdict({ deliveries: few, nowMs: NOW, stallHours: 6, readable: true })).toMatchObject({ stalled: true, reason: 'hard-stop' });
    expect(mod.stallVerdict({ deliveries: [], nowMs: NOW, stallHours: 6, readable: true })).toMatchObject({ stalled: true, reason: 'no-delivery-in-window' });
  });
  it('storia illeggibile = fail-open (nessun verdetto), mai un allarme cieco', () => {
    expect(mod.stallVerdict({ deliveries: [], nowMs: NOW, stallHours: 6, readable: false }).stalled).toBe(false);
  });
});

describe('workflow schedulato, spento di default', () => {
  it('gira solo con vars.CRAWLER_FLEET_WATCHDOG_ENABLED == true, o su dispatch manuale', () => {
    expect(WF).toMatch(/if: \$\{\{ vars\.CRAWLER_FLEET_WATCHDOG_ENABLED == 'true' \|\| github\.event_name == 'workflow_dispatch' \}\}/);
    expect(WF).toMatch(/cron: '26 \*\/2 \* \* \*'/);
    expect(WF).toContain('issues: write');
  });
  it('apre la issue sul sito stesso con il PAT di Remote Config, non col GITHUB_TOKEN', () => {
    expect(WF).toContain('SITE_REPO: ${{ github.repository }}');
    expect(WF).toContain('GH_TOKEN: ${{ env.GITHUB_PAT || secrets.GITHUB_TOKEN }}');
    expect(WF).toContain('node scripts/load-rc-env.mjs');
  });
});
