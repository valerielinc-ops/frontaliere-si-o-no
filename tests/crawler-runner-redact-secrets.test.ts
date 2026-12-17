// @vitest-environment node
/**
 * Il PAT del crawler non deve comparire in nessun file caricato nel bucket dei log.
 * Tutti i token qui sono inventati: nessun valore reale entra nei test.
 */
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED, envLiterals, redactSecrets } from '../infra/crawler-runner/redact-secrets.mjs';

const run = promisify(execFile);
const INFRA = path.resolve(import.meta.dirname, '../infra/crawler-runner');
const REDACT_CLI = path.join(INFRA, 'redact-secrets.mjs');
const ENTRY = fs.readFileSync(path.join(INFRA, 'crawler-entry.sh'), 'utf8');

const FAKE_PAT = 'ghp_FAKEtestToken0123456789abcdefABCDEF';
const FAKE_PAT_B64 = Buffer.from(`x-access-token:${FAKE_PAT}`).toString('base64');
const FAKE_FINE_GRAINED = 'github_pat_11FAKE0000_abcdefghijklmnopqrstuvwxyz0123456789';

const block = (name: string) => {
  const start = ENTRY.indexOf(`# BEGIN ${name}`);
  const end = ENTRY.indexOf(`# END ${name}`);
  expect(start, `BEGIN ${name}`).toBeGreaterThanOrEqual(0);
  expect(end, `END ${name}`).toBeGreaterThan(start);
  return ENTRY.slice(start, end);
};

const tmpDirs: string[] = [];
const mkTmp = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => { for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

/** Non deve contenere il token ne' una sua forma codificata. */
function expectNoSecret(text: string, label = 'testo') {
  for (const needle of [FAKE_PAT, FAKE_PAT_B64, FAKE_FINE_GRAINED, 'FAKEtestToken']) {
    expect(text.includes(needle), `${label} contiene ${needle.slice(0, 12)}…`).toBe(false);
  }
}

describe('redactSecrets: le forme che portano una credenziale', () => {
  const none = { literals: [] as string[] };

  it('credenziali in un URL (le righe che la traccia di git ha registrato davvero)', () => {
    const lines = [
      `git remote set-url origin https://x-access-token:${FAKE_PAT}@github.com/valerielinc-ops/frontaliere-si-o-no.git`,
      `git remote-https origin https://x-access-token:${FAKE_PAT}@github.com/valerielinc-ops/frontaliere-si-o-no.git`,
      `fatal: unable to access 'https://user:pa%40ss@example.com/repo.git/': The requested URL returned error: 403`,
      `fetch https://${FAKE_PAT}@github.com/o/r.git`,
      `fetch https://opaquesecretvalue@github.com/o/r.git`,
    ];
    const out = lines.map((line) => redactSecrets(line, none));
    expect(out[0]).toBe('git remote set-url origin https://x-access-token:[REDACTED]@github.com/valerielinc-ops/frontaliere-si-o-no.git');
    expect(out[1]).toBe('git remote-https origin https://x-access-token:[REDACTED]@github.com/valerielinc-ops/frontaliere-si-o-no.git');
    expect(out[2]).toContain('https://user:[REDACTED]@example.com/repo.git/');
    expect(out[2]).not.toContain('pa%40ss');
    expect(out[3]).toBe('fetch https://[REDACTED]@github.com/o/r.git');
    expect(out[4]).toBe('fetch https://[REDACTED]@github.com/o/r.git');
    for (const line of out) expectNoSecret(line);
  });

  it('header Authorization in ogni forma (header, git config, -c, JSON), scheme conservato', () => {
    const cases: Array<[string, string]> = [
      [`Authorization: Basic ${FAKE_PAT_B64}`, 'Authorization: Basic [REDACTED]'],
      [`authorization: bearer ${FAKE_PAT}`, 'authorization: bearer [REDACTED]'],
      [`http.https://github.com/.extraheader=AUTHORIZATION: basic ${FAKE_PAT_B64}`, 'http.https://github.com/.extraheader=AUTHORIZATION: basic [REDACTED]'],
      [`git -c http.extraheader="AUTHORIZATION: basic ${FAKE_PAT_B64}" push origin main`, 'git -c http.extraheader="AUTHORIZATION: basic [REDACTED]" push origin main'],
      [`{"Authorization":"Bearer ${FAKE_PAT}","accept":"x"}`, '{"Authorization":"Bearer [REDACTED]","accept":"x"}'],
      ['Proxy-Authorization: Basic Zm9vOmJhcg==', 'Proxy-Authorization: Basic [REDACTED]'],
    ];
    for (const [input, expected] of cases) {
      const out = redactSecrets(input, none);
      expect(out, input.slice(0, 40)).toBe(expected);
      expectNoSecret(out);
    }
  });

  it('token GitHub classici e a grana fine, x-access-token: e il suo base64, token OAuth e campi JSON', () => {
    expect(redactSecrets(`token ${FAKE_PAT} fine`, none)).toBe('token [REDACTED] fine');
    for (const prefix of ['gho', 'ghu', 'ghs', 'ghr']) {
      expect(redactSecrets(`${prefix}_FAKE0123456789abcdefghijklmnop`, none)).toBe(REDACTED);
    }
    expect(redactSecrets(`PAT=${FAKE_FINE_GRAINED}`, none)).toBe('PAT=[REDACTED]');
    expect(redactSecrets(`user x-access-token:${FAKE_PAT} ok`, none)).toBe('user x-access-token:[REDACTED] ok');
    expect(redactSecrets(`header ${FAKE_PAT_B64}`, none)).toBe('header [REDACTED]');
    expect(redactSecrets('Bearer ya29.a0FAKEoauthTokenValue0123456789_-abc', none)).toBe('Bearer [REDACTED]');
    expect(redactSecrets('{"access_token":"ya29.FAKE","expires_in":3599,"refresh_token":"1//fake"}', none))
      .toBe('{"access_token":"[REDACTED]","expires_in":3599,"refresh_token":"[REDACTED]"}');
  });

  it('il valore letterale di una variabile segreta e il suo base64 vengono tolti anche in un formato sconosciuto', () => {
    const literals = envLiterals({ GITHUB_PAT: 'unusual-format-secret-777', MY_SERVICE_TOKEN: 'another-opaque-value-xyz', HOME: '/home/someone/long/path/value', SHORT_TOKEN: 'abc' });
    expect(literals).toContain('unusual-format-secret-777');
    expect(literals).toContain('another-opaque-value-xyz');
    expect(literals).not.toContain('/home/someone/long/path/value');   // nome non segreto
    expect(literals).not.toContain('abc');                              // troppo corto: falsi positivi ovunque
    const line = `weird dump unusual-format-secret-777 and ${Buffer.from('x-access-token:unusual-format-secret-777').toString('base64')} and another-opaque-value-xyz`;
    const out = redactSecrets(line, { literals });
    expect(out).toBe('weird dump [REDACTED] and [REDACTED] and [REDACTED]');
  });

  it('non tocca le righe senza segreti (nemmeno URL normali o ssh) ed e\' idempotente', () => {
    const benign = [
      'git remote-https origin https://github.com/valerielinc-ops/frontaliere-si-o-no.git',
      '10:56:01.123456 trace.c:416 performance: 0.841 s: git command: git fetch --depth 50 --quiet origin 0123456789abcdef',
      'ssh://git@github.com/o/r.git',
      'x-access-token e Authorization menzionati senza valore',
      'Il token e\' stato ruotato; authorization failed',
      'url https://example.com:8080/path?x=1#frag',
    ];
    for (const line of benign) expect(redactSecrets(line, none), line).toBe(line);
    const dirty = `a https://x-access-token:${FAKE_PAT}@github.com/o/r.git Authorization: Basic ${FAKE_PAT_B64}`;
    const once = redactSecrets(dirty, none);
    expect(redactSecrets(once, none)).toBe(once);
  });
});

describe('redact-secrets.mjs da riga di comando', () => {
  const env = { PATH: process.env.PATH ?? '', GITHUB_PAT: 'cli-literal-secret-value-123' };

  it('stdin -> stdout, riga per riga, anche con il valore letterale di GITHUB_PAT', () => {
    const input = `uno\nhttps://x-access-token:${FAKE_PAT}@github.com/o/r.git\ncli-literal-secret-value-123\nultima senza newline`;
    const out = spawnSync(process.execPath, [REDACT_CLI], { input, encoding: 'utf8', env });
    expect(out.status).toBe(0);
    expect(out.stdout).toBe('uno\nhttps://x-access-token:[REDACTED]@github.com/o/r.git\n[REDACTED]\nultima senza newline');
  });

  it('--in-place riscrive ricorsivamente i file, salta i symlink e lascia intatti i byte non toccati', () => {
    const dir = mkTmp('redact-cli-');
    fs.mkdirSync(path.join(dir, 'sub'));
    const binary = Buffer.from([0x00, 0xff, 0xfe, 0x0a, 0x80, 0x0a]);
    fs.writeFileSync(path.join(dir, 'a.log'), `x-access-token:${FAKE_PAT}\n`);
    fs.writeFileSync(path.join(dir, 'sub', 'b.json'), `{"k":"Authorization: Bearer ${FAKE_PAT}"}`);
    fs.writeFileSync(path.join(dir, 'sub', 'bin.dat'), binary);
    fs.writeFileSync(path.join(dir, 'utf8.log'), 'perché caffè €\n');
    const outside = path.join(mkTmp('redact-outside-'), 'outside.txt');
    fs.writeFileSync(outside, FAKE_PAT);
    fs.symlinkSync(outside, path.join(dir, 'link.txt'));

    const out = spawnSync(process.execPath, [REDACT_CLI, '--in-place', dir], { encoding: 'utf8', env });
    expect(out.status).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'a.log'), 'utf8')).toBe('x-access-token:[REDACTED]\n');
    expect(fs.readFileSync(path.join(dir, 'sub', 'b.json'), 'utf8')).toBe('{"k":"Authorization: Bearer [REDACTED]"}');
    expect(fs.readFileSync(path.join(dir, 'sub', 'bin.dat')).equals(binary)).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'utf8.log'), 'utf8')).toBe('perché caffè €\n');
    expect(fs.readFileSync(outside, 'utf8')).toBe(FAKE_PAT);        // il symlink non si segue
    expect(fs.readdirSync(dir).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('un errore (percorso inesistente, argomenti inattesi) esce non zero: chi lo lancia non deve caricare l\'originale', () => {
    expect(spawnSync(process.execPath, [REDACT_CLI, '--in-place', '/nonexistent-path-xyz'], { encoding: 'utf8', env }).status).toBe(1);
    expect(spawnSync(process.execPath, [REDACT_CLI, '--in-place'], { encoding: 'utf8', env }).status).toBe(1);
    expect(spawnSync(process.execPath, [REDACT_CLI, 'file.txt'], { encoding: 'utf8', env }).status).toBe(1);
  });
});

describe('crawler-entry.sh: il token non entra in nessun argv e non esce nei file caricati', () => {
  it('il sorgente non costruisce piu\' URL con il token (ne\' per git ne\' per altro) e carica tutto da gcs_put', () => {
    expect(ENTRY).not.toMatch(/x-access-token:\$\{?GITHUB_PAT/u);
    expect(ENTRY).not.toMatch(/\$\{?(GITHUB_PAT|GH_TOKEN)\}?@/u);
    expect(ENTRY).not.toMatch(/set-url origin "https:\/\/[^"]*\$\{?(GITHUB_PAT|GH_TOKEN)/u);
    // gcs_put_raw esiste solo come corpo interno di gcs_put: nessun altro punto carica senza filtro
    const calls = ENTRY.split('\n').filter((line) => /\bgcs_put_raw\b/u.test(line) && !line.trim().startsWith('#'));
    expect(calls.length).toBe(3);                   // definizione + .tgz + file filtrato, tutte dentro il blocco upload-redazione
    for (const line of calls) expect(block('upload-redazione')).toContain(line);
    // ogni tar dei log passa da pack_logs: nessun `tar -czf` di crawler-generation fuori dalla funzione
    expect(ENTRY.split('\n').filter((line) => /tar -czf .*crawler-generation/u.test(line) && !block('upload-redazione').includes(line))).toEqual([]);
  });

  it('con GIT_TRACE_PERFORMANCE acceso, git si autentica col token e la traccia NON lo contiene', async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => { seen.push(String(req.headers.authorization ?? '')); res.statusCode = 404; res.end('no'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const dir = mkTmp('git-auth-');
    const scope = `http://127.0.0.1:${port}/`;
    try {
      const script = `set -euo pipefail
${block('git-auth')}
cd "$DIR" && git init -q repo && cd repo
git remote add origin "${scope}owner/repo.git"
crawler_git_auth_env "$GITHUB_PAT" "${scope}"
export GIT_TRACE_PERFORMANCE="$DIR/git-perf.log" GIT_TRACE="$DIR/git-trace.log" GIT_TRACE2_PERF="$DIR/git-trace2.log"
git fetch origin main >/dev/null 2>&1 || true
git remote get-url origin > "$DIR/origin-url.txt"
`;
      await run('bash', ['-c', script], { env: { PATH: process.env.PATH ?? '', HOME: dir, DIR: dir, GITHUB_PAT: FAKE_PAT, GIT_CONFIG_NOSYSTEM: '1' } });
    } finally { await new Promise((resolve) => server.close(resolve)); }

    // il canale funziona: il server ha ricevuto proprio l'extraheader atteso
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((value) => value === `basic ${FAKE_PAT_B64}`)).toBe(true);
    // ...e nessun argv, URL o file di git lo contiene
    expect(fs.readFileSync(path.join(dir, 'origin-url.txt'), 'utf8').trim()).toBe(`${scope}owner/repo.git`);
    const perf = fs.readFileSync(path.join(dir, 'git-perf.log'), 'utf8');
    expect(perf).toMatch(/git command: \S*git fetch origin main/u);     // la traccia c'e' (non e' vuota per caso)
    expect(perf).toContain(`git remote-http origin ${scope}owner/repo.git`);   // l'URL registrato e' senza credenziali
    for (const file of ['git-perf.log', 'git-trace.log', 'git-trace2.log']) expectNoSecret(fs.readFileSync(path.join(dir, file), 'utf8'), file);
    expectNoSecret(fs.readFileSync(path.join(dir, 'repo', '.git', 'config'), 'utf8'), '.git/config');
  });

  /** Esegue upload-redazione con un curl finto che salva ogni file che sarebbe stato caricato. */
  async function uploadScenario(extra: string, envExtra: Record<string, string> = {}) {
    const dir = mkTmp('upload-');
    const captured = path.join(dir, 'captured');
    fs.mkdirSync(captured);
    const script = `set -euo pipefail
log() { :; }
BUCKET=test-bucket
RUNNER_TEMP="$DIR/runner-temp"; mkdir -p "$RUNNER_TEMP"
metadata_token() { printf 'fake-oauth'; }
N=0
curl() { local a name=""; for a in "$@"; do case "$a" in name=*|*'&name='*) name="\${a##*name=}" ;; esac; done
  for a in "$@"; do case "$a" in @*) N=$((N + 1)); cp "\${a#@}" "$DIR/captured/$N-$(printf '%s' "$name" | tr '/' '_')" ;; esac; done; }
${block('upload-redazione')}
${extra}
`;
    const result = await run('bash', ['-c', script], {
      env: { PATH: process.env.PATH ?? '', DIR: dir, GITHUB_PAT: FAKE_PAT, CRAWLER_REDACT_SECRETS: REDACT_CLI, ...envExtra },
    }).then((r) => ({ code: 0, out: r.stdout + r.stderr }), (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }));
    return { dir, captured, result, files: fs.readdirSync(captured) };
  }

  it('git-perf.log e archivio dei log: anche se contengono il token (traccia vecchia, errore di un crawler) NON lo caricano', async () => {
    const { captured, result, files } = await uploadScenario(`
mkdir -p "$RUNNER_TEMP/crawler-generation/group-01"
printf '%s\\n' "fatal: unable to access 'https://x-access-token:$GITHUB_PAT@github.com/o/r.git/': 403" "Authorization: basic ${FAKE_PAT_B64}" "riga normale del crawler" > "$RUNNER_TEMP/crawler-generation/group-01/coop.log"
printf '%s\\n' '{"receipt":true}' > "$RUNNER_TEMP/crawler-generation/group-01/receipt.json"
printf '%s\\n' "10:00:00 trace.c:416 performance: 0.1 s: git command: git remote set-url origin https://x-access-token:$GITHUB_PAT@github.com/valerielinc-ops/frontaliere-si-o-no.git" \\
  "10:00:01 trace.c:416 performance: 0.2 s: git command: git remote-https origin https://x-access-token:$GITHUB_PAT@github.com/valerielinc-ops/frontaliere-si-o-no.git" > "$RUNNER_TEMP/git-perf.log"
gcs_put "$RUNNER_TEMP/git-perf.log" "commit-logs/crawler-wave-test1/01/git-perf.log" text/plain
pack_logs "$RUNNER_TEMP/state.tgz" && gcs_put "$RUNNER_TEMP/state.tgz" "commit-logs/crawler-wave-test1/01/state.tgz"
printf '%s' "$GITHUB_PAT" > "$RUNNER_TEMP/result.json"
gcs_put "$RUNNER_TEMP/result.json" "shadow/crawler-wave-test1/01/result.json"
`);
    expect(result.code, result.out).toBe(0);
    expect(files.length).toBe(3);
    const perf = fs.readFileSync(path.join(captured, files.find((f) => f.endsWith('git-perf.log'))!), 'utf8');
    expect(perf).toContain('git command: git remote set-url origin https://x-access-token:[REDACTED]@github.com/valerielinc-ops/frontaliere-si-o-no.git');
    expectNoSecret(perf, 'git-perf.log');
    expectNoSecret(fs.readFileSync(path.join(captured, files.find((f) => f.endsWith('result.json'))!), 'utf8'), 'result.json');

    const unpack = mkTmp('unpack-');
    const tgz = path.join(captured, files.find((f) => f.endsWith('state.tgz'))!);
    expect(spawnSync('tar', ['-xzf', tgz, '-C', unpack]).status).toBe(0);
    const logText = fs.readFileSync(path.join(unpack, 'crawler-generation', 'group-01', 'coop.log'), 'utf8');
    expect(logText).toContain('riga normale del crawler');
    expect(logText).toContain('https://x-access-token:[REDACTED]@github.com/o/r.git/');
    expectNoSecret(logText, 'coop.log');
    expect(fs.readFileSync(path.join(unpack, 'crawler-generation', 'group-01', 'receipt.json'), 'utf8')).toBe('{"receipt":true}\n');
  });

  it('se il filtro non gira non si carica nulla (fail-closed), ne\' il file ne\' l\'archivio', async () => {
    const { files, result } = await uploadScenario(`
mkdir -p "$RUNNER_TEMP/crawler-generation/group-01"
echo "x-access-token:$GITHUB_PAT" > "$RUNNER_TEMP/crawler-generation/group-01/a.log"
echo "x-access-token:$GITHUB_PAT" > "$RUNNER_TEMP/git-perf.log"
rc=0; gcs_put "$RUNNER_TEMP/git-perf.log" "commit-logs/w/01/git-perf.log" text/plain || rc=$?
echo "gcs_put_rc=$rc"
if pack_logs "$RUNNER_TEMP/state.tgz"; then echo "pack_ok"; else echo "pack_failed"; fi
test ! -e "$RUNNER_TEMP/state.tgz" && echo "no_archive"
`, { CRAWLER_REDACT_SECRETS: '/nonexistent/redact-secrets.mjs' });
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain('gcs_put_rc=1');
    expect(result.out).toContain('pack_failed');
    expect(result.out).toContain('no_archive');
    expect(files).toEqual([]);
  });
});
