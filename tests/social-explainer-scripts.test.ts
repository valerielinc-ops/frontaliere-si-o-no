import { describe, expect, it, vi } from 'vitest';

import { validateScriptFacts } from '../scripts/lib/social-explainer-facts.mjs';
import {
  ExplainerScriptError,
  buildArticleMessages,
  buildArticleScript,
  buildArticleSource,
  loadArticlePrompt,
  parseModelScript,
} from '../scripts/lib/social-explainer-script-article.mjs';
import { buildBorderScript } from '../scripts/lib/social-explainer-script-border.mjs';
import {
  buildJobScript,
  describeJob,
  reportedYearlySalary,
  rotationIndex,
} from '../scripts/lib/social-explainer-script-job.mjs';
import { validateScriptStructure } from '../scripts/lib/social-explainer-script.mjs';

// ───────────────────────── article ─────────────────────────

const BODY = [
  'La LAMal è l\'assicurazione malattia obbligatoria svizzera. Chi lavora in Ticino e vive in Italia può chiedere di restare nel Servizio sanitario italiano.',
  'Il diritto di opzione si esercita entro 3 mesi dall\'inizio del lavoro. Senza domanda vale l\'obbligo svizzero dal primo giorno.',
  'Nel 2026 il premio mensile per chi ha almeno 26 anni va da 279,00 a 487,20 franchi, a seconda dell\'assicuratore. La scelta è definitiva finché lavori come frontaliere.',
  'La tessera europea copre le cure necessarie durante il soggiorno in Svizzera; per le cure programmate serve l\'autorizzazione dell\'ASL.',
].join('\n\n').repeat(2);

const PAYLOAD = {
  meta: { title: 'LAMal o mutua italiana: cosa conviene al frontaliere', excerpt: 'Il diritto di opzione in breve.' },
  translations: { body1: BODY, body2: '## Cosa fare\n\n- chiedi **subito** la scelta', faq: JSON.stringify([{ q: 'Posso cambiare?', a: 'No, la scelta è definitiva.' }]) },
};

const GOOD = {
  summary: 'Il diritto di opzione tra LAMal e Servizio sanitario italiano.',
  scenes: [
    { type: 'hook', say: 'Se lavori in Ticino puoi tenere la mutua italiana?', show: { kicker: 'ASSICURAZIONE', title: 'LAMal o mutua italiana?' } },
    { type: 'number', say: 'Hai 3 mesi dall\'inizio del lavoro per scegliere. Dopo vale l\'obbligo svizzero e non torni indietro.', show: { label: 'Per scegliere', value: 3, unit: 'mesi' } },
    { type: 'compare', say: 'Nel 2026 il premio della LAMal va da 279 a 487,20 franchi al mese, secondo l\'assicuratore. Scegli con calma e confronta le offerte.', show: { left: { label: 'Minimo', value: 279, unit: 'CHF' }, right: { label: 'Massimo', value: 487.2, unit: 'CHF' } } },
    { type: 'follow', say: 'Seguimi: ogni giorno una regola da frontaliere spiegata in un minuto, con le fonti.', show: { text: 'Una regola al giorno' } },
    { type: 'document', say: 'Per le cure programmate in Svizzera chiedi prima l\'autorizzazione all\'ASL. La tessera europea copre solo le cure necessarie durante il soggiorno.', show: { title: 'Cure programmate', lines: ['Autorizzazione ASL'] } },
    { type: 'steps', say: 'Quindi controlla la tua situazione prima di firmare. Poi decidi con la tua famiglia e conserva le ricevute e le email che ricevi.', show: { title: 'Cosa fare', items: ['Controlla', 'Decidi'] } },
    { type: 'recap', say: 'In breve: hai tre mesi, la scelta è definitiva e conta la tua situazione personale. Meglio informarsi prima.', show: { title: 'In breve', rows: [{ badge: 'A', text: 'Scegli entro i termini' }] } },
    { type: 'outro', say: 'Tu cosa hai scelto? Scrivilo nei commenti e leggi l\'articolo completo sul sito, link in bio.', show: { question: 'Tu cosa hai scelto?', cta: 'Articolo completo: link in bio' } },
  ],
};

describe('article source', () => {
  it('builds the model text from the published body payload, FAQ included, within the cap', () => {
    const source = buildArticleSource(PAYLOAD, { maxChars: 1200 });
    expect(source?.text).toContain('TITOLO: LAMal o mutua italiana');
    expect(source?.truncated).toBe(true);
    expect(source!.text.length).toBeLessThanOrEqual(1200);
    const full = buildArticleSource(PAYLOAD);
    expect(full?.text).toContain('DOMANDA: Posso cambiare?');
    expect(full?.text).not.toMatch(/\*\*|^#/m);
  });

  it('refuses a payload with no usable body', () => {
    expect(buildArticleSource({ meta: {}, translations: {} })).toBeNull();
    expect(buildArticleSource({ meta: { title: 'x' }, translations: { body1: 'troppo corto' } })).toBeNull();
  });

  it('keeps the contract in a prompt file and asks the model for the facts-only rule', () => {
    const prompt = loadArticlePrompt();
    expect(prompt).toMatch(/solo ciò che la FONTE dice/i);
    expect(prompt).toMatch(/DOMANDA o una SMENTITA/);
    expect(prompt).toMatch(/follow/);
    expect(prompt).toMatch(/almeno 5 TIPI/);
  });

  it('parses fenced or chatty JSON and rejects the rest', () => {
    expect(parseModelScript(`Ecco:\n\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\``).value.scenes).toHaveLength(8);
    expect(parseModelScript('niente json').error).toBeTruthy();
    expect(parseModelScript('{"scenes": 3}').error).toBeTruthy();
  });

  it('sends the previous answer and the exact errors back on a correction', () => {
    const messages = buildArticleMessages({ prompt: 'P', source: { text: 'T' }, previous: GOOD, errors: ['numero «77» non compare'] });
    expect(messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(messages[3].content).toContain('numero «77» non compare');
  });
});

describe('article script: structure and facts of a good draft', () => {
  const source = buildArticleSource(PAYLOAD)!;
  it('the reference draft passes both the structure and the fact validator', () => {
    const script = {
      version: 1, id: 'article-2026-12-16', kind: 'article', day: '2026-12-16',
      sourceUrl: 'https://frontaliereticino.ch/articoli-frontaliere/lamal-vs-cmi/', sourceLabel: 'frontaliereticino.ch',
      scenes: GOOD.scenes,
    };
    expect(validateScriptStructure(script, { words: { min: 100, max: 190 }, minDistinctTypes: 5, editorial: true }).errors).toEqual([]);
    expect(validateScriptFacts(script, source.text).errors).toEqual([]);
  });
});

describe('article selection, correction rounds and fall-through', () => {
  const candidates = ['alfa', 'beta', 'gamma', 'delta'].map((slug, i) => ({ slug, path: `/articoli-frontaliere/${slug}`, title: slug, views: 100 - i }));
  const source = buildArticleSource(PAYLOAD)!;
  const fetchSource = async () => source;
  const withInvented = (value: number) => JSON.stringify({
    ...GOOD,
    scenes: GOOD.scenes.map((s, i) => (i === 1 ? { ...s, say: `${s.say} Sono ${value} giorni.` } : s)),
  });

  it('writes the script of the best article that was not used in the last 30 days', async () => {
    const generate = vi.fn(async () => JSON.stringify(GOOD));
    const result = await buildArticleScript({ candidates, recent: new Set(['alfa']), day: '2026-12-16', fetchSource, generate });
    expect(result.pick.slug).toBe('beta');
    expect(result.script.sourceUrl).toBe('https://frontaliereticino.ch/articoli-frontaliere/beta/');
    expect(result.script.kind).toBe('article');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('corrects an invented number with the error sent back, then accepts', async () => {
    const answers = [withInvented(77), JSON.stringify(GOOD)];
    const seen: string[] = [];
    const generate = vi.fn(async (messages: { content: string }[]) => {
      seen.push(messages.at(-1)!.content);
      return answers.shift()!;
    });
    const result = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate });
    expect(result.pick.slug).toBe('alfa');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(seen[1]).toMatch(/77/);
    expect(result.attempts.map((a: { ok: boolean }) => a.ok)).toEqual([false, true]);
  });

  it('gives an article at most 2 corrections, then moves to the next one in the ranking', async () => {
    const calls: string[] = [];
    const generate = vi.fn(async (_m: unknown, meta: { slug: string }) => {
      calls.push(meta.slug);
      return meta.slug === 'alfa' ? withInvented(77) : JSON.stringify(GOOD);
    });
    const result = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate });
    expect(calls).toEqual(['alfa', 'alfa', 'alfa', 'beta']);
    expect(result.pick.slug).toBe('beta');
  });

  it('stops after 3 articles and raises an error: nothing unverified is ever returned', async () => {
    const generate = vi.fn(async () => withInvented(77));
    const failure = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate }).catch((e) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(generate).toHaveBeenCalledTimes(9);
    expect(failure.message).toMatch(/alfa, beta, gamma/);
    expect(failure.message).not.toMatch(/delta/);
  });

  it('skips an unreadable article without using one of the three tries', async () => {
    const generate = vi.fn(async () => JSON.stringify(GOOD));
    const result = await buildArticleScript({
      candidates, recent: new Set(), day: '2026-12-16', generate,
      fetchSource: async (pick: { slug: string }) => (pick.slug === 'alfa' ? null : source),
    });
    expect(result.pick.slug).toBe('beta');
  });

  it('errors out when every candidate was used already', async () => {
    await expect(buildArticleScript({
      candidates, recent: new Set(candidates.map((c) => c.slug)), day: '2026-12-16', fetchSource, generate: async () => '{}',
    })).rejects.toThrow(/nessun articolo candidato/);
  });

  it('errors out, without trying other articles, when no model is available', async () => {
    const generate = vi.fn(async () => { throw new Error('no provider'); });
    await expect(buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate })).rejects.toThrow(/nessun modello/);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('rejects a draft with a flat structure even when every fact is right', async () => {
    const flat = JSON.stringify({ ...GOOD, scenes: GOOD.scenes.map((s) => ({ ...s, type: s.type === 'hook' || s.type === 'outro' ? s.type : 'follow', show: s.type === 'hook' || s.type === 'outro' ? s.show : { text: 'x' } })) });
    const generate = vi.fn(async () => flat);
    await expect(buildArticleScript({ candidates: candidates.slice(0, 1), recent: new Set(), day: '2026-12-16', fetchSource, generate })).rejects.toThrow(ExplainerScriptError);
  });
});

// ───────────────────────── job ─────────────────────────

const job = (n: number, extra: Record<string, unknown> = {}) => ({
  slug: `job-${n}`,
  title: `Impiegato/a amministrativo/a (m/f/d) ${n}0%`,
  titleByLocale: { it: `Impiegato/a amministrativo/a (m/f/d) ${n}0%` },
  company: `Azienda ${String.fromCharCode(64 + n)} SA`,
  addressLocality: 'Lugano',
  salarySource: 'estimated',
  baseSalary: { currency: 'CHF', value: { unitText: 'YEAR', minValue: 50000 + n, maxValue: 70000 } },
  ...extra,
});

describe('job script', () => {
  const items = [1, 2, 3, 4, 5].map((n) => describeJob({ slug: `job-${n}`, path: `/lavoro-ticino/job-${n}`, views: 400 - n * 10 }, job(n))!);

  it('is a deterministic 5 to 1 countdown that passes both validators', () => {
    const first = buildJobScript({ items, day: '2026-12-16' });
    const again = buildJobScript({ items, day: '2026-12-16' });
    expect(again.script).toEqual(first.script);
    expect(first.script.kind).toBe('job');
    expect(first.script.scenes[0].type).toBe('hook');
    expect(first.script.scenes.at(-1).type).toBe('outro');
    expect(new Set(first.script.scenes.map((s: { type: string }) => s.type)).size).toBeGreaterThanOrEqual(5);
    expect(validateScriptStructure(first.script).errors).toEqual([]);
    expect(validateScriptFacts(first.script, first.factsSheet, { allowedNumbers: first.allowedNumbers }).errors).toEqual([]);
    const ranks = first.script.scenes.filter((s: { type: string }) => s.type === 'ranking').flatMap((s: { show: { items: { rank: number }[] } }) => s.show.items.map((i) => i.rank));
    expect(ranks).toEqual([5, 4, 3, 2, 1]);
  });

  it('speaks clean titles: no «/a», no «(m/f/d)», percentages in words', () => {
    const { script } = buildJobScript({ items, day: '2026-12-16' });
    const spoken = script.scenes.map((s: { say: string }) => s.say).join(' ');
    expect(spoken).not.toMatch(/\/a|\(m\/f\/d\)|%/);
    expect(spoken).toMatch(/per cento/);
  });

  it('never speaks a salary that is only an estimate, nor a missing one', () => {
    expect(reportedYearlySalary(job(1))).toBeNull();
    expect(reportedYearlySalary(job(1, { baseSalary: undefined, salarySource: 'reported' }))).toBeNull();
    const { script } = buildJobScript({ items, day: '2026-12-16' });
    expect(JSON.stringify(script)).not.toMatch(/stipendio|CHF 5/i);
  });

  it('speaks a salary the employer reported', () => {
    expect(reportedYearlySalary(job(1, { salarySource: 'reported' }))).toEqual({ min: 50001, max: 70000 });
    const withSalary = [describeJob({ slug: 'j', path: '/lavoro-ticino/j', views: 9 }, job(1, { salarySource: 'reported' }))!, ...items.slice(1, 4)];
    const built = buildJobScript({ items: withSalary, day: '2026-12-16' });
    expect(built.script.scenes.map((s: { say: string }) => s.say).join(' ')).toMatch(/da 50001 a 70000 franchi/);
    expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
  });

  it('rotates hook variants on a stable hash of the day', () => {
    expect(rotationIndex('2026-12-16', 'job-hook', 4)).toBe(rotationIndex('2026-12-16', 'job-hook', 4));
    const hooks = new Set(Array.from({ length: 30 }, (_, d) => buildJobScript({ items, day: `2026-11-${String(d + 1).padStart(2, '0')}` }).script.scenes[0].say));
    expect(hooks.size).toBeGreaterThan(1);
  });

  it('needs at least three jobs', () => {
    expect(() => buildJobScript({ items: items.slice(0, 2), day: '2026-12-16' })).toThrow(/almeno 3/);
  });
});

// ───────────────────────── border ─────────────────────────

describe('border script', () => {
  const names: Record<string, string> = { a: 'Chiasso Brogeda', b: 'Ponte Tresa', c: 'Gaggiolo', d: 'Stabio', e: 'Brusata', f: 'Maslianico' };
  const ranking = [['a', 0.4], ['b', 3.2], ['c', 7.6], ['d', 12.4], ['e', 19.8], ['f', 26.1]].map(([slug, avgMinutes]) => ({ slug, avgMinutes }));
  const build = () => buildBorderScript({
    ranking: ranking as { slug: string; avgMinutes: number }[],
    displayName: (slug: string) => names[slug],
    pagePath: (slug: string) => `/traffico-dogane/${slug}/oggi/`,
    weekStart: '2026-12-10',
    weekEnd: '2026-12-16',
  });

  it('is a map plus a countdown and a fastest-vs-slowest comparison, valid and fact-checked', () => {
    const built = build();
    const types = built.script.scenes.map((s: { type: string }) => s.type);
    expect(types).toEqual(expect.arrayContaining(['hook', 'map', 'ranking', 'compare', 'follow', 'outro']));
    expect(built.script.id).toBe('border-2026-12-10');
    expect(validateScriptStructure(built.script).errors).toEqual([]);
    expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
  });

  it('colours the pins by wait and never claims a wait it does not have', () => {
    const { script } = build();
    const pins = script.scenes.find((s: { type: string }) => s.type === 'map').show.pins;
    expect(pins.map((p: { tone: string }) => p.tone)).toEqual(['ok', 'ok', 'ok', 'warn', 'warn']);
    expect(pins[0].value).toBe('< 1 min');
    const sentences = script.scenes.map((s: { say: string }) => s.say).join(' ');
    expect(sentences).toMatch(/dal 10 dicembre al 16 dicembre/);
    expect(sentences).toMatch(/praticamente nessuna coda/);
  });

  it('needs at least three crossings', () => {
    expect(() => buildBorderScript({ ranking: ranking.slice(0, 2), displayName: (s: string) => names[s], pagePath: () => '/x/', weekStart: '2026-12-10', weekEnd: '2026-12-16' })).toThrow(/almeno 3/);
  });
});
