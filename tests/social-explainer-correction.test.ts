import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  ARTICLE_PROMPT_PATH,
  MAX_CORRECTION_ROUNDS,
  MAX_PATCH_SCENES,
  applyScenePatch,
  parseModelScript,
  buildArticleMessages,
  buildArticleScript,
  checkArticleScript,
  errorScenes,
  loadArticlePrompt,
  promptValues,
} from '../scripts/lib/social-explainer-script-article.mjs';
import {
  ARTICLE_EDITORIAL,
  HOOK_EXAMPLES,
  HOOK_STAKE_WORDS,
  KIT_LIMITS,
  checkRepeatedSentences,
  hookIsGeneric,
  hookMatchesStakes,
  kitLimitErrors,
  scriptEnvelope,
  validateScriptStructure,
} from '../scripts/lib/social-explainer-script.mjs';

function promptExample() {
  const prompt = loadArticlePrompt();
  const source = /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt)![1];
  const raw = /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt)![1];
  return { prompt, source: { title: 'Bonus bici elettrica di Valdombra', text: source }, raw, model: parseModelScript(raw).value };
}
const envelope = () => scriptEnvelope({ kind: 'article', day: '2026-12-16', sourceUrl: 'https://frontaliereticino.ch/articoli-frontaliere/x/', sourceLabel: 'x' });
const scene = (type: string, say: string) => ({ type, say, show: {} });

// ───────────────────────── the writer is told the rules of the validator ─────────────────────────

describe('the prompt is built from the constants the validator reads', () => {
  const raw = fs.readFileSync(ARTICLE_PROMPT_PATH, 'utf8');
  const prompt = loadArticlePrompt();

  it('the file has no number of its own where a rule has one: every limit is a {{placeholder}}', () => {
    expect(raw).not.toMatch(/max\s+\d/i);
    expect(raw).not.toMatch(/MASSIMO\s+\d/);
    expect(raw).not.toMatch(/da \d+ a \d+ (?:scene|parole)/);
    expect(prompt).not.toMatch(/\{\{/);
  });

  it('every card limit of the kit appears in the prompt as the kit has it', () => {
    for (const key of ['hook.kicker', 'hook.title', 'hook.option', 'number.label', 'number.unit', 'number.note', 'compare.title', 'compare.label', 'compare.unit', 'percent.label', 'percent.restLabel', 'date.label', 'steps.title', 'steps.items', 'document.title', 'document.line', 'document.stamp', 'follow.text', 'recap.badge', 'recap.text', 'outro.question', 'outro.cta']) {
      expect(prompt, key).toContain(`max ${(KIT_LIMITS as Record<string, number>)[key]}`);
    }
    // the case of the first real run: a compare label of 23 characters against a limit of 20
    expect(prompt).toContain(`"label": "max ${KIT_LIMITS['compare.label']}"`);
    expect(prompt).toMatch(/PRIMA di rispondere conta i caratteri/);
  });

  it('the sentence, hook, scene and type rules are the validator\'s own numbers', () => {
    expect(prompt).toContain(`MASSIMO ${ARTICLE_EDITORIAL.sentenceMaxWords} PAROLE per frase`);
    expect(prompt).toContain(`MASSIMO ${ARTICLE_EDITORIAL.hookMaxWords} PAROLE`);
    expect(prompt).toContain(`da ${ARTICLE_EDITORIAL.sceneCount.min} a ${ARTICLE_EDITORIAL.sceneCount.max}`);
    expect(promptValues().MIN_TYPES).toBeGreaterThanOrEqual(5);
  });

  it('indica 120–122 parole per stesura e ritocchi senza cambiare il range accettato', () => {
    const source = { text: 'Fonte di esempio.' };
    for (const messages of [
      buildArticleMessages({ prompt, source }),
      buildArticleMessages({ prompt, source, previous: '{}', errors: ['scena 5: frase troppo lunga'], patchScenes: [5] }),
    ]) {
      const system = messages[0].content;
      expect(system).toContain('punta a 120–122 parole e preferisci 120–121');
      expect(system).toContain('Il controllo accetta 120-135 parole');
      expect(system).toContain('meno di 58 secondi a velocità naturale');
      expect(system).toContain('numeri, unità, condizioni della fonte e parola chiave');
      expect(system).toContain('Conserva il limite di 14 parole per frase');
    }
  });

  it('guida la distribuzione del long nella prima stesura e nei ritocchi', () => {
    expect(prompt).not.toContain('Distribuzione del parlato nel profilo lungo');
    const long = loadArticlePrompt(ARTICLE_PROMPT_PATH, 'long');
    const source = { text: 'Fonte di esempio.' };
    const standard = buildArticleMessages({ prompt, source });
    expect(standard[0].content).toBe(prompt);
    for (const messages of [
      buildArticleMessages({ prompt: long, source }),
      buildArticleMessages({ prompt: long, source, previous: '{}', errors: ['scena 5: frase troppo lunga'], patchScenes: [5] }),
    ]) {
      const system = messages[0].content;
      expect(system).toContain('11 scene e punta a 200–202 parole di parlato, con preferenza per 200–201');
      expect(system).not.toContain('120–122');
      expect(system).toContain('Il controllo accetta 200-235 parole');
      expect(system).toContain('Usa verbi diretti e togli incisi e raccordi superflui. Usa una sola frase quando basta.');
      expect(system).toContain('Quando servono, usa due frasi brevi, con un punto tra loro');
      expect(system).toContain(`al massimo ${ARTICLE_EDITORIAL.sentenceMaxWords} parole per frase`);
      expect(system).toContain('Dopo un ritocco riconta ogni frase cambiata e il totale del copione, puntando di nuovo a 200–202 parole');
      expect(system).toContain('le negazioni, i numeri, le unità, le soglie e ogni condizione della fonte');
      expect(system).toContain('Conserva il gancio e la CTA già validi');
    }
  });

  it('allows three correction rounds', () => {
    expect(MAX_CORRECTION_ROUNDS).toBe(3);
  });

  it('an unknown placeholder is an error, not a silent hole in the prompt', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-')), 'p.md');
    fs.writeFileSync(file, 'max {{L:nope.nope}} e {{NOPE}}');
    expect(() => loadArticlePrompt(file)).toThrow(/segnaposto sconosciuto/);
  });

  it('the hook rule is shown the way the validator applies it: the cifra or one of the listed words, with one accepted and two refused hooks', () => {
    for (const word of HOOK_STAKE_WORDS) expect(prompt).toContain(`«${word}»`);
    expect(prompt).toContain(`ACCETTATO: «${HOOK_EXAMPLES.accepted}»`);
    expect(prompt).toContain(`RIFIUTATO: «${HOOK_EXAMPLES.refused}»`);
    expect(prompt).toContain(`RIFIUTATO: «${HOOK_EXAMPLES.refusedNoStakes}»`);
    expect(prompt).toMatch(/passino TUTTI il controllo/);
  });

  it('...and the examples really are accepted and refused by the validator (they cannot drift from it)', () => {
    expect(hookMatchesStakes(HOOK_EXAMPLES.accepted)).toBe(true);
    expect(hookIsGeneric(HOOK_EXAMPLES.accepted)).toBe(false);
    expect(hookIsGeneric(HOOK_EXAMPLES.refused)).toBe(true);
    expect(hookMatchesStakes(HOOK_EXAMPLES.refusedNoStakes)).toBe(false);
    for (const word of HOOK_STAKE_WORDS) expect(hookMatchesStakes(`Il bonus bici: ${word} subito`), word).toBe(true);
    expect(hookMatchesStakes('Il bonus vale 450 franchi.')).toBe(true);
  });

  it('the three hooks of the prompt\'s own example all pass the hook rule, not only the chosen one', () => {
    const { model } = promptExample();
    for (const hook of model.hooks) expect(hookMatchesStakes(hook) && !hookIsGeneric(hook), hook).toBe(true);
  });

  it('a hook that fails says which words would make it pass (the same words as the prompt)', () => {
    const { source, model } = promptExample();
    const copy = JSON.parse(JSON.stringify(model));
    copy.hooks[2] = HOOK_EXAMPLES.refusedNoStakes;
    copy.scenes[0].say = HOOK_EXAMPLES.refusedNoStakes;
    const verdict = checkArticleScript({ ...envelope(), scenes: copy.scenes }, source, { hooks: copy.hooks, hookChoice: 2 });
    const error = verdict.errors.find((e: string) => /gancio/.test(e))!;
    expect(error).toMatch(/^scena 1:/);
    for (const word of HOOK_STAKE_WORDS) expect(error).toContain(word);
  });

  it('a card field over its limit says how long it is, the limit and how to shorten it', () => {
    const errors = kitLimitErrors({ type: 'compare', say: 'Una frase di prova più o meno lunga.', show: { left: { label: 'Villa Principe Leopoldo', unit: 'mesi' }, right: { label: 'x', unit: 'mesi' } } }, 'scena 5 (compare)');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/\(23 > 20\)/);
    expect(errors[0]).toMatch(/al più 20 caratteri/);
  });
});

// ───────────────────────── the same thing said twice ─────────────────────────

describe('near-identical sentences in near scenes are refused', () => {
  const pair = [
    scene('hook', 'Circa 140 dipendenti senza lavoro per quattro mesi.'),
    scene('number', 'Circa 140 dipendenti restano senza lavoro durante la chiusura.'),
  ];

  it('the pair of the first real run is refused, and the error names the scene to rewrite', () => {
    const errors = checkRepeatedSentences({ scenes: pair });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^scena 2: ripete quasi parola per parola la scena 1/);
  });

  it('two scenes apart is still near; three apart is not', () => {
    const filler = (n: number) => scene('document', `Passo ${n}: porta il modulo allo sportello comunale entro domani mattina presto.`);
    expect(checkRepeatedSentences({ scenes: [pair[0], filler(1), pair[1]] })).toHaveLength(1);
    expect(checkRepeatedSentences({ scenes: [pair[0], filler(1), scene('steps', 'Poi chiedi il certificato al tuo datore.'), pair[1]] })).toEqual([]);
  });

  it('the recap, the follow and the outro may take the data up again', () => {
    expect(checkRepeatedSentences({ scenes: [pair[0], scene('steps', 'Presenta la domanda.'), scene('recap', 'In breve: circa 140 dipendenti senza lavoro per quattro mesi.')] })).toEqual([]);
  });

  it('sentences that only share a word or two are not repeats', () => {
    expect(checkRepeatedSentences({ scenes: [scene('number', 'Il bonus vale 450 franchi. Lo puoi chiedere una sola volta ogni 5 anni.'), scene('percent', 'Attenzione al tetto. Il bonus non supera il 30 per cento del prezzo di acquisto.')] })).toEqual([]);
  });

  it('the complete example of the prompt has none, and a script with the pair fails the whole check', () => {
    const { source, model } = promptExample();
    expect(checkRepeatedSentences({ scenes: model.scenes })).toEqual([]);
    const copy = JSON.parse(JSON.stringify(model));
    copy.scenes[2].say = `${copy.scenes[1].say}`;
    const verdict = checkArticleScript({ ...envelope(), scenes: copy.scenes }, source, { hooks: copy.hooks, hookChoice: copy.hookChoice });
    expect(verdict.errors.some((e: string) => /ripete quasi parola per parola/.test(e))).toBe(true);
  });
});

// ───────────────────────── correcting only the scenes that are wrong ─────────────────────────

describe('which scenes an error list is about', () => {
  it('reads the scene of facts, structure, card limits, repeats and the meaning check', () => {
    expect(errorScenes(['scena 5 (compare): label troppo lungo (23 > 20): «x»'])).toEqual(new Set([5]));
    expect(errorScenes(['senso, scena 4 (voce): «x» è non sostenuta.', 'numero «77» (scena 4 (number) · say) non compare nella fonte'])).toEqual(new Set([4]));
    expect(errorScenes(['scena 2: ripete quasi parola per parola la scena 1 («a» / «b»)'])).toEqual(new Set([2]));
    expect(errorScenes(['il gancio (prima scena) deve smentire una convinzione'])).toEqual(new Set([1]));
    expect(errorScenes(['scena 1: il gancio non può aprire con una formula generica', 'scena 5 (compare): x'])).toEqual(new Set([1, 5]));
  });

  it('an error about the script as a whole needs the whole script again', () => {
    expect(errorScenes(['il parlato deve avere da 120 a 135 parole (ora 160)'])).toBeNull();
    expect(errorScenes(['scena 5 (compare): label troppo lungo', 'servono almeno 5 tipi di scena diversi (ora 4)'])).toBeNull();
    expect(errorScenes([])).toBeNull();
  });
});

describe('a correction of one or two scenes asks for just those scenes', () => {
  const { source, raw, model } = promptExample();
  const candidates = [{ slug: 'alfa', path: '/articoli-frontaliere/alfa', title: 'alfa', views: 9 }];
  const longLabel = 'Tetto percentuale massimo sul prezzo di acquisto della bici elettrica';
  const withScene = (index: number, patch: object) => JSON.stringify({ ...model, scenes: model.scenes.map((s: any, i: number) => (i === index ? { ...s, ...patch } : s)) });
  const brokenLabel = withScene(2, { show: { value: 30, label: longLabel } });

  /** A reviewer that supports everything. */
  const verify = vi.fn(async (messages: { content: string }[]) => {
    const user = messages[1].content;
    const passage = source.text.split(/\n+/).find((l) => l.length > 40)!.slice(0, 90);
    return JSON.stringify({
      affermazioni: [...user.matchAll(/^\s*\[(\d+)\] \((?:voce|card)\) /gm)].map((m) => ({ n: Number(m[1]), verdetto: 'sostenuta', citazione: passage, correzione: '' })),
      ganci: [...user.matchAll(/^\[G(\d)\] /gm)].map((m) => ({ g: Number(m[1]), verdetto: 'sostenuta', citazione: passage, concretezza: 2, posta: 2, sorpresa: 2 })),
    });
  });
  const run = (generate: unknown, log = (_line: string) => {}) => buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource: async () => source, generate, verify, log } as never);
  const fix = { correzioni: [{ scena: 3, type: 'percent', say: model.scenes[2].say, show: model.scenes[2].show }] };

  it('copies the chosen hook even when the writer says something else in scene one', async () => {
    const result = await run(vi.fn(async () => withScene(0, { say: 'testo da ignorare' })));
    expect(result.script.scenes[0].say).toBe(model.hooks[model.hookChoice]);
    expect(result.attempts[0].errors).toEqual([]);
  });

  it('normalizes whitespace in the chosen hook for a draft and a partial correction', async () => {
    const chosen = model.hooks[model.hookChoice];
    const spaced = `  ${chosen.replace('bonus bici', 'bonus  bici\n')}  `;
    const hooks = [...model.hooks];
    hooks[model.hookChoice] = spaced;
    const draft = JSON.stringify({ ...model, hooks });
    const result = await run(vi.fn(async () => draft));
    expect(result.script.scenes[0].say).toBe(chosen);
    expect(result.attempts[0].errors).toEqual([]);

    const patch = JSON.stringify({ correzioni: [{ scena: 1, type: 'hook', show: model.scenes[0].show }], hooks, hookChoice: model.hookChoice });
    expect(applyScenePatch(patch, model, [1]).value.scenes[0].say).toBe(chosen);
  });

  it('rejects a chosen hook without stakes and logs it alongside the scene-two repeat', async () => {
    const hook = 'Parliamo del bonus per le biciclette elettriche.';
    const scenes = model.scenes.map((scene: any, i: number) => i === 1 ? { ...scene, say: hook } : scene);
    const broken = JSON.stringify({ ...model, hooks: [...model.hooks.slice(0, 2), hook], scenes });
    const logs: string[] = [];
    const answers = [broken, raw];
    const result = await run(vi.fn(async () => answers.shift()!), (line) => logs.push(line));
    expect(result.attempts.map((attempt: { ok: boolean }) => attempt.ok)).toEqual([false, true]);
    const failed = logs.find((line) => line.includes('giro 0:'))!;
    expect(failed).toContain('mettere in gioco soldi o una scadenza');
    expect(failed).toContain('scena 2: ripete quasi parola per parola la scena 1');
    expect(failed).not.toContain('hooks[hookChoice]');
  });

  it('validates length and facts on the copied hook and bounds the round log', async () => {
    const hook = 'Perdi 777 franchi se aspetti fino al 31 ottobre perché dopo questa data anche se hai già comprato la bici il Comune non versa il bonus.';
    const broken = JSON.stringify({ ...model, hooks: [...model.hooks.slice(0, 2), hook], scenes: [
      model.scenes[0],
      { ...model.scenes[1], say: 'Voi pagate 888 franchi.', show: { value: 999, label: longLabel } },
      ...model.scenes.slice(2),
    ] });
    const logs: string[] = [];
    const answers = [broken, raw];
    const result = await run(vi.fn(async () => answers.shift()!), (line) => logs.push(line));
    const errors: string[] = result.attempts[0].errors;
    expect(errors.some((error) => error.includes('il gancio deve stare nei primi 4 secondi'))).toBe(true);
    expect(errors.some((error) => error.includes('777') && error.includes('scena 1'))).toBe(true);
    expect(errors.length).toBeGreaterThan(5);
    const printed = logs.find((line) => line.includes('giro 0:'))!.split(' errori (')[1].slice(0, -1).split(' | ');
    expect(printed).toEqual([...new Set(errors)].slice(0, 5).map((error) => error.slice(0, 160)));
    expect(result.attempts[1].ok).toBe(true);
  });

  it('one scene over its limit: the second call asks only for that scene and the rest of the script is kept', async () => {
    const seen: Array<{ messages: { role: string; content: string }[]; purpose: string }> = [];
    const answers = [brokenLabel, JSON.stringify(fix)];
    const generate = vi.fn(async (messages: { role: string; content: string }[], meta: { purpose: string }) => { seen.push({ messages, purpose: meta.purpose }); return answers.shift()!; });
    const result = await run(generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(seen.map((s) => s.purpose)).toEqual(['write', 'patch']);
    const ask = seen[1].messages.at(-1)!.content;
    expect(ask).toMatch(/una sola scena: la 3/);
    expect(ask).toMatch(/Rispondi SOLO con le scene corrette/);
    expect(ask).toMatch(/\{"correzioni"/);
    expect(ask).not.toMatch(/JSON completo/);
    expect(ask).toContain('label troppo lungo');
    expect(ask).toContain(`Il campo ha ${longLabel.length} caratteri, il massimo è 40: togli almeno ${longLabel.length - 40} caratteri`);
    expect(result.script.scenes).toHaveLength(model.scenes.length);
    expect(result.script.scenes[2].show.label).toBe(model.scenes[2].show.label);
    expect(result.script.scenes[0].say).toBe(model.scenes[0].say);
    expect(result.attempts.map((a: { ok: boolean }) => a.ok)).toEqual([false, true]);
  });

  it('two scenes: still a patch; three scenes: the whole script is asked again', async () => {
    const two = JSON.stringify({ ...model, scenes: model.scenes.map((s: any, i: number) => (i === 2 ? { ...s, show: { value: 30, label: longLabel } } : i === 3 ? { ...s, show: { ...s.show, label: longLabel } } : s)) });
    let seen: string[] = [];
    await run(vi.fn(async (messages: { content: string }[]) => { seen.push(messages.at(-1)!.content); return seen.length === 1 ? two : raw; }));
    expect(seen[1]).toMatch(/due scene: la 3 e 4/);
    const three = JSON.stringify({ ...model, scenes: model.scenes.map((s: any, i: number) => (i === 2 || i === 3 ? { ...s, show: { ...s.show, label: longLabel } } : i === 5 ? { ...s, show: { ...s.show, title: longLabel } } : s)) });
    seen = [];
    await run(vi.fn(async (messages: { content: string }[]) => { seen.push(messages.at(-1)!.content); return seen.length === 1 ? three : raw; }));
    expect(seen[1]).toMatch(/JSON completo/);
    expect(seen[1]).not.toMatch(/Rispondi SOLO con le scene corrette/);
    expect(MAX_PATCH_SCENES).toBe(2);
  });

  it('an error about the whole script (words) asks for the whole script', async () => {
    const short = JSON.stringify({ ...model, scenes: model.scenes.map((s: any, i: number) => (i === 1 ? { ...s, say: 'Il bonus vale 450 franchi.' } : i === 6 ? { ...s, say: 'Vivi fuori da Valdombra?' } : s)) });
    const seen: string[] = [];
    await run(vi.fn(async (messages: { content: string }[]) => { seen.push(messages.at(-1)!.content); return seen.length === 1 ? short : raw; }));
    expect(seen[1]).toMatch(/JSON completo/);
  });

  it('a 157-word draft gets a cut target and word caps for its two longest scenes', async () => {
    const additions = [
      'Prima di partire controlla con calma quello che serve per preparare la domanda.',
      'Se hai ancora qualche dubbio puoi rileggere il regolamento del Comune prima di decidere.',
    ];
    const scenes = model.scenes.map((s: { say: string }, i: number) => i === 6 || i === 7
      ? { ...s, say: `${s.say} ${additions[i - 6]}` }
      : s);
    const seen: string[] = [];
    const result = await run(vi.fn(async (messages: { content: string }[]) => {
      seen.push(messages.at(-1)!.content);
      return seen.length === 1 ? JSON.stringify({ ...model, scenes }) : raw;
    }));
    expect(result.attempts[0].words).toBe(157);
    expect(seen[1]).toContain('toglierne almeno 22, obiettivo indicativo 120–122');
    expect(seen[1]).toContain('Parole per scena: 1: 10, 2: 14, 3: 15, 4: 15, 5: 12, 6: 11, 7: 30, 8: 34, 9: 16');
    expect(seen[1]).toContain('due scene: la 7 e 8');
    expect(seen[1]).toContain('scena 7: massimo 19 parole');
    expect(seen[1]).toContain('scena 8: massimo 23 parole');
  });

  it('distingue il bersaglio redazionale long dal taglio minimo obbligatorio nel ritocco', async () => {
    const tenWords = 'Controlla i documenti prima di presentare la domanda di bonus.';
    const scenes = model.scenes.map((s: object, index: number) => index === 0
      ? s
      : { ...s, say: Array(3).fill(tenWords).join(' ') });
    const seen: string[] = [];
    const generate = async (messages: { content: string }[]) => {
      seen.push(messages.at(-1)!.content);
      return JSON.stringify({ ...model, scenes });
    };
    await expect(buildArticleScript({
      candidates, recent: new Set(), day: '2026-12-16', fetchSource: async () => source,
      generate, verify, profile: 'long', maxCorrections: 1,
    })).rejects.toThrow();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain('il parlato deve avere da 200 a 235 parole (ora 250)');
    expect(seen[1]).toContain('toglierne almeno 15, obiettivo indicativo 200–202');
  });

  it('quotes the entire long sentence and asks to split it', async () => {
    const sentence = 'Se vuoi comprare la bici elettrica puoi leggere con calma il regolamento del Comune prima di decidere.';
    const seen: string[] = [];
    await run(vi.fn(async (messages: { content: string }[]) => {
      seen.push(messages.at(-1)!.content);
      return seen.length === 1 ? withScene(1, { say: sentence }) : raw;
    }));
    expect(seen[1]).toContain(`«${sentence}» ha 17 parole, il massimo è 14. Dividila in due frasi`);
  });

  it('a model that answers a patch with the whole script is accepted all the same', async () => {
    const answers = [brokenLabel, raw];
    const result = await run(vi.fn(async () => answers.shift()!));
    expect(result.attempts.map((a: { ok: boolean }) => a.ok)).toEqual([false, true]);
  });

  it('a patch for a scene that was not asked is refused, and the next round writes the whole script', async () => {
    const wrong = JSON.stringify({ correzioni: [{ scena: 7, type: 'steps', say: 'x y z', show: {} }] });
    const seen: string[] = [];
    const answers = [brokenLabel, wrong, raw];
    await run(vi.fn(async (messages: { content: string }[]) => { seen.push(messages.at(-1)!.content); return answers.shift()!; }));
    expect(seen[2]).toMatch(/JSON completo/);
    expect(seen[2]).toMatch(/non era da correggere/);
  });

  it('the opening scene corrected: it follows the chosen hook', () => {
    const previous = { hooks: [...model.hooks], hookChoice: 2, summary: 's', scenes: model.scenes };
    const patch = applyScenePatch(JSON.stringify({ correzioni: [{ scena: 1, type: 'hook', say: 'testo da ignorare', show: { kicker: 'BONUS BICI', title: 'Dopo il 31 ottobre, niente bonus' } }], hooks: [...model.hooks.slice(0, 2), 'Perdi 450 franchi dopo il 31 ottobre.'], hookChoice: 2 }), previous, [1]);
    expect(patch.value.hooks[2]).toBe('Perdi 450 franchi dopo il 31 ottobre.');
    expect(patch.value.hooks[0]).toBe(model.hooks[0]);
    expect(patch.value.scenes[0].say).toBe('Perdi 450 franchi dopo il 31 ottobre.');
    expect(patch.value.scenes[1]).toEqual(model.scenes[1]);
  });

  it('the patch request names the errors and keeps the writer\'s own words as the previous answer', () => {
    const messages = buildArticleMessages({ prompt: 'P', source: { text: 'T' }, previous: '{"scenes":[]}', errors: ['scena 3: x'], patchScenes: [3] });
    expect(messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(messages[2].content).toBe('{"scenes":[]}');
    expect(messages[3].content).toContain('- scena 3: x');
  });

  it('after a hook error on the first scene the prompt already carried the vocabulary: the patch can be asked for scene 1 alone', async () => {
    const generic = JSON.stringify({ ...model, hooks: [model.hooks[0], model.hooks[1], 'Sai che il bonus bici ha una scadenza?'], scenes: model.scenes.map((s: any, i: number) => (i === 0 ? { ...s, say: 'Sai che il bonus bici ha una scadenza?' } : s)) });
    const seen: string[] = [];
    const answers = [generic, JSON.stringify({ correzioni: [{ scena: 1, type: 'hook', say: 'testo da ignorare', show: model.scenes[0].show }], hooks: model.hooks, hookChoice: model.hookChoice })];
    const result = await run(vi.fn(async (messages: { content: string }[]) => { seen.push(messages.at(-1)!.content); return answers.shift()!; }));
    expect(seen[1]).toMatch(/una sola scena: la 1/);
    expect(result.script.scenes[0].say).toBe(model.hooks[2]);
  });
});

describe('the example of the prompt is a script the structure check accepts', () => {
  it('passes validateScriptStructure with the article rules', () => {
    const { model } = promptExample();
    expect(validateScriptStructure({ ...envelope(), scenes: model.scenes }, { words: { min: 120, max: 135 }, minDistinctTypes: 5, editorial: ARTICLE_EDITORIAL }).errors).toEqual([]);
  });
});
