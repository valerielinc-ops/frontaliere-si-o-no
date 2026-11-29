/**
 * refresh-bfs-stats.yml — il segnale editoriale non parte se l'articolo esiste gia' (#5846).
 *
 * Difetto di rilevamento differito da #5817: lo step «Raise editorial signal for
 * the new quarter» aveva come UNICA condizione `new_quarter != ''` e non
 * verificava mai l'esistenza dell'articolo. Poiche' chiama
 * `github-issue-creator.mjs --reopen-within-hours 720`, un run creato DOPO la
 * chiusura manuale RIAPRE la issue: e' successo il 2026-08-12 alle 20:02:04Z
 * mentre l'articolo del trimestre era live dalle 20:21:13Z. Nessun guard sulla
 * staleness l'avrebbe trattenuto — quel run era legittimamente piu' recente
 * della chiusura. La condizione che mancava riguarda l'ARTICOLO, non il tempo.
 *
 * Il test e' STRUTTURALE su due assi che si sorreggono a vicenda, perche' uno
 * solo non basta:
 *   - il cablaggio (lo step del segnale e' gated sull'output della sonda);
 *   - la direzione del fallimento della sonda (fail OPEN).
 * Una sonda cablata che fallisse chiusa spegnerebbe l'annuncio di un trimestre
 * al primo blip di rete, cioe' esattamente il danno che il segnale esiste per
 * evitare — e lo farebbe in silenzio, con la CI verde.
 *
 * Si legge il workflow con il parser YAML (`parse`) e non con una finestra di
 * byte: gli step vanno cercati per `id`/`name`, cosi' un commento aggiunto o
 * una riga spostata non tingono di rosso una guardia che invece regge.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import {
  articleIdFromLedgerEntry,
  articleIdFromPublishedIndex,
  isCompletePublishedIndex,
} from '../scripts/ci/bfs-announcement-article-exists.mjs';

const WORKFLOW = new URL('../.github/workflows/refresh-bfs-stats.yml', import.meta.url);
const PROBE = new URL('../scripts/ci/bfs-announcement-article-exists.mjs', import.meta.url);
const REFRESH_SCRIPT = new URL('../scripts/refresh-bfs-stats.mjs', import.meta.url);

type Step = { name?: string; id?: string; if?: string; env?: Record<string, string>; run?: string };

let steps: Step[];
let probeStep: Step;
let dispatchStep: Step;
let signalStep: Step;
let probeSource: string;
let refreshSource: string;

beforeAll(() => {
  steps = parse(readFileSync(WORKFLOW, 'utf8')).jobs.refresh.steps as Step[];
  probeStep = steps.find((s) => s.id === 'article_probe')!;
  dispatchStep = steps.find((s) => s.id === 'dispatch')!;
  signalStep = steps.find((s) => s.name?.startsWith('Raise editorial signal for the new quarter'))!;
  probeSource = readFileSync(PROBE, 'utf8');
  refreshSource = readFileSync(REFRESH_SCRIPT, 'utf8');
});

describe('la sonda di esistenza dell articolo e cablata', () => {
  it('esiste uno step `article_probe` che esegue lo script della sonda', () => {
    expect(probeStep).toBeDefined();
    expect(probeStep.run).toContain('scripts/ci/bfs-announcement-article-exists.mjs');
  });

  it('la sonda riceve il trimestre da `steps.refresh`, non da una costante', () => {
    expect(probeStep.env?.NEW_QUARTER).toContain('steps.refresh.outputs.new_quarter');
  });

  it('lo step del segnale editoriale esiste ed e condizionato sull esito della sonda', () => {
    expect(signalStep).toBeDefined();
    // Le due meta' della condizione, entrambe necessarie: senza la prima il
    // segnale partirebbe a ogni run (2/giorno), senza la seconda tornerebbe il
    // difetto #5846 tale e quale.
    expect(signalStep.if).toContain("steps.refresh.outputs.new_quarter != ''");
    expect(signalStep.if).toContain("steps.article_probe.outputs.exists != 'true'");
  });

  it('la sonda gira PRIMA del dispatch e del segnale editoriale', () => {
    // Un `if` che legge l'output di uno step successivo e' sempre falso in
    // silenzio: la guardia sembrerebbe cablata e il dispatch partirebbe prima
    // della prova canonica.
    const probeIdx = steps.findIndex((s) => s.id === 'article_probe');
    const dispatchIdx = steps.findIndex((s) => s === dispatchStep);
    const signalIdx = steps.findIndex((s) => s === signalStep);
    expect(probeIdx).toBeGreaterThanOrEqual(0);
    expect(probeIdx).toBeLessThan(dispatchIdx);
    expect(probeIdx).toBeLessThan(signalIdx);
    expect(dispatchStep.if).toContain("steps.refresh.outputs.new_quarter != ''");
    expect(dispatchStep.if).toContain("steps.article_probe.outputs.exists != 'true'");
  });

  it('il report considera fallito solo un dispatch realmente tentato', () => {
    const reportStep = steps.find((s) => s.name === 'Report a failed corpus dispatch (never silent)')!;
    // The corpus pause adds exactly one leading clause; the original condition
    // must be unchanged once that clause is removed.
    expect(reportStep.if).toContain("steps.corpus_pause.outputs.paused != 'true' && ");
    expect(reportStep.if!.replace("steps.corpus_pause.outputs.paused != 'true' && ", '')).toBe(
      "steps.refresh.outputs.new_quarter != '' && steps.dispatch.outcome == 'failure'",
    );
  });

  it('il refresh non legge il ledger locale: l idempotenza appartiene alla sonda canonica', () => {
    expect(refreshSource).not.toContain('articleAlreadyPublished');
    expect(refreshSource).not.toContain('data/article-source-urls.json');
    expect(refreshSource).toContain("emitOutput('new_quarter', latestQuarter)");
  });

  it('la soppressione e visibile nel job summary, mai silenziosa', () => {
    // The recovery resolver intentionally shares this condition; select the
    // summary-writing step by its semantic name instead of the guard alone.
    const note = steps.find((s) => (
      s.name === 'Note the suppressed editorial signal (article already exists)'
      && s.if?.includes("steps.article_probe.outputs.exists == 'true'")
    ));
    expect(note).toBeDefined();
    expect(note!.if).toContain("steps.article_probe.outputs.exists == 'true'");
    expect(note!.run).toContain('GITHUB_STEP_SUMMARY');
  });
});

describe('la sonda fallisce APERTA, mai chiusa', () => {
  it('ogni percorso di errore porta a `exists=false`', () => {
    // `setOutput(true, …)` deve comparire una volta sola, sul ramo che ha
    // davvero trovato l'articolo nel ledger. Qualunque altra occorrenza
    // significherebbe un percorso che sopprime il segnale senza la prova.
    const trueCalls = probeSource.match(/setOutput\(\s*true\b/g) || [];
    expect(trueCalls.length).toBe(1);
    // Il catch esiste e riporta false.
    expect(probeSource).toMatch(/catch\s*\([\s\S]{0,400}?setOutput\(false\)/);
  });

  it('legge il ledger del CORPUS, non la copia di questo repo', () => {
    expect(probeSource).toContain('nanakokyobashi-rgb/frontaliere-articles');
    expect(probeSource).toContain('data/article-source-urls.json');
  });

  it('usa il manifest e l indice API pubblicato come prova dopo l evizione FIFO', () => {
    expect(probeSource).toContain("import { ARTICLES_API_BASE } from '../lib/articles-api-base.mjs'");
    expect(probeSource).toContain('${ARTICLES_API}/manifest.json');
    expect(probeSource).toContain('data/blog-index-frontaliere-it-full.json');
    expect(probeSource).toContain('manifest?.counts?.articles');
    expect(probeSource).toContain('pathToFileURL(realpathSync(process.argv[1])).href');
  });

  it('chiede il media type raw alla contents API', () => {
    // Senza `Accept: application/vnd.github.raw` la contents API restituisce
    // `encoding: none` con corpo VUOTO sopra 1 MB. Un corpo vuoto si leggerebbe
    // come «chiave assente», cioe' un falso negativo nella direzione che
    // sopprime il segnale — il fallimento silenzioso peggiore di tutti.
    expect(probeSource).toContain('application/vnd.github.raw');
  });

  it('la chiave cercata e la stessa che il dispatch manda, normalizzata', () => {
    // `recordSourceUrl` (scripts/create-article.mjs) salva la source URL passata
    // da `normalizeNewsUrl`, che minuscola: il ledger del corpus contiene
    // `stats-bfs://2026-q2`, non `stats-bfs://2026-Q2`. Cercare la forma non
    // normalizzata non troverebbe MAI nulla e la guardia sarebbe morta.
    const dispatchStep = steps.find((s) => s.id === 'dispatch')!;
    expect(dispatchStep.run).toContain('stats-bfs://${NEW_QUARTER}');
    expect(probeSource).toContain('`stats-bfs://${q}`.toLowerCase()');
  });
});

describe('articleIdFromLedgerEntry legge entrambe le forme del ledger (#5341 recurrence)', () => {
  // Il corpus ha iniziato a scrivere `{ articleId, ts, keyForm }` per le chiavi
  // piu' recenti (osservato 2026-08-19 su `stats-bfs://2026-q2` stessa), mentre
  // le chiavi piu' vecchie restano stringa nuda. Un probe che accettasse solo la
  // stringa avrebbe letto la nuova forma come "chiave assente" — il falso
  // negativo che ha fatto riaprire #5341 dopo che l'articolo era gia' live.
  it('forma legacy: valore stringa nuda', () => {
    expect(articleIdFromLedgerEntry('frontaliere-ticino-statistica-2026-q1')).toBe(
      'frontaliere-ticino-statistica-2026-q1',
    );
  });

  it('forma nuova: oggetto { articleId, ts, keyForm }', () => {
    expect(
      articleIdFromLedgerEntry({
        articleId: 'frontalieri-ticino-crescita-q2-2026',
        ts: '2026-08-19T20:24:11.490Z',
        keyForm: 2,
      }),
    ).toBe('frontalieri-ticino-crescita-q2-2026');
  });

  it('chiave assente resta assente', () => {
    expect(articleIdFromLedgerEntry(undefined)).toBeUndefined();
  });

  it('oggetto senza articleId stringa non produce un falso positivo', () => {
    expect(articleIdFromLedgerEntry({ ts: '2026-08-19T20:24:11.490Z' })).toBeUndefined();
    expect(articleIdFromLedgerEntry({ articleId: 42 })).toBeUndefined();
  });
});

describe('la prova API distingue un annuncio BFS pubblicato da una semplice menzione', () => {
  const completeIndex = (articles: Array<Record<string, unknown>>) => ({
    section: 'frontaliere',
    locale: 'it',
    count: articles.length,
    total: articles.length,
    articles,
  });

  it('accetta il trimestre esplicito con BFS e frontalieri nello stesso excerpt', () => {
    const index = completeIndex([{
      id: 'frontaliere-ticino-statistica-2026-q2',
      title: 'Aumento frontalieri: +0,64%',
      excerpt: "L'Ufficio Federale di Statistica (BFS) rileva un aumento dei frontalieri Ticino nel trimestre 2026-Q2.",
    }]);
    expect(articleIdFromPublishedIndex(index, '2026-Q2', 1)).toBe('frontaliere-ticino-statistica-2026-q2');
  });

  it('accetta la forma editoriale italiana "terzo trimestre" solo nell anno pubblicato', () => {
    const index = completeIndex([{
      id: 'frontalieri-svizzera-calo-ticino',
      date: '2026-11-10T13:55:04.383Z',
      title: 'Frontalieri: aumento in Svizzera, calo annuo in Ticino',
      excerpt: 'Nel terzo trimestre, la statistica dei frontalieri evidenzia un contrasto tra Svizzera e Ticino.',
    }]);
    expect(articleIdFromPublishedIndex(index, '2026-Q3', 1)).toBe('frontalieri-svizzera-calo-ticino');
  });

  it('non usa la forma italiana senza anno pubblicato concordante o senza il perimetro BFS', () => {
    const index = completeIndex([
      {
        id: 'old-article',
        date: '2025-11-10T13:55:04.383Z',
        title: 'Frontalieri in Ticino',
        excerpt: 'Nel terzo trimestre, la statistica dei frontalieri resta stabile.',
      },
      {
        id: 'generic-article',
        date: '2026-11-10T13:55:04.383Z',
        title: 'Frontalieri in Italia',
        excerpt: 'Nel terzo trimestre, la statistica dei frontalieri resta stabile.',
      },
    ]);
    expect(articleIdFromPublishedIndex(index, '2026-Q3', 2)).toBeUndefined();
  });

  it('accetta il candidato esatto del ledger solo se l articolo e nell indice pubblicato', () => {
    const index = completeIndex([{ id: 'bfs-q2-article', title: 'Titolo', excerpt: 'Testo' }]);
    expect(articleIdFromPublishedIndex(index, '2026-Q2', 1, 'bfs-q2-article')).toBe('bfs-q2-article');
    expect(articleIdFromPublishedIndex(index, '2026-Q2', 1, 'not-published')).toBeUndefined();
  });

  it('non scambia un altra quarter o una menzione BFS generica per l annuncio', () => {
    const index = completeIndex([
      { id: 'wrong-quarter', title: 'BFS frontalieri 2026-Q1', excerpt: 'Dati frontalieri BFS.' },
      { id: 'no-bfs', title: 'Frontalieri 2026-Q2', excerpt: 'Statistiche del trimestre.' },
      { id: 'no-frontier', title: 'BFS 2026-Q2', excerpt: 'Ufficio Federale di Statistica.' },
    ]);
    expect(articleIdFromPublishedIndex(index, '2026-Q2', 3)).toBeUndefined();
  });

  it('non sopprime il segnale se manifest e indice non provano una copertura completa', () => {
    const index = completeIndex([{
      id: 'frontaliere-ticino-statistica-2026-q2',
      title: 'Aumento frontalieri',
      excerpt: 'BFS frontalieri nel trimestre 2026-Q2.',
    }]);
    expect(isCompletePublishedIndex(index, 2)).toBe(false);
    expect(articleIdFromPublishedIndex(index, '2026-Q2', 2)).toBeUndefined();
    expect(articleIdFromPublishedIndex(index, '2026-Q5', 1)).toBeUndefined();
  });
});
