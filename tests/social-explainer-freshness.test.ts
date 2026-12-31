import { describe, expect, it, vi } from 'vitest';

import {
  checkScriptFreshness,
  findPastDeadlines,
  sourceFreshnessProblems,
} from '../scripts/lib/social-explainer-freshness.mjs';
import {
  buildFreshnessMessages,
  buildMeaningMessages,
  extractClaims,
  loadMeaningPrompt,
  parseMeaningResponse,
  whenBlock,
} from '../scripts/lib/social-explainer-meaning-check.mjs';
import {
  ExplainerScriptError,
  buildArticleMessages,
  buildArticleScript,
  checkArticleScript,
  loadArticlePrompt,
  parseModelScript,
  whenLine,
} from '../scripts/lib/social-explainer-script-article.mjs';
import { scriptEnvelope } from '../scripts/lib/social-explainer-script.mjs';

const TODAY = '2026-12-17';
const when = { today: TODAY, publishedAt: '2026-10-09' };

describe('a deadline already past is not told as current', () => {
  // [sentence, stale?]: the dates of a law that still applies must keep passing
  const cases: Array<[string, boolean]> = [
    // the case of the first real run: an article of 9 October, a video of 17 December
    ['La consultazione sulle alternative termina il 9 ottobre.', true],
    ['Consultazione fino al 9 ottobre.', true],
    ['Hai tempo fino al 31 ottobre 2025 per presentare la domanda.', true],
    ['Entro il 31 ottobre devi presentare la domanda.', true],
    ['La domanda va presentata entro il 2025.', true],
    ['La riforma entrerà in vigore il 1 gennaio 2026.', true],
    ['La consultazione si concluderà il 9 ottobre.', true],
    ['Consultazione → termina il 9 ottobre', true],
    ['Scade il 30.11.2026.', true],
    // a date still ahead
    ['Entro il 31 ottobre 2027 presenta la domanda.', false],
    ['Il nuovo accordo vale fino al 2030.', false],
    // guides that stay valid and quote the date a rule started
    ['Dal 17 luglio 2023 vale la nuova regola.', false],
    ['I nuovi frontalieri dal 2024 pagano l\'imposta alla fonte.', false],
    ['La regola è entrata in vigore il 1 gennaio 2026.', false],
    ['Dal 1 gennaio 2026 vale il nuovo accordo fiscale.', false],
    // a rule that comes back every year is not news
    ['Entro il 31 marzo di ogni anno dichiari il reddito.', false],
    // the cut-off between old and new frontier workers is a status, not a limit ahead
    ['Chi lavorava prima del 17 luglio 2023 è vecchio frontaliere.', false],
    // a year that is not a limit, a time that looks like a date, "until today"
    ['BPS chiude il 2025 in utile.', false],
    ['Il treno parte alle 22.05 di sera.', false],
    ['Fino a oggi, venerdì 1 maggio, nessuna novità.', false],
    // history, told in the past
    ['La scadenza era il 9 ottobre.', false],
    ['Fino al 2025 valeva la vecchia regola.', false],
    // amounts that look like a year are not dates
    ['Puoi ottenere fino a 2000 franchi.', false],
    ['Il bonus vale fino a 2020 franchi l\'anno.', false],
    // a deadline counted from a date is not that date
    ['Hai tempo entro 60 giorni dal 3 marzo 2024.', false],
  ];
  for (const [sentence, stale] of cases) {
    it(`${stale ? 'stale' : 'valid'}: ${sentence}`, () => {
      expect(findPastDeadlines(sentence, when).length > 0).toBe(stale);
    });
  }

  it('a date without a year is the first such day after the article was published', () => {
    // an article of 1 December that says «entro il 31 ottobre» means the next 31 October
    expect(findPastDeadlines('Entro il 31 ottobre presenta la domanda.', { today: TODAY, publishedAt: '2026-12-01' })).toEqual([]);
    // an article of 9 October that says «entro il 31 ottobre» meant the one of that year
    expect(findPastDeadlines('Entro il 31 ottobre presenta la domanda.', when)[0].date).toBe('2026-10-31');
    // publication unknown: the year of today
    expect(findPastDeadlines('Entro il 31 ottobre presenta la domanda.', { today: TODAY })[0].date).toBe('2026-10-31');
  });

  it('a date a script says without its year takes the year the source gives it', () => {
    const recap = 'Domanda entro il 31 ottobre.';
    expect(findPastDeadlines(recap, { ...when, sourceText: 'La domanda va presentata entro il 31 ottobre 2027.' })).toEqual([]);
    expect(findPastDeadlines(recap, { ...when, sourceText: 'La domanda andava presentata entro il 31 ottobre 2025.' })[0].date).toBe('2025-10-31');
    // two years in the source: the one still ahead counts
    expect(findPastDeadlines(recap, { ...when, sourceText: 'Nel 2025 entro il 31 ottobre 2025, nel 2027 entro il 31 ottobre 2027.' })).toEqual([]);
  });

  const scene = (type: string, say: string, show: object = {}) => ({ type, say, show });
  it('a script is checked scene by scene, voice and card', () => {
    const script = { scenes: [
      scene('hook', 'Hai tempo fino al 9 ottobre.', { title: 'Consultazione', kicker: 'NEWS' }),
      scene('document', 'Leggi le alternative.', { title: 'Consultazione aperta fino al 9 ottobre', lines: ['Entro il 9 ottobre'] }),
      scene('number', 'La regola vale dal 17 luglio 2023.', { label: 'In vigore dal', value: 2023, unit: 'anno' }),
    ] };
    const errors = checkScriptFreshness(script, when);
    expect(errors.some((e: string) => e.startsWith('scena 1:'))).toBe(true);
    expect(errors.some((e: string) => e.startsWith('scena 2:'))).toBe(true);
    expect(errors.some((e: string) => e.startsWith('scena 3:'))).toBe(false);
    expect(errors.every((e: string) => /notizia scaduta/.test(e))).toBe(true);
  });

  it('a date card that is labelled as a deadline and is past stops the script; an evergreen date card does not', () => {
    const stale = { scenes: [scene('date', 'La domanda scade in questa data.', { day: 9, month: 'ottobre', year: 2026, label: 'Scadenza della domanda' })] };
    expect(checkScriptFreshness(stale, when)).toHaveLength(1);
    const guide = { scenes: [scene('date', 'La regola vale da questa data.', { day: 17, month: 'luglio', year: 2023, label: 'In vigore dal' })] };
    expect(checkScriptFreshness(guide, when)).toEqual([]);
  });

  it('only the LEAD of the source decides: a stale remark deep in an evergreen guide does not disqualify it', () => {
    const guide = `TITOLO: Guida alle tasse\n\nSOMMARIO: Come funziona l'imposta alla fonte dal 2024.\n\n${'Una regola che vale ancora oggi per tutti i frontalieri. '.repeat(40)}\n\nNel 2025 la consultazione termina il 9 ottobre.`;
    expect(guide.indexOf('termina il 9 ottobre')).toBeGreaterThan(1500);
    expect(sourceFreshnessProblems(guide, when)).toEqual([]);
    expect(sourceFreshnessProblems(`TITOLO: Consultazione\n\nSOMMARIO: La consultazione termina il 9 ottobre.\n\n${guide}`, when)).toHaveLength(1);
  });

  it('the source text itself is checked before a model is called', () => {
    expect(sourceFreshnessProblems('Il Governo apre la consultazione. La consultazione sulle alternative termina il 9 ottobre.', when)).toHaveLength(1);
    expect(sourceFreshnessProblems('Guida: dal 17 luglio 2023 i frontalieri nuovi pagano così. Dal 2024 vale la nuova imposta.', when)).toEqual([]);
  });
});

// ───────────────────────── in the article loop ─────────────────────────

function promptExample() {
  const prompt = loadArticlePrompt();
  const source = /FONTE DELL'ESEMPIO:\n([\s\S]*?)\n\nCOPIONE DELL'ESEMPIO:/.exec(prompt)![1];
  const raw = /COPIONE DELL'ESEMPIO:\n([\s\S]*)$/.exec(prompt)![1];
  return { source: { title: 'Bonus bici elettrica di Valdombra', text: source }, raw, model: parseModelScript(raw).value };
}
const candidates = ['alfa', 'beta', 'gamma'].map((slug, i) => ({ slug, path: `/articoli-frontaliere/${slug}`, title: slug, views: 90 - i }));

/** A reviewer that supports everything and answers on the article's currency. */
function reviewer(source: { text: string }, attualita: { verdetto: string; motivo?: string } | null = { verdetto: 'attuale', motivo: 'vale ancora' }) {
  const passage = source.text.split(/\n+/).find((l) => l.length > 40)!.slice(0, 90);
  return vi.fn(async (messages: { content: string }[]) => {
    const user = messages[1].content;
    const claims = [...user.matchAll(/^\s*\[(\d+)\] \((?:voce|card)\) /gm)].map((m) => Number(m[1]));
    const hooks = [...user.matchAll(/^\[G(\d)\] /gm)].map((m) => Number(m[1]));
    return JSON.stringify({
      affermazioni: claims.map((n) => ({ n, verdetto: 'sostenuta', citazione: passage, correzione: '' })),
      ganci: hooks.map((g) => ({ g, verdetto: 'sostenuta', citazione: passage, concretezza: 2, posta: 2, sorpresa: 2 })),
      ...(attualita ? { attualita: { citazione: passage, ...attualita } } : {}),
    });
  });
}

describe('the article of the day is chosen by visits, so its age is checked', () => {
  const { source, raw, model } = promptExample();
  const stale = { ...source, text: `${source.text}\nLa consultazione sulle alternative termina il 9 ottobre.`, publishedAt: '2026-10-09', updatedAt: null };
  const fresh = { ...source, publishedAt: '2026-10-01', updatedAt: '2026-11-02' };

  it('an article that tells a past deadline is skipped with no model call, and does not use one of the three tries', async () => {
    const generate = vi.fn(async () => raw);
    const verify = reviewer(source);
    const logs: string[] = [];
    const result = await buildArticleScript({
      candidates, recent: new Set(), day: '2026-12-16', today: TODAY, generate, verify,
      fetchSource: async (pick: { slug: string }) => (pick.slug === 'alfa' ? stale : fresh), log: (l: string) => logs.push(l),
    });
    expect(result.pick.slug).toBe('beta');
    expect(generate).toHaveBeenCalledTimes(1); // only the article that was told: no call was spent on «alfa»
    expect((generate.mock.calls[0] as unknown[])[1]).toMatchObject({ slug: 'beta' });
    expect(logs.some((l) => /alfa: notizia scaduta: «.*9 ottobre/.test(l))).toBe(true);
    expect(result.attempts[0]).toMatchObject({ slug: 'alfa', superseded: true });
    expect(result.attempts[0].errors[0]).toMatch(/oggi è 2026-12-17/);
    expect(result.superseded).toEqual([{ slug: 'alfa', motivo: result.attempts[0].errors[0] }]);
  });

  it('with every candidate old, the run stops with a reason that says so', async () => {
    const generate = vi.fn(async () => raw);
    const failure = await buildArticleScript({
      candidates, recent: new Set(), day: '2026-12-16', today: TODAY, generate, verify: reviewer(source),
      fetchSource: async () => stale,
    }).catch((e) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(failure.message).toMatch(/3 scartati perché la notizia è superata/);
    expect(generate).not.toHaveBeenCalled();
    expect(failure.superseded).toEqual(candidates.map(({ slug }, i) => ({
      slug, motivo: failure.attempts[i].errors[0],
    })));
  });

  it('the writer and the reviewer are told today and the dates of the article', async () => {
    const generate = vi.fn(async (_messages: { content: string }[]) => raw);
    const verify = reviewer(source);
    await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', today: TODAY, generate, verify, fetchSource: async () => fresh });
    expect(generate.mock.calls[0][0][1].content).toContain('OGGI è 2026-12-17');
    expect(generate.mock.calls[0][0][1].content).toContain('pubblicato il 2026-10-01, aggiornato il 2026-11-02');
    const reviewed = (verify.mock.calls[0] as unknown[])[0] as { content: string }[];
    expect(reviewed[1].content).toContain('OGGI (giorno in cui il video esce): 2026-12-17');
    expect(reviewed[1].content).toContain("PUBBLICAZIONE DELL'ARTICOLO: 2026-10-01");
    expect(reviewed[1].content).toContain("ULTIMO AGGIORNAMENTO DELL'ARTICOLO: 2026-11-02");
    expect(loadMeaningPrompt()).toMatch(/ATTUALITÀ/);
    expect(loadMeaningPrompt()).toMatch(/dal 17 luglio 2023/);
  });

  it('without a date the prompts carry no date line (the old way of calling still works)', () => {
    expect(whenLine(null)).toBe('');
    expect(whenBlock(null)).toBe('');
    expect(buildArticleMessages({ prompt: 'P', source: { text: 'T' } })[1].content.startsWith('FONTE')).toBe(true);
    expect(whenLine({ today: TODAY })).toContain('data di pubblicazione non nota');
  });

  it('the reviewer that calls the article «superata» drops it, with no correction round, and the next article is tried', async () => {
    const generate = vi.fn(async () => raw);
    const verdicts = [{ verdetto: 'superata', motivo: 'la consultazione è chiusa dal 9 ottobre' }, { verdetto: 'attuale', motivo: 'ok' }];
    const base = reviewer(source);
    const verify = vi.fn(async (messages: { content: string }[]) => {
      const answer = JSON.parse(await base(messages));
      return JSON.stringify({ ...answer, attualita: { citazione: '', ...verdicts.shift()! } });
    });
    const result = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', today: TODAY, generate, verify, fetchSource: async () => fresh });
    expect(result.pick.slug).toBe('beta');
    expect(generate).toHaveBeenCalledTimes(2); // one for alfa (dropped after its review), one for beta
    expect(result.attempts[0]).toMatchObject({ slug: 'alfa', ok: false });
    expect(result.attempts[0].errors[0]).toMatch(/notizia superata: la consultazione è chiusa/);
    expect(result.meaning.freshness.verdetto).toBe('attuale');
    expect(result.superseded).toEqual([{ slug: 'alfa', motivo: result.attempts[0].errors.at(-1) }]);
  });

  describe('the question asked before the first draft', () => {
    const passage = source.text.split(/\n+/).find((l) => l.length > 40)!.slice(0, 90);
    const says = (verdetto: string, citazione = passage) => JSON.stringify({ attualita: { verdetto, motivo: 'la consultazione è chiusa', citazione } });
    const build = (screen: unknown, extra = {}) => {
      const generate = vi.fn(async () => raw);
      const verify = reviewer(source);
      const logs: string[] = [];
      const run = buildArticleScript({
        candidates, recent: new Set(), day: '2026-12-16', today: TODAY, generate, verify, screen,
        fetchSource: async () => fresh, log: (l: string) => logs.push(l), ...extra,
      } as Parameters<typeof buildArticleScript>[0]);
      return { run, generate, verify, logs };
    };

    it('drops a superseded article with one call and nothing written, and gives the try back', async () => {
      const screen = vi.fn(async (_messages: { content: string }[], _meta: object) => says('superata'));
      screen.mockResolvedValueOnce(says('superata')).mockResolvedValueOnce(says('superata')).mockResolvedValueOnce(says('attuale'));
      const { run, generate, verify } = build(screen, { maxArticles: 1 });
      const result = await run;
      expect(result.pick.slug).toBe('gamma');
      expect(generate).toHaveBeenCalledTimes(1);
      expect(verify).toHaveBeenCalledTimes(1);
      expect(result.superseded).toEqual(['alfa', 'beta'].map((slug) => ({ slug, motivo: 'notizia superata: la consultazione è chiusa' })));
      expect(result.meaning.modelCalls).toBe(5); // three questions, one draft, one review
      const [messages, meta] = screen.mock.calls[0];
      expect(meta).toMatchObject({ slug: 'alfa', purpose: 'freshness' });
      expect(messages[1].content).toContain('OGGI (giorno in cui il video esce): 2026-12-17');
      expect(messages[1].content).toContain(source.text);
    });

    it.each([
      ['no answer', async () => { throw new Error('modello giù'); }, /modello giù/],
      ['an unreadable answer', async () => 'boh', /JSON valido/],
      ['an answer without the field', async () => '{}', /attualita/],
      ['«superata» without a passage of the source', async () => says('superata', 'una frase che nella fonte non esiste'), /manca il passaggio/],
    ])('%s leaves the article to the writer and to the review', async (_name, answer, reason) => {
      const { run, generate, verify, logs } = build(vi.fn(answer));
      const result = await run;
      expect(result.pick.slug).toBe('alfa');
      expect(result.superseded).toEqual([]);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(verify).toHaveBeenCalledTimes(1);
      expect(logs.find((l) => /attualità non decisa/.test(l))).toMatch(reason);
    });

    it('counts in the ceiling of model calls, and what was found is kept when the ceiling stops the run', async () => {
      const { run, generate } = build(vi.fn(async () => says('superata')), { maxModelCalls: 2 });
      const failure = await run.catch((e) => e);
      expect(failure).toBeInstanceOf(ExplainerScriptError);
      expect(failure.message).toMatch(/tetto di invocazioni del modello raggiunto \(2\)/);
      expect(failure.superseded.map((s: { slug: string }) => s.slug)).toEqual(['alfa', 'beta']);
      expect(generate).not.toHaveBeenCalled();
    });

    it('judges by the same rules as the final review', () => {
      const [system] = buildFreshnessMessages({ source, when: { today: TODAY } });
      const rules = /ATTUALITÀ\.[\s\S]*?una regola che continua a valere\./.exec(loadMeaningPrompt())![0];
      expect(system.content).toContain(rules);
      expect(loadMeaningPrompt()).not.toContain('{{');
    });
  });

  it('carries the reviewer rejection when the next writer is unavailable', async () => {
    const generate = vi.fn(async () => raw).mockResolvedValueOnce(raw).mockRejectedValueOnce(new Error('Codex down'));
    const verify = reviewer(source, { verdetto: 'superata', motivo: 'la consultazione è chiusa' });
    const failure = await buildArticleScript({
      candidates, recent: new Set(), day: '2026-12-16', today: TODAY, generate, verify, fetchSource: async () => fresh,
    }).catch((e) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(failure.message).toMatch(/nessun modello/);
    expect(failure.rejected).toEqual([]); // a model that is down says nothing about the article
    expect(failure.superseded).toEqual([{ slug: 'alfa', motivo: failure.attempts[0].errors.at(-1) }]);
  });

  it('a reviewer that does not answer on the currency is asked again, then the video is not produced', async () => {
    const generate = vi.fn(async () => raw);
    const verify = reviewer(source, null);
    const failure = await buildArticleScript({ candidates, recent: new Set(), day: '2026-12-16', today: TODAY, generate, verify, fetchSource: async () => fresh }).catch((e) => e);
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(failure.message).toMatch(/attualita/);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('a script that says a past deadline is dropped on the spot, not corrected', async () => {
    // the example script says «La domanda scade il 31 ottobre 2027»: told on 10 January 2028 it is stale
    const verdict = checkArticleScript({ ...scriptEnvelope({ kind: 'article', day: '2028-01-09', sourceUrl: 'https://frontaliereticino.ch/x/', sourceLabel: 'x' }), scenes: model.scenes }, source, { hooks: model.hooks, hookChoice: model.hookChoice, today: '2028-01-10', publishedAt: '2026-10-01' });
    expect(verdict.stale).toBe(true);
    expect(verdict.errors.some((e: string) => /notizia scaduta/.test(e))).toBe(true);
    // ... and the same script told on 17 December 2026 is fine
    const ok = checkArticleScript({ ...scriptEnvelope({ kind: 'article', day: '2026-12-16', sourceUrl: 'https://frontaliereticino.ch/x/', sourceLabel: 'x' }), scenes: model.scenes }, source, { hooks: model.hooks, hookChoice: model.hookChoice, today: TODAY, publishedAt: '2026-10-01' });
    expect(ok.errors).toEqual([]);
    const generate = vi.fn(async () => raw);
    const failure = await buildArticleScript({
      candidates: candidates.slice(0, 1), recent: new Set(), day: '2028-01-09', today: '2028-01-10', generate, verify: reviewer(source), fetchSource: async () => ({ ...source, text: source.text.replace(/31 ottobre 2027/g, '31 ottobre 2029') }),
    }).catch((e) => e);
    // the source said another year, so the script's own «31 ottobre 2027» fails the facts and the stale error with it
    expect(failure).toBeInstanceOf(ExplainerScriptError);
    expect(generate).toHaveBeenCalledTimes(1); // no correction round for an article that cannot be made current
  });

  it('parseMeaningResponse: the currency answer is mandatory only when the reviewer was told today', () => {
    const { source: s, model: m } = promptExample();
    const claims = extractClaims({ ...scriptEnvelope({ kind: 'article', day: '2026-12-16', sourceUrl: 'https://frontaliereticino.ch/x/', sourceLabel: 'x' }), scenes: m.scenes });
    const answer = (extra = {}) => JSON.stringify({
      affermazioni: claims.map((c: { n: number }) => ({ n: c.n, verdetto: 'sostenuta', citazione: 'x', correzione: '' })),
      ganci: [0, 1, 2].map((g) => ({ g, verdetto: 'sostenuta', citazione: 'x', concretezza: 1, posta: 1, sorpresa: 1 })),
      ...extra,
    });
    expect(parseMeaningResponse(answer(), { claims, hooks: m.hooks }).value.freshness).toBeNull();
    expect(parseMeaningResponse(answer(), { claims, hooks: m.hooks, requireFreshness: true }).error).toMatch(/attualita/);
    expect(parseMeaningResponse(answer({ attualita: { verdetto: 'forse' } }), { claims, hooks: m.hooks }).error).toMatch(/attualità/);
    expect(parseMeaningResponse(answer({ attualita: { verdetto: 'superata', motivo: 'chiusa' } }), { claims, hooks: m.hooks, requireFreshness: true }).value.freshness).toMatchObject({ verdetto: 'superata' });
    expect(buildMeaningMessages({ prompt: 'P', source: s, claims, hooks: m.hooks, when })[1].content.startsWith('OGGI (giorno')).toBe(true);
  });
});
