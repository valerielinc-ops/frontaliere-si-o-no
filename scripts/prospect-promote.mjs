#!/usr/bin/env node
/**
 * Prospector stage 6 — PROMOTE. The stage that closes the loop.
 *
 * Submits graded crawlers through the production review cycle. That
 * is only defensible because the decision is not "the score is high": it is the
 * conjunction in `promotion-gate.mjs`, whose binding condition — two good
 * gradings on two different days — cannot be met by a single run however good
 * that run looks. A crawler synthesised and graded this morning is not eligible
 * this afternoon.
 *
 * What shipping means, concretely: the same `scaffold-crawler.mjs` every
 * hand-written crawler goes through, on the `prospected` tier — parser, runner,
 * unit test, and a `data/crawler-manifest.json` entry that the group-workflow
 * generator folds into a real schedule. The output is indistinguishable from a
 * hand-scaffolded crawler except that its employer-specific knowledge sits in a
 * spec instead of in code.
 *
 * The PR it opens then rides the repo's OWN autonomous cycle — `tests` green,
 * `pr-review-loop`, auto-merge on `## LGTM`. So "no human step" is not a new
 * mechanism invented here; it is the mechanism this repo already runs on, fed
 * by a gate strict enough to deserve it.
 *
 * Blast radius is bounded on purpose: at most `maxPerRun` crawlers per run, and
 * everything that did not pass is reported with its reasons — with nobody
 * watching, the reasons are the audit trail.
 *
 * Usage:
 *   node scripts/prospect-promote.mjs --dry-run
 *   node scripts/prospect-promote.mjs --max=5
 *   node scripts/prospect-promote.mjs --open-pr
 *   node scripts/prospect-promote.mjs --min-days=1 --open-pr   # verifica una tantum
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { GH_EXEC_MAX_BUFFER } from './lib/gh-exec-buffer.mjs';
import { pathToFileURL } from 'node:url';
import { loadCandidates, saveCandidates, setStatus, byStatus, startLedgerPhase } from './lib/prospector/candidate-store.mjs';
import { reconcileOpenPromotions } from './lib/prospector/promotion-reconciliation.mjs';
import { reconcileAwaitingFirstCrawls } from './lib/prospector/production-output.mjs';
import {
  selectForPromotion,
  summarizePromotionBlocks,
  diagnosePromotionBlocks,
  stalePromotedBlocks,
  STALE_PROMOTED_DAYS,
  clampMinDays,
  findOpenPromotionPr,
  GATE_DEFAULTS,
} from './lib/prospector/promotion-gate.mjs';
import { loadCoverage } from './lib/prospector/coverage.mjs';
import { promotionSourceContext } from './lib/prospector/spec-source.mjs';
import { ROOT, PROSPECTOR_DIR } from './lib/prospector/config.mjs';
import { qualityContractVersionOf } from './lib/prospector/quality-contract.mjs';
import { recordedSourceAdapterVersion } from './lib/prospector/source-adapter-version.mjs';
import { validatePrBodyFile } from './ci/pr-body-check-gate.mjs';
// Sì, per due righe di logica si importa un file di ~2.870 righe: nit del
// reviewer su PR #7276, valutato e NON preso, di proposito.
//
// L'estrazione ovvia (`scripts/ci/lib/workflow-push-capability.mjs` + una
// ri-esportazione dal drainer) e' stata scritta e provata il 2026-09-04:
// funziona, 526 test verdi. Il motivo per cui non e' stata spedita e' che
// `scripts/ci/followup-drainer.mjs` e' `mode: identical` nel
// `loop-sync-manifest.json` del corpus, mentre un file NUOVO non e' nel
// manifest: la discesa porterebbe giu' il drainer che importa un modulo che
// li' non esiste, e il drainer del corpus morirebbe con ERR_MODULE_NOT_FOUND
// a ogni run. E' esattamente il difetto che il 2026-08-27 ha ucciso il
// pre-pass di `needs-human-sweep.yml` per otto giorni (PR #7273): gli import
// ESM sono statici, quindi non fallisce a volte, fallisce sempre e in
// silenzio. Splittare vale la pena solo INSIEME alla voce di manifest e alla
// PR gemella sul corpus, nello stesso giro.
//
// Nel frattempo l'import e' sicuro qui: `followup-drainer.mjs` ha un guard di
// entrypoint sul suo `main()`, quindi importarlo non esegue niente. Dal #7292
// quel guard confronta l'IDENTITA' del modulo
// (`import.meta.url === pathToFileURL(realpathSync(argv[1])).href`) e non piu'
// il suffisso di `argv[1]`: sotto questo entrypoint il suffisso era solo
// *probabilmente* diverso, l'identita' e' diversa per costruzione, e il
// `main()` del drainer — che scrive su issue e PR reali — non puo' partire
// dentro il job del prospector. Questo file ha ora la stessa guardia di
// identità: un import lo carica per esporre eventuali helper, ma non entra nel
// main che apre PR, scrive dati e rigenera workflow.
//
// Quell'argomento pero' copre il drainer e basta, non i moduli che si porta
// dietro (`claude-rate-limit.mjs`, `close-recovered-failure-issues.mjs`,
// `lib/run-budget.mjs`, ...): un `process.exit`/throw a load-time in uno di
// loro ucciderebbe la promozione PRIMA dello scaffolding, sotto un argv e un
// env che nessuno di quei moduli si aspetta. La catena e' stata ispezionata
// modulo per modulo — nessun side-effect a load-time — e da #7292 la proprieta'
// non e' piu' un'ispezione una-tantum: `tests/prospect-promote-import-side-
// effects.test.ts` ricalcola la chiusura transitiva di QUESTO file a ogni run e
// importa ogni modulo sotto l'argv del prospector, cosi' il primo modulo nuovo
// che sporca il load-time si ferma li' e non nel job.
import { canPushWorkflowsAs } from './ci/followup-drainer.mjs';
import { assertKnownFlags } from './lib/prospector/cli-flags.mjs';

// Questo file apre PR, committa e pusha dati di produzione. La guardia deve
// essere valutata prima del gate e del primo accesso allo store: un import di
// un helper che nomina questo modulo non deve diventare una promozione.
const invokedDirectly = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch (error) {
    if (process.argv[1]) throw error;
    return false;
  }
})();

async function main() {
const argv = process.argv.slice(2);
// `--dry-run` e' riconosciuto letteralmente: un refuso (`--dryrun`, `-n`) non
// e' un flag diverso, e' nessun flag, e la corsa scrive davvero.
assertKnownFlags(argv, {
  booleans: ['dry-run', 'open-pr'],
  valued: ['max', 'min-days'],
});
const arg = (n, d) => { const h = argv.find((a) => a.startsWith(`--${n}=`)); return h ? h.slice(n.length + 3) : d; };
const flag = (n) => argv.includes(`--${n}`);

const dryRun = flag('dry-run');
startLedgerPhase('promote', { dryRun });
const openPr = flag('open-pr');
const maxPerRun = Number(arg('max', GATE_DEFAULTS.maxPerRun));

/**
 * Leva di verifica: abbassa la regola di stabilita' per un giro.
 *
 * Esiste perche' la condizione vincolante del gate — due validazioni buone su
 * due GIORNI distinti — rende impossibile provare il percorso di promozione nel
 * giorno in cui lo si costruisce, e un percorso mai eseguito e' un percorso non
 * verificato. Non e' un modo per allentare il gate di nascosto: e' esposta solo
 * come input di `workflow_dispatch`, il cron non la tocca mai, e ogni uso
 * finisce scritto nel titolo e nel corpo della PR che produce — cosi' una
 * promozione a gate ridotto non puo' essere scambiata per una normale.
 */
// Clamp a 1: `--min-days=0` renderebbe `distinctDays(good) >= 0` sempre vera,
// disattivando del tutto il vincolo sui giorni mentre l'etichetta continua a
// dire «gate ridotto a 1 giorno». Un input di workflow_dispatch non e'
// validato, e una leva che mente su quanto ha allentato e' peggio di nessuna leva.
const minDays = clampMinDays(arg('min-days', GATE_DEFAULTS.minDistinctDays));
const minRuns = Math.min(GATE_DEFAULTS.minRuns, Math.max(1, minDays));
const stabilityRequirement = `${minRuns} ${minRuns === 1 ? 'validazione buona' : 'validazioni buone'} su ${minDays} ${minDays === 1 ? 'giorno distinto' : 'giorni distinti'}`;
const stabilityClaim = minRuns === 1 && minDays === 1
  ? ''
  : ' — la condizione che una singola run, per quanto buona, non puo\' soddisfare';
const relaxed = minDays < GATE_DEFAULTS.minDistinctDays;
if (relaxed) {
  console.log(`⚠️  GATE RIDOTTO: stabilita' richiesta ${minDays} giorno/i invece di ${GATE_DEFAULTS.minDistinctDays}.`);
  console.log('   Giro di verifica: l\'uso e\' registrato nella PR prodotta.\n');
}

const store = loadCandidates();
const coverage = loadCoverage();
const SPEC_DIR = path.join(PROSPECTOR_DIR, 'crawlers');

/**
 * Esegue una lettura `gh` con stdout catturato.
 *
 * Il runtime gestito del fixer rifiuta `execFileSync` per i client bridge, pur
 * consentendo lo stesso comando via `spawnSync`. Il wrapper `gh` inoltra poi
 * l'output su un descriptor ereditato, non sulla pipe Node: catturarlo in un
 * file temporaneo mantiene il body gate attivo anche per `pr create`.
 * Mantenere qui il controllo bounded e fail-closed evita di trasformare un
 * errore di auth in una PR duplicata o in una promozione non verificata.
 *
 * @param {string[]} args
 * @returns {string}
 */
function runGhForOutput(args) {
  const tempRoot = process.env.RUNNER_TEMP || ROOT;
  const tempDir = fs.mkdtempSync(path.join(tempRoot, 'prospect-promote-gh-'));
  const stdoutPath = path.join(tempDir, 'stdout');
  const stderrPath = path.join(tempDir, 'stderr');
  let stdoutFd;
  let stderrFd;
  try {
    stdoutFd = fs.openSync(stdoutPath, 'w');
    stderrFd = fs.openSync(stderrPath, 'w');
    const result = spawnSync('gh', args, {
      cwd: ROOT,
      maxBuffer: GH_EXEC_MAX_BUFFER,
      stdio: ['ignore', stdoutFd, stderrFd],
      timeout: 60_000,
    });
    fs.closeSync(stdoutFd);
    stdoutFd = undefined;
    fs.closeSync(stderrFd);
    stderrFd = undefined;
    const stdout = fs.readFileSync(stdoutPath, 'utf8');
    const stderr = fs.readFileSync(stderrPath, 'utf8');
    if (Buffer.byteLength(stdout) > GH_EXEC_MAX_BUFFER) {
      const error = new Error(`gh output exceeds ${GH_EXEC_MAX_BUFFER} bytes`);
      error.status = null;
      error.stderr = stderr;
      throw error;
    }
    if (result.error) {
      result.error.stderr = stderr;
      throw result.error;
    }
    if (result.status !== 0) {
      const error = new Error(`gh exit ${result.status ?? 'unknown'}`);
      error.status = result.status;
      error.stderr = stderr;
      throw error;
    }
    return stdout;
  } finally {
    if (stdoutFd !== undefined) fs.closeSync(stdoutFd);
    if (stderrFd !== undefined) fs.closeSync(stderrFd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Porta a termine le promozioni gia' aperte, leggendo l'esito della loro PR.
 *
 * `promoting` e' uno stato di transito e vive SOLO su main, perche' scriverlo
 * anche sul branch della PR farebbe divergere le stesse righe di
 * candidates.json e la PR non sarebbe piu' mergiabile in automatico. Quindi il
 * passaggio finale non puo' che avvenire qui, in un giro successivo:
 *
 *   PR MERGED  -> `awaiting_first_crawl`: codice e schedule sono mergiati;
 *                 serve una slice `jobs` fresca e non vuota per confermare output.
 *   PR CLOSED  -> `promoted`: senza questo il candidato resterebbe bloccato per
 *                 sempre, escluso dal gate e non rimesso in gioco da nessuno.
 *   PR OPEN    -> non si tocca: e' ancora in volo.
 *
 * @param {ReturnType<typeof loadCandidates>} store
 * @returns {{ landed: number, reopened: number }}
 */
/**
 * Il push data-only passa deliberatamente dal PAT, ma una successiva PR può
 * dover aggiornare `.github/workflows/**` e richiede quindi il token App.
 * Ripristina l'identità originale prima che il percorso di promozione usi
 * `git push origin <branch>`.
 */
function restorePromotionAppRemote() {
  const appToken = process.env.APP_TOKEN;
  const identity = String(process.env.WORKFLOWS_PUSH_IDENTITY || '').trim().toLowerCase();
  if (!appToken || identity !== 'app') return;
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  }).toString().trim();
  const match = origin.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/);
  if (!match) throw new Error('origin GitHub non riconoscibile dopo il push PAT');
  // Toglie la credenziale persistita da actions/checkout in entrambe le forme
  // (extraheader diretto ≤v5, `includeIf` → git-credentials-*.config da v6) e
  // fallisce se un header AUTHORIZATION resta effettivo: un semplice
  // `--unset-all …extraheader` non vede la forma v6+.
  execFileSync('bash', [path.join(ROOT, 'scripts', 'lib', 'clear-checkout-git-credentials.sh')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'],
  });
  execFileSync('git', ['remote', 'set-url', 'origin', `https://x-access-token:${appToken}@github.com/${match[1]}.git`], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Rende durevole una riconciliazione anche quando questo giro non apre una PR.
 *
 * La riconciliazione modifica main, non il branch di una PR: se si limita a
 * `saveCandidates`, il file cambia soltanto nella working tree del runner e il
 * giro successivo rilegge gli stessi `promoting`. Questo è particolarmente
 * facile da perdere quando il promotion gate restituisce zero candidati.
 *
 * @param {ReturnType<typeof loadCandidates>} store
 * @param {{ landed: number, reopened: number, firstCrawl?: { verified: number, pending: number, escalated: number, changed: number } }} reconciled
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {boolean}
 */
function persistReconciledPromotionState(store, reconciled, { dryRun = false } = {}) {
  const firstCrawl = reconciled.firstCrawl || { verified: 0, pending: 0, escalated: 0, changed: 0 };
  const totalChanged = reconciled.landed + reconciled.reopened + firstCrawl.changed;
  if (!totalChanged) return true;
  if (dryRun) {
    console.log(`--dry-run: stato riconciliato non scritto (${reconciled.landed} merge, ${reconciled.reopened} ricandidati, ${firstCrawl.verified} primi crawl verificati).`);
    return true;
  }
  const baseBranch = process.env.GITHUB_REF_NAME || execFileSync(
    'git', ['rev-parse', '--abbrev-ref', 'HEAD'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  ).toString().trim();
  try {
    saveCandidates(store);
    execFileSync('git', ['add', 'data/prospector'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('git', [
      'commit', '-m',
      `prospector: riconcilia ${totalChanged} stati di promozione`,
    ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    // Il remote può ancora portare l'identità App usata per la PR: il retry
    // helper ripristina l'autenticazione PAT per il commit data-only su main.
    execFileSync('bash', ['scripts/lib/git-push-with-retry.sh', '--branch', baseBranch], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    restorePromotionAppRemote();
    console.log(`stato riconciliato scritto su ${baseBranch}: ${reconciled.landed} merge, ${reconciled.reopened} ricandidati, ${firstCrawl.verified} primi crawl verificati.`);
    return true;
  } catch (err) {
    console.error(`❌ stato riconciliato non persistito su ${baseBranch}: ${String(err.stderr || err.message).slice(0, 240)}`);
    return false;
  }
}

/**
 * C'e' gia' una PR di promozione aperta?
 *
 * Ogni promozione esegue il generatore sui 24 `crawler-group-*.yml`; i pin
 * stabili fanno pero' cambiare normalmente un solo gruppo quando si aggiunge
 * un crawler. Due PR aperte insieme possono comunque toccare lo stesso pin
 * dalla stessa base: conflitto garantito, e NESSUNA delle due mergia
 * piu' — misurato su #6292 e #6297, 25 file in comune, entrambe bloccate.
 *
 * Il loop gira ogni notte, quindi senza una serializzazione esplicita il caso e'
 * la norma e non l'eccezione: basta che una PR non mergi entro 24 ore perche' la
 * successiva la blocchi, e da li' in poi non mergia piu' niente.
 *
 * Non si accoda alla PR esistente: quella e' gia' stata revisionata, e
 * aggiungerci commit invaliderebbe il `## LGTM` che le serve per mergiare da
 * sola. Saltare e' anche auto-riparante — i candidati restano `promoted`,
 * quindi il giro dopo il merge li riprende senza che nessuno faccia niente.
 *
 * `--search 'sort:created-desc'` rende esplicito l'ordinamento invece di
 * assumere il default di `gh pr list` (che coincide, ma non era verificato —
 * follow-up #6305 item 1). Il limite e' alto apposta: con l'ordinamento reso
 * esplicito basterebbe l'ultima manciata di PR, ma un limite basso resta un
 * secondo modo silenzioso di perdere la PR di promozione se il backlog di PR
 * aperte cresce oltre la finestra.
 *
 * `ghUnavailable: true` distingue il ramo catch (gh assente/non autorizzato)
 * dal caso reale di PR trovata: senza il flag i due esiti stampavano lo stesso
 * messaggio "PR gia' in volo", e un guasto auth persistente nel runner CI si
 * mimetizzava da comportamento normale invece di segnalarsi come guasto
 * separato (follow-up #6305 item 2).
 *
 * `author` nel campo `--json` alimenta il controllo owner in
 * `findOpenPromotionPr`: senza, un branch aperto a mano con lo stesso
 * prefisso `prospector/promote-` (es. un test manuale) bloccherebbe il loop
 * indefinitamente, scambiato per una promozione reale (follow-up #6305 item 3).
 *
 * @returns {{ number: string, createdAt: string, title: string, url?: string, ghUnavailable?: boolean }|null>
 */
function openPromotionPr() {
  try {
    const out = runGhForOutput([
      'pr', 'list', '--state', 'open', '--search', 'sort:created-desc', '--limit', '300',
      '--json', 'number,createdAt,title,url,headRefName,author',
    ]);
    return findOpenPromotionPr(JSON.parse(out));
  } catch {
    // `gh` assente o non autorizzato: non si puo' sapere. Meglio NON promuovere
    // che aprire una seconda PR alla cieca e bloccarle entrambe.
    return { number: '?', createdAt: '', title: 'stato non verificabile', ghUnavailable: true };
  }
}

/**
 * Stampa la diagnosi del gate prima di interrogare GitHub.
 *
 * La selezione e' una decisione locale e completa: se il controllo delle PR
 * aperte fallisce, il run deve comunque lasciare l'audit trail che spiega
 * perche' ogni candidato e' rimasto fuori. Senza questo ordine un problema di
 * auth maschera proprio la diagnosi che dovrebbe aiutare a risolverlo.
 */
function printPromotionDiagnosis({ promotable, blocked, capped, blockedSummary }) {
  console.log(`candidati graduati "promoted": ${byStatus(store, 'promoted').length}`);
  console.log(`passano il gate di produzione: ${promotable.length}${capped ? ` (+${capped} oltre il tetto di ${maxPerRun}, rinviati)` : ''}`);
  console.log(`fermati dal gate: ${blocked.length} (${blockedSummary.stabilityOnly} solo stabilita'; ${blockedSummary.other} altre condizioni)`);

  // Attribuzione per predicato dei blocchi `other` (#9680): conta per nome del
  // check, stabile fra le run, invece che per testo della ragione.
  const blockedDiagnosis = diagnosePromotionBlocks(blocked);
  console.log(`diagnosi gate: stabilityOnly=${blockedDiagnosis.stabilityOnly} other=${blockedDiagnosis.other} failedChecks=${JSON.stringify(blockedDiagnosis.failedChecks)} unattributed=${blockedDiagnosis.unattributed.length}`);
  console.log('predicati falliti per candidato:');
  for (const item of blockedDiagnosis.candidateFailures) {
    console.log(`  ${item.key}: ${item.failedChecks.join(', ') || '(nessun predicato fallito)'}`);
  }
  if (blockedDiagnosis.unattributed.length) {
    console.log(`::warning::${blockedDiagnosis.unattributed.length} blocchi del gate senza check fallito o senza ragione: ${blockedDiagnosis.unattributed.slice(0, 20).join(', ')}`);
  }
  const stale = stalePromotedBlocks(blocked);
  if (stale.length) {
    const listed = stale.slice(0, 20)
      .map(({ key, lastValidationAt }) => `${key} (${lastValidationAt ? lastValidationAt.slice(0, 10) : 'mai'})`);
    console.log(`::warning title=Prospector promoted senza rivalidazione::${stale.length} candidati promoted, fermi per motivi diversi dalla sola stabilita', non hanno una validazione negli ultimi ${STALE_PROMOTED_DAYS} giorni: ${listed.join(', ')}${stale.length > listed.length ? ` e altri ${stale.length - listed.length}` : ''}. Verificare gli slot riservati di VALIDATE e a quale candidato attribuisce la loro spec.`);
  }
  console.log('');

  // Why each one was held back. With nobody watching, this IS the review.
  const reasonTally = {};
  for (const b of blocked) for (const r of b.reasons) reasonTally[r] = (reasonTally[r] || 0) + 1;
  for (const [reason, n] of Object.entries(reasonTally).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    console.log(`  ${String(n).padStart(4)} × ${reason}`);
  }
}

const reconciled = await reconcileOpenPromotions(store, (number) => JSON.parse(
  runGhForOutput([
    'pr', 'view', number,
    '--json', 'number,state,mergedAt,closedAt,url',
    '-q', '.',
  ]),
), dryRun ? null : undefined);
const firstCrawl = reconcileAwaitingFirstCrawls(store, { ledgerFile: dryRun ? null : undefined });
reconciled.firstCrawl = firstCrawl;
if (reconciled.landed) console.log(`PR di promozione mergiate, in attesa del primo output: ${reconciled.landed}`);
if (reconciled.reopened) console.log(`ricandidati dopo PR chiuse senza merge: ${reconciled.reopened}`);
if (firstCrawl.verified) console.log(`primo output non vuoto e aggiornato verificato: ${firstCrawl.verified}`);
if (firstCrawl.pending) console.log(`crawler senza primo output valido: ${firstCrawl.pending} in attesa`);
if (firstCrawl.escalated) {
  const keys = byStatus(store, 'awaiting_first_crawl')
    .filter((candidate) => candidate.firstCrawlerOutputAttention)
    .map((candidate) => candidate.crawlerKey).slice(0, 20);
  const message = `Prospector: ${firstCrawl.escalated} crawler ancora senza primo output pubblicato dopo 48h. Verificare schedule e artifact: ${keys.join(', ') || 'candidate keys unavailable'}.`;
  console.log(`::warning title=Prospector first crawl overdue::${message}`);
}
if (!persistReconciledPromotionState(store, reconciled, { dryRun })) process.exit(1);

const { promotable, blocked, capped } = selectForPromotion(
  byStatus(store, 'promoted'),
  { existingKeys: coverage.keys, hostOwners: coverage.hostOwners, ...promotionSourceContext(SPEC_DIR, coverage.keys) },
  { maxPerRun, minDistinctDays: minDays, minRuns },
);

const blockedSummary = summarizePromotionBlocks(blocked);
console.log('═══ Prospector · PROMOTE ═══');
printPromotionDiagnosis({ promotable, blocked, capped, blockedSummary });

const inFlight = openPromotionPr();
if (inFlight) {
  if (inFlight.ghUnavailable) {
    // Guasto separato dal caso "PR trovata": non sappiamo se una promozione e'
    // gia' in volo, quindi saltiamo per sicurezza — ma un problema di
    // auth/token persistente nel runner CI deve segnalarsi come tale, non
    // mimetizzarsi da normale serializzazione.
    console.log('\n⚠️  gh non risponde (assente o non autorizzato): impossibile verificare');
    console.log('se una PR di promozione e\' gia\' aperta. Salto la promozione per sicurezza.');
    console.log('Questo NON e\' il caso normale di "PR gia\' in volo": se persiste su piu\' run,');
    console.log('e\' un guasto di auth/token del runner CI da investigare separatamente.');
    process.exit(0);
  }
  const ageMs = inFlight.createdAt ? Date.now() - Date.parse(inFlight.createdAt) : NaN;
  const ageH = Number.isFinite(ageMs) ? Math.round(ageMs / 3600000) : null;
  console.log(`\nUna PR di promozione e' gia' aperta: #${inFlight.number}${ageH !== null ? ` (da ${ageH}h)` : ''}`);
  console.log(`  ${inFlight.title}`);
  console.log('\nNon ne apro una seconda: ogni promozione rigenera tutti i gruppi di');
  console.log('workflow, quindi due PR aperte si bloccherebbero a vicenda sugli stessi file.');
  console.log('I candidati restano in coda e il giro dopo il merge li riprende da solo.');
  if (Number.isFinite(ageMs) && ageMs > 48 * 3600000) {
    const repository = String(process.env.GITHUB_REPOSITORY || '').trim();
    const owner = repository.split('/')[0] || 'repository owner';
    const url = inFlight.url || (repository ? `https://github.com/${repository}/pull/${inFlight.number}` : `PR #${inFlight.number}`);
    const escalation = `PR #${inFlight.number} è aperta da ${ageH}h e blocca nuove promozioni. Owner: @${owner}. Prossima azione: rivedere o risolvere la PR ${url}.`;
    console.log(`::warning title=Prospector promotion PR overdue::${escalation}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n## PROMOTE: PR oltre 48 ore\n\n- ${escalation}\n`);
    }
  }
  process.exit(0);
}

if (!promotable.length) {
  console.log('\nNiente da promuovere in questo giro.');
  process.exit(0);
}

/** @param {unknown} value */
function compactName(value) {
  return String(value || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}

/**
 * The name the crawler publishes. A candidate found in the web index is named
 * after its domain label (`servicekuhn`, `mueller-frauenfeld`), and that label
 * became the company of every vacancy; the name the employer's homepage
 * declares, recorded by VALIDATE and corroborated by the domain there, replaces
 * it. Any other name (SECO, OSM, a tenant page) is kept as it is.
 *
 * @param {Record<string, any>} candidate
 * @param {Record<string, any>} spec
 * @returns {string}
 */
function promotionCompanyName(candidate, spec) {
  const domain = String(candidate.domain || spec.companyHost || '').replace(/^www\./i, '');
  const label = compactName(domain.split('.')[0]);
  if (!label || compactName(spec.companyName) !== label) return spec.companyName;
  const siteName = [...(candidate.validationHistory || [])].reverse()
    .find((entry) => typeof entry?.employerSiteName === 'string' && entry.employerSiteName.trim())?.employerSiteName;
  return siteName ? siteName.trim() : spec.companyName;
}

console.log('\n── in promozione ──');
const shipped = [];
for (const c of promotable) {
  const specPath = path.join(SPEC_DIR, `${c.crawlerKey}.json`);
  let spec;
  try { spec = JSON.parse(fs.readFileSync(specPath, 'utf8')); } catch {
    console.log(`  ✗ ${c.crawlerKey}: spec mancante, salto`);
    continue;
  }
  // Un seed vuoto renderebbe `--url` un `undefined` passato a execFileSync, che
  // fallisce in modo oscuro a meta' scaffolding. Meglio saltare e dirlo.
  if (!Array.isArray(spec.seedUrls) || !spec.seedUrls[0]) {
    console.log(`  ✗ ${c.crawlerKey}: spec senza seed URL, salto`);
    continue;
  }
  const args = [
    'scripts/scaffold-crawler.mjs', spec.companyKey,
    '--name', promotionCompanyName(c, spec),
    '--domain', spec.companyHost,
    '--lang', spec.sourceLang || 'it',
    '--ats', 'prospected',
    '--url', spec.seedUrls[0],
  ];
  // Il logo verificato da VALIDATE sul dominio del datore. Senza, lo scaffold
  // registrava `cLogo(dominio)` — Clearbit e' spento e il runtime scarta la
  // voce — e i file del logo restavano fuori dal commit: i 15 crawler promossi
  // dal 2026-10-09 sono andati in produzione senza logo pur avendo passato il
  // check `logo` del gate.
  const logoSourceUrl = [...(c.validationHistory || [])].reverse()
    .find((entry) => entry?.logoFound === true && entry.logoSourceUrl)?.logoSourceUrl;
  if (logoSourceUrl) args.push('--logo-url', logoSourceUrl);
  if (dryRun) {
    console.log(`  · ${spec.companyKey.padEnd(28)} ${String(c.vacancyCount).padStart(3)} annunci  (dry-run)`);
    shipped.push({ ...c, spec });
    continue;
  }
  try {
    execFileSync('node', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    // Prima riga utile invece dei primi 160 caratteri: uno stack di Node inizia
    // con il path del modulo interno e la riga di `throw`, quindi il troncamento
    // mostrava tre righe di rumore e nascondeva la causa. Nel primo giro
    // autonomo l'errore leggibile era `ERR_MODULE_NOT_FOUND: yaml` e nel log si
    // vedeva solo `Error [ERR_MODULE_NOT_FOUND]:`.
    const raw = String(err.stderr || err.message || '');
    const cause = raw.split('\n')
      .map((l) => l.trim())
      .find((l) => /^(Error|[A-Za-z]*Error:)/.test(l) && l.length > 12) || raw.split('\n')[0] || 'causa ignota';
    const named = /Cannot find package '([^']+)'/.exec(raw)?.[1];
    const missing = named || (/ERR_MODULE_NOT_FOUND/.test(raw) ? 'dipendenza npm' : '');
    console.log(`  ✗ ${spec.companyKey}: scaffold fallito — ${cause}${missing ? ` (manca: ${missing})` : ''}`);
    continue;
  }
  // NIENTE cambio di stato qui.
  //
  // Scriverlo sul branch della PR era un conflitto Git garantito: il branch
  // avrebbe scritto `production` e main `promoting` per gli stessi candidati,
  // dalla stessa base e sulle stesse righe di candidates.json (`status` sta su
  // una riga propria, e non c'e' merge driver per questo file). La PR sarebbe
  // risultata non-mergeable e ogni promozione RIUSCITA avrebbe richiesto un
  // intervento umano — il percorso normale, non un caso limite, e l'esatto
  // contrario di un loop che si chiude da solo.
  //
  // L'evidenza della promozione, sul branch, sono i file scaffoldati e la voce
  // di manifest. Lo stato lo scrive solo main: `promoting` adesso,
  // `awaiting_first_crawl` dopo il merge e `production` dopo una slice fresca e non vuota.
  shipped.push({ ...c, spec });
  console.log(`  ✓ ${spec.companyKey.padEnd(28)} ${String(c.vacancyCount).padStart(3)} annunci  qualita' ${Number(c.qualityScore).toFixed(2)}`);
}

if (dryRun) {
  console.log('\n--dry-run: niente scritto.');
  process.exit(0);
}

if (!shipped.length) {
  // Il gate si e' aperto e non e' uscito NIENTE: non e' un giro tranquillo, e'
  // un guasto. Uscire 0 lo rendeva invisibile — il primo giro autonomo ha
  // promosso 10 crawler, ne ha scaffoldati zero per una dipendenza mancante, e
  // il workflow e' finito verde. Con nessuno che guarda, un fallimento totale
  // silenzioso e' l'esito peggiore possibile.
  console.error(`\n❌ ${promotable.length} candidati hanno superato il gate e NESSUNO e' stato scaffoldato.`);
  console.error('   Le cause sono nelle righe ✗ qui sopra.');
  process.exit(1);
}

// ── Il registro pubblico delle aziende, rigenerato QUI e non altrove ──────
//
// `data/crawler-companies-auto.json` alimenta la directory aziende del sito, e
// si costruisce leggendo `scripts/update-*-jobs.mjs`. Cioe': e' una funzione
// dell'insieme dei crawler in produzione, e cambia esattamente quando cambia
// quell'insieme — che e' qui, in questo stadio, e in nessun altro punto del
// repo.
//
// Non era agganciato a niente. `npm run companies:generate` esisteva e nessuno
// lo chiamava: misurato sulla issue #6481, il file era fermo a 213 voci contro
// 614 runner reali, cioe' 401 datori con un crawler dedicato che non comparivano
// nella directory pubblica. La PR #6527 ha corretto la QUALITA' di cio' che il
// generatore produce quando gira; questa riga e' cio' che lo fa girare.
//
// Sta DOPO il guard `!shipped.length` apposta: un giro che non promuove nessuno
// non ha cambiato l'insieme dei crawler, quindi non ha niente da rigenerare — e
// un file riscritto identico e' comunque un commit vuoto in piu' da spiegare.
// Sta PRIMA del blocco `git add`/`commit`/`gh pr create` piu' sotto, cosi' il
// diff rigenerato viaggia nello stesso commit dei runner che l'hanno causato,
// invece di lasciare `main` incoerente fino al prossimo intervento a mano.
//
// Non e' agganciato a `audit-duplicate-crawlers.yml`: quello e' un audit
// giornaliero in sola lettura, e un dataset che deve stare sincrono con OGNI
// promozione non puo' dipendere da un ciclo di 24 ore.
let companiesRegenerated = false;
try {
  execFileSync('node', ['scripts/generate-crawler-companies.mjs'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  companiesRegenerated = true;
  console.log('\nregistro aziende rigenerato (data/crawler-companies-auto.json)');
} catch (err) {
  // NON si interrompe la promozione: i crawler scaffoldati sono lavoro valido e
  // gia' sul disco, e buttarli via perche' un file di dati derivato non si e'
  // rigenerato sarebbe sproporzionato — il registro si riallinea al giro dopo.
  //
  // Ma il file NON entra nel commit (vedi `paths`), e questo e' l'unico motivo
  // per cui il ramo e' sicuro: la scrittura del generatore e' atomica
  // (tmp + rename, vedi `generate-crawler-companies.mjs`), quindi «fallita» qui
  // significa davvero «il file precedente e' intatto», non «meta' file sul
  // disco». Senza quella garanzia questo `catch` committerebbe un JSON troncato
  // dentro una PR che nessuno legge.
  console.log(`\n⚠️ rigenerazione del registro aziende fallita: ${String(err.stderr || err.message).slice(0, 200)}`);
  console.log('   I crawler entrano comunque; la directory aziende resta alla versione precedente.');
}

// Rigenerare i gruppi tocca `.github/workflows/**`, e GitHub rifiuta per
// progetto che una App scriva li' senza il permesso `workflows`. Il permesso
// non si deduce dalla PRESENZA del token: il conio riesce lo stesso quando
// l'installazione non ce l'ha (issue #5288), e il rifiuto arriva solo alla
// fine, al push — misurato qui: 10 crawler scaffoldati e poi
// «refusing to allow a GitHub App to create or update workflow».
//
// Fail-closed: si rigenera solo se la capacita' e' stata LETTA da una risposta
// dell'API. Senza, il crawler entra comunque (parser, runner, test, voce di
// manifest) e resta solo da schedulare — una PR in meno di valore, non una PR
// bloccata.
//
// La capacita' si legge PER L'IDENTITA' CHE PUSHA, non per una qualunque.
//
// Lo step che lancia questo script ha gia' fissato la credenziale: riscrive il
// remote su `x-access-token:${APP_TOKEN}`, quindi il push e' della GitHub App e
// la sola sorgente che lo descrive e' `APP_TOKEN_WORKFLOWS`. `canPushWorkflows()`
// e' invece l'OR delle due sorgenti, e accetta anche `PAT_WORKFLOWS_SCOPE`: oggi
// e' inerte (la sonda PAT non gira in quel job), ma basterebbe cablarla li' — con
// un `PUSH_TOKEN` PAT mentre il push resta della App — perche' il gate dicesse
// `true` per l'identita' sbagliata. Il fallimento arriverebbe solo al push, DOPO
// lo scaffolding, e nel log somiglierebbe a un problema di generazione dei gruppi
// invece che di credenziale: esattamente la trappola documentata sopra.
//
// L'identita' la dichiara il job in `WORKFLOWS_PUSH_IDENTITY`, accanto al token
// che usa: una sola sorgente per identita', e le due non possono piu' divergere.
// Fail-closed anche qui — variabile assente o ignota → niente rigenerazione.
const canWriteWorkflows = canPushWorkflowsAs(process.env.WORKFLOWS_PUSH_IDENTITY);
let groupsRegenerated = false;
if (canWriteWorkflows) {
  try {
    execFileSync('node', ['scripts/generate-crawler-group-workflows.mjs'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    groupsRegenerated = true;
    console.log('\ngruppi di workflow rigenerati');
  } catch (err) {
    console.log(`\n⚠️ rigenerazione gruppi fallita: ${String(err.stderr || err.message).slice(0, 200)}`);
  }
} else {
  const wfIdentity = process.env.WORKFLOWS_PUSH_IDENTITY || '(non dichiarata)';
  console.log(`\n⚠️ niente permesso \`workflows\` per l'identita' di push \`${wfIdentity}\`: i gruppi NON vengono rigenerati.`);
  console.log('   I crawler entrano comunque; restano da schedulare.');
}

// NIENTE `saveCandidates` qui.
//
// Dal fix #6258 il branch non cambia piu' lo stato dei candidati, quindi questa
// scrittura produceva un unico diff: il timestamp `updatedAt` di primo livello.
// Main lo riscrive a OGNI giro del loop, quindi ogni PR di promozione arrivava
// al merge con un conflitto garantito su quella riga — misurato su #6292 e
// #6297, unico file in conflitto, una riga, zero informazione.
//
// Lo stato lo scrive solo main, dopo l'apertura della PR. E' la stessa
// disciplina del fix #6258, portata fino in fondo.

/* ── The PR, for the repo's own autonomous cycle to review and merge ──── */
if (!openPr) {
  console.log('\n(--open-pr non passato: file scritti, nessuna PR aperta)');
  process.exit(0);
}

const stamp = new Date().toISOString().slice(0, 10);
// Il cron gira una volta al giorno, ma un workflow_dispatch manuale nello stesso
// giorno userebbe lo stesso nome e `git checkout -b` fallirebbe: la promozione di
// quel giro andrebbe persa senza che nulla lo dica.
const baseBranch = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  } catch { return 'main'; }
})();
const branchExists = (name) => {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch { /* non locale */ }
  try {
    const out = execFileSync('git', ['ls-remote', '--heads', 'origin', name], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    return out.length > 0;
  } catch { return false; }
};
let branch = `prospector/promote-${stamp}`;
for (let n = 2; branchExists(branch) && n < 20; n++) branch = `prospector/promote-${stamp}-${n}`;
const totalVacancies = shipped.reduce((a, s) => a + (s.vacancyCount || 0), 0);

// Il body sopra non cita mai i file `.github/workflows/**` che
// `generate-crawler-group-workflows.mjs` puo' aver toccato quando
// `groupsRegenerated` (solo la frase generica "gruppi di workflow rigenerati") —
// stesso gap di #6301/#6279: un file funnel-critical modificato dal diff e mai
// nominato nel body. `diffPaths` alimenta quel check qui, non solo nel gate CI.
function changedWorkflowPaths() {
  try {
    const workflowPaths = ['.github/workflows', '.github/corpus-workflows'];
    const modified = execFileSync('git', ['diff', '--name-only', '--', ...workflowPaths], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '--', ...workflowPaths], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    return [...modified.split('\n'), ...untracked.split('\n')].map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

const workflowPaths = groupsRegenerated ? changedWorkflowPaths() : [];
const body = buildPromotionPrBody({
  shipped,
  totalVacancies,
  relaxed,
  minDays,
  maxPerRun,
  stabilityRequirement,
  stabilityClaim,
  blocked,
  blockedSummary,
  groupsRegenerated,
  companiesRegenerated,
  workflowPaths,
});

const bodyFile = path.join(PROSPECTOR_DIR, 'promote-pr-body.md');
fs.writeFileSync(bodyFile, body);

// Autocontrollo del corpo PRIMA di fare commit, push o apertura della PR. La
// funzione viene dal gate usato anche dal hook locale e dai workflow: qui non
// si riscrive la tassonomia degli stati. Un problema del body blocca il
// percorso; un problema infrastrutturale nel file non trasforma in rosso il
// lavoro di promozione gia' eseguito.
const contract = validatePrBodyFile(bodyFile, ROOT, {
  diffPaths: workflowPaths,
});
if (contract.kind === 'infrastructure-error') {
  console.error(`::warning::body PR del prospector non verificabile; nessuna PR scritta: ${contract.reason}`);
  process.exit(0);
}
for (const w of contract.validation?.warnings || []) {
  console.log(`  ⚠️ ${w.type}: ${String(w.message).slice(0, 120)}`);
}
if (contract.kind === 'contract-violation') {
  console.error('\n❌ il corpo della PR non soddisfa il contratto del repo, non apro nulla:');
  for (const v of contract.validation.violations) console.error(`   - [${v.type}] ${v.message}`);
  process.exit(1);
}

const git = (...a) => execFileSync('git', a, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
try {
  git('checkout', '-b', branch);
  // `data/prospector` NON entra nel commit del branch: la coda e le spec sono
  // gia' su main (le committa lo stadio precedente), e includerle qui aggiunge
  // solo righe che main muove sotto i piedi della PR.
  // Registro, manifest e asset del logo scritti dallo scaffold: senza, il
  // crawler entra in produzione con il badge a iniziali.
  const paths = [
    'scripts', 'tests', 'data/crawler-manifest.json',
    'services/jobDataNormalization.ts', 'data/company-logos-manifest.json', 'public/images/brands',
  ];
  // Il registro aziende entra solo se la rigenerazione e' RIUSCITA. Vedi il
  // `catch` piu' sopra: un fallimento deve lasciare nel diff il file vecchio
  // intatto, non trascinarcene dentro uno a meta'.
  if (companiesRegenerated) paths.push('data/crawler-companies-auto.json');
  // `data/crawler-group-assignments.json` va nello STESSO commit dei .yml, non
  // e' opzionale: dal #6482 e' li' che vive l'assegnazione crawler->gruppo, e i
  // .yml ne sono la resa. Committare i .yml senza i pin lascia il nuovo crawler
  // "mai visto" al giro dopo, che lo riassegna a un gruppo qualunque — cioe'
  // esattamente il rimescolamento che i pin esistono per impedire.
  if (groupsRegenerated) paths.push(
    '.github/workflows',
    '.github/corpus-workflows',
    'data/crawler-group-assignments.json',
  );
  git('add', ...paths);
  git('commit', '-m', `prospector: promuove ${shipped.length} crawler validati (${totalVacancies} annunci)`);
  git('push', '-u', 'origin', branch);
  let url;
  try {
    url = runGhForOutput([
      'pr', 'create', '--base', 'main', '--head', branch,
      '--title', `${relaxed ? '[gate ridotto] ' : ''}Prospector: promuove ${shipped.length} crawler validati (${totalVacancies} annunci)`,
      '--body-file', bodyFile,
    ]).trim();
  } catch {
    console.error('::warning::gh pr create non ha risposto; il branch del prospector e\' gia\' pushato, nessun body PR scritto.');
    process.exit(0);
  }
  console.log(`\nPR aperta: ${url}`);

  // Il passaggio a `awaiting_first_crawl` vive sul branch della PR, quindi su main questi
  // candidati resterebbero `promoted` finche' la PR non merge — e il giro
  // successivo, che riparte da main fresco, li riscaffolderebbe aprendo una
  // seconda PR con gli stessi file. Quindi si torna sul branch base e ci si
  // scrive `promoting` con il numero di PR: e' l'unico stato che il giro dopo
  // vedra' davvero.
  const prNumber = (url.match(/\/pull\/(\d+)/) || [])[1] || url;
  git('checkout', baseBranch);
  const mainStore = loadCandidates();
  for (const s of shipped) {
    setStatus(mainStore, s.key, 'promoting', { promotionPr: prNumber, promotionBranch: branch });
  }
  saveCandidates(mainStore);
  try {
    git('add', 'data/prospector');
    git('commit', '-m', `prospector: segna ${shipped.length} candidati come in promozione (PR ${prNumber})`);
    // The PR branch needs the App token because it may contain regenerated
    // workflow files. The follow-up state commit targets main and must use the
    // shared bypass-auth/retry contract instead: otherwise the remote still
    // carries the App URL and GitHub rejects this data-only push with GH013.
    execFileSync('bash', ['scripts/lib/git-push-with-retry.sh', '--branch', baseBranch], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log(`stato "promoting" scritto su ${baseBranch}: il giro successivo non li riproporra'.`);
  } catch (err) {
    console.error(`⚠️ non sono riuscito a scrivere lo stato su ${baseBranch}: ${String(err.stderr || err.message).slice(0, 200)}`);
    console.error('   Il giro successivo potrebbe riproporre questi candidati.');
  }
  console.log('Il ciclo del repo revisiona e mergia la PR da solo su ## LGTM.');
} catch (err) {
  console.error(`\n❌ apertura PR fallita: ${String(err.stderr || err.message).slice(0, 400)}`);
  process.exit(1);
}
}

/**
 * Costruisce il body della PR di promozione senza effetti collaterali.
 *
 * Il body e' un contratto remoto, non solo testo descrittivo: ogni decisione
 * (`per scelta` / `by construction`) e ogni blocco deve lasciare una ragione
 * auditabile e un prossimo passo concreto. Tenerlo in una funzione pura rende
 * verificabile il caso che in precedenza rompeva `prospector-loop` solo quando
 * GitHub provava ad aprire la PR.
 */
export function buildPromotionPrBody({
  shipped,
  totalVacancies,
  relaxed,
  minDays,
  maxPerRun,
  stabilityRequirement,
  stabilityClaim,
  blocked = [],
  blockedSummary = { stabilityOnly: 0, other: 0 },
  groupsRegenerated,
  companiesRegenerated,
  workflowPaths = [],
}) {
  const bullets = shipped.map((s) => {
    const contractVersion = qualityContractVersionOf(s);
    const adapterVersion = recordedSourceAdapterVersion(s);
    const h = (s.validationHistory || []).filter((v) => v.verdict === 'good'
      && qualityContractVersionOf(v) === contractVersion
      && recordedSourceAdapterVersion(v) === adapterVersion);
    const days = new Set(h.map((v) => String(v.at).slice(0, 10))).size;
    return `- **in questa PR** — \`${s.spec.companyKey}\` · ${s.spec.companyName} · ${s.vacancyCount} annunci · qualita' ${Number(s.qualityScore).toFixed(2)} su ${days} giorni distinti · estrazione \`${s.spec.mode}\` · ${s.spec.companyHost}`;
  }).join('\n');

  const relaxedNote = relaxed
    ? `\n- **in questa PR** — ⚠️ **giro di verifica a gate ridotto**: stabilita' richiesta ${minDays} giorno/i invece di ${GATE_DEFAULTS.minDistinctDays}. Serviva a eseguire il percorso di promozione senza attendere il secondo giorno; tutte le altre condizioni del gate sono quelle normali. Il cron non usa mai questa leva.`
    : '';

  const workflowPathsNote = workflowPaths.length > 0
    ? `\n- **in questa PR** — file workflow rigenerati: ${workflowPaths.map((workflowPath) => `\`${workflowPath}\``).join(', ')}.`
    : '';

  const workflowNote = groupsRegenerated
    ? workflowPathsNote
    : `\n- **blocked: manca il permesso \`workflows\` sul token** — i gruppi non sono stati rigenerati, quindi questi crawler esistono ma non sono ancora schedulati. **Motivo:** l'identita' di push non ha potuto completare la rigenerazione in questo giro. **Prossimo passo:** eseguire \`node scripts/generate-crawler-group-workflows.mjs\` da un'identita' che possa scrivere in \`.github/workflows/\`.`;

  const companiesNote = companiesRegenerated
    ? `
- **in questa PR** — \`data/crawler-companies-auto.json\` rigenerato nello stesso commit dei runner: la directory aziende del sito resta allineata all'insieme dei crawler realmente in produzione, invece di dipendere da un \`npm run companies:generate\` lanciato a mano (era fermo a 213 voci su 614 runner, issue #6481).`
    : `
- **blocked: la rigenerazione del registro aziende e' fallita in questo giro** — \`data/crawler-companies-auto.json\` resta alla versione precedente e non copre questi crawler; la scrittura del generatore e' atomica, quindi il file NON e' troncato. **Motivo:** la generazione ha fallito dopo aver preservato il file precedente. **Prossimo passo:** ripetere \`npm run companies:generate\` dopo aver corretto la causa indicata nel log dello stadio PROMOTE.`;

  return `## Implementato

- **in questa PR** — ${shipped.length} crawler validati aggiunti ai manifest e alle schedule, con **${totalVacancies} annunci osservati** durante VALIDATE. Ognuno ha superato il gate di \`scripts/lib/prospector/promotion-gate.mjs\`: qualita' >= ${GATE_DEFAULTS.minScore}, con **${stabilityRequirement}**${stabilityClaim}, semantica provata su almeno il ${Math.round(GATE_DEFAULTS.minJobLikeEvidence * 100)}% del campione e identita' del datore confermata. Main segna il merge come \`awaiting_first_crawl\`; \`production\` richiede una slice \`jobs\` fresca e non vuota.
${bullets}${relaxedNote}
- **in questa PR** — voci nel manifest${groupsRegenerated ? ' e gruppi di workflow rigenerati, quindi i crawler entrano nella schedulazione esistente' : ''}.${workflowNote}${companiesNote}

## Non implementato (ancora)

- **by construction** — nessun parser scritto a mano: cio' che e' specifico del datore vive nella spec dichiarativa sotto \`data/prospector/crawlers/\`, e l'estrazione in produzione e' la stessa che il gate ha misurato. **Motivo:** il percorso comune elimina divergenze fra scaffolding, test e runtime. **Prossimo passo:** mantenere i nuovi datori nel percorso dichiarativo e nel gate esistente.
- **per scelta** — al massimo ${maxPerRun} crawler per giro. Una pipeline non presidiata che ne aggiunge dieci al giorno e' recuperabile, una che ne aggiunge quattrocento no. **Motivo:** il limite contiene il blast radius di una promozione automatica. **Prossimo passo:** il giro successivo continua dai candidati graduati rimasti.
- **blocked: serve una run successiva** — ${blocked.length} candidati graduati non hanno superato il gate (${blockedSummary.stabilityOnly} solo per la stabilita' richiesta da ${stabilityRequirement}; ${blockedSummary.other} per altre condizioni). Le cause dettagliate sono nel log dello stadio PROMOTE: solo il primo gruppo si risolve con una run successiva. **Motivo:** la stabilita' o le altre condizioni del gate non sono ancora soddisfatte. **Prossimo passo:** eseguire una run successiva per ricontrollare la stabilita' e rivalutare le altre condizioni del gate.
`;
}

if (invokedDirectly) {
  await main().catch((error) => {
    process.exitCode = 1;
    console.error(error?.stack || error);
  });
}
