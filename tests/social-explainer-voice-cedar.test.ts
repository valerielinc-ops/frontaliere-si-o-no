import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

import synthesize from '../scripts/social-video/lib/tts-providers/openai-realtime.mjs';
import { CONFIG } from '../scripts/social-video/lib/config.mjs';
import { wavInfo } from '../scripts/social-video/lib/wav.mjs';

const dirs: string[] = [];
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const segments = [
  { index: 2, text: 'Mancano 7 giorni.' },
  { index: 5, text: 'Controlla la scadenza.' },
];
const spoken = 'Mancano sette giorni. Controlla la scadenza.';
const pcm = Buffer.alloc(4_800).toString('base64');

function rehearsedSocket(outcomes: Array<string | number>, usageByConnection: Array<Record<string, any>> = []) {
  const connections: Array<{ model: string | null; authorization: string }> = [];
  const requests: Array<Record<string, any>> = [];
  class FakeSocket extends EventEmitter {
    outcome: string | number;
    usage: Record<string, any>;
    constructor(url: URL, { headers }: { headers: { Authorization: string } }) {
      super();
      const index = connections.length;
      this.outcome = outcomes[index];
      this.usage = usageByConnection[index] ?? {
        input_token_details: { text_tokens: 100 },
        output_token_details: { audio_tokens: 2, text_tokens: 0 },
      };
      connections.push({ model: url.searchParams.get('model'), authorization: headers.Authorization });
      queueMicrotask(() => {
        if (typeof this.outcome === 'number') {
          this.emit('unexpected-response', null, { statusCode: this.outcome, resume() {} });
        } else {
          this.emit('open');
        }
      });
    }
    send(content: string, done: () => void) {
      const request = JSON.parse(content);
      requests.push(request);
      done();
      queueMicrotask(() => {
        if (request.type === 'session.update') {
          this.emit('message', JSON.stringify({ type: 'session.updated' }));
          return;
        }
        if (this.outcome === 'close') {
          this.emit('message', JSON.stringify({
            type: 'response.output_audio.delta',
            delta: Buffer.alloc(2_400, 1).toString('base64'),
          }));
          this.emit('close', 1006);
          return;
        }
        for (const event of [
          { type: 'response.output_audio.delta', delta: pcm },
          { type: 'response.output_audio_transcript.delta', delta: this.outcome },
          { type: 'response.done', response: {
            status: 'completed',
            usage: this.usage,
          } },
        ]) this.emit('message', JSON.stringify(event));
      });
    }
    terminate() { this.emit('close'); }
  }
  return { FakeSocket, connections, requests };
}

describe('voce Cedar via Realtime', () => {
  it('conserva la mappa per scena e rifà la lettura se c’è un preambolo', async () => {
    const socket = rehearsedSocket(['Certo! ' + spoken, spoken]);
    const sleep = vi.fn();
    const result = await synthesize(segments, {
      outDir: tmp(), config: CONFIG, env: { WORKFLOW_API_KEY: 'synthetic-workflow-key' },
      deps: { WebSocket: socket.FakeSocket, sleep },
    });
    expect(socket.connections).toEqual(Array(2).fill({
      model: 'gpt-realtime-2.1-mini', authorization: 'Bearer synthetic-workflow-key',
    }));
    expect(socket.requests[0]).toMatchObject({ session: { audio: { output: { voice: 'cedar', format: { rate: 24000 } } } } });
    expect(socket.requests[1]).toMatchObject({ response: { conversation: 'none', input: [] } });
    expect(socket.requests[1].response.instructions).toContain('Mancano sette giorni.');
    expect(result.speech[0]).toMatchObject({ index: 2, tokens: expect.arrayContaining([{ spoken: 'sette', shownIndex: 1 }]) });
    expect(result.speech[1].index).toBe(5);
    expect(result).toMatchObject({
      provider: 'openai-realtime', voice: 'cedar', durationMs: 100,
      direction: { version: 'openai-realtime-direction-1', style: 'naturale' },
      diagnostics: { attempts: 2, fidelity: 1, usage: { inputText: 200, outputAudio: 4 } },
    });
    expect(result.diagnostics.estimatedUsd).toBeCloseTo(0.0002);
    expect(result.diagnostics).not.toHaveProperty('transcript');
    expect(wavInfo(result.wavPath)).toMatchObject({ channels: 1, sampleRate: 24000, durationSec: 0.1 });
    expect(sleep.mock.calls).toEqual([[1000]]);
  });

  it('ritenta se la connessione si chiude prima di response.done', async () => {
    const socket = rehearsedSocket(['close', spoken]);
    const sleep = vi.fn();
    const result = await synthesize(segments, {
      outDir: tmp(), config: CONFIG, env: { WORKFLOW_API_KEY: 'synthetic-workflow-key' },
      deps: { WebSocket: socket.FakeSocket, sleep },
    });
    expect(socket.connections).toHaveLength(2);
    expect(socket.requests.filter(({ type }) => type === 'response.create')).toHaveLength(2);
    expect(sleep.mock.calls).toEqual([[1000]]);
    expect(result.diagnostics).toMatchObject({
      attempts: 2, fidelity: 1, usage: { inputText: 100, outputAudio: 2 }, estimatedUsd: null,
    });
    expect(wavInfo(result.wavPath)).toMatchObject({ channels: 1, sampleRate: 24000, durationSec: 0.1 });
    // Il PCM non nullo del primo tentativo non deve contaminare la seconda risposta.
    expect(fs.readFileSync(result.wavPath).subarray(44).equals(Buffer.from(pcm, 'base64'))).toBe(true);
  });

  it('non stima il costo se manca il dettaglio dei token testo audio', async () => {
    const socket = rehearsedSocket([spoken], [{
      input_token_details: { text_tokens: 100 },
      output_token_details: { audio_tokens: 2 },
    }]);
    const result = await synthesize(segments, {
      outDir: tmp(), config: CONFIG, env: { WORKFLOW_API_KEY: 'synthetic-workflow-key' },
      deps: { WebSocket: socket.FakeSocket },
    });
    expect(result.diagnostics.usage).toMatchObject({ inputText: 100, outputText: 0, outputAudio: 2 });
    expect(result.diagnostics.estimatedUsd).toBeNull();
  });

  it.each([401, 403])('ferma HTTP %s al primo tentativo', async (status) => {
    const socket = rehearsedSocket([status]);
    await expect(synthesize(segments, {
      outDir: tmp(), config: CONFIG, env: { WORKFLOW_API_KEY: 'synthetic-workflow-key' },
      deps: { WebSocket: socket.FakeSocket },
    })).rejects.toThrow(`HTTP ${status}`);
    expect(socket.connections).toHaveLength(1);
  });

  it('rifà al massimo due tentativi a fronte di 429 o 5xx', async () => {
    const socket = rehearsedSocket([429, 503, 503]);
    const sleep = vi.fn();
    await expect(synthesize(segments, {
      outDir: tmp(), config: CONFIG, env: { WORKFLOW_API_KEY: 'synthetic-workflow-key' },
      deps: { WebSocket: socket.FakeSocket, sleep },
    })).rejects.toThrow('HTTP 503');
    expect(socket.connections).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[1000], [2000]]);
  });

  it('richiede la chiave dedicata al workflow', async () => {
    await expect(synthesize(segments, { outDir: tmp(), config: CONFIG, env: { DECISION_API_KEY: 'other-key' } }))
      .rejects.toThrow('WORKFLOW_API_KEY assente');
  });
});

describe('dispatch Cedar', () => {
  const workflow = YAML.parse(fs.readFileSync('.github/workflows/social-explainer-video.yml', 'utf8'));
  const steps = workflow.jobs.build.steps;
  const override = steps.find((step: { name?: string }) => step.name === 'Select the voice for this dry run');
  const scope = steps.find((step: { name?: string }) => step.name === 'Load the OpenAI voice credential');
  const dispatch = {
    GITHUB_EVENT_NAME: 'workflow_dispatch', LOOP_CLOCK: '', DISPATCH_DRY_RUN: 'true',
    SOCIAL_EXPLAINER_LIVE: 'false', DRY_VOICE_PROVIDER: 'openai-realtime',
  };

  it('carica la chiave in modo esplicito per il provider effettivo', () => {
    expect(scope.run).toContain('--only-env=WORKFLOW_API_KEY');
    expect(scope.if).toContain("env.SOCIAL_EXPLAINER_VOICE_PROVIDER == 'openai-realtime'");
    expect(steps.indexOf(scope)).toBeGreaterThan(steps.indexOf(override));
  });

  it('consente la scelta solo nel dispatch manuale dry', () => {
    const envFile = path.join(tmp(), 'github-env');
    expect(spawnSync('bash', ['-c', override.run], {
      env: { ...process.env, ...dispatch, GITHUB_ENV: envFile },
    }).status).toBe(0);
    expect(fs.readFileSync(envFile, 'utf8')).toBe('SOCIAL_EXPLAINER_VOICE_PROVIDER=openai-realtime\n');
  });

  it.each([
    { GITHUB_EVENT_NAME: 'schedule' }, { LOOP_CLOCK: 'recover' }, { DISPATCH_DRY_RUN: 'false' },
    { SOCIAL_EXPLAINER_LIVE: 'true' }, { DRY_VOICE_PROVIDER: 'fixture' },
  ])('rifiuta override non dry esplicito %o', (change) => {
    const envFile = path.join(tmp(), 'github-env');
    expect(spawnSync('bash', ['-c', override.run], {
      env: { ...process.env, ...dispatch, ...change, GITHUB_ENV: envFile },
    }).status).toBe(1);
    expect(fs.existsSync(envFile)).toBe(false);
  });
});
