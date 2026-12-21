// Una lettura per l'intero copione, con la mappa parlato/mostrato per scena.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { toSpeech } from '../speech-it.mjs';
import { writeWav } from '../wav.mjs';
import { normWords, similarity } from './supertonic/compare.mjs';

const PROVIDER = 'openai-realtime';
const SAMPLE_RATE = 24_000;
const MAX_ATTEMPTS = 3;
const MIN_FIDELITY = 0.97;

function failure(message, retryable = false) {
  return Object.assign(new Error(`OpenAI Realtime: ${message}`), { retryable });
}

function httpFailure(status) {
  return failure(`HTTP ${status}`, status === 429 || (status >= 500 && status <= 599));
}

function apiFailure(event) {
  if (Number.isInteger(event?.status)) return httpFailure(event.status);
  if (event?.code === 'rate_limit_exceeded' || event?.type === 'rate_limit_error') return httpFailure(429);
  if (event?.type === 'server_error' || event?.code === 'server_error') return failure('errore del servizio', true);
  return failure('richiesta rifiutata');
}

function requestAudio({ Socket, key, config, spoken }) {
  return new Promise((resolve, reject) => {
    const url = new URL('wss://api.openai.com/v1/realtime');
    url.searchParams.set('model', config.model);
    const ws = new Socket(url, { headers: { Authorization: `Bearer ${key}` } });
    const chunks = [];
    let transcript = '';
    let requested = false;
    let settled = false;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // ws può emettere error/close in ritardo anche dopo la chiusura.
      ws.terminate();
      if (error) reject(Object.assign(error, { usageUnknown: requested }));
      else resolve(result);
    };
    const timer = setTimeout(() => finish(failure('timeout', true)), 180_000);
    const send = (value) => ws.send(JSON.stringify(value), (error) => {
      if (error) finish(failure('invio WebSocket fallito', true));
    });

    ws.on('unexpected-response', (_request, response) => {
      response.resume();
      finish(httpFailure(response.statusCode ?? 0));
    });
    ws.on('error', () => finish(failure('connessione WebSocket fallita', true)));
    ws.on('close', () => finish(failure('connessione chiusa prima del completamento', true)));
    ws.on('open', () => send({
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        audio: { output: { voice: config.voice, format: { type: 'audio/pcm', rate: SAMPLE_RATE } } },
      },
    }));
    ws.on('message', (data) => {
      if (settled) return;
      let event;
      try { event = JSON.parse(data.toString()); } catch { return finish(failure('evento WebSocket non valido')); }
      if (!event || typeof event !== 'object') return finish(failure('evento WebSocket non valido'));
      if (event.type === 'error') return finish(apiFailure(event.error));
      if (event.type === 'session.updated' && !requested) {
        requested = true;
        send({
          type: 'response.create',
          response: {
            conversation: 'none',
            input: [],
            output_modalities: ['audio'],
            instructions: `${config.instructions}\n\nInizia dalla prima parola del testo qui sotto e leggilo esattamente, senza introduzioni, commenti o parole aggiunte.\n\nTESTO DA LEGGERE:\n${spoken}`,
          },
        });
      }
      if (event.type === 'response.output_audio.delta' && typeof event.delta === 'string') {
        chunks.push(Buffer.from(event.delta, 'base64'));
      }
      if (event.type === 'response.output_audio_transcript.delta' && typeof event.delta === 'string') {
        transcript += event.delta;
      }
      if (event.type === 'response.output_audio_transcript.done' && typeof event.transcript === 'string') {
        transcript = event.transcript;
      }
      if (event.type === 'response.done') {
        const response = event.response;
        if (response?.status !== 'completed') return finish(apiFailure(response?.status_details?.error));
        const pcm = Buffer.concat(chunks);
        if (!pcm.length || pcm.length % 2) return finish(failure('PCM assente o incompleto', true));
        return finish(null, { pcm, transcript, usage: response.usage });
      }
    });
  });
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * @param {{index: number, text: string}[]} segments
 * @param {{outDir: string, env?: Record<string, string|undefined>, config: typeof import('../config.mjs').CONFIG,
 *   deps?: {WebSocket?: Function, sleep?: (ms: number) => void|Promise<void>}}} options
 */
export default async function synthesize(segments, {
  outDir, env = process.env, config, deps = {},
} = {}) {
  const key = env.WORKFLOW_API_KEY?.trim();
  if (!key) throw failure('WORKFLOW_API_KEY assente');
  const voice = config.voice[PROVIDER];
  const speech = segments.map(({ index, text }) => {
    const { spoken, shownWords, tokens } = toSpeech(text);
    return { index, spoken, shown: shownWords, tokens };
  });
  const spoken = speech.map((scene) => scene.spoken).join('\n');
  const expected = normWords(spoken);
  const usage = { inputText: 0, cachedInputText: 0, outputText: 0, outputAudio: 0 };
  let usageComplete = true;
  const started = Date.now();
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const result = await requestAudio({ Socket: deps.WebSocket ?? WebSocket, key, config: voice, spoken });
      const input = result.usage?.input_token_details;
      const output = result.usage?.output_token_details;
      usageComplete &&= input != null && output != null
        && Number.isSafeInteger(output.text_tokens)
        && Number.isSafeInteger(output.audio_tokens);
      const inputText = count(input?.text_tokens ?? result.usage?.input_tokens);
      const cachedText = Math.min(inputText, count(input?.cached_tokens_details?.text_tokens));
      usage.inputText += inputText - cachedText;
      usage.cachedInputText += cachedText;
      usage.outputText += count(output?.text_tokens);
      usage.outputAudio += count(output?.audio_tokens);

      const heard = normWords(result.transcript);
      // Penalizza anche parole aggiunte. Il confronto iniziale scarta i preamboli.
      const fidelity = similarity(spoken, result.transcript) * expected.length / Math.max(expected.length, heard.length);
      if (!heard.length || heard[0] !== expected[0] || fidelity < MIN_FIDELITY) {
        throw failure('lettura non fedele o con preambolo', true);
      }

      const samples = Float32Array.from({ length: result.pcm.length / 2 },
        (_, i) => result.pcm.readInt16LE(i * 2) / 32768);
      const wavPath = path.join(outDir, 'voice-openai-realtime.wav');
      mkdirSync(outDir, { recursive: true });
      writeWav(wavPath, samples, SAMPLE_RATE);
      const estimatedUsd = usageComplete
        ? (usage.inputText * 0.60 + usage.cachedInputText * 0.06 + usage.outputText * 2.40 + usage.outputAudio * 20) / 1e6
        : null;
      return {
        wavPath, durationMs: Math.round(samples.length / SAMPLE_RATE * 1000),
        provider: PROVIDER, voice: voice.voice, direction: voice.direction, speech,
        diagnostics: { model: voice.model, attempts: attempt, fidelity, usage, estimatedUsd, timingMs: { synth: Date.now() - started, asr: 0 } },
      };
    } catch (error) {
      if (!error.retryable || attempt === MAX_ATTEMPTS) throw error;
      if (error.usageUnknown) usageComplete = false;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
}
