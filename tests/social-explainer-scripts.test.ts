import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { buildExplainerCaption } from '../scripts/lib/social-explainer-publish.mjs';
import { checkMapColours, checkShowSay, validateScriptFacts } from '../scripts/lib/social-explainer-facts.mjs';
import {
  buildHourlyRanking,
  isCalmWeek,
  peakProfile,
  readWeekdayCells,
  zurichHour,
} from '../scripts/lib/social-explainer-border-hours.mjs';
import {
  buildMeaningMessages,
  extractClaims,
  isFactualSentence,
  loadMeaningPrompt,
  parseMeaningResponse,
  ruleOnMeaning,
  quoteInSource,
  splitSentences,
} from '../scripts/lib/social-explainer-meaning-check.mjs';
import {
  ExplainerScriptError,
  MAX_MODEL_CALLS,
  buildArticleMessages,
  buildArticleScript,
  buildArticleSource,
  checkArticleScript,
  checkHooks,
  repairDiscovery,
  DISCOVERY_OUTRO,
  SOURCE_MAX_CHARS,
  loadArticlePrompt,
  parseModelScript,
} from '../scripts/lib/social-explainer-script-article.mjs';
import { buildBorderScript, mapColourSentence, spokenCrossing, spokenWait } from '../scripts/lib/social-explainer-script-border.mjs';
import {
  buildJobScript,
  shortenJobScenes,
  describeJob,
  reportedYearlySalary,
  MIN_SPOKEN_YEARLY_CHF,
  rotationIndex,
} from '../scripts/lib/social-explainer-script-job.mjs';
import { VIDEO_LIMITS, scriptEnvelope, scriptWordCount, validateScriptStructure } from '../scripts/lib/social-explainer-script.mjs';
import { firstWords, shortJobRole } from '../scripts/lib/social-explainer-speech.mjs';
import { validateExplainerScript } from '../scripts/social-video/lib/script-schema.mjs';

// ───────────────────────── article ─────────────────────────

/** The invented example of the prompt: its source and its script, as the model sees them. */
function promptExample() {
  const prompt = loadArticlePrompt();
  const source = /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt)![1];
  const json = /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt)![1];
  return { prompt, source: { title: 'Bonus bici elettrica di Valdombra', text: source }, raw: json, model: parseModelScript(json).value };
}

const envelope = (day = '2026-12-16') => scriptEnvelope({ kind: 'article', day, sourceUrl: 'https://frontaliereticino.ch/articoli-frontaliere/x/', sourceLabel: 'x' });
const scriptOf = (model: { scenes: object[] }) => ({ ...envelope(), scenes: model.scenes });

import { TICINO_MIN_ANNUAL_CHF } from '../build-plugins/shared/salaryDefaults';

describe('article prompt', () => {
  const { prompt } = promptExample();

  it('lives in a file and asks for the editorial contract', () => {
    expect(prompt).toMatch(/solo ciò che la FONTE dice/i);
    expect(prompt).toMatch(/MASSIMO 10 PAROLE/);
    expect(prompt).toMatch(/MASSIMO 14 PAROLE/);
    expect(prompt).toMatch(/tre ganci/i);
    expect(prompt).toMatch(/NUMERO GRANDE/);
    expect(prompt).toMatch(/UNA o DUE PAROLE/);
    expect(prompt).toMatch(/da 8 a 9/);
    expect(prompt).toMatch(/ESEMPIO DI FORMA \(fatti inventati/);
  });

  it('its complete example passes every rule against its own invented source', () => {
    const { source, model } = promptExample();
    const verdict = checkArticleScript(scriptOf(model), source, { hooks: model.hooks, hookChoice: model.hookChoice });
    expect(verdict.errors).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  it('copying the example\'s facts into a script on another article is rejected', () => {
    const { model } = promptExample();
    const realSource = { title: 'LAMal o mutua', text: 'La LAMal è obbligatoria. Hai 3 mesi per scegliere. Il premio va da 279 a 487 franchi al mese. '.repeat(6) };
    const verdict = checkArticleScript(scriptOf(model), realSource, { hooks: model.hooks, hookChoice: model.hookChoice });
    expect(verdict.ok).toBe(false);
    const text = verdict.errors.join('\n');
    expect(text).toMatch(/450/);
    expect(text).toMatch(/31 ottobre/i);
    expect(text).toMatch(/30/);
  });
});

describe('article source', () => {
  const payload = {
    meta: { title: 'LAMal o mutua italiana', excerpt: 'Il diritto di opzione in breve.' },
    translations: {
      body1: 'La LAMal è l\'assicurazione malattia obbligatoria svizzera. Il diritto di opzione si esercita entro 3 mesi dall\'inizio del lavoro.\n\n'.repeat(8),
      body2: '## Cosa fare\n\n- chiedi **subito** la scelta',
      faq: JSON.stringify([{ q: 'Posso cambiare?', a: 'No, la scelta è definitiva.' }]),
    },
  };

  it('builds the model text from the published body payload, FAQ included, within the cap', () => {
    const source = buildArticleSource(payload, { maxChars: 700 });
    expect(source?.text).toContain('TITOLO: LAMal o mutua italiana');
    expect(source?.truncated).toBe(true);
    expect(source!.text.length).toBeLessThanOrEqual(700);
    const full = buildArticleSource(payload);
    expect(full?.text).toContain('DOMANDA: Posso cambiare?');
    expect(full?.text).not.toMatch(/\*\*|^#/m);
  });

  it('refuses a payload with no usable body', () => {
    expect(buildArticleSource({ meta: {}, translations: {} })).toBeNull();
    expect(buildArticleSource({ meta: { title: 'x' }, translations: { body1: 'troppo corto' } })).toBeNull();
  });

  it('parses fenced or chatty JSON and rejects the rest', () => {
    const { model } = promptExample();
    expect(parseModelScript(`Ecco:\n\`\`\`json\n${JSON.stringify(model)}\n\`\`\``).value.scenes).toHaveLength(9);
    expect(parseModelScript('niente json').error).toBeTruthy();
    expect(parseModelScript('{"scenes": 3}').error).toBeTruthy();
  });

  it('sends the previous answer and the exact errors back on a correction', () => {
    const messages = buildArticleMessages({ prompt: 'P', source: { text: 'T' }, previous: { hooks: [] }, errors: ['numero «77» non compare'] });
    expect(messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(messages[3].content).toContain('numero «77» non compare');
  });
});

describe('article editorial rules, one by one', () => {
  const { source, model } = promptExample();
  const check = (mutate: (m: any) => void) => {
    const copy = JSON.parse(JSON.stringify(model));
    mutate(copy);
    return checkArticleScript(scriptOf(copy), source, { hooks: copy.hooks, hookChoice: copy.hookChoice });
  };
  const withHook = (m: any, say: string) => { m.hooks[m.hookChoice] = say; m.scenes[0].say = say; };

  it('a hook of more than 10 words is rejected', () => {
    const verdict = check((m) => withHook(m, 'Se chiedi il bonus bici dopo il 31 ottobre perdi tutti i soldi del bonus.'));
    expect(verdict.errors.join('\n')).toMatch(/al massimo 10 parole/);
  });

  it('a generic question is not a hook', () => {
    const verdict = check((m) => withHook(m, 'Sai quanto vale il bonus bici?'));
    expect(verdict.errors.join('\n')).toMatch(/formula generica/);
    const flat = check((m) => withHook(m, 'Parliamo del bonus per le biciclette elettriche.'));
    expect(flat.errors.join('\n')).toMatch(/formula generica|soldi o una scadenza/);
  });

  it('a spoken sentence longer than 14 words is rejected', () => {
    const verdict = check((m) => { m.scenes[3].say = 'La domanda scade il 31 ottobre 2027 e dopo quella data il bonus non viene più pagato a nessuno.'; });
    expect(verdict.errors.join('\n')).toMatch(/frase troppo lunga.*al massimo 14/);
  });

  it('needs 8 or 9 scenes and a big number', () => {
    const fewer = check((m) => { m.scenes.splice(2, 2); });
    expect(fewer.errors.join('\n')).toMatch(/servono da 8 a 9 scene/);
    const noNumber = check((m) => { m.scenes[1].type = 'steps'; m.scenes[1].show = { title: 'Cosa sapere', items: ['Una volta ogni 5 anni', 'Serve la ricevuta'] }; m.scenes[2].type = 'document'; m.scenes[2].show = { title: 'Il tetto', lines: ['30 per cento'] }; });
    expect(noNumber.errors.join('\n')).toMatch(/manca un numero grande/);
  });

  it('the follow gives a reason tied to the article, not «segui il profilo»', () => {
    const verdict = check((m) => { m.scenes[4].say = 'Segui il profilo per non perdere i prossimi video.'; m.scenes[4].show = { text: 'Segui il profilo' }; });
    expect(verdict.errors.join('\n')).toMatch(/motivo legato al tema/);
  });

  it('one voice: «tu», never «voi» or «Lei»', () => {
    const verdict = check((m) => { m.scenes[5].say = 'Serve la ricevuta d\'acquisto. Scrivete subito e conservate la vostra ricevuta.'; });
    expect(verdict.errors.join('\n')).toMatch(/«tu»/);
  });

  it('the closing question has a one-word answer', () => {
    const verdict = check((m) => { m.scenes.at(-1).show.question = 'Cosa ne pensi del bonus?'; m.scenes.at(-1).say = 'Cosa ne pensi del bonus? Scrivilo nei commenti. Articolo completo sul sito, link in bio.'; });
    expect(verdict.errors.join('\n')).toMatch(/una o due parole/);
  });

  it('refuses a comparison drawn from a text, as the video kit does', () => {
    // 2026-12-30: the text passed here and the kit stopped the build, when the writer could no longer correct it
    const compare = (value: unknown) => check((m) => {
      m.scenes[5] = { type: 'compare', say: m.scenes[5].say, show: { left: { label: 'Prezzo', value: 1, unit: 'volta' }, right: { label: 'Bonus', value, unit: 'volta' } } };
    }).errors.join('\n');
    for (const value of ['5 anni', '', -1, null]) expect(compare(value)).toMatch(/scena 6 \(compare\): compare richiede .*value \(numero/);
    expect(compare(1)).not.toMatch(/compare richiede/);
  });

  it('a dash standing alone in the chosen hook becomes a pause', () => {
    const { model } = promptExample();
    const dashed = structuredClone(model);
    dashed.hooks[dashed.hookChoice] = dashed.hooks[dashed.hookChoice].replace(' dopo', ' – dopo');
    const parsed = parseModelScript(JSON.stringify(dashed)).value;
    expect(parsed.scenes[0].say).toMatch(/, dopo/u);
    expect(parsed.scenes[0].say).not.toMatch(/\s[-–—|]\s/u);
    expect(checkHooks(parsed.hooks, parsed.hookChoice, scriptOf(parsed))).toEqual([]);
  });

  it('say and card agree on the big number', () => {
    const verdict = check((m) => { m.scenes[1].show.value = 4500; });
    expect(verdict.errors.join('\n')).toMatch(/lo schermo mostra «4500 CHF».*non dice 4500|non compare nella fonte/);
  });

  it('a script that lists no, or wrong, hooks is rejected', () => {
    expect(checkHooks(undefined, undefined, scriptOf(model))).toEqual(['servono esattamente 3 ganci scritti prima del copione (campo «hooks»)']);
    expect(checkHooks(['a', 'b', 'c'], 5, scriptOf(model))).toEqual(['«hookChoice» deve essere 0, 1 o 2']);
    expect(checkHooks(['a', 'b', 'c'], 0, scriptOf(model)).join(' ')).toMatch(/gancio scelto/);
    expect(checkHooks(['uno due', 'uno due', 'tre'], 0, scriptOf(model)).join(' ')).toMatch(/diversi tra loro/);
  });
});

/**
 * A fake reviewer. By default every claim is «sostenuta», with a literal passage of the source as its quotation;
 * `claim(n, claimText)` and `hook(g)` override single verdicts. It records what it was shown.
 */
function fakeReviewer(source: { text: string }, { claim = () => null, hook = () => null, raw = null }: { claim?: (n: number, text: string) => object | null; hook?: (g: number) => object | null; raw?: string[] | null } = {}) {
  const passage = source.text.split(/\n+/).find((l) => l.length > 40)!.slice(0, 90);
  const seen: { content: string }[][] = [];
  const queue = raw ? [...raw] : null;
  const verify = vi.fn(async (messages: { content: string }[]) => {
    seen.push(messages);
    if (queue) return queue.shift() ?? queue[0];
    const user = messages[1].content;
    const claims = [...user.matchAll(/^\s*\[(\d+)\] \((?:voce|card)\) (.*)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2] }));
    const hooks = [...user.matchAll(/^\[G(\d)\] /gm)].map((m) => Number(m[1]));
    return JSON.stringify({
      affermazioni: claims.map((c) => ({ n: c.n, verdetto: 'sostenuta', citazione: passage, correzione: '', ...(claim(c.n, c.text) ?? {}) })),
      ganci: hooks.map((g) => ({ g, verdetto: 'sostenuta', citazione: passage, concretezza: 2, posta: 2, sorpresa: 2, ...(hook(g) ?? {}) })),
    });
  });
  return { verify, seen, passage };
}

describe('meaning check: which sentences are claims', () => {
  const { model } = promptExample();
  const script = scriptOf(model);

  it('splits sentences without breaking «art. 9» or decimals', () => {
    expect(splitSentences('Vale l\'art. 9 della legge. Costa 487,20 franchi. Poi basta.')).toEqual(["Vale l'art. 9 della legge.", 'Costa 487,20 franchi.', 'Poi basta.']);
  });

  it('leaves out questions, invitations to follow and the closing scene, deterministically', () => {
    expect(isFactualSentence('Hai già la bici elettrica?')).toBe(false);
    expect(isFactualSentence('Seguimi per capire quali bonus non perdere.')).toBe(false);
    expect(isFactualSentence('Leggi l\'articolo completo sul sito.')).toBe(false);
    expect(isFactualSentence('Trovi il link in bio.')).toBe(false);
    expect(isFactualSentence('Il bonus vale 450 franchi.')).toBe(true);
    const claims = extractClaims(script);
    const types = new Set(claims.map((c: { scene: number }) => script.scenes[c.scene - 1].type));
    expect(types.has('follow')).toBe(false);
    expect(types.has('outro')).toBe(false);
    expect(claims.every((c: { text: string }) => !c.text.endsWith('?'))).toBe(true);
  });

  it('numbers the sentences of the voice AND the statements of the cards', () => {
    const claims = extractClaims(script);
    expect(claims.map((c: { n: number }) => c.n)).toEqual(claims.map((_: unknown, i: number) => i + 1));
    expect(claims.some((c: { channel: string }) => c.channel === 'voce')).toBe(true);
    expect(claims.some((c: { channel: string; text: string }) => c.channel === 'card' && /450/.test(c.text))).toBe(true);
  });
});

describe('meaning check: the reviewer\'s answer', () => {
  const { source, model } = promptExample();
  const script = scriptOf(model);
  const claims = extractClaims(script);
  const hooks = model.hooks;

  it('is asked with the source, the numbered claims and the three hooks — and nothing of the writer\'s work', () => {
    const messages = buildMeaningMessages({ prompt: loadMeaningPrompt(), source, claims, hooks, script });
    expect(messages).toHaveLength(2);
    expect(messages[1].content).toContain('FONTE:');
    expect(messages[1].content).toContain(`SCENA ${claims[0].scene}`);
    expect(messages[1].content).toContain('  [1] (');
    expect(messages[1].content).toContain('CONTESTO (voce): ');
    expect(messages[1].content).toContain('[G2] ');
    expect(messages[1].content).not.toContain('"summary"');
    expect(messages[1].content).not.toContain('hookChoice');
    const prompt = loadMeaningPrompt();
    for (const word of ['sostenuta', 'non sostenuta', 'condizione mancante', 'LETTERALE', 'concretezza', 'posta', 'sorpresa']) expect(prompt).toContain(word);
  });

  it('a quotation counts only if it is really in the source (normalised), and is not trivially short', () => {
    const text = 'Il bonus può arrivare a 450 franchi: la domanda va presentata entro il 31 ottobre 2027.';
    expect(quoteInSource('IL BONUS PUÒ ARRIVARE A 450 FRANCHI', text)).toBe(true);
    expect(quoteInSource('il bonus puo arrivare a 450   franchi', text)).toBe(true);
    expect(quoteInSource('il bonus arriva sempre a 450 franchi', text)).toBe(false);
    expect(quoteInSource('450 franchi', text)).toBe(false);
  });

  it('a valid literal quotation does not save a claim the reviewer calls «non sostenuta» (a negation turned round, for one)', () => {
    const text = 'La scelta è definitiva per tutta la durata dell’attività ininterrotta come frontaliere: non la riaprono il cambio di datore di lavoro o di Cantone, né la variazione del reddito.';
    const quote = 'non la riaprono il cambio di datore di lavoro o di Cantone';
    expect(quoteInSource(quote, text)).toBe(true);
    const claim = { n: 1, scene: 7, channel: 'voce', text: 'Cambiare datore di lavoro riapre la scelta sanitaria.' };
    const answer = (verdetto: string, citazione: string) => ({ n: 1, verdetto, citazione, correzione: 'Cambiare datore di lavoro non riapre la scelta.' });
    const ruled = (verdetto: string, citazione: string) => ruleOnMeaning({
      parsed: { claims: [answer(verdetto, citazione)], hooks: [] }, claims: [claim], source: { text },
    });
    // a real quotation and the verdict «non sostenuta»: refused, and the error goes back to the writer with the quotation
    const refused = ruled('non sostenuta', quote);
    expect(refused.claims[0].ok).toBe(false);
    expect(refused.errors).toHaveLength(1);
    expect(refused.errors[0]).toContain('Cambiare datore di lavoro riapre la scelta sanitaria.');
    expect(refused.errors[0]).toContain(`La fonte dice: «${quote}»`);
    expect(refused.errors[0]).toContain('non sostenuta');
    // the same for «condizione mancante»
    expect(ruled('condizione mancante', quote).errors).toHaveLength(1);
    // «sostenuta» with a made-up quotation is refused too; only «sostenuta» + a real quotation passes
    expect(ruled('sostenuta', 'Cambiare datore di lavoro riapre sempre la scelta sanitaria').errors[0]).toMatch(/la citazione data non è nella fonte/);
    expect(ruled('sostenuta', quote).errors).toEqual([]);
  });

  it('rejects a reply that is not JSON, lacks a claim, has an unknown verdict or no hook scores', () => {
    const ok = (extra = {}) => JSON.stringify({
      affermazioni: claims.map((c: { n: number }) => ({ n: c.n, verdetto: 'sostenuta', citazione: 'x', correzione: '' })),
      ganci: [0, 1, 2].map((g) => ({ g, verdetto: 'sostenuta', citazione: 'x', concretezza: 1, posta: 1, sorpresa: 1 })),
      ...extra,
    });
    expect(parseMeaningResponse(ok(), { claims, hooks }).value).toBeTruthy();
    expect(parseMeaningResponse('boh', { claims, hooks }).error).toMatch(/JSON/);
    expect(parseMeaningResponse(JSON.stringify({ affermazioni: [] }), { claims, hooks }).error).toMatch(/non ha risposto/);
    expect(parseMeaningResponse(ok({ affermazioni: claims.map((c: { n: number }) => ({ n: c.n, verdetto: 'forse', citazione: '' })) }), { claims, hooks }).error).toMatch(/verdetto non valido/);
    expect(parseMeaningResponse(ok({ ganci: [] }), { claims, hooks }).error).toMatch(/ganci/);
  });
});

function expectDiscovery(script: any, phrase: string, source: string) {
  expect(script.searchKeyword).toBe(phrase);
  expect(script.searchKeywordSource).toBe(source);
  expect(script.scenes[0].say.toLowerCase()).toContain(phrase.toLowerCase());
  expect(script.scenes[0].show.title.toLowerCase()).toContain(phrase.toLowerCase());
  expect(script.scenes.map((scene: any) => scene.say).join(' ').match(/\?/gu)).toHaveLength(1);
  for (const channel of ['instagram', 'tiktok'] as const) {
    const caption = buildExplainerCaption({ channel, script });
    expect(caption.split('\n')[0]).toBe(phrase);
    expect(caption.match(/#[\p{L}\p{N}_]+/gu)).toEqual(script.hashtags);
    expect(script.hashtags.length).toBeGreaterThanOrEqual(3);
    expect(script.hashtags.length).toBeLessThanOrEqual(4);
  }
}

describe('meaning check in the article loop', () => {
  const { source, raw, model } = promptExample();
  const candidates = [{ slug: 'alfa', path: '/articoli-frontaliere/alfa', title: 'alfa', views: 9 }];
  const run = (verify: unknown, generate = vi.fn(async () => raw), extra = {}) => buildArticleScript({
    candidates, recent: new Set(), day: '2026-12-16', fetchSource: async () => source, generate, verify, ...extra,
  } as never);

  it.each(['bonus bici', null])('carries the query or opening question through review and captions: %s', async (keyword) => {
    const edited = structuredClone(model);
    edited.hooks = ['Chi può perdere il bonus bici?', 'Bonus bici da 450 franchi: hai tempo fino al 31 ottobre?', 'Bonus bici dopo il 31 ottobre: perdi 450 franchi?'];
    edited.hookChoice = 0;
    edited.scenes[0].show.title = edited.hooks[0];
    edited.scenes.find((scene: any) => scene.type === 'steps').say = 'Se vivi fuori da Valdombra, devi lavorare in Comune almeno 8 mesi all’anno. Poi presenta la domanda.';
    edited.scenes.at(-1).say = 'Mandalo a chi cerca il bonus bici. Trovi tutti i requisiti sul sito.';
    edited.scenes.at(-1).show.question = 'Mandalo a chi cerca il bonus bici';
    edited.hashtags = ['Valdombra', 'bonusbici'];
    const query = vi.fn(async () => keyword);
    const result = await run(fakeReviewer(source).verify, vi.fn(async () => JSON.stringify(edited)), { topSearchQuery: query });
    expect(query).toHaveBeenCalledWith(candidates[0].path);
    expectDiscovery(result.script, keyword ?? edited.hooks[0], keyword ? 'gsc' : 'domanda');
  });

  it('a query two answers in a row cannot fit in the question gives way to the question, with no further call', async () => {
    const edited = structuredClone(model);
    edited.hooks = ['Chi può perdere il bonus bici?', 'Bonus bici da 450 franchi: hai tempo fino al 31 ottobre?', 'Bonus bici dopo il 31 ottobre: perdi 450 franchi?'];
    edited.hookChoice = 0;
    edited.scenes[0].show.title = 'Il bonus che scade';
    edited.scenes.find((scene: any) => scene.type === 'steps').say = 'Se vivi fuori da Valdombra, devi lavorare in Comune almeno 8 mesi all’anno. Poi presenta la domanda.';
    edited.scenes.at(-1).say = 'Mandalo a chi cerca il bonus bici. Trovi tutti i requisiti sul sito.';
    edited.scenes.at(-1).show.question = 'Mandalo a chi cerca il bonus bici';
    edited.hashtags = ['Valdombra', 'bonusbici'];
    const logs: string[] = [];
    const generate = vi.fn(async () => JSON.stringify(edited));
    const result = await run(fakeReviewer(source).verify, generate, { topSearchQuery: async () => 'contributo bicicletta comune', log: (line: string) => logs.push(line) });
    expect(generate).toHaveBeenCalledTimes(2); // the first answer may still be corrected towards the query
    expectDiscovery(result.script, edited.hooks[0], 'domanda');
    expect(logs.some((line) => line.includes('la query non entra nella domanda'))).toBe(true);
    expect(logs.join('\n')).not.toContain('contributo bicicletta comune'); // a search query is never printed
  });

  it('a script whose every claim is supported passes, with the verdicts kept for the record', async () => {
    const reviewer = fakeReviewer(source);
    const result = await run(reviewer.verify);
    expect(result.meaning.claims.length).toBeGreaterThan(8);
    expect(result.meaning.claims.every((c: { verdetto: string; citazione: string }) => c.verdetto === 'sostenuta' && c.citazione)).toBe(true);
    expect(result.meaning.modelCalls).toBe(2);
    expect(result.attempts[0].meaning.hooks).toHaveLength(3);
  });

  it.each([
    ['titolo breve', source.title, source.title],
    ['titolo lungo', 'Guida al rinnovo del permesso per chi lavora in Ticino prossimamente', 'Guida al rinnovo del permesso per chi lavora in Ticino…'],
    ['titolo Unicode al limite', '𠮷'.repeat(57), '𠮷'.repeat(57)],
    ['titolo Unicode senza spazi', '𠮷'.repeat(70), '𠮷'.repeat(56) + '…'],
  ])('emette una fonte valida per il kit con %s', async (_case, title, expected) => {
    const result = await run(fakeReviewer(source).verify, undefined, {
      fetchSource: async () => ({ ...source, title }),
    });
    expect(result.script.sourceUrl).toBe('https://frontaliereticino.ch/articoli-frontaliere/alfa/');
    expect(result.script.sourceLabel).toBe(`frontaliereticino.ch · ${expected}`);
    expect(validateExplainerScript(result.script).errors).toEqual([]);
  });

  it('the reviewer is a separate call from the writer\'s, and the writer\'s call never carries the verdicts of another script', async () => {
    const reviewer = fakeReviewer(source);
    const generate = vi.fn(async () => raw);
    await run(reviewer.verify, generate);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(reviewer.verify).toHaveBeenCalledTimes(1);
    expect(reviewer.verify.mock.calls[0][1]).toMatchObject({ purpose: 'verify' });
    expect((generate.mock.calls[0] as unknown[])[1]).toMatchObject({ purpose: 'write' });
  });

  it('«condizione mancante» goes back to the writer as an error of the same correction round, then passes', async () => {
    const answers = [
      (n: number, text: string) => (/450/.test(text) && n === 2 ? { verdetto: 'condizione mancante', citazione: 'x', correzione: 'Il tetto vale solo per chi ha la residenza nel comune.' } : null),
      () => null,
    ];
    let round = 0;
    const base = fakeReviewer(source, { claim: (n, t) => answers[Math.min(round, 1)](n, t) });
    const verify = vi.fn(async (m: { content: string }[], meta: object) => { const r = await base.verify(m, meta as never); round += 1; return r; });
    const writer: string[] = [];
    const generate = vi.fn(async (messages: { content: string }[]) => { writer.push(messages.at(-1)!.content); return raw; });
    const claims = extractClaims(scriptOf(model));
    expect(claims.find((c: { n: number }) => c.n === 2)).toBeTruthy();
    const result = await run(verify, generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(writer[1]).toMatch(/senso, scena \d+ \((?:voce|card)\): «.*» è condizione mancante/);
    expect(writer[1]).toMatch(/Correzione: Il tetto vale solo per chi ha la residenza/);
    expect(result.attempts.map((a: { ok: boolean }) => a.ok)).toEqual([false, true]);
  });

  it('a «sostenuta» verdict with an invented quotation counts as «non sostenuta»', async () => {
    const reviewer = fakeReviewer(source, { claim: (n) => (n === 3 ? { citazione: 'Il bonus si perde sempre dopo il primo anno di utilizzo.' } : null) });
    const generate = vi.fn(async () => raw);
    const failure = await run(reviewer.verify, generate, { maxArticles: 1 }).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(generate).toHaveBeenCalledTimes(4);
    const errors = (failure as ExplainerScriptError).attempts.flatMap((a: { errors: string[] }) => a.errors).join('\n');
    expect(errors).toMatch(/la citazione data non è nella fonte/);
  });

  it('a reviewer that is down means no video: the error is raised, nothing passes', async () => {
    const failure = await run(vi.fn(async () => { throw new Error('quota'); })).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect((failure as Error).message).toMatch(/revisore del senso non disponibile/);
  });

  it('an invalid reply is asked once more; a second invalid reply stops the video', async () => {
    const good = fakeReviewer(source);
    const calls = vi.fn()
      .mockResolvedValueOnce('non è json')
      .mockImplementation((m: { content: string }[], meta: object) => good.verify(m, meta as never));
    const result = await run(calls);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(result.meaning.modelCalls).toBe(3);
    const stuck = await run(vi.fn(async () => 'ancora no')).catch((e: Error) => e);
    expect(stuck).toBeInstanceOf(ExplainerScriptError);
    expect((stuck as Error).message).toMatch(/controllo del senso non riuscito/);
  });

  it('there is no video without a reviewer', async () => {
    const failure = await run(undefined).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect((failure as Error).message).toMatch(/controllo del senso non configurato/);
  });

  it('writing and reviewing are counted together against one ceiling', async () => {
    expect(MAX_MODEL_CALLS).toBe(24);
    const reviewer = fakeReviewer(source, { claim: () => ({ verdetto: 'non sostenuta', citazione: '', correzione: 'no' }) });
    const generate = vi.fn(async () => raw);
    const failure = await run(reviewer.verify, generate, { maxModelCalls: 5 }).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect((failure as Error).message).toMatch(/tetto di invocazioni del modello raggiunto \(5\)/);
    expect(generate.mock.calls.length + reviewer.verify.mock.calls.length).toBe(5);
  });

  it('the reviewer picks the best supported hook: concrete, something to win or lose, surprising', async () => {
    const better = 1; // «Perdi 450 franchi se aspetti il 31 ottobre.» (the writer chose 2)
    expect(model.hookChoice).not.toBe(better);
    const reviewer = fakeReviewer(source, { hook: (g) => (g === better ? { concretezza: 3, posta: 3, sorpresa: 3 } : g === model.hookChoice ? { concretezza: 0, posta: 1, sorpresa: 0 } : null) });
    const hooks = [...model.hooks];
    hooks[better] = `  ${hooks[better].replace('450 franchi', '450  franchi\n')}  `;
    const wrongOpening = JSON.stringify({ ...model, hooks, scenes: [{ ...model.scenes[0], say: 'testo da ignorare' }, ...model.scenes.slice(1)] });
    const result = await run(reviewer.verify, vi.fn(async () => wrongOpening));
    expect(result.attempts[0].errors).toEqual([]);
    expect(result.hooks).toMatchObject({ choice: better, swapped: true });
    expect(result.script.scenes[0].say).toBe(model.hooks[better]);
    expect(result.script.scenes[0].show.title).toBe(model.hooks[better]);
    expect(result.meaning.hookChoice).toMatchObject({ writer: model.hookChoice, final: better, swapped: true });
  });

  it('a better-scored hook that breaks the hook rules once swapped in (no stakes) is skipped', async () => {
    const reviewer = fakeReviewer(source, { hook: (g) => (g === 0 ? { concretezza: 3, posta: 3, sorpresa: 3 } : null) }); // «Il bonus bici non è per tutti.»
    const result = await run(reviewer.verify);
    expect(result.hooks.choice).not.toBe(0);
    expect(result.script.scenes[0].say).not.toBe(model.hooks[0]);
  });

  it('a hook the source does not support is never chosen, whatever its score', async () => {
    const bait = (model.hookChoice + 1) % 3;
    const reviewer = fakeReviewer(source, { hook: (g) => (g === bait ? { verdetto: 'non sostenuta', concretezza: 3, posta: 3, sorpresa: 3 } : null) });
    const result = await run(reviewer.verify);
    expect(result.hooks.choice).not.toBe(bait);
  });

  it('a tie keeps the writer\'s own hook', async () => {
    const result = await run(fakeReviewer(source).verify);
    expect(result.hooks).toMatchObject({ choice: model.hookChoice, swapped: false });
    expect(result.script.scenes[0].say).toBe(model.hooks[model.hookChoice]);
  });

  it('when the writer\'s hook is not supported the video opens with a supported one, with no correction round', async () => {
    const reviewer = fakeReviewer(source, {
      claim: (n, text) => (n === 1 || text === model.hooks[model.hookChoice] ? { verdetto: 'non sostenuta', citazione: '', correzione: 'no' } : null),
      hook: (g) => (g === model.hookChoice ? { verdetto: 'non sostenuta' } : null),
    });
    const generate = vi.fn(async () => raw);
    const result = await run(reviewer.verify, generate);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.hooks.swapped).toBe(true);
    expect(result.hooks.choice).not.toBe(model.hookChoice);
  });
});

describe('article selection, correction rounds and fall-through', () => {
  const { source, raw, model } = promptExample();
  const reviewer = fakeReviewer(source);
  const verify = reviewer.verify;
  const candidates = ['alfa', 'beta', 'gamma', 'delta'].map((slug, i) => ({ slug, path: `/articoli-frontaliere/${slug}`, title: slug, views: 100 - i }));
  const fetchSource = async () => source;
  const invented = JSON.stringify({ ...model, scenes: model.scenes.map((s: any, i: number) => (i === 1 ? { ...s, say: 'Il bonus vale 77 franchi. Lo puoi chiedere una sola volta ogni 5 anni.', show: { ...s.show, value: 77 } } : s)) });

  it('writes the script of the best article that was not used in the last 30 days', async () => {
    const generate = vi.fn(async () => raw);
    const result = await buildArticleScript({ candidates, recent: new Set(['alfa']), day: '2026-12-16', fetchSource, generate, verify });
    expect(result.pick.slug).toBe('beta');
    expect(result.script.sourceUrl).toBe('https://frontaliereticino.ch/articoli-frontaliere/beta/');
    expect(result.script.kind).toBe('article');
    expect(result.hooks.choice).toBe(2);
    expect(result.hooks.options).toHaveLength(3);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('corrects an invented number with the error sent back, then accepts', async () => {
    const answers = [invented, raw];
    const seen: string[] = [];
    const generate = vi.fn(async (messages: { content: string }[]) => {
      seen.push(messages.at(-1)!.content);
      return answers.shift()!;
    });
    const result = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate, verify });
    expect(result.pick.slug).toBe('alfa');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(seen[1]).toMatch(/77/);
    expect(result.attempts.map((a: { ok: boolean }) => a.ok)).toEqual([false, true]);
  });

  it('gives an article at most 3 corrections, then moves to the next one in the ranking', async () => {
    const calls: string[] = [];
    const generate = vi.fn(async (_m: unknown, meta: { slug: string }) => {
      calls.push(meta.slug);
      return meta.slug === 'alfa' ? invented : raw;
    });
    const result = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate, verify });
    expect(calls).toEqual(['alfa', 'alfa', 'alfa', 'alfa', 'beta']);
    expect(result.pick.slug).toBe('beta');
  });

  it('gives two more corrections to an article with one error left that each answer changes', async () => {
    const inventedAs = (value: number) => invented.replaceAll('77', String(value));
    const answers = [inventedAs(71), inventedAs(72), inventedAs(73), inventedAs(74), inventedAs(75), raw];
    const generate = vi.fn(async () => answers.shift()!);
    const result = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate, verify });
    expect(result.pick.slug).toBe('alfa');
    expect(generate).toHaveBeenCalledTimes(6);
    // and never more than two
    let value = 60;
    const calls: string[] = [];
    await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, verify,
      generate: async (_m: unknown, meta: { slug: string }) => { calls.push(meta.slug); value += 1; return meta.slug === 'alfa' ? inventedAs(value) : raw; } });
    expect(calls).toEqual([...Array(6).fill('alfa'), 'beta']);
    // the ceiling of model calls does not move: with four left at most one more round starts, and none below
    calls.length = 0;
    const tight = { candidates: candidates.slice(0, 1), recent: new Set(), day: '2026-12-16', fetchSource, verify,
      generate: async (_m: unknown, meta: { slug: string }) => { calls.push(meta.slug); value += 1; return inventedAs(value); } };
    await buildArticleScript({ ...tight, maxModelCalls: 8 }).catch((e) => e);
    expect(calls).toHaveLength(5);
    calls.length = 0;
    await buildArticleScript({ ...tight, maxModelCalls: 7 }).catch((e) => e);
    expect(calls).toHaveLength(4);
  });

  it('stops after 3 articles and raises an error: nothing unverified is ever returned', async () => {
    const generate = vi.fn(async () => invented);
    const failure = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate, verify }).catch((e) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(generate).toHaveBeenCalledTimes(12);
    expect(failure.message).toMatch(/alfa, beta, gamma/);
    expect(failure.message).not.toMatch(/delta/);
  });

  it('skips an unreadable article without using one of the three tries', async () => {
    const generate = vi.fn(async () => raw);
    const result = await buildArticleScript({
      candidates, recent: new Set(), day: '2026-12-16', generate, verify,
      fetchSource: async (pick: { slug: string }) => (pick.slug === 'alfa' ? null : source),
    });
    expect(result.pick.slug).toBe('beta');
  });

  it('errors out when every candidate was used already', async () => {
    await expect(buildArticleScript({
      candidates, recent: new Set(candidates.map((c) => c.slug)), day: '2026-12-16', fetchSource, generate: async () => '{}', verify,
    })).rejects.toThrow(/nessun articolo candidato/);
  });

  it('errors out, without trying other articles, when no model is available', async () => {
    const generate = vi.fn(async () => { throw new Error('no provider'); });
    await expect(buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate, verify })).rejects.toThrow(/nessun modello/);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

// ───────────────────────── job ─────────────────────────

const jobRecord = (n: number, extra: Record<string, unknown> = {}) => ({
  slug: `job-${n}`,
  title: `Titolo ${n}`,
  titleByLocale: { it: ['Operatore di produzione 80-100%', 'Impiegata amministrativa', 'Magazziniere/a (m/f/d)', 'Compliance Officer', 'Aiuto cucina'][n % 5] },
  company: `Azienda ${String.fromCharCode(65 + n)} SA`,
  addressLocality: ['Lugano', 'Mendrisio', 'Bellinzona', 'Chiasso', 'Locarno'][n % 5],
  salarySource: 'estimated',
  baseSalary: { currency: 'CHF', value: { unitText: 'YEAR', minValue: 50000 + n, maxValue: 70000 } },
  ...extra,
});
const pickOf = (n: number, views = 400 - n * 10) => ({ slug: `job-${n}`, path: `/lavoro-ticino/job-${n}`, views });
const describeAll = (extra: (n: number) => Record<string, unknown> = () => ({})) => [0, 1, 2, 3, 4].map((n) => describeJob(pickOf(n), jobRecord(n, extra(n)))!);
const ALL_TEXT = (script: any) => script.scenes.flatMap((s: any) => [s.say, JSON.stringify(s.show)]).join('\n');

describe('job: a short, neutral role', () => {
  it('drops contests, spontaneous applications, employers and the workload', () => {
    expect(shortJobRole('Concorso generale 2026 Aiuto cucina presso l’Ufficio della refezione')?.role).toBe('aiuto cucina');
    expect(shortJobRole('Operatore di produzione 80-100%')?.role).toBe('operatore di produzione');
    expect(shortJobRole('Infermiere/a al 60%')?.role).toBe('infermiere');
    expect(shortJobRole('Candidature spontanee per stage durante e post-studi universitari')).toBeNull();
    expect(shortJobRole('Candidatura spontanea - Svizzera')).toBeNull();
    expect(shortJobRole('Concorso generale 2026')).toBeNull();
  });

  it('is at most 6 words, never ending on a preposition', () => {
    const role = shortJobRole('Responsabile della comunicazione e delle relazioni esterne del cantone')!.role;
    expect(role.split(' ').length).toBeLessThanOrEqual(6);
    expect(role).not.toMatch(/\b(?:e|di|del|della|delle|dei)$/);
  });

  it('pairs a feminine title with its masculine one and never builds «un» on it', () => {
    const role = shortJobRole('Impiegata amministrativa')!;
    expect(role.neutral).toBe('impiegata o impiegato amministrativo');
    expect(role.masculine).toBe(false);
    expect(shortJobRole('Operatore di produzione')!.masculine).toBe(true);
    expect(shortJobRole('Compliance Officer')!.masculine).toBe(false);
  });

  it('cuts whole words with no ellipsis', () => {
    expect(firstWords('Customer Service Transport Specialist e Planner', 4)).toBe('Customer Service Transport Specialist');
    expect(firstWords('Responsabile di', 2)).toBe('Responsabile');
  });
});

describe('job script', () => {
  it('normalizza il markup delle offerte preservando i fatti', () => {
    const ranked = describeAll((n) => ({
      titleByLocale: { it: n === 0 ? '<b>Operatore</b>' : 'Operatore' },
      ...(n === 0 ? { salarySource: 'reported', baseSalary: { currency: 'CHF', value: { unitText: 'YEAR', minValue: 65000, maxValue: 65000 } } } : {}),
      ...(n === 4 ? { company: 'Laboratorio Tecnico Specializzato', addressLocality: '&lt;b&gt;Locarno&lt;/b&gt;' } : {}),
    }));
    const salary = buildJobScript({ items: ranked, day: '2026-12-21', discovery: true });
    expect(validateExplainerScript(salary.script).errors).toEqual([]);
    expect(ALL_TEXT(salary.script)).toContain('Locarno');
    expect(ALL_TEXT(salary.script)).toContain('65');
    const plain = describeAll((n) => n === 0 ? { company: '<b>Comune</b> di Chiasso', addressLocality: 'Chiasso' } : {});
    const document = buildJobScript({ items: plain, day: '2026-12-21' });
    expect(validateExplainerScript(document.script).errors).toEqual([]);
    expect(ALL_TEXT(document.script)).toContain('Comune di Chiasso');
    const clean = describeJob(pickOf(0), jobRecord(0, { company: 'Comune<!-- commento --> di <b>Chiasso</b>', addressLocality: 'Chiasso' }))!;
    expect(clean.spokenCompany).toBe('Comune di Chiasso');
    const comparison = describeJob(pickOf(0), jobRecord(0, { company: 'Azienda 3 < 5 SA' }))!;
    expect(comparison.company).toBe('Azienda 3 < 5 SA');
  });
  const items = describeAll();

  it('validates the municipal employer in the job-2026-12-19 document scene', () => {
    const ranked = describeAll((n) => (n === 0 ? {
      titleByLocale: { it: 'Educatore' },
      company: 'Comune di Chiasso',
      addressLocality: 'Chiasso',
    } : {}));
    const built = buildJobScript({ items: ranked, day: '2026-12-19' });
    expect(built.script.scenes[2]).toMatchObject({
      type: 'document',
      say: expect.stringContaining('Comune di Chiasso cerca un educatore.'),
    });
    expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
  });

  it('is a deterministic countdown that passes the structure and the fact validators', () => {
    const first = buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' });
    const again = buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' });
    expect(again.script).toEqual(first.script);
    expect(first.script.kind).toBe('job');
    expect(first.script.scenes[0].type).toBe('hook');
    expect(first.script.scenes.at(-1).type).toBe('outro');
    expect(validateScriptStructure(first.script).errors).toEqual([]);
    expect(validateScriptFacts(first.script, first.factsSheet, { allowedNumbers: first.allowedNumbers }).errors).toEqual([]);
  });

  it('shows the whole countdown in one ranking card, 1..5, with a voice that counts 5 → 1', () => {
    const { script } = buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' });
    const rankings = script.scenes.filter((s: any) => s.type === 'ranking');
    expect(rankings).toHaveLength(1);
    expect(rankings[0].show.items.map((i: any) => i.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(rankings[0].say.indexOf('Quinto')).toBeLessThan(rankings[0].say.indexOf('Primo'));
    expect(rankings[0].say.split(/\s+/).length).toBeLessThanOrEqual(48);
  });

  it('speaks short roles: no «/a», no «(m/f/d)», no «presso», no percentages, no «offerto da»', () => {
    const text = ALL_TEXT(buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' }).script);
    expect(text).not.toMatch(/\/a|\(m\/f\/d\)|presso|per cento|%|offerto da/);
  });

  it('never shows an ellipsis or a trailing separator', () => {
    const text = JSON.stringify(buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' }).script.scenes.map((s: any) => s.show));
    expect(text).not.toMatch(/…|\.\.\.| ·"/);
  });

  it('a recap row is at most 4 words', () => {
    const recap = buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' }).script.scenes.find((s: any) => s.type === 'recap');
    expect(recap.show.rows).toHaveLength(3);
    for (const row of recap.show.rows) expect(row.text.split(' ').length).toBeLessThanOrEqual(4);
  });

  it('a feminine title is never wrapped in a sentence that needs the masculine', () => {
    const { script } = buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' });
    const text = ALL_TEXT(script);
    expect(text).not.toMatch(/cerca un impiegata|un impiegata|offerto/);
  });

  it('never speaks a salary that is only an estimate, nor a missing one', () => {
    expect(reportedYearlySalary(jobRecord(1))).toBeNull();
    expect(reportedYearlySalary(jobRecord(1, { baseSalary: undefined, salarySource: 'reported' }))).toBeNull();
    const { script } = buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' });
    expect(ALL_TEXT(script)).not.toMatch(/stipendio|franchi|CHF/i);
  });

  it('never speaks a figure below the yearly floor: a monthly pay marked as yearly', () => {
    const yearly = (minValue: number, maxValue: number) => jobRecord(1, { salarySource: 'reported', baseSalary: { currency: 'CHF', value: { unitText: 'YEAR', minValue, maxValue } } });
    expect(MIN_SPOKEN_YEARLY_CHF).toBe(TICINO_MIN_ANNUAL_CHF);
    expect(reportedYearlySalary(yearly(5000, 5000))).toBeNull();
    expect(reportedYearlySalary(yearly(4200, 64000))).toBeNull();
    expect(reportedYearlySalary(yearly(TICINO_MIN_ANNUAL_CHF, 64000))).toEqual({ min: TICINO_MIN_ANNUAL_CHF, max: 64000 });
  });

  it('a reported salary is the hook: rounded DOWN to the thousand and always «fino a»', () => {
    const salaried = describeAll((n) => (n === 2 ? { salarySource: 'reported', baseSalary: { currency: 'CHF', value: { unitText: 'YEAR', minValue: 41834, maxValue: 64005 } } } : {}));
    const built = buildJobScript({ items: salaried, day: '2026-12-16', viewsSource: 'ga4-yesterday' });
    const hook = built.script.scenes[0];
    expect(hook.say).toMatch(/64 mila franchi/);
    expect(hook.say).toMatch(/fino a|più alto arriva fino a/);
    const number = built.script.scenes[1];
    expect(number.type).toBe('number');
    expect(number.show).toMatchObject({ value: 64000, unit: 'CHF' });
    expect(number.say).toMatch(/fino a 64 mila franchi/);
    expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
    expect(ALL_TEXT(built.script)).not.toMatch(/64005|41834/);
  });

  it('says «ieri» only for yesterday\'s GA4 views', () => {
    const ga4 = ALL_TEXT(buildJobScript({ items, day: '2026-12-16', viewsSource: 'ga4-yesterday' }).script);
    const popularity = ALL_TEXT(buildJobScript({ items, day: '2026-12-16', viewsSource: 'popularity' }).script);
    expect(ga4).toMatch(/ieri/);
    expect(popularity).not.toMatch(/ieri|di oggi|stamattina/);
    expect(popularity).toMatch(/sul (?:nostro )?sito/);
    expect(buildJobScript({ items, day: '2026-12-16', viewsSource: 'popularity' }).script.scenes.some((s: any) => s.type === 'number')).toBe(false);
  });

  it('rotates at least 8 hooks (with and without a salary) on a stable hash of the day', () => {
    expect(rotationIndex('2026-12-16', 'job-hook', 8)).toBe(rotationIndex('2026-12-16', 'job-hook', 8));
    const days = Array.from({ length: 120 }, (_, d) => `2026-${String(1 + Math.floor(d / 28)).padStart(2, '0')}-${String(1 + (d % 28)).padStart(2, '0')}`);
    const plain = new Set(days.map((day) => buildJobScript({ items, day, viewsSource: 'ga4-yesterday' }).script.scenes[0].say));
    expect(plain.size).toBeGreaterThanOrEqual(8);
    const salaried = describeAll((n) => (n === 0 ? { salarySource: 'reported', baseSalary: { currency: 'CHF', value: { unitText: 'YEAR', minValue: 50000, maxValue: 64005 } } } : {}));
    const withSalary = new Set(days.map((day) => buildJobScript({ items: salaried, day, viewsSource: 'ga4-yesterday' }).script.scenes[0].say));
    expect(withSalary.size).toBeGreaterThanOrEqual(8);
  });

  it('every day of the rotation passes both validators and the kit limits', () => {
    for (let d = 1; d <= 28; d += 1) {
      const day = `2026-11-${String(d).padStart(2, '0')}`;
      const built = buildJobScript({ items, day, viewsSource: 'ga4-yesterday' });
      expect(validateScriptStructure(built.script).errors, day).toEqual([]);
      expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors, day).toEqual([]);
    }
  });

  it('every day of the rotation stays inside the story limit (at most 135 spoken words, one config file)', () => {
    for (const viewsSource of ['ga4-yesterday', 'popularity']) {
      for (let d = 1; d <= 30; d += 1) {
        const day = `2026-11-${String(d).padStart(2, '0')}`;
        const words = scriptWordCount(buildJobScript({ items, day, viewsSource }).script);
        expect(words, `${day} ${viewsSource}`).toBeLessThanOrEqual(VIDEO_LIMITS.spokenWords.max);
        expect(words, `${day} ${viewsSource}`).toBeGreaterThanOrEqual(VIDEO_LIMITS.spokenWords.min);
      }
    }
  });

  // 2026-12-23: 135 words of long roles and employers came out at 59.7 s and the video was not built.
  it('keeps the job script of long roles and employers within its own cap, with the facts said', () => {
    const long = items.map((item) => ({ ...item, role: `${item.role} per la manutenzione degli impianti`, spokenCompany: `${item.spokenCompany} Servizi Generali del Ticino` }));
    for (const discovery of [false, true]) {
      for (let d = 1; d <= 30; d += 1) {
        const day = `2026-11-${String(d).padStart(2, '0')}`;
        const { script } = buildJobScript({ items: long, day, viewsSource: 'ga4-yesterday', discovery });
        const say = (type: string) => script.scenes.find((scene) => scene.type === type)!.say;
        expect(scriptWordCount(script), `${day} ${discovery}`).toBeLessThanOrEqual(VIDEO_LIMITS.jobMaxSpokenWords);
        expect(scriptWordCount(script), `${day} ${discovery}`).toBeGreaterThanOrEqual(VIDEO_LIMITS.spokenWords.min);
        expect(validateScriptStructure(script).errors, `${day} ${discovery}`).toEqual([]);
        for (const item of long.slice(0, 5)) expect(say('ranking')).toContain(item.role);
        expect(say('follow')).toMatch(/[Ss]egui il profilo/);
      }
    }
  });

  it('invites to the site once, and takes a tighter word cap when the run asks for one', () => {
    let shrunk = 0;
    for (const discovery of [false, true]) {
      for (let d = 1; d <= 30; d += 1) {
        const day = `2026-11-${String(d).padStart(2, '0')}`;
        const { script } = buildJobScript({ items, day, viewsSource: 'ga4-yesterday', discovery });
        const spoken = script.scenes.map((scene) => scene.say).join(' ');
        expect(spoken.match(/(?:[Tt]rovi[^.]*|complete sono) sul sito/gu)?.length ?? 0, `${day} ${discovery}`).toBeLessThanOrEqual(1);
        const tight = buildJobScript({ items, day, viewsSource: 'ga4-yesterday', discovery, maxSpokenWords: VIDEO_LIMITS.spokenWords.min });
        expect(scriptWordCount(tight.script), `${day} ${discovery}`).toBeLessThanOrEqual(scriptWordCount(script));
        if (scriptWordCount(tight.script) < scriptWordCount(script)) shrunk += 1;
      }
    }
    expect(shrunk).toBeGreaterThan(0);
  });

  it('cuts redundant phrases one at a time, cheapest first, and only as many as needed', () => {
    const scenes = () => [
      { type: 'document', say: 'Azienda cerca un tecnico. È il più visto ieri. Lo trovi sul sito.' },
      { type: 'follow', say: 'Salvalo e segui il profilo per le nuove offerte di lavoro. Domani una nuova classifica.' },
      { type: 'recap', say: 'In breve, il podio: tecnico, cuoco e autista.' },
      { type: 'outro', say: 'Mandalo a chi cerca lavoro. Trovi le offerte sul sito.' },
    ];
    const words = (list: { say: string }[]) => list.reduce((sum, scene) => sum + scene.say.split(/\s+/).length, 0);
    const full = words(scenes());

    const one = scenes();
    shortenJobScenes(one, { max: full - 1, min: 0 });
    expect(one[0].say).toBe('Azienda cerca un tecnico. Lo trovi sul sito.');
    expect(one.slice(1)).toEqual(scenes().slice(1));

    const all = scenes();
    shortenJobScenes(all, { max: 0, min: 0 });
    expect(all.map((scene) => scene.say)).toEqual([
      'Azienda cerca un tecnico.',
      'Salvalo e segui il profilo.',
      'Il podio: tecnico, cuoco e autista.',
      'Mandalo a chi cerca lavoro.',
    ]);

    const floor = scenes();
    shortenJobScenes(floor, { max: 0, min: full });
    expect(floor).toEqual(scenes());
  });

  it('shortens the courtesy invitation of a standard day and the recap without names', () => {
    const scenes = [
      { type: 'follow', say: 'Cerchi lavoro oltreconfine? Segui il profilo, ogni giorno una nuova classifica.' },
      { type: 'recap', say: 'In breve, ecco il podio da ricordare.' },
    ];
    shortenJobScenes(scenes, { max: 0, min: 0 });
    expect(scenes.map((scene) => scene.say)).toEqual(['Segui il profilo: ogni giorno le offerte più viste.', 'Ecco il podio.']);
  });

  it('needs at least three jobs', () => {
    expect(() => buildJobScript({ items: items.slice(0, 2), day: '2026-12-16' })).toThrow(/almeno 3/);
  });
});

describe('job: spontaneous applications never reach the podium', () => {
  it('describeJob returns null for them', () => {
    expect(describeJob(pickOf(1), jobRecord(1, { titleByLocale: { it: 'Candidature spontanee per stage presso l\'Amministrazione cantonale' } }))).toBeNull();
    expect(describeJob(pickOf(1), jobRecord(1, { titleByLocale: { it: 'Concorso generale 2026' } }))).toBeNull();
    expect(describeJob(pickOf(1), jobRecord(1))).not.toBeNull();
  });
});

// ───────────────────────── border ─────────────────────────

const NAMES: Record<string, string> = {
  'chiasso-brogeda': 'Chiasso Brogeda',
  'san-pietro': 'San Pietro (Clivio-Stabio)',
  gaggiolo: 'Gaggiolo (Cantello-Stabio)',
  'ponte-tresa': 'Ponte Tresa',
  'bizzarone-novazzano': 'Bizzarone Novazzano',
  'ronago-novazzano': 'Ronago Novazzano',
};
const WORKING_DAYS = ['2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16'];
const WEEKEND = ['2026-12-12', '2026-12-13'];

/** A history directory: each crossing is `{ utcHour: [avg, max] }`, one reading per day. */
function historyDir(crossings: Record<string, Record<number, [number, number]>>, { samples = 1, days = [...WORKING_DAYS, ...WEEKEND], weekend = { avg: 40, max: 60 }, attested = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'border-hours-'));
  for (const day of days) {
    const perCrossing: Record<string, unknown[]> = {};
    for (const [slug, hours] of Object.entries(crossings)) {
      perCrossing[slug] = Array.from({ length: 24 }, (_, h) => {
        if (!hours[h]) return null;
        const isWeekend = WEEKEND.includes(day);
        const [avg, max] = isWeekend ? [weekend.avg, weekend.max] : hours[h];
        return { min: 0, avg, max, samples, ...(attested ? { waitQuality: 'live' } : {}) };
      });
    }
    fs.writeFileSync(path.join(dir, `${day}.json`), JSON.stringify({ date: day, perCrossing }));
  }
  return dir;
}

/** UTC hours: 7 = 8:00 Zurich in winter; 15 = 16:00. */
const BUSY_WEEK = {
  'chiasso-brogeda': { 5: [0, 0], 6: [0.5, 2], 7: [5.4, 11], 11: [0.4, 2], 14: [2, 6], 15: [3.2, 8], 16: [4.8, 8] },
  'san-pietro': { 5: [0, 0], 7: [2, 5], 14: [1.6, 5], 15: [5, 8], 16: [5, 8], 17: [1.8, 4] },
  gaggiolo: { 5: [0, 0], 7: [1.8, 4], 14: [1.6, 5], 15: [4.8, 8], 16: [4.8, 8], 17: [1.8, 4] },
  'ponte-tresa': { 5: [2.2, 6], 11: [0.2, 1], 14: [0.6, 2], 17: [0.4, 1] },
  'bizzarone-novazzano': { 6: [2.4, 6], 11: [0, 0], 14: [1, 2] },
  'ronago-novazzano': { 6: [0.6, 2], 14: [0.2, 1] },
};
const input = (hourly: unknown[], extra = {}) => ({
  hourly,
  displayName: (slug: string) => NAMES[slug] ?? slug,
  pagePath: (slug: string) => `/traffico-dogane/${slug}/oggi/`,
  weekStart: '2026-12-10',
  weekEnd: '2026-12-16',
  ...extra,
});
const rank = (dir: string) => buildHourlyRanking({ historyDir: dir, todayIso: '2026-12-17', include: (slug: string) => slug in NAMES });

describe('border hours: UTC history → Zurich working hours', () => {
  it('converts the UTC hour of a cell to Zurich time, winter and summer', () => {
    expect(zurichHour('2026-12-10', 7)).toMatchObject({ hour: 8, weekday: 4 });
    expect(zurichHour('2026-07-10', 7)).toMatchObject({ hour: 9, weekday: 5 });
    expect(zurichHour('2026-12-10', 23)).toMatchObject({ hour: 0, weekday: 5, date: '2026-12-11' });
  });

  it('the return to winter time (end of October) does not move the peak or invent an hour', () => {
    // 2026-10-25, a Sunday: 00:00 UTC is 02:00 summer time, 01:00 UTC is 02:00 winter time: the same local hour twice
    expect(zurichHour('2026-10-25', 0)).toMatchObject({ hour: 2, weekday: 7 });
    expect(zurichHour('2026-10-25', 1)).toMatchObject({ hour: 2, weekday: 7 });
    expect(zurichHour('2026-10-25', 2)).toMatchObject({ hour: 3, weekday: 7 });
    expect(zurichHour('2026-10-23', 6)).toMatchObject({ hour: 8 }); // still summer time
    expect(zurichHour('2026-10-26', 7)).toMatchObject({ hour: 8 }); // winter time: an hour later in UTC
    // a peak at 08:00 local every working day: UTC 6 before the change, UTC 7 after; the doubled 02:00 of the Sunday
    // (and everything else that Sunday) is weekend and never counts
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'border-dst-'));
    const cell = (avg: number) => ({ min: 0, avg, max: avg + 2, samples: 3, waitQuality: 'live' });
    const day = (date: string, cells: Record<number, number>) => {
      const hours = Array.from({ length: 24 }, (_, h) => (cells[h] === undefined ? null : cell(cells[h])));
      fs.writeFileSync(path.join(dir, `${date}.json`), JSON.stringify({ date, perCrossing: { gaggiolo: hours } }));
    };
    day('2026-10-23', { 6: 5, 11: 1 });                // Friday, summer time: 08:00 and 13:00
    day('2026-10-24', { 6: 30 });                      // Saturday
    day('2026-10-25', { 0: 40, 1: 40, 6: 40, 7: 40 }); // Sunday of the change: two 02:00 cells, all weekend
    for (const date of ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29']) day(date, { 7: 5, 12: 1 }); // winter time
    const [first] = buildHourlyRanking({ historyDir: dir, todayIso: '2026-10-30' });
    expect(first.worst).toMatchObject({ hour: 8, days: 5, samples: 15 });
    expect(first.worst.avg).toBeCloseTo(5, 5);
    expect(first.worst.max).toBe(7);
    expect(first.best).toMatchObject({ hour: 13, days: 5 });
    const hours = readWeekdayCells(dir, '2026-10-30').get('gaggiolo')!;
    expect(hours.has(2)).toBe(false);
    expect([...hours.keys()].sort((x, y) => x - y)).toEqual([8, 13]);
  });

  it('uses working days only: a busy weekend does not move the peak', () => {
    const [first] = rank(historyDir(BUSY_WEEK));
    expect(first.slug).toBe('chiasso-brogeda');
    expect(first.worst).toMatchObject({ hour: 8, samples: 5, days: 5 });
    expect(first.worst.avg).toBeCloseTo(5.4, 5);
    expect(first.worst.max).toBe(11);
  });

  it('drops a cell with too few readings', () => {
    const sparse = historyDir({ gaggiolo: { 7: [9, 12] } }, { days: ['2026-12-10', '2026-12-11'] });
    expect(buildHourlyRanking({ historyDir: sparse, todayIso: '2026-12-17' })).toEqual([]);
  });

  it('withholds the border script when only legacy readings are available', () => {
    const hourly = rank(historyDir(BUSY_WEEK, { attested: false }));
    expect(hourly).toEqual([]);
    expect(isCalmWeek(hourly)).toBe(false);
    expect(() => buildBorderScript(input(hourly))).toThrow(/almeno 3 valichi/);
  });

  it('describes the peak as a window and picks the nearest calm hour as the comparison', () => {
    const profile = rank(historyDir(BUSY_WEEK)).find((r: any) => r.slug === 'san-pietro')!;
    expect(profile.worst).toMatchObject({ hour: 16, windowFrom: 16, windowTo: 18 });
    expect(profile.best).toMatchObject({ hour: 15 });
    expect(profile.best.avg).toBeCloseTo(1.6, 1);
  });

  it('peakProfile needs a trusted cell', () => {
    expect(peakProfile(new Map())).toBeNull();
  });

  it('knows a calm week', () => {
    const calm = rank(historyDir({ 'chiasso-brogeda': { 7: [1.5, 3], 15: [1, 2] }, gaggiolo: { 7: [0.4, 1], 15: [0.2, 1] }, 'ponte-tresa': { 7: [2, 4], 15: [0.2, 1] } }));
    expect(isCalmWeek(calm)).toBe(true);
    expect(isCalmWeek(rank(historyDir(BUSY_WEEK)))).toBe(false);
  });
});

describe('border script: the peak hour', () => {
  const hourly = rank(historyDir(BUSY_WEEK));
  const built = buildBorderScript(input(hourly));
  const sceneOf = (type: string) => built.script.scenes.find((s: any) => s.type === type);

  it('is hook, map, a 5 → 1 countdown, a comparison, a tip, follow and outro, and passes every validator', () => {
    expect(built.variant).toBe('peak');
    expect(built.script.scenes.map((s: any) => s.type)).toEqual(['hook', 'map', 'ranking', 'compare', 'steps', 'follow', 'outro']);
    expect(built.script.id).toBe('border-2026-12-10');
    expect(validateScriptStructure(built.script).errors).toEqual([]);
    expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
  });

  it('stays inside the story limit on every weekly rotation, with 3, 4 or 5 crossings', () => {
    for (let week = 0; week < 40; week += 1) {
      const weekStart = new Date(Date.UTC(2026, 0, 5 + 7 * week)).toISOString().slice(0, 10);
      for (const take of [3, 4, 5]) {
        const b = buildBorderScript(input(hourly.slice(0, take), { weekStart }));
        const words = scriptWordCount(b.script);
        expect(words, `${weekStart} x${take}`).toBeLessThanOrEqual(VIDEO_LIMITS.spokenWords.max);
        expect(validateScriptStructure(b.script).errors, `${weekStart} x${take}`).toEqual([]);
      }
    }
  });

  it('opens on the worst crossing\'s town', () => {
    expect(built.script.scenes[0].say).toMatch(/Chiasso/);
    expect(built.script.scenes[0].show.title.length).toBeLessThanOrEqual(64);
  });

  it('counts down the worst five with their Zurich hour and minutes', () => {
    const ranking = sceneOf('ranking');
    expect(ranking.show.items.map((i: any) => i.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(ranking.show.items[0]).toMatchObject({ title: 'Chiasso Brogeda', subtitle: 'alle 08:00', value: '5 min' });
    expect(ranking.say.indexOf('Quinto')).toBeLessThan(ranking.say.indexOf('Primo'));
    expect(ranking.say).toMatch(/Primo: Chiasso Brogeda, alle 8, 5 minuti/);
    expect(ranking.say.split(/\s+/).length).toBeLessThanOrEqual(48);
  });

  it('compares the SAME crossing at its worst and at a calm hour, with real numbers', () => {
    const compare = sceneOf('compare');
    expect(compare.show.title).toBe('San Pietro');
    expect(compare.show.left).toMatchObject({ value: 5, unit: 'min' });
    expect(compare.show.right).toMatchObject({ value: 2, unit: 'min', label: 'Alle 15:00' });
    expect(compare.say).toMatch(/A San Pietro, tra le 16/); // where the crossing sits stays on the screen, not in the voice
    expect(compare.say).not.toMatch(/Clivio|punte/);
    expect(compare.say).toMatch(/tra le 16 e le 18/);
  });

  it('speaks crossing names naturally: never a bracket', () => {
    const text = ALL_TEXT(built.script);
    expect(text).not.toMatch(/\(|\)/);
    expect(spokenCrossing('san-pietro', 'San Pietro (Clivio-Stabio)')).toMatchObject({ short: 'San Pietro', full: 'San Pietro, fra Clivio e Stabio' });
    expect(spokenCrossing('gaggiolo', 'Gaggiolo (Cantello-Stabio)').full).toBe('Gaggiolo, fra Cantello e Stabio');
    expect(spokenCrossing('ponte-tresa', 'Ponte Tresa').full).toBe('Ponte Tresa');
  });

  it('never draws a zero when the voice says less than a minute', () => {
    expect(spokenWait(0.4)).toBe('meno di un minuto');
    // Chiasso Brogeda's calm hour is under a minute: its comparison is told in words, on a number card, not as a «0»
    const alone = buildBorderScript(input(hourly.filter((r: any) => r.slug !== 'san-pietro' && r.slug !== 'gaggiolo')));
    const number = alone.script.scenes.find((s: any) => s.type === 'number');
    expect(alone.script.scenes.some((s: any) => s.type === 'compare')).toBe(false);
    expect(number.show.value).toBe(5);
    expect(number.show.note).toMatch(/meno di un minuto/);
    expect(number.say).toMatch(/meno di un minuto/);
    expect(validateScriptFacts(alone.script, alone.factsSheet, { allowedNumbers: alone.allowedNumbers }).errors).toEqual([]);
    for (const script of [built.script, alone.script]) {
      const shown = JSON.stringify(script.scenes.map((s: any) => s.show));
      expect(shown).not.toMatch(/"value":0[,}]|"value":"0 |: 0 min|"0 min"/);
    }
  });

  it('the map names only a colour it really draws, the hottest one of the week', () => {
    const map = sceneOf('map');
    const tones = new Set(map.show.pins.map((p: any) => p.tone));
    expect(tones.has('warn')).toBe(true);
    expect(map.say).toMatch(/in arancione i valichi con più coda/i);
    expect(map.say).not.toMatch(/rosso|verde/i);
    expect(checkMapColours(map, 'map')).toEqual([]);
    // a week with a real red crossing says red; one with only green pins says no colour at all
    const worse = rank(historyDir({ ...BUSY_WEEK, 'chiasso-brogeda': { 7: [11, 20], 11: [0.4, 2] } }));
    const red = buildBorderScript(input(worse)).script.scenes.find((s: any) => s.type === 'map');
    expect(red.show.pins.some((p: any) => p.tone === 'bad')).toBe(true);
    expect(red.say).toMatch(/in rosso i valichi con più coda/i);
    expect(checkMapColours(red, 'map')).toEqual([]);
    expect(mapColourSentence([{ tone: 'ok' }, { tone: 'ok' }])).not.toMatch(/verde|arancione|rosso/i);
  });

  it('the colour check: a named colour needs a pin of that tone, «tutti verdi» needs all green, other colours are refused', () => {
    const pins = (...tones: string[]) => tones.map((tone, i) => ({ place: `p${i}`, tone }));
    const map = (say: string, ...tones: string[]) => ({ type: 'map', say, show: { title: 't', pins: pins(...tones) } });
    expect(checkMapColours(map('In arancione i valichi con più coda.', 'warn', 'ok'), 'm')).toEqual([]);
    expect(checkMapColours(map('Più è rosso più è lunga la coda.', 'warn', 'ok'), 'm')[0]).toMatch(/nomina il rosso/);
    expect(checkMapColours(map('In verde i valichi calmi.', 'warn', 'warn'), 'm')[0]).toMatch(/nomina il verde/);
    expect(checkMapColours(map('Sono tutti verdi.', 'ok', 'warn'), 'm').join(' ')).toMatch(/tutti verdi/);
    expect(checkMapColours(map('Sono tutti verdi.', 'ok', 'ok'), 'm')).toEqual([]);
    expect(checkMapColours(map('In giallo i valichi lenti.', 'warn'), 'm')[0]).toMatch(/giallo/);
    // reaches the blocking validator
    const script = { scenes: [map('Più è rosso più è lunga la coda.', 'warn', 'ok')] };
    expect(checkShowSay(script).join(' ')).toMatch(/nomina il rosso/);
  });

  it('a pin for a wait under a minute carries no number', () => {
    const quiet = buildBorderScript(input(hourly));
    for (const pin of sceneOf('map').show.pins) expect(pin.value ?? '').not.toMatch(/^0/);
    expect(quiet.script.scenes[1].show.pins.length).toBeGreaterThanOrEqual(3);
  });

  it('gives a data-derived tip: the hours to avoid and the hour that is calm', () => {
    const tip = sceneOf('steps');
    expect(tip.say).toMatch(/Evita la fascia tra le 16 e le 18 a San Pietro/);
    expect(tip.say).toMatch(/alle 15 si aspettano 2 minuti/);
    expect(tip.show.items[0]).toMatch(/Evita 16:00–18:00 a San Pietro/);
  });
});

describe('border script: a quiet week', () => {
  const calm = rank(historyDir({
    'chiasso-brogeda': { 7: [1.6, 3], 15: [1, 2] },
    gaggiolo: { 7: [0.4, 1], 15: [0.2, 1] },
    'ponte-tresa': { 7: [2, 4], 15: [0.2, 1] },
    'ronago-novazzano': { 7: [0.2, 1], 15: [0.1, 1] },
  }));
  const built = buildBorderScript(input(calm));

  it('is the honest, shorter «settimana tranquilla» variant', () => {
    expect(built.variant).toBe('calm');
    expect(built.script.scenes.length).toBe(6);
    expect(built.script.scenes[0].say).toMatch(/Settimana tranquilla/);
    expect(built.script.scenes.map((s: any) => s.type)).not.toContain('ranking');
    expect(validateScriptStructure(built.script).errors).toEqual([]);
    expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
  });

  it('promises only what the data says: every pin green, the threshold true', () => {
    const map = built.script.scenes.find((s: any) => s.type === 'map');
    expect(map.show.pins.every((p: any) => p.tone === 'ok')).toBe(true);
    expect(built.script.scenes[0].say).toMatch(/più di 2 minuti/); // the worst average is 2.0: «più di 2 minuti» is true, «più di 1» would not be
  });
});

describe('border script: not enough data', () => {
  it('needs at least three crossings with enough working-day readings', () => {
    expect(() => buildBorderScript(input([]))).toThrow(/almeno 3 valichi/);
  });
});

it('carries the job ranking question through both captions without GSC attribution', () => {
  const built = buildJobScript({ items: describeAll(), day: '2026-12-16', discovery: true });
  expectDiscovery(built.script, built.script.searchKeyword, 'domanda');
  expect(validateScriptStructure(built.script).errors).toEqual([]);
  expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
});

it('carries the border question through both captions without GSC attribution', () => {
  const built = buildBorderScript({ ...input(rank(historyDir(BUSY_WEEK))), discovery: true });
  expectDiscovery(built.script, built.script.searchKeyword, 'domanda');
  expect(validateScriptStructure(built.script).errors).toEqual([]);
  expect(validateScriptFacts(built.script, built.factsSheet, { allowedNumbers: built.allowedNumbers }).errors).toEqual([]);
});

describe('discovery rules repaired in code', () => {
  const scenes = [
    { type: 'hook', say: 'Quanto costa?', show: { title: 'Quanto costa?', options: ['a', 'b'], wrong: [1] } },
    { type: 'outro', say: 'Scrivilo nei commenti.', show: { question: 'Che ne pensi?', cta: 'Link in bio' } },
  ];

  it('drops the quiz fields of a hook that is not a quiz and fixes the closing card', () => {
    const [hook, outro] = repairDiscovery(scenes, 'domanda');
    expect(hook.show).toEqual({ title: 'Quanto costa?' });
    expect(outro.say).toBe(DISCOVERY_OUTRO.lead);
    expect(outro.show).toEqual({ question: DISCOVERY_OUTRO.question, cta: 'Link in bio' });
  });

  it('keeps the model\u2019s statements when that keeps the word count, and drops its questions', () => {
    const long = [scenes[0], { type: 'outro', say: 'Controlla con calma la tua busta paga prima della fine di gennaio. Dimmi che cosa ne pensi tu?', show: {} }];
    expect(repairDiscovery(long, 'domanda')[1].say).toBe(`${DISCOVERY_OUTRO.lead} Controlla con calma la tua busta paga prima della fine di gennaio.`);
  });

  it('drops a question left beside «Mandalo a» and never exceeds the words of a scene', () => {
    const asking = [scenes[0], { type: 'outro', say: 'Mandalo a chi cerca il bonus. Lo sai?', show: { question: 'Mandalo a un collega' } }];
    expect(repairDiscovery(asking, 'domanda')[1]).toMatchObject({ say: 'Mandalo a chi cerca il bonus.', show: { question: 'Mandalo a un collega' } });
    const long = [scenes[0], { type: 'outro', say: `${'parola '.repeat(46)}fine.`, show: {} }];
    expect(repairDiscovery(long, 'domanda')[1].say.split(' ').length).toBeLessThanOrEqual(48);
  });

  it('shows the spoken question on the first card when the card misses the keyword the voice says', () => {
    const hook = (say: string, title: string) => [{ type: 'hook', say, show: { kicker: 'LPP', title } }, scenes[1]];
    const title = (...args: unknown[]) => (repairDiscovery as (...a: unknown[]) => any[])(...args)[0].show.title;
    // no query: the question is the keyword
    expect(title(hook('Puoi usare il fondo pensione?', 'Fondo pensione: che cosa cambia'), 'mito')).toBe('Puoi usare il fondo pensione?');
    // a query the voice says and the card does not
    expect(title(hook('Quanto vale il bonus bici?', 'Quanto vale davvero?'), 'mito', 'bonus bici')).toBe('Quanto vale il bonus bici?');
    // left alone: the card already has it (a figure grouped on the card, plain for the voice); the voice misses it; no room
    expect(title(hook('Paghi 20000 franchi se vendi?', 'Paghi 20.000 franchi se vendi?'), 'mito')).toBe('Paghi 20.000 franchi se vendi?');
    expect(title(hook('Quanto vale il bonus?', 'Quanto vale?'), 'mito', 'bonus bici')).toBe('Quanto vale?');
    const long = `Quanto costa ${'davvero '.repeat(8)}la casa?`;
    expect(title(hook(long, 'Quanto costa?'), 'mito')).toBe('Quanto costa?');
  });

  it('keeps a quiz, a closing card that already sends the video on and a last scene that is not an outro', () => {
    const own = [scenes[0], { type: 'outro', say: 'Mandalo a un collega.', show: { question: 'Mandalo a un collega' } }];
    expect(repairDiscovery(own, 'quiz')).toEqual(own);
    const recap = [scenes[0], { type: 'recap', say: 'Tre regole in breve.', show: {} }];
    expect(repairDiscovery(recap, 'quiz')).toEqual(recap);
  });

  it('cuts a long article under the source ceiling', () => {
    const paragraph = 'La LAMal è l’assicurazione malattia obbligatoria svizzera per chi lavora oltreconfine.\n\n';
    const source = buildArticleSource({ meta: { title: 'LAMal' }, translations: { body1: paragraph.repeat(200) } })!;
    expect(source.truncated).toBe(true);
    expect(source.text.length).toBeLessThanOrEqual(SOURCE_MAX_CHARS);
    expect(source.text.length).toBeGreaterThan(9000);
  });
});

describe('spoken job role', () => {
  it('never keeps an open bracket, and never loses the trade with it', () => {
    expect(shortJobRole('Impiegata amministrativa (grado d’impiego 50%)')?.role).toBe('impiegata amministrativa');
    expect(shortJobRole('Impiegato contabile (con esperienza nel settore fiduciario svizzero)')?.role).toBe('impiegato contabile');
    expect(shortJobRole('Impiegata (di 40 ore settimanali di sera e weekend)')?.role).toBe('impiegata');
    const trade = shortJobRole('Addetto (alla produzione di componenti elettronici per l’automotive)')?.role;
    expect(trade).toContain('produzione');
    expect(shortJobRole('Ingegnere (per la progettazione meccanica e elettrica')?.role).toContain('progettazione');
    expect(shortJobRole('Tecnico (elettricista di manutenzione industriale e automazione')?.role).toContain('elettricista');
    expect(trade).not.toContain('(');
  });
});
