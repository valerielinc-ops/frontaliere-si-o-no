/**
 * social-explainer-model-calls.mjs — how long the article script may take.
 *
 * Measured on the first real run (Social Explainer Video, run 50142356111, dry run, 17 December 2026): the script of
 * the article took 30 minutes and the job was cut by the 60-minute limit. Codex Luna (codex-cli/gpt-6-luna, the owner's
 * first model) answered in 3:38, 2:12, 4:28 and 3:22 (longest completed call 4:28), and one call was stuck for 10:00
 * until the broker's own timeout. The reserves (free chain behind Codex) answered in 0:24 to 1:00 once a working one
 * was reached; walking the chain to the first working one took 3:50.
 *
 * WHY `timeout: 300_000` DID NOTHING FOR CODEX. The router (scripts/lib/ai-models.mjs) gives a Codex call the execution
 * budget `_codexFallbackTimeoutMs`: CODEX_CLI_TIMEOUT_MS from the environment or its own 600 s ceiling, and only a caller
 * ABSOLUTE deadline (`deadlineMs`) can make it shorter; `opts.timeout` is read by the HTTP providers and the Claude CLI,
 * never by the Codex lane. The hard cap printed in the log («hard cap 1500s») is the router's own backstop, sized from
 * the same 600 s. So the only per-call limit a caller can set on Codex is `deadlineMs`, and that is what is used here.
 *
 * THE POLICY (numbers in MODEL_CALL_LIMITS):
 *   - Codex stays the FIRST model, as the owner decided;
 *   - one Codex call has `codexCallMs`: 6 min, 1.3 times the longest completed call;
 *   - the script as a whole may spend `codexTotalMs` of Codex time: 15 min (three to four calls of the measured length);
 *   - past either limit Codex is off for the rest of the script and the router's reserves answer, each call with
 *     `reserveCallMs`; the router itself also switches its Codex lane off after a timeout, for the rest of the process;
 *   - the whole script has `scriptTotalMs`: 22 min. Past it no model is called and the article fails (the job video of
 *     the day is built meanwhile and goes on).
 */

export const MODEL_CALL_LIMITS = Object.freeze({
  codexCallMs: 6 * 60_000,
  codexTotalMs: 15 * 60_000,
  reserveCallMs: 5 * 60_000,
  /** What one request to a reserve provider may take (their own timeouts apply inside the chain walk). */
  reserveRequestMs: 150_000,
  scriptTotalMs: 22 * 60_000,
});

export class ScriptTimeError extends Error {
  constructor(limits = MODEL_CALL_LIMITS) {
    super(`tetto di tempo del copione raggiunto (${Math.round(limits.scriptTotalMs / 60_000)} minuti): nessuna altra chiamata al modello`);
    this.name = 'ScriptTimeError';
  }
}

const TIMEOUT_LIKE = /time(?:d)?[ -]?out|deadline|aborted|hard cap/i;
export const isTimeoutLike = (error) => TIMEOUT_LIKE.test(String(error?.message ?? error));

/**
 * @param {{ callLLM: Function, codexModel: string, codexAllowed?: () => boolean, now?: () => number,
 *   limits?: typeof MODEL_CALL_LIMITS, log?: Function }} deps
 * @returns {((messages: object[], meta?: { slug?: string, round?: number, purpose?: string }) => Promise<string>) & { state: object }}
 */
export function createModelCaller({ callLLM, codexModel, codexAllowed = () => true, now = Date.now, limits = MODEL_CALL_LIMITS, log = () => {} }) {
  const state = { startedAt: null, codexSpentMs: 0, codexOff: false, calls: [] };

  async function ask(messages, meta = {}) {
    state.startedAt ??= now();
    const left = limits.scriptTotalMs - (now() - state.startedAt);
    if (left <= 0) throw new ScriptTimeError(limits);
    const reviewing = meta.purpose === 'verify';
    const common = {
      temperature: reviewing ? 0 : 0.3,
      maxTokens: reviewing ? 6000 : 3500,
      jsonMode: true,
      maxRetriesPerModel: 1,
    };
    const describe = (ref, ms) => {
      const model = ref.model ?? 'modello sconosciuto';
      state.calls.push({ slug: meta.slug ?? null, round: meta.round ?? 0, purpose: meta.purpose ?? 'write', model, ms });
      log(`🤖 ${meta.slug ?? ''} giro ${meta.round ?? 0}${reviewing ? ' (revisione del senso)' : meta.purpose === 'patch' ? ' (correzione di poche scene)' : ''}: ${model} (${Math.round(ms / 1000)} s)`);
    };

    // 1) Codex first, inside its per-call and total time
    if (!state.codexOff && codexAllowed() && state.codexSpentMs < limits.codexTotalMs) {
      const cap = Math.min(limits.codexCallMs, limits.codexTotalMs - state.codexSpentMs, left);
      const started = now();
      const modelUsedRef = {};
      try {
        const text = await callLLM(messages, { ...common, modelUsedRef, timeout: cap, deadlineMs: started + cap });
        const spent = now() - started;
        if (String(modelUsedRef.model ?? '').startsWith('codex')) state.codexSpentMs += spent;
        describe(modelUsedRef, spent);
        return text;
      } catch (error) {
        const spent = now() - started;
        state.codexSpentMs += spent;
        if (!isTimeoutLike(error)) throw error; // a real failure of the whole chain: the caller decides
        state.codexOff = true;
        log(`⏱️  Codex oltre il tetto (${Math.round(spent / 1000)} s su ${Math.round(cap / 1000)}): da qui rispondono le riserve del router`);
      }
    }

    // 2) the reserves, each call inside its own time (and the script's)
    const budget = Math.min(limits.reserveCallMs, limits.scriptTotalMs - (now() - state.startedAt));
    if (budget <= 0) throw new ScriptTimeError(limits);
    const started = now();
    const modelUsedRef = {};
    const text = await callLLM(messages, { ...common, modelUsedRef, timeout: limits.reserveRequestMs, excludeModels: [codexModel], deadlineMs: started + budget });
    describe(modelUsedRef, now() - started);
    return text;
  }
  ask.state = state;
  return ask;
}
