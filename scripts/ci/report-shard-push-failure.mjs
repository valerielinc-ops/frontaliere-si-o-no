import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
/**
 * report-shard-push-failure.mjs — turn a failed shard push into ONE deduplicated
 * issue per locale instead of a `::warning::` nobody reads.
 *
 * Why (incident 2026-07-30, deploy run 30522223432): `uri-it`'s push failed on
 * every deploy for 3 days with "Permission to …frontaliere-uri-it.git denied to
 * deploy key". The step is `continue-on-error: true` on purpose — one broken
 * shard must not abort the other 26 nor the deploy — so the only trace was a
 * red sub-step inside a green run, and the shard kept serving stale HTML. The
 * tolerance is right; the silence was the defect (AGENTS.md: never silent-ignore).
 *
 * ONE issue per (locale, run) with a stable title, not one per shard: a
 * platform-wide hiccup would otherwise file 27 issues at once. Repeat failures
 * dedup onto the same issue as comments (github-issue-creator.mjs matches on the
 * first 60 title chars), so the issue doubles as the "still broken" log.
 *
 * Usage:
 *   node scripts/ci/report-shard-push-failure.mjs --locale it --shards uri,vaud
 *   node scripts/ci/report-shard-push-failure.mjs --locale it --archive-notices
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGithubIssue } from '../lib/github-issue-creator.mjs';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/**
 * @param {{ locale: string, shards: string[], runUrl?: string, reasons?: Record<string,string> }} input
 * @returns {{ title: string, description: string }}
 */
export function buildFailureIssue({ locale, shards, runUrl, reasons = {} }) {
  const list = shards.map((s) => `- \`${s}-${locale}\``).join('\n');
  // Lead with the cause the push step actually recorded, when it recorded one.
  // The ordered checklist below starts at auth because auth is the most common
  // cause — but #5220/#5221/#5222 were all shrink-guard refusals, and reading
  // the list top-down sent the diagnosis to deploy keys and repo owners before
  // the third item said "the build stopped emitting this section". A cause
  // that is already known should not be re-derived from a ranked guess.
  const known = shards.filter((s) => reasons[s]);
  const detected = known.length
    ? [
        '### ⚠️ Causa rilevata dallo step di push',
        '',
        ...known.map((s) => `- \`${s}-${locale}\`: ${reasons[s]}`),
        '',
        'Parti da qui: la lista ordinata sotto è una graduatoria di ipotesi, questa è',
        'una misura. In particolare uno `shrink guard refused` **non è un guasto di auth** —',
        'il push non è mai stato tentato.',
        '',
      ]
    : [];
  return {
    // Stable across runs → dedup key. No run id / timestamp in the first 60 chars.
    title: `Shard push failed (${locale}): section shard(s) not published`,
    description: [
      `## 🔴 Push dello shard fallito — locale \`${locale}\``,
      '',
      'Shard che NON sono stati pubblicati in questo deploy:',
      '',
      list,
      '',
      // null, not '': the filter below drops only the absent run line. Dropping
      // every empty string would strip the blank lines markdown needs, and the
      // bullet list would swallow the paragraph after it.
      runUrl ? `Run: ${runUrl}` : null,
      '',
      ...detected,
      '### Conseguenza',
      'Il sottoalbero resta in `dist/` (nessun 404), ma lo shard continua a servire',
      'la versione precedente: le pagine di quella sezione **invecchiano a ogni deploy**',
      'finché il push non torna a funzionare.',
      '',
      '### Cosa guardare, in ordine',
      '1. **Auth**: `denied to deploy key` / `Permission denied (publickey)` → la deploy key',
      '   di quel repo shard è read-only, revocata, o il secret è **shadowato**',
      '   (repo-level vs environment `shard-secrets-overflow`, dove vince l’environment).',
      '   Verifica con `node scripts/ci/check-shard-secret-shadowing.mjs --strict`.',
      '   Da 2026-07-30 il push ritenta automaticamente via PAT (HTTPS) quando la key',
      '   fallisce: se questa issue esiste, **anche il fallback PAT ha fallito**.',
      '2. **Owner del repo shard**: `gh api repos/<owner>/frontaliere-<section>-<locale> --jq .full_name`',
      '   — il path vecchio resta vivo per redirect dopo un transfer, quindi non dedurre',
      '   l’owner dal fatto che una URL risponda (`scripts/lib/section-shard-site-owners.json` precede la mappa condivisa).',
      '3. **Shrink guard**: `would shrink N -> M files` → è la build che ha smesso di',
      '   emettere la sezione, non il push. Non forzare l’override senza aver capito perché.',
      '',
      '_Filed automatically by deploy.yml (section shard push step)._',
    ]
      .filter((l) => l !== null)
      .join('\n'),
  };
}

export function readShardFailureReasons({ locale, shards, runnerTemp = process.env.RUNNER_TEMP || '/tmp' }) {
  const reasons = {};
  for (const s of shards) {
    try {
      const raw = readFileSync(join(runnerTemp, `shard-fail-reason-${s}-${locale}`), 'utf8').trim();
      if (raw) reasons[s] = raw;
    } catch {
      /* no recorded reason for this shard */
    }
  }
  return reasons;
}

/** What shards published although someone should look (`--notice` of shard-retained.mjs). */
export function readArchiveNotices({ locale, runnerTemp = process.env.RUNNER_TEMP || '/tmp' }) {
  const prefix = 'shard-archive-notice-';
  const notices = {};
  for (const name of readdirSync(runnerTemp).sort()) {
    if (!name.startsWith(prefix) || !name.endsWith(`-${locale}`)) continue;
    const text = readFileSync(join(runnerTemp, name), 'utf8').trim();
    if (text) notices[name.slice(prefix.length, -locale.length - 1)] = text.split('\n');
  }
  return notices;
}

/** One issue per language, like the failures: stable title, the rest is a comment. */
export function buildArchiveNoticeIssue({ locale, notices, runUrl }) {
  return {
    title: `Shard archive pages beyond the usual margin (${locale})`,
    description: [
      `## Pagine d'annunci scaduti oltre il margine, locale \`${locale}\``,
      '',
      'La pubblicazione non si è fermata per questo, ma ci sono meno pagine d\'archivio',
      'del solito, un conteggio che non torna, o una build corta che ha tolto molte',
      'altre pagine:',
      '',
      ...Object.entries(notices).flatMap(([section, lines]) => lines.map((line) => `- \`${section}-${locale}\`: ${line}`)),
      '',
      ...(runUrl ? [`Run: ${runUrl}`, ''] : []),
      'Molti annunci tornati attivi in una notte lo spiegano: controlla che gli indirizzi',
      'elencati rispondano 200 o 301. Se rispondono 404, l\'archivio di quella build era',
      'incompleto (`data/expired-jobs.json`, `data/jobs/expired/by-crawler/`).',
      'Se le pagine tolte non sono d\'archivio, un plugin può averle contate solo in',
      '`dist`, dove una build corta non ha quelle lasciate online: le rimette la build',
      'completa della notte.',
      '',
      '_Aperta da `scripts/ci/report-shard-push-failure.mjs --archive-notices`._',
    ].join('\n'),
  };
}

async function main() {
  const locale = arg('locale');
  const shards = (arg('shards') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const noticesOnly = process.argv.includes('--archive-notices');
  if (!locale || (!shards.length && !noticesOnly)) {
    console.warn('⚠️  --locale and --shards are required — nothing to report');
    return 0;
  }
  const runUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : undefined;

  if (noticesOnly) {
    const notices = readArchiveNotices({ locale });
    if (Object.keys(notices).length === 0) return 0;
    await createGithubIssue({ ...buildArchiveNoticeIssue({ locale, notices, runUrl }), priority: 2, labels: ['automation'], workflow: 'Deploy to GitHub Pages' });
    return 0;
  }

  // The push helpers drop one line per shard they refused, naming the real
  // cause. Absent file = cause not recorded (e.g. an auth failure inside the
  // push itself) — the ranked checklist still carries the issue.
  const reasons = readShardFailureReasons({ locale, shards });

  const { title, description } = buildFailureIssue({ locale, shards, runUrl, reasons });
  await createGithubIssue({
    title,
    description,
    priority: 2,
    labels: ['automation'],
    workflow: 'Deploy to GitHub Pages',
  });
  return 0;
}

if (isInvokedDirectly(import.meta.url)) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      // Never let issue filing turn a tolerated shard failure into a hard stop.
      console.warn(`⚠️  report-shard-push-failure failed: ${err?.message}`);
      process.exit(0);
    });
}
