import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CODEX_FALLBACK_MODEL } from './codex-fallback-contract.mjs';
import { GH_MODELS_URL } from './gh-models-endpoint.mjs';

/**
 * Centralized AI Model Service — v15 (free-only, 115+ models, 14 providers)
 *
 * Single source of truth for all LLM calls across scripts (jobs crawler,
 * article generator, company parser, etc.).
 *
 * Features:
 * - Extended fallback chain with 115+ FREE models across 14 providers
 * - **Dynamic multi-provider discovery**: auto-detects new free models at
 *   runtime from every provider that exposes an OpenAI-compatible
 *   `GET /v1/models` listing (OpenRouter, Groq, NVIDIA, Cohere)
 * - **Scored model selection**: models gain/lose score based on success/failure,
 *   so models that keep working float to the top and broken ones sink down,
 *   avoiding repeated failures that slow the crawl
 * - **Firestore-backed persistent scores**: scores and exhausted state are
 *   shared across all workflows via Firestore (`ai_model_scores` collection).
 *   Time-decayed on load so stale data self-heals. Debounced writes avoid
 *   I/O spam. Falls back to in-memory if Firestore is unavailable.
 * - Per-model daily-limit tracking (e.g. GitHub Models UserByModelByDay)
 * - Per-model retry with exponential backoff (default 5 retries per model)
 * - Automatic <think> tag stripping for reasoning models (DeepSeek-R1, o3/o4)
 * - Global stats tracking for observability (includes live scoreboard)
 * - Smart 429 backoff: longer waits for rate-limit errors
 *
 * Providers (ALL FREE or free-tier). Spenti dal 2026-09-25, fuori da
 * DEFAULT_CHAIN e dalla discovery (HTTP 402/401/412 permanenti, vedi
 * RETIRED_FREE_PROVIDERS): Cerebras, Together, Fireworks, HuggingFace,
 * SambaNova, Mistral — le voci qui sotto restano per il giorno in cui
 * l'account torna utilizzabile.
 * - GitHub Models (GH_MODELS_PAT) — OpenAI-compatible endpoint hosting
 *   GPT-4o/4.1/5-nano/5, Llama, Phi, Cohere, DeepSeek, Codestral, o4-mini, etc.
 *   Each model has its own daily limit (UserByModelByDay), so using 20+
 *   models yields 20× the daily capacity with a single PAT.
 * - Google Gemini + Gemma — retired after the Banana Pro incident. The
 *   historical parser remains only for score/ledger compatibility and never
 *   accepts or exports a Google credential.
 *   Gemma models (gemma-4-31b-it, gemma-3-27b-it, etc.) use the same API
 *   and key, adding 14,400 req/day each!
 * - Groq (GROQ_API_KEY) — Ultra-fast inference, OpenAI-compatible
 *   Llama 4 Scout, Llama 3.3 70B, Qwen3 32B, Kimi K2, GPT-OSS (1000 req/day each)
 * - OpenRouter (OPENROUTER_API_KEY) — Free tier with 50 req/day
 *   Llama 3.3 70B, Gemma 3 27B, Mistral Small 3.1, DeepSeek R1 Zero, etc. (all ":free")
 * - Cerebras (CEREBRAS_API_KEY) — Ultra-fast inference (free tier)
 *   Llama 3.1 8B/70B, Llama 3.3 70B — very low latency
 * - Together AI (TOGETHER_API_KEY) — Free tier inference
 *   Mistral 7B, Qwen 2.5 7B Turbo
 * - Fireworks AI (FIREWORKS_API_KEY) — Free tier inference
 *   Llama 3.1 8B, Mixtral 8x7B
 * - NVIDIA NIM (NVIDIA_NIM_API_KEY) — Free tier inference
 *   Llama 3.1 8B, Phi-3 Mini
 * - HuggingFace (HUGGINGFACE_API_KEY) — Free tier inference router
 *   Mistral 7B, Zephyr 7B
 * - SambaNova Cloud (SAMBANOVA_API_KEY) — Ultra-fast free tier inference
 *   Llama 4 Maverick 17B, Llama 3.3 70B, DeepSeek V3, Qwen 2.5 72B
 * - Cohere (COHERE_API_KEY) — OpenAI-compatible endpoint, free trial tier
 *   Command A, Command R+, Command R (1000 calls/month, 20 req/min)
 * - Cloudflare Workers AI (CF_API_TOKEN + CF_ACCOUNT_ID) — Free tier inference
 *   Llama 3.3 70B, Llama 4 Scout, Mistral Small, QwQ 32B, GPT-OSS (10K neurons/day)
 * - Mistral AI La Plateforme (MISTRAL_API_KEY) — Free tier inference
 *   Mistral Small, Codestral, Ministral 8B, Nemo (1B tokens/month, 1 req/sec)
 * - Mistral Codestral (MISTRAL_API_KEY) — Separate endpoint, separate quota
 *   codestral.mistral.ai — 30 req/min, 2000 req/day (uses same Mistral key)
 *
 * Environment variables:
 * - GH_MODELS_PAT — GitHub Models token (covers GPT, Llama, Phi, Cohere, etc.)
 * - Google Gemini credentials — retired and intentionally ignored
 * - GROQ_API_KEY — Groq Cloud API key (optional, for extra capacity)
 * - OPENROUTER_API_KEY — OpenRouter API key (optional, for extra capacity)
 * - CEREBRAS_API_KEY — Cerebras API key (optional, ultra-fast inference)
 * - TOGETHER_API_KEY — Together AI API key (optional, free tier)
 * - FIREWORKS_API_KEY — Fireworks AI API key (optional, free tier)
 * - NVIDIA_NIM_API_KEY — NVIDIA NIM API key (optional, free tier)
 * - HUGGINGFACE_API_KEY — HuggingFace API key (optional, free tier)
 * - SAMBANOVA_API_KEY — SambaNova Cloud API key (optional, ultra-fast free tier)
 * - COHERE_API_KEY — Cohere API key (optional, free trial tier)
 * - CF_API_TOKEN — Cloudflare Workers AI bearer token (optional, free tier)
 * - CF_ACCOUNT_ID — Cloudflare account ID (required with CF_API_TOKEN)
 * - MISTRAL_API_KEY — Mistral AI API key (optional, free tier)
 */

// ── Model catalog ────────────────────────────────────────────
export const AI_MODELS = Object.freeze({
  // ── GitHub Models (OpenAI-compatible, shared GH_MODELS_PAT) ──
  // Each model has its own daily limit (UserByModelByDay)
  // Verified 2026-03-14 via live API calls
  GPT4O:            'gpt-4o',
  GPT4O_MINI:       'gpt-4o-mini',
  LLAMA_4_MAVERICK: 'Llama-4-Maverick-17B-128E-Instruct-FP8',
  LLAMA_4_SCOUT:    'Llama-4-Scout-17B-16E-Instruct',
  LLAMA_3_3_70B:    'Llama-3.3-70B-Instruct',
  // LLAMA_3_1_405B removed — GitHub Models HTTP 400 "unknown_model: Meta-Llama-3.1-405B-Instruct" (2026-07-05, confirmed retired live against the real inference endpoint, 20x in 30-run sample)
  // LLAMA_3_1_8B removed — GitHub Models HTTP 400 "unknown_model: Meta-Llama-3.1-8B-Instruct" (2026-07-05, confirmed retired live against the real inference endpoint, 20x in 30-run sample). NB: GROQ_LLAMA_3_1_8B/CB_LLAMA_3_1_8B/FW_LLAMA_3_1_8B/NV_LLAMA_3_1_8B are separate, still-alive constants on other providers.
  PHI_4:            'Phi-4',
  DEEPSEEK_R1:      'DeepSeek-R1',
  // COHERE_CMD_R_PLUS removed — GitHub Models HTTP 400 "unknown_model: Cohere-command-r-plus-08-2024" (2026-07-05, confirmed retired live against the real inference endpoint, 14x in 30-run sample)
  CODESTRAL:        'Codestral-2501',
  GPT_4_1:          'gpt-4.1',
  GPT_4_1_MINI:     'gpt-4.1-mini',
  GPT_4_1_NANO:     'gpt-4.1-nano',
  // COHERE_CMD_R removed — GitHub Models HTTP 400 "unknown_model: Cohere-command-r-08-2024" (2026-07-05, confirmed retired live against the real inference endpoint)
  COHERE_CMD_A:     'Cohere-command-a',
  // LLAMA_3_2_90B removed — GitHub Models HTTP 400 "unknown_model: Llama-3.2-90B-Vision-Instruct" (2026-07-05, confirmed retired live against the real inference endpoint, 12x in 30-run sample)
  DEEPSEEK_V3:      'DeepSeek-V3-0324',
  // GPT_5_NANO removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // GPT_5_MINI removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // O4_MINI removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  DEEPSEEK_R1_0528: 'DeepSeek-R1-0528',
  MINISTRAL_3B:     'Ministral-3B',
  // GPT_5 removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // GROK_3 removed — GitHub Models HTTP 400 "unknown_model: grok-3" (2026-05-18)
  // GROK_3_MINI removed — GitHub Models HTTP 400 "unknown_model: grok-3-mini" (2026-05-18)
  MAI_DS_R1:        'MAI-DS-R1',
  MISTRAL_MEDIUM_3: 'Mistral-Medium-3',
  // O1 removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  PHI_4_MINI_REASON:'Phi-4-mini-reasoning',
  // GPT_5_CHAT removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  PHI_4_REASON:     'Phi-4-reasoning',
  PHI_4_MINI_INST:  'Phi-4-mini-instruct',
  JAMBA_1_5_LARGE:  'AI21-Jamba-1.5-Large',
  MISTRAL_SM_31_GH: 'Mistral-Small-3.1',
  // O1_MINI removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // Gemma models use the same Gemini API endpoint — 14,400 req/day each!
  GEMINI_FLASH:     'gemini-2.5-flash',
  GEMINI_PRO:       'gemini-2.5-pro',
  // GEMINI_2_FLASH removed — Gemini API HTTP 404 "This model models/gemini-2.0-flash is no longer
  //                       available" (2026-08-14, run 31823202761; ancora 404 il 2026-09-24, run
  //                       35995800618). Il matcher del 404 (classifyNonRetryableError) resta la rete di sicurezza per il prossimo
  //                       ritiro; tenerlo in roster serviva solo a tenere verde un test non
  //                       ermetico (tests/local-llm-fallback.test.ts, ora isolato dallo ScoreStore).
  GEMINI_FLASH_LITE:'gemini-2.5-flash-lite',
  // Gemma models via Gemini API — 14,400 req/day each!
  GEMMA_4_31B:      'gemma-4-31b-it',
  GEMMA_4_26B:      'gemma-4-26b-a4b-it',
  // GEMMA_3_27B removed — Gemini API HTTP 404 "models/gemma-3-27b-it is not found" (2026-05-18,
  //                       Google dropped Gemma 3.x from the Gemini API in favour of Gemma 4 MoE).
  //                       OpenRouter/HuggingFace mirrors of the same weights remain reachable as
  //                       OR_GEMMA_3_27B / HF_GEMMA_3_27B.
  // GEMMA_3_12B removed — Gemini API HTTP 404 (same Google deprecation 2026-05-18); mirrors
  //                       OR_GEMMA_3_12B / CF_GEMMA_3_12B remain available.
  // New Gemini 3.x models (preview)
  GEMINI_3_FLASH:   'gemini-3-flash-preview',
  // GEMINI_3_PRO removed — Gemini API HTTP 404 "models/gemini-3-pro-preview is no longer available"
  //                       (2026-08-14; ancora 404 il 2026-09-24, run 35995800618). Stessa nota di GEMINI_2_FLASH sopra.
  // GEMINI_31_FLASH_LITE removed — Gemini API HTTP 404 "models/gemini-3.1-flash-lite-preview is no longer available" (2026-05-27, run 26534353239).
  //                       The GA replacement `gemini-3.1-flash-lite` is exposed below as GEMINI_31_FLASH_LITE_GA and stays in the chain.
  GEMINI_31_PRO:    'gemini-3.1-pro-preview',
  // Gemini "always latest stable" aliases (discovered 2026-05-18) — point at current
  // production endpoint so we follow Google's promotions without code changes.
  GEMINI_FLASH_LATEST:        'gemini-flash-latest',
  GEMINI_FLASH_LITE_LATEST:   'gemini-flash-lite-latest',
  GEMINI_PRO_LATEST:          'gemini-pro-latest',
  // GEMINI_2_FLASH_LITE removed — Gemini API HTTP 404 "no longer available" (2026-08-14; ancora
  //                       404 il 2026-09-24, run 35995800618). Stessa nota di GEMINI_2_FLASH sopra.
  GEMINI_31_FLASH_LITE_GA:    'gemini-3.1-flash-lite',
  GEMINI_35_FLASH_LITE:       'gemini-3.5-flash-lite',

  // ── Groq (OpenAI-compatible, ultra-fast inference) ──
  // Each model: 1000 req/day (free tier)
  GROQ_LLAMA_4_SCT: 'groq/meta-llama/llama-4-scout-17b-16e-instruct',
  GROQ_LLAMA_3_3:   'groq/llama-3.3-70b-versatile',
  GROQ_LLAMA_3_1_8B:'groq/llama-3.1-8b-instant',
  GROQ_QWEN3_32B:   'groq/qwen/qwen3-32b',
  // GROQ_KIMI_K2 removed — Groq HTTP 404 "model `moonshotai/kimi-k2-instruct` does not exist" (2026-06-15). Was already out of DEFAULT_CHAIN (HTTP 413, see below) and its last runtime user (create-article MIN_WORDS_MODEL_ROTATION) was repointed to GROQ_GPT_OSS_120B. A dead id here only resurfaces as a 404 via Groq discovery.
  GROQ_GPT_OSS_120B:'groq/openai/gpt-oss-120b',
  GROQ_GPT_OSS_20B: 'groq/openai/gpt-oss-20b',
  // Discovered 2026-05-18: full compound family (non-mini variant of compound-beta).
  // Note the double "groq/" — Groq's own catalog id is "groq/compound" and our wrapper
  // strips one "groq/" prefix before sending to the API, so the stored id needs both.
  GROQ_COMPOUND_FULL: 'groq/groq/compound',
  // GROQ_LLAMA_4_MAV removed — Groq HTTP 404 "model `meta-llama/llama-4-maverick-17b-128e-instruct` does not exist" (2026-05-18)
  // GROQ_QWQ_32B removed — Groq HTTP 404 "model `qwen/qwq-32b` does not exist" (2026-05-18)
  GROQ_COMPOUND:    'groq/compound-beta',
  GROQ_COMPOUND_MINI:'groq/compound-mini',
  // GROQ_KIMI_K2_0905 removed — Groq HTTP 404 "model `moonshotai/kimi-k2-instruct-0905` does not exist" (2026-05-18)
  GROQ_GPT_OSS_SAFE: 'groq/openai/gpt-oss-safeguard-20b',
  // GROQ_LLAMA_3_3_SPEC removed — Groq HTTP 400 "model `llama-3.3-70b-specdec` has been decommissioned" (2026-05-27, run 26537033519).
  //                       Decommissioned in Groq's catalog; non-spec variant GROQ_LLAMA_3_3 (llama-3.3-70b-versatile) remains in the chain.

  // ── OpenRouter (OpenAI-compatible, free models with :free suffix and free router) ──
  // Free-route availability and rate limits are provider-controlled and can change.
  // The adapter strips one provider prefix; keep the router's own prefix as the second one.
  OR_FREE_ROUTER:   'openrouter/openrouter/free',
  OR_LLAMA_3_3:     'openrouter/meta-llama/llama-3.3-70b-instruct:free',
  OR_GEMMA_3_27B:   'openrouter/google/gemma-3-27b-it:free',
  OR_MISTRAL_SM:    'openrouter/mistralai/mistral-small-3.1-24b-instruct:free',
  OR_QWEN3_CODER:   'openrouter/qwen/qwen3-coder:free',
  OR_TRINITY:       'openrouter/arcee-ai/trinity-large-preview:free',
  OR_DEEPSEEK_R1Z:  'openrouter/deepseek/deepseek-r1-zero:free',
  OR_MISTRAL_NEMO:  'openrouter/mistralai/mistral-nemo:free',
  OR_NV_NEMOTRON_120B: 'openrouter/nvidia/nemotron-3-super-120b-a12b:free',
  OR_QWEN3_NEXT_80B:   'openrouter/qwen/qwen3-next-80b-a3b-instruct:free',
  OR_STEPFUN_FLASH:    'openrouter/stepfun/step-3.5-flash:free',
  OR_NV_NEMOTRON_30B:  'openrouter/nvidia/nemotron-3-nano-30b-a3b:free',
  OR_MINIMAX_M25:      'openrouter/minimax/minimax-m2.5:free',
  OR_GPT_OSS_120B:     'openrouter/openai/gpt-oss-120b:free',
  OR_HERMES_405B:      'openrouter/nousresearch/hermes-3-llama-3.1-405b:free',
  OR_GLM_45_AIR:       'openrouter/z-ai/glm-4.5-air:free',
  OR_GEMMA_3_12B:      'openrouter/google/gemma-3-12b-it:free',
  OR_NV_NEMOTRON_9B:   'openrouter/nvidia/nemotron-nano-9b-v2:free',
  OR_TRINITY_MINI:     'openrouter/arcee-ai/trinity-mini:free',
  OR_DEEPSEEK_V3:      'openrouter/deepseek/deepseek-chat-v3-0324:free',
  OR_QWEN_2_5_72B:     'openrouter/qwen/qwen-2.5-72b-instruct:free',
  OR_PHI_4:            'openrouter/microsoft/phi-4:free',
  OR_PHI_4_REASON:     'openrouter/microsoft/phi-4-reasoning:free',
  OR_KIMI_K2:          'openrouter/moonshotai/kimi-k2:free',
  OR_DEEPSEEK_R1:      'openrouter/deepseek/deepseek-r1:free',
  OR_LLAMA_4_MAVERICK: 'openrouter/meta-llama/llama-4-maverick-17b-128e-instruct:free',
  OR_MISTRAL_SM_31:    'openrouter/mistralai/mistral-small-3.2-24b-instruct:free',

  // ── OpenRouter additional free models (2026-04) ──
  OR_GEMMA_4_31B:      'openrouter/google/gemma-4-31b-it:free',
  OR_GEMMA_4_26B:      'openrouter/google/gemma-4-26b-a4b-it:free',
  OR_NV_NEMOTRON_12B_VL:'openrouter/nvidia/nemotron-nano-12b-v2-vl:free',
  OR_GPT_OSS_20B:      'openrouter/openai/gpt-oss-20b:free',
  OR_DOLPHIN_24B:      'openrouter/cognitivecomputations/dolphin-mistral-24b-venice-edition:free',
  OR_GEMMA_3N_E4B:     'openrouter/google/gemma-3n-e4b-it:free',
  // ── OpenRouter free models discovered 2026-05-18 (replace removed Chutes/dead OR ids) ──
  OR_DEEPSEEK_V4_FLASH: 'openrouter/deepseek/deepseek-v4-flash:free',
  OR_LLAMA_3_2_3B:      'openrouter/meta-llama/llama-3.2-3b-instruct:free',

  // ── Groq additional models (OpenAI-compatible, ultra-fast inference) ──
  GROQ_GEMMA2_9B:      'groq/gemma2-9b-it',
  GROQ_LLAMA_3_1_70B:  'groq/llama-3.1-70b-versatile',
  // GROQ_LLAMA3_8B removed — Groq HTTP 400 "model `llama3-8b-8192` has been decommissioned" (2026-05-18)
  // GROQ_LLAMA3_70B removed — Groq HTTP 400 "model `llama3-70b-8192` has been decommissioned" (2026-05-18)
  CB_LLAMA_3_1_8B:  'cerebras/llama3.1-8b',
  CB_LLAMA_3_1_70B: 'cerebras/llama3.1-70b',
  CB_LLAMA_3_3_70B: 'cerebras/llama3.3-70b',
  CB_GPT_OSS_120B:  'cerebras/gpt-oss-120b',
  // New Cerebras preview models (2026-04)
  CB_QWEN3_235B:    'cerebras/qwen-3-235b-a22b-instruct-2507',
  // CB_GLM_47 removed — Cerebras HTTP 404 "Model zai-glm-4.7 does not exist" (2026-04)

  // ── Together AI (OpenAI-compatible, free tier inference) ──
  TGT_MISTRAL_7B:  'together/mistralai/Mistral-7B-Instruct-v0.3',
  TGT_QWEN_2_5_7B: 'together/Qwen/Qwen2.5-7B-Instruct-Turbo',

  // ── Fireworks AI (OpenAI-compatible, free tier inference) ──
  FW_LLAMA_3_1_8B: 'fireworks/accounts/fireworks/models/llama-v3p1-8b-instruct',
  FW_MIXTRAL_8X7B: 'fireworks/accounts/fireworks/models/mixtral-8x7b-instruct',

  // ── NVIDIA NIM (OpenAI-compatible, free tier inference) ──
  // NV_NEMOTRON_70B removed — NVIDIA NIM HTTP 404 "Not Found for account" (2026-06-15, run 27544487773). No longer served on this NVIDIA account; was already out of DEFAULT_CHAIN (see "NV_NEMOTRON_70B removed" comment in the chain). The bare-"nemotron" token in NVIDIA_ALLOW_FAMILY_RE was re-injecting it via discovery, so a dead static id here is moot, but removing it keeps the catalog honest.
  // NV_NEMOTRON_49B removed — NVIDIA NIM HTTP 404 "Not Found for account" (2026-06-15, run 27544487773). No longer served on this NVIDIA account. Dropped from DEFAULT_CHAIN in the same change.
  // NV_LLAMA_3_1_8B removed — NVIDIA NIM HTTP 410 "The model 'meta/llama-3.1-8b-instruct' has reached its end of life on 2026-08-26" (2026-09-24, run 35995800618). NVIDIA ha markStale OFF, quindi l'id statico restava in catena.
  // NV_PHI_3_MINI removed — NVIDIA NIM HTTP 404 "404 page not found" (2026-05-18)
  // NV_MISTRAL_SM_4 / NV_NEMOTRON_NANO_9B added — verified translating de↔it 2026-06-15 via
  // live integrate.api.nvidia.com calls (replacements for the NV_NEMOTRON_70B/49B that 404'd
  // on this account in #2196). Neither matches NVIDIA_ALLOW_FAMILY_RE (no nemotron-at-slash /
  // llama-3.x token), so dynamic discovery does NOT auto-inject them — the static pin is
  // genuinely additive and survives a discovery timeout/outage. NVIDIA NIM = free tier.
  // NV_MISTRAL_SM_4 / NV_NEMOTRON_NANO_9B removed — NVIDIA NIM HTTP 410 "has reached its end of life" (2026-09-24, run 35995800618).
  HF_MISTRAL_7B:   'hf/mistralai/Mistral-7B-Instruct-v0.3',
  HF_ZEPHYR_7B:    'hf/HuggingFaceH4/zephyr-7b-beta',
  HF_LLAMA_3_3_70B:'hf/meta-llama/Llama-3.3-70B-Instruct',
  HF_QWEN_2_5_72B: 'hf/Qwen/Qwen2.5-72B-Instruct',
  HF_GEMMA_3_27B:  'hf/google/gemma-3-27b-it',
  HF_MISTRAL_SM:   'hf/mistralai/Mistral-Small-3.1-24B-Instruct-2503',

  // ── SambaNova Cloud (OpenAI-compatible, free tier, ultra-fast inference) ──
  // Free tier: rate-limited but no cost. Very fast inference (full-stack silicon)
  SN_LLAMA_4_MAVERICK: 'sn/Meta-Llama-4-Maverick-17B-128E-Instruct',
  SN_LLAMA_3_3_70B:    'sn/Meta-Llama-3.3-70B-Instruct',
  SN_DEEPSEEK_V3:      'sn/DeepSeek-V3-0324',
  SN_QWEN_2_5_72B:     'sn/Qwen2.5-72B-Instruct',

  // ── Cohere Direct (OpenAI-compatible, free trial tier) ──
  // Free trial: 1000 calls/month, 20 req/min for chat
  COH_CMD_A:           'cohere/command-a-03-2025',
  COH_CMD_R_PLUS:      'cohere/command-r-plus-08-2024',
  COH_CMD_R:           'cohere/command-r-08-2024',
  COH_CMD_A_REASON:    'cohere/command-a-reasoning-08-2025',
  COH_CMD_A_TRANSLATE: 'cohere/command-a-translate-08-2025',
  COH_AYA_32B:         'cohere/c4ai-aya-expanse-32b',
  COH_CMD_R7B:         'cohere/command-r7b-12-2024',

  // ── Cloudflare Workers AI (OpenAI-compatible, free tier — 10K neurons/day) ──
  CF_LLAMA_3_3_70B:    'cf/@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  // CF_LLAMA_4_SCOUT removed — Cloudflare returns a non-string payload that crashes
  //                            the response handler with "text.replace is not a function"
  //                            on every call (runs 27951273347 / 27957791379 — dozens of
  //                            failures/run, never marked exhausted because the crash is a
  //                            JS exception, not a 4xx). Same wrapper-shape bug as the
  //                            removed CF_QWEN_25_CODER_32B (see below). Re-evaluate once
  //                            `_callCloudflareRaw` hardens its response decoding.
  CF_MISTRAL_SM_31:    'cf/@cf/mistralai/mistral-small-3.1-24b-instruct',
  CF_QWQ_32B:          'cf/@cf/qwen/qwq-32b',
  CF_QWEN3_30B:        'cf/@cf/qwen/qwen3-30b-a3b-fp8',
  CF_GPT_OSS_120B:     'cf/@cf/openai/gpt-oss-120b',
  CF_GPT_OSS_20B:      'cf/@cf/openai/gpt-oss-20b',
  // CF_GEMMA_3_12B removed — Cloudflare Workers AI HTTP 400 "Model has been deprecated: This model was deprecated on 2026-05-30." (2026-06-15, run 27544487773). OpenRouter mirror OR_GEMMA_3_12B remains available.
  CF_GLM_47_FLASH:     'cf/@cf/zai-org/glm-4.7-flash',
  // CF_DEEPSEEK_R1_32B removed — Cloudflare HTTP 400 "No such model @cf/deepseek/deepseek-r1-distill-qwen-32b" (2026-05-18)
  // CF_GEMMA_4_26B removed — returns empty responses (model loads but won't generate, 2026-04)
  // CF_KIMI_K2_5 removed — returns empty responses (model loads but won't generate, 2026-04)
  CF_NV_NEMOTRON_120B: 'cf/@cf/nvidia/nemotron-3-120b-a12b',
  // ── CF additions (2026-05-27) — candidates pending smoke-test validation ──
  // These ride into the chain so the smoke-test-models workflow can record their
  // status. If any returns 404/empty, follow up with a removal comment per the
  // pattern above. Picked because they appear in Cloudflare's free catalog docs
  // and the existing chain has no Llama 3.2 (1B/3B) or Qwen 2.5 coder coverage.
  CF_LLAMA_3_2_3B:     'cf/@cf/meta/llama-3.2-3b-instruct',
  CF_LLAMA_3_2_1B:     'cf/@cf/meta/llama-3.2-1b-instruct',
  // CF_QWEN_25_CODER_32B removed — Cloudflare returned non-string payload that crashed the response handler with
  //                                 "text.replace is not a function" (2026-05-27, run 26537033519). Model loads
  //                                 but emits a shape our wrapper doesn't unpack. Re-evaluate once `_callCloudflareRaw`
  //                                 hardens its response decoding.
  // CF_GRANITE_4_MICRO removed — "No such model @cf/ibm/granite-4.0-h-micro" (2026-04)

  // ── Mistral AI La Plateforme (OpenAI-compatible, free tier — 1B tokens/month) ──
  MISTRAL_SMALL:       'mistral/mistral-small-2506',
  MISTRAL_CODESTRAL:   'mistral/codestral-latest',
  MISTRAL_8B:          'mistral/ministral-8b-latest',
  MISTRAL_NEMO:        'mistral/open-mistral-nemo',
  // Mistral additions discovered 2026-05-18 — all share the 1B-token/month tier
  // but add variety so a single model's quota dip doesn't stall the chain.
  MISTRAL_MEDIUM:           'mistral/mistral-medium-latest',
  MISTRAL_MAGISTRAL_SMALL:  'mistral/magistral-small-latest',
  MISTRAL_DEVSTRAL_MEDIUM:  'mistral/devstral-medium-latest',
  MISTRAL_3B:               'mistral/ministral-3b-latest',

  // ── Mistral Codestral (separate endpoint, separate quota: 2000 req/day) ──
  CDSTRL_LATEST:       'codestral/codestral-latest',

  // ── Chutes.ai (OpenAI-compatible, PAID per-token — verified 2026-05-18) ──
  // Smoke test returned HTTP 402 "balance $0.0". Chutes is NOT free; it bills
  // TAO/USD per token. Real model IDs use the `-TEE` (Trusted Execution Env)
  // suffix. Listed here so the provider machinery + correct IDs are ready IF
  // the account is funded; NOT in DEFAULT_CHAIN to avoid burning fallback
  // slots on 402 errors.
  CH_DEEPSEEK_V32:     'chutes/deepseek-ai/DeepSeek-V3.2-TEE',
  CH_KIMI_K26:         'chutes/moonshotai/Kimi-K2.6-TEE',
  CH_GLM_5:            'chutes/zai-org/GLM-5-TEE',
  CH_QWEN_3_5_397B:    'chutes/Qwen/Qwen3.5-397B-A17B-TEE',
  CH_MINIMAX_M25:      'chutes/MiniMaxAI/MiniMax-M2.5-TEE',

  // ── Z.AI (Zhipu, OpenAI-compatible — added 2026-05-18) ──
  // Smoke test: only `glm-4.5-flash` is in the free tier with this key.
  // `glm-4.6`, `glm-4.5-air`, `glm-4.5-airx`, `glm-4.5v` all return
  // HTTP 429 "no resource package" → paid plan required.
  ZAI_GLM_45_FLASH:    'zai/glm-4.5-flash',

  // ── Extended OpenRouter free models (2026-05) ──
  // OR_QWEN3_CODER_PLUS removed — OpenRouter HTTP 404 "No endpoints found for qwen/qwen3-coder-plus:free" (2026-05-18)
  // OR_KIMI_K2_0905 removed — OpenRouter HTTP 404 "No endpoints found for moonshotai/kimi-k2-0905:free" (2026-05-18)
  // OR_GLM_46 removed — OpenRouter HTTP 404 "No endpoints found for z-ai/glm-4.6:free" (2026-05-18)
  // OR_DEEPSEEK_V32 removed — OpenRouter HTTP 404 "No endpoints found for deepseek/deepseek-v3.2-exp:free" (2026-05-18)
  // OR_MERIDIAN_8B removed — OpenRouter HTTP 400 "cognitivecomputations/meridian-8b:free is not a valid model ID" (2026-05-18)
  // GROQ_LLAMA_4_MAV_INSTR removed — Groq HTTP 404 "model `…-128e-instruct-fp8` does not exist" (2026-05-18)
  // CB_QWEN3_CODER_480B removed — Cerebras HTTP 404 "Model qwen-3-coder-480b does not exist" (2026-05-18)
  // CB_GPT_OSS_20B_2 removed — Cerebras HTTP 404 "Model gpt-oss-20b does not exist" (2026-05-18)

  // ── Local open-source fallback (opt-in, last-resort) ──
  // Routed to a local llama.cpp/ollama server. Inert unless LOCAL_LLM_ENABLED is
  // set (isModelAvailable returns false otherwise → silently skipped). Pinned to
  // the bottom of every chain by sortChainByScore so it never displaces a working
  // remote API — it only runs when all remote providers are exhausted.
  LOCAL_FALLBACK:      'local/fallback',

  // ── Codex CLI primary lane (action-owned broker) ───────────────────────
  // Codex Luna Max is first for every LLM purpose. The broker keeps
  // CODEX_AUTH_JSON outside this process; if it is absent or the in-run
  // circuit opens, the router removes this entry and resumes the previous
  // provider order. The action defaults to three concurrent requests per job
  // (1..6 accepted, refresh-safe fallback to one), not a fleet-wide cap.
  CODEX_CLI_PRIMARY:   `codex-cli/${CODEX_FALLBACK_MODEL}`,

  // ── Claude CLI Haiku fallback (opt-in via Remote Config) ── Routed through
  // the local `claude` CLI subprocess using the existing CLAUDE_CODE_OAUTH_TOKEN
  // (Max subscription — $0 marginal cost, same auth already used by
  // pr-review-loop.yml/issue-fix.yml). Inert unless ENABLE_HAIKU_ARTICLE_FALLBACK
  // is set (see load-rc-env.mjs) AND the token is present. Since 2026-07-29
  // (AI_COMPETING_TIERS) this tier is tier-0 BY DEFAULT — it competes with
  // every normal model on real score, not pinned last. See _lastResortTier /
  // AI_COMPETING_TIERS below for the ramp-up mechanics; set
  // AI_COMPETING_TIERS='' to restore the old pinned-last behavior.
  // Uses the CLI's own 'haiku' alias (confirmed live: `claude --model haiku`
  // resolves to claude-haiku-4-5-20251001 today) instead of a dated snapshot
  // id, so this tracks whatever Anthropic ships as "current Haiku" without
  // needing a code change on every Haiku release.
  CLAUDE_CLI_HAIKU:    'claude-cli/haiku',

  // ── OmniRoute (self-hosted local AI gateway, opt-in) ── Single node using
  // OmniRoute's own "auto" routing sentinel — OmniRoute fans out across its
  // ~78-100+ locally-registered providers internally, so this deliberately
  // does NOT enumerate those providers as separate chain entries (that would
  // duplicate routing logic OmniRoute already does, and the roster is a
  // developer-local runtime concern, not a stable identity). Inert unless
  // OMNIROUTE_ENABLED is set. Since 2026-07-29 (AI_COMPETING_TIERS) this tier
  // is tier-0 BY DEFAULT — see CLAUDE_CLI_HAIKU comment above, same mechanism.
  // See PROVIDER.OMNIROUTE / _callOmniRoute.
  OMNIROUTE_AUTO:      'omniroute/auto',
});

/**
 * Default fallback chain — initial quality-based ordering.
 * Dynamically re-sorted by success/failure scores during the run.
 * Each GitHub Models model has its own daily limit (UserByModelByDay),
 * so using 24 GH Models gives us 24× the capacity with one API key.
 * Groq models add ultra-fast inference as fallback (9 models, 1000 req/day each).
 * OpenRouter adds 50 extra free requests per day (7 :free models).
 * NVIDIA, Cohere, Cloudflare and Z.AI provide additional fallback capacity
 * (Cerebras, Together, Fireworks, HuggingFace, SambaNova and Mistral are
 * retired since 2026-09-25: see RETIRED_FREE_PROVIDERS).
 *
 * Total: 70 models across 9+ providers for maximum translation capacity.
 * Initial order: quality-based (best first), with provider diversity.
 * During a run, models that succeed frequently rise; models that
 * fail repeatedly (rate-limited, down) sink to the bottom.
 */
export const DEFAULT_CHAIN = [
  AI_MODELS.CODEX_CLI_PRIMARY,  // 0. Codex Luna Max via the OAuth broker
  AI_MODELS.GPT4O,              // 1.  OpenAI flagship        (GitHub Models)
  AI_MODELS.GPT_4_1,            // 2.  GPT 4.1 flagship       (GitHub Models)
  // AI_MODELS.GPT_5 removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  AI_MODELS.LLAMA_4_MAVERICK,   // 4.  Meta Llama 4 flagship  (GitHub Models)
  // AI_MODELS.GEMINI_3_PRO removed — Gemini API HTTP 404 "no longer available" (2026-09-24, run 35995800618)
  // AI_MODELS.O3 removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // AI_MODELS.GROK_3 removed — GitHub Models HTTP 400 "unknown_model: grok-3" (2026-05-18)
  // GROQ_KIMI_K2 removed — Groq returns HTTP 413 consistently (payload too large, 2026-03)
  // SN_LLAMA_4_MAVERICK removed — SambaNova returns HTTP 404 "Model not found" (2026-03)
  AI_MODELS.GPT4O_MINI,           // 9.  OpenAI fast             (GitHub Models)
  // AI_MODELS.GPT_5_CHAT removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  AI_MODELS.GROQ_GPT_OSS_120B,  // 10. GPT-OSS 120B          (Groq - ultra fast)
  AI_MODELS.GPT_4_1_MINI,       // 11. GPT 4.1 Mini           (GitHub Models)
  AI_MODELS.LLAMA_3_3_70B,      // 12. Meta 70B               (GitHub Models)
  AI_MODELS.LLAMA_4_SCOUT,      // 13. Meta Llama 4 Scout     (GitHub Models)
  // GEMMA_3_27B removed from chain — Gemini API dropped Gemma 3.x (2026-05-18); OR_GEMMA_3_27B mirror still in chain at #39
  AI_MODELS.PHI_4_REASON,       // 13c. Phi-4 reasoning       (GitHub Models)
  // AI_MODELS.GPT_5_NANO removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  AI_MODELS.COHERE_CMD_A,       // 15. Cohere latest          (GitHub Models)
  // AI_MODELS.MISTRAL_SMALL removed — Mistral HTTP 402 "Check your subscription" (2026-09-25, smoke-test run 35995800618: 8/8); provider spento, vedi RETIRED_FREE_PROVIDERS
  AI_MODELS.GROQ_LLAMA_3_3,     // 17. Llama 3.3 70B          (Groq)
  // AI_MODELS.COHERE_CMD_R_PLUS removed chain — GitHub Models HTTP 400 "unknown_model: Cohere-command-r-plus-08-2024" (2026-07-05, confirmed retired live, 14x in 30-run sample)
  AI_MODELS.COH_CMD_A,          // 18b. Cohere Command A      (Cohere direct - 1000/month)
  AI_MODELS.COH_CMD_R_PLUS,     // 18c. Cohere Command R+     (Cohere direct - 1000/month)
  AI_MODELS.CF_LLAMA_3_3_70B,   // 19. Llama 3.3 70B FP8     (Cloudflare Workers AI)
  // AI_MODELS.LLAMA_3_1_405B removed chain — GitHub Models HTTP 400 "unknown_model: Meta-Llama-3.1-405B-Instruct" (2026-07-05, confirmed retired live, 20x in 30-run sample)
  // MISTRAL_MEDIUM_3 removed — GitHub Models HTTP 404 "unknown_model" (2026-04)
  AI_MODELS.GROQ_QWEN3_32B,      // 22. Qwen3 32B              (Groq - ultra fast)
  // AI_MODELS.CB_QWEN3_235B removed — Cerebras HTTP 402 "payment_required" (2026-09-25, smoke-test run 35995800618: 2/2); provider spento, vedi RETIRED_FREE_PROVIDERS
  // CB_GLM_47 removed — Cerebras HTTP 404 "Model zai-glm-4.7 does not exist" (2026-04)
  // GEMMA_3_12B removed from chain — Gemini API dropped Gemma 3.x (2026-05-18); OR_GEMMA_3_12B / CF_GEMMA_3_12B mirrors still in chain
  // JAMBA_1_5_LARGE removed — GitHub Models HTTP 400 "unknown_model" (2026-04)
  // SN_LLAMA_3_3_70B removed — SambaNova HTTP 402 PAYMENT_METHOD_REQUIRED (2026-04)
  // AI_MODELS.O1 removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // AI_MODELS.LLAMA_3_2_90B removed chain — GitHub Models HTTP 400 "unknown_model: Llama-3.2-90B-Vision-Instruct" (2026-07-05, confirmed retired live, 12x in 30-run sample)
  // AI_MODELS.GEMINI_2_FLASH removed — Gemini API HTTP 404 "no longer available" (2026-09-24, run 35995800618)
  // AI_MODELS.GEMINI_31_FLASH_LITE removed — Gemini API HTTP 404 "models/gemini-3.1-flash-lite-preview is no longer available" (2026-05-27, run 26534353239).
  //                                 The deprecated preview kept winning the fallback selector because 404 didn't mark it exhausted, causing the
  //                                 entire blog-generator workflow to fail with 50+ retries against the dead endpoint. No Google model remains in the active chain.
  // AI_MODELS.MISTRAL_CODESTRAL removed — Mistral HTTP 402 "Check your subscription" (2026-09-25, smoke-test run 35995800618: 8/8); provider spento, vedi RETIRED_FREE_PROVIDERS
  // AI_MODELS.GPT_5_MINI removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // CF_LLAMA_4_SCOUT removed — wrapper crash "text.replace is not a function" (runs 27951273347 / 27957791379)
  // CF_GEMMA_4_26B removed — returns empty responses (2026-04)
  // CF_KIMI_K2_5 removed — returns empty responses (2026-04)
  AI_MODELS.CF_NV_NEMOTRON_120B,// 28c. Nemotron 120B MoE     (Cloudflare Workers AI)
  AI_MODELS.DEEPSEEK_V3,        // 29. DeepSeek V3            (GitHub Models)
  AI_MODELS.OR_LLAMA_3_3,       // 30. Llama 3.3 70B          (OpenRouter free)
  AI_MODELS.CF_GPT_OSS_120B,    // 31. GPT-OSS 120B           (Cloudflare Workers AI)
  AI_MODELS.PHI_4,              // 32. Microsoft Phi-4        (GitHub Models)
  AI_MODELS.GPT_4_1_NANO,       // 33. GPT 4.1 Nano           (GitHub Models)
  AI_MODELS.CF_QWQ_32B,         // 35. QwQ 32B reasoning      (Cloudflare Workers AI)
  AI_MODELS.GROQ_GPT_OSS_20B,   // 36. GPT-OSS 20B           (Groq - ultra fast)
  // CB_LLAMA_3_3_70B removed — Cerebras 404 (model deprecated 2026-03)
  // AI_MODELS.GROK_3_MINI removed — GitHub Models HTTP 400 "unknown_model: grok-3-mini" (2026-05-18)
  AI_MODELS.COH_CMD_A_REASON,   // 38. Cohere reasoning       (Cohere direct)
  AI_MODELS.OR_GEMMA_3_27B,     // 39. Gemma 3 27B instruct   (OpenRouter free)
  // CB_LLAMA_3_1_70B removed — Cerebras 404 (model deprecated 2026-03)
  AI_MODELS.COH_CMD_A_TRANSLATE,// 40. Cohere translate       (Cohere direct)
  // AI_MODELS.COHERE_CMD_R removed — GitHub Models HTTP 400 "unknown_model: Cohere-command-r-08-2024" (2026-07-05, confirmed retired live)
  AI_MODELS.COH_CMD_R,          // 41b. Cohere Command R      (Cohere direct - 1000/month)
  // GROQ_LLAMA_3_1_70B removed — decommissioned 2026-03 (HTTP 422 from Groq)
  AI_MODELS.CF_MISTRAL_SM_31,   // 42. Mistral Small 3.1      (Cloudflare Workers AI)
  AI_MODELS.DEEPSEEK_R1_0528,   // 43. DeepSeek R1 0528       (GitHub Models)
  AI_MODELS.DEEPSEEK_R1,        // 44. DeepSeek R1 reasoning  (GitHub Models)
  AI_MODELS.GROQ_LLAMA_4_SCT,   // 45. Llama 4 Scout          (Groq)
  AI_MODELS.COH_AYA_32B,        // 46. Aya Expanse 32B        (Cohere direct)
  AI_MODELS.OR_GEMMA_4_31B,     // 47. Gemma 4 31B             (OpenRouter free — replaces Mistral Small 3.1)
  // OR_MISTRAL_SM removed from OpenRouter free list (2026-04)
  // MAI_DS_R1 removed — GitHub Models HTTP 400 "unknown_model" (2026-04)
  // AI_MODELS.O4_MINI removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  AI_MODELS.CODESTRAL,          // 50. Mistral Codestral      (GitHub Models)
  AI_MODELS.CF_QWEN3_30B,       // 52. Qwen3 30B              (Cloudflare Workers AI)
  AI_MODELS.OR_QWEN3_CODER,     // 53. Qwen3 Coder            (OpenRouter free)
  // CB_GPT_OSS_120B removed — Cerebras HTTP 404 "Model gpt-oss-120b does not exist" (2026-04)
  // GROQ_GEMMA2_9B removed — Groq HTTP 400 "model has been decommissioned" (2026-04)
  AI_MODELS.GROQ_LLAMA_3_1_8B,  // 54. Llama 3.1 8B instant   (Groq)
  AI_MODELS.GROQ_GPT_OSS_SAFE,  // 54b. GPT-OSS Safeguard 20B (Groq — 1000/day)
  // MISTRAL_SM_31_GH removed — GitHub Models HTTP 404 "unknown_model" (2026-04)
  AI_MODELS.PHI_4_MINI_INST,    // 54d. Phi-4 mini instruct   (GitHub Models)
  // SN_DEEPSEEK_V3 removed — SambaNova HTTP 402 PAYMENT_METHOD_REQUIRED (2026-04)
  // SN_QWEN_2_5_72B removed — SambaNova HTTP 402 PAYMENT_METHOD_REQUIRED (2026-04)
  AI_MODELS.OR_GEMMA_4_26B,     // 55. Gemma 4 26B MoE         (OpenRouter free — replaces DeepSeek R1 Zero)
  // OR_DEEPSEEK_R1Z removed from OpenRouter free list (2026-04)
  // GROQ_COMPOUND_MINI removed — Groq HTTP 404 "model compound-mini does not exist" (2026-04)
  // AI_MODELS.LLAMA_3_1_8B removed chain — GitHub Models HTTP 400 "unknown_model: Meta-Llama-3.1-8B-Instruct" (2026-07-05, confirmed retired live, 20x in 30-run sample)
  AI_MODELS.MINISTRAL_3B,       // 57. Mistral 3B fast        (GitHub Models)
  AI_MODELS.CF_GPT_OSS_20B,     // 58. GPT-OSS 20B            (Cloudflare Workers AI)
  // AI_MODELS.O3_MINI removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // AI_MODELS.O1_MINI removed — GitHub Models HTTP 400 "unavailable_model" (2026-05-18)
  // CDSTRL_LATEST removed — codestral.mistral.ai endpoint returns HTTP 401
  // Unauthorized (stale Codestral key, distinct from MISTRAL_API_KEY). Tracked
  // in run 25874585556 (2026-05-14). MISTRAL_CODESTRAL on Mistral La Plateforme
  // (same key, different endpoint) replaced it until 2026-09-25, when Mistral
  // itself was retired (HTTP 402, see RETIRED_FREE_PROVIDERS).
  // AI_MODELS.MISTRAL_NEMO removed — Mistral HTTP 402 "Check your subscription" (2026-09-25, smoke-test run 35995800618: 8/8); provider spento, vedi RETIRED_FREE_PROVIDERS
  AI_MODELS.PHI_4_MINI_REASON,  // 63. Phi-4 mini reasoning   (GitHub Models)
  AI_MODELS.OR_TRINITY,         // 64. Arcee Trinity Large    (OpenRouter free)
  // AI_MODELS.MISTRAL_8B removed — Mistral HTTP 402 "Check your subscription" (2026-09-25, smoke-test run 35995800618: 8/8); provider spento, vedi RETIRED_FREE_PROVIDERS
  AI_MODELS.OR_DOLPHIN_24B,     // 66. Dolphin Mistral 24B     (OpenRouter free — replaces Mistral Nemo)
  // OR_MISTRAL_NEMO removed from OpenRouter free list (2026-04)
  // CF_GEMMA_3_12B removed — Cloudflare Workers AI HTTP 400 "Model has been deprecated: This model was deprecated on 2026-05-30." (2026-06-15, run 27544487773); OR_GEMMA_3_12B mirror still in chain
  // AI_MODELS.CB_LLAMA_3_1_8B removed — Cerebras HTTP 402 "payment_required" (2026-09-25, smoke-test run 35995800618: 2/2); provider spento, vedi RETIRED_FREE_PROVIDERS
  // TGT_QWEN_2_5_7B removed — Together AI HTTP 401 (account unauthorized 2026-03)
  // TGT_MISTRAL_7B removed — Together AI HTTP 401 (account unauthorized 2026-03)
  // FW_LLAMA_3_1_8B removed — Fireworks AI HTTP 404 (model not found 2026-03)
  // FW_MIXTRAL_8X7B removed — Fireworks AI HTTP 404 (model not found 2026-03)
  // NV_NEMOTRON_70B removed — NVIDIA NIM HTTP 404 (model not found 2026-03)
  AI_MODELS.CF_GLM_47_FLASH,    // 69. GLM 4.7 Flash           (Cloudflare Workers AI)
  // NV_NEMOTRON_49B removed — NVIDIA NIM HTTP 404 "Not Found for account" (2026-06-15, run 27544487773); no longer served on this NVIDIA account
  // AI_MODELS.NV_LLAMA_3_1_8B / NV_MISTRAL_SM_4 / NV_NEMOTRON_NANO_9B removed — NVIDIA NIM HTTP 410 "has reached its end of life on 2026-08-26" (2026-09-24, run 35995800618)
  // AI_MODELS.NV_PHI_3_MINI removed — NVIDIA NIM HTTP 404 "404 page not found" (2026-05-18)
  // AI_MODELS.CF_DEEPSEEK_R1_32B removed — Cloudflare HTTP 400 "No such model @cf/deepseek/deepseek-r1-distill-qwen-32b" (2026-05-18)
  // CF_GRANITE_4_MICRO removed — "No such model @cf/ibm/granite-4.0-h-micro" (2026-04)
  // HF_MISTRAL_7B removed — HuggingFace HTTP 400 "not a chat model" (2026-04)
  // HF_ZEPHYR_7B removed — HuggingFace HTTP 400 "not supported by any provider" (2026-04)
  // ── Extended capacity: new OpenRouter free models (200 req/day each) ──
  AI_MODELS.OR_NV_NEMOTRON_120B, // 74. NVIDIA Nemotron 120B   (OpenRouter free)
  AI_MODELS.OR_QWEN3_NEXT_80B,   // 75. Qwen3 Next 80B         (OpenRouter free)
  AI_MODELS.OR_STEPFUN_FLASH,    // 76. StepFun 3.5 Flash       (OpenRouter free)
  AI_MODELS.OR_NV_NEMOTRON_30B,  // 77. NVIDIA Nemotron 30B    (OpenRouter free)
  AI_MODELS.OR_MINIMAX_M25,      // 78. MiniMax M2.5            (OpenRouter free)
  AI_MODELS.OR_GPT_OSS_120B,     // 79. GPT-OSS 120B            (OpenRouter free)
  AI_MODELS.OR_HERMES_405B,      // 80. Hermes 3 405B           (OpenRouter free)
  AI_MODELS.OR_GLM_45_AIR,       // 81. GLM 4.5 Air             (OpenRouter free)
  AI_MODELS.OR_GEMMA_3_12B,      // 82. Gemma 3 12B             (OpenRouter free)
  AI_MODELS.OR_NV_NEMOTRON_9B,   // 83. NVIDIA Nemotron 9B     (OpenRouter free)
  AI_MODELS.OR_TRINITY_MINI,     // 84. Arcee Trinity Mini      (OpenRouter free)
  // ── Extended capacity: additional Groq models (1000 req/day each) ──
  // AI_MODELS.GROQ_LLAMA3_8B removed — Groq HTTP 400 "model `llama3-8b-8192` has been decommissioned" (2026-05-18)
  // AI_MODELS.GROQ_LLAMA3_70B removed — Groq HTTP 400 "model `llama3-70b-8192` has been decommissioned" (2026-05-18)
  // AI_MODELS.GROQ_KIMI_K2_0905 removed — Groq HTTP 404 "model `moonshotai/kimi-k2-instruct-0905` does not exist" (2026-05-18)
  // ── Extended capacity: new models (2026-04) ──
  AI_MODELS.COH_CMD_R7B,         // 88. Cohere R7B              (Cohere direct)
  // ── Extended capacity: new OpenRouter free models (2026-04, replacing removed models) ──
  AI_MODELS.OR_GPT_OSS_20B,      // 89. GPT-OSS 20B              (OpenRouter free — replaces DeepSeek V3)
  AI_MODELS.OR_NV_NEMOTRON_12B_VL, // 90. Nemotron 12B VL         (OpenRouter free — replaces Qwen 2.5 72B)
  AI_MODELS.OR_GEMMA_3N_E4B,     // 91. Gemma 3n E4B              (OpenRouter free — replaces Phi-4)
  // OR_DEEPSEEK_V3, OR_QWEN_2_5_72B, OR_PHI_4, OR_PHI_4_REASON removed from OpenRouter free list (2026-04)
  // OR_KIMI_K2, OR_DEEPSEEK_R1, OR_LLAMA_4_MAVERICK, OR_MISTRAL_SM_31 removed from OpenRouter free list (2026-04)
  // AI_MODELS.GROQ_LLAMA_4_MAV removed — Groq HTTP 404 "model `meta-llama/llama-4-maverick-17b-128e-instruct` does not exist" (2026-05-18)
  // AI_MODELS.GROQ_QWQ_32B removed — Groq HTTP 404 "model `qwen/qwq-32b` does not exist" (2026-05-18)
  AI_MODELS.GROQ_COMPOUND,       // 94. Compound Beta             (Groq)
  // AI_MODELS.HF_LLAMA_3_3_70B removed — HuggingFace HTTP 402 "depleted your monthly included credits" (2026-09-25, smoke-test run 35995800618: 3/3); provider spento, vedi RETIRED_FREE_PROVIDERS
  // AI_MODELS.HF_QWEN_2_5_72B removed — HuggingFace HTTP 402 "depleted your monthly included credits" (2026-09-25, smoke-test run 35995800618: 3/3); provider spento, vedi RETIRED_FREE_PROVIDERS
  // AI_MODELS.HF_GEMMA_3_27B removed — HuggingFace HTTP 402 "depleted your monthly included credits" (2026-09-25, smoke-test run 35995800618: 3/3); provider spento, vedi RETIRED_FREE_PROVIDERS
  // HF_MISTRAL_SM removed — HuggingFace HTTP 400 "not a chat model" (2026-04)

  // ── Chutes.ai: SKIPPED — paid per-token; smoke test returned HTTP 402
  // ("balance $0.0"). Re-add CH_DEEPSEEK_V32 / CH_KIMI_K26 / CH_GLM_5 /
  // CH_QWEN_3_5_397B / CH_MINIMAX_M25 here once the account is funded.

  // ── Z.AI GLM free tier (added + verified 2026-05-18) ──
  // Only glm-4.5-flash is free with the issued key; smoke test 200 OK.
  AI_MODELS.ZAI_GLM_45_FLASH,    // 98. GLM 4.5 Flash              (Z.AI free)

  // ── Extended OpenRouter 2026-05 free additions ──
  // AI_MODELS.OR_QWEN3_CODER_PLUS removed — OpenRouter HTTP 404 "No endpoints found for qwen/qwen3-coder-plus:free" (2026-05-18)
  // AI_MODELS.OR_KIMI_K2_0905 removed — OpenRouter HTTP 404 "No endpoints found for moonshotai/kimi-k2-0905:free" (2026-05-18)
  // AI_MODELS.OR_GLM_46 removed — OpenRouter HTTP 404 "No endpoints found for z-ai/glm-4.6:free" (2026-05-18)
  // AI_MODELS.OR_DEEPSEEK_V32 removed — OpenRouter HTTP 404 "No endpoints found for deepseek/deepseek-v3.2-exp:free" (2026-05-18)
  // AI_MODELS.OR_MERIDIAN_8B removed — OpenRouter HTTP 400 "cognitivecomputations/meridian-8b:free is not a valid model ID" (2026-05-18)

  // ── Extended Groq 2026-05 additions ──
  // AI_MODELS.GROQ_LLAMA_4_MAV_INSTR removed — Groq HTTP 404 "model `…-128e-instruct-fp8` does not exist" (2026-05-18)
  // AI_MODELS.GROQ_DEEPSEEK_R1_DIST removed — Groq HTTP 400 "model `deepseek-r1-distill-llama-70b` has been decommissioned" (2026-05-18)

  // ── Extended Cerebras 2026-05 additions ──
  // AI_MODELS.CB_QWEN3_CODER_480B removed — Cerebras HTTP 404 "Model qwen-3-coder-480b does not exist" (2026-05-18)
  // AI_MODELS.CB_GPT_OSS_20B_2 removed — Cerebras HTTP 404 "Model gpt-oss-20b does not exist" (2026-05-18)

  // ── Replacements for the 33 models pruned 2026-05-18 (each smoke-tested live) ──
  // Gemini "always latest stable" aliases — retired from the active chain.
  // AI_MODELS.GEMINI_2_FLASH_LITE removed — Gemini API HTTP 404 "no longer available" (2026-09-24, run 35995800618)
  // Groq compound full (not just mini)
  AI_MODELS.GROQ_COMPOUND_FULL,
  // OpenRouter free additions
  AI_MODELS.OR_DEEPSEEK_V4_FLASH,       // DeepSeek V4 flash on OR :free
  AI_MODELS.OR_LLAMA_3_2_3B,            // Llama 3.2 3B small/fast on OR :free
  // AI_MODELS.MISTRAL_MEDIUM / MISTRAL_MAGISTRAL_SMALL / MISTRAL_DEVSTRAL_MEDIUM / MISTRAL_3B removed — Mistral HTTP 402 "Check your subscription" (2026-09-25, smoke-test run 35995800618: 8/8); provider spento, vedi RETIRED_FREE_PROVIDERS

  // ── Candidate additions (2026-05-27) — pending smoke-test validation ──
  // Added to widen provider coverage. The smoke-test-models workflow records
  // pass/fail per id; failures get the standard "removed — HTTP NNN" comment
  // and are dropped in a follow-up. Until then they live here so dispatching
  // the smoke test reports their real status.
  AI_MODELS.CF_LLAMA_3_2_3B,            // Llama 3.2 3B               (Cloudflare Workers AI)
  AI_MODELS.CF_LLAMA_3_2_1B,            // Llama 3.2 1B small/fast    (Cloudflare Workers AI)
  // AI_MODELS.CF_QWEN_25_CODER_32B removed — wrapper crash "text.replace is not a function" (2026-05-27, run 26537033519).
  // AI_MODELS.GROQ_LLAMA_3_3_SPEC removed — Groq HTTP 400 "decommissioned" (2026-05-27, run 26537033519).

  // Last-resort local model. Always sorted below every real remote API
  // (sortChainByScore / _lastResortTier — local/ is never a member of
  // AI_COMPETING_TIERS, see that const's doc comment) and skipped entirely
  // unless LOCAL_LLM_ENABLED — so when every remote provider above is
  // daily-exhausted, generation still produces instead of deferring.
  AI_MODELS.LOCAL_FALLBACK,

  // Self-hosted local AI gateway (OmniRoute), opt-in pilot. Since 2026-07-29
  // (AI_COMPETING_TIERS default) this tier is PROMOTED to tier-0 — it competes
  // on real Firestore score against every normal model above, it does NOT get
  // sorted relative to LOCAL_FALLBACK/CLAUDE_CLI_HAIKU by tier rank anymore.
  // Bottom-of-array position here is deliberate ramp-up: initial score 0 +
  // index tiebreak means it starts BEHIND models with accumulated positive
  // score, rising only through real successes (see _lastResortTier /
  // AI_COMPETING_TIERS doc comment). Set AI_COMPETING_TIERS='' to fall back to
  // the pre-2026-07-29 pinned-last-resort behavior (order still governed by
  // AI_LAST_RESORT_ORDER in that mode). Skipped entirely unless
  // OMNIROUTE_ENABLED is set.
  AI_MODELS.OMNIROUTE_AUTO,

  // Claude CLI Haiku, opt-in via Remote Config + CLAUDE_CODE_OAUTH_TOKEN.
  // Since 2026-07-29 (AI_COMPETING_TIERS default) also PROMOTED to tier-0 —
  // same mechanism as OMNIROUTE_AUTO above, same bottom-of-array ramp-up
  // rationale. Additionally capped by CLAUDE_CLI_MAX_CALLS_PER_RUN (default
  // 25/run) since this tier burns the shared Max-subscription quota that also
  // powers pr-review-loop.yml/issue-fix.yml — see the callLLM loop's cap
  // check. Set AI_COMPETING_TIERS='' to restore pinned-last-resort behavior.
];

// ── Provider constants ───────────────────────────────────────
const PROVIDER = Object.freeze({
  GITHUB:      'github',
  GEMINI:      'gemini',
  GROQ:        'groq',
  OPENROUTER:  'openrouter',
  CEREBRAS:    'cerebras',
  TOGETHER:    'together',
  FIREWORKS:   'fireworks',
  NVIDIA:      'nvidia',
  HUGGINGFACE: 'huggingface',
  SAMBANOVA:   'sambanova',
  COHERE:      'cohere',
  CLOUDFLARE:  'cloudflare',
  MISTRAL:     'mistral',
  CODESTRAL:   'codestral',
  CHUTES:      'chutes',
  ZAI:         'zai',
  // Local OpenAI-compatible server (llama.cpp / ollama) on the CI runner or a
  // self-hosted VM. Opt-in last-resort: when EVERY remote free-tier provider is
  // daily-exhausted (the recurring "tutti i modelli esauriti" defer), generation
  // would otherwise produce 0 articles for that window. A local open-source model
  // (e.g. Qwen2.5) keeps the funnel producing at $0/zero-quota. See _callLocal.
  LOCAL:       'local',
  // Codex CLI subscription lane through the action-owned Unix socket broker.
  CODEX_CLI:   'codex_cli',
  // Claude CLI subprocess (Haiku), opt-in via Remote Config. Tier-0 (competing)
  // by default since 2026-07-29 — see AI_MODELS.CLAUDE_CLI_HAIKU /
  // AI_COMPETING_TIERS. _isLastResortProvider() still exempts it from
  // markModelExhausted/429-ban regardless of tier rank (technical property:
  // no daily-quota concept for a local CLI call, not a rank statement).
  // See AI_MODELS.CLAUDE_CLI_HAIKU / _callClaudeCli.
  CLAUDE_CLI:  'claude_cli',
  // Self-hosted local AI gateway (OmniRoute — Homebrew CLI, OpenAI-compatible
  // /v1/chat/completions on http://localhost:20128). Opt-in pilot, tier-0
  // (competing) by default since 2026-07-29 — see AI_COMPETING_TIERS. Single
  // model id calls with model:"auto" so OmniRoute does its OWN internal
  // multi-provider fallback across whatever it
  // has registered — we deliberately don't mirror its provider roster here.
  // See AI_MODELS.OMNIROUTE_AUTO / _callOmniRoute.
  OMNIROUTE:   'omniroute',
});

// ── Provider free spenti (decisione del proprietario, 2026-09-25) ────────────
// «Per le free ai provider, sostituiscile con codex luna Max». Questi account
// non servono piu' una sola chiamata, e non per quota giornaliera: lo
// smoke-test del sito (smoke-test-ai-models.yml, run 35602541133 del
// 2026-09-21 e 35995800618 del 2026-09-24) e la discovery di ogni run li
// trovano a terra in modo permanente:
//   - Mistral      8/8 HTTP 402 «Check your subscription», listing 402
//   - SambaNova    7/7 HTTP 402 PAYMENT_METHOD_REQUIRED (id reiniettati dalla discovery)
//   - Cerebras     2/2 HTTP 402 payment_required (id reiniettati dalla discovery)
//   - HuggingFace  3/3 HTTP 402 «depleted your monthly included credits»
//   - Together     listing HTTP 401, Fireworks listing HTTP 412
// Ogni tentativo costava un fallback sprecato davanti al modello che poi
// rispondeva. I loro id escono da DEFAULT_CHAIN (restano in AI_MODELS, come
// ogni modello ritirato) e `discoverFreeModels` non ne interroga piu' il
// listing, cosi' non rientrano dalla porta dinamica. Le chiamate che cadevano
// su di loro le serve Codex Luna Max dove il chiamante lo preferisce (`prefer`
// o AI_MODELS_PREFER, es. PREFERRED_GENERATION_MODELS in create-article.mjs)
// e, dietro, i provider free che rispondono ancora. Riattivarne uno quando
// l'account torna utilizzabile: toglierlo da qui e rimettere i suoi id in
// DEFAULT_CHAIN.
export const RETIRED_FREE_PROVIDERS = Object.freeze([
  PROVIDER.MISTRAL,
  PROVIDER.SAMBANOVA,
  PROVIDER.CEREBRAS,
  PROVIDER.HUGGINGFACE,
  PROVIDER.TOGETHER,
  PROVIDER.FIREWORKS,
]);
const _RETIRED_FREE_PROVIDER_SET = new Set(RETIRED_FREE_PROVIDERS);

// ── Endpoints ────────────────────────────────────────────────
const GH_MODELS_BASE      = GH_MODELS_URL;
export const GH_MODELS_CATALOG_URL = new URL('/catalog/models', GH_MODELS_BASE).toString();
const GH_MODELS_BROWNOUT_STATUS = 410;
const GEMINI_API_BASE     = 'https://generativelanguage.googleapis.com/v1beta/models';
const GROQ_API_BASE       = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1/chat/completions';
const CEREBRAS_API_BASE   = 'https://api.cerebras.ai/v1/chat/completions';
const TOGETHER_API_BASE   = 'https://api.together.xyz/v1/chat/completions';
const FIREWORKS_API_BASE  = 'https://api.fireworks.ai/inference/v1/chat/completions';
const NVIDIA_API_BASE     = 'https://integrate.api.nvidia.com/v1/chat/completions';
const HUGGINGFACE_API_BASE = 'https://router.huggingface.co/v1/chat/completions';
const SAMBANOVA_API_BASE   = 'https://api.sambanova.ai/v1/chat/completions';
const COHERE_API_BASE      = 'https://api.cohere.ai/compatibility/v1/chat/completions';
const MISTRAL_API_BASE     = 'https://api.mistral.ai/v1/chat/completions';
const CODESTRAL_API_BASE   = 'https://codestral.mistral.ai/v1/chat/completions';
const CHUTES_API_BASE      = 'https://llm.chutes.ai/v1/chat/completions';
const ZAI_API_BASE         = 'https://api.z.ai/api/paas/v4/chat/completions';

function _githubModelsError(message, reason = 'github_models_mapping_unavailable', {
  nonRetryable = true,
  markExhausted = true,
  transportFault = false,
  githubModelsCatalogFault = false,
  githubModelsCatalogAccountFailure = false,
  githubModelsMappingFault = false,
} = {}) {
  return Object.assign(new Error(`[GitHub] ${message}`), {
    nonRetryable,
    nonRetryableReason: reason,
    markExhausted,
    ...(transportFault ? { transportFault: true } : {}),
    ...(githubModelsCatalogFault ? { githubModelsCatalogFault: true } : {}),
    ...(githubModelsCatalogAccountFailure ? { githubModelsCatalogAccountFailure: true } : {}),
    ...(githubModelsMappingFault ? { githubModelsMappingFault: true } : {}),
  });
}

function _githubModelsCatalogTransportError(message, status = 0) {
  const accountFailure = status === 401 || status === 429;
  const shownStatus = status ? ` HTTP ${status}` : '';
  return _githubModelsError(
    `catalogo GitHub Models non disponibile${shownStatus}: ${message}`,
    'github_models_catalog_unavailable',
    {
      nonRetryable: false,
      markExhausted: false,
      transportFault: true,
      githubModelsCatalogFault: true,
      githubModelsCatalogAccountFailure: accountFailure,
    },
  );
}

function _githubCatalogEntries(catalog) {
  if (Array.isArray(catalog)) return catalog;
  if (!catalog || typeof catalog !== 'object') return [];
  const arrays = ['models', 'data', 'items']
    .filter((key) => Object.prototype.hasOwnProperty.call(catalog, key))
    .filter((key) => Array.isArray(catalog[key]))
    .map((key) => catalog[key]);
  const populated = arrays.filter((entries) => entries.length > 0);
  if (populated.length > 1) return null;
  return populated[0] || arrays[0] || [];
}

function _githubCatalogPublisher(entry) {
  const publisher = entry && typeof entry === 'object' ? entry.publisher : null;
  if (typeof publisher === 'string') return publisher.trim();
  if (!publisher || typeof publisher !== 'object') return '';
  return String(publisher.slug || publisher.id || '').trim();
}

/** Resolve a bare roster id only from an observed GitHub Models catalog. */
export function qualifyGitHubModelId(model, catalog) {
  const id = String(model || '').trim();
  if (!id) throw _githubModelsError('model id vuoto');
  if (id.includes('/')) return id;
  if (!catalog) {
    throw _githubModelsError(
      `publisher non osservabile per ${id}: catalogo GitHub Models non disponibile (brownout 410)`,
      'github_models_catalog_brownout',
    );
  }

  const entries = _githubCatalogEntries(catalog);
  if (entries === null) {
    throw _githubModelsCatalogTransportError('envelope JSON ambiguo: piu liste popolate');
  }
  const qualified = new Set();
  for (const entry of entries) {
    const values = typeof entry === 'string'
      ? [entry]
      : [entry?.id, entry?.model, entry?.modelId, entry?.name];
    const publisher = _githubCatalogPublisher(entry);
    for (const value of values) {
      const candidate = String(value || '').trim();
      if (!candidate) continue;
      const bare = candidate.includes('/') ? candidate.slice(candidate.lastIndexOf('/') + 1) : candidate;
      if (bare !== id) continue;
      if (candidate.includes('/')) qualified.add(candidate);
      else if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(publisher)) qualified.add(`${publisher}/${candidate}`);
    }
  }

  if (qualified.size === 1) return [...qualified][0];
  if (qualified.size === 0) {
    throw _githubModelsError(
      `nessun publisher osservato nel catalogo per ${id}`,
      'github_models_mapping_unavailable',
      { githubModelsMappingFault: true },
    );
  }
  throw _githubModelsError(
    `publisher ambiguo nel catalogo per ${id}`,
    'github_models_mapping_ambiguous',
    { githubModelsMappingFault: true },
  );
}

const _githubModelsCatalogPromises = new Map();
const _githubModelsCatalogFaults = new Map();

// GitHub Models e' stato ritirato il 2026-07-30: catalogo, API di inferenza e
// playground chiusi, senza un endpoint sostitutivo
// (https://github.blog/changelog/2026-07-30-github-models-is-now-retired/).
// Da allora models.github.ai risponde `200 text/plain` con «OK» a qualunque
// path e a qualunque PAT. Quella risposta non e' un guasto di trasporto da
// riprovare: e' il servizio che non c'e' piu'. Letta come guasto transitorio
// (`nonRetryable: false`, score invariato) faceva provare ogni modello GitHub
// della catena a ogni chiamata: 755 righe «catalogo GitHub Models non
// disponibile» nel log di seco-jobroom e 285 in quello di skan del 2026-12-14
// (Cloud Run), 318 fallback in una sola localizzazione. Riconosciuta, spegne i
// modelli GitHub per il resto del processo (`_githubModelsRetired`): la catena
// li salta prima di ogni altro controllo, senza una riga in `errors` e senza
// toccare il punteggio dei modelli. Un body JSON troncato (`{`), un 5xx o un
// errore di rete restano invece guasti transitori, come prima.
// Stesso comportamento del gemello del corpus (generator/scripts/lib/ai-models.mjs).
export function isGitHubModelsRetiredResponse(status, contentType, body) {
  return Number(status) === 200
    && /^text\/plain\b/i.test(String(contentType || '').trim())
    && /^ok$/i.test(String(body ?? '').trim());
}
let _githubModelsRetired = false;
export function isGitHubModelsRetired() { return _githubModelsRetired; }

async function _getGitHubModelsCatalog(apiKey, timeout) {
  const cacheKey = String(apiKey || '');
  const fault = _githubModelsCatalogFaults.get(cacheKey);
  if (fault) throw fault;
  const cached = _githubModelsCatalogPromises.get(cacheKey);
  if (cached) return cached;
  const timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : 30000;
  const promise = (async () => {
    let res;
    try {
      res = await fetch(GH_MODELS_CATALOG_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw _githubModelsCatalogTransportError(error?.message || 'errore di trasporto');
    }
    const raw = await res.text();
    const lower = raw.toLowerCase();
    if (!res.ok) {
      if (res.status === GH_MODELS_BROWNOUT_STATUS || lower.includes('github_models_retirement_brownout')) {
        throw _githubModelsError(
          `catalogo GitHub Models non disponibile (brownout ${res.status})`,
          'github_models_catalog_brownout',
        );
      }
      throw _githubModelsCatalogTransportError('risposta HTTP non riuscita', res.status);
    }
    if (isGitHubModelsRetiredResponse(res.status, res.headers?.get?.('content-type'), raw)) {
      _githubModelsRetired = true;
      console.warn('⚠️  [GitHub] GitHub Models e\' ritirato (models.github.ai risponde «OK» a ogni richiesta): modelli GitHub esclusi per il resto della run');
      throw _githubModelsError(
        'catalogo GitHub Models ritirato: models.github.ai risponde «OK» a ogni richiesta (servizio chiuso il 2026-07-30)',
        'github_models_retired',
      );
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Tipo e inizio del corpo nel messaggio: dal 2026-09 il catalogo risponde
      // 200 `text/plain` "OK" a ogni PAT (e l'host fa lo stesso su qualunque
      // path), e "JSON non valido" da solo non lo lasciava vedere nei log.
      const contentType = res.headers?.get?.('content-type') || 'n/d';
      // `|` separa le cause nel riepilogo `Errors:` di callLLM: non va nel corpo.
      const preview = raw.replace(/\s+/g, ' ').replace(/\|/g, '/').trim().slice(0, 40);
      throw _githubModelsCatalogTransportError(
        `JSON non valido (HTTP ${res.status}, content-type ${contentType}, corpo "${preview}")`,
      );
    }
    const hasCatalogArray = Array.isArray(parsed)
      || ['models', 'data', 'items'].some((key) => Array.isArray(parsed?.[key]));
    if (!hasCatalogArray) throw _githubModelsCatalogTransportError('forma JSON non valida');
    if (_githubCatalogEntries(parsed) === null) {
      throw _githubModelsCatalogTransportError('envelope JSON ambiguo: piu liste popolate');
    }
    return parsed;
  })();
  const tracked = promise.catch((error) => {
    if (error?.nonRetryableReason !== 'github_models_catalog_brownout'
        && error?.nonRetryableReason !== 'github_models_retired'
        && _githubModelsCatalogPromises.get(cacheKey) === tracked) {
      _githubModelsCatalogPromises.delete(cacheKey);
      _githubModelsCatalogFaults.set(cacheKey, error);
    }
    throw error;
  });
  _githubModelsCatalogPromises.set(cacheKey, tracked);
  return tracked;
}

// ── Local LLM (llama.cpp / ollama, OpenAI-compatible) ────────
// Opt-in: inert unless LOCAL_LLM_ENABLED is truthy. Default endpoint targets a
// llama.cpp `--server` (port 8080); ollama users set LOCAL_LLM_URL to its
// :11434/v1 endpoint. The served model name is a free-text label — the actual
// weights are whatever the local server has loaded — so we keep a stable id.
const LOCAL_LLM_DEFAULT_URL   = 'http://127.0.0.1:8080/v1/chat/completions';
const LOCAL_LLM_DEFAULT_MODEL = 'local-fallback';
export function isLocalLlmEnabled()  { return /^(1|true|yes|on)$/i.test((process.env.LOCAL_LLM_ENABLED || '').trim()); }
function getLocalLlmUrl()     { return (process.env.LOCAL_LLM_URL || LOCAL_LLM_DEFAULT_URL).trim(); }
function getLocalLlmModelId() { return (process.env.LOCAL_LLM_MODEL || LOCAL_LLM_DEFAULT_MODEL).trim(); }
// llama.cpp/ollama ignore the key, but _callOpenAICompatible requires a non-empty
// one; allow an override for servers behind an auth proxy.
function getLocalLlmApiKey()  { return (process.env.LOCAL_LLM_API_KEY || 'local-no-key').trim(); }
// CPU inference is slow; give the local call a generous floor (overridable).
// Fallback-of-fallback only: the generate-article.yml workflow always exports
// LOCAL_LLM_TIMEOUT_MS explicitly when LOCAL_LLM_ENABLED, so this default only
// fires for ad-hoc/manual invocations without that env var set. Kept in sync
// with the workflow's explicit value (1_500_000, sized 2026-07-06 for the
// qwen2.5:14b upgrade) rather than the old 7b-era 600_000 — a smaller floor
// here would silently under-time a 14b call in exactly that manual scenario.
function getLocalLlmTimeoutMs() {
  const v = parseInt((process.env.LOCAL_LLM_TIMEOUT_MS || '').trim(), 10);
  return Number.isFinite(v) && v > 0 ? v : 1_500_000; // 25 min default — see comment above
}

// Tetto per una singola chiamata locale, per quanto grande sia l'allowance
// residua — stesso ruolo di CLAUDE_CLI_MAX_TIMEOUT_MS (vedi il commento sopra
// CLAUDE_CLI_MIN_TIMEOUT_MS: "il floor faceva da soffitto"). Senza un tetto
// che PUO' crescere sopra getLocalLlmTimeoutMs(), quel floor smette di essere
// un minimo e torna a essere l'unico valore possibile anche quando
// l'allowance residua e' molto piu' ampia — stesso pattern segnalato dalla
// review di #451 su _callClaudeCli, non toccato allora perche' fuori dal
// finding originale. Piu' alto del tetto CLI perche' l'inferenza CPU locale
// e' strutturalmente piu' lenta — il floor stesso e' gia' 1.500.000ms (25min)
// di default, contro i 180.000ms del CLI.
const LOCAL_LLM_MAX_TIMEOUT_MS = 3_000_000; // 50 min, 2x il floor di default

// Quota dell'allowance residua concessa a UNA chiamata locale — stessa forma
// e stesso razionale di CLAUDE_CLI_ALLOWANCE_SHARE (vedi quel commento).
// Nessuna evidenza diagnostica di troncamento live come per claude-cli (la
// review di #451 lo nota esplicitamente), ma l'asimmetria "floor che non
// cresce mai dentro l'allowance" e' la stessa per costruzione.
const LOCAL_LLM_ALLOWANCE_SHARE = 1 / 3;

// ── OmniRoute (self-hosted local AI gateway, OpenAI-compatible) ──────
// Opt-in: inert unless OMNIROUTE_ENABLED is truthy. OmniRoute runs
// persistently on the host (Homebrew CLI v3.8.48+, http://localhost:20128)
// with ~78-100+ individually-registered providers and does its OWN internal
// provider fallback when given the literal model id "auto" — confirmed live
// (2026-07-27): a bare {"model":"auto"} POST to /v1/chat/completions is
// accepted as a routing sentinel, even though "auto" itself never appears as
// a literal entry in /v1/models' catalog (only auto/<combo> shortcuts do).
// We intentionally use ONE stable model id here instead of mirroring
// OmniRoute's registered providers as separate AI_MODELS/DEFAULT_CHAIN
// entries — that roster is a developer-local runtime concern (CI registers
// only a small curated set; see scripts/ci/omniroute-poc-register.mjs), not a
// stable identity worth pinning chain entries to, and duplicating it here
// would just re-implement routing OmniRoute already does internally.
const OMNIROUTE_DEFAULT_URL = 'http://127.0.0.1:20128/v1/chat/completions';
export function isOmniRouteEnabled() { return /^(1|true|yes|on)$/i.test((process.env.OMNIROUTE_ENABLED || '').trim()); }
function getOmniRouteUrl() { return (process.env.OMNIROUTE_URL || OMNIROUTE_DEFAULT_URL).trim(); }
// OmniRoute's /v1/chat/completions is unauthenticated by default (session
// cookie only gates /api/* management routes — see
// omniroute-poc-register.mjs); _callOpenAICompatible requires a non-empty
// key, so keep a sentinel, same pattern as Local/getLocalLlmApiKey.
function getOmniRouteApiKey() { return (process.env.OMNIROUTE_API_KEY || 'omniroute-no-key').trim(); }

// ── Claude CLI Haiku fallback: SPENTO nel codice ──
// Decisione del proprietario (2026-09-24, «Disattiva haiku! Voglio solo
// codex»): la lane Claude Haiku e' spenta qui, non solo dal kill-switch di
// Remote Config. ENABLE_HAIKU_ARTICLE_FALLBACK non ha piu' alcun effetto in
// produzione: non rende disponibile `claude-cli/haiku` e non apre ne' chiude
// Codex, che ha il suo interruttore (isCodexArticleLaneSwitchOn qui sotto).
// Con questa funzione a false getApiKeyForProvider(CLAUDE_CLI)
// e' vuota, quindi isModelAvailable e la cascata di callLLM lo saltano anche se
// arriva da `prefer`, `AI_MODELS_PREFER`, `model` o `chain`. Stessa regola del
// gemello in frontaliere-articles (generator/scripts/lib/ai-models.mjs), cosi'
// un trasporto sito→corpus non puo' riaccenderla.
//
// L'unica eccezione e' il seam di test qui sotto: i test della macchina
// claude-cli (stream-json, timeout, cap di chiamate, fallback indiretto a
// Codex) la esercitano attraverso callLLM, che passa da questa funzione. Il
// seam non legge env ne' Remote Config, resetState() lo rispegne, e
// tests/scripts/ai-models-haiku-lane-disabled.test.ts verifica che nessun file
// fuori da tests/ lo chiami.
let _claudeCliLaneEnabledForTests = false;
export function __enableClaudeCliLaneForTests(enabled = true) {
  _claudeCliLaneEnabledForTests = enabled === true;
}
function isClaudeCliFallbackEnabled() {
  return _claudeCliLaneEnabledForTests
    && /^(1|true|yes|on)$/i.test((process.env.ENABLE_HAIKU_ARTICLE_FALLBACK || '').trim());
}
// L'interruttore della lane Codex Luna Max e' SOLO ENABLE_CODEX_ARTICLE_FALLBACK
// (mappato in load-rc-env.mjs, acceso quando non e' impostato: lo spegne solo
// un valore esplicito 0/false/no/off), piu' il socket del broker che la setup
// action pubblica quando CODEX_AUTH_JSON c'e' e il broker e' pronto. Fino al
// 2026-09-24 il gate dell'action ricadeva su ENABLE_HAIKU_ARTICLE_FALLBACK:
// spegnere Haiku da Remote Config avrebbe spento anche Codex. Stessa regola del
// bash del gate in setup-claude-haiku-fallback/action.yml e del gemello corpus.
const CODEX_ARTICLE_LANE_OFF_RE = /^(0|false|no|off)$/i;
function isCodexArticleLaneSwitchOn() {
  return !CODEX_ARTICLE_LANE_OFF_RE.test((process.env.ENABLE_CODEX_ARTICLE_FALLBACK || '').trim());
}
// Socket del broker che ha risposto ENOENT/ECONNREFUSED: il broker non c'e'
// piu' (cleanup, TTL, processo morto) e non torna in questo job. Senza questo
// ogni chiamata successiva lo ritentava, falliva all'istante e costava -3 di
// score: 30 righe `connect ENOENT` in 80 secondi in send-newsletter run
// 36116142119. Legato al path, non booleano, cosi' un socket nuovo riapre la
// lane.
let _codexBrokerGoneSocket = '';
// Codex is primary: one timeout/quota/auth failure disables the lane for this
// process/run so later newsletter, What's New, translation and article calls
// immediately use the existing provider cascade. Never persist this state;
// the next job gets a fresh broker and a fresh ChatGPT quota window.
let _codexPrimaryCircuitOpen = false;
let _codexPrimaryCircuitReason = '';
function isCodexCliPrimaryEnabled() {
  const socketPath = String(process.env.CODEX_AUTH_BROKER_SOCKET || '').trim();
  return isCodexArticleLaneSwitchOn()
    && !!socketPath
    && socketPath !== _codexBrokerGoneSocket
    && !_codexPrimaryCircuitOpen;
}
function _codexPrimaryCircuitReasonFor(provider) {
  if (provider !== PROVIDER.CODEX_CLI || !_codexPrimaryCircuitOpen) return '';
  return `Codex primary circuit open for this run (${_codexPrimaryCircuitReason || 'broker failure'})`;
}
function _codexPrimaryFailureReason(error) {
  const msg = String(error?.message || error || '');
  if (error?.transportFault || /broker|socket|temporarily unavailable|connection closed/i.test(msg)) {
    if (/quota|rate.?limit|request limit|usage limit|429/i.test(msg)) return 'quota/rate-limit';
    if (/timeout|timed out|aborted/i.test(msg)) return 'timeout';
    return 'broker transport/auth unavailable';
  }
  if (_isTimeoutError(error) || /timeout|timed out|aborted/i.test(msg)) return 'timeout';
  if (isQuotaExhaustedError(error) || /quota|rate.?limit|request limit|usage limit|429/i.test(msg)) return 'quota/rate-limit';
  if (/auth|unauthori[sz]|credential|login|token|not configured/i.test(msg)) return 'broker/auth unavailable';
  return '';
}
function _codexSafeDiagnostic(value) {
  let safe = String(value ?? '');
  const secrets = new Set();
  for (const key of ['CODEX_AUTH_JSON', 'CODEX_AUTH_TOKEN', 'CODEX_AUTH_SECRET']) {
    const raw = String(process.env[key] || ''); // env-scan: fixed local allowlist of secret names; not an endpoint lookup.
    if (raw.length >= 4) secrets.add(raw);
    if (key === 'CODEX_AUTH_JSON' && raw) {
      try {
        const parsed = JSON.parse(raw);
        const collect = (item) => {
          if (typeof item === 'string' && item.length >= 4) secrets.add(item);
          else if (item && typeof item === 'object') Object.values(item).forEach(collect);
        };
        collect(parsed);
      } catch { /* malformed value: the raw value is still redacted */ }
    }
  }
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    safe = safe.split(secret).join('[redacted]');
  }
  return safe;
}
function _tripCodexPrimaryCircuit(error) {
  if (_codexPrimaryCircuitOpen) return;
  const reason = _codexPrimaryFailureReason(error);
  if (!reason) return;
  _codexPrimaryCircuitOpen = true;
  _codexPrimaryCircuitReason = reason;
  console.warn(`⏹️  [codex-cli] primary lane disabled for the rest of this run (${reason}); using the normal fallback chain`);
}
// Motivo dello skip quando la lane e' spenta perche' il broker e' sparito. Non
// «no API key»: quella frase e' vocabolario PERSISTENTE per
// classifyExhaustionCause, e un broker che manca a questo job torna al
// prossimo run — contarlo persistente trasformerebbe un differimento in un
// Workflow Failure (review della gemella del corpus,
// nanakokyobashi-rgb/frontaliere-articles#1874).
function _codexBrokerGoneReason(provider) {
  if (provider !== PROVIDER.CODEX_CLI || !_codexBrokerGoneSocket) return '';
  const socketPath = String(process.env.CODEX_AUTH_BROKER_SOCKET || '').trim();
  return socketPath === _codexBrokerGoneSocket
    ? 'Codex auth broker temporarily unavailable (socket gone for this job)'
    : '';
}
function hasClaudeCodeOauthToken() {
  return !!(process.env.CLAUDE_CODE_OAUTH_TOKEN || '').trim();
}
const CLAUDE_CLI_BIN = (process.env.CLAUDE_CLI_BIN || 'claude').trim();
const CODEX_CLI_MAX_TIMEOUT_MS = 600_000;
const CODEX_CLI_MIN_TIMEOUT_MS = 15_000;
// The production action permits at most three simultaneous requests per job
// (broker_max_concurrency default=3, bounded to 1..6; refresh-sensitive jobs
// fall back to one). The client measures queue wait separately from execution.
// Questo e' il tempo massimo di quell'attesa, separato dal timeout di
// esecuzione, che parte solo quando il broker segnala l'avvio di Codex
// (CODEX_BROKER_START_SIGNAL). 20 + 10 minuti restano sotto il cap duro di
// _hardCallCapMs per codex-cli (~49 minuti), che altrimenti abbandonerebbe la
// chiamata lasciando la richiesta viva in coda. Override: CODEX_BROKER_QUEUE_WAIT_MS.
const CODEX_BROKER_QUEUE_WAIT_DEFAULT_MS = 20 * 60_000;
const CODEX_BROKER_QUEUE_WAIT_MAX_MS = 30 * 60_000;
const CODEX_BROKER_START_SIGNAL = '\x01';
const CODEX_BROKER_GONE_CODES = new Set(['ENOENT', 'ECONNREFUSED', 'ENOTSOCK']);
// Errori del socket che si riparano da soli (broker finito in questo job,
// connessione caduta): vocabolario transitorio. Tutti gli altri — EACCES,
// EPERM, ENAMETOOLONG, EINVAL… — dicono che il broker e' configurato male e
// non si riparano al run successivo: devono votare persistente.
const CODEX_BROKER_TRANSIENT_SOCKET_CODES = new Set([
  ...CODEX_BROKER_GONE_CODES, 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EAGAIN',
]);
const CODEX_FALLBACK_MARKER_PREFIX = 'claude-haiku-codex-fallback';
// The Haiku replacement uses the same Codex Luna Max model/effort as the
// workflow-agent path. It remains one-shot and preserves the caller's
// schema/output contract; if Codex fails, the normal model chain continues.
export const CODEX_INDIRECT_FALLBACK_EFFORT = 'max';

// The Codex subscription fallback is one-shot per GitHub run. The in-process
// flag is only a fast path for callers outside Actions; workflow processes use
// the atomic marker in RUNNER_TEMP below so parallel crawler workers cannot
// multiply the paid/subscription fallback. A failed Codex attempt is not
// retried and the original Claude error continues through callLLM's normal
// fallback chain.
let _codexCliFallbackAttempted = false;

// Flipped true on the first `spawn claude ENOENT` (see the catch block in
// callLLM's fallback loop). Process-local, never persisted — see that comment
// for why this isn't routed through markModelExhausted.
let _claudeCliBinaryMissing = false;
// Same process-local, never-persisted pattern as _claudeCliBinaryMissing, but
// for a timeout storm instead of a missing binary (run 29824354962: 159/162
// claude-cli/haiku calls hit the hard 60s timeout — CI-runner CPU contention
// from N parallel `claude` subprocesses each cold-loading this repo's full
// CLAUDE.md/AGENTS.md + SessionStart hook, ~30min of the run burned on calls
// that were never going to finish in time). claude-cli/haiku is exempt from
// the normal markModelExhausted timeout circuit breaker (_isLastResortProvider,
// see the comment above that function) because for most callers a single
// timeout is a transient blip worth retrying next call. But once several
// timeouts land back-to-back within one run, that's not a blip — it's the
// subprocess itself unable to finish in time — and every further attempt is
// a guaranteed 120s loss for a fallback that already has a template result
// ready. Trip after CLAUDE_CLI_TIMEOUT_STORM_THRESHOLD consecutive timeouts.
//
// The threshold was 8, sized off the 159/162 incident above where volume was
// never the constraint. Issue #432 (2026-08-18) measured the opposite shape:
// runs that only ever offer claude-cli/haiku 2-4 times *total*, each one a
// 120000ms timeout with zero stdout bytes — the counter never gets anywhere
// near 8, so the breaker can't trip at the volume these runs actually
// produce, and every run repays the full storm cost from zero. 3 keeps a
// single transient blip from tripping it (the exemption above still holds:
// one timeout is not a storm) while matching the low end of the observed
// per-run volume, so a 4-attempt storm run now spares its last attempt
// instead of paying for all of them every time.
let _claudeCliConsecutiveTimeouts = 0;
let _claudeCliTimeoutStormDetected = false;
const CLAUDE_CLI_TIMEOUT_STORM_THRESHOLD = 3;

// Same in-run, never-persisted breaker shape as _claudeCliTimeoutStormDetected
// above, omniroute/auto. _isLastResortProvider() exempts OmniRoute from
// markModelExhausted on EVERY failure class (timeout, 429, nonretryable) — no
// daily-quota concept a local gateway. Consequence measured live, run
// 30427526187 (send-newsletter, 2026-07-29): 97 attempts, 0 successes, 74 of
// them 30s timeouts + HTTP 400 "Invalid model name passed in
// model=claude-fable-5" (gateway's own auto-routing picked a model its key
// can't serve). Nothing ever stopped retrying it: ~37min of a 50min job
// burned, score sank -3921. One failure IS worth retrying (gateway
// re-routes internally next call); N back-to-back is the gateway itself
// unusable this run, so stop paying the timeout. Reset on any success.
let _omniRouteConsecutiveFailures = 0;
let _omniRouteFailureStormDetected = false;
const OMNIROUTE_FAILURE_STORM_THRESHOLD = 5;

// Dedicated in-process concurrency cap for claude-cli subprocesses — separate
// from any caller's own concurrency (e.g. send-newsletter.mjs's
// AI_CONCURRENCY=5 pMap, which this file never sees or gates). T2 diagnosis
// (2026-07-28, run 30333856358/30243975255: 0/19 successes, always the hard
// 60s timeout): a solo cold-start measured only ~6-12s wall time locally for
// a matching small/large prompt with the exact production flags — so
// per-call latency alone doesn't explain the timeouts. The pre-existing
// comment above already nails the real cause: run 29824354962 hit 159/162
// timeouts specifically under AI_CONCURRENCY=5 — N heavy `claude` Node
// subprocesses fighting for CPU on a resource-constrained CI runner. Capping
// in-process concurrency here (independent of the consumer) attacks that
// root cause without touching send-newsletter.mjs. Extra callers queue FIFO
// via _withClaudeCliSlot and never deadlock: the slot is always released in
// a `finally`, including on throw/reject.
const CLAUDE_CLI_MAX_CONCURRENCY = 2;

// Soglia oltre la quale una chiamata claude-cli RIUSCITA racconta comunque
// quanto e' costata e dove.
//
// ── PERCHE' SERVE PROPRIO SUL RAMO DI SUCCESSO ─────────────────────────────
//
// `createClaudeCliStreamTrace` raccoglie gia' tutto — primo evento,
// `rate_limit_event`, giri di StructuredOutput — ma `trace.describe()` viene
// chiamato SOLO dai due rami d'errore di `_callClaudeCli`. Finche' il difetto
// era «timeout a 120s» quello bastava, perche' il difetto ERA un errore.
// Non lo e' piu': misurato sulla run 32230961988 (2026-08-19, job `generate`
// 17m00s), `claude-cli/haiku` ha chiuso 3 chiamate su 3 con successo
// impiegando 197s, 206s e 253s — 656s, cioe' il 64% dell'intero job — mentre
// nessun altro modello del roster ha mai superato i 60s. Una diagnostica
// appesa al fallimento e' muta davanti a un difetto che si manifesta come
// lentezza CON successo: il riepilogo del roster dice `claude-cli 3 served/0
// failed` e non una parola su quei 656 secondi.
//
// Il commento di `createClaudeCliStreamTrace` nomina gia' il candidato causale
// piu' forte — lo stesso `CLAUDE_CODE_OAUTH_TOKEN` di piano Max e' condiviso
// con `pr-review-loop`, `issue-fix` e il redflag-fixer, quindi un limite di
// sessione spiegherebbe la forma del difetto — e lo dichiara «oggi
// invisibile». Lo e' ancora, ed e' invisibile per questa ragione qui.
//
// LA DISTINZIONE CHE QUESTA RIGA COMPRA, e perche' vale una PR da sola: i
// rimedi sono opposti e mutuamente esclusivi.
//
//   - tempo prima del primo token (`ttft_ms` alto, o un `rate_limit_event`)
//     → e' CODA, non generazione: il rimedio e' di pianificazione (non far
//       girare la generazione mentre i workflow agentici consumano la stessa
//       quota), e ogni intervento su prompt, schema o timeout e' sprecato;
//   - tempo dopo il primo token (`duration_api_ms` alto con `ttft_ms` basso,
//     molti `output_tokens`/`thinking_tokens`)
//     → e' GENERAZIONE: il rimedio e' la dimensione della risposta, e la
//       pianificazione non c'entra;
//   - `structuredAttempts > 1`
//     → e' l'anello di StructuredOutput che rigenera l'articolo intero, cioe'
//       il cap dichiarato `blocked:` in #487/#6080 «in attesa di una finestra
//       di run post-merge»: questa e' quella finestra.
//
// Questo file ha gia' pagato TRE tentativi alla cieca sullo stesso sintomo
// (floor 60s→120s, il semaforo qui sopra, la soglia del breaker a 3), tutti
// senza un dato su cui puntare — sta scritto nel commento di
// `createClaudeCliStreamTrace`. Questa non e' la quarta: non tocca nessuna
// delle tre leve, e non cambia il comportamento di una sola chiamata.
//
// La soglia e' 60s per allinearsi all'heartbeat `⏳ in-flight Ns` di
// `_callModel`, che e' la definizione di «lenta» gia' in uso in questo file:
// sotto quella soglia la riga non compare e il volume di log resta identico a
// oggi. `0` la spegne del tutto.
// Budget di THINKING concesso al processo `claude`, in token.
//
// ── IL TERMINE DOMINANTE, MISURATO ────────────────────────────────────────
//
// La riga 🐢 introdotta dal giro precedente ha risposto alla domanda che tre
// tentativi alla cieca non avevano potuto porre. Tre chiamate reali di
// `claude-cli/haiku`, 2026-08-19, dai log di produzione:
//
//   run 32261707656   wall 230s   ttft 111s   3 giri   21.166 token out,  9.955 di thinking
//   run 32260372210   wall 181s   ttft 103s   2 giri   17.017 token out,  9.430 di thinking
//   run 32260372210   wall  90s   ttft  85s   1 giro    8.147 token out,  7.601 di thinking
//
// Due letture, ed entrambe puntano qui:
//
//  1. NON e' coda. Il `rate_limit_event` c'e' in tutte e tre, ma dice
//     `status=allowed`: la quota condivisa con pr-review-loop/issue-fix era
//     il candidato causale piu' forte, ed e' SCARTATO dal dato.
//  2. E' generazione, e piu' precisamente e' THINKING. Il rapporto
//     thinking/ttft e' 89,7 · 91,6 · 89,4 token al secondo — la stessa
//     costante a tre cifre su tre chiamate indipendenti. Cioe' `ttft_ms` NON
//     e' attesa: e' il tempo speso a pensare prima di emettere il primo token
//     di risposta. E vale il 48%, 57% e 94% dell'intera chiamata.
//
// Il primo evento dello stream arriva a 637-1213ms in tutte e tre: l'avvio del
// processo non c'entra niente, come gia' diceva `time_to_request_ms` a 57ms.
//
// ── IL TETTO NON LEGA: MISURATO, E IL DEFAULT E' TORNATO A ZERO EFFETTO ───
//
// Il giro precedente aveva messo il default a 2048, dichiarando nel corpo
// della PR che restava una PREVISIONE finche' una run post-merge non l'avesse
// confermata, e che «se resta a 9.000 non ha legato e va TOLTO, non ritarato a
// occhio». Dodici campioni dopo, su run verificate `ahead` del merge:
//
//    1.444 · 12.602 · 7.728 · 1.517 · 10.474 · 7.766
//    2.492 ·  2.007 · 3.020 · 5.320 ·  2.504 · 4.767
//
// NOVE su dodici superano 2.048, e il massimo (12.602) e' piu' alto di
// qualunque campione pre-fix. Non lega nemmeno per-giro: 12.602 su 2 giri fa
// 6.301 a giro. La prima misura, che sembrava confermare, era n=1 su una
// chiamata gia' povera di thinking.
//
// Messo insieme alle prove locali — `MAX_THINKING_TOKENS=0` porta il thinking
// a ZERO esatti, `=256` ne produce comunque 1.058, `=2048` non morde mai — la
// lettura coerente e' che la variabile si comporti da INTERRUTTORE e non da
// budget: `0` spegne il ragionamento, qualunque valore non nullo lascia in
// piedi il budget di default del modello.
//
// Quindi il default qui e' `null`: la variabile NON viene impostata, e il
// comportamento e' identico a prima che il knob esistesse. Il knob resta come
// opt-in perche' il valore che AGISCE esiste ed e' `0` — ma spegnere del tutto
// il ragionamento nella scrittura di un articolo e' una scelta di QUALITA', e
// va decisa, non dedotta da una misura di latenza.
//
// ── COSA RESTA VERO, ED E' LA PARTE CHE CONTA ─────────────────────────────
//
// La diagnosi regge. Il thinking e' 5.000-12.600 token per chiamata, e il
// `ttft` gli sta dietro con lo stesso rapporto di sempre — 12.602/146s = 86,
// 10.474/111s = 94, 7.766/87s = 89 token al secondo. E' ancora il termine
// dominante del costo di `claude-cli/haiku`, e NON e' coda: il
// `rate_limit_event` dice `status=allowed` in tutti e dodici i campioni.
//
// Cambia solo la conclusione su COME ridurlo. `CLAUDE_CLI_MAX_THINKING_TOKENS=0`
// e' l'unico valore che agisce, e la riga 🐢 misura l'effetto al primo giro.
const CLAUDE_CLI_MAX_THINKING_TOKENS = (() => {
  const raw = (process.env.CLAUDE_CLI_MAX_THINKING_TOKENS || '').trim();
  if (!raw) return null;
  if (/^(off|none|no)$/i.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
})();

const CLAUDE_CLI_SLOW_CALL_LOG_MS = (() => {
  const raw = (process.env.CLAUDE_CLI_SLOW_CALL_LOG_MS || '').trim();
  if (!raw) return 60_000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 60_000;
})();

// Per-call timeout FLOOR for the claude CLI subprocess (raised 60s → 120s by
// the T2 diagnosis, see _callClaudeCli). Shared so _hardCallCapMs sizes its
// backstop off the same floor instead of a second copy of the literal.
//
// ── 120s → 180s, E SOPRATTUTTO: IL FLOOR ERA IL SOFFITTO (2026-08-18) ───────
//
// Il nome dice «floor», ma nel percorso dominante questa costante agiva da
// TETTO. In _callClaudeCli il timeout era
//
//     min( max(opts.timeout, FLOOR), remaining )
//
// e per la generazione articolo `opts.timeout` e' 90s: il `max` dava sempre
// 120s, e il `min` con `remaining` non mordeva quasi mai perche' `remaining`
// e' dell'ordine dei 600-1000s. Risultato: ogni chiamata riceveva 120s tondi
// mentre l'allowance residua ne offriva quasi mille.
//
//   run 32161215947 (corpus, 2026-08-18 16:36Z), tre timeout su tre:
//     ⏳ in-flight 60s (hard cap 1020s) → ucciso a 120s   ← 900s inutilizzati
//     ⏳ in-flight 60s (hard cap  630s)
//
// Cosa dice la diagnostica di #441/#6034 (`--output-format stream-json`), che
// prima non c'era. I tre timeout NON erano chiamate mute:
//
//     173 eventi, fermo dopo system/thinking_tokens a 119522ms, stdout 3525 B
//     123 eventi, fermo dopo assistant           a  94721ms, stdout 71169 B
//     175 eventi, fermo dopo assistant           a  87255ms, stdout 84574 B
//
// primo evento a 620-1013ms, `rate_limit_event status=allowed tipo=five_hour`
// in tutti e tre. Non e' quota, non e' rate limit, non e' un CLI che non
// parte: e' una chiamata che sta lavorando e viene troncata. Il primo caso
// emetteva ancora a 478ms dal cap. Il vecchio «stdout: 0 bytes» dei log
// precedenti era un artefatto del buffering di `--output-format json`, non la
// prova di un subprocess bloccato — vedi createClaudeCliStreamTrace.
//
// Misurato in locale sullo stesso prompt-articolo, flag di produzione, laptop
// scarico (2026-08-18): una chiamata SANA e riuscita ha impiegato 116,9s
// (primo byte 1836ms, 72 KB) — 3,1s sotto il cap — e una seconda stava ancora
// emettendo a 300s (127 KB) quando l'ho fermata io. Il caso sano non e' «~45s»:
// e' molto variabile e sfiora o supera i 120s gia' senza contesa. Un cap fisso
// a 120s taglia quindi a meta' la distribuzione dei casi sani.
//
// ── PERCHE' NON BASTA UN NUMERO FISSO PIU' GRANDE ──────────────────────────
//
// L'allowance non e' una costante: e' `remaining` del budget di sezione, e nello
// STESSO run vale 1020s e 630s (decade mentre la run brucia budget; la serie
// osservata nel run 32147257594 e' 1020→900→865→854→775→758→685→586→496→392→
// 302→136). Un fisso grande sfonda quando l'allowance residua e' piccola, un
// fisso piccolo spreca quando e' grande. Da qui la forma: la chiamata prende
// una QUOTA dell'allowance residua, con questo valore come minimo vero e
// CLAUDE_CLI_MAX_TIMEOUT_MS come tetto. Vedi _callClaudeCli.
//
// 180s e non di piu' come minimo: e' il minimo a valere anche quando
// l'allowance e' quasi finita, dove la quota e' piccola e vince lui. Tenerlo
// basso e' cio' che impedisce a `CLAUDE_CLI_TIMEOUT_STORM_THRESHOLD` timeout
// consecutivi di divorare una sezione corta — con 120s il caso peggiore era
// 3×120=360s, con 180s e' 3×180=540s, e la clamp a `remaining` in
// _callClaudeCli lo tiene comunque dentro l'allowance per costruzione.
const CLAUDE_CLI_MIN_TIMEOUT_MS = 180_000;

// ── COSA C'E' DAVVERO DENTRO UN «TIMEOUT» DI claude-cli (2026-08-19) ────────
//
// Il nome del tool sintetico che il CLI espone quando gli si passa
// `--json-schema`. NON e' un tool del progetto: lo crea il CLI, e lo dichiara
// in `system/init` come `tools: ["StructuredOutput"]` anche quando gli argomenti
// contengono `--tools ''`.
//
// Perche' questa costante esiste. La diagnostica di #441 diceva «fermo dopo
// assistant a 223671ms» e sembrava uno STALLO dello stream. Non lo e'.
// Riproduzione locale con i flag esatti di produzione (CLI 2.1.235, haiku,
// 2026-08-18, prompt-articolo + `--json-schema`), ucciso a 400s:
//
//     system/init (tools: ["StructuredOutput"])
//     assistant  23:46:58  blocks=['thinking']   textlen=0
//     assistant  23:50:31  blocks=['tool_use']   textlen=0   ← 21.886 byte
//     user       23:50:31  tool_result is_error:true
//                          «Output does not match required schema:
//                           root: must have required property 'reason'»
//     user       23:52:50  [Request interrupted by user]
//     result/error_during_execution   num_turns=3  output_tokens=6773
//
// Cioe': il modello CHIAMA `StructuredOutput` con l'articolo completo dentro
// `input`; il CLI valida contro lo schema in locale, e se manca un campo
// required RIFIUTA con un `tool_result` d'errore e il modello RIGENERA da capo.
// Ogni giro costa ~3m30s e ~6.800 token di output. 224-288 eventi e 110-160 KB
// di stdout non sono uno stream che si e' fermato: sono N giri di questo anello.
//
// Da cui le tre conseguenze che questo file deve gestire, e che spiegano perche'
// le ipotesi «evento terminale mancante», «backpressure» e «rate limit» erano
// tutte da scartare:
//
//   - i 17-29s di silenzio prima del SIGKILL non sono uno stallo: fra due
//     eventi di UN SOLO giro sano ne passano 3m32s (23:46:58 → 23:50:31),
//     perche' un blocco `tool_use` viene emesso solo a blocco chiuso;
//   - `rate_limit_event` riporta `status=allowed`: non e' throttling;
//   - lo stdout e' letto in flowing mode (`child.stdout.on('data')`), quindi
//     non esiste backpressure che possa bloccare il figlio.
//
// L'anello non e' limitabile da qui: questa CLI non ha `--max-turns`
// (verificato su 2.1.235). Cio' che si puo' fare, e che questo modulo ora fa,
// e' non BUTTARE il primo giro: l'articolo del tentativo rifiutato e' completo
// e pubblicabile — nella riproduzione sopra mancava solo `reason`, che lo
// schema ammette null. Vedi trace.salvage() e _salvageClaudeCliPayload.
const CLAUDE_CLI_STRUCTURED_OUTPUT_TOOL = 'StructuredOutput';

// Il canale `text` di `trace.salvage()` arriva a delta (a differenza del
// `tool_use`, sempre a blocco intero): senza punteggiatura terminale
// riconoscibile non c'e' modo di distinguere una frase completa da un
// frammento tagliato a meta' parola dal SIGKILL. `.`/`!`/`?`/`…`/`:`/`;`/em-dash,
// seguiti da eventuale chiusura di virgolette/parentesi (incluse le virgolette
// basse tedesche „…" e ‚…', che chiudono con U+201C/U+2018, non U+201D/U+2019),
// sono l'unico segnale disponibile. `:`/`;`/em-dash sono terminazioni legittime
// in liste/markdown, non solo `.!?…`: escluderli scartava testo completo come
// "troncato" e forzava un fallback DeepL non necessario sui locale non-IT.
const CLAUDE_CLI_TEXT_SALVAGE_COMPLETE_RE = /[.!?…:;—][)\]'"’”»“‘]*$/;

// Cap sul buffer di `feed()` in createClaudeCliStreamTrace fra due `\n`.
// Serve a scartare un residuo che non e' un evento grande ma una riga
// anomala (senza cap crescerebbe senza limite fino al timeout — follow-up
// #6034 item 3), NON a bocciare un evento legittimo solo perche' e' grande.
//
// Il valore precedente (1_000_000) era giustificato da uno spot-check di
// `content/blog-body*` (max ~46KB, #633) — copre un SOLO canale (`text`) e un
// SOLO caller. Con --tools '' nessun tool esterno e' disponibile, quindi
// l'unico evento potenzialmente grande resta il `tool_use` sintetico di
// StructuredOutput sotto `--json-schema`: la sua dimensione dipende dallo
// schema del CHIAMANTE, e ai-models.mjs e' condiviso da piu' pipeline oltre
// agli articoli (vedi i vari caller di `callLLM`/`callSingleModel`) — non
// c'e' un tetto di schema che questo modulo possa verificare staticamente.
//
// Il tetto che REGGE e' fisico, non un campione: un residuo senza `\n` puo'
// crescere solo quanto il CLI genera prima di chiudere il blocco, e la
// generazione e' limitata da CLAUDE_CLI_MAX_TIMEOUT_MS (600s) al throughput
// piu' alto misurato in questo file (~90 tok/s costanti, vedi
// CLAUDE_CLI_ALLOWANCE_SHARE) — 600s * 90 tok/s * ~5 char/tok (con margine
// per l'escaping JSON) e' ~270.000 caratteri. 1_000_000 aveva gia' ~3.7x di
// margine su quel tetto fisico, insufficiente contro l'incertezza su schemi
// futuri (es. un array con molti elementi). A 10_000_000 il margine sale a
// ~37x pur restando ordini di grandezza sotto cio' che serve a far pressione
// sulla memoria — CLAUDE_CLI_MAX_CONCURRENCY e' 2, quindi il caso peggiore
// resta ~20MB.
const CLAUDE_CLI_STREAM_LINE_CAP = 10_000_000;

// Tetto per una singola chiamata al CLI, per quanto grande sia l'allowance
// residua. Serve a impedire che una sezione lunga (allowance 2400s) regali
// 800s a UNA chiamata: oltre i 600s una chiamata che non ha finito non e' piu'
// «lenta», e la cascata ha bisogno del budget che resta per i modelli dopo.
// Sopra la piu' lunga osservata (>300s in locale) con margine ~2x.
const CLAUDE_CLI_MAX_TIMEOUT_MS = 600_000;

// Quota dell'allowance residua concessa a UNA chiamata del CLI.
//
// 1/2 dal 2026-08-20 (issue del corpus #518); era 1/3. La misura che ha deciso, su 6 run
// del 19-20/08: 14 chiamate uccise dal timeout, TUTTE ancora vive e in
// streaming al SIGKILL («fermo dopo assistant a 336821ms» su un kill a
// 362898ms), e le 5 limitate dalla quota — 205s, 241s, 312s, 355s, 363s —
// avevano `remaining` 616-1089s: budget in abbondanza, uccise lo stesso. A
// 1/3 la quota copriva a malapena il range delle chiamate RIUSCITE osservate
// (90-265s); a 1/2 quelle 5 avrebbero avuto 308-545s. La lentezza di haiku
// e' thinking legittimo (5.000-12.600 token a chiamata, ~90 tok/s costanti,
// vedi l'issue del corpus #517, §2), non coda — e la decisione del proprietario (2026-08-20) e'
// che la qualita' viene prima: meglio dare tempo ad haiku che ucciderlo
// presto e ricadere sulla cascata, che risponde in <60s ma e' il ripiego.
// Il costo dichiarato: le run si allungano quando haiku e' lento.
//
// Il caso peggiore, che a 1/3 era la ragione per non salire: il breaker
// scatta a CLAUDE_CLI_TIMEOUT_STORM_THRESHOLD (3) timeout consecutivi, e la
// serie geometrica a 1/2 vale 1 - (1/2)³ = 0,875 contro 0,704 di 1/3. Ma il
// consumo vero e' sotto il limite idealizzato — il tetto
// CLAUDE_CLI_MAX_TIMEOUT_MS taglia la prima chiamata appena l'allowance
// supera 1200s: a 1620s la tempesta spende l'84% e alla cascata restano
// 255s, cioe' 4+ chiamate del fallback misurato (<60s l'una). Dove invece
// morde, il regime medio (720-1020s di allowance: restano 0-75s contro
// 120-274s di 1/3), una tempesta richiede 3 timeout consecutivi ANCHE con
// finestre da 300-600s — un haiku rotto, non lento — e trace.salvage() ha
// comunque recuperato 7 payload su 14 kill. La clamp finale a `remaining`
// in _callClaudeCli resta cio' che rende impossibile per costruzione
// sfondare il budget di sezione, qualunque valore prenda questa quota.
const CLAUDE_CLI_ALLOWANCE_SHARE = 1 / 2;
let _claudeCliInFlight = 0;
const _claudeCliWaiters = [];

async function _withClaudeCliSlot(fn) {
  if (_claudeCliInFlight >= CLAUDE_CLI_MAX_CONCURRENCY) {
    await new Promise((resolve) => { _claudeCliWaiters.push(resolve); });
  }
  _claudeCliInFlight++;
  try {
    return await fn();
  } finally {
    _claudeCliInFlight--;
    const next = _claudeCliWaiters.shift();
    if (next) next();
  }
}

// Per-run call CAP on claude-cli/* (distinct from CLAUDE_CLI_MAX_CONCURRENCY
// above, which bounds simultaneous subprocesses, not total calls over a run).
// Safety net for 2026-07-29's AI_COMPETING_TIERS promotion: CLAUDE_CODE_OAUTH_TOKEN
// powers pr-review-loop.yml/issue-fix.yml/post-merge-followup.yml too — a
// crawler run now free to call claude-cli/* as often as any tier-0 model
// could otherwise burn the SAME shared Max-subscription quota those workflows
// need, stalling the review/auto-merge pipeline. Counted per-process (module
// state), reset by resetState().
//
// ── 25 → 40 (2026-08-18) ───────────────────────────────────────────────────
//
// 25 e' stato dimensionato quando claude-cli era solo un tier promosso che
// nessuno chiamava mai davvero (vedi applyPreferOverride: «not reached this
// run» su 6 run su 6). Con `opts.prefer` sulla generazione del corpo, ogni
// tentativo di generazione lo chiama per davvero, e il numero di tentativi per
// run e' misurato, non stimato:
//
//   run 32107646060 — 20 tentativi di generazione in una sola run
//                     (news 1..6, news 1..6, evergreen 1..2, evergreen 1..6)
//
// 20 tentativi × fino a 2 chiamate preferite ciascuno = 40. Le due chiamate
// sono la generazione e la sua RIGENERAZIONE repair-aware sullo stesso prompt
// quando il JSON torna malformato (create-article.mjs, il retry con
// `maxTokens=retryTokens` subito dopo il `JSON.parse` fallito): stesso call
// site, stessa preferenza. Da qui il numero — e' il caso peggiore osservato
// moltiplicato per il fan-out reale del call site, non un margine tondo.
//
// A 25 la run peggiore si sarebbe fermata a meta' strada, ricadendo sui modelli
// free proprio per i tentativi finali — quelli che partono gia' con meno fonte
// (la scala di riduzione morde di piu' ai retry) e producono il thin-content che
// la preferenza esiste per evitare.
//
// Il fact-check NON entra in questo conto: resta deliberatamente sui modelli
// free. E' un consenso fra verificatori indipendenti, e preferire un solo
// modello per tutti i membri collasserebbe l'indipendenza che il guard
// `local/fallback cannot self-verify` esiste per difendere.
//
// NON alzarlo a 300 come `translate-pending.yml` del sito (#5885): li' il tetto
// e' dimensionato su 900 job in un workflow di traduzione, qui su una singola
// run di generazione. La quota del piano Max e' CONDIVISA con pr-review-loop.yml
// e issue-fix.yml, quindi ogni rialzo qui e' quota tolta al ciclo dei merge —
// e' una leva di costo dichiarata, si alza solo con la misura in mano.
const DEFAULT_CLAUDE_CLI_MAX_CALLS_PER_RUN = 40;
let _claudeCliCallsThisRun = 0;
let _claudeCliMaxCallsWarned = false;
let _claudeCliUnlimitedWarned = false;

/**
 * CLAUDE_CLI_MAX_CALLS_PER_RUN — max claude-cli/* calls this process attempts
 * before skipping it for the rest of the run (see the cap check in callLLM's
 * main loop). Unset/blank → DEFAULT_CLAUDE_CLI_MAX_CALLS_PER_RUN above.
 * "0" explicitly DISABLES the cap (unlimited) — checked via Number.isInteger
 * + >=0, not `Number.parseInt(x) || default`, because that idiom can't
 * distinguish a real 0 from "unparseable". Malformed value (non-integer,
 * negative) → falls back to the default and warns ONCE per process.
 *
 * ── `0` NON E' UN KILL SWITCH, E SEMBRA ESSERLO ────────────────────────────
 *
 * E' la trappola di questa variabile: la lettura naturale di «cap = 0» su un
 * modello a pagamento e' «zero chiamate», e la semantica reale e' l'opposto
 * esatto — illimitate. Chi la usa per spegnere Haiku in fretta toglie l'unico
 * tetto che c'era.
 *
 * NON e' stata cambiata in «0 = nessuna chiamata», per tre motivi:
 *   1. e' la convenzione gia' documentata e testata su questo file, che e'
 *      `mode: identical` col gemello del sito — invertirla di soppiatto qui
 *      renderebbe i due lati d'accordo sul testo e in disaccordo sui fatti;
 *   2. `0 = illimitato` e' la stessa convenzione degli altri cap del file, e
 *      spezzarla in un punto solo e' peggio che tenerla;
 *   3. spegnere Haiku ha gia' due leve vere (vedi il warn qui sotto), quindi
 *      questa non deve diventarne una terza con una semantica sua.
 *
 * Resta pero' il fatto che un `0` messo per sbaglio non lascia traccia. Da qui
 * il warn-once: non blocca niente, ma mette nel log della run la riga che
 * distingue «l'ho voluto» da «pensavo di aver spento».
 */
function _getClaudeCliMaxCallsPerRun() {
  const raw = (process.env.CLAUDE_CLI_MAX_CALLS_PER_RUN || '').trim();
  if (!raw) return DEFAULT_CLAUDE_CLI_MAX_CALLS_PER_RUN;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0) {
    if (n === 0 && !_claudeCliUnlimitedWarned) {
      _claudeCliUnlimitedWarned = true;
      console.warn(
        '⚠️ CLAUDE_CLI_MAX_CALLS_PER_RUN="0" = cap DISATTIVATO (chiamate claude-cli ILLIMITATE '
        + 'in questa run), non "nessuna chiamata". Per spegnere davvero la preferenza Haiku: '
        + 'AI_MODELS_PREFER="" (leva di rollback, vale anche sul prefer per-chiamata) oppure '
        + 'ENABLE_HAIKU_ARTICLE_FALLBACK non impostata (toglie del tutto il provider).',
      );
    }
    return n;
  }
  if (!_claudeCliMaxCallsWarned) {
    _claudeCliMaxCallsWarned = true;
    console.warn(`⚠️ CLAUDE_CLI_MAX_CALLS_PER_RUN="${raw}" invalid (expected a non-negative integer, 0 = unlimited) — using default ${DEFAULT_CLAUDE_CLI_MAX_CALLS_PER_RUN}.`);
  }
  return DEFAULT_CLAUDE_CLI_MAX_CALLS_PER_RUN;
}

/**
 * True se `model` non puo' PIU' essere servito in questa run perche' il cap di
 * chiamate per-run del suo provider e' esaurito. Oggi solo `claude-cli/*` ha un
 * cap per-run (CLAUDE_CLI_MAX_CALLS_PER_RUN); per ogni altro provider e' false.
 *
 * ── PERCHE' E' ESPORTATA, E NON SOLO UN `if` DENTRO callLLM ────────────────
 *
 * Stessa ragione di `getDeclaredRequestTokenLimit`: un chiamante deve poter
 * chiedere «questo modello mi rispondera' davvero?» PRIMA di costruire il
 * prompt, e la risposta deve venire da questa stessa funzione — non da una
 * copia che scivola.
 *
 * Il caso concreto e' `_preferisceModelloSenzaCap` in `create-article.mjs`, che
 * salta la scala di riduzione del prompt quando il preferito non dichiara un
 * cap di input. `isModelAvailable` non conosce questo cap (guarda solo
 * exhausted + presenza della chiave), quindi superate le N chiamate haiku
 * spariva dalla catena mentre la guardia continuava a rispondere «c'e'»: per
 * ogni headline successiva prompt intero (~9500 token), tutti i modelli free
 * scartati dal pre-flight, tentativo 1 morto con ALL_MODELS_EXHAUSTED e
 * recupero solo al tentativo 2 via `err.retryRequestTokenBudget`. Esattamente
 * il tentativo sprecato che quella guardia esiste per evitare.
 *
 * NB: non e' `isModelAvailable` a essere stata estesa. «Disponibile» li'
 * significa configurato e non bruciato, ed e' letta anche da chi conta i
 * modelli configurati (`isAnyModelAvailable`): infilarci un contatore che
 * cambia a meta' run renderebbe quella domanda non piu' rispondibile.
 */
export function isPerRunCallCapReached(model) {
  if (getProvider(model) !== PROVIDER.CLAUDE_CLI) return false;
  const cap = _getClaudeCliMaxCallsPerRun();
  return cap > 0 && _claudeCliCallsThisRun >= cap;
}

// ── API keys (lazy-loaded from environment) ──────────────────
function getGhModelsPat()       { return (process.env.GH_MODELS_PAT || '').trim(); }
// GitHub Models free-tier rate limits are PER-ACCOUNT (per PAT), not per-model,
// and all ~25 GitHub-hosted models in the chain share that one account budget.
// Supplying PATs from additional free GitHub accounts (GH_MODELS_PAT_2/3/…) and
// rotating on daily-limit/429 multiplies the free generation quota at $0.
// Returns the primary first, then numbered extras (deduped). Single-PAT setups
// get a 1-element array → identical behaviour to before.
export function getGhModelsPats() {
  const pats = [];
  const primary = (process.env.GH_MODELS_PAT || '').trim();
  if (primary) pats.push(primary);
  for (let i = 2; i <= 9; i++) {
    const extra = (process.env[`GH_MODELS_PAT_${i}`] || '').trim();
    if (extra && !pats.includes(extra)) pats.push(extra);
  }
  return pats;
}
// Gemini left the production roster with the Banana Pro incident. Since 23-12 it
// is back only as an opt-in reserve for when Codex cannot answer: the workflow
// must set GEMINI_FALLBACK_ENABLED=1 and load a key of a project without
// billing. Enable it only where the prompt is public content: the free tier
// must never receive personal data (candidates, subscribers, mail).
function isGeminiFallbackOn() { return (process.env.GEMINI_FALLBACK_ENABLED || '').trim() === '1'; }
function getGeminiApiKey()      { return isGeminiFallbackOn() ? (process.env.SERVER_GEMINI_API_KEY || '').trim() : ''; }
function getGroqApiKey()        { return (process.env.GROQ_API_KEY || '').trim(); }
function getOpenRouterApiKey()  { return (process.env.OPENROUTER_API_KEY || '').trim(); }
function getCerebrasApiKey()    { return (process.env.CEREBRAS_API_KEY || '').trim(); }
function getTogetherApiKey()    { return (process.env.TOGETHER_API_KEY || '').trim(); }
function getFireworksApiKey()   { return (process.env.FIREWORKS_API_KEY || '').trim(); }
function getNvidiaApiKey()      { return (process.env.NVIDIA_API_KEY || process.env.NVIDIA_NIM_API_KEY || '').trim(); }
function getHuggingFaceApiKey() { return (process.env.HUGGINGFACE_API_KEY || '').trim(); }
function getSambaNovaApiKey()  { return (process.env.SAMBANOVA_API_KEY || '').trim(); }
function getCohereApiKey()    { return (process.env.COHERE_API_KEY || '').trim(); }
function getCloudflareApiToken() { return (process.env.CF_API_TOKEN || '').trim(); }
function getCfAccountId()    { return (process.env.CF_ACCOUNT_ID || '').trim(); }
// Cloudflare Workers AI is DISABLED by default ($0 policy). Its "free" tier is a
// hard 10K-neurons/day cap; every neuron past it bills at $0.011/1K (the
// "Regular Twitch Neurons" line on the CF bill — measured ~50-86K neurons/day
// = ~$0.50-0.84/day overage from the crawler/article LLM fallback chain). The
// other 100+ free models across 13 providers cover all fallback need, so cf/*
// stays off unless explicitly opted back in via CF_WORKERS_AI_ENABLED=1.
function isCloudflareWorkersAiEnabled() {
  return /^(1|true|yes|on)$/i.test((process.env.CF_WORKERS_AI_ENABLED || '').trim());
}
function getMistralApiKey()  { return (process.env.MISTRAL_API_KEY || '').trim(); }
function getCodestralApiKey() { return getMistralApiKey(); }  // Same key, separate endpoint
function getChutesApiKey()   { return (process.env.CHUTES_API_KEY || '').trim(); }
function getZaiApiKey()      { return (process.env.ZAI_API_KEY || process.env.ZHIPU_API_KEY || '').trim(); }

// ── Provider detection ───────────────────────────────────────
/**
 * Determine which provider hosts the given model.
 * - `groq/*` → Groq Cloud (ultra-fast inference, free tier)
 * - `openrouter/*` → OpenRouter (free models with :free suffix)
 * - `gemini-*` / `gemma-*` → retired Google parser (never credentialed)
 * - `cerebras/*` → Cerebras (ultra-fast inference, free tier)
 * - `together/*` → Together AI (free tier)
 * - `fireworks/*` → Fireworks AI (free tier)
 * - `nvidia/*` → NVIDIA NIM (free tier)
 * - `hf/*` → HuggingFace Inference Router (free tier)
 * - `sn/*` → SambaNova Cloud (ultra-fast free tier inference)
 * - `cohere/*` → Cohere Direct (free trial tier)
 * - `cf/*` → Cloudflare Workers AI (free tier, 10K neurons/day)
 * - `mistral/*` → Mistral AI La Plateforme (free tier, 1B tokens/month)
 * - `codestral/*` → Mistral Codestral (separate endpoint, 2000 req/day)
 * - Everything else → GitHub Models (GPT, Llama, Mistral, Cohere, Phi — all free)
 */
export function getProvider(model) {
  if (model.startsWith('groq/'))        return PROVIDER.GROQ;
  if (model.startsWith('openrouter/'))  return PROVIDER.OPENROUTER;
  if (model.startsWith('gemini-') || model.startsWith('gemma-')) return PROVIDER.GEMINI;
  if (model.startsWith('cerebras/'))    return PROVIDER.CEREBRAS;
  if (model.startsWith('together/'))    return PROVIDER.TOGETHER;
  if (model.startsWith('fireworks/'))   return PROVIDER.FIREWORKS;
  if (model.startsWith('nvidia/'))      return PROVIDER.NVIDIA;
  if (model.startsWith('hf/'))          return PROVIDER.HUGGINGFACE;
  if (model.startsWith('sn/'))          return PROVIDER.SAMBANOVA;
  if (model.startsWith('cohere/'))     return PROVIDER.COHERE;
  if (model.startsWith('cf/'))         return PROVIDER.CLOUDFLARE;
  if (model.startsWith('codestral/'))  return PROVIDER.CODESTRAL;
  if (model.startsWith('mistral/'))    return PROVIDER.MISTRAL;
  if (model.startsWith('chutes/'))     return PROVIDER.CHUTES;
  if (model.startsWith('zai/'))        return PROVIDER.ZAI;
  if (model.startsWith('local/'))      return PROVIDER.LOCAL;
  if (model.startsWith('codex-cli/'))  return PROVIDER.CODEX_CLI;
  if (model.startsWith('claude-cli/')) return PROVIDER.CLAUDE_CLI;
  if (model.startsWith('omniroute/'))  return PROVIDER.OMNIROUTE;
  return PROVIDER.GITHUB;
}

// Public read-only view for diagnostics and availability gates. Keep the
// original helper as the implementation so provider routing stays in one
// place for the site-specific model chain.
export const getProviderForModel = getProvider;

/**
 * Strip provider prefix from model ID to get the API model name.
 * e.g. 'groq/llama-3.3-70b-versatile' → 'llama-3.3-70b-versatile'
 *      'openrouter/meta-llama/llama-3.3-70b-instruct:free' → 'meta-llama/llama-3.3-70b-instruct:free'
 *      'openrouter/openrouter/free' → 'openrouter/free' (free-model router)
 *      'cerebras/llama3.3-70b' → 'llama3.3-70b'
 *      'together/mistralai/Mistral-7B-Instruct-v0.3' → 'mistralai/Mistral-7B-Instruct-v0.3'
 *      'fireworks/accounts/fireworks/models/...' → 'accounts/fireworks/models/...'
 *      'nvidia/meta/llama-3.1-8b-instruct' → 'meta/llama-3.1-8b-instruct'
 *      'hf/mistralai/Mistral-7B-Instruct-v0.3' → 'mistralai/Mistral-7B-Instruct-v0.3'
 *      'cf/@cf/meta/llama-3.3-70b-instruct-fp8-fast' → '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
 *      'mistral/mistral-small-latest' → 'mistral-small-latest'
 *      'codestral/codestral-latest' → 'codestral-latest'
 *      'gpt-4o' → 'gpt-4o' (no prefix)
 */
function getApiModelId(model) {
  if (model.startsWith('groq/'))        return model.slice(5);   // 5 chars: "groq/"
  if (model.startsWith('openrouter/'))  return model.slice(11);  // 11 chars: "openrouter/"
  if (model.startsWith('cerebras/'))    return model.slice(9);   // 9 chars: "cerebras/"
  if (model.startsWith('together/'))    return model.slice(8);   // 8 chars: "together/"
  if (model.startsWith('fireworks/'))   return model.slice(10);  // 10 chars: "fireworks/"
  if (model.startsWith('nvidia/'))      return model.slice(7);   // 7 chars: "nvidia/"
  if (model.startsWith('hf/'))          return model.slice(3);   // 3 chars: "hf/"
  if (model.startsWith('sn/'))          return model.slice(3);   // 3 chars: "sn/"
  if (model.startsWith('cohere/'))     return model.slice(7);   // 7 chars: "cohere/"
  if (model.startsWith('cf/'))         return model.slice(3);   // 3 chars: "cf/" → "@cf/..."
  if (model.startsWith('codestral/'))  return model.slice(10);  // 10 chars: "codestral/"
  if (model.startsWith('mistral/'))    return model.slice(8);   // 8 chars: "mistral/"
  if (model.startsWith('chutes/'))     return model.slice(7);   // 7 chars: "chutes/"
  if (model.startsWith('zai/'))        return model.slice(4);   // 4 chars: "zai/"
  if (model.startsWith('local/'))      return getLocalLlmModelId(); // served-model label is runtime-configured
  if (model.startsWith('codex-cli/'))  return model.slice(10);  // 10 chars: "codex-cli/"
  if (model.startsWith('claude-cli/')) return model.slice(11);  // 11 chars: "claude-cli/"
  if (model.startsWith('omniroute/'))  return model.slice(10);  // 10 chars: "omniroute/" → "auto"
  return model;
}

/** Get the API key for a given provider */
export function getApiKeyForProvider(provider) {
  switch (provider) {
    // First available PAT (primary or any extra) — so a config that supplies
    // only GH_MODELS_PAT_2 still registers GitHub as available to the gate.
    case PROVIDER.GITHUB:      return getGhModelsPats()[0] || '';
    case PROVIDER.GEMINI:      return getGeminiApiKey();
    case PROVIDER.GROQ:        return getGroqApiKey();
    case PROVIDER.OPENROUTER:  return getOpenRouterApiKey();
    case PROVIDER.CEREBRAS:    return getCerebrasApiKey();
    case PROVIDER.TOGETHER:    return getTogetherApiKey();
    case PROVIDER.FIREWORKS:   return getFireworksApiKey();
    case PROVIDER.NVIDIA:      return getNvidiaApiKey();
    case PROVIDER.HUGGINGFACE: return getHuggingFaceApiKey();
    case PROVIDER.SAMBANOVA:   return getSambaNovaApiKey();
    case PROVIDER.COHERE:      return getCohereApiKey();
    // Cloudflare needs BOTH token AND account ID to construct the endpoint — and
    // is off by default ($0 policy; see isCloudflareWorkersAiEnabled). Returning
    // '' marks every cf/* model unavailable, so the chain never selects it.
    case PROVIDER.CLOUDFLARE:  return (isCloudflareWorkersAiEnabled() && getCloudflareApiToken() && getCfAccountId()) ? getCloudflareApiToken() : '';
    case PROVIDER.MISTRAL:     return getMistralApiKey();
    case PROVIDER.CODESTRAL:   return getCodestralApiKey();
    case PROVIDER.CHUTES:      return getChutesApiKey();
    case PROVIDER.ZAI:         return getZaiApiKey();
    // Local server needs no real key; gate purely on the opt-in flag. Returning
    // a sentinel marks local/* available so the chain can reach it as last resort
    // (and '' when disabled → every local/* model is skipped). Mirrors Cloudflare.
    case PROVIDER.LOCAL:       return isLocalLlmEnabled() ? 'local-no-key' : '';
    // Codex auth never enters this process as a token. A failed primary circuit
    // is run-local; the next job gets a fresh broker and can try again.
    case PROVIDER.CODEX_CLI:   return isCodexCliPrimaryEnabled() ? 'codex-cli-no-key' : '';
    // No real key — auth is the CLAUDE_CODE_OAUTH_TOKEN env var, read directly
    // by the `claude` CLI subprocess. Spenta dal proprietario il 2026-09-24:
    // isClaudeCliFallbackEnabled() e' false, quindi questa voce e' sempre ''
    // e ogni claude-cli/* viene saltato con «no API key», flag e token o no.
    case PROVIDER.CLAUDE_CLI:  return (!_claudeCliBinaryMissing && !_claudeCliTimeoutStormDetected && isClaudeCliFallbackEnabled() && hasClaudeCodeOauthToken()) ? 'claude-cli-no-key' : '';
    // OmniRoute needs no real key from us either; gate purely on the opt-in
    // flag, same sentinel pattern as Local. '' when disabled → every
    // omniroute/* model is skipped.
    case PROVIDER.OMNIROUTE:   return (!_omniRouteFailureStormDetected && isOmniRouteEnabled()) ? getOmniRouteApiKey() : '';
    default: return '';
  }
}

/**
 * True for opt-in providers (local CPU fallback, Claude CLI Haiku, OmniRoute —
 * see AI_MODELS.LOCAL_FALLBACK / CLAUDE_CLI_HAIKU / OMNIROUTE_AUTO) that must
 * never be marked exhausted/banned. Local and Claude CLI have no daily-quota
 * concept at all, so persisting a ban just guarantees zero output for the
 * rest of the budget. OmniRoute's reasoning is distinct but lands on the same
 * exemption: the CI pilot instance is EPHEMERAL — a fresh, empty sqlite
 * provider DB every run (scripts/ci/omniroute-poc-register.mjs re-registers
 * from scratch each boot) — so a Firestore-persisted "exhausted until
 * midnight" ban computed from one run's registered providers is meaningless
 * (and actively harmful) for a different run's freshly-provisioned instance.
 * Centralizes what were several separate `!== PROVIDER.LOCAL` checks so
 * adding further last-resort tiers didn't require touching each one.
 *
 * Orthogonal to AI_COMPETING_TIERS (2026-07-29): this is about a PROVIDER's
 * technical properties (no real quota / ephemeral instance), not its current
 * tier RANK. omniroute/claude-cli stay exempt here even while promoted to
 * tier-0 — the 60s per-provider cooldown (cooldownProvider(), unconditional,
 * see the main callLLM loop) plus ordinary score-based sinking on failure
 * already bound the "retry forever" risk without needing the ban too.
 * Codex is also exempt from the persistent exhausted-model ledger: its
 * ChatGPT quota is shared with the agent fleet and event-description rewrites,
 * so this run uses the dedicated primary circuit instead of poisoning future
 * jobs after one broker timeout or quota response.
 */
function _isLastResortProvider(modelId) {
  const p = getProvider(modelId);
  return p === PROVIDER.LOCAL
    || p === PROVIDER.CODEX_CLI
    || p === PROVIDER.CLAUDE_CLI
    || p === PROVIDER.OMNIROUTE;
}

// Backward-compatible helpers (kept for external code)
function isGitHubModel(model) { return getProvider(model) === PROVIDER.GITHUB; }
function isGeminiModel(model) { return getProvider(model) === PROVIDER.GEMINI; }

// ── Default options ──────────────────────────────────────────
const DEFAULT_OPTS = {
  temperature: 0.2,
  maxTokens: 4096,
  jsonMode: false,
  /**
   * Optional JSON-Schema to enforce on the model output. When provided AND the
   * underlying provider supports schema-mode, the schema is forwarded to the
   * API (OpenAI: `response_format.json_schema` strict; Gemini:
   * `generationConfig.responseSchema`) so required fields can no longer be
   * silently omitted. Providers without schema-mode support gracefully fall
   * back to plain `jsonMode` (json_object) — the per-call retry loop in
   * create-article.mjs continues to act as a safety net for those.
   *
   * Shape: `{ name: string, schema: object }` where `schema` is a standard
   * JSON-Schema fragment (subset compatible with OpenAI strict mode: object
   * `type`/`properties`/`required`/`additionalProperties:false`).
   */
  jsonSchema: undefined,
  timeout: 30_000,
  maxRetriesPerModel: 2,   // FRO-325: reduced from 5 — failing models drain quota fast
  backoffMs: 2500,
  /** Override the default fallback chain */
  chain: undefined,
  /**
   * Preferenza DURA per questa singola chiamata: array di id (o CSV) spostati
   * in testa alla catena DOPO l'ordinamento per punteggio, quindi vincente
   * anche contro un modello con storico molto migliore. Riordina e basta: la
   * catena resta intera dietro, e un preferito che fallisce cade sul fallback
   * che si sarebbe usato comunque.
   *
   * Da usare SOLO sui punti critici dove il modello free non e' affidabile — la
   * quota del piano Max e' condivisa con pr-review-loop.yml e issue-fix.yml.
   * Vedi il blocco di commento su applyPreferOverride.
   */
  prefer: undefined,
  /**
   * Se `false`, l'esito di questa chiamata NON tocca `ai_model_scores/_all` —
   * niente recordModelSuccess/recordModelFailure, quindi niente scrittura sul
   * ledger di produzione. Serve ai chiamanti puramente diagnostici (es.
   * smoke-test-ai-models.mjs, che pinga ogni modello di DEFAULT_CHAIN una volta
   * al giorno solo per verificare disponibilita'): callLLM() auto-inizializza lo
   * score store al primo uso, quindi senza questo flag un ping diagnostico
   * fallito abbassa il punteggio di un modello sano nello stesso documento che
   * ordina la cascata di produzione, inquinando l'ordinamento reale con dati che
   * non descrivono un uso di produzione. Default `true`: ogni altro chiamante
   * (crawler, generazione articoli, ecc.) continua a scrivere come prima.
   */
  recordScore: true,
};

const _RECORD_SCORE_FALSE_STRINGS = new Set(['false', '0', 'no', 'off', '']);

/**
 * Normalize the diagnostic score flag at the module boundary. Environment
 * variables and workflow inputs arrive as strings; comparing only with the
 * boolean false would let `recordScore: 'false'` mutate the shared ledger.
 */
export function coerceRecordScore(value) {
  if (value === undefined) return true;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return !_RECORD_SCORE_FALSE_STRINGS.has(value.trim().toLowerCase());
  return Boolean(value);
}

function _shouldRecordScore(opts) {
  return coerceRecordScore(opts?.recordScore);
}

/**
 * Providers known to honor OpenAI's `response_format: { type: 'json_schema' }`
 * strict-mode contract. For the rest we fall back to either `json_object`
 * (forces JSON output but cannot enforce field presence) or plain text — the
 * caller's per-call retry loop covers those.
 *
 * Verified per-provider (2026-05-14, run 25874585556 fallout):
 * - GitHub: proxies OpenAI gpt-4o/4.1/5/o-series → strict json_schema ✅
 * - OpenRouter: OpenAI-compat layer; routes to OpenAI/Anthropic/Mistral.
 *   Most free models tolerate `response_format: { type: 'json_schema' }`,
 *   the rare ones that don't fall back via the retry loop anyway ✅
 * - Mistral: La Plateforme accepts the OpenAI-compatible shape ✅
 * - Groq REMOVED: HTTP 400 "This model does not support response format
 *   `json_schema`" on llama-3.3-70b-versatile, qwen3-32b, llama-3.1-8b-instant,
 *   compound-beta. Even when Groq accepts the shape it ignores `strict`.
 * - Cohere, Anthropic, Gemini, Together, Fireworks, NVIDIA, HuggingFace,
 *   SambaNova, Cloudflare, Cerebras NOT included — either different syntax
 *   (Cohere uses `{ type: 'json_object', schema }`, Gemini uses Proto), or
 *   they 400 on `response_format` entirely. Gemini's native schema path is
 *   wired separately in _callGeminiRaw via `generationConfig.responseSchema`.
 * - Local (ollama, _callLocal → _callOpenAICompatible with providerName:
 *   'Local'): ollama's OpenAI-compat endpoint honors the same strict
 *   json_schema contract (verified 2026-07-05 against a local ollama
 *   v0.31.1 + qwen2.5:0.5b using the exact production article schema from
 *   buildArticleJsonSchema() — HTTP 200, valid JSON, all required keys
 *   present). Without this, local/fallback only got generic `json_object`
 *   mode (valid JSON syntax, no shape guarantee), which is the direct cause
 *   of the recurring "content.it non normalizzabile" / JSON parse failures
 *   logged whenever the cascade reached local/fallback (e.g. run
 *   28744325535's `imageAlt` object left dangling mid-payload).
 * - OmniRoute deliberately NOT included: model:"auto" means WE don't control
 *   which upstream provider actually serves a given request, so unlike every
 *   other entry above there's no single verified backend to point this
 *   decision at — it can silently vary per call across OmniRoute's ~78-100+
 *   registered providers. Falls back to the safe `json_object` default;
 *   revisit only if/when OmniRoute normalizes schema support across backends.
 */
const PROVIDERS_WITH_STRICT_JSON_SCHEMA = new Set(
  [PROVIDER.GITHUB, PROVIDER.OPENROUTER, PROVIDER.MISTRAL, PROVIDER.LOCAL].map(_normalizeProviderKey),
);

/**
 * Canonicalize a provider identifier so the SAME set above can be queried with
 * either spelling this module uses for a provider:
 *
 *   - the PROVIDER.* constant returned by getProvider() — lowercase, e.g. 'groq'
 *   - the human `providerName` string each _call*() hands to
 *     _callOpenAICompatible() — e.g. 'Groq', 'OpenRouter', 'Z.AI'
 *
 * Those two spellings are why this normalization is not cosmetic. The set used
 * to hold display names ONLY, so `shouldUseSchemaMode(getProvider(model))`
 * returned false for every provider on earth — including the four that DO
 * receive the schema. Any caller reaching for the send-time decision from the
 * getProvider() side (estimateRequestTokens' pre-flight call site does exactly
 * that) would have silently under-counted GitHub/OpenRouter/Mistral/Local
 * instead of over-counting Groq: same bug, opposite sign, and the file's own
 * cost model rates that direction worse (a wrong pass costs a guaranteed 413,
 * a wrong skip costs one chain step).
 *
 * Stripping non-alphanumerics — not a bare toLowerCase() — because 'Z.AI'
 * lowercases to 'z.ai' while its constant is 'zai'. Applied to BOTH the set's
 * contents and every lookup, so the two spellings collapse onto one key and no
 * second list has to be kept in sync.
 */
function _normalizeProviderKey(provider) {
  return String(provider ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Global schema-mode toggle for ops control. Driven by AI_MODELS_SCHEMA_MODE env
 * (workflow-level safeguard). Lets ops flip the whole feature off without a code
 * change if a new provider/model regression breaks generation again.
 *
 *   - 'auto' (default): honor PROVIDERS_WITH_STRICT_JSON_SCHEMA per provider
 *   - 'force':          forward jsonSchema to EVERY provider (research/probe only)
 *   - 'off':            never forward jsonSchema; fall back to json_object/text
 */
function getSchemaMode() {
  const v = (process.env.AI_MODELS_SCHEMA_MODE || 'auto').toLowerCase().trim();
  if (v === 'force' || v === 'off') return v;
  return 'auto';
}

/**
 * Decide whether to forward `opts.jsonSchema` to a given provider.
 *
 *  - mode=off    → never
 *  - mode=force  → always (probe-only; most providers will 400)
 *  - mode=auto   → OpenAI-compat providers in PROVIDERS_WITH_STRICT_JSON_SCHEMA,
 *                  plus Gemini (which uses its own native responseSchema path,
 *                  not the OpenAI response_format shape — handled in _callGeminiRaw),
 *                  minus any model in _learnedSchemaIncompatible (runtime-learned
 *                  per-model 400 on schema mode — see _learnSchemaIncompatible)
 *
 * `modelForTracking`, when given, is checked against _learnedSchemaIncompatible
 * so a single model within a provider that 400s on schema mode (e.g. a
 * GitHub-hosted Ministral/Codestral/Phi-4 variant) stops being offered it,
 * without punishing the rest of that provider's models.
 *
 * `providerName` accepts either spelling — the display name used at send time
 * ('GitHub') or the PROVIDER.* constant returned by getProvider() ('github').
 * See _normalizeProviderKey.
 *
 * THIS IS THE SOURCE OF TRUTH for "does this OpenAI-compat-shaped provider
 * receive the schema" — the send side (_callOpenAICompatible / _callGeminiRaw,
 * which build the request body) and the estimate side (estimateRequestTokens,
 * which sizes that same body for the pre-flight skip-guard) both ask it. Do
 * not re-derive the answer from PROVIDERS_WITH_STRICT_JSON_SCHEMA at a new
 * call site: the two halves disagreeing is precisely the defect this function
 * was widened to close — the estimator used to add the serialized schema
 * unconditionally, so Groq (not in the set, never sent the schema) was
 * pre-flight-skipped on ~516 phantom tokens it would never have received.
 *
 * NOT a third sender: `claude_cli` isn't OpenAI-compat, isn't in
 * PROVIDERS_WITH_STRICT_JSON_SCHEMA, and this function correctly returns
 * false for it — yet `_callClaudeCli` sends the (relaxed) schema via
 * `--json-schema` whenever `getSchemaMode() !== 'off'`, unconditionally on
 * PROVIDERS_WITH_STRICT_JSON_SCHEMA/_learnedSchemaIncompatible. That earlier
 * claim ("both halves that need the answer ask it") was false the moment
 * _callClaudeCli started sending a schema: estimateRequestTokens' call to
 * THIS function under-counted every claude-cli/* request with a schema by
 * ~1805 bytes ≈ 452 tokens. See `_schemaBytesWillBeSent` below, which is what
 * estimateRequestTokens actually calls now — it defers to this function for
 * every OpenAI-compat/Gemini provider and answers the CLI case separately, on
 * purpose: folding claude_cli into PROVIDERS_WITH_STRICT_JSON_SCHEMA would
 * change SEND behavior (this function doubles as the send-time gate), not
 * just the estimate.
 *
 * Exported for tests / smoke probes.
 */
export function shouldUseSchemaMode(providerName, hasSchema = true, modelForTracking = undefined) {
  if (!hasSchema) return false;
  const mode = getSchemaMode();
  if (mode === 'off') return false;
  if (mode === 'force') return true;
  if (modelForTracking && _learnedSchemaIncompatible.has(modelForTracking)) return false;
  const key = _normalizeProviderKey(providerName);
  if (key === _normalizeProviderKey(PROVIDER.GEMINI)) return true;
  return PROVIDERS_WITH_STRICT_JSON_SCHEMA.has(key);
}

/**
 * Whether the schema bytes a call constructs actually leave the process — the
 * question estimateRequestTokens needs answered, across EVERY sender, not
 * just the OpenAI-compat/Gemini one shouldUseSchemaMode() gates.
 *
 * Deliberately NOT folded into shouldUseSchemaMode(): that function is also
 * the SEND-time decision for _callOpenAICompatible/_callGeminiRaw (it builds
 * `response_format`), so adding `claude_cli` to
 * PROVIDERS_WITH_STRICT_JSON_SCHEMA to make this predicate true for it would
 * change what those functions send, not just what this counts — and
 * claude_cli isn't OpenAI-compat in the first place (it takes a CLI flag, not
 * a `response_format`), so it was never a candidate for that Set on its own
 * merits. This function exists so the estimate can know a fact the send-time
 * gate was never meant to encode.
 *
 * Mirrors _callClaudeCli's OWN condition for pushing `--json-schema`
 * (`opts.jsonSchema && getSchemaMode() !== 'off'`) exactly — not
 * shouldUseSchemaMode()'s: the CLI never consults
 * PROVIDERS_WITH_STRICT_JSON_SCHEMA or _learnedSchemaIncompatible, so this
 * predicate doesn't either for that provider. If _callClaudeCli's condition
 * changes, this one has to change with it — there's no import to enforce
 * that, only tests/scripts/ai-models-claude-cli-schema-estimate.test.ts
 * asserting the two conditions stay textually in sync.
 */
function _schemaBytesWillBeSent(providerName, hasSchema, modelForTracking) {
  if (!hasSchema) return false;
  if (_normalizeProviderKey(providerName) === _normalizeProviderKey(PROVIDER.CLAUDE_CLI)) {
    return getSchemaMode() !== 'off';
  }
  return shouldUseSchemaMode(providerName, hasSchema, modelForTracking);
}

/**
 * Strip JSON-Schema keywords that Gemini's `responseSchema` rejects.
 * Gemini accepts an OpenAPI-3.0 subset only ($schema/$ref/oneOf/anyOf/allOf,
 * additionalProperties, patternProperties, const, etc. are NOT supported and
 * will fail with HTTP 400 INVALID_ARGUMENT).
 *
 * Also normalizes JSON-Schema nullable unions (`type: ['string', 'null']`) into
 * Gemini's OpenAPI form (`type: 'string', nullable: true`). Without this the
 * proto-map parser on Gemini's side rejects the inner `type` field with
 * `Unknown name "type" at 'generation_config.response_schema.properties[N].value'`
 * (root cause of run 26534353239 falling through to fallback chain exhaustion).
 */
function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeSchemaForGemini);
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema' || k === '$ref' || k === '$defs' || k === 'definitions') continue;
    if (k === 'additionalProperties') continue;
    if (k === 'oneOf' || k === 'anyOf' || k === 'allOf' || k === 'not') continue;
    if (k === 'const' || k === 'patternProperties') continue;
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.filter((t) => t !== 'null');
      out.type = nonNull.length > 0 ? nonNull[0] : 'string';
      if (v.includes('null')) out.nullable = true;
      continue;
    }
    out[k] = (v && typeof v === 'object') ? sanitizeSchemaForGemini(v) : v;
  }
  return out;
}

/**
 * ── IL `required` CHE FA RIGENERARE L'ARTICOLO DA CAPO (misurato 2026-08-19) ─
 *
 * Sotto `--json-schema` il CLI non manda lo schema a un backend: crea un tool
 * sintetico `StructuredOutput`, e quando il modello lo chiama **valida in
 * locale**. Se manca una prop `required` non degrada e non tronca — restituisce
 * un `tool_result` d'errore, e il modello RIGENERA l'articolo intero. La
 * riproduzione con i flag esatti di produzione (vedi il blocco su
 * CLAUDE_CLI_STRUCTURED_OUTPUT_TOOL) la mostra per esteso:
 *
 *     user  tool_result is_error:true
 *           «Output does not match required schema:
 *            root: must have required property 'reason'»
 *
 * Ogni giro costa ~3m30s e ~6.800 token di output. E' questo l'anello dietro i
 * «timeout» del CLI: non uno stream fermo, N rigenerazioni complete.
 *
 * PERCHE' LO SCHEMA E' FATTO COSI', E PERCHE' NON SI TOCCA ALLA SORGENTE.
 * Lo schema `article_primary_locale` deve ammettere DUE payload validi — o
 * l'articolo pieno, o l'abort di REGOLA #0 `{abort_topical_relevance, reason}` —
 * e lo fa con l'idioma strict di OpenAI: *ogni* prop in `required`, e
 * l'opzionalita' espressa come tipo nullable. Li' e' obbligatorio: un provider
 * OpenAI-compat in strict mode rifiuta con 400 uno schema in cui una prop
 * dichiarata manca da `required`. Togliere `required` in create-article.mjs
 * riparerebbe il CLI e romperebbe i quattro provider di
 * PROVIDERS_WITH_STRICT_JSON_SCHEMA. Per questo la rilassatura sta QUI, sul
 * confine di un solo mittente, come sanitizeSchemaForGemini.
 *
 * PERCHE' NON SI PERDE NIENTE. Per una prop nullable il validatore puo'
 * imporre solo la PRESENZA della chiave: il valore `null` era gia' legale.
 * `chiave assente` e `chiave a null` portano la stessa informazione a chi
 * legge — create-article.mjs testa `itData?.abort_topical_relevance === true` e
 * `String(itData.reason || '')`, che trattano `undefined` e `null` allo stesso
 * modo. Cio' che il vincolo serviva davvero a garantire NON e' nullable e
 * resta intatto; misurato sullo schema 'full':
 *
 *     root.required              11 prop → 0     (tutte nullable per costruzione)
 *     content.it.required        title, excerpt, body1, body2, body3, faq  ← invariato
 *     seo.required               7 prop                                    ← invariato
 *     imageAlt/slugs.required    it, en, de, fr                            ← invariato
 *
 * Cioe' la guardia che lo schema era nato per dare — «il modello non puo'
 * omettere body2/body3» — sopravvive parola per parola.
 *
 * IL SEGNALE E' `type`, NON `anyOf`. Una prop e' considerata opzionale solo se
 * il suo `type` ammette `'null'`. Uno schema che esprimesse la nullabilita' con
 * `anyOf: [..., {type: 'null'}]` resterebbe `required`: conservativo di
 * proposito, perche' l'errore in questa direzione costa un giro di
 * rigenerazione, nell'altra un vincolo perso in silenzio.
 */
export function relaxSchemaForClaudeCli(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(relaxSchemaForClaudeCli);
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = relaxSchemaForClaudeCli(v);
  if (Array.isArray(out.required) && out.properties && typeof out.properties === 'object') {
    out.required = out.required.filter((name) => {
      const t = out.properties[name]?.type;
      return !(t === 'null' || (Array.isArray(t) && t.includes('null')));
    });
    if (out.required.length === 0) delete out.required;
  }
  return out;
}

// ── Run-level state (reset only between process invocations) ─
const _exhaustedModels = new Set();
// GitHub Models PAT indices that hit their per-account daily limit this run, so
// subsequent GitHub calls skip them and go straight to a fresh account's PAT.
// Reset per run (resetState) — daily limits reset on the provider side anyway.
const _ghExhaustedPats = new Set();
// modelId → reason it was exhausted ('quota' | 'timeout' | 'content' | 'stale' |
// 'nonretryable'). Gates the GitHub multi-PAT skip-exemption (quota only).
const _exhaustReason = new Map();
// modelId → optional free-text detail for that reason, e.g. 'HTTP 402'. Kept
// separate from _exhaustReason so the coarse reason values the multi-PAT
// exemption compares against (`=== 'quota'`) stay a closed set, while the skip
// message can still name the actual status. See _exhaustSkipCause.
const _exhaustDetail = new Map();
// Tracks which exhausted models have already been logged this run, so a model
// that's been exhausted since startup doesn't produce a "Skipped — exhausted"
// line every time the fallback chain ticks past it.
const _exhaustedLogged = new Set();

// Same flood-avoidance discipline as _exhaustedLogged above, for the OTHER
// pre-flight skip filters in callLLM's main loop (provider cooldown, missing
// API key, max-output-token cap) — those used to be silent (errors.push only,
// no console.warn), so a whole last-resort tier could vanish from a run's
// output with zero trace unless the entire chain failed. Keyed `${model}:${cause}`
// so distinct causes for the same model each still get their one log line.
const _preflightSkipLogged = new Set();
function _logPreflightSkipOnce(model, cause, message) {
  const key = `${model}:${cause}`;
  if (_preflightSkipLogged.has(key)) return;
  _preflightSkipLogged.add(key);
  console.warn(`⏭️  [${model}] Skipped — ${message}`);
}

// FRO-325: Track consecutive 429s per model — exhaust after 2
/** @type {Map<string, number>} model → consecutive 429 count */
const _consecutive429 = new Map();
const MAX_CONSECUTIVE_429 = 2;

// Interruttore per-run sui guasti che non sono ne' 429 ne' timeout (quelli
// hanno gia' il loro: MAX_CONSECUTIVE_429 e l'esaurimento al primo timeout).
// Misurato 2026-12-15 sui log della flotta crawler (557 membri): un modello con
// HTTP 400/5xx permanente veniva richiamato a ogni elemento (nemotron-3.5-bolt
// 3.343 volte, scaledown/toolcall 1.678), perche' nulla lo marcava esaurito.
//  - modello: N guasti consecutivi (senza un successo in mezzo) -> esaurito per il run;
//  - provider: M modelli DIVERSI dello stesso provider falliti di fila, senza che
//    nessuno del provider abbia risposto -> provider in cooldown per il resto del
//    run, cosi' un elemento non attraversa piu' tutti i modelli di un provider
//    morto (NVIDIA: cinque timeout in fila per ogni membro).
// 0/assente = default; AI_FAILURE_BREAKER_DISABLE=1 li spegne entrambi.
const MODEL_FAILURE_BREAKER_THRESHOLD = _envInt('AI_MODEL_FAILURE_BREAKER', 3);
const PROVIDER_FAILURE_BREAKER_MODELS = _envInt('AI_PROVIDER_FAILURE_BREAKER_MODELS', 3);
/** @type {Map<string, number>} model -> guasti consecutivi */
const _consecutiveModelFailures = new Map();
/** @type {Map<string, Set<string>>} provider -> modelli falliti senza un successo del provider */
const _providerFailedModels = new Map();

// Resolver flaps are transient until the same provider has failed three
// consecutive connection attempts. Keeping this separate from the 429 map
// prevents a quota event from masquerading as DNS evidence.
/** @type {Map<string, number>} provider → consecutive EAI_AGAIN count */
const _resolverFlapCounts = new Map();
const RESOLVER_FLAP_ESCALATION = 3;

// Track consecutive content-quality failures (HTTP 200 but malformed/incomplete
// JSON from the model). callLLM itself only sees HTTP success, so without this
// counter a weak model can keep winning the fallback chain while every output
// gets rejected downstream by JSON.parse / schema validation.
/** @type {Map<string, number>} model → consecutive content-quality failure count */
const _consecutiveContentFailures = new Map();
const MAX_CONSECUTIVE_CONTENT_FAILURES = 2;

// ── Adaptive per-call timeout ceiling ────────────────────────
/**
 * A call that HANGS burns the caller's full per-request timeout before the
 * cascade is allowed to move on, and that wait is the single largest piece of
 * dead wall-clock a healthy run still pays.
 *
 * The measurement (generate-article.yml, 14 consecutive `success` runs,
 * 2026-08-18 09:01-11:06 UTC): 4 of the 14 lost 60,0 ± 0,003 s each to ONE
 * hung call, always on `nvidia/meta/llama-3.1-8b-instruct` — 240 s over 14
 * runs, 17,1 s/run, 4,3 % of run duration. The 60,0 s is the caller's own
 * `timeout: 60_000` (the fact-check call), not a retry loop: both provider
 * retry loops already refuse to retry a timeout, and the hard cap never fired.
 *
 * Why the two mechanisms that look like they should catch it do not:
 *
 *  - The score ledger DOES record it — the timeout reaches
 *    `recordModelFailure(model, { exhausted: true })`, i.e. SCORE_EXHAUSTED
 *    (-50), and that is persisted. It is arithmetically INERT: the same
 *    model's persisted score is +36819 (172.042 successes / 3.286 failures,
 *    read from `ai_model_scores/_all` on 2026-08-18 11:25 Z), so -50 moves it
 *    by 0,14 % and it stays rank 1 of 340 — the runner-up sits at +120.
 *    Nothing observed recently can outvote an UNBOUNDED cumulative sum, so
 *    "make the ledger notice" is not available as a fix here.
 *
 *  - Banning or demoting the model would be wrong on the evidence: 98,1 %
 *    lifetime success, ~26 successful calls in the very run that then lost 60 s
 *    to one hang, and a direct probe of integrate.api.nvidia.com (5 calls,
 *    ~2400-token prompt, max_tokens 4000) answered 5/5 in 1,2-5,3 s. This is a
 *    live endpoint that occasionally hangs, not a dead one — exactly the case
 *    a persisted exhaustion must never be allowed to punish.
 *
 * So the recoverable waste is not WHICH model, it is HOW LONG we keep waiting
 * on a model we have already watched answer fast in this same process. The
 * ceiling below is derived from that model's own observed successful latency
 * and is deliberately weak in every direction that could hurt:
 *
 *   - it only ever LOWERS the caller's timeout, never raises it;
 *   - it needs ADAPTIVE_TIMEOUT_MIN_SAMPLES successful calls before it says
 *     anything at all (an unobserved model keeps the caller's number);
 *   - it tracks the MAXIMUM successful latency, never a mean, and that maximum
 *     only ever grows within a process — the ceiling can widen, never narrow;
 *   - it never goes below ADAPTIVE_TIMEOUT_FLOOR_MS, whatever the samples say;
 *   - last-resort tiers are exempt: `_callLocal` deliberately raises the
 *     timeout floor for slow CPU inference and claude-cli has a cold start, so
 *     "fast so far" is not a promise either of them makes;
 *   - and a timeout that fires under a ceiling WE narrowed does not mark the
 *     model exhausted on its own (see ADAPTIVE_TIMEOUT_MAX_CLAMPED_FAILURES
 *     and the timeout circuit-breaker in callLLM). That is the graceful
 *     degradation: if the guess is wrong the run loses one call, not its
 *     best model for the remaining wall-clock budget.
 *
 * Expected saving, stated as the conditional it is: the ceiling becomes
 * `max(FLOOR, MULT × observedMax)`, so it recovers `60 s − that` per hang and
 * recovers nothing once `MULT × observedMax ≥ 60 s`. With the latency profile
 * measured above (1,2-5,3 s) the ceiling lands on the 20 s floor, i.e. ~40 s
 * per event → the 17,1 s/run tax falls to ~5,7 s/run. It is a modest,
 * bounded win on a 4,3 % problem; it is NOT a fix for a dead endpoint,
 * because the measurement says there isn't one.
 */
const ADAPTIVE_TIMEOUT_MIN_SAMPLES = _envInt('AI_ADAPTIVE_TIMEOUT_MIN_SAMPLES', 10);
const ADAPTIVE_TIMEOUT_MULT = _envInt('AI_ADAPTIVE_TIMEOUT_MULT', 4);
const ADAPTIVE_TIMEOUT_FLOOR_MS = _envInt('AI_ADAPTIVE_TIMEOUT_FLOOR_MS', 20_000);
/**
 * How many timeouts under a ceiling THIS module narrowed a model may collect
 * before the normal timeout circuit-breaker applies to it after all. 1 means
 * "the first one is on us, the second is on the model": a single clamped
 * timeout is as likely to be our multiplier being too tight as it is to be the
 * provider hanging, and banning the run's best model on our own guess is the
 * failure mode this whole block exists to avoid.
 */
const ADAPTIVE_TIMEOUT_MAX_CLAMPED_FAILURES = _envInt('AI_ADAPTIVE_TIMEOUT_MAX_CLAMPED_FAILURES', 1);

/** @type {Map<string, {samples: number, maxMs: number}>} model → observed successful-call latency */
const _callLatency = new Map();
/** @type {Map<string, number>} model → timeouts served under a ceiling we narrowed */
const _clampedTimeouts = new Map();

/** Read a positive integer override from the environment, else the default. */
function _envInt(name, fallback) {
  const v = parseInt((process.env[name] || '').trim(), 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/**
 * The per-call timeout a model has EARNED, given what it has been observed to
 * do. Pure on purpose (no clock, no maps, no env): the whole point of the
 * block above is that every guard is checkable in isolation.
 *
 * @param {{samples: number, maxMs: number}|undefined} observed
 * @param {number} requestedMs the caller's own timeout — the hard ceiling
 * @param {{minSamples?: number, mult?: number, floorMs?: number}} [knobs]
 * @returns {number} ms; equal to `requestedMs` whenever the evidence is thin
 */
export function computeAdaptiveTimeoutMs(observed, requestedMs, knobs = {}) {
  const minSamples = knobs.minSamples ?? ADAPTIVE_TIMEOUT_MIN_SAMPLES;
  const mult = knobs.mult ?? ADAPTIVE_TIMEOUT_MULT;
  const floorMs = knobs.floorMs ?? ADAPTIVE_TIMEOUT_FLOOR_MS;
  if (!(requestedMs > 0)) return requestedMs;
  if (!observed || !(observed.samples >= minSamples) || !(observed.maxMs > 0)) return requestedMs;
  const earned = Math.max(floorMs, Math.ceil(observed.maxMs * mult));
  return Math.min(requestedMs, earned);
}

/** Record one SUCCESSFUL call's wall-clock latency for a model. */
function _recordCallLatency(model, ms) {
  if (!model || !(ms >= 0)) return;
  const cur = _callLatency.get(model) || { samples: 0, maxMs: 0 };
  cur.samples++;
  if (ms > cur.maxMs) cur.maxMs = ms;
  _callLatency.set(model, cur);
}

/** Observability + test seam for the latency evidence behind the ceiling. */
export function getCallLatencyStats() {
  return Object.fromEntries([..._callLatency.entries()].map(([m, v]) => [m, { ...v }]));
}

// Provider-level cooldown: when a provider returns 429, all its models
// get a temporary cooldown to avoid wasting retries on sibling models.
// Maps provider name → cooldown-until timestamp (ms). The same breaker also
// handles authoritative connection failures: retrying every model on a host
// that refuses connections only multiplies dead round-trips (issue #15641).
const _providerCooldown = new Map();
const _providerCooldownReason = new Map();
const PROVIDER_COOLDOWN_MS = 60_000; // 1 minute cooldown after 429
const RESOLVER_FLAP_COOLDOWN_MS = 5 * PROVIDER_COOLDOWN_MS;
const COOLDOWN_SEVERITY = Object.freeze({ transient: 0, resolverFlap: 1, persistent: 2 });
const PROVIDER_COOLDOWN_DURATION_MS = Object.freeze({
  [COOLDOWN_SEVERITY.transient]: PROVIDER_COOLDOWN_MS,
  [COOLDOWN_SEVERITY.resolverFlap]: RESOLVER_FLAP_COOLDOWN_MS,
  [COOLDOWN_SEVERITY.persistent]: Infinity,
});

function providerCooldownDurationMs(severity) {
  return PROVIDER_COOLDOWN_DURATION_MS[severity] ?? PROVIDER_COOLDOWN_MS;
}

// Ceiling applied to a provider's `Retry-After` header (some return 86399 =
// 24h, which would freeze the pipeline). Read in two places that must never
// drift apart: the 429 backoff in _callOpenAICompatible, and _hardCallCapMs
// below, which sizes the per-call hard cap off this same worst-case wait.
const MAX_RETRY_AFTER_MS = 2 * 60 * 1000;
const HTTP_DATE_RE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Parse one Retry-After value without letting Date.parse accept unrelated
 * locale/date syntaxes or an unsafe numeric value. The cap is applied only
 * after the input has been proven representable.
 *
 * @param {unknown} raw
 * @param {number} [nowMs]
 * @returns {number}
 */
export function parseStrictRetryAfterValue(raw, nowMs = Date.now()) {
  if (typeof raw !== 'string' || !Number.isFinite(nowMs)) return 0;
  const value = raw.trim();
  if (!value) return 0;

  let delayMs;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    if (!Number.isSafeInteger(seconds)) return 0;
    if (seconds > MAX_RETRY_AFTER_MS / 1000) return MAX_RETRY_AFTER_MS;
    delayMs = seconds * 1000;
  } else {
    if (!HTTP_DATE_RE.test(value)) return 0;
    const retryAtMs = Date.parse(value);
    // Require the canonical IMF-fixdate spelling so Date.parse cannot turn a
    // locale date or an invalid weekday into a valid retry delay.
    if (!Number.isFinite(retryAtMs) || new Date(retryAtMs).toUTCString() !== value) return 0;
    delayMs = retryAtMs - nowMs;
  }
  if (!Number.isFinite(delayMs)) return 0;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.ceil(delayMs)));
}

/** Convert an HTTP Retry-After header to a bounded delay in milliseconds. */
export function parseRetryAfter(response, nowMs = Date.now()) {
  let raw;
  try {
    raw = response?.headers?.get?.('retry-after');
  } catch {
    return 0;
  }
  return parseStrictRetryAfterValue(raw, nowMs);
}

function isProviderCoolingDown(provider) {
  const until = _providerCooldown.get(provider);
  if (!until) return false;
  if (Date.now() >= until) {
    _providerCooldown.delete(provider);
    _providerCooldownReason.delete(provider);
    return false;
  }
  return true;
}

function cooldownProvider(
  provider,
  reason = 'rate-limited',
  skipPhrase = 'cooling down (rate-limited)',
  severity = COOLDOWN_SEVERITY.transient,
) {
  const wasCoolingDown = isProviderCoolingDown(provider);
  const previous = _providerCooldownReason.get(provider);
  const previousSeverity = previous?.severity ?? COOLDOWN_SEVERITY.transient;
  if (wasCoolingDown && severity < previousSeverity) return 'refreshed';

  const durationMs = providerCooldownDurationMs(severity);
  const until = durationMs === Infinity ? Infinity : Date.now() + durationMs;
  const previousUntil = _providerCooldown.get(provider) || 0;
  _providerCooldown.set(provider, Math.max(previousUntil, until));
  _providerCooldownReason.set(provider, { reason, skipPhrase, severity });

  if (!wasCoolingDown) {
    console.warn(`🧊 Provider ${provider} cooled down for ${durationMs === Infinity ? 'the rest of the run' : `${durationMs / 1000}s`} (${reason})`);
    return 'created';
  }
  if (severity > previousSeverity) {
    console.warn(`🧊 Provider ${provider} cooldown promoted to ${reason}`);
    return 'upgraded';
  }
  return 'refreshed';
}

function providerCooldownSkipPhrase(provider) {
  return _providerCooldownReason.get(provider)?.skipPhrase || 'cooling down (rate-limited)';
}

export function _cooldownSeverityDurations() {
  return Object.entries(COOLDOWN_SEVERITY)
    .map(([name, severity]) => ({ name, severity, durationMs: providerCooldownDurationMs(severity) }))
    .sort((a, b) => a.severity - b.severity);
}

// Single source of truth for what counts a "last-resort" model and its
// prefix (AGENTS.md #6 — do not re-declare 'local/'/'omniroute/'/'claude-cli/'
// yet again below). Declared here, ahead of _freshLastResortStats, because
// _stats (below) builds its lastResort bucket eagerly at module-load time —
// a later declaration would TDZ-crash on first import.
const LAST_RESORT_TIER_PREFIXES = Object.freeze({
  omniroute: 'omniroute/',
  local: 'local/',
  'claude-cli': 'claude-cli/',
});

// Fresh last-resort-tier stats bucket. Factory (not an inline literal reused
// two places) keeps the initial shape and resetState()'s reset in sync — one
// source of truth, no drift between the two (AGENTS.md #6). Keys driven by
// LAST_RESORT_TIER_PREFIXES instead of a separate hardcoded name list.
function _freshLastResortStats() {
  const stats = {};
  for (const name of Object.keys(LAST_RESORT_TIER_PREFIXES)) {
    stats[name] = { served: 0, failed: 0, skipped: 0, skipReasons: {} };
  }
  return stats;
}

const _stats = {
  calls: 0,
  successes: 0,
  retries: 0,
  fallbacks: 0,
  exhausted: 0,
  providerCooldowns: 0,
  cacheHits: 0,
  errors: [],
  // Visibility into the 3 opt-in last-resort tiers (local/, omniroute/,
  // claude-cli/): calls served, calls attempted-but-failed, calls skipped
  // pre-flight with aggregated cause. See printRunSummary()'s compact
  // "last-resort: ..." line and _recordLastResortSkip/_recordLastResortOutcome
  // below. Added after run 30333856358 (2026-07-28) went 11× claude-cli
  // timeout with omniroute/auto never even attempted and zero trace of why —
  // root cause there turned out to be a chain-membership gap (fixed in PR
  // #4836, unrelated to this file), but the run had NO signal to distinguish
  // that from a skip-logic bug. These counters make that distinction visible
  // without needing to grep raw logs / gh run download next time.
  lastResort: _freshLastResortStats(),
};

// ── In-process response cache (opt-in via opts.cache === true) ────
// Dedups IDENTICAL deterministic prompts WITHIN a single run. The cache is
// OPT-IN per call: creative generation (varying temperature / model rotation /
// min-words retries) must NEVER be cached or it would return the same too-short
// or identical output and defeat the retry. Only callers that pass deterministic
// inputs (temperature 0 fact-check verdicts, page classification) opt in.
//
// Scope is per-run only (no cross-run persistence): the cross-run repetition
// case is already covered elsewhere by the jobs crawler's committed content-hash
// cache (data/jobs-ai-cache.json). create-article's amplifier waste is intra-run
// (fact-check re-checking the same body across outer regeneration attempts), so
// a per-run map captures it at zero infra cost and zero staleness risk.
const _responseCache = new Map();
const RESPONSE_CACHE_MAX = 500;

// Tiny dependency-free hash (FNV-1a, 32-bit). This module deliberately avoids
// static imports (it is loaded in varied contexts incl. Firebase Functions);
// crypto is only ever dynamic-imported. For ≤500 deterministic entries the
// collision probability is negligible, and the key includes the full opts so a
// collision would still require an identical prompt+model+params tuple.
// NOT a duplicate of scripts/lib/fnv1a.mjs's `fnv1a32` (AGENTS.md #6 dedup):
// this is a different shift-based mixing step with no static import, kept
// separate on purpose for the Firebase Functions constraint above.
function _fnv1aHex(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16);
}

function _responseCacheKey(messages, o) {
  // Only fields that change the model OUTPUT belong in the key.
  // bypassForceChain and the current AI_MODELS_FORCE_CHAIN state alter which
  // model actually answers: a forced call (bypassForceChain=false) and a bypass
  // call (bypassForceChain=true) with identical prompt+model+params can produce
  // different outputs → they must map to different cache entries. Without these
  // fields, a forced-local response could be served to the fact-check bypass
  // path, short-circuiting remote verification (circular self-consensus).
  return _fnv1aHex(JSON.stringify({
    m: messages,
    t: o.temperature,
    mt: o.maxTokens,
    j: o.jsonMode,
    s: o.jsonSchema || null,
    model: o.model || null,
    ns: o.cacheNamespace || '',
    bfc: !!o.bypassForceChain,
    fc: (process.env.AI_MODELS_FORCE_CHAIN || '').trim(),
    // Same argument as `fc` one line up: a preference changes WHICH model
    // answers an otherwise identical request, so a preferred and a
    // non-preferred call must not share a cache entry. Both layers are keyed:
    // `pf` the process-wide env opt-in, `pfo` the per-call opts.prefer. Without
    // `pfo` the body call (which prefers claude-cli/haiku) and any other call
    // with the same prompt+params would collide, and the preferred call would
    // be served a response a free model produced — the exact defect the
    // preference exists to avoid.
    pf: (process.env.AI_MODELS_PREFER || '').trim(),
    pfo: _normalizePrefer(o.prefer).join(','),
  }));
}

/** Clear the in-process response cache (used by tests / long-lived processes). */
export function clearResponseCache() {
  _responseCache.clear();
}

// ── Firestore-backed persistent score store ──────────────────
// Scores are persisted to Firestore collection `ai_model_scores`
// so all workflows (jobs crawler, article generator, company
// parser, etc.) share live model intelligence across processes
// and CI runners.
//
// On init:  load all docs, apply time-decay, seed _modelScores
// On mutation: debounced batch write (every 10 changes or 30s)
// On exit:  flush final state
// Fallback: if Firestore unavailable, pure in-memory (no breakage)
//
// Scoring rules:
//   +2  on success
//   -3  on retryable failure (rate-limit, 5xx, timeout)
//   -10 on non-retryable failure (context limit, unknown model)
//   -50 on daily limit exhaustion
//
// Time-decay on load:
//   < 1h old:   100% of stored score
//   1-6h old:   75% of stored score
//   6-24h old:  50% of stored score
//   > 24h old:  10% of stored score
//
// The initial order uses DEFAULT_CHAIN index as a tiebreaker,
// so quality-based ordering is preserved until real data shifts it.

const FIRESTORE_COLLECTION = 'ai_model_scores';
// All per-model state lives inside this single aggregate doc as a `models`
// map (encoded modelId → state). Loading the whole store costs 1 Firestore
// read instead of N (one per model variant). The collection layout is kept
// only as a one-time migration source for installs that still have the old
// per-model docs.
const FIRESTORE_AGGREGATE_DOC = '_all';

// Firestore field names cannot contain `/`. The original modelId may include
// slashes (e.g. `openrouter/meta-llama/llama-3.3-70b:free`) so we encode them
// with the same `__` substitution the legacy per-doc layout used.
function _encodeModelId(modelId) {
  return modelId.replace(/\//g, '__');
}

/** @type {Map<string, number>} model → cumulative score */
const _modelScores = new Map();

/** @type {Map<string, {successes: number, failures: number}>} per-model detailed counters */
const _modelDetails = new Map();

/**
 * Corrections that turn the telemetry counters above into mutually-exclusive
 * ranking outcomes without erasing operational evidence:
 *
 * - `rejectedSuccesses`: HTTP 200s later rejected by downstream validation;
 *   telemetry keeps both the served response and its content failure, while
 *   ranking removes the provisional success and keeps the failure.
 * - `ignoredFailures`: transport-only failures caused by our own timeout cap;
 *   telemetry keeps them visible, while ranking excludes them because they say
 *   nothing about model quality.
 *
 * Persisting corrections (instead of a second absolute total) lets existing
 * `successes`/`failures` remain the migration baseline and keeps every new
 * update atomic across concurrent workflows.
 * @type {Map<string, {rejectedSuccesses: number, ignoredFailures: number}>}
 */
const _rankingCorrections = new Map();

/** HTTP successes that a downstream validator may still accept or reject. */
const _unvalidatedSuccesses = new Map();

/** @type {Set<string>} models whose score changed since last persist */
const _dirtyModels = new Set();

/**
 * Per-model successes/failures accumulated since the LAST SUCCESSFUL persist —
 * the delta, not the total. This is what goes to Firestore, as an atomic
 * `FieldValue.increment`, and it exists because the aggregate doc is shared by
 * every workflow of both repos while `_modelDetails` is a per-process total.
 *
 * The failure mode it removes (measured 2026-08-18 on `claude-cli/haiku`, run
 * 32134269129): two runs overlap, both load `successes: N`, one adds 4 and
 * writes N+4, the other adds a failure and writes N — a textbook lost update.
 * `{merge: true}` does not help here: it merges different FIELDS, so a second
 * writer naming the same field still wins outright with a stale absolute value.
 * An increment carries no baseline, so there is nothing stale to write back.
 *
 * Cleared only when the write lands; restored on failure, exactly like
 * `_dirtyModels` (see _persistScoresToFirestore).
 * @type {Map<string, {successes: number, failures: number, rejectedSuccesses: number, ignoredFailures: number}>}
 */
const _pendingCounterDeltas = new Map();

/**
 * Per-model outcomes of THIS run — never cleared by a persist, which is the
 * whole point: `_modelScores` is preloaded from Firestore at startup, so a
 * scoreboard built from it lists ~270 models most of which this run never
 * touched. printRunSummary() reads this map so "which models actually worked"
 * is answerable from the run log instead of from the ledger.
 * @type {Map<string, {successes: number, failures: number}>}
 */
const _runOutcomes = new Map();

let _firestoreDb = null;     // Firestore instance (null until initScoreStore)
/**
 * Modalita' SOLA LETTURA del ledger: quando e' attiva, lo store carica i
 * punteggi da Firestore ma NON scrive mai su `ai_model_scores/_all`.
 *
 * ── Perche' non basta `recordScore: false` (issue #6611 / corpus#624) ──
 *
 * `DEFAULT_OPTS.recordScore` disattiva l'esito della SINGOLA chiamata
 * (recordModelSuccess/recordModelFailure/markModelExhausted sui siti di call).
 * Ma un processo diagnostico sporca il documento di produzione anche per vie
 * che non passano da li':
 *
 *  - `discoverFreeModels()` marca `markModelExhausted(model, 'stale')` ogni id
 *    che il listing live non offre piu' — e gira PRIMA di qualsiasi callLLM;
 *  - `_learnRequestTokenLimit` / `_learnSchemaIncompatible` sporcano il modello
 *    fuori dal ramo dell'esito;
 *  - qualunque modello sporco viene poi riscritto da `_persistScoresToFirestore`
 *    con lo `score` DECADUTO letto all'init e con `exhaustedUntil: null`, cioe'
 *    con dati che il processo diagnostico non ha misurato.
 *
 * Il flag vive quindi all'unico imbuto che tutte queste vie attraversano (il
 * persist), non sui singoli chiamanti: e' l'unico punto dove "0 scritture
 * diagnostiche" e' vero per costruzione invece che per enumerazione dei siti.
 * La LETTURA resta attiva di proposito: lo smoke test classifica
 * `skipped_exhausted` leggendo l'esaurimento persistito, ed e' il segnale su cui
 * poggia il gate Mistral `-latest` (#892/#1357).
 */
let _scoreStoreReadOnly = false;
let _readOnlySkipLogged = false;
let _firestoreFieldValue = null; // firebase-admin/firestore FieldValue (atomic increments)
let _storeInitialized = false;
let _persistTimer = null;    // Debounce timer
let _mutationCount = 0;      // Mutations since last persist
let _exitHooked = false;     // Whether process exit hook is registered

const PERSIST_DEBOUNCE_MS    = 30_000;  // Flush every 30s
const PERSIST_MUTATION_THRESHOLD = 10;  // Or after 10 mutations

const SCORE_SUCCESS          =   2;
const SCORE_RETRYABLE_FAIL   =  -3;
const SCORE_NON_RETRYABLE    = -10;
const SCORE_EXHAUSTED        = -50;

// Laplace prior for `_successRate` (see #435): 1 pseudo-success + 1
// pseudo-failure, so an untested model reads as a neutral 0.5 (worth trying)
// instead of 0 (worse than everything). Any small symmetric prior works for
// the ordering property this exists to guarantee; these two are the smallest
// integers that keep the neutral point exactly at 0.5.
const RATE_PRIOR_SUCCESSES   =   1;
const RATE_PRIOR_TOTAL       =   2;

// ── Time-decay for persisted scores ──────────────────────────

/**
 * Apply time-based decay to a persisted score.
 *
 * `lastUsedISO` is the decay ANCHOR, not a "last touched" stamp — it only
 * advances on a genuine SUCCESS (see `_persistScoresToFirestore`). A model
 * that fails on every run but is still attempted every run would otherwise
 * get `lastUsed` reset to "now" on each of those failures too, so this
 * function would always see a small `ageH` (roughly the inter-run cadence)
 * regardless of how long the model has actually been broken — decay by
 * "since last run" instead of by real elapsed time. With the anchor gated to
 * successes, a permanently-broken model's `lastUsed` stops advancing after
 * its last success (or is never set), so `ageH` grows without bound across
 * runs and the >24h bucket (0.10×) takes over — instead of the model
 * settling on the `s = 0.75·s − 3 → s ≈ −12` fixed point that the 1-6h
 * bucket produces when reapplied every run, which can outrank a model
 * genuinely succeeding ~70% of the time.
 */
function _decayScore(score, lastUsedISO) {
  if (!lastUsedISO || !score) return 0;
  const ageMs = Date.now() - new Date(lastUsedISO).getTime();
  const ageH = ageMs / (1000 * 60 * 60);
  if (ageH < 1)  return Math.round(score * 1.0);   // < 1h: full score
  if (ageH < 6)  return Math.round(score * 0.75);  // 1-6h: 75%
  if (ageH < 24) return Math.round(score * 0.50);  // 6-24h: 50%
  return Math.round(score * 0.10);                  // > 24h: 10%
}

// ── Prompt budget: the ONE number discovery and pre-flight share ─────────────
/**
 * Largest request (input) payload the pre-flight skip-guard will let through,
 * in tokens. Not an aspiration — the fleet's actual ceiling: every entry in
 * DEFAULT_REQUEST_TOKENS_BY_PROVIDER is this number, and 8000 is also the
 * HIGHEST value in the hand-curated MODEL_MAX_REQUEST_TOKENS map (whose other
 * entries are 4000 and 3000). A prompt estimated above this is therefore
 * refused by EVERY model in DEFAULT_CHAIN that declares a cap at all; the
 * models that don't declare one aren't "accepting" it, they're unvalidated and
 * take the 413 at runtime instead.
 *
 * Scope: this covers the two STATIC sources (MODEL_MAX_REQUEST_TOKENS and the
 * provider map). _learnedRequestTokenLimits can record a HIGHER ceiling at
 * runtime when a provider states one in a 413 body, so this is the ceiling
 * known at module load, not an invariant of every call. The budget reported on
 * ALL_MODELS_EXHAUSTED is therefore computed from the limits actually observed
 * during that cascade, never from this constant.
 *
 * Runs 31385602513 / 31396507348 / 31402084443 (2026-08-10) are why this symbol
 * exists: the news branch assembled a ~9431-token prompt, no capped model could
 * take it, 39-58 models per run were marked exhausted (and markModelExhausted
 * PERSISTS, so each run poisoned the next), and the runs produced 0 articles in
 * 27-40 minutes each.
 */
export const MAX_PREFLIGHT_REQUEST_TOKENS = 8000;

/**
 * Minimum advertised context window a discovered model must report to be worth
 * injecting into DEFAULT_CHAIN. Derived rather than picked: a context window
 * has to hold the prompt AND the completion, so the floor is the largest prompt
 * pre-flight will pass plus the default completion budget.
 *
 * This replaces six unrelated `8192` literals that used to sit inline in the
 * per-provider `pick()` filters below. 8192 sat BELOW the payload this same
 * file would later refuse (8000 + a 4096 completion = 12096), so discovery kept
 * admitting models that pre-flight then skipped for an input cap, or that
 * answered HTTP 400 "maximum context length is 8192 tokens" at call time —
 * discovery and pre-flight were not talking about the same quantity.
 *
 * DEFAULT_OPTS.maxTokens is the honest output term here: discovery runs once
 * per process, before any caller has stated its own maxTokens, so the default
 * is the only completion budget knowable at that point. Callers asking for MORE
 * output stay covered by the separate MODEL_MAX_OUTPUT_TOKENS pre-flight skip.
 */
export const MIN_DISCOVERY_CONTEXT_TOKENS = MAX_PREFLIGHT_REQUEST_TOKENS + DEFAULT_OPTS.maxTokens;

// ── Dynamic free-model discovery (multi-provider) ────────────
/**
 * Auto-discover currently-available free models from every provider that
 * exposes an OpenAI-compatible `GET /v1/models` listing, and append any new
 * ones to DEFAULT_CHAIN. This avoids hand-maintaining each provider's model
 * list — new models are picked up automatically every run, so the chain
 * grows as providers ship models instead of waiting for a manual edit.
 *
 * Every provider's `pick()` enforces the SAME context floor,
 * MIN_DISCOVERY_CONTEXT_TOKENS (see its declaration above) — never a local
 * literal, so discovery can't drift below what pre-flight will accept.
 *
 * Covered providers (each attempted ONLY when its API key is present):
 * - OpenRouter — keeps IDs ending in `:free`, context_length ≥ the floor.
 * - Groq       — all listed models are free-tier; skips audio/guard/embedding
 *   models and anything with context_window below the floor.
 * - Cerebras   — all listed models are free-tier text models.
 * - Mistral    — free tier covers chat models; skips embedding/OCR/moderation
 *   and models whose capabilities exclude chat completion.
 * - NVIDIA / SambaNova / Together / Fireworks / Cohere — broad catalogs that
 *   mix free + paid without a free flag; non-chat models are filtered out and a
 *   per-provider `maxAdd` cap bounds how many fallbacks each can inject.
 *
 * markStale (OpenRouter, Groq, Cerebras, Mistral): for providers whose listing
 * authoritatively reflects what's usable, a static chain id absent from the live
 * listing is decommissioned and gets pre-exhausted for this run — but ONLY when
 * the listing returned ≥1 usable model, so a 200-with-empty-body glitch can't
 * nuke a whole provider. The broad catalogs above keep markStale OFF (a missing
 * id there just means "not in the free slice", handled by the 402/404 path).
 *
 * Self-healing safety net: even if a filter lets a non-chat or dead id slip
 * through, the per-model fallback loop in callLLM() marks it exhausted on the
 * first 400/404/decommissioned response, so a bad discovery never wedges the
 * pipeline — it just costs one skipped attempt.
 *
 * Falls back silently to the static DEFAULT_CHAIN on any network/API error,
 * and isolates providers so one failure can't block the others.
 * Call from initScoreStore() (or before the first callLLM()).
 */
// `reward` / `parse` added 2026-06-15 (run 27544487773): NVIDIA discovery was
// auto-injecting nvidia/nemotron-4-340b-reward (a REWARD model → HTTP 404 + wrong
// type) and nvidia/nemotron-parse (a DOCUMENT PARSER → HTTP 400 "Content cannot be
// a plain string. The model does not support text input."). Both matched the bare
// "nemotron" token in NVIDIA_ALLOW_FAMILY_RE but are not chat models. `embed` /
// `rerank` (the other non-chat types) were already covered above.
// `content-safety` added 2026-07-02 (run 28611052353): nvidia/nemotron-3-content-safety,
// nemotron-3.5-content-safety, nemotron-content-safety-reasoning-4b are MODERATION
// CLASSIFIERS (single-turn safety-label output), not chat models — they always
// 400 "Conversation roles must alternate user/assistant/...". Same
// broad-"nemotron"-match slip-through as the reward/parse case above; these three
// got retried on every one of ~30 cascade passes in the run, costing real wall-clock
// for a call type that can never succeed.
const TOOL_CALL_ONLY_MODEL_RE = /\btool-?call-only\b|(?:^|[/-])tool-?call(?:$|[-:])/i;
const NON_CHAT_MODEL_RE = new RegExp(`whisper|tts|text-to-speech|\\bspeech\\b|\\baudio\\b|embed|moderation|guard|\\bocr\\b|playai|rerank|reranking|\\breward\\b|\\bparse\\b|content-safety|stable-diffusion|sdxl|\\bflux\\b|nemoretriever|${TOOL_CALL_ONLY_MODEL_RE.source}`, 'i');

// NVIDIA's /v1/models lists its ENTIRE historical NIM catalog with no
// free/served flag, and the bulk of it (legacy + vision + code-only families:
// yi-large, fuyu-8b, jamba-1.5-*, codegemma, deplot, gemma-2b, codellama,
// llama2-70b, kosmos-2, phi-3-vision, granite-code, starcoder2, dbrx, …) is no
// longer served on integrate.api.nvidia.com → every one 404s on the chat
// endpoint. Discovering them flooded the chain with 24 dead 404 ids (run
// 27198839248), wasting a fallback attempt each in the blog generator (#1335)
// and spamming the smoke-test dead-model table (#1357). A blanket
// NON_CHAT_MODEL_RE can't catch these — they parse as "chat" by name. So NVIDIA
// discovery is gated to this positive allowlist of currently-served general-chat
// instruct families (Nemotron, current Llama 3.x/4 instruct, Gemma 3n/4, Phi-4,
// DeepSeek V4, Qwen). New families NVIDIA actually serves get added here in a
// one-line follow-up; the static AI_MODELS NV_* entries are unaffected (this
// only bounds what AUTO-discovery injects). Module-level (not a cfg `this`
// property) so the filter never depends on how cfg.pick is invoked.
const NVIDIA_ALLOW_FAMILY_RE = /(?:^|\/)(?:llama-3\.[13]-nemotron|nemotron|llama-3\.3-|llama-3\.1-(?:8b|70b|405b)|llama-4-|gemma-3n-|gemma-4-|phi-4|deepseek-v4|qwen)/i;
// Vision/code-only specialisations even within an allowed family are not general
// chat (e.g. llama-3.2-*-vision-instruct, *-code-instruct).
const NVIDIA_SPECIALISED_RE = /vision|\bcode\b|codegemma|codellama|starcoder/i;
// Specific Nemotron / Llama-Nemotron ids NVIDIA advertises in /v1/models but this
// account is NOT entitled to call → HTTP 404 "Not found for account …" on every
// request (runs 27949428878 / 27957791379). They parse as allowed chat families
// (NVIDIA_ALLOW_FAMILY_RE matches "nemotron" / "llama-3.1-nemotron"), so the
// allowlist lets them through and discovery re-injects them every run; per-run
// exhaustion only skips them AFTER the first wasted 404, then they return next
// run. Deny up-front. Scoped tightly to the observed-dead sizes so live siblings
// (e.g. nvidia/llama-3.3-nemotron-super-49b-v1, nemotron-3.5-content-safety, and
// non-nemotron meta/llama-3.1-70b-instruct) keep flowing. If NVIDIA later serves
// these to the account, drop the relevant alternation (one-liner) — same
// maintenance pattern as the allowlist above.
// `nemotron-3.5-bolt`: NVIDIA risponde 400 «DEGRADED function cannot be invoked» a ogni
// chiamata (3.343 volte su 557 membri della flotta crawler, 2026-12-15, zero successi).
const NVIDIA_DEAD_RE = /nemotron-4-340b|nemotron-nano-3-30b|llama-3\.1-nemotron-(?:ultra-253b|70b|51b)|nemotron-3\.5-bolt/i;

// Exported for unit testing provider `pick`/alias matching (issue #892).
// Le voci di Cerebras, Mistral, SambaNova, Together e Fireworks restano (e
// restano testate) per il giorno in cui l'account torna utilizzabile, ma
// `discoverFreeModels` le salta: vedi RETIRED_FREE_PROVIDERS.
export const DISCOVERY_PROVIDERS = Object.freeze([
  {
    name: 'OpenRouter',
    prefix: 'openrouter/',
    getKey: getOpenRouterApiKey,
    url: 'https://openrouter.ai/api/v1/models',
    extraHeaders: { 'HTTP-Referer': 'https://frontaliereticino.ch' },
    markStale: true,
    pick(m) {
      const id = m?.id;
      if (!id || !id.endsWith(':free')) return null;
      // Modelli che restituiscono solo tool call (`scaledown/toolcall:free`): rifiutano
      // response_format con HTTP 400 a ogni richiesta (1.678 volte su 557 membri).
      if (TOOL_CALL_ONLY_MODEL_RE.test(id)) return null;
      // Skip tiny models — not useful for translation/article generation
      if ((m.context_length || 0) < MIN_DISCOVERY_CONTEXT_TOKENS) return null;
      return id;
    },
  },
  {
    name: 'Groq',
    prefix: 'groq/',
    getKey: getGroqApiKey,
    url: 'https://api.groq.com/openai/v1/models',
    markStale: true,
    pick(m) {
      const id = m?.id;
      if (!id || m.active === false) return null;
      if (NON_CHAT_MODEL_RE.test(id)) return null;
      if ((m.context_window || m.context_length || 0) < MIN_DISCOVERY_CONTEXT_TOKENS) return null;
      return id;
    },
  },
  {
    name: 'Cerebras',
    prefix: 'cerebras/',
    getKey: getCerebrasApiKey,
    url: 'https://api.cerebras.ai/v1/models',
    markStale: true,
    pick(m) {
      const id = m?.id;
      if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
      return id;
    },
  },
  {
    name: 'Mistral',
    prefix: 'mistral/',
    getKey: getMistralApiKey,
    url: 'https://api.mistral.ai/v1/models',
    markStale: true,
    pick(m) {
      const id = m?.id;
      if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
      // Mistral "Labs" models (e.g. labs-leanstral-2603) are gated: calling them
      // returns HTTP 403 "Labs model. To use Labs models, an admin must enable
      // them in your organization settings" (runs 27949428878 / 27957791379).
      // Not entitled on this account → deny so discovery stops re-injecting them.
      if (/(?:^|\/)labs-/i.test(id)) return null;
      // Mistral exposes per-model capabilities; require chat completion when present.
      if (m.capabilities && m.capabilities.completion_chat === false) return null;
      if ((m.max_context_length || m.context_length || 0) < MIN_DISCOVERY_CONTEXT_TOKENS) return null;
      return id;
    },
  },

  // ── Broad multi-tenant providers (OpenAI-compatible /v1/models) ──
  // Their catalogs mix free + paid and don't flag free-ness, so: markStale OFF
  // (a missing id ≠ "decommissioned free model"; the runtime 402/404 handler
  // skips anything unusable) and a maxAdd cap so one provider can't flood the
  // chain. Key-gated, so absent keys make each a no-op. Shapes verified live by
  // smoke-test-ai-models.yml after merge.
  {
    name: 'NVIDIA',
    prefix: 'nvidia/',
    getKey: getNvidiaApiKey,
    url: 'https://integrate.api.nvidia.com/v1/models',
    markStale: false,
    maxAdd: 40,
    // Gated to a positive allowlist of currently-served general-chat instruct
    // families — see NVIDIA_ALLOW_FAMILY_RE above for the full rationale (#1335 /
    // #1357 dead-404 flood). NON_CHAT_MODEL_RE alone can't catch these legacy ids.
    pick(m) {
      const id = m?.id;
      if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
      if (NVIDIA_SPECIALISED_RE.test(id)) return null;
      if (NVIDIA_DEAD_RE.test(id)) return null;
      if (!NVIDIA_ALLOW_FAMILY_RE.test(id)) return null;
      // Context floor. Every other provider in this list has always had one;
      // NVIDIA was the single discovery channel with NO context check at all,
      // and with maxAdd: 40 it is also the widest. That is how
      // nvidia/nemotron-3-ultra-550b-a55b — matched by NVIDIA_ALLOW_FAMILY_RE's
      // "nemotron" alternation, never smoke-tested — reached the chain and
      // became the writer by omission in run 31402084443, returning 1448
      // characters against a 2500-character minimum.
      //
      // Deliberately PRESENT-ONLY, unlike the strict `(m.context_length || 0) <`
      // form the providers above use. Measured against the live endpoint on
      // 2026-08-10: integrate.api.nvidia.com/v1/models returns 101 entries whose
      // key union is exactly {id, object, created, owned_by} — not one context
      // field anywhere (the fixture in
      // tests/scripts/ai-models-nvidia-discovery-allowlist.test.ts mirrors that
      // shape). A strict filter would therefore reject the ENTIRE catalog and
      // silently delete NVIDIA from the chain — trading one bug for a worse one.
      //
      // So today this line is a forward guard, not the operative fix: it starts
      // filtering the day NVIDIA publishes a size, and until then every
      // allowlisted id is caught one layer later instead, by
      // DEFAULT_REQUEST_TOKENS_BY_PROVIDER[PROVIDER.NVIDIA] at pre-flight —
      // which is the half that actually closes the hole now.
      const ctx = m?.context_length ?? m?.max_model_len ?? m?.context_window;
      if (typeof ctx === 'number' && ctx < MIN_DISCOVERY_CONTEXT_TOKENS) return null;
      return id;
    },
  },
  {
    name: 'SambaNova',
    prefix: 'sn/',
    getKey: getSambaNovaApiKey,
    url: 'https://api.sambanova.ai/v1/models',
    markStale: false,
    maxAdd: 25,
    pick(m) {
      const id = m?.id;
      if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
      if ((m.context_length || 0) < MIN_DISCOVERY_CONTEXT_TOKENS) return null;
      return id;
    },
  },
  {
    name: 'Together',
    prefix: 'together/',
    getKey: getTogetherApiKey,
    url: 'https://api.together.xyz/v1/models',
    markStale: false,
    maxAdd: 40,
    pick(m) {
      const id = m?.id;
      if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
      // Together tags each model with a type; keep only text-generation ones.
      if (m.type && !['chat', 'language', 'code'].includes(m.type)) return null;
      if ((m.context_length || 0) < MIN_DISCOVERY_CONTEXT_TOKENS) return null;
      return id;
    },
  },
  {
    name: 'Fireworks',
    prefix: 'fireworks/',
    getKey: getFireworksApiKey,
    url: 'https://api.fireworks.ai/inference/v1/models',
    markStale: false,
    maxAdd: 40,
    pick(m) {
      const id = m?.id;
      if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
      if ((m.context_length || 0) < MIN_DISCOVERY_CONTEXT_TOKENS) return null;
      return id;
    },
  },
  {
    name: 'Cohere',
    prefix: 'cohere/',
    getKey: getCohereApiKey,
    // Cohere's native listing (distinct from the OpenAI-compat chat endpoint)
    // returns { models: [{ name, endpoints, context_length }] }.
    url: 'https://api.cohere.com/v1/models',
    markStale: false,
    maxAdd: 15,
    getList: (data) => (Array.isArray(data?.models) ? data.models : []),
    pick(m) {
      const id = m?.name;
      if (!id || NON_CHAT_MODEL_RE.test(id)) return null;
      // Keep only models that expose the chat endpoint.
      const eps = m.endpoints;
      if (Array.isArray(eps) && eps.length && !eps.includes('chat')) return null;
      return id;
    },
  },

  // HuggingFace deliberately NOT auto-discovered: router.huggingface.co/v1/models
  // is an unbounded multi-tenant catalog (thousands of models, most requiring
  // credits) with no free-tier flag — discovery would flood the chain with
  // unusable ids. HF stayed statically curated in AI_MODELS/DEFAULT_CHAIN, and
  // since 2026-09-25 it is retired from there too (RETIRED_FREE_PROVIDERS).
]);

// I provider di RETIRED_FREE_PROVIDERS non si interrogano: SambaNova e Cerebras
// rispondono ancora 200 al listing, e ogni id che ne uscirebbe tornerebbe in
// catena solo per rispondere 402 alla prima chiamata. Una riga sola per
// processo (la sweep gira una volta), su stderr come il resto della discovery.
function _activeDiscoveryProviders() {
  const skipped = DISCOVERY_PROVIDERS.filter((cfg) => _RETIRED_FREE_PROVIDER_SET.has(getProvider(cfg.prefix)));
  if (skipped.length) {
    console.error(`🔍 [Discovery] provider spenti non interrogati (RETIRED_FREE_PROVIDERS): ${skipped.map((cfg) => cfg.name).join(', ')}`);
  }
  return DISCOVERY_PROVIDERS.filter((cfg) => !skipped.includes(cfg));
}

let _discoveryDone = false;
const _dynamicModels = [];
// modelId → provider name, for ids pruned from DEFAULT_CHAIN because the provider stopped
// offering them (see the markStale block in _discoverProvider). Diagnostics + re-entry
// audit only: nothing reads it to make a routing decision, and it is per-process.
const _prunedStale = new Map();

/** Ids pruned from the roster this process because their provider decommissioned them. */
export function prunedStaleModels() {
  return [..._prunedStale.keys()];
}

/**
 * Build the set of bare model ids a provider currently offers from its live
 * listing. The canonical id comes from `cfg.pick(m)`; in addition, when a model
 * passes the filter we also register any aliases the provider attaches to it.
 *
 * Why aliases matter for markStale (issue #892): Mistral's `/v1/models` exposes
 * `-latest` tags (e.g. `codestral-latest`, `ministral-8b-latest`,
 * `mistral-medium-latest`) as entries in an `aliases[]` array on a versioned
 * model (e.g. `{ id: 'mistral-small-2506', aliases: ['codestral-latest'] }`),
 * not as top-level `m.id`. Our static chain stores those `-latest` ids
 * verbatim. If only `m.id` were collected, the `-latest` chain entries would be
 * absent from offeredIds and the markStale loop would pre-exhaust them for the
 * whole UTC day even though they are live — shortening the chain and degrading
 * generation availability. Collecting aliases keeps the match robust.
 *
 * Groq/Cerebras echo their ids verbatim as `m.id` (no alias layer), so for those
 * the alias pass is a harmless no-op (`m.aliases` undefined).
 *
 * Aliases are only registered for models that already pass `cfg.pick` — an alias
 * never resurrects a model the filter rejected (non-chat, too small, inactive).
 * Exported for unit testing the id-match cases.
 */
export function collectOfferedIds(cfg, list) {
  const offeredIds = new Set();
  for (const m of list) {
    const id = cfg.pick(m);
    if (!id) continue;
    offeredIds.add(id);
    // Register aliases (Mistral `-latest` tags) so a live model surfaced only
    // via aliases[] isn't treated as decommissioned by the markStale loop.
    const aliases = m?.aliases;
    if (Array.isArray(aliases)) {
      for (const alias of aliases) {
        if (typeof alias === 'string' && alias) offeredIds.add(alias);
      }
    }
  }
  return offeredIds;
}

/**
 * Discover usable models for a single provider config and merge them into
 * DEFAULT_CHAIN. Returns { added, stale }. Throws on network/API error so the
 * caller can isolate and log per-provider.
 *
 * Exported for unit tests that pin the discovery safety-nets (issue #893):
 * listing shape auto-detect, the `maxAdd` cap, and the `offeredIds.size > 0`
 * markStale guard. Production callers go through `discoverFreeModels`.
 */
export async function _discoverProvider(cfg, { recordScore = true } = {}) {
  const apiKey = cfg.getKey();
  if (!apiKey) return { added: 0, stale: 0 };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let res;
  try {
    res = await fetch(cfg.url, {
      headers: { Authorization: `Bearer ${apiKey}`, ...(cfg.extraHeaders || {}) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    console.warn(`⚠️  [Discovery:${cfg.name}] API returned ${res.status} — using static list`);
    return { added: 0, stale: 0 };
  }

  const data = await res.json();
  // Provider listings come in three shapes: OpenAI-compatible `{data:[…]}`
  // (most), a bare top-level array (Together), or `{models:[…]}` (Cohere
  // native). A cfg.getList() override wins; otherwise auto-detect.
  const list = cfg.getList
    ? (cfg.getList(data) || [])
    : (Array.isArray(data) ? data
      : Array.isArray(data?.data) ? data.data
      : Array.isArray(data?.models) ? data.models
      : []);

  // Bare IDs the provider currently offers that pass the chat/size filter,
  // including any `-latest`-style aliases the listing attaches to a versioned
  // entry (Mistral). Without this, a usable model exposed only via `aliases[]`
  // (e.g. `codestral-latest` on `id: mistral-small-2506`) is absent from
  // offeredIds and wrongly pre-exhausted by the markStale loop below.
  const offeredIds = collectOfferedIds(cfg, list);

  // Existing chain entries for this provider (prefix stripped to bare id).
  const prefixLen = cfg.prefix.length;
  const existingIds = new Set(
    DEFAULT_CHAIN
      .filter(m => m.startsWith(cfg.prefix))
      .map(m => m.slice(prefixLen)),
  );

  // Cap how many new models a single provider can inject per run. Bounded,
  // curated-free catalogs (OR/Groq/Cerebras/Mistral) leave this unset; the
  // broad multi-tenant routers (NVIDIA, etc.) set it so one provider can't
  // flood the chain with hundreds of fallbacks and slow every crawl.
  let added = 0;
  for (const id of offeredIds) {
    if (existingIds.has(id)) continue;
    if (cfg.maxAdd && added >= cfg.maxAdd) {
      console.error(`🔍 [Discovery:${cfg.name}] hit maxAdd cap (${cfg.maxAdd}) — remaining discovered models skipped`);
      break;
    }
    const fullId = `${cfg.prefix}${id}`;
    _dynamicModels.push(fullId);
    DEFAULT_CHAIN.push(fullId);
    added++;
  }

  // Pre-exhaust AND PRUNE chain models the provider no longer offers (markStale
  // providers): a static id absent from the live listing is decommissioned, so it must
  // not cost a fallback attempt. GUARD: only when the listing returned at least one
  // usable model — a 200 with an empty/garbage body is an API glitch, not "every model
  // vanished", and must not nuke the whole provider.
  //
  // Marking alone was not enough (2026-08-13). `markModelExhausted(model, 'stale')` only
  // sets the in-run skip: `_exhaustReason` distinguishes it from `'quota'`, and only
  // `'quota'` persists an `exhaustedUntil` to midnight UTC (see the guard in
  // markModelExhausted / initScoreStore). That asymmetry is correct — a decommissioned id
  // has nothing to do with a daily budget — but it left the dead ids IN the roster, so
  // every run re-walked them, re-marked them, and any code path that reads the chain
  // before discovery finishes tried them for real. Measured per run: `stale` 22-44,
  // `quota` 0 — i.e. the whole exhaustion volume of a run was decommissioned ids being
  // rediscovered, over and over.
  //
  // RE-ENTRY POLICY, by evidence and never by timer: pruning is in-memory and
  // process-scoped (DEFAULT_CHAIN is rebuilt from the static list by every new process),
  // so a listing glitch can cost at most the current run — nothing is persisted, no id is
  // ever deleted from `AI_MODELS`. A pruned id returns the moment the provider offers it
  // again: it is then absent from `existingIds` above, so the add loop re-injects it on
  // the next discovery. `markModelExhausted` is kept alongside the prune so anything
  // holding a pre-prune copy of the chain (callLLM snapshots it with `[...DEFAULT_CHAIN]`)
  // still skips the id for this run instead of paying its 404.
  let stale = 0;
  if (cfg.markStale && offeredIds.size > 0) {
    const staleIds = DEFAULT_CHAIN.filter(
      (m) => m.startsWith(cfg.prefix) && !offeredIds.has(m.slice(prefixLen)),
    );
    for (const model of staleIds) {
      markModelExhausted(model, 'stale', '', { recordScore });
      _prunedStale.set(model, cfg.name);
      stale++;
    }
    if (staleIds.length) {
      // Splice in place: DEFAULT_CHAIN is an exported live array (callers snapshot it),
      // so reassigning it would silently orphan every importer.
      const drop = new Set(staleIds);
      for (let i = DEFAULT_CHAIN.length - 1; i >= 0; i--) {
        if (drop.has(DEFAULT_CHAIN[i])) DEFAULT_CHAIN.splice(i, 1);
      }
      for (let i = _dynamicModels.length - 1; i >= 0; i--) {
        if (drop.has(_dynamicModels[i])) _dynamicModels.splice(i, 1);
      }
    }
  }

  if (added > 0 || stale > 0) {
    // stderr, not stdout: smoke-test-ai-models.mjs redirects this module's stdout
    // into a JSON file, so a stray stdout line here corrupts that payload.
    console.error(`🔍 [Discovery:${cfg.name}] ${offeredIds.size} usable models, ${added} new added to chain, ${stale} stale pruned from the chain (re-added automatically if the provider offers them again)`);
  }
  return { added, stale };
}

/**
 * Run dynamic discovery across all configured providers in parallel.
 * Idempotent for the process lifetime; never throws.
 */
export async function discoverFreeModels({ recordScore = true } = {}) {
  const wantsRecord = coerceRecordScore(recordScore);
  if (_discoveryDone) return _dynamicModels;
  _discoveryDone = true;

  await Promise.all(_activeDiscoveryProviders().map(async (cfg) => {
    try {
      await _discoverProvider(cfg, { recordScore: wantsRecord });
    } catch (e) {
      const msg = e?.name === 'AbortError' ? 'timeout' : (e?.message || String(e));
      console.warn(`⚠️  [Discovery:${cfg.name}] Failed (${msg}) — using static list`);
    }
  }));

  return _dynamicModels;
}

/**
 * Backward-compatible alias. Older call sites referenced the OpenRouter-only
 * discovery; it now triggers the full multi-provider sweep (still idempotent).
 */
export async function discoverOpenRouterFreeModels(opts = {}) {
  return discoverFreeModels(opts);
}

// ── Firestore init & load ────────────────────────────────────

/**
 * Initialize the persistent score store from Firestore.
 * Call this once at the start of a workflow BEFORE any callLLM().
 *
 * - Loads all model scores from Firestore with time-decay
 * - Restores exhausted models whose daily limit hasn't reset yet
 * - Registers process exit hooks for final flush
 * - Falls back gracefully to in-memory if Firestore is unavailable
 *
 * Safe to call multiple times (idempotent).
 */
export async function initScoreStore({ recordScore = true } = {}) {
  if (_storeInitialized) return;
  _storeInitialized = true;

  try {
    // Lazy-import Firebase Admin (same pattern as load-rc-env.mjs)
    const { applicationDefault, getApps, initializeApp } = await import('firebase-admin/app');
    const { FieldValue, getFirestore } = await import('firebase-admin/firestore');
    if (!getApps().length) {
      if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
        console.warn('⚠️  [ScoreStore] No GOOGLE_APPLICATION_CREDENTIALS — using in-memory scores only');
        return;
      }
      initializeApp({ credential: applicationDefault() });
    }
    _firestoreDb = getFirestore();
    // Atomic counter increments (see _pendingCounterDeltas). Captured here and
    // not re-imported at write time because this is the only place that already
    // holds the Firestore module. There is no REST fallback to worry about: unlike
    // load-rc-env.mjs, this store has NO REST path — when the modular import
    // fails the catch below sets `_firestoreDb = null` and the run is memory-only,
    // so `FieldValue` is available on exactly the paths that persist at all.
    _firestoreFieldValue = FieldValue;

    // Load all persisted scores from the single aggregate doc (1 read).
    // If the aggregate doesn't exist yet, fall back to the legacy per-model
    // collection so the very first run after this refactor migrates state
    // forward — the next flush() rewrites everything into the aggregate doc.
    const now = new Date();
    let loaded = 0;
    let decayed = 0;
    let exhaustedRestored = 0;
    let learnedLimitsRestored = 0;
    let schemaIncompatibleRestored = 0;
    let source = 'aggregate';

    const aggregateRef = _firestoreDb
      .collection(FIRESTORE_COLLECTION)
      .doc(FIRESTORE_AGGREGATE_DOC);
    const aggregateSnap = await aggregateRef.get();
    const aggregateData = aggregateSnap.exists ? aggregateSnap.data() : null;
    const aggregateModels = aggregateData?.models;

    /** @type {Array<[string, any]>} */
    let entries = [];

    if (aggregateModels && Object.keys(aggregateModels).length > 0) {
      // Field names use the encoded form; the original id is stored alongside.
      entries = Object.entries(aggregateModels).map(([encId, data]) => [
        data?.modelId || encId.replace(/__/g, '/'),
        data || {},
      ]);
    } else {
      // One-time migration path: read the legacy per-model docs.
      source = 'legacy-collection';
      const snapshot = await _firestoreDb.collection(FIRESTORE_COLLECTION).get();
      for (const doc of snapshot.docs) {
        if (doc.id === FIRESTORE_AGGREGATE_DOC) continue;
        const data = doc.data();
        const modelId = data?.modelId || doc.id.replace(/__/g, '/');
        entries.push([modelId, data]);
        // Mark every migrated model as dirty so the next flush rewrites it
        // into the aggregate doc — after which the legacy docs become
        // unused snapshots and can be deleted out-of-band.
        _dirtyModels.add(modelId);
      }
    }

    for (const [modelId, data] of entries) {
      const rawScore = data.score || 0;
      const decayedScore = _decayScore(rawScore, data.lastUsed);
      if (decayedScore !== 0) {
        _modelScores.set(modelId, decayedScore);
        loaded++;
        if (decayedScore !== rawScore) decayed++;
      }

      if (data.successes || data.failures) {
        _modelDetails.set(modelId, {
          successes: data.successes || 0,
          failures: data.failures || 0,
        });
      }
      if (data.rankRejectedSuccesses || data.rankIgnoredFailures) {
        _rankingCorrections.set(modelId, {
          rejectedSuccesses: data.rankRejectedSuccesses || 0,
          ignoredFailures: data.rankIgnoredFailures || 0,
        });
      }

      // Local CPU fallback has no daily-quota concept (unlike a remote API
      // account) — a stale content/timeout failure from hours ago says
      // nothing about whether the local server will fail again right now.
      // Skip restoring any persisted ban for it so it's always eligible as
      // last resort every run. See markModelExhausted / _persistScoresToFirestore.
      if (data.exhaustedUntil && !_isLastResortProvider(modelId)) {
        const resetTime = data.exhaustedUntil.toDate
          ? data.exhaustedUntil.toDate()   // Firestore Timestamp
          : new Date(data.exhaustedUntil); // ISO string fallback
        if (resetTime > now) {
          _exhaustedModels.add(modelId);
          // Persisted exhaustedUntil is the daily-limit (quota) path → eligible
          // for the GitHub multi-PAT skip-exemption.
          _exhaustReason.set(modelId, 'quota');
          exhaustedRestored++;
          console.warn(`🚫 [ScoreStore] ${modelId} still exhausted until ${resetTime.toISOString().slice(0, 16)}`);
        }
      }

      // Runtime-learned request-token ceiling (see _learnRequestTokenLimit) —
      // unlike exhaustedUntil this isn't a daily quota, it's a static size
      // limit, so it restores unconditionally for every provider including
      // local/fallback.
      if (typeof data.maxRequestTokens === 'number' && data.maxRequestTokens > 0) {
        _learnedRequestTokenLimits.set(modelId, data.maxRequestTokens);
        learnedLimitsRestored++;
      }

      // Runtime-learned schema-mode incompatibility (see _learnSchemaIncompatible)
      // — same unconditional-restore reasoning as maxRequestTokens above.
      if (data.schemaIncompatible === true) {
        _learnedSchemaIncompatible.add(modelId);
        schemaIncompatibleRestored++;
      }
    }

    console.log(`☁️  [ScoreStore] Loaded ${loaded} model scores from Firestore [${source}] (${decayed} decayed, ${exhaustedRestored} still exhausted, ${learnedLimitsRestored} learned token limits, ${schemaIncompatibleRestored} schema-incompatible)`);

    // Register exit hooks for final flush
    _registerExitHooks();

  } catch (err) {
    console.warn(`⚠️  [ScoreStore] Firestore unavailable — using in-memory scores only: ${err?.message || err}`);
    _firestoreDb = null;
  }

  // Discover new free models across all providers (each isolated; logs its own errors)
  try {
    if (coerceRecordScore(recordScore)) await discoverFreeModels();
    else await discoverFreeModels({ recordScore: false });
  } catch {
    // Already logged inside discoverFreeModels
  }
}

/**
 * Test seam: install a stand-in Firestore client without going through
 * `initScoreStore()`.
 *
 * It exists because the store has exactly one door and it is nailed shut for a
 * test: `initScoreStore()` imports firebase-admin and, when that import or the
 * credential is missing, sets `_firestoreDb = null` and returns — so a test
 * process silently exercises the memory-only path and every assertion about
 * persistence passes vacuously. That is the shape of bug this module just had
 * (a write that never happened, with nothing red), so the coverage has to reach
 * the real write path, not a mock of it.
 *
 * Deliberately does NOT call `_registerExitHooks()`: a test must not leave
 * signal handlers behind. Pair it with `resetState()`.
 *
 * @param {any} db          object with .collection(name).doc(id).set(data, opts)
 * @param {any} [fieldValue] object with .increment(n); null exercises the
 *                           absolute-write degraded path on purpose
 */
/**
 * Attiva/disattiva la modalita' sola lettura del ledger (vedi
 * `_scoreStoreReadOnly`). Da chiamare PRIMA di `discoverFreeModels()` e della
 * prima `callLLM()`: e' la discovery il primo scrittore del processo.
 *
 * Alternativa senza codice, per invocazioni una tantum:
 * `AI_SCORE_STORE_READONLY=1 node scripts/<qualcosa>.mjs`.
 */
export function setScoreStoreReadOnly(enabled = true) {
  _scoreStoreReadOnly = enabled !== false;
}

/** Whether the score store is in read-only (diagnostic) mode. */
export function isScoreStoreReadOnly() {
  return _scoreStoreReadOnly || /^(1|true|yes|on)$/i.test((process.env.AI_SCORE_STORE_READONLY || '').trim());
}

export function __installScoreStoreForTests(db, fieldValue = null) {
  _firestoreDb = db;
  _firestoreFieldValue = fieldValue;
  _storeInitialized = true;
}

// ── Firestore persist (debounced) ────────────────────────────

/**
 * Write all dirty model scores into the single aggregate doc.
 *
 * Uses `set({models: {...}}, {merge: true})`: Firestore deep-merges the
 * `models` map, so unspecified entries stay untouched and concurrent
 * writers from other workflows don't clobber each other's models.
 */
async function _persistScoresToFirestore() {
  if (!_firestoreDb || _dirtyModels.size === 0) return;
  // Modalita' diagnostica: nessuna scrittura sul ledger di produzione. Il set
  // sporco NON viene svuotato — cosi' `getStats().dirtyModels` continua a dire
  // quanto sarebbe stato scritto, e un eventuale ritorno in modalita' normale
  // nello stesso processo non perde nulla.
  if (isScoreStoreReadOnly()) {
    if (!_readOnlySkipLogged) {
      _readOnlySkipLogged = true;
      console.warn(`⚠️  [ScoreStore] read-only: ${_dirtyModels.size} model(s) NOT persisted to ${FIRESTORE_COLLECTION}/${FIRESTORE_AGGREGATE_DOC} (diagnostic run)`);
    }
    return false;
  }

  const now = new Date().toISOString();
  const toPersist = [..._dirtyModels];
  _dirtyModels.clear();
  _mutationCount = 0;
  // Snapshot the counter deltas alongside the dirty set: both are cleared here
  // and both are restored together if the write fails, so a retry cannot double
  // count and a failed write cannot silently swallow a success.
  /** @type {Map<string, {successes: number, failures: number, rejectedSuccesses: number, ignoredFailures: number}>} */
  const deltaSnapshot = new Map();
  for (const modelId of toPersist) {
    const d = _pendingCounterDeltas.get(modelId);
    if (d && (d.successes || d.failures || d.rejectedSuccesses || d.ignoredFailures)) {
      deltaSnapshot.set(modelId, { ...d });
    }
    _pendingCounterDeltas.delete(modelId);
  }

  /** @type {Record<string, any>} */
  const modelsDelta = {};
  for (const modelId of toPersist) {
    const details = _modelDetails.get(modelId) || { successes: 0, failures: 0 };
    const corrections = _rankingCorrections.get(modelId) || { rejectedSuccesses: 0, ignoredFailures: 0 };
    const score = _modelScores.get(modelId) || 0;
    const counterDelta = deltaSnapshot.get(modelId);

    const entry = {
      modelId,                 // Original model ID (with slashes)
      score,
      updatedAt: now,
    };

    // `lastUsed` anchors `_decayScore` (see its doc comment) — only advance it
    // when this cycle actually contains a SUCCESS. Omitting the field on a
    // failure-only (or delta-less) cycle leaves whatever `lastUsed` is already
    // in Firestore untouched (`{merge: true}`), so decay keeps measuring real
    // elapsed time since the model last demonstrably worked instead of resetting
    // to "now" on every run that merely attempted and failed it.
    if (counterDelta?.successes) entry.lastUsed = now;

    // successes/failures go out as an ATOMIC INCREMENT of this process's delta,
    // never as the absolute total (see _pendingCounterDeltas for the measured
    // lost update this replaces). A model can be dirty for a reason that is not
    // an outcome — a learned token limit, a schema incompatibility — and then it
    // has no delta: the counter fields are OMITTED rather than written as 0,
    // because restating a stale absolute is exactly the defect being removed.
    if (counterDelta) {
      if (_firestoreFieldValue && typeof _firestoreFieldValue.increment === 'function') {
        if (counterDelta.successes) entry.successes = _firestoreFieldValue.increment(counterDelta.successes);
        if (counterDelta.failures) entry.failures = _firestoreFieldValue.increment(counterDelta.failures);
        if (counterDelta.rejectedSuccesses) entry.rankRejectedSuccesses = _firestoreFieldValue.increment(counterDelta.rejectedSuccesses);
        if (counterDelta.ignoredFailures) entry.rankIgnoredFailures = _firestoreFieldValue.increment(counterDelta.ignoredFailures);
      } else {
        // Unreachable on the firebase-admin path (initScoreStore captures
        // FieldValue from the same module that produced the client, and there is
        // no REST path for this store). Kept so a future client without the
        // sentinel degrades to the old absolute write instead of dropping the
        // outcome on the floor.
        entry.successes = details.successes;
        entry.failures = details.failures;
        entry.rankRejectedSuccesses = corrections.rejectedSuccesses;
        entry.rankIgnoredFailures = corrections.ignoredFailures;
      }
    }

    // If model is exhausted, persist the reset time (next midnight UTC) —
    // but ONLY for 'quota' exhaustion, which is the one reason that
    // genuinely lasts until the provider's daily reset. The other breaker
    // reasons (timeout / content / nonretryable) describe a single call's
    // outcome in THIS process: a 20-min article generation that timed out,
    // or two malformed-JSON replies to one big schema prompt, say nothing
    // about the model serving a different workflow's small prompt right
    // now. Persisting those used to ban the model for EVERY workflow until
    // midnight UTC via the shared aggregate doc, silently shrinking the
    // free-tier pool on thin evidence — a driver of the recurring
    // "tutti i modelli esauriti" deferrals that zero article production.
    // In-process the ban still holds for the rest of the run (that's the
    // circuit-breaker working); it just doesn't outlive the process.
    // Local CPU fallback is exempt from persistence entirely: it has no
    // daily-quota concept — see the matching restore-path guard above
    // (initScoreStore), which likewise assumes persisted = quota.
    if (
      _exhaustedModels.has(modelId) &&
      !_isLastResortProvider(modelId) &&
      _exhaustReason.get(modelId) === 'quota'
    ) {
      const tomorrow = new Date();
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      tomorrow.setUTCHours(0, 0, 0, 0);
      entry.exhaustedUntil = tomorrow.toISOString();
    } else {
      entry.exhaustedUntil = null;
    }

    // Runtime-learned request-token ceiling (see _learnRequestTokenLimit).
    // Not a daily quota — no local/fallback exemption needed.
    if (_learnedRequestTokenLimits.has(modelId)) {
      entry.maxRequestTokens = _learnedRequestTokenLimits.get(modelId);
    }

    // Runtime-learned schema-mode incompatibility (see _learnSchemaIncompatible).
    if (_learnedSchemaIncompatible.has(modelId)) {
      entry.schemaIncompatible = true;
    }

    modelsDelta[_encodeModelId(modelId)] = entry;
  }

  try {
    const ref = _firestoreDb
      .collection(FIRESTORE_COLLECTION)
      .doc(FIRESTORE_AGGREGATE_DOC);
    await ref.set({ models: modelsDelta, updatedAt: now }, { merge: true });
    return true;
  } catch (err) {
    console.warn(`⚠️  [ScoreStore] Persist failed: ${err?.message || err}`);
    // Re-add dirty models so next flush retries them — and give them back their
    // counter deltas, merged onto whatever accumulated while this write was in
    // flight. Without this half the retry would rewrite score and lastUsed while
    // the outcomes it was carrying vanished with the rejected promise.
    for (const m of toPersist) _dirtyModels.add(m);
    for (const [m, d] of deltaSnapshot) {
      const cur = _pendingCounterDeltas.get(m) || {
        successes: 0,
        failures: 0,
        rejectedSuccesses: 0,
        ignoredFailures: 0,
      };
      cur.successes += d.successes;
      cur.failures += d.failures;
      cur.rejectedSuccesses += d.rejectedSuccesses || 0;
      cur.ignoredFailures += d.ignoredFailures || 0;
      _pendingCounterDeltas.set(m, cur);
    }
    return false;
  }
}

/** Schedule a debounced persist (resets timer on each call) */
function _schedulePersist() {
  // Read-only: nessun timer e nessun flush a soglia. Il guard nel persist e'
  // gia' sufficiente a non scrivere; questo evita anche di tenere in piedi un
  // timer e di stampare il warning a ogni mutazione.
  if (isScoreStoreReadOnly()) return;
  _mutationCount++;

  // Immediate flush if mutation threshold reached
  if (_mutationCount >= PERSIST_MUTATION_THRESHOLD) {
    if (_persistTimer) { clearTimeout(_persistTimer); _persistTimer = null; }
    _persistScoresToFirestore().catch(() => {});
    return;
  }

  // Otherwise debounce
  if (!_persistTimer) {
    _persistTimer = setTimeout(() => {
      _persistTimer = null;
      _persistScoresToFirestore().catch(() => {});
    }, PERSIST_DEBOUNCE_MS);
    if (typeof _persistTimer?.unref === 'function') _persistTimer.unref();
  }
}

/** Flush all pending scores immediately (use before process exit) */
export async function flushScores() {
  if (_persistTimer) { clearTimeout(_persistTimer); _persistTimer = null; }
  return _persistScoresToFirestore();
}

/** How long an exit is allowed to wait for the final ledger write. */
const EXIT_FLUSH_TIMEOUT_MS = 8_000;

/**
 * Flush before leaving the process — the ONE call every exit path goes through.
 *
 * `flushScores()` on its own is the right primitive but the wrong contract for
 * an exit: it can reject (network), and it can hang as long as the Firestore
 * client wants to retry. Either would turn "persist my scores" into "fail or
 * stall the run", which is why the previous exit handlers fired the persist and
 * did NOT await it. Firing without awaiting is not a compromise, though — it is
 * a guaranteed loss, because `_persistScoresToFirestore()` clears `_dirtyModels`
 * before it awaits `ref.set()`: the process leaves with the mutations already
 * marked clean and never written.
 *
 * So: await it, bounded and non-throwing. A timeout logs and gives up rather
 * than holding the runner. Returns true when the write landed, so a caller (and
 * a test) can tell "flushed" from "gave up".
 */
export async function flushScoresBeforeExit(timeoutMs = EXIT_FLUSH_TIMEOUT_MS) {
  if (!_firestoreDb || (_dirtyModels.size === 0 && !_persistTimer)) return true;
  // Read-only: non c'e' niente da persistere per definizione. Senza questo
  // ritorno anticipato il flush finale cadrebbe sul `return false` del persist
  // e stamperebbe un `::warning::` "model(s) remain pending" — un allarme in
  // Checks/Annotations per una scrittura che stiamo omettendo di proposito.
  if (isScoreStoreReadOnly()) return true;
  let timer = null;
  const pending = _dirtyModels.size;
  const startedAt = Date.now();
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      // NOT unref'd: this promise races a write we are deliberately waiting for.
    });
    const outcome = await Promise.race([flushScores().then((ok) => ok === false ? 'failed' : 'flushed'), timeout]);
    const elapsedMs = Date.now() - startedAt;
    if (outcome === 'timeout') {
      // `::warning::` (GitHub Actions annotation syntax, already used elsewhere
      // in this repo e.g. publish-article-chunks.mjs) surfaces this in the run's
      // Checks/Annotations UI instead of sitting buried in a log a nobody scrolls
      // to — a plain console.warn is exactly how the loss this function exists to
      // prevent (see the doc comment above) could silently reopen (issue #6065).
      console.warn(`::warning::⚠️  [ScoreStore] Final flush timed out after ${timeoutMs}ms (elapsed ${elapsedMs}ms) — ${pending} model(s) not persisted`);
      return false;
    }
    if (outcome === 'failed') {
      console.warn(`::warning::⚠️  [ScoreStore] Final flush failed after ${elapsedMs}ms — ${pending} model(s) remain pending`);
      return false;
    }
    // Logged unconditionally (not just on timeout) so CI logs accumulate real
    // ref.set() latency samples — the data needed to tell whether 8s is
    // systematically too tight, instead of guessing.
    console.log(`[ScoreStore] Final flush completed in ${elapsedMs}ms (timeout=${timeoutMs}ms, ${pending} model(s))`);
    return true;
  } catch (err) {
    console.warn(`::warning::⚠️  [ScoreStore] Final flush failed after ${Date.now() - startedAt}ms: ${err?.message || err}`);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Register process exit hooks for final flush */
function _registerExitHooks() {
  if (_exitHooked) return;
  _exitHooked = true;

  process.on('beforeExit', async () => { await flushScoresBeforeExit(); });
  // Signal handlers await the same bounded flush before exiting. The old pair
  // called the persist and then `process.exit()` on the very next statement,
  // which cannot ever complete a write — the comment claimed it gave the persist
  // "a moment" and there was no moment. Note this is the LATENT half of the
  // loss, not the dominant one: on the corpus the hard kill of
  // generate-article.yml is SIGKILL, measured 42 times out of 42 with zero
  // SIGTERM, and SIGKILL runs no handler at all. What this fixes is the
  // cooperative stop (a cancelled workflow, a local Ctrl-C).
  process.on('SIGINT', async () => { await flushScoresBeforeExit(); process.exit(130); });
  process.on('SIGTERM', async () => { await flushScoresBeforeExit(); process.exit(143); });
}

// ── Score mutation (with Firestore persistence) ──────────────

/** Record a model success — boosts its rank and persists to Firestore */
export function recordModelSuccess(modelId, { recordScore = true } = {}) {
  if (!modelId) return;
  if (!coerceRecordScore(recordScore)) {
    _bumpOutcome(modelId, 'successes', { ledger: false });
    return;
  }
  _modelScores.set(modelId, (_modelScores.get(modelId) || 0) + SCORE_SUCCESS);
  const d = _modelDetails.get(modelId) || { successes: 0, failures: 0 };
  d.successes++;
  _modelDetails.set(modelId, d);
  _bumpOutcome(modelId, 'successes');
  _unvalidatedSuccesses.set(modelId, (_unvalidatedSuccesses.get(modelId) || 0) + 1);
  _dirtyModels.add(modelId);
  _schedulePersist();
}

/**
 * Record one outcome in both the not-yet-persisted delta and the run tally.
 * Two maps and not one because they are cleared by different events: the delta
 * empties on every successful write, the run tally never does (printRunSummary
 * reads it at the very end).
 */
function _bumpOutcome(modelId, field, { ledger = true } = {}) {
  if (ledger) {
    const pending = _pendingCounterDeltas.get(modelId) || {
      successes: 0,
      failures: 0,
      rejectedSuccesses: 0,
      ignoredFailures: 0,
    };
    pending[field]++;
    _pendingCounterDeltas.set(modelId, pending);
  }
  const run = _runOutcomes.get(modelId) || { successes: 0, failures: 0 };
  run[field]++;
  _runOutcomes.set(modelId, run);
}

/** Add a persisted correction while leaving raw telemetry untouched. */
function _bumpRankingCorrection(modelId, field) {
  const correction = _rankingCorrections.get(modelId) || { rejectedSuccesses: 0, ignoredFailures: 0 };
  correction[field]++;
  _rankingCorrections.set(modelId, correction);
  const pending = _pendingCounterDeltas.get(modelId) || {
    successes: 0,
    failures: 0,
    rejectedSuccesses: 0,
    ignoredFailures: 0,
  };
  pending[field]++;
  _pendingCounterDeltas.set(modelId, pending);
}

function _consumeUnvalidatedSuccess(modelId) {
  const pending = _unvalidatedSuccesses.get(modelId) || 0;
  if (pending <= 0) return false;
  if (pending === 1) _unvalidatedSuccesses.delete(modelId);
  else _unvalidatedSuccesses.set(modelId, pending - 1);
  return true;
}

/**
 * Clear downstream content-quality failures after a caller has parsed and
 * validated the HTTP-200 payload. Plain transport success is not enough: weak
 * models can return malformed JSON forever unless validation owns this reset.
 */
export function recordModelContentSuccess(modelId) {
  if (!modelId) return;
  _consumeUnvalidatedSuccess(modelId);
  _consecutiveContentFailures.delete(modelId);
}

/**
 * Penalize a model whose API call succeeded (HTTP 200) but whose payload was
 * rejected by downstream validation (JSON parse error, schema mismatch, missing
 * required fields). Applies the standard retryable-failure score penalty and,
 * after `MAX_CONSECUTIVE_CONTENT_FAILURES` consecutive content failures for the
 * same model, marks it exhausted for the rest of this process so subsequent
 * callLLM invocations skip it and try the next-best model in the chain.
 *
 * Local CPU fallback is exempt from the ban itself (still penalized via
 * recordModelFailure, just never hard-excluded) — same rationale as its
 * Firestore-persistence exemption above (initScoreStore /
 * _persistScoresToFirestore): it has no external quota, so when the remote
 * chain is ALSO exhausted it's the only resource left this run. Banning it
 * after 2 failures doesn't save anything (there's nothing else to fall back
 * to) — it just guarantees the run produces zero output for its remaining
 * wall-clock budget instead of getting more real attempts at the only model
 * still willing to answer. See run 28737038015: local/fallback banned at
 * ~22min into a 30min budget, wasting the remaining ~8min on 5 further
 * outer-retries + additional ranker candidates that were 100% certain to
 * fail (every model already exhausted). deadlineMs (RUN_WALL_BUDGET_MS)
 * already bounds total retry time, so removing the ban here doesn't risk an
 * unbounded loop.
 */
export function recordModelContentFailure(modelId, { recordScore = true } = {}) {
  if (!modelId) return;
  const shouldRecord = coerceRecordScore(recordScore);
  // callLLM records an HTTP success before the caller validates its payload.
  // Convert that provisional ranking success into a single failure; keep both
  // raw telemetry events visible. A direct content failure with no matching
  // success is already a ranking failure and needs no correction.
  if (shouldRecord && _consumeUnvalidatedSuccess(modelId)) {
    _bumpRankingCorrection(modelId, 'rejectedSuccesses');
  } else if (!shouldRecord) {
    // Do not leave a diagnostic-only provisional success to be consumed by a
    // later production validation in this process.
    _consumeUnvalidatedSuccess(modelId);
  }
  recordModelFailure(modelId, { recordScore });
  const count = (_consecutiveContentFailures.get(modelId) || 0) + 1;
  _consecutiveContentFailures.set(modelId, count);
  if (_isLastResortProvider(modelId)) return;
  if (count >= MAX_CONSECUTIVE_CONTENT_FAILURES) {
    markModelExhausted(modelId, 'content', '', { recordScore });
    _stats.exhausted++;
    console.warn(`🚫 [${modelId}] Exhausted after ${count} consecutive content-quality failures`);
  }
}

/** Record a model failure — lowers its rank and persists to Firestore */
/**
 * `transportOnly`: il fallimento SI CONTA ma NON si paga. Serve al caso in cui
 * a interrompere la chiamata siamo stati noi (SIGKILL a scadenza di budget),
 * dove l'esito non dice niente sulla qualita' del modello — stessa logica della
 * carve-out `topic-gate-abort`. Contarlo comunque e' deliberato: azzerare anche
 * il CONTEGGIO farebbe apparire nel ledger un modello che non fallisce mai
 * (`Nok/0ko`) proprio mentre sta fallendo, che e' il modo piu' rapido per
 * rendere invisibile il prossimo incidente.
 */
export function recordModelFailure(modelId, { nonRetryable = false, exhausted = false, transportOnly = false, recordScore = true } = {}) {
  if (!modelId) return;
  if (!coerceRecordScore(recordScore)) {
    _bumpOutcome(modelId, 'failures', { ledger: false });
    return;
  }
  const penalty = transportOnly ? 0
                : exhausted ? SCORE_EXHAUSTED
                : nonRetryable ? SCORE_NON_RETRYABLE
                : SCORE_RETRYABLE_FAIL;
  // Solo se c'e' davvero una penale: un `+ 0` creerebbe una voce a punteggio 0
  // per un modello mai visto, spostandolo nell'ordinamento della cascata.
  if (penalty !== 0) _modelScores.set(modelId, (_modelScores.get(modelId) || 0) + penalty);
  const d = _modelDetails.get(modelId) || { successes: 0, failures: 0 };
  d.failures++;
  _modelDetails.set(modelId, d);
  _bumpOutcome(modelId, 'failures');
  if (transportOnly) _bumpRankingCorrection(modelId, 'ignoredFailures');
  _dirtyModels.add(modelId);
  _schedulePersist();
}

/**
 * Get a snapshot of the current model scoreboard.
 * Useful for observability / end-of-run diagnostics.
 * Returns entries sorted by score descending, with detailed stats.
 */
export function getScoreBoard() {
  return [..._modelScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([model, score]) => {
      const d = _modelDetails.get(model);
      return { model, score, ...(d ? { successes: d.successes, failures: d.failures } : {}) };
    });
}

/**
 * Sort a chain by reliability within each fallback tier.
 * Lifetime success rate is primary; decayed score and original order are the
 * tiebreakers. The legacy name is kept because this helper is private.
 */
// Identity of a model's last-resort tier — order-independent: which bucket
// (local/omniroute/claude-cli) a model belongs to never changes, regardless
// of AI_LAST_RESORT_ORDER below. Reuses LAST_RESORT_TIER_PREFIXES (declared
// near _freshLastResortStats above) instead of re-testing the 3 prefixes here
// a 3rd time (AGENTS.md #6). Returns null for a normal (non-last-resort) model.
function _lastResortTierName(model) {
  for (const [name, prefix] of Object.entries(LAST_RESORT_TIER_PREFIXES)) {
    if (model.startsWith(prefix)) return name;
  }
  return null;
}

// Default priority order for the 3 last-resort tiers (changed 2026-07-28,
// was local-first). Run 30286278791 (omniroute-poc.yml) proved OmniRoute
// reaches a frontier-class model over the network in seconds ("POC OK —
// model used: deepseek-ai/DeepSeek-V3.2", 2020 prompt tokens, real response),
// while run 28802314827 showed LOCAL_FALLBACK's Ollama qwen2.5:14b CPU
// inference on the CI runner costs ~12-17min PER generation — network beats
// CPU wall-clock when both are reachable. claude-cli stays last: it's the
// only subscription-gated tier and has 0 successes across ~20 attempts.
const DEFAULT_LAST_RESORT_ORDER = ['omniroute', 'local', 'claude-cli'];

// Set once a malformed AI_LAST_RESORT_ORDER has been warned about, so the
// warning prints once per process rather than on every callLLM() — this path
// runs unattended every 30min in prod; a noisy repeat warning is as useless
// as a silent one. Reset by resetState() for test isolation.
let _lastResortOrderWarned = false;

/**
 * AI_LAST_RESORT_ORDER — CSV kill-switch overriding the default priority
 * order of the 3 last-resort tiers above, for an instant rollback without a
 * code change/redeploy. Example: "local,omniroute,claude-cli" reproduces the
 * pre-2026-07-28 order exactly (local first, like it always was before
 * OmniRoute got promoted). Unset/empty → DEFAULT_LAST_RESORT_ORDER above.
 * Malformed value (unknown tier name, wrong element count, duplicate entry,
 * garbage string) → falls back to DEFAULT_LAST_RESORT_ORDER and warns ONCE
 * per process (see _lastResortOrderWarned) instead of crashing or silently
 * applying a partial/wrong order.
 */
function _getLastResortOrder() {
  const raw = (process.env.AI_LAST_RESORT_ORDER || '').trim();
  if (!raw) return DEFAULT_LAST_RESORT_ORDER;
  const validNames = Object.keys(LAST_RESORT_TIER_PREFIXES);
  const parsed = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const isValidPermutation = parsed.length === validNames.length
    && new Set(parsed).size === validNames.length
    && parsed.every((n) => validNames.includes(n));
  if (isValidPermutation) return parsed;
  if (!_lastResortOrderWarned) {
    _lastResortOrderWarned = true;
    console.warn(`⚠️ AI_LAST_RESORT_ORDER="${raw}" invalid (expected a permutation of ${validNames.join(',')}) — using default order ${DEFAULT_LAST_RESORT_ORDER.join(',')}.`);
  }
  return DEFAULT_LAST_RESORT_ORDER;
}

// Tiers promoted to tier-0 by default (2026-07-29 — owner decision: OmniRoute
// has ~74 registered providers/~45 unused = real spare capacity, and free-tier
// direct models hit 429/exhaustion often — run 30375068235: 42×429, 3
// cooldowns, 185s pure sleep. Let both compete on real score instead of
// sinking unconditionally). local/ deliberately NOT in this list — CPU
// inference (~12-17min/gen, run 28802314827) must never win a live race
// against a network call regardless of score.
const DEFAULT_COMPETING_TIERS = ['omniroute', 'claude-cli'];

// Set once a malformed AI_COMPETING_TIERS has been warned about — same
// warn-once discipline as _lastResortOrderWarned. Reset by resetState().
let _competingTiersWarned = false;

/**
 * AI_COMPETING_TIERS — CSV of last-resort tier names (LAST_RESORT_TIER_PREFIXES
 * keys) to treat as tier-0 (competing on real score against every normal
 * model) instead of sinking below all of them. Unset → DEFAULT_COMPETING_TIERS
 * above. Explicit empty string ("") → zero competing tiers, i.e. the exact
 * pre-2026-07-29 behavior (all 3 tiers sink, ranked only by
 * _getLastResortOrder()) — this is the instant-rollback lever. Malformed
 * value (unknown tier name, all-empty entries like ",,") → falls back to
 * DEFAULT_COMPETING_TIERS and warns ONCE per process (see
 * _competingTiersWarned), never throws. Tiers NOT listed here keep sinking,
 * ranked relative to each other by _getLastResortOrder() same as before.
 */
function _getCompetingTiers() {
  const raw = process.env.AI_COMPETING_TIERS;
  if (raw === undefined) return DEFAULT_COMPETING_TIERS; // unset → default
  const trimmed = raw.trim();
  if (trimmed === '') return []; // explicit empty → zero competing tiers
  const validNames = Object.keys(LAST_RESORT_TIER_PREFIXES);
  const parsed = [...new Set(trimmed.split(',').map((s) => s.trim()).filter(Boolean))];
  const isValid = parsed.length > 0 && parsed.every((n) => validNames.includes(n));
  if (isValid) return parsed;
  if (!_competingTiersWarned) {
    _competingTiersWarned = true;
    console.warn(`⚠️ AI_COMPETING_TIERS="${raw}" invalid (expected a comma-separated subset of ${validNames.join(',')}) — using default ${DEFAULT_COMPETING_TIERS.join(',')}.`);
  }
  return DEFAULT_COMPETING_TIERS;
}

// Last-resort tiering for sortChainByScore: higher tier always sinks below
// lower tier regardless of score, tier 0 = normal chain model (always ranked
// above all last-resort tiers) OR a tier promoted via AI_COMPETING_TIERS
// (checked first — see its doc comment). Rank among the tiers still sinking
// follows _getLastResortOrder() (default above, or the AI_LAST_RESORT_ORDER
// override) — a model's tier IDENTITY (_lastResortTierName) never changes,
// only its numeric RANK does.
function _lastResortTier(model) {
  const name = _lastResortTierName(model);
  if (!name) return 0;
  if (_getCompetingTiers().includes(name)) return 0; // promoted — competes like a normal model
  return _getLastResortOrder().indexOf(name) + 1; // 1-based; 0 reserved for "not last-resort"
}

// Bump the skip counter + aggregated cause for a last-resort model's bucket.
// No-op for non-last-resort models (normal chain is ~180 models deep; we only
// want tier-level visibility for the 3 opt-in tiers, not every skip ever).
function _recordLastResortSkip(model, cause) {
  const tier = _lastResortTierName(model);
  if (!tier) return;
  const bucket = _stats.lastResort[tier];
  bucket.skipped++;
  bucket.skipReasons[cause] = (bucket.skipReasons[cause] || 0) + 1;
}

// Bump served (success) / failed (attempted, threw) for a last-resort model's
// bucket. No-op for non-last-resort models.
function _recordLastResortOutcome(model, outcome) {
  const tier = _lastResortTierName(model);
  if (tier) _stats.lastResort[tier][outcome]++;
}

/**
 * Laplace-smoothed success rate from mutually-exclusive lifetime quality
 * outcomes, not from the decaying additive `score`. Raw `_modelDetails`
 * remains telemetry; `_rankingCorrections` removes provisional HTTP successes
 * later rejected by validation and failures caused only by our transport cap.
 * Both the raw counters and corrections use atomic increments (see
 * score-ledger-persistence.test.mjs).
 *
 * Why not `score` (see #435): `score` is a sum of +/-N per outcome, decayed by
 * `_decayScore` at load time and then RE-PERSISTED as the new absolute base —
 * so the decay compounds every time a model is touched instead of applying
 * once per elapsed hour. A model reached often never sits in a bucket wide
 * enough to decay (age-since-last-use stays under 1h) and its penalties sum
 * without bound, while a model reached rarely gets its penalty repeatedly
 * multiplied toward zero and stabilizes near a small negative equilibrium
 * regardless of how badly it fails. Net effect measured in the ledger
 * 2026-08-18: `gemini-2.0-flash` at 0/1122 (score -41) ranked above `gpt-4.1`
 * at 2585/1000 = 72% (score -46) — recency of use, not reliability, decided
 * the order.
 *
 * A success RATE has none of that: it depends only on the lifetime counts and
 * is bounded in [0,1]. The Laplace prior
 * (`RATE_PRIOR_SUCCESSES`/`RATE_PRIOR_TOTAL`) keeps an untested model at a
 * neutral 0.5 and deliberately favours exploration while the sample is small;
 * observed reliability increasingly dominates as attempts accumulate.
 */
function _successRate(modelId) {
  const d = _modelDetails.get(modelId);
  const correction = _rankingCorrections.get(modelId);
  const successes = Math.max(0, (d?.successes || 0) - (correction?.rejectedSuccesses || 0));
  const failures = Math.max(0, (d?.failures || 0) - (correction?.ignoredFailures || 0));
  return (successes + RATE_PRIOR_SUCCESSES) / (successes + failures + RATE_PRIOR_TOTAL);
}

function sortChainByScore(chain) {
  // Build index map for tiebreaker (lower index = better in original order)
  const indexMap = new Map(chain.map((m, i) => [m, i]));
  return [...chain].sort((a, b) => {
    const ta = _lastResortTier(a);
    const tb = _lastResortTier(b);
    if (ta !== tb) return ta - tb;
    // Primary key: lifetime success rate — see _successRate for why this and
    // not the decaying `score` is what decides reliability ordering.
    const ra = _successRate(a);
    const rb = _successRate(b);
    if (rb !== ra) return rb - ra; // higher success rate first
    // Tiebreak among equal rates (e.g. both untested, or a tie at volume) on
    // the recency-weighted score, then on original chain order.
    const sa = _modelScores.get(a) || 0;
    const sb = _modelScores.get(b) || 0;
    if (sb !== sa) return sb - sa; // higher score first
    return (indexMap.get(a) || 0) - (indexMap.get(b) || 0); // tiebreak by original order
  });
}

// ── La preferenza: DOPO il sort, e solo dove qualcuno la chiede ─────────────
//
// Fino al 2026-08-18 il corpus applicava questa preferenza PRIMA di
// sortChainByScore, con `[claude-cli/haiku]` come default. Erano due scelte
// sbagliate insieme, ed e' questa la riconciliazione chiesta dalla issue #402.
//
// PRIMA del sort la preferenza sposta solo il tiebreak d'indice, cioe' conta
// unicamente a parita' di tier e di punteggio. Il punteggio pari non c'e':
//
//   ai_model_scores/_all, letto il 2026-08-18
//     claude-cli/haiku                      35 successi /  41 fallimenti → score   -666
//     nvidia/meta/llama-3.1-8b-instruct 171.181 successi / 3.276 fall.   → score +35.315
//
// Contro un deficit di 35.981 punti il tiebreak d'indice non conta nulla: il
// sort successivo rimanda haiku in coda. Misurato su 6 run su 6 di
// generate-article.yml: «last-resort: omniroute/local/claude-cli not reached
// this run», con il binario `claude 2.1.234` presente sul runner, il token
// presente e zero ENOENT nei log. Raggiungibile e sano, mai chiamato.
//
// Questa e' la preferenza DURA: gira DOPO il sort, quindi vince a prescindere
// dal punteggio. Proprio per questo NON e' mai un default — si attiva solo se
// qualcuno la chiede esplicitamente, in uno dei due modi:
//
//   1. `opts.prefer` su UNA chiamata (create-article.mjs la mette sulla sola
//      generazione del corpo, non su traduzioni/meta/FAQ/classificazione);
//   2. `AI_MODELS_PREFER` impostata a mano da UNO step di workflow — oggi
//      `translate-pending.yml` del sito, che dipende da questa semantica e ha
//      un gate dedicato (`tests/relocalize-traffic-priority.test.ts`).
//
// Il perimetro stretto e' il punto: la quota del piano Max e' CONDIVISA con
// pr-review-loop.yml e issue-fix.yml, e una preferenza dura globale la
// brucerebbe affamando la pipeline dei merge.
//
// Riordina, non tronca: a differenza di AI_MODELS_FORCE_CHAIN (che pinna la
// catena esattamente agli id elencati, buttando ~180 modelli di fallback) e di
// `opts.model` (che fa `chain.slice(idx)`, quindi chiedere l'ultima voce da'
// una catena di un modello solo), qui nulla viene rimosso: se il preferito
// fallisce si cade esattamente sulla catena che si sarebbe usata comunque.
//
// ── E PERCHE' IL DEFAULT E' VUOTO ──────────────────────────────────────────
//
// Il default `[claude-cli/haiku]` non era solo inefficace: era anche attivo
// dove non lo si voleva. Con lo score store irraggiungibile (fallback in
// memoria) TUTTI i punteggi valgono 0, la parita' e' universale, e il tiebreak
// d'indice diventa decisivo — cioe' il default dirottava OGNI chiamata di OGNI
// processo su un modello a pagamento esattamente nel momento in cui il ledger
// non era li' a impedirlo.
//
// Il sito lo aveva gia' scritto come gate: `ai-models-competing-tiers.test.ts`
// pretende che «un tier-0 normale senza punteggio accumulato batta comunque un
// tier appena promosso in parita' a 0». Promuovere un tier toglie la PENALITA'
// di tier, non regala priorita'. Il default violava quella riga, ed e' il
// motivo per cui i due repo non potevano convergere finche' esisteva.
//
// Ora la preferenza e' una sola, esplicita, e vive dove serve: sulla chiamata
// che genera il corpo dell'articolo. `DEFAULT_MODELS_PREFER` resta esportata e
// vuota, come punto unico in cui un default tornerebbe se mai lo si volesse —
// ma chi lo riempie riapre esattamente il buco descritto qui sopra.
export const DEFAULT_MODELS_PREFER = [];

// Set once a prefer list with no usable entries has been warned about — stessa
// disciplina warn-once di _competingTiersWarned. Azzerato da resetState().
let _preferredModelsWarned = false;

/**
 * Normalizza una preferenza per-chiamata: accetta un array di id o una CSV,
 * scarta i vuoti, deduplica preservando l'ordine. Mai lancia — una preferenza
 * malformata degrada a «nessuna preferenza», non a un crash della generazione.
 */
function _normalizePrefer(prefer) {
  if (!prefer) return [];
  const list = Array.isArray(prefer) ? prefer : String(prefer).split(',');
  const out = [];
  for (const item of list) {
    const id = String(item || '').trim();
    if (id && !out.includes(id)) out.push(id);
  }
  // `.length`, non `.trim()`: un input whitespace-only (es. `'   '`) e' gia'
  // truthy al guard `!prefer` sopra — il chiamante ha mandato QUALCOSA — e va
  // trattato come le voci CSV vuote-ma-presenti, non come "niente da
  // segnalare". `.trim()` qui riduceva "   " a stringa vuota e sopprimeva il
  // warning proprio nel caso peggiore (#6018).
  if (!out.length && (Array.isArray(prefer) ? prefer.length : String(prefer).length)) {
    if (!_preferredModelsWarned) {
      _preferredModelsWarned = true;
      console.warn(`⚠️  prefer=${JSON.stringify(prefer)} non ha voci utilizzabili — ignorato.`);
    }
  }
  return out;
}

/**
 * La preferenza in vigore per QUESTA chiamata: `opts.prefer` se c'e',
 * altrimenti l'opt-in esplicito via `AI_MODELS_PREFER`, altrimenti
 * `DEFAULT_MODELS_PREFER` — che e' vuoto, vedi sopra.
 *
 * ── LA LEVA DI ROLLBACK VA LETTA PER PRIMA, O NON E' UNA LEVA ──────────────
 *
 * `AI_MODELS_PREFER=""` (esplicitamente vuota, non «non impostata») spegne OGNI
 * preferenza, compresa quella per-chiamata. Stessa convenzione di
 * AI_COMPETING_TIERS / AI_LAST_RESORT_ORDER, e nessun warning: e' una scelta,
 * non un refuso.
 *
 * L'ordine conta, ed e' stato sbagliato per un giorno. Con il per-call letto
 * per primo la leva copriva solo il ramo env-only — che in produzione non
 * esiste: `create-article.mjs` passa SEMPRE `prefer: PREFERRED_GENERATION_MODELS`
 * su entrambe le chiamate che generano il corpo. Verificato eseguendo il
 * codice: con `AI_MODELS_PREFER=""` nell'ambiente,
 * `applyModelsPrefer(['a','b'], ['claude-cli/haiku'])` tornava
 * `['claude-cli/haiku','a','b']`. Cioe' l'unica leva documentata come «rollback
 * istantaneo» su un modello A PAGAMENTO non fermava il percorso che lo paga.
 *
 * Il costo dell'inversione e' nullo per gli altri chiamanti: `undefined` (il
 * caso normale) non tocca nulla, e un valore non vuoto continua a perdere
 * contro `opts.prefer` — la preferenza per-chiamata resta piu' specifica
 * dell'opt-in di processo. Solo la stringa vuota, che e' un atto deliberato,
 * vince su tutto.
 *
 * NON confondere con `CLAUDE_CLI_MAX_CALLS_PER_RUN`: quella e' un cap, e `0`
 * vale ILLIMITATO (vedi `_getClaudeCliMaxCallsPerRun`). Usarla come interruttore
 * ottiene l'opposto di spegnere.
 */
function _preferFor(optsPrefer) {
  const raw = process.env.AI_MODELS_PREFER;
  if (raw !== undefined && raw.trim() === '') return []; // leva di rollback esplicita
  const perCall = _normalizePrefer(optsPrefer);
  if (perCall.length) return perCall;
  if (raw === undefined) return DEFAULT_MODELS_PREFER;
  return _normalizePrefer(raw);
}

/**
 * Sposta gli id preferiti in TESTA a una catena GIA' ordinata per punteggio,
 * senza rimuovere nulla. Da applicare DOPO sortChainByScore().
 *
 * Un id assente dalla catena viene comunque anteposto — stessa scelta di
 * `opts.model` per un id sconosciuto: preferire un modello che questa catena
 * non elenca e' una preferenza, non un refuso da ignorare in silenzio. (Il
 * corpus lo scartava invece; la scelta del sito vince perche' e' l'unica che
 * garantisce che il preferito venga davvero tentato.)
 *
 * @param {string[]} chain
 * @param {string[]|string} [prefer] preferenza per-chiamata; se omessa vale
 *   l'opt-in via AI_MODELS_PREFER
 * @returns {string[]}
 */
export function applyModelsPrefer(chain, prefer) {
  const preferred = _preferFor(prefer);
  if (!preferred.length) return chain;
  const frontSet = new Set(preferred);
  return [...preferred, ...chain.filter((m) => !frontSet.has(m))];
}

/**
 * Make the owner-approved Codex lane the first live candidate after score and
 * per-call preferences have been applied. An unavailable broker or an open
 * in-run circuit leaves the previous provider order untouched. Forced
 * diagnostic chains remain authoritative.
 */
function _routeCodexPrimaryFirst(chain) {
  if (!isCodexCliPrimaryEnabled()) return chain;
  const primary = AI_MODELS.CODEX_CLI_PRIMARY;
  return [primary, ...chain.filter((model) => model !== primary)];
}

/** The reserve goes right after Codex, which `_routeCodexPrimaryFirst` keeps in front of it. */
let _warnedGeminiKeyMissing = false;
function _withGeminiReserve(chain) {
  if (!getGeminiApiKey()) {
    if (isGeminiFallbackOn() && !_warnedGeminiKeyMissing) {
      _warnedGeminiKeyMissing = true;
      console.warn('⚠️  [gemini] riserva accesa ma SERVER_GEMINI_API_KEY manca: senza Codex non ci sono modelli di riserva Gemini');
    }
    return chain;
  }
  const reserve = [AI_MODELS.GEMINI_31_FLASH_LITE_GA, AI_MODELS.GEMINI_35_FLASH_LITE, AI_MODELS.GEMMA_4_31B];
  return [...reserve, ...chain.filter((model) => !reserve.includes(model))];
}

/**
 * Il cap di token di INPUT dichiarato per un modello, o `undefined` se nessuna
 * delle tre fonti ne dichiara uno. Stesso `Math.min` che usa il pre-flight di
 * callLLM (era inline li' dentro): estratto perche' un chiamante deve poter
 * chiedere «questo modello ha un tetto?» PRIMA di costruire il prompt.
 *
 * `undefined` significa «nessun cap dichiarato», non «illimitato»: e' la
 * risposta che serve a create-article.mjs per NON accorciare la fonte quando a
 * servire la chiamata sara' claude-cli/haiku — l'unico membro del roster senza
 * cap di input dichiarato. Se il modello poi rifiuta davvero per dimensione, il
 * rimedio esiste gia' ed e' `err.retryRequestTokenBudget` al throw qui sotto.
 */
export function getDeclaredRequestTokenLimit(model) {
  const apiModelId = getApiModelId(model);
  const knownLimits = [
    MODEL_MAX_REQUEST_TOKENS[apiModelId],
    _learnedRequestTokenLimits.get(model),
    DEFAULT_REQUEST_TOKENS_BY_PROVIDER[getProvider(model)],
  ].filter((v) => typeof v === 'number' && v > 0);
  return knownLimits.length ? Math.min(...knownLimits) : undefined;
}

// ── Public state helpers ─────────────────────────────────────
/**
 * Mark a model as exhausted (daily limit reached).
 * It will be skipped for the remainder of this process
 * and persisted to Firestore so other workflows also skip it.
 */
// `reason` records WHY a model was exhausted so the GitHub multi-PAT exemption
// only resurrects quota/daily-limit exhaustion (account-specific → rotation to a
// fresh PAT can fix it), NOT timeout / content-failure / stale / non-retryable
// exhaustion (account-independent → rotation cannot help, and re-trying would
// neutralise those circuit-breakers). Default 'quota' covers the daily-limit and
// rate-limit paths; the non-quota breakers pass an explicit reason.
export function markModelExhausted(modelId, reason = 'quota', detail = '', { recordScore = true } = {}) {
  if (!modelId) return;
  _exhaustedModels.add(modelId);
  _exhaustReason.set(modelId, reason);
  if (detail) _exhaustDetail.set(modelId, detail);
  if (coerceRecordScore(recordScore)) {
    _dirtyModels.add(modelId);
    _schedulePersist();
  }
  console.warn(`🚫 Model ${modelId} marked as exhausted (${reason}) — will be skipped for rest of run`);
}

/**
 * Human-and-classifier readable cause for a model that is being skipped because
 * it is exhausted.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * The skip below used to push one fixed string for every exhausted model:
 *
 *   "skipped — exhausted (daily limit / consecutive 429s / timeout circuit-breaker)"
 *
 * A three-way disjunction, of which two branches are NOT transient. Every model
 * exhausted by a 401 (stale key), a 402 (depleted credits) or a 404 (retired
 * model) — all three classified `nonretryable` right where they are marked, with
 * a comment explaining they must not be labelled quota — reappeared in the
 * aggregate `Errors:` summary claiming a daily limit. `classifyExhaustionCause`
 * then matched it on `daily limit` and counted it TRANSIENT, and
 * `transientExhaustion` decides whether create-article.mjs defers (exit 0,
 * workflow green) or alerts.
 *
 * Measured on run 31823202761: of 104 tallied models, all 54 on the transient
 * side carried this one string, against 49 persistent — so the deferral, and the
 * green run that produced no article, turned on a message that named the wrong
 * cause. The reason was already recorded in `_exhaustReason`; only the message
 * threw it away.
 *
 * The returned phrases are chosen to carry vocabulary `classifyExhaustionCause`
 * already keys on, and the regexes there now name them explicitly rather than
 * matching them by accident.
 */
function _exhaustSkipCause(model) {
  const reason = _exhaustReason.get(model) || 'quota';
  const detail = _exhaustDetail.get(model);
  switch (reason) {
    case 'quota':        return 'daily limit / consecutive 429s';
    case 'timeout':      return 'timeout circuit-breaker';
    // NON "stale credentials": l'unico chiamante che passa 'stale' e'
    // `prunedStaleModels`, e li' significa che il LISTING LIVE del provider non
    // offre piu' quell'id — niente a che vedere con una chiave. Chiamarlo
    // "credenziali" sarebbe una causa inventata, cioe' esattamente il difetto
    // che questa funzione esiste per chiudere. Trovato in review su
    // valerielinc-ops#5903.
    case 'stale':        return 'model no longer offered by provider';
    case 'content':      return 'repeated unusable content';
    case 'breaker':      return `consecutive-failure circuit-breaker${detail ? ` (${detail})` : ''}`;
    case 'nonretryable': return `non-retryable provider error${detail ? ` (${detail})` : ''}`;
    default:             return reason;
  }
}

// Whether the chain runner should SKIP a model because it's exhausted.
// For GitHub models this is NOT just `_exhaustedModels.has(model)`: a persisted
// daily-limit was recorded against ONE GitHub account, but with multiple PATs a
// different account's fresh quota can still serve the model. So while any PAT is
// un-exhausted this run, GitHub models stay eligible — `_callGitHub` rotates to
// the fresh account. Without this, a model marked exhausted by account #1
// earlier today would be skipped on every later run, never reaching rotation.
function _shouldSkipExhausted(model) {
  if (!_exhaustedModels.has(model)) return false;
  // Only QUOTA/daily-limit exhaustion is account-specific and thus fixable by
  // rotating to a fresh PAT. Timeout / content-failure / stale / non-retryable
  // exhaustion would recur on every account, so those keep skipping (otherwise
  // the circuit-breaker is neutralised and full timeouts re-incur per attempt).
  if (getProvider(model) === PROVIDER.GITHUB && _exhaustReason.get(model) === 'quota') {
    const pats = getGhModelsPats();
    if (pats.length > 1 && pats.some((_, i) => !_ghExhaustedPats.has(i))) return false;
  }
  return true;
}

/** Check whether a model is still usable this run */
export function isModelAvailable(modelId) {
  if (_githubModelsRetired && getProvider(modelId) === PROVIDER.GITHUB) return false;
  if (_shouldSkipExhausted(modelId)) return false;
  // Check that we have the API key for the model's provider
  return !!getApiKeyForProvider(getProvider(modelId));
}

/**
 * Check whether ANY model in the default chain is available.
 * Use this instead of directly checking GEMINI_API_KEY || GH_MODELS_PAT,
 * so that every provider in DEFAULT_CHAIN (Codex, GitHub Models, Groq,
 * OpenRouter, NVIDIA NIM, Cohere, Cloudflare Workers AI, Z.AI — the retired
 * ones are in RETIRED_FREE_PROVIDERS) is considered.
 */
export function isAnyModelAvailable() {
  return DEFAULT_CHAIN.some(m => isModelAvailable(m))
    || isModelAvailable(AI_MODELS.CODEX_CLI_PRIMARY);
}

/**
 * Peek at the model callLLM() would try first right now, given current
 * availability/exhaustion/cooldown state and reliability ranking — WITHOUT making
 * an API call. Mirrors callLLM()'s non-forced-chain selection (model
 * start-point override + score sort + availability/exhaustion/cooldown
 * filtering); deliberately skips the diagnostic AI_MODELS_FORCE_CHAIN
 * override and the per-request token-limit checks, which don't matter for
 * "which model is currently preferred".
 *
 * Lets a caller build a model-aware persistent cache key WITHOUT spending a
 * call: a lookup keyed on the current preferred model naturally misses once a
 * higher-priority model comes back online, instead of silently reusing a
 * verdict produced by a lower-tier fallback model forever (#3080).
 *
 * @param {{model?: string, chain?: string[], prefer?: string[]|string}} [opts]
 *   `prefer` va passata dallo stesso chiamante che la passera' a callLLM: senza,
 *   la chiave di cache verrebbe costruita sul modello che la catena avrebbe
 *   scelto, non su quello che la preferenza le fa scegliere.
 * @returns {string|null} the model id that would serve the next call, or null
 *   if no configured model is currently available.
 */
export function getPreferredModel({ model: startModel, chain: chainOverride, prefer } = {}) {
  const usesDefaultChain = !chainOverride;
  let chain = chainOverride ? [...chainOverride] : [...DEFAULT_CHAIN];
  // A runner without the broker must see the same provider order that existed
  // before Codex became primary. Explicit custom chains retain their requested
  // entry so their normal preflight/fallback semantics remain observable.
  if (usesDefaultChain && !isCodexCliPrimaryEnabled()) {
    chain = chain.filter((m) => m !== AI_MODELS.CODEX_CLI_PRIMARY);
  }
  if (startModel) {
    const idx = chain.indexOf(startModel);
    if (idx > 0) chain = chain.slice(idx);
    else if (idx < 0) chain = [startModel, ...chain.filter((m) => m !== startModel)];
  }
  chain = sortChainByScore(chain);
  // Rispecchia esattamente l'ordine di callLLM: prima il sort, poi la
  // preferenza. Senza questa riga il peek risponderebbe con il modello che la
  // catena avrebbe scelto, non con quello che la preferenza le fa scegliere.
  chain = applyModelsPrefer(chain, prefer);
  // An explicit chain is a caller contract (diagnostic pins, evals and the
  // legacy Claude usage-limit -> Codex fallback). Only the default chain is
  // globally promoted; purpose-specific production chains put Codex first at
  // their declaration site.
  if (usesDefaultChain) chain = _routeCodexPrimaryFirst(_withGeminiReserve(chain));
  for (const m of chain) {
    if (_shouldSkipExhausted(m)) continue;
    if (isProviderCoolingDown(getProvider(m))) continue;
    if (!isModelAvailable(m)) continue;
    return m;
  }
  return null;
}

/** Return usage stats for this run (includes model scoreboard and store status) */
export function getStats() {
  return {
    ..._stats,
    exhaustedModels: [..._exhaustedModels],
    consecutive429s: Object.fromEntries(_consecutive429),  // FRO-325
    activeCooldowns: Object.fromEntries([..._providerCooldown].map(([p, t]) => [p, Math.max(0, Math.ceil((t - Date.now()) / 1000))])),
    scoreBoard: getScoreBoard(),
    runOutcomes: getRunOutcomes(),
    storeBackend: _firestoreDb ? 'firestore' : 'memory',
    dirtyModels: _dirtyModels.size,
  };
}

/**
 * Models this run actually called, with the outcome of each — busiest first.
 *
 * Deliberately NOT `getScoreBoard()`: that one is built from `_modelScores`,
 * which initScoreStore preloads from Firestore (270 entries on 2026-08-18), so
 * it describes the ledger and not the run. This describes the run, which is the
 * question "sta funzionando questo modello?" actually asks.
 */
export function getRunOutcomes() {
  return [..._runOutcomes.entries()]
    .map(([model, o]) => ({ model, successes: o.successes, failures: o.failures }))
    .sort((a, b) => (b.successes + b.failures) - (a.successes + a.failures)
      || b.successes - a.successes
      || a.model.localeCompare(b.model));
}

// Formats one last-resort tier's bucket for printRunSummary()'s compact
// line, e.g. "local 0 served/0 failed/3 skipped(no API key)". Omits the
// "skipped(...)" segment when nothing was skipped — keeps the common
// "reached and worked/failed normally" case from being cluttered. Appends a
// " [competing]" SUFFIX (not a prefix/mid-string insert) when the tier is
// currently promoted via AI_COMPETING_TIERS — a suffix keeps every existing
// `toMatch(/name N served\/M failed/)` test assertion (unanchored substring
// search) intact regardless of promotion state.
function _formatLastResortTier(name, t, isCompeting) {
  const parts = [`${t.served} served`, `${t.failed} failed`];
  if (t.skipped > 0) {
    const reasons = Object.entries(t.skipReasons)
      .sort((a, b) => b[1] - a[1])
      .map(([reason]) => reason)
      .join(', ');
    parts.push(`${t.skipped} skipped(${reasons})`);
  }
  return `${name} ${parts.join('/')}${isCompeting ? ' [competing]' : ''}`;
}

// Max models named on the `models:` line. A run touches a handful (the run
// 32134269129 touched 2); the cap exists so a pathological cascade can't emit a
// 270-entry line into logs that are already large.
const RUN_OUTCOME_LINE_MAX = 24;

/**
 * One compact, grep-able line naming the models this run actually called.
 *
 * Why it exists: until 2026-08-18 a model that succeeded at position 0 of the
 * chain logged NOTHING — `✅ Fallback to X succeeded` only prints when `i > 0` —
 * so "quale modello ha scritto l'articolo" was unanswerable from the run log,
 * and the ledger that should have answered it was wrong (see
 * _pendingCounterDeltas). This line answers it from the log alone.
 *
 * `ok`/`ko` and not ✓/✗ so the line survives `grep` in a terminal that mangles
 * the check marks; the `models:` prefix so it can be pulled out of a 5000-line
 * run with one pattern. The `ledger=` tail is the observer for the loss itself:
 * `pending>0` at summary time means mutations are still unwritten at the moment
 * the run is about to end.
 */
function _formatRunOutcomesLine(s) {
  const outcomes = s.runOutcomes || [];
  const tail = ` [ledger=${s.storeBackend} pending=${s.dirtyModels}]`;
  if (outcomes.length === 0) return `   models: none called this run${tail}`;
  const shown = outcomes.slice(0, RUN_OUTCOME_LINE_MAX)
    .map((o) => `${o.model} ${o.successes}ok/${o.failures}ko`)
    .join(' · ');
  const hidden = outcomes.length - Math.min(outcomes.length, RUN_OUTCOME_LINE_MAX);
  return `   models: ${shown}${hidden > 0 ? ` · +${hidden} more` : ''}${tail}`;
}

/**
 * FRO-325: Print a human-readable end-of-run summary to console.
 * Call this at the end of a crawler run for visibility into AI usage.
 */
export function printRunSummary() {
  const s = getStats();
  const lines = [
    `\n📊 AI Model Run Summary`,
    `   Calls: ${s.calls} | Successes: ${s.successes} | Retries: ${s.retries} | Fallbacks: ${s.fallbacks} | Cache hits: ${s.cacheHits}`,
    `   Exhausted: ${s.exhausted} models [${s.exhaustedModels.join(', ') || 'none'}]`,
    `   Provider cooldowns: ${s.providerCooldowns}`,
  ];
  if (Object.keys(s.consecutive429s).length > 0) {
    lines.push(`   429 streak: ${Object.entries(s.consecutive429s).map(([m, c]) => `${m}=${c}`).join(', ')}`);
  }
  const lr = s.lastResort;
  // Names from LAST_RESORT_TIER_PREFIXES, not a 4th hardcoded copy (AGENTS.md
  // #6). Display order fixed (not driven by AI_LAST_RESORT_ORDER) so the
  // summary line's shape stays grep-able/diffable across runs regardless of
  // which priority order was actually in effect. Line is still labeled
  // "last-resort:" even for tiers currently promoted via AI_COMPETING_TIERS —
  // this is the identity bucket (LAST_RESORT_TIER_PREFIXES), not the current
  // rank; the per-tier " [competing]" suffix (_formatLastResortTier) is what
  // stays truthful about rank across both configurations.
  const lrTiers = Object.keys(LAST_RESORT_TIER_PREFIXES);
  const competing = _getCompetingTiers();
  const lrReached = lrTiers.some((t) => lr[t].served + lr[t].failed + lr[t].skipped > 0);
  lines.push(lrReached
    ? `   last-resort: ${lrTiers.map((t) => _formatLastResortTier(t, lr[t], competing.includes(t))).join(' · ')}`
    : `   last-resort: ${lrTiers.join('/')} not reached this run`);
  lines.push(_formatRunOutcomesLine(s));
  if (s.errors.length > 0) {
    lines.push(`   Errors: ${s.errors.length}`);
  }
  console.log(lines.join('\n'));
}

/** Reset exhausted models and scores (useful for long-running processes or tests) */
export function resetState() {
  _codexBrokerGoneSocket = '';
  _codexPrimaryCircuitOpen = false;
  _codexPrimaryCircuitReason = '';
  _exhaustedModels.clear();
  _ghExhaustedPats.clear();
  _exhaustReason.clear();
  _prunedStale.clear();
  _exhaustedLogged.clear();
  _preflightSkipLogged.clear();
  _providerCooldown.clear();
  _modelScores.clear();
  _modelDetails.clear();
  _rankingCorrections.clear();
  _unvalidatedSuccesses.clear();
  _dirtyModels.clear();
  _pendingCounterDeltas.clear();
  _runOutcomes.clear();
  _consecutive429.clear();
  _consecutiveModelFailures.clear();
  _providerFailedModels.clear();
  _resolverFlapCounts.clear();
  _callLatency.clear();
  _clampedTimeouts.clear();
  _consecutiveContentFailures.clear();
  _learnedRequestTokenLimits.clear();
  _learnedSchemaIncompatible.clear();
  _mutationCount = 0;
  _scoreStoreReadOnly = false;
  _readOnlySkipLogged = false;
  if (_persistTimer) { clearTimeout(_persistTimer); _persistTimer = null; }
  _stats.calls = 0;
  _stats.successes = 0;
  _stats.retries = 0;
  _stats.fallbacks = 0;
  _stats.exhausted = 0;
  _stats.cacheHits = 0;
  _stats.errors = [];
  _stats.lastResort = _freshLastResortStats();
  _lastResortOrderWarned = false;
  _competingTiersWarned = false;
  _preferredModelsWarned = false;
  _claudeCliCallsThisRun = 0;
  _codexCliFallbackAttempted = false;
  _claudeCliMaxCallsWarned = false;
  _responseCache.clear();
  _claudeCliBinaryMissing = false;
  _claudeCliLaneEnabledForTests = false;
  _claudeCliConsecutiveTimeouts = 0;
  _claudeCliTimeoutStormDetected = false;
  _omniRouteConsecutiveFailures = 0;
  _omniRouteFailureStormDetected = false;
  _claudeCliInFlight = 0;
  _claudeCliWaiters.length = 0;
  _githubModelsCatalogPromises.clear();
  _githubModelsCatalogFaults.clear();
  _githubModelsRetired = false;
}

// Un guasto "di salute" e' un esito che dice qualcosa sul modello o sul provider,
// non sulla singola richiesta: timeout, 5xx, 4xx strutturali, rete. Restano fuori
// i tetti di dimensione (413 / context length / max_tokens: dipendono dal prompt),
// i 429 (hanno MAX_CONSECUTIVE_429 e il cooldown di provider) e i guasti di
// contenuto (recordModelContentFailure).
const REQUEST_SHAPED_FAILURE_RE = /HTTP 413|tokens_limit_reached|context.?length|maximum context|too many tokens|max.?tokens|input cap/i;

function _breakerCauseWord(msg) {
  const text = String(msg || '');
  if (/timeout|timed out|aborted/i.test(text)) return 'timeout';
  const status = text.match(/HTTP (\d{3})/)?.[1];
  if (status) return status.startsWith('4') ? `non-retryable HTTP ${status}` : `HTTP ${status}`;
  return 'error';
}

/**
 * Registra un guasto di salute e, se supera la soglia, esaurisce il modello e/o
 * mette in cooldown il provider per il resto del run. Esenti i provider ultima
 * spiaggia (local/OmniRoute/claude-cli), Codex (ha il suo circuito) e GitHub
 * Models (rotazione dei PAT). Ritorna cosa e' scattato.
 * @returns {{model: boolean, provider: string|null}}
 */
function _registerHealthFailure(model, provider, msg, { recordScore = true } = {}) {
  const none = { model: false, provider: null };
  if (process.env.AI_FAILURE_BREAKER_DISABLE === '1') return none;
  // Le chiamate diagnostiche (`recordScore:false`) non toccano lo stato condiviso del run:
  // non devono esaurire modelli ne' raffreddare provider prima delle chiamate normali.
  if (!coerceRecordScore(recordScore)) return none;
  if (!model || _isLastResortProvider(model)) return none;
  if (provider === PROVIDER.CODEX_CLI || provider === PROVIDER.CLAUDE_CLI || provider === PROVIDER.GITHUB) return none;
  if (REQUEST_SHAPED_FAILURE_RE.test(String(msg || ''))) return none;

  const cause = _breakerCauseWord(msg);
  const result = { model: false, provider: null };

  const count = (_consecutiveModelFailures.get(model) || 0) + 1;
  _consecutiveModelFailures.set(model, count);
  if (count >= MODEL_FAILURE_BREAKER_THRESHOLD && !_exhaustedModels.has(model)) {
    markModelExhausted(model, 'breaker', `${count} consecutive failures, last: ${cause}`, { recordScore });
    result.model = true;
  }

  const failed = _providerFailedModels.get(provider) || new Set();
  failed.add(model);
  _providerFailedModels.set(provider, failed);
  if (failed.size >= PROVIDER_FAILURE_BREAKER_MODELS && !isProviderCoolingDown(provider)) {
    result.provider = cooldownProvider(
      provider,
      `${failed.size} models failed consecutively, last: ${cause}`,
      `circuit-breaker (${failed.size} models failed consecutively, last: ${cause})`,
      COOLDOWN_SEVERITY.persistent,
    );
  }
  return result;
}

/** Remove a specific model from the exhausted set so it can be retried */
export function resetExhaustedModel(modelId) {
  _exhaustedModels.delete(modelId);
}

// ── Internal helpers ─────────────────────────────────────────

// Only connection-establishment errors that are authoritative about the host
// belong here. ECONNRESET/EPIPE and EAI_AGAIN remain retryable: the former can
// happen mid-stream and the latter literally means “try again”.
const HOST_UNREACHABLE_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EHOSTDOWN',
]);
const TRANSIENT_RESOLVER_CODES = new Set(['EAI_AGAIN']);

function _walkErrorChain(error, pick) {
  const seen = new Set();
  const walk = (value, depth) => {
    if (!value || typeof value !== 'object' || depth > 4 || seen.has(value)) return null;
    seen.add(value);
    const hit = pick(value);
    if (hit !== null && hit !== undefined) return hit;
    if (Array.isArray(value.errors)) {
      for (const nested of value.errors) {
        const found = walk(nested, depth + 1);
        if (found !== null && found !== undefined) return found;
      }
    }
    return walk(value.cause, depth + 1);
  };
  return walk(error, 0);
}

/** Return the syscall code proving that a provider host is unreachable. */
export function classifyHostUnreachable(error) {
  return _walkErrorChain(error, (value) => (
    typeof value.code === 'string' && HOST_UNREACHABLE_CODES.has(value.code)
      ? value.code
      : null
  ));
}

/** Return EAI_AGAIN without treating the resolver flap as a dead host. */
export function classifyTransientResolver(error) {
  return _walkErrorChain(error, (value) => (
    typeof value.code === 'string' && TRANSIENT_RESOLVER_CODES.has(value.code)
      ? value.code
      : null
  ));
}

function _endpointHost(url) {
  try {
    return _normalizeFlapHost(new URL(url).hostname);
  } catch {
    return '';
  }
}

function _normalizeFlapHost(host) {
  if (typeof host !== 'string') return '';
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function _isLoopbackHost(host) {
  const normalized = _normalizeFlapHost(host);
  if (!normalized) return false;
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true;
  if (normalized === '0.0.0.0' || normalized === '::') return true;
  if (/^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(normalized)) return true;
  if (normalized === '::1') return true;
  // IPv4-mapped loopback, including the hexadecimal spelling commonly
  // returned by undici for an IPv6 socket.
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    if (/^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(mapped)) return true;
    if (/^7f00:/.test(mapped)) return true;
  }
  return false;
}

/**
 * A disabled loopback fallback is expected to refuse connections on CI.
 * Remote overrides of the same last-resort provider are real endpoints and
 * must still trip the host breaker.
 */
function _isHostUnreachableExempt(model, error = null) {
  const provider = getProvider(model);
  const peerHost = _walkErrorChain(error, (value) => (
    typeof value.address === 'string' && value.address ? value.address : null
  ));
  // A local proxy or dispatcher can refuse the connection before the request
  // ever reaches the configured remote host. The peer is authoritative here,
  // not the destination URL.
  if (peerHost && _isLoopbackHost(peerHost)) return true;
  // CLI brokers have their own run-local circuit breakers. A broker socket
  // failure must not poison the shared model ledger for these lanes.
  if (provider === PROVIDER.CODEX_CLI || provider === PROVIDER.CLAUDE_CLI) return true;
  if (provider === PROVIDER.LOCAL) return _isLoopbackHost(_endpointHost(getLocalLlmUrl()));
  if (provider === PROVIDER.OMNIROUTE) return _isLoopbackHost(_endpointHost(getOmniRouteUrl()));
  return false;
}

function _configurableEndpointHost(provider) {
  if (provider === PROVIDER.LOCAL) return _endpointHost(getLocalLlmUrl());
  if (provider === PROVIDER.OMNIROUTE) return _endpointHost(getOmniRouteUrl());
  return '';
}

export function resolverFlapKey({ provider, endpointHost, model } = {}) {
  const resolvedProvider = provider || (model ? getProvider(model) : '');
  if (resolvedProvider === PROVIDER.LOCAL || resolvedProvider === PROVIDER.OMNIROUTE) {
    return _normalizeFlapHost(endpointHost)
      || _configurableEndpointHost(resolvedProvider)
      || resolvedProvider;
  }
  return resolvedProvider;
}

function _flapKeyFor(model, provider, error) {
  const endpointHost = _walkErrorChain(error, (value) => (
    typeof value.endpointHost === 'string' && value.endpointHost
      ? value.endpointHost
      : (typeof value.address === 'string' && value.address ? value.address : null)
  ));
  return resolverFlapKey({ provider, endpointHost, model });
}

function isRetryableError(status, bodyText = '') {
  if (status === 429 || status === 503) return true;
  if (status >= 500 && status < 600) return true;
  const b = String(bodyText).toLowerCase();
  return (
    b.includes('resource exhausted') ||
    b.includes('rate limit') ||
    b.includes('too many requests') ||
    b.includes('temporarily unavailable') ||
    b.includes('model is overloaded') ||
    b.includes('busy')
  );
}

function isDailyLimitError(status, bodyText = '') {
  if (status !== 429) return false;
  const b = String(bodyText).toLowerCase();
  return (
    b.includes('userbymodelbyday') ||       // GitHub Models
    b.includes('daily limit') ||            // Generic
    b.includes('daily quota') ||            // Generic
    b.includes('exceeded your current quota') || // Gemini/OpenAI-style quota exhaustion
    b.includes('check your plan and billing details') || // Gemini/OpenAI-style quota exhaustion
    b.includes('free-models-per-day') ||    // OpenRouter free-tier hard cap
    b.includes('free models per day') ||    // OpenRouter variants
    b.includes('tokens_remaining_day')      // Groq daily
  );
}

/**
 * Single source of truth for "the whole free-model pool is TRANSIENTLY
 * unavailable" — every model in the fallback chain failed because of
 * daily-quota / rate-limit / cooldown / timeout exhaustion, NOT a persistent
 * fault and NOT a code/data bug.
 *
 * This is a *transient external capacity* condition: free-tier daily limits
 * reset at 00:00 UTC, so the next scheduled run normally succeeds. Callers use
 * it to defer gracefully (skip this run, retry later) instead of crashing and
 * raising a false-positive "Workflow Failure" Bug issue.
 *
 * IMPORTANT: `callLLM` throws `code = ALL_MODELS_EXHAUSTED` regardless of WHY
 * the chain emptied — a persistent outage (all keys revoked 401, credits gone
 * 402, models removed 404, prompt chronically too large 413, no API keys) also
 * empties it. Deferring on the bare code would silence those real outages
 * forever. So for a structured callLLM error we trust its dominant-cause flag
 * (`transientExhaustion`); only a transient-dominant run defers. Non-callLLM
 * errors (single provider call re-thrown without the code) fall back to the
 * unambiguous quota/rate-limit message substrings.
 */
export function isQuotaExhaustedError(err) {
  if (!err) return false;
  if (err.code === 'ALL_MODELS_EXHAUSTED') return err.transientExhaustion === true;
  const msg = String(err.message || err || '').toLowerCase();
  return (
    msg.includes('daily request limit') ||
    msg.includes('daily limit') ||
    msg.includes('daily quota') ||
    msg.includes('exceeded your current quota') ||
    msg.includes('plan and billing details') ||
    msg.includes('free-models-per-day') ||
    msg.includes('free models per day')
  );
}

/**
 * Detect permanent client errors that should NOT be retried.
 * - unknown_model: model doesn't exist on the provider (mark exhausted)
 * - context length / too many tokens: prompt too large for this model
 * Returns { nonRetryable: boolean, markExhausted: boolean }
 */
export function classifyNonRetryableError(status, bodyText = '', providerName = '') {
  const b = String(bodyText).toLowerCase();
  const isGitHubModels = _normalizeProviderKey(providerName) === _normalizeProviderKey(PROVIDER.GITHUB);

  if (isGitHubModels && (status === GH_MODELS_BROWNOUT_STATUS || b.includes('github_models_retirement_brownout'))) {
    return {
      nonRetryable: true,
      markExhausted: true,
      reason: 'github_models_retirement_brownout',
    };
  }

  // HTTP 413 — payload too large / token limit reached
  // GitHub Models returns 413 with tokens_limit_reached when the request
  // body exceeds the model's input token limit. Retrying the identical
  // prompt will always fail, so skip this model for this request.
  if (status === 413 || b.includes('tokens_limit_reached')) {
    return { nonRetryable: true, markExhausted: false };
  }

  // HTTP 401 — stale / invalid credentials for this provider. Retrying the same
  // key against the same endpoint will always 401. Mark the model exhausted for
  // this run so the chain falls through cleanly (e.g. codestral.mistral.ai with
  // a stale Codestral key, HuggingFace with a deprovisioned key, etc.).
  if (status === 401) {
    return { nonRetryable: true, markExhausted: true };
  }

  // HTTP 402 — depleted monthly credits / payment required. The model will not
  // recover until the billing window resets, so mark exhausted for this run.
  // Examples: HuggingFace hf/google/gemma-3-27b-it monthly credit depletion;
  // SambaNova PAYMENT_METHOD_REQUIRED.
  if (status === 402) {
    return { nonRetryable: true, markExhausted: true };
  }

  // HTTP 404 — model not found (Cerebras, Groq, OpenRouter return 404 for invalid model IDs)
  //
  // UNCONDITIONAL, exactly like the 402 above, and for a measured reason: a 404
  // body is EMPTY. Run 32169621635 (2026-08-18, issue nanako#449): 163 out of
  // 163 HTTP 404 responses carried a zero-length body — the log line is
  // literally `[Ministral-3B] HTTP 404: ` and stops there. No textual matcher
  // can cover this class, because there is no text to match. While this branch
  // gated on the body (`model_not_found`, `not_found_error`, `does not exist`,
  // plus `no longer available` / `no longer supported`, which are GOOGLE's
  // wording for a retired model) every one of those 163 fell through to
  // markExhausted:false, the model stayed eligible, and it was re-called on
  // every cascade pass — up to 32 times for a single model in one run. The 402
  // class in the SAME run, same cascade, same attempts, capped at 2 calls per
  // model. That asymmetry was never about the provider: it was this branch.
  //
  // This is the THIRD recurrence, and the first on a different provider:
  //   1. 2026-05-27, run 26534353239 — the roster comment on GEMINI_31_FLASH_LITE:
  //      "The deprecated preview kept winning the fallback selector because 404
  //      didn't mark it exhausted, causing the entire blog-generator workflow to
  //      fail with 50+ retries against the dead endpoint." Fixed by deleting the
  //      one model and leaving the matcher alone.
  //   2. 2026-08-14, run 31823202761 — three retired Gemini models, 48 futile
  //      404s. Fixed by widening the matcher to Google's wording.
  //   3. 2026-08-18, run 32169621635 — 163 futile 404s over 12 GitHub Models
  //      endpoints, empty body in all 163.
  // "Deleting the models is the symptom; this line is the cause" said the
  // previous version of this comment, and it was right — the symptom was treated
  // twice while the line stayed. There is no longer a condition to miss.
  //
  // ── WHAT THE THIRD ONE ACTUALLY IS, AND WHAT THIS LINE DOES NOT FIX ────────
  //
  // Case 3 is NOT a retired model, and saying so would send the next reader
  // hunting the roster again. Measured 2026-08-18, unauthenticated POST:
  //
  //   GH_MODELS_BASE (models.inference.ai.azure.com/chat/completions)
  //     → 404, size=0, identical with and without an Authorization header
  //   models.github.ai/inference/chat/completions (the successor host)
  //     → 410 {"error":{"code":"github_models_retirement_brownout", …}}
  //
  // A live endpoint answers 401 to a missing token, not 404 with an empty body.
  // And GitHub Models DOES have wording for a model it retires — a 400 whose
  // body carries `unknown_model`, recorded in the roster comments above
  // (Meta-Llama-3.1-405B-Instruct, Cohere-command-r, Llama-3.2-90B). So the
  // thing without wording is the ROUTE, not the model: every GitHub-hosted id
  // in the chain 404s, all run long, because the host is gone.
  //
  // The endpoint and catalog now use the documented successor constants above.
  // The successor still reports the retirement brownout while that service
  // state is active; the provider-specific branch at the top handles that
  // response explicitly instead of treating it as a generic model failure.
  //
  // The risk is the one already accepted for 402, and it is bounded: `exhausted`
  // holds for the CURRENT RUN only — it is never persisted, because
  // _persistScoresToFirestore writes `exhaustedUntil` only when _exhaustReason
  // is 'quota'. An endpoint that comes back to life is therefore picked up again
  // on the next run (~17 minutes at the measured cadence); this particular one
  // will not come back, but that is the property that keeps the rule cheap.
  // Silencing is NOT removal: the matcher never takes a model out of the roster,
  // the score ledger or the tally (nanako#380). Removal is a separate, manual
  // step once the smoke-test confirms the retirement (see GEMINI_2_FLASH); the
  // nanako#362 blocker — tests/local-llm-fallback.test.ts reading the production
  // ScoreStore — is gone since that suite installs an in-memory store. One
  // side effect worth knowing: recordModelFailure applies SCORE_NON_RETRYABLE
  // once per failed CALL, so a dead endpoint now sinks in the ledger 16x slower
  // than it did while it was being re-called 32 times a run.
  if (status === 404) {
    return { nonRetryable: true, markExhausted: true };
  }

  // HTTP 410 — provider Gone / modello arrivato a fine vita. Nella run
  // 35095698299 NVIDIA ha restituito {"type":"about:blank","title":"Gone","status":410,"detail":"The model 'meta/llama-3.1-8b-instruct' has reached its end of life on 2026-08-26T09:00:00Z..."}.
  // Un gateway puo' pero' usare 410 per un corpo transitorio: in quel caso
  // deve cadere al controllo retryable successivo.
  if (status === 410 && !isRetryableError(status, bodyText)) {
    return { nonRetryable: true, markExhausted: true };
  }

  // HTTP 403 — OpenRouter ha restituito nella run 35095698299
  // {"error":{"message":"thinkingmachines/inkling-small:free is only available on agentic harnesses. Try plugging it into a coding agent or productivity app..."}}.
  // Un 403 puo' essere transitorio (challenge Cloudflare, blocco regionale), e
  // GitHub Models deve cadere attraverso per consentire la rotazione delle PAT.
  // exhausted vale solo per la run corrente: non viene mai persistito, perche'
  // _persistScoresToFirestore scrive exhaustedUntil solo quando _exhaustReason
  // e' 'quota'. Un endpoint che torna vivo viene ripreso nella run successiva.
  if (status === 403 && !isGitHubModels && !isRetryableError(status, bodyText)) {
    return { nonRetryable: true, markExhausted: true };
  }

  if (status !== 400) return { nonRetryable: false, markExhausted: false };

  // Model doesn't exist — mark exhausted for entire run
  // Cloudflare returns 400 with "No such model", others use "unknown_model" / "does not exist"
  if (
    b.includes('unknown_model') || b.includes('unknown model') ||
    b.includes('no such model') || b.includes('does not exist')
  ) {
    return { nonRetryable: true, markExhausted: true };
  }
  // Model temporarily unavailable — skip but don't exhaust (it may come back)
  if (b.includes('unavailable_model') || b.includes('unavailable model')) {
    return { nonRetryable: true, markExhausted: false };
  }
  // Model structurally incompatible with chat-completion turn format (e.g. a
  // moderation/classifier model that slipped past NON_CHAT_MODEL_RE under a
  // name discovery didn't recognize). This is a fixed property of the model,
  // not a per-request fluke — retrying the identical prompt always fails the
  // same way, so mark exhausted immediately rather than re-trying it on every
  // cascade pass for the rest of the run. See run 28611052353.
  if (b.includes('conversation roles must alternate')) {
    return { nonRetryable: true, markExhausted: true };
  }
  // La funzione ospitata del modello e' ferma lato provider (NVIDIA NIM:
  // «Function id '...': DEGRADED function cannot be invoked»): vale per ogni
  // richiesta finche' il provider non la ripristina, quindi si salta per il run.
  // Misurato 2026-12-15: 3.343 HTTP 400 di questo tipo, tutti ritentati.
  if (b.includes('degraded function cannot be invoked')) {
    return { nonRetryable: true, markExhausted: true, reason: 'provider_function_degraded' };
  }
  // Modello che restituisce solo tool call (OpenRouter scaledown/toolcall): non
  // produce testo, rifiuta response_format per costruzione. Non e' una
  // stranezza della singola richiesta (1.678 HTTP 400 nella stessa misura).
  if (b.includes('only returns tool calls')) {
    return { nonRetryable: true, markExhausted: true, reason: 'tool_call_only_model' };
  }
  // Provider-side deprecation/removal — retrying the same model is always useless
  if (
    b.includes('decommissioned') ||
    b.includes('no longer supported') ||
    b.includes('deprecated') ||
    b.includes('model_not_found')
  ) {
    return { nonRetryable: true, markExhausted: true };
  }
  // Prompt too large — skip model for this request but don't exhaust globally
  if (
    b.includes('maximum context length') ||
    b.includes('context_length_exceeded') ||
    b.includes('too many tokens') ||
    b.includes('max tokens must be less than') ||
    b.includes('max_tokens` must be less than') ||
    b.includes('max_tokens must be less than') ||
    b.includes('must be less than or equal to `8192`')
  ) {
    return { nonRetryable: true, markExhausted: false };
  }
  // Unsupported parameter (e.g. max_tokens on newer OpenAI models, or Groq
  // models that don't support response_format=json_schema, or Gemini models
  // rejecting an unknown response_schema field). The model is reachable but
  // refuses *this* request shape — skip without exhausting so it can still be
  // used by other callers without jsonSchema. The schema-mode allowlist in
  // shouldUseSchemaMode() prevents most of these at send-time.
  //
  // 'unsupported parameter' alone (bare, no response_format/schema mention) is
  // the unrelated max_tokens-vs-max_completion_tokens rejection (see
  // MAX_COMPLETION_TOKENS_MODELS) — do NOT tag it schema_unsupported, or
  // _learnSchemaIncompatible would permanently stop offering schema mode to a
  // model whose only real problem is the token-param name.
  const isSchemaFormatRejection =
    b.includes('does not support response format') ||
    (b.includes('response_format') && b.includes('not support')) ||
    b.includes("unknown name 'type' at 'generation_config.response_schema") ||
    b.includes('response_schema.properties');
  if (b.includes('unsupported parameter') || isSchemaFormatRejection) {
    return {
      nonRetryable: true,
      markExhausted: false,
      ...(isSchemaFormatRejection ? { reason: 'schema_unsupported' } : {}),
    };
  }
  return { nonRetryable: false, markExhausted: false };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Strip <think>...</think> reasoning tags from model output.
 * Reasoning models (DeepSeek-R1, Qwen3) wrap their chain-of-thought
 * in these tags. We only want the final answer.
 */
function stripThinkTags(text) {
  if (!text) return text;
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '').trim();
}

/** Set of model IDs known to include <think> tags in their output */
const REASONING_MODELS = new Set([
  'DeepSeek-R1',
  'DeepSeek-R1-0528',
  'deepseek-reasoner',
  'deepseek/deepseek-r1-zero',  // OpenRouter DeepSeek R1 Zero (API model ID after prefix strip)
  'o4-mini',
  'o3-mini',
  'qwen/qwen3-32b',     // Groq Qwen3 uses <think> tags
]);

/**
 * Models that use `max_completion_tokens` instead of `max_tokens`.
 * Newer OpenAI models (o-series, gpt-5) reject `max_tokens` with HTTP 400:
 * "Unsupported parameter: 'max_tokens' is not supported with this model."
 */
const MAX_COMPLETION_TOKENS_MODELS = new Set([
  'gpt-5-nano',
  'gpt-5-mini',
  'gpt-5',
  'gpt-5-chat',
  'o4-mini',
  'o3-mini',
  'o1',
  'o1-mini',
  'o3',
  'Grok-3',
  'Grok-3-Mini',
  'MAI-DS-R1',
  'Phi-4-mini-reasoning',
  'Phi-4-reasoning',
]);

/**
 * Per-model REQUEST (input + output) token caps for HTTP 413 / "request body
 * too large" pre-check. When the estimated prompt size approaches one of these
 * limits, callLLM skips the model BEFORE making the HTTP call — otherwise the
 * call would 413 and the fallback chain would burn retries on the same payload.
 *
 * Verified 2026-05-14 from run 25874585556 failures:
 *   - GitHub Models o-series + gpt-5-* family enforce 4000-token request bodies
 *   - DeepSeek R1/V3 and gpt-4o-mini also cap at 4000 on GitHub Models
 *   - Phi-4 / Cohere-command-a / Cohere-command-r-plus-08-2024 /
 *     Llama-3.2-90B-Vision-Instruct / cerebras/llama3.1-8b cap at 8000
 *
 * Heuristic: estimated_tokens = chars / 3.5 + safety_margin (500).
 * If the estimate exceeds MODEL_MAX_REQUEST_TOKENS[apiModelId], skip the model.
 *
 * Conservative caps: a few of these limits are higher in practice but the
 * tightest observed 413 boundary wins. False-positive cost is one skipped
 * model; false-negative cost is a 413 + a wasted retry slot.
 */
const MODEL_MAX_REQUEST_TOKENS = {
  // GitHub Models — o-series + gpt-5-* family + 4o-mini (4000)
  'o1':                4000,
  'o1-mini':           4000,
  'o3-mini':           4000,
  'o4-mini':           4000,
  'gpt-5-nano':        4000,
  'gpt-5-mini':        4000,
  'gpt-5-chat':        4000,
  'gpt-4o-mini':       4000,
  'DeepSeek-R1':       4000,
  'DeepSeek-R1-0528':  4000,
  'DeepSeek-V3-0324':  4000,
  // 8000-token bracket
  'Phi-4':                              8000,
  'Cohere-command-a':                   8000,
  'Cohere-command-r-plus-08-2024':      8000,
  'Llama-3.2-90B-Vision-Instruct':      8000,
  // cerebras/* models — apiModelId is stripped of the provider prefix
  'llama3.1-8b':                        8000,
  // NVIDIA small-context models overrun by this codebase's ~8000-token
  // completion budget (run 28732970228, 2026-07-05): both threw HTTP 400
  // "maximum context length is N tokens" against a ~9000-token generation
  // prompt. llama-3.1-nemotron-nano-vl-8b-v1 (context 16384) still has room
  // for a smaller prompt; nemotron-mini-4b-instruct (context 4096) cannot
  // fit any of this codebase's generation prompts regardless of trimming.
  'nvidia/llama-3.1-nemotron-nano-vl-8b-v1': 8000,
  'nvidia/nemotron-mini-4b-instruct':        3000,
};

/**
 * Per-PROVIDER default request-token cap, consulted only when a model has no
 * entry in MODEL_MAX_REQUEST_TOKENS above. MODEL_MAX_REQUEST_TOKENS is a
 * whack-a-mole list grown one incident at a time (each entry added only
 * after that specific model 413'd in production); dozens of models on the
 * same account-wide tier never get added and burn a full 413 round-trip
 * every time the prompt grows past the tier's real ceiling.
 *
 * GitHub Models specifically is verified account-wide, not per-model: runs
 * 28730759322 / 28729689806 (2026-07-05) show Phi-4-mini-reasoning,
 * Meta-Llama-3.1-405B-Instruct, Meta-Llama-3.1-8B-Instruct, Ministral-3B, and
 * Llama-4-Maverick-17B-128E-Instruct-FP8 — five otherwise-unrelated model
 * families — all fail with the byte-identical "Request body too large ...
 * Max size: 8000 tokens" at the same ~9600-token estimate. That is the free
 * tier's request cap, independent of any single model's advertised context
 * window. Applying it as a provider default (instead of waiting to hardcode
 * each new model one incident at a time) lets the pre-flight skip-guard
 * catch the whole family immediately and fall through to a provider that can
 * actually take the payload — most importantly the local fallback, which
 * would otherwise only be reached after burning the entire GitHub Models
 * roster on guaranteed 413s.
 */
const DEFAULT_REQUEST_TOKENS_BY_PROVIDER = {
  [PROVIDER.GITHUB]: MAX_PREFLIGHT_REQUEST_TOKENS,
  // Groq free tier enforces a tokens-per-minute (TPM) cap, not a per-model
  // context limit: run 28732970228 (2026-07-05) shows 4 unrelated Groq
  // models — openai/gpt-oss-120b, qwen/qwen3.6-27b, llama-3.1-8b-instant,
  // openai/gpt-oss-20b — all fail identically with HTTP 413 "Request too
  // large ... on tokens per minute (TPM)" at the same ~8300-token estimate.
  // Same account-wide-cap shape as GitHub Models above.
  [PROVIDER.GROQ]: MAX_PREFLIGHT_REQUEST_TOKENS,
  // NVIDIA. Added because NVIDIA is the one provider whose discovery filter
  // cannot do its job unaided: integrate.api.nvidia.com's /v1/models publishes
  // no context field, so the (present-only) floor in DISCOVERY_PROVIDERS' NVIDIA
  // `pick` sees nothing to filter on and every allowlisted id enters the chain
  // unvalidated. Without an entry here those ids also carry no pre-flight cap,
  // which is the whole "not validated, not accepting" class: they pass the
  // skip-guard and collect the 413 at runtime.
  //
  // 8000 is the evidenced NVIDIA figure, not a guess carried over from the two
  // providers above: MODEL_MAX_REQUEST_TOKENS already pins
  // nvidia/llama-3.1-nemotron-nano-vl-8b-v1 at exactly 8000 after run
  // 28732970228, where NVIDIA models answered HTTP 400 "maximum context length
  // is N tokens" to a ~9000-token generation prompt. The pre-flight takes
  // Math.min across all three sources, so tighter per-model entries (e.g.
  // nvidia/nemotron-mini-4b-instruct at 3000) still win over this default.
  [PROVIDER.NVIDIA]: MAX_PREFLIGHT_REQUEST_TOKENS,
  // Cerebras and Cohere are the same "not validated, not accepting" shape as
  // NVIDIA above: their `pick()` filters in DISCOVERY_PROVIDERS have no
  // context-length check at all (Cerebras' /v1/models entries carry no
  // context field to filter on; Cohere's native listing does expose
  // `context_length`, but `pick` only checks the `chat` endpoint flag, not
  // size), so a discovered id enters DEFAULT_CHAIN with no pre-flight cap and
  // takes its first 413 at runtime instead of being skip-guarded. #5565 closed
  // this hole for NVIDIA with a present-only discovery guard PLUS this
  // provider-wide default; Cerebras/Cohere never got the second half.
  [PROVIDER.CEREBRAS]: MAX_PREFLIGHT_REQUEST_TOKENS,
  [PROVIDER.COHERE]: MAX_PREFLIGHT_REQUEST_TOKENS,
};

/**
 * Runtime-learned per-model request-token ceilings, parsed directly out of a
 * 413/400 error body the first time a model hits one (see
 * _learnRequestTokenLimit below), instead of waiting for a human to notice
 * the pattern in logs and hardcode it into MODEL_MAX_REQUEST_TOKENS /
 * DEFAULT_REQUEST_TOKENS_BY_PROVIDER above. Both of those maps are
 * whack-a-mole: they only cover providers someone already got burned by.
 * This map makes the skip-guard self-correcting for every OTHER provider —
 * Cerebras, Mistral, HuggingFace, Cloudflare, Together, Fireworks,
 * OpenRouter, Gemini, whatever comes next — after its very first failure,
 * in-run immediately and cross-run via the same Firestore aggregate doc
 * already used for scores/exhaustion (see initScoreStore /
 * _persistScoresToFirestore). Keyed by the full chain model id (e.g.
 * 'groq/openai/gpt-oss-120b'), matching _modelScores' keyspace — not by the
 * bare apiModelId, so two providers serving the same bare model id under
 * different tiers don't clobber each other's learned limit.
 */
const _learnedRequestTokenLimits = new Map();

/**
 * Pull a concrete numeric token ceiling out of a 413/400 error body, when the
 * provider states one explicitly. Two known shapes so far:
 *   - Context-length caps (NVIDIA, OpenAI-style):
 *       "maximum context length is 16384 tokens. However, you requested
 *        17397 tokens (9397 in the messages, 8000 in the completion)."
 *     Converted to an input-only ceiling (context − completion) because
 *     estimateRequestTokens() below only estimates input, never completion.
 *   - Request-size / TPM caps (Groq, GitHub Models):
 *       "... Limit 6000, Used 0, Requested 8264 ..." (Groq TPM)
 *       "... Max size: 8000 tokens ..." (GitHub Models)
 *
 * Returns null when the body doesn't match a known shape — the model simply
 * isn't auto-learned this time; static maps / provider defaults still apply.
 */
function _parseRequestTokenLimit(bodyText = '') {
  const b = String(bodyText);

  const ctxMatch = b.match(/maximum context length is (\d+) tokens/i);
  if (ctxMatch) {
    const maxContext = Number(ctxMatch[1]);
    const completionMatch = b.match(/(\d+)\s*in the completion/i);
    const completionTokens = completionMatch ? Number(completionMatch[1]) : 0;
    const inputCeiling = maxContext - completionTokens;
    if (inputCeiling > 0) return inputCeiling;
  }

  const limitMatch = b.match(/\bLimit\s+(\d+)\b/i);
  if (limitMatch) return Number(limitMatch[1]);

  const maxSizeMatch = b.match(/Max size:\s*(\d+)\s*tokens?/i);
  if (maxSizeMatch) return Number(maxSizeMatch[1]);

  return null;
}

/**
 * Cache a freshly-parsed request-token ceiling for `modelForTracking` and
 * mark it dirty for the next Firestore flush (same debounce path as
 * recordModelSuccess/recordModelFailure/markModelExhausted), so future
 * processes start with the limit already known instead of re-discovering it
 * via a wasted 413/400. No-op when the body doesn't match a known shape or
 * the parsed value doesn't change anything already known.
 *
 * This is called for every nonRetryable classification, not just size-related
 * ones (401/402/404 bodies pass through the same call site) — the regexes
 * above are narrow enough that an unrelated error is unlikely to match, but a
 * false-positive match would otherwise persist forever and permanently
 * skip-guard the model out of every future run (the pre-flight guard means it
 * never gets a chance to hit a different, correct error and self-correct).
 * The floor below caps that blast radius: no real provider cap is low enough
 * to reject every prompt this codebase generates (~8-9k tokens), so a parsed
 * value this small is almost certainly a misparse, not a real limit.
 */
function _learnRequestTokenLimit(modelForTracking, bodyText) {
  const limit = _parseRequestTokenLimit(bodyText);
  if (!limit || limit < 500) return;
  if (_learnedRequestTokenLimits.get(modelForTracking) === limit) return;
  _learnedRequestTokenLimits.set(modelForTracking, limit);
  _dirtyModels.add(modelForTracking);
  _schedulePersist();
}

/**
 * Runtime-learned set of models that 400 on strict JSON-schema mode despite
 * being in PROVIDERS_WITH_STRICT_JSON_SCHEMA / the Gemini native path —
 * GitHub Models proxies several sub-model families (Ministral-3B,
 * Codestral-2501, the Phi-4 family) with inconsistent schema support, so a
 * per-provider allowlist alone forces schema mode onto them on every cascade
 * pass, forever, wasting a network round-trip each time
 * (classifyNonRetryableError's 'schema_unsupported' branch). Same
 * self-correcting pattern as _learnedRequestTokenLimits above, keyed the same
 * way (full chain model id, matching _modelScores' keyspace).
 */
const _learnedSchemaIncompatible = new Set();

/**
 * Remember that `modelForTracking` rejected strict JSON-schema mode, so
 * shouldUseSchemaMode() stops requesting it for this model going forward
 * (in-run immediately, cross-run via Firestore). No-op if already known.
 */
function _learnSchemaIncompatible(modelForTracking) {
  if (_learnedSchemaIncompatible.has(modelForTracking)) return;
  _learnedSchemaIncompatible.add(modelForTracking);
  _dirtyModels.add(modelForTracking);
  _schedulePersist();
}

/**
 * Estimate token count for a list of OpenAI-format messages. Uses a chars/3.5
 * ≈ tokens heuristic — accurate enough for "is this prompt going to blow past
 * 4000?" decisions. Adds a 500-token safety margin to account for the
 * response prefix, role markers, and tokenizer variance.
 *
 * Divisor verified 2026-07-05 against run 28732970228: NVIDIA's own tokenizer
 * reported 8771 tokens for a prompt whose chars/4 + 500 estimate came out to
 * only 7785 — a ~13% undercount that let the 8000-token skip-guard under-fire
 * and let a doomed HTTP call through. chars/3.5 + 500 on the same prompt
 * yields ~8826, within 1% of the real count and back over the cap.
 *
 * Tightening chars/4 → chars/3.5 raises EVERY model's estimate uniformly, so
 * issue #3618 item 1 asked whether this pushes some other DEFAULT_CHAIN
 * model — one that was correctly passing before — into a false-positive skip
 * at realistic prompt sizes. Audited by sweeping every model in DEFAULT_CHAIN
 * across chars 4000..35000 (this codebase's real article-generation "Call
 * 1/5" prompt, source text + instructions, is not a fixed 8-10k chars — the
 * same run 28732970228 prompt that motivated this change was itself ~29140
 * chars): old vs new divisor disagree ONLY inside a narrow per-cap window —
 * (12251, 14000] chars for the 4000-token caps, (26251, 30000] chars for the
 * 8000-token caps (the GitHub Models / Groq provider defaults that cover most
 * of the chain). No model has a *different, lower* real limit than these —
 * DEFAULT_REQUEST_TOKENS_BY_PROVIDER's own docstring notes the GitHub 8000
 * cap was verified ACCOUNT-WIDE across five unrelated model families hitting
 * byte-identical 413 text at the same estimate, i.e. token-counting for a
 * given prompt doesn't vary by which model on that provider receives it — so
 * a prompt landing in that window is genuinely at-or-over every model's real
 * cap on that provider, not a false positive for some but not others. Net:
 * no model is incorrectly newly-skipped; the tightened divisor only converts
 * previously-silent false negatives (doomed 413/400 calls) into pre-flight
 * skips, matching the fallback chain's own stated cost model (a wrong skip
 * costs one chain step; a wrong pass costs a guaranteed failed HTTP call).
 * See tests/scripts/ai-models-token-estimate-divisor.test.ts for the
 * regression lock on the divisor value and the boundary math above.
 *
 * `providerName`, when given, makes the jsonSchema term provider-accurate: the
 * serialized schema is only added for providers that actually RECEIVE it, as
 * decided by `_schemaBytesWillBeSent()` — which defers to shouldUseSchemaMode()
 * for the OpenAI-compat/Gemini send side, and answers claude_cli separately
 * (see that function's docstring for why it isn't folded in). Omit
 * `providerName` and the schema is counted unconditionally, which is the
 * conservative upper bound across the fleet and preserves the estimate every
 * existing provider-agnostic caller already relies on.
 *
 * Why it matters: this codebase's article schema serializes to ~1805 chars ≈
 * 516 tokens. Groq is deliberately NOT in PROVIDERS_WITH_STRICT_JSON_SCHEMA
 * (it 400s on `response_format: json_schema`), so _callGroq sends plain
 * `json_object` and those 516 tokens never leave the process — yet the
 * pre-flight skip-guard was charging Groq for them and skipping models whose
 * real payload fit under the cap, without ever attempting the call. That is a
 * false-positive skip: the estimate has to describe the body that will
 * actually be sent, not the richest body any provider might get. Passing
 * `modelForTracking` extends the same fidelity to the per-model
 * _learnedSchemaIncompatible set and to the AI_MODELS_SCHEMA_MODE=off
 * kill-switch, both of which also stop the schema from being sent.
 *
 * claude_cli is the mirror-image bug (2026-08-19): shouldUseSchemaMode()
 * correctly says false for it (not OpenAI-compat, not in
 * PROVIDERS_WITH_STRICT_JSON_SCHEMA), but _callClaudeCli sends the schema
 * anyway via `--json-schema` — so counting via shouldUseSchemaMode() alone
 * UNDER-counted every claude-cli/* request with a schema by ~1805 bytes ≈
 * 452 tokens, the same class of defect as the Groq one above with the sign
 * flipped. And the bytes that actually leave the process for claude_cli
 * aren't the raw schema: _callClaudeCli passes it through
 * relaxSchemaForClaudeCli() first (drops nullable props from `required`),
 * which changes the byte count, so this function mirrors that transform too
 * — counting the unrelaxed schema would still be the wrong number.
 *
 * Exported for tests / smoke probes.
 */
export function estimateRequestTokens(messages, opts = {}, providerName = undefined, modelForTracking = undefined) {
  const SAFETY_MARGIN = 500;
  let chars = 0;
  for (const m of messages || []) {
    const c = m?.content;
    if (typeof c === 'string') chars += c.length;
    else if (Array.isArray(c)) {
      for (const part of c) {
        if (typeof part === 'string') chars += part.length;
        else if (part?.text) chars += String(part.text).length;
      }
    }
  }
  // jsonSchema is serialized and sent in response_format (or, for claude_cli,
  // via --json-schema) → counts toward body, but ONLY for the providers that
  // receive it. With no providerName the caller is asking a provider-agnostic
  // question, so keep the upper bound.
  const schemaIsSent = providerName === undefined
    || _schemaBytesWillBeSent(providerName, true, modelForTracking);
  if (opts.jsonSchema?.schema && schemaIsSent) {
    // claude_cli never receives the raw schema — _callClaudeCli relaxes it
    // first (relaxSchemaForClaudeCli drops nullable props from `required`),
    // and that changes the byte count. Count the schema each provider
    // actually gets, not the one every provider might get.
    const isClaudeCli = providerName !== undefined
      && _normalizeProviderKey(providerName) === _normalizeProviderKey(PROVIDER.CLAUDE_CLI);
    const schemaForCount = isClaudeCli
      ? relaxSchemaForClaudeCli(opts.jsonSchema.schema)
      : opts.jsonSchema.schema;
    try { chars += JSON.stringify(schemaForCount).length; } catch { /* noop */ }
  }
  return Math.ceil(chars / 3.5) + SAFETY_MARGIN;
}

/** Models with lower max output token limits.
 *  Cohere API enforces "max tokens must be less than or equal to 8000"
 *  despite documentation saying 8192 — use 8000 to match actual enforcement. */
const MODEL_MAX_OUTPUT_TOKENS = {
  'Cohere-command-a': 8000,
  'Cohere-command-r-plus-08-2024': 8000,
  'Cohere-command-r-08-2024': 4096,
  // Cohere direct models (same limits)
  'command-a-03-2025': 8000,
  'command-r-plus-08-2024': 8000,
  'command-r-08-2024': 4096,
  'command-a-reasoning-08-2025': 8000,
  'command-a-translate-08-2025': 8000,
  'c4ai-aya-expanse-32b': 8000,
  'command-r7b-12-2024': 4096,
  // Groq Llama 4 family enforces max_tokens <= 8192.
  'meta-llama/llama-4-scout-17b-16e-instruct': 8192,
  // GitHub Models HTTP 400 (run 28732970228, 2026-07-05, 19x in 30-run sample):
  // "max_completion_tokens=8000 cannot be greater than max_model_len=
  // max_total_tokens=4096" — this codebase's default article-generation
  // maxTokens (8000) always overran Phi-4-mini-reasoning's real 4096 limit.
  'Phi-4-mini-reasoning': 4000,
};

// Node's built-in fetch is backed by a bundled undici copy. Keep the original
// reference so a local test/mock can still intercept requests, while the real
// local transport can pair the npm undici Agent with its matching fetch.
const NATIVE_GLOBAL_FETCH = globalThis.fetch;

// ── Low-level provider calls ─────────────────────────────────

/**
 * Generic OpenAI-compatible API caller with retry logic.
 * Used for GitHub Models, Groq, and DeepSeek (all share the same API format).
 *
 * @param {string} apiModel — Model ID to send to the API (without provider prefix)
 * @param {Array} messages — OpenAI-format messages
 * @param {object} opts — Merged options
 * @param {object} provider — { endpoint, apiKey, providerName, trackAs, extraHeaders }
 */
async function _callOpenAICompatible(apiModel, messages, opts, { endpoint, apiKey, providerName, trackAs, modelForLookup = apiModel, extraHeaders, extraBody, dispatcher, fetchImpl, _suppressExhaustionMark = false }) {
  if (!apiKey) throw new Error(`${providerName} API key not set`);
  const modelForTracking = trackAs || apiModel;
  const displayModel = providerName === 'GitHub' ? apiModel : `${providerName}/${apiModel}`;
  const modelPolicyId = modelForLookup || apiModel;

  // Cap maxTokens to model-specific limits (e.g. Cohere max 8192)
  const modelLimit = MODEL_MAX_OUTPUT_TOKENS[modelPolicyId];
  const effectiveMaxTokens = modelLimit ? Math.min(opts.maxTokens, modelLimit) : opts.maxTokens;

  // Newer OpenAI models (gpt-5-*, o4-mini, o3-mini) require
  // `max_completion_tokens` instead of `max_tokens`
  const useCompletionTokens = MAX_COMPLETION_TOKENS_MODELS.has(modelPolicyId);
  const tokenParam = useCompletionTokens
    ? { max_completion_tokens: effectiveMaxTokens }
    : { max_tokens: effectiveMaxTokens };

  // o-series and gpt-5 reasoning models don't support temperature
  const supportsTemperature = !useCompletionTokens;

  // Prefer strict JSON-Schema mode when the caller provided a schema AND this
  // provider supports it — this is what stops the model from silently dropping
  // required fields like `body2`/`body3`. Falls back to `json_object` mode for
  // providers that don't support strict schema (the per-call retry loop in
  // create-article.mjs continues to cover that case).
  //
  // AI_MODELS_SCHEMA_MODE=off disables schema-mode entirely (ops kill-switch);
  // AI_MODELS_SCHEMA_MODE=force opts in every OpenAI-compat provider (probe
  // mode only — most providers 400 on unsupported response_format types).
  let responseFormat;
  if (shouldUseSchemaMode(providerName, !!opts.jsonSchema, modelForTracking)) {
    responseFormat = {
      type: 'json_schema',
      json_schema: {
        name: opts.jsonSchema.name || 'response',
        strict: true,
        schema: opts.jsonSchema.schema,
      },
    };
  } else if (opts.jsonMode || opts.jsonSchema) {
    responseFormat = { type: 'json_object' };
  }

  const body = {
    model: apiModel,
    messages,
    ...(supportsTemperature ? { temperature: opts.temperature } : {}),
    ...tokenParam,
    ...(responseFormat ? { response_format: responseFormat } : {}),
    ...(extraBody || {}),
  };
  const requestFetch = fetchImpl || globalThis.fetch;

  for (let attempt = 1; attempt <= opts.maxRetriesPerModel; attempt++) {
    _stats.calls++;
    try {
      const res = await requestFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(extraHeaders || {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeout),
        // Local CPU inference buffers the whole completion before sending
        // headers; without a dispatcher raising undici's 300s headersTimeout,
        // a slow local model dies as `fetch failed` long before the AbortSignal.
        ...(dispatcher ? { dispatcher } : {}),
      });

      // OmniRoute's "auto" combo resolves to one specific underlying provider
      // per call and reports it back via response headers — otherwise
      // invisible from this side (its own DB records it, but CI has no
      // access to that). Surface it here so both local and CI logs show
      // which provider actually served (or failed) each "auto" call.
      if (providerName === 'OmniRoute') {
        const routedProvider = res.headers.get('x-omniroute-provider');
        const routedModel = res.headers.get('x-omniroute-model');
        if (routedProvider || routedModel) {
          console.log(
            `🔀 [ai-models] OmniRoute routed auto → provider=${routedProvider || '?'} model=${routedModel || '?'} ` +
            `status=${res.status} latency=${res.headers.get('x-omniroute-latency-ms') || '?'}ms cache=${res.headers.get('x-omniroute-cache-hit') || '?'}`
          );
        }
      }

      const raw = await res.text();

      if (!res.ok) {
        // Daily limit — mark exhausted immediately. When a caller still has
        // another credential to try (GitHub multi-PAT: _suppressExhaustionMark),
        // do NOT mark the model globally exhausted — it's only out on THIS
        // account; the error still propagates so the caller can rotate.
        // Same last-resort exemption as the 429/timeout/content-failure
        // circuit breakers elsewhere in this file — _callLocal/_callOmniRoute
        // route through here (trackAs: model), so an HTTP-shaped failure
        // (daily-limit-looking response, stale local/OmniRoute auth 401) must
        // never hard-ban a last-resort provider. See _isLastResortProvider.
        if (isDailyLimitError(res.status, raw)) {
          if (!_suppressExhaustionMark && !_isLastResortProvider(modelForTracking) && _shouldRecordScore(opts)) {
            markModelExhausted(modelForTracking, 'quota', '', { recordScore: opts.recordScore });
            _stats.exhausted++;
          }
          throw new Error(`[${displayModel}] Daily request limit reached`);
        }
        // Non-retryable client errors (unknown model, context too small)
        const nrc = classifyNonRetryableError(res.status, raw, providerName);
        if (nrc.nonRetryable) {
          // Learn the real size cap from `raw` while it's still untruncated —
          // the Error message below slices it to 300 chars (and callers slice
          // further to 200 for logging), which is why this can't be recovered
          // after the fact from logs. Gated like markModelExhausted below —
          // diagnostic-only callers (see DEFAULT_OPTS.recordScore) must not
          // teach the shared cascade a runtime-learned cap either.
          if (opts.recordScore !== false) {
            _learnRequestTokenLimit(modelForTracking, raw);
            // Same reasoning: a 400 with this exact shape only happens when we
            // requested schema mode (responseFormat.type === 'json_schema') and
            // the model rejected it — remember it so future cascade passes stop
            // paying the round-trip for a request shape this model never accepts.
            if (nrc.reason === 'schema_unsupported' && responseFormat?.type === 'json_schema') {
              _learnSchemaIncompatible(modelForTracking);
            }
          }
          if (nrc.markExhausted && !_isLastResortProvider(modelForTracking) && _shouldRecordScore(opts)) {
            markModelExhausted(modelForTracking, 'nonretryable', `HTTP ${res.status}`, { recordScore: opts.recordScore });
            _stats.exhausted++;
          }
          const err = new Error(`[${displayModel}] HTTP ${res.status}: ${raw.slice(0, 300)}`);
          err.nonRetryable = true;
          throw err;
        }
        // Retryable error — wait and retry (use double backoff for 429 rate limits)
        if (isRetryableError(res.status, raw) && attempt < opts.maxRetriesPerModel) {
          const is429 = res.status === 429;
          // FAST PATH: daily quota exceeded → mark exhausted immediately, don't waste 2 min retrying.
          // These errors won't resolve until the quota resets (typically midnight).
          const isDailyQuota = is429 && /tokens?\s*per\s*day|daily.*limit|quota_exceeded|daily.*quota/i.test(raw);
          if (isDailyQuota) {
            console.log(`🚫 [${displayModel}] Daily quota exhausted — skipping retries`);
            throw Object.assign(new Error(`[${displayModel}] Daily quota: ${raw.slice(0, 150)}`), { exhausted: true });
          }
          _stats.retries++;
          // On 429: cool down the entire provider so sibling models are skipped.
          // Skip the cooldown when the caller can rotate credentials (GitHub
          // multi-PAT): a 429 on one account must not freeze every GitHub model
          // for the run when another account's quota is still available.
          if (is429 && !_suppressExhaustionMark) {
            const cooldownOutcome = cooldownProvider(getProvider(modelForTracking));
            if (cooldownOutcome === 'created') _stats.providerCooldowns++;
          }
          // Respect Retry-After header if present (seconds or HTTP-date)
          // Cap at 2 minutes — some providers (e.g. Cerebras) return Retry-After: 86399 (24h)
          // which would freeze the entire translation pipeline. Shared module
          // constant (MAX_RETRY_AFTER_MS) so the per-call hard cap below can
          // size itself off the same worst-case wait instead of duplicating it.
          const retryAfterMs = parseRetryAfter(res);
          const baseWaitMs = is429
            ? attempt * opts.backoffMs * 3   // Triple backoff for rate limits
            : attempt * opts.backoffMs;
          const waitMs = Math.max(baseWaitMs, retryAfterMs);
          console.warn(`⚠️  [${displayModel}] ${res.status} retry ${attempt}/${opts.maxRetriesPerModel} — wait ${waitMs}ms`);
          await sleep(waitMs);
          continue;
        }
        throw new Error(`[${displayModel}] HTTP ${res.status}: ${raw.slice(0, 300)}`);
      }

      // Parse response. An HTTP-200 body that cannot be decoded is a content
      // failure, not a transport success: let callLLM feed it to the content
      // breaker instead of allowing a free retry loop to revive a zombie model.
      let data;
      try {
        data = JSON.parse(raw);
      } catch (error) {
        error.contentFailure = true;
        throw error;
      }
      let text = data?.choices?.[0]?.message?.content || '';
      // Guard: some providers (e.g. Cloudflare) return non-string content (array, object).
      // Surface as a proper error so the retry/exhaustion path handles it instead of crashing
      // with "text.replace is not a function" inside stripThinkTags (observed: CF_LLAMA_4_SCOUT,
      // CF_QWEN_25_CODER_32B — latent for remaining CF models until this guard lands).
      if (text && typeof text !== 'string') {
        const error = new Error(`[${displayModel}] non-string content: ${typeof text}`);
        error.contentFailure = true;
        throw error;
      }
      // Strip <think> reasoning tags — apply universally (safe: no valid
      // translation output contains <think> XML; catches models not yet in
      // REASONING_MODELS set that still emit chain-of-thought tags)
      if (text) text = stripThinkTags(text);
      if (!text) {
        if (attempt < opts.maxRetriesPerModel) {
          _stats.retries++;
          console.warn(`⚠️  [${displayModel}] Empty response, retry ${attempt}/${opts.maxRetriesPerModel}`);
          await sleep(attempt * 1200);
          continue;
        }
        const error = new Error(`[${displayModel}] Empty response after ${opts.maxRetriesPerModel} attempts`);
        error.contentFailure = true;
        throw error;
      }

      _stats.successes++;
      return text;
    } catch (e) {
      // Re-throw daily limit errors (already marked)
      if (e.message?.includes('Daily request limit')) throw e;
      // Re-throw non-retryable errors immediately (unknown model, context limit)
      if (e.nonRetryable) throw e;
      // HTTP 200 with malformed/empty/non-string content is deterministic for
      // this model. Retrying inside the same call only recreates the zombie
      // loop; callLLM() records the content failure and its breaker decides
      // when to exclude the model for the rest of the run.
      if (e.contentFailure) throw e;
      // Re-throw on last attempt
      if (attempt >= opts.maxRetriesPerModel) throw e;
      // Timeout errors: never retry within this call. A hang against the full
      // opts.timeout budget (default 90s) means the model is dead/overloaded,
      // not transiently failing — retrying burns a second full timeout for
      // near-zero payoff (observed 0/19 timeout retries succeeding in run
      // 28611052353, which spent ~62min re-waiting on already-hung models).
      // The outer callLLM() cascade already marks the model exhausted after a
      // single failure and moves on, so bailing here just lets that happen sooner.
      const isTimeout = e.name === 'AbortError' || e.name === 'TimeoutError' || /timeout|aborted/i.test(e.message || '');
      if (isTimeout) {
        // A client-side abort fires before OmniRoute's response (and its
        // x-omniroute-provider/model headers) ever arrives, so which
        // underlying provider it was attempting is not observable from here.
        if (providerName === 'OmniRoute') {
          console.warn(`⏱️  [ai-models] OmniRoute auto call timed out before a response arrived (no x-omniroute-* headers to log) — check local ~/.omniroute/storage.sqlite call_logs table or the OmniRoute dashboard for which provider it was routing to.`);
        }
        throw e;
      }
      // A connection-establishment failure is deterministic for this call:
      // retrying with a larger backoff cannot make a refused or unresolved
      // host answer. Tag it for callLLM's provider breaker and spend one
      // connect instead of maxRetriesPerModel dead round-trips.
      const unreachableCode = classifyHostUnreachable(e);
      if (unreachableCode) {
        try { e.hostUnreachable = unreachableCode; } catch { /* frozen error */ }
        throw e;
      }
      // Otherwise retry
      _stats.retries++;
      const waitMs = attempt * opts.backoffMs;
      console.warn(`⚠️  [${displayModel}] Error retry ${attempt}/${opts.maxRetriesPerModel}: ${e.message?.slice(0, 150)}`);
      await sleep(waitMs);
    }
  }
  throw new Error(`[${displayModel}] Exhausted after ${opts.maxRetriesPerModel} attempts`);
}

// ── Provider-specific callers ────────────────────────────────

// Detect a per-account daily/quota/rate-limit failure — the only error class
// that warrants rotating to another GitHub PAT (a different account's separate
// free budget). Unknown-model / bad-request errors are account-independent and
// must NOT trigger rotation (they'd fail identically on every PAT).
function _isGhPatQuotaError(err) {
  if (!err) return false;
  if (err.githubModelsCatalogAccountFailure) return true;
  if (err.exhausted) return true;
  const msg = String(err.message || '');
  return /daily request limit|daily quota|rate limit|HTTP 429|too many requests/i.test(msg);
}

async function _callGitHub(model, messages, opts) {
  const pats = getGhModelsPats();
  if (pats.length === 0) throw new Error('GitHub API key not set');
  // Multi-PAT: try non-exhausted PATs first; if all are flagged exhausted this
  // run, fall back to trying them all again (a daily limit may have lifted).
  const fresh = pats.map((_, i) => i).filter((i) => !_ghExhaustedPats.has(i));
  const order = fresh.length ? fresh : pats.map((_, i) => i);
  let lastErr;
  for (let j = 0; j < order.length; j++) {
    const idx = order[j];
    const isLast = j === order.length - 1;
    let apiModel;
    try {
      const catalog = opts.githubModelsCatalog === undefined && !String(model).includes('/')
        ? await _getGitHubModelsCatalog(pats[idx], opts.timeout)
        : opts.githubModelsCatalog;
      apiModel = qualifyGitHubModelId(model, catalog);
    } catch (error) {
      lastErr = error;
      if (error?.githubModelsCatalogAccountFailure) _ghExhaustedPats.add(idx);
      if (!isLast && (error?.githubModelsCatalogFault || error?.githubModelsMappingFault)) {
        console.warn(`🔁 [GitHub] catalogo/mapping non disponibile per PAT #${idx + 1} — provo PAT #${order[j + 1] + 1}`);
        continue;
      }
      if (error?.markExhausted) {
        markModelExhausted(model, 'nonretryable', error.nonRetryableReason || '', { recordScore: opts.recordScore });
        _stats.exhausted++;
        error.exhausted = true;
      }
      throw error;
    }
    try {
      return await _callOpenAICompatible(apiModel, messages, opts, {
        endpoint: GH_MODELS_BASE,
        apiKey: pats[idx],
        // MUST stay the canonical 'GitHub' so provider-name-keyed logic
        // (shouldUseSchemaMode / strict-JSON-schema, getProvider, cooldown,
        // stats) behaves identically to single-PAT. The PAT index is tracked
        // separately (idx / _ghExhaustedPats), not encoded in the name.
        providerName: 'GitHub',
        trackAs: model,
        modelForLookup: model,
        // Until the LAST PAT, a daily-limit on this account must NOT mark the
        // model/provider globally exhausted — the model is still usable on the
        // next account's separate quota. The error still propagates so we rotate.
        _suppressExhaustionMark: !isLast,
      });
    } catch (err) {
      lastErr = err;
      if (!isLast && _isGhPatQuotaError(err)) {
        _ghExhaustedPats.add(idx);
        console.error(`🔁 [GitHub] PAT #${idx + 1} esaurito (quota account) — ruoto al PAT #${idx + 2}`);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Call a model on Groq Cloud (OpenAI-compatible, ultra-fast inference).
 * Free tier: 1000 req/day per model.
 */
function _callGroq(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: GROQ_API_BASE,
    apiKey: getGroqApiKey(),
    providerName: 'Groq',
    trackAs: model,  // Stats tracked under the prefixed name
  });
}

/**
 * Call a model on OpenRouter (OpenAI-compatible, free :free models).
 * Free tier: 50 req/day for :free models.
 */
function _callOpenRouter(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: OPENROUTER_API_BASE,
    apiKey: getOpenRouterApiKey(),
    providerName: 'OpenRouter',
    trackAs: model,
    extraHeaders: {
      'HTTP-Referer': 'https://frontaliereticino.ch',
      'X-Title': 'Frontaliere Ticino',
    },
  });
}

/**
 * Call a model on Cerebras Cloud (OpenAI-compatible, ultra-fast inference).
 * Free tier available for supported Llama models.
 */
function _callCerebras(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: CEREBRAS_API_BASE,
    apiKey: getCerebrasApiKey(),
    providerName: 'Cerebras',
    trackAs: model,
  });
}

/**
 * Call a model on Together AI (OpenAI-compatible, free tier).
 */
function _callTogether(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: TOGETHER_API_BASE,
    apiKey: getTogetherApiKey(),
    providerName: 'Together',
    trackAs: model,
  });
}

/**
 * Call a model on Fireworks AI (OpenAI-compatible, free tier).
 */
function _callFireworks(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: FIREWORKS_API_BASE,
    apiKey: getFireworksApiKey(),
    providerName: 'Fireworks',
    trackAs: model,
  });
}

/**
 * Call a model on NVIDIA NIM (OpenAI-compatible, free tier).
 */
function _callNvidia(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: NVIDIA_API_BASE,
    apiKey: getNvidiaApiKey(),
    providerName: 'NVIDIA',
    trackAs: model,
  });
}

/**
 * Call a model on HuggingFace Inference Router (OpenAI-compatible, free tier).
 */
function _callHuggingFace(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: HUGGINGFACE_API_BASE,
    apiKey: getHuggingFaceApiKey(),
    providerName: 'HuggingFace',
    trackAs: model,
  });
}

/**
 * Call a model on SambaNova Cloud (OpenAI-compatible, free tier, ultra-fast).
 */
function _callSambaNova(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: SAMBANOVA_API_BASE,
    apiKey: getSambaNovaApiKey(),
    providerName: 'SambaNova',
    trackAs: model,
  });
}

function _callCohere(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: COHERE_API_BASE,
    apiKey: getCohereApiKey(),
    providerName: 'Cohere',
    trackAs: model,
  });
}

/**
 * Call a model on Cloudflare Workers AI (OpenAI-compatible, free tier).
 * Free tier: 10,000 neurons/day (no credit card needed).
 * Endpoint is dynamic: requires CF_ACCOUNT_ID in the URL.
 */
function _callCloudflare(model, messages, opts) {
  // Defense-in-depth: cf/* should already be filtered out as unavailable, but
  // refuse to spend billable neurons if any path reaches here with CF off.
  if (!isCloudflareWorkersAiEnabled()) throw new Error('Cloudflare Workers AI disabled (CF_WORKERS_AI_ENABLED not set) — $0 policy');
  const apiModel = getApiModelId(model);
  const accountId = getCfAccountId();
  if (!accountId) throw new Error('CF_ACCOUNT_ID not set');
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`;
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint,
    apiKey: getCloudflareApiToken(),
    providerName: 'Cloudflare',
    trackAs: model,
  });
}

/**
 * Call a model on Mistral AI La Plateforme (OpenAI-compatible, free tier).
 * Free tier: 1B tokens/month, 1 req/sec (phone verification required).
 */
function _callMistral(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: MISTRAL_API_BASE,
    apiKey: getMistralApiKey(),
    providerName: 'Mistral',
    trackAs: model,
  });
}

/**
 * Call a model on Mistral Codestral endpoint (separate quota: 30 req/min, 2000 req/day).
 * Uses the same MISTRAL_API_KEY but a separate endpoint with its own rate limits.
 */
function _callCodestral(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: CODESTRAL_API_BASE,
    apiKey: getCodestralApiKey(),
    providerName: 'Codestral',
    trackAs: model,
  });
}

/**
 * Call a model on Chutes.ai (OpenAI-compatible, generous free tier — added 2026-05-18).
 * Free tier ~200 req/day shared. Requires CHUTES_API_KEY.
 */
function _callChutes(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: CHUTES_API_BASE,
    apiKey: getChutesApiKey(),
    providerName: 'Chutes',
    trackAs: model,
  });
}

/**
 * Call a model on Z.AI (Zhipu, OpenAI-compatible — added 2026-05-18).
 * GLM-4.6 free tier. Requires ZAI_API_KEY (or ZHIPU_API_KEY).
 */
function _callZai(model, messages, opts) {
  const apiModel = getApiModelId(model);
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: ZAI_API_BASE,
    apiKey: getZaiApiKey(),
    providerName: 'Z.AI',
    trackAs: model,
  });
}

/**
 * Call a local OpenAI-compatible server (llama.cpp `--server` or ollama).
 * Last-resort fallback used only when every remote provider is exhausted.
 * Uses a generous timeout floor because CPU inference is slow. The served model
 * name comes from LOCAL_LLM_MODEL (getApiModelId already resolves it).
 */
// Cached undici dispatcher for the local provider. Node's global fetch defaults
// `headersTimeout`/`bodyTimeout` to 300s; non-streaming CPU inference buffers the
// whole completion before sending response headers, so a slow local model (e.g.
// qwen2.5:7b on a CPU runner) trips that 300s limit and surfaces as
// `TypeError: fetch failed` — long before our AbortSignal.timeout fires. Raising
// both undici timeouts to the real local budget lets a full generation complete.
// Keyed by timeout and fetch implementation so a changed LOCAL_LLM_TIMEOUT_MS
// or a test/mock fetch rebuilds the transport. `null` memoizes "undici
// unavailable" → degrade to global fetch defaults (remote-only env).
let _localDispatcher; // undefined = not built; null = unavailable
let _localDispatcherTimeout = 0;
let _localFetchImpl;
let _localFetchSource;
async function _getLocalDispatcher(timeoutMs) {
  const currentFetch = globalThis.fetch;
  if (_localDispatcher !== undefined
    && _localDispatcherTimeout === timeoutMs
    && _localFetchSource === currentFetch) {
    return {
      dispatcher: _localDispatcher || undefined,
      fetchImpl: _localFetchImpl || undefined,
    };
  }
  try {
    const { Agent, fetch: undiciFetch } = await import('undici');
    _localDispatcher = new Agent({
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
      connectTimeout: 10_000,
    });
    // A mocked/replaced global fetch must remain observable to tests and
    // callers. With the native Node fetch, use npm undici's fetch instead:
    // an Agent from one undici copy is not compatible with another copy.
    _localFetchImpl = currentFetch === NATIVE_GLOBAL_FETCH ? undiciFetch : currentFetch;
  } catch {
    _localDispatcher = null; // undici not importable — global fetch defaults apply
    _localFetchImpl = undefined;
  }
  _localDispatcherTimeout = timeoutMs;
  _localFetchSource = currentFetch;
  return {
    dispatcher: _localDispatcher || undefined,
    fetchImpl: _localFetchImpl || undefined,
  };
}

function _coerceFiniteDeadlineMs(value) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    return undefined;
  }
  const normalized = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(normalized) ? normalized : undefined;
}

function _finiteDeadlineMs(opts) {
  return _coerceFiniteDeadlineMs(opts?.deadlineMs);
}

// Public callers may construct options from JSON or environment values. Keep a
// malformed deadline out of every downstream timeout consumer: arithmetic with
// a truthy non-number otherwise produces NaN and makes setTimeout fail open.
function _normalizeDeadlineOptions(opts = {}) {
  const deadlineMs = opts?.deadlineMs;
  const normalized = _coerceFiniteDeadlineMs(deadlineMs);
  if (normalized === deadlineMs) return opts;
  return { ...opts, deadlineMs: normalized };
}

async function _callLocal(model, messages, opts) {
  const apiModel = getApiModelId(model); // = getLocalLlmModelId()
  // Raise the timeout floor for slow CPU inference (caller's timeout may be ~60s).
  const baseTimeoutMs = Math.max(opts.timeout || 0, getLocalLlmTimeoutMs());
  // Cap to the caller's remaining wall-clock budget (opts.deadlineMs, e.g.
  // create-article.mjs's RUN_WALL_BUDGET_MS). Without this, a single
  // local/fallback call can outlive the overall run deadline by its whole
  // ~10min CPU-inference floor — the per-chain-walk deadline check (see
  // ai-models.mjs's "wall-clock deadline exceeded" branch) only gates
  // whether a NEW cascade walk starts, not how long an already-dispatched
  // local call is allowed to run. Observed run 28744325535: 5 body2-repair
  // retries each re-invoked local/fallback (~6-10min each) past the 30min
  // svizzera budget, leaving zero time for any later fallback attempt.
  // Floor at 15s so a near-expired deadline still gets one honest last try
  // instead of silently degrading to a 0ms request.
  //
  // Stessa forma quota-su-`remaining` di _callClaudeCli (2026-08-18, issue
  // #451 review): baseTimeoutMs sopra non deve MAI restare un tetto quando
  // l'allowance residua e' grande. clamp( max(baseTimeoutMs, min(remaining ×
  // SHARE, MAX)), 15s, remaining ).
  let timeout = baseTimeoutMs;
  const deadlineMs = _finiteDeadlineMs(opts);
  if (deadlineMs !== undefined) {
    const remaining = deadlineMs - Date.now();
    const quota = Math.min(Math.floor(remaining * LOCAL_LLM_ALLOWANCE_SHARE), LOCAL_LLM_MAX_TIMEOUT_MS);
    timeout = Math.max(15_000, Math.min(Math.max(baseTimeoutMs, quota), remaining));
  }
  const { dispatcher, fetchImpl } = await _getLocalDispatcher(timeout);
  return _callOpenAICompatible(apiModel, messages, { ...opts, timeout }, {
    endpoint: getLocalLlmUrl(),
    apiKey: getLocalLlmApiKey(),
    providerName: 'Local',
    trackAs: model,
    dispatcher,
    fetchImpl,
  });
}

/**
 * Call OmniRoute (self-hosted local AI gateway) using its own "auto" routing
 * sentinel — OmniRoute selects and falls back across its own registered
 * providers internally, so this is deliberately a single call with the
 * literal model id "auto" (getApiModelId strips the omniroute/ prefix down
 * to it), not a per-provider fan-out on our side. Opt-in via OMNIROUTE_ENABLED
 * (default OFF). No local-CPU-style timeout floor here (unlike _callLocal):
 * OmniRoute forwards to real network providers, so it behaves like the rest
 * of the remote chain rather than like slow CPU inference. See
 * PROVIDER.OMNIROUTE / AI_MODELS.OMNIROUTE_AUTO.
 */
function _callOmniRoute(model, messages, opts) {
  const apiModel = getApiModelId(model); // = 'auto'
  return _callOpenAICompatible(apiModel, messages, opts, {
    endpoint: getOmniRouteUrl(),
    apiKey: getOmniRouteApiKey(),
    providerName: 'OmniRoute',
    trackAs: model,
    // OmniRoute's "auto" model defaults to SSE streaming when `stream` is
    // omitted — unlike every other OpenAI-compat provider here, which default
    // to a single JSON response. Confirmed via curl: omitting `stream` returns
    // `data: {...}` chunks our non-streaming client never parses, so the call
    // just times out. Force non-streaming explicitly.
    extraBody: { stream: false },
  });
}

/**
 * Classify only a Claude CLI usage-limit/HTTP-429 terminal signal.
 *
 * A plain subprocess failure is deliberately not enough: 529 overloads,
 * max-turns, ENOENT, timeouts and malformed output must continue through the
 * existing Claude error path and then the normal callLLM chain. The stream
 * trace is the strongest signal (the CLI's rejected rate_limit_event), while
 * the result envelope covers the action's explicit api_error_status shape.
 */
function _isClaudeCliUsageLimit({ parsed = null, trace = null, text = '' } = {}) {
  if (trace?.rateLimitRejected === true) return true;
  if (parsed && typeof parsed === 'object') {
    if (parsed.is_error === true && Number(parsed.api_error_status) === 429) return true;
    if (parsed.error === 'rate_limit') return true;
    if (parsed.error && typeof parsed.error === 'object') {
      const error = parsed.error;
      if (error.type === 'rate_limit' || error.code === 'rate_limit' || Number(error.status) === 429) return true;
    }
    if (parsed.terminal_reason === 'api_error' && Number(parsed.status) === 429) return true;
  }

  // Some CLI versions put the HTTP status only in `result`/stderr. Keep the
  // textual matcher strict: a bare phrase such as "rate limit" is not proof
  // of a provider response, while an explicit HTTP/status 429 is.
  let body = String(text || '');
  if (parsed && typeof parsed === 'object') {
    try { body += ` ${JSON.stringify(parsed)}`; } catch { /* ignore */ }
  }
  return /\b(?:HTTP(?:\s+status)?|status|status[_ -]?code|api[_ -]?error[_ -]?status)\s*[:=]?\s*429\b/i.test(body)
    || /\b429\s+(?:too\s+many\s+requests|rate[ -]?limit|usage[ -]?limit|quota)\b/i.test(body);
}

function _codexFallbackTimeoutMs(opts = {}) {
  const raw = Number.parseInt((process.env.CODEX_CLI_TIMEOUT_MS || '').trim(), 10);
  // Keep the client-side contract in lockstep with the broker's validation:
  // a workflow override must never send a timeout larger than the Codex
  // process ceiling, even before a caller deadline is applied.
  const configured = Math.min(
    Number.isFinite(raw) && raw > 0 ? raw : CODEX_CLI_MAX_TIMEOUT_MS,
    CODEX_CLI_MAX_TIMEOUT_MS,
  );
  const deadlineMs = _finiteDeadlineMs(opts);
  if (deadlineMs === undefined) return configured;
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) throw new Error('Codex fallback skipped: caller deadline already expired');
  // The minimum is a useful default, never a reason to run past the caller's
  // absolute deadline. A near-expiry caller gets the short amount of time
  // actually left; the normal cascade then remains responsible for deciding
  // whether another model is still worth trying.
  if (remaining < CODEX_CLI_MIN_TIMEOUT_MS) return remaining;
  return Math.min(configured, remaining);
}

// Small seams for the security/deadline tests. They expose policy decisions,
// never credentials or a way to invoke the CLI outside the normal call path.
export function __codexFallbackTimeoutForTests(opts = {}) {
  return _codexFallbackTimeoutMs(opts);
}

/**
 * Resolve the shared one-shot marker. GitHub's run id and attempt are part of
 * the key so separate workflow runs never consume one another's fallback. Do
 * not use raw values as path components: a malformed/untrusted value must not
 * escape RUNNER_TEMP.
 */
function _codexFallbackMarkerPath() {
  const runId = String(process.env.GITHUB_RUN_ID || '').trim();
  const runAttempt = String(process.env.GITHUB_RUN_ATTEMPT || '').trim();
  if (!runId || !runAttempt) return null;
  const tempRoot = String(process.env.RUNNER_TEMP || os.tmpdir()).trim() || os.tmpdir();
  const safe = (value) => value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160);
  return path.join(tempRoot, `${CODEX_FALLBACK_MARKER_PREFIX}-${safe(runId)}-${safe(runAttempt)}.claimed`);
}

export function __codexFallbackMarkerPathForTests() {
  return _codexFallbackMarkerPath();
}

/**
 * Claim the cross-process one-shot slot with O_EXCL. RUNNER_TEMP is owned by
 * the runner and is intentionally not cleaned up here: another worker may be
 * racing to observe the marker, and the runner removes its temporary tree at
 * the end of the job. The local flag avoids repeated syscalls in one process.
 */
function _claimCodexCliFallback() {
  if (_codexCliFallbackAttempted) return false;
  const markerPath = _codexFallbackMarkerPath();
  if (!markerPath) {
    _codexCliFallbackAttempted = true;
    return true;
  }

  fs.mkdirSync(path.dirname(markerPath), { recursive: true, mode: 0o700 });
  try {
    const fd = fs.openSync(markerPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, `${JSON.stringify({ claimedAt: Date.now(), pid: process.pid })}\n`);
    } finally {
      fs.closeSync(fd);
    }
    _codexCliFallbackAttempted = true;
    return true;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      _codexCliFallbackAttempted = true;
      return false;
    }
    throw err;
  }
}

export function __claimCodexFallbackForTests() {
  return _claimCodexCliFallback();
}

/**
 * Ask the action-owned host broker to execute one Codex request. The broker is
 * the only cross-step hand-off; it keeps the raw credential in memory and
 * runs one Codex request at a time for the whole job. There is
 * intentionally no CODEX_AUTH_JSON/CODEX_AUTH_FILE process-env fallback:
 * those would expose the credential to every background crawler. Raw auth
 * never crosses this socket; only Codex's result does.
 *
 * Failures of the broker channel (socket gone, connection dropped, queue wait
 * or our own time budget exhausted) carry `transportFault`: they say nothing
 * about the model, so callLLM leaves the Codex score untouched. Their text
 * uses the transient vocabulary of classifyExhaustionCause («timed out»,
 * «temporarily»): a broker queue or a broker that is gone for this job is
 * retried by the next run, it is not a persistent fault of the roster.
 */
function _codexBrokerQueueWaitMs() {
  // Solo cifre: `parseInt('20m')` darebbe 20 ms, cioe' nessuna attesa in coda.
  const raw = String(process.env.CODEX_BROKER_QUEUE_WAIT_MS || '').trim();
  if (!/^\d+$/.test(raw)) return CODEX_BROKER_QUEUE_WAIT_DEFAULT_MS;
  return Math.min(Number(raw), CODEX_BROKER_QUEUE_WAIT_MAX_MS);
}

function _codexTransportError(message) {
  return Object.assign(new Error(message), { transportFault: true });
}

function _requestCodexExecution({ prompt, timeoutMs, schema, deadlineMs, maxTimeoutMs = CODEX_CLI_MAX_TIMEOUT_MS }) {
  const socketPath = String(process.env.CODEX_AUTH_BROKER_SOCKET || '').trim();
  if (!socketPath) return Promise.reject(new Error('CODEX_AUTH_BROKER_SOCKET is not configured'));
  const deadlineAt = _coerceFiniteDeadlineMs(deadlineMs);
  const remaining = deadlineAt === undefined ? Infinity : deadlineAt - Date.now();
  if (remaining <= 0) return Promise.reject(new Error('Codex fallback skipped: caller deadline already expired'));
  const requestTimeoutMs = Math.min(
    Math.max(1, Number.isFinite(Number(timeoutMs)) ? Number(timeoutMs) : maxTimeoutMs),
    maxTimeoutMs,
  );

  return new Promise((resolve, reject) => {
    let response = '';
    let settled = false;
    let client;
    let deadlineTimer;
    try {
      client = net.createConnection(socketPath);
    } catch (error) {
      reject(error);
      return;
    }
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      client.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    client.setEncoding('utf8');
    // Two budgets. Until the broker signals that Codex started, the request may
    // be queued behind other Codex requests of this job: it may wait up to the
    // queue budget plus the execution budget. From the start signal on, only
    // the execution budget remains. Measuring the execution budget from
    // connect() made every queued request expire while its Codex was running,
    // and the broker then killed it half-way (send-newsletter run 36116142119:
    // no Codex answer at all between 09:20 and 09:36). A broker without the
    // start signal keeps the longer budget, which only waits more.
    // A short caller deadline wins over both: the fallback must not keep the
    // process alive past opts.deadlineMs.
    const executionSocketTimeoutMs = Math.max(5000, requestTimeoutMs + 10_000);
    const queueWaitMs = _codexBrokerQueueWaitMs();
    const boundedByDeadline = (ms) => {
      if (!Number.isFinite(remaining)) return ms;
      const left = deadlineAt - Date.now();
      return Math.max(1, Math.min(ms, left));
    };
    let started = false;
    const initialTimeoutMs = boundedByDeadline(queueWaitMs + executionSocketTimeoutMs);
    const timeoutError = () => finish(started
      ? _codexTransportError(`Codex auth broker execution timed out after ${Math.round(requestTimeoutMs / 1000)}s`)
      : _codexTransportError(`Codex auth broker queue wait timed out after ${Math.round(initialTimeoutMs / 1000)}s before Codex started`));
    client.setTimeout(initialTimeoutMs, timeoutError);
    // A socket timeout measures inactivity and can be re-armed by the broker's
    // control byte. The caller deadline is absolute: keep a separate watchdog
    // so a queued request or a started request cannot survive activity forever.
    if (Number.isFinite(remaining)) {
      deadlineTimer = setTimeout(timeoutError, Math.max(1, Math.floor(remaining)));
      deadlineTimer.unref?.();
    }
    client.on('error', (error) => {
      if (settled) return;
      const code = String(error?.code || 'socket error');
      if (CODEX_BROKER_GONE_CODES.has(error?.code) && _codexBrokerGoneSocket !== socketPath) {
        _codexBrokerGoneSocket = socketPath;
        console.warn(`⏹️  [codex-cli] broker non raggiungibile (${code}) — lane Codex spenta per il resto del processo`);
      }
      const detail = String(error?.message || error);
      const wrapped = CODEX_BROKER_TRANSIENT_SOCKET_CODES.has(error?.code)
        ? _codexTransportError(`Codex auth broker temporarily unavailable (${code}): ${detail}`)
        : Object.assign(
          _codexTransportError(`Codex auth broker socket unusable (${code}), non-retryable: ${detail}`),
          { nonRetryable: true },
        );
      wrapped.code = error?.code;
      finish(wrapped);
    });
    client.on('data', (chunk) => {
      // Before the JSON line the broker may write two control bytes, in either
      // order: one NUL probing a normal request half-close (so it can tell it
      // from a reset while keeping the socket open for the response), and
      // CODEX_BROKER_START_SIGNAL when Codex starts. Strip only those leading
      // bytes; a NUL anywhere in the JSON response remains invalid as intended.
      let data = String(chunk);
      while (response.length === 0 && data.length > 0) {
        if (data[0] === '\0') {
          data = data.slice(1);
        } else if (data[0] === CODEX_BROKER_START_SIGNAL) {
          data = data.slice(1);
          if (!started) {
            started = true;
            client.setTimeout(boundedByDeadline(executionSocketTimeoutMs));
          }
        } else {
          break;
        }
      }
      if (!data) return;
      response += data;
      if (Buffer.byteLength(response) > 256 * 1024) {
        finish(new Error('Codex auth broker response exceeds its limit'));
        return;
      }
      const newline = response.indexOf('\n');
      if (newline < 0) return;
      let parsed;
      try { parsed = JSON.parse(response.slice(0, newline)); } catch {
        finish(new Error('Codex auth broker returned invalid JSON'));
        return;
      }
      if (!parsed?.ok || typeof parsed.result !== 'string') {
        const brokerError = _codexSafeDiagnostic(String(parsed?.error || 'unknown error'));
        const error = new Error(`Codex auth broker rejected the request: ${brokerError}`);
        // Il SIGKILL a scadenza di budget e il tetto di richieste del job sono
        // decisioni nostre, non giudizi sul modello: stessa regola del ramo
        // claude-cli in callLLM (TRASPORTO ≠ CONTENUTO).
        if (/^Codex CLI timed out after \d+ms|^request limit exhausted/.test(brokerError)) {
          error.transportFault = true;
        }
        finish(error);
        return;
      }
      finish(null, parsed.result);
    });
    // The client half-closes its write side after sending the request. That is
    // expected with the broker's allowHalfOpen server and must not settle the
    // promise. A remote EOF, however, means the broker closed without a
    // complete response; reject immediately instead of waiting for the socket
    // timeout. The close listener is the final backstop for an abrupt broker
    // disconnect (or a client-side reset).
    client.on('end', () => {
      if (!settled) finish(_codexTransportError('Codex auth broker temporarily unavailable: closed without a response'));
    });
    client.on('close', (hadError) => {
      if (!settled) finish(_codexTransportError(`Codex auth broker temporarily unavailable: connection closed before a response${hadError ? ' with an error' : ''}`));
    });
    client.on('connect', () => {
      let request;
      try {
        // `profile: 'function'`: callLLM non usa mai i tool dell'agente, e il
        // broker fa rispondere Codex senza il prompt da agente di codice
        // (~15,4k token di input per richiesta contro ~5,9k), stesso modello
        // e stesso effort.
        request = `${JSON.stringify({ op: 'exec', prompt, timeoutMs: requestTimeoutMs, schema: schema ?? null, notifyStart: true, profile: 'function' })}\n`;
      } catch (error) {
        finish(error);
        return;
      }
      try {
        client.end(request);
      } catch (error) {
        finish(error);
      }
    });
  });
}

/**
 * One structured request to the job's Codex Luna Max broker, outside callLLM's
 * provider chain: for pipelines that must run on Codex only (the assisted
 * application agent, owner decision 2026-09-30) and must not touch the score
 * store or fall through to other providers. Same protocol, queue budget and
 * `function` profile as the callLLM lane; `schema` is sent as the strict
 * `--output-schema`. Resolves to the parsed JSON object.
 *
 * Its requests may run as long as the broker allows
 * (`CODEX_BROKER_MAX_TIMEOUT_MS`, the setup action's
 * `codex_broker_max_timeout_ms` output): a draft that is slow but alive must
 * finish. Without it the cap stays the callLLM lanes' 10 minutes.
 * @param {{prompt:string, schema:object, timeoutMs?:number}} request
 */
export async function requestCodexBrokerJson({ prompt, schema, timeoutMs = CODEX_CLI_MAX_TIMEOUT_MS }) {
  const brokerMax = Number.parseInt(String(process.env.CODEX_BROKER_MAX_TIMEOUT_MS || '').trim(), 10);
  const maxTimeoutMs = Number.isInteger(brokerMax) && brokerMax >= CODEX_CLI_MAX_TIMEOUT_MS ? brokerMax : CODEX_CLI_MAX_TIMEOUT_MS;
  const result = await _requestCodexExecution({ prompt, timeoutMs, schema, maxTimeoutMs });
  let parsed;
  try {
    parsed = JSON.parse(result);
  } catch {
    throw new Error('Codex broker returned invalid JSON for a schema request');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Codex broker returned a non-object JSON value');
  }
  return parsed;
}

function _codexPrompt(messages, { jsonOnly = false } = {}) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const user = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n\n');
  const prompt = [
    system ? `System instructions:\n${system}` : '',
    user,
  ].filter(Boolean).join('\n\n');
  return jsonOnly
    ? `${prompt}\n\nReturn exactly one valid JSON object and no Markdown fences or commentary.`
    : prompt;
}

function _codexFallbackJsonRequest(opts = {}) {
  const wantsJson = !!opts.jsonMode || !!opts.jsonSchema;
  const schemaMode = getSchemaMode();
  const requestedSchema = opts.jsonSchema?.schema || opts.jsonSchema;
  // Only a caller's explicit schema reaches `--output-schema`. Codex hands it to
  // OpenAI structured outputs in strict mode, which rejects a bare
  // `{ type: 'object' }` ("'schema.properties' is required for object
  // schemas"): snapshot-jobs-weekly's schema-less cluster enrichment got
  // `invalid_request_error` on 449 of 449 Codex calls (run 36420178268), and
  // the serial broker spent the step's 30 minutes on those rejections. A
  // jsonMode call without a schema sends none; the prompt asks for one JSON
  // object and _validateCodexCliResult enforces it. Same fix as the corpus
  // copy (frontaliere-articles#1748, run 36020533094).
  const schemaApplied = wantsJson && schemaMode !== 'off'
    && !!requestedSchema && typeof requestedSchema === 'object';
  return {
    wantsJson,
    schemaApplied,
    schema: schemaApplied ? requestedSchema : null,
  };
}

function _validateCodexCliResult(result, { wantsJson, schemaApplied }) {
  if (!wantsJson) return result;
  let parsed;
  try {
    parsed = JSON.parse(result);
  } catch {
    throw new Error('Codex CLI returned invalid JSON for a JSON-mode request');
  }
  // Without a schema sent (kill-switch off, or a schema-less jsonMode call)
  // there is no provider-side shape guarantee, but jsonMode still promises a
  // JSON object to its caller.
  if (!schemaApplied && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
    throw new Error('Codex CLI returned JSON that is not an object');
  }
  return result;
}

/**
 * One-shot Codex CLI subscription fallback. The action-owned broker
 * materializes auth in a private temporary CODEX_HOME only for this invocation
 * and removes it in its finally block, including timeout/output failures.
 */
async function _callCodexCli(messages, opts = {}) {
  const jsonRequest = _codexFallbackJsonRequest(opts);
  const deadlineMs = _finiteDeadlineMs(opts);
  const result = await _requestCodexExecution({
    prompt: _codexPrompt(messages, { jsonOnly: jsonRequest.wantsJson }),
    timeoutMs: _codexFallbackTimeoutMs(opts),
    schema: jsonRequest.schema,
    deadlineMs,
  });
  if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
    throw new Error('Codex fallback skipped: caller deadline expired during execution');
  }
  return _validateCodexCliResult(result, jsonRequest);
}

async function _tryCodexCliUsageLimitFallback(messages, opts, claudeError, claudeModel) {
  if (!claudeError?.claudeCliUsageLimit) return null;
  if (!String(process.env.CODEX_AUTH_BROKER_SOCKET || '').trim()) {
    console.warn('⚠️ Claude CLI usage limit detected, but CODEX_AUTH_BROKER_SOCKET is not configured — continuing normal fallback chain');
    return null;
  }

  // Reserve before the await so concurrent Claude calls cannot launch two
  // Codex attempts. A failed attempt remains consumed by design (one-shot).
  let claimed;
  try {
    claimed = _claimCodexCliFallback();
  } catch (err) {
    console.warn(`⚠️ Claude CLI usage limit → Codex fallback lock failed: ${String(err?.message || err).slice(0, 300)} — continuing normal fallback chain`);
    return null;
  }
  if (!claimed) return null;
  try {
    const result = await _callCodexCli(messages, opts);
    // The Claude request really did receive a 429. Keep its consecutive-429
    // telemetry and failure score attached to Claude; the successful result is
    // credited to Codex by callLLM through modelUsedRef below.
    if (claudeModel) {
      _consecutive429.set(claudeModel, (_consecutive429.get(claudeModel) || 0) + 1);
      _recordLastResortOutcome(claudeModel, 'failed');
      recordModelFailure(claudeModel, { recordScore: opts?.recordScore });
    }
    if (opts?.modelUsedRef && typeof opts.modelUsedRef === 'object') {
      opts.modelUsedRef.model = CODEX_FALLBACK_MODEL;
      opts.modelUsedRef.provider = 'codex-cli';
      opts.modelUsedRef.indirectFallback = true;
    }
    console.warn(`✅ Claude CLI usage limit → Codex fallback succeeded (${CODEX_FALLBACK_MODEL}, effort=${CODEX_INDIRECT_FALLBACK_EFFORT})`);
    return result;
  } catch (err) {
    console.warn(`⚠️ Claude CLI usage limit → Codex fallback failed: ${String(err?.message || err).slice(0, 300)} — continuing normal fallback chain`);
    return null;
  }
}

/**
 * Call Claude Haiku via the `claude` CLI subprocess (RC-gated, absolute
 * last resort — reuses CLAUDE_CODE_OAUTH_TOKEN, same zero-cost Max-plan auth
 * already wired for pr-review-loop.yml/issue-fix.yml, never a raw
 * ANTHROPIC_API_KEY). `--bare` deliberately NOT used: it requires
 * ANTHROPIC_API_KEY/apiKeyHelper and ignores OAuth. Tool access is disabled
 * via `--tools ""` (per `claude --help`: "Use \"\" to disable all tools") —
 * NOT `--allowedTools`/`--disallowedTools`, which only gate the permission
 * *prompt* for tools that remain available and don't remove them from the
 * built-in set. `--permission-mode bypassPermissions` is kept alongside so
 * the (now empty) tool set never blocks on an interactive prompt in CI; with
 * zero tools available it has nothing else to bypass. This subprocess
 * processes externally-sourced headline/news content and inherits the full
 * CI env (`env: process.env` below, incl. secrets) — `--tools ""` is the
 * flag that actually matters for keeping this a plain one-shot completion
 * with no agentic/tool-call capability, regardless of permission mode.
 * `--safe-mode` disables this repo's own CLAUDE.md/AGENTS.md auto-discovery,
 * hooks (incl. the SessionStart worktree-prune script) and MCP servers
 * for this subprocess — unlike `--bare` it keeps OAuth auth
 * working. Confirmed live (2026-07-22): without it, a one-shot completion
 * cold-loads ~34K tokens of project system prompt per call (vs ~600-6.7K
 * with `--safe-mode`, most of it dedupable across concurrent calls via
 * prompt caching) and forks the SessionStart hook every invocation; run
 * 29824354962 hit 159/162 hard 60s timeouts under AI_CONCURRENCY=5 on a
 * resource-constrained CI runner, burning roughly half the run's wall clock
 * on calls that could never finish in time.
 */
async function _callClaudeCli(model, messages, opts) {
  // Preso PRIMA di comporre gli argomenti, non allo spawn: il tempo speso in
  // coda su `_withClaudeCliSlot` e' tempo che il chiamante paga davvero, ed e'
  // esattamente una delle cause che la riga di riepilogo deve saper mostrare.
  const startedAt = Date.now();
  const apiModel = getApiModelId(model); // e.g. 'haiku' — CLI resolves the alias to its current model
  const systemPrompt = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const userPrompt = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n\n');

  const args = [
    '-p', userPrompt,
    '--model', apiModel,
    // `stream-json` e non `json`: con `json` il CLI non scrive un solo byte
    // finche' non ha finito, ed e' quello che rende «0 byte a 120s»
    // indistinguibile fra tre cause che vogliono rimedi opposti. `--verbose` e'
    // obbligatorio perche' sotto `-p` il CLI emetta davvero gli eventi, ed e'
    // accettato insieme a `-p` (verificato eseguendolo, CLI 2.1.234). Il perche'
    // esteso e le latenze misurate stanno su createClaudeCliStreamTrace.
    '--output-format', 'stream-json', '--verbose',
    '--tools', '',
    '--permission-mode', 'bypassPermissions',
    '--safe-mode',
  ];
  if (systemPrompt) args.push('--system-prompt', systemPrompt);
  // Lo schema passa da relaxSchemaForClaudeCli: `required` su una prop nullable
  // e' cio' che fa rifiutare il tool_result al validatore locale del CLI, e ogni
  // rifiuto e' una rigenerazione completa dell'articolo (~3m30s, ~6.800 token).
  //
  // E `getSchemaMode()` va chiesto anche qui. Il commento di shouldUseSchemaMode
  // dice «entrambe le meta' che hanno bisogno della risposta la chiedono» e ne
  // elenca due, il send OpenAI-compat e l'estimatore — ma i mittenti sono TRE:
  // questo e' il terzo, e finora era l'unico che `AI_MODELS_SCHEMA_MODE=off` non
  // spegneva. Cioe' l'interruttore d'emergenza scritto apposta «se una
  // regressione di schema rompe di nuovo la generazione» non copriva il
  // provider su cui la regressione e' successa. Qui si chiede getSchemaMode()
  // direttamente e non shouldUseSchemaMode(): il CLI non e' OpenAI-compat e non
  // sta in PROVIDERS_WITH_STRICT_JSON_SCHEMA (prende un flag, non un
  // response_format), quindi entrare in quel Set cambierebbe anche il conteggio
  // dell'estimatore. Vedi il corpo della PR per quel disallineamento, misurato
  // e lasciato fuori di proposito.
  if (opts.jsonSchema && getSchemaMode() !== 'off') {
    args.push('--json-schema', JSON.stringify(relaxSchemaForClaudeCli(opts.jsonSchema.schema || opts.jsonSchema)));
  }

  // Floor raised 60s -> 120s (T2 diagnosis, 2026-07-28: run 30333856358 /
  // 30243975255, 0/19 production successes, always the hard 60s timeout). A
  // solo cold-start locally measured only ~6-12s wall time for a matching
  // small/large prompt with these exact flags — single-call latency was
  // never the bottleneck by itself, so the floor alone isn't the fix, but it
  // buys headroom against the CI-runner contention the semaphore below
  // (CLAUDE_CLI_MAX_CONCURRENCY) reduces but may not fully absorb.
  const baseTimeoutMs = Math.max(opts.timeout || 0, CLAUDE_CLI_MIN_TIMEOUT_MS);

  // Acquire the dedicated concurrency slot BEFORE computing the deadlineMs
  // cap below, so time spent queued behind another in-flight claude-cli call
  // counts against the caller's wall-clock budget (correct) while the actual
  // per-process timeout still reflects the true remaining budget at the
  // moment it starts (not at the moment it was queued).
  const spawnCall = () => _withClaudeCliSlot(async () => {
    // Same deadline-capping rationale as _callLocal above — cap to the
    // caller's remaining wall-clock budget so a last-resort call can't
    // outlive the run.
    //
    // In piu' (2026-08-18): la chiamata CRESCE dentro l'allowance residua
    // invece di restare inchiodata al minimo. Prima qui c'era
    // `Math.min(baseTimeoutMs, remaining)`, e siccome `baseTimeoutMs` era 120s
    // mentre `remaining` valeva 600-1000s, il minimo faceva da tetto e
    // troncava chiamate che stavano ancora emettendo (vedi il blocco sopra
    // CLAUDE_CLI_MIN_TIMEOUT_MS). Ora il tempo concesso e'
    //
    //     clamp( max(baseTimeoutMs, min(remaining × SHARE, MAX)), 15s, remaining )
    //
    // quindi: mai sotto il minimo, mai sopra il tetto, mai oltre l'allowance —
    // e la clamp finale a `remaining` e' cio' che rende impossibile per
    // costruzione che una tempesta di timeout sfondi il budget di sezione,
    // qualunque valore prendano il minimo e la soglia del breaker.
    let timeoutMs = baseTimeoutMs;
    const deadlineMs = _finiteDeadlineMs(opts);
    if (deadlineMs !== undefined) {
      const remaining = deadlineMs - Date.now();
      const quota = Math.min(Math.floor(remaining * CLAUDE_CLI_ALLOWANCE_SHARE), CLAUDE_CLI_MAX_TIMEOUT_MS);
      timeoutMs = Math.max(15_000, Math.min(Math.max(baseTimeoutMs, quota), remaining));
    }
    return _runClaudeCliProcess(args, timeoutMs);
  });

  let code, stdout, stderr, trace;
  try {
    ({ code, stdout, stderr, trace } = await spawnCall());
  } catch (err) {
    // A rejected rate-limit event is authoritative even when the CLI had
    // already emitted a salvageable partial payload. Give the subscription
    // replacement its promised first chance; if it is unavailable or fails,
    // retain the pre-existing salvage path below.
    const codex = await _tryCodexCliUsageLimitFallback(messages, opts, err, model);
    if (codex !== null) return codex;
    // Il timeout ha ucciso il processo, ma il contenuto puo' essere gia'
    // arrivato: un `tool_use` di StructuredOutput e' emesso a blocco chiuso,
    // quindi o non c'e' o e' intero. Preferirlo all'errore e' cio' che
    // trasforma 240s di generazione pagata in un articolo invece che in zero.
    const recovered = _salvageClaudeCliPayload(model, err?.claudeCliSalvage, `timeout: ${err?.message || ''}`);
    if (recovered !== null) return recovered;
    throw err;
  }

  // La riga `type:"result"` del JSONL, non piu' l'intero stdout: sotto
  // `stream-json` lo stdout e' una sequenza di eventi e `JSON.parse(stdout)`
  // fallirebbe su ogni chiamata, anche perfettamente riuscita. La riga ha la
  // stessa forma esatta dell'oggetto che `--output-format json` restituiva
  // (`is_error` + `result`), quindi da qui in giu' non cambia niente — ed e'
  // anche la ragione per cui i mock dei test che gia' emettono
  // `{type:'result', …}` continuano a valere.
  const parsed = trace.result;
  if (!parsed) {
    // Nessun evento `result`: qui la diagnosi del flusso serve quanto sul
    // timeout — un processo uscito 0 senza result non e' la stessa cosa di uno
    // che ha scritto spazzatura.
    const error = new Error(`[${model}] claude CLI senza evento result (exit ${code})${trace.describe()}: ${(stdout || stderr).slice(0, 300)}`);
    error.claudeCliUsageLimit = _isClaudeCliUsageLimit({ trace, text: stderr });
    const codex = await _tryCodexCliUsageLimitFallback(messages, opts, error, model);
    if (codex !== null) return codex;
    const recovered = _salvageClaudeCliPayload(model, trace.salvage(), `nessun evento result (exit ${code})`);
    if (recovered !== null) return recovered;
    throw error;
  }
  if (code !== 0 || parsed.is_error) {
    // `result/error_during_execution` e' l'esito OSSERVATO quando l'anello di
    // StructuredOutput non converge (riproduzione del 2026-08-18: num_turns=3,
    // 6.773 token di output, `result` vuoto). Anche qui il primo tentativo
    // rifiutato e' un articolo completo, e buttarlo costa quanto il timeout.
    const error = new Error(`[${model}] claude CLI error: ${String(parsed.result || stderr || 'unknown').slice(0, 300)}`);
    error.claudeCliUsageLimit = _isClaudeCliUsageLimit({ parsed, trace, text: stderr });
    const codex = await _tryCodexCliUsageLimitFallback(messages, opts, error, model);
    if (codex !== null) return codex;
    const recovered = _salvageClaudeCliPayload(model, trace.salvage(), `is_error (exit ${code})`);
    if (recovered !== null) return recovered;
    throw error;
  }
  // ── LA CHIAMATA E' RIUSCITA, E PROPRIO PER QUESTO VA RACCONTATA ──────────
  //
  // Sopra, i due rami d'errore chiamano `trace.describe()`; qui fino a oggi non
  // lo chiamava nessuno. Era la ragione per cui 656s di haiku su un job da
  // 1020s (run 32230961988) non lasciavano una riga di log: tre chiamate
  // riuscite non sono un errore, e la diagnostica stava tutta di la'.
  //
  // Sopra la soglia e non sempre: cosi' una chiamata sana non aggiunge nulla al
  // log, e la riga compare esattamente nei casi in cui qualcuno la leggerebbe.
  // `console.warn` e non `console.error` perche' non e' un fallimento — ma
  // resta su stderr come tutta la diagnostica di questo file, quindi finisce
  // nel log della run senza toccare stdout, che qui e' il canale del payload.
  const elapsedMs = Date.now() - startedAt;
  if (CLAUDE_CLI_SLOW_CALL_LOG_MS > 0 && elapsedMs >= CLAUDE_CLI_SLOW_CALL_LOG_MS) {
    console.warn(`🐢 [${model}] riuscita in ${Math.round(elapsedMs / 1000)}s${trace.describe()}${trace.describeCost()}`);
  }
  return parsed.result;
}

/**
 * Decide se un payload parziale vale una risposta, e lo dice ad alta voce.
 *
 * Restituisce la stringa da consegnare al chiamante, oppure `null` se non c'e'
 * niente di salvabile — `null` e non un throw perche' ogni ramo che lo chiama
 * ha gia' il proprio errore, piu' preciso di quello che potrebbe alzare qui.
 *
 * PERCHE' NON E' UNA SCOMMESSA. Il candidato arriva da un blocco `tool_use`,
 * che il CLI emette solo completo, quindi non e' un JSON troncato a meta'; e a
 * valle il validatore di forma (`famiglia=forma-sbagliata(chiavi)`) rifiuta
 * comunque un oggetto incompleto esattamente come rifiuta oggi le risposte
 * riuscite ma malformate. Il caso peggiore del salvataggio e' quindi il caso
 * NORMALE di oggi; il caso migliore — e nella riproduzione locale era questo —
 * e' un articolo pubblicabile a cui mancava solo un campo che lo schema
 * ammette null.
 */
function _salvageClaudeCliPayload(model, salvage, why) {
  if (!salvage || typeof salvage.text !== 'string' || !salvage.text) return null;
  console.warn(
    `♻️  [${model}] payload recuperato dallo stream invece di perdere la chiamata `
    + `(${salvage.text.length} char da ${salvage.source}`
    + `${salvage.attempts > 1 ? `, ${salvage.attempts} tentativi di schema` : ''}) — ${String(why).slice(0, 160)}`,
  );
  return salvage.text;
}

// Memoize the dynamic import itself (the in-flight promise, not just its
// resolved value) so _runClaudeCliProcess never issues a second literal
// `import('node:child_process')` call. Two callers can now run genuinely
// concurrently (CLAUDE_CLI_MAX_CONCURRENCY above) and both `await` this same
// promise instead of each triggering their own import(). Caught during T2
// (2026-07-28): two truly-simultaneous `import()` calls for the same
// specifier raced Vitest's node:child_process mock — the 2nd resolution fell
// through to the real builtin instead of the mock, spawning a real `claude`
// subprocess mid-test. Not a production hazard by itself (Node's builtin
// module cache has no such race), but memoizing is strictly cheaper too — no
// point re-resolving an already-loaded builtin on every call.
let _childProcessModulePromise = null;
function _getChildProcessModule() {
  if (!_childProcessModulePromise) _childProcessModulePromise = import('node:child_process');
  return _childProcessModulePromise;
}

/**
 * ── DOVE SI E' FERMATO, NON SOLO CHE SI E' FERMATO ──────────────────────────
 *
 * Tracciatore incrementale del flusso `stream-json` del CLI `claude`. Esiste
 * per una ragione sola: rendere DIAGNOSTICABILE il timeout.
 *
 * Con `--output-format json` il CLI non scrive niente su stdout finche' non ha
 * finito — misurato il 2026-08-18 in locale con la CLI 2.1.234 e gli argomenti
 * esatti di produzione: primo byte a 8442ms su una chiamata che chiude a
 * 8995ms. Quindi «0 byte a 120s», la firma IDENTICA di ogni fallimento di
 * `claude-cli/haiku` in produzione (0 successi in assoluto, run 32140876038:
 * tre tentativi alle 13:12/13:32/13:34 del 2026-08-18, tutti a 120000ms esatti,
 * 0 byte, stderr vuoto), non distingue tre cause che vogliono rimedi opposti:
 *
 *   - la CLI non e' mai partita        → il floor non c'entra niente
 *   - l'API stallava dopo l'avvio      → il floor non c'entra niente
 *   - la risposta era solo lenta       → e allora si', il floor e' stretto
 *
 * E' quella cecita' ad aver bruciato tre tentativi alla cieca di fila (floor
 * 60s→120s, semaforo CLAUDE_CLI_MAX_CONCURRENCY, soglia del breaker portata a 3
 * da #438): nessuno dei tre aveva un dato su cui puntare. Questa classe non
 * ripara il difetto, lo rende misurabile — ed e' deliberatamente tutto cio' che
 * fa: nessuna delle tre leve sopra viene toccata nello stesso giro.
 *
 * Con `--output-format stream-json --verbose` il primo byte arriva invece a
 * 942ms, e la sequenza osservata su una chiamata sana e':
 *
 *     942ms  system/init
 *    2699ms  system/thinking_tokens
 *    4009ms  rate_limit_event
 *    5065ms  assistant
 *    5119ms  result/success
 *
 * Da cui le tre risposte che il messaggio di timeout ora puo' dare: «nessun
 * evento» (non e' partita), «fermo dopo system/init a Nms» (stallo a monte),
 * «fermo dopo assistant» (generazione lenta).
 *
 * PERCHE' `rate_limit_event` E' RIPORTATO A PARTE. E' il candidato causale piu'
 * forte oggi invisibile: lo stesso `CLAUDE_CODE_OAUTH_TOKEN` di Max plan e'
 * condiviso con `pr-review-loop`, `issue-fix` e il redflag-fixer, quindi un
 * limite di sessione spiegherebbe esattamente la forma del difetto — funziona
 * in locale, mai in CI. Il campo c'e' SEMPRE, anche quando l'evento non e'
 * comparso ('nessun rate_limit_event'), per la stessa ragione per cui il
 * conteggio dei byte di stdout c'e' anche a zero (vedi il ramo di timeout piu'
 * sotto): un campo che appare solo quando c'e' qualcosa costringe chi legge il
 * prossimo incidente a distinguere «non e' successo» da «non lo guardavamo».
 *
 * PERCHE' UN BUFFER. Le righe JSONL possono arrivare spezzate fra due eventi
 * `data`: un chunk NON e' una riga. Si accumula e si taglia sui `\n`; il
 * residuo senza `\n` finale e' una riga intera solo a processo chiuso (`end()`),
 * mentre a timeout e' precisamente il segnale «stava scrivendo quando l'abbiamo
 * ucciso», e come tale viene riportato invece che parsato.
 *
 * @param {{now?: () => number}} [deps] iniezione dell'orologio, per i test.
 */
export function createClaudeCliStreamTrace({ now = Date.now } = {}) {
  const startedAt = now();
  const state = {
    events: 0,
    malformed: 0,
    firstEventAtMs: null,
    lastEventAtMs: null,
    lastEventLabel: null,
    rateLimit: null,
    explicitRateLimitError: false,
    result: null,
    // ── IL PAYLOAD RECUPERABILE ────────────────────────────────────────────
    // Sotto `--json-schema` il CLI non fa uscire l'articolo come testo: espone
    // un tool sintetico `StructuredOutput` (misurato: `system/init` dichiara
    // `tools: ["StructuredOutput"]`) e il modello lo CHIAMA, quindi il corpo
    // vive nell'`input` di un blocco `tool_use`, dove `textlen` e' 0. Un
    // salvataggio che concatenasse i blocchi `text` recupererebbe la stringa
    // vuota su ogni chiamata di produzione. Vedi _salvageClaudeCliPayload.
    structured: null,
    structuredAttempts: 0,
    text: '',
  };
  let buffer = '';
  const assistantTextSegments = [];
  const assistantTextSegmentById = new Map();

  function absorbLine(raw) {
    const line = raw.trim();
    if (!line) return;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      state.malformed += 1;
      return;
    }
    if (!evt || typeof evt !== 'object') {
      state.malformed += 1;
      return;
    }
    const atMs = Math.max(0, now() - startedAt);
    state.events += 1;
    if (state.firstEventAtMs === null) state.firstEventAtMs = atMs;
    state.lastEventAtMs = atMs;
    const type = typeof evt.type === 'string' ? evt.type : 'sconosciuto';
    state.lastEventLabel = typeof evt.subtype === 'string' ? `${type}/${evt.subtype}` : type;
    if (type === 'rate_limit_event') {
      const info = evt.rate_limit_info && typeof evt.rate_limit_info === 'object' ? evt.rate_limit_info : {};
      const rateLimit = {
        atMs,
        status: typeof info.status === 'string' ? info.status : 'sconosciuto',
        kind: typeof info.rateLimitType === 'string' ? info.rateLimitType : 'sconosciuto',
      };
      // Keep a rejected beacon authoritative if a later informational event
      // says `allowed`; one rejected request in this process is still a true
      // usage-limit observation and must not be hidden by event ordering.
      if (state.rateLimit?.status !== 'rejected' || rateLimit.status === 'rejected') {
        state.rateLimit = rateLimit;
      }
    }
    if (evt.error === 'rate_limit'
        || (evt.error && typeof evt.error === 'object'
          && (evt.error.type === 'rate_limit' || evt.error.code === 'rate_limit' || Number(evt.error.status) === 429))) {
      state.explicitRateLimitError = true;
    }
    if (type === 'result') state.result = evt;
    if (type === 'assistant') absorbAssistantBlocks(evt);
  }

  /**
   * Raccoglie da un evento `assistant` cio' che, se la chiamata venisse uccisa
   * ora, sarebbe comunque contenuto utile gia' pagato.
   *
   * DUE CANALI, non uno. Con `--json-schema` il contenuto sta nell'`input` del
   * `tool_use` di `StructuredOutput`; senza schema sta nei blocchi `text`.
   * L'ultimo `tool_use` completo vince sui precedenti: il CLI rifiuta i
   * tentativi non conformi con un `tool_result` d'errore e il modello ritenta,
   * quindi il piu' recente e' anche il piu' vicino allo schema.
   *
   * Un blocco `tool_use` arriva sempre INTERO (il CLI lo emette a blocco
   * chiuso, non a delta), quindi `input` e' un oggetto gia' valido: e' questo
   * che rende il salvataggio sicuro invece che una scommessa su un JSON
   * troncato a meta'.
   */
  function absorbAssistantBlocks(evt) {
    const blocks = evt?.message?.content;
    if (!Array.isArray(blocks)) return;
    let newText = '';
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string') newText += b.text;
      if (b.type === 'tool_use' && b.name === CLAUDE_CLI_STRUCTURED_OUTPUT_TOOL && b.input && typeof b.input === 'object') {
        try {
          state.structured = JSON.stringify(b.input);
          state.structuredAttempts += 1;
        } catch { /* input ciclico: non salvabile, si tiene il precedente */ }
      }
    }
    if (!newText) return;
    // `message` e' un messaggio SDK completo: eventi successivi con lo stesso
    // id sono snapshot dello stesso messaggio e sostituiscono il segmento;
    // id diversi (o assenti) sono messaggi distinti e si concatenano. Usare
    // l'identita' evita l'ambigua euristica sul prefisso: due delta legittimi
    // "A" + "A final." non devono perdere la prima A.
    const messageId = typeof evt?.message?.id === 'string' ? evt.message.id : null;
    if (messageId && assistantTextSegmentById.has(messageId)) {
      assistantTextSegments[assistantTextSegmentById.get(messageId)] = newText;
    } else {
      if (messageId) assistantTextSegmentById.set(messageId, assistantTextSegments.length);
      assistantTextSegments.push(newText);
    }
    state.text = assistantTextSegments.join('');
  }

  return {
    state,
    /** Un chunk non e' una riga: si bufferizza e si taglia sui `\n`. */
    feed(chunk) {
      buffer += String(chunk);
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        absorbLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
      // Nessun `\n` trovato e il residuo ha superato il cap: si scarta come
      // riga illeggibile invece di continuare ad accumulare — vedi
      // CLAUDE_CLI_STREAM_LINE_CAP.
      if (buffer.length > CLAUDE_CLI_STREAM_LINE_CAP) {
        state.malformed += 1;
        buffer = '';
      }
    },
    /**
     * A processo chiuso il residuo senza `\n` e' una riga intera — e nei mock
     * dei test e' l'unica forma in cui il payload arriva mai.
     */
    end() {
      if (!buffer) return;
      const rest = buffer;
      buffer = '';
      absorbLine(rest);
    },
    /** Byte di una riga non ancora terminata: a timeout vale «stava scrivendo». */
    get pendingBytes() { return buffer.length; },
    /** L'evento `type:"result"`, o null se non e' mai arrivato. */
    get result() { return state.result; },
    /** True only for the CLI's explicit rejected usage-limit signal. */
    get rateLimitRejected() { return state.rateLimit?.status === 'rejected' || state.explicitRateLimitError; },
    /**
     * Il contenuto gia' arrivato, nella forma che il chiamante si aspetta da
     * `result.result` — o null se non c'e' niente da salvare.
     *
     * Serve al ramo di timeout: senza, una chiamata uccisa butta via TUTTO
     * l'output gia' generato (misurato in produzione: 110.868, 122.026,
     * 133.111 e 160.208 byte di stdout scartati in quattro timeout diversi).
     */
    salvage() {
      if (state.structured) {
        return { text: state.structured, source: `tool_use/${CLAUDE_CLI_STRUCTURED_OUTPUT_TOOL}`, attempts: state.structuredAttempts };
      }
      const t = state.text.trim();
      // Senza schema il canale e' il testo, che PUO' essere troncato a meta'
      // (i blocchi `text` arrivano a delta). Si salva solo se e' JSON intero,
      // oppure se ha una terminazione di frase riconoscibile: senza schema non
      // c'e' un "intero" da attendere, ma un frammento tagliato a meta' parola
      // dal SIGKILL non finisce quasi mai su punteggiatura terminale.
      if (!t) return null;
      if (/^[{[]/.test(t)) {
        try { JSON.parse(t); } catch { return null; }
      } else if (!CLAUDE_CLI_TEXT_SALVAGE_COMPLETE_RE.test(t)) {
        return null;
      }
      return { text: t, source: 'assistant/text', attempts: 0 };
    },
    /**
     * La frase che va nel messaggio d'errore. Sempre non vuota: anche «non e'
     * arrivato niente» e' un'informazione, ed e' quella che serviva.
     */
    describe() {
      if (state.events === 0) {
        return buffer.length
          ? ` — stream: nessun evento completo, ${buffer.length} byte di riga a meta' (il CLI aveva iniziato a scrivere)`
          : ' — stream: nessun evento (il CLI non ne ha scritto uno solo: si e\' fermato prima di partire)';
      }
      const parti = [
        `${state.events} ${state.events === 1 ? 'evento' : 'eventi'}`,
        `fermo dopo ${state.lastEventLabel} a ${state.lastEventAtMs}ms`,
      ];
      if (state.events > 1) parti.push(`primo evento a ${state.firstEventAtMs}ms`);
      if (buffer.length) parti.push(`${buffer.length} byte di riga a meta'`);
      if (state.malformed) parti.push(`${state.malformed} righe illeggibili`);
      parti.push(state.rateLimit
        ? `rate_limit_event a ${state.rateLimit.atMs}ms (status=${state.rateLimit.status}, tipo=${state.rateLimit.kind})`
        : 'nessun rate_limit_event');
      return ` — stream: ${parti.join(', ')}`;
    },

    /**
     * Cosa e' costata la chiamata, e DOVE — la meta' che `describe()` non
     * copre perche' non vive negli eventi ma nell'involucro `result`.
     *
     * Il CLI dichiara da solo la scomposizione che serve (campi verificati
     * eseguendolo, CLI 2.1.235): `ttft_ms` separa l'attesa dalla generazione,
     * `duration_api_ms` misura la chiamata al netto dell'avvio del processo,
     * `num_turns` dice se e' stato un giro solo, e `usage.output_tokens` con
     * `output_tokens_details.thinking_tokens` dice quanto di cio' che e' stato
     * generato era ragionamento e non articolo.
     *
     * Ogni campo e' opzionale per costruzione: i mock dei test emettono un
     * `{type:'result'}` minimo, e una riga che esplode sul campo assente
     * varrebbe meno di nessuna riga. Cio' che manca semplicemente non compare,
     * tranne `giri-schema`, che segue la stessa regola del `rate_limit_event`
     * in `describe()` — c'e' SEMPRE, perche' «uno solo» e «non lo guardavamo»
     * sono due letture diverse dello stesso silenzio.
     */
    describeCost() {
      const r = state.result;
      const u = (r && typeof r.usage === 'object' && r.usage) || {};
      const d = (typeof u.output_tokens_details === 'object' && u.output_tokens_details) || {};
      const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const parti = [];
      const ttft = num(r?.ttft_ms);
      if (ttft !== null) parti.push(`primo token a ${ttft}ms`);
      const api = num(r?.duration_api_ms);
      if (api !== null) parti.push(`api ${api}ms`);
      const turns = num(r?.num_turns);
      if (turns !== null) parti.push(`${turns} ${turns === 1 ? 'giro' : 'giri'}`);
      const out = num(u.output_tokens);
      if (out !== null) {
        const think = num(d.thinking_tokens);
        parti.push(`${out} token di output${think !== null ? ` (${think} di thinking)` : ''}`);
      }
      const inp = num(u.input_tokens);
      if (inp !== null) parti.push(`${inp} token di input`);
      parti.push(`${state.structuredAttempts} giri-schema`);
      return ` — costo: ${parti.join(', ')}`;
    },
  };
}

/**
 * Spawn the `claude` CLI with stdin closed (its default stdin-wait-then-read
 * behavior adds ~3s latency when nothing is piped in — confirmed via live
 * test) and a hard kill-timeout so a hung subprocess can't outlive the run.
 * On timeout, whatever stderr arrived before the kill is folded into the
 * rejection message (truncated) so the next incident isn't diagnostically
 * blind (T2, 2026-07-28).
 */
/**
 * L'ambiente del processo `claude`: quello del padre piu' il tetto al thinking.
 *
 * NON sovrascrive un valore gia' presente. E' la stessa regola che il ponte
 * Remote Config applica alle proprie variabili, e per la stessa ragione: chi
 * imposta `MAX_THINKING_TOKENS` in un workflow lo sta facendo apposta, e una
 * costante di libreria che glielo cancella e' un override invisibile.
 *
 * Esportata per il test: quale ambiente riceva il figlio non e' osservabile
 * dall'esterno senza spawnare un `claude` vero.
 */
export function claudeCliChildEnv(base = process.env) {
  const hasCodexBroker = Object.prototype.hasOwnProperty.call(base, 'CODEX_AUTH_BROKER_SOCKET');
  if (CLAUDE_CLI_MAX_THINKING_TOKENS === null
      && !hasCodexBroker) return base;
  const env = { ...base };
  // Claude has no need for the Codex broker endpoint. Do not let it inherit a
  // capability that is reserved for the parent fallback path.
  delete env.CODEX_AUTH_BROKER_SOCKET;
  if (CLAUDE_CLI_MAX_THINKING_TOKENS !== null
      && (base.MAX_THINKING_TOKENS === undefined || String(base.MAX_THINKING_TOKENS).trim() === '')) {
    env.MAX_THINKING_TOKENS = String(CLAUDE_CLI_MAX_THINKING_TOKENS);
  }
  return env;
}

async function _runClaudeCliProcess(args, timeoutMs) {
  const { spawn } = await _getChildProcessModule();
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(CLAUDE_CLI_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], env: claudeCliChildEnv() });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    // Il tracciatore parte con il processo, non con il primo byte: e' la
    // distanza fra lo spawn e il primo evento a dire se la CLI e' mai partita.
    const trace = createClaudeCliStreamTrace();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      // Include whatever stderr arrived before the kill — previously
      // discarded on timeout, which left every production incident
      // (T2 diagnosis, 2026-07-28) blind to whether the subprocess was
      // stuck on auth, context loading, or a genuine hang.
      //
      // …e ora anche quanto STDOUT era arrivato, che invece veniva buttato del
      // tutto. Il 2026-08-14 questo ramo e' scattato 10 volte su 10 nella run
      // 31823202761, sempre a 120000 ms esatti, e il messaggio diceva solo
      // «claude CLI timed out after 120000ms»: nessuno stderr (quindi il ramo
      // sopra taceva) e nessuna informazione su stdout. Indistinguibile fra un
      // processo che stava generando lentamente e uno che non ha mai scritto un
      // byte — e le due cose vogliono rimedi opposti.
      //
      // La distinzione conta perche' 120s NON sono pochi: misurato in locale con
      // gli stessi identici flag e un prompt da 10.211 token stimati, una
      // chiamata sana costa 24 secondi (exit 0, 1.925 token di output). Se il
      // prossimo incidente riporta bytes=0 la causa e' a monte della generazione
      // (auth, rete, avvio) e alzare il timeout sarebbe solo tempo sprecato; se
      // riporta un JSON troncato, allora si' che il floor e' stretto.
      const stderrExcerpt = stderr ? ` — stderr: ${stderr.slice(0, 300)}` : '';
      // Sempre presente, anche a zero: e' l'assenza di byte a essere il dato.
      // Un campo che compare solo quando c'e' qualcosa costringe chi legge a
      // distinguere «non e' arrivato niente» da «la diagnostica non c'era».
      const stdoutExcerpt = ` — stdout: ${stdout.length} bytes`
        + (stdout ? `: ${stdout.slice(0, 200)}` : ' (nessun byte scritto dal processo)');
      // …e ora anche DOVE si e' fermato, che e' la domanda a cui il conteggio
      // dei byte da solo non poteva rispondere: sotto `--output-format json` lo
      // stdout resta a 0 byte fino all'ultimo istante di una chiamata
      // perfettamente sana (8442ms su 8995ms, misurato), quindi «0 byte» non
      // era mai stata la prova di «non e' partita». Sotto `stream-json` lo e'.
      // Va per primo perche' e' il campo su cui si decide il prossimo rimedio.
      const streamExcerpt = trace.describe();
      const err = new Error(`claude CLI timed out after ${timeoutMs}ms${streamExcerpt}${stderrExcerpt}${stdoutExcerpt}`);
      err.name = 'TimeoutError';
      err.claudeCliUsageLimit = trace.rateLimitRejected === true;
      // Cio' che era gia' arrivato quando abbiamo ucciso il processo. Va
      // sull'errore e non in un resolve() perche' la decisione se un payload
      // parziale valga una risposta e' del chiamante, non del trasporto.
      err.claudeCliSalvage = trace.salvage();
      // Un SIGKILL nostro a scadenza di budget e' un guasto del CANALE, non un
      // giudizio sul modello: vedi il ramo che legge questo flag in callLLM.
      err.transportFault = true;
      reject(err);
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; trace.feed(d); });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // L'ultima riga puo' non avere il `\n`: senza questo flush il `result`
      // resterebbe nel buffer e ogni chiamata riuscita passerebbe per fallita.
      trace.end();
      resolve({ code, stdout, stderr, trace });
    });
  });
}

/** Attempts a Gemini reserve model gets when it answers «busy» or «too fast», whatever the caller asked for. */
const GEMINI_BUSY_ATTEMPTS = 4;
const _geminiBusyWaitMs = () => _envInt('GEMINI_BUSY_WAIT_MS', 15_000);

/** How long a per-minute 429 asks to wait, or 0 when the body is about a daily quota (or is not a 429). */
function _geminiMinuteWaitMs(status, raw) {
  if (status !== 429 || !/PerMinute/i.test(raw) || /PerDay/i.test(raw)) return 0;
  const asked = Number(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(raw)?.[1] ?? 60);
  return Math.min(65_000, Math.ceil(asked * 1000) + 1000);
}

/**
 * Call a single Gemini model with retry.
 * Returns the text content on success.
 */
async function _callGeminiRaw(model, messages, opts) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('GEMINI_API_KEY not set');

  // Convert OpenAI messages → Gemini format
  const systemParts = messages.filter((m) => m.role === 'system').map((m) => ({ text: m.content }));
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  // Gemini's schema-mode is server-enforced: when responseSchema is supplied
  // the model cannot omit required fields. We sanitize the schema first to
  // drop JSON-Schema keywords Gemini rejects (additionalProperties, oneOf, etc).
  // Gemini has its own response_schema syntax (Proto-style), so it uses a
  // dedicated allowlist entry below — but it still honors the AI_MODELS_SCHEMA_MODE
  // ops kill-switch via the same `shouldUseSchemaMode('Gemini', …)` check.
  const useGeminiSchema = !!opts.jsonSchema && shouldUseSchemaMode('Gemini', true, model);
  const geminiSchema = useGeminiSchema ? sanitizeSchemaForGemini(opts.jsonSchema.schema) : null;

  const body = {
    ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
    contents,
    generationConfig: {
      temperature: opts.temperature,
      maxOutputTokens: opts.maxTokens,
      ...((opts.jsonMode || useGeminiSchema) ? { responseMimeType: 'application/json' } : {}),
      ...(useGeminiSchema ? { responseSchema: geminiSchema } : {}),
    },
  };

  const endpoint = `${GEMINI_API_BASE}/${model}:generateContent?key=${apiKey}`;

  // Raised below when the reserve is only momentarily busy: callers that ask for one attempt per model
  // would otherwise drop the whole reserve on the first overloaded answer (run 51390828811).
  let attempts = opts.maxRetriesPerModel;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    _stats.calls++;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeout),
      });

      const raw = await res.text();

      if (!res.ok) {
        const minuteWaitMs = _geminiMinuteWaitMs(res.status, raw);
        const busyWaitMs = res.status === 503 ? attempt * _geminiBusyWaitMs() : minuteWaitMs;
        if (busyWaitMs > 0) attempts = Math.max(attempts, GEMINI_BUSY_ATTEMPTS);
        // Quota / rate-limit — mark exhausted if it looks permanent. A per-minute limit says «exceeded your
        // current quota» too, but it clears in seconds: it must not ban the model until midnight.
        if (!minuteWaitMs && isDailyLimitError(res.status, raw)) {
          if (_shouldRecordScore(opts)) {
            markModelExhausted(model, 'quota', '', { recordScore: opts.recordScore });
            _stats.exhausted++;
          }
          throw new Error(`[${model}] Daily quota reached`);
        }
        // Non-retryable client errors (unknown model, context too small)
        const nrc = classifyNonRetryableError(res.status, raw);
        if (nrc.nonRetryable) {
          // Learn the real size cap from `raw` while it's still untruncated —
          // see the matching call in _callOpenAICompatible for why. Gated like
          // markModelExhausted below — diagnostic-only callers (see
          // DEFAULT_OPTS.recordScore) must not teach the shared cascade a
          // runtime-learned cap either.
          if (opts.recordScore !== false) {
            _learnRequestTokenLimit(model, raw);
            if (nrc.reason === 'schema_unsupported' && useGeminiSchema) {
              _learnSchemaIncompatible(model);
            }
          }
          if (nrc.markExhausted && _shouldRecordScore(opts)) {
            // 'nonretryable', NOT the default 'quota': this is the Gemini twin
            // of the _callOpenAICompatible non-retryable branch, which already
            // labels correctly. Left at the default, a 404/unknown-model here
            // was persisted to the shared Firestore doc until midnight UTC as
            // if it were a daily quota — exactly the over-persistence #4073
            // removed (quota-only persist gate in _persistScoresToFirestore).
            // Review 🔴 on #4073.
            markModelExhausted(model, 'nonretryable', `HTTP ${res.status}`, { recordScore: opts.recordScore });
            _stats.exhausted++;
          }
          const err = new Error(`[${model}] HTTP ${res.status}: ${raw.slice(0, 300)}`);
          err.nonRetryable = true;
          throw err;
        }
        const pastDeadline = busyWaitMs > 0 && Date.now() + busyWaitMs >= (_finiteDeadlineMs(opts) ?? Infinity);
        if (isRetryableError(res.status, raw) && attempt < attempts && !pastDeadline) {
          _stats.retries++;
          if (res.status === 429) {
            const cooldownOutcome = cooldownProvider(PROVIDER.GEMINI);
            if (cooldownOutcome === 'created') _stats.providerCooldowns++;
          }
          // Respect Retry-After header if present (capped at 2 minutes).
          const retryAfterMs = parseRetryAfter(res);
          const waitMs = Math.max(attempt * opts.backoffMs, retryAfterMs, busyWaitMs);
          console.warn(`⚠️  [${model}] ${res.status} retry ${attempt}/${attempts} — wait ${waitMs}ms`);
          await sleep(waitMs);
          continue;
        }
        throw new Error(`[${model}] HTTP ${res.status}: ${raw.slice(0, 300)}`);
      }

      // Parse response — skip "thought" parts. A malformed HTTP-200 payload
      // is a content failure and participates in the model breaker.
      let data;
      try {
        data = JSON.parse(raw);
      } catch (error) {
        error.contentFailure = true;
        throw error;
      }
      const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text && !p.thought)?.text || '';
      if (!text) {
        if (attempt < opts.maxRetriesPerModel) {
          _stats.retries++;
          console.warn(`⚠️  [${model}] Empty response, retry ${attempt}/${opts.maxRetriesPerModel}`);
          await sleep(attempt * 1200);
          continue;
        }
        const error = new Error(`[${model}] Empty response after ${opts.maxRetriesPerModel} attempts`);
        error.contentFailure = true;
        throw error;
      }

      _stats.successes++;
      return text;
    } catch (e) {
      if (e.message?.includes('Daily quota')) throw e;
      if (e.nonRetryable) throw e;
      if (e.contentFailure) throw e;
      if (attempt >= opts.maxRetriesPerModel) throw e;
      // Timeout errors: never retry within this call — see matching comment in
      // _callOpenAICompatible (same rationale, sibling pattern kept in sync).
      const isTimeout = e.name === 'AbortError' || e.name === 'TimeoutError' || /timeout|aborted/i.test(e.message || '');
      if (isTimeout) throw e;
      // Keep the Gemini transport loop aligned with OpenAI-compatible
      // providers: an unreachable host is handled by the outer provider
      // breaker, not retried for every model in the chain.
      const unreachableCode = classifyHostUnreachable(e);
      if (unreachableCode) {
        try { e.hostUnreachable = unreachableCode; } catch { /* frozen error */ }
        throw e;
      }
      _stats.retries++;
      const waitMs = attempt * opts.backoffMs;
      console.warn(`⚠️  [${model}] Error retry ${attempt}/${opts.maxRetriesPerModel}: ${e.message?.slice(0, 150)}`);
      await sleep(waitMs);
    }
  }
  throw new Error(`[${model}] Exhausted after ${opts.maxRetriesPerModel} attempts`);
}

// ── Model routing ────────────────────────────────────────────

/**
 * Grace added on top of the computed worst case when the caller did not provide
 * an absolute deadline, so the provider's OWN abort (AbortSignal.timeout /
 * claude-CLI SIGKILL timer) always gets the first shot at ending the call — the
 * hard cap below is the backstop for when it doesn't. A caller deadline is
 * authoritative and the cap must not outlive it.
 */
const HARD_CALL_CAP_GRACE_MS = 60_000;

/**
 * Absolute wall-clock ceiling for ONE _callModel invocation, in ms.
 *
 * Every provider already sets its own per-request timeout (AbortSignal.timeout
 * in the fetch callers, a SIGKILL timer in _runClaudeCliProcess), and callLLM
 * re-checks opts.deadlineMs BETWEEN models. Run 30436268314 proved that is not
 * enough: a single call hung 3h36m (08:54:32 → cancelled at 12:30) with ZERO
 * log output — no per-model failure line, no fallback line, no deadline abort —
 * i.e. neither the 90s AbortSignal nor the 55min run deadline ever fired. The
 * between-models deadline check cannot help while one call is in flight, and an
 * in-request signal cannot help if the provider (or a starved/frozen runner)
 * never lets it fire. This cap sits OUTSIDE the call and is the only in-process
 * guard that survives that failure mode; the workflow's `timeout` wrapper in
 * generate-article.yml covers the case where even this timer never fires.
 *
 * Sized to the worst LEGITIMATE case so it never truncates a healthy call: each
 * of the maxRetriesPerModel attempts may burn its full per-request timeout AND
 * a capped Retry-After wait, doubled for headroom, plus grace. For the article
 * generator (timeout 90s, maxRetriesPerModel 2) that is 15min — comfortably
 * above the slowest observed successful call (507s, run 30420300910) and three
 * orders of magnitude below the incident. Providers that legitimately run long
 * (local CPU inference, claude CLI cold start) are sized off their own floors.
 * Finally clamped to the caller's remaining wall-clock budget when it supplied
 * one: nothing should outlive the deadline its caller already declared.
 */
function _hardCallCapMs(model, opts) {
  const provider = getProvider(model);
  let base = Math.max(opts?.timeout || 0, 30_000);
  // Mirror the per-provider timeout ceilings _callLocal / _callClaudeCli can
  // grow to, otherwise the cap would fire before their own timeout ever
  // could. LOCAL: dimensionato sul MASSIMO che _callLocal puo' concedersi
  // (LOCAL_LLM_MAX_TIMEOUT_MS), non sul floor — stessa correzione applicata a
  // CLAUDE_CLI sotto, sizarlo sul floor lascerebbe il backstop sotto il
  // timeout che deve fare da backstop quando la quota supera il floor.
  if (provider === PROVIDER.LOCAL) base = Math.max(base, LOCAL_LLM_MAX_TIMEOUT_MS);
  // CLAUDE_CLI: dimensionato sul MASSIMO che _callClaudeCli puo' concedersi,
  // non sul minimo. Da quando il timeout cresce dentro l'allowance residua
  // (vedi CLAUDE_CLI_ALLOWANCE_SHARE) una chiamata puo' legittimamente durare
  // fino a CLAUDE_CLI_MAX_TIMEOUT_MS: sizarlo sul minimo lascerebbe il backstop
  // sotto il timeout che deve fare da backstop, cioe' il cap scatterebbe per
  // primo su ogni chiamata lunga — esattamente il fallimento che il commento
  // qui sopra («otherwise the cap would fire before their own timeout ever
  // could») esiste per prevenire.
  else if (provider === PROVIDER.CLAUDE_CLI) base = Math.max(base, CLAUDE_CLI_MAX_TIMEOUT_MS);
  else if (provider === PROVIDER.CODEX_CLI) base = Math.max(base, CODEX_CLI_MAX_TIMEOUT_MS);
  const attempts = Math.max(1, opts?.maxRetriesPerModel || 1);
  let cap = attempts * (base + MAX_RETRY_AFTER_MS) * 2 + HARD_CALL_CAP_GRACE_MS;
  const deadlineMs = _finiteDeadlineMs(opts);
  if (deadlineMs !== undefined) {
    const remaining = deadlineMs - Date.now();
    // An absolute caller deadline is a hard boundary. The grace above is only
    // for calls without one: adding it here lets an in-flight provider survive
    // past the run deadline and leaves the external workflow kill to collect
    // the unfinished attempt. Keep one millisecond for an already-expired
    // deadline so the Promise.race still takes its normal timeout path.
    cap = Math.min(cap, Math.max(1, remaining));
  }
  return cap;
}

/**
 * Interval between in-flight heartbeat lines. A call that outlives one interval
 * prints which model it is waiting on and for how long — run 30436268314 was
 * undiagnosable precisely because 3h36m of silence named no model. Silence that
 * persists even with this heartbeat installed is itself the diagnosis: the
 * event loop is blocked (frozen/starved runner), not an await hanging on I/O.
 */
const HARD_CALL_HEARTBEAT_MS = 60_000;

/**
 * Route a model call to the correct provider, under a hard wall-clock cap.
 *
 * Deliberately the single choke point (both public entry points — callLLM's
 * cascade and callSingleModel — route through here), so no caller can acquire
 * an uncapped model call by construction.
 */
function _callModel(model, messages, opts) {
  // Adaptive ceiling (see ADAPTIVE_TIMEOUT_* above): narrow the caller's
  // per-request timeout to what THIS model has been observed to need, but only
  // on real evidence and never below the floor. `_hardCallCapMs` is sized off
  // the same (possibly narrowed) opts on purpose — it is the backstop for when
  // the per-request abort does not fire, so it must stay above it, not above a
  // number we no longer use.
  const effOpts = _withAdaptiveTimeout(model, opts);
  const clamped = (effOpts?.timeout || 0) < (opts?.timeout || 0);
  const capMs = _hardCallCapMs(model, effOpts || {});
  const started = Date.now();
  let heartbeat;
  let capTimer;
  let raceSettled = false;
  const call = (async () => _routeModelCall(model, messages, effOpts))();
  const capped = new Promise((_resolve, reject) => {
    // Let the provider install its own timeout before arming an equal absolute
    // deadline. Otherwise the cap timer can win the same-deadline race and
    // discard provider diagnostics (including Claude stderr).
    queueMicrotask(() => {
      if (raceSettled) return;
      capTimer = setTimeout(() => {
        const err = new Error(
          `[${model}] hard cap: no response after ${Math.round(capMs / 1000)}s (provider timeout never fired) — abandoning call`,
        );
        // Named so the existing timeout branches (retry suppression in the
        // provider callers, the timeout circuit-breaker in callLLM's catch)
        // classify it exactly as they classify a provider-side abort.
        err.name = 'TimeoutError';
        reject(err);
      }, capMs);
      capTimer.unref?.();
    });
  });
  heartbeat = setInterval(() => {
    console.warn(`⏳ [${model}] in-flight ${Math.round((Date.now() - started) / 1000)}s (hard cap ${Math.round(capMs / 1000)}s)`);
  }, HARD_CALL_HEARTBEAT_MS);
  heartbeat.unref?.();
  // The abandoned call keeps running until its own socket/subprocess gives up;
  // swallow its eventual settlement so it can never surface as an
  // unhandledRejection after the cascade has already moved on.
  call.catch(() => {});
  return Promise.race([call, capped]).then(
    (result) => {
      // Only SUCCESSFUL calls feed the ceiling: a failure's duration says
      // nothing about how long this model needs to answer. The span measured
      // is the whole _callModel, so a success that arrived after an in-call
      // 429 retry + backoff counts its wait too — that inflates the observed
      // maximum, which WIDENS the ceiling. The error is deliberately on the
      // permissive side; a narrower one would ban healthy calls.
      _recordCallLatency(model, Date.now() - started);
      return result;
    },
    (err) => {
      // Tag a timeout that fired under a ceiling WE narrowed, so the circuit
      // breaker in callLLM can decline to ban the model on our own guess the
      // first time. Untagged timeouts (the caller's own number ran out) keep
      // the pre-existing behaviour exactly.
      if (clamped && _isTimeoutError(err)) {
        // Some abort errors arrive as host objects (DOMException); a frozen or
        // sealed one must not turn a timeout into a different exception.
        try {
          err.adaptiveTimeoutClamped = true;
          err.adaptiveTimeoutMs = effOpts?.timeout;
        } catch { /* untaggable — falls back to the pre-existing behaviour */ }
      }
      throw err;
    },
  ).finally(() => {
    raceSettled = true;
    clearTimeout(capTimer);
    clearInterval(heartbeat);
  });
}

/** Is this error the timeout class the retry loops and the breaker recognise? */
function _isTimeoutError(e) {
  return e?.name === 'AbortError' || e?.name === 'TimeoutError' || /timeout|aborted/i.test(e?.message || '');
}

/**
 * Return `opts` with its per-request timeout narrowed to what `model` has
 * earned, or `opts` untouched when the evidence is thin, the caller asked for
 * nothing, or the model is a last-resort tier (whose own floors mean "fast so
 * far" is not a promise it makes — see `_callLocal` / `_callClaudeCli`).
 */
function _withAdaptiveTimeout(model, opts) {
  if (!opts?.timeout || _isLastResortProvider(model)) return opts;
  const eff = computeAdaptiveTimeoutMs(_callLatency.get(model), opts.timeout);
  if (eff >= opts.timeout) return opts;
  return { ...opts, timeout: eff };
}

/** Route a model call to the correct provider */
function _routeModelCall(model, messages, opts) {
  const provider = getProvider(model);
  switch (provider) {
    case PROVIDER.GITHUB:      return _callGitHub(model, messages, opts);
    case PROVIDER.GEMINI:      return _callGeminiRaw(model, messages, opts);
    case PROVIDER.GROQ:        return _callGroq(model, messages, opts);
    case PROVIDER.OPENROUTER:  return _callOpenRouter(model, messages, opts);
    case PROVIDER.CEREBRAS:    return _callCerebras(model, messages, opts);
    case PROVIDER.TOGETHER:    return _callTogether(model, messages, opts);
    case PROVIDER.FIREWORKS:   return _callFireworks(model, messages, opts);
    case PROVIDER.NVIDIA:      return _callNvidia(model, messages, opts);
    case PROVIDER.HUGGINGFACE: return _callHuggingFace(model, messages, opts);
    case PROVIDER.SAMBANOVA:   return _callSambaNova(model, messages, opts);
    case PROVIDER.COHERE:      return _callCohere(model, messages, opts);
    case PROVIDER.CLOUDFLARE:  return _callCloudflare(model, messages, opts);
    case PROVIDER.MISTRAL:     return _callMistral(model, messages, opts);
    case PROVIDER.CODESTRAL:   return _callCodestral(model, messages, opts);
    case PROVIDER.CHUTES:      return _callChutes(model, messages, opts);
    case PROVIDER.ZAI:         return _callZai(model, messages, opts);
    case PROVIDER.LOCAL:       return _callLocal(model, messages, opts);
    case PROVIDER.CODEX_CLI:   return _callCodexCli(messages, opts);
    case PROVIDER.CLAUDE_CLI:  return _callClaudeCli(model, messages, opts);
    case PROVIDER.OMNIROUTE:   return _callOmniRoute(model, messages, opts);
    default: throw new Error(`[${model}] Unknown provider: ${provider}`);
  }
}

// ── Public API ───────────────────────────────────────────────

/**
 * Call a specific model directly (no fallback chain).
 * Useful when you need a specific model for a task.
 *
 * @param {Array<{role: string, content: string}>} messages — OpenAI-format messages
 * @param {object} opts — Options
 * @param {string} opts.model — Model ID (e.g. AI_MODELS.GPT4O)
 * @param {number} [opts.temperature=0.2]
 * @param {number} [opts.maxTokens=4096]
 * @param {boolean} [opts.jsonMode=false]
 * @param {number} [opts.timeout=30000]
 * @param {number} [opts.maxRetriesPerModel=5]
 * @param {number} [opts.backoffMs=2500]
 * @returns {Promise<string>} — Text content from the model
 */
export async function callSingleModel(messages, opts = {}) {
  const o = _normalizeDeadlineOptions({ ...DEFAULT_OPTS, ...opts });
  o.recordScore = coerceRecordScore(o.recordScore);
  const model = o.model || AI_MODELS.GPT4O;

  // A direct caller has no fallback loop around this function. Once the
  // primary Codex lane has opened its run-local circuit, reject before
  // `_callModel` so a later translation field cannot spend another broker
  // request on the same timeout/quota/auth failure; its caller can then move
  // to the historical provider tier immediately.
  if (getProvider(model) === PROVIDER.CODEX_CLI && _codexPrimaryCircuitOpen) {
    throw new Error(`[${model}] skipped — ${_codexPrimaryCircuitReasonFor(PROVIDER.CODEX_CLI)}`);
  }

  if (_shouldSkipExhausted(model)) {
    throw new Error(`[${model}] Model is exhausted for this run`);
  }

  try {
    return await _callModel(model, messages, o);
  } catch (error) {
    if (getProvider(model) === PROVIDER.CODEX_CLI) _tripCodexPrimaryCircuit(error);
    throw error;
  }
}

/**
 * Call an LLM with automatic fallback chain + scored model selection.
 *
 * The chain is dynamically re-sorted by each model's accumulated score
 * before every call. Models that succeed gain score and float to the top;
 * models that fail lose score and sink to the bottom. This avoids
 * repeatedly trying a model that has been failing (e.g. rate-limited or
 * down), which would slow down the entire crawl.
 *
 * Scores are persisted to Firestore (`ai_model_scores` collection) so
 * all workflows share live model intelligence. If Firestore is unavailable,
 * scoring falls back to in-memory only.
 *
 * On first call, automatically initializes the Firestore score store
 * (if not already initialized via `initScoreStore()`).
 *
 * For each model:
 * 1. If model is exhausted (daily limit), skip it
 * 2. If API key for provider is missing, skip it
 * 3. Try up to `maxRetriesPerModel` times
 * 4. On success, record success score (+2) and return
 * 5. On failure, record failure score (-3/-10/-50) and move to next model
 *
 * Default chain: Codex Luna Max via the action-owned OAuth broker, followed by
 * the previous GitHub Models/Gemini/Groq/OpenRouter/NVIDIA/Cohere/Cloudflare/Z.AI
 * order. If the broker is unavailable or its in-run circuit opens, Codex is
 * removed and that previous order is used immediately.
 * Initial order is quality-based (best first), but dynamically adapts as the
 * run progresses based on actual success/failure patterns.
 *
 * @param {Array<{role: string, content: string}>} messages — OpenAI-format messages
 * @param {object} opts — Options (same as callSingleModel, plus `chain`)
 * @param {string} [opts.model] — Starting model (overrides chain start)
 * @param {string[]} [opts.chain] — Custom fallback chain
 * @param {string[]} [opts.excludeModels] — Models to leave out of THIS call's
 *   chain (after sort and preference), e.g. the model whose HTTP-200 answer the
 *   caller just rejected. Ignored under AI_MODELS_FORCE_CHAIN and when it would
 *   leave the chain empty; disables the response cache for the call.
 * @returns {Promise<string>} — Text content from whichever model succeeded
 */
export async function callLLM(messages, opts = {}) {
  const o = _normalizeDeadlineOptions({ ...DEFAULT_OPTS, ...opts });
  const deadlineMs = _finiteDeadlineMs(o);
  o.recordScore = coerceRecordScore(o.recordScore);

  // Auto-init score store on first call (no-op if already initialized). Pass
  // the caller's score policy through discovery too: stale-provider pruning
  // is an availability decision that must remain in-process, but diagnostic
  // calls must not write that decision to the shared ledger.
  if (!_storeInitialized) {
    await initScoreStore({ recordScore: o.recordScore });
  }

  // Opt-in response cache: reuse identical deterministic prompts within the run
  // (e.g. fact-check re-checking an unchanged article body across regeneration
  // attempts). A hit avoids the entire fallback cascade — the dominant intra-run
  // burn — at zero risk, since the key includes the full prompt + model + params.
  // Una chiamata che esclude dei modelli sta ritentando DOPO aver rigettato una
  // risposta: rispondere dalla cache potrebbe restituire proprio quella.
  const _excludedModels = Array.isArray(o.excludeModels)
    ? [...new Set(o.excludeModels.filter((m) => typeof m === 'string' && m))]
    : [];
  const _cacheOn = o.cache === true && _excludedModels.length === 0;
  let _cacheKey = null;
  if (_cacheOn) {
    _cacheKey = _responseCacheKey(messages, o);
    const hit = _responseCache.get(_cacheKey);
    if (hit !== undefined) {
      _stats.cacheHits++;
      if (o.modelUsedRef && typeof o.modelUsedRef === 'object') o.modelUsedRef.model = 'cache';
      return hit;
    }
  }

  const usesDefaultChain = !o.chain;
  let chain = o.chain || [...DEFAULT_CHAIN];
  // A workflow that cannot provision the broker degrades to the previous
  // provider order without emitting one missing-key row per call. Explicit
  // chains retain Codex so purpose-specific callers keep their declared
  // preflight/fallback semantics.
  if (usesDefaultChain && !isCodexCliPrimaryEnabled()) {
    chain = chain.filter((m) => m !== AI_MODELS.CODEX_CLI_PRIMARY);
  }

  // Diagnostic override: AI_MODELS_FORCE_CHAIN=local/fallback,gemini-flash-latest
  // pins the chain to exactly these models (in order), bypassing DEFAULT_CHAIN,
  // the o.model start-point, and score sorting. Lets ops validate/measure a
  // specific provider (e.g. the local fallback) on demand without waiting for the
  // remote pool to exhaust. Unknown ids are dropped; empty result → ignore override.
  //
  // `opts.bypassForceChain` exempts a call from the override. The fact-check sets
  // it so that forcing generation onto the local model does NOT also drag the
  // independent verification models onto it — otherwise the model would grade its
  // own output (circular self-consensus) and a forced run could publish unchecked
  // content. With the exemption, generation=local + fact-check=real remote gate.
  const _forceChainRaw = (process.env.AI_MODELS_FORCE_CHAIN || '').trim();
  const _forcedChain = (_forceChainRaw && !o.bypassForceChain)
    ? _forceChainRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  if (_forcedChain.length) {
    console.warn(`🔧 [ai-models] AI_MODELS_FORCE_CHAIN active — chain pinned to: ${_forcedChain.join(' → ')}`);
    chain = _forcedChain;
  }

  // If a specific model is requested, start the chain from that model.
  // Skipped under a forced chain — the override owns the order verbatim.
  if (o.model && !_forcedChain.length) {
    const idx = chain.indexOf(o.model);
    if (idx > 0) {
      chain = chain.slice(idx);
    } else if (idx < 0) {
      // Requested model not in chain — prepend it, keep chain as fallback
      chain = [o.model, ...chain.filter((m) => m !== o.model)];
    }
  }

  // Sort by reliability — lifetime success rate first, decayed score second.
  // The initial call uses DEFAULT_CHAIN order (no history, then score 0).
  // A forced chain keeps its explicit order (no score reshuffle, no preference
  // reorder — the override owns the order verbatim, same as the o.model
  // skip above).
  if (!_forcedChain.length) {
    chain = sortChainByScore(chain);
    // La preferenza DOPO il sort: e' l'unico punto in cui un modello con
    // punteggio negativo puo' comunque uscire primo. Si attiva solo su
    // `opts.prefer` o sull'opt-in esplicito `AI_MODELS_PREFER` — mai da un
    // default, che e' vuoto. Vedi il blocco di commento su applyModelsPrefer.
    chain = applyModelsPrefer(chain, o.prefer);
    // Codex is the owner-approved primary for the default and purpose chains.
    // Explicit chains remain caller-authoritative (diagnostic pins and the
    // legacy Claude usage-limit -> Codex fallback rely on that contract).
    // Apply the promotion before excludeModels so the independent second
    // opinion can explicitly remove Codex.
    if (usesDefaultChain) chain = _routeCodexPrimaryFirst(_withGeminiReserve(chain));
    // Esclusione per-chiamata, DOPO sort e preferenza: un chiamante che ha
    // appena rigettato la risposta HTTP 200 di un modello (selezione headline:
    // prosa di ragionamento invece del JSON) ritenta sugli altri, invece di
    // tornare sullo stesso che il tasso di successo storico rimette primo.
    // Non tronca a vuoto: se toglierebbe tutto, la catena resta com'era.
    if (_excludedModels.length) {
      const remaining = chain.filter((m) => !_excludedModels.includes(m));
      if (remaining.length) chain = remaining;
    }
  }

  const errors = [];
  // Every pre-flight rejection caused by the INPUT size, as { reqLimit, estTokens }.
  // Kept separate from `errors` (free text, only ever regex-tallied by
  // classifyExhaustionCause) because it is the one failure class a caller can
  // actually act on: see the err.retryRequestTokenBudget block at the throw.
  const inputCapSkips = [];

  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];

    // Optional caller-supplied wall-clock deadline (absolute epoch ms). Lets a
    // caller with its own overall time budget (e.g. create-article.mjs's
    // RUN_WALL_BUDGET_MS) bail out of a single cascade walk early instead of
    // unconditionally trying every remaining model in chain. Closes a gap
    // where a budget checked only *between* calls to callLLM() never fires
    // because one call itself walks the whole ~180-model chain — run
    // 28611052353: a single such walk alone consumed most of a 109min run
    // before any between-call check got a chance to run. No-op unless the
    // caller opts in via opts.deadlineMs.
    if (deadlineMs !== undefined && Date.now() > deadlineMs) {
      // Wording matters: classifyExhaustionCause()'s transientRe (below) keys off
      // "timeout"/"aborted" to bucket a cascade's errors as transient (recoverable
      // next run) vs persistent (needs intervention). A budget-exhaustion skip is
      // transient by nature, but the original "aborting" (present tense) matched
      // neither regex — when this is the *only* error (deadline already past at
      // i===0, exactly the case this fix targets), that left the cascade
      // unclassified, so create-article.mjs's catch-all treated it as a hard
      // failure (exit 1) instead of a graceful defer. Fixed per PR #3307 review.
      errors.push(`${model}: skipped — wall-clock deadline exceeded (timeout), aborted remaining chain (${chain.length - i} models left)`);
      break;
    }

    // Skip exhausted models. Log each exhausted model at most once per process
    // to avoid log floods like "[mistral/nemo] Skipped — exhausted" repeated
    // 300+ times in a single run (one per fallback attempt × per fact-check
    // retry × per generation retry).
    if (_shouldSkipExhausted(model)) {
      const cause = _exhaustSkipCause(model);
      if (!_exhaustedLogged.has(model)) {
        console.warn(`⏭️  [${model}] Skipped — exhausted (${cause}, future hits silenced)`);
        _exhaustedLogged.add(model);
      }
      // Record the skip reason so the aggregate "All AI models failed … Errors:"
      // message is never empty when every candidate is skipped pre-flight (e.g.
      // a single-model chain whose only model is exhausted, as in the smoke
      // test). Without this the harness surfaces a blank cause — undiagnosable.
      //
      // The cause is the RECORDED one, not a fixed disjunction: see
      // _exhaustSkipCause for why naming it wrong here turned a persistent-fault
      // run into a green deferral 60+ times on 2026-08-14.
      errors.push(`${model}: skipped — exhausted (${cause})`);
      _recordLastResortSkip(model, `exhausted (${cause})`);
      continue;
    }

    // Skip models whose provider is cooling down (recent 429 or unreachable
    // host). Was silent
    // (errors.push only) until run 30333856358's investigation — a whole
    // last-resort tier stuck in cooldown left zero trace unless the entire
    // chain also failed. Logged once per model+cause (see _logPreflightSkipOnce).
    const provider = getProvider(model);
    // Un servizio ritirato non e' un membro del roster: lo si salta PRIMA dei
    // controlli su cooldown e tetto di input, e senza una riga in `errors`,
    // cosi' non vota nella classificazione transitorio/persistente e non detta
    // il budget di token (vedi isGitHubModelsRetiredResponse).
    if (_githubModelsRetired && provider === PROVIDER.GITHUB) {
      _logPreflightSkipOnce(model, 'availability', 'GitHub Models retired (2026-07-30)');
      continue;
    }
    if (isProviderCoolingDown(provider)) {
      const skipPhrase = providerCooldownSkipPhrase(provider);
      _logPreflightSkipOnce(model, 'cooldown', `provider ${provider} ${skipPhrase}`);
      errors.push(`${model}: skipped — provider ${provider} ${skipPhrase}`);
      _recordLastResortSkip(model, 'provider cooling down');
      continue;
    }

    // Skip models without API keys. Distinguish the two reasons isModelAvailable
    // returns false (missing key vs already-exhausted) so the output is actionable.
    // Also was silent pre-flight — see cooldown comment above.
    if (!isModelAvailable(model)) {
      const reason = getApiKeyForProvider(provider)
        ? 'exhausted'
        : _codexBrokerGoneReason(provider)
          || _codexPrimaryCircuitReasonFor(provider)
          || `no API key for provider ${provider}`;
      _logPreflightSkipOnce(model, 'availability', reason);
      errors.push(`${model}: skipped — ${reason}`);
      _recordLastResortSkip(model, reason);
      continue;
    }

    // Skip models whose max output token limit is below the requested maxTokens.
    // This avoids wasting API calls that will fail with "max tokens must be less than" errors.
    // Also was silent pre-flight — see cooldown comment above.
    const apiModelId = getApiModelId(model);
    const modelLimit = MODEL_MAX_OUTPUT_TOKENS[apiModelId];
    if (modelLimit && o.maxTokens > modelLimit) {
      _logPreflightSkipOnce(model, 'maxOutput', `model max output ${modelLimit} < requested maxTokens ${o.maxTokens}`);
      errors.push(`${model}: skipped — model max output ${modelLimit} < requested maxTokens ${o.maxTokens}`);
      _recordLastResortSkip(model, 'max output token limit');
      continue;
    }

    // Skip models whose REQUEST (input) token cap is below the estimated prompt
    // size. Without this, models like o1 / gpt-5-mini / Phi-4 get tried with a
    // payload they cannot fit and return HTTP 413, burning a retry slot for
    // every fallback. Three sources, tightest known bound wins: hand-curated
    // MODEL_MAX_REQUEST_TOKENS, runtime-learned _learnedRequestTokenLimits
    // (parsed straight out of a prior 413/400 body — see
    // _learnRequestTokenLimit — and persisted across runs via Firestore, so
    // providers nobody has hardcoded yet still get caught after their first
    // failure), and the provider-wide DEFAULT_REQUEST_TOKENS_BY_PROVIDER.
    //
    // Il `Math.min` sulle tre fonti vive ora in getDeclaredRequestTokenLimit(),
    // esportata: un chiamante deve poter chiedere «questo modello ha un tetto?»
    // PRIMA di costruire il prompt, e la risposta deve venire da questa stessa
    // funzione — non da una copia che scivola.
    const reqLimit = getDeclaredRequestTokenLimit(model);
    if (reqLimit) {
      // `provider` + `model` make the jsonSchema term match the body this
      // model will actually receive: providers outside shouldUseSchemaMode()
      // get `json_object`, not the serialized schema, so charging them for it
      // skipped models whose real request fit under reqLimit.
      const estTokens = estimateRequestTokens(messages, o, provider, model);
      if (estTokens > reqLimit) {
        // One-line log per skip so ops can see the cascade in the workflow output
        console.warn(`⏭️  [${model}] Skipped — request would exceed ${reqLimit}-token limit (estimated ${estTokens})`);
        errors.push(`${model}: skipped — request ~${estTokens} tokens exceeds ${reqLimit}-token input cap`);
        _recordLastResortSkip(model, 'request token limit');
        // Remember the budget this model would have accepted. The cascade can
        // only ever SKIP an oversized payload — it has no way to shrink one —
        // so unless the numbers survive to the throw, the caller learns "too
        // big" without learning "by how much" and retries the identical
        // `messages` array. See the throw site below.
        inputCapSkips.push({ reqLimit, estTokens });
        continue;
      }
    }

    // Per-run call CAP on claude-cli/* (CLAUDE_CLI_MAX_CALLS_PER_RUN, default
    // 25, see its doc comment) — safety net now that AI_COMPETING_TIERS lets
    // this tier compete as freely as any tier-0 model, and it shares the same
    // Max-subscription quota as pr-review-loop.yml/issue-fix.yml. Checked
    // AFTER every other pre-flight skip (so a model that would've been
    // skipped anyway doesn't burn cap budget) and BEFORE the actual call so
    // the counter only tracks real attempts.
    if (provider === PROVIDER.CLAUDE_CLI) {
      const cap = _getClaudeCliMaxCallsPerRun();
      // Il confronto passa da `isPerRunCallCapReached`, non da un `>=` scritto
      // qui: e' la stessa funzione che i chiamanti interrogano PRIMA di
      // costruire il prompt, e due copie della soglia divergerebbero senza che
      // niente lo dica. Vedi il commento della funzione.
      if (isPerRunCallCapReached(model)) {
        _logPreflightSkipOnce(model, 'claudeCliCap', `claude-cli call cap reached (${cap}/run, CLAUDE_CLI_MAX_CALLS_PER_RUN)`);
        errors.push(`${model}: skipped — claude-cli call cap reached (${cap}/run)`);
        _recordLastResortSkip(model, 'claude-cli call cap reached');
        continue;
      }
      _claudeCliCallsThisRun++;
    }

    try {
      if (i > 0) {
        _stats.fallbacks++;
        console.warn(`🔄 Falling back to ${model} (score: ${_modelScores.get(model) || 0})...`);
      }

      // Keep the requested model separate from the model that actually
      // answered. The Claude→Codex path is still entered through Claude's
      // provider, but a successful replacement must credit Codex and expose
      // that identity to downstream content validation.
      const callModelRef = { model, provider };
      const callOpts = { ...o, modelUsedRef: callModelRef };
      const result = await _callModel(model, messages, callOpts);
      const servedModel = callModelRef.model || model;
      const servedViaCodex = callModelRef.indirectFallback === true
        && servedModel === CODEX_FALLBACK_MODEL;

      // ✅ Success — boost this model's score so it stays near the top. The
      // writer owns the recordScore gate so in-process callers cannot bypass
      // it accidentally.
      recordModelSuccess(servedModel, { recordScore: o.recordScore });
      if (!servedViaCodex) {
        _consecutive429.delete(model); // FRO-325: reset 429 counter on success
        _resolverFlapCounts.delete(_flapKeyFor(model, provider, null));
        _clampedTimeouts.delete(model); // an answer clears the adaptive-ceiling doubt
        if (coerceRecordScore(o.recordScore)) {
          _consecutiveModelFailures.delete(model);
          _providerFailedModels.delete(provider);
        }
        _recordLastResortOutcome(model, 'served');
        if (provider === PROVIDER.CLAUDE_CLI) _claudeCliConsecutiveTimeouts = 0;
        if (provider === PROVIDER.OMNIROUTE) _omniRouteConsecutiveFailures = 0;
      }

      if (i > 0) {
        console.warn(`✅ Fallback to ${servedModel} succeeded (score → ${_modelScores.get(servedModel) || 0})`);
      }
      // Surface the model used to the caller (out-param) so downstream
      // validation can penalize this specific model if the payload turns
      // out to be malformed despite the HTTP 200 response.
      if (o.modelUsedRef && typeof o.modelUsedRef === 'object') {
        Object.assign(o.modelUsedRef, callModelRef);
        o.modelUsedRef.model = servedModel;
      }
      if (_cacheOn && _cacheKey !== null && !_isLastResortProvider(servedModel)) {
        if (_responseCache.size >= RESPONSE_CACHE_MAX) {
          const oldest = _responseCache.keys().next().value;
          if (oldest !== undefined) _responseCache.delete(oldest);
        }
        // Store under a key that reflects the model that ACTUALLY answered —
        // not necessarily o.model, since o.model only sets the fallback
        // chain's start point and a failure there cascades to the next model
        // in the chain (#3080 class: a cache key computed from the requested
        // model, not the served one, lets a lower-tier fallback's output get
        // silently replayed on a later call with the identical o.model/prompt
        // once the requested model is available again).
        const storageKey = servedModel === (o.model || null)
          ? _cacheKey
          : _responseCacheKey(messages, { ...o, model: servedModel });
        _responseCache.set(storageKey, result);
      }
      return result;
    } catch (e) {
      const rawMsg = e?.message || String(e);
      const msg = provider === PROVIDER.CODEX_CLI ? _codexSafeDiagnostic(rawMsg) : rawMsg;
      if (provider === PROVIDER.CODEX_CLI) _tripCodexPrimaryCircuit(e);
      let hostUnreachable = e.hostUnreachable || classifyHostUnreachable(e);
      if (hostUnreachable && !e.hostUnreachable) {
        try { e.hostUnreachable = hostUnreachable; } catch { /* frozen error */ }
      }
      const errorRow = errors.length;
      errors.push(`${model}: ${msg.slice(0, 200)}`);
      _recordLastResortOutcome(model, 'failed');
      const contentFailure = e.contentFailure === true;
      if (contentFailure) recordModelContentFailure(model, { recordScore: o.recordScore });

      // claude CLI binary missing (spawn ENOENT — install step failed/was
      // skipped). Unlike quota/timeout exhaustion this can't self-heal mid-run
      // (every remaining attempt this process is 100% certain to fail the same
      // way), so retrying it on every subsequent callLLM() call only burns the
      // score (run 29632759948: -595 over ~200 identical ENOENT retries).
      // Disable for the rest of THIS process only — not markModelExhausted,
      // which persists to Firestore for quota-style bans that carry across
      // runs; a later run's install step succeeding is a separate event this
      // process has no way to know about, so we don't want to ban it there too.
      if (e.code === 'ENOENT' && provider === PROVIDER.CLAUDE_CLI) {
        _claudeCliBinaryMissing = true;
        console.warn(`🚫 [${model}] claude CLI binary not found on PATH (spawn ENOENT) — disabling claude-cli fallback for the rest of this run`);
      }

      // EAI_AGAIN is a resolver request to retry, not proof that the provider
      // host is dead. Count only consecutive flaps; a different failure or a
      // success resets the streak. Three consecutive flaps are promoted to the
      // same provider breaker as an authoritative unreachable host, but the
      // promotion uses a finite cooldown rather than a run-long ban.
      const flapKey = _flapKeyFor(model, provider, e);
      const flapCode = hostUnreachable ? null : classifyTransientResolver(e);
      if (flapCode && !e.nonRetryable) {
        const flapCount = (_resolverFlapCounts.get(flapKey) || 0) + 1;
        _resolverFlapCounts.set(flapKey, flapCount);
        if (flapCount >= RESOLVER_FLAP_ESCALATION && !_isHostUnreachableExempt(model, e)) {
          hostUnreachable = flapCode;
          _resolverFlapCounts.delete(flapKey);
          try { e.hostUnreachable = flapCode; } catch { /* frozen error */ }
          console.warn(`🚫 [${model}] ${flapCount} consecutive resolver failures (${flapCode}) on ${provider} — provider breaker engaged`);
        } else {
          errors[errorRow] += ` — resolver flap (${flapCode}), host temporarily unresolvable, retryable`;
        }
      } else {
        _resolverFlapCounts.delete(flapKey);
      }

      const hostUnreachableExempt = hostUnreachable && _isHostUnreachableExempt(model, e);
      if (hostUnreachable && !hostUnreachableExempt) {
        errors[errorRow] += ` — unreachable (${hostUnreachable}), non-retryable`;
      }

      // ❌ Failure — penalize this model's score so it drops in priority
      const isExhausted =
        msg.includes('Daily request limit') ||
        msg.includes('Daily quota') ||
        msg.toLowerCase().includes('exceeded your current quota') ||
        msg.toLowerCase().includes('plan and billing details');
      // FRO-325: Track consecutive 429s — exhaust model after MAX_CONSECUTIVE_429
      const is429Failure = /429|rate.?limit|resource.?exhausted/i.test(msg);
      if (is429Failure) {
        const count = (_consecutive429.get(model) || 0) + 1;
        _consecutive429.set(model, count);
        // local/fallback is exempt from the hard ban — see the matching
        // PROVIDER.LOCAL carve-out on recordModelContentFailure above: no
        // external quota, so exhausting it mid-run just guarantees zero
        // output for the rest of the wall-clock budget.
        if (count >= MAX_CONSECUTIVE_429 && !_isLastResortProvider(model)) {
          markModelExhausted(model, 'quota', '', { recordScore: o.recordScore });
          _stats.exhausted++;
          console.warn(`🚫 [${model}] Exhausted after ${count} consecutive 429s`);
        }
      } else {
        // Reset counter on non-429 failure (model is reachable but errored differently)
        _consecutive429.delete(model);
      }
      // Timeout circuit breaker: if a model timed out after retries, mark it
      // exhausted so subsequent callLLM invocations skip it entirely.
      // Same PROVIDER.LOCAL exemption as the 429 branch above — _callLocal
      // intentionally raises the timeout floor for slow CPU inference, so a
      // timeout there is expected load, not a dead provider.
      const isTimeoutFailure = e.name === 'AbortError' || e.name === 'TimeoutError' || /timeout|aborted/i.test(msg);
      let markedExhausted = false;
      // A timeout served under a ceiling THIS module narrowed below what the
      // caller asked for is not yet evidence about the model: it is evidence
      // about our multiplier. Banning the run's best model on that would be
      // strictly worse than the 60s it saves — measured 2026-08-18, the model
      // that hangs is also the one with 172.042 successes and rank 1 of 340.
      // So the first such timeout costs one call and nothing else; from
      // ADAPTIVE_TIMEOUT_MAX_CLAMPED_FAILURES onwards the model is treated
      // exactly as before. Timeouts on the caller's OWN number are untagged
      // and keep the pre-existing behaviour with no change at all.
      let spared = false;
      if (isTimeoutFailure && e.adaptiveTimeoutClamped) {
        const n = (_clampedTimeouts.get(model) || 0) + 1;
        _clampedTimeouts.set(model, n);
        if (n <= ADAPTIVE_TIMEOUT_MAX_CLAMPED_FAILURES) {
          spared = true;
          console.warn(`⏱️  [${model}] Timed out at the adaptive ${Math.round((e.adaptiveTimeoutMs || 0) / 1000)}s ceiling (caller asked ${Math.round((o.timeout || 0) / 1000)}s) — not exhausting on our own guess (${n}/${ADAPTIVE_TIMEOUT_MAX_CLAMPED_FAILURES})`);
        }
      }
      if (isTimeoutFailure && !hostUnreachable && !spared && !_isLastResortProvider(model)) {
        markModelExhausted(model, 'timeout', '', { recordScore: o.recordScore });
        _stats.exhausted++;
        markedExhausted = true;
      }
      // Interruttore per-run sui guasti consecutivi (vedi MODEL_FAILURE_BREAKER_THRESHOLD).
      if (!contentFailure && !is429Failure && !spared && !e.githubModelsCatalogFault) {
        const tripped = _registerHealthFailure(model, provider, msg, { recordScore: o.recordScore });
        if (tripped.model && !markedExhausted) {
          _stats.exhausted++;
          markedExhausted = true;
        }
        if (tripped.provider === 'created') _stats.providerCooldowns++;
      }
      // A connection-establishment verdict is stronger than the generic
      // timeout/error wording. Exhaust this model for the run and cool the
      // whole provider so sibling ids do not redial the same dead host.
      // Loopback local/OmniRoute is intentionally exempt: a stopped optional
      // local server is the normal CI state, not a provider outage.
      if (hostUnreachable && !hostUnreachableExempt && !spared) {
        if (!markedExhausted) {
          markModelExhausted(model, 'nonretryable', hostUnreachable, { recordScore: o.recordScore });
          _stats.exhausted++;
          markedExhausted = true;
        }
        const authoritative = HOST_UNREACHABLE_CODES.has(hostUnreachable);
        const cooldownOutcome = cooldownProvider(
          provider,
          `host unreachable: ${hostUnreachable}`,
          `unreachable (${hostUnreachable}), non-retryable`,
          authoritative ? COOLDOWN_SEVERITY.persistent : COOLDOWN_SEVERITY.resolverFlap,
        );
        if (cooldownOutcome === 'created') _stats.providerCooldowns++;
      }
      // claude-cli's own timeout-storm circuit breaker (see
      // _claudeCliTimeoutStormDetected declaration) — separate from the
      // markModelExhausted path above, which _isLastResortProvider exempts
      // claude-cli from.
      if (isTimeoutFailure && provider === PROVIDER.CLAUDE_CLI) {
        _claudeCliConsecutiveTimeouts++;
        if (_claudeCliConsecutiveTimeouts >= CLAUDE_CLI_TIMEOUT_STORM_THRESHOLD) {
          _claudeCliTimeoutStormDetected = true;
          console.warn(`🚫 [${model}] ${_claudeCliConsecutiveTimeouts} consecutive timeouts — disabling claude-cli fallback for the rest of this run`);
        }
      }
      // OmniRoute's own failure-storm breaker (see
      // _omniRouteFailureStormDetected declaration). Counts EVERY failure
      // class, not just timeouts: run 30427526187 alternated 30s timeouts
      // with instant HTTP 400s, so a timeout-only counter would have been
      // reset by each 400 and never tripped.
      if (provider === PROVIDER.OMNIROUTE) {
        _omniRouteConsecutiveFailures++;
        if (_omniRouteConsecutiveFailures >= OMNIROUTE_FAILURE_STORM_THRESHOLD) {
          _omniRouteFailureStormDetected = true;
          console.warn(`🚫 [${model}] ${_omniRouteConsecutiveFailures} consecutive failures — disabling OmniRoute for the rest of this run`);
        }
      }
      // ── TRASPORTO ≠ CONTENUTO ────────────────────────────────────────────
      // Un SIGKILL che NOI abbiamo mandato a scadenza di budget non e' un
      // giudizio sul modello: e' un giudizio sul nostro cap. Misurato il
      // 2026-08-18, quattro run del corpus: `claude-cli/haiku` ha incassato
      // -50 per ognuno dei 9 timeout (score -256 → -306 → -356 nella sola run
      // 32187412494) mentre NELLE STESSE RUN serviva 48 risposte riuscite. Due
      // di quei timeout hanno ucciso uno stream vivo: cap a 15.000ms con
      // l'ultimo evento a 14.598ms, e cap a 37.869ms con l'ultimo a 37.457ms —
      // 402 e 412 ms di margine, cioe' il processo stava ancora scrivendo.
      // Penalizzare il modello per quello lo spinge in fondo alla cascata
      // proprio quando e' l'unico rimasto, che e' l'esito che #441 descrive.
      //
      // Stessa forma della carve-out `topic-gate-abort`, che deliberatamente
      // non chiama ne' recordModelContentFailure ne' recordModelContentSuccess:
      // un esito che non parla della qualita' del modello non tocca il suo
      // punteggio. Il breaker di trasporto sopra (_claudeCliConsecutiveTimeouts)
      // NON e' toccato — quello conta i guasti del canale, ed e' il posto
      // giusto dove contarli.
      // Stessa regola per il canale del broker Codex: socket sparito, coda,
      // connessione caduta o budget scaduto (vedi _requestCodexExecution).
      const transportOnly = ((provider === PROVIDER.CLAUDE_CLI || provider === PROVIDER.CODEX_CLI) && !!e.transportFault)
        || !!e.githubModelsCatalogFault;
      if (!contentFailure) {
        recordModelFailure(model, {
          nonRetryable: !!e.nonRetryable,
          exhausted: isExhausted || isTimeoutFailure || (hostUnreachable && !hostUnreachableExempt),
          transportOnly,
          recordScore: o.recordScore,
        });
      }

      const scoreNote = transportOnly
        ? `guasto di trasporto, score invariato → ${_modelScores.get(model) || 0}`
        : `score → ${_modelScores.get(model) || 0}`;
      const exhaustNote = markedExhausted
        ? (hostUnreachable ? ` (${hostUnreachable} → exhausted)`
          : isTimeoutFailure ? ' (timeout → exhausted)' : ' (exhausted)')
        : '';
      console.warn(`❌ [${model}] Failed${exhaustNote} (${scoreNote}): ${msg.slice(0, 200)}`);
      // Continue to next model in chain
    }
  }

  // All models failed
  const summary = errors.join(' | ');
  _stats.errors.push(summary);
  // Flush scores before throwing — ensures failure data is persisted
  await flushScores();

  // Prompt-budget report. The cascade's only move against an oversized payload
  // is to skip — it cannot shrink one — so when the chain empties partly or
  // wholly on input caps, the caller is the only party that CAN act, and up to
  // now it was told "too big" without a single number. Runs 31385602513 /
  // 31396507348 / 31402084443 (2026-08-10) are the shape of that: a ~9431-token
  // news prompt against a fleet whose highest declared cap is 8000, retried
  // with a byte-identical `messages` array.
  //
  // Why the MAXIMUM refusing cap is the actionable one (and the minimum is
  // merely informational): a retry succeeds as soon as ONE model accepts the
  // payload, so the target to fit under is the most permissive cap that still
  // said no. Fitting under the MINIMUM instead (3000, nvidia/nemotron-mini-4b)
  // would demand a cut ~2.7x deeper than necessary, and for prompts with an
  // irreducible core it can be arithmetically unreachable — the caller would
  // conclude "impossible" about a budget 5000 tokens below the one that would
  // actually have worked. Both are exposed; retryRequestTokenBudget names the
  // one to aim at so a caller need not re-derive the argument above.
  let message = `All AI models failed. Chain: [${chain.join(' → ')}]. Errors: ${summary}`;
  let capReport = null;
  if (inputCapSkips.length) {
    const limits = inputCapSkips.map((s) => s.reqLimit);
    capReport = {
      count: inputCapSkips.length,
      maxSkippedReqLimit: Math.max(...limits),
      minSkippedReqLimit: Math.min(...limits),
      estimatedRequestTokens: Math.max(...inputCapSkips.map((s) => s.estTokens)),
    };
    const over = capReport.estimatedRequestTokens - capReport.maxSkippedReqLimit;
    message += ` | Prompt budget: ${capReport.count} model(s) refused a ~${capReport.estimatedRequestTokens}-token request;`
      + ` the most permissive cap among them is ${capReport.maxSkippedReqLimit} tokens (over by ~${over}).`
      + ` A retry must rebuild the prompt under ${capReport.maxSkippedReqLimit} tokens — resending the same messages cannot succeed.`;
    console.warn(
      `📏 Prompt budget: ~${capReport.estimatedRequestTokens} est. tokens vs a ${capReport.maxSkippedReqLimit}-token best cap`
      + ` (${capReport.count} model(s) skipped on input cap, tightest ${capReport.minSkippedReqLimit}) — shrink by ≥${over} tokens to retry.`,
    );
  }

  const err = new Error(message);
  err.code = 'ALL_MODELS_EXHAUSTED';
  // Always defined (null when no model refused on size), so a caller can branch
  // on presence without probing for undefined properties.
  err.inputCapReport = capReport;
  if (capReport) {
    err.retryRequestTokenBudget = capReport.maxSkippedReqLimit;
    err.maxSkippedReqLimit = capReport.maxSkippedReqLimit;
    err.minSkippedReqLimit = capReport.minSkippedReqLimit;
    err.estimatedRequestTokens = capReport.estimatedRequestTokens;
  }
  // Classify the AGGREGATE cause so callers can distinguish a TRANSIENT pool
  // exhaustion (daily quota / rate-limit / provider cooldown / timeout — self-
  // heals at the next window) from a PERSISTENT fault (stale keys 401, depleted
  // credits 402, removed models 404, chronically oversized payload 413, missing
  // API keys) that needs a human alert. create-article.mjs defers (exit 0) only
  // on a transient-dominant run; a persistent-dominant run still exits non-zero
  // and raises the Workflow-Failure issue, so the safety net from #1652 stays
  // intact for real outages (stale keys, provider down, prompt always too big).
  //
  // The input-cap class stays PERSISTENT on purpose, unchanged by the budget
  // report above: a prompt larger than every declared cap does not get smaller
  // at the next quota window, so deferring on it would loop forever and swallow
  // the alert. The report doesn't reclassify the failure — it hands the caller
  // the number it needs to fix the prompt and try again deliberately.
  err.exhaustionBreakdown = classifyExhaustionCause(errors);
  err.transientExhaustion = err.exhaustionBreakdown.transient > 0
    && err.exhaustionBreakdown.transient >= err.exhaustionBreakdown.persistent;
  throw err;
}

/**
 * Tally per-model failure reasons collected by callLLM into transient vs
 * persistent buckets. Transient = quota/rate/cooldown/timeout/5xx/overloaded
 * (recovers on its own). Persistent = auth/credit/removed-model/payload/no-key
 * (needs intervention). Reasons matching neither are ignored in the tally.
 *
 * Il voto e' per CAUSA, non per riga, sul solo caso in cui le due cose
 * divergono in modo misurabile: N modelli dello stesso host che riportano lo
 * stesso status a body vuoto sono un gateway giu', e valgono un voto solo
 * (`_hostFaultVoteKey`). Tutto il resto conta una riga = un voto, come prima.
 */
/**
 * Lo status di un guasto che parla dell'HOST e non del modello, quando la riga
 * di errore ne porta uno; `null` altrimenti.
 *
 * PERCHE' ESISTE (issue #7451, adversarial check di #7374). Il voto di
 * `classifyExhaustionCause` e' per RIGA, e le righe sono una per modello: un
 * provider pesa quindi quanto il numero di modelli che ospita. Un gateway giu'
 * per un minuto non e' un guasto per modello — e' UNO — ma i 12 modelli GitHub
 * Models lo riportano dodici volte e il voto lo conta dodici volte. E' cio' che
 * la run 32169621635 ha misurato: `grep -aoE 'HTTP 404: *$'` → 163 occorrenze,
 * e il commento portato da #7374 lo dice a parole — «non sono 12 modelli morti,
 * sono un host morto». Dodici voti da una causa sola sommergono per costruzione
 * i voti veri del resto del roster (una quota, un 429), cioe' proprio la
 * protezione che quel confronto esiste per far scattare.
 *
 * LA DISCRIMINANTE E' IL BODY, NON LO STATUS. Un modello ritirato risponde
 * NOMINANDO la causa (`no longer available`, `unknown_model`, `model not
 * found`); una rotta morta risponde con lo status e basta — `404 size=0`, cioe'
 * la riga finisce sullo status. Solo la seconda forma e' un fatto sull'host, e
 * solo quella viene collassata: i tre modelli Gemini ritirati il 2026-08-14
 * continuano a valere tre voti persistenti, perche' il loro 404 si nomina.
 *
 * NON riclassifica: un 404 d'host resta persistente, un 5xx resta transitorio.
 * Cambia il PESO, non il secchio — differire su un host morto per sempre
 * sarebbe il ciclo infinito che `exhaustion-disposition.mjs` documenta.
 *
 * @param {string} reason una riga di `errors`, nella forma `${model}: ${msg}`
 * @returns {string|null} chiave `<provider>|<status>` per il voto unico
 */
function _hostFaultVoteKey(reason) {
  if (typeof reason !== 'string') return null;
  // Lo status a FINE riga = body vuoto. `msg` e' troncato a 200 caratteri, ma
  // un body che nomina la causa la nomina ben prima di quel taglio.
  const status = /\bHTTP (404|410|5\d\d):?\s*$/i.exec(reason);
  if (!status) return null;
  // Il modello non contiene mai `: ` (due punti PIU' spazio): `openrouter/…:free`
  // ha i due punti, non lo spazio, quindi il primo `': '` e' sempre il separatore.
  const sep = reason.indexOf(': ');
  if (sep <= 0) return null;
  return `${getProvider(reason.slice(0, sep))}|${status[1]}`;
}

export function classifyExhaustionCause(errors) {
  // `non-retryable provider error`, `no longer offered`, `repeated unusable
  // content` and `no longer available` are the vocabulary _exhaustSkipCause and
  // classifyNonRetryableError emit. They are named here EXPLICITLY rather than
  // left to be caught incidentally by the `\b40[124]\b` alternative: a phrase
  // that classifies correctly only because it happens to contain a status code
  // is one rewording away from silently flipping a persistent fault to
  // transient — which is exactly the failure this pair of regexes suffered.
  const persistentRe = /\b40[124]\b|tokens?_limit_reached|context.?length|maximum context|too many tokens|exceeds .*input cap|max output \d+ <|no API key|unknown.?model|no such model|does not exist|decommissioned|deprecated|no longer supported|no longer available|no longer offered|non-retryable|unusable content|payment|insufficient|credit/i;
  // `timed out` alongside `timeout`: the claude-CLI provider rejects with
  // "claude CLI timed out after 120000ms", which matched NEITHER regex and fell
  // into the ignored ambiguous bucket — leaving the one model that was actually
  // invoked out of the tally entirely (run 31823202761, 10 timeouts, 0 counted).
  const transientRe = /daily (request )?limit|daily quota|exceeded your current quota|plan and billing|free.?models.?per.?day|\b429\b|rate.?limit|resource.?exhausted|cooling down|timeout|timed out|aborted|overloaded|\b5\d\d\b|temporarily/i;
  let transient = 0;
  let persistent = 0;
  // Un guasto di gateway vota UNA volta per host, non una per modello ospitato
  // — vedi _hostFaultVoteKey. Le righe collassate escono anche dal TOTALE: il
  // denominatore di isLegitimateQuotaDeferral conta le cause, e contarne dodici
  // dove ce n'e' una falserebbe la quota transitoria nella stessa direzione.
  const seenHostFaults = new Set();
  let total = 0;
  for (const reason of errors) {
    const hostFault = _hostFaultVoteKey(reason);
    if (hostFault !== null) {
      if (seenHostFaults.has(hostFault)) continue;
      seenHostFaults.add(hostFault);
    }
    total += 1;
    const isTransient = transientRe.test(reason);
    const isPersistent = persistentRe.test(reason);
    if (isTransient) transient += 1;
    else if (isPersistent) persistent += 1;
    // neither → ambiguous, left out of the tally
  }
  return { transient, persistent, total };
}
