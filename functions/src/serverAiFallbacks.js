/** Shared text/chat fallback contract. Keep retired model IDs out of both consumers. */
export const SERVER_TEXT_FALLBACKS = Object.freeze([
  { apiFamily: 'groq', rcKey: 'GROQ_API_KEY', base: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b', label: 'groq-gpt-oss-120b' },
  // An independent provider must fit inside bounded callers' three attempts
  // (Codex + Groq + NVIDIA), rather than trying two exhausted Groq quotas.
  // NVIDIA retires hosted models on short notice: Gemma 4 31B answers HTTP 410
  // since 2026-11-24 and GPT-OSS left the catalog before it. Measured on
  // 2027-01-01 with thinking off: short and JSON answers 1-2 s, chat answers
  // that fill 1024 tokens 10-19 s, so one in six misses the callers' 18 s
  // timeout and the next provider answers. The faster
  // nemotron-3.5-lightning-30b-a3b told a cross-border worker that the employer
  // pays the health insurance: wrong facts are worse here than a late answer.
  // scripts/check-server-ai-fallbacks.mjs turns red when the id disappears.
  { apiFamily: 'nvidia', rcKey: 'NVIDIA_API_KEY', base: 'https://integrate.api.nvidia.com/v1/chat/completions', model: 'nvidia/nemotron-3-ultra-550b-a55b', label: 'nvidia-nemotron-3-ultra' },
  { apiFamily: 'groq', rcKey: 'GROQ_API_KEY', base: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-20b', label: 'groq-gpt-oss-20b' },
]);

/** Keep each provider's token and reasoning parameters on its own API contract. */
export function serverTextFallbackBody({ model, messages, maxTokens, temperature, apiFamily = 'groq' }) {
  // NVIDIA's hosted NIM contract uses the standard max_tokens field,
  // while Groq's GPT-OSS endpoints use max_completion_tokens. Never send the
  // other's key or GPT-OSS-only reasoning_effort to the NVIDIA model. Nemotron
  // reasons by default and spends the answer's own token budget on it.
  if (apiFamily === 'nvidia') {
    return {
      model,
      messages,
      max_tokens: Math.min(maxTokens, 4096),
      temperature: Math.min(temperature, 1),
      chat_template_kwargs: { enable_thinking: false },
    };
  }
  return { model, messages, max_completion_tokens: maxTokens, temperature, reasoning_effort: 'low' };
}
