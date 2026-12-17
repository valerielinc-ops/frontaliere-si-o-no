#!/usr/bin/env node
/**
 * `install-swiss-runner.sh doctor`: tells what is broken on the Mac of the Swiss runner, in the order the work
 * flows (the first `blocco` is the one to fix first). Every check has one outcome (`ok`, `avviso`, `blocco`), one
 * line and, when there is one, the command that fixes it. Read-only: nothing is installed, restarted or written
 * (the only thing it runs besides reading is the Remote Config loader, whose output is dropped unread).
 *
 *   node scripts/dev/swiss-runner-doctor.mjs [--json] [--site PATH] [--sa FILE] [--log FILE] [--plist FILE] [--label NAME]
 *
 * Exit 0 without blockers, 1 with blockers, 2 for a bad option. A check that itself fails or does not answer
 * within CHECK_TIMEOUT_MS is an `avviso`, never a crash.
 *
 * The runner calls `heartbeatDoctor` once per cycle: at most every 30 minutes it runs the checks (except the one
 * on its own signal) and the heartbeat carries `{ ok, firstBlock: { id, summary }, checkedAt }`. A blocker that
 * lasts more than 30 minutes opens (or comments on) one issue with a stable title, through the same channel the
 * runner already uses for portal stops: scripts/lib/github-issue-creator.mjs with the GITHUB_PAT of Remote Config.
 *
 * The facts come from `probes` (injected: tests use fakes); `summary` never holds a path, a host or a credential,
 * so it may travel in the heartbeat. Only `fix` may name paths, and it never leaves this Mac.
 */
import { execFile } from 'node:child_process';
import { createSign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

export const DEFAULT_LABEL = 'ch.frontaliere.swiss-runner';
export const CHECK_TIMEOUT_MS = 12_000;
/** The order the work flows in: the first `blocco` named is the most upstream one. */
export const CHECK_ORDER = Object.freeze([
  'service', 'code', 'codex_login', 'service_account', 'remote_config', 'egress', 'chrome', 'fonts', 'disk', 'signal',
]);
export const DOCTOR_SUMMARY_EVERY_MS = 30 * 60 * 1000;
export const BLOCK_ISSUE_AFTER_MS = 30 * 60 * 1000;
export const BLOCK_ISSUE_REPEAT_MS = 24 * 60 * 60 * 1000;
export const BLOCK_ISSUE_TITLE = 'Runner svizzero fermo: il doctor segnala un blocco';
export const SITE_REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
/** Same bound as the sweep's SWISS_RUNNER_CODE_MAX_AGE_MS: older code is treated as offline by the server. */
export const CODE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** The sweep treats a runner silent for 10 minutes as offline (SWISS_RUNNER_HEARTBEAT_STALE_MS). */
export const SIGNAL_BLOCK_MS = 10 * 60 * 1000;
export const SIGNAL_WARN_MS = 5 * 60 * 1000;
/** Codex renews a login whose `last_refresh` is older than 8 days; a refresh token unused for a month is assumed dead. */
export const LOGIN_RENEW_AFTER_MS = 8 * 24 * 60 * 60 * 1000;
export const LOGIN_DEAD_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const DISK_BLOCK_BYTES = 1024 ** 3;
export const DISK_WARN_BYTES = 5 * 1024 ** 3;
export const REQUIRED_FONTS = Object.freeze(['functions/assets/fonts/SourceSans3-Regular.ttf', 'functions/assets/fonts/SourceSans3-Bold.ttf']);
// The two sources of local-runner.mjs EGRESS_SOURCES (not imported: local-runner imports this module).
const EGRESS_SOURCES = Object.freeze(['https://ipinfo.io/country', 'https://ipapi.co/country/']);
const SYSTEM_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const STATUS_RANK = { ok: 0, avviso: 1, blocco: 2 };

/** A path or word safe to paste into a shell. */
export function shellQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

function ago(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} giorni`;
}

// ── Evaluation: facts in, one outcome out ───────────────────────────────────

/** Each evaluator returns `{ status, summary, fix? }`; `summary` is path-free. */
export const EVALUATORS = Object.freeze({
  service(facts, ctx) {
    const installScript = `bash ${shellQuote(ctx.installScript)}`;
    if (!facts.loaded) {
      return {
        status: 'blocco',
        summary: facts.plistExists ? 'il servizio launchd esiste ma non è caricato' : 'il servizio launchd non è installato',
        fix: `${installScript} install --checkout ${shellQuote(ctx.site)}`,
      };
    }
    if (Number.isInteger(facts.lastExit) && facts.lastExit !== 0) {
      return { status: 'avviso', summary: `servizio caricato, ma l'ultimo ciclo è uscito con codice ${facts.lastExit}`, fix: `${installScript} status` };
    }
    return { status: 'ok', summary: `servizio caricato${facts.state ? ` (${facts.state})` : ''}` };
  },

  code(facts, ctx) {
    const gitDir = shellQuote(ctx.site);
    if (facts.branch && facts.branch !== 'main') {
      return { status: 'avviso', summary: `il checkout è sul ramo «${String(facts.branch).slice(0, 40)}»: gira com'è, senza aggiornarsi`, fix: `git -C ${gitDir} switch main` };
    }
    if (facts.dirtyCode > 0) {
      return {
        status: 'blocco',
        summary: `${facts.dirtyCode} file di codice modificati in locale: il runner non prende lavoro (stale_code)`,
        fix: `git -C ${gitDir} status --short`,
      };
    }
    if (!facts.originKnown) {
      return { status: 'avviso', summary: 'origin/main non noto in questo checkout', fix: `git -C ${gitDir} fetch origin main` };
    }
    const commit = facts.head ? ` (${String(facts.head).slice(0, 12)})` : '';
    if (facts.behind > 0) {
      const codeAgeMs = facts.headCommittedAt ? ctx.nowMs - facts.headCommittedAt : null;
      const stale = codeAgeMs !== null && codeAgeMs > CODE_MAX_AGE_MS;
      return {
        status: stale ? 'blocco' : 'avviso',
        summary: `indietro di ${facts.behind} commit rispetto a origin/main${commit}${codeAgeMs !== null ? `, codice di ${ago(codeAgeMs)} fa` : ''}${stale ? ': il server lo considera fermo' : ''}`,
        fix: `git -C ${gitDir} fetch origin main && git -C ${gitDir} merge --ff-only origin/main`,
      };
    }
    return { status: 'ok', summary: `codice aggiornato a origin/main${commit}` };
  },

  codex_login(facts, ctx) {
    const fix = 'codex login';
    if (!facts.exists) return { status: 'blocco', summary: 'login Codex assente su questo Mac', fix };
    if (!facts.parsed) return { status: 'blocco', summary: 'login Codex illeggibile', fix };
    if (facts.hasApiKey && !facts.hasRefreshToken) return { status: 'ok', summary: 'login Codex con chiave API' };
    if (!facts.hasRefreshToken) return { status: 'blocco', summary: 'login Codex senza credenziali utilizzabili', fix };
    const refreshedAgo = facts.lastRefreshMs ? ctx.nowMs - facts.lastRefreshMs : null;
    if (refreshedAgo === null) return { status: 'avviso', summary: 'login Codex senza data di rinnovo: scadenza non verificabile', fix };
    if (refreshedAgo > LOGIN_DEAD_AFTER_MS) {
      return { status: 'blocco', summary: `login Codex non rinnovato da ${ago(refreshedAgo)}: probabilmente scaduto`, fix };
    }
    if (refreshedAgo > LOGIN_RENEW_AFTER_MS) {
      return { status: 'avviso', summary: `login Codex rinnovato ${ago(refreshedAgo)} fa: si rinnova al prossimo uso`, fix };
    }
    return { status: 'ok', summary: `login Codex valido (rinnovato ${ago(Math.max(0, refreshedAgo))} fa)` };
  },

  service_account(facts, ctx) {
    const fix = `copia il service account in ${shellQuote(ctx.saFile)} (stesso nome, permessi 600)`;
    if (!facts.exists) return { status: 'blocco', summary: 'service account assente', fix };
    if (!facts.readable) return { status: 'blocco', summary: 'service account non leggibile', fix: `chmod 600 ${shellQuote(ctx.saFile)}` };
    if (!facts.valid) return { status: 'blocco', summary: 'service account non valido (mancano chiave o progetto)', fix };
    return { status: 'ok', summary: 'service account leggibile' };
  },

  remote_config(facts, ctx) {
    if (facts.ok) return { status: 'ok', summary: 'Remote Config raggiungibile' };
    return {
      status: 'blocco',
      summary: `Remote Config non raggiungibile (${String(facts.code || 'errore').replace(/[^A-Za-z0-9_:-]/g, '').slice(0, 30)})`,
      fix: `GOOGLE_APPLICATION_CREDENTIALS=${shellQuote(ctx.saFile)} node ${shellQuote(path.join(ctx.site, 'scripts/load-rc-env.mjs'))} >/dev/null; echo $?`,
    };
  },

  egress(facts) {
    const fix = 'curl -s https://ipinfo.io/country   # deve stampare CH: attiva la connessione svizzera di questo Mac';
    if (!facts.country) return { status: 'blocco', summary: 'paese d’uscita non determinabile', fix };
    if (facts.country !== 'CH') return { status: 'blocco', summary: `uscita di rete in ${String(facts.country).slice(0, 4)}, serve CH`, fix };
    return { status: 'ok', summary: 'uscita di rete in CH' };
  },

  chrome(facts) {
    if (!facts.kind) {
      return { status: 'blocco', summary: 'né Chromium di Playwright né Google Chrome trovati', fix: 'installa Google Chrome in /Applications (o imposta SWISS_RUNNER_CHROME)' };
    }
    const name = facts.kind === 'playwright' ? 'Chromium di Playwright' : 'Google Chrome';
    if (!facts.runs) return { status: 'blocco', summary: `${name} trovato ma non parte`, fix: 'apri Google Chrome una volta a mano e conferma le richieste di macOS' };
    return { status: 'ok', summary: `${name} utilizzabile` };
  },

  fonts(facts, ctx) {
    if (facts.missing.length) {
      return {
        status: 'blocco',
        summary: `${facts.missing.length} font su ${facts.total} mancanti: i PDF non sarebbero conformi`,
        fix: `git -C ${shellQuote(ctx.site)} restore --source=origin/main -- functions/assets/fonts`,
      };
    }
    return { status: 'ok', summary: `${facts.total} font presenti` };
  },

  disk(facts, ctx) {
    const gib = facts.freeBytes / 1024 ** 3;
    const text = `${gib < 10 ? gib.toFixed(1) : Math.round(gib)} GiB liberi`;
    const fix = `du -sh ${shellQuote(path.dirname(ctx.logFile))} ${shellQuote(path.join(ctx.home, '.local/share/frontaliere/swiss-runner'))}`;
    if (facts.freeBytes < DISK_BLOCK_BYTES) return { status: 'blocco', summary: `spazio su disco quasi finito: ${text}`, fix };
    if (facts.freeBytes < DISK_WARN_BYTES) return { status: 'avviso', summary: `poco spazio su disco: ${text}`, fix };
    return { status: 'ok', summary: text };
  },

  signal(facts, ctx) {
    const fix = `tail -n 30 ${shellQuote(ctx.logFile)}`;
    if (!facts.runnerIdKnown) return { status: 'avviso', summary: 'il runner non ha ancora mai girato su questo Mac (nessun identificativo)', fix };
    if (!facts.at) return { status: 'blocco', summary: 'nessun segnale del runner registrato nel pannello', fix };
    const age = ctx.nowMs - facts.at;
    if (age > SIGNAL_BLOCK_MS) return { status: 'blocco', summary: `ultimo segnale ${ago(age)} fa: il pannello lo vede spento`, fix };
    if (age > SIGNAL_WARN_MS) return { status: 'avviso', summary: `ultimo segnale ${ago(age)} fa`, fix };
    return { status: 'ok', summary: `ultimo segnale ${ago(Math.max(0, age))} fa` };
  },
});

// ── Running the checks ──────────────────────────────────────────────────────

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'timeout' })), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function failureCode(error) {
  const code = String(error?.code || error?.name || 'errore').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  return code || 'errore';
}

async function runOne(id, probes, ctx, timeoutMs) {
  try {
    const probe = probes[id];
    if (typeof probe !== 'function') throw Object.assign(new Error('probe_missing'), { code: 'probe_missing' });
    const facts = await withTimeout(Promise.resolve().then(() => probe(ctx)), timeoutMs);
    const verdict = EVALUATORS[id](facts || {}, ctx);
    if (!STATUS_RANK.hasOwnProperty(verdict?.status)) throw Object.assign(new Error('bad_verdict'), { code: 'bad_verdict' });
    return { id, status: verdict.status, summary: String(verdict.summary), ...(verdict.fix ? { fix: String(verdict.fix) } : {}) };
  } catch (error) {
    return { id, status: 'avviso', summary: `controllo non riuscito (${failureCode(error)})` };
  }
}

/**
 * Run every check; the ones that need the service account wait for it and are not tried when it is a blocker
 * (they would only repeat the same blocker). `skip` leaves a check out altogether.
 * @returns {Promise<{ok:boolean, firstBlock:{id:string,summary:string,fix?:string}|null, checkedAt:number, checks:Array}>}
 */
export async function runDoctor({ probes, ctx, skip = [], timeoutMs = CHECK_TIMEOUT_MS }) {
  const wanted = CHECK_ORDER.filter((id) => !skip.includes(id));
  const dependent = new Set(['remote_config', 'signal']);
  const first = await Promise.all(wanted.filter((id) => !dependent.has(id)).map((id) => runOne(id, probes, ctx, timeoutMs)));
  const accountBlocked = first.some((check) => check.id === 'service_account' && check.status === 'blocco');
  const second = await Promise.all(wanted.filter((id) => dependent.has(id)).map((id) => (accountBlocked
    ? Promise.resolve({ id, status: 'avviso', summary: 'non verificato: prima serve il service account' })
    : runOne(id, probes, ctx, timeoutMs))));
  const byId = new Map([...first, ...second].map((check) => [check.id, check]));
  const checks = wanted.map((id) => byId.get(id));
  const block = checks.find((check) => check.status === 'blocco') || null;
  return {
    ok: !block,
    firstBlock: block ? { id: block.id, summary: block.summary, ...(block.fix ? { fix: block.fix } : {}) } : null,
    checkedAt: ctx.nowMs,
    checks,
  };
}

const MARK = { ok: '✔ ok    ', avviso: '⚠ avviso', blocco: '✖ blocco' };

/** The report for a terminal: the blocker first, then every check. */
export function formatDoctorReport(result) {
  const lines = [];
  lines.push(result.firstBlock
    ? `Primo blocco: ${result.firstBlock.id} — ${result.firstBlock.summary}${result.firstBlock.fix ? `\n  → ${result.firstBlock.fix}` : ''}`
    : 'Nessun blocco.');
  lines.push('');
  for (const check of result.checks) {
    lines.push(`${MARK[check.status]} ${check.id.padEnd(16)} ${check.summary}`);
    if (check.fix && check.status !== 'ok') lines.push(`${' '.repeat(26)}→ ${check.fix}`);
  }
  return `${lines.join('\n')}\n`;
}

/** What the CLI prints with --json (the commands in `fix` are for this Mac only). */
export function doctorJson(result) {
  return {
    ok: result.ok,
    firstBlock: result.firstBlock,
    checkedAt: result.checkedAt,
    checkedAtIso: new Date(result.checkedAt).toISOString(),
    checks: result.checks,
  };
}

/** The part that travels in the heartbeat: no fix command, nothing local. */
export function heartbeatSummary(result) {
  return {
    ok: result.ok,
    firstBlock: result.firstBlock ? { id: result.firstBlock.id, summary: result.firstBlock.summary.slice(0, 140) } : null,
    checkedAt: result.checkedAt,
  };
}

// ── Real probes ─────────────────────────────────────────────────────────────

function run(file, args, { timeout = CHECK_TIMEOUT_MS - 2000, env, cwd, maxBuffer = 1024 * 1024, execFileImpl = execFile } = {}) {
  return new Promise((resolve) => {
    execFileImpl(file, args, { timeout, env, cwd, maxBuffer, encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => {
      resolve({ status: error ? (Number.isInteger(error.code) ? error.code : null) : 0, error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function jwtExpiryMs(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8'));
    return Number.isFinite(Number(payload?.exp)) ? Number(payload.exp) * 1000 : null;
  } catch { return null; }
}

function isDataPath(file) {
  return file.startsWith('data/') || file.startsWith('public/data/');
}

/**
 * The real probes of this Mac. `vault` receives the Remote Config GITHUB_PAT (in memory, for the issue
 * reporter only): it is never part of a check result.
 */
export function createDefaultProbes({ env = process.env, vault = {}, fetchImpl = fetch, execFileImpl = execFile } = {}) {
  const exec = (file, args, options = {}) => run(file, args, { ...options, execFileImpl });
  return {
    async service(ctx) {
      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      const printed = await exec('/bin/launchctl', ['print', `gui/${uid}/${ctx.label}`]);
      const plistExists = fs.existsSync(ctx.plist);
      if (printed.error?.code === 'ENOENT') throw Object.assign(new Error('launchctl_missing'), { code: 'launchctl_missing' });
      if (printed.status !== 0) return { loaded: false, plistExists };
      const state = /^\s*state = (\S+)/m.exec(printed.stdout)?.[1] || null;
      const exit = /^\s*last exit code = (\d+)/m.exec(printed.stdout)?.[1];
      return { loaded: true, plistExists, state, lastExit: exit === undefined ? null : Number(exit) };
    },

    async code(ctx) {
      const git = (...args) => exec('git', ['-C', ctx.site, '-c', 'core.quotepath=off', ...args], { env: { ...env, GIT_NO_LAZY_FETCH: '1' } });
      const [branch, head, origin, dirty] = await Promise.all([
        git('symbolic-ref', '--quiet', '--short', 'HEAD'),
        git('rev-parse', '--short=12', 'HEAD'),
        git('rev-parse', '--verify', '--quiet', 'origin/main'),
        git('diff', '--name-only', 'HEAD'),
      ]);
      if (head.status !== 0) throw Object.assign(new Error('not_a_checkout'), { code: 'not_a_checkout' });
      const originKnown = origin.status === 0;
      const [behind, committed] = await Promise.all([
        originKnown ? git('rev-list', '--count', 'HEAD..origin/main') : Promise.resolve(null),
        git('log', '-1', '--format=%ct'),
      ]);
      const seconds = Number(committed.stdout.trim());
      return {
        branch: branch.status === 0 ? branch.stdout.trim() : null,
        head: head.stdout.trim(),
        originKnown,
        behind: behind && behind.status === 0 ? Number(behind.stdout.trim()) || 0 : 0,
        headCommittedAt: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
        dirtyCode: dirty.stdout.split('\n').filter((file) => file && !isDataPath(file)).length,
      };
    },

    async codex_login() {
      const authPath = env.SWISS_RUNNER_CODEX_AUTH || path.join(os.homedir(), '.codex', 'auth.json');
      if (!fs.existsSync(authPath)) return { exists: false };
      let parsed;
      try { parsed = JSON.parse(fs.readFileSync(authPath, 'utf8')); } catch { return { exists: true, parsed: false }; }
      if (!parsed || typeof parsed !== 'object') return { exists: true, parsed: false };
      const tokens = parsed.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : {};
      const lastRefresh = Date.parse(String(parsed.last_refresh || ''));
      return {
        exists: true,
        parsed: true,
        hasRefreshToken: Boolean(tokens.refresh_token),
        hasApiKey: typeof parsed.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY !== '',
        lastRefreshMs: Number.isFinite(lastRefresh) ? lastRefresh : null,
        accessExpiryMs: jwtExpiryMs(tokens.access_token),
      };
    },

    async service_account(ctx) {
      if (!fs.existsSync(ctx.saFile)) return { exists: false };
      let text;
      try { text = fs.readFileSync(ctx.saFile, 'utf8'); } catch { return { exists: true, readable: false }; }
      try {
        const credentials = JSON.parse(text);
        return { exists: true, readable: true, valid: Boolean(credentials?.client_email && credentials?.private_key && credentials?.project_id) };
      } catch { return { exists: true, readable: true, valid: false }; }
    },

    async remote_config(ctx) {
      const loader = path.join(ctx.site, 'scripts', 'load-rc-env.mjs');
      if (!fs.existsSync(loader)) return { ok: false, code: 'loader_missing' };
      const childEnv = { ...env, GOOGLE_APPLICATION_CREDENTIALS: ctx.saFile };
      for (const name of ['GITHUB_ENV', 'GITHUB_ACTIONS', 'CI']) delete childEnv[name];
      const result = await exec(process.execPath, [loader], { cwd: ctx.site, env: childEnv, timeout: CHECK_TIMEOUT_MS - 1000, maxBuffer: 64 * 1024 * 1024 });
      if (result.error?.killed || result.error?.signal) return { ok: false, code: 'timeout' };
      if (result.status !== 0) return { ok: false, code: `exit_${result.status ?? 'x'}` };
      if (!/^export ASSISTED_APPLICATION_RUN_KEY='/m.test(result.stdout)) return { ok: false, code: 'key_missing' };
      const token = /^export GITHUB_PAT='([^']*)'$/m.exec(result.stdout)?.[1];
      if (token) vault.githubToken = token;
      return { ok: true };
    },

    async egress() {
      for (const url of EGRESS_SOURCES) {
        try {
          const response = await fetchImpl(url, { headers: { accept: 'text/plain' }, signal: AbortSignal.timeout(5000) });
          if (!response?.ok) continue;
          const country = String(await response.text()).trim().toUpperCase();
          if (/^[A-Z]{2}$/.test(country)) return { country };
        } catch { /* the next source answers, or the exit stays unknown */ }
      }
      return { country: null };
    },

    async chrome(ctx) {
      let executable = null;
      let kind = null;
      try {
        const { createRequire } = await import('node:module');
        const candidate = createRequire(path.join(ctx.site, 'package.json'))('playwright').chromium.executablePath();
        if (candidate && fs.existsSync(candidate)) { executable = candidate; kind = 'playwright'; }
      } catch { /* no Playwright browser: the system Chrome is the way, as in the runner */ }
      if (!executable) {
        const system = env.SWISS_RUNNER_CHROME || SYSTEM_CHROME;
        if (system && fs.existsSync(system)) { executable = system; kind = 'system'; }
      }
      if (!executable) return { kind: null };
      const version = await exec(executable, ['--version'], { timeout: 8000 });
      return { kind, runs: version.status === 0 && /\d+\.\d+/.test(version.stdout) };
    },

    async fonts(ctx) {
      const missing = REQUIRED_FONTS.filter((file) => {
        try { return fs.statSync(path.join(ctx.site, file)).size < 1000; } catch { return true; }
      });
      return { missing, total: REQUIRED_FONTS.length };
    },

    async disk(ctx) {
      const stats = fs.statfsSync(ctx.home);
      return { freeBytes: Number(stats.bavail) * Number(stats.bsize) };
    },

    async signal(ctx) {
      let runnerId = '';
      try { runnerId = fs.readFileSync(path.join(ctx.stateDir, 'runner-id'), 'utf8').trim(); } catch { /* never started */ }
      if (!/^swiss-[a-f0-9]{8}$/.test(runnerId)) return { runnerIdKnown: false };
      const credentials = JSON.parse(fs.readFileSync(ctx.saFile, 'utf8'));
      const tokenUrl = 'https://oauth2.googleapis.com/token';
      const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const issuedAt = Math.floor(ctx.nowMs / 1000);
      const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
        iss: credentials.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: tokenUrl, iat: issuedAt, exp: issuedAt + 3600,
      })}`;
      const signer = createSign('RSA-SHA256');
      signer.update(unsigned);
      signer.end();
      const tokenResponse = await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signer.sign(credentials.private_key, 'base64url')}` }),
        signal: AbortSignal.timeout(8000),
      });
      if (!tokenResponse?.ok) throw Object.assign(new Error('token_failed'), { code: 'token_failed' });
      const accessToken = String((await tokenResponse.json())?.access_token || '');
      const document = `projects/${encodeURIComponent(credentials.project_id)}/databases/(default)/documents/assisted_application_local_runners/${encodeURIComponent(runnerId)}`;
      const response = await fetchImpl(`https://firestore.googleapis.com/v1/${document}`, {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (response.status === 404) return { runnerIdKnown: true, at: null };
      if (!response.ok) throw Object.assign(new Error('read_failed'), { code: `http_${response.status}` });
      const at = Number((await response.json())?.fields?.at?.integerValue);
      return { runnerIdKnown: true, at: Number.isFinite(at) && at > 0 ? at : null };
    },
  };
}

/** The context of this Mac (the same defaults as install-swiss-runner.sh), from options and the environment. */
export function buildContext({ site, saFile, logFile, plist, label, stateDir, env = process.env, home = os.homedir(), nowMs = Date.now() } = {}) {
  const resolvedSite = site || env.SWISS_RUNNER_SITE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const logDir = env.SWISS_RUNNER_LOG_DIR || path.join(home, 'Library', 'Logs', 'frontaliere');
  const resolvedLabel = label || DEFAULT_LABEL;
  return {
    site: resolvedSite,
    home,
    label: resolvedLabel,
    nowMs,
    installScript: path.join(resolvedSite, 'scripts', 'dev', 'install-swiss-runner.sh'),
    saFile: saFile || env.SWISS_RUNNER_SA || env.GOOGLE_APPLICATION_CREDENTIALS || path.join(home, '.config', 'frontaliere', 'sa-frontaliere-ticino.json'),
    logFile: logFile || path.join(logDir, 'swiss-runner.log'),
    plist: plist || path.join(env.SWISS_RUNNER_LAUNCH_AGENTS_DIR || path.join(home, 'Library', 'LaunchAgents'), `${resolvedLabel}.plist`),
    stateDir: stateDir || env.SWISS_RUNNER_STATE_DIR || path.join(home, '.config', 'frontaliere', 'swiss-runner'),
  };
}

// ── The runner's summary: cached, and the issue for a long blocker ──────────

function readState(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return state && typeof state === 'object' ? state : {};
  } catch { return {}; }
}

function writeState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const staging = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(staging, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    fs.renameSync(staging, file);
  } catch { /* the summary is recomputed next time */ }
}

/** The body of the issue: what the doctor saw, with the fixes (they name this Mac's paths, not the candidates'). */
export function blockIssueBody({ result, blockedSince, runnerId }) {
  return [
    `Il doctor del runner svizzero${runnerId ? ` (\`${runnerId}\`)` : ''} segnala un blocco da oltre 30 minuti (dal ${new Date(blockedSince).toISOString()}).`,
    '',
    `**Primo blocco:** \`${result.firstBlock.id}\` — ${result.firstBlock.summary}`,
    ...(result.firstBlock.fix ? ['', `**Comando:** \`${result.firstBlock.fix}\``] : []),
    '',
    '| Controllo | Esito | Dettaglio |',
    '|---|---|---|',
    ...result.checks.map((check) => `| ${check.id} | ${check.status} | ${check.summary.replace(/\|/g, '/')} |`),
    '',
    'Finché c\'è un blocco il runner non prende lavoro e gli ordini che richiedono l\'uscita svizzera restano fermi per te. Dopo la correzione: `bash scripts/dev/install-swiss-runner.sh doctor`.',
    'L\'issue non si chiude da sola: chiudila quando il doctor torna senza blocchi.',
  ].join('\n');
}

/**
 * Opens (or comments on) the stable-title issue through scripts/lib/github-issue-creator.mjs: the portal-stop
 * channel, with the Remote Config GITHUB_PAT when the doctor got it, else the `gh` login of this Mac.
 * Resolves true when the reporter exited 0.
 */
export async function reportBlockIssue({ body, site, githubToken = '', env = process.env, execFileImpl = execFile }) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiss-runner-doctor.'));
  try {
    const bodyFile = path.join(workDir, 'body.md');
    fs.writeFileSync(bodyFile, body, { mode: 0o600 });
    const childEnv = { ...env, GH_REPO: env.GH_REPO || SITE_REPOSITORY };
    if (githubToken) childEnv.GH_TOKEN = githubToken;
    const result = await run(process.execPath, [
      path.join(site, 'scripts', 'lib', 'github-issue-creator.mjs'),
      '--title', BLOCK_ISSUE_TITLE, '--description-file', bodyFile, '--priority', '3', '--workflow', 'swiss-runner-doctor',
    ], { cwd: site, env: childEnv, timeout: 3 * 60 * 1000, execFileImpl });
    return result.status === 0;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * The summary for the heartbeat: at most one run of the checks every 30 minutes (the state file keeps it across
 * the 2-minute cycles), and, when a blocker has lasted 30 minutes, one issue report (again after 24 hours if it
 * lasts). A failed report is tried again at the next run of the checks. Never throws.
 * @returns {Promise<{ok:boolean, firstBlock:{id:string,summary:string}|null, checkedAt:number}|null>}
 */
export async function heartbeatDoctor({
  stateDir, site, nowMs = Date.now(), env = process.env, ctx: givenCtx = null, probes = null, vault = {},
  report = reportBlockIssue, runChecks = runDoctor, everyMs = DOCTOR_SUMMARY_EVERY_MS,
} = {}) {
  try {
    const ctx = givenCtx || buildContext({ site, stateDir, env, nowMs });
    const file = path.join(ctx.stateDir, 'doctor-state.json');
    const state = readState(file);
    const checkedAt = Number(state.checkedAt);
    if (Number.isFinite(checkedAt) && checkedAt <= nowMs && nowMs - checkedAt < everyMs && state.summary) return state.summary;

    const result = await runChecks({ probes: probes || createDefaultProbes({ env, vault }), ctx: { ...ctx, nowMs }, skip: ['signal'] });
    const summary = heartbeatSummary(result);
    const blockedSince = result.firstBlock ? (Number(state.blockedSince) > 0 ? Number(state.blockedSince) : nowMs) : null;
    let reportedAt = result.firstBlock && Number(state.reportedAt) > 0 ? Number(state.reportedAt) : null;
    const due = result.firstBlock && nowMs - blockedSince >= BLOCK_ISSUE_AFTER_MS
      && (reportedAt === null || nowMs - reportedAt >= BLOCK_ISSUE_REPEAT_MS);
    if (due) {
      let runnerId = '';
      try { runnerId = fs.readFileSync(path.join(ctx.stateDir, 'runner-id'), 'utf8').trim(); } catch { /* none yet */ }
      try {
        if (await report({ body: blockIssueBody({ result, blockedSince, runnerId }), site: ctx.site, githubToken: vault.githubToken || '', env })) reportedAt = nowMs;
      } catch { /* tried again at the next run */ }
    }
    writeState(file, { checkedAt: nowMs, summary, blockedSince, reportedAt });
    return summary;
  } catch {
    return null;
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const options = { json: false };
  const valued = { '--site': 'site', '--sa': 'saFile', '--log': 'logFile', '--plist': 'plist', '--label': 'label', '--state-dir': 'stateDir' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (valued[arg] && index + 1 < argv.length) { options[valued[arg]] = argv[index + 1]; index += 1; }
    else return { error: `opzione non valida: ${arg}` };
  }
  return { options };
}

export async function main(argv = process.argv.slice(2), { write = (text) => process.stdout.write(text), probes = null, env = process.env } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    process.stderr.write(`✖ ${parsed.error}\nuso: install-swiss-runner.sh doctor [--json]\n`);
    return 2;
  }
  const { json, ...contextOptions } = parsed.options;
  const ctx = buildContext({ ...contextOptions, env });
  const result = await runDoctor({ probes: probes || createDefaultProbes({ env }), ctx });
  write(json ? `${JSON.stringify(doctorJson(result), null, 2)}\n` : formatDoctorReport(result));
  return result.ok ? 0 : 1;
}

if (isInvokedDirectly(import.meta.url)) {
  main().then((code) => process.exit(code), (error) => {
    process.stderr.write(`✖ doctor: ${failureCode(error)}\n`);
    process.exit(1);
  });
}
