import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ffmpeg: vi.fn(),
  measureLoudness: vi.fn(),
  run: vi.fn(),
}));
vi.mock('../scripts/social-video/lib/media.mjs', () => ({
  ffmpeg: mocks.ffmpeg,
  measureLoudness: mocks.measureLoudness,
}));
vi.mock('../scripts/social-video/lib/hf.mjs', () => ({ run: mocks.run }));

import { muxAudio } from '../scripts/social-video/lib/audio.mjs';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.resetAllMocks();
});

type Loudness = { integratedLufs: number; truePeakDb: number };

async function mixWithReadings(readings: Loudness[]) {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'explainer-audio-retry-'));
  dirs.push(workDir);
  const outPath = path.join(workDir, 'output.mp4');
  const filters: string[] = [];
  mocks.ffmpeg.mockImplementation(async (args: string[]) => {
    if (args.includes('aac')) filters.push(args[args.indexOf('-af') + 1]);
    writeFileSync(args[args.length - 1], filters.length ? `AAC ${filters.length}` : 'fixture');
  });
  mocks.run.mockResolvedValue({
    stderr: JSON.stringify({
      input_i: '-26.00', input_tp: '-7.90', input_lra: '7.00',
      input_thresh: '-36.00', target_offset: '1.38',
    }),
  });
  for (const reading of readings) mocks.measureLoudness.mockResolvedValueOnce(reading);

  const result = await muxAudio({
    videoPath: path.join(workDir, 'silent.mp4'), voicePadded: path.join(workDir, 'voice.wav'),
    sfxEvents: [], durationSec: 2, outPath, workDir,
  });
  expect(existsSync(path.join(workDir, 'loudness-retry.mp4'))).toBe(false);
  expect(mocks.measureLoudness).toHaveBeenCalledTimes(filters.length);
  expect(mocks.run).toHaveBeenCalledTimes(1);
  return { result, filters, output: readFileSync(outPath, 'utf8') };
}

it.each([
  ['Supertonic articolo', -14.3, -1.5],
  ['Cedar lavoro', -14.7, -1.7],
] as const)('conserva il primo AAC già conforme (%s)', async (_sample, integratedLufs, truePeakDb) => {
  const loudness = { integratedLufs, truePeakDb };
  const { result, filters, output } = await mixWithReadings([loudness]);
  expect(result).toMatchObject({ attempts: 1, loudness });
  expect(filters).toEqual([expect.stringMatching(/^loudnorm=I=-14:TP=-2:/)]);
  expect(output).toBe('AAC 1');
});

it('recupera l’articolo Cedar con guadagno misurato e limitazione sovracampionata', async () => {
  const recovered = { integratedLufs: -14.8, truePeakDb: -1.8 };
  const { result, filters, output } = await mixWithReadings([
    { integratedLufs: -15.4, truePeakDb: -1.7 },
    recovered,
  ]);
  expect(result).toMatchObject({ attempts: 2, loudness: recovered });
  expect(filters[1]).toBe('volume=12.000dB,aresample=192000,alimiter=limit=0.79433:attack=5:release=35:level=disabled:latency=1,aresample=48000');
  expect(output).toBe('AAC 2');
});

it('limita la correzione e conserva l’AAC meno distante dal gate se tutti i tentativi falliscono', async () => {
  const best = { integratedLufs: -16.1, truePeakDb: -0.9 };
  const { result, filters, output } = await mixWithReadings([
    { integratedLufs: -17, truePeakDb: -0.9 },
    best,
    { integratedLufs: -17, truePeakDb: -1.4 },
  ]);
  expect(result).toMatchObject({ attempts: 3, loudness: best });
  expect(filters[2]).toContain('volume=14.000dB');
  expect(filters[2]).toContain('alimiter=limit=0.75858');
  expect(output).toBe('AAC 2');
});
