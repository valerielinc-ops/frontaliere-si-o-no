/**
 * La catena automatica del ciclo Information Gain (issue #5002).
 *
 * Lo scan live non è testabile end-to-end senza rete, ma la parte che decide
 * **cosa fa il ciclo** è pura, ed è quella che sbaglia in silenzio: ogni
 * bucket è un loop diverso, e scambiarne due non rompe niente di visibile.
 * Il caso peggiore è una coorte dell'inventario risalita che venisse
 * classificata come «opportunità» invece che come «ratchet»: la sua riga
 * resterebbe nell'inventario per sempre e il gate non si stringerebbe più,
 * senza che nulla diventi rosso.
 *
 * Il resto del file pinna le due proprietà per cui la catena è una catena e
 * non un generatore di rumore: i titoli sono stabili (altrimenti il dedup a 60
 * caratteri di `github-issue-creator` apre una issue nuova a ogni run) e la
 * misura sta nel corpo (altrimenti il ciclo lavora su numeri scaduti).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  FULL_FAMILY_MAX_URLS,
  classifyCohorts,
  EXPLAINED_TARGET_GAPS,
  selectFamilyUrls,
} from '@/scripts/ci/information-gain-live-scan.mjs';
import { INFORMATION_GAIN_GATE } from '@/scripts/audit-information-gain.mjs';

const REPO_ROOT = path.resolve(__dirname, '..');

const cohort = (label: string, medianIgs: number, pages = 20) => ({
  label,
  medianIgs,
  pages,
  gated: true,
  zeroGainPages: medianIgs === 0 ? pages : 0,
  worst: [],
});

const OPTS = { floor: 5, tolerance: 1.5, target: 40, inventory: new Map<string, number>() };
const titleCollisionFixture = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'tests/fixtures/information-gain-title-collision.json'), 'utf-8'),
);

describe('selectFamilyUrls — population metrics stay population metrics when bounded', () => {
  const urls = (count: number) => Array.from({ length: count }, (_, i) => `/page-${i + 1}/`);

  it('measures a small sitemap in full instead of deriving a verdict from a slice', () => {
    const family = urls(FULL_FAMILY_MAX_URLS);
    expect(selectFamilyUrls(family, 12)).toEqual(family);
  });

  it('keeps large families bounded and evenly spaced', () => {
    const family = urls(FULL_FAMILY_MAX_URLS + 1);
    const selected = selectFamilyUrls(family, 4);

    expect(selected).toEqual(['/page-1/', '/page-11/', '/page-21/', '/page-31/']);
  });

  it('honours a larger explicit per-family request as complete coverage', () => {
    const family = urls(FULL_FAMILY_MAX_URLS + 1);
    expect(selectFamilyUrls(family, family.length)).toEqual(family);
  });
});

describe('classifyCohorts — i tre bucket sono tre loop diversi', () => {
  it('una coorte fuori inventario sotto il floor è una regressione', () => {
    const { regressions, ratchets, opportunities } = classifyCohorts([cohort('it:/a/', 0)], OPTS);
    expect(regressions.map((r) => r.label)).toEqual(['it:/a/']);
    expect(regressions[0].reason).toBe('below-floor');
    expect(ratchets).toEqual([]);
    expect(opportunities).toEqual([]);
  });

  it('una coorte dell’inventario risalita sopra il floor è un ratchet, non un’opportunità', () => {
    // Se finisse fra le opportunità, la sua riga resterebbe nell'inventario per
    // sempre: il gate continuerebbe a proteggerla da un peggioramento senza mai
    // chiederle di stare sopra il floor come a tutte le altre.
    const { ratchets, opportunities, regressions } = classifyCohorts([cohort('it:/b/', 9)], {
      ...OPTS,
      inventory: new Map([['it:/b/', 0]]),
    });
    expect(ratchets.map((r) => r.label)).toEqual(['it:/b/']);
    expect(ratchets[0].recorded).toBe(0);
    expect(opportunities).toEqual([]);
    expect(regressions).toEqual([]);
  });

  it('un’etichetta più stretta della chiave d’inventario risolve lo stesso (issue #7384)', () => {
    // Il live-scan campiona 12 URL per sitemap, quindi le sue etichette sono
    // più lunghe del tronco di famiglia ancora più spesso di quelle del gate
    // su dist: senza relazione di prefisso ogni run la vedrebbe fuori
    // inventario e la classificherebbe `below-floor`.
    const { ratchets, regressions, opportunities } = classifyCohorts(
      [cohort('it:/stipendio-medio-svizzera-informatico-', 9)],
      { ...OPTS, inventory: new Map([['it:/stipendio-medio-svizzera-', 0]]) },
    );
    // Il punto di #7384: la coorte NON è `below-floor`, perché la riga
    // d'inventario che la copre è stata trovata.
    expect(regressions).toEqual([]);
    expect(opportunities).toEqual([]);
    // Ma nemmeno un ratchet: 12 pagine di UNA sotto-famiglia sopra il floor
    // non sono la prova che la famiglia intera sia risalita, e il ratchet
    // detta di togliere la riga della famiglia INTERA. Toltala, il bucket
    // successivo che pesca le sotto-famiglie ancora a 0 % ricadrebbe
    // `below-floor`: il lampeggio tornerebbe dalla porta di servizio.
    expect(ratchets).toEqual([]);
  });

  it('la risoluzione per prefisso stringe il ratchet ma non lo allenta (issue #7384)', () => {
    // L'asimmetria è la proprietà, non un dettaglio: verso il basso un
    // campione basta come prova, verso l'alto no.
    const inventory = new Map([['it:/stipendio-medio-svizzera-', 6]]);
    const narrow = 'it:/stipendio-medio-svizzera-informatico-';

    // Verso il basso: la sotto-famiglia sotto la baseline È una regressione,
    // e nomina la riga d'inventario contro cui è stata misurata.
    const down = classifyCohorts([cohort(narrow, 2)], { ...OPTS, inventory });
    expect(down.regressions.map((r) => r.label)).toEqual([narrow]);
    expect(down.regressions[0].reason).toBe('regressed-vs-inventory');
    expect(down.regressions[0].inventoryKey).toBe('it:/stipendio-medio-svizzera-');

    // Verso l'alto: solo un'etichetta UGUALE alla chiave — una misura che
    // copre la famiglia per intero — vale come recupero.
    const up = classifyCohorts([cohort('it:/stipendio-medio-svizzera-', 9)], { ...OPTS, inventory });
    expect(up.ratchets.map((r) => r.label)).toEqual(['it:/stipendio-medio-svizzera-']);
    expect(up.ratchets[0].inventoryKey).toBe('it:/stipendio-medio-svizzera-');
  });

  it('una coorte dell’inventario che peggiora oltre la tolleranza è una regressione', () => {
    const { regressions } = classifyCohorts([cohort('it:/c/', 2.4)], {
      ...OPTS,
      inventory: new Map([['it:/c/', 4.2]]),
    });
    expect(regressions[0].reason).toBe('regressed-vs-inventory');
    expect(regressions[0].recorded).toBe(4.2);
  });

  it('dentro la tolleranza non è né regressione né ratchet: resta ferma', () => {
    // 4,2 → 3,5 è meno di 1,5 punti di calo e resta sotto il floor: niente da
    // segnalare e niente da togliere. Senza questo ramo il ciclo aprirebbe e
    // chiuderebbe la stessa issue a giorni alterni sul rumore del campione.
    const { regressions, ratchets, opportunities } = classifyCohorts([cohort('it:/d/', 3.5)], {
      ...OPTS,
      inventory: new Map([['it:/d/', 4.2]]),
    });
    expect(regressions).toEqual([]);
    expect(ratchets).toEqual([]);
    expect(opportunities).toEqual([]);
  });

  it('sopra il floor ma sotto il target è un’opportunità, e la peggiore viene prima', () => {
    const { opportunities } = classifyCohorts(
      [cohort('it:/alta/', 30), cohort('it:/bassa/', 6), cohort('it:/media/', 15)],
      OPTS,
    );
    expect(opportunities.map((o) => o.label)).toEqual(['it:/bassa/', 'it:/media/', 'it:/alta/']);
  });

  it('un limite spiegato lascia il posto alla famiglia successiva, ma torna in coda se peggiora', () => {
    const explainedGaps = new Map([['it:/spiegata/p-', { medianIgs: 11, issue: 1, missing: 'un dato' }]]);
    const scan = (median: number) =>
      classifyCohorts([cohort('it:/spiegata/p-~2dbb39', median), cohort('it:/altra/', 20)], { ...OPTS, explainedGaps });
    const steady = scan(11 - OPTS.tolerance);
    expect(steady.opportunities.map((o) => o.label)).toEqual(['it:/altra/']);
    expect(steady.explained).toMatchObject([{ label: 'it:/spiegata/p-~2dbb39', issue: 1, medianIgs: 11 - OPTS.tolerance }]);
    expect(scan(11 - OPTS.tolerance - 0.1).opportunities.map((o) => o.label)).toEqual(['it:/spiegata/p-~2dbb39', 'it:/altra/']);
    // Sotto il floor resta una regressione: la spiegazione non copre un guasto.
    expect(scan(OPTS.floor - 1).regressions.map((r) => r.label)).toEqual(['it:/spiegata/p-~2dbb39']);
    // La chiave vale solo per la famiglia, non per le sotto-famiglie con altri scenari.
    expect(
      classifyCohorts([cohort('it:/spiegata/p-100000-~2dbb39', 11)], { ...OPTS, explainedGaps }).opportunities,
    ).toHaveLength(1);
  });

  it('ogni limite spiegato dice la issue e il dato che manca', () => {
    for (const [stem, gap] of EXPLAINED_TARGET_GAPS) {
      expect(stem).not.toContain('~');
      expect(gap.issue).toBeGreaterThan(0);
      expect(gap.missing.length).toBeGreaterThan(20);
      expect(gap.medianIgs).toBeGreaterThan(INFORMATION_GAIN_GATE.MEDIAN_IGS_FLOOR_PCT);
    }
  });

  it('una coorte che ha raggiunto il target non produce niente', () => {
    const { regressions, ratchets, opportunities } = classifyCohorts([cohort('it:/ok/', 52)], OPTS);
    expect([regressions, ratchets, opportunities].every((b) => b.length === 0)).toBe(true);
  });

  it('legge floor e tolleranza dal gate, non da costanti proprie', () => {
    // Due soglie in due file divergono: quella che il ciclo usa per aprire una
    // issue deve essere la stessa che il gate usa per bloccare.
    const src = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts/ci/information-gain-live-scan.mjs'),
      'utf-8',
    );
    expect(src).toContain('INFORMATION_GAIN_GATE');
    expect(src).toMatch(/floor:\s*MEDIAN_IGS_FLOOR_PCT/);
    expect(src).toMatch(/tolerance:\s*REGRESSION_TOLERANCE_PCT/);
    expect(INFORMATION_GAIN_GATE.MEDIAN_IGS_FLOOR_PCT).toBeGreaterThan(0);
  });
});

describe('i titoli delle issue sono stabili e la misura sta nel corpo', () => {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, 'scripts/ci/information-gain-loop-issues.mjs'),
    'utf-8',
  );

  it('nessun titolo interpola una misura', () => {
    // `createGithubIssue` dedupa sui primi 60 caratteri: una percentuale nel
    // titolo cambia a ogni run e ogni run aprirebbe una issue nuova.
    const titlesBlock = src.slice(src.indexOf('const titles = {'), src.indexOf('const worstList'));
    expect(titlesBlock).not.toMatch(/medianIgs|pct\(|recorded/);
    expect(titlesBlock).toMatch(/\$\{label\}/);
  });

  it('l’etichetta della coorte è il PRIMO token di ogni titolo', () => {
    // Il discriminante deve stare dentro il prefisso di dedup, altrimenti due
    // famiglie diverse si deduplicano l'una nell'altra.
    const titlesBlock = src.slice(src.indexOf('const titles = {'), src.indexOf('const worstList'));
    for (const line of titlesBlock.split('\n').filter((l) => l.includes('=> `'))) {
      expect(line).toMatch(/=> `\$\{label\}/);
    }
  });

  it('long labels can collide at 60 chars, so the loop uses full-title matching', () => {
    const { label, regressionTitle, opportunityTitle } = titleCollisionFixture;
    expect(regressionTitle).toBe(label + ' — information gain sotto il floor');
    expect(opportunityTitle).toBe(label + ' — information gain sotto il target del 40%');
    expect(regressionTitle.slice(0, 60)).toBe(opportunityTitle.slice(0, 60));

    const open = src.slice(src.indexOf('const open = async'), src.indexOf('const resolve ='));
    const resolve = src.slice(src.indexOf('const resolve ='), src.indexOf('for (const r of verdict.regressions'));
    expect(open).toMatch(/exactTitle:\s*true/);
    expect(resolve).toMatch(/exactTitle:\s*true/);
  });

  it('ogni corpo riporta la misura e il criterio di chiusura', () => {
    for (const fn of ['regressionBody', 'ratchetBody', 'opportunityBody']) {
      const body = src.slice(src.indexOf(`function ${fn}`), src.indexOf('}', src.indexOf(`function ${fn}`) + 2000));
      expect(body, fn).toMatch(/pct\(/);
      expect(body, fn).toMatch(/hiusura|hiude/);
    }
  });

  it('le regressioni passano dal gate delle occorrenze consecutive', () => {
    // Fra il merge e le pagine servite c'è un deploy: una singola run che vede
    // l'HTML vecchio è lo stato normale subito dopo una fix.
    expect(src).toMatch(/consecutiveGate:\s*2/);
  });

  it('il resolve di una regressione esige una misura family-wide (issue #7384)', () => {
    // Stessa asimmetria dei due produttori, applicata alla METÀ che chiude:
    // si APRE su un campione (una sotto-famiglia sotto la baseline è di per sé
    // una prova di peggioramento) ma si CHIUDE solo su una run che ha misurato
    // la famiglia intera, cioè quando l'etichetta campionata è uguale
    // all'identità. Senza il vincolo, con `identity = inventoryKey` il bucket
    // che pesca la sotto-famiglia sana chiuderebbe la issue aperta da quella
    // ancora a 0 %: si apre con `consecutiveGate: 2` e si chiuderebbe al primo
    // bucket fortunato, quindi la issue lampeggia col numero di run.
    const loop = src.slice(src.indexOf('for (const cohort of verdict.cohorts'));
    const regressionResolve = loop.slice(0, loop.indexOf('titles.ratchet'));
    expect(regressionResolve).toMatch(
      /!regressed\.has\(identity\)\s*&&\s*cohort\.label === identity/,
    );
  });

  it('lo scan non fa fallire la run', () => {
    const scan = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts/ci/information-gain-live-scan.mjs'),
      'utf-8',
    );
    expect(scan).toMatch(/process\.exit\(0\)/);
  });
});

describe('il workflow aggancia entrambe le metà', () => {
  const wf = fs.readFileSync(
    path.join(REPO_ROOT, '.github/workflows/information-gain-scan.yml'),
    'utf-8',
  );

  it('gira lo scan e poi lo script delle issue', () => {
    expect(wf).toContain('scripts/ci/information-gain-live-scan.mjs');
    expect(wf).toContain('scripts/ci/information-gain-loop-issues.mjs');
  });

  it('ha il permesso di scrivere issue e non altro', () => {
    expect(wf).toMatch(/issues:\s*write/);
    expect(wf).toMatch(/contents:\s*read/);
  });

  it('è schedulato e lanciabile a mano', () => {
    expect(wf).toMatch(/schedule:/);
    expect(wf).toMatch(/workflow_dispatch:/);
  });
});
