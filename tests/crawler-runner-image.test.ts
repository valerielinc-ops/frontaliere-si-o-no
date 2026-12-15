import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const INFRA = path.resolve(__dirname, '../infra/crawler-runner');
const read = (name: string) => fs.readFileSync(path.join(INFRA, name), 'utf8');

describe('immagine del runner: tag e base riproducibili', () => {
  it('la base e\' fissata per digest, non per tag mobile', () => {
    const from = /^FROM (\S+)/mu.exec(read('Dockerfile'))?.[1] ?? '';
    expect(from).toMatch(/^node:22-bookworm-slim@sha256:[0-9a-f]{64}$/u);
  });

  it('il tag dell\'immagine copre Dockerfile (quindi il digest della base) e ogni file copiato nell\'immagine', () => {
    const build = read('build.sh');
    const tagLine = build.split('\n').find((line) => line.startsWith('TAG="$(')) ?? '';
    expect(tagLine).toContain('"$HERE/Dockerfile"');
    expect(tagLine).toContain('"$ROOT/package-lock.json"');
    const copied = /^COPY (.+) \/opt\/crawler-runner\/$/mu.exec(read('Dockerfile'))?.[1].split(/\s+/u) ?? [];
    expect(copied.length).toBeGreaterThan(0);
    for (const file of copied) {
      expect(tagLine, file).toContain(`"$HERE/${file}"`);
      expect(build, file).toContain(`"$HERE/${file}"`);   // e finisce nel contesto di build
    }
  });

  it('il checkout del runner non lancia gc ne\' manutenzione in background', () => {
    const entry = read('crawler-entry.sh');
    const clone = entry.indexOf('git clone --filter=blob:none');
    const gc = entry.indexOf('git config gc.auto 0');
    expect(clone).toBeGreaterThan(0);
    expect(gc).toBeGreaterThan(clone);
    expect(entry).toContain('git config maintenance.auto false');
    // prima del primo fetch del download minimo e prima del lancio dei crawler
    expect(gc).toBeLessThan(entry.indexOf('git fetch --depth 50 --quiet origin "$WAVE_SITE_COMMIT"'));
    expect(gc).toBeLessThan(entry.indexOf('crawler-group-launcher.mjs run'));
  });

  it('lo heap di V8 ha un tetto esplicito e limitato (parita\' con il runner di GitHub)', () => {
    const entry = read('crawler-entry.sh');
    expect(entry).toContain('CRAWLER_RUNNER_NODE_MAX_OLD_SPACE_MB:-4096');
    expect(entry).toMatch(/--max-old-space-size=\$\{NODE_HEAP_MB\} --import=\/opt\/crawler-runner\/fs-trace\.mjs/u);
    expect(entry).toContain('[ "$NODE_HEAP_MB" -le 6144 ] || NODE_HEAP_MB=6144');
    // il gap check e i suoi strumenti girano senza NODE_OPTIONS (nessun --import ne' tetto ereditati)
    expect(entry).toContain('env -u NODE_OPTIONS node /opt/crawler-runner/runner-gaps.mjs');
  });

  it('console-ts.mjs: opt-in, nell\'immagine e nel tag, prefissa le righe con i secondi dall\'avvio', () => {
    const entry = read('crawler-entry.sh');
    expect(entry).toContain('CRAWLER_RUNNER_LOG_TS:-0');
    expect(read('Dockerfile')).toContain('console-ts.mjs');
    expect(read('build.sh').match(/console-ts\.mjs/gu)?.length).toBe(2);
    const run = spawnSync(process.execPath, ['--import', path.join(INFRA, 'console-ts.mjs'), '-e', 'console.log("uno"); console.error("due", 3); console.log({ a: 1 })'], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^\[\+\d+\.\ds\] uno\n\[\+\d+\.\ds\] \{ a: 1 \}\n$/u);
    expect(run.stderr).toMatch(/^\[\+\d+\.\ds\] due 3\n$/u);
  });

  it('xvfb-run funziona nell\'immagine: xvfb e xauth sono installati esplicitamente (alten e grace girano con xvfb-run -a)', () => {
    const dockerfile = read('Dockerfile');
    const apt = /apt-get install -y --no-install-recommends ([^\\\n]+)/u.exec(dockerfile)?.[1].split(/\s+/u) ?? [];
    expect(apt).toContain('xvfb');
    expect(apt).toContain('xauth');
  });
});
