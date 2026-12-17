// W0-G (F0.10): immediate build-memory interventions that are not the rewrite of the
// SSG. Swap sized to a TOTAL; explicit heap on every `node` reading dist.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { PREFLIGHT_MIN_SWAP_MB } from '../build-plugins/shared/buildMemoryGuard';

const SCRIPT = path.resolve('scripts/ci/grow-build-swap.sh');

describe('grow-build-swap.sh sizes the swapfile to a total', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  function plan(swapTotalKb: number | null) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grow-swap-'));
    dirs.push(dir);
    const meminfo = path.join(dir, 'meminfo');
    fs.writeFileSync(meminfo, [
      'MemTotal:       16373792 kB',
      'MemFree:         1000000 kB',
      ...(swapTotalKb === null ? [] : [`SwapTotal:      ${swapTotalKb} kB`]),
      'SwapFree:       3000000 kB',
    ].join('\n'));
    const out = execFileSync('bash', [SCRIPT], {
      env: { PATH: process.env.PATH, GROW_SWAP_PLAN_ONLY: '1', GROW_SWAP_MEMINFO: meminfo },
      encoding: 'utf8',
    });
    return Object.fromEntries(
      out.trim().replace(/^plan:\s*/, '').split(/\s+/).map((kv) => kv.split('=')),
    ) as Record<string, string>;
  }

  it('adds the difference to a 12 GiB total: nothing on the image -> +12 GiB', () => {
    expect(plan(0)).toEqual({ current_mb: '0', target_mb: '12288', add_mb: '12288' });
  });
  it('adds the difference when the image already has the classic 3 GiB swap', () => {
    expect(plan(3 * 1024 * 1024)).toMatchObject({ current_mb: '3072', add_mb: '9216' });
  });
  it('the run 43520109946 leg (8191 MB total) is topped up, not left short', () => {
    expect(plan(8191 * 1024)).toMatchObject({ current_mb: '8191', add_mb: '4097' });
  });
  it('adds nothing when the image already has enough', () => {
    expect(plan(12 * 1024 * 1024)).toMatchObject({ add_mb: '0' });
    expect(plan(16 * 1024 * 1024)).toMatchObject({ add_mb: '0' });
  });
  it('treats an unreadable SwapTotal as 0 (and so asks for the full target)', () => {
    expect(plan(null)).toMatchObject({ current_mb: '0', add_mb: '12288' });
  });
  it('has a single total constant and no fixed +8 GB size', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    expect(src).toMatch(/^TARGET_TOTAL_GB=12$/m);
    expect(src).not.toMatch(/^SIZE_GB=/m);
    expect(src).toContain('/proc/meminfo');
    expect(src).toContain('::warning::');          // still fail-open with a warning
    expect(src).toMatch(/swap totale/);            // prints the final total
  });
  it('keeps the preflight floor below the target, so a rounding image does not trip it', () => {
    expect(PREFLIGHT_MIN_SWAP_MB).toBeLessThan(12 * 1024);
  });
});

describe('grow-build-swap.sh pre-writes the swapfile on a device-mapper root', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  // Commands are fakes on PATH that append every call to one log; `sudo` just runs its args,
  // so the fakes see exactly what the script asks for. Nothing real is touched.
  function run(opts: { dm: boolean; imageSwapKb: number; ddFails?: boolean; swapoffFails?: boolean }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grow-swap-dm-'));
    dirs.push(dir);
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(dir, 'mnt'));
    const log = path.join(dir, 'calls.log');
    const meminfo = path.join(dir, 'meminfo');
    fs.writeFileSync(meminfo, `MemTotal: 16373792 kB\nSwapTotal: ${opts.imageSwapKb} kB\n`);
    const imageBytes = opts.imageSwapKb * 1024;
    const fake = (name: string, body: string) => {
      fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    };
    fake('sudo', 'echo "sudo $*" >> "$LOG"; exec "$@"');
    fake('fallocate', 'echo "fallocate $*" >> "$LOG"');
    fake('dd', `echo "dd $*" >> "$LOG"; ${opts.ddFails ? 'exit 1' : 'exit 0'}`);
    fake('mkswap', 'echo "mkswap $*" >> "$LOG"');
    fake('chmod', 'echo "chmod $*" >> "$LOG"');
    fake('rm', 'echo "rm $*" >> "$LOG"');
    fake('swapoff', `echo "swapoff $*" >> "$LOG"; ${opts.swapoffFails ? 'exit 1' : 'exit 0'}`);
    // Listing calls (--show...) are queries and are not logged; only real swapon <file> is.
    fake('swapon', `
case "$1" in
  --show=NAME,TYPE,SIZE)
    [ "${imageBytes}" -gt 0 ] && echo "/swapfile file ${imageBytes}"
    echo "/dev/zram0 partition 1073741824"
    exit 0 ;;
  --show*|"") exit 0 ;;
esac
echo "swapon $*" >> "$LOG"`);
    fake('findmnt', `echo "${opts.dm ? '/dev/mapper/cow-root' : '/dev/sda1'}"`);
    fake('df', 'echo "Filesystem 1048576-blocks Used Available Capacity Mounted"; echo "x 100000 1 90000 1% /mnt"');
    fake('free', 'exit 0');
    const res = spawnSync('bash', [SCRIPT], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        LOG: log,
        GROW_SWAP_FILE: path.join(dir, 'mnt', 'build-swapfile'),
        GROW_SWAP_MEMINFO: meminfo,
      },
      encoding: 'utf8',
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    const real = calls.filter((c) => !c.startsWith('sudo '));
    return { res, real, out: `${res.stdout}${res.stderr}` };
  }
  const idx = (calls: string[], prefix: string) => calls.findIndex((c) => c.startsWith(prefix));

  it('on dm: swaps off the image file swap BEFORE dd, never fallocate, one 12 GiB swapon', () => {
    const { res, real } = run({ dm: true, imageSwapKb: 3 * 1024 * 1024 });
    expect(res.status).toBe(0);
    expect(real.some((c) => c.startsWith('fallocate'))).toBe(false);
    expect(real.filter((c) => c.startsWith('swapoff'))).toEqual(['swapoff /swapfile']);   // zram untouched
    expect(idx(real, 'swapoff')).toBeGreaterThanOrEqual(0);
    expect(idx(real, 'swapoff')).toBeLessThan(idx(real, 'dd '));
    const dd = real.find((c) => c.startsWith('dd '))!;
    expect(dd).toContain('if=/dev/zero');
    expect(dd).toContain('bs=4M');
    expect(dd).toContain('count=3072');                                                    // 12288 MB
    expect(dd).toContain('conv=fsync');
    expect(real.filter((c) => c.startsWith('swapon'))).toHaveLength(1);
    expect(idx(real, 'dd ')).toBeLessThan(idx(real, 'mkswap'));
    expect(idx(real, 'mkswap')).toBeLessThan(idx(real, 'swapon'));
    expect(real.find((c) => c.startsWith('swapon'))).toContain('build-swapfile');
  });

  it('on dm with an image swap already >= 12 GiB: pre-writes anyway', () => {
    const { res, real } = run({ dm: true, imageSwapKb: 12 * 1024 * 1024 });
    expect(res.status).toBe(0);
    expect(real.some((c) => c.startsWith('dd '))).toBe(true);
    expect(real.filter((c) => c.startsWith('swapon'))).toHaveLength(1);
    expect(real.some((c) => c.startsWith('fallocate'))).toBe(false);
  });

  it('on dm with dd failing: re-enables the previous swap, warns, exits 0', () => {
    const { res, real, out } = run({ dm: true, imageSwapKb: 3 * 1024 * 1024, ddFails: true });
    expect(res.status).toBe(0);
    expect(out).toContain('::warning::');
    expect(out).toContain('dd');
    expect(real.filter((c) => c.startsWith('swapon'))).toEqual(['swapon /swapfile']);
    expect(real.some((c) => c.startsWith('mkswap'))).toBe(false);
    expect(idx(real, 'swapoff')).toBeLessThan(idx(real, 'swapon'));
  });

  it('on dm with swapoff failing: no dd, warns, exits 0', () => {
    const { res, real, out } = run({ dm: true, imageSwapKb: 3 * 1024 * 1024, swapoffFails: true });
    expect(res.status).toBe(0);
    expect(out).toContain('::warning::');
    expect(real.some((c) => c.startsWith('dd '))).toBe(false);
  });

  it('off dm: fallocate as before, no swapoff, no dd', () => {
    const { res, real } = run({ dm: false, imageSwapKb: 3 * 1024 * 1024 });
    expect(res.status).toBe(0);
    expect(real.find((c) => c.startsWith('fallocate'))).toContain('-l 9216M');
    expect(real.some((c) => c.startsWith('swapoff'))).toBe(false);
    expect(real.some((c) => c.startsWith('dd '))).toBe(false);
    expect(real.filter((c) => c.startsWith('swapon'))).toHaveLength(1);
  });

  it('off dm with enough image swap: nothing to add, as before', () => {
    const { res, real } = run({ dm: false, imageSwapKb: 12 * 1024 * 1024 });
    expect(res.status).toBe(0);
    expect(real).toEqual([]);
  });
});

describe('every node that reads dist has an explicit heap limit in deploy.yml', () => {
  const doc = YAML.parse(fs.readFileSync(path.resolve('.github/workflows/deploy.yml'), 'utf8')) as any;
  // The locale publish provenance step belongs to the publish workstream.
  const NOT_THIS_PR = new Set(['Write locale publish provenance']);
  const READS_DIST = /\bnode\s+scripts\/\S+\.mjs\b[^\n]*(?:\bdist\b)/;
  const HEAP = /--max-old-space-size=(\d+)/;

  const steps = Object.entries<any>(doc.jobs).flatMap(([job, def]) =>
    (def.steps ?? []).map((step: any) => ({ job, step })));
  const readers = steps.filter(({ step }) =>
    typeof step.run === 'string' && READS_DIST.test(step.run) && !NOT_THIS_PR.has(step.name));

  it('finds the dist readers of build-locale', () => {
    const names = readers.map(({ step }) => step.name);
    expect(names).toEqual(expect.arrayContaining([
      'Prune to locale shard',
      'Hreflang index manifest (pre-barrier, no rewrite)',
      'Hreflang index manifest (keep only reciprocal indexable clusters)',
      'Validate locale shard output',
      'Assert active JobPosting coverage',
    ]));
  });

  it.each(readers.map(({ job, step }) => [`${job} / ${step.name}`, step]))('%s', (_label, step: any) => {
    const heap = HEAP.exec(String(step.env?.NODE_OPTIONS ?? '')) ?? HEAP.exec(String(step.run));
    expect(heap, 'missing --max-old-space-size').not.toBeNull();
    const mb = Number(heap![1]);
    // enough for ~1.2 GB of real use, well under the build's 14336 MB wall
    expect(mb).toBeGreaterThanOrEqual(4096);
    expect(mb).toBeLessThanOrEqual(8192);
  });

  it('does not raise the build wall or the build heap', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
    expect(pkg.scripts['build:ci']).toContain('--max-old-space-size=14336');
  });
});
