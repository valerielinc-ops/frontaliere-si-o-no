#!/usr/bin/env node
// @manual-tool — run against explicitly selected rendered MP4 artifacts; there is no stable repository-wide media fixture for CI.
// Verifica gli MP4 già renderizzati con la stessa misura HyperFrames della baseline.
// node scripts/social-video/tools/check-rhythm.mjs <cartella artefatti> <video.mp4> [...]
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runHyperframes } from '../lib/hf.mjs';
import { checkScreenRhythm } from '../lib/qa.mjs';

const [output, ...videos] = process.argv.slice(2);
if (!output || videos.length === 0) {
  console.error('uso: check-rhythm.mjs <cartella artefatti> <video.mp4> [...]');
  process.exit(2);
}

for (const [index, video] of videos.entries()) {
  const dir = resolve(output, String(index + 1));
  mkdirSync(dir, { recursive: true });
  const r = await runHyperframes(['measure', 'events', resolve(video), '--map', '--out', dir]);
  try {
    if (r.code !== 0) throw new Error(r.stderr.trim() || `HyperFrames: exit ${r.code}`);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
    // Il riepilogo --map omette le tenute sotto 0,5 s. Il file conserva tutti gli eventi.
    const { events } = JSON.parse(readFileSync(report.file, 'utf8'));
    const holds = events.filter((event) => event.type === 'hold');
    const check = checkScreenRhythm({ duration: report.duration, holds });
    console.log(JSON.stringify({ video, ...check, report: report.file }));
    if (!check.ok) process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({ video, ok: false, detail: error.message }));
    process.exitCode = 1;
  }
}
