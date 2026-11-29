/**
 * Un rischio diventa item tracciato SOLO se porta una condizione di
 * accettazione falsificabile (decisione del proprietario, 2026-09-05).
 *
 * Il difetto che questi test sorvegliano: un rischio formulato in prosa
 * («nessun gate impedisce un drift futuro») non cita nulla che un check possa
 * cercare, quindi NESSUNA evidenza potrà mai provarlo affrontato. Coniato come
 * item, entra in coda e non ne esce più — e in un'aggregata fa da gate
 * permanente, tenendo aperta l'intera issue anche quando il lavoro vero è
 * finito. Misurato il 2026-09-05 sul sito: 36 item su 49 nelle aggregate
 * bloccate e 81 su 129 nelle ultime 60 follow-up sono di questa classe; il
 * detector marcava 21 issue `maybe-resolved` e ne chiudeva 2.
 *
 * La riclassificazione NON abbassa la barra di chiusura. Un item non
 * falsificabile non viene chiuso «lo stesso»: viene riconosciuto come mai
 * stato un item valido, quindi non gatea. Gli item validi rimasti devono
 * essere TUTTI token-confermati, uno per uno. E se non resta nessun item
 * valido, l'aggregata NON si chiude — quello sarebbe chiudere su evidenza
 * assente, cioè l'incidente #5849 (aggregata chiusa con due item ancora
 * deferiti, poi riaperta).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  commandReferent,
  hasFalsifiableAcceptance,
  metricAlreadyGreen,
  splitFollowupItems,
  ACCEPTANCE_CONDITION,
} from '../scripts/ci/followup-resolution-match.mjs';
import {
  aggregateCloseGate,
  isCurrentUnclassifiable,
  unclassifiableMarker,
  UNCLASSIFIABLE_LABEL,
} from '../scripts/ci/reconcile-followups.mjs';
import { decideMintGate } from '../scripts/ci/gate-minted-followups.mjs';

const prose = `
- Source: reviewer \`## Adversarial check\`
- Stato dichiarato nella PR: nessuno
- Suggested action: valutare se serve un campo esplicito nel registry, o se l'assunzione resta accettabile.
`;
const withToken = `
- Source: reviewer \`## Adversarial check\`
- Stato dichiarato nella PR: nessuno
- Suggested action: aggiungere in \`services/seoService.ts\` un gate che confronti \`resolveSearchConsoleCompatTarget()\` con la sorgente.
`;
const body = (items: string[]) =>
  items.map((s, i) => `### ${i + 1}. item\n${s}`).join('\n');

const io = (content: string) => ({ fileExists: () => true, readFile: () => content });
const codexAction = readFileSync(fileURLToPath(new URL('../.github/actions/claude-codex-fallback/action.yml', import.meta.url)), 'utf8');
const postMergeFollowup = readFileSync(fileURLToPath(new URL('../.github/workflows/post-merge-followup.yml', import.meta.url)), 'utf8');

describe('routing corpus del bridge Codex', () => {
  it('non espone il PAT al sandbox e istruisce il provider a usare gh --repo', () => {
    expect(codexAction).toContain("if [ \"${CORPUS_ACCOUNT_PAUSED:-false}\" = 'true' ]; then");
    expect(codexAction).toContain("codex_corpus_github_auth=''");
    expect(codexAction).toContain('codex_corpus_github_auth="${CODEX_CORPUS_GH_AUTH:-${GITHUB_PAT_NANAKO:-${GITHUB_PAT:-}}}"');
    expect(codexAction).toContain('unset CODEX_GH_AUTH CODEX_CORPUS_GH_AUTH GITHUB_PAT_NANAKO GITHUB_PAT');
    const start = postMergeFollowup.indexOf('Per Nanako usa SEMPRE');
    const end = postMergeFollowup.indexOf('Parse PR body', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const routing = postMergeFollowup.slice(start, end);
    expect(routing).toContain('gh issue create --repo nanakokyobashi-rgb/frontaliere-articles');
    expect(routing).not.toContain('GH_TOKEN="$GITHUB_PAT"');
  });
});

describe('la condizione di accettazione', () => {
  it('un rischio in prosa non ne ha una', () => {
    expect(hasFalsifiableAcceptance(prose)).toBe(false);
  });

  it('un item che cita un token-codice ce l\'ha', () => {
    expect(hasFalsifiableAcceptance(withToken)).toBe(true);
  });

  it('LA TRAPPOLA: un item senza `Suggested action` non è falsificabile, anche se cita codice', () => {
    // `suggestedActionText()` ricade sull'INTERO testo quando non trova la
    // regione. Per-item quel fallback raccoglierebbe i token da `Original
    // text`, cioè dallo status quo che la issue vuole CAMBIATO — e
    // `detectAlreadyResolved` li troverebbe nel file proprio perché il lavoro
    // NON è fatto, auto-chiudendo un'aggregata ancora pendente.
    const statusQuoOnly = `
- Source: reviewer \`## Adversarial check\`
- Original text: > il chiamante usa ancora \`legacyResolve()\` invece del nuovo path.
`;
    expect(hasFalsifiableAcceptance(statusQuoOnly)).toBe(false);
  });

  it('la trappola non si chiude scartando i token: è la REGIONE che deve esistere', () => {
    // Stesso token, stessa forma — cambia solo che qui è PRESCRITTO invece che
    // citato come status quo. Se il predicato guardasse solo i token, i due
    // casi sarebbero indistinguibili.
    const prescribed = `
- Source: reviewer \`## Adversarial check\`
- Suggested action: sostituire il chiamante con \`legacyResolve()\`.
`;
    expect(hasFalsifiableAcceptance(prescribed)).toBe(true);
  });

  it('è lo STESSO oracolo che poi chiude l\'item', () => {
    // Se aprire e chiudere usassero oracoli diversi, un item potrebbe entrare
    // in coda e non esserne mai estraibile: è il difetto, non un dettaglio.
    expect(ACCEPTANCE_CONDITION.id).toBe('cited-code-token');
    expect(ACCEPTANCE_CONDITION.holds(prose)).toBe(false);
    expect(ACCEPTANCE_CONDITION.holds(withToken)).toBe(true);
  });
});

describe('il gate dell\'aggregata', () => {
  it('GUARDRAIL #5849: nessun item valido → NON chiudere', () => {
    const g = aggregateCloseGate(body([prose, prose]), io('qualsiasi cosa'));
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('no-valid-item');
  });

  it('item valido non confermato → NON chiudere', () => {
    const g = aggregateCloseGate(body([withToken]), io('file che non contiene il token'));
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('valid-item-unconfirmed');
  });

  it('un item valido confermato accanto a prosa pendente → NON chiudere', () => {
    const g = aggregateCloseGate(body([prose, withToken]), io('… resolveSearchConsoleCompatTarget() …'));
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('mixed-prose-pending');
  });

  it('corpo senza struttura a item → veto storico, mai «vuoto quindi chiudi»', () => {
    const g = aggregateCloseGate('prosa libera senza sezioni', io('x'));
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('aggregate-unparsed');
  });
});

describe('cache delle aggregate non classificabili', () => {
  const classifierVersion = 'b'.repeat(64);
  const humanComments = [{
    id: 'human-1',
    body: 'Serve ancora una decisione sullo scope.',
    createdAt: '2026-09-08T08:00:00Z',
  }];
  const issue = {
    number: 7556,
    title: 'follow-up(#7556): 3 items deferred — decisione ancora aperta',
    body: 'prosa libera senza sezioni a item',
    labels: [{ name: 'follow-up' }, { name: UNCLASSIFIABLE_LABEL }],
  };
  const markerComment = (marker = unclassifiableMarker(issue, humanComments, { classifierVersion })) => ({
    id: 'marker-1',
    body: marker,
    createdAt: '2026-09-08T08:01:00Z',
  });

  it('una issue marcata e invariata è saltata dalla passata', () => {
    expect(isCurrentUnclassifiable(issue, [...humanComments, markerComment()], { classifierVersion })).toBe(true);
  });

  it('una modifica alla issue rimette in coda anche se resta non classificabile', () => {
    const changed = { ...issue, body: 'prosa libera senza sezioni a item, aggiornata dal proprietario' };
    expect(isCurrentUnclassifiable(changed, [...humanComments, markerComment()], { classifierVersion })).toBe(false);
  });

  it('una modifica al titolo, a una label o ai commenti umani rimette in coda', () => {
    const comments = [...humanComments, markerComment()];
    expect(isCurrentUnclassifiable({ ...issue, title: 'follow-up(#7556): 4 items deferred — decisione ancora aperta' }, comments, { classifierVersion })).toBe(false);
    expect(isCurrentUnclassifiable({ ...issue, labels: [...issue.labels, { name: 'keep-open' }] }, comments, { classifierVersion })).toBe(false);
    expect(isCurrentUnclassifiable(issue, [...comments, {
      id: 'human-2',
      body: 'Nuovo contesto aggiunto.',
      createdAt: '2026-09-09T08:00:00Z',
    }], { classifierVersion })).toBe(false);
  });

  it('una marcatura riferita a un classificatore precedente rimette in coda', () => {
    const oldClassifierMarker = unclassifiableMarker(issue, humanComments, {
      classifierVersion: 'd'.repeat(64),
    });
    expect(isCurrentUnclassifiable(issue, [...humanComments, markerComment(oldClassifierMarker)], { classifierVersion })).toBe(false);
  });

  it('marker illeggibile, label assente o commenti illeggibili non autorizzano lo skip', () => {
    const malformed = '<!-- reconcile-unclassifiable schema=1 broken -->';
    expect(isCurrentUnclassifiable(issue, [...humanComments, markerComment(malformed)], { classifierVersion })).toBe(false);
    expect(isCurrentUnclassifiable({ ...issue, labels: [{ name: 'follow-up' }] }, [...humanComments, markerComment()], { classifierVersion })).toBe(false);
    expect(isCurrentUnclassifiable(issue, null, { classifierVersion })).toBe(false);
  });
});

describe('pin sul sorgente', () => {
  // I test comportamentali sopra restano verdi anche se il difetto rientra:
  // esercitano `aggregateCloseGate` in isolamento, mentre il difetto vero
  // sarebbe smettere di CHIAMARLO (tornando al veto per titolo) o togliere la
  // regola dal prompt che conia gli item. Vanno pinnati i due punti d'uso.
  const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

  it('reconcile-followups usa il gate per CONTENUTO, non il titolo nudo', () => {
    const src = read('../scripts/ci/reconcile-followups.mjs');
    expect(src).toMatch(/aggGate\s*=\s*isAggregateTitle\([^)]*\)\s*\n?\s*\?\s*aggregateCloseGate\(/);
    expect(src).toContain('const isAggregate = aggGate.blocks;');
    expect(src).not.toMatch(/const isAggregate = isAggregateTitle\(iss\.title\);/);
  });

  it('la marcatura corrente viene verificata prima del detector costoso', () => {
    const src = read('../scripts/ci/reconcile-followups.mjs');
    const skipGuard = src.indexOf('if (comments && isCurrentUnclassifiable(iss, comments))');
    expect(skipGuard).toBeGreaterThanOrEqual(0);
    expect(skipGuard).toBeLessThan(src.indexOf('detectAlreadyResolved(iss.body'));
    expect(src).toContain('cache-skipped');
  });

  it('il prompt che conia gli item porta la regola', () => {
    const wf = read('../.github/workflows/post-merge-followup.yml');
    expect(wf).toContain('no-acceptance-condition');
    expect(wf).toMatch(/condizione di accettazione falsificabile/i);
  });

  it('il contratto non richiede piu\' Funnel impact e documenta la scheda verificabile', () => {
    const doc = read('../FOLLOWUP.md');
    const wf = read('../.github/workflows/post-merge-followup.yml');
    expect(doc).not.toMatch(/^- Funnel impact:/m);
    expect(doc).not.toContain('Crea un follow-up SOLO quando l\'item è **funnel-critico**');
    expect(doc).toContain('METRICA: prima=<n> atteso=<n> | COMANDO:');
    expect(wf).not.toContain('Funnel impact');
    expect(wf).not.toMatch(/Filtro scopo.*funnel-critico.*E.*azionabile/);
  });
});

/**
 * La seconda strada verso la stessa prova: la scheda con un `COMANDO`
 * (decisione del proprietario, D3 del 2026-09-07).
 *
 * Il difetto che questi test sorvegliano è di forma, non di comportamento
 * visibile: `hasFalsifiableAcceptance()` è l'UNICO simbolo che il gate in
 * apertura (`gate-minted-followups.mjs`) e il predicato in chiusura
 * (`aggregateCloseGate()`) condividono. Finché il ramo nuovo vive lì dentro, i
 * due lati si allargano insieme per costruzione; se un giorno qualcuno lo
 * duplicasse in uno dei due, tornerebbe la classe di #7587 — apertura più
 * permissiva della chiusura, cioè la coda immortale. L'ultimo test di questo
 * blocco è quel guardiano, e va letto come tale.
 */
describe('condizione di accettazione — la scheda con COMANDO (D1/D2/D3)', () => {
  const scheda = (comando: string, metrica = 'prima=12 atteso=0') => `
- Source: reviewer \`## Adversarial check\`
- Stato dichiarato nella PR: nessuno
- METRICA: ${metrica} | COMANDO: ${comando}
- OSSERVATORE: il test che la fix dovra' scrivere
`;

  it('un COMANDO che nomina un referente ammette l\'item anche senza `Suggested action`', () => {
    const item = scheda('npx vitest run tests/canton-pin-crawler-authority.test.ts');
    expect(item).not.toMatch(/suggested action/i);
    expect(hasFalsifiableAcceptance(item)).toBe(true);
  });

  it('la forma con i marker in grassetto del monitor conta come quella del template', () => {
    // `scripts/audit-canton-url-drift.mjs` emette `**3-METRICA.** … | **COMANDO**: `…``:
    // stesso campo, decorazione diversa. Due parser sarebbero due verità.
    const item = `
- Source: monitor
**3-METRICA.** prima=12.34% atteso=<6.17% | **COMANDO**: \`node scripts/audit-canton-url-drift.mjs\`
`;
    expect(hasFalsifiableAcceptance(item)).toBe(true);
  });

  it('D2: il referente NON deve esistere ancora — lo crea la PR di fix', () => {
    const item = scheda('npx vitest run tests/questo-file-non-esiste-ancora.test.ts');
    expect(hasFalsifiableAcceptance(item)).toBe(true);
  });

  it('D2: un referente directory o file senza estensione è risolvibile', () => {
    expect(commandReferent('find data/all-known-job-slugs/')).toBe('data/all-known-job-slugs/');
    expect(commandReferent('node scripts/ci/followup-check')).toBe('scripts/ci/followup-check');
    expect(hasFalsifiableAcceptance(scheda('find data/all-known-job-slugs/'))).toBe(true);
  });

  it('D2: metrica gia\' al bersaglio (`prima=N atteso=N`) → RIFIUTATA, e\' irrobustimento travestito', () => {
    const item = scheda('npx vitest run tests/foo.test.ts', 'prima=0 atteso=0');
    expect(hasFalsifiableAcceptance(item)).toBe(false);
  });

  it('D2: `metricAlreadyGreen` resta confinata all\'item, non alla prima scheda aggregata', () => {
    const aggregata = body([
      scheda('node scripts/ci/first-check', 'prima=0 atteso=0'),
      scheda('node scripts/ci/second-check', 'prima=12 atteso=0'),
    ]);
    const items = splitFollowupItems(aggregata);

    expect(items).toHaveLength(2);
    expect(items.map(metricAlreadyGreen)).toEqual([true, false]);

    const gate = decideMintGate({ body: aggregata, createdAt: new Date().toISOString() });
    expect(gate.action).toBe('demote');
    expect(gate.valid).toHaveLength(1);
    expect(gate.demoted).toHaveLength(1);
    expect(gate.valid[0]).toContain('second-check');
    expect(gate.demoted[0]).toContain('first-check');
  });

  it('una SOGLIA (`atteso=<N`) non e\' un bersaglio raggiunto e resta ammessa', () => {
    const item = scheda('node scripts/audit-canton-url-drift.mjs', 'prima=6.17% atteso=<6.17%');
    expect(hasFalsifiableAcceptance(item)).toBe(true);
  });

  it('un COMANDO che non nomina nessun referente non e\' risolvibile', () => {
    // `npm test` non dice su cosa si legge il verdetto: nessun file, nessuno
    // script, nessun test. Stessa regola della `/` di `citedFiles()`.
    expect(hasFalsifiableAcceptance(scheda('npm test'))).toBe(false);
    expect(hasFalsifiableAcceptance(scheda('gh run list --branch main'))).toBe(false);
    expect(hasFalsifiableAcceptance(scheda('npm run audit:canton'))).toBe(false);
  });

  it('senza la riga COMANDO la scheda non ammette niente', () => {
    const senzaComando = `
- Source: reviewer
- METRICA: prima=12 atteso=0
- OSSERVATORE: il monitor settimanale
`;
    expect(hasFalsifiableAcceptance(senzaComando)).toBe(false);
  });

  it('una scheda citata solo dentro `Original text` viene RIFIUTATA', () => {
    const item = `
- Source: reviewer
- Original text:
  > - METRICA: prima=12 atteso=0 | **COMANDO**: \`node scripts/ci/other-gate.mjs\`
- Funnel impact: correttezza
- Rationale: il testo citato non è l'azione di questo item
- Suggested action: verificare il problema concreto senza una scheda propria
`;
    expect(hasFalsifiableAcceptance(item)).toBe(false);
  });

  it('una scheda propria resta AMMESSA anche se `Original text` cita una metrica già verde', () => {
    const item = `
- Source: reviewer
- Original text:
  > - METRICA: prima=5 atteso=5 | COMANDO: node scripts/ci/other-gate.mjs
- Funnel impact: correttezza
- Rationale: il testo citato non è l'azione di questo item
- Suggested action: aggiungere la verifica necessaria senza token distintivo
- METRICA: prima=12 atteso=0 | COMANDO: npx vitest run tests/own-gate.test.ts
`;
    expect(hasFalsifiableAcceptance(item)).toBe(true);
  });

  it('una riga METRICA dopo `Suggested action` non diventa un token di auto-chiusura', () => {
    const item = `
- Source: monitor
- Suggested action: verificare l'invariante senza token distintivo
- METRICA: prima=12 atteso=0 | **COMANDO**: \`node scripts/ci/other-gate.mjs\`
`;
    const g = aggregateCloseGate(body([item]), io('node scripts/ci/other-gate.mjs'));
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('valid-item-unconfirmed');
  });

  it('una riga METRICA decorata dopo `Suggested action` non diventa un token di auto-chiusura', () => {
    const item = `
- Source: monitor
- Suggested action: verificare l'invariante senza token distintivo
**3-METRICA.** prima=12.34% atteso=<6.17% | **COMANDO**: \`node scripts/ci/other-gate.mjs\`
`;
    const g = aggregateCloseGate(body([item]), io('node scripts/ci/other-gate.mjs'));
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('valid-item-unconfirmed');
  });

  it('un campo che somiglia a una riga di item dentro `Original text` non riapre la scansione', () => {
    const item = `
- Source: reviewer
- Original text:
- services/router.ts:L42: 🔴 il reviewer cita anche il comando del gate
  **COMANDO**: \`node scripts/ci/foreign-gate.mjs\`
- Funnel impact: correttezza
- Rationale: il testo citato non è l'azione di questo item
- Suggested action: verificare il problema concreto senza una scheda propria
`;
    expect(hasFalsifiableAcceptance(item)).toBe(false);
  });

  it('un item ammesso solo via COMANDO non porta token al detector, nemmeno se il comando è backticked', () => {
    const item = `
- Source: monitor \`scripts/ci/other-gate.mjs\`
- METRICA: prima=12 atteso=0 | **COMANDO**: \`node scripts/ci/other-gate.mjs\`
`;
    const g = aggregateCloseGate(body([item]), {
      fileExists: (path) => path === 'scripts/ci/other-gate.mjs',
      readFile: () => 'node scripts/ci/other-gate.mjs',
    });
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('valid-item-unconfirmed');
  });

  it('la disgiunzione NON allarga la chiusura: un item-COMANDO non si auto-chiude', () => {
    // Non porta token prescritti, quindi `detectAlreadyResolved()` resta false
    // qualunque cosa contenga il file citato. E' la D2 letta al contrario:
    // l'item si chiude quando il referente esiste ed e' verde, e quella prova
    // arriva da una PR, non da questo reconciler.
    const item = scheda('npx vitest run tests/foo.test.ts');
    const g = aggregateCloseGate(body([prose, item]), io('qualunque contenuto, anche il comando verbatim: npx vitest run tests/foo.test.ts'));
    expect(g.blocks).toBe(true);
    expect(g.reason).toBe('mixed-prose-pending');
  });

  it('D3: apertura e chiusura si muovono INSIEME sullo stesso item', () => {
    // Il guardiano di #7587. Un\'aggregata il cui unico item valido e\' un
    // item-COMANDO non deve risultare `no-valid-item` da nessuno dei due lati:
    // se un lato lo vedesse valido e l\'altro no, quell\'item entrerebbe in coda
    // senza poterne uscire. I due lati leggono lo stesso simbolo — questo test
    // fallisce nel momento in cui smettono.
    const item = scheda('npx vitest run tests/foo.test.ts');
    const aggregata = body([prose, item]);

    const apertura = decideMintGate({ body: aggregata, createdAt: new Date().toISOString() });
    expect(apertura.reason).not.toBe('no-valid-item');
    expect(apertura.valid).toHaveLength(1);

    const chiusura = aggregateCloseGate(aggregata, io('niente'));
    expect(chiusura.reason).not.toBe('no-valid-item');
  });
});
