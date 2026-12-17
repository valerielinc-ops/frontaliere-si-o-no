#!/usr/bin/env node
// CLI di prova:  node tts-supertonic.mjs --script copione.json --voice M4 --level molto-espressiva --out cartella
//   --script  JSON del kit ({ scenes:[{ type?, say }] }) oppure un .txt (una scena per riga)
//   --voice   M1…M5 / F1…F5 (default M4)      --level  espressiva | molto-espressiva (default molto-espressiva)
//   --config  explainer.json (usa il blocco voice)   --takes N   --threads N   --out cartella
import { readFileSync } from 'node:fs';
import path from 'node:path';
import synthesize from '../lib/tts-providers/supertonic.mjs';

const args = process.argv.slice(2); const opt = {};
for (let i = 0; i < args.length; i++) { if (args[i].startsWith('--')) { const k = args[i].slice(2); opt[k] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true; } }
if (!opt.script || !opt.out) { console.error('uso: node tts-supertonic.mjs --script file.json --voice M4 --level molto-espressiva --out cartella'); process.exit(2); }
const raw = readFileSync(opt.script, 'utf8');
const segments = opt.script.endsWith('.json') ? JSON.parse(raw).scenes.map((s, i) => ({ index: i, text: s.say, type: s.type })) : raw.split(/\n+/u).filter((l) => l.trim()).map((text, index) => ({ index, text }));
const cfgFile = opt.config ? JSON.parse(readFileSync(opt.config, 'utf8')) : {};
const params = { ...(cfgFile.voice ?? {}) }; params.direction = { ...(params.direction ?? {}), params: { ...(params.direction?.params ?? {}), ...(opt.takes ? { takes: Number(opt.takes) } : {}), ...(opt.threads ? { threads: Number(opt.threads) } : {}), ...(opt.steps ? { steps: Number(opt.steps) } : {}) } };
const res = await synthesize(segments, { voiceId: opt.voice ?? 'M4', level: opt.level, outDir: path.resolve(opt.out), config: { voice: params }, deps: { log: opt.verbose ? (m) => console.error(m) : undefined } });
const d = res.diagnostics;
console.log(JSON.stringify({ wav: res.wavPath, voice: res.voice, durationMs: res.durationMs, wpm: d.wpmShown, f0SdSemitones: d.f0SdSemitones, warnings: d.warnings, timingMs: d.timingMs, cpuSec: d.cpuSec }, null, 1));
