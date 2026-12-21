/**
 * Resolve the disclosure against the voice actually rendered. Supertonic's
 * license requires the in-video line even when the publishing flag is off.
 */
export function requiresExplainerAiDisclosure(provider, env = process.env) {
  const name = String(provider ?? '').trim().toLowerCase();
  const mode = String(env.SOCIAL_AI_LABEL_MODE ?? '').trim().toLowerCase();
  return mode !== 'off' || !name || name === 'supertonic';
}
