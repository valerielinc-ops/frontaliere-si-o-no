/**
 * social-explainer-voice-guard.mjs — two guards against a video with no real voice.
 *
 * The kit's `fixture` provider is a synthetic signal for tests and previews, not speech, and when it is used the kit
 * skips the re-transcription (an advisory, skipped check). Nothing in the kit stops such a video from being returned,
 * so the pipeline refuses it itself, at two levels:
 *
 *  1. BEFORE building (`voiceProviderProblem`): `SOCIAL_EXPLAINER_VOICE_PROVIDER` missing or `fixture` is an explicit
 *     error, in `live` and in the workflow's `dry` runs alike. The fixture voice exists only in tests and behind the
 *     explicit `--allow-fixture-voice` option, which is refused when `SOCIAL_EXPLAINER_LIVE=true`.
 *  2. BEFORE the upload and the queue (`videoProblems`): the result must come from a real voice provider, its checks
 *     must contain a PASSED (not skipped) re-transcription and the expected disclosure proof.
 */

import { requiresExplainerAiDisclosure } from '../social-video/lib/ai-disclosure.mjs';

export const FIXTURE_PROVIDER = 'fixture';

/**
 * @param {{ provider?: string|null, allowFixture?: boolean, live?: boolean }} [voice]
 * @returns {string|null} the reason the run must not build, or null
 */
export function voiceProviderProblem({ provider, allowFixture = false, live = false } = {}) {
  const name = String(provider ?? '').trim().toLowerCase();
  if (allowFixture && live) return "la voce fittizia (--allow-fixture-voice) non è ammessa quando SOCIAL_EXPLAINER_LIVE=true";
  if (allowFixture) return null;
  if (!name) return 'SOCIAL_EXPLAINER_VOICE_PROVIDER manca: senza un provider di voce il kit produrrebbe un segnale sintetico al posto del parlato';
  if (name === FIXTURE_PROVIDER) return 'SOCIAL_EXPLAINER_VOICE_PROVIDER=fixture non è una voce: è un segnale sintetico per i test';
  return null;
}

/** The provider a built video says it used. */
function providerOf(video) {
  const voice = video?.voice;
  return String((typeof voice === 'string' ? voice : voice?.provider) ?? video?.qa?.provider ?? '').trim().toLowerCase();
}

/**
 * What a built video must prove before it is uploaded or queued.
 *
 * @param {object} video the result of the kit's buildExplainer
 * @param {{ allowFixture?: boolean, env?: NodeJS.ProcessEnv }} [opts] a proof run with the explicit fixture option skips the voice checks only
 * @returns {string[]} problems, empty when the video may go on
 */
export function videoProblems(video, { allowFixture = false, env = process.env } = {}) {
  if (allowFixture) return [];
  const problems = [];
  const provider = providerOf(video);
  const voiceId = String((typeof video?.voice === 'object' ? video?.voice?.id : '') ?? '').trim().toLowerCase();
  if (!provider) problems.push('il video non dice con quale provider è stata fatta la voce');
  if (provider === FIXTURE_PROVIDER || voiceId === FIXTURE_PROVIDER) problems.push('la voce è il segnale sintetico «fixture», non parlato');

  const checks = Array.isArray(video?.qa?.checks) ? video.qa.checks : null;
  const transcription = checks?.find((check) => check?.name === 'ritrascrizione');
  if (!transcription) problems.push('i controlli del video non contengono la ritrascrizione');
  else if (transcription.skipped || transcription.ok !== true) problems.push(`la ritrascrizione non è superata (${transcription.skipped ? 'saltata' : 'fallita'}): ${transcription.detail ?? 'senza dettaglio'}`);
  if (video?.checksSummary && video.checksSummary.ok === false) problems.push(`controlli bloccanti falliti: ${(video.checksSummary.blockingFailed ?? []).join(', ') || 'senza nome'}`);

  const expectedDisclosure = requiresExplainerAiDisclosure(provider, env);
  if (video?.aiDisclosureInVideo !== expectedDisclosure) {
    problems.push(`manca aiDisclosureInVideo: ${expectedDisclosure} (lo stato atteso della dichiarazione IA nel video non è dimostrato)`);
  }
  return problems;
}
