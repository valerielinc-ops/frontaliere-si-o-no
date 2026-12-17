// La catena della voce di produzione: Remote Config (SOCIAL_EXPLAINER_VOICE_PROVIDER=supertonic) → workflow →
// post-social-explainer (guardia) → runExplainer → buildExplainer → synthesizeExplainerVoice → provider `supertonic`.
// Nessuna rete, nessun modello, nessun Chrome: ogni anello è provato con il valore vero.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

import { PLAIN_WORD_RC_KEYS, RC_TO_ENV, shouldMaskRcValue } from '../scripts/load-rc-env.mjs';
import { voiceProviderProblem, videoProblems } from '../scripts/lib/social-explainer-voice-guard.mjs';
import { createDeps } from '../scripts/post-social-explainer.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { buildExplainer } from '../scripts/social-video/build-explainer.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { synthesizeExplainerVoice } from '../scripts/social-video/lib/tts.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { ModelError } from '../scripts/social-video/lib/tts-providers/supertonic/model.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { verifyModelCache } from '../scripts/social-video/tools/verify-model-cache.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { coverShotProblem } from '../scripts/social-video/lib/dom-qa.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KIT = path.join(ROOT, 'scripts/social-video');
const wf = YAML.parse(fs.readFileSync(path.join(ROOT, '.github/workflows/social-explainer-video.yml'), 'utf8'));
const steps: Array<{ name?: string; run?: string; env?: Record<string, string>; if?: string }> = wf.jobs.build.steps;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'voice-chain-'));
const ENV = { SOCIAL_EXPLAINER_VOICE_PROVIDER: 'supertonic' };
const SCRIPT = JSON.parse(fs.readFileSync(path.join(KIT, 'examples/job-classifica-15-dicembre.json'), 'utf8'));

describe('catena della voce: Remote Config → workflow', () => {
  it('la chiave è mappata, caricata prima del gate e il valore `supertonic` non viene mascherato nei log', () => {
    expect(RC_TO_ENV.SOCIAL_EXPLAINER_VOICE_PROVIDER).toEqual(['SOCIAL_EXPLAINER_VOICE_PROVIDER']);
    expect(PLAIN_WORD_RC_KEYS.has('SOCIAL_EXPLAINER_VOICE_PROVIDER')).toBe(true);
    expect(shouldMaskRcValue('supertonic', 'SOCIAL_EXPLAINER_VOICE_PROVIDER')).toBe(false);
    const load = steps.findIndex((s) => s.run?.includes('--only-env=SOCIAL_EXPLAINER_MODE,SOCIAL_EXPLAINER_VOICE_PROVIDER'));
    const gate = steps.findIndex((s) => s.run?.includes('--gate-run'));
    const build = steps.findIndex((s) => /Build the videos/.test(s.name ?? ''));
    expect(load).toBeGreaterThan(-1);
    expect(load).toBeLessThan(gate);
    expect(gate).toBeLessThan(build);
  });

  it('né il job né il passo di build sovrascrivono SOCIAL_EXPLAINER_VOICE_PROVIDER', () => {
    expect(wf.jobs.build.env).not.toHaveProperty('SOCIAL_EXPLAINER_VOICE_PROVIDER');
    const build = steps.find((s) => /Build the videos/.test(s.name ?? ''))!;
    expect(build.env ?? {}).not.toHaveProperty('SOCIAL_EXPLAINER_VOICE_PROVIDER');
    expect(build.run).not.toContain('allow-fixture-voice');
  });
});

describe('catena della voce: guardia → run → kit', () => {
  it('la guardia lascia passare `supertonic` (anche con maiuscole e spazi) e ferma vuoto e fixture', () => {
    for (const provider of ['supertonic', ' Supertonic ']) expect(voiceProviderProblem({ provider, live: true })).toBeNull();
    expect(voiceProviderProblem({ provider: '', live: true })).toMatch(/manca/);
    expect(voiceProviderProblem({ provider: 'fixture', live: true })).toMatch(/fixture/);
  });

  it('createDeps legge il provider dall’ambiente e tiene lo STESSO ambiente per il kit', () => {
    const dir = tmp();
    try {
      const deps = createDeps({ day: '2026-12-16', outRoot: dir, env: { ...ENV, SOCIAL_EXPLAINER_LIVE: 'true' }, root: dir, log: () => {} });
      expect(deps.voice).toMatchObject({ provider: 'supertonic', allowFixture: false, live: true });
      expect(deps.env.SOCIAL_EXPLAINER_VOICE_PROVIDER).toBe('supertonic');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('buildExplainer chiede la voce con l’ambiente ricevuto, senza toccare altro prima', async () => {
    const dir = tmp();
    let seen: any = null;
    try {
      await expect(buildExplainer(SCRIPT, {
        outDir: dir, env: ENV,
        synthesize: async (segments: any[], opts: any) => { seen = { segments, opts }; throw new Error('stop'); },
      })).rejects.toThrow('stop');
      expect(seen.opts.env.SOCIAL_EXPLAINER_VOICE_PROVIDER).toBe('supertonic');
      expect(seen.opts.voiceId).toBe('M4');
      expect(seen.segments.length).toBe(SCRIPT.scenes.length);
      expect(seen.segments[0].type).toBe(SCRIPT.scenes[0].type);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('synthesizeExplainerVoice sceglie il provider `supertonic` dall’ambiente (modello assente = errore, mai un’altra voce)', async () => {
    const dir = tmp();
    try {
      const env = { ...ENV, SUPERTONIC_OFFLINE: '1', SUPERTONIC_MODEL_DIR: path.join(dir, 'vuota') };
      const err: any = await synthesizeExplainerVoice([{ index: 0, text: 'Ciao, frontalieri.' }], { outDir: dir, env }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ModelError);
      expect(err.code).toBe('MISSING');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('un video con la voce supertonic passa il secondo livello della guardia, uno fixture no', () => {
    const video = (provider: string, id: string, skipped = false) => ({
      voice: { provider, id }, aiDisclosureInVideo: true, checksSummary: { ok: true, blockingFailed: [] },
      qa: { checks: [{ name: 'ritrascrizione', ok: !skipped, skipped, detail: 'x' }] },
    });
    expect(videoProblems(video('supertonic', 'supertonic-3/M4/molto-espressiva'))).toEqual([]);
    expect(videoProblems(video('fixture', 'fixture', true)).length).toBeGreaterThan(0);
  });
});

describe('copertina: decisione pura sullo scatto dal DOM', () => {
  const okDom = { coverOk: true, checks: [{ name: 'copertina', ok: true, detail: 'ok' }] };
  it('valida solo con lo scatto dal DOM riuscito e un file di dimensione plausibile', () => {
    expect(coverShotProblem(okDom, { exists: true, bytes: 120_000 })).toBeNull();
  });
  it('Chrome assente o scatto fallito → errore bloccante, mai il fotogramma del video', () => {
    const failed = { coverOk: false, checks: [{ name: 'controlli DOM (numeri, copertina)', ok: false, detail: 'non eseguibili: nessun browser' }] };
    expect(coverShotProblem(failed, { exists: true, bytes: 120_000 })).toMatch(/non scattata dal DOM.*nessun browser/);
    expect(coverShotProblem(failed, { exists: false })).toMatch(/non scattata dal DOM/);
    expect(coverShotProblem(undefined, { exists: true, bytes: 120_000 })).toMatch(/non scattata dal DOM/);
    expect(coverShotProblem(null, { exists: true, bytes: 120_000 })).toMatch(/non scattata dal DOM/);
    expect(coverShotProblem({}, { exists: true, bytes: 120_000 })).toMatch(/non scattata dal DOM/);
    expect(coverShotProblem({ coverOk: 'yes' }, { exists: true, bytes: 120_000 })).toMatch(/non scattata dal DOM/);
  });
  it('file assente, vuoto o troncato → errore anche con coverOk', () => {
    expect(coverShotProblem(okDom, { exists: false })).toMatch(/file mancante/);
    expect(coverShotProblem(okDom, { exists: true, bytes: 0 })).toMatch(/troppo piccolo/);
    expect(coverShotProblem(okDom, { exists: true, bytes: 999 })).toMatch(/troppo piccolo/);
    expect(coverShotProblem(okDom, { exists: true })).toMatch(/troppo piccolo/);
  });
  it('build-explainer non ha più il ripiego sul fotogramma del video', () => {
    const source = fs.readFileSync(path.join(KIT, 'build-explainer.mjs'), 'utf8');
    expect(source).not.toContain('extractFrame');
    expect(source).toContain('coverShotProblem(');
  });
});

describe('verifica della cache del modello (il workflow salva solo se completa)', () => {
  it('cartella vuota, file mancanti o di dimensione sbagliata → non completa', async () => {
    const dir = tmp();
    try {
      const empty = await verifyModelCache({ dir: path.join(dir, 'vuota') });
      expect(empty.ok).toBe(false);
      expect(empty.problem).toMatch(/mancante|MISSING|rete vietata/i);
      fs.mkdirSync(path.join(dir, 'half/onnx'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'half/onnx/tts.json'), '{"a":1}');
      const half = await verifyModelCache({ dir: path.join(dir, 'half') });
      expect(half.ok).toBe(false);
      expect(half.problem).toMatch(/dimensione errata/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
