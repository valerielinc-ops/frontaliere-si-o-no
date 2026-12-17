import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { validateScriptFacts } from '../scripts/lib/social-explainer-facts.mjs';
import {
  buildHourlyRanking,
  isCalmWeek,
  peakProfile,
  zurichHour,
} from '../scripts/lib/social-explainer-border-hours.mjs';
import {
  ExplainerScriptError,
  buildArticleMessages,
  buildArticleScript,
  buildArticleSource,
  checkArticleScript,
  checkHooks,
  loadArticlePrompt,
  parseModelScript,
} from '../scripts/lib/social-explainer-script-article.mjs';
import { buildBorderScript, spokenCrossing, spokenWait } from '../scripts/lib/social-explainer-script-border.mjs';
import {
  buildJobScript,
  describeJob,
  reportedYearlySalary,
  rotationIndex,
} from '../scripts/lib/social-explainer-script-job.mjs';
import { scriptEnvelope, validateScriptStructure } from '../scripts/lib/social-explainer-script.mjs';
import { firstWords, shortJobRole } from '../scripts/lib/social-explainer-speech.mjs';

// ───────────────────────── article ─────────────────────────

/** The invented example of the prompt: its source and its script, as the model sees them. */
function promptExample() {
  const prompt = loadArticlePrompt();
  const source = /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt)![1];
  const json = /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt)![1];
  return { prompt, source: { title: 'Bonus bici elettrica di Valdombra', text: source }, raw: json, model: JSON.parse(json) };
}

const envelope = (day = '2026-12-16') => scriptEnvelope({ kind: 'article', day, sourceUrl: 'https://frontaliereticino.ch/articoli-frontaliere/x/', sourceLabel: 'x' });
const scriptOf = (model: { scenes: object[] }) => ({ ...envelope(), scenes: model.scenes });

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

describe('article selection, correction rounds and fall-through', () => {
  const { source, raw, model } = promptExample();
  const candidates = ['alfa', 'beta', 'gamma', 'delta'].map((slug, i) => ({ slug, path: `/articoli-frontaliere/${slug}`, title: slug, views: 100 - i }));
  const fetchSource = async () => source;
  const invented = JSON.stringify({ ...model, scenes: model.scenes.map((s: any, i: number) => (i === 1 ? { ...s, say: 'Il bonus vale 77 franchi. Lo puoi chiedere una sola volta ogni 5 anni.', show: { ...s.show, value: 77 } } : s)) });

  it('writes the script of the best article that was not used in the last 30 days', async () => {
    const generate = vi.fn(async () => raw);
    const result = await buildArticleScript({ candidates, recent: new Set(['alfa']), day: '2026-12-16', fetchSource, generate });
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
      return meta.slug === 'alfa' ? invented : raw;
    });
    const result = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate });
    expect(calls).toEqual(['alfa', 'alfa', 'alfa', 'beta']);
    expect(result.pick.slug).toBe('beta');
  });

  it('stops after 3 articles and raises an error: nothing unverified is ever returned', async () => {
    const generate = vi.fn(async () => invented);
    const failure = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', fetchSource, generate }).catch((e) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(generate).toHaveBeenCalledTimes(9);
    expect(failure.message).toMatch(/alfa, beta, gamma/);
    expect(failure.message).not.toMatch(/delta/);
  });

  it('skips an unreadable article without using one of the three tries', async () => {
    const generate = vi.fn(async () => raw);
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
  const items = describeAll();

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
function historyDir(crossings: Record<string, Record<number, [number, number]>>, { samples = 1, days = [...WORKING_DAYS, ...WEEKEND], weekend = { avg: 40, max: 60 } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'border-hours-'));
  for (const day of days) {
    const perCrossing: Record<string, unknown[]> = {};
    for (const [slug, hours] of Object.entries(crossings)) {
      perCrossing[slug] = Array.from({ length: 24 }, (_, h) => {
        if (!hours[h]) return null;
        const isWeekend = WEEKEND.includes(day);
        const [avg, max] = isWeekend ? [weekend.avg, weekend.max] : hours[h];
        return { min: 0, avg, max, samples };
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
    expect(compare.say).toMatch(/San Pietro, fra Clivio e Stabio/);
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

  it('a pin for a wait under a minute carries no number', () => {
    const quiet = buildBorderScript(input(hourly));
    for (const pin of sceneOf('map').show.pins) expect(pin.value ?? '').not.toMatch(/^0/);
    expect(quiet.script.scenes[1].show.pins.length).toBeGreaterThanOrEqual(3);
  });

  it('gives a data-derived tip: the hours to avoid and the hour that is calm', () => {
    const tip = sceneOf('steps');
    expect(tip.say).toMatch(/evita la fascia tra le 16 e le 18 a San Pietro/);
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
