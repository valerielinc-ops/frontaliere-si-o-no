#!/usr/bin/env node
// Mosaico dei fotogrammi per la revisione a occhio: 1 fotogramma ogni 0,5 s nei
// primi 6 s, poi ogni 1,5 s. Ordine di lettura: da sinistra a destra, dall'alto.
//   node scripts/social-video/tools/contact-sheet.mjs <video.mp4> <mosaico.png> [colonne=8] [larghezza-cella=216]
import { probe, ffmpeg } from '../lib/media.mjs';

export function sheetTimes(duration, { head = 6, headStep = 0.5, step = 1.5 } = {}) {
  const t = [];
  for (let x = 0; x < Math.min(head, duration); x += headStep) t.push(Math.round(x * 1000) / 1000);
  for (let x = head; x < duration - 0.05; x += step) t.push(Math.round(x * 1000) / 1000);
  return t;
}

export async function contactSheet(video, out, { cols = 8, cellW = 216 } = {}) {
  const info = await probe(video);
  const fps = info.video.fps || 30;
  const times = sheetTimes(info.durationSec);
  const cellH = Math.round((cellW * 16) / 9 / 2) * 2;
  const sel = times.map((t) => `eq(n\\,${Math.round(t * fps)})`).join('+');
  const rows = Math.ceil(times.length / cols);
  await ffmpeg(['-y', '-i', video, '-an', '-vf', `select='${sel}',scale=${cellW}:${cellH}:flags=area,tile=${cols}x${rows}:padding=4:color=0x101018`, '-vsync', '0', '-frames:v', '1', out]);
  return { times, cols, rows, cellW, cellH };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [video, out, cols, cellW] = process.argv.slice(2);
  if (!video || !out) { console.error('uso: contact-sheet.mjs <video.mp4> <mosaico.png> [colonne] [larghezza]'); process.exit(2); }
  contactSheet(video, out, { cols: cols ? Number(cols) : 8, cellW: cellW ? Number(cellW) : 216 }).then((r) => console.log(JSON.stringify(r)));
}
