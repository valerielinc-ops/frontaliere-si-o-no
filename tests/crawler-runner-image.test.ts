import fs from 'node:fs';
import os from 'node:os';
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

  it('xvfb-run funziona nell\'immagine: xvfb e xauth sono installati esplicitamente (alten e grace girano con xvfb-run -a)', () => {
    const dockerfile = read('Dockerfile');
    const apt = /apt-get install -y --no-install-recommends ([^\\\n]+)/u.exec(dockerfile)?.[1].split(/\s+/u) ?? [];
    expect(apt).toContain('xvfb');
    expect(apt).toContain('xauth');
  });

  describe('CRAWLER_RUNNER_ONLY_MEMBERS: rilancio mirato', () => {
    const run = (only: string | undefined) => {
      const entry = read('crawler-entry.sh');
      const start = entry.indexOf('ONLY_MEMBERS="${CRAWLER_RUNNER_ONLY_MEMBERS:-}"');
      const end = entry.indexOf('log "membri forzati da CRAWLER_RUNNER_ONLY_MEMBERS: $DUE"');
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const block = entry.slice(start, entry.indexOf('\nfi\n', end) + 4);
      const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'only-'));
      try {
        fs.writeFileSync(path.join(dir, 'wave-plan-14.json'), JSON.stringify({ due: ['uno', 'due'], skipped: [{ slug: 'alten', reason: 'backoff' }, { slug: 'tre', reason: 'tier' }] }));
        const script = `set -euo pipefail\nlog() { echo "LOG $*"; }\ndie() { echo "DIE $*"; exit "${'${2:-1}'}"; }\nGROUP=14\nRUNNER_TEMP=${dir}\nDUE="uno,due"\n${only === undefined ? '' : `export CRAWLER_RUNNER_ONLY_MEMBERS='${only}'\n`}${block}\necho "DUE=$DUE"`;
        const out = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
        return { status: out.status, out: `${out.stdout}${out.stderr}` };
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    };

    it('senza la variabile (o vuota) i membri dovuti restano quelli del piano', () => {
      for (const only of [undefined, '', '  ']) {
        const result = run(only);
        expect(result.status).toBe(0);
        expect(result.out).toContain('DUE=uno,due');
      }
    });

    it('forza solo i membri indicati, anche se saltati dalla fascia o dal backoff', () => {
      const result = run('alten');
      expect(result.status).toBe(0);
      expect(result.out).toContain('DUE=alten');
      expect(result.out).toContain('membri forzati da CRAWLER_RUNNER_ONLY_MEMBERS: alten');
      expect(run('alten, tre,uno').out).toContain('DUE=alten,tre,uno');
    });

    it('un membro che non e\' del gruppo e\' un errore di configurazione (exit 2), non ignorato', () => {
      for (const bad of ['altro', 'alten,altro', 'alt']) {
        const result = run(bad);
        expect(result.status, bad).toBe(2);
        expect(result.out, bad).toContain('non e\' un membro del gruppo 14');
      }
    });

    it('glob e caratteri fuori da [a-z0-9-] non passano: exit 2 prima del launcher, nessun confronto per pattern', () => {
      for (const bad of ['alten*', 'alt*', '*', 'alten?', '[a]lten', 'ALTEN', 'alten;ls', 'alten,', ',alten', 'alten,,tre', 'al ten$', '$(id)']) {
        const result = run(bad);
        expect(result.status, bad).toBe(2);
        expect(result.out, bad).toContain('non e\' una lista di slug');
        expect(result.out, bad).not.toContain('DUE=');
      }
    });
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
    // tetto = 75% del limite cgroup (8 Gi -> 6144, 16 Gi -> 12288), 6144 se illeggibile
    expect(entry).toContain('HEAP_CEIL_MB=6144');
    expect(entry).toContain('[ "$NODE_HEAP_MB" -le "$HEAP_CEIL_MB" ] || NODE_HEAP_MB=$HEAP_CEIL_MB');
    expect(entry).toContain('CG_LIMIT / 1048576 * 3 / 4');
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

  describe('guardia: GROUP_OVERRIDE e CRAWLER_RUNNER_ONLY_MEMBERS solo con un task', () => {
    const run = (env: Record<string, string>) => {
      const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'entry-guard-'));
      const result = spawnSync('bash', [path.join(INFRA, 'crawler-entry.sh')], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: work, WORK_DIR: work, CLOUD_RUN_EXECUTION: 'crawler-wave-test1', ...env },
        timeout: 20_000,
      });
      const touched = fs.readdirSync(work);
      fs.rmSync(work, { recursive: true, force: true });
      return { status: result.status, out: `${result.stdout}${result.stderr}`, touched };
    };

    it('GROUP_OVERRIDE con piu\' di un task: exit 2 con il rimedio, prima di ogni effetto', () => {
      for (const count of ['2', '25']) {
        const result = run({ GROUP_OVERRIDE: '14', CLOUD_RUN_TASK_COUNT: count, CLOUD_RUN_TASK_INDEX: '3' });
        expect(result.status, count).toBe(2);
        expect(result.out, count).toContain('--tasks 1');
        expect(result.touched, count).toEqual([]);
      }
    });

    it('CRAWLER_RUNNER_ONLY_MEMBERS con piu\' di un task: exit 2, anche senza GROUP_OVERRIDE', () => {
      const result = run({ CRAWLER_RUNNER_ONLY_MEMBERS: 'alten', CLOUD_RUN_TASK_COUNT: '25', CLOUD_RUN_TASK_INDEX: '13' });
      expect(result.status).toBe(2);
      expect(result.out).toContain('CRAWLER_RUNNER_ONLY_MEMBERS');
      expect(result.touched).toEqual([]);
    });

    it('un conteggio non numerico e\' un errore di configurazione (exit 2)', () => {
      expect(run({ CLOUD_RUN_TASK_COUNT: 'x', GROUP_OVERRIDE: '14' }).status).toBe(2);
    });

    it('con un solo task (o senza conteggio) la guardia non scatta: si arriva alla delega del gruppo', () => {
      for (const env of [{ CLOUD_RUN_TASK_COUNT: '1' }, {}]) {
        const result = run({ ...env, GROUP_OVERRIDE: '01', CRAWLER_RUNNER_SKIP_GROUPS: '01' });
        expect(result.status).toBe(0);
        expect(result.out).toContain('RUNNER_GROUP_DELEGATED gruppo=01');
      }
    });

    it('un\'ondata normale (25 task, nessun override) non e\' toccata dalla guardia', () => {
      const result = run({ CLOUD_RUN_TASK_COUNT: '25', CLOUD_RUN_TASK_INDEX: '0', CRAWLER_RUNNER_SKIP_GROUPS: '01' });
      expect(result.status).toBe(0);
      expect(result.out).toContain('RUNNER_GROUP_DELEGATED gruppo=01');
    });
  });

  describe('CRAWLER_RUNNER_SKIP_GROUPS: gruppi delegati a un altro job', () => {
    const run = (env: Record<string, string>) => {
      const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'entry-skip-'));
      const result = spawnSync('bash', [path.join(INFRA, 'crawler-entry.sh')], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: work, WORK_DIR: work, CLOUD_RUN_EXECUTION: 'crawler-wave-test1', ...env },
        timeout: 20_000,
      });
      const touched = fs.readdirSync(work);
      fs.rmSync(work, { recursive: true, force: true });
      return { status: result.status, out: `${result.stdout}${result.stderr}`, touched };
    };

    it('con 01 escluso il task del gruppo 01 esce 0 prima di ogni effetto e lo dice nel log', () => {
      const result = run({ GROUP_OVERRIDE: '01', CRAWLER_RUNNER_SKIP_GROUPS: '01' });
      expect(result.status).toBe(0);
      expect(result.out).toContain('RUNNER_GROUP_DELEGATED gruppo=01 delegato a crawler-wave-large');
      expect(result.touched).toEqual([]);                 // ne' /work/runner-temp, ne' clone, ne' stato
      expect(result.out).not.toMatch(/sito allo SHA|lease acquisita|ERRORE/u);
    });

    it('legge l\'indice del task (task 0 = gruppo 01) e tollera spazi nella lista', () => {
      const result = run({ CLOUD_RUN_TASK_INDEX: '0', CRAWLER_RUNNER_SKIP_GROUPS: '02, 01', CRAWLER_RUNNER_DELEGATE_TO: 'altro-job' });
      expect(result.status).toBe(0);
      expect(result.out).toContain('delegato a altro-job');
    });

    it('un gruppo non in lista, e la lista vuota o assente, non cambiano nulla: il task prosegue oltre il punto di esclusione', () => {
      for (const env of [{ CRAWLER_RUNNER_SKIP_GROUPS: '' }, {}, { CRAWLER_RUNNER_SKIP_GROUPS: '02,03' }]) {
        const result = run({ GROUP_OVERRIDE: '01', ...env });
        expect(result.out).not.toContain('RUNNER_GROUP_DELEGATED');
        expect(result.touched).toContain('runner-temp');   // ha superato l\'esclusione (poi si ferma: niente wave-state qui)
      }
    });

    it('una lista malformata e\' un errore di configurazione (exit 2), non un\'esclusione ignorata in silenzio', () => {
      for (const bad of ['1', '01;02', 'abc', '26', '00', '01,,02']) {
        const result = run({ GROUP_OVERRIDE: '01', CRAWLER_RUNNER_SKIP_GROUPS: bad });
        expect(result.status, bad).toBe(2);
        expect(result.out, bad).toContain('CRAWLER_RUNNER_SKIP_GROUPS non valido');
        expect(result.touched, bad).toEqual([]);
      }
    });

    it('l\'esclusione sta prima di wave-state, clone, lease e launcher (quindi nessun report di fallimento ne\' riga di ledger)', () => {
      const entry = read('crawler-entry.sh');
      const skip = entry.indexOf('RUNNER_GROUP_DELEGATED');
      expect(skip).toBeGreaterThan(0);
      for (const later of ['wave-state.mjs resolve', 'git clone --filter=blob:none', 'crawler-group-launcher.mjs run', 'mkdir -p "$WORK"']) {
        expect(entry.indexOf(later), later).toBeGreaterThan(skip);
      }
    });
  });

  it('il calcolo del tetto dell\'heap: 8 Gi -> 6144, 16 Gi -> 12288, illeggibile o implausibile -> 6144', () => {
    const entry = read('crawler-entry.sh');
    const block = entry.slice(entry.indexOf('HEAP_CEIL_MB=6144'), entry.indexOf('export NODE_OPTIONS'));
    const eval_ = (cgroupBytes: string | null, requested: string) => {
      const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'heap-'));
      try {
        const file = path.join(dir, 'memory.max');
        if (cgroupBytes !== null) fs.writeFileSync(file, `${cgroupBytes}\n`);
        const script = block.replaceAll('/sys/fs/cgroup/memory.max', file).replaceAll('/sys/fs/cgroup/memory/memory.limit_in_bytes', path.join(dir, 'nope'))
          + 'echo "$NODE_HEAP_MB"';
        const out = spawnSync('bash', ['-c', `set -euo pipefail\nNODE_HEAP_MB=${requested}\n${script}`], { encoding: 'utf8' });
        return out.stdout.trim();
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    };
    const GIB = 1024 ** 3;
    expect(eval_(String(8 * GIB), '6144')).toBe('6144');
    expect(eval_(String(8 * GIB), '9000')).toBe('6144');
    expect(eval_(String(16 * GIB), '10240')).toBe('10240');
    expect(eval_(String(16 * GIB), '20000')).toBe('12288');
    expect(eval_('max', '9000')).toBe('6144');          // cgroup v2 senza limite
    expect(eval_(null, '9000')).toBe('6144');           // file assente
    expect(eval_(String(1 * GIB), '4096')).toBe('4096'); // limite implausibile (<2048 MB di tetto): resta 6144, il default passa
    expect(eval_(String(512 * GIB), '9000')).toBe('6144');
  });
});
