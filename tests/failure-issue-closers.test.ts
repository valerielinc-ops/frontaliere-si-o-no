import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  coverageReport,
  inventory,
  coverageOf,
  parseWorkflow,
  REPORT_ACTION_USES,
  SCOPED_TIMEOUT_CLOSER,
  scriptReporterCoverage,
} from '../scripts/ci/failure-issue-inventory.mjs';
import {
  JOB_TIMEOUT_REPORT_SIGNATURE,
  SCOPED_TIMEOUT_TITLE_RE,
  SCOPED_TITLE_EVENTS,
  scopedTitle,
} from '../scripts/ci/scan-job-timeouts.mjs';
import {
  CLOSERS,
  findStepRun,
  reproFromRun,
  buildFailureBody,
  closerFor,
} from '../scripts/ci/report-workflow-failure.mjs';

/**
 * Il gate sull'ACCOPPIAMENTO fra chi apre una issue di fallimento e chi la
 * chiude (issue #5437, dimostrato da #5470).
 *
 * ─── Perché serve un test e non una regola scritta ──────────────────────
 *
 * `tests/monitor-issue-dedup.test.ts` copre la metà di apertura: i titoli sono
 * stabili, nessuno chiama `gh issue create` a mano. Non copre — e non
 * pretendeva di coprire — la domanda successiva: *quel titolo, chi lo chiude?*
 * Col dedup sul titolo la risposta «nessuno» significa una issue immortale, e
 * finora quella risposta si poteva dare solo leggendo tre file a mente.
 *
 * È la forma di guasto che il repo ha già visto due volte:
 *   - `alert-pat-down.mjs` (#5432) dichiarava in un commento un «unico punto di
 *     chiusura» che non esisteva. La CI era verde: il contratto non ha forma di
 *     import, e i guard che seguono gli import non lo vedono.
 *   - `rerender-article-*` (#5470) aprivano `<workflow> (<section>) failed`,
 *     fuori da entrambi i chiuditori del repo. Nemmeno il commento sbagliato.
 *
 * Senza questo test, estendere il reporter diagnostico di #5423 agli altri ~95
 * workflow replicherebbe il difetto 95 volte, con body più belli.
 *
 * ─── Cosa verifica ESATTAMENTE ──────────────────────────────────────────
 *
 *   1. Ogni titolo aperto da un ramo `failure()` di un workflow ha un
 *      chiuditore, o è in `KNOWN_UNCOVERED` — che è un BASELINE A SCALARE:
 *      l'uguaglianza è esatta, quindi aggiungerne uno rompe il test e
 *      risolverne uno lo rompe finché non si cancella la riga.
 *   2. Ogni `closed-by` dichiarato adottando la composite action è VERO — non
 *      è una promessa, è la stessa condizione che il chiuditore userà.
 *   3. `title` e `closed-by` restano input OBBLIGATORI dell'action: è ciò che
 *      rende impossibile adottare il reporter senza dichiarare la chiusura.
 *   4. I chiuditori riconosciuti sono esattamente quelli che il reporter
 *      conosce: aggiungerne uno lì obbliga a decidere qui come si verifica.
 *   5. Un titolo `Workflow|Crawler|CI Failure: <nome>` deve nominare il `name:`
 *      del workflow, perché il reconciler fa `gh run list -w <nome>`. Un
 *      mismatch è il caso peggiore: SEMBRA coperto e non chiude niente.
 *   6. Un workflow RIUSABILE che adotta il reporter passa `workflow-file` e
 *      `workflow-name`: dentro un `workflow_call` `github.workflow` e
 *      `GITHUB_WORKFLOW_REF` sono del CHIAMANTE, e senza i due input il body
 *      degrada in silenzio (step non trovato, riproduzione vuota).
 *
 * ─── Cosa NON copre (dichiarato, per non farci affidamento) ─────────────
 *
 *   - Gli opener lato SCRIPT (`createGithubIssue({ title })` dentro
 *     `scripts/**`): titoli computati, spesso da funzioni. Fuori portata di
 *     un'analisi testuale, e leggerli male sarebbe peggio che non leggerli.
 *   - Le issue di CONDIZIONE aperte su un run verde (un monitor che misura uno
 *     stato brutto): il loro ciclo di vita non è «si chiude sul prossimo
 *     verde», quindi giudicarle con questa regola darebbe falsi positivi. La
 *     riga è `isFailureGated`, in failure-issue-inventory.mjs.
 *   - Che il chiuditore FUNZIONI a runtime. Prova che esiste e che il titolo
 *     ricade nel suo pattern; non che il cron giri, né che l'issue si chiuda.
 *   - I titoli irrisolvibili staticamente (assegnati dall'output di un altro
 *     step): non compaiono nell'inventario, quindi non sono né coperti né
 *     segnalati. Sono il punto cieco residuo.
 */

const WORKFLOWS_DIR = path.resolve(__dirname, '..', '.github', 'workflows');
const ACTION_YML = path.resolve(__dirname, '..', '.github', 'actions', 'report-failure', 'action.yml');

/**
 * BASELINE A SCALARE — i titoli di fallimento che oggi NON hanno chiuditore.
 *
 * Non è un'assoluzione: è l'inventario di un difetto preesistente, reso
 * visibile perché smetta di crescere. Ogni riga è una issue che, al primo
 * fallimento reale, resta aperta per sempre.
 *
 * Per toglierne una: aggiungi la metà di chiusura (uno step `if: success()` che
 * invoca `github-issue-creator.mjs --resolve` con il TITOLO IDENTICO — modello
 * `rpm-canary.yml:150-158`), poi cancella la riga da qui. Il test fallisce
 * finché non la cancelli, ed è voluto.
 *
 * Per aggiungerne una: non farlo. Il test è qui esattamente per impedirlo.
 */
// 2026-08-13 (#5437 cluster `igiene-ciclo`): tutte e 10 le righe che stavano
// qui sono state risolte nella stessa PR — la classe pericola (nessun
// chiuditore, quindi immortale al primo fallimento reale) è stata azzerata,
// non ridotta. Ognuna ha ricevuto il "sibling-resolve-step" prescritto sopra
// (uno step gemello `--resolve` con titolo identico), tranne
// `crawler-health-monitor.yml` che aveva già un closer FUNZIONANTE — una `gh
// issue close` diretta — ma invisibile a questo inventario perché non passa
// da `github-issue-creator.mjs`: convertito alla stessa forma canonica per
// diventare visibile, non per cambiarne il comportamento. Se questa lista
// torna a crescere, la riga aggiunta prende esattamente lo stesso trattamento
// invece di sedimentare qui.
const KNOWN_UNCOVERED: string[] = [];

/**
 * BASELINE A SCALARE — titoli che MATCHANO `TITLE_RE` ma nominano qualcosa che
 * non è il `name:` del loro workflow.
 *
 * È il caso peggiore della famiglia, perché a occhio sembra coperto: il titolo
 * ha il prefisso giusto, quindi `close-recovered-failure-issues.mjs` lo PRENDE
 * in carico — poi fa `gh run list -w "<nome del titolo>"`, non trova nessun
 * run, e per bias conservativo lascia la issue aperta. Per sempre, in silenzio.
 *
 * Il docstring di quel reconciler dichiarava UN solo caso noto
 * (`persist-job-stats`). Erano tre — misurati, non stimati, da
 * `node scripts/ci/failure-issue-inventory.mjs --json`.
 *
 * **Ora sono ZERO**, e la lista è vuota per un motivo che va detto: rinominare
 * un titolo ORFANA qualunque issue già aperta con quello vecchio, perché il
 * dedup è sul titolo. La finestra si apre solo quando non ce n'è nessuna
 * aperta, ed è stata verificata subito prima del rename con
 *
 *     gh issue list --state open --search 'in:title "<vecchio titolo>"'
 *
 * — vuota per tutti e tre. I titoli sono stati passati a
 * `${{ github.workflow }}` invece che al `name:` copiato a mano: così un futuro
 * rename del workflow non può più farli divergere in silenzio.
 *
 * Per aggiungerne uno: non farlo. Se un titolo `… Failure: <nome>` deve dire
 * qualcosa di diverso dal `name:`, allora non è quel prefisso che gli serve —
 * usa un titolo custom e uno step gemello `--resolve`.
 */
const KNOWN_TITLE_NAME_MISMATCH: string[] = [];

const key = (r: { file: string; title: string }) => `${r.file}\t${r.title}`;

describe('apertura e chiusura delle issue di fallimento sono accoppiate (#5437)', () => {
  it('ogni issue aperta su failure() ha qualcuno che la chiude', () => {
    const uncovered = coverageReport(WORKFLOWS_DIR)
      .filter((r) => !r.closedBy)
      .map(key)
      .sort();
    // Se questa lista CRESCE: un workflow apre una issue che nessun chiuditore
    // riconosce. Col dedup sul titolo resterà aperta per sempre — aggiungi la
    // metà di chiusura invece di allungare KNOWN_UNCOVERED.
    // Se questa lista si ACCORCIA: bene, cancella la riga corrispondente.
    expect(uncovered).toEqual([...KNOWN_UNCOVERED].sort());
  });

  it('ogni reporter dei crawler richiede la conferma di persistenza', () => {
    const crawlerWorkflowDir = path.resolve(__dirname, '..', '.github', 'corpus-workflows');
    const offenders: string[] = [];
    let reporterCalls = 0;

    for (const file of fs.readdirSync(crawlerWorkflowDir).filter((name) => /^crawler-group-\d+\.yml$/u.test(name))) {
      const source = fs.readFileSync(path.join(crawlerWorkflowDir, file), 'utf8');
      for (const [index, line] of source.split('\n').entries()) {
        if (!line.includes('github-issue-creator.mjs')) continue;
        reporterCalls += 1;
        if (!line.includes('--require-persisted')) {
          offenders.push(`${file}:${index + 1}`);
        }
      }
    }

    expect(reporterCalls).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  it('nessun titolo `… Failure: <nome>` nomina un workflow che `gh run list -w` non risolve', () => {
    const mismatched = coverageReport(WORKFLOWS_DIR)
      .filter((r) => r.detail)
      .map(key)
      .sort();
    expect(mismatched).toEqual([...KNOWN_TITLE_NAME_MISMATCH].sort());
  });

  it('ogni `closed-by` dichiarato adottando il reporter diagnostico è vero', () => {
    const offenders: string[] = [];
    for (const rec of inventory(WORKFLOWS_DIR)) {
      for (const op of rec.openers) {
        if (op.via !== 'action') continue;
        if (!op.closedBy) {
          offenders.push(`${rec.file}:${op.line} — nessun \`closed-by\` dichiarato`);
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(CLOSERS, op.closedBy)) {
          offenders.push(`${rec.file}:${op.line} — \`closed-by: ${op.closedBy}\` non è un chiuditore esistente`);
          continue;
        }
        const actual = coverageOf(op, rec);
        if (!actual) {
          offenders.push(`${rec.file}:${op.line} — dichiara \`${op.closedBy}\` ma nessun chiuditore copre "${op.title}"`);
        } else if (actual.by !== op.closedBy) {
          offenders.push(`${rec.file}:${op.line} — dichiara \`${op.closedBy}\` ma a chiudere sarebbe \`${actual.by}\``);
        } else if (actual.detail) {
          offenders.push(`${rec.file}:${op.line} — \`${op.closedBy}\` non chiuderà: ${actual.detail}`);
        }
      }
    }
    // Una dichiarazione falsa è peggio dell'assenza: il body della issue dice a
    // chi la legge che qualcuno la chiuderà, e nessuno lo farà.
    expect(offenders).toEqual([]);
  });

  it('la composite action non può essere adottata senza dichiarare titolo e chiusura', () => {
    const src = fs.readFileSync(ACTION_YML, 'utf-8');
    // Rendere opzionale uno di questi due input riaprirebbe esattamente il buco
    // che #5470 ha dimostrato: un reporter montato senza la sua metà.
    for (const input of ['title', 'closed-by']) {
      // Il blocco dell'input va da `^  <nome>:` alla riga successiva rientrata
      // di 2 spazi: `indexOf('\n  ')` non basta, perché fa match anche su una
      // continuazione rientrata di 4 e troncherebbe il blocco alla prima riga.
      const block = src.match(new RegExp(`^ {2}${input}:\\r?\\n((?:(?: {3,}.*)?\\r?\\n)*)`, 'm'));
      expect(block?.[1], `input \`${input}\` non trovato in report-failure/action.yml`).toBeTruthy();
      expect(block?.[1], `input \`${input}\` di report-failure/action.yml`).toMatch(/required:\s*true/);
    }
  });

  it('un osservatore CROSS-WORKFLOW è coperto quando il titolo nomina il workflow che osserva', () => {
    // Regola aggiunta il 2026-09-20, dopo le 10h24m di deploy rosso e muto del
    // 19/09. La causa non era un reporter mancante: `deploy.yml` ne monta sei.
    // Era che vivono tutti dentro `build-locale`, e quando il guasto è a monte
    // quel job non è rosso, è `skipped` — un `if: failure()` di un job saltato
    // non viene mai valutato. L'unica forma che vede quel guasto è un
    // osservatore ESTERNO su `workflow_run`.
    //
    // `coverageOf` chiedeva `named === record.workflowName`, cioè presupponeva
    // che un workflow parlasse solo di se stesso. Per un osservatore è falso
    // in modo UTILE: nomina il workflow osservato, ed è esattamente il nome che
    // `close-recovered-failure-issues.mjs` risolve con `gh run list -w <nome>`.
    // Senza questa riga l'unica forma capace di vedere quel guasto finirebbe
    // in `KNOWN_TITLE_NAME_MISMATCH`, cioè sarebbe vietata.
    const record = parseWorkflow(
      [
        "name: Osservatore",
        'on:',
        '  workflow_run:',
        "    workflows: ['Bersaglio']",
        '    types: [completed]',
        'jobs:',
        '  alarm:',
        '    steps:',
        '      - name: Open',
        '        if: >-',
        "          github.event.workflow_run.conclusion == 'failure'",
        '        run: |',
        '          node scripts/lib/github-issue-creator.mjs \\',
        '            --title "Workflow Failure: Bersaglio"',
      ].join('\n'),
      'osservatore.yml',
    );
    expect(record.observedWorkflows).toEqual(['Bersaglio']);
    const opener = record.openers[0];
    expect(opener.failureGated).toBe(true);
    expect(coverageOf(opener, record)).toEqual({ by: 'close-recovered-failure-issues' });
  });

  it('ma un nome che non è né il proprio né un osservato resta un mismatch', () => {
    // La deroga vale SOLO per i workflow dichiarati in `workflow_run`. Un nome
    // inventato continua a essere il caso peggiore — sembra coperto, e
    // `gh run list -w` non risolve niente.
    const record = parseWorkflow(
      [
        'name: Osservatore',
        'on:',
        '  workflow_run:',
        "    workflows: ['Bersaglio']",
        'jobs:',
        '  alarm:',
        '    steps:',
        '      - name: Open',
        '        if: failure()',
        '        run: |',
        '          node scripts/lib/github-issue-creator.mjs \\',
        '            --title "Workflow Failure: Inesistente"',
      ].join('\n'),
      'osservatore.yml',
    );
    expect(coverageOf(record.openers[0], record)?.detail).toBeTruthy();
  });

  it('i chiuditori riconosciuti sono esattamente quelli che il reporter conosce', () => {
    // Aggiungere un chiuditore in report-workflow-failure.mjs senza decidere qui
    // COME si verifica lascerebbe passare un `closed-by` non verificato.
    expect(Object.keys(CLOSERS).sort()).toEqual([
      'close-recovered-failure-issues',
      'report-validate-dist-failure',
      'sibling-resolve-step',
    ]);
  });

  it('il reporter diagnostico è adottato solo dove la chiusura esiste già', () => {
    const adopted = coverageReport(WORKFLOWS_DIR).filter((r) => r.via === 'action');
    // Il rollout va per FAMIGLIE misurate, una per PR, e ogni famiglia dichiara
    // qui il suo criterio — altrimenti «adottiamo il prossimo» diventa una lista
    // della spesa e i 105 titoli restanti arrivano tutti insieme in una PR
    // irrivedibile.
    //
    // PRIMA famiglia: i workflow le cui issue il fixer autonomo ha davvero preso
    // in carico — misurato su `gh issue list --label agent:fix`, dove
    // `Workflow Failure: <questi quattro>` è la testa della distribuzione.
    //
    // SECONDA famiglia: gli opener di `priority:urgent`. Misurato con
    //   gh issue list --state all --limit 1000 --search "created:>=<oggi-30gg>" \
    //     --json number,title,createdAt,labels
    // e attribuito ai titoli dell'inventario: 97 issue urgent in 30 giorni, di
    // cui 81 (84%) da cinque titoli, tutti nella catena di deploy. Restano fuori,
    // e non per dimenticanza:
    //   - `Validation Failure (dist):` e `CI Failure (build):` — già diagnostici,
    //     è il reporter di #5423 ad aprirli;
    //   - i due di `deploy.yml` (42 issue, il volume più alto in assoluto) — i
    //     loro step NON sono `if: failure()` ma `steps.<x>.outcome == 'failure'`
    //     dentro un job che resta VERDE per scelta (`continue-on-error`), quindi
    //     la jobs API non ha nessuno step con `conclusion: failure` da nominare;
    //     e i loro body sono già i più diagnostici del repo, riscritti a mano
    //     dopo che #5224/#5225/#5227 furono attribuite alle deploy key sbagliate.
    //     Adottarli sarebbe una REGRESSIONE, non un'estensione.
    // Restano i due opener urgent col body povero: 22 issue in 30 giorni.
    const EXPECTED: Record<string, string> = {
      // prima famiglia
      'audit-parser-quality.yml': 'close-recovered-failure-issues',
      'generate-article.yml': 'close-recovered-failure-issues',
      'traffic-scheduler.yml': 'close-recovered-failure-issues',
      'translate-pending.yml': 'close-recovered-failure-issues',
      'translate-pending-site.yml': 'close-recovered-failure-issues',
      // seconda famiglia — entrambi con titolo custom fuori da TITLE_RE, quindi
      // la loro metà di chiusura è lo step gemello nello STESSO file. Il gate
      // sopra («ogni `closed-by` dichiarato è vero») è ciò che verifica che quel
      // gemello esista davvero e col titolo identico, carattere per carattere.
      'deploy-publish.yml': 'sibling-resolve-step',
      'post-deploy-validate-live.yml': 'sibling-resolve-step',
      // terza adozione (#5369 §7): il gate di memoria del build. Titolo
      // custom in italiano, fuori da `TITLE_RE`, quindi ancora
      // `sibling-resolve-step`. NON è in contraddizione con la nota qui sopra
      // sui «due di `deploy.yml` che non vanno adottati»: quelli sono gli
      // opener degli shard, che girano dentro job `continue-on-error` e non
      // hanno mai uno step `conclusion: failure` da nominare. Questo invece è
      // `if: failure()` su un job che fallisce davvero, ed è proprio il caso
      // in cui la jobs API ha lo step rotto da mettere nel body.
      'deploy.yml': 'sibling-resolve-step',
      // quarta adozione: i gate corpus-wide usciti dal cammino bloccante delle
      // PR. Qui l'adozione NON è un miglioramento del body di un opener che
      // esisteva già — è la CONDIZIONE per cui lo spostamento non è una
      // rimozione. Sette gate che girano solo post-merge senza nessuno che
      // guardi il rosso sono sette gate cancellati con un nome gentile.
      // Titolo canonico `Workflow Failure: <name:>`, quindi lo chiude il
      // reconciler orario centrale invece di uno step gemello: il gate riparte
      // da solo a ogni cron e il primo verde chiude la issue.
      'corpus-wide-gates.yml': 'close-recovered-failure-issues',
      // quinta adozione: l'audit giornaliero dei crawler duplicati. Apre una
      // issue SOLO su errore operativo dell'audit (directory assente, script
      // rotto) — un FINDING esce 0 e diventa backlog, non un run rosso. Titolo
      // canonico `Workflow Failure: <name:>`, quindi lo chiude il reconciler
      // centrale al primo verde: il workflow gira a cron ogni giorno, perciò il
      // verde successivo arriva da solo entro 24h senza intervento.
      'audit-duplicate-crawlers.yml': 'close-recovered-failure-issues',
      // sesta adozione: i test su DATI VIVI usciti dal job bloccante delle PR
      // il 2026-09-19. Vale parola per parola quanto scritto sopra per i gate
      // corpus-wide: l'adozione E' la condizione che rende lo spostamento un
      // trasloco invece di una cancellazione. Ottantotto test che girano dove
      // nessuno guarda il rosso sono ottantotto test spenti con un nome
      // gentile. Titolo canonico `Workflow Failure: <name:>` → lo chiude il
      // reconciler orario centrale, e il cron giornaliero garantisce che il
      // primo verde arrivi da solo entro 24h.
      'live-data-gates.yml': 'close-recovered-failure-issues',
      // la sweep degli alert di secret scanning: prima la issue la apriva solo
      // la scansione centrale, che nomina lo step rosso («Fail if any owner
      // sweep failed») e non QUALE alert. L'adozione serve al `diag-file` con
      // repository, numero e tipo. Il titolo resta `CI Failure: <name:>`, lo
      // stesso che scrive la scansione centrale: un solo thread, chiuso dal
      // reconciler al primo verde del cron giornaliero.
      'secret-scanning-sweep.yml': 'close-recovered-failure-issues',
      'social-copy-pack.yml': 'close-recovered-failure-issues',
      'sync-articles-sitemaps.yml': 'close-recovered-failure-issues',
      // L'osservatore post-job dello sweep deve usare lo stesso titolo
      // canonico, così il closer centrale può chiudere il thread al primo
      // run verde successivo.
      'needs-human-sweep.yml': 'close-recovered-failure-issues',
    };
    // A workflow can keep an existing custom reporter and add the canonical
    // post-job reporter as a second adoption. Compare file + closer pairs so
    // the rollout baseline also guards the number of adopted paths.
    const expectedRows = Object.entries(EXPECTED)
      .map(([file, closedBy]) => `${file}\t${closedBy}`);
    expectedRows.push(
      // deploy-publish.yml has five pre-existing caller reporters plus the
      // non-IT tail and receipt reporters added with the deferred-tail split,
      // the IT publish reporter (CDN / section group / finalizer) and the
      // Pages-not-deployed verdict reporter.
      ...Array.from({ length: 9 }, () => 'deploy-publish.yml\tclose-recovered-failure-issues'),
      'issue-fix.yml\tclose-recovered-failure-issues',
      'issue-fix.yml\tclose-recovered-failure-issues',
      'sync-articles-sitemaps.yml\tclose-recovered-failure-issues',
      // needs-human-sweep osserva separatamente prepass, verdetto del closer
      // e sweep agentico, ma tutti aprono lo stesso thread canonico.
      ...Array.from({ length: 2 }, () => 'needs-human-sweep.yml\tclose-recovered-failure-issues'),
      // settima adozione: la misura full-corpus del build jobs SEO (#9618),
      // uscita dal cammino bloccante del deploy dopo che un'invariante
      // sbagliata (#9754 → #9773) aveva fermato la pubblicazione. Come per i
      // gate corpus-wide, l'adozione E' la condizione che rende il
      // `continue-on-error` un trasloco e non un silenziatore. Lo step sta in
      // un job che resta verde, quindi la jobs API non nomina lo step: qui NON
      // e' la regressione descritta sopra per gli opener degli shard, perche'
      // non c'e' un body scritto a mano da sostituire, e l'estratto arriva dal
      // `diag-file` (lo stderr del validatore, solo righe `FAIL:`).
      'deploy.yml\tsibling-resolve-step',
    );
    expect(adopted.map((r) => `${r.file}\t${r.closedBy}`).sort()).toEqual(expectedRows.sort());
  });

  it('un workflow riusabile che adotta il reporter passa `workflow-file` e `workflow-name`', () => {
    // Dentro un `workflow_call`, `github.workflow` e `GITHUB_WORKFLOW_REF` sono
    // quelli del CHIAMANTE. Senza i due input il reporter cerca lo step fallito
    // nel file sbagliato e non lo trova mai: la sezione «Riproduzione locale»
    // esce vuota e il body si intesta col nome di un workflow che non è quello
    // caduto — degrado SILENZIOSO dietro una CI verde, la stessa forma di
    // guasto che questo file esiste per intercettare.
    const offenders: string[] = [];
    for (const file of fs.readdirSync(WORKFLOWS_DIR).filter((f) => /\.ya?ml$/.test(f))) {
      const src = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf-8');
      if (!src.includes(REPORT_ACTION_USES)) continue;
      // `workflow_call:` a due spazi = una chiave di `on:`, non una parola in un
      // commento: è la sola forma che rende il workflow davvero chiamabile.
      if (!/^ {2}workflow_call:/m.test(src)) continue;
      for (const input of ['workflow-file', 'workflow-name']) {
        if (!new RegExp(`^\\s+${input}:\\s*\\S`, 'm').test(src)) {
          offenders.push(`${file} — adotta il reporter ma non passa \`${input}\``);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('un reporter lato script che apre ha la sua metà di chiusura nello stesso workflow', () => {
    // Gli opener lato script non sono nell'inventario dei workflow (titolo
    // computato), ma `scan-job-timeouts.mjs` porta apertura e chiusura nello
    // stesso file: l'accoppiamento sta nel workflow che lo esegue. Se lo step
    // `--resolve` sparisce da `job-timeout-monitor.yml`, ogni `CI Failure
    // (<evento>): …` torna immortale — caso misurato: la issue 10809.
    const rows = scriptReporterCoverage(WORKFLOWS_DIR);
    expect(rows.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const row of rows) {
      if (row.openers.length === 0) offenders.push(`${row.script}: nessun workflow lo esegue per aprire`);
      const closingFiles = new Set(row.closers.map((c) => c.split(':')[0]));
      for (const opener of row.openers) {
        if (!closingFiles.has(opener.split(':')[0])) {
          offenders.push(`${opener} — apre con ${row.script} ma nello stesso workflow nessuno step lo esegue in chiusura`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('ogni titolo `CI Failure (<evento>)` dello scanner è coperto dal suo `--resolve`', () => {
    const record = { closers: [] as { title: string }[] };
    for (const event of SCOPED_TITLE_EVENTS) {
      const title = scopedTitle({ head_branch: 'feat/x', event, name: 'W' });
      expect(coverageOf({ title, signature: JOB_TIMEOUT_REPORT_SIGNATURE }, record), title)
        .toEqual({ by: SCOPED_TIMEOUT_CLOSER });
    }
  });

  it('un opener di workflow con la forma `CI Failure (<evento>)` ma senza firma NON risulta coperto', () => {
    // `--resolve` esamina solo le issue con la firma dello scanner nel body: la
    // sola forma del titolo farebbe sembrare coperto ciò che non chiude nessuno.
    const record = parseWorkflow(
      [
        'name: W',
        'jobs:',
        '  x:',
        '    steps:',
        '      - name: Open',
        '        if: failure()',
        '        run: |',
        '          node scripts/lib/github-issue-creator.mjs \\',
        '            --title "CI Failure (push): W"',
      ].join('\n'),
      'w.yml',
    );
    expect(coverageOf(record.openers[0], record)).toBeNull();
  });

  it('la stessa forma con un gemello `--resolve` a titolo identico nel workflow è coperta da quello', () => {
    const title = 'CI Failure (schedule): W';
    expect(coverageOf({ title }, { closers: [{ title }] })).toEqual({ by: 'sibling-resolve-step' });
  });

  it('`CI Failure (deploy|build)` hanno UN solo chiuditore: quello del loro workflow', () => {
    // Stessa forma del titolo dello scanner, ma `deploy`/`build` non sono eventi:
    // un secondo chiuditore con un criterio sui timeout chiuderebbe un guasto
    // di un altro genere.
    const records = inventory(WORKFLOWS_DIR);
    for (const title of [
      'CI Failure (deploy): Publish to GitHub Pages (deploy + validate)',
      'CI Failure (build): Deploy to GitHub Pages',
    ]) {
      expect(SCOPED_TIMEOUT_TITLE_RE.test(title), title).toBe(false);
      const closingFiles = records.filter((rec) => rec.closers.some((c) => c.title === title)).map((rec) => rec.file);
      expect(closingFiles, title).toHaveLength(1);
    }
    for (const row of coverageReport(WORKFLOWS_DIR).filter((r) => r.title.startsWith('CI Failure ('))) {
      expect(row.closedBy, row.title).not.toBe(SCOPED_TIMEOUT_CLOSER);
    }
  });

  it("l'inventario vede la composite action, non solo le invocazioni shell", () => {
    // Se questo confronto va a zero, l'action è stata rinominata o il parser non
    // la riconosce più: il gate sopra passerebbe misurando il vuoto.
    const src = fs.readFileSync(path.join(WORKFLOWS_DIR, 'audit-parser-quality.yml'), 'utf-8');
    expect(src).toContain(REPORT_ACTION_USES);
    expect(coverageReport(WORKFLOWS_DIR).filter((r) => r.via === 'action').length).toBeGreaterThan(0);
  });
});

/**
 * Le funzioni pure del reporter estratto. Restano fuori dal ciclo `gh`: qui si
 * verifica ciò che il body PROMETTE al fixer, non la rete.
 */
describe('report-workflow-failure: cosa finisce nel body (#5437)', () => {
  const WF = [
    'jobs:',
    '  x:',
    '    steps:',
    '      - name: Run parser quality audit (strict)',
    '        run: node scripts/audit-parser-quality.mjs --strict',
    '      - name: Rerender ${{ matrix.section }} hubs',
    '        env:',
    '          A: b',
    '        run: |',
    '          npm run audit:all',
    '          node scripts/rerender-article-hubs.mjs --section x',
    '      - name: Report failure',
    '        run: echo no',
    '',
  ].join('\n');

  it('trova il `run:` dello step fallito, anche con il nome interpolato', () => {
    expect(findStepRun(WF, 'Run parser quality audit (strict)')?.run)
      .toBe('node scripts/audit-parser-quality.mjs --strict');
    // Il nome dello step di una matrice non è mai uguale al letterale nel file:
    // confrontarlo per uguaglianza renderebbe introvabile ogni step di matrice.
    expect(findStepRun(WF, 'Rerender frontaliere hubs')?.run)
      .toContain('node scripts/rerender-article-hubs.mjs --section x');
    expect(findStepRun(WF, 'Uno step che non esiste')).toBeNull();
  });

  it('risolve gli `npm run` attraverso package.json, come fa il reporter dist', () => {
    const step = findStepRun(WF, 'Rerender frontaliere hubs')!;
    const repro = reproFromRun(step.run, { 'audit:all': 'node scripts/audit-all.mjs' });
    expect(repro.commands[0]).toContain('npm run audit:all');
    expect(repro.commands[0]).toContain('scripts/audit-all.mjs');
    // `## Suggested action` è ciò che il fixer estrae: i path devono venire da
    // package.json, non da una mappa hardcoded che invecchia in silenzio.
    expect(repro.paths).toContain('scripts/audit-all.mjs');
    expect(repro.paths).toContain('scripts/rerender-article-hubs.mjs');
  });

  it('preserva i runner `npx` e il path del test diretto', () => {
    const repro = reproFromRun('npx playwright test tests/e2e/seo-visual-regression.spec.ts');

    expect(repro.commands).toContain('npx playwright test tests/e2e/seo-visual-regression.spec.ts');
    expect(repro.paths).toContain('tests/e2e/seo-visual-regression.spec.ts');
  });

  it('il body non cita mai un path .github/workflows/** (il fixer morirebbe a zero token)', () => {
    const body = buildFailureBody({
      repo: 'o/r', runId: '1', workflowName: 'W', jobName: 'j',
      failedStep: { name: 'S' },
      excerpt: 'Uses: o/r/.github/workflows/reusable.yml@refs/heads/main\n##[error]boom',
      repro: { commands: [], paths: ['scripts/x.mjs'] },
      closer: closerFor('close-recovered-failure-issues', { title: 'Workflow Failure: W', workflowName: 'W' }),
    });
    // scripts/ci/check-workflows-scope.mjs Mode 1 termina issue-fix.yml PRIMA di
    // Claude quando il body cita quei path — e i log dei job li contengono davvero.
    expect(body).not.toMatch(/\.github\/workflows\//);
    expect(body).toContain('«workflow reusable.yml»');
    expect(body).toContain('## Suggested action');
    expect(body).toContain('scripts/x.mjs');
  });

  it('un accoppiamento rotto si vede NEL body, non solo nei log del run', () => {
    const body = buildFailureBody({
      repo: 'o/r', runId: '1', workflowName: 'W', jobName: 'j',
      repro: { commands: [], paths: [] },
      closer: closerFor('close-recovered-failure-issues', { title: 'W (x) failed', workflowName: 'W' }),
    });
    // Chi legge la issue deve sapere che nessuno la chiuderà: un warning nei log
    // di un run rosso non lo legge nessuno, il body sì.
    expect(body).toContain('accoppiamento rotto');
    expect(body).toContain('#5437');
  });

  it('senza log e senza diag file il body lo DICE, invece di far credere che il log fosse vuoto', () => {
    const body = buildFailureBody({
      repo: 'o/r', runId: '1', workflowName: 'W', jobName: 'j',
      repro: { commands: [], paths: [] },
      closer: closerFor('close-recovered-failure-issues', { title: 'Workflow Failure: W', workflowName: 'W' }),
    });
    expect(body).toContain('nessun estratto disponibile');
    expect(Object.keys(CLOSERS)).toContain('sibling-resolve-step');
  });
});

/**
 * Review finding on PR #5802: `sitemap-shard-size-monitor.yml`'s resolve step
 * used to gate on the run's DOMINANT `severity` string instead of the
 * report's actual content. `criticals`/`warnings` are independent per-shard
 * arrays (scripts/check-sitemap-shard-size.mjs ~140-145 — a shard lands in
 * exactly one of the two, never both), so a single run can have
 * criticals.length > 0 (severity=='critical') AND warnings.length > 0 at the
 * same time, on DIFFERENT shards. The old condition
 * (`steps.check.outcome == 'success' || steps.severity.outputs.severity ==
 * 'warning'`) evaluates to false for that run, so the whole resolve step was
 * skipped — the WARNING title was then neither refreshed nor resolved, stuck
 * open until a fully clean run that might never come while another shard
 * stays chronically critical.
 *
 * Both tests below read the LIVE workflow text, not a re-implementation of
 * its logic — the second one runs the actual `run:` shell of the resolve
 * step under `bash`. Mutation-checked manually: reverting the step's `if:`
 * and `run:` to the pre-#5802 text turns the first test red (the extracted
 * condition evaluates to `false` for the critical-dominant case) and the
 * second one red too (nothing is written to the call log, since the step
 * never runs) — restoring the fix turns both green again.
 */
describe('sitemap-shard-size-monitor: il resolve step legge il report, non la severity dominante (#5802)', () => {
  const WF_FILE = path.join(WORKFLOWS_DIR, 'sitemap-shard-size-monitor.yml');
  const STEP_NAME = 'Resolve shard-size issues no longer applicable';
  const TITLE_CRITICAL = '[sitemap-shard-size] CRITICAL: shard(s) at or above 45k urls';
  const TITLE_WARNING = '[sitemap-shard-size] WARNING: shard(s) at or above 40k urls';

  function extractIfCondition(src: string, stepName: string): string {
    const escaped = stepName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = src.match(new RegExp(`- name:\\s*${escaped}\\r?\\n\\s*if:\\s*(.+?)\\r?\\n`));
    if (!m) throw new Error(`if: condition not found for step "${stepName}"`);
    return m[1].trim();
  }

  /**
   * Evaluates the step's OWN `if:` text for a given `steps.*` context.
   * Deliberately not a general GitHub Actions expression evaluator: it knows
   * only the two tokens this condition currently uses, and throws if the
   * extracted text contains anything else — so a future edit that swaps in a
   * new step output fails this test loudly instead of silently evaluating
   * something the test never checked (the same failure shape #5437 exists to
   * catch: a guard that looks like coverage but isn't).
   */
  function evalGhIf(condition: string, ctx: { checkOutcome: string; severity: string }): boolean {
    const js = condition
      .split('steps.check.outcome').join(JSON.stringify(ctx.checkOutcome))
      .split('steps.severity.outputs.severity').join(JSON.stringify(ctx.severity));
    if (/steps\.|github\.|inputs\./.test(js)) {
      throw new Error(`evalGhIf: unrecognized token in "${js}" — extend this helper's context first`);
    }
    // GitHub Actions `==`/`!=` on two string literals behave like JS `==`/`!=`.
    return new Function(`"use strict"; return (${js});`)() as boolean;
  }

  it("the step's own `if:` gate runs on a critical-dominant run, not just success/warning", () => {
    const src = fs.readFileSync(WF_FILE, 'utf-8');
    const cond = extractIfCondition(src, STEP_NAME);
    // The bug: pre-#5802 text (`severity == 'warning'`) evaluates this to
    // false — a critical-dominant run skipped the step outright.
    expect(evalGhIf(cond, { checkOutcome: 'failure', severity: 'critical' })).toBe(true);
    // Both pre-existing cases must keep working.
    expect(evalGhIf(cond, { checkOutcome: 'success', severity: '' })).toBe(true);
    expect(evalGhIf(cond, { checkOutcome: 'failure', severity: 'warning' })).toBe(true);
    // A crash with no report at all (fetch error) must still skip it — there
    // is nothing in the report to resolve against.
    expect(evalGhIf(cond, { checkOutcome: 'failure', severity: 'none' })).toBe(false);
  });

  it('resolves the WARNING title from a critical-dominant run whose warning shards recovered', () => {
    const src = fs.readFileSync(WF_FILE, 'utf-8');
    const runBody = findStepRun(src, STEP_NAME)?.run;
    expect(runBody, `run: body not found for step "${STEP_NAME}"`).toBeTruthy();

    // Same run, two different shards: one still critical (severity=='critical'
    // this run), the OTHER — the one that used to trip the WARNING title — has
    // recovered (`warnings` is empty). Real, not synthetic: `criticals` and
    // `warnings` are independent arrays, never derived from one another.
    const report = { criticals: ['still-critical.xml'], warnings: [] as string[] };

    const script = runBody!
      .replace(/\$\{\{\s*github\.repository\s*\}\}/g, 'o/r')
      .replace(/\$\{\{\s*github\.run_id\s*\}\}/g, '999')
      .replace(/\$\{\{\s*github\.workflow\s*\}\}/g, 'sitemap-shard-size-monitor');
    // If this fails, the run: body grew a new `${{ }}` context ref this test
    // does not substitute — extend the replace() list above, don't relax this.
    expect(script).not.toMatch(/\$\{\{/);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-resolve-'));
    try {
      fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'data', 'sitemap-shard-size-report.json'), JSON.stringify(report));
      fs.mkdirSync(path.join(tmp, 'scripts', 'lib'), { recursive: true });
      // Stand-in for scripts/lib/github-issue-creator.mjs: the real one talks
      // to `gh`. This one just records what it was invoked with, so the test
      // proves WHICH titles the extracted shell actually tried to resolve.
      fs.writeFileSync(
        path.join(tmp, 'scripts', 'lib', 'github-issue-creator.mjs'),
        "import { appendFileSync } from 'node:fs';\n"
          + "appendFileSync(process.env.CALL_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\n",
      );
      const callLog = path.join(tmp, 'calls.jsonl');
      fs.writeFileSync(callLog, '');

      execFileSync('bash', ['-c', script], {
        cwd: tmp,
        env: { ...process.env, CALL_LOG: callLog, GH_TOKEN: 'x' },
      });

      const calls = fs
        .readFileSync(callLog, 'utf-8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[]);
      const resolvedTitles = calls
        .filter((a) => a.includes('--resolve'))
        .map((a) => a[a.indexOf('--title') + 1]);

      // The fix: a warning shard that recovered gets its title closed even
      // though a DIFFERENT shard keeps the run critical-dominant.
      expect(resolvedTitles).toContain(TITLE_WARNING);
      // Unchanged: a still-critical shard means the CRITICAL title must stay
      // open — this step must not resolve everything just because it ran.
      expect(resolvedTitles).not.toContain(TITLE_CRITICAL);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
